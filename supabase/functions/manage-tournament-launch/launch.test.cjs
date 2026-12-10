const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

test("opening is persisted before sending, and retry sends only to unsent recipients", async () => {
  const approver = "12f30dcd-8b7b-4aad-8b14-e680bbef12dd";
  const users = ["one", "two"].map((id) => ({ id, email: id + "@example.invalid" }));
  const rows = {
    tournament_communications_config: [{ source: "mens-college-basketball" }],
    profiles: users.map(({ id }) => ({ user_id: id, username: id })),
    zbowl_launches: [],
    zbowl_launch_deliveries: [],
  };
  const admin = {
    auth: { admin: { listUsers: async () => ({ data: { users } }) } },
    from(table) {
      assert.ok(rows[table], table);
      const filters = [];
      let updates, inserted, conflict, ignore;
      function result(single) {
        if (inserted) {
          const match = rows[table].find((row) => conflict.every((key) => row[key] === inserted[key]));
          if (match && ignore) return { data: null };
          if (match) Object.assign(match, inserted);
          else rows[table].push({ idempotency_key: table + rows[table].length, ...inserted });
          return { data: { ...rows[table].find((row) => conflict.every((key) => row[key] === inserted[key])) } };
        }
        const found = rows[table].filter((row) => filters.every((filter) => filter(row)));
        if (updates) for (const row of found) Object.assign(row, updates);
        const value = found.map((row) => ({ ...row }));
        return { data: single ? value[0] ?? null : value };
      }
      return {
        select() { return this; },
        eq(key, value) { filters.push((row) => row[key] === value); return this; },
        is(key, value) { filters.push((row) => (row[key] ?? null) === value); return this; },
        upsert(input, options) { inserted = input; conflict = options.onConflict.split(","); ignore = options.ignoreDuplicates; return this; },
        update(input) { updates = input; return this; },
        single() { return Promise.resolve(result(true)); },
        maybeSingle() { return this.single(); },
        then(resolve, reject) { return Promise.resolve().then(() => result(false)).then(resolve, reject); },
      };
    },
  };
  let handler;
  let failSecond = true;
  let fieldSignature = "fixed field";
  let problems = [];
  const sends = [];
  const commissionerAlerts = [];
  const { outputText } = ts.transpileModule(fs.readFileSync(require.resolve("./index.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const context = {
    exports: {}, Request, Response, TextEncoder, crypto: require("node:crypto").webcrypto, console,
    Deno: { serve(fn) { handler = fn; } },
    require(name) {
      if (name === "@supabase/functions-js/edge-runtime.d.ts") return {};
      if (name === "@supabase/server") return { withSupabase: (_, fn) => (req) => fn(req, { supabaseAdmin: admin }) };
      if (name === "../_shared/zbowl-communications.ts") return {
        bowlDeliveryEnabled: async () => true,
        loadOfficialBowlSeason: async () => ({
          season_key: "test", season_year: 2099, entries_lock_at: new Date(Date.now() + 3600_000).toISOString(),
        }),
        loadBowlGames: async () => [{ round_number: 0 }],
        eligibleBowlGames: (games) => games,
        bowlFieldIssues: () => problems,
        bowlFieldSignature: () => fieldSignature,
      };
      assert.equal(name, "./email.ts");
      return {
        renderFamilyLaunchEmail: () => ({ subject: "Example" }),
        renderFieldChangedEmail: (_, change) => ({ subject: "Field changed", issues: change.issues }),
        async sendBrevoEmail({ toEmail, content, idempotencyKey }) {
          assert.equal(rows.zbowl_launches[0].approved_by, approver);
          assert.ok(rows.zbowl_launches[0].approved_at);
          if (content.subject === "Field changed") {
            commissionerAlerts.push({ content, idempotencyKey });
            return "fixture-commissioner-alert";
          }
          sends.push(toEmail);
          if (failSecond && toEmail === "two@example.invalid") throw new Error("simulated Brevo outage");
          return "fixture-message";
        },
      };
    },
  };
  vm.runInNewContext(outputText, context);
  const request = (mode, approvalToken) => handler(new Request("https://test.invalid", {
    method: "POST", body: JSON.stringify({ mode, pool: "z-bowl", approvalToken, approvedBy: approver }),
  }));
  const before = await (await request("status")).json();
  assert.ok(before.ready);
  assert.equal(before.approvedAt, null);
  assert.deepEqual(sends, []);
  assert.equal((await request("send", "stale")).status, 409);
  assert.equal(rows.zbowl_launches.length, 0);
  const response = await request("send", before.approvalToken);
  assert.equal(response.status, 207);
  const partial = await response.json();
  assert.ok(partial.approvedAt);
  assert.equal(partial.failedCount, 1);
  assert.deepEqual(sends, ["one@example.invalid", "two@example.invalid"]);
  failSecond = false;
  const retry = await request("send", before.approvalToken);
  assert.equal(retry.status, 200);
  const finished = await retry.json();
  assert.equal(finished.approvedAt, partial.approvedAt);
  assert.equal(finished.sentCount, 2);
  assert.deepEqual(sends, ["one@example.invalid", "two@example.invalid", "two@example.invalid"]);
  fieldSignature = "first kickoff changed";
  assert.equal((await request("check")).status, 409);
  assert.equal((await request("check")).status, 409);
  assert.equal(commissionerAlerts.length, 1);
  fieldSignature = "team dropped";
  problems = ["First Bowl: ESPN lists this game as canceled."];
  assert.equal((await request("check")).status, 409);
  assert.equal(commissionerAlerts.length, 2);
  assert.notEqual(commissionerAlerts[0].idempotencyKey, commissionerAlerts[1].idempotencyKey);
  assert.match(commissionerAlerts[1].content.issues[0], /canceled/);
  assert.equal(sends.length, 3);
});

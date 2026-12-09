const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = fs.readFileSync(require.resolve("./index.ts"), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const deadline = "2026-03-19T16:15:00Z";
const early24HourTime = "2026-03-18T16:15:00.000Z";

function createHarness(approved = true) {
  const profiles = ["not-started", "blank", "complete"].map((id) => ({
    user_id: id,
    username: id,
  }));
  const users = [...profiles.map((p) => p.user_id), "pending-invite"].map((id) => ({
    id,
    email: id + "@example.invalid",
  }));
  const brackets = [
    { id: "1", user_id: "blank", season_year: 2026, display_name: "Blank", picks: {}, tiebreaker_total: null },
    { id: "2", user_id: "complete", season_year: 2026, display_name: "Complete", picks: Object.fromEntries(Array.from({ length: 63 }, (_, i) => [i, "winner"])), tiebreaker_total: 142 },
    { id: "3", user_id: "not-started", season_year: 2025, display_name: "Old bracket", picks: {}, tiebreaker_total: null },
  ];
  const deliveries = [];
  const messages = [];
  const tables = {
    espn_sync_config: [{ source: "mens-college-basketball", season_year: 2026, lifecycle_override: "picks_open", entry_deadline_override: deadline }],
    espn_games: [],
    tournament_launches: approved ? [{ season_year: 2026, approved_at: "2026-03-15T00:00:00Z" }] : [],
    profiles,
    brackets,
    bracket_reminder_deliveries: deliveries,
  };
  const admin = {
    auth: { admin: { listUsers: async () => ({ data: { users }, error: null }) } },
    from(table) {
      const rows = tables[table];
      assert.ok(rows, table);
      const filters = [];
      let limit = Infinity;
      let order;
      let insert;
      let update;
      function run() {
        if (insert) {
          const row = { ...insert, id: deliveries.length + 1, idempotency_key: "test-key-" + (deliveries.length + 1) };
          assert.ok(!rows.some((other) => row.season_year === other.season_year &&
            row.user_id === other.user_id && row.reminder_stage === other.reminder_stage));
          rows.push(row);
          return [row];
        }
        let selected = rows.filter((row) => filters.every((filter) => filter(row)));
        if (order) selected = selected.sort((a, b) => String(a[order]).localeCompare(String(b[order])));
        selected = selected.slice(0, limit);
        if (update) for (const row of selected) Object.assign(row, update);
        return selected;
      }
      return {
        select() { return this; },
        eq(key, value) { filters.push((row) => row[key] === value); return this; },
        gt(key, value) { filters.push((row) => row[key] > value); return this; },
        not() { return this; },
        order(key) { order = key; return this; },
        limit(value) { limit = value; return this; },
        insert(values) { insert = values; return this; },
        update(values) { update = values; return this; },
        single() { return Promise.resolve({ data: run()[0], error: null }); },
        maybeSingle() { return this.single(); },
        then(resolve, reject) { return Promise.resolve().then(() => ({ data: run(), error: null })).then(resolve, reject); },
      };
    },
  };
  let now;
  let handler;
  const context = {
    exports: {},
    require(name) {
      if (name === "@supabase/functions-js/edge-runtime.d.ts") return {};
      if (name === "../_shared/zbowl-communications.ts") return {};
      assert.equal(name, "@supabase/server");
      return { withSupabase: (_options, cb) => (req) => cb(req, { supabaseAdmin: admin }) };
    },
    Deno: {
      env: { get: (key) => key === "BREVO_API_KEY" ? "mock-key" : undefined },
      serve(fn) { handler = fn; },
    },
    Request, Response, AbortSignal,
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
    },
    fetch: async (url, options) => {
      assert.equal(url, "https://api.brevo.com/v3/smtp/email");
      messages.push(JSON.parse(options.body));
      return Response.json({ messageId: "mock" });
    },
  };
  vm.runInNewContext(outputText, context);
  return {
    messages, deliveries, brackets, profiles, users,
    async run(time, body = {}) {
      now = time;
      const response = await handler(new Request("https://example.invalid", { method: "POST", body: JSON.stringify(body) }));
      assert.equal(response.status, 200);
      return response.json();
    },
  };
}

test("reminders skip a ready field that the commissioner has not opened", async () => {
  const fixture = createHarness(false);
  const result = await fixture.run(early24HourTime);
  assert.equal(result.status, "skipped");
  assert.match(result.reason, /commissioner/);
  assert.equal(fixture.messages.length, 0);
});

test("sends the new copy only to an account with no bracket this season, at the 24-hour threshold", async () => {
  const h = createHarness();
  await h.run("2026-03-18T16:14:59Z");
  assert.deepEqual(h.messages.map((msg) => msg.to[0].name), ["blank"]);
  await h.run(early24HourTime);
  assert.deepEqual(h.messages.map((msg) => msg.to[0].name), ["blank", "not-started"]);
  assert.match(h.messages[1].htmlContent, /Start your bracket/);
  assert.equal(h.deliveries[1].scheduled_for, early24HourTime);
  assert.equal(h.deliveries[1].reminder_stage, "tomorrow");
  assert.equal(h.deliveries[1].bracket_ids.length, 0);
  await h.run("2026-03-18T16:30:00Z");
  assert.equal(h.messages.length, 2);
});

test("doesn't send two day-before reminders if the account starts after the first email", async () => {
  const h = createHarness();
  await h.run(early24HourTime);
  h.brackets.push({ id: "4", user_id: "not-started", season_year: 2026, display_name: "New bracket", picks: {}, tiebreaker_total: null });
  await h.run("2026-03-18T23:00:00Z");
  assert.equal(h.messages.filter((msg) => msg.to[0].name === "not-started").length, 1);
  assert.equal(h.messages.filter((msg) => msg.to[0].name === "blank").length, 2);
});

test("doesn't send the start reminder on the final-reminder run or at lock", async () => {
  const h = createHarness();
  await h.run("2026-03-19T13:00:00Z");
  assert.deepEqual(h.messages.map((msg) => msg.to[0].name), ["blank"]);
  assert.equal(h.deliveries[0].reminder_stage, "final");
  assert.equal((await h.run(deadline)).status, "skipped");
  assert.equal(h.messages.length, 1);
});

test("the branded preview renders without a delivery attempt", async () => {
  const h = createHarness();
  const preview = await h.run(early24HourTime, { mode: "preview", stage: "not-started" });
  assert.equal(preview.subject, "Still time to start your ZMM bracket");
  assert.match(preview.textContent, /Thursday, March 19 at 12:00 PM EDT/);
  assert.doesNotMatch(preview.htmlContent, /Finish your brackets|Morgan|of 63 picks/);
  assert.equal(h.deliveries.length, 0);
  assert.equal(h.messages.length, 0);
});

test("every ZMM reminder preview uses the production picks and logo links", async () => {
  const h = createHarness();
  const origin = "https://zeronagames.vercel.app";
  const picks = origin + "/march-madness-selection";
  const logo = origin + "/zmm-logo.png";
  for (const stage of ["early", "tomorrow", "not-started", "final"]) {
    const preview = await h.run(early24HourTime, { mode: "preview", stage });
    const urls = [...preview.htmlContent.matchAll(/\b(?:href|src)="([^"]+)"/g)]
      .map(([, url]) => url);
    assert.deepEqual(urls, [logo, picks], stage);
    assert.deepEqual(preview.textContent.match(/https:\/\/\S+/g), [picks], stage);
  }
  assert.equal(h.deliveries.length, 0);
  assert.equal(h.messages.length, 0);
});

test("includes eligible profiles and checks ownership across multiple pages", async () => {
  const h = createHarness();
  for (let i = 0; i < 251; i++) {
    const id = "bulk-" + String(i).padStart(3, "0");
    h.profiles.push({ user_id: id, username: id });
    h.brackets.push({ ...h.brackets[1], id, user_id: id });
  }
  h.brackets.push({ ...h.brackets[1], id: "zz", user_id: "complete-later-page" });
  h.profiles.push({ user_id: "complete-later-page", username: "complete-later-page" });
  h.users.push({ id: "complete-later-page", email: "complete-later-page@example.invalid" });
  await h.run(early24HourTime);
  assert.deepEqual(h.messages.map((msg) => msg.to[0].name), ["blank", "not-started"]);
});

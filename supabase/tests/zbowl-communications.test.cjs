const assert = require("node:assert/strict");
const { webcrypto, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const pool = "z-bowl";
const deadline = "2026-12-15T22:30:00.000Z";
const key = "2026-espn";
const commissionerId = "59c4ead8-210b-4d43-9f30-731733d2313a";
const team = (id) => ({ id, name: id });
const game = (game_key, round_number, teamA, teamB, more = {}) => ({
  season_key: key, game_key, espn_event_id: game_key, kickoff_at: deadline, round_number,
  top_team: teamA && team(teamA), bottom_team: teamB && team(teamB), top_from: null,
  bottom_from: null, is_championship: false, status: "scheduled", ...more,
});

function harness({ enabled = true } = {}) {
  let now = "2026-12-09T18:00:00.000Z";
  const games = [
    game("bowl", 0, "A", "B"),
    game("cfp-1", 1, "C", "D", { kickoff_at: "2026-12-19T00:00:00.000Z" }),
    game("cfp-2", 2, null, "E", { top_from: "cfp-1", is_championship: true, kickoff_at: "2027-01-19T00:00:00.000Z" }),
    game("canceled", 0, "F", "G", { status: "canceled" }),
  ];
  const entry = (id, user_id, picks, tiebreaker_total, season_key = key) =>
    ({ id, user_id, display_name: id, season_key, picks, tiebreaker_total });
  const profiles = ["incomplete", "done", "not-started"].map((user_id) => ({ user_id, username: user_id }));
  const users = [...profiles.map((p) => p.user_id), "pending-invite"].map((id) => ({ id, email: id + "@example.invalid" }));
  const tables = {
    tournament_communications_config: [{
      source: "mens-college-basketball", commissioner_email: "commissioner@example.invalid",
      commissioner_name: "Luke", commissioner_phone: null, app_url: "https://zeronagames.vercel.app", venmo_handle: "@Luke-Zerona",
      zbowl_emails_enabled: enabled,
    }],
    zbowl_seasons: [
      { season_key: "2026-practice", season_year: 2027, entries_lock_at: deadline, is_practice: true, published: true },
      { season_key: "2026-unpublished", season_year: 2027, entries_lock_at: deadline, is_practice: false, published: false },
      { season_key: key, season_year: 2026, entries_lock_at: deadline, is_practice: false, published: true },
    ],
    zbowl_games: games,
    profiles,
    zbowl_entries: [
      entry("Luke & guest", "incomplete", { bowl: "A", canceled: "F", unrelated: "xyz" }, 45),
      entry("Complete", "done", { bowl: "A", "cfp-1": "C", "cfp-2": "C" }, 45),
      entry("Archived", null, {}, null),
      entry("Replay", "not-started", {}, null, "2026-practice"),
    ],
    zbowl_launches: [],
    zbowl_launch_deliveries: [],
    zbowl_reminder_deliveries: [],
    zbowl_sync_email_alerts: [],
  };
  const messages = [];
  const claims = [];
  const admin = {
    auth: { admin: { listUsers: async () => ({ data: { users }, error: null }) } },
    async rpc(name, args) {
      assert.equal(name, "claim_zbowl_sync_email_alert");
      claims.push(args);
      const rows = tables.zbowl_sync_email_alerts;
      const existing = rows.find((row) => row.scope === args.p_scope);
      if (existing && Date.parse(now) - Date.parse(existing.claimed_at) < 6 * 3600000) return { data: null };
      if (existing) Object.assign(existing, { claimed_at: now });
      else rows.push({ scope: args.p_scope, claimed_at: now });
      return { data: now };
    },
    from(table) {
      const rows = tables[table];
      assert.ok(rows, `Unexpected table: ${table}`);
      const filters = [];
      const sorts = [];
      let limit = Infinity;
      let update;
      let write;
      let conflict;
      function run() {
        if (write) {
          const match = conflict && rows.find((row) => conflict.every((column) => row[column] === write[column]));
          if (match) { Object.assign(match, write); return [match]; }
          const row = { id: rows.length + 1, idempotency_key: randomUUID(), ...write };
          rows.push(row);
          return [row];
        }
        const selected = rows.filter((row) => filters.every((filter) => filter(row)));
        for (const { column, descending } of sorts.toReversed()) {
          selected.sort((a, b) => (descending ? -1 : 1) * String(a[column]).localeCompare(String(b[column]), undefined, { numeric: true }));
        }
        const page = selected.slice(0, limit);
        if (update) for (const row of page) Object.assign(row, update);
        return page;
      }
      return {
        select() { return this; },
        eq(column, value) { filters.push((row) => row[column] === value); return this; },
        gt(column, value) { filters.push((row) => row[column] > value); return this; },
        order(column, opts) { sorts.push({ column, descending: opts?.ascending === false }); return this; },
        limit(n) { limit = n; return this; },
        update(values) { update = values; return this; },
        insert(values) { write = values; return this; },
        upsert(values, opts) { write = values; conflict = opts.onConflict.split(","); return this; },
        async single() { return { data: run()[0] ?? null, error: null }; },
        async maybeSingle() { return this.single(); },
        then(resolve, reject) { return Promise.resolve().then(() => ({ data: run(), error: null })).then(resolve, reject); },
      };
    },
  };
  const handlers = new Map();
  const modules = new Map();
  function load(file) {
    const filename = path.resolve(__dirname, "../functions", file);
    if (modules.has(filename)) return modules.get(filename);
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const exports = {};
    vm.runInNewContext(outputText, {
      exports,
      require(name) {
        if (name === "@supabase/functions-js/edge-runtime.d.ts") return {};
        if (name === "@supabase/server") return {
          withSupabase: (_options, cb) => (request) => {
            if (request.headers.get("apikey") !== "test-secret") return Response.json({}, { status: 401 });
            return cb(request, { supabaseAdmin: admin });
          },
        };
        assert.ok(name.startsWith("."), name);
        return load(path.resolve(path.dirname(filename), name));
      },
      Date: class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } },
      Deno: {
        env: { get: (env) => env === "BREVO_API_KEY" ? "test-mail" : undefined },
        serve(fn) { handlers.set(file, fn); },
      },
      crypto: webcrypto, TextEncoder, URL, Request, Response, AbortSignal, console,
      fetch: async (url, options) => {
        assert.equal(url, "https://api.brevo.com/v3/smtp/email");
        messages.push(JSON.parse(options.body));
        return Response.json({ messageId: "test-message" });
      },
    }, { filename });
    modules.set(filename, exports);
    return exports;
  }
  async function run(file, body) {
    load(file);
    const res = await handlers.get(file)(new Request("https://example.invalid", {
      method: "POST", headers: { apikey: "test-secret" }, body: JSON.stringify({ pool, ...body }),
    }));
    return { status: res.status, ...await res.json(), httpStatus: res.status };
  }
  return {
    games, tables, messages, claims, admin, load, time: (date) => { now = date; },
    launch: (body) => run("manage-tournament-launch/index.ts", body),
    remind: (body) => run("send-bracket-reminders/index.ts", body),
  };
}

test("previews use Z-Bowl branding and do not send or record deliveries when disabled", async () => {
  const h = harness({ enabled: false });
  const preview = await h.launch({ mode: "preview" });
  assert.match(preview.commissioner.htmlContent, /\/z-bowl\/commissioner\?returnTo=\/bowl-game-selection/);
  assert.match(preview.family.htmlContent, /zbowl-logo.png/);
  assert.match(preview.family.textContent, /\/bowl-game-selection/);
  const status = await h.launch({ mode: "status" });
  assert.equal(status.ready, false);
  assert.match(status.familyPreview.textContent, /all 3 picks/);
  const reminder = await h.remind({ mode: "preview", stage: "not-started" });
  assert.match(reminder.textContent, /Zerona Bowl Games/);
  assert.equal((await h.launch({ mode: "send", approvedBy: commissionerId })).httpStatus, 409);
  await h.launch({ mode: "check" });
  h.time("2026-12-14T22:31:00Z");
  await h.remind({ mode: "run" });
  assert.equal(h.messages.length, 0);
  assert.equal(h.tables.zbowl_launches.length, 0);
  assert.equal(h.tables.zbowl_reminder_deliveries.length, 0);
});

test("official field review sends only to commissioner; players require approval of the same published field", async () => {
  const h = harness();
  const status = await h.launch({ mode: "status" });
  assert.equal(status.summary.gameCount, 3);
  const approve = () => h.launch({ mode: "send", approvalToken: status.approvalToken, approvedBy: commissionerId });
  assert.equal((await approve()).httpStatus, 409);
  await h.launch({ mode: "check" });
  await h.launch({ mode: "check" });
  assert.deepEqual(h.messages.map((msg) => msg.to[0].email), ["commissioner@example.invalid"]);
  assert.equal((await h.launch({ mode: "send", approvedBy: commissionerId, approvalToken: "old-preview" })).httpStatus, 409);
  assert.equal((await approve()).sentCount, 3);
  assert.equal((await approve()).sentCount, 3);
  assert.deepEqual(h.messages.slice(1).map((msg) => msg.to[0].name).sort(), ["done", "incomplete", "not-started"]);
  assert.ok(h.messages.every((msg) => msg.sender.name === "Zerona Bowl Games" && msg.tags.includes("zbowl")));
  h.games[1].kickoff_at = "2026-12-19T01:00:00.000Z";
  assert.equal((await h.launch({ mode: "check" })).status, "field_changed_after_launch");
  await h.launch({ mode: "check" });
  assert.equal(h.messages.length, 5);
  assert.match(h.messages.at(-1).subject, /schedule changed/);
});

test("with no approved opening announcement, each reminder stage is still scoped to the official season and cutoff", async () => {
  const h = harness();
  h.time("2026-12-13T23:59:59Z");
  await h.remind({});
  assert.equal(h.messages.length, 0);
  h.time("2026-12-14T00:00:00Z");
  await h.remind({});
  assert.deepEqual(h.messages.map((msg) => msg.to[0].name), ["incomplete"]);
  assert.match(h.messages[0].htmlContent, /1 of 3 picks/);
  assert.match(h.messages[0].htmlContent, /Luke &amp; guest/);
  h.time("2026-12-14T22:30:00Z");
  await h.remind({});
  assert.equal(h.messages[1].to[0].name, "not-started");
  assert.match(h.messages[1].subject, /start your Z-Bowl bracket/);
  const { zbowl_entries: entries } = h.tables;
  entries.push({ id: "2-e", season_key: key, user_id: "not-started", display_name: "New entry", picks: {}, tiebreaker_total: null });
  h.time("2026-12-15T00:00:00Z");
  await h.remind({});
  assert.deepEqual(h.messages.map((msg) => msg.tags.at(-1)), ["early", "tomorrow", "tomorrow"]);
  h.time("2026-12-15T14:00:00Z");
  await h.remind({});
  assert.equal(h.messages.filter((msg) => msg.tags.at(-1) === "final").length, 2);
  h.time(deadline);
  await h.remind({});
  assert.equal(h.messages.length, 5);
});

test("replay-only data, missing feeders, and a mismatched deadline never start an announcement", async () => {
  const h = harness();
  h.tables.zbowl_seasons.pop();
  await h.launch({ mode: "check" });
  await h.remind({ mode: "run" });
  assert.equal(h.messages.length, 0);
  h.tables.zbowl_seasons.push({ season_key: key, season_year: 2026, entries_lock_at: "2026-12-15T23:00:00Z", published: true, is_practice: false });
  h.games[2].top_from = "missing-feeder";
  const result = await h.launch({ mode: "check" });
  assert.equal(result.ready, false);
  assert.ok(result.issues.some((issue) => issue.includes("valid CFP feeder")));
  assert.ok(result.issues.some((issue) => issue.includes("first eligible kickoff")));
  assert.equal(h.messages.length, 0);
});

test("commissioner-only sync errors include the reason; dry runs, repeat failures and manual imports do not send", async () => {
  const h = harness();
  const { maybeAlertBowlSync } = h.load("sync-zbowl-games/email-alert.ts");
  const input = { mode: "auto", seasonKey: key, detail: "ESPN returned <upstream error>", dryRun: false };
  await maybeAlertBowlSync(h.admin, { ...input, dryRun: true });
  await maybeAlertBowlSync(h.admin, { ...input, mode: "load" });
  assert.equal(h.claims.length, 0);
  await maybeAlertBowlSync(h.admin, input);
  await maybeAlertBowlSync(h.admin, input);
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].to[0].email, "commissioner@example.invalid");
  assert.match(h.messages[0].textContent, /ESPN returned <upstream error>/);
  assert.match(h.messages[0].htmlContent, /ESPN returned &lt;upstream error&gt;/);
  h.time("2026-12-10T04:00:00Z");
  await maybeAlertBowlSync(h.admin, input);
  assert.equal(h.messages.length, 2);
});

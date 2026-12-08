/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { compileFunction } = require("node:vm");
const ts = require("typescript");

const compiled = ts.transpileModule(
  readFileSync(path.join(__dirname, "index.ts"), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

function harness({ pairing = null } = {}) {
  let now = Date.parse("2027-03-14T20:17:00Z");
  let pageStatus = 404;
  let assetStatus = 200;
  const alerts = [];
  const writes = [];
  const officialGames = [
    ["East", "TL", 66], ["South", "BL", 66],
    ["West", "TR", 67], ["Midwest", "BR", 67],
  ].map(([title, position, victorBracketPositionId]) => ({
    round: { roundNumber: 5 }, region: { title, position }, victorBracketPositionId,
  })).concat([66, 67].map((bracketId) => ({ round: { roundNumber: 6 }, bracketId })));

  const admin = {
    from(table) {
      assert.ok(["espn_sync_config", "tournament_region_pairings", "espn_sync_state"].includes(table));
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          return {
            data: table === "espn_sync_config" ? { season_year: 2027 }
              : table === "tournament_region_pairings" ? pairing : null,
            error: null,
          };
        },
        async upsert(row) {
          writes.push({ table, row });
          if (table === "tournament_region_pairings") pairing = row;
          return { error: null };
        },
      };
    },
  };

  async function fetchStub(input, init) {
    const url = new URL(input);
    if (url.hostname === "api.brevo.com") {
      alerts.push(JSON.parse(init.body));
      return Response.json({ messageId: "mock-alert" }, { status: 201 });
    }
    if (url.pathname === "/brackets/basketball-men/d1/2027") {
      return new Response('<script src="/march-madness-live/Bracket.test.js"></script>', { status: pageStatus });
    }
    if (url.pathname === "/march-madness-live/Bracket.test.js") {
      return new Response("dataManager.test.js", { status: assetStatus });
    }
    if (url.pathname === "/march-madness-live/dataManager.test.js") {
      return new Response(`official_bracket_web: '${"a".repeat(64)}'`);
    }
    if (url.pathname === "/mml/2027/configs/prod/v2/appConfig_web.json") {
      return Response.json({ gql: { host: "https://sdataprod.ncaa.com/", season_year: "2026" } });
    }
    if (url.hostname === "sdataprod.ncaa.com") {
      assert.equal(url.searchParams.get("operationName"), "official_bracket_web");
      return Response.json({ data: { mmlContests: officialGames } });
    }
    assert.fail(`Unexpected request: ${url}`);
  }

  const mockedRequire = (specifier) => {
    if (specifier === "@supabase/functions-js/edge-runtime.d.ts") return {};
    assert.equal(specifier, "@supabase/server");
    return { withSupabase: (_, handler) => (req) => handler(req, { supabaseAdmin: admin }) };
  };
  const exports = {};
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  compileFunction(compiled, ["require", "exports", "fetch", "Deno", "Date"])(
    mockedRequire, exports, fetchStub,
    { env: { get: (key) => key === "BREVO_API_KEY" ? "mock-key" : undefined } }, Clock,
  );

  return {
    alerts, writes,
    setPageStatus: (status) => { pageStatus = status; },
    setAssetStatus: (status) => { assetStatus = status; },
    async check({ preview = false } = {}) {
      const request = preview
        ? new Request("http://127.0.0.1/pairings?mode=pairings-preview")
        : new Request("http://127.0.0.1/pairings", {
          method: "POST", body: JSON.stringify({ mode: "pairings" }),
        });
      const response = await exports.default.fetch(request);
      now += 60 * 60 * 1_000;
      return { status: response.status, body: await response.json() };
    },
  };
}

test("hourly bracket-page 404s stay silent until the official bracket appears", async () => {
  const replay = harness();
  for (let attempt = 0; attempt < 3; attempt++) {
    const { status, body } = await replay.check();
    assert.equal(status, 202);
    assert.equal(body.ready, false);
    assert.equal(body.changed, false);
    assert.match(body.message, /has not published the 2027 official bracket/);
  }
  assert.deepEqual(replay.writes, []);
  assert.deepEqual(replay.alerts, []);

  replay.setPageStatus(200);
  const published = await replay.check();
  assert.equal(published.status, 200);
  assert.equal(published.body.changed, true);
  assert.deepEqual(published.body.pairings, { left: ["east", "south"], right: ["west", "midwest"] });
  assert.equal(replay.writes[0].row.pairing_source, "ncaa_official_bracket");
  assert.equal(replay.writes[0].row.source_synced_at, "2027-03-14T23:17:00.000Z");
  assert.deepEqual(replay.alerts, []);
});

test("an official page disappearing after publication still alerts", async () => {
  const replay = harness({ pairing: { pairing_source: "ncaa_official_bracket" } });
  const { status, body } = await replay.check();
  assert.equal(status, 500);
  assert.match(body.error, /bracket page returned HTTP 404/);
  assert.equal(body.alert.status, "sent");
  assert.equal(replay.alerts.length, 1);
});

test("an NCAA asset 404 or a non-404 page failure still alerts", async () => {
  const missingAsset = harness();
  missingAsset.setPageStatus(200);
  missingAsset.setAssetStatus(404);
  const asset = await missingAsset.check();
  assert.equal(asset.status, 500);
  assert.match(asset.body.error, /client asset returned HTTP 404/);
  assert.equal(missingAsset.alerts.length, 1);

  const unavailable = harness();
  unavailable.setPageStatus(503);
  const page = await unavailable.check();
  assert.equal(page.status, 500);
  assert.match(page.body.error, /bracket page returned HTTP 503/);
  assert.equal(unavailable.alerts.length, 1);
});

test("the authenticated preview never writes or alerts, including on failures", async () => {
  const replay = harness();
  const pending = await replay.check({ preview: true });
  assert.equal(pending.status, 202);
  assert.equal(pending.body.preview, true);
  assert.equal(pending.body.ready, false);

  replay.setPageStatus(200);
  const published = await replay.check({ preview: true });
  assert.equal(published.status, 200);
  assert.equal(published.body.ready, true);

  replay.setPageStatus(503);
  const failure = await replay.check({ preview: true });
  assert.equal(failure.status, 500);
  assert.equal(failure.body.alert, undefined);
  assert.deepEqual(replay.writes, []);
  assert.deepEqual(replay.alerts, []);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import * as crypto from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createClient } from "@supabase/supabase-js";
import nextServer from "next/server.js";
import ts from "typescript";

const { NextRequest, NextResponse } = nextServer;

function load(file, imports, globals = {}) {
  const filename = fileURLToPath(new URL("../" + file, import.meta.url));
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const compiledModule = { exports: {} };
  vm.runInNewContext(outputText, {
    module: compiledModule, exports: compiledModule.exports, Request, Response, URL, URLSearchParams, ...globals,
    require(name) {
      if (name.endsWith(".css")) return { default: {} };
      if (name === "lucide-react") return new Proxy({}, { get: (_, icon) => icon });
      assert.ok(name in imports, "Unexpected import: " + name);
      return imports[name];
    },
  });
  return compiledModule.exports;
}

const email = "family@example.test";
const userId = "fixture-account";
const tournamentNavigation = load("src/lib/tournament-navigation.ts", {});
const entryCountdown = load("src/lib/entry-countdown.ts", {});
const recoveryRules = load("src/lib/password-recovery.ts", {});
const authNavigation = load("src/lib/auth-navigation.ts", { "./tournament-navigation": tournamentNavigation });
const bowlRules = load("src/lib/zbowl.ts", {
  "./eastern-game-day": load("src/lib/eastern-game-day.ts", {}),
});
const bracketTypes = load("src/app/bracket/bracket-types.ts", {});
const bracketRules = load("src/app/bracket/bracket-utils.ts", { "./bracket-types": bracketTypes });
const zmmRules = load("src/app/zmm/tournament-utils.ts", {
  "../bracket/bracket-types": bracketTypes,
  "../bracket/bracket-utils": bracketRules,
});
const request = (body) => new Request("https://zmm.example.test/api/auth/recover", {
  method: "POST", body: JSON.stringify(body),
});

test("commissioner search suggests limited partial matches across pages without linking any bracket", async () => {
  const accountId = "b1000000-0000-4000-8000-000000000002";
  const calls = [];
  let commissioner = false;
  const directory = [
    ...Array.from({ length: 100 }, (_, index) => ({
      id: `other-${index}`, email: `group${index}@example.test`, username: `group${index}`,
    })),
    { id: "substring", email: "myfamily@example.test", username: "relative" },
    { id: "prefix", email: "other@example.test", username: "familyhelper" },
    { id: "pending", email: "pending@example.test" },
    { id: accountId, email, username: "familyplayer" },
  ];
  const { POST } = load("src/app/api/commissioner/payments/route.ts", {
    "next/server": { NextResponse },
    "@/lib/commissioner": { isCommissionerUser: () => commissioner },
    "@/lib/supabase-server": {
      getServerAuthClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: userId } } }) } }),
      getSupabaseAdmin: () => ({
        auth: { admin: {
          async listUsers({ page, perPage }) {
            calls.push(["listUsers", page]);
            return { data: { users: directory.slice((page - 1) * perPage, page * perPage) } };
          },
          getUserById: async () => ({ data: { user: { email } } }),
        } },
        from(table) {
          assert.equal(table, "profiles");
          return { select: () => ({ in: async (column, ids) => {
            assert.equal(column, "user_id");
            return { data: directory.filter((u) => u.username && ids.includes(u.id))
              .map((u) => ({ user_id: u.id, username: u.username })) };
          } }) };
        },
      }),
    },
  });
  const call = (query, token = "fixture") => POST(new Request(
    "https://zmm.example.test/api/commissioner/payments?pool=z-bowl", {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: JSON.stringify({ query }),
    },
  ));

  assert.equal((await call(email, "")).status, 401);
  assert.equal((await call(email)).status, 403);
  assert.deepEqual(calls, []);
  commissioner = true;
  assert.equal((await call("f")).status, 400);
  assert.deepEqual(calls, []);
  assert.deepEqual(await (await call("pending")).json(), { accounts: [] });
  assert.deepEqual(calls.splice(0), [["listUsers", 1], ["listUsers", 2]]);
  const result = await call(" FAMILY@EXAMPLE.TEST ");
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  const { accounts } = await result.json();
  assert.deepEqual(accounts[0], { id: accountId, username: "familyplayer", email });
  assert.deepEqual(accounts.map((account) => account.id), [accountId, "substring"]);
  const ids = async (query) => (await (await call(query)).json()).accounts.map((account) => account.id);
  assert.deepEqual(await ids("family"), ["prefix", accountId, "substring"]);
  assert.deepEqual(await ids(" @Family "), ["prefix", accountId]);
  assert.deepEqual(await ids("mily@exa"), [accountId, "substring"]);
  assert.equal((await ids("group")).length, 8);
});

test("only the commissioner can confirm a link or transfer from the expected owner", async () => {
  const bracketId = "b1000000-0000-4000-8000-000000000001";
  const accountId = "b1000000-0000-4000-8000-000000000002";
  const formerOwnerId = "b1000000-0000-4000-8000-000000000003";
  const calls = [];
  let commissioner = false;
  let assigned = false;
  let lookupFound = true;
  const { PUT } = load("src/app/api/commissioner/payments/route.ts", {
    "next/server": { NextResponse },
    "@/lib/commissioner": { isCommissionerUser: () => commissioner },
    "@/lib/supabase-server": {
      getServerAuthClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: userId } } }) } }),
      getSupabaseAdmin: () => ({
        auth: { admin: { getUserById: async () => ({ data: { user: { email } } }) } },
        from(table) {
          calls.push(["from", table]);
          const chain = {
            select: () => chain,
            eq: (...args) => { calls.push(["eq", ...args]); return chain; },
            is: (...args) => { calls.push(["is", ...args]); return chain; },
            update: (data) => { calls.push(["update", Object.entries(data)]); return chain; },
            maybeSingle: async () => table === "profiles"
              ? { data: lookupFound ? { user_id: accountId, username: "familyplayer" } : null }
              : { data: assigned ? null : { id: bracketId, is_primary: true } },
          };
          return chain;
        },
      }),
    },
  });

  const confirmed = { bracketId, accountId, expectedOwnerId: null, username: "familyplayer", email };
  const call = (pool = "zmm", token = "fixture", body = confirmed) => PUT(new Request(
    `https://zmm.example.test/api/commissioner/payments?pool=${pool}`, {
      method: "PUT",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: JSON.stringify(body),
    },
  ));

  assert.equal((await call("zmm", "")).status, 401);
  assert.equal((await call()).status, 403);
  assert.deepEqual(calls, []);
  commissioner = true;
  assert.equal((await call("zmm", "fixture", { bracketId, username: "familyplayer" })).status, 400);
  assert.deepEqual(calls, []);
  assert.equal((await call("zmm", "fixture", { ...confirmed, expectedOwnerId: accountId })).status, 409);
  assert.deepEqual(calls, []);
  lookupFound = false;
  assert.equal((await call()).status, 409);
  assert.ok(calls.every((call) => call[0] !== "update"));
  lookupFound = true;
  for (const changed of [{ email: "old@example.test" }, { username: "oldusername" }]) {
    assert.equal((await call("zmm", "fixture", { ...confirmed, ...changed })).status, 409);
    assert.ok(calls.every((call) => call[0] !== "update"));
  }
  for (const [pool, table] of [["zmm", "brackets"], ["z-bowl", "zbowl_entries"]]) {
    calls.length = 0;
    const response = await call(pool);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal((await response.json()).username, "familyplayer");
    assert.deepEqual(calls, [
      ["from", "profiles"], ["eq", "user_id", accountId],
      ["from", table], ["update", [["user_id", accountId]]],
      ["eq", "id", bracketId], ["is", "user_id", null],
    ]);
    calls.length = 0;
    assert.equal((await call(pool, "fixture", { ...confirmed, expectedOwnerId: formerOwnerId })).status, 200);
    assert.deepEqual(calls, [
      ["from", "profiles"], ["eq", "user_id", accountId],
      ["from", table], ["update", [["user_id", accountId]]],
      ["eq", "id", bracketId], ["eq", "user_id", formerOwnerId],
    ]);
  }
  assigned = true;
  assert.equal((await call()).status, 409);
});

test("commissioner unlink and delete are separate actions scoped to one expected bracket", async () => {
  const bracketId = "b1000000-0000-4000-8000-000000000001";
  const expectedOwnerId = "b1000000-0000-4000-8000-000000000002";
  const calls = [];
  let isCommissioner = false;
  let changed = false;
  const { DELETE } = load("src/app/api/commissioner/payments/route.ts", {
    "next/server": { NextResponse },
    "@/lib/commissioner": { isCommissionerUser: () => isCommissioner },
    "@/lib/supabase-server": {
      getServerAuthClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: userId } } }) } }),
      getSupabaseAdmin: () => ({
        from(table) {
          calls.push(["from", table]);
          const chain = {
            update: (data) => { calls.push(["update", Object.entries(data)]); return chain; },
            delete: () => { calls.push(["delete"]); return chain; },
            eq: (...args) => { calls.push(["eq", ...args]); return chain; },
            is: (...args) => { calls.push(["is", ...args]); return chain; },
            select: () => chain,
            maybeSingle: async () => ({ data: changed ? null : { id: bracketId } }),
          };
          return chain;
        },
      }),
    },
  });
  const unlink = { action: "unlink", bracketId, expectedOwnerId };
  const call = (pool = "zmm", body = unlink, token = "fixture") =>
    DELETE(new Request(`https://zmm.example.test/api/commissioner/payments?pool=${pool}`, {
      method: "DELETE",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: JSON.stringify(body),
    }));

  assert.equal((await call("zmm", unlink, "")).status, 401);
  assert.equal((await call()).status, 403);
  isCommissioner = true;
  assert.equal((await call("zmm", { bracketId, expectedOwnerId })).status, 400);
  assert.equal((await call("zmm", { ...unlink, expectedOwnerId: null })).status, 400);
  assert.equal((await call("zmm", { ...unlink, action: "delete-bracket", expectedOwnerId: undefined })).status, 400);
  assert.deepEqual(calls, []);
  for (const [pool, table] of [["zmm", "brackets"], ["z-bowl", "zbowl_entries"]]) {
    const response = await call(pool);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { unlinked: true });
    assert.deepEqual(calls.splice(0), [
      ["from", table], ["update", [["user_id", null]]],
      ["eq", "id", bracketId], ["eq", "user_id", expectedOwnerId],
    ]);
    for (const linkedId of [expectedOwnerId, null]) {
      const removal = await call(pool, { action: "delete-bracket", bracketId, expectedOwnerId: linkedId });
      assert.deepEqual(await removal.json(), { deleted: true });
      assert.deepEqual(calls.splice(0), [
        ["from", table], ["delete"], ["eq", "id", bracketId],
        linkedId ? ["eq", "user_id", linkedId] : ["is", "user_id", null],
      ]);
    }
  }
  changed = true;
  assert.equal((await call()).status, 409);
});

test("entry countdowns show seconds with days remaining and round up to the cutoff", () => {
  const { formatEntryCountdown } = entryCountdown;
  assert.equal(formatEntryCountdown(90_061_000), "1d 1h 1m 01s");
  assert.equal(formatEntryCountdown(3_600_000), "1h 0m 00s");
  assert.equal(formatEntryCountdown(59_000), "0m 59s");
  assert.equal(formatEntryCountdown(1), "0m 01s");
  assert.equal(formatEntryCountdown(0), "0m 00s");
  assert.equal(formatEntryCountdown(-1_000), "0m 00s");
});

function recoveryFixture(result, configured = true) {
  const calls = [];
  const { POST } = load("src/app/api/auth/recover/route.ts", {
    "next/server": { NextResponse },
    "@/lib/supabase-server": {
      RECOVERY_COOKIE: "zmm-recovery-proof",
      recoveryCookieOptions: () => ({
        httpOnly: true, secure: true, sameSite: "strict", path: "/api/auth/recover",
      }),
      createPasswordRecoveryClient: () => configured ? {
        issueProof: () => "fixture-opaque-proof",
        auth: { resetPasswordForEmail: async (...args) => {
          calls.push(args);
          return result;
        } },
      } : null,
    },
  }, { console: { error() {} } });
  return { POST, calls };
}

test("recovery uses the submitted email directly and doesn't require an admin lookup", async () => {
  const { POST, calls } = recoveryFixture({ error: null });
  const res = await POST(request({ email: "  FAMILY@EXAMPLE.TEST  " }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(res.headers.get("set-cookie"), /HttpOnly/i);
  assert.match(res.headers.get("set-cookie"), /Path=\/api\/auth\/recover/i);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [[email, {
    redirectTo: "https://zmm.example.test/reset-password",
  }]]);
});

test("recovery hides provider errors and no longer treats a username as an email", async () => {
  const { POST, calls } = recoveryFixture({ error: { message: "Account not found" } });
  const unknown = await POST(request({ email: "unknown@example.test" }));
  for (const invalid of [{ username: "familyplayer" }, { email: "familyplayer" }, null]) {
    const res = await POST(request(invalid));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { message: "If that account exists, a reset link will be sent." });
  }
  assert.equal(unknown.status, 200);
  assert.deepEqual(await unknown.json(), { message: "If that account exists, a reset link will be sent." });
  assert.equal(calls.length, 1);
});

test("an address containing a plus sign is treated like any other email, not rewritten", async () => {
  const { POST, calls } = recoveryFixture({ error: null });
  await POST(request({ email: "family+tag@example.test" }));
  assert.equal(calls[0][0], "family+tag@example.test");
});

function renderWithHooks(file, imports, globals = {}, exportName = "default") {
  const state = [], refs = [], effects = [], deps = [], cleanups = [];
  let stateIndex, refIndex, effectIndex;
  const jsx = (type, props) => ({ type, props });
  const react = {
    useState(initial) {
      const i = stateIndex++;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], (value) => { state[i] = typeof value === "function" ? value(state[i]) : value; }];
    },
    useEffect(fn, nextDeps) {
      const i = effectIndex++;
      if (!deps[i] || nextDeps.some((value, n) => value !== deps[i][n])) {
        deps[i] = nextDeps;
        effects.push(() => {
          cleanups[i]?.();
          cleanups[i] = fn();
        });
      }
    },
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useSyncExternalStore: (_, getSnapshot) => getSnapshot(),
    useRef(initial) {
      const i = refIndex++;
      return refs[i] ??= { current: initial };
    },
    useEffectEvent(fn) {
      const event = react.useRef(fn);
      event.current = fn;
      return (...args) => event.current(...args);
    },
  };
  const Component = load(file, {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "next/image": { default: "image" },
    "next/link": { default: "link" },
    "@/components/game-branding": { ZeronaGamesLogo: "zerona-games-logo", ZmmHeaderBrand: "zmm-header-brand" },
    "@/lib/auth-navigation": authNavigation,
    "@/lib/season-landing": {},
    "@/lib/tournament-navigation": tournamentNavigation,
    "@/lib/use-pick-autosave": load("src/lib/use-pick-autosave.ts", { react }, globals),
    ...imports,
  }, globals)[exportName];
  return {
    render(props) { stateIndex = refIndex = effectIndex = 0; return Component(props); },
    async runEffects() {
      effects.splice(0).forEach((fn) => fn());
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

function fakePickTimers() {
  let id = 0;
  const pending = new Map();
  return {
    pending,
    setTimeout(fn, delay) { pending.set(++id, { fn, delay }); return id; },
    clearTimeout(key) { pending.delete(key); },
    fire(delay) {
      const next = [...pending].find(([, timer]) => timer.delay === delay);
      assert.ok(next, `expected timeout ${delay}ms`);
      pending.delete(next[0]);
      next[1].fn();
    },
  };
}

test("autosave debounces edits, serializes writes, and stops scheduling at cutoff", async () => {
  const window = fakePickTimers();
  let now = Date.parse("2026-12-08T18:00:00Z");
  const deadline = new Date(now + 5_000).toISOString();
  const calls = [];
  const ui = renderWithHooks("src/lib/use-pick-autosave.ts", {}, {
    window, Date: class extends Date { static now() { return now; } },
  }, "usePickAutosave");
  const render = async (revision, enabled = true) => {
    const api = ui.render({ revision, enabled, deadline, async save() {
      assert.equal(api.begin(), true);
      assert.equal(api.begin(), false);
      calls.push(revision);
      api.end();
    } });
    await ui.runEffects();
  };
  await render(0, false);
  assert.equal(window.pending.size, 0);
  await render(1);
  const canceled = [...window.pending.values()][0];
  await render(2);
  canceled.fn();
  assert.deepEqual(calls, [], "a stale timeout must not save either revision");
  assert.equal(window.pending.size, 1);
  window.fire(1_000);
  assert.deepEqual(calls, [2]);
  await render(2, false);
  await render(2);
  assert.equal(window.pending.size, 0, "do not keep retrying the same failed revision");
  now = Date.parse(deadline) - 750;
  await render(3);
  assert.equal([...window.pending.values()][0].delay, 250);
  now = Date.parse(deadline);
  window.fire(250);
  assert.deepEqual(calls, [2], "even a delayed timer must not write at cutoff");
  await render(4);
  assert.equal(window.pending.size, 0);
});

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree?.props) return [];
  return [tree, ...nodes(tree.props.children)];
}

test("the Tournament Central countdown disappears at cutoff and stops ticking", async () => {
  let now = Date.parse("2026-12-07T07:00:00Z");
  let timerId = 0;
  let expires = 0;
  const timers = new Map();
  const listeners = new Map();
  const ui = renderWithHooks("src/components/entry-deadline-countdown.tsx", {
    "@/lib/entry-countdown": entryCountdown,
  }, {
    Date: { now: () => now, parse: Date.parse },
    window: {
      setTimeout(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
      clearTimeout(id) { timers.delete(id); },
    },
    document: {
      addEventListener(name, fn) { listeners.set(name, fn); },
      removeEventListener(name) { listeners.delete(name); },
    },
  });
  const props = { deadline: "2026-12-07T07:00:02Z", onExpire: () => { expires++; } };
  const currentLabel = () => nodes(ui.render(props)).find((node) => node.type === "strong")?.props.children;
  assert.equal(currentLabel(), "0m 02s");
  await ui.runEffects();
  const advance = () => {
    const [{ fn, delay }] = timers.values();
    now += delay;
    fn();
  };
  advance();
  assert.equal(currentLabel(), "0m 01s");
  advance();
  assert.equal(ui.render(props), null);
  assert.equal(expires, 1);
  assert.equal(timers.size, 0);
  assert.equal(listeners.size, 0);
});

test("Z-Bowl cards show live and final scores without assigning real scores to projected picks", () => {
  const jsx = (type, props) => ({ type, props });
  const { BowlResultCard } = load("src/app/bowl-games/bowl-games-result-card.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "@/lib/zbowl": bowlRules,
    "../zmm/overflow-name": { OverflowName: "overflow-name" },
  });
  const top = { id: "1", name: "Top Team", seed: 1 };
  const bottom = { id: "2", name: "Bottom Team" };
  const game = { title: "Test Bowl", status: "live", top_score: 17, bottom_score: 0,
    period: 3, clock: "6:42", kickoff_at: "2026-12-07T07:00:00Z" };
  const render = (overrides = {}, props = {}) => nodes(BowlResultCard({
    matchup: { game: { ...game, ...overrides }, top, bottom, winner: top }, ...props,
  }));
  const textValues = (card) => card.map((node) => node.props.children);
  const scores = (card) => card.filter((node) => node.type === "b" &&
    [17, 0].includes(node.props.children)).map((node) => node.props.children);

  assert.ok(textValues(render()).includes("Live · Q3 · 6:42"));
  assert.ok(textValues(render({ period: 6, clock: null })).includes("Live · 2OT"));
  assert.deepEqual(scores(render()), [17, 0]);
  assert.ok(textValues(render({ status: "final" })).includes("Final"));
  assert.deepEqual(scores(render({ status: "final" })), [17, 0]);
  assert.deepEqual(scores(render({ status: "scheduled" })), []);
  assert.deepEqual(scores(render({}, { playerBracket: true })), []);

  const pending = nodes(BowlResultCard({ compact: true, inSpreadsheet: true, showGameDetails: false,
    matchup: { game: { ...game, status: "scheduled" }, top, bottom: { id: "tbd", name: "TBD", seed: 2 } },
  }));
  const pendingRows = pending.filter((node) => node.props["data-seeded"] !== undefined);
  assert.equal(pendingRows.length, 2);
  assert.deepEqual(pending.filter((node) => node.type === "overflow-name").map((node) => node.props.text), ["Top Team"]);
  assert.ok(pendingRows[1].props.children.every((child) => child == null || child === false));
  assert.ok(pending.some((node) => node.type === "span" && node.props.children === "TBD"));
  assert.ok(textValues(render({ status: "scheduled" }, { compact: true, inSpreadsheet: true })).includes("Dec 7, 2:00 AM EST"));
});

test("ZMM spreadsheet and results show TBD for unscheduled games and keep unknown team rows blank", () => {
  const jsx = (type, props) => ({ type, props });
  for (const [file, expectedCards] of [["spreadsheet/page.tsx", 1], ["tournament-bracket-canvas.tsx", 2], ["mobile-tournament-bracket.tsx", 1]]) {
    const source = fs.readFileSync(new URL(`../src/app/zmm/${file}`, import.meta.url), "utf8");
    assert.equal(source.match(/<MasterGameCard\b(?:(?!<MasterGameCard)[\s\S])*?\bhideTbdTeamNames\b\s+unscheduledText="TBD"/g)?.length, expectedCards);
  }
  const { MasterGameCard } = load("src/app/zmm/tournament-bracket-canvas.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "./overflow-name": { OverflowName: "overflow-name" },
    "./tournament-utils": zmmRules,
  });
  const props = { matchupId: "championship", roundNumber: 6, teamOrder: new Map(), hideTbdTeamNames: true };
  const card = nodes(MasterGameCard({ ...props, unscheduledText: "TBD" }));
  const names = card.filter((node) => node.type === "strong");
  assert.equal(names.length, 2);
  assert.ok(names.every((node) => node.props.children === null));
  assert.ok(card.filter((node) => node.type === "b").every((node) => node.props.children === null));
  const hasTbd = (card) => card.some((node) => node.type === "span" && Array.isArray(node.props.children) && node.props.children.includes("TBD"));
  assert.equal(hasTbd(card), true);
  assert.equal(hasTbd(nodes(MasterGameCard(props))), false);
});

test("ZMM releases the tipoff and broadcast only once the actual feeder winners match", () => {
  const labels = ["Round of 64", "Round of 32", "Sweet 16", "Elite Eight", "Final Four", "Championship"];
  const codes = ["ROUND_OF_64", "ROUND_OF_32", "SWEET_16", "ELITE_8", "FINAL_FOUR", "CHAMPIONSHIP"];
  const regionGames = bracketTypes.REGIONS.flatMap((region) => {
    const seeds = [1, 16, 8, 9, 5, 12, 4, 13, 6, 11, 3, 14, 7, 10, 2, 15];
    return Array.from({ length: 4 }, (_, depth) => {
      const stride = 2 ** depth;
      return Array.from({ length: 8 / stride }, (_, i) => ({
        espn_event_id: `${region}-${depth + 1}-${i}`,
        region, round_number: depth + 1, round_code: codes[depth],
        starts_at: "2026-03-20T00:00:00Z", status_state: "post", completed: true,
        broadcast: "ESPN", home_score: 80, away_score: 70, home_winner: true, away_winner: false,
        home_team_id: `${region}:${seeds[i * 2 * stride]}`, home_team_seed: seeds[i * 2 * stride],
        away_team_id: `${region}:${seeds[(i * 2 + 1) * stride]}`, away_team_seed: seeds[(i * 2 + 1) * stride],
        home_team_name: `${region} ${labels[depth]} home`, away_team_name: `${region} ${labels[depth]} away`,
      }));
    }).flat();
  });
  const endGame = (id, round, home, away) => ({
    espn_event_id: id, region: null, round_number: round, round_code: codes[round - 1],
    starts_at: "2026-04-06T21:00:00Z", status_state: "pre", completed: false,
    broadcast: "CBS", home_score: null, away_score: null, home_winner: false, away_winner: false,
    home_team_id: `${home}:1`, away_team_id: `${away}:1`, home_team_seed: 1, away_team_seed: 1,
    home_team_name: `${home} winner`, away_team_name: `${away} winner`,
  });
  const left = endGame("semifinal-left", 5, "east", "south");
  const right = endGame("semifinal-right", 5, "west", "midwest");
  const title = endGame("title", 6, "east", "west");
  const all = [...regionGames, left, right, title];
  const model = bracketRules.buildTournamentModel(all, 2026, {
    season_year: 2026, left_top_region: "east", left_bottom_region: "south",
    right_top_region: "west", right_bottom_region: "midwest",
  });
  assert.ok(model);
  const next = { ...regionGames.find(({ espn_event_id }) => espn_event_id === "east-2-0"), completed: false, status_state: "pre" };
  const r64 = regionGames.filter(({ round_number }) => round_number === 1);
  const incomplete = r64.map((game) => game.espn_event_id === "east-1-1" ? { ...game, completed: false } : game);
  const { getConfirmedTournamentGameIds: confirmed, showTournamentGameDetails: canShow } = zmmRules;
  const blocked = confirmed(model, [...incomplete, next]);
  const unlocked = confirmed(model, [...r64, next]);
  assert.equal(canShow(next, blocked), false);
  assert.equal(canShow(next, unlocked), true);
  assert.equal(confirmed(model, [...r64, { ...next, away_team_id: "east:9" }]).has(next.espn_event_id), false);
  assert.equal(confirmed(model, [...r64, { ...next, away_team_name: "TBD" }]).has(next.espn_event_id), false);
  assert.equal(canShow({ ...r64[0], status_state: "pre", completed: false }, blocked), true);
  assert.equal(canShow({ ...next, status_state: "in" }, blocked), true);
  assert.equal(canShow({ ...next, status_state: "post", completed: true }, blocked), true);
  assert.equal(confirmed(model, all).has(left.espn_event_id), true);
  assert.equal(confirmed(model, all).has(title.espn_event_id), false);
  const final = (game) => ({ ...game, completed: true, status_state: "post", home_winner: true });
  assert.equal(confirmed(model, [...regionGames, final(left), right, title]).has(title.espn_event_id), false);
  assert.equal(confirmed(model, [...regionGames, final(left), final(right), title]).has(title.espn_event_id), true);

  const jsx = (type, props) => ({ type, props });
  const { MasterGameCard } = load("src/app/zmm/tournament-bracket-canvas.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "./overflow-name": { OverflowName: "overflow-name" },
    "./tournament-utils": zmmRules,
  });
  const props = { game: next, roundNumber: 2, teamOrder: new Map(), unscheduledText: "TBD", hideTbdTeamNames: true };
  const pending = JSON.stringify(MasterGameCard({ ...props, confirmedGameIds: blocked }));
  const visible = JSON.stringify(MasterGameCard({ ...props, confirmedGameIds: unlocked }));
  assert.match(pending, /TBD/);
  assert.doesNotMatch(pending, /ESPN|Mar 19/);
  assert.match(visible, /ESPN/);
  assert.match(visible, /Mar 19/);
});

test("Z-Bowl playoff results use TBD only until the schedule can be shown", () => {
  const jsx = (type, props) => ({ type, props });
  const zbowl = bowlRules;
  const { BowlResultCard } = load("src/app/bowl-games/bowl-games-result-card.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "@/lib/zbowl": zbowl,
    "../zmm/overflow-name": { OverflowName: "overflow-name" },
  });
  const { PlayoffBracket } = load("src/app/bowl-games/playoff-bracket.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    react: { useMemo: (fn) => fn() },
    "@/lib/zbowl": zbowl,
    "../bracket/use-mobile-round-motion": {},
    "./bowl-games-result-card": { BowlResultCard },
  });
  const title = "Test Championship";
  function renderStatus(status, confirmed = false) {
    const game = { game_key: "final", title, round_number: 4, is_championship: true, kickoff_at: "2026-12-07T07:00:00Z", status };
    const matchup = { game, top: null, bottom: null, winner: null };
    const bracket = PlayoffBracket({ matchups: [matchup], results: true, confirmedMatchups: new Set(confirmed ? [game.game_key] : []) });
    const { type: PickCard, props } = nodes(bracket).find((node) => node.props.matchup === matchup);
    const card = PickCard(props).props.children;
    return nodes(card.type(card.props)).filter((node) => node.type === "span").map((node) => node.props.children);
  }
  assert.deepEqual(renderStatus("scheduled"), ["TBD"]);
  assert.deepEqual(renderStatus("scheduled", true), ["Dec 7, 2:00 AM EST"]);
  assert.deepEqual(renderStatus("final"), ["Final"]);
});

test("Z-Bowl keeps the picks shortcut out of the tournament headers", () => {
  const jsx = (type, props) => ({ type, props });
  const { BowlGamesHeader } = load("src/app/bowl-games/bowl-games-header.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "next/image": { default: "image" },
    "next/link": { default: "link" },
    "@/components/game-branding": { GameHeaderBrand: "game-brand" },
    "@/lib/tournament-navigation": tournamentNavigation,
    "../zmm/account-menu": { AccountMenu: "account-menu" },
    "../zmm/view-switcher": { TournamentViewSwitcher: "views" },
  });
  for (const view of ["central", "history", "spreadsheet"]) {
    const header = nodes(BowlGamesHeader({ username: "familyplayer", view, onSignOut() {} }));
    assert.ok(!header.some((node) => node.props.href === "/bowl-game-selection"));
  }
  for (const [view, href] of [
    ["central", "/z-bowl/history"], ["spreadsheet", "/z-bowl/spreadsheet?season=2025"],
  ]) {
    const board = nodes(BowlGamesHeader({ username: "familyplayer", view,
      historyHref: href, onSignOut() {} }));
    const menu = board.find((node) => node.type === "account-menu");
    assert.equal(menu.props.historyShortcutVisible, true);
    assert.equal(menu.props.historyHref, href);
    assert.ok(!board.some((node) => node.props.href === href));
  }
  const archive = nodes(BowlGamesHeader({ username: "familyplayer", view: "spreadsheet", archiveYear: 2025,
    isCommissioner: true, spreadsheetAvailable: true, onSignOut() {} }));
  const views = archive.find((node) => node.type === "views").props;
  assert.equal(views.bracketsHref, "/z-bowl/history?season=2025");
  assert.equal(views.spreadsheetHref, "/z-bowl/spreadsheet?season=2025");
  assert.equal(archive.find((node) => node.type === "account-menu").props.historyShortcutVisible, false);
  assert.ok(archive.some((node) => node.props.href === "/z-bowl/commissioner?returnTo=%2Fz-bowl%2Fspreadsheet%3Fseason%3D2025"));
});

test("Z-Bowl picks respect the cutoff, delete only extras, and show the right save confirmation", async (t) => {
  const deadline = "2026-12-07T07:00:00Z";
  const end = Date.parse(deadline);
  function setup(start, savedEntries = [], { games = [], practice = false, approved = true, saveError = false, startingScreen = "brackets", deferFirstInsert = false } = {}) {
    const season = { entries_lock_at: deadline, season_key: "replay", is_practice: practice, picks_approved: approved };
    let now = start;
    let tick;
    let departure;
    let acceptDelete = false;
    let allowDelete = false;
    const redirects = [];
    const deletes = [];
    const writes = [];
    const timers = fakePickTimers();
    let finishInsert;
    const client = {
      auth: { getUser: async () => ({ data: { user: { id: userId } } }) },
      from(table) {
        return {
          select() { return this; }, eq() { return this; },
          maybeSingle: async () => ({ data: { username: "familyplayer" } }),
          order() {
            assert.equal(table, "zbowl_entries");
            return this;
          },
          then(resolve) { return resolve({ data: savedEntries }); },
          insert(values) {
            assert.equal(table, "zbowl_entries");
            writes.push({ kind: "insert", values });
            const result = { error: null, data: { ...values, id: "saved" } };
            return {
              select() { return this; },
              single: async () => saveError
                ? { error: { message: "fixture save failed" }, data: null }
                : deferFirstInsert ? await new Promise((resolve) => { finishInsert = () => resolve(result); }) : result,
            };
          },
          update(values) {
            assert.equal(table, "zbowl_entries");
            writes.push({ kind: "update", values });
            return {
              eq(column, id) { assert.equal(column, "id"); assert.equal(id, "saved"); return this; },
              select() { return this; },
              single: async () => ({ error: null, data: { ...values, id: "saved" } }),
            };
          },
          delete() {
            assert.equal(table, "zbowl_entries");
            const filters = {};
            deletes.push(filters);
            return {
              eq(column, value) { filters[column] = value; return this; },
              select() { return this; },
              maybeSingle: async () => ({ data: allowDelete ? { id: filters.id } : null }),
            };
          },
        };
      },
    };
    const route = { replace: (path) => redirects.push(path) };
    const preference = load("src/lib/tournament-preference.ts", { "./tournament-navigation": tournamentNavigation }, {
      window: { localStorage: { getItem: (key) => key === "zbowl:starting-screen" ? startingScreen : null } },
    });
    const ui = renderWithHooks("src/app/bowl-games/bowl-games-picks.tsx", {
      "next/navigation": { useRouter: () => route },
      "react-dom": { flushSync: (fn) => fn() },
      "@/components/game-loading-screen": { GameLoadingScreen: "game-loading" },
      "@/lib/commissioner": { isCommissionerUser: () => false },
      "@/lib/entry-countdown": entryCountdown,
      "@/lib/supabase": { supabase: client },
      "@/lib/tournament-preference": preference,
      "@/lib/zbowl": bowlRules,
      "./bowl-games-data": {
        currentBowlSeason: async () => ({ data: season }),
        bowlSeasonGames: async () => ({ data: games }),
      },
      "./bowl-games-header": { BowlGamesHeader: "bowl-header" },
      "./playoff-bracket": { PlayoffBracket: "playoff-bracket" },
      "./printable-bowl-bracket": { PrintableBowlBracket: "printable-bowl-bracket" },
      "../bracket/print-bracket-dialog": { PrintBracketDialog: "print-dialog" },
    }, {
      Date: class extends Date { static now() { return now; } },
      window: {
        setInterval(fn) { tick = fn; return 1; },
        clearInterval() {},
        setTimeout(fn, delay) {
          if (delay === 2_000) departure = fn;
          return timers.setTimeout(fn, delay);
        },
        clearTimeout: timers.clearTimeout,
        addEventListener() {},
        removeEventListener() {},
        confirm: () => acceptDelete,
      },
      document: { addEventListener() {}, removeEventListener() {} },
    });
    return {
      ...ui, redirects,
      deletes, writes, timers,
      finishInsert() { finishInsert(); },
      confirmDeletes() { acceptDelete = true; },
      allowDeletes() { allowDelete = true; },
      reachCutoff() { now = end; tick(); },
      finishRedirect() { departure(); },
    };
  }

  const oldLink = setup(end);
  oldLink.render();
  await oldLink.runEffects();
  assert.deepEqual(oldLink.redirects, ["/z-bowl"]);

  const editing = setup(end - 1_000);
  editing.render();
  await editing.runEffects();
  assert.ok(nodes(editing.render()).some((node) => node.props["aria-label"] === "Save picks"));
  await editing.runEffects();
  editing.reachCutoff();
  assert.ok(nodes(editing.render()).some((node) => node.props.role === "status"));
  assert.equal(nodes(editing.render()).some((node) => node.props["aria-label"] === "Save picks"), false);
  await editing.runEffects();
  editing.finishRedirect();
  assert.deepEqual(editing.redirects, ["/z-bowl"]);

  await t.test("spreadsheet preference is honored at cutoff and when opening an already-locked editor", async () => {
    const preferences = { startingScreen: "spreadsheet" };
    const alreadyLocked = setup(end, [], preferences);
    alreadyLocked.render();
    await alreadyLocked.runEffects();
    assert.deepEqual(alreadyLocked.redirects, ["/z-bowl?start=1"]);

    const open = setup(end - 1_000, [], preferences);
    open.render();
    await open.runEffects();
    open.render();
    await open.runEffects();
    open.reachCutoff();
    open.render();
    await open.runEffects();
    open.finishRedirect();
    assert.deepEqual(open.redirects, ["/z-bowl?start=1"]);
  });

  const family = setup(end - 2_000, [
    { id: "primary", display_name: "Alex", picks: {}, tiebreaker_total: null },
    { id: "extra", display_name: "Morgan", picks: {}, tiebreaker_total: null },
  ]);
  family.render();
  await family.runEffects();
  const control = (label) => nodes(family.render()).find(({ props }) => props["aria-label"] === label);
  assert.equal(control("Delete Alex bracket"), undefined);
  control("Choose a family bracket").props.onChange({ target: { value: "extra" } });
  await control("Delete Morgan bracket").props.onClick();
  assert.equal(family.deletes.length, 0, "cancelling must not issue a delete");
  family.confirmDeletes();
  await control("Delete Morgan bracket").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(control("Choose a family bracket").props.value, "extra", "a denied delete must leave the entry selected");
  family.allowDeletes();
  await control("Delete Morgan bracket").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(family.deletes, [
    { id: "extra", season_key: "replay" },
    { id: "extra", season_key: "replay" },
  ]);
  assert.equal(control("Choose a family bracket").props.value, "primary");
  assert.equal(control("Delete Alex bracket"), undefined);
  assert.equal(nodes(family.render()).some(({ type, props }) => type === "option" && props.value === "extra"), false);

  const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/zbowl-2025-practice.json", import.meta.url)));
  const game = { ...fixture.games[0], kickoff_at: deadline, status: "scheduled" };
  await t.test("autosave creates the first draft, preserves a later edit, and saves an undone pick as incomplete", async () => {
    const editor = setup(end - 10_000, [], { games: [game], deferFirstInsert: true });
    editor.render();
    await editor.runEffects();
    const find = (predicate) => nodes(editor.render()).find(predicate);
    find(({ type, props }) => type === "button" && String(props.children).startsWith("Playoff Bracket")).props.onClick();
    const playoff = () => find(({ type }) => type === "playoff-bracket").props;
    await editor.runEffects();
    assert.equal(editor.timers.pending.size, 0, "opening the editor must not create a bracket");
    playoff().onPick(game.game_key, game.top_team.id);
    playoff().onTiebreakChange("45");
    playoff();
    await editor.runEffects();
    editor.timers.fire(1_000);
    assert.deepEqual(editor.writes.map(({ kind }) => kind), ["insert"]);
    assert.equal(editor.writes[0].values.tiebreaker_total, 45);
    playoff().onTiebreakChange("51");
    editor.finishInsert();
    await editor.runEffects();
    assert.equal(playoff().tiebreak, "51");
    assert.ok(find(({ props }) => props.role === "status" && props.children === "Unsaved changes"));
    assert.equal(find(({ props }) => props.href === "https://venmo.com/u/Luke-Zerona"), undefined);
    await editor.runEffects();
    editor.timers.fire(1_000);
    await editor.runEffects();
    assert.equal(editor.writes[1].kind, "update");
    assert.equal(editor.writes[1].values.tiebreaker_total, 51);
    assert.ok(find(({ props }) => props.href === "https://venmo.com/u/Luke-Zerona"));
    playoff().onPick(game.game_key, game.top_team.id);
    playoff();
    await editor.runEffects();
    editor.timers.fire(1_000);
    await editor.runEffects();
    assert.equal(Object.keys(editor.writes[2].values.picks).length, 0);
    assert.ok(find(({ props }) => props.role === "status" && props.children === "Saved · Incomplete"));
    assert.equal(find(({ props }) => props.href === "https://venmo.com/u/Luke-Zerona"), undefined);
  });
  for (const scenario of [
    { title: "a complete official bracket links to Venmo", complete: true, showPayment: true },
    { title: "an incomplete draft only warns about missing picks", complete: false },
    { title: "a practice bracket does not ask for real payment", complete: true, practice: true },
    { title: "a failed save does not show the payment reminder", complete: true, saveError: true },
  ]) {
    await t.test(scenario.title, async () => {
      const editor = setup(end - 1_000, [], { games: [game], ...scenario });
      editor.render();
      await editor.runEffects();
      const find = (predicate) => nodes(editor.render()).find(predicate);
      if (scenario.complete) {
        find(({ type, props }) => type === "button" && String(props.children).startsWith("Playoff Bracket")).props.onClick();
        find(({ type }) => type === "playoff-bracket").props.onPick(game.game_key, game.top_team.id);
        find(({ type }) => type === "playoff-bracket").props.onTiebreakChange("45");
      }
      find(({ props }) => props["aria-label"] === "Save picks").props.onClick();
      await new Promise((resolve) => setImmediate(resolve));

      const paymentLink = find(({ type, props }) => type === "a" && props.href === "https://venmo.com/u/Luke-Zerona");
      assert.equal(Boolean(paymentLink), Boolean(scenario.showPayment));
      if (paymentLink) assert.equal(paymentLink.props.children, "@Luke-Zerona");
      const message = find(({ type, props }) => type === "p" && ["alert", "status"].includes(props.role));
      if (!scenario.complete) assert.match(message.props.children, /Draft saved\. Still needed/);
      if (scenario.saveError) assert.match(message.props.children, /Your picks couldn’t be saved/);
    });
  }
});

const router = { push() {}, replace() {} };
const navigation = { "next/navigation": { useRouter: () => router } };
const submit = { preventDefault() {}, nativeEvent: { submitter: { value: "blank" } } };

test("the recovery form uses email autofill and sends the email field even after a username was entered", async () => {
  const posted = [];
  const { POST } = recoveryFixture({ error: null });
  const ui = renderWithHooks("src/app/page.tsx", {
    ...navigation,
    "@/lib/auth-navigation": { RETURN_TO_SIGN_IN_SESSION_KEY: "fixture" },
    "@/lib/tournament-preference": {},
    "@/lib/supabase": { supabase: { auth: { getSession: async () => ({ data: { session: null } }) } }, isSupabaseConfigured: true },
    "@/lib/tournament-lifecycle": {},
  }, {
    window: { setTimeout(fn) { fn(); }, sessionStorage: { getItem() { return null; }, removeItem() {} } },
    fetch: async (url, options) => {
      posted.push([url, JSON.parse(options.body)]);
      return POST(new Request("https://zmm.example.test" + url, options));
    },
  });
  ui.render();
  await ui.runEffects();
  const read = (id) => nodes(ui.render()).find((node) => node.props.id === id);
  assert.ok(!nodes(ui.render()).some((node) => node.props.children === "Still setting up your account?"));
  read("username").props.onChange({ target: { value: "familyplayer" } });
  nodes(ui.render()).find((node) => node.props.children === "Forgot password?").props.onClick();
  assert.equal(read("reset-email").props.type, "email");
  assert.equal(read("reset-email").props.autoComplete, "email");
  assert.equal(read("reset-email").props.value, "");
  read("reset-email").props.onChange({ target: { value: email } });
  await nodes(ui.render()).filter((node) => node.type === "form").at(-1).props.onSubmit(submit);
  assert.deepEqual(posted, [["/api/auth/recover", { email }]]);
  assert.ok(nodes(ui.render()).some((node) => node.props.children === "Check your inbox"));
});

test("a valid reset page sets the password through the recovery route and requires a fresh sign-in", async () => {
  const writes = [];
  const code = "fixture-password-reset-code";
  let signedOut = false;
  let destination;
  const ui = renderWithHooks("src/app/reset-password/page.tsx", {
    "@/lib/password-recovery": recoveryRules,
    "@/lib/supabase": { requireFreshSignInAfterRecovery: async () => { signedOut = true; } },
  }, {
    window: {
      location: { search: "?code=" + code, hash: "", replace(href) { destination = href; } },
      history: { replaceState() {} },
    },
    fetch: async (url, { body }) => {
      assert.equal(url, "/api/auth/recover/complete");
      writes.push(JSON.parse(body));
      return Response.json({ ok: true });
    },
  });
  ui.render();
  await ui.runEffects();
  for (const id of ["password", "confirm"]) {
    nodes(ui.render()).find((node) => node.props.id === id).props.onChange({
      target: { value: "fixture-new-password" },
    });
  }
  await nodes(ui.render()).find((node) => node.type === "form").props.onSubmit(submit);
  assert.deepEqual(writes, [{ code, password: "fixture-new-password" }]);
  assert.equal(signedOut, true);
  assert.ok(nodes(ui.render()).some((node) => node.props.children === "Password updated"));
  nodes(ui.render()).find((node) => node.props.children === "Return to sign in").props.onClick();
  assert.equal(destination, "/");
});

test("reset-page visits without a recovery code cannot change a password", async () => {
  let cleanUrl;
  const ui = renderWithHooks("src/app/reset-password/page.tsx", {
    "@/lib/password-recovery": recoveryRules,
    "@/lib/supabase": { requireFreshSignInAfterRecovery() { assert.fail("Nothing was reset"); } },
  }, {
    window: {
      location: { search: "", hash: "#type=recovery", pathname: "/reset-password" },
      history: { replaceState(_state, _title, url) { cleanUrl = url; } },
    },
  });
  assert.equal(nodes(ui.render()).some((node) => node.type === "form"), false);
  await ui.runEffects();
  assert.equal(cleanUrl, "/reset-password");
});

test("the browser preserves normal sign-ins and doesn't adopt legacy recovery tokens", async () => {
  let options;
  let removed;
  let signInRequired;
  const { requireFreshSignInAfterRecovery } = load("src/lib/supabase.ts", {
    "./auth-navigation": authNavigation,
    "@supabase/supabase-js": { createClient: (_url, _key, config) => {
      options = config.auth;
      return { auth: { async signOut({ scope }) { assert.equal(scope, "local"); } } };
    } },
  }, {
    process: { env: { NEXT_PUBLIC_SUPABASE_URL: "https://dev.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture" } },
    window: {
      localStorage: { removeItem(key) { removed = key; } },
      sessionStorage: { setItem(key, value) { signInRequired = [key, value]; } },
    },
  });
  assert.equal(options.persistSession, true);
  assert.equal(options.detectSessionInUrl(new URL("https://zmm.example.test/accept-invite"), { access_token: "fixture", type: "invite" }), true);
  assert.equal(options.detectSessionInUrl(new URL("https://zmm.example.test/reset-password"), { access_token: "fixture" }), false);
  assert.equal(options.detectSessionInUrl(new URL("https://zmm.example.test/"), { access_token: "fixture", type: "recovery" }), false);
  await requireFreshSignInAfterRecovery();
  assert.equal(removed, "sb-dev-auth-token");
  assert.deepEqual(signInRequired, [authNavigation.RETURN_TO_SIGN_IN_SESSION_KEY, "true"]);
});

test("recovery keeps the Supabase session server-side, refuses blank passwords, and signs it out after use", async () => {
  const calls = [];
  let challenge, consumed = false;
  const fakeAuthFetch = async (url, options) => {
    const pathname = new URL(url).pathname;
    calls.push(pathname);
    assert.equal(new URL(url).hostname, "fixture.supabase.co");
    const body = options.body ? JSON.parse(options.body) : null;
    if (pathname === "/auth/v1/recover") {
      assert.equal(body.email, email);
      assert.equal(body.code_challenge_method, "s256");
      challenge = body.code_challenge;
      return Response.json({});
    }
    if (pathname === "/auth/v1/token") {
      assert.equal(crypto.createHash("sha256").update(body.code_verifier).digest("base64url"), challenge);
      if (consumed) return Response.json({ code: "flow_state_not_found", msg: "Expired" }, { status: 400 });
      consumed = true;
      return Response.json({
        access_token: "fixture-private-access-token",
        refresh_token: "fixture-private-refresh-token",
        token_type: "bearer",
        expires_in: 3600,
        user: { id: userId, email },
      });
    }
    if (pathname === "/auth/v1/user") {
      assert.equal(body.password, "fixture-new-password");
      assert.equal(new Headers(options.headers).get("authorization"), "Bearer fixture-private-access-token");
      return Response.json({ id: userId, email });
    }
    assert.equal(pathname, "/auth/v1/logout");
    assert.equal(new URL(url).searchParams.get("scope"), "local");
    return new Response(null, { status: 204 });
  };
  const authServer = load("src/lib/supabase-server.ts", {
    "server-only": {},
    "node:crypto": crypto,
    "@supabase/supabase-js": { createClient: (url, key, options) => createClient(url, key, {
      ...options,
      global: { fetch: fakeAuthFetch },
    }) },
  }, {
    Buffer,
    process: { env: {
      NEXT_PUBLIC_SUPABASE_URL: "https://fixture.supabase.co",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-public-key",
      SUPABASE_SECRET_KEY: "fixture-server-key",
    } },
  });
  const { POST: start } = load("src/app/api/auth/recover/route.ts", {
    "next/server": { NextResponse },
    "@/lib/supabase-server": authServer,
  });
  const { POST: complete } = load("src/app/api/auth/recover/complete/route.ts", {
    "next/server": { NextResponse },
    "@/lib/password-recovery": recoveryRules,
    "@/lib/supabase-server": authServer,
  });
  const response = await start(request({ email }));
  const proofCookie = response.headers.get("set-cookie");
  assert.match(proofCookie, /Secure; HttpOnly; SameSite=strict/i);
  const cookie = proofCookie.split(";")[0];
  const reset = (password, proof = cookie, origin = "https://zmm.example.test") => complete(
    new NextRequest("https://zmm.example.test/api/auth/recover/complete", {
      method: "POST", headers: { cookie: proof, origin },
      body: JSON.stringify({ code: "fixture-password-reset-code", password }),
    }),
  );
  assert.equal((await reset("fixture-new-password", "")).status, 400);
  assert.equal((await reset("fixture-new-password", "zmm-recovery-proof=invalid")).status, 400);
  assert.equal((await reset("fixture-new-password", cookie, "https://other.example.test")).status, 403);
  for (const blank of ["", "      "]) assert.equal((await reset(blank)).status, 400);
  assert.deepEqual(calls, ["/auth/v1/recover"]);

  const success = await reset("fixture-new-password");
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { ok: true });
  assert.match(success.headers.get("set-cookie"), /zmm-recovery-proof=;.*Max-Age=0/i);
  assert.deepEqual(calls, ["/auth/v1/recover", "/auth/v1/token", "/auth/v1/user", "/auth/v1/logout"]);
  assert.equal((await reset("fixture-new-password")).status, 400);
});

test("the invitation's request link opens the form without sending an email until submit", async () => {
  const posted = [];
  const ui = renderWithHooks("src/app/accept-invite/page.tsx", {
    ...navigation,
    "@/lib/player-account-setup": load("src/lib/player-account-setup.ts", {}),
    "@/lib/supabase": { supabase: { auth: { getSession() { assert.fail("Link requests don't depend on the current session"); } } } },
  }, {
    window: { location: { search: "?request-link=1" } },
    fetch: async (url, options) => {
      posted.push([url, options.method, JSON.parse(options.body)]);
      return Response.json({ message: "Check your inbox" });
    },
  });
  ui.render();
  await ui.runEffects();
  const page = nodes(ui.render());
  assert.ok(page.some((node) => node.type === "h1" && node.props.children === "Request a new setup link"));
  assert.deepEqual(posted, []);
  page.find((node) => node.props.id === "setup-email").props.onChange({ target: { value: email } });
  await nodes(ui.render()).find((node) => node.type === "form").props.onSubmit(submit);
  assert.deepEqual(posted, [["/api/auth/setup/resend", "POST", { email }]]);
  assert.ok(nodes(ui.render()).some((node) => node.props.role === "status" && node.props.children === "Check your inbox"));
});

test("invite setup preserves a requested sport and still creates a usable username", async () => {
  const account = { id: userId, email };
  const accountSetup = load("src/lib/player-account-setup.ts", {});
  let profile;
  let savedPassword;
  const redirects = [];
  const inviteRouter = { replace: (url) => redirects.push(url) };
  const ui = renderWithHooks("src/app/accept-invite/page.tsx", {
    ...navigation,
    "@/lib/player-account-setup": accountSetup,
    "next/navigation": { useRouter: () => inviteRouter },
    "@/lib/supabase": { supabase: {
      auth: {
        getSession: async () => ({ data: { session: { user: account, access_token: "fixture-invite" } } }),
        updateUser() { assert.fail("The browser must not save a standalone password"); },
      },
      from(table) {
        assert.equal(table, "profiles");
        return {
          select() { return this; },
          eq() { return this; },
          maybeSingle: async () => ({ data: null, error: null }),
          insert() { assert.fail("The browser must not save a standalone profile"); },
        };
      },
    } },
  }, {
    window: { location: { search: "?next=%2Fbowl-game-selection" } },
    fetch: async (url, { headers, body }) => {
      assert.equal(headers.Authorization, "Bearer fixture-invite");
      if (url === "/api/auth/setup/code") {
        assert.equal(body, undefined);
        return Response.json({ ok: true });
      }
      assert.equal(url, "/api/auth/setup");
      const submission = JSON.parse(body);
      assert.equal(submission.password, submission.confirmation);
      assert.equal(submission.mailboxCode, "00432198");
      profile = { user_id: userId, username: submission.username };
      savedPassword = submission.password;
      return Response.json({ ok: true });
    },
  });
  ui.render();
  await ui.runEffects();
  await nodes(ui.render()).find((node) => node.props.children === "Send code").props.onClick();
  assert.ok(nodes(ui.render()).some((node) => node.props.role === "status" && node.props.children.includes("Code sent")));
  assert.equal(nodes(ui.render()).find((node) => node.props.id === "setup-mailbox-code").props.maxLength, 8);
  for (const [id, value] of [["username", "FamilyPlayer"], ["password", "fixture-password"], ["confirm-password", "fixture-password"], ["setup-mailbox-code", "00432198"]]) {
    nodes(ui.render()).find((node) => node.props.id === id).props.onChange({ target: { value } });
  }
  await nodes(ui.render()).find((node) => node.type === "form").props.onSubmit(submit);
  assert.deepEqual({ ...profile }, { user_id: userId, username: "familyplayer" });
  const continueButton = nodes(ui.render()).find((node) => node.props.children === "Continue to Zerona Games");
  await continueButton.props.onClick();
  assert.deepEqual(redirects, ["/bowl-game-selection"]);
  const { POST } = load("src/app/api/auth/login/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/supabase-server": {
      isServerAuthConfigured: () => true,
      resolveEmailForIdentifier: async (name) => name === profile.username ? account.email : null,
      getServerAuthClient: () => ({ auth: {
        signInWithPassword: async (input) => {
          assert.deepEqual({ ...input }, { email, password: savedPassword });
          return { data: { session: { access_token: "fixture-access", refresh_token: "fixture-refresh" } }, error: null };
        },
      } }),
    },
  });
  const res = await POST(request({ username: profile.username, password: "fixture-password" }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { accessToken: "fixture-access", refreshToken: "fixture-refresh" });
});

test("account setup requires verification of the invited mailbox before saving both fields", async () => {
  const accountSetup = load("src/lib/player-account-setup.ts", {});
  const writes = [];
  let duplicate = false;
  let knownProfile = false;
  let verified = false;
  let verifyCalls = 0;
  const { POST } = load("src/app/api/auth/setup/route.ts", {
    "@/lib/player-account-setup": accountSetup,
    "@/lib/supabase-server": {
      digestSetupMailboxCode: (id, address, code) => {
        assert.equal(id, userId);
        assert.equal(address, email);
        if (code === "smtp-pending:invite-session") return "pending-digest";
        return code === "smtp-verified:invite-session:00432198" ? "verified-digest" : "wrong-digest";
      },
      createRequestAuthClient: () => ({ auth: { getUser: async (token) => {
        assert.equal(token, "invite-session");
        return { data: { user: { id: userId, email, invited_at: "before", email_confirmed_at: "now" } }, error: null };
      }, verifyOtp: async (input) => {
        verifyCalls++;
        assert.equal(input.type, "email");
        assert.equal(input.email, email);
        return input.token === "00432198"
          ? { data: { user: { id: userId, email } }, error: null }
          : { data: { user: null }, error: { code: "otp_expired" } };
      } } }),
      getSupabaseAdmin: () => ({
        async rpc(name, args) {
          assert.equal(name, "advance_player_setup_smtp_code");
          assert.equal(args.candidate_user, userId);
          assert.equal(args.candidate_email, email);
          assert.equal(args.pending_digest, "pending-digest");
          if (!args.verified_issued_at) return { data: verified ? "verified" : "fixture-issue-time", error: null };
          assert.equal(args.verified_issued_at, "fixture-issue-time");
          assert.equal(args.proof_digest, "verified-digest");
          verified = true;
          return { data: "verified", error: null };
        },
        from: () => ({ select() { return this; }, eq(column) {
          return { maybeSingle: async () => ({
            data: (column === "user_id" ? knownProfile : duplicate) ? { user_id: "exists" } : null, error: null,
          }) };
        } }),
        auth: { admin: { async updateUserById(id, args) {
          writes.push({ id, args: JSON.parse(JSON.stringify(args)) });
          return { error: duplicate ? { code: "unexpected_failure" } : null };
        } } },
      }),
    },
  }, { console });
  const submitTo = (body, token = "invite-session") => POST(new Request("https://zmm.example.test/api/auth/setup", {
    method: "POST",
    headers: token ? { authorization: "Bearer " + token } : {},
    body: JSON.stringify(body),
  }));
  const valid = { username: "FamilyPlayer", password: "fixture-password", confirmation: "fixture-password", mailboxCode: "00432198", email: "uninvited@example.test" };
  assert.equal((await submitTo(valid, "")).status, 401);
  assert.equal((await submitTo({ ...valid, username: "x" })).status, 400);
  assert.equal((await submitTo({ ...valid, confirmation: "mismatch" })).status, 400);
  assert.equal((await submitTo({ ...valid, mailboxCode: "" })).status, 400);
  const truncated = await submitTo({ ...valid, mailboxCode: "004321" });
  assert.equal(truncated.status, 400);
  assert.match((await truncated.json()).error, /8-digit/);
  assert.equal((await submitTo({ ...valid, mailboxCode: "004321987" })).status, 400);
  assert.equal((await submitTo({ ...valid, mailboxCode: "00432x98" })).status, 400);
  assert.equal(verifyCalls, 0);
  assert.equal((await submitTo({ ...valid, mailboxCode: "65432198" })).status, 400);
  assert.equal(writes.length, 0);
  duplicate = true;
  const rejected = await submitTo(valid);
  assert.equal(rejected.status, 409);
  assert.match((await rejected.json()).error, /Nothing was saved/);
  duplicate = false;
  assert.equal((await submitTo(valid)).status, 200);
  assert.equal(verifyCalls, 2, "retrying after a username collision should reuse the bound proof");
  assert.deepEqual(writes[1], {
    id: userId,
    args: { password: "fixture-password", app_metadata: { zerona_setup_username: "familyplayer", zerona_setup_mailbox_proof: "verified-digest" } },
  });
  knownProfile = true;
  assert.equal((await submitTo(valid)).status, 409);
  assert.equal(writes.length, 2);
});

test("setup verification sends a code only to the authenticated invite email and honors resend limits", async () => {
  const deliveries = [];
  let result = "issued";
  let reservations = 0;
  const { POST } = load("src/app/api/auth/setup/code/route.ts", {
    "@/lib/supabase-server": {
      digestSetupMailboxCode: (id, address, code) => {
        assert.equal(id, userId);
        assert.equal(address, email);
        assert.equal(code, "smtp-pending:invite-session");
        return "fixture-digest";
      },
      createRequestAuthClient: () => ({ auth: { getUser: async (token) => ({
        data: { user: token === "invite-session" ? { id: userId, email, invited_at: "before", email_confirmed_at: "now" } : null },
        error: null,
      }), signInWithOtp: async (args) => {
        deliveries.push(JSON.parse(JSON.stringify(args)));
        return { error: null };
      } } }),
      getSupabaseAdmin: () => ({ async rpc(name, args) {
        reservations++;
        assert.equal(name, "issue_player_setup_mailbox_code");
        assert.deepEqual({ ...args }, { candidate_user: userId, candidate_email: email, candidate_digest: "fixture-digest" });
        return { data: result, error: null };
      } }),
    },
  });
  const send = (token, origin = "https://zmm.example.test") => POST(new Request("https://zmm.example.test/api/auth/setup/code", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, Origin: origin },
    body: JSON.stringify({ email: "someone-else@example.test" }),
  }));
  assert.equal((await send("not-invited")).status, 401);
  assert.equal((await send("invite-session", "https://another.example.test")).status, 403);
  assert.equal(reservations, 0);
  const success = await send("invite-session");
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { ok: true });
  result = "rate_limited";
  assert.equal((await send("invite-session")).status, 429);
  result = "unavailable";
  assert.equal((await send("invite-session")).status, 409);
  assert.deepEqual(deliveries, [{
    email,
    options: { shouldCreateUser: false, emailRedirectTo: "https://zeronagames.vercel.app/accept-invite?setup-code=1" },
  }]);
});

test("the Supabase setup-code template provides the OTP without exposing a sign-in link", () => {
  const html = fs.readFileSync(new URL("../supabase/email-templates/magic-link.html", import.meta.url), "utf8");
  const start = html.indexOf("{{ if or");
  const otherwise = html.indexOf("{{ else }}", start);
  assert.ok(start >= 0 && otherwise > start);
  const codeOnly = html.slice(start, otherwise);
  assert.ok(codeOnly.includes("https://zeronagames.vercel.app/accept-invite?setup-code=1"));
  assert.ok(codeOnly.includes("{{ .Token }}"));
  assert.doesNotMatch(codeOnly, /href=|ConfirmationURL|TokenHash/);
  assert.ok(html.slice(otherwise).includes("{{ .ConfirmationURL }}"));
});

test("the verification email uses a dedicated code, not an account setup link", async () => {
  const deliveries = [];
  const sender = load("supabase/functions/send-setup-code/index.ts", {
    "npm:@supabase/server@1.4.0": {
      withSupabase(options, handler) {
        assert.deepEqual([...options.auth], ["secret"]);
        return handler;
      },
    },
  }, {
    Deno: { env: { get: (key) => key === "BREVO_API_KEY" ? "fixture-api-key" : undefined } },
    fetch: async (url, options) => {
      assert.equal(url, "https://api.brevo.com/v3/smtp/email");
      deliveries.push(JSON.parse(options.body));
      return Response.json({}, { status: 201 });
    },
    AbortSignal,
  }).default;
  const send = (code) => sender.fetch(new Request("https://fixture.test", {
    method: "POST",
    body: JSON.stringify({ email, code }),
  }));
  assert.equal((await send("not-a-code")).status, 400);
  assert.equal(deliveries.length, 0);
  assert.equal((await send("004321")).status, 200);
  assert.deepEqual(deliveries[0].to, [{ email }]);
  assert.equal(deliveries[0].sender.name, "Zerona Games");
  assert.match(deliveries[0].textContent, /004321/);
  assert.doesNotMatch(deliveries[0].htmlContent, /href=|ConfirmationURL/);
});

test("setup-link requests never create users or reveal which addresses are eligible", async () => {
  let eligible = false;
  const sends = [];
  const { POST } = load("src/app/api/auth/setup/resend/route.ts", {
    "@/lib/supabase-server": {
      getSupabaseAdmin: () => ({ async rpc(name, args) {
        assert.equal(name, "can_resume_invited_player_setup");
        assert.equal(args.candidate_email, "family+test@example.test");
        return { data: eligible, error: null };
      } }),
      getServerAuthClient: () => ({ auth: { async signInWithOtp(args) {
        sends.push(JSON.parse(JSON.stringify(args)));
        return { error: null };
      } } }),
    },
  }, { console });
  const send = (origin = "http://localhost:3000") => POST(new Request(`${origin}/api/auth/setup/resend`, {
    method: "POST", body: JSON.stringify({ email: "Family+test@example.test" }),
  }));
  const ineligible = await (await send()).json();
  assert.equal(sends.length, 0);
  eligible = true;
  assert.deepEqual(await (await send()).json(), ineligible);
  assert.deepEqual(sends, [{
    email: "family+test@example.test",
    options: { shouldCreateUser: false, emailRedirectTo: "http://localhost:3000/accept-invite" },
  }]);
  assert.deepEqual(await (await send("https://zeronagames.vercel.app")).json(), ineligible);
  assert.deepEqual(sends.at(-1), {
    email: "family+test@example.test",
    options: { shouldCreateUser: false, emailRedirectTo: "https://zeronagames.vercel.app/accept-invite" },
  });
});

test("ZMM opens an unsaved first draft, saves it once, then updates it and adds family brackets", async () => {
  const written = [];
  const updates = [];
  const timers = fakePickTimers();
  let rejectFirstSave = true;
  let finishUpdate;
  let deferUpdate = false;
  const row = { id: userId, email };
  function query(data) {
    return {
      select() { return this; }, eq() { return this; }, in() { return this; }, order() { return this; },
      single: async () => ({ data, error: null }), maybeSingle: async () => ({ data, error: null }),
      then: (resolve) => resolve({ data, error: null }),
    };
  }
  const supabase = {
    auth: { getUser: async () => ({ data: { user: row } }) },
    from(table) {
      if (table === "profiles") return query({ username: "familyplayer" });
      if (table === "espn_games") return query([]);
      if (table === "tournament_region_pairings") return query({ season_year: 2027 });
      assert.equal(table, "brackets");
      return {
        ...query([]),
        insert(data) {
          assert.equal(data.user_id, userId);
          assert.equal("email" in data, false);
          if (rejectFirstSave) {
            rejectFirstSave = false;
            return { ...query(null), single: async () => ({ data: null, error: { code: "23505" } }) };
          }
          written.push(data);
          return query({ ...data, id: "bracket-" + written.length, is_primary: written.length === 1 });
        },
        update(data) {
          updates.push(data);
          const updated = query({ ...written[0], ...data, id: "bracket-1", is_primary: true });
          updated.eq = function (column, value) {
            assert.equal(value, { id: "bracket-1", user_id: userId }[column]);
            return this;
          };
          if (deferUpdate) {
            deferUpdate = false;
            updated.maybeSingle = async () => await new Promise((resolve) => {
              finishUpdate = async () => resolve(await updated.single());
            });
          }
          return updated;
        },
      };
    },
  };
  const ui = renderWithHooks("src/app/bracket/picks-page.tsx", {
    ...navigation,
    "@/lib/entry-countdown": entryCountdown,
    "@/lib/supabase": { supabase },
    "@/lib/commissioner": { isCommissionerUser: () => false },
    "@/lib/tournament-lifecycle": {
      CREATION_TEST_SEASON_YEAR: 2026,
      getTournamentLifecycle: async () => ({
        seasonYear: 2027, phase: "picks_open", fieldReady: true, entryDeadline: "2099-01-01T12:00:00Z",
      }),
    },
    "@/lib/tournament-preference": { getTournamentStartingPath: () => "/zmm" },
    "../zmm/account-menu": { AccountMenu: "account-menu" },
    "./bracket-board": { BracketBoard: "bracket-board" },
    "./print-bracket-dialog": { PrintBracketDialog: "print-dialog" },
    "./printable-bracket": { PrintableBracket: "print-bracket" },
    "./bracket-utils": {
      buildTournamentModel: () => ({}), deriveBracket: () => ({}),
      pickCount: (_, picks) => Object.keys(picks).length,
      sanitizePicks: (_, picks) => picks,
    },
  }, {
    window: { ...timers, setInterval: () => 1, clearInterval() {}, addEventListener() {}, removeEventListener() {} },
  });
  ui.render();
  await ui.runEffects();
  assert.equal(written.length, 0);
  assert.equal(timers.pending.size, 0);
  const find = (predicate) => nodes(ui.render()).find((node) => predicate(node.props));
  const byLabel = (label) => find((props) => props["aria-label"] === label);
  assert.equal(byLabel("Choose a family bracket").props.value, "");
  assert.equal(byLabel("Save bracket").props.disabled, false);
  assert.equal(byLabel("Add another family bracket").props.disabled, true);

  byLabel("Rename familyplayer bracket").props.onClick();
  byLabel("Family bracket name").props.onChange({ target: { value: "Alex" } });
  find((props) => typeof props.onSubmit === "function").props.onSubmit(submit);
  assert.equal(written.length, 0);
  const board = () => find((props) => typeof props.onTiebreakerChange === "function");
  board().props.onPick("east-r1-0", "team:1");
  board().props.onTiebreakerChange("140");
  await byLabel("Save bracket").props.onClick();
  assert.equal(written.length, 0);
  assert.equal(byLabel("Choose a family bracket").props.value, "");
  assert.equal(byLabel("Save bracket").props.disabled, false);
  await byLabel("Save bracket").props.onClick();
  assert.equal(written.length, 1);
  assert.equal(byLabel("Choose a family bracket").props.value, "bracket-1");
  assert.equal(byLabel("Bracket saved").props.disabled, true);
  assert.equal(written[0].display_name, "Alex");
  assert.equal(written[0].picks["east-r1-0"], "team:1");
  assert.equal(written[0].tiebreaker_total, 140);

  deferUpdate = true;
  board().props.onTiebreakerChange("151");
  board();
  await ui.runEffects();
  timers.fire(1_000);
  assert.equal(written.length, 1);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].tiebreaker_total, 151);
  board().props.onTiebreakerChange("161");
  await finishUpdate();
  await ui.runEffects();
  assert.equal(board().props.tiebreaker, "161");
  assert.equal(byLabel("Save bracket").props.disabled, false);
  await ui.runEffects();
  timers.fire(1_000);
  await ui.runEffects();
  assert.equal(updates.length, 2);
  assert.equal(updates[1].tiebreaker_total, 161);

  const pick = board().props.onPick;
  for (let i = 0; i < 62; i++) pick("fixture-matchup-" + i, "team:1");
  board();
  assert.equal(find((props) => props.href === "https://venmo.com/u/Luke-Zerona"), undefined);
  await ui.runEffects();
  timers.fire(1_000);
  await ui.runEffects();
  assert.ok(find((props) => props.href === "https://venmo.com/u/Luke-Zerona"));
  board().props.onClearPick("east-r1-0");
  board();
  await ui.runEffects();
  timers.fire(1_000);
  await ui.runEffects();
  assert.equal(Object.keys(updates[3].picks).length, 62);
  assert.ok(find((props) => props.children === "Saved · Incomplete"));
  assert.equal(find((props) => props.href === "https://venmo.com/u/Luke-Zerona"), undefined);

  assert.equal(byLabel("Add another family bracket").props.disabled, false);
  find((props) => props["aria-label"] === "Add another family bracket").props.onClick();
  find((props) => props["aria-label"] === "New bracket display name").props.onChange({ target: { value: "Morgan" } });
  const create = find((props) => typeof props.onSubmit === "function" && nodes(props.children).some((node) => node.props.value === "blank"));
  await create.props.onSubmit(submit);
  assert.deepEqual(written.map((data) => data.display_name), ["Alex", "Morgan"]);
  assert.equal(written.every((data) => data.season_year === 2027), true);
  assert.equal(Object.keys(written[1].picks).length, 0);
});

test("starting screens are stored separately and Z-Bowl respects the spreadsheet lock", () => {
  const storage = new Map([["zmm:starting-screen", "spreadsheet"]]);
  const listeners = new Map();
  const preference = load("src/lib/tournament-preference.ts", { "./tournament-navigation": tournamentNavigation }, {
    Event,
    window: {
      localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type) => listeners.delete(type),
      dispatchEvent: (event) => listeners.get(event.type)?.(event),
    },
  });
  assert.equal(preference.getTournamentStartingPath(), "/zmm/spreadsheet");
  assert.equal(preference.getBowlStartingEntryPath(), "/z-bowl");
  let updates = 0;
  const unsubscribe = preference.subscribeToTournamentStartingScreen(() => updates++, "bowl-games");
  preference.setTournamentStartingScreen("brackets");
  assert.equal(updates, 0);
  preference.setTournamentStartingScreen("spreadsheet", "bowl-games");
  assert.equal(updates, 1);
  assert.equal(preference.getTournamentStartingPath(), "/zmm");
  assert.equal(preference.getBowlStartingEntryPath(), "/z-bowl?start=1");
  assert.equal(preference.getTournamentStartingPath("bowl-games", false), "/z-bowl");
  assert.equal(preference.getTournamentStartingPath("bowl-games", true), "/z-bowl/spreadsheet");
  unsubscribe();
  assert.equal(listeners.size, 0);
});

test("Z-Bowl only links to the picks editor after approval and before lock, with archives unchanged", async () => {
  const rules = bowlRules;
  const now = Date.parse("2026-12-07T12:00:00Z");
  const archived = { season_key: "archive", season_year: 2025, entries_lock_at: "2025-12-15T17:00:00Z" };
  for (const { view = "spreadsheet", locked, approved = true, requestedSeasonYear, shouldRedirect, unavailable, mobile = false, noCurrent = false } of [
    { view: "central", locked: false },
    { view: "central", locked: false, approved: false },
    { view: "central", locked: true },
    { view: "central", locked: false, mobile: true },
    { view: "central", locked: true, mobile: true },
    { view: "history", locked: false, mobile: true },
    { view: "history", locked: false, approved: false },
    { view: "history", locked: true, mobile: false },
    { locked: false, requestedSeasonYear: null, shouldRedirect: true },
    { locked: false, approved: false, requestedSeasonYear: null, shouldRedirect: "/z-bowl" },
    { locked: true, requestedSeasonYear: null, shouldRedirect: false },
    { locked: false, requestedSeasonYear: 2025, shouldRedirect: false },
    { locked: true, requestedSeasonYear: 2025 },
    { requestedSeasonYear: 2025, noCurrent: true },
    { locked: false, requestedSeasonYear: 2024, shouldRedirect: false, unavailable: true },
  ]) {
    const current = { season_key: "current", season_year: 2026, picks_approved: approved, entries_lock_at: locked
      ? "2026-12-07T12:00:00Z" : "2026-12-08T12:00:00Z" };
    const routes = [];
    const loadedSchedules = [];
    const router = { replace: (href) => routes.push(href) };
    const channel = { on() { return this; }, subscribe() { return this; } };
    const events = { addEventListener() {}, removeEventListener() {} };
    const ui = renderWithHooks("src/app/bowl-games/bowl-games-overview.tsx", {
      "next/link": { default: "link" },
      "next/navigation": { useRouter: () => router },
      "react-dom": { flushSync: (fn) => fn() },
      "@/components/entry-deadline-countdown": {},
      "@/components/game-loading-screen": { GameLoadingScreen: "loading" },
      "@/lib/commissioner": { isCommissionerUser: () => false },
      "@/lib/supabase": { supabase: {
        auth: { getUser: async () => ({ data: { user: { id: userId } } }) },
        from: () => ({ select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: { username: "player" } }) }),
        channel: () => channel, removeChannel() {},
      } },
      "@/lib/tournament-preference": {},
      "@/lib/zbowl": rules,
      "./bowl-games-data": {
        currentBowlSeason: async () => ({ data: noCurrent ? null : current }),
        archivedBowlSeasons: async () => [archived],
        bowlSeasonGames: async (_, seasonKey) => {
          loadedSchedules.push(seasonKey);
          return { data: [] };
        },
        bowlStandings: async (_, seasonKey) => ({ locked: seasonKey === "archive" || locked, entries: [] }),
      },
      "./bowl-games-header": { BowlGamesHeader: "bowl-header" },
      "./bowl-games-game-day": {},
      "./bowl-games-leaderboard": { BowlGamesLeaderboard: "bowl-leaderboard", BowlGamesStandingsPreview: "standings-preview" },
      "./bowl-games-spreadsheet": { BowlGamesSpreadsheet: "bowl-spreadsheet" },
      "./bowl-games-result-card": {},
      "./playoff-bracket": {},
      "./printable-bowl-bracket": {},
      "../bracket/print-bracket-dialog": {},
      "../zmm/tournament-history-summary": { TournamentHistorySummary: "history-summary" },
      "../zmm/use-mobile-tournament-viewport": { useMobileTournamentViewport: () => mobile },
      "../zmm/use-mobile-tournament-swipe": {
        MOBILE_TOURNAMENT_TABS: [["games", "Games"], ["leaderboard", "Leaderboard"], ["bracket", "Bracket"]],
        useMobileTournamentSwipe: () => ({ handlers: {}, resetSwipe() {} }),
      },
    }, {
      Date: class extends Date { static now() { return now; } },
      document: { ...events, hidden: false },
      navigator: { onLine: false },
      window: { ...events, requestAnimationFrame() {}, cancelAnimationFrame() {}, setTimeout() {}, setInterval() {}, clearInterval() {} },
    }, "BowlGamesOverview");
    const props = { view, requestedSeasonYear };
    ui.render(props);
    await ui.runEffects();
    ui.render(props);
    await ui.runEffects();
    assert.deepEqual(routes, []);
    const screen = ui.render(props);
    await ui.runEffects();
    assert.deepEqual(routes, shouldRedirect ? [typeof shouldRedirect === "string" ? shouldRedirect : "/bowl-game-selection"] : []);
    if (view === "central") {
      const elements = nodes(screen);
      const links = elements.filter(({ props }) => props.href === "/bowl-game-selection");
      assert.equal(links.length, locked || !approved ? 0 : mobile ? 1 : 2);
      assert.ok(links.every(({ props }) => props.children.includes(" Back to Bracket Creation")));
      const tabs = elements.find(({ props }) => props["aria-label"] === "Tournament Central sections");
      assert.equal(Boolean(tabs), mobile);
      assert.equal(elements.some(({ type }) => type === "standings-preview"), mobile);
      if (mobile) {
        const tabButtons = nodes(tabs).filter(({ type }) => type === "button");
        assert.deepEqual(tabButtons.map(({ props }) => props.children), ["Games", "Leaderboard", "Bracket"]);
        assert.equal(tabButtons[0].props["aria-current"], "page");
        tabButtons[1].props.onClick();
        assert.equal(nodes(ui.render(props)).find(({ type }) => type === "bowl-leaderboard").props.mobileActive, true);
        tabButtons[2].props.onClick();
        const reopened = nodes(ui.render(props)).find(({ props }) => props["data-tournament-swipe-panel"] === "bracket");
        assert.equal(reopened.props.inert, false);
      }
    }
    else if (view === "history") {
      const elements = nodes(screen);
      const historyTabs = elements.find(({ props }) => props["aria-label"] === "Tournament history sections");
      assert.equal(Boolean(historyTabs), mobile);
      assert.equal(elements.find(({ type }) => type === "history-summary").props.seasonYear, 2025);
      assert.equal(elements.find(({ type }) => type === "bowl-header").props.archiveYear, 2025);
      assert.equal(elements.some(({ props }) => props.href === "/bowl-game-selection"), !locked && approved);
      assert.equal(elements.find(({ type }) => type === "bowl-leaderboard").props.onRefresh, undefined);
      if (mobile) {
        const buttons = nodes(historyTabs).filter(({ type }) => type === "button");
        assert.deepEqual(buttons.map(({ props }) => props.children), ["Bracket", "Leaderboard"]);
        assert.equal(buttons[0].props["aria-current"], "page");
        buttons[1].props.onClick();
        assert.equal(nodes(ui.render(props)).find(({ type }) => type === "bowl-leaderboard").props.mobileActive, true);
      }
    }
    else if (shouldRedirect) assert.equal(screen.type, "loading");
    else if (unavailable) {
      const elements = nodes(screen);
      assert.equal(elements.find(({ props }) => props.role === "alert")?.props.children, "That season is not available in the tournament archive yet.");
      assert.ok(elements.some(({ props }) => props.href === "/z-bowl/history"));
      assert.ok(!elements.some(({ type }) => type === "bowl-spreadsheet"));
      assert.deepEqual(loadedSchedules, []);
    }
    else {
      const sheet = nodes(screen).find(({ type }) => type === "bowl-spreadsheet");
      assert.equal(sheet?.props.season.season_year, requestedSeasonYear ?? 2026);
      if (requestedSeasonYear === 2025) {
        assert.equal(sheet.props.backToCurrentHref, noCurrent ? null : locked ? "/z-bowl/spreadsheet" : "/z-bowl");
        assert.ok(loadedSchedules.every((key) => key === "archive"));
      }
    }
  }
});

test("sign-in restores the explicit tournament page before applying season-aware routing", async () => {
  for (const [search, expected, seasonLookup = false] of [
    ["?game=bowl-games", "/z-bowl?start=1"],
    ["?game=bowl-games&view=picks", "/bowl-game-selection"],
    ["?next=%2Fzmm%2Fhistory%3Fseason%3D2025", "/zmm/history?season=2025"],
    ["?next=%2Fz-bowl%2Fspreadsheet%3Fseason%3D2025", "/z-bowl/spreadsheet?season=2025"],
    ["?next=%2Fmarch-madness-selection", "/march-madness-selection"],
    ["?next=%2F%2Fexample.test", "/bowl-game-selection", true],
    ["", "/bowl-game-selection", true],
  ]) {
    const routes = [];
    const ui = renderWithHooks("src/app/page.tsx", {
      "next/navigation": { useRouter: () => ({ replace: (path) => routes.push(path) }) },
      "@/lib/auth-navigation": authNavigation,
      "@/lib/tournament-preference": { getBowlStartingEntryPath: () => "/z-bowl?start=1" },
      "@/lib/supabase": {
        isSupabaseConfigured: true,
        supabase: {
          auth: { getSession: async () => ({ data: { session: { user: { id: userId } } } }) },
          from: () => ({ select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: { user_id: userId } }) }),
        },
      },
      "@/lib/season-landing": {
        getSeasonLandingDestination: async (_, id) => {
          assert.equal(id, userId);
          assert.ok(seasonLookup, "an explicit tournament address must skip the season lookup");
          return "/bowl-game-selection";
        },
      },
    }, { window: { location: { search }, sessionStorage: { getItem: () => null, removeItem() {} }, setTimeout() {} } });
    ui.render();
    await ui.runEffects();
    assert.deepEqual(routes, [expected]);
  }
});

test("season landing uses the earliest open deadline, then live play, then the last sport", () => {
  const { selectLandingSport } = loadSeasonLanding({});
  const state = (phase, deadline = Infinity) => ({ phase, deadline });
  assert.equal(selectLandingSport(state("final"), state("picks_open", 10), null), "bowl-games");
  assert.equal(selectLandingSport(state("live"), state("picks_open", 10), "march-madness"), "bowl-games");
  assert.equal(selectLandingSport(state("picks_open", 20), state("picks_open", 10), "march-madness"), "bowl-games");
  assert.equal(selectLandingSport(state("picks_open", 10), state("picks_open", 20), "bowl-games"), "march-madness");
  assert.equal(selectLandingSport(state("picks_open", 10), state("picks_open", 10), "bowl-games"), "bowl-games");
  assert.equal(selectLandingSport(state("final"), state("live"), "march-madness"), "bowl-games");
  assert.equal(selectLandingSport(state("live"), state("final"), "bowl-games"), "march-madness");
  assert.equal(selectLandingSport(state("live"), state("live"), "bowl-games"), "bowl-games");
  assert.equal(selectLandingSport(state("final"), state("final"), "bowl-games"), "bowl-games");
  assert.equal(selectLandingSport(null, state("final"), null), "march-madness");
});

function loadSeasonLanding({ getTournamentLifecycle, getLastVisitedTournamentSport, getTournamentStartingPath, bowlSeasonGames }, globals = {}) {
  return load("src/lib/season-landing.ts", {
    "../app/bracket/bracket-utils": bracketRules,
    "../app/bowl-games/bowl-games-data": { bowlSeasonGames },
    "./tournament-lifecycle": { getTournamentLifecycle },
    "./tournament-navigation": tournamentNavigation,
    "./tournament-preference": { getLastVisitedTournamentSport, getTournamentStartingPath },
    "./zbowl": bowlRules,
  }, globals);
}

test("home routing validates each saved bracket and never opens the current spreadsheet before cutoff", async () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const iso = (time) => new Date(time).toISOString();
  const bowlGame = { game_key: "bowl", round_number: 0, sort_order: 1, status: "scheduled",
    top_team: { id: "home", name: "Home" }, bottom_team: { id: "away", name: "Away" } };
  const validBowl = { picks: { bowl: "away" }, tiebreaker_total: 0 };
  const pairs = [[1,16],[8,9],[5,12],[4,13],[6,11],[3,14],[7,10],[2,15]];
  const regions = ["east", "west", "south", "midwest"];
  const pairing = { season_year: 2027, left_top_region: "east", left_bottom_region: "south",
    right_top_region: "west", right_bottom_region: "midwest" };
  const zmmGames = regions.flatMap((region) => pairs.map(([home, away]) => ({
    round_code: "ROUND_OF_64", region, home_team_id: region + home, away_team_id: region + away,
    starts_at: "2027-03-18T16:15:00Z",
    home_team_name: region + home, away_team_name: region + away, home_team_seed: home, away_team_seed: away,
  })));
  const zmmModel = bracketRules.buildTournamentModel(zmmGames, 2027, pairing);
  const full = {};
  for (let round = 1; round <= 6; round++) {
    const tree = bracketRules.deriveBracket(zmmModel, full);
    const options = Object.values(tree.regions).flatMap((region) => [
      ...region.roundOf64, ...region.roundOf32, ...region.sweet16, ...region.elite8,
    ]).concat(tree.finalFour, tree.championship);
    for (const game of options.filter((game) => game.roundNumber === round)) full[game.id] = game.options[0].id;
  }
  assert.equal(Object.keys(full).length, 63);
  const validZmm = { picks: full, tiebreaker_total: 145 };
  for (const [zmmPhase, bowlPhase, saved, expected] of [
    ["final", "open", [], "/bowl-game-selection"],
    ["final", "open", [validBowl], "/z-bowl"],
    ["final", "open", [validBowl, { ...validBowl, tiebreaker_total: null }], "/bowl-game-selection"],
    ["final", "open", [{ ...validBowl, picks: { bowl: "invalid-team" } }], "/bowl-game-selection"],
    ["picks_open", "final", [validZmm], "/zmm"],
    ["picks_open", "final", [{ ...validZmm, picks: { ...full, championship: "team:invalid" } }], "/march-madness-selection"],
    ["picks_open", "final", [], "/march-madness-selection"],
    ["final", "live", [], "/z-bowl/spreadsheet"],
    ["live", "final", [], "/zmm/spreadsheet"],
    ["final", "final", [], "/z-bowl/spreadsheet"],
  ]) {
    const { getSeasonLandingDestination } = loadSeasonLanding({
      getTournamentLifecycle: async () => ({ phase: zmmPhase, seasonYear: 2027, entryDeadline: iso(now + 500) }),
      bowlSeasonGames: async (_, key) => { assert.equal(key, "official"); return { data: [bowlGame] }; },
      getLastVisitedTournamentSport: () => "bowl-games",
      getTournamentStartingPath: (sport, spreadsheet) =>
        (sport === "bowl-games" ? "/z-bowl" : "/zmm") + (spreadsheet ? "/spreadsheet" : ""),
    }, { Date: class extends Date { static now() { return now; } } });
    const loads = [];
    const client = {
      from(table) {
        loads.push(table);
        const filters = new Map();
        const rows = {
          zbowl_seasons: { season_key: "official", picks_approved: true, entries_lock_at: iso(now + (bowlPhase === "open" ? 1000 : -1000)) },
          zbowl_games: { status: bowlPhase === "final" ? "final" : "scheduled" },
          brackets: saved, zbowl_entries: saved, espn_games: zmmGames, tournament_region_pairings: pairing,
        }[table];
        function result() {
          if (table === "zbowl_seasons") {
            assert.equal(filters.get("is_practice"), false);
            assert.equal(filters.get("published"), true);
          }
          if (table === "brackets" || table === "zbowl_entries") assert.equal(filters.get("user_id"), userId);
          return { data: rows };
        }
        return {
          select() { return this; }, order() { return this; }, limit() { return this; }, in() { return this; },
          eq(key, value) { filters.set(key, value); return this; },
          maybeSingle: async () => result(), then: (resolve) => resolve(result()),
        };
      },
    };
    assert.equal(await getSeasonLandingDestination(client, userId), expected, zmmPhase + "/" + bowlPhase);
    if (zmmPhase !== "picks_open" && bowlPhase !== "open") {
      assert.ok(!loads.includes("brackets") && !loads.includes("zbowl_entries"));
    }
  }
});

test("tournament sign-in return paths only accept local routes and validated season years", () => {
  const { safeTournamentReturnPath, tournamentReturnHref } = authNavigation;
  assert.equal(tournamentReturnHref("/", "/z-bowl/spreadsheet?season=2025"), "/?next=%2Fz-bowl%2Fspreadsheet%3Fseason%3D2025");
  assert.equal(safeTournamentReturnPath("/zmm/history?season=2025&unknown=ignored"), "/zmm/history?season=2025");
  assert.equal(safeTournamentReturnPath("/zmm/history?season=not-a-year"), "/zmm/history");
  assert.equal(safeTournamentReturnPath("/z-bowl?start=1"), "/z-bowl?start=1");
  for (const path of ["//example.test", "/\\example.test", "javascript:alert(1)", "https://example.test/zmm", "/api/auth/login", "/z-bowl/../"]) {
    assert.equal(safeTournamentReturnPath(path), null, path);
  }
});

test("commissioner links return to /zmm or the exact selected archive year and reject external destinations", () => {
  const { resolveCommissionerReturnDestination: back } = tournamentNavigation;
  assert.equal(back(null).href, "/zmm");
  assert.equal(back("/zmm").href, "/zmm");
  assert.equal(back("/bracket").href, "/zmm");
  assert.equal(back("/march-madness-selection").href, "/march-madness-selection");
  assert.equal(tournamentNavigation.getCommissionerHref("/march-madness-selection"), "/zmm/commissioner?returnTo=%2Fmarch-madness-selection");
  assert.equal(back("/zmm/history?season=2025").href, "/zmm/history?season=2025");
  assert.equal(back("/zmm/spreadsheet?season=2024").href, "/zmm/spreadsheet?season=2024");
  assert.equal(back("/zmm/history?season=oops").href, "/zmm/history");
  assert.equal(back("//example.invalid/zmm").href, "/zmm");
  assert.equal(back("/z-bowl/history?season=2025", "bowl-games").href, "/z-bowl/history?season=2025");
  assert.equal(back("/z-bowl/spreadsheet?season=2025", "bowl-games").href, "/z-bowl/spreadsheet?season=2025");
  assert.equal(back("/zmm/spreadsheet?season=2025", "bowl-games").href, "/z-bowl");
});

test("commissioner headers retain the sport's Central and Return links and sign out only this session", async () => {
  const jsx = (type, props) => ({ type, props });
  const scopes = [];
  const redirects = [];
  const { CommissionerPanel } = load("src/app/commissioner/commissioner-panel.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "../zmm/overflow-name": { OverflowName: "overflow-name" },
    "@/components/live-update-status": { LiveRefreshButton: "live-refresh", LiveUpdateStatus: "live-status" },
    "next/image": { default: "image" },
    "next/link": { default: "link" },
    "next/navigation": { useRouter: () => ({ replace: (path) => redirects.push(path), refresh() {} }) },
    react: { useCallback: (fn) => fn, useEffect() {}, useMemo: (fn) => fn(), useState: (initial) => [initial === true ? false : initial] },
    "@/lib/supabase": { supabase: { auth: { signOut: async ({ scope }) => { scopes.push(scope); } } } },
    "@/lib/tournament-navigation": tournamentNavigation,
  });
  for (const [game, central, image] of [["march-madness", "/zmm", "/zmm-logo.png"], ["bowl-games", "/z-bowl", "/zbowl-logo.png"]]) {
    const returnTo = `${central}/spreadsheet?season=2025`;
    const header = nodes(CommissionerPanel({ game, returnTo })).find(({ type }) => type === "header");
    const links = nodes(header).filter(({ type }) => type === "link");
    const logo = links.find(({ props }) => props.children?.type === "image");
    assert.equal(logo.props.href, central);
    assert.equal(logo.props.children.props.src, image);
    assert.ok(links.some(({ props }) => props.href === returnTo));
    const signOut = nodes(header).find(({ type, props }) => type === "button" && props.children.includes("Sign out"));
    await signOut.props.onClick();
  }
  assert.deepEqual(scopes, ["local", "local"]);
  assert.deepEqual(redirects, ["/", "/"]);
});

test("both commissioner screens suggest matches as you type and still require confirmation", async () => {
  for (const [game, pool] of [["march-madness", ""], ["bowl-games", "?pool=z-bowl"]]) {
    const linked = game === "march-madness";
    const bracket = {
      id: "legacy", displayName: "Alec", seasonYear: 2025, isUnassigned: !linked, isPrimary: false,
      accountId: linked ? "old-account" : null, username: linked ? "oldowner" : "unassigned",
      createdAt: "2025-01-01T00:00:00Z",
      isPaid: true, amountCents: 1000, paymentMethod: "", note: "",
    };
    const account = { id: "matched-account", username: "familyplayer", email };
    const calls = [];
    const router = { replace() {}, refresh() {} };
    const ui = renderWithHooks("src/app/commissioner/commissioner-panel.tsx", {
      "../zmm/overflow-name": { OverflowName: "overflow-name" },
      "@/components/live-update-status": { LiveRefreshButton: "live-refresh", LiveUpdateStatus: "live-status" },
      "next/link": { default: "link" },
      "next/navigation": { useRouter: () => router },
      "@/lib/supabase": { supabase: { auth: {
        refreshSession: async () => ({ data: { session: { access_token: "fixture" } } }),
        getSession: async () => ({ data: { session: { access_token: "fixture" } } }),
      } } },
    }, {
      AbortController,
      window: { setTimeout(fn) { queueMicrotask(fn); }, clearTimeout() {} },
      async fetch(url, init) {
        if (init.method) calls.push([url, init.method, JSON.parse(init.body)]);
        if (url.includes("/launch")) return Response.json({ ready: false, issues: [] });
        if (init.method === "POST") return Response.json({ accounts: [account] });
        if (init.method === "PUT") return Response.json({ username: account.username, email, isPrimary: false });
        if (init.method === "DELETE") return Response.json(JSON.parse(init.body).action === "unlink"
          ? { unlinked: true } : { deleted: true });
        return Response.json({ brackets: [bracket] });
      },
    }, "CommissionerPanel");
    const render = () => nodes(ui.render({ game }));
    const button = (label) => render().find(({ type, props }) => type === "button" && props.children === label);
    const edit = (label) => render().find(({ type, props }) => type === "button" && props["aria-label"] === label);
    const confirmLabel = linked ? "Confirm change" : "Confirm link";
    const startLookup = async () => {
      const pencil = edit(`${linked ? "Edit" : "Link"} account for Alec`);
      assert.equal(pencil.props.children.type, "Pencil");
      pencil.props.onClick();
      assert.equal(button(confirmLabel), undefined);
      render().find(({ type, props }) => type === "input" && props.type === "search" &&
        props.placeholder.startsWith("Start typing")).props.onChange({ target: { value: "fam" } });
      render();
      await ui.runEffects();
      assert.equal(button(confirmLabel), undefined);
      const matches = render().find(({ type, props }) => type === "ul" && props["aria-label"] === "Matching accounts");
      const option = nodes(matches).find(({ type }) => type === "button");
      assert.match(JSON.stringify(option), /familyplayer.*family@example\.test/);
      option.props.onClick();
    };
    render();
    await ui.runEffects();
    await startLookup();
    const review = render().find(({ type, props }) => type === "p" && props.role === "status");
    assert.match(JSON.stringify(review), /Alec.*2025.*@.*familyplayer.*family@example\.test/);
    if (linked) assert.match(JSON.stringify(review), /from.*oldowner/);
    assert.deepEqual(calls.map(([, method]) => method), ["POST"]);
    button("Cancel").props.onClick();
    assert.equal(button(confirmLabel), undefined);
    assert.deepEqual(calls.map(([, method]) => method), ["POST"]);
    await startLookup();
    button(confirmLabel).props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, [
      [`/api/commissioner/payments${pool}`, "POST", { query: "fam" }],
      [`/api/commissioner/payments${pool}`, "POST", { query: "fam" }],
      [`/api/commissioner/payments${pool}`, "PUT", { bracketId: bracket.id, accountId: account.id,
        expectedOwnerId: bracket.accountId, username: account.username, email }],
    ]);
    assert.ok(edit("Edit account for Alec"));
    assert.deepEqual(render().filter(({ type }) => type === "overflow-name")
      .map(({ props }) => [props.text, props.autoScrollOnMobile]), [
        ["Alec", true], ["@familyplayer", true], [email, true],
      ]);
    const unlink = edit("Unlink account from Alec");
    assert.equal(unlink.props.children.type, "Unlink");
    unlink.props.onClick();
    assert.match(JSON.stringify(render().find(({ type, props }) => type === "p" && props.role === "status")),
      /Unlink.*familyplayer.*Alec.*payment record/);
    assert.equal(calls.length, 3);
    button("Cancel").props.onClick();
    assert.equal(calls.length, 3);
    edit("Unlink account from Alec").props.onClick();
    button("Confirm unlink").props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls[3], [`/api/commissioner/payments${pool}`, "DELETE",
      { action: "unlink", bracketId: bracket.id, expectedOwnerId: account.id }]);
    assert.ok(edit("Link account for Alec"));
    assert.equal(edit("Unlink account from Alec"), undefined);
    assert.ok(render().some(({ type, props }) => type === "input" && props.type === "checkbox" && props.checked));
    const trash = edit("Delete bracket for Alec");
    assert.equal(trash.props.children.type, "Trash2");
    trash.props.onClick();
    assert.match(JSON.stringify(render().find(({ type, props }) => type === "p" && props.role === "status")),
      /Permanently delete.*Alec.*payment record/);
    assert.equal(calls.length, 4);
    button("Cancel").props.onClick();
    assert.equal(calls.length, 4);
    assert.ok(edit("Link account for Alec"));
    edit("Delete bracket for Alec").props.onClick();
    button("Confirm delete").props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls[4], [`/api/commissioner/payments${pool}`, "DELETE",
      { action: "delete-bracket", bracketId: bracket.id, expectedOwnerId: null }]);
    assert.equal(edit("Delete bracket for Alec"), undefined);
    assert.equal(edit("Link account for Alec"), undefined);
  }
});

test("ZMM mobile, desktop, and both printed leaderboards use the same podium ranks", () => {
  const jsx = (type, props) => ({ type, props });
  const runtime = { jsx, jsxs: jsx, Fragment: "fragment" };
  const { LeaderboardRank } = load("src/app/zmm/leaderboard-rank.tsx", { "react/jsx-runtime": runtime });
  const { PrintableLeaderboard } = load("src/app/zmm/printable-leaderboard.tsx", {
    "react/jsx-runtime": runtime,
    "react": { useSyncExternalStore: () => true },
    "react-dom": { createPortal: (tree) => tree },
    "./leaderboard-rank": { LeaderboardRank },
  }, { document: { body: {} } });
  let mobile = false;
  const { Leaderboard } = load("src/app/zmm/leaderboard.tsx", {
    "react/jsx-runtime": runtime,
    "./leaderboard-rank": { LeaderboardRank },
    "./printable-leaderboard": { PrintableLeaderboard },
    "./overflow-name": { OverflowName: "overflow-name" },
    "./use-mobile-tournament-viewport": { useMobileTournamentViewport: () => mobile },
  });
  const rows = [1, 2, 3, 4].map((rank) => ({
    rank, bracketId: `entry-${rank}`, displayName: `Player ${rank}`, username: `player${rank}`,
    ownerUserId: "account", points: 50, possiblePointsRemaining: 0, champion: "Team",
    tiebreaker: 70, correctPicks: 20, completedGames: 30, correctPercentage: 66.7, prize: 0,
  }));
  const ranksIn = (tree) => nodes(tree).filter(({ type }) => type === LeaderboardRank)
    .map(({ props }) => LeaderboardRank(props));
  const assertMedals = (ranks, iconSize) => {
    assert.deepEqual(ranks.map(({ props }) => [props["data-place"], props.children[0]?.type]), [
      [1, "Crown"], [2, "Medal"], [3, "Medal"], [undefined, undefined],
    ]);
    assert.ok(ranks.slice(0, 3).every(({ props }) => props.children[0].props.size === iconSize));
  };
  for (const device of ["desktop", "phone"]) {
    mobile = device === "phone";
    assertMedals(ranksIn(Leaderboard({ rows, seasonYear: 2025, currentUserId: "account" })), 11);
    for (const brandAbbreviation of ["ZMM", "Z-Bowl"]) {
      assertMedals(ranksIn(PrintableLeaderboard({
        rows, seasonYear: 2025, printDevice: device, brandAbbreviation,
      })), "0.95em");
    }
  }
});

test("history links stay under /zmm and retain the selected season", () => {
  const { getMarchMadnessHistoryPath, getMarchMadnessSpreadsheetPath } = tournamentNavigation;
  assert.equal(getMarchMadnessHistoryPath(), "/zmm/history");
  assert.equal(getMarchMadnessHistoryPath(null), "/zmm/history");
  assert.equal(getMarchMadnessHistoryPath(2025), "/zmm/history?season=2025");
  assert.equal(getMarchMadnessSpreadsheetPath(), "/zmm/spreadsheet");
  assert.equal(getMarchMadnessSpreadsheetPath(null), "/zmm/spreadsheet");
  assert.equal(getMarchMadnessSpreadsheetPath(2025), "/zmm/spreadsheet?season=2025");
});

test("the Games dropdown follows the destination sport's preference without changing the logo link", () => {
  const jsx = (type, props) => ({ type, props });
  let open = false;
  const storage = new Map();
  const preference = load("src/lib/tournament-preference.ts", { "./tournament-navigation": tournamentNavigation }, {
    window: { localStorage: { getItem: (key) => storage.get(key) } },
  });
  const { GameHeaderBrand, ZmmHeaderBrand } = load("src/components/game-branding.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useCallback: (fn) => fn,
      useEffect() {},
      useId: () => "games-panel",
      useRef: () => ({ current: null }),
      useState: () => [open, (update) => { open = update(open); }],
      useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    },
    "next/link": { default: "link" },
    "next/image": { default: "image" },
    "@/lib/tournament-navigation": tournamentNavigation,
    "@/lib/tournament-preference": preference,
  });
  const wrapper = ZmmHeaderBrand({ canNavigateHome: () => false });
  assert.equal(wrapper.type, GameHeaderBrand);
  const brand = GameHeaderBrand(wrapper.props);
  const [logo, gamesArrow] = brand.props.children;
  assert.equal(logo.props.href, "/zmm");
  assert.equal(logo.props.children.props.src, "/zmm-logo.png");
  let prevented = false;
  logo.props.onNavigate({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  const GameSwitcher = gamesArrow.type;
  assert.equal(gamesArrow.props.activeGame, "march-madness");

  const switcher = GameSwitcher(gamesArrow.props);
  const trigger = nodes(switcher).find((node) => node.props["aria-controls"] === "games-panel");
  assert.equal(trigger.props["aria-label"], "Switch games");
  assert.equal(trigger.props.children.type, "ChevronDown");
  assert.equal(trigger.props["aria-expanded"], false);
  assert.equal(nodes(switcher).find((node) => node.type === "nav").props.hidden, true);
  trigger.props.onClick();
  const panel = nodes(GameSwitcher(gamesArrow.props)).find((node) => node.type === "nav");
  assert.equal(panel.props["aria-label"], "Games");
  assert.equal(panel.props.hidden, false);
  const gameNodes = nodes(panel);
  assert.equal(gameNodes.find((node) => node.props["aria-current"] === "true").props.children, "March Madness");
  const getGameLink = (gameNodes, label) => {
    const option = gameNodes.find((node) => node.props.game?.label === label);
    return option.type(option.props).props;
  };
  storage.set("zmm:starting-screen", "spreadsheet");
  const bowl = getGameLink(gameNodes, "Bowl Games");
  assert.equal(bowl.href, "/z-bowl");
  assert.equal(bowl.children, "Bowl Games");
  prevented = false;
  bowl.onNavigate({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(open, true);
  storage.set("zbowl:starting-screen", "spreadsheet");
  assert.equal(getGameLink(gameNodes, "Bowl Games").href, "/z-bowl?start=1");
  assert.equal(gameNodes.some((node) => node.props.children === "Coming soon" || node.props.children === "Zerona Games"), false);
  const bowlPage = nodes(GameSwitcher({ activeGame: "bowl-games" }));
  assert.equal(bowlPage.find((node) => node.props["aria-current"] === "true").props.children, "Bowl Games");
  assert.equal(GameHeaderBrand({ activeGame: "bowl-games" }).props.children[0].props.href, "/z-bowl");
  assert.equal(getGameLink(bowlPage, "March Madness").href, "/zmm/spreadsheet");
  storage.set("zmm:starting-screen", "brackets");
  assert.equal(getGameLink(bowlPage, "March Madness").href, "/zmm");
});

test("the game switch renders inside the header across March Madness views", () => {
  for (const file of ["zmm/page.tsx", "zmm/history/page.tsx", "bracket/picks-page.tsx", "zmm/spreadsheet/page.tsx"]) {
    const source = fs.readFileSync(new URL("../src/app/" + file, import.meta.url), "utf8");
    const header = source.match(/<header\b[\s\S]*?<\/header>/)?.[0];
    assert.match(header ?? "", /<ZmmHeaderBrand\b/, file);
  }
});

test("the shared account screens use the Zerona Games logo", () => {
  const jsx = (type, props) => ({ type, props });
  const { ZeronaGamesLogo } = load("src/components/game-branding.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {},
    "next/link": { default: "link" },
    "next/image": { default: "image" },
    "@/lib/tournament-navigation": tournamentNavigation,
    "@/lib/tournament-preference": {},
  });
  const logo = ZeronaGamesLogo({});
  assert.equal(logo.type, "image");
  assert.equal(logo.props.alt, "Zerona Games");
  assert.ok(fs.existsSync(new URL(`../public${logo.props.src}`, import.meta.url)));
  for (const file of ["page.tsx", "accept-invite/page.tsx", "reset-password/page.tsx"]) {
    const source = fs.readFileSync(new URL(`../src/app/${file}`, import.meta.url), "utf8");
    assert.match(source, /<ZeronaGamesLogo\b/, file);
  }
});

test("the profile menu signs out locally by default and requires confirmation to sign out everywhere", async () => {
  const jsx = (type, props) => ({ type, props });
  let hook = 0;
  const state = [];
  const scopes = [];
  const prompts = [];
  let confirmed = false;
  let fail = false;
  const { AccountMenu } = load("src/app/zmm/account-menu.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useCallback: (fn) => fn,
      useEffect() {},
      useRef: () => ({ current: null }),
      useState: (initial) => {
        const index = hook++;
        state[index] ??= initial;
        return [state[index], (update) => { state[index] = typeof update === "function" ? update(state[index]) : update; }];
      },
      useSyncExternalStore: () => "brackets",
    },
    "next/link": { default: "link" },
    "@/lib/tournament-navigation": tournamentNavigation,
    "@/lib/tournament-preference": {},
  }, {
    window: { confirm: (message) => { prompts.push(message); return confirmed; } },
  });
  const render = (accountMenuProps = {}) => {
    hook = 0;
    return AccountMenu({
      profile: { user_id: userId, username: "familyplayer" },
      onSignOut: async (scope) => {
        scopes.push(scope);
        if (fail) throw new Error("sign-out failed");
      },
      ...accountMenuProps,
    });
  };

  const trigger = nodes(render()).find((node) => node.type === "button");
  assert.equal(trigger.props["aria-label"], "Account menu");
  assert.equal(trigger.props.children.type, "UserRound");
  assert.equal(trigger.props["aria-expanded"], false);
  trigger.props.onClick();

  const dialog = nodes(render()).find((node) => node.props.role === "dialog");
  assert.ok(nodes(dialog).some((node) =>
    Array.isArray(node.props.children) && node.props.children.join("") === "@familyplayer"));
  const history = (props) => nodes(render(props)).filter((node) => Array.isArray(node.props.children) &&
    node.props.children.includes("History"));
  assert.equal(history()[0].props.href, "/zmm/history");
  for (const href of ["/zmm/spreadsheet?season=2025", "/z-bowl/history", "/z-bowl/spreadsheet?season=2025"]) {
    const links = history({ historyHref: href });
    assert.equal(links.length, 1);
    assert.equal(links[0].props.href, href);
  }
  assert.equal(history({ historyHref: null })[0].props.disabled, true);
  assert.equal(history({ historyShortcutVisible: false }).length, 0);
  const navigation = [];
  history({ historyHref: "/zmm/spreadsheet?season=2025",
    onOpenHistory: () => navigation.push("open") })[0].props.onNavigate({ preventDefault() { navigation.push("prevent"); } });
  assert.deepEqual(navigation, ["prevent", "open"]);
  const local = nodes(dialog).find((node) => node.type === "button" && node.props.children.includes("Sign out"));
  const global = nodes(dialog).find((node) => node.type === "button" && node.props.children === "Sign out everywhere");
  await global.props.onClick();
  assert.deepEqual(scopes, []);
  assert.match(prompts[0], /all browsers and devices/);

  await local.props.onClick();
  assert.deepEqual(scopes, ["local"]);
  assert.equal(prompts.length, 1);
  assert.equal(nodes(render()).some((node) => node.props.role === "dialog"), false);

  trigger.props.onClick();
  confirmed = true;
  fail = true;
  await global.props.onClick();
  assert.deepEqual(scopes, ["local", "global"]);
  assert.equal(prompts.length, 2);
  assert.ok(nodes(render()).some((node) => node.props.role === "alert"));
});

test("the production invitation keeps its original setup action and links to the public request form", () => {
  const html = fs.readFileSync(new URL("../supabase/email-templates/invite.html", import.meta.url), "utf8");
  assert.ok(html.includes('href="{{ .ConfirmationURL }}"'));
  assert.ok(html.includes('href="https://zeronagames.vercel.app/accept-invite?request-link=1"'));
  assert.ok(html.includes(">Request a new link</a>"));
  assert.doesNotMatch(html, /localhost|zmm-[^.]+\.vercel\.app/i);
});

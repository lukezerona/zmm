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
const authNavigation = load("src/lib/auth-navigation.ts", {});
const request = (body) => new Request("https://zmm.example.test/api/auth/recover", {
  method: "POST", body: JSON.stringify(body),
});

test("only the commissioner can relink one unassigned entry without editing picks or payments", async () => {
  const bracketId = "b1000000-0000-4000-8000-000000000001";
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
              ? { data: lookupFound ? { user_id: userId, username: "familyplayer" } : null }
              : { data: assigned ? null : { id: bracketId, is_primary: true } },
          };
          return chain;
        },
      }),
    },
  });

  const call = (pool = "zmm", token = "fixture") => PUT(new Request(
    `https://zmm.example.test/api/commissioner/payments?pool=${pool}`, {
      method: "PUT",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: JSON.stringify({ bracketId, username: " @FamilyPlayer " }),
    },
  ));

  assert.equal((await call("zmm", "")).status, 401);
  assert.equal((await call()).status, 403);
  assert.deepEqual(calls, []);
  commissioner = true;
  lookupFound = false;
  assert.equal((await call()).status, 404);
  assert.ok(calls.every((call) => call[0] !== "update"));
  lookupFound = true;
  for (const [pool, table] of [["zmm", "brackets"], ["z-bowl", "zbowl_entries"]]) {
    calls.length = 0;
    const response = await call(pool);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal((await response.json()).username, "familyplayer");
    assert.deepEqual(calls, [
      ["from", "profiles"], ["eq", "username", "familyplayer"],
      ["from", table], ["update", [["user_id", userId]]],
      ["eq", "id", bracketId], ["is", "user_id", null],
    ]);
  }
  assigned = true;
  assert.equal((await call()).status, 409);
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

function renderWithHooks(file, imports, globals = {}) {
  const state = [], refs = [], effects = [], deps = [];
  let stateIndex, refIndex, effectIndex;
  const jsx = (type, props) => ({ type, props });
  const react = {
    useState(initial) {
      const i = stateIndex++;
      if (!(i in state)) state[i] = initial;
      return [state[i], (value) => { state[i] = typeof value === "function" ? value(state[i]) : value; }];
    },
    useEffect(fn, nextDeps) {
      const i = effectIndex++;
      if (!deps[i] || nextDeps.some((value, n) => value !== deps[i][n])) {
        deps[i] = nextDeps;
        effects.push(fn);
      }
    },
    useMemo: (fn) => fn(),
    useSyncExternalStore: (_, getSnapshot) => getSnapshot(),
    useRef(initial) {
      const i = refIndex++;
      return refs[i] ??= { current: initial };
    },
  };
  const Component = load(file, {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "next/image": { default: "image" },
    "@/components/game-branding": { ZeronaGamesLogo: "zerona-games-logo", ZmmHeaderBrand: "zmm-header-brand" },
    "@/lib/tournament-navigation": tournamentNavigation,
    "@/lib/entry-countdown": entryCountdown,
    ...imports,
  }, globals).default;
  return {
    render() { stateIndex = refIndex = effectIndex = 0; return Component(); },
    async runEffects() {
      effects.splice(0).forEach((fn) => fn());
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree?.props) return [];
  return [tree, ...nodes(tree.props.children)];
}

const router = { push() {}, replace() {} };
const navigation = { "next/navigation": { useRouter: () => router } };
const submit = { preventDefault() {}, nativeEvent: { submitter: { value: "blank" } } };

test("the recovery form uses email autofill and sends the email field even after a username was entered", async () => {
  const posted = [];
  const { POST } = recoveryFixture({ error: null });
  const ui = renderWithHooks("src/app/page.tsx", {
    ...navigation,
    "@/lib/auth-navigation": { RETURN_TO_SIGN_IN_SESSION_KEY: "fixture" },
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

test("invite setup with a regular email still creates a username and can sign in with it", async () => {
  const account = { id: userId, email };
  let profile;
  let savedPassword;
  const redirects = [];
  const inviteRouter = { replace: (url) => redirects.push(url) };
  const ui = renderWithHooks("src/app/accept-invite/page.tsx", {
    ...navigation,
    "next/navigation": { useRouter: () => inviteRouter },
    "@/lib/auth-navigation": { RETURN_TO_SIGN_IN_SESSION_KEY: "fixture" },
    "@/lib/tournament-lifecycle": {
      getTournamentLifecycle: async () => ({ phase: "picks_open" }),
      tournamentDestination: ({ phase }) => phase === "picks_open" ? "/march-madness-selection" : "/zmm",
    },
    "@/lib/supabase": { supabase: {
      auth: {
        getSession: async () => ({ data: { session: { user: account } } }),
        updateUser: async ({ password }) => { savedPassword = password; return { error: null }; },
      },
      from(table) {
        assert.equal(table, "profiles");
        return {
          select() { return this; },
          eq() { return this; },
          maybeSingle: async () => ({ data: null, error: null }),
          insert: async (row) => { profile = row; return { error: null }; },
        };
      },
    } },
  });
  ui.render();
  await ui.runEffects();
  for (const [id, value] of [["username", "FamilyPlayer"], ["password", "fixture-password"], ["confirm-password", "fixture-password"]]) {
    nodes(ui.render()).find((node) => node.props.id === id).props.onChange({ target: { value } });
  }
  await nodes(ui.render()).find((node) => node.type === "form").props.onSubmit(submit);
  assert.deepEqual({ ...profile }, { user_id: userId, username: "familyplayer" });
  const continueButton = nodes(ui.render()).find((node) => node.props.children === "Continue to March Madness");
  await continueButton.props.onClick();
  assert.deepEqual(redirects, ["/march-madness-selection"]);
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

test("ZMM opens an unsaved first draft, saves it once, then updates it and adds family brackets", async () => {
  const written = [];
  const updates = [];
  let rejectFirstSave = true;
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
    "./bracket-utils": { buildTournamentModel: () => ({}), deriveBracket: () => ({}), pickCount: () => 0, sanitizePicks: (_, picks) => picks },
  }, {
    window: { setInterval: () => 1, addEventListener() {} },
  });
  ui.render();
  await ui.runEffects();
  assert.equal(written.length, 0);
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

  board().props.onTiebreakerChange("151");
  await byLabel("Save bracket").props.onClick();
  assert.equal(written.length, 1);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].tiebreaker_total, 151);
  assert.equal(byLabel("Add another family bracket").props.disabled, false);
  find((props) => props["aria-label"] === "Add another family bracket").props.onClick();
  find((props) => props["aria-label"] === "New bracket display name").props.onChange({ target: { value: "Morgan" } });
  const create = find((props) => typeof props.onSubmit === "function" && nodes(props.children).some((node) => node.props.value === "blank"));
  await create.props.onSubmit(submit);
  assert.deepEqual(written.map((data) => data.display_name), ["Alex", "Morgan"]);
  assert.equal(written.every((data) => data.season_year === 2027), true);
  assert.equal(Object.keys(written[1].picks).length, 0);
});

test("March Madness uses /zmm while open entries and saved spreadsheet preferences still take priority", () => {
  let startingScreen = "brackets";
  const preference = load("src/lib/tournament-preference.ts", {
    "./tournament-navigation": tournamentNavigation,
  }, { window: { localStorage: { getItem: () => startingScreen } } });
  const { tournamentDestination } = load("src/lib/tournament-lifecycle.ts", {
    "./tournament-navigation": tournamentNavigation,
    "./tournament-preference": preference,
  });
  assert.equal(tournamentDestination({ phase: "picks_open" }), "/march-madness-selection");
  assert.equal(tournamentDestination({ phase: "final" }), "/zmm");
  startingScreen = "spreadsheet";
  assert.equal(tournamentDestination({ phase: "live" }), "/zmm/spreadsheet");
  assert.equal(tournamentDestination({ phase: "picks_open" }), "/march-madness-selection");
});

test("commissioner links return to /zmm or the exact selected archive year and reject external destinations", () => {
  const { resolveCommissionerReturnDestination: back, getCommissionerHref } = tournamentNavigation;
  assert.equal(back(null).href, "/zmm");
  assert.equal(back("/zmm").href, "/zmm");
  assert.equal(back("/bracket").href, "/zmm");
  assert.equal(back("/march-madness-selection").href, "/march-madness-selection");
  assert.equal(back("/zmm/history?season=2025").href, "/zmm/history?season=2025");
  assert.equal(back("/zmm/spreadsheet?season=2024").href, "/zmm/spreadsheet?season=2024");
  assert.equal(back("/zmm/history?season=oops").href, "/zmm/history");
  assert.equal(back("//example.invalid/zmm").href, "/zmm");
  assert.equal(getCommissionerHref(), "/zmm/commissioner");
  assert.equal(getCommissionerHref("/march-madness-selection"), "/zmm/commissioner?returnTo=%2Fmarch-madness-selection");
  assert.equal(getCommissionerHref("/zmm/history?season=2025"), "/zmm/commissioner?returnTo=%2Fzmm%2Fhistory%3Fseason%3D2025");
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

test("the Games arrow is separate from the guarded Tournament Central logo link", () => {
  const jsx = (type, props) => ({ type, props });
  let open = false;
  const { GameSwitcher, ZmmHeaderBrand } = load("src/components/game-branding.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useEffect() {},
      useId: () => "games-panel",
      useRef: () => ({ current: null }),
      useState: () => [open, (update) => { open = update(open); }],
    },
    "next/link": { default: "link" },
    "next/image": { default: "image" },
    "@/lib/tournament-navigation": tournamentNavigation,
  });
  const brand = ZmmHeaderBrand({ canNavigateHome: () => false });
  const [logo, gamesArrow] = brand.props.children;
  assert.equal(logo.props.href, "/zmm");
  assert.equal(logo.props.children.props.src, "/zmm-logo.png");
  let prevented = false;
  logo.props.onNavigate({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(gamesArrow.type, GameSwitcher);

  const switcher = GameSwitcher({});
  const trigger = nodes(switcher).find((node) => node.props["aria-controls"] === "games-panel");
  assert.equal(trigger.props["aria-label"], "Switch games");
  assert.equal(trigger.props.children.type, "ChevronDown");
  assert.equal(trigger.props["aria-expanded"], false);
  assert.equal(nodes(switcher).find((node) => node.type === "nav").props.hidden, true);
  trigger.props.onClick();
  const panel = nodes(GameSwitcher({})).find((node) => node.type === "nav");
  assert.equal(panel.props["aria-label"], "Games");
  assert.equal(panel.props.hidden, false);
  const gameNodes = nodes(panel);
  assert.equal(gameNodes.find((node) => node.props["aria-current"] === "true").props.children, "March Madness");
  const bowl = gameNodes.find((node) => node.type === "button" && node.props.children === "Bowl Games");
  assert.equal(bowl.props.disabled, true);
  assert.equal(bowl.props.onClick, undefined);
  assert.equal(bowl.props.children, "Bowl Games");
  assert.equal(gameNodes.some((node) => node.props.children === "Coming soon" || node.props.children === "Zerona Games"), false);
  assert.equal(gameNodes.some((node) => node.props.href), false);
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

test("the profile icon opens the account menu without showing a username in the header", () => {
  const jsx = (type, props) => ({ type, props });
  let open = false;
  const { AccountMenu } = load("src/app/zmm/account-menu.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useEffect() {},
      useRef: () => ({ current: null }),
      useState: () => [open, (update) => { open = update(open); }],
      useSyncExternalStore: () => "brackets",
    },
    "next/link": { default: "link" },
    "@/lib/tournament-navigation": tournamentNavigation,
    "@/lib/tournament-preference": {},
  });
  const render = () => AccountMenu({
    profile: { user_id: userId, username: "familyplayer" },
    onSignOut: async () => {},
  });

  const trigger = nodes(render()).find((node) => node.type === "button");
  assert.equal(trigger.props["aria-label"], "Account menu");
  assert.equal(trigger.props.children.type, "UserRound");
  assert.equal(trigger.props["aria-expanded"], false);
  trigger.props.onClick();

  const dialog = nodes(render()).find((node) => node.props.role === "dialog");
  assert.ok(nodes(dialog).some((node) =>
    Array.isArray(node.props.children) && node.props.children.join("") === "@familyplayer"));
  assert.ok(nodes(dialog).some((node) =>
    node.type === "button" && node.props.children.includes("Sign out")));
});

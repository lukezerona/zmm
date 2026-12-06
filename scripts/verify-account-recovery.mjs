import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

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
const request = (body) => new Request("https://zmm.example.test/api/auth/recover", {
  method: "POST", body: JSON.stringify(body),
});

function recoveryFixture(result, configured = true) {
  const calls = [];
  const { POST } = load("src/app/api/auth/recover/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/supabase-server": {
      getServerAuthClient: () => configured ? {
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

test("the reset page still updates the authenticated account's password", async () => {
  const writes = [];
  const ui = renderWithHooks("src/app/reset-password/page.tsx", {
    ...navigation,
    "@/lib/supabase": { supabase: { auth: {
      getSession: async () => ({ data: { session: { user: { id: userId, email } } } }),
      updateUser: async (values) => { writes.push(values); return { error: null }; },
    } } },
  });
  ui.render();
  await ui.runEffects();
  for (const id of ["password", "confirm"]) {
    nodes(ui.render()).find((node) => node.props.id === id).props.onChange({
      target: { value: "fixture-new-password" },
    });
  }
  await nodes(ui.render()).find((node) => node.type === "form").props.onSubmit(submit);
  assert.deepEqual(writes.map((values) => ({ ...values })), [{ password: "fixture-new-password" }]);
  assert.ok(nodes(ui.render()).some((node) => node.props.children === "Password updated"));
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
      tournamentDestination: ({ phase }) => phase === "picks_open" ? "/bracket" : "/zmm",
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
  assert.deepEqual(redirects, ["/bracket"]);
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

test("an account with a regular email can create a primary bracket and an extra family bracket under the same user ID", async () => {
  const written = [];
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
      return { ...query([]), insert(data) {
        assert.equal(data.user_id, userId);
        assert.equal("email" in data, false);
        written.push(data);
        return query({ ...data, id: "bracket-" + written.length, is_primary: written.length === 1 });
      } };
    },
  };
  const ui = renderWithHooks("src/app/bracket/page.tsx", {
    ...navigation,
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
  assert.equal(written.length, 1);
  const find = (predicate) => nodes(ui.render()).find((node) => predicate(node.props));
  find((props) => props["aria-label"] === "Add another family bracket").props.onClick();
  find((props) => props["aria-label"] === "New bracket display name").props.onChange({ target: { value: "Morgan" } });
  const create = find((props) => typeof props.onSubmit === "function" && nodes(props.children).some((node) => node.props.value === "blank"));
  await create.props.onSubmit(submit);
  assert.deepEqual(written.map((data) => data.display_name), ["familyplayer", "Morgan"]);
  assert.equal(written.every((data) => data.season_year === 2027 && Object.keys(data.picks).length === 0), true);
});

test("March Madness uses /zmm while open entries and saved spreadsheet preferences still take priority", () => {
  let startingScreen = "brackets";
  const preference = load("src/lib/tournament-preference.ts", {
    "./tournament-navigation": tournamentNavigation,
  }, { window: { localStorage: { getItem: () => startingScreen } } });
  const { tournamentDestination } = load("src/lib/tournament-lifecycle.ts", {
    "./tournament-preference": preference,
  });
  assert.equal(tournamentDestination({ phase: "picks_open" }), "/bracket");
  assert.equal(tournamentDestination({ phase: "final" }), "/zmm");
  startingScreen = "spreadsheet";
  assert.equal(tournamentDestination({ phase: "live" }), "/zmm/spreadsheet");
  assert.equal(tournamentDestination({ phase: "picks_open" }), "/bracket");
});

test("commissioner links return to /zmm or the exact selected archive year and reject external destinations", () => {
  const { resolveCommissionerReturnDestination: back } = tournamentNavigation;
  assert.equal(back(null).href, "/zmm");
  assert.equal(back("/zmm").href, "/zmm");
  assert.equal(back("/bracket").href, "/bracket");
  assert.equal(back("/zmm/history?season=2025").href, "/zmm/history?season=2025");
  assert.equal(back("/zmm/spreadsheet?season=2024").href, "/zmm/spreadsheet?season=2024");
  assert.equal(back("/zmm/history?season=oops").href, "/zmm/history");
  assert.equal(back("//example.invalid/zmm").href, "/zmm");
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
  for (const file of ["zmm/page.tsx", "zmm/history/page.tsx", "bracket/page.tsx", "zmm/spreadsheet/page.tsx"]) {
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

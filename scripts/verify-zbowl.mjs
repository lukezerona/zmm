import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function loadRules(file, imports = {}) {
  const exports = {};
  const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  runInNewContext(outputText, { exports, require: (path) => {
    assert.ok(path in imports, `Unexpected import: ${path}`);
    return imports[path];
  } }, { filename: file });
  return exports;
}
const easternGameDay = loadRules("src/lib/eastern-game-day.ts");
const rules = loadRules("src/lib/zbowl.ts", { "./eastern-game-day": easternGameDay });
const zmmGameDay = loadRules("src/app/zmm/game-day.ts", { "../../lib/eastern-game-day": easternGameDay });
const sheet = {};
const sheetSource = readFileSync(new URL("../src/app/bowl-games/bowl-spreadsheet-model.ts", import.meta.url), "utf8");
runInNewContext(ts.transpileModule(sheetSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: sheet, require: (path) => {
  assert.equal(path, "../../lib/zbowl");
  return rules;
} }, { filename: "bowl-spreadsheet-model.ts" });
const fixture = JSON.parse(readFileSync(new URL("./fixtures/zbowl-2025-practice.json", import.meta.url)));
const games = fixture.games.map((game) => ({ ...game, kickoff_at: game.source_kickoff_at, status: "scheduled" }));
const bowl = games.find((game) => game.round_number === 0);
const final = games.find((game) => game.is_championship);
const blank = { id: null, display_name: "Sample", picks: {}, tiebreaker_total: null };

test("ZMM keeps an after-midnight tipoff in the previous slate, including during daylight saving time", () => {
  const game = (id, starts_at, status_state = "pre", completed = false, round_number = 1) =>
    ({ id, starts_at, status_state, completed, round_number });
  const slate = [
    game("next", "2026-03-20T10:00:00Z"),
    game("overnight", "2026-03-20T04:15:00Z", "in"),
    game("late", "2026-03-20T04:45:00Z"),
    game("evening", "2026-03-19T23:00:00Z", "post", true),
    game("play-in", "2026-03-18T23:00:00Z", "post", true, 0),
    game("later", "2026-03-22T17:00:00Z"),
  ];
  const show = (time, preview = false) => zmmGameDay.selectMarchMadnessGameDay(slate, new Date(time), preview);
  const keys = (items) => Array.from(items, ({ id }) => id);
  const preview = show("2026-03-17T17:00:00Z", true);
  assert.match(preview.label, /March 19/);
  assert.deepEqual(keys(preview.games), ["overnight", "late", "evening"]);
  const lastMinute = show("2026-03-20T09:59:59Z");
  assert.equal(lastMinute.label, preview.label);
  assert.deepEqual(keys(lastMinute.live), ["overnight"]);
  assert.deepEqual(keys(lastMinute.upcoming), ["late"]);
  assert.deepEqual(keys(lastMinute.final), ["evening"]);
  const cutoff = show("2026-03-20T10:00:00Z");
  assert.deepEqual(keys(cutoff.games), ["next"]);
  assert.match(cutoff.label, /March 20/);
  const idle = show("2026-03-21T16:00:00Z");
  assert.equal(idle.games.length, 0);
  assert.match(idle.nextGameDayLabel, /March 22/);
  assert.equal(show("2026-03-24T16:00:00Z").nextGameDayLabel, null);
});

test("both games share the Eastern cutoff across the year boundary in standard time", () => {
  for (const time of ["2027-01-01T05:15:00Z", "2027-01-01T10:59:59Z"]) {
    assert.equal(easternGameDay.easternGameDayKey(Date.parse(time)), "2026-12-31");
    assert.equal(rules.easternBowlDay(Date.parse(time)), "2026-12-31");
  }
  assert.equal(rules.easternBowlDay(Date.parse("2027-01-01T11:00:00Z")), "2027-01-01");
});

test("Game Day adds the actual CFP round only to bowls in the playoff", () => {
  const roseBowl = games.find(({ title }) => title === "Rose Bowl");
  assert.equal(rules.getZBowlNamedPlayoffRound(roseBowl, final.round_number), "CFP Quarterfinals");
  assert.equal(rules.getZBowlNamedPlayoffRound({ ...roseBowl, round_number: 3 }, 4), "CFP Semifinals");
  assert.equal(rules.getZBowlNamedPlayoffRound({ ...roseBowl, round_number: 3 }, 5), "CFP Quarterfinals");
  assert.equal(rules.getZBowlNamedPlayoffRound({ ...roseBowl, title: "CFP Quarterfinal - Rose Bowl" }, 4), null);
  assert.equal(rules.getZBowlNamedPlayoffRound(final, final.round_number), null);
  assert.equal(rules.getZBowlNamedPlayoffRound(bowl, final.round_number), null);
});

test("bowl spreadsheet promotes its live slate and reverses completed playoff rounds", () => {
  const live = games.map((game) => game === bowl ? { ...game, status: "live" } : game);
  const active = sheet.buildBowlSheetGroups(live, Date.parse(bowl.kickoff_at));
  assert.equal(active[0].games[0].game_key, bowl.game_key);
  assert.equal(active.flatMap(({ games }) => games).length, games.length);
  const archived = sheet.buildBowlSheetGroups(games.map((game) => ({ ...game, status: "final" })), Date.parse(final.kickoff_at));
  assert.equal(archived[0].games[0].is_championship, true);
  assert.equal(archived.at(-1).round, 0);
  assert.equal(sheet.buildBowlSheetGroups(live, Date.parse(bowl.kickoff_at), true)[0].round, final.round_number);
});

test("bowl spreadsheet interleaves CFP and bowls in the same game-day queue", () => {
  const game = (game_key, round_number, kickoff_at, status = "scheduled") => ({ ...bowl, game_key, round_number, kickoff_at, status });
  const slate = [
    game("tomorrow-cfp", 2, "2025-12-21T23:00:00Z"),
    game("stale-bowl", 0, "2025-12-15T19:00:00Z"),
    game("older-final", 1, "2025-12-19T19:00:00Z", "final"),
    game("today-final", 0, "2025-12-20T19:00:00Z", "final"),
    game("live-cfp", 1, "2025-12-20T22:00:00Z", "live"),
    game("today-cfp", 1, "2025-12-21T01:00:00Z"),
    game("tonight-bowl", 0, "2025-12-21T04:00:00Z"),
    game("tomorrow-bowl", 0, "2025-12-21T18:00:00Z"),
  ];
  const order = (time, list = slate) => Array.from(sheet.buildBowlSheetGroups(list, Date.parse(time)),
    ({ id, games }) => [id, Array.from(games, ({ game_key }) => game_key)]);
  assert.deepEqual(order("2025-12-20T23:00:00Z"), [
    ["live", ["live-cfp"]], ["today", ["today-cfp", "tonight-bowl"]], ["todayFinal", ["today-final"]],
    ["upcoming", ["tomorrow-bowl", "tomorrow-cfp", "stale-bowl"]], ["earlier", ["older-final"]],
  ]);
  assert.equal(sheet.buildBowlSheetGroups(slate, Date.parse("2025-12-20T23:00:00Z")).find(({ id }) => id === "today").date, "Dec 20");

  const played = slate.map((game) => ["live-cfp", "today-cfp", "tonight-bowl"].includes(game.game_key) ? { ...game, status: "final" } : game);
  assert.deepEqual(order("2025-12-21T10:59:00Z", played)[0], ["todayFinal", ["today-final", "live-cfp", "today-cfp", "tonight-bowl"]]);
  assert.deepEqual(order("2025-12-21T11:00:00Z", played)[0], ["today", ["tomorrow-bowl", "tomorrow-cfp"]]);
  assert.deepEqual(order("2025-12-21T11:00:00Z", played).at(-1), ["earlier", ["today-cfp", "live-cfp", "older-final", "tonight-bowl", "today-final"]]);
  assert.deepEqual(order("2025-12-18T12:00:00Z", played)[0], ["upcoming", ["tomorrow-bowl", "tomorrow-cfp", "stale-bowl"]]);
  assert.equal(sheet.bowlSheetGameBadge(2, 4), "CFP Quarterfinals · 2 pts");
});

test("Rain Man honors official results, permits a known team, and drops an invalidated downstream pick", () => {
  const feeder = games.find((game) => game.round_number === 1);
  const next = games.find((game) => game.top_from === feeder.game_key || game.bottom_from === feeder.game_key);
  const bye = next.top_team ?? next.bottom_team;
  const official = games.map((game) => game === feeder
    ? { ...game, status: "final", winner_team_id: feeder.top_team.id } : game);
  const scenario = sheet.projectBowlSpreadsheet(official, {
    [feeder.game_key]: feeder.bottom_team.id, [next.game_key]: feeder.bottom_team.id,
  }, "49");
  assert.equal(scenario.actual[feeder.game_key], feeder.top_team.id);
  assert.equal(scenario.picks[next.game_key], undefined);
  const oneKnownTeam = sheet.projectBowlSpreadsheet(games, { [next.game_key]: bye.id }, "49");
  assert.equal(oneKnownTeam.picks[next.game_key], bye.id);
  assert.equal(oneKnownTeam.games.find((game) => game.game_key === next.game_key).status, "final");
  assert.equal(next.status, "scheduled");
  assert.equal(sheet.bowlSheetPickTone(next.game_key, bye.id, {}, oneKnownTeam.picks), "projectedCorrectPick");
});

test("a projected championship tiebreaker does not change the official schedule", () => {
  const selections = {};
  for (const game of rules.orderZBowlGames(games)) {
    const matchup = rules.deriveZBowlBoard(games, selections).board.find(({ game: item }) => item === game);
    selections[game.game_key] = matchup.top.id;
  }
  const projection = sheet.projectBowlSpreadsheet(games, selections, "57");
  assert.equal(projection.games.find((game) => game.is_championship).total_score, 57);
  assert.equal(final.status, "scheduled");
  assert.equal(sheet.projectBowlSpreadsheet(games, selections, "-1").games.find((game) => game.is_championship).total_score, null);
});

test("six sample FBS bowls plus the complete 12-team CFP bracket are worth 34 points", () => {
  assert.equal(games.filter((game) => game.round_number === 0).length, 6);
  assert.equal(games.some((game) => /celebration/i.test(game.title)), false);
  assert.equal(rules.zbowlMaxPoints(games.filter((game) => game.round_number > 0)), 28);
  assert.equal(rules.zbowlMaxPoints(games), 34);
  assert.equal(rules.deriveZBowlBoard(games, {}).board.find((x) => x.game.top_from).top, null);
});

test("each practice bowl has two pre-bowl records and a stadium with city and state", () => {
  for (const game of games.filter((item) => item.round_number === 0)) {
    assert.match(game.top_team.record, /^\d+-\d+$/);
    assert.match(game.bottom_team.record, /^\d+-\d+$/);
    assert.match(game.venue, / · .+, [A-Z]{2}$/);
  }
});

test("missing picks split by tab, ignore canceled games, and count the tiebreaker separately", () => {
  const schedule = games.map((game) => game === bowl ? { ...game, status: "canceled" } : game);
  const board = rules.deriveZBowlBoard(schedule, { "cfp-1-1": "201" }).board;
  assert.deepEqual({ ...rules.getZBowlMissingPicks(board, "") }, { bowls: 5, playoff: 10, tiebreak: true });
  assert.deepEqual({ ...rules.getZBowlMissingPicks(board, "0") }, { bowls: 5, playoff: 10, tiebreak: false });
  assert.equal(rules.getZBowlMissingPicks(board, "2.5").tiebreak, true);
  const picked = {};
  for (const game of rules.orderZBowlGames(schedule)) {
    const slot = rules.deriveZBowlBoard(schedule, picked).board.find(({ game: item }) => item === game);
    if (game.status !== "canceled" && game !== final) picked[game.game_key] = (slot.top ?? slot.bottom).id;
  }
  const nearlyComplete = rules.deriveZBowlBoard(schedule, picked).board;
  assert.deepEqual({ ...rules.getZBowlMissingPicks(nearlyComplete, "48") }, { bowls: 0, playoff: 1, tiebreak: false });
});

test("round weights follow the graph rather than a fixed playoff size", () => {
  const rounds = [8, 8, 4, 2, 1];
  const proposed = rounds.flatMap((count, index) => Array.from({ length: count }, () => ({
    round_number: index + 1, status: "scheduled",
  })));
  assert.deepEqual(rounds.map((_, i) => rules.zbowlRoundPoints(i + 1)), [1, 2, 4, 8, 16]);
  assert.equal(rules.zbowlMaxPoints(proposed), 72);
});

test("left-to-right playoff columns preserve championship feeders and keep byes in line", () => {
  const layout = rules.layoutZBowlPlayoff(games);
  assert.equal(layout.positions.size, 11);
  assert.equal(layout.rows, 4);
  const top = layout.positions.get(final.top_from);
  const bottom = layout.positions.get(final.bottom_from);
  assert.ok(top < bottom);
  assert.equal(layout.positions.get(final.game_key), (top + bottom) / 2);
  const early = games.find((game) => game.game_key === "cfp-2-1");
  const feederPosition = layout.positions.get(early.top_from ?? early.bottom_from);
  assert.equal(feederPosition, layout.positions.get(early.game_key));
  const partial = rules.layoutZBowlPlayoff(games.filter((game) => game.game_key !== "cfp-3-1"));
  assert.equal(partial.positions.size, 10);
  assert.ok(partial.positions.has(early.game_key));
});

test("changing an early pick clears dependent picks, keeps sides stable, and leaves another path alone", () => {
  let picks = {};
  for (const [slot, team] of [["cfp-1-1", "333"], ["cfp-2-1", "333"], ["cfp-2-2", "2641"], ["cfp-3-1", "333"], ["cfp-final", "333"]]) {
    picks = rules.changeZBowlPick(games, picks, slot, team);
  }
  assert.equal(picks["cfp-final"], "333");
  picks = rules.changeZBowlPick(games, picks, "cfp-1-1", "201");
  assert.deepEqual({ ...picks }, { "cfp-1-1": "201", "cfp-2-2": "2641" });
  const semi = rules.deriveZBowlBoard(games, picks).board.find((x) => x.game.game_key === "cfp-3-1");
  assert.equal(semi.top, null);
  assert.equal(semi.bottom.id, "2641");
  picks = rules.changeZBowlPick(games, picks, "cfp-3-1", "2641");
  assert.equal(picks["cfp-3-1"], "2641");
});

test("only final results score and distance to championship total breaks ties", () => {
  const outcomes = games.map((game) =>
    game.game_key === bowl.game_key ? { ...game, status: "final", winner_team_id: bowl.top_team.id }
      : game === final ? { ...game, status: "final", total_score: 48, winner_team_id: "84" }
        : game);
  const entry = { ...blank, picks: { [bowl.game_key]: bowl.top_team.id }, tiebreaker_total: 49 };
  assert.equal(rules.scoreZBowlEntry(games, entry).points, 0);
  const a = rules.scoreZBowlEntry(outcomes, entry);
  const b = rules.scoreZBowlEntry(outcomes, { ...entry, tiebreaker_total: 46 });
  const c = rules.scoreZBowlEntry(outcomes, { ...entry, tiebreaker_total: 47 });
  assert.equal(a.points, 1);
  assert.equal(a.tiebreakDistance, 1);
  assert.ok(rules.compareZBowlScores(a, b) < 0);
  assert.equal(rules.compareZBowlScores(a, c), 0);
});

test("Tournament Central shows actual winners only and does not advance scheduled teams", () => {
  const schedule = games.map((game) => {
    if (game.game_key === "cfp-1-1") return { ...game, status: "final", winner_team_id: "201" };
    if (game.game_key === "cfp-1-2") return { ...game, status: "live", winner_team_id: "2641" };
    return game;
  });
  const byId = new Map(rules.deriveZBowlResults(schedule).map((item) => [item.game.game_key, item]));
  assert.equal(byId.get("cfp-1-1").winner.id, "201");
  assert.equal(byId.get("cfp-1-2").winner, null);
  assert.ok([byId.get("cfp-2-1").top?.id, byId.get("cfp-2-1").bottom?.id].includes("201"));
  assert.equal(byId.get("cfp-final").winner, null);
});

test("later playoff game details wait for the real matchup, including bye teams", () => {
  const confirmed = (schedule) => rules.getConfirmedZBowlPlayoffMatchups(rules.deriveZBowlResults(schedule));
  const finish = (game, winner_team_id) => ({ ...game, status: "final", winner_team_id });
  const opening = confirmed(games);
  assert.equal(opening.has("cfp-1-1"), true);
  assert.equal(opening.has("cfp-2-1"), false);
  const afterOregonWins = games.map((game) => game.game_key === "cfp-1-1" ? finish(game, "333") : game);
  assert.equal(confirmed(afterOregonWins).has("cfp-2-1"), true);

  const quarterfinals = afterOregonWins.map((game) => {
    if (game.game_key === "cfp-1-2") return finish(game, game.top_team.id);
    return game;
  });
  const firstSemi = quarterfinals.find((game) => game.game_key === "cfp-3-1");
  const quarterTwo = quarterfinals.find((game) => game.game_key === firstSemi.bottom_from);
  const quarterTwoBye = quarterTwo.top_team ?? quarterTwo.bottom_team;
  const withPreviewTeam = quarterfinals.map((game) => game === firstSemi
    ? { ...game, bottom_team: quarterTwoBye } : game.game_key === firstSemi.top_from ? finish(game, "84") : game);
  assert.equal(confirmed(withPreviewTeam).has(firstSemi.game_key), false);
  const bothFinished = withPreviewTeam.map((game) => game === quarterTwo ? finish(game, quarterTwoBye.id) : game);
  assert.equal(confirmed(bothFinished).has(firstSemi.game_key), true);
  assert.equal(confirmed(bothFinished).has("cfp-final"), false);
  assert.equal(rules.isKnownZBowlTeam({ id: "tbd", name: " TBD " }), false);
});

test("game day previews the first slate, keeps overnight games together, and orders live before finals", () => {
  const gameAt = (game_key, kickoff_at, status) => ({ ...bowl, game_key, kickoff_at, status });
  const slate = [
    gameAt("final", "2026-12-18T00:30:00Z", "final"),
    gameAt("live", "2026-12-18T02:30:00Z", "live"),
    gameAt("overnight", "2026-12-18T06:30:00Z", "scheduled"),
    gameAt("another-day", "2026-12-20T01:30:00Z", "scheduled"),
    gameAt("canceled", "2026-12-18T02:00:00Z", "canceled"),
  ];
  const early = rules.selectZBowlGameDay(slate, Date.parse("2026-12-12T20:00:00Z"));
  assert.match(early.label, /December 17/);
  assert.deepEqual(Array.from(early.games, ({ game_key }) => game_key), ["live", "overnight", "final"]);
  const overnight = rules.selectZBowlGameDay(slate, Date.parse("2026-12-18T10:59:00Z"));
  assert.equal(overnight.label, early.label);
  const next = rules.selectZBowlGameDay(slate, Date.parse("2026-12-18T11:00:00Z"));
  assert.equal(next.games.length, 0);
  assert.match(next.nextGameDayLabel, /December 19/);
  const finished = rules.selectZBowlGameDay(slate, Date.parse("2026-12-22T12:00:00Z"));
  assert.equal(finished.nextGameDayLabel, null);
});

test("standings show public totals but hide pick-derived values before lock, then account for eliminated teams", () => {
  const picks = { "cfp-1-1": "333", "cfp-2-1": "333", "cfp-3-1": "333", "cfp-final": "333" };
  const entry = { id: "a", display_name: "Example", is_mine: true, picks, tiebreaker_total: 48 };
  const before = rules.buildZBowlLeaderboard(games, { locked: false, entries: [entry] })[0];
  assert.equal(before.rank, 1);
  assert.equal(before.points, 0);
  assert.equal(before.champion, null);
  assert.equal(before.tiebreaker, null);
  assert.equal(before.maxPoints, 34);
  assert.equal(before.payoutPercentage, 60);
  assert.equal(before.prize, 6);

  const open = rules.buildZBowlLeaderboard(games, { locked: true, entries: [entry] })[0];
  assert.equal(open.maxPoints, 15);
  assert.equal(open.champion.id, "333");
  const upset = games.map((game) => game.game_key === "cfp-1-1"
    ? { ...game, status: "final", winner_team_id: "201" } : game);
  const lost = rules.buildZBowlLeaderboard(upset, { locked: true, entries: [entry] })[0];
  assert.equal(lost.points, 0);
  assert.equal(lost.maxPoints, 0);
  assert.equal(lost.championStatus, "eliminated");
  assert.equal(rules.getZBowlPickOutcomes(upset, picks).get("cfp-1-1"), "incorrect");
});

test("before lock all entries tie for first and split the provisional pot with the schedule-based maximum", () => {
  const entries = Array.from({ length: 4 }, (_, index) => ({
    id: String(index), display_name: `Entry ${index}`, is_mine: index === 0,
    picks: { [final.game_key]: "333" }, tiebreaker_total: 40 + index,
  }));
  const schedule = games.map((game) => game === bowl ? { ...game, status: "canceled" }
    : game === final ? { ...game, status: "final", total_score: 40 } : game);

  const rows = rules.buildZBowlLeaderboard(schedule, { locked: false, entries });
  assert.deepEqual(Array.from(rows, (row) => [row.id, row.rank, row.points, row.maxPoints, row.prize]),
    entries.map(({ id }) => [id, 1, 0, 33, 10]));
  assert.ok(rows.every((row) => row.champion === null && row.tiebreaker === null && row.tiebreakDistance === null));
});

test("leaderboard shows provisional prizes and only available usernames on desktop and mobile", () => {
  const source = readFileSync(new URL("../src/app/bowl-games/bowl-games-leaderboard.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  const jsx = (type, props) => ({ type, props });
  let mobile = false;
  const PrintableLeaderboard = "printable-leaderboard";
  const liveStatusSource = readFileSync(new URL("../src/components/live-update-status.tsx", import.meta.url), "utf8");
  const liveStatusExports = {};
  runInNewContext(ts.transpileModule(liveStatusSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { exports: liveStatusExports, require: (path) => {
    if (path === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (path === "lucide-react") return { RefreshCw: "refresh-icon" };
    return { default: { spinning: "spinning" } };
  } });
  const rankSource = readFileSync(new URL("../src/app/zmm/leaderboard-rank.tsx", import.meta.url), "utf8");
  const rankExports = {};
  runInNewContext(ts.transpileModule(rankSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { exports: rankExports, require: (path) => {
    if (path === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (path === "lucide-react") return { Crown: "crown-icon", Medal: "medal-icon" };
    return { default: {} };
  } });
  runInNewContext(outputText, { exports, require: (path) => {
    if (path === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
    if (path === "react") return { useMemo: (fn) => fn() };
    if (path === "@/lib/zbowl") return rules;
    if (path === "@/components/live-update-status") return liveStatusExports;
    if (path.endsWith("/leaderboard-rank")) return rankExports;
    if (path.endsWith("/overflow-name")) return { OverflowName: ({ text }) => text };
    if (path.endsWith("/printable-leaderboard")) return { PrintableLeaderboard };
    if (path.endsWith("/use-mobile-tournament-viewport")) return { useMobileTournamentViewport: () => mobile };
    return { default: {} };
  } });
  const entries = [
    { id: "first", display_name: "Family", username: null, is_mine: true, picks: { [final.game_key]: "333" }, tiebreaker_total: 48 },
    { id: "second", display_name: "Friends", username: null, is_mine: false, picks: {}, tiebreaker_total: null },
  ];
  const rows = rules.buildZBowlLeaderboard(games, { locked: false, entries });
  const archiveRows = rules.buildZBowlLeaderboard(games, { locked: true, entries: [
    { ...entries[0], username: "luke" }, entries[1],
  ] });
  function* nodes(node) {
    if (Array.isArray(node)) for (const child of node) yield* nodes(child);
    else if (node && typeof node === "object") {
      if (typeof node.type === "function") yield* nodes(node.type(node.props));
      else { yield node; yield* nodes(node.props.children); }
    }
  }
  for (const phone of [false, true]) {
    mobile = phone;
    for (const [state, label] of [["connected", "Live updates connected"], ["updating", "Updating..."], ["failed", "Couldn’t refresh"]]) {
      const liveView = Array.from(nodes(exports.BowlGamesLeaderboard({
        rows, locked: false, seasonYear: 2025, onRefresh: () => {},
        updatedAt: new Date("2026-12-08T19:00:00Z"), liveUpdateState: state,
      })));
      const status = liveView.find(({props}) => props.role === "status" && props["data-state"] === state);
      assert.equal(status?.props.children[1].props.children, label);
      const refresh = liveView.find(({props}) => props["aria-label"] === "Refresh tournament data");
      assert.equal(refresh?.props.disabled, state === "updating");
      assert.equal(refresh?.props.children.type, "refresh-icon");
      assert.equal(refresh?.props.children.props.className, state === "updating" ? "spinning" : undefined);
    }
    const view = Array.from(nodes(exports.BowlGamesLeaderboard({ rows, locked: false, seasonYear: 2025, viewerUsername: "luke" })));
    assert.ok(view.some(({ type }) => type === (phone ? "ol" : "table")));
    assert.ok(view.some(({ props }) => props["aria-label"] === "Place 1"));
    assert.ok(view.some(({ type, props }) => type === (phone ? "dd" : "td") && props.children === 34));
    assert.ok(view.some(({ type, props }) => type === (phone ? "dd" : "td") && props.children === "$9.00"));
    assert.equal(view.filter(({ props }) => props.children === "Hidden").length, 4);
    const print = view.find(({ type }) => type === PrintableLeaderboard).props;
    assert.equal(print.hidePrivatePicks, true);
    assert.equal(print.rows[0].possiblePointsRemaining, 34);
    assert.equal(print.rows[0].rank, 1);
    assert.equal(print.rows[0].prize, 9);
    const handles = (tree) => tree.flatMap(({ type, props }) =>
      type === "span" && props.children?.props?.text?.startsWith("@") ? [props.children.props.text] : []);
    assert.deepEqual(handles(view), ["@luke"], "before lock the owner sees only their own handle");
    const archive = Array.from(nodes(exports.BowlGamesLeaderboard({
      rows: archiveRows, locked: true, seasonYear: 2025, viewerUsername: "different-viewer",
    })));
    assert.deepEqual(handles(archive), ["@luke"], "history shows a linked account handle and skips unassigned entries");
    const podiumView = Array.from(nodes(exports.BowlGamesLeaderboard({
      rows: [1, 2, 3, 4].map((rank) => ({ ...archiveRows[0], id: `place-${rank}`, rank })),
      locked: true, seasonYear: 2025,
    })));
    assert.deepEqual(podiumView.filter(({ props }) => props["data-place"]).map(({ props }) =>
      [props["data-place"], props.children[0].type]), [
      [1, "crown-icon"], [2, "medal-icon"], [3, "medal-icon"],
    ]);
    assert.ok(podiumView.some(({ props }) => props["aria-label"] === "Place 4" && !props["data-place"]));
  }
});

test("standings flag only entries explicitly reported as unpaid, even before picks lock", () => {
  const entry = { is_mine: false, picks: null, tiebreaker_total: null };
  const entries = [
    { ...entry, id: "paid", display_name: "Paid", is_paid: true },
    { ...entry, id: "unpaid", display_name: "Unpaid", is_paid: false },
    { ...entry, id: "unreported", display_name: "Unreported" },
  ];
  for (const locked of [false, true]) {
    const rows = rules.buildZBowlLeaderboard(games, { locked, entries });
    assert.deepEqual(Array.from(rows.filter((row) => row.paymentDue), (row) => row.id), ["unpaid"]);
  }
});

test("standings break points ties with championship total only after the final", () => {
  const entries = [
    { id: "first", display_name: "A", is_mine: false, picks: { [bowl.game_key]: bowl.top_team.id }, tiebreaker_total: 55 },
    { id: "closer", display_name: "B", is_mine: true, picks: { [bowl.game_key]: bowl.top_team.id }, tiebreaker_total: 46 },
    { id: "equally-close", display_name: "C", is_mine: false, picks: { [bowl.game_key]: bowl.top_team.id }, tiebreaker_total: 50 },
  ];
  const partial = games.map((game) => game === bowl ? { ...game, status: "final", winner_team_id: bowl.top_team.id } : game);
  const beforeFinal = rules.buildZBowlLeaderboard(partial, { locked: true, entries });
  assert.equal(beforeFinal[0].id, "first");
  assert.equal(beforeFinal[0].points, 1);
  assert.equal(beforeFinal[0].maxPoints, 1);
  assert.equal(beforeFinal[0].correctPicks, 1);
  assert.deepEqual(Array.from(beforeFinal, (row) => row.payoutPercentage), [100 / 3, 100 / 3, 100 / 3]);
  assert.deepEqual(Array.from(beforeFinal, (row) => row.prize), [10, 10, 10]);
  const completed = partial.map((game) => game === final ? { ...game, status: "final", total_score: 48 } : game);
  const afterFinal = rules.buildZBowlLeaderboard(completed, { locked: true, entries });
  assert.deepEqual(Array.from(afterFinal, (row) => [row.id, row.rank]), [["closer", 1], ["equally-close", 1], ["first", 3]]);
  assert.deepEqual(Array.from(afterFinal, (row) => row.payoutPercentage), [45, 45, 10]);
  assert.deepEqual(Array.from(afterFinal, (row) => row.prize), [13.5, 13.5, 3]);
});

test("payouts award 60/30/10 and pool tied places without paying below third", () => {
  const finished = games.map((game) => game === final ? { ...game, status: "final", total_score: 48 } : game);
  const payouts = (tiebreaks) => Array.from(rules.buildZBowlLeaderboard(finished, { locked: true, entries: tiebreaks.map((tiebreaker_total, i) => ({
    id: String(i), display_name: `Entry ${i}`, is_mine: false, picks: {}, tiebreaker_total,
  })) }), (row) => [row.rank, row.payoutPercentage, row.prize]);
  assert.deepEqual(payouts([48, 49, 50, 51]), [[1, 60, 24], [2, 30, 12], [3, 10, 4], [4, 0, 0]]);
  assert.deepEqual(payouts([48, 49, 50, 46]), [[1, 60, 24], [2, 30, 12], [3, 5, 2], [3, 5, 2]]);
  assert.deepEqual(payouts([46, 46, 50, 50, 50]), [[1, 20, 10], [1, 20, 10], [1, 20, 10], [1, 20, 10], [1, 20, 10]]);
});

test("Z-Bowl phone and desktop printing mark only incorrect completed picks and keep blank sheets clean", () => {
  const source = readFileSync(new URL("../src/app/bowl-games/printable-bowl-bracket.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const print = {};
  const jsx = (type, props) => ({ type, props });
  runInNewContext(outputText, { exports: print, require: (path) => {
    if (path === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
    if (path === "@/lib/zbowl") return rules;
    if (path === "../bracket/print-device") return loadRules("src/app/bracket/print-device.ts");
    return { default: {} };
  } });
  function* nodes(node) {
    if (Array.isArray(node)) for (const child of node) yield* nodes(child);
    else if (node && typeof node === "object") {
      if (typeof node.type === "function") yield* nodes(node.type(node.props));
      else { yield node; yield* nodes(node.props.children); }
    }
  }
  const content = (node) => Array.isArray(node) ? node.map(content).join(" ") : typeof node === "object" && node
    ? typeof node.type === "function" ? content(node.type(node.props)) : content(node.props?.children)
    : typeof node === "string" || typeof node === "number" ? String(node) : "";
  const render = (mode, printDevice, overrides = {}) => print.PrintableBowlBracket({
    games, picks: { [bowl.game_key]: bowl.top_team.id, "cfp-1-1": "201" },
    mode, printDevice, seasonLabel: "Practice season", entryName: "Example family bracket", tiebreak: "55", ...overrides,
  });
  const blankPrint = content(render("blank"));
  const currentPrint = content(render("current"));
  for (const output of [blankPrint, currentPrint]) {
    assert.match(output, /College Football Playoff/);
    assert.match(output, /Non-playoff bowl picks/);
    assert.match(output, /Washington/);
    assert.match(output, /Oklahoma/);
  }
  assert.doesNotMatch(blankPrint, /Example family bracket|✓/);
  assert.match(currentPrint, /Example family bracket/);
  assert.match(currentPrint, /✓/);
  assert.match(currentPrint, /55/);

  const finishedGames = games.map((game) => game.game_key === "cfp-1-1" || game === bowl
    ? { ...game, status: "final", winner_team_id: game === bowl ? bowl.bottom_team.id : "333" }
    : { ...game, status: "live" });
  const cfp = games.find(({ game_key }) => game_key === "cfp-1-1");
  const pickedCfpTeam = [cfp.top_team, cfp.bottom_team].find(({ id }) => id === "201");
  for (const device of ["phone", "desktop"]) {
    const renderPicks = (mode, picks) => render(mode, device, { games: finishedGames, picks });
    const chosen = renderPicks("current", { [bowl.game_key]: bowl.top_team.id, "cfp-1-1": "201" });
    assert.equal(chosen.props["data-print-device"], device);
    const elements = Array.from(nodes(chosen));
    const crossedOut = elements.filter(({ type }) => type === "s").map(content);
    assert.equal(crossedOut.length, 2);
    assert.ok(crossedOut[0].includes(pickedCfpTeam.name));
    assert.ok(crossedOut[1].includes(bowl.top_team.name));
    assert.deepEqual(elements.filter(({ type }) => type === "th").map(content), device === "phone"
      ? ["Bowl", "Matchup", "Pick"] : ["Bowl", "First team", "Second team", "Pick"]);
    assert.ok(!Array.from(nodes(renderPicks("blank", { [bowl.game_key]: bowl.top_team.id }))).some(({ type }) => type === "s"));
    assert.ok(!Array.from(nodes(renderPicks("current", { [bowl.game_key]: bowl.bottom_team.id, "cfp-1-1": "333" }))).some(({ type }) => type === "s"));
    assert.ok(!Array.from(nodes(render("current", device))).some(({ type }) => type === "s"));
  }
  const decidedFinal = { ...final, top_from: null, bottom_from: null, status: "final",
    top_team: { id: "winner", name: "Champion" }, bottom_team: { id: "loser", name: "Runner-up" }, winner_team_id: "winner" };
  const losingChampion = render("current", "phone", { games: [decidedFinal], picks: { [final.game_key]: "loser" } });
  assert.deepEqual(Array.from(nodes(losingChampion)).filter(({ type }) => type === "s").map(content), ["Runner-up", "Runner-up"]);
});

test("spreadsheet printing repeats the master and participant rows and includes all games", () => {
  const print = {};
  const jsx = (type, props) => ({ type, props });
  const source = readFileSync(new URL("../src/app/bowl-games/printable-bowl-spreadsheet.tsx", import.meta.url), "utf8");
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { exports: print, document: { body: {} }, require(path) {
    if (path === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (path === "react-dom") return { createPortal: (node) => node };
    if (path === "@/lib/zbowl") return rules;
    if (path === "./bowl-spreadsheet-model") return sheet;
    return { default: {} };
  } });
  const actual = { [bowl.game_key]: bowl.top_team.id };
  const groups = sheet.buildBowlSheetGroups(games, Date.parse(bowl.kickoff_at));
  const tree = print.PrintableBowlSpreadsheet({ year: 2025, archive: false, games, groups,
    matchups: new Map(games.map((game) => [game.game_key, { top: game.top_team, bottom: game.bottom_team }])),
    master: { id: "master", displayName: "Master", points: 1, maxPoints: 34, tiebreaker: null, picks: actual },
    rows: [{ id: "practice", displayName: "Practice Alex", username: "practiceaccount", rank: 1, points: 0, maxPoints: 33, tiebreaker: 54,
      picks: { [bowl.game_key]: bowl.bottom_team.id } }],
    teams: new Map([[bowl.top_team.id, bowl.top_team], [bowl.bottom_team.id, bowl.bottom_team]]), actual, predictions: {}, rainMan: false,
  });
  const pages = tree.props.children;
  assert.equal(pages.length, 3);
  const tables = pages.map((page) => page.props.children.find((item) => item.type === "table"));
  const children = (table, tag) => table.props.children.find((item) => item.type === tag).props.children;
  assert.equal(tables.reduce((count, table) => count + children(table, "colgroup").at(-1).length, 0), games.length);
  for (const table of tables) assert.equal(children(table, "tbody").length, 2);
  assert.match(JSON.stringify(tree), /✕ /);
  const headerRows = tables.flatMap((table) => children(table, "thead").slice(1));
  assert.doesNotMatch(JSON.stringify(headerRows.filter((_, i) => i % 2 === 0)), /"TBD"/);
  assert.match(JSON.stringify(headerRows.filter((_, i) => i % 2 === 1)), /"TBD"/);
  assert.equal(JSON.stringify(tree).match(/practiceaccount/g).length, pages.length);
});

test("entries are locked at kickoff itself", () => {
  const season = { entries_lock_at: bowl.kickoff_at };
  const kickoff = Date.parse(bowl.kickoff_at);
  assert.equal(rules.isZBowlLocked(season, kickoff - 1), false);
  assert.equal(rules.isZBowlLocked(season, kickoff), true);
});

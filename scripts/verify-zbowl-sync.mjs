import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../supabase/functions/sync-zbowl-games/scoreboard.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const rules = {};
runInNewContext(outputText, { exports: rules }, { filename: "scoreboard.ts" });
const { parseScoreboard, buildSchedule, scoreboardChanges, easternDay, dayRange, automaticScoreboardDays } = rules;
const scheduleWatch = {};
runInNewContext(ts.transpileModule(readFileSync(new URL("../supabase/functions/sync-zbowl-games/published-schedule.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: scheduleWatch, require: () => rules }, { filename: "published-schedule.ts" });
const discovery = {};
runInNewContext(ts.transpileModule(readFileSync(new URL("../supabase/functions/sync-zbowl-games/discovery.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: discovery, URL, require: () => rules }, { filename: "discovery.ts" });
const date = "2026-01-01T01:00Z";
const team = (id, name = `Team ${id}`) => ({ id, name });
const feedTeam = (id, score, winner = false) => ({ team: { id, shortDisplayName: `Team ${id}` }, score, winner });

function event(id, title, competitors, { slug = "post-season", state = "post", completed = state === "post", name = "", period = 0, clock = "0:00" } = {}) {
  return { id, date, season: { slug }, competitions: [{ notes: [{ headline: title }], broadcast: "ESPN", competitors,
    status: { period, displayClock: clock, type: { completed, state, name } }, venue: { fullName: "Stadium", address: { city: "Town", state: "OH" } } }] };
}

function game(game_key, espn_event_id, round_number, slots) {
  return { season_key: "dev", game_key, espn_event_id, title: game_key, kickoff_at: date,
    broadcast: null, venue: null, round_number, sort_order: 0, top_team: null, bottom_team: null,
    top_from: null, bottom_from: null, is_championship: false, status: "scheduled", winner_team_id: null,
    total_score: null, top_score: null, bottom_score: null, period: null, clock: null, ...slots };
}

test("official schedule accepts both reschedule directions and identifies replacements or cancellations", () => {
  const scheduled = game("Example Bowl", "1", 0, { top_team: team("4"), bottom_team: team("5") });
  const later = "2026-01-01T20:00Z";
  const [updated] = scheduleWatch.publishedScheduleChanges([scheduled], new Map([["1", {
    id: "1", seasonYear: 2025, date: later, status: "scheduled",
    teams: [team("4"), team("6")],
  }]]), 2025);
  assert.equal(updated.kickoff_at, later);
  assert.match(updated.issue, /Team 6.*Previously confirmed: Team 5/);
  assert.equal(updated.canceled, false);
  assert.equal(scheduled.bottom_team.id, "5");

  const earlier = "2025-12-30T20:00Z";
  const feed = { id: "1", seasonYear: 2025, date: earlier, status: "scheduled", teams: [team("4"), team("5")] };
  const changes = (overrides) => scheduleWatch.publishedScheduleChanges([scheduled], new Map([["1", { ...feed, ...overrides }]]), 2025);
  assert.equal(changes({})[0].kickoff_at, earlier);
  assert.equal(changes({ status: "canceled" })[0].canceled, true);
  assert.equal(changes({ status: "canceled" })[0].kickoff_at, null);
  assert.match(changes({ postponed: true })[0].issue, /postponed/);
  assert.equal(changes({ kickoffConfirmed: false })[0].kickoff_at, null);
  assert.equal(changes({ teams: [team("4")] })[0].issue, null);
  assert.equal(changes({ seasonYear: 2024 }).length, 0);
  assert.equal(scheduleWatch.publishedScheduleChanges([scheduled], new Map(), 2025).length, 0);
  assert.ok(scheduleWatch.publishedScheduleDays([scheduled], new Date(date)).includes("20251230"));
});

test("single-date requests use Eastern game days, including games after midnight UTC", () => {
  assert.equal(easternDay(new Date(date)), "20251231");
  assert.deepEqual(Array.from(dayRange("20251231", "20260102")), ["20251231", "20260101", "20260102"]);
  assert.throws(() => dayRange("20250230", "20250301"), /Invalid calendar/);
  assert.throws(() => dayRange("20251201", "20260120"), /1 to 45/);
});

test("discovery finds the annual official link and ignores offseason or a non-CFP link", () => {
  assert.equal(discovery.discoverySeason(new Date("2026-11-24T04:59Z")), null);
  assert.equal(discovery.discoverySeason(new Date("2026-11-24T05:00Z")), 2026);
  assert.equal(discovery.discoverySeason(new Date("2027-07-11T10:00Z")), null);
  assert.equal(discovery.discoveryScoreboardDays(2026).at(-1), "20270207");
  assert.deepEqual(Array.from(discovery.findOfficialBracketUrls('<a href="/sports/2027/9/1/actual-bracket">2027–28 CFP Bracket</a>', 2027)),
    ["https://collegefootballplayoff.com/sports/2027/9/1/actual-bracket"]);
  assert.equal(discovery.findOfficialBracketUrls('<a href="https://other.example/sports/bracket">2027–28 CFP Bracket</a>', 2027).length, 0);
  assert.deepEqual(Array.from(discovery.findOfficialBracketUrls('<a href="/documents/2026/12/bracket.pdf">2026-27 CFP Bracket</a><a href="/sports/format">About the 12-Team CFP Format (2026-27)</a>', 2026)),
    ["https://collegefootballplayoff.com/sports/format"]);
  assert.equal(discovery.parseOfficialBracket('<section id="bracket">Not released</section>'), null);
});

test("discovery connects feeders from the published bracket, not ESPN dates or entry order", () => {
  const round = (name, slots) => `<div class="bracket-round-label">CFP ${name}</div>${slots.map(([bowl, a, b]) =>
    `<div class="matchup">${bowl ? `<div class="matchup-meta"><a>${bowl}</a> &middot; date</div>` : ""}` +
    `<div class="seedrow">${a}</div><div class="seedrow">${b}</div></div>`).join("")}`;
  const seed = (n, name) => `<span class="n">${n}</span>${name}`;
  const html = '<section id="bracket">' +
    round("First Round", [[null, seed(5, "Texas"), seed(12, "Boise State")], [null, seed(8, "BYU"), seed(9, "Indiana")]]) +
    round("Semifinals", [["Rose Bowl", seed(4, "Wake Forest"), "Texas / Boise State Winner"], ["Peach Bowl", "BYU / Indiana Winner", seed(1, "Georgia")]]) +
    round("National Championship", [[null, "CFP Semifinal Winner", "CFP Semifinal Winner"]]) + '</section>';
  const espn = new Map(parseScoreboard({ events: [
    event("21", "CFP Semifinal at the Peach Bowl", [{ team: { id: "61", shortDisplayName: "Georgia" } }]),
    event("11", "CFP First Round", [{ team: { id: "2", shortDisplayName: "Boise St" } }, { team: { id: "1", shortDisplayName: "Texas" } }]),
    event("31", "CFP National Championship", []),
    event("22", "CFP Semifinal at the Rose Bowl", [{ team: { id: "4", shortDisplayName: "Wake Forest" } }]),
    event("12", "CFP First Round", [{ team: { id: "8", shortDisplayName: "BYU" } }, { team: { id: "9", shortDisplayName: "Indiana" } }]),
    event("40", "Frisco Football Classic", [feedTeam("44", 0), feedTeam("45", 0)]),
  ] }).map((game) => [game.id, game]));
  const bracket = discovery.parseOfficialBracket(html);
  assert.equal(bracket.length, 5);
  const result = discovery.buildOfficialCfpMap("2026-espn", bracket, espn);
  assert.deepEqual(Array.from(result, (game) => [game.espn_event_id, game.top_from, game.bottom_from]), [
    ["11", null, null], ["12", null, null], ["22", null, "cfp-11"], ["21", "cfp-12", null], ["31", "cfp-22", "cfp-21"],
  ]);
  assert.equal(result[0].bottom_team.seed, 12);
  assert.equal(buildSchedule("2026-espn", result, espn).filter((game) => game.round_number === 0).length, 1);
  assert.throws(() => discovery.buildOfficialCfpMap("2026-espn", discovery.parseOfficialBracket(html.replace("BYU / Indiana Winner", "Unknown Feeder Winner")), espn), /could not be verified/);
  espn.delete("21");
  assert.throws(() => discovery.buildOfficialCfpMap("2026-espn", bracket, espn), /different numbers/);
});

test("the live job pulls today's unfinished slate and carries over overnight games", () => {
  const fixtures = [
    game("late", "1", 0, { kickoff_at: "2026-01-01T03:00Z", status: "live" }),
    game("today", "2", 0, { kickoff_at: "2026-01-02T01:00Z" }),
    game("past", "3", 0, { kickoff_at: "2025-12-31T01:00Z" }),
    game("future", "4", 0, { kickoff_at: "2026-01-03T01:00Z" }),
    game("done", "5", 0, { kickoff_at: "2026-01-01T00:00Z", status: "final" }),
  ];
  assert.deepEqual(Array.from(automaticScoreboardDays(fixtures, new Date("2026-01-01T09:00Z"))), ["20251231", "20260101"]);
  assert.deepEqual(Array.from(automaticScoreboardDays(fixtures, new Date("2026-01-01T22:00Z"))), ["20260101"]);
});

test("imports only FBS bowls and applies the supplied CFP map rather than guessing feeders", () => {
  const events = parseScoreboard({ events: [
    event("11", "College Football Playoff First Round Game", [feedTeam("2", "17"), feedTeam("1", "28", true)]),
    event("12", "College Football Playoff National Championship", [feedTeam("1", "21"), feedTeam("3", "27", true)]),
    event("13", "Test Bowl", [feedTeam("4", "10"), feedTeam("5", "14", true)]),
    event("14", "Celebration Bowl", [feedTeam("6", "14"), feedTeam("7", "17", true)]),
    event("15", "Regular Season Bowl", [], { slug: "regular-season" }),
  ] });
  const map = new Map(events.map((item) => [item.id, item]));
  const first = game("first", "11", 1, { top_team: team("1"), bottom_team: team("2") });
  const final = game("final", "12", 2, { top_team: team("3"), bottom_from: "first", is_championship: true });
  const games = buildSchedule("archive", [first, final], map);
  assert.deepEqual(Array.from(games, (row) => row.game_key), ["bowl-13", "first", "final"]);
  const updates = scoreboardChanges(games, map);
  const finalResult = updates.find(({ game }) => game.game_key === "final");
  assert.equal(finalResult.values.winner_team_id, "3");
  assert.equal(finalResult.values.top_score, 27);
  assert.equal(finalResult.values.bottom_score, 21);
  assert.equal(finalResult.values.total_score, 48);
  const scored = updates.map(({ game, values }) => ({ ...game, ...values }));
  assert.equal(scoreboardChanges(scored, map).length, 0);
  const withoutOne = new Map(map); withoutOne.delete("11");
  assert.throws(() => buildSchedule("archive", [first, final], withoutOne), /missing 1/);
});

test("live scores follow the bracket's slot IDs, and a stale feed cannot clear a final", () => {
  const scheduled = game("bowl", "13", 0, { top_team: team("4"), bottom_team: team("5") });
  const [live] = parseScoreboard({ events: [event("13", "Test Bowl", [feedTeam("5", "7"), feedTeam("4", "0")],
    { state: "in", period: 3, clock: "6:42" })] });
  const feed = new Map([["13", live]]);
  const [update] = scoreboardChanges([scheduled], feed);
  assert.deepEqual({ ...update.values }, { status: "live", winner_team_id: null, top_score: 0, bottom_score: 7,
    total_score: null, period: 3, clock: "6:42" });
  assert.equal(scoreboardChanges([{ ...scheduled, status: "final", winner_team_id: "5" }], feed).length, 0);
  assert.equal(scoreboardChanges([{ ...scheduled, top_team: team("6") }], feed).length, 0);
});

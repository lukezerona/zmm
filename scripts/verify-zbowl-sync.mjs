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

test("single-date requests use Eastern game days, including games after midnight UTC", () => {
  assert.equal(easternDay(new Date(date)), "20251231");
  assert.deepEqual(Array.from(dayRange("20251231", "20260102")), ["20251231", "20260101", "20260102"]);
  assert.throws(() => dayRange("20250230", "20250301"), /Invalid calendar/);
  assert.throws(() => dayRange("20251201", "20260120"), /1 to 45/);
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

import assert from "node:assert/strict";
import test from "node:test";
import { fetchEspnField, inspectEspnField, mayWatchEspn, recoverSeason } from "./espn.ts";
import type { SyncConfig } from "./calendar.ts";

function competitor(id: string, seed: number, homeAway: string, name = `Team ${id}`) {
  return { homeAway, curatedRank: { current: seed }, team: { id, shortDisplayName: name } };
}

function matchup(region: string, seed: number, date: string) {
  return {
    id: `${region}-${seed}`,
    date,
    season: { year: 2026 },
    competitions: [{
      notes: [{ headline: `NCAA Men's Basketball Championship - ${region} Region - 1st Round` }],
      competitors: [competitor(`${region}-${seed}`, seed, "home"), competitor(`${region}-${17 - seed}`, 17 - seed, "away")],
    }],
  };
}

const fullField = () => ["East", "West", "South", "Midwest"].flatMap((region) =>
  Array.from({ length: 8 }, (_, index) => matchup(region, index + 1,
    index < 4 ? "2026-03-19T16:15:00Z" : "2026-03-21T01:00:00Z")));
const expected = {
  gameCount: 32, firstTipoff: "2026-03-19T16:15:00.000Z", firstDay: "2026-03-19", lastDay: "2026-03-20",
};
const current: SyncConfig = {
  season_year: 2026, tournament_start: "2026-03-15", tournament_end: "2026-04-07", enabled: true,
  lifecycle_override: null, entry_deadline_override: null,
};
const previous = { ...current, season_year: 2025, tournament_start: "2025-03-16", tournament_end: "2025-04-08", enabled: false };

test("recognizes complete ESPN matchups across date boundaries but does not count duplicates", () => {
  const games = fullField();
  assert.deepEqual(inspectEspnField([...games, games[0]], 2026), expected);
  assert.equal(inspectEspnField(games.slice(0, -1), 2026), null);
  assert.equal(inspectEspnField(games, 2027), null);
  assert.equal(inspectEspnField([...games, { ...games[0], id: "extra-event" }], 2026), null);
  const unknownTipoff = { ...games[0], competitions: [{ ...games[0].competitions[0], timeValid: false }] };
  assert.equal(inspectEspnField([unknownTipoff, ...games.slice(1)], 2026), null);
});

test("requires named teams or a matching published play-in without counting it as Round of 64", () => {
  const games = fullField();
  games[0].competitions[0].competitors[1] = competitor("pending-16", 16, "away", "TBD");
  assert.equal(inspectEspnField(games, 2026), null);
  const opening = {
    id: "east-opening", date: "2026-03-17T22:00:00Z", season: { year: 2026 },
    competitions: [{
      notes: [{ headline: "NCAA Men's Basketball Championship - East Region - Opening Round" }],
      competitors: [competitor("team-a", 16, "home"), competitor("team-b", 16, "away")],
    }],
  };
  assert.deepEqual(inspectEspnField([...games, opening], 2026), expected);
});

test("reads both game dates through the scoreboard transport and tolerates an unrelated date failure", async () => {
  const queried = new Set<string>();
  const games = fullField();
  const result = await fetchEspnField("2026-03-15", 2026, (date) => {
    queried.add(date);
    if (date === "20260313") return Promise.reject(new Error("Unavailable day"));
    if (date === "20260319") return Promise.resolve({ events: games.filter((game) => game.date.startsWith("2026-03-19")) });
    if (date === "20260320") return Promise.resolve({ events: games.filter((game) => game.date.startsWith("2026-03-21")) });
    return Promise.resolve({ events: [] });
  });
  assert.equal(queried.size, 9);
  assert.deepEqual(result, expected);
});

test("recovers a missing or shifted calendar but preserves an already usable window", () => {
  assert.equal(recoverSeason(current, 2026, "2026-03-15", expected), null);
  assert.deepEqual(recoverSeason(previous, 2026, "2026-03-15", expected), {
    season_year: 2026, tournament_start: "2026-03-15", tournament_end: "2026-04-10",
  });
  assert.equal(recoverSeason({ ...current, tournament_start: "2026-03-22" }, 2026, "2026-03-15", expected)?.tournament_start, "2026-03-15");
  assert.equal(recoverSeason({ ...current, tournament_start: "2026-03-08" }, 2026, "2026-03-16", expected)?.tournament_start, "2026-03-16");
  assert.equal(recoverSeason(previous, 2026, "2026-03-20", expected)?.tournament_start, "2026-03-19");
});

test("does not touch a running prior year, paused current season, or overrides", () => {
  assert.equal(mayWatchEspn(previous, 2026, "2026-03-15"), true);
  assert.equal(mayWatchEspn({ ...previous, tournament_end: "2026-03-17" }, 2026, "2026-03-15"), false);
  assert.equal(mayWatchEspn({ ...current, enabled: false }, 2026, "2026-03-15"), false);
  assert.equal(mayWatchEspn({ ...current, lifecycle_override: "setup" }, 2026, "2026-03-15"), false);
  assert.equal(mayWatchEspn({ ...current, entry_deadline_override: "2026-03-19T16:00:00Z" }, 2026, "2026-03-15"), false);
  assert.equal(mayWatchEspn({ ...current, season_year: 2027 }, 2026, "2026-03-15"), false);
});

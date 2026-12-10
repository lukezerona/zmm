import { deriveBracket } from "@/app/bracket/bracket-utils";
import { REGIONS, type PickMap, type TournamentModel } from "@/app/bracket/bracket-types";
import { buildMasterGameIndex, getConfirmedTournamentGameIds } from "@/app/zmm/tournament-utils";
import type { TournamentGame } from "@/app/zmm/tournament-types";
import { deriveZBowlBoard, isKnownZBowlTeam, type ZBowlGame } from "@/lib/zbowl";

export type MissingPickOption = { id: string; name: string };
export const TIEBREAKER_MATCHUP_ID = "tiebreaker";
// PostgreSQL signed integer storage; there is no lower game-specific maximum.
export const isValidTiebreaker = (total: unknown): total is number =>
  typeof total === "number" && Number.isInteger(total) && total >= 0 && total <= 2_147_483_647;
export type MissingPickGame = {
  matchupId: string;
  gameId: string;
  label: string;
  startsAt: string;
  options: MissingPickOption[];
};

const scheduled = (at: string, now: number) => Date.parse(at) > now;
const known = (name: string) => Boolean(name.trim() && !/^(?:TBD|TBA|to be determined)\b/i.test(name.trim()));
const sort = (games: MissingPickGame[]) => games.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.label.localeCompare(b.label));

function zmmMatchups(model: TournamentModel, picks: PickMap) {
  const bracket = deriveBracket(model, picks);
  return [
    ...REGIONS.flatMap((region) => Object.values(bracket.regions[region]).flat()),
    ...bracket.finalFour, bracket.championship,
  ];
}

export function countMissingZmmPicks(model: TournamentModel, games: TournamentGame[], picks: PickMap, now: number) {
  const official = buildMasterGameIndex(model, games);
  return zmmMatchups(model, picks).filter(({ id }) => {
    if (Object.hasOwn(picks, id)) return false;
    const game = official.get(id);
    // Future slots still count before ESPN has assigned a matchup or start time.
    return !game || (!game.completed && !["in", "post"].includes(game.status_state) &&
      !(Date.parse(game.starts_at) <= now) &&
      !/cancel/i.test(`${game.status_description ?? ""} ${game.status_detail ?? ""}`));
  }).length;
}

export function countMissingBowlPicks(games: ZBowlGame[], picks: PickMap, now: number) {
  return games.filter((game) => game.status === "scheduled" &&
    !(Date.parse(game.kickoff_at) <= now) && !Object.hasOwn(picks, game.game_key)).length;
}

export function missingZmmPicks(model: TournamentModel, games: TournamentGame[], picks: PickMap, now: number) {
  const official = buildMasterGameIndex(model, games);
  const confirmed = getConfirmedTournamentGameIds(model, games);
  const rounds = ["", "Round of 64", "Round of 32", "Sweet 16", "Elite Eight", "Final Four", "Championship"];
  return sort(zmmMatchups(model, picks).flatMap((matchup) => {
    if (Object.hasOwn(picks, matchup.id)) return [];
    const game = official.get(matchup.id);
    if (!game || game.completed || game.status_state !== "pre" || !scheduled(game.starts_at, now) ||
      /cancel|postpon|\b(?:TBD|TBA)\b/i.test(`${game.status_description ?? ""} ${game.status_detail ?? ""}`) ||
      (matchup.roundNumber > 1 && !confirmed.has(game.espn_event_id))) return [];
    const actual = new Set([game.home_team_id, game.away_team_id]);
    const options = matchup.options.flatMap((entry) =>
      entry && known(entry.name) && entry.teamIds.some((id) => actual.has(id))
        ? [{ id: entry.id, name: `#${entry.seed} ${entry.name}` }] : []);
    if (!options.length || !known(game.home_team_name) || !known(game.away_team_name)) return [];
    return [{
      matchupId: matchup.id, gameId: game.espn_event_id, startsAt: game.starts_at, options,
      label: `${rounds[matchup.roundNumber]} · ${game.away_team_name} vs. ${game.home_team_name}`,
    }];
  }));
}

export function missingBowlPicks(games: ZBowlGame[], picks: PickMap, now: number) {
  return sort(deriveZBowlBoard(games, picks).board.flatMap(({ game, top, bottom }) => {
    if (Object.hasOwn(picks, game.game_key) || game.status !== "scheduled" || !scheduled(game.kickoff_at, now) ||
      ("espn_schedule_issue" in game && game.espn_schedule_issue)) return [];
    // Later rounds follow this entry's picks, not the master bracket's results.
    if (!isKnownZBowlTeam(top) || !isKnownZBowlTeam(bottom) || top.id === bottom.id) return [];
    return [{
      matchupId: game.game_key, gameId: game.game_key, startsAt: game.kickoff_at,
      label: `${game.title} · ${top.name} vs. ${bottom.name}`,
      options: [top, bottom].map(({ id, name }) => ({ id, name })),
    }];
  }));
}

import type { SupabaseClient } from "@supabase/supabase-js";
import { buildTournamentModel, deriveBracket, pickCount, sanitizePicks } from "../app/bracket/bracket-utils";
import type { EspnGameRow, PickMap, TournamentRegionPairingRow } from "../app/bracket/bracket-types";
import { bowlSeasonGames } from "../app/bowl-games/bowl-games-data";
import { getTournamentLifecycle, type TournamentPhase, type TournamentLifecycle } from "./tournament-lifecycle";
import { BOWL_PICKS_PATH, MARCH_MADNESS_PICKS_PATH } from "./tournament-navigation";
import { getLastVisitedTournamentSport, getTournamentStartingPath, type TournamentSport } from "./tournament-preference";
import { deriveZBowlBoard, getZBowlMissingPicks } from "./zbowl";

type LandingState = { phase: TournamentPhase; deadline: number };
type SavedEntry = { picks: unknown; tiebreaker_total: number | null };
type BowlLandingState = LandingState & { seasonKey: string | null };

export function selectLandingSport(
  zmm: LandingState | null, bowl: LandingState | null, lastSport: TournamentSport | null,
): TournamentSport {
  const fallback = lastSport ?? "march-madness";
  if (zmm?.phase === "picks_open" && bowl?.phase === "picks_open") {
    if (zmm.deadline === bowl.deadline) return fallback;
    return zmm.deadline < bowl.deadline ? "march-madness" : "bowl-games";
  }
  if (zmm?.phase === "picks_open") return "march-madness";
  if (bowl?.phase === "picks_open") return "bowl-games";
  if (zmm?.phase === "live" && bowl?.phase === "live") return fallback;
  if (zmm?.phase === "live") return "march-madness";
  if (bowl?.phase === "live") return "bowl-games";
  return fallback;
}

async function loadBowlLandingState(client: SupabaseClient): Promise<BowlLandingState> {
  const { data: season, error } = await client.from("zbowl_seasons")
    .select("season_key, entries_lock_at, picks_approved")
    .eq("published", true).eq("is_practice", false)
    .order("season_year", { ascending: false }).order("entries_lock_at", { ascending: false })
    .limit(1).maybeSingle();
  if (error) throw error;
  const deadline = Date.parse(season?.entries_lock_at ?? "");
  if (!season || !Number.isFinite(deadline)) return { phase: "setup", deadline: Infinity, seasonKey: null };
  if (Date.now() < deadline) return {
    phase: season.picks_approved === true ? "picks_open" : "setup", deadline, seasonKey: season.season_key,
  };
  const { data: championship, error: finalError } = await client.from("zbowl_games").select("status")
    .eq("season_key", season.season_key).eq("is_championship", true).maybeSingle();
  if (finalError) throw finalError;
  const phase = !championship ? "setup"
    : championship.status === "final" || championship.status === "canceled" ? "final" : "live";
  return { phase, deadline, seasonKey: season.season_key };
}

function entryPicks(value: unknown): PickMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "",
  ));
}

function hasTiebreaker(entry: SavedEntry) {
  return entry.tiebreaker_total !== null && Number.isInteger(entry.tiebreaker_total) && entry.tiebreaker_total >= 0;
}

async function allZmmEntriesComplete(client: SupabaseClient, userId: string, seasonYear: number | null) {
  if (seasonYear === null) return false;
  const { data, error } = await client.from("brackets").select("picks, tiebreaker_total")
    .eq("user_id", userId).eq("season_year", seasonYear);
  if (error) throw error;
  const entries = (data ?? []) as SavedEntry[];
  const totalPicks = 63; // 64 teams in the main bracket; play-ins do not count.
  const candidates = entries.map((entry) => ({ entry, picks: entryPicks(entry.picks) }));
  if (!candidates.length || candidates.some(({ entry, picks }) =>
    !hasTiebreaker(entry) || Object.keys(picks).length < totalPicks)) return false;
  const [games, pairing] = await Promise.all([
    client.from("espn_games").select("espn_event_id, region, round_code, starts_at, home_team_id, home_team_name, home_team_seed, away_team_id, away_team_name, away_team_seed")
      .eq("season_year", seasonYear).in("round_code", ["PLAY_IN", "ROUND_OF_64"]),
    client.from("tournament_region_pairings").select("season_year, left_top_region, left_bottom_region, right_top_region, right_bottom_region")
      .eq("season_year", seasonYear).maybeSingle(),
  ]);
  if (games.error || pairing.error || !pairing.data) return false;
  const model = buildTournamentModel(games.data as EspnGameRow[], seasonYear, pairing.data as TournamentRegionPairingRow);
  return candidates.every(({ picks }) => {
    const valid = sanitizePicks(model, picks);
    return pickCount(deriveBracket(model, valid), valid) === totalPicks;
  });
}

async function allBowlEntriesComplete(client: SupabaseClient, userId: string, seasonKey: string | null) {
  if (!seasonKey) return false;
  const { data, error } = await client.from("zbowl_entries").select("picks, tiebreaker_total")
    .eq("user_id", userId).eq("season_key", seasonKey);
  if (error) throw error;
  const entries = (data ?? []) as SavedEntry[];
  if (!entries.length || entries.some((entry) => !hasTiebreaker(entry))) return false;
  const games = await bowlSeasonGames(client, seasonKey);
  if (games.error || !games.data?.length) return false;
  return entries.every((entry) => {
    const { board } = deriveZBowlBoard(games.data, entryPicks(entry.picks));
    const missing = getZBowlMissingPicks(board, String(entry.tiebreaker_total));
    return missing.bowls === 0 && missing.playoff === 0 && !missing.tiebreak;
  });
}

export async function getSeasonLandingDestination(client: SupabaseClient, userId: string) {
  const [zmm, bowl]: [TournamentLifecycle | null, BowlLandingState | null] = await Promise.all([
    getTournamentLifecycle(client).catch(() => null),
    loadBowlLandingState(client).catch(() => null),
  ]);
  const zmmDeadline = Date.parse(zmm?.entryDeadline ?? "");
  const zmmState = zmm && {
    phase: zmm.phase,
    deadline: Number.isFinite(zmmDeadline) ? zmmDeadline : Infinity,
  };
  const sport = selectLandingSport(zmmState, bowl, getLastVisitedTournamentSport());
  const phase = (sport === "bowl-games" ? bowl : zmmState)?.phase;
  if (phase === "picks_open") {
    const complete = await (sport === "bowl-games"
      ? allBowlEntriesComplete(client, userId, bowl?.seasonKey ?? null)
      : allZmmEntriesComplete(client, userId, zmm?.seasonYear ?? null)).catch(() => false);
    if (!complete) return sport === "bowl-games" ? BOWL_PICKS_PATH : MARCH_MADNESS_PICKS_PATH;
    return getTournamentStartingPath(sport, false);
  }
  // If a season cannot be confirmed or no schedule exists, Central can still render its lobby.
  return getTournamentStartingPath(sport, phase === "live" || phase === "final");
}

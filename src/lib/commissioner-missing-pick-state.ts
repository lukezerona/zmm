import type { SupabaseClient } from "@supabase/supabase-js";
import { buildTournamentModel } from "@/app/bracket/bracket-utils";
import type { PickMap, TournamentRegionPairingRow } from "@/app/bracket/bracket-types";
import type { TournamentGame } from "@/app/zmm/tournament-types";
import { countMissingBowlPicks, countMissingZmmPicks, missingBowlPicks, missingZmmPicks, type MissingPickGame } from "@/lib/commissioner-missing-picks";
import type { ZBowlGame } from "@/lib/zbowl";

const missed = "No blank picks are available in confirmed games that haven’t started.";
const bowlMissed = "No blank picks are available in upcoming games. For playoff matchups, fill any missing picks that feed into the game first.";
const notOpen = "Bracket creation hasn’t opened for this season yet.";

export type CommissionerPickPool = "zmm" | "z-bowl";
export type CommissionerPickEntry = { picks: PickMap; season_key?: string; season_year?: number; tiebreaker_total: number | null };
type TiebreakerTarget = { gameId: string; startsAt: string };
type GameState = { picks: PickMap; games: MissingPickGame[]; note: string; missingCount: number | null; bowlSchedule?: ZBowlGame[]; tiebreaker?: TiebreakerTarget; nextStartAt?: number };
type InspectEntry = (entry: CommissionerPickEntry, includeOptions?: boolean) => GameState;

const closed = (note = missed, missingCount: number | null = 0): InspectEntry =>
  ({ picks }) => ({ picks, games: [], note, missingCount });

function nextStartTime(times: string[], now: number) {
  const start = Math.min(...times.map((time) => Date.parse(time)).filter((time) => time > now));
  return Number.isFinite(start) ? start : undefined;
}

async function isLaunchApproved(admin: SupabaseClient, pool: CommissionerPickPool, seasonYear: number) {
  const { data, error } = await admin.from(pool === "z-bowl" ? "zbowl_launches" : "tournament_launches")
    .select("season_year").eq("season_year", seasonYear).not("approved_at", "is", null).maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

export function commissionerMissingCount(state: Pick<GameState, "missingCount" | "tiebreaker">) {
  return state.missingCount === null ? null : state.missingCount + Number(Boolean(state.tiebreaker));
}

// Fetch a league's schedule once per season, not once per bracket.
export async function loadCommissionerPickSeason(
  admin: SupabaseClient, pool: CommissionerPickPool, seasonRef: number | string | undefined,
): Promise<InspectEntry> {
  const now = Date.now();
  if (pool === "z-bowl") {
    if (typeof seasonRef !== "string" || !seasonRef) return closed();
    const [season, games] = await Promise.all([
      admin.from("zbowl_seasons").select("published,entries_lock_at,is_practice,season_year").eq("season_key", seasonRef).maybeSingle(),
      admin.from("zbowl_games").select("*").eq("season_key", seasonRef).returns<ZBowlGame[]>(),
    ]);
    if (season.error || games.error) throw season.error ?? games.error;
    if (!season.data?.published) return closed(notOpen, null);
    if (Date.parse(season.data.entries_lock_at) > now && !season.data.is_practice &&
      !(await isLaunchApproved(admin, pool, season.data.season_year))) return closed(notOpen, null);
    if (games.data.some((game) => game.is_championship && game.status === "final")) return closed();

    const final = games.data.find((game) => game.is_championship && game.status === "scheduled" &&
      !("espn_schedule_issue" in game && game.espn_schedule_issue) && Date.parse(game.kickoff_at) > now);
    return ({ picks, tiebreaker_total }, includeOptions = false) => {
      const missingCount = games.data.length ? countMissingBowlPicks(games.data, picks, now) : null;
      const tiebreaker = tiebreaker_total === null && final ? { gameId: final.game_key, startsAt: final.kickoff_at } : undefined;
      const upcoming = includeOptions ? games.data.filter((game) => game.status === "scheduled" &&
        (!Object.hasOwn(picks, game.game_key) || game.game_key === tiebreaker?.gameId)) : [];
      return { picks, games: includeOptions ? missingBowlPicks(games.data, picks, now) : [], note: bowlMissed,
        missingCount, bowlSchedule: games.data, tiebreaker, nextStartAt: nextStartTime(upcoming.map((game) => game.kickoff_at), now) };
    };
  }

  if (typeof seasonRef !== "number") return closed();
  const config = await admin.from("espn_sync_config").select("season_year,lifecycle_override,entry_deadline_override")
    .eq("source", "mens-college-basketball").maybeSingle();
  if (config.error) throw config.error;
  const settings = config.data;
  if (!settings || settings.season_year !== seasonRef || ["setup", "final"].includes(settings.lifecycle_override ?? "")) return closed();

  const [games, pairings] = await Promise.all([
    admin.from("espn_games").select("*").eq("season_year", seasonRef).returns<TournamentGame[]>(),
    admin.from("tournament_region_pairings").select("season_year,left_top_region,left_bottom_region,right_top_region,right_bottom_region")
      .eq("season_year", seasonRef).maybeSingle<TournamentRegionPairingRow>(),
  ]);
  if (games.error || pairings.error) throw games.error ?? pairings.error;
  const firstRound = games.data.filter((game) => game.round_code === "ROUND_OF_64");
  if (!pairings.data || firstRound.length < 32 || games.data.some((game) => game.round_code === "CHAMPIONSHIP" && game.completed)) return closed();

  const cutoff = settings.lifecycle_override === "picks_open" && settings.entry_deadline_override
    ? Date.parse(settings.entry_deadline_override) : Math.min(...firstRound.map((game) => Date.parse(game.starts_at)));
  if (cutoff > now && settings.lifecycle_override !== "picks_open" &&
    !(await isLaunchApproved(admin, pool, settings.season_year))) return closed(notOpen, null);

  const upcoming = games.data.filter((game) => game.status_state === "pre" && !game.completed && Date.parse(game.starts_at) > now);
  const final = upcoming.find((game) => game.round_code === "CHAMPIONSHIP" &&
    !/cancel|postpon|\b(?:TBD|TBA)\b/i.test(`${game.status_description ?? ""} ${game.status_detail ?? ""}`));
  const nextStartAt = nextStartTime(upcoming.map((game) => game.starts_at), now);
  const model = buildTournamentModel(games.data, seasonRef, pairings.data);
  return ({ picks, tiebreaker_total }, includeOptions = false) => {
    const missingCount = countMissingZmmPicks(model, games.data, picks, now);
    const tiebreaker = tiebreaker_total === null && final ? { gameId: final.espn_event_id, startsAt: final.starts_at } : undefined;
    return { picks, games: includeOptions ? missingZmmPicks(model, games.data, picks, now) : [],
      note: missed, missingCount, tiebreaker, nextStartAt };
  };
}

export async function loadCommissionerPickEntry(admin: SupabaseClient, pool: CommissionerPickPool, id: string) {
  const { data, error } = await admin.from(pool === "z-bowl" ? "zbowl_entries" : "brackets")
    .select(pool === "z-bowl" ? "picks,season_key,tiebreaker_total" : "picks,season_year,tiebreaker_total")
    .eq("id", id).maybeSingle<CommissionerPickEntry>();
  if (error) throw error;
  if (!data) return null;
  const inspect = await loadCommissionerPickSeason(admin, pool, pool === "z-bowl" ? data.season_key : data.season_year);
  return inspect(data, true);
}

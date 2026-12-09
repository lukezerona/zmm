import type { SupabaseClient } from "@supabase/supabase-js";
import type { ZBowlGame, ZBowlSeason, ZBowlStandings } from "@/lib/zbowl";

export const ZBOWL_ENTRY_FIELDS = "id, display_name, picks, tiebreaker_total";
const SEASON_FIELDS = "season_key, season_year, label, is_practice, entries_lock_at, picks_approved";
const GAME_FIELDS = "game_key, title, kickoff_at, broadcast, venue, round_number, sort_order, top_team, bottom_team, top_from, bottom_from, is_championship, status, winner_team_id, total_score, top_score, bottom_score, period, clock";

export async function currentBowlSeason(client: SupabaseClient) {
  const seasons = await client.from("zbowl_seasons").select(SEASON_FIELDS).eq("published", true)
    .order("season_year", { ascending: false }).order("entries_lock_at", { ascending: false }).returns<ZBowlSeason[]>();
  if (seasons.error) return { data: null, error: seasons.error };
  const official = seasons.data.find((season) => !season.is_practice);
  const practice = seasons.data.find((season) => season.is_practice);
  if (!official || !practice) return { data: official ?? practice ?? null, error: null };
  // A published Dev replay can coexist with an archived season. An open or
  // in-progress official season always takes precedence over the replay.
  const final = await client.from("zbowl_games").select("status").eq("season_key", official.season_key)
    .eq("is_championship", true).maybeSingle();
  return { data: final.data?.status === "final" ? practice : official, error: final.error };
}

export async function archivedBowlSeasons(client: SupabaseClient) {
  const seasons = await client.from("zbowl_seasons").select(SEASON_FIELDS)
    .eq("published", true).eq("is_practice", false).order("season_year", { ascending: false });
  if (seasons.error) throw seasons.error;
  if (!seasons.data.length) return [];
  const finals = await client.from("zbowl_games").select("season_key")
    .in("season_key", seasons.data.map((season) => season.season_key))
    .eq("is_championship", true).eq("status", "final");
  if (finals.error) throw finals.error;
  const completed = new Set(finals.data.map(({ season_key }) => season_key));
  return (seasons.data as ZBowlSeason[]).filter((season) => completed.has(season.season_key));
}

export function bowlSeasonGames(client: SupabaseClient, seasonKey: string) {
  return client.from("zbowl_games").select(GAME_FIELDS).eq("season_key", seasonKey).returns<ZBowlGame[]>();
}

export async function bowlStandings(client: SupabaseClient, seasonKey: string): Promise<ZBowlStandings> {
  const { data, error } = await client.rpc("get_zbowl_standings", { p_season_key: seasonKey });
  if (error) throw error;
  const payload: unknown = data;
  if (!payload || typeof payload !== "object" || !("locked" in payload) || typeof payload.locked !== "boolean" ||
    !("entries" in payload) || !Array.isArray(payload.entries)) {
    throw new Error("Unexpected Bowl Games standings response.");
  }
  return payload as ZBowlStandings;
}

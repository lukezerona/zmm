import type { SupabaseClient } from "npm:@supabase/supabase-js@2.110.2";

export const BOWL_BRAND = {
  short: "Z-Bowl",
  name: "Zerona Bowl Games",
  tag: "zbowl",
  picks: "/bowl-game-selection",
  central: "/z-bowl",
  logo: "/zbowl-logo.png",
} as const;

export async function bowlDeliveryEnabled(admin: SupabaseClient) {
  const { data, error } = await admin.from("tournament_communications_config")
    .select("zbowl_emails_enabled").eq("source", "mens-college-basketball").maybeSingle();
  if (error) throw new Error(`Bowl email delivery settings are unavailable: ${error.message}`);
  return data?.zbowl_emails_enabled === true;
}

type Team = { id?: unknown; name?: unknown };
type BowlGame = {
  game_key: string;
  espn_event_id: string | null;
  kickoff_at: string;
  status: "scheduled" | "live" | "final" | "canceled";
  round_number: number;
  is_championship: boolean;
  espn_schedule_issue?: string | null;
  top_team: Team | null;
  bottom_team: Team | null;
  top_from: string | null;
  bottom_from: string | null;
};

export async function loadOfficialBowlSeason(admin: SupabaseClient) {
  const { data, error } = await admin.from("zbowl_seasons")
    .select("season_key, season_year, entries_lock_at")
    .eq("published", true).eq("is_practice", false)
    .order("season_year", { ascending: false }).order("season_key")
    .limit(1).maybeSingle();
  if (error) throw new Error(`Bowl season is unavailable: ${error.message}`);
  return data as { season_key: string; season_year: number; entries_lock_at: string } | null;
}

export async function loadBowlGames(admin: SupabaseClient, key: string) {
  const { data, error } = await admin.from("zbowl_games")
    .select("game_key,espn_event_id,kickoff_at,status,round_number,is_championship,top_team,bottom_team,top_from,bottom_from,espn_schedule_issue")
    .eq("season_key", key).order("game_key");
  if (error) throw new Error(`Bowl schedule is unavailable: ${error.message}`);
  return (data ?? []) as BowlGame[];
}

export function eligibleBowlGames(games: BowlGame[]) {
  return games.filter((game) => game.status !== "canceled");
}

export function bowlFieldIssues(games: BowlGame[], deadline: Date, now: Date) {
  const issues: string[] = [];
  const byKey = new Map(games.map((game) => [game.game_key, game]));
  const bowls = games.filter((game) => game.round_number === 0);
  const finals = games.filter((game) => game.is_championship);
  if (!bowls.length || finals.length !== 1 || finals[0].round_number < 1) {
    issues.push("The published schedule needs FBS bowl games and one CFP championship.");
  }
  if (games.some((game) => game.status !== "scheduled")) {
    issues.push("At least one eligible game has already kicked off.");
  }
  if (games.some((game) => !game.espn_event_id || !Number.isFinite(Date.parse(game.kickoff_at)))) {
    issues.push("A published game is missing a confirmed ESPN event or kickoff time.");
  }
  const validTeam = (team: Team | null) => typeof team?.id === "string" && Boolean(team.id.trim()) &&
    typeof team.name === "string" && Boolean(team.name.trim());
  const validSlot = (game: BowlGame, team: Team | null, from: string | null) => {
    if (!from) return validTeam(team);
    const feeder = byKey.get(from);
    return Boolean(!team && feeder && feeder.round_number > 0 && feeder.round_number < game.round_number);
  };
  if (games.some((game) => !validSlot(game, game.top_team, game.top_from) ||
    !validSlot(game, game.bottom_team, game.bottom_from))) {
    issues.push("A game is missing a confirmed team or a valid CFP feeder matchup.");
  }
  const connected = new Set<string>();
  function visit(game: BowlGame | undefined) {
    if (!game || connected.has(game.game_key)) return;
    connected.add(game.game_key);
    if (game.top_from) visit(byKey.get(game.top_from));
    if (game.bottom_from) visit(byKey.get(game.bottom_from));
  }
  visit(finals[0]);
  if (games.some((game) => game.round_number > 0 && !connected.has(game.game_key))) {
    issues.push("Not all CFP matchups feed into the championship.");
  }
  const firstKickoff = Math.min(...games.map((game) => Date.parse(game.kickoff_at)));
  if (deadline.getTime() !== firstKickoff || deadline <= now) {
    issues.push("The entry deadline must be the first eligible kickoff and still be in the future.");
  }
  return issues;
}

export function bowlFieldSignature(key: string, games: BowlGame[], deadline: Date) {
  return {
    key,
    deadline: deadline.toISOString(),
    games: games.map((game) => [
      game.game_key, game.espn_event_id, game.kickoff_at, game.round_number, game.is_championship,
      game.top_team?.id, game.top_team?.name, game.top_from,
      game.bottom_team?.id, game.bottom_team?.name, game.bottom_from,
      ...(game.espn_schedule_issue ? [game.espn_schedule_issue] : []),
    ]),
  };
}

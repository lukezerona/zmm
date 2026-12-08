export type ZBowlTeam = { id: string; name: string; seed?: number; record?: string };
export type ZBowlPicks = Record<string, string>;

export type ZBowlSeason = {
  season_key: string;
  season_year: number;
  label: string;
  is_practice: boolean;
  entries_lock_at: string;
};

export type ZBowlGame = {
  game_key: string;
  title: string;
  kickoff_at: string;
  broadcast: string | null;
  venue: string | null;
  round_number: number;
  sort_order: number;
  top_team: ZBowlTeam | null;
  bottom_team: ZBowlTeam | null;
  top_from: string | null;
  bottom_from: string | null;
  is_championship: boolean;
  status: "scheduled" | "live" | "final" | "canceled";
  top_score: number | null;
  bottom_score: number | null;
  period: number | null;
  clock: string | null;
  winner_team_id: string | null;
  total_score: number | null;
};

export type ZBowlEntry = {
  id: string | null;
  display_name: string;
  picks: ZBowlPicks;
  tiebreaker_total: number | null;
};

export type ZBowlStandingEntry = {
  id: string;
  display_name: string;
  username?: string | null;
  is_mine: boolean;
  is_paid?: boolean;
  picks: ZBowlPicks | null;
  tiebreaker_total: number | null;
};

export type ZBowlStandings = { locked: boolean; entries: ZBowlStandingEntry[] };
export type ZBowlPickOutcome = "correct" | "incorrect";

export function getZBowlLiveSituation(period: number | null, clock: string | null) {
  const quarter = !period || period < 1 ? "" : period <= 4 ? `Q${period}` : period === 5 ? "OT" : `${period - 4}OT`;
  return [quarter, clock?.trim()].filter(Boolean).join(" · ");
}

export function zbowlRoundPoints(round: number) {
  return round <= 1 ? 1 : 2 ** (round - 1);
}

export function zbowlRoundLabel(round: number, lastRound: number) {
  if (round === lastRound) return "Championship";
  if (round === 1) return "First round";
  if (round === lastRound - 1) return "Semifinals";
  if (round === lastRound - 2) return "Quarterfinals";
  return `Round ${round}`;
}

export function getZBowlNamedPlayoffRound(game: Pick<ZBowlGame, "title" | "round_number">, lastRound: number) {
  if (game.round_number <= 0 || !/\bbowl\b/i.test(game.title) ||
    /\b(?:CFP|College Football Playoff)\s+(?:first round|round \d+|quarterfinals?|semifinals?|(?:national )?championship)\b/i.test(game.title)) return null;
  const round = zbowlRoundLabel(game.round_number, lastRound);
  return `CFP ${round === "First round" ? "First Round" : round}`;
}

export function orderZBowlGames(games: readonly ZBowlGame[]) {
  return [...games].sort((a, b) =>
    a.round_number - b.round_number ||
    (a.round_number === 0 ? Date.parse(a.kickoff_at) - Date.parse(b.kickoff_at) : 0) ||
    a.sort_order - b.sort_order || a.game_key.localeCompare(b.game_key),
  );
}

const easternDateParts = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
});
const gameDayLabel = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric",
});

export function easternBowlDay(time: number) {
  const parts = Object.fromEntries(easternDateParts.formatToParts(time).map(({ type, value }) => [type, value]));
  // Keep late-night games attached to the previous slate until 6 a.m. Eastern.
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) - (Number(parts.hour) < 6 ? 1 : 0)))
    .toISOString().slice(0, 10);
}

export function selectZBowlGameDay(games: readonly ZBowlGame[], now: number) {
  const schedule = games.flatMap((game) => {
    const starts = Date.parse(game.kickoff_at);
    return game.status !== "canceled" && Number.isFinite(starts) ? [{ game, starts, day: easternBowlDay(starts) }] : [];
  }).sort((a, b) => a.starts - b.starts);
  const currentDay = easternBowlDay(now);
  const firstDay = schedule[0]?.day;
  const selectedDay = firstDay && firstDay > currentDay ? firstDay : currentDay;
  const dayGames = schedule.filter((item) => item.day === selectedDay).map(({ game }) => game);
  const statusOrder = { live: 0, scheduled: 1, final: 2, canceled: 3 };
  dayGames.sort((a, b) => statusOrder[a.status] - statusOrder[b.status]);
  const nextDay = schedule.find(({ day }) => day > selectedDay)?.day;
  function label(day: string) { return gameDayLabel.format(new Date(`${day}T12:00:00Z`)); }
  return { label: label(selectedDay), games: dayGames, nextGameDayLabel: nextDay ? label(nextDay) : null };
}

/** Assign rows from the feeder tree so rounds can progress left to right. */
export function layoutZBowlPlayoff(games: readonly ZBowlGame[]) {
  const playoff = orderZBowlGames(games.filter((game) => game.round_number > 0));
  const final = playoff.find((game) => game.is_championship);
  const byKey = new Map(playoff.map((game) => [game.game_key, game]));
  const slots = new Map<string, number>();
  let leaves = 0;

  function visit(game: ZBowlGame): number {
    const existing = slots.get(game.game_key);
    if (existing !== undefined) return existing;
    const topGame = game.top_from ? byKey.get(game.top_from) : undefined;
    const bottomGame = game.bottom_from ? byKey.get(game.bottom_from) : undefined;
    const top = topGame && topGame.round_number < game.round_number ? visit(topGame) : null;
    const bottom = bottomGame && bottomGame.round_number < game.round_number ? visit(bottomGame) : null;
    const row = top !== null && bottom !== null ? (top + bottom) / 2 : (top ?? bottom ?? leaves++);
    slots.set(game.game_key, row);
    return row;
  }

  if (final) visit(final);
  // If part of the schedule isn't linked to the final yet, keep those games visible.
  for (const game of [...playoff].reverse()) visit(game);

  const positions = new Map(Array.from(slots, ([key, row]) => [key, (row + 0.5) / leaves]));
  return { positions, rows: Math.max(2, leaves) };
}

/** Keep home and away slots separate, even if the other team's path is blank. */
export function deriveZBowlBoard(games: readonly ZBowlGame[], picks: ZBowlPicks) {
  const winners = new Map<string, ZBowlTeam>();
  const validPicks = new Map<string, string>();
  const board = orderZBowlGames(games).map((game) => {
    const top = game.top_team ?? (game.top_from ? winners.get(game.top_from) : null) ?? null;
    const bottom = game.bottom_team ?? (game.bottom_from ? winners.get(game.bottom_from) : null) ?? null;
    const selected = picks[game.game_key];
    const winner = selected === top?.id ? top : selected === bottom?.id ? bottom : null;
    if (winner && game.status !== "canceled") {
      winners.set(game.game_key, winner);
      validPicks.set(game.game_key, winner.id);
    }
    return { game, top, bottom, winner: winners.get(game.game_key) ?? null };
  });
  return { board, picks: Object.fromEntries(validPicks) };
}

export function deriveZBowlResults(games: readonly ZBowlGame[]) {
  const winners = Object.fromEntries(games.flatMap((game) =>
    game.status === "final" && game.winner_team_id ? [[game.game_key, game.winner_team_id]] : [],
  ));
  return deriveZBowlBoard(games, winners).board;
}

export function isKnownZBowlTeam(team: ZBowlTeam | null): team is ZBowlTeam {
  const name = team?.name.trim();
  return Boolean(name && name.toUpperCase() !== "TBD");
}

export function getConfirmedZBowlPlayoffMatchups(results: ReturnType<typeof deriveZBowlResults>) {
  const winners = new Map(results.map(({ game, winner }) => [game.game_key, winner?.id]));
  const knownSlot = (team: ZBowlTeam | null, source: string | null) =>
    isKnownZBowlTeam(team) && (!source || winners.get(source) === team.id);
  return new Set(results.flatMap(({ game, top, bottom }) =>
    game.round_number > 0 && knownSlot(top, game.top_from) && knownSlot(bottom, game.bottom_from)
      ? [game.game_key] : [],
  ));
}

export function getZBowlPickOutcomes(games: readonly ZBowlGame[], picks: ZBowlPicks) {
  const outcomes = new Map<string, ZBowlPickOutcome>();
  for (const game of games) {
    if (game.status === "final" && game.winner_team_id && picks[game.game_key]) {
      outcomes.set(game.game_key, game.winner_team_id === picks[game.game_key] ? "correct" : "incorrect");
    }
  }
  return outcomes;
}

/** Candidate winners by game, respecting byes, decided winners, and fixed feeder slots. */
function possibleZBowlWinners(games: readonly ZBowlGame[]) {
  const possible = new Map<string, Set<string>>();
  for (const game of games) {
    const candidates = new Set<string>();
    if (game.status === "final" && game.winner_team_id) {
      candidates.add(game.winner_team_id);
    } else if (game.status !== "canceled") {
      for (const [team, source] of [[game.top_team, game.top_from], [game.bottom_team, game.bottom_from]] as const) {
        if (team) candidates.add(team.id);
        else if (source) for (const id of possible.get(source) ?? []) candidates.add(id);
      }
    }
    possible.set(game.game_key, candidates);
  }
  return possible;
}

export const ZBOWL_BUY_IN = 10;
const ZBOWL_PAYOUT_PERCENTAGES = [60, 30, 10];

export function buildZBowlLeaderboard(games: readonly ZBowlGame[], standings: ZBowlStandings) {
  const ordered = orderZBowlGames(games);
  const completed = ordered.filter((game) => game.status === "final" && game.winner_team_id);
  const final = ordered.find((game) => game.is_championship);
  const finalTotal = final?.status === "final" ? final.total_score : null;
  const possible = possibleZBowlWinners(ordered);
  const rows = standings.entries.map((entry, index) => {
    const bracket = standings.locked ? deriveZBowlBoard(ordered, entry.picks ?? {}) : null;
    const champion = bracket?.board.find(({ game }) => game.is_championship)?.winner ?? null;
    let points = 0;
    let remaining = 0;
    let correctPicks = 0;
    for (const game of ordered) {
      const pick = bracket?.picks[game.game_key];
      if (!pick) continue;
      const weight = zbowlRoundPoints(game.round_number);
      if (game.status === "final" && game.winner_team_id === pick) {
        points += weight;
        correctPicks++;
      } else if (game.status !== "final" && possible.get(game.game_key)?.has(pick)) {
        remaining += weight;
      }
    }
    const championStatus = champion && final ? final.status === "final" && final.winner_team_id === champion.id
      ? "won" : possible.get(final.game_key)?.has(champion.id) === false ? "eliminated" : undefined : undefined;
    return {
      id: entry.id, displayName: entry.display_name, isMine: entry.is_mine, paymentDue: entry.is_paid === false, index,
      points, maxPoints: points + remaining, champion, championStatus, correctPicks,
      completedGames: standings.locked ? completed.length : 0,
      tiebreaker: standings.locked ? entry.tiebreaker_total : null,
      tiebreakDistance: standings.locked && finalTotal != null && entry.tiebreaker_total != null
        ? Math.abs(entry.tiebreaker_total - finalTotal) : null,
    };
  });
  rows.sort((a, b) =>
    b.points - a.points ||
    (finalTotal == null ? b.maxPoints - a.maxPoints
      : (a.tiebreakDistance ?? Infinity) - (b.tiebreakDistance ?? Infinity)) ||
    a.index - b.index,
  );
  if (!standings.locked) return rows.map((row) => ({ ...row, rank: null, payoutPercentage: null, prize: 0 }));

  const pot = rows.length * ZBOWL_BUY_IN;
  const ranked: (typeof rows[number] & { rank: number; payoutPercentage: number; prize: number })[] = [];
  for (let start = 0; start < rows.length;) {
    const first = rows[start];
    let end = start + 1;
    while (end < rows.length && rows[end].points === first.points &&
      (finalTotal == null || rows[end].tiebreakDistance === first.tiebreakDistance)) end++;
    // Tied entries split the combined shares of the places they occupy.
    const combinedPercentage = ZBOWL_PAYOUT_PERCENTAGES.slice(start, end).reduce((sum, part) => sum + part, 0);
    const payoutPercentage = combinedPercentage / (end - start);
    const prize = (pot * combinedPercentage / 100) / (end - start);
    for (let i = start; i < end; i++) ranked.push({ ...rows[i], rank: start + 1, payoutPercentage, prize });
    start = end;
  }
  return ranked;
}

export function changeZBowlPick(
  games: readonly ZBowlGame[],
  picks: ZBowlPicks,
  gameKey: string,
  teamId: string,
) {
  const next = { ...picks, [gameKey]: teamId };
  if (picks[gameKey] === teamId) delete next[gameKey];
  return deriveZBowlBoard(games, next).picks;
}

export function isZBowlTiebreakValid(value: string) {
  return /^\d+$/.test(value) && Number(value) <= 2_147_483_647;
}

export function getZBowlMissingPicks(board: ReturnType<typeof deriveZBowlBoard>["board"], tiebreak: string) {
  let bowls = 0;
  let playoff = 0;
  for (const { game, winner } of board) {
    if (winner || game.status === "canceled") continue;
    if (game.round_number === 0) bowls++;
    else playoff++;
  }
  return { bowls, playoff, tiebreak: !isZBowlTiebreakValid(tiebreak) };
}

export function zbowlMaxPoints(games: readonly ZBowlGame[]) {
  return games.reduce((total, game) =>
    total + (game.status === "canceled" ? 0 : zbowlRoundPoints(game.round_number)), 0);
}

export function scoreZBowlEntry(games: readonly ZBowlGame[], entry: ZBowlEntry) {
  const { picks } = deriveZBowlBoard(games, entry.picks);
  const points = games.reduce((total, game) => total + (
    game.status === "final" && game.winner_team_id !== null && picks[game.game_key] === game.winner_team_id
      ? zbowlRoundPoints(game.round_number) : 0
  ), 0);
  const championship = games.find((game) => game.is_championship && game.status === "final");
  const tiebreakDistance = championship?.total_score != null && entry.tiebreaker_total !== null
    ? Math.abs(entry.tiebreaker_total - championship.total_score) : null;
  return { points, tiebreakDistance };
}

export function compareZBowlScores(a: ReturnType<typeof scoreZBowlEntry>, b: ReturnType<typeof scoreZBowlEntry>) {
  if (a.points !== b.points) return b.points - a.points;
  if (a.tiebreakDistance === b.tiebreakDistance) return 0;
  if (a.tiebreakDistance === null) return 1;
  if (b.tiebreakDistance === null) return -1;
  return a.tiebreakDistance - b.tiebreakDistance;
}

export function isZBowlLocked(season: ZBowlSeason, now: number) {
  const deadline = Date.parse(season.entries_lock_at);
  return !Number.isFinite(deadline) || now >= deadline;
}

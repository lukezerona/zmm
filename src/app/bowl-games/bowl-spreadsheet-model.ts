import {
  deriveZBowlBoard, easternBowlDay, isZBowlTiebreakValid, orderZBowlGames, zbowlRoundLabel, zbowlRoundPoints,
  type ZBowlGame, type ZBowlPicks, type ZBowlTeam,
} from "../../lib/zbowl";

const dateLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" });
const gameTime = (game: ZBowlGame) => Date.parse(game.kickoff_at);
const finished = (game: ZBowlGame) => game.status === "final" || game.status === "canceled";

export type BowlSheetGroup = { id: string; round: number | null; label: string; date: string; games: ZBowlGame[] };

export function bowlSheetTeamLabel(team?: ZBowlTeam | null) {
  return team ? `${team.seed ? `#${team.seed} ` : ""}${team.name}` : "—";
}

function dateRange(timestamps: number[]) {
  const times = timestamps.filter(Number.isFinite);
  if (!times.length) return "";
  const first = dateLabel.format(Math.min(...times));
  const last = dateLabel.format(Math.max(...times));
  return first === last ? first : `${first}–${last}`;
}

export function bowlSheetGameBadge(round: number, lastRound: number) {
  const points = zbowlRoundPoints(round);
  const label = round === 0 ? "Bowl" : `CFP ${zbowlRoundLabel(round, lastRound)}`;
  return `${label} · ${points} ${points === 1 ? "pt" : "pts"}`;
}

export function buildBowlSheetGroups(games: readonly ZBowlGame[], now: number, isArchive = false): BowlSheetGroup[] {
  const ordered = orderZBowlGames(games);
  if (isArchive || ordered.every(finished)) {
    const lastRound = Math.max(0, ...ordered.map((game) => game.round_number));
    const byRound = new Map<number, ZBowlGame[]>();
    for (const game of ordered) {
      const group = byRound.get(game.round_number) ?? [];
      group.push(game);
      byRound.set(game.round_number, group);
    }
    return [...byRound].reverse().map(([round, games]) => ({
      id: `round-${round}`, round, games, date: dateRange(games.map(gameTime)),
      label: round === 0 ? "Non-playoff Bowls · 1 pt" : bowlSheetGameBadge(round, lastRound),
    }));
  }

  type TimedGame = { game: ZBowlGame; time: number; slateDate: string };
  const labels = { live: "Live now", today: "Today’s upcoming", todayFinal: "Today’s finals", upcoming: "Upcoming games", earlier: "Earlier results" };
  const buckets = new Map(Object.entries(labels).map(([id, label]) => [id, { label, items: [] as TimedGame[] }]));
  const day = easternBowlDay(now);
  for (const game of ordered) {
    const kickoffAt = gameTime(game);
    const time = Number.isFinite(kickoffAt) ? kickoffAt : Infinity;
    const slateDate = Number.isFinite(time) ? easternBowlDay(time) : "";
    const today = slateDate === day;
    const id = game.status === "live" ? "live" : today ? finished(game) ? "todayFinal" : "today" : finished(game) ? "earlier" : "upcoming";
    buckets.get(id)?.items.push({ game, time, slateDate });
  }

  return [...buckets].flatMap(([id, { label, items }]) => {
    if (!items.length) return [];
    items.sort((a, b) => {
      if (id === "earlier") {
        return Number(a.game.round_number === 0) - Number(b.game.round_number === 0) ||
          Number(!Number.isFinite(a.time)) - Number(!Number.isFinite(b.time)) || b.time - a.time;
      }
      if (id === "upcoming") {
        // A stale, unplayed game should not hide the next scheduled slate.
        const order = (time: number) => !Number.isFinite(time) ? 2 : time < now ? 1 : 0;
        return order(a.time) - order(b.time) || a.time - b.time;
      }
      return a.time - b.time;
    });
    const games = items.map(({ game }) => game);
    const date = dateRange(items.map(({ slateDate }) => Date.parse(`${slateDate}T12:00:00Z`)));
    return [{ id, round: null, games, label, date }];
  });
}

export function bowlOfficialPicks(games: readonly ZBowlGame[]): ZBowlPicks {
  return Object.fromEntries(games.flatMap((game) => game.status === "final" && game.winner_team_id
    ? [[game.game_key, game.winner_team_id]] : []));
}

export function projectBowlSpreadsheet(games: readonly ZBowlGame[], predictions: ZBowlPicks, tiebreak: string) {
  const actual = bowlOfficialPicks(games);
  const board = deriveZBowlBoard(games, { ...predictions, ...actual });
  const picks: ZBowlPicks = Object.fromEntries(Object.entries(board.picks).filter(([key]) => !actual[key]));
  const projectedGames = games.map((game) => {
    const winner = picks[game.game_key];
    if (!winner || finished(game)) return game;
    return { ...game, status: "final" as const, winner_team_id: winner,
      total_score: game.is_championship && isZBowlTiebreakValid(tiebreak) ? Number(tiebreak) : null };
  });
  return { actual, picks, outcome: { ...actual, ...picks }, board: board.board, games: projectedGames };
}

export function bowlSheetPickTone(key: string, picked: string | undefined, actual: ZBowlPicks, predicted: ZBowlPicks) {
  if (!picked) return "emptyPick";
  if (actual[key]) return actual[key] === picked ? "correctPick" : "incorrectPick";
  if (predicted[key]) return predicted[key] === picked ? "projectedCorrectPick" : "projectedIncorrectPick";
  return "pending";
}

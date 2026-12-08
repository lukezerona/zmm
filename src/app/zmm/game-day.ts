import { easternGameDayKey, formatEasternGameDay } from "../../lib/eastern-game-day";
import type { TournamentGame } from "./tournament-types";

export type MarchMadnessGameDay = {
  label: string;
  live: TournamentGame[];
  upcoming: TournamentGame[];
  final: TournamentGame[];
  games: TournamentGame[];
  nextGameDayLabel: string | null;
};

export function selectMarchMadnessGameDay(
  games: readonly TournamentGame[],
  now: Date | null,
  previewFirstGameDay: boolean,
): MarchMadnessGameDay {
  const schedule = games.flatMap((game) => {
    const starts = Date.parse(game.starts_at);
    return game.round_number !== null && game.round_number >= 1 && Number.isFinite(starts)
      ? [{ game, starts, day: easternGameDayKey(starts) }]
      : [];
  }).sort((a, b) => a.starts - b.starts);
  const firstGame = schedule[0];
  if (!firstGame || (!now && !previewFirstGameDay)) {
    return { label: "Tournament schedule", live: [], upcoming: [], final: [], games: [], nextGameDayLabel: null };
  }

  const currentDay = now ? easternGameDayKey(now.getTime()) : firstGame.day;
  const activeDay = previewFirstGameDay || firstGame.day > currentDay ? firstGame.day : currentDay;
  const live: TournamentGame[] = [];
  const upcoming: TournamentGame[] = [];
  const final: TournamentGame[] = [];
  for (const { game, day } of schedule) {
    if (day !== activeDay) continue;
    if (game.completed) final.push(game);
    else if (game.status_state === "in") live.push(game);
    else upcoming.push(game);
  }
  const nextGame = schedule.find(({ day }) => day > activeDay);
  return {
    label: formatEasternGameDay(activeDay),
    live,
    upcoming,
    final,
    games: [...live, ...upcoming, ...final],
    nextGameDayLabel: nextGame ? formatEasternGameDay(nextGame.day) : null,
  };
}

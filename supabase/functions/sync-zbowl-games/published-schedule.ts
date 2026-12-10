import { easternDay, type Event, type Game } from "./scoreboard.ts";

export function publishedScheduleDays(games: readonly Game[], now: Date) {
  const scheduled = games.filter((game) => game.espn_event_id && game.status !== "final" && game.status !== "live");
  const days = new Set(scheduled.map((game) => easternDay(new Date(game.kickoff_at))));
  // Check adjacent dates for reschedules and unknown dates near the current day.
  const first = Math.min(...scheduled.map((game) => Date.parse(game.kickoff_at)));
  for (const anchor of [now.getTime(), first]) {
    if (!Number.isFinite(anchor)) continue;
    for (let offset = -2; offset <= 3; offset++) days.add(easternDay(new Date(anchor + offset * 86_400_000)));
  }
  return [...days].sort();
}

export function publishedScheduleChanges(games: readonly Game[], events: ReadonlyMap<string, Event>, year: number) {
  return games.flatMap((game) => {
    if (game.status === "live" || game.status === "final" || !game.espn_event_id) return [];
    const event = events.get(game.espn_event_id);
    if (!event || event.seasonYear !== year) return [];
    const confirmed = event.teams.length === 2;
    const missing = confirmed
      ? [game.top_team, game.bottom_team].flatMap((team) => team && !event.teams.some(({ id }) => id === team.id) ? [team.name] : [])
      : [];
    const issue = event.status === "canceled" ? `${game.title}: ESPN lists this game as canceled.`
      : event.postponed ? `${game.title}: ESPN lists this game as postponed without a confirmed kickoff.`
      : missing.length
        ? `${game.title}: ESPN shows ${event.teams.map(({ name }) => name).sort().join(" vs. ")}. Previously confirmed: ${missing.join(", ")}.`
        : null;
    return [{
      event_id: event.id,
      kickoff_at: event.kickoffConfirmed !== false && !event.postponed && event.status !== "canceled" ? event.date : null,
      canceled: event.status === "canceled",
      scheduled: event.status === "scheduled" && !event.postponed && event.kickoffConfirmed !== false,
      issue,
    }];
  });
}

const easternDate = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue => typeof value === "object" && value !== null ? value as ObjectValue : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const string = (value: unknown): string => typeof value === "string" ? value.trim() : "";
function points(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export type Team = { id: string; name: string; seed?: number; record?: string };
type Status = "scheduled" | "live" | "final" | "canceled";
type Slot = Team & { score: number | null; winner: boolean };
export type Event = {
  id: string; title: string; date: string; broadcast: string | null; venue: string | null;
  isBowl: boolean; isPlayoff: boolean; status: Status; period: number | null; clock: string | null; teams: Slot[];
  seasonYear?: number;
  postponed?: boolean;
  kickoffConfirmed?: boolean;
};
export type Game = {
  season_key: string; game_key: string; espn_event_id: string | null; title: string;
  kickoff_at: string; broadcast: string | null; venue: string | null; round_number: number;
  sort_order: number; top_team: Team | null; bottom_team: Team | null; top_from: string | null;
  bottom_from: string | null; is_championship: boolean; status: Status; winner_team_id: string | null;
  top_score: number | null; bottom_score: number | null; total_score: number | null; period: number | null; clock: string | null;
};

export function easternDay(date: Date) {
  const parts = new Map(easternDate.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.get("year")}${parts.get("month")}${parts.get("day")}`;
}

export function automaticScoreboardDays(games: readonly Game[], now: Date) {
  const today = easternDay(now);
  const overnightLimit = now.getTime() - 16 * 3_600_000;
  return [...new Set(games.flatMap((game) => {
    if (!game.espn_event_id || (game.status !== "scheduled" && game.status !== "live")) return [];
    const kickoff = new Date(game.kickoff_at);
    const day = easternDay(kickoff);
    return day === today || (day < today && kickoff.getTime() >= overnightLimit) ? [day] : [];
  }))];
}

export function dayRange(start: string, end: string): string[] {
  const stamp = (day: string) => {
    if (!/^\d{8}$/.test(day)) throw new Error("Use YYYYMMDD dates.");
    const iso = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
    const value = Date.parse(iso);
    if (!Number.isFinite(value) || new Date(value).toISOString().slice(0, 10) !== iso) throw new Error("Invalid calendar date.");
    return value;
  };
  const first = stamp(start), last = stamp(end);
  const length = (last - first) / 86_400_000 + 1;
  if (length < 1 || length > 45) throw new Error("The date range must contain 1 to 45 days.");
  return Array.from({ length }, (_, i) => new Date(first + i * 86_400_000).toISOString().slice(0, 10).replaceAll("-", ""));
}

export function parseScoreboard(payload: unknown): Event[] {
  const events = object(payload).events;
  if (!Array.isArray(events)) throw new Error("ESPN scoreboard did not contain events.");
  return events.flatMap((raw) => {
    const event = object(raw), game = object(array(event.competitions)[0]);
    const id = string(event.id), date = string(event.date);
    const title = array(game.notes).map((note) => string(object(note).headline)).find(Boolean) ?? "";
    if (object(event.season).slug !== "post-season" || !id || !Number.isFinite(Date.parse(date)) || /celebration bowl/i.test(title)) return [];
    const isPlayoff = /college football playoff|\bCFP\b/i.test(title);
    const type = object(object(game.status ?? event.status).type);
    const statusLabel = [type.name, type.description, type.detail].map(string).join(" ");
    const postponed = /postpon/i.test(statusLabel);
    const kickoffConfirmed = event.dateValid !== false && event.timeValid !== false &&
      game.dateValid !== false && game.timeValid !== false && !/\b(?:TBD|TBA)\b/i.test(statusLabel);
    const status: Status = /cancel/i.test(string(type.name)) ? "canceled" : type.completed === true ? "final"
      : type.state === "in" ? "live" : "scheduled";
    const teamRows = array(game.competitors).map(object);
    const teams = teamRows.flatMap((row): Slot[] => {
      const team = object(row.team), teamId = string(team.id);
      const name = string(team.shortDisplayName) || string(team.displayName);
      if (!teamId || !name || /^tbd$|^to be determined$/i.test(name)) return [];
      const rank = points(object(row.curatedRank).current);
      const record = string(object(array(row.records)[0]).summary);
      return [{ id: teamId, name, ...(rank && rank <= 25 ? { seed: rank } : {}), ...(record ? { record } : {}),
        score: points(row.score), winner: row.winner === true }];
    });
    const venue = object(game.venue), address = object(venue.address);
    const city = [string(address.city), string(address.state) || (address.city === "Nassau" ? "Bahamas" : "")].filter(Boolean).join(", ");
    const broadcast = [...new Set(array(game.broadcasts).flatMap((item) => array(object(item).names).map(string)).filter(Boolean))].join(" / ");
    const period = points(object(game.status).period), clock = string(object(game.status).displayClock);
    return [{ id, title, date, seasonYear: points(object(event.season).year) ?? undefined, postponed, kickoffConfirmed,
      isBowl: !isPlayoff && /\bbowl\b|\bfrisco football classic\b/i.test(title), isPlayoff, status, teams,
      broadcast: broadcast || string(game.broadcast) || null,
      venue: [string(venue.fullName), city].filter(Boolean).join(" · ") || null,
      period: status === "live" && period && period < 100 ? period : null,
      clock: status === "live" && clock ? clock.slice(0, 16) : null,
    }];
  });
}

export async function mapLimited<T, R>(items: readonly T[], limit: number, action: (item: T) => Promise<R>) {
  const results: R[] = [];
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (let i = cursor++; i < items.length; i = cursor++) results[i] = await action(items[i]);
  }));
  return results;
}

export async function fetchScoreboards(days: readonly string[], loadDay: (day: string) => Promise<unknown>) {
  const pages = await mapLimited([...new Set(days)], 8, async (day) => {
    let message = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return parseScoreboard(await loadDay(day));
      } catch (error) { message = error instanceof Error ? error.message : String(error); }
    }
    throw new Error(`ESPN ${day}: ${message}`);
  });
  return new Map(pages.flat().map((event) => [event.id, event]));
}

export function scoreboardChanges(games: readonly Game[], events: ReadonlyMap<string, Event>) {
  const ordered = [...games].sort((left, right) => left.round_number - right.round_number || left.sort_order - right.sort_order);
  const winners = new Map(ordered.map((game) => [game.game_key, game.status === "final" ? game.winner_team_id : null]));
  return ordered.flatMap((game) => {
    const event = game.espn_event_id ? events.get(game.espn_event_id) : undefined;
    if (!event || (game.status === "final" && event.status !== "final")) return [];
    const topId = game.top_team?.id ?? (game.top_from ? winners.get(game.top_from) : null);
    const bottomId = game.bottom_team?.id ?? (game.bottom_from ? winners.get(game.bottom_from) : null);
    const top = event.teams.find((team) => team.id === topId);
    const bottom = event.teams.find((team) => team.id === bottomId);
    const active = event.status === "live" || event.status === "final";
    if (active && (!top || !bottom)) return [];
    const topScore = active ? top?.score ?? null : null, bottomScore = active ? bottom?.score ?? null : null;
    const winner = event.status === "final" && top && bottom && top.winner !== bottom.winner
      ? top.winner ? top.id : bottom.id : null;
    if (event.status === "final" && (!winner || topScore === null || bottomScore === null)) return [];
    if (winner) winners.set(game.game_key, winner);
    const values = {
      status: event.status, winner_team_id: winner, top_score: topScore, bottom_score: bottomScore,
      total_score: event.status === "final" && topScore !== null && bottomScore !== null ? topScore + bottomScore : null,
      period: event.period, clock: event.clock,
    };
    return Object.entries(values).some(([key, value]) => game[key as keyof typeof values] !== value) ? [{ game, values }] : [];
  });
}

export function buildSchedule(seasonKey: string, template: readonly Game[], events: ReadonlyMap<string, Event>) {
  const cfp = template.filter((game) => game.round_number > 0);
  const mapped = new Set(cfp.map((game) => game.espn_event_id));
  if (!cfp.length || cfp.filter((game) => game.is_championship).length !== 1) throw new Error("A complete CFP matchup map is required.");
  const missing = cfp.filter((game) => !game.espn_event_id || !events.has(game.espn_event_id));
  const unmapped = [...events.values()].filter((event) => event.isPlayoff && !mapped.has(event.id));
  if (missing.length || unmapped.length) throw new Error(`CFP map did not match ESPN: missing ${missing.length}, unmapped ${unmapped.length}.`);

  const blank = { status: "scheduled" as const, winner_team_id: null, top_score: null, bottom_score: null,
    total_score: null, period: null, clock: null };
  const byEvent = new Map(template.map((game) => [game.espn_event_id, game]));
  const bowls = [...events.values()].filter((event) => event.isBowl && !mapped.has(event.id))
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || a.id.localeCompare(b.id));
  if (!bowls.length) throw new Error("ESPN returned no eligible non-playoff bowls.");
  const asTeam = (slot: Slot): Team => ({ id: slot.id, name: slot.name, ...(slot.record ? { record: slot.record } : {}) });
  const games: Game[] = bowls.map((event, sort_order) => {
    const existing = byEvent.get(event.id);
    if (event.teams.length !== 2 || event.teams[0].id === event.teams[1].id) throw new Error(`Teams not confirmed for ${event.title}.`);
    const [top, bottom] = event.teams;
    const ordered = existing?.top_team?.id === bottom.id ? [bottom, top] : [top, bottom];
    return { ...blank, season_key: seasonKey, game_key: existing?.game_key ?? `bowl-${event.id}`, espn_event_id: event.id,
      title: event.title, kickoff_at: event.date, broadcast: event.broadcast, venue: event.venue, round_number: 0, sort_order,
      top_team: existing?.top_team?.id === ordered[0].id ? existing.top_team : asTeam(ordered[0]),
      bottom_team: existing?.bottom_team?.id === ordered[1].id ? existing.bottom_team : asTeam(ordered[1]),
      top_from: null, bottom_from: null, is_championship: false };
  });
  for (const game of cfp) {
    const event = events.get(game.espn_event_id!)!;
    games.push({ ...game, ...blank, season_key: seasonKey, kickoff_at: event.date,
      broadcast: event.broadcast ?? game.broadcast, venue: event.venue ?? game.venue });
  }
  return games;
}

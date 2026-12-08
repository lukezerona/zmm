import { addDays, type Season, type SyncConfig } from "./calendar.ts";

const HEADLINE = "NCAA Men's Basketball Championship";
const REGION = / - (East|Midwest|South|West) Region(?: -|$)/;
const easternDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});

export function easternDay(date: Date): string {
  return easternDate.format(date);
}

type Json = Record<string, unknown>;
const record = (value: unknown): Json => value && typeof value === "object" ? value as Json : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const string = (value: unknown): string => typeof value === "string" ? value.trim() : "";

function parseGame(value: unknown, year: number) {
  const event = record(value);
  if (Number(record(event.season).year) !== year) return null;
  const competition = record(array(event.competitions)[0]);
  const note = array(competition.notes).map((value) => string(record(value).headline))
    .find((headline) => headline.startsWith(HEADLINE));
  const region = note?.match(REGION)?.[1];
  const id = string(event.id);
  const tipoff = Date.parse(string(event.date));
  if (!note || !region || !id || !Number.isFinite(tipoff) ||
    (competition.timeValid === false && /(?:1st Round|Round of 64)$/i.test(note))) return null;
  const competitors = array(competition.competitors).map(record);
  if (competitors.length !== 2 || new Set(competitors.map((team) => team.homeAway)).size !== 2 ||
    !competitors.every((team) => team.homeAway === "home" || team.homeAway === "away")) return null;
  const teams = competitors.map((competitor) => {
    const team = record(competitor.team);
    const name = string(team.shortDisplayName) || string(team.displayName);
    return { id: string(team.id), name, seed: Number(record(competitor.curatedRank).current) };
  });
  if (!teams.every((team) => team.id && team.name && Number.isInteger(team.seed) && team.seed >= 1 && team.seed <= 16)) return null;
  const isNamed = (name: string) => !/^(?:TBD\b|TBA\b|to be determined\b|winner\b|(?:first four|opening round|play.?in)\b)/i.test(name);
  return { id, region, note, tipoff, teams: teams.map((team) => ({ ...team, named: isNamed(team.name) })) };
}

export type EspnField = { gameCount: number; firstTipoff: string; firstDay: string; lastDay: string };

export function inspectEspnField(events: unknown[], year: number): EspnField | null {
  const games = new Map(events.map((event) => parseGame(event, year)).filter((game) => game !== null)
    .map((game) => [game.id, game] as const));
  const openingSlots = new Set([...games.values()].filter(({ note, teams }) =>
    /(?:First (?:Four|Eight|Twelve|Sixteen|\d+)|Opening Round|Play[ -]?In)$/i.test(note) &&
    teams.every((team) => team.named) && teams[0].id !== teams[1].id && teams[0].seed === teams[1].seed
  ).map(({ region, teams }) => `${region}:${teams[0].seed}`));
  const firstRound = [...games.values()].filter(({ note }) => /(?:1st Round|Round of 64)$/i.test(note));
  if (firstRound.length !== 32) return null;

  const slots = new Set<string>();
  const namedTeams = new Set<string>();
  for (const { region, teams } of firstRound) {
    if (teams[0].seed + teams[1].seed !== 17 || teams[0].id === teams[1].id) return null;
    for (const team of teams) {
      if (!team.named && !openingSlots.has(`${region}:${team.seed}`)) return null;
      if (team.named && namedTeams.has(team.id)) return null;
      if (team.named) namedTeams.add(team.id);
    }
    slots.add(`${region}:${Math.min(teams[0].seed, teams[1].seed)}`);
  }
  if (slots.size !== 32) return null;

  const earliest = new Date(Math.min(...firstRound.map((game) => game.tipoff)));
  const latest = new Date(Math.max(...firstRound.map((game) => game.tipoff)));
  const firstDay = easternDay(earliest);
  const lastDay = easternDay(latest);
  if (lastDay > addDays(firstDay, 3)) return null;
  return { gameCount: firstRound.length, firstTipoff: earliest.toISOString(), firstDay, lastDay };
}

export async function fetchEspnField(
  today: string,
  year: number,
  loadScoreboard: (dateScope: string) => Promise<unknown>,
): Promise<EspnField | null> {
  // Look back for Opening Round slots and scan far enough ahead to catch both
  // Round of 64 days at release. ESPN's individual-date calls work even when
  // the multi-day scoreboard endpoint rejects the range.
  const dates = Array.from({ length: 9 }, (_, index) => addDays(today, index - 2));
  const results = await Promise.allSettled(dates.map(async (date) => {
    const { events } = record(await loadScoreboard(date.replaceAll("-", "")));
    if (!Array.isArray(events)) throw new Error(`ESPN scoreboard for ${date} did not contain events.`);
    return events;
  }));
  const field = inspectEspnField(results.flatMap((result) => result.status === "fulfilled" ? result.value : []), year);
  if (field) return field;
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
  return null;
}

export function mayWatchEspn(config: SyncConfig, year: number, today: string): boolean {
  if (config.lifecycle_override !== null || config.entry_deadline_override !== null || config.season_year > year) return false;
  if (config.season_year === year) return config.enabled;
  return today > config.tournament_end;
}

export function coversEspnField(config: SyncConfig, today: string, field: Pick<EspnField, "firstDay" | "lastDay">): boolean {
  const end = addDays(config.tournament_start, 6);
  return today >= config.tournament_start && today <= config.tournament_end &&
    field.firstDay >= config.tournament_start && field.lastDay <= end && field.lastDay <= config.tournament_end;
}

export function recoverSeason(config: SyncConfig, year: number, today: string, field: EspnField): Season | null {
  if (config.season_year === year && coversEspnField(config, today, field)) return null;
  // Begin immediately when the field is observed. If the first day already
  // arrived, include it so the server can use the actual earliest deadline.
  const start = today < field.firstDay ? today : field.firstDay;
  const end = addDays(field.lastDay, 21); // Safety ceiling; the final score stops the sync earlier.
  return {
    season_year: year,
    tournament_start: start,
    tournament_end: config.season_year === year && config.tournament_end > end ? config.tournament_end : end,
  };
}

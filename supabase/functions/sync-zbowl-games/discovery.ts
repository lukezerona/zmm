import { easternDay, type Event, type Game, type Team } from "./scoreboard.ts";

const CFP_HOME = "https://collegefootballplayoff.com/";
const text = (html: string) => html.replace(/<[^>]+>/g, " ")
  .replace(/&(?:nbsp|middot);/gi, " ").replace(/&amp;/gi, "&")
  .replace(/&ndash;|&#8211;/gi, "-").replace(/&apos;|&#39;/gi, "'").replace(/\s+/g, " ").trim();
const canonicalName = (name: string) => name.toLowerCase().replace(/\([^)]*\)/g, " ")
  .replace(/\bstate\b/g, "st").replace(/[^a-z0-9]/g, "");
const normalizeBowl = (name: string) => canonicalName(name);

export function discoverySeason(now: Date) {
  const day = easternDay(now);
  return (day.slice(4, 6) === "12" || day.slice(4, 6) === "11" && Number(day.slice(6)) >= 24)
    ? Number(day.slice(0, 4)) : null;
}

export function discoveryScoreboardDays(year: number) {
  const days: string[] = [];
  for (let day = Date.UTC(year, 10, 24); day <= Date.UTC(year + 1, 1, 7); day += 86_400_000) {
    days.push(new Date(day).toISOString().slice(0, 10).replaceAll("-", ""));
  }
  return days;
}

export function findOfficialBracketUrls(html: string, year: number) {
  const season = `${year}-${String(year + 1).slice(-2)}`;
  const candidates = new Map<string, number>();
  for (const match of html.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = text(match[2]).replace(/[–—]/g, "-");
    const priority = title === `${season} CFP Bracket` ? 0
      : /about the \d+-team cfp format/i.test(title) ? title.includes(season) ? 1 : 2 : null;
    if (priority === null) continue;
    try {
      const url = new URL(match[1], CFP_HOME);
      if (url.origin === new URL(CFP_HOME).origin && /^\/sports\//.test(url.pathname)) candidates.set(url.href, priority);
    } catch { /* An invalid href is not a bracket source. */ }
  }
  return [...candidates].sort(([, a], [, b]) => a - b).map(([url]) => url);
}

async function officialHtml(url: string) {
  const result = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(12_000) });
  if (result.status === 404) return null;
  if (!result.ok) throw new Error(`Official CFP page returned HTTP ${result.status}.`);
  return await result.text();
}

export async function loadOfficialBracket(year: number) {
  const index = await officialHtml(CFP_HOME);
  if (!index) return null;
  for (const url of findOfficialBracketUrls(index, year)) {
    const html = await officialHtml(url);
    if (!html || !new RegExp(`>\\s*${year}\\s+CFP Selection Day\\s*<|>\\s*${year}[-–]${String(year + 1).slice(-2)}\\s+CFP Bracket\\s*<`, "i").test(html)) continue;
    const bracket = parseOfficialBracket(html);
    if (bracket) return bracket;
  }
  return null;
}

type Slot = { name: string; seed: number | null };
type OfficialGame = { round: number; kind: string; bowl: string; slots: [Slot, Slot] };
const classElement = (html: string, name: string) => [...html.matchAll(
  new RegExp(`<div\\b[^>]*class=["'][^"']*\\b${name}\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/div>`, "gi"),
)];

export function parseOfficialBracket(html: string): OfficialGame[] | null {
  const section = html.match(/<section\b[^>]*\bid=["']bracket["'][^>]*>([\s\S]*?)<\/section>/i)?.[1];
  if (!section) return null;
  const labels = classElement(section, "bracket-round-label");
  if (labels.length < 3 || !/championship/i.test(text(labels.at(-1)![1]))) return null;
  const result: OfficialGame[] = [];
  for (const [roundIndex, label] of labels.entries()) {
    const upcoming = labels[roundIndex + 1]?.index ?? section.length;
    const segment = section.slice(label.index! + label[0].length, upcoming);
    const games = [...segment.matchAll(/<div\b[^>]*class=["']matchup(?:\s[^"']*)?["'][^>]*>/gi)];
    if (!games.length) return null;
    for (const [i, game] of games.entries()) {
      const card = segment.slice(game.index! + game[0].length, games[i + 1]?.index ?? segment.length);
      const slots = classElement(card, "seedrow").map((entry) => {
        const seed = entry[1].match(/<span[^>]*class=["']n["'][^>]*>\s*(\d+)\s*<\/span>/i);
        return { seed: seed ? Number(seed[1]) : null, name: text(seed ? entry[1].replace(seed[0], "") : entry[1]) };
      });
      const meta = classElement(card, "matchup-meta")[0]?.[1] ?? "";
      const bowl = text(meta.match(/<a\b[^>]*>([\s\S]*?)<\/a>/i)?.[1] ?? "");
      if (slots.length !== 2 || slots.some(({ name }) => !name || /^(?:TBD|to be determined)$/i.test(name))) return null;
      result.push({ round: roundIndex + 1, kind: text(label[1]), bowl, slots: [slots[0], slots[1]] });
    }
  }
  return result;
}

const roundMatches = (event: Event, kind: string) => {
  if (/championship/i.test(kind)) return /national championship|cfp championship/i.test(event.title);
  if (/quarterfinal/i.test(kind)) return /quarterfinal/i.test(event.title);
  if (/semifinal/i.test(kind)) return /semifinal/i.test(event.title);
  if (/second round|round (?:of 16|2)\b/i.test(kind)) return /second round|round (?:of 16|2)\b/i.test(event.title);
  return /first round|round (?:of 24|1)\b/i.test(kind) && /first round|round (?:of 24|1)\b/i.test(event.title);
};

export function buildOfficialCfpMap(key: string, bracket: readonly OfficialGame[], events: ReadonlyMap<string, Event>): Game[] {
  const remaining = new Map([...events].filter(([, event]) => event.isPlayoff));
  const result: Game[] = [];
  const references = new Map<string, Game>();
  const teamReferences = (a: string, b: string) => [canonicalName(a), canonicalName(b)].sort().join("/");
  const usedFeeders = new Set<string>();
  const usedTeams = new Set<string>();
  const finalRound = bracket.at(-1)?.round;
  if (remaining.size !== bracket.length) throw new Error("The official bracket and ESPN report different numbers of CFP games.");

  for (const [index, official] of bracket.entries()) {
    const isFinal = official.round === finalRound;
    const seeded = official.slots.filter((slot) => slot.seed !== null);
    const matchup = [...remaining.values()].filter((event) => roundMatches(event, official.kind) && (
      (official.bowl ? normalizeBowl(event.title).includes(normalizeBowl(official.bowl)) : seeded.length > 0 || isFinal) &&
      seeded.every((slot) => event.teams.some((team) => canonicalName(team.name) === canonicalName(slot.name)))
    ));
    if (matchup.length !== 1) throw new Error(`ESPN has no unique match for ${official.bowl || official.slots.map(({ name }) => name).join(" / ")}.`);
    const [event] = matchup;
    remaining.delete(event.id);
    const previousRound = result.filter(({ round_number }) => round_number === official.round - 1);
    const getSlot = (slot: Slot, slotIndex: number): { team: Team | null; from: string | null } => {
      if (slot.seed !== null) {
        const match = event.teams.find((team) => canonicalName(team.name) === canonicalName(slot.name));
        if (!match || usedTeams.has(match.id)) throw new Error(`ESPN did not confirm a unique entrant for ${slot.name}.`);
        usedTeams.add(match.id);
        return { team: { id: match.id, name: match.name, seed: slot.seed, ...(match.record ? { record: match.record } : {}) }, from: null };
      }
      const target = slot.name.replace(/\s+winner$/i, "");
      const pair = target.split("/");
      const feeder = isFinal && /^CFP Semifinal Winner$/i.test(slot.name) && previousRound.length === 2
        ? previousRound[slotIndex]
        : references.get(pair.length === 2 ? teamReferences(pair[0], pair[1]) : normalizeBowl(target));
      if (!feeder || feeder.round_number >= official.round || usedFeeders.has(feeder.game_key)) {
        throw new Error(`The official feeder could not be verified for ${slot.name}.`);
      }
      usedFeeders.add(feeder.game_key);
      return { team: null, from: feeder.game_key };
    };
    const top = getSlot(official.slots[0], 0);
    const bottom = getSlot(official.slots[1], 1);
    const row: Game = { game_key: `cfp-${event.id}`, season_key: key, espn_event_id: event.id, title: event.title,
      kickoff_at: event.date, broadcast: event.broadcast, venue: event.venue, round_number: official.round, sort_order: index,
      top_team: top.team, bottom_team: bottom.team, top_from: top.from, bottom_from: bottom.from, is_championship: isFinal,
      status: "scheduled", winner_team_id: null, top_score: null, bottom_score: null, total_score: null, period: null, clock: null };
    result.push(row);
    if (official.bowl) references.set(normalizeBowl(official.bowl), row);
    if (top.team && bottom.team) references.set(teamReferences(official.slots[0].name, official.slots[1].name), row);
  }
  if (result.filter((game) => game.is_championship).length !== 1 || usedFeeders.size !== result.length - 1 || usedTeams.size !== result.length + 1) {
    throw new Error("The CFP feed does not form one complete single-elimination bracket.");
  }
  return result;
}

export const NCAA_FUTURE_DATES_URL = "https://www.ncaa.com/mens-final-four/future-info";

export type Season = {
  season_year: number;
  tournament_start: string;
  tournament_end: string;
};

export type SyncConfig = Season & {
  enabled: boolean;
  lifecycle_override: string | null;
  entry_deadline_override: string | null;
};

function utcDate(year: number, month: string, day: string): string {
  const monthNumber = month.toLowerCase() === "march" ? "03" : "04";
  const value = `${year}-${monthNumber}-${day.padStart(2, "0")}`;
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error(`Invalid NCAA calendar date: ${value}.`);
  }
  return value;
}

export function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekday(value: string): number {
  return new Date(`${value}T00:00:00Z`).getUTCDay();
}

function datePair(value: string, year: number): [string, string] {
  const parts = value.match(/^(March|April)\s+(\d{1,2})\s*(?:&|and|[-–])\s*(?:(March|April)\s+)?(\d{1,2})$/i);
  if (!parts) throw new Error(`Unrecognized NCAA calendar date range: ${value}.`);
  return [utcDate(year, parts[1], parts[2]), utcDate(year, parts[3] ?? parts[1], parts[4])];
}

function cells(html: string): string[][] {
  return Array.from(html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi), ([, row]) =>
    Array.from(row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/gi), ([, cell]) =>
      cell.replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;|&#160;|&#xA0;/gi, " ")
        .replace(/&amp;|&#38;/gi, "&")
        .replace(/&ndash;|&#8211;/gi, "–")
        .replace(/\s+/g, " ").trim()
    )
  );
}

function findSection(tables: string[][][], heading: string): string[][] {
  for (const rows of tables) {
    const start = rows.findIndex(([label]) => label?.toUpperCase() === heading);
    if (start < 0) continue;
    const end = rows.findIndex(([label], index) => index > start &&
      /^(final four sites|\d{4} preliminary round sites)$/i.test(label ?? ""));
    return rows.slice(start + 1, end < 0 ? undefined : end);
  }
  return [];
}

export function discoverSeason(html: string, year: number): Season | null {
  const tables = Array.from(html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi),
    ([, table]) => cells(table));
  const prelims = findSection(tables, `${year} PRELIMINARY ROUND SITES`);
  const finals = findSection(tables, "FINAL FOUR SITES");
  const finalRow = finals.find(([label]) => label === String(year));
  const openingDates = [...new Set(prelims.filter(([round]) =>
    /^(opening round|first four)$/i.test(round ?? "")
  ).map(([, dates]) => dates))];
  if (!finalRow || !openingDates.length) return null;
  if (openingDates.length !== 1) throw new Error(`Conflicting NCAA Opening Round dates for ${year}.`);

  const [opening, secondOpening] = datePair(openingDates[0], year);
  const [semifinals, championship] = datePair(finalRow[1], year);
  const selection = addDays(opening, -2);
  const firstRound = new Set(prelims.filter(([round]) => /^first\s*\/\s*second$/i.test(round ?? ""))
    .map(([, dates]) => {
      const [start, end] = datePair(dates, year);
      if (end !== addDays(start, 2)) throw new Error(`Inconsistent NCAA first/second round dates for ${year}.`);
      return start;
    }));

  // NCAA schedules selection two days before the Tuesday Opening Round.
  // Verify both Round of 64 game days and the Final Four to avoid importing
  // unrelated dates or silently guessing when the official format changes.
  if (weekday(opening) !== 2 || !selection.startsWith(`${year}-03-`) ||
    secondOpening !== addDays(opening, 1) || firstRound.size !== 2 ||
    !firstRound.has(addDays(opening, 2)) || !firstRound.has(addDays(opening, 3)) ||
    semifinals !== addDays(selection, 20) || championship !== addDays(semifinals, 2)) {
    throw new Error(`NCAA dates for ${year} do not match the expected men's tournament schedule.`);
  }

  return {
    season_year: year,
    tournament_start: selection,
    // Give ESPN one extra calendar day to mark the championship final.
    tournament_end: addDays(championship, 1),
  };
}

export function currentSeason(today: string): number {
  const [year, month] = today.split("-").map(Number);
  return year + (month >= 10 ? 1 : 0);
}

export function seasonAction(config: SyncConfig, season: Season, today: string) {
  if (config.lifecycle_override !== null || config.entry_deadline_override !== null) return "override_preserved";
  if (config.season_year > season.season_year) return "newer_season_preserved";
  if (today > season.tournament_end) return "past_season_preserved";
  if (config.season_year < season.season_year) {
    return today > config.tournament_end ? "rollover" : "active_season_preserved";
  }
  if (season.tournament_start === config.tournament_start && season.tournament_end === config.tournament_end) {
    return "unchanged";
  }
  if (!config.enabled) return "disabled_season_preserved";
  if (today >= config.tournament_start || today >= season.tournament_start) return "active_season_preserved";
  return "refresh";
}

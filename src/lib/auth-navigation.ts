import {
  BOWL_GAMES_PATH, BOWL_HISTORY_PATH, BOWL_PICKS_PATH, BOWL_SPREADSHEET_PATH, BOWL_START_PATH,
  MARCH_MADNESS_HISTORY_PATH, MARCH_MADNESS_PATH, MARCH_MADNESS_PICKS_PATH, MARCH_MADNESS_SPREADSHEET_PATH,
} from "./tournament-navigation";

export const RETURN_TO_SIGN_IN_SESSION_KEY = "zmm:return-to-sign-in";

const archiveRoutes = new Set([
  BOWL_HISTORY_PATH, BOWL_SPREADSHEET_PATH, MARCH_MADNESS_HISTORY_PATH, MARCH_MADNESS_SPREADSHEET_PATH,
]);
const tournamentRoutes = new Set([
  ...archiveRoutes, BOWL_GAMES_PATH, BOWL_PICKS_PATH, MARCH_MADNESS_PATH, MARCH_MADNESS_PICKS_PATH,
]);

export function safeTournamentReturnPath(candidate: string | null): string | null {
  if (!candidate || candidate.length > 160) return null;
  const [path, query] = candidate.split("?", 2);
  if (!tournamentRoutes.has(path)) return null;
  const params = new URLSearchParams(query);
  if (archiveRoutes.has(path)) {
    const season = params.get("season");
    if (season && /^\d{4}$/.test(season)) return `${path}?season=${season}`;
  }
  if (path === BOWL_GAMES_PATH && params.get("start") === "1") return BOWL_START_PATH;
  return path;
}

export function tournamentReturnHref(page: "/" | "/accept-invite", destination: string | null): string {
  const next = safeTournamentReturnPath(destination);
  return next ? `${page}?${new URLSearchParams({ next })}` : page;
}

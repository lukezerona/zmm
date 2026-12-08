export const MARCH_MADNESS_PATH = "/zmm";
export const MARCH_MADNESS_PICKS_PATH = "/march-madness-selection";
export const BOWL_GAMES_PATH = "/z-bowl";
export const BOWL_PICKS_PATH = "/bowl-game-selection";
export const BOWL_HISTORY_PATH = "/z-bowl/history";
export const BOWL_SPREADSHEET_PATH = "/z-bowl/spreadsheet";
export const BOWL_START_PATH = `${BOWL_GAMES_PATH}?start=1`;
export const BOWL_SIGN_IN_PATH = "/?game=bowl-games";
export const MARCH_MADNESS_HISTORY_PATH = "/zmm/history";
export const MARCH_MADNESS_SPREADSHEET_PATH = "/zmm/spreadsheet";
export const MARCH_MADNESS_COMMISSIONER_PATH = "/zmm/commissioner";
export const BOWL_GAMES_COMMISSIONER_PATH = "/z-bowl/commissioner";

export function getMarchMadnessHistoryPath(seasonYear: number | null = null) {
  return seasonYear === null
    ? MARCH_MADNESS_HISTORY_PATH
    : MARCH_MADNESS_HISTORY_PATH + "?season=" + seasonYear;
}

export function getMarchMadnessSpreadsheetPath(seasonYear: number | null = null) {
  return seasonYear === null
    ? MARCH_MADNESS_SPREADSHEET_PATH
    : MARCH_MADNESS_SPREADSHEET_PATH + "?season=" + seasonYear;
}

export type BowlSeasonRouteProps = { searchParams: Promise<{ season?: string | string[] }> };

export function parseBowlSeasonYear(season: string | string[] | undefined) {
  return typeof season === "string" && /^\d{4}$/.test(season) ? Number(season) : null;
}

export function getBowlHistoryPath(seasonYear: number | null = null) {
  return seasonYear === null ? BOWL_HISTORY_PATH : `${BOWL_HISTORY_PATH}?season=${seasonYear}`;
}

export function getBowlSpreadsheetPath(seasonYear: number | null = null) {
  return seasonYear === null ? BOWL_SPREADSHEET_PATH : `${BOWL_SPREADSHEET_PATH}?season=${seasonYear}`;
}

export type CommissionerGame = "march-madness" | "bowl-games";
export type CommissionerRouteProps = { searchParams: Promise<{ returnTo?: string | string[] }> };
type ReturnDestination = { href: string; label: string; game?: CommissionerGame };

const brackets: ReturnDestination = {
  href: MARCH_MADNESS_PATH,
  label: "Brackets",
};

const bowlBrackets: ReturnDestination = { href: BOWL_GAMES_PATH, label: "Brackets", game: "bowl-games" };
const zmmPicks: ReturnDestination = { href: MARCH_MADNESS_PICKS_PATH, label: "Create bracket" };

const commissionerDestinations = new Map<string, ReturnDestination>([
  [MARCH_MADNESS_PATH, brackets],
  [MARCH_MADNESS_SPREADSHEET_PATH, { href: MARCH_MADNESS_SPREADSHEET_PATH, label: "Spreadsheet" }],
  [MARCH_MADNESS_PICKS_PATH, zmmPicks],
  ["/bracket", zmmPicks],
  [MARCH_MADNESS_HISTORY_PATH, { href: MARCH_MADNESS_HISTORY_PATH, label: "History" }],
  [BOWL_GAMES_PATH, bowlBrackets],
  [BOWL_PICKS_PATH, { href: BOWL_PICKS_PATH, label: "Create bracket", game: "bowl-games" }],
  [BOWL_HISTORY_PATH, { href: BOWL_HISTORY_PATH, label: "History", game: "bowl-games" }],
  [BOWL_SPREADSHEET_PATH, { href: BOWL_SPREADSHEET_PATH, label: "Spreadsheet", game: "bowl-games" }],
]);

export function resolveCommissionerReturnDestination(
  returnTo: string | string[] | null | undefined,
  game?: CommissionerGame,
): ReturnDestination {
  const fallback = game === "bowl-games" ? bowlBrackets : brackets;
  if (typeof returnTo !== "string") return fallback;

  const [pathname, search] = returnTo.split("?", 2);
  const destination = commissionerDestinations.get(pathname);
  if (!destination || (game && (destination.game ?? "march-madness") !== game)) return fallback;

  if (pathname === MARCH_MADNESS_HISTORY_PATH || pathname === MARCH_MADNESS_SPREADSHEET_PATH ||
      pathname === BOWL_HISTORY_PATH || pathname === BOWL_SPREADSHEET_PATH) {
    const season = new URLSearchParams(search).get("season");
    if (season && /^\d{4}$/.test(season)) {
      return { ...destination, href: destination.href + "?season=" + season };
    }
  }

  return destination;
}

export function getCommissionerHref(returnTo?: string | null) {
  const destination = resolveCommissionerReturnDestination(returnTo);
  const path = destination.game === "bowl-games" ? BOWL_GAMES_COMMISSIONER_PATH : MARCH_MADNESS_COMMISSIONER_PATH;
  return returnTo ? `${path}?${new URLSearchParams({ returnTo: destination.href })}` : path;
}

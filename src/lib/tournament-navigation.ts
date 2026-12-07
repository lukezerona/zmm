export const MARCH_MADNESS_PATH = "/zmm";
export const MARCH_MADNESS_HISTORY_PATH = "/zmm/history";
export const MARCH_MADNESS_SPREADSHEET_PATH = "/zmm/spreadsheet";
export const MARCH_MADNESS_COMMISSIONER_PATH = "/zmm/commissioner";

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

export type CommissionerRouteProps = { searchParams: Promise<{ returnTo?: string | string[] }> };
type ReturnDestination = { href: string; label: string };

const brackets: ReturnDestination = {
  href: MARCH_MADNESS_PATH,
  label: "Brackets",
};

const commissionerDestinations = new Map<string, ReturnDestination>([
  [MARCH_MADNESS_PATH, brackets],
  [MARCH_MADNESS_SPREADSHEET_PATH, { href: MARCH_MADNESS_SPREADSHEET_PATH, label: "Spreadsheet" }],
  ["/bracket", { href: "/bracket", label: "Create bracket" }],
  [MARCH_MADNESS_HISTORY_PATH, { href: MARCH_MADNESS_HISTORY_PATH, label: "History" }],
]);

export function resolveCommissionerReturnDestination(
  returnTo: string | string[] | null | undefined,
): ReturnDestination {
  if (typeof returnTo !== "string") return brackets;

  const [pathname, search] = returnTo.split("?", 2);
  const destination = commissionerDestinations.get(pathname);
  if (!destination) return brackets;

  if (pathname === MARCH_MADNESS_HISTORY_PATH || pathname === MARCH_MADNESS_SPREADSHEET_PATH) {
    const season = new URLSearchParams(search).get("season");
    if (season && /^\d{4}$/.test(season)) {
      return { ...destination, href: destination.href + "?season=" + season };
    }
  }

  return destination;
}

export function getCommissionerHref(returnTo?: string | null) {
  const destination = resolveCommissionerReturnDestination(returnTo);
  const path = MARCH_MADNESS_COMMISSIONER_PATH;
  return returnTo ? `${path}?${new URLSearchParams({ returnTo: destination.href })}` : path;
}

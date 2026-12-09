import { BOWL_GAMES_PATH, BOWL_SPREADSHEET_PATH, BOWL_START_PATH, MARCH_MADNESS_PATH, MARCH_MADNESS_SPREADSHEET_PATH } from "./tournament-navigation";

export type TournamentStartingScreen = "brackets" | "spreadsheet";
export type TournamentSport = "march-madness" | "bowl-games";

const lastVisitedSportKey = "zerona-games:last-visited-sport";

export function getLastVisitedTournamentSport(): TournamentSport | null {
  try {
    const sport = window.localStorage.getItem(lastVisitedSportKey);
    return sport === "march-madness" || sport === "bowl-games" ? sport : null;
  } catch {
    return null;
  }
}

export function rememberTournamentSport(sport: TournamentSport) {
  try {
    window.localStorage.setItem(lastVisitedSportKey, sport);
  } catch {
    // The homepage can still use the current season when browser storage is disabled.
  }
}

const startingScreenKeys: Record<TournamentSport, string> = {
  "march-madness": "zmm:starting-screen",
  "bowl-games": "zbowl:starting-screen",
};

export function getTournamentStartingScreen(sport: TournamentSport = "march-madness"): TournamentStartingScreen {
  if (typeof window === "undefined") return "brackets";

  try {
    return window.localStorage.getItem(startingScreenKeys[sport]) === "spreadsheet" ? "spreadsheet" : "brackets";
  } catch {
    return "brackets";
  }
}

export function setTournamentStartingScreen(
  screen: TournamentStartingScreen,
  sport: TournamentSport = "march-madness",
) {
  if (typeof window === "undefined") return;
  const key = startingScreenKeys[sport];
  try {
    window.localStorage.setItem(key, screen);
  } catch {
    return;
  }
  window.dispatchEvent(new Event(`${key}-change`));
}

export function subscribeToTournamentStartingScreen(
  onChange: () => void,
  sport: TournamentSport = "march-madness",
) {
  if (typeof window === "undefined") return () => undefined;

  const key = startingScreenKeys[sport];
  const changeEvent = `${key}-change`;
  const handleStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) onChange();
  };

  window.addEventListener("storage", handleStorage);
  window.addEventListener(changeEvent, onChange);

  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(changeEvent, onChange);
  };
}

export function getTournamentStartingPath(sport: TournamentSport = "march-madness", spreadsheetAvailable = true) {
  const preferSpreadsheet = spreadsheetAvailable && getTournamentStartingScreen(sport) === "spreadsheet";
  if (sport === "bowl-games") return preferSpreadsheet ? BOWL_SPREADSHEET_PATH : BOWL_GAMES_PATH;
  return preferSpreadsheet
    ? MARCH_MADNESS_SPREADSHEET_PATH
    : MARCH_MADNESS_PATH;
}

// Only the Bowl Games entry point resolves a preference. Regular Brackets links
// go straight to Central so users can still navigate there explicitly.
export function getBowlStartingEntryPath() {
  return getTournamentStartingScreen("bowl-games") === "spreadsheet" ? BOWL_START_PATH : BOWL_GAMES_PATH;
}

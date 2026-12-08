import { parseBowlSeasonYear, type BowlSeasonRouteProps } from "@/lib/tournament-navigation";
import { BowlGamesOverview } from "../../bowl-games/bowl-games-overview";

export default async function BowlGamesSpreadsheetPage({ searchParams }: BowlSeasonRouteProps) {
  const year = parseBowlSeasonYear((await searchParams).season);
  return <BowlGamesOverview key={year ?? "current"} view="spreadsheet" requestedSeasonYear={year} />;
}

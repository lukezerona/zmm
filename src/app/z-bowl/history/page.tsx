import { BowlGamesOverview } from "../../bowl-games/bowl-games-overview";
import { parseBowlSeasonYear, type BowlSeasonRouteProps } from "@/lib/tournament-navigation";

export default async function BowlGamesHistoryPage({ searchParams }: BowlSeasonRouteProps) {
  const year = parseBowlSeasonYear((await searchParams).season);
  return <BowlGamesOverview key={year ?? "latest"} view="history" requestedSeasonYear={year} />;
}

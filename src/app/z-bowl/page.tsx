import { BowlGamesOverview } from "../bowl-games/bowl-games-overview";

export default async function BowlGamesCentralPage({ searchParams }: {
  searchParams: Promise<{ start?: string | string[] }>;
}) {
  return <BowlGamesOverview view="central" useStartingScreen={(await searchParams).start === "1"} />;
}

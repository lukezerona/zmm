import { CommissionerPanel } from "@/app/commissioner/commissioner-panel";
import type { CommissionerRouteProps } from "@/lib/tournament-navigation";

export default async function BowlGamesCommissionerPage({ searchParams }: CommissionerRouteProps) {
  const { returnTo } = await searchParams;
  return <CommissionerPanel game="bowl-games" returnTo={returnTo} />;
}

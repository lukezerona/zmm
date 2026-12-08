import { CommissionerPanel } from "@/app/commissioner/commissioner-panel";
import type { CommissionerRouteProps } from "@/lib/tournament-navigation";

export default async function MarchMadnessCommissionerPage({ searchParams }: CommissionerRouteProps) {
  const { returnTo } = await searchParams;
  return <CommissionerPanel game="march-madness" returnTo={returnTo} />;
}

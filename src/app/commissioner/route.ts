import { redirect } from "next/navigation";
import { getCommissionerHref } from "@/lib/tournament-navigation";

// Old bookmarks and commissioner emails should keep working.
export function GET(request: Request) {
  const returnTo = new URL(request.url).searchParams.get("returnTo");
  redirect(getCommissionerHref(returnTo));
}

"use client";

import { LayoutDashboard, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { GameHeaderBrand } from "@/components/game-branding";
import { BOWL_GAMES_PATH, BOWL_HISTORY_PATH, BOWL_PICKS_PATH, getBowlHistoryPath, getBowlSpreadsheetPath, getCommissionerHref } from "@/lib/tournament-navigation";
import { AccountMenu, type AccountSignOutScope } from "../zmm/account-menu";
import { TournamentViewSwitcher } from "../zmm/view-switcher";
import editorStyles from "../bracket/bracket.module.css";
import zmm from "../zmm/march-madness.module.css";

export function BowlGamesHeader({ username, view, isCommissioner, allowLeaving, onOpenHistory, onSignOut, archiveYear = null, spreadsheetAvailable = false, historyHref = null }: {
  username: string;
  view: "picks" | "central" | "history" | "spreadsheet";
  isCommissioner?: boolean;
  allowLeaving?: () => boolean;
  onOpenHistory?: () => void;
  onSignOut: (scope: AccountSignOutScope) => Promise<void>;
  archiveYear?: number | null;
  spreadsheetAvailable?: boolean;
  historyHref?: string | null;
}) {
  const bracketsHref = view === "history" || archiveYear !== null ? getBowlHistoryPath(archiveYear) : BOWL_GAMES_PATH;
  const spreadsheetHref = getBowlSpreadsheetPath(archiveYear);
  const returnTo = view === "picks" ? BOWL_PICKS_PATH : view === "spreadsheet" ? spreadsheetHref : bracketsHref;

  function guard(event: { preventDefault: () => void }) {
    if (allowLeaving?.() === false) event.preventDefault();
  }

  const accountMenu = username && <AccountMenu profile={{ username }} onSignOut={onSignOut}
    isCommissioner={isCommissioner} commissionerReturnTo={returnTo}
    commissionerShortcutVisible={view !== "picks"}
    canNavigateToCommissioner={allowLeaving}
    historyShortcutVisible={view === "picks" || view === "central" || (view === "spreadsheet" && archiveYear === null)}
    historyHref={view === "picks" ? BOWL_HISTORY_PATH : historyHref}
    onOpenHistory={onOpenHistory} startingScreenSport="bowl-games" />;

  if (view !== "picks") {
    return (
      <header className={view === "spreadsheet" && archiveYear === null ? zmm.header : `${zmm.header} ${zmm.compactBowlResultsHeader}`}>
        <GameHeaderBrand activeGame="bowl-games" className={zmm.headerBrand} />
        <TournamentViewSwitcher game="bowl-games" activeView={view === "spreadsheet" ? "spreadsheet" : "brackets"}
          bracketsHref={bracketsHref} spreadsheetHref={spreadsheetHref} spreadsheetAvailable={spreadsheetAvailable} />
        <div className={zmm.headerUserActions}>
          {isCommissioner && <Link className={zmm.headerCommissionerButton} href={getCommissionerHref(returnTo)}>
            <ShieldCheck size={16} aria-hidden="true" /> Commissioner
          </Link>}
          {accountMenu}
        </div>
      </header>
    );
  }

  return (
    <header className={editorStyles.header}>
      <GameHeaderBrand activeGame="bowl-games" className={editorStyles.headerBrand} canNavigateHome={allowLeaving} />
      <nav className={editorStyles.headerActions} aria-label="Z-Bowl navigation">
        <Link className={editorStyles.tournamentCentralButton} href={BOWL_GAMES_PATH} onNavigate={guard}>
          <LayoutDashboard size={17} aria-hidden="true" /><span>Tournament Central</span>
        </Link>
      </nav>
      <div className={editorStyles.headerAccount}>{accountMenu}</div>
    </header>
  );
}

"use client";

import { History, LayoutDashboard, Pencil, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { GameHeaderBrand } from "@/components/game-branding";
import { BOWL_GAMES_PATH, BOWL_HISTORY_PATH, BOWL_PICKS_PATH, getBowlHistoryPath, getBowlSpreadsheetPath, getCommissionerHref } from "@/lib/tournament-navigation";
import { AccountMenu, type AccountSignOutScope } from "../zmm/account-menu";
import { TournamentViewSwitcher } from "../zmm/view-switcher";
import zmm from "../zmm/march-madness.module.css";
import styles from "./bowl-games.module.css";

export function BowlGamesHeader({ username, view, picksOpen, isCommissioner, allowLeaving, onSignOut, archiveYear = null, spreadsheetAvailable = false, historyHref = null }: {
  username: string;
  view: "picks" | "central" | "history" | "spreadsheet";
  picksOpen?: boolean;
  isCommissioner?: boolean;
  allowLeaving?: () => boolean;
  onSignOut: (scope: AccountSignOutScope) => Promise<void>;
  archiveYear?: number | null;
  spreadsheetAvailable?: boolean;
  historyHref?: string | null;
}) {
  const canMakePicks = view === "central" && picksOpen;
  const bracketsHref = view === "history" || archiveYear !== null ? getBowlHistoryPath(archiveYear) : BOWL_GAMES_PATH;
  const spreadsheetHref = getBowlSpreadsheetPath(archiveYear);
  const returnTo = view === "picks" ? BOWL_PICKS_PATH : view === "spreadsheet" ? spreadsheetHref : bracketsHref;

  function guard(event: { preventDefault: () => void }) {
    if (allowLeaving?.() === false) event.preventDefault();
  }

  const accountMenu = username && <AccountMenu profile={{ username }} onSignOut={onSignOut}
    isCommissioner={isCommissioner} commissionerReturnTo={returnTo} commissionerShortcutVisible
    canNavigateToCommissioner={allowLeaving}
    historyShortcutVisible={view === "central" || (view === "spreadsheet" && archiveYear === null)}
    historyHref={historyHref} startingScreenSport="bowl-games" />;

  if (view !== "picks") {
    return (
      <header className={zmm.header}>
        <GameHeaderBrand activeGame="bowl-games" className={zmm.headerBrand} />
        <TournamentViewSwitcher game="bowl-games" activeView={view === "spreadsheet" ? "spreadsheet" : "brackets"}
          bracketsHref={bracketsHref} spreadsheetHref={spreadsheetHref} spreadsheetAvailable={spreadsheetAvailable} />
        <div className={zmm.headerUserActions}>
          {isCommissioner && <Link className={zmm.headerCommissionerButton} href={getCommissionerHref(returnTo)}>
            <ShieldCheck size={16} aria-hidden="true" /> Commissioner
          </Link>}
          {canMakePicks && <Link className={`${zmm.headerCommissionerButton} ${styles.headerMakePicks}`} href={BOWL_PICKS_PATH} aria-label="Make picks" title="Make picks">
            <Pencil size={16} aria-hidden="true" /> <span>Make picks</span>
          </Link>}
          {accountMenu}
        </div>
      </header>
    );
  }

  return (
    <header className={styles.header}>
      <GameHeaderBrand activeGame="bowl-games" canNavigateHome={allowLeaving} />
      <nav className={styles.headerNav} aria-label="Z-Bowl navigation">
            <Link href={BOWL_HISTORY_PATH} onNavigate={guard} aria-label="History" title="History">
              <History size={16} aria-hidden="true" /><span>History</span>
            </Link>
          {isCommissioner && (
            <Link className={`${styles.commissionerShortcut} ${zmm.headerCommissionerButton}`}
              href={getCommissionerHref(returnTo)} onNavigate={guard}>
              <ShieldCheck size={16} aria-hidden="true" /><span>Commissioner</span>
            </Link>
          )}
            <Link href={BOWL_GAMES_PATH} onNavigate={guard} aria-label="Tournament Central" title="Tournament Central">
              <LayoutDashboard size={16} aria-hidden="true" /><span>Tournament Central</span>
            </Link>
      </nav>
      {accountMenu}
    </header>
  );
}

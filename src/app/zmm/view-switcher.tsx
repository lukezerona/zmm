"use client";

import Link, { useLinkStatus } from "next/link";
import { createPortal } from "react-dom";
import { GameLoadingScreen } from "@/components/game-loading-screen";
import { MARCH_MADNESS_PATH, MARCH_MADNESS_SPREADSHEET_PATH } from "@/lib/tournament-navigation";
import styles from "./march-madness.module.css";

type Game = React.ComponentProps<typeof GameLoadingScreen>["game"];

function PendingViewScreen({ game }: { game: Game }) {
  const { pending } = useLinkStatus();

  return pending ? createPortal(<GameLoadingScreen game={game} overlay />, document.body) : null;
}

export function TournamentViewSwitcher({
  activeView,
  game = "march-madness",
  spreadsheetAvailable = true,
  bracketsHref = MARCH_MADNESS_PATH,
  spreadsheetHref = MARCH_MADNESS_SPREADSHEET_PATH,
}: {
  activeView: "brackets" | "spreadsheet" | null;
  game?: Game;
  spreadsheetAvailable?: boolean;
  bracketsHref?: string;
  spreadsheetHref?: string;
}) {
  return (
    <nav className={styles.viewSwitcher} aria-label="Tournament views">
      <Link
        className={activeView === "brackets" ? styles.activeView : undefined}
        href={bracketsHref}
        aria-current={activeView === "brackets" ? "page" : undefined}
      >
        <span className={styles.desktopViewLabel}>Brackets</span>
        <span className={styles.mobileViewLabel}>Brackets</span>
        {activeView !== "brackets" && <PendingViewScreen game={game} />}
      </Link>
      {spreadsheetAvailable ? (
        <Link
          className={
            activeView === "spreadsheet" ? styles.activeView : undefined
          }
          href={spreadsheetHref}
          aria-current={activeView === "spreadsheet" ? "page" : undefined}
        >
          <span className={styles.desktopViewLabel}>Spreadsheet</span>
          <span className={styles.mobileViewLabel}>Spreadsheet</span>
          {activeView !== "spreadsheet" && <PendingViewScreen game={game} />}
        </Link>
      ) : (
        <span
          className={styles.disabledView}
          aria-disabled="true"
          title="The spreadsheet opens after entries lock."
        >
          <span className={styles.desktopViewLabel}>Spreadsheet</span>
          <span className={styles.mobileViewLabel}>Spreadsheet</span>
        </span>
      )}
    </nav>
  );
}

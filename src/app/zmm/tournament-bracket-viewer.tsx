"use client";

import { useMemo, useState } from "react";
import { Printer } from "lucide-react";
import { deriveBracket } from "../bracket/bracket-utils";
import { TournamentModel } from "../bracket/bracket-types";
import {
  PrintBracketDialog,
  PrintBracketMode,
} from "../bracket/print-bracket-dialog";
import { PrintableBracket } from "../bracket/printable-bracket";
import {
  LeaderboardEntry,
  PoolBracket,
  TournamentGame,
} from "./tournament-types";
import {
  BracketView,
  TournamentBracketCanvas,
} from "./tournament-bracket-canvas";
import { MobileTournamentBracket } from "./mobile-tournament-bracket";
import { buildActualResults, getConfirmedTournamentGameIds } from "./tournament-utils";
import { useMobileTournamentViewport } from "./use-mobile-tournament-viewport";
import styles from "./march-madness.module.css";

const MASTER_VALUE = "master";

export function TournamentBracketViewer({
  model,
  games,
  brackets,
  currentUserId,
  leaderboardRows,
  masterOnly = false,
  selectedBracketId,
  onSelectBracket,
}: {
  model: TournamentModel;
  games: TournamentGame[];
  brackets: PoolBracket[];
  currentUserId: string;
  leaderboardRows: LeaderboardEntry[];
  masterOnly?: boolean;
  selectedBracketId: string | null;
  onSelectBracket: (id: string | null) => void;
}) {
  const isMobileTournamentViewport = useMobileTournamentViewport();
  const orderedBrackets = useMemo(() => {
    const rankByBracket = new Map(
      leaderboardRows.map((entry, index) => [entry.bracketId, index]),
    );

    return [...brackets].sort((a, b) => {
      const rankDifference =
        (rankByBracket.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
        (rankByBracket.get(b.id) ?? Number.MAX_SAFE_INTEGER);

      if (rankDifference !== 0) return rankDifference;

      return a.display_name.localeCompare(b.display_name);
    });
  }, [brackets, leaderboardRows]);
  const selectedValue = selectedBracketId ?? MASTER_VALUE;
  const [showPrintOptions, setShowPrintOptions] = useState(false);
  const [printMode, setPrintMode] = useState<PrintBracketMode>("blank");
  const selectedBracket = orderedBrackets.find(
    (bracket) => bracket.id === selectedValue,
  );
  const playerBracket = selectedBracket
    ? deriveBracket(model, selectedBracket.picks)
    : null;
  const actualOutcome = useMemo(
    () => buildActualResults(model, games),
    [games, model],
  );
  const { actualPicks } = actualOutcome;
  const confirmedGameIds = useMemo(
    () => getConfirmedTournamentGameIds(model, games, actualOutcome),
    [model, games, actualOutcome],
  );
  const masterPrintableBracket = useMemo(
    () => deriveBracket(model, actualPicks),
    [actualPicks, model],
  );
  const selectedBracketName =
    selectedValue === MASTER_VALUE
      ? "Master tournament results"
      : selectedBracket?.display_name ?? "Unknown player";
  const printableBracket =
    selectedValue === MASTER_VALUE
      ? masterPrintableBracket
      : playerBracket;
  const incorrectPickMatchups = useMemo(() => {
    if (!selectedBracket) return new Set<string>();

    return new Set(
      Object.entries(actualPicks)
        .filter(
          ([matchupId, actualWinnerId]) =>
            selectedBracket.picks[matchupId] !== undefined &&
            selectedBracket.picks[matchupId] !== actualWinnerId,
        )
        .map(([matchupId]) => matchupId),
    );
  }, [actualPicks, selectedBracket]);
  const displayedView: BracketView | null =
    selectedValue === MASTER_VALUE
      ? { type: "master", games, confirmedGameIds, fieldOnly: masterOnly }
      : selectedBracket && playerBracket
        ? {
            type: "player",
            bracket: playerBracket,
            picks: selectedBracket.picks,
            actualPicks,
            tiebreaker: selectedBracket.tiebreaker_total,
          }
        : null;

  function printBracket(mode: PrintBracketMode) {
    setPrintMode(mode);
    setShowPrintOptions(false);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => window.print());
    });
  }

  return (
    <div className={styles.bracketViewer}>
      <div className={styles.bracketViewerToolbar}>
        <div>
          <strong className={styles.bracketResultsTitle}>
            Tournament Results
          </strong>
        </div>
        <div className={styles.bracketViewerControls}>
          <label>
            <span>Choose a bracket</span>
            <select
              value={selectedValue}
              data-owned-bracket={selectedBracket?.user_id === currentUserId || undefined}
              onChange={(event) => {
                const value = event.target.value;
                onSelectBracket(value === MASTER_VALUE ? null : value);
              }}
              disabled={masterOnly}
              title={
                masterOnly
                  ? "Family brackets become available after entries lock."
                  : undefined
              }
            >
              <option value={MASTER_VALUE}>Master bracket</option>
              {!masterOnly && (
                <optgroup label="Family brackets">
                  {orderedBrackets.map((savedBracket) => {
                    const isOwned = savedBracket.user_id === currentUserId;
                    return (
                      <option
                        value={savedBracket.id}
                        key={savedBracket.id}
                        data-owned-bracket={isOwned || undefined}
                        aria-label={isOwned ? `${savedBracket.display_name}, your bracket` : undefined}
                      >
                        {savedBracket.display_name}
                      </option>
                    );
                  })}
                </optgroup>
              )}
            </select>
          </label>
          <button
            type="button"
            className={styles.printBracketButton}
            onClick={() => setShowPrintOptions(true)}
            aria-label="Print bracket"
            title="Print bracket"
          >
            <Printer size={17} aria-hidden="true" />
          </button>
        </div>
      </div>

      <PrintableBracket
        model={model}
        bracket={printableBracket}
        variant={printMode}
        displayName={selectedBracketName}
        tiebreaker={selectedBracket?.tiebreaker_total}
        incorrectPickMatchups={incorrectPickMatchups}
      />

      <PrintBracketDialog
        open={showPrintOptions}
        onClose={() => setShowPrintOptions(false)}
        onSelect={printBracket}
      />

      {displayedView ? (
        isMobileTournamentViewport ? (
          <MobileTournamentBracket model={model} view={displayedView} />
        ) : (
          <TournamentBracketCanvas model={model} view={displayedView} />
        )
      ) : (
        <p className={styles.emptyState}>This bracket is not available.</p>
      )}
    </div>
  );
}

"use client";

import { CircleX, Trophy } from "lucide-react";
import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { LeaderboardRank } from "./leaderboard-rank";
import type { LeaderboardEntry } from "./tournament-types";
import styles from "./printable-leaderboard.module.css";

const MONEY_FORMATTER = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

function subscribeToClient() {
  return () => {};
}

type PrintRow = Pick<LeaderboardEntry, "bracketId" | "displayName" | "points" | "champion" |
  "championWon" | "championEliminated" | "tiebreaker" | "correctPicks" | "completedGames" | "prize"> & {
  username?: string;
  rank: number | null;
  possiblePointsRemaining: number | null;
  correctPercentage: number | null;
};

export function printLeaderboardSheet() {
  const printClass = "zmm-printing-leaderboard";
  const cleanup = () => {
    window.clearTimeout(cleanupTimer);
    document.body.classList.remove(printClass);
    window.removeEventListener("afterprint", cleanup);
  };
  document.body.classList.add(printClass);
  window.addEventListener("afterprint", cleanup, { once: true });
  const cleanupTimer = window.setTimeout(cleanup, 60_000);
  window.requestAnimationFrame(() => window.print());
}

export function PrintableLeaderboard({
  rows,
  seasonYear,
  hidePrivatePicks,
  paymentStatusByBracket,
  printDevice,
  brandAbbreviation = "ZMM",
  brandName = "Zerona March Madness",
  seasonLabel,
  showParticipantCount = true,
}: {
  rows: PrintRow[];
  seasonYear: number;
  hidePrivatePicks: boolean;
  paymentStatusByBracket?: ReadonlyMap<string, boolean>;
  printDevice: "desktop" | "phone";
  brandAbbreviation?: string;
  brandName?: string;
  seasonLabel?: string;
  showParticipantCount?: boolean;
}) {
  const canUseDocument = useSyncExternalStore(
    subscribeToClient,
    () => true,
    () => false,
  );

  if (!canUseDocument) return null;

  const printedAt = new Intl.DateTimeFormat(undefined, {
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date());
  const hasPaymentDue =
    paymentStatusByBracket !== undefined &&
    rows.some(
      (entry) => paymentStatusByBracket.get(entry.bracketId) !== true,
    );
  const printDensity =
    rows.length <= 30 ? "roomy" : rows.length <= 42 ? "standard" : "compact";

  return createPortal(
    <div
      id="zmm-leaderboard-print-root"
      data-print-device={printDevice}
      data-print-density={printDensity}
    >
      <article className={styles.sheet}>
        <header className={styles.header}>
          <div className={styles.brand}>
            <strong>{brandAbbreviation}</strong>
            <span>{brandName}</span>
          </div>
          <div className={styles.title}>
            <h1>{seasonLabel ?? seasonYear} Leaderboard</h1>
            {showParticipantCount && <span>{rows.length} participants</span>}
          </div>
          <div className={styles.printedAt}>
            <span>Printed</span>
            <strong>{printedAt}</strong>
          </div>
        </header>

        <table className={styles.table}>
          <colgroup>
            <col className={styles.placeColumn} />
            <col className={styles.nameColumn} />
            <col className={styles.pointsColumn} />
            <col className={styles.possibleColumn} />
            <col className={styles.championColumn} />
            <col className={styles.tiebreakerColumn} />
            <col className={styles.correctColumn} />
            <col className={styles.moneyColumn} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Place</th>
              <th scope="col">Participant</th>
              <th scope="col">Points</th>
              <th scope="col">Max points</th>
              <th scope="col">Champion</th>
              <th scope="col">Tiebreaker</th>
              <th scope="col">Correct picks</th>
              <th scope="col">Money</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((entry) => {
              const paymentDue =
                paymentStatusByBracket !== undefined &&
                paymentStatusByBracket.get(entry.bracketId) !== true;

              return (
                <tr key={entry.bracketId}>
                  <td className={styles.place}><LeaderboardRank rank={entry.rank} printed /></td>
                  <td className={styles.participant}>
                    <strong>
                      {entry.displayName}
                      {paymentDue ? "*" : ""}
                    </strong>
                    {entry.username && <span>@{entry.username}</span>}
                  </td>
                  <td className={styles.points}>{entry.points}</td>
                  <td>{entry.possiblePointsRemaining === null ? "—" : entry.points + entry.possiblePointsRemaining}</td>
                  <td>
                    {hidePrivatePicks ? (
                      <span className={styles.hidden}>Hidden</span>
                    ) : entry.championWon ? (
                      <strong className={styles.winningChampion}>
                        <Trophy role="img" aria-label="Won the championship" />
                        {entry.champion}
                      </strong>
                    ) : entry.championEliminated ? (
                      <span className={styles.eliminatedChampion}>
                        <CircleX role="img" aria-label="Champion pick eliminated" />
                        {entry.champion}
                      </span>
                    ) : (
                      entry.champion
                    )}
                  </td>
                  <td>
                    {hidePrivatePicks
                      ? "Hidden"
                      : (entry.tiebreaker ?? "—")}
                  </td>
                  <td>
                    <strong>{entry.correctPercentage === null ? "—" : `${entry.correctPercentage.toFixed(1)}%`}</strong>
                    {entry.correctPercentage !== null && <span className={styles.correctCount}>
                      {entry.correctPicks}/{entry.completedGames}
                    </span>}
                  </td>
                  <td className={styles.money}>
                    {entry.prize > 0
                      ? MONEY_FORMATTER.format(entry.prize)
                      : ""}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <footer className={styles.footer}>
          <span>
            $10 buy-in · First place 60% · Second place 30% · Third place
            10%
          </span>
          {hasPaymentDue && <span>* Payment due</span>}
          <span>zeronagames.vercel.app</span>
        </footer>
      </article>
    </div>,
    document.body,
  );
}

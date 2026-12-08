"use client";

import { ChevronRight, Radio, RefreshCw, Trophy } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { TournamentModel } from "../bracket/bracket-types";
import type { MarchMadnessGameDay } from "./game-day";
import { OverflowName } from "./overflow-name";
import {
  buildMasterTeamOrder,
  MasterGameCard,
} from "./tournament-bracket-canvas";
import { LeaderboardEntry, TournamentGame } from "./tournament-types";
import styles from "./march-madness.module.css";

type LiveUpdateStatus =
  | "connecting"
  | "connected"
  | "updating"
  | "reconnecting"
  | "offline";

function StandingPreviewRow({
  entry,
  currentUserId,
  paymentStatusByBracket,
}: {
  entry: LeaderboardEntry;
  currentUserId: string;
  paymentStatusByBracket: ReadonlyMap<string, boolean>;
}) {
  const isCurrentUser = entry.ownerUserId === currentUserId;
  const paymentDue =
    paymentStatusByBracket.get(entry.bracketId) !== true;

  return (
    <article
      className={`${styles.mobileStandingPreviewRow} ${
        isCurrentUser ? styles.mobileStandingPreviewCurrent : ""
      }`}
    >
      <span className={styles.mobileStandingRank}>{entry.rank}</span>
      <div className={styles.mobileStandingIdentity}>
        <strong className={paymentDue ? styles.paymentDueName : ""}>
          <OverflowName text={entry.displayName} />
        </strong>
        <span>
          <OverflowName
            text={`@${entry.username}${isCurrentUser ? " · You" : ""}`}
          />
        </span>
      </div>
      <div className={styles.mobileStandingPoints}>
        <strong>{entry.points}</strong>
        <span>
          Max points {entry.points + entry.possiblePointsRemaining}
        </span>
      </div>
    </article>
  );
}

function GameSection({
  title,
  games,
  teamOrder,
  confirmedGameIds,
}: {
  title: string;
  games: TournamentGame[];
  teamOrder: Map<string, number>;
  confirmedGameIds: ReadonlySet<string>;
}) {
  if (games.length === 0) return null;

  return (
    <section className={styles.mobileGameSection}>
      <div className={styles.mobileGameSectionHeading}>
        <h3>{title}</h3>
        <span>
          {games.length} {games.length === 1 ? "game" : "games"}
        </span>
      </div>
      <div className={styles.mobileGameList}>
        {games.map((game) => (
          <MasterGameCard
            key={game.espn_event_id}
            matchupId={game.espn_event_id}
            roundNumber={game.round_number ?? 1}
            game={game}
            confirmedGameIds={confirmedGameIds}
            teamOrder={teamOrder}
            hideTbdTeamNames
            unscheduledText="TBD"
          />
        ))}
      </div>
    </section>
  );
}

export function MobileTournamentOverview({
  model,
  entryCutoff,
  gameDay,
  confirmedGameIds,
  leaderboardRows,
  currentUserId,
  paymentStatusByBracket,
  lastUpdated,
  liveStatusLabel,
  liveUpdateStatus,
  refreshing,
  onRefresh,
  onViewLeaderboard,
}: {
  model: TournamentModel;
  entryCutoff?: ReactNode;
  gameDay: MarchMadnessGameDay;
  confirmedGameIds: ReadonlySet<string>;
  leaderboardRows: LeaderboardEntry[];
  currentUserId: string;
  paymentStatusByBracket: ReadonlyMap<string, boolean>;
  lastUpdated: Date | null;
  liveStatusLabel: string;
  liveUpdateStatus: LiveUpdateStatus;
  refreshing: boolean;
  onRefresh: () => void;
  onViewLeaderboard: () => void;
}) {
  const teamOrder = useMemo(() => buildMasterTeamOrder(model), [model]);
  const topRows = leaderboardRows.slice(0, 3);
  const pinnedUserRow = leaderboardRows.find(
    (entry) =>
      entry.ownerUserId === currentUserId &&
      !topRows.some((topEntry) => topEntry.bracketId === entry.bracketId),
  );
  const statusClass =
    liveUpdateStatus === "connected"
      ? styles.liveConnected
      : liveUpdateStatus === "updating"
        ? styles.liveUpdating
        : styles.liveReconnecting;
  const hasGames = gameDay.games.length > 0;

  return (
    <div className={styles.mobileTournamentOverview}>
      <section className={styles.mobileGameDay}>
        <div className={styles.mobileOverviewHeading}>
          <div>
            <span>GAME DAY</span>
            <div className={styles.gameDayDateLine}>
              <h1>{gameDay.label}</h1>
              {entryCutoff}
            </div>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label="Refresh tournament data"
          >
            <RefreshCw
              className={refreshing ? styles.spinner : ""}
              size={18}
              aria-hidden="true"
            />
          </button>
        </div>

        <div className={styles.mobileLiveUpdateRow}>
          <span
            className={`${styles.liveStatus} ${statusClass}`}
            role="status"
            aria-live="polite"
          >
            <i aria-hidden="true" />
            {liveStatusLabel}
          </span>
          {lastUpdated && (
            <span>
              Updated{" "}
              {lastUpdated.toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              })}
            </span>
          )}
        </div>

        {!hasGames && (
          <div className={styles.mobileNoGames}>
            <Radio size={22} aria-hidden="true" />
            <div>
              <strong>No games today.</strong>
              {gameDay.nextGameDayLabel && <p>Next game day: {gameDay.nextGameDayLabel}</p>}
            </div>
          </div>
        )}

        <GameSection
          title="Live now"
          games={gameDay.live}
          teamOrder={teamOrder}
          confirmedGameIds={confirmedGameIds}
        />
        <GameSection
          title="Up next"
          games={gameDay.upcoming}
          teamOrder={teamOrder}
          confirmedGameIds={confirmedGameIds}
        />
        <GameSection
          title="Final"
          games={gameDay.final}
          teamOrder={teamOrder}
          confirmedGameIds={confirmedGameIds}
        />
      </section>

      <section className={styles.mobileLeaderboardPreview}>
        <div className={styles.mobilePreviewHeading}>
          <div>
            <span>FAMILY STANDINGS</span>
            <h2>Leaderboard</h2>
          </div>
          <Trophy size={22} aria-hidden="true" />
        </div>

        <div className={styles.mobileStandingPreviewList}>
          {topRows.map((entry) => (
            <StandingPreviewRow
              key={entry.bracketId}
              entry={entry}
              currentUserId={currentUserId}
              paymentStatusByBracket={paymentStatusByBracket}
            />
          ))}
          {pinnedUserRow && (
            <>
              <div className={styles.mobileStandingDivider}>
                <span>Your best bracket</span>
              </div>
              <StandingPreviewRow
                entry={pinnedUserRow}
                currentUserId={currentUserId}
                paymentStatusByBracket={paymentStatusByBracket}
              />
            </>
          )}
        </div>

        <button
          type="button"
          className={styles.mobileViewLeaderboardButton}
          onClick={onViewLeaderboard}
        >
          View full leaderboard
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      </section>
    </div>
  );
}

"use client";

import { CircleX, Crown, Medal, PanelRightClose, Printer, RefreshCw, Trophy } from "lucide-react";
import { useMemo } from "react";
import { ZBOWL_BUY_IN, type buildZBowlLeaderboard } from "@/lib/zbowl";
import { OverflowName } from "../zmm/overflow-name";
import { PrintableLeaderboard, printLeaderboardSheet } from "../zmm/printable-leaderboard";
import { useMobileTournamentViewport } from "../zmm/use-mobile-tournament-viewport";
import zmm from "../zmm/march-madness.module.css";
import styles from "./bowl-games.module.css";

type Row = ReturnType<typeof buildZBowlLeaderboard>[number];
const MONEY_FORMATTER = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const UPDATE_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

function Rank({ rank }: { rank: Row["rank"] }) {
  return (
    <span className={`${zmm.rank} ${rank <= 3 ? zmm.paidRank : ""}`} aria-label={`Place ${rank}`}>
      {rank === 1 ? <Crown size={15} aria-hidden="true" />
        : rank <= 3 ? <Medal size={15} aria-hidden="true" /> : null}
      {rank}
    </span>
  );
}

function EntryIdentity({ row, active, locked, onSelect, showPaymentStatus, viewerUsername }: {
  row: Row; active: boolean; locked: boolean; onSelect: (id: string) => void; showPaymentStatus: boolean;
  viewerUsername?: string;
}) {
  const paymentDue = showPaymentStatus && row.paymentDue;
  const paymentClass = paymentDue ? zmm.paymentDueName : "";
  const username = row.username || (row.isMine ? viewerUsername : undefined);
  return (
    <>
      <strong className={!locked ? paymentClass : undefined}>
        {locked ? (
          <button className={`${styles.entryName} ${paymentClass}`} type="button"
            aria-label={`View ${row.displayName}’s bracket${paymentDue ? ", payment due" : ""}`}
            aria-pressed={active} onClick={() => onSelect(row.id)}>
            <OverflowName text={row.displayName} tabStop={false} />
          </button>
        ) : <OverflowName text={row.displayName} />}
        {!locked && paymentDue && <span className={styles.paymentStatusText}>Payment due</span>}
        {row.isMine && <span className={zmm.youBadge}>You</span>}
      </strong>
      {username && <span className={zmm.username}><OverflowName text={`@${username}`} /></span>}
    </>
  );
}

function HiddenPick() {
  return <span className={zmm.privatePickPlaceholder} title="Hidden until entries lock">Hidden</span>;
}

function ChampionPick({ row, locked }: { row: Row; locked: boolean }) {
  if (!locked) return <HiddenPick />;
  if (!row.champion) return "—";
  const won = row.championStatus === "won";
  const eliminated = row.championStatus === "eliminated";
  return (
    <span className={`${zmm.championPick} ${won ? zmm.winningChampionPick : eliminated ? zmm.eliminatedChampionPick : ""}`}>
      {won ? <Trophy size={14} role="img" aria-label="Won the championship" />
        : eliminated ? <CircleX size={14} role="img" aria-label="Champion pick eliminated" /> : null}
      <OverflowName text={`${row.champion.seed ? `#${row.champion.seed} ` : ""}${row.champion.name}`} />
    </span>
  );
}

function correctPercentage(row: Row) {
  return row.completedGames ? `${(100 * row.correctPicks / row.completedGames).toFixed(1)}%` : "—";
}

function formatPrize(row: Row) {
  return row.prize > 0 ? MONEY_FORMATTER.format(row.prize) : null;
}

export function BowlGamesLeaderboard({
  headingLabel, seasonYear, rows, selected, locked, onSelect, hidden, onHide, onRefresh, refreshing, refreshFailed, updatedAt,
  showPaymentStatus, viewerUsername,
}: {
  headingLabel: string;
  seasonYear: number;
  rows: Row[];
  selected: string;
  locked: boolean;
  onSelect: (id: string) => void;
  hidden: boolean;
  onHide: () => void;
  onRefresh?: () => void;
  refreshing: boolean;
  refreshFailed: boolean;
  updatedAt: Date;
  showPaymentStatus: boolean;
  viewerUsername?: string;
}) {
  const mobile = useMobileTournamentViewport();
  const hasPaymentDue = showPaymentStatus && rows.some((row) => row.paymentDue);
  const printRows = useMemo(() => rows.map((row) => ({
    bracketId: row.id,
    displayName: row.displayName,
    rank: row.rank,
    points: row.points,
    possiblePointsRemaining: row.maxPoints - row.points,
    champion: row.champion ? `${row.champion.seed ? `#${row.champion.seed} ` : ""}${row.champion.name}` : "—",
    championWon: row.championStatus === "won",
    championEliminated: row.championStatus === "eliminated",
    tiebreaker: row.tiebreaker,
    correctPicks: row.correctPicks,
    completedGames: row.completedGames,
    correctPercentage: row.completedGames ? 100 * row.correctPicks / row.completedGames : null,
    prize: row.prize,
  })), [rows]);
  const printButton = (
    <button type="button" className={zmm.leaderboardInlinePrintButton} onClick={printLeaderboardSheet}
      aria-label="Print leaderboard" title="Print leaderboard">
      <Printer size={15} aria-hidden="true" />
    </button>
  );
  return (
    <aside id="zbowl-leaderboard-pane" className={`${zmm.leaderboardPane} ${styles.standings}`} hidden={hidden} aria-labelledby="zbowl-leaderboard">
      <div className={zmm.leaderboardBlock}>
        <div className={`${zmm.leaderboardToolbar} ${zmm.leaderboardInlineToolbar} ${onRefresh ? styles.standingsInlineToolbar : zmm.leaderboardArchiveToolbar}`}>
          <div className={zmm.leaderboardSidebarHeading}>
            <div className={zmm.leaderboardTitle}>
              <span>{headingLabel}</span>
              <h2 id="zbowl-leaderboard">Leaderboard</h2>
            </div>
            <div className={zmm.updated}>
              {onRefresh && (
                <div className={zmm.leaderboardLiveControls}>
                  <div className={`${zmm.updateDetails} ${styles.standingsUpdate}`}>
                    {refreshFailed || refreshing ? (
                      <span className={zmm.updatedAt} role="status">{refreshing ? "Refreshing…" : "Couldn’t refresh"}</span>
                    ) : (
                      <span className={zmm.updatedAt}>Updated <time dateTime={updatedAt.toISOString()}>{UPDATE_TIME_FORMATTER.format(updatedAt)}</time></span>
                    )}
                  </div>
                  <button type="button" className={zmm.leaderboardRefreshButton} onClick={onRefresh} disabled={refreshing}
                    aria-label="Refresh tournament data" title="Refresh tournament data">
                    <RefreshCw size={15} className={refreshing ? zmm.spinner : undefined} aria-hidden="true" />
                  </button>
                </div>
              )}
              <div className={`${zmm.leaderboardActions} ${styles.standingsActions}`}>
                {printButton}
                <button type="button" className={styles.standingsHide} onClick={onHide} aria-expanded={!hidden} aria-controls="zbowl-leaderboard-pane" aria-label="Hide leaderboard">
                  <PanelRightClose size={15} aria-hidden="true" /><span>Hide</span>
                </button>
              </div>
            </div>
          </div>
          {hasPaymentDue && (
            <div className={zmm.paymentLegend} role="note" aria-label="Yellow participant names indicate payment due">
              <span aria-hidden="true" />
              Payment due
            </div>
          )}
        </div>
        {!locked && <p className={styles.standingsEmpty}>Picks hidden until entries lock. Payouts are provisional.</p>}
        {rows.length === 0 ? <p className={styles.standingsEmpty}>No saved brackets yet.</p> : mobile ? (
          <ol className={`${zmm.mobileLeaderboardList} ${styles.standingsMobile}`} tabIndex={0} aria-label="Family standings">
            {rows.map((row) => {
              const active = locked && row.id === selected;
              return (
                <li key={row.id} data-active={active || undefined}
                  className={`${zmm.leaderboardEntry} ${row.isMine ? zmm.currentPlayerEntry : ""}`}>
                  <div className={zmm.leaderboardEntryHeading}>
                    <Rank rank={row.rank} />
                    <div className={zmm.playerIdentity}><EntryIdentity {...{ row, active, locked, onSelect, showPaymentStatus, viewerUsername }} /></div>
                    <div className={zmm.pointsSummary}><span>Points</span><strong>{row.points}</strong></div>
                  </div>
                  <div className={zmm.compactChampion}>
                    <span>Champion</span>
                    <div className={zmm.championCell}><ChampionPick row={row} locked={locked} /></div>
                  </div>
                  <dl className={zmm.leaderboardMetrics}>
                    <div><dt className={zmm.mobileMaxPointsLabel}><span>Max</span><span>points</span></dt><dd>{row.maxPoints}</dd></div>
                    <div><dt>Tiebreak</dt><dd>{locked ? row.tiebreaker ?? "—" : <HiddenPick />}</dd></div>
                    <div><dt>Correct</dt><dd>{correctPercentage(row)}</dd></div>
                    <div><dt>Money</dt><dd className={zmm.prize}>{formatPrize(row)}</dd></div>
                  </dl>
                </li>
              );
            })}
          </ol>
        ) : (
          <div className={zmm.leaderboardTableViewport}>
            <table className={`${zmm.compactLeaderboardTable} ${styles.standingsTable}`} aria-labelledby="zbowl-leaderboard">
              <colgroup><col /><col /><col /><col /><col /><col /><col /><col /></colgroup>
              <thead><tr>
                <th scope="col" data-short="Place">Place</th><th scope="col" data-short="Name">Name</th>
                <th scope="col" data-short="Pts">Points</th><th scope="col" data-short="Max">Max points</th>
                <th scope="col" data-short="Champ">Champion</th><th scope="col" data-short="TB">Break</th>
                <th scope="col" data-short="Pick %">Correct</th>
                <th scope="col" data-short="$">Money</th>
              </tr></thead>
              <tbody>
                {rows.map((row) => {
                  const active = locked && row.id === selected;
                  return (
                    <tr key={row.id} className={row.isMine ? zmm.currentPlayerRow : undefined} data-active={active || undefined}>
                      <td><Rank rank={row.rank} /></td>
                      <td className={zmm.playerTableIdentity}><EntryIdentity {...{ row, active, locked, onSelect, showPaymentStatus, viewerUsername }} /></td>
                      <td className={zmm.tablePoints}>{row.points}</td>
                      <td>{row.maxPoints}</td>
                      <td><div className={zmm.tableChampionCell}><ChampionPick row={row} locked={locked} /></div></td>
                      <td>{locked ? row.tiebreaker ?? "—" : <HiddenPick />}</td>
                      <td>
                        <strong>{correctPercentage(row)}</strong>
                        {row.completedGames > 0 && <span className={zmm.correctCount}>{row.correctPicks}/{row.completedGames}</span>}
                      </td>
                      <td className={`${zmm.prize} ${styles.standingsPayout}`}>{formatPrize(row)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className={zmm.payoutNote}>${ZBOWL_BUY_IN} buy-in · First place 60% · Second place 30% · Third place 10%. Final ties are ordered by championship tiebreaker distance.</p>
      </div>
      <PrintableLeaderboard rows={printRows} seasonYear={seasonYear} seasonLabel={`${seasonYear}–${String(seasonYear + 1).slice(-2)}`}
        hidePrivatePicks={!locked} printDevice={mobile ? "phone" : "desktop"} brandAbbreviation="Z-Bowl"
        brandName="Zerona Bowl Games" showParticipantCount={false} />
    </aside>
  );
}

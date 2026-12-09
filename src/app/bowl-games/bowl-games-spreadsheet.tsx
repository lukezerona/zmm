"use client";

import { CloudRain, Crown, Medal, Printer, Trophy } from "lucide-react";
import { LiveRefreshButton, LiveUpdateStatus, type LiveUpdateState } from "@/components/live-update-status";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { getBowlSpreadsheetPath } from "@/lib/tournament-navigation";
import { buildZBowlLeaderboard, deriveZBowlResults, isKnownZBowlTeam, zbowlMaxPoints, zbowlRoundPoints,
  type ZBowlGame, type ZBowlPicks, type ZBowlSeason, type ZBowlStandings, type ZBowlTeam } from "@/lib/zbowl";
import { OverflowName } from "../zmm/overflow-name";
import { useMobileTournamentViewport } from "../zmm/use-mobile-tournament-viewport";
import styles from "../zmm/spreadsheet/spreadsheet.module.css";
import { BowlResultCard } from "./bowl-games-result-card";
import { bowlSheetGameBadge, bowlSheetPickTone, bowlSheetTeamLabel, buildBowlSheetGroups, projectBowlSpreadsheet } from "./bowl-spreadsheet-model";
import { PrintableBowlSpreadsheet } from "./printable-bowl-spreadsheet";
import bowlStyles from "./bowl-games-spreadsheet.module.css";

type Row = ReturnType<typeof buildZBowlLeaderboard>[number];
const timeLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const emptyPicks: ZBowlPicks = {};

function Place({ rank, mobile = false }: { rank: number | null; mobile?: boolean }) {
  const label = rank === null ? "—" : mobile ? `#${rank}` : rank;
  if (rank === null || rank > 3) return <b>{label}</b>;
  const Icon = rank === 1 ? Crown : Medal;
  return <b className={styles.podiumRank} data-place={rank}><Icon size={mobile ? 10 : 13} aria-hidden="true" />{label}</b>;
}

function SheetMetrics({ points, max, tiebreaker }: { points: number; max: number; tiebreaker: React.ReactNode }) {
  return <>
    <td className={`${styles.stickyCell} ${styles.pointsCell} ${styles.metric}`}>{points}</td>
    <td className={`${styles.stickyCell} ${styles.possibleCell} ${styles.metric}`}>{max}</td>
    <td className={`${styles.stickyCell} ${styles.tiebreakerCell} ${styles.metric}`}>{tiebreaker}</td>
  </>;
}

export function BowlGamesSpreadsheet({ season, games, standings, rows, archives, isArchive, currentSpreadsheetAvailable,
  lastUpdated, liveUpdateState, onRefresh }: {
  season: ZBowlSeason; games: ZBowlGame[]; standings: ZBowlStandings; rows: Row[];
  archives: ZBowlSeason[]; isArchive: boolean; currentSpreadsheetAvailable: boolean;
  lastUpdated: Date; liveUpdateState: LiveUpdateState; onRefresh: () => Promise<void>;
}) {
  const refreshing = liveUpdateState === "updating";
  const router = useRouter();
  const isMobile = useMobileTournamentViewport();
  const [rainManEnabled, setRainManEnabled] = useState(false);
  const [predictions, setPredictions] = useState<ZBowlPicks>({});
  const [source, setSource] = useState<string | null>(null);
  const [tiebreaker, setTiebreaker] = useState("");
  const [printing, setPrinting] = useState(false);
  const printCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => printCleanupRef.current?.(), []);

  const championship = games.find((game) => game.is_championship);
  const canPredict = !isArchive && standings.locked && Boolean(championship && championship.status !== "final" && championship.status !== "canceled");
  const rainMan = rainManEnabled && canPredict;
  const projected = useMemo(() => projectBowlSpreadsheet(games, rainMan ? predictions : emptyPicks, rainMan ? tiebreaker : ""), [games, predictions, rainMan, tiebreaker]);
  const displayedRows = useMemo(() => rainMan ? buildZBowlLeaderboard(projected.games, standings) : rows, [projected.games, rainMan, rows, standings]);
  const groups = useMemo(() => buildBowlSheetGroups(games, lastUpdated.getTime(), isArchive), [games, lastUpdated, isArchive]);
  const columns = useMemo(() => groups.flatMap((group) => group.games), [groups]);
  const earlierResults = groups.find((group) => group.id === "earlier");
  const firstEarlierBowl = earlierResults?.games.findIndex((game) => game.round_number === 0) ?? -1;
  const dividerAfter = firstEarlierBowl > 0 ? earlierResults?.games[firstEarlierBowl - 1].game_key : undefined;
  const showGameBadges = groups[0]?.round === null;
  const lastRound = columns.reduce((max, game) => Math.max(max, game.round_number), 0);
  const entries = useMemo(() => new Map(standings.entries.map((entry) => [entry.id, entry])), [standings.entries]);
  const teams = useMemo(() => {
    const result = new Map<string, ZBowlTeam>();
    for (const game of games) for (const team of [game.top_team, game.bottom_team]) if (isKnownZBowlTeam(team)) result.set(team.id, team);
    return result;
  }, [games]);
  const officialMatchups = useMemo(() => new Map(deriveZBowlResults(games).map((matchup) => [matchup.game.game_key, matchup])), [games]);
  const visibleMatchups = useMemo(() => rainMan ? new Map(projected.board.map((matchup) => [matchup.game.game_key,
    matchup.game.status === "final" ? officialMatchups.get(matchup.game.game_key) ?? matchup : matchup])) : officialMatchups,
  [officialMatchups, projected.board, rainMan]);

  const masterPoints = projected.games.reduce((points, game) => points + (game.status === "final" && game.winner_team_id ? zbowlRoundPoints(game.round_number) : 0), 0);
  const masterMax = zbowlMaxPoints(games);
  const actualTotal = championship?.status === "final" ? championship.total_score : null;
  const master = { id: "master", displayName: "Master", rank: null, points: masterPoints, maxPoints: masterMax,
    tiebreaker: rainMan ? tiebreaker : actualTotal, picks: projected.outcome };

  function toggleRainMan() {
    setRainManEnabled(!rainMan);
    setPredictions({});
    setSource(null);
    setTiebreaker("");
  }

  function chooseWinner(gameKey: string, winner: string) {
    setSource(null);
    setPredictions((current) => projectBowlSpreadsheet(games, { ...current, [gameKey]: winner }, "").picks);
  }

  function toggleSource(id: string) {
    if (source === id) {
      setSource(null);
      setPredictions({});
      return;
    }
    setSource(id);
    setPredictions(projectBowlSpreadsheet(games, entries.get(id)?.picks ?? emptyPicks, "").picks);
  }

  function printSheet() {
    if (printing || !columns.length) return;
    flushSync(() => setPrinting(true));
    document.body.classList.add("zmm-printing-spreadsheet");
    const cleanup = () => {
      document.body.classList.remove("zmm-printing-spreadsheet");
      window.removeEventListener("afterprint", cleanup);
      printCleanupRef.current = null;
      setPrinting(false);
    };
    printCleanupRef.current = cleanup;
    window.addEventListener("afterprint", cleanup, { once: true });
    try { window.print(); } catch { cleanup(); }
  }

  const masterTiebreak = rainMan ? (
    <input className={`${styles.rainManTiebreaker} ${isMobile ? styles.mobileRainManTiebreaker : ""}`}
      type="number" min="0" step="1" inputMode="numeric" placeholder="Total" aria-label="Projected championship total points"
      value={tiebreaker} onChange={(event) => setTiebreaker(event.target.value)} />
  ) : (actualTotal ?? "—");

  return (
    <section className={isArchive ? `${styles.sheetPanel} ${styles.zmmSheetPanel}` : styles.sheetPanel} aria-label="Family pick spreadsheet">
      <div className={styles.sheetToolbar}>
        <div className={styles.sheetHeading}>
          <span>{rows.length} PARTICIPANTS</span>
          <h2>{isArchive ? `${season.season_year} Family Spreadsheet` : "Family Spreadsheet"}</h2>
        </div>
        <div className={styles.toolbarRight}>
          {isArchive && (currentSpreadsheetAvailable ? (
            <Link className={styles.rainManButton} href={getBowlSpreadsheetPath()}><Trophy size={14} aria-hidden="true" /> Back to current</Link>
          ) : <button type="button" className={styles.rainManButton} disabled title="The current spreadsheet opens after entries lock."><Trophy size={14} aria-hidden="true" /> Back to current</button>)}
          {isArchive && <label className={styles.archiveYearPicker}>
            <span>Season</span>
            <select value={season.season_year} onChange={(event) => router.push(getBowlSpreadsheetPath(Number(event.target.value)), { scroll: false })}>
              {archives.map((item) => <option key={item.season_key} value={item.season_year}>{item.season_year}</option>)}
            </select>
          </label>}
          <button type="button" className={styles.printButton} aria-label="Print spreadsheet" title="Print spreadsheet" disabled={!columns.length} onClick={printSheet}>
            <Printer size={14} aria-hidden="true" />
          </button>
          {!isArchive && <button type="button" className={`${styles.rainManButton} ${rainMan ? styles.rainManActive : ""}`}
            disabled={!canPredict} title={canPredict ? "Try future winners and preview the standings" : "Rain Man is available during the bowl season"}
            aria-pressed={rainMan} onClick={toggleRainMan}><CloudRain size={14} aria-hidden="true" /> Rain Man</button>}
          <div className={styles.toolbarStatus}>
            <div className={styles.legend} aria-label="Pick result legend">
              <span><i className={styles.correctKey} />Correct</span><span><i className={styles.incorrectKey} />Incorrect</span><span><i className={styles.pendingKey} />Pending</span>
            </div>
            <div className={styles.refreshStatus}>
              <LiveUpdateStatus state={liveUpdateState} />
              <span>Updated {timeLabel.format(lastUpdated)}</span>
            </div>
            <LiveRefreshButton className={styles.refreshButton} label="Refresh" size={14} refreshing={refreshing} onRefresh={() => void onRefresh()} />
          </div>
        </div>
      </div>
      {!columns.length ? <p className={styles.sheetToolbar}>No bowl matchups are available.</p> : (
        <div className={styles.tableViewport} tabIndex={0} role="region" aria-label="Scrollable bowl picks table">
          <table className={`${styles.table} ${bowlStyles.sheet}`} aria-label="Z-Bowl picks and standings"
            style={{ "--game-column-count": columns.length } as CSSProperties}>
            <colgroup><col className={styles.rankColumn} /><col className={styles.nameColumn} /><col className={styles.pointsColumn} />
              <col className={styles.possibleColumn} /><col className={styles.tiebreakerColumn} />
              {columns.map((game) => <col key={game.game_key} className={styles.gameColumn} />)}
            </colgroup>
            <thead>
              <tr>
                {[["Rank", styles.rankCell], ["Participant", styles.nameCell], ["Points", styles.pointsCell],
                  ["Max points", styles.possibleCell], ["Tiebreaker", styles.tiebreakerCell]].map(([label, className]) => (
                    <th className={`${styles.stickyCell} ${className}`} key={label} rowSpan={2} scope="col">{label}</th>
                  ))}
                {groups.map((group) => <th key={group.id} className={styles.roundGroup} colSpan={group.games.length} scope="colgroup">{group.label}<span>{group.date}</span></th>)}
              </tr>
              <tr>{columns.map((game) => {
                const matchup = visibleMatchups.get(game.game_key);
                const known = matchup && isKnownZBowlTeam(matchup.top) && isKnownZBowlTeam(matchup.bottom);
                return <th className={styles.pickColumn} scope="col" key={game.game_key}
                  data-earlier-results-divider={game.game_key === dividerAfter || undefined}>
                  {matchup && <div className={`${styles.gameHeader} ${bowlStyles.gameHeader}`}>
                    {showGameBadges && <span className={bowlStyles.gameBadge} data-playoff={game.round_number > 0}>{bowlSheetGameBadge(game.round_number, lastRound)}</span>}
                    <BowlResultCard compact inSpreadsheet matchup={matchup} showGameDetails={Boolean(known || game.status !== "scheduled")}
                      predictedWinner={projected.picks[game.game_key]} />
                  </div>}
                </th>;
              })}</tr>
            </thead>
            <tbody>
              <tr className={styles.masterRow}>
                <td className={`${styles.stickyCell} ${styles.rankCell} ${styles.masterRank}`}><Trophy size={14} aria-label="Master results" /></td>
                <th className={`${styles.stickyCell} ${styles.nameCell}`} scope="row">
                  <div className={`${styles.participant} ${styles.masterParticipant}`}>
                    <strong>Master</strong>
                    <div className={styles.mobileParticipantRank}>
                      <Trophy className={styles.masterRank} size={12} aria-hidden="true" />
                    </div>
                    {rainMan && <span>Rain Man scenario</span>}
                    <div className={styles.mobileParticipantStats}>
                      <span>Max <b>{masterMax}</b></span><span>Points <b>{masterPoints}</b></span>
                      <span className={styles.mobileTiebreakStat}>
                        Tiebreak {isMobile && rainMan ? masterTiebreak : <b>{actualTotal ?? "—"}</b>}
                      </span>
                    </div>
                  </div>
                </th>
                <SheetMetrics points={masterPoints} max={masterMax} tiebreaker={isMobile ? null : masterTiebreak} />
                {columns.map((game) => {
                  const id = game.game_key;
                  if (rainMan && game.status !== "final" && game.status !== "canceled") {
                    const matchup = visibleMatchups.get(id);
                    const options = matchup ? [matchup.top, matchup.bottom].filter(isKnownZBowlTeam) : [];
                    return <td className={`${styles.pick} ${projected.picks[id] ? styles.predictedMasterPick : styles.rainManPick}`} key={id}>
                      <select className={styles.rainManSelect} value={projected.picks[id] ?? ""} disabled={!options.length}
                        aria-label={`Predict the winner of ${game.title}${options.length ? `: ${options.map((team) => team.name).join(" vs ")}` : ""}`}
                        onChange={(event) => chooseWinner(id, event.target.value)}>
                        <option value="">{options.length ? "Choose winner" : "Awaiting matchup"}</option>
                        {options.map((team) => <option key={team.id} value={team.id}>{bowlSheetTeamLabel(team)}</option>)}
                      </select>
                    </td>;
                  }
                  const winner = teams.get(projected.actual[id]);
                  return <td className={`${styles.pick} ${winner ? styles.masterPick : styles.emptyPick}`} key={id}
                    data-earlier-results-divider={id === dividerAfter || undefined}
                    title={winner ? `Official winner: ${bowlSheetTeamLabel(winner)}` : game.status === "canceled" ? "Canceled — not scored" : "Awaiting official result"}>{bowlSheetTeamLabel(winner)}</td>;
                })}
              </tr>
              {displayedRows.map((row) => {
                const entry = entries.get(row.id);
                const picks = entry?.picks ?? emptyPicks;
                return <tr key={row.id} className={row.isMine ? styles.currentUserRow : undefined}
                  aria-description={row.isMine ? "Your bracket" : undefined}>
                  <td className={`${styles.stickyCell} ${styles.rankCell} ${styles.rank}`}><Place rank={row.rank} /></td>
                  <th className={`${styles.stickyCell} ${styles.nameCell}`} scope="row">
                    <div className={styles.participant}>
                      <strong>
                        {rainMan ? <button type="button" className={styles.rainManBracketName} aria-pressed={source === row.id}
                          title={source === row.id ? "Clear these predictions" : "Load this bracket’s picks"} onClick={() => toggleSource(row.id)}>
                          <OverflowName text={row.displayName} autoScrollOnMobile tabStop={false} />
                        </button> : <OverflowName text={row.displayName} revealOnPress={isMobile} />}
                      </strong>
                      <div className={styles.mobileParticipantRank}>
                        <span className={styles.mobileRankLabel}>Rank</span><Place rank={row.rank} mobile />
                      </div>
                      {entry?.username && <span title={`@${entry.username}`}>
                        <OverflowName text={`@${entry.username}`} revealOnPress={isMobile} />
                      </span>}
                      <div className={styles.mobileParticipantStats}>
                        <span>Max <b>{row.maxPoints}</b></span><span>Points <b>{row.points}</b></span>
                        <span className={styles.mobileTiebreakStat}>Tiebreak <b>{row.tiebreaker ?? "—"}</b></span>
                      </div>
                    </div>
                  </th>
                  <SheetMetrics points={row.points} max={row.maxPoints} tiebreaker={row.tiebreaker ?? "—"} />
                  {columns.map((game) => {
                    const picked = picks[game.game_key];
                    const label = bowlSheetTeamLabel(teams.get(picked));
                    const tone = bowlSheetPickTone(game.game_key, picked, projected.actual, projected.picks);
                    return <td className={`${styles.pick} ${tone === "pending" ? "" : styles[tone]}`} key={game.game_key} title={label}
                      data-earlier-results-divider={game.game_key === dividerAfter || undefined}>{label}</td>;
                  })}
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      )}
      {printing && <PrintableBowlSpreadsheet year={season.season_year} archive={isArchive} groups={groups} matchups={visibleMatchups}
        master={master} rows={displayedRows.map((row) => {
          const entry = entries.get(row.id);
          return { ...row, username: entry?.username, picks: entry?.picks ?? emptyPicks };
        })}
        teams={teams} actual={projected.actual} predictions={projected.picks} rainMan={rainMan} />}
    </section>
  );
}

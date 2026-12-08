"use client";

import { createPortal } from "react-dom";
import { getZBowlLiveSituation, isKnownZBowlTeam, type ZBowlGame, type ZBowlPicks, type ZBowlTeam } from "@/lib/zbowl";
import styles from "../zmm/spreadsheet/printable-spreadsheet.module.css";
import { bowlSheetGameBadge, bowlSheetPickTone, bowlSheetTeamLabel, type BowlSheetGroup } from "./bowl-spreadsheet-model";

type Matchup = { top: ZBowlTeam | null; bottom: ZBowlTeam | null };
type Standing = { id: string; rank: number | null; displayName: string; username?: string | null; points: number; maxPoints: number; tiebreaker: number | string | null; picks: ZBowlPicks };
const PAGE_SIZE = 6;
const kickoff = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });

function teamScore(team: ZBowlTeam | null, score: number | null) {
  if (!isKnownZBowlTeam(team)) return "";
  return `${bowlSheetTeamLabel(team)}${score !== null ? ` ${score}` : ""}`;
}

function status(game: ZBowlGame, matchup?: Matchup) {
  if (game.status === "final") return "Final";
  if (game.status === "canceled") return "Canceled";
  if (game.status === "live") return ["Live", getZBowlLiveSituation(game.period, game.clock), game.broadcast].filter(Boolean).join(" · ");
  const startsAt = Date.parse(game.kickoff_at);
  if (!isKnownZBowlTeam(matchup?.top ?? null) || !isKnownZBowlTeam(matchup?.bottom ?? null) || !Number.isFinite(startsAt)) return "TBD";
  return [kickoff.format(startsAt), game.broadcast].filter(Boolean).join(" · ");
}

export function PrintableBowlSpreadsheet({ year, archive, groups, matchups, master, rows, teams, actual, predictions, rainMan }: {
  year: number; archive: boolean; groups: readonly BowlSheetGroup[]; matchups: ReadonlyMap<string, Matchup>;
  master: Standing; rows: readonly Standing[]; teams: ReadonlyMap<string, ZBowlTeam>;
  actual: ZBowlPicks; predictions: ZBowlPicks; rainMan: boolean;
}) {
  const columns = groups.flatMap((group) => group.games.map((game) => ({ group, game })));
  const lastRound = columns.reduce((max, { game }) => Math.max(max, game.round_number), 0);
  const pages = Array.from({ length: Math.ceil(columns.length / PAGE_SIZE) }, (_, i) => columns.slice(i * PAGE_SIZE, (i + 1) * PAGE_SIZE));
  const printedAt = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(new Date());
  return createPortal(
    <div id="zmm-spreadsheet-print-root">
      {pages.map((page, index) => {
        const spans = new Map<BowlSheetGroup, number>();
        for (const { group } of page) spans.set(group, (spans.get(group) ?? 0) + 1);
        return (
          <section key={page[0].game.game_key} className={styles.pageGroup}>
            <header className={styles.header}>
              <div className={styles.brand}><strong>Z-Bowl</strong><span>Zerona Bowl Games</span></div>
              <div className={styles.title}>
                <h1>{year} Family Spreadsheet</h1>
                <span>{archive ? "Bowl Games archive" : "Current bowl season"} · Picks {index * PAGE_SIZE + 1}–{index * PAGE_SIZE + page.length} of {columns.length}</span>
              </div>
              <div className={styles.pageNumber}><span>Section</span><strong>{index + 1} of {pages.length}</strong></div>
            </header>
            <table className={styles.table}>
              <colgroup>
                <col className={styles.rankColumn} /><col className={styles.participantColumn} />
                <col className={styles.pointsColumn} /><col className={styles.pointsLeftColumn} /><col className={styles.tiebreakerColumn} />
                {page.map(({ game }) => <col className={styles.pickColumn} key={game.game_key} />)}
              </colgroup>
              <thead>
                <tr>
                  {["Rank", "Participant", "Points", "Max points", "TB"].map((label) => <th key={label} scope="col" rowSpan={3}>{label}</th>)}
                  {[...spans].map(([group, count]) => <th className={styles.roundHeader} key={group.id} colSpan={count} scope="colgroup">{group.label}<span>{group.date}</span></th>)}
                </tr>
                <tr>{page.map(({ game, group }) => {
                  const matchup = matchups.get(game.game_key);
                  return <th className={styles.gameHeader} key={game.game_key} scope="col"><strong>{game.title}</strong>
                    {group.round === null && <span>{bowlSheetGameBadge(game.round_number, lastRound)}</span>}
                    <span>{teamScore(matchup?.top ?? null, game.top_score)}</span>
                    <span>{teamScore(matchup?.bottom ?? null, game.bottom_score)}</span>
                  </th>;
                })}</tr>
                <tr>{page.map(({ game }) => <th key={game.game_key} className={styles.statusHeader}>{status(game, matchups.get(game.game_key))}</th>)}</tr>
              </thead>
              <tbody>{[master, ...rows].map((row) => {
                const isMaster = row === master;
                return <tr key={row.id} className={isMaster ? styles.masterRow : undefined}>
                  <td className={styles.rank}>{isMaster ? "★" : row.rank}</td>
                  <th scope="row" className={styles.participant}>
                    <strong>{row.displayName}</strong>
                    {isMaster ? <span>{rainMan ? "Rain Man scenario" : "Official results"}</span> : row.username && <span>@{row.username}</span>}
                  </th>
                  <td className={styles.metric}>{row.points}</td><td className={styles.metric}>{row.maxPoints}</td><td className={styles.metric}>{row.tiebreaker || row.tiebreaker === 0 ? row.tiebreaker : "—"}</td>
                  {page.map(({ game }) => {
                    const picked = row.picks[game.game_key];
                    const tone = bowlSheetPickTone(game.game_key, picked, actual, predictions);
                    const projected = tone === "projectedCorrectPick" || tone === "projectedIncorrectPick";
                    const wrong = tone === "incorrectPick" || tone === "projectedIncorrectPick";
                    const marker = projected ? "◇ " : tone === "correctPick" ? "✓ " : wrong ? "✕ " : "";
                    const className = wrong ? styles.incorrectPick : tone === "correctPick" ? styles.correctPick : projected ? styles.projectedPick : undefined;
                    return <td key={game.game_key}><span className={isMaster ? undefined : className}>{!isMaster && marker}{bowlSheetTeamLabel(teams.get(picked))}</span></td>;
                  })}
                </tr>;
              })}</tbody>
            </table>
            <footer className={styles.footer}><span>✓ Correct · ✕ Incorrect · ◇ Rain Man projection</span><span>Printed {printedAt}</span><span>zeronagames.vercel.app</span></footer>
          </section>
        );
      })}
    </div>, document.body,
  );
}

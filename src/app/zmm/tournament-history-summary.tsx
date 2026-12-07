import { CalendarDays, Trophy, Users } from "lucide-react";
import { OverflowName } from "./overflow-name";
import styles from "./march-madness.module.css";

export function TournamentHistorySummary({
  seasonYear,
  champion,
  championshipScore,
  bracketCount,
  poolWinner,
  className = "",
}: {
  seasonYear: number;
  champion: string;
  championshipScore: string;
  bracketCount: number;
  poolWinner: string;
  className?: string;
}) {
  return (
    <section
      className={`${styles.summaryGrid} ${styles.historySummary} ${className}`}
      aria-label={`${seasonYear} tournament summary`}
    >
      <article>
        <Trophy size={19} aria-hidden="true" />
        <span>National champion</span>
        <strong><OverflowName text={champion} autoScrollOnMobile /></strong>
      </article>
      <article>
        <CalendarDays size={19} aria-hidden="true" />
        <span>Championship score</span>
        <strong>{championshipScore}</strong>
      </article>
      <article>
        <Users size={19} aria-hidden="true" />
        <span>Family brackets</span>
        <strong>{bracketCount}</strong>
      </article>
      <article>
        <Trophy size={19} aria-hidden="true" />
        <span>Pool winner</span>
        <strong><OverflowName text={poolWinner} autoScrollOnMobile /></strong>
      </article>
    </section>
  );
}

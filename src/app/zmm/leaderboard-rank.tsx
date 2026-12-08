import { Crown, Medal } from "lucide-react";
import styles from "./podium-rank.module.css";

export function LeaderboardRank({ rank, className = "", printed = false }: {
  rank: number | null;
  className?: string;
  printed?: boolean;
}) {
  const podium = rank === 1 || rank === 2 || rank === 3;
  const Icon = rank === 1 ? Crown : Medal;

  return (
    <span
      className={podium ? `${className} ${styles.medal} ${printed ? styles.printed : styles.leaderboard}` : className}
      data-place={podium ? rank : undefined}
      aria-label={rank === null ? undefined : `Place ${rank}`}
    >
      {podium ? <Icon size={printed ? "0.95em" : 11} aria-hidden="true" /> : null}
      {rank ?? "—"}
    </span>
  );
}

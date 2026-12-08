import { Radio } from "lucide-react";
import { getZBowlLiveSituation, isKnownZBowlTeam, type deriveZBowlBoard, type ZBowlPickOutcome } from "@/lib/zbowl";
import { OverflowName } from "../zmm/overflow-name";
import zmm from "../zmm/march-madness.module.css";
import styles from "./bowl-games.module.css";

type Matchup = ReturnType<typeof deriveZBowlBoard>["board"][number];
const kickoff = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});

export function BowlResultCard({ matchup, compact = false, showGameDetails = true, playerBracket = false, outcome, inSpreadsheet = false,
  predictedWinner, unscheduledText = inSpreadsheet ? "TBD" : undefined, hideTbdTeamNames = compact, playoffRoundLabel }: {
  matchup: Matchup; compact?: boolean; showGameDetails?: boolean; playerBracket?: boolean; outcome?: ZBowlPickOutcome;
  inSpreadsheet?: boolean; predictedWinner?: string; unscheduledText?: string; hideTbdTeamNames?: boolean;
  playoffRoundLabel?: string | null;
}) {
  const { game, top, bottom, winner } = matchup;
  const title = playoffRoundLabel ? `${playoffRoundLabel} - ${game.title}` : game.title;
  const live = showGameDetails && game.status === "live";
  const showScores = showGameDetails && !playerBracket && (live || game.status === "final");
  const liveSituation = live ? getZBowlLiveSituation(game.period, game.clock) : "";
  const venue = !compact && showGameDetails ? game.venue : null;
  const startsAt = Date.parse(game.kickoff_at);
  const status = live ? (
    <span className={zmm.liveBadge}>
      <Radio size={12} aria-hidden="true" />
      <span>{liveSituation ? `Live · ${liveSituation}` : "Live"}</span>
    </span>
  ) : showGameDetails ? (
    <span>{game.status === "final" ? "Final" : game.status === "canceled" ? "Canceled" :
      Number.isFinite(startsAt) ? kickoff.format(startsAt) : unscheduledText}</span>
  ) : unscheduledText ? <span>{unscheduledText}</span> : null;
  const broadcast = showGameDetails && game.broadcast && game.status !== "final" && game.status !== "canceled"
    ? <b title={game.broadcast}>{game.broadcast}</b> : null;
  const pickTone = outcome === "correct" ? zmm.correctPick : outcome === "incorrect" ? zmm.incorrectPick : zmm.selectedPick;
  return (
    <article className={`${zmm.gameCard} ${live ? zmm.liveGame : ""}`} aria-label={title}>
      {!compact || inSpreadsheet ? (
        playoffRoundLabel ? <div className={styles.resultGameTitle} title={title}><strong>{playoffRoundLabel}</strong> - {game.title}</div> :
          <strong className={styles.resultGameTitle} title={title}>{game.title}</strong>
      ) : null}
      <div className={`${zmm.gameMeta} ${styles.resultMeta} ${venue ? styles.venueMeta : ""}`}>
        {venue ? (
          <>
            <div className={styles.scheduleMeta}>{status}{broadcast}</div>
            <span className={styles.venue}>{venue}</span>
          </>
        ) : <>{status}{broadcast}</>}
      </div>
      {[top, bottom].map((slot, index) => {
        const team = hideTbdTeamNames && !isKnownZBowlTeam(slot) ? null : slot;
        const highlighted = Boolean(team && team.id === winner?.id);
        const predictedTone = team && predictedWinner ? team.id === predictedWinner ? zmm.correctPick : zmm.incorrectPick : "";
        const score = showScores && team ? (index === 0 ? game.top_score : game.bottom_score) : null;
        const rowTone = highlighted
          ? playerBracket ? pickTone : zmm.gameWinner
          : winner && !playerBracket && team ? zmm.gameLoser : predictedTone;
        return (
          <div key={index} className={`${zmm.scoreRow} ${styles.resultScoreRow} ${rowTone}`}
            data-outcome={highlighted ? outcome : undefined} data-seeded={Boolean(team?.seed)}
            aria-label={highlighted && outcome ? `${team?.name}, ${outcome} pick` : undefined}>
            {team?.seed && <span className={zmm.seed}>{team.seed}</span>}
            {team ? <strong><OverflowName text={`${team.name}${team.record && !inSpreadsheet ? ` (${team.record})` : ""}`} /></strong> :
              hideTbdTeamNames ? null : <strong><OverflowName text="TBD" /></strong>}
            {score != null ? <b className={styles.teamScore}>{score}</b> :
              !compact && !playerBracket && highlighted && <small>Winner</small>}
          </div>
        );
      })}
    </article>
  );
}

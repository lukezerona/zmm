"use client";

import { ChevronLeft, ChevronRight, Trophy, X } from "lucide-react";
import { useMemo, useRef, type TouchEvent } from "react";
import { isZBowlTiebreakValid, layoutZBowlPlayoff, zbowlRoundLabel, zbowlRoundPoints, type deriveZBowlBoard, type ZBowlPickOutcome, type ZBowlTeam } from "@/lib/zbowl";
import { useMobileRoundMotion } from "../bracket/use-mobile-round-motion";
import bracket from "../bracket/bracket.module.css";
import { BowlResultCard } from "./bowl-games-result-card";
import styles from "./bowl-games.module.css";

type Matchup = ReturnType<typeof deriveZBowlBoard>["board"][number];
type BracketProps = {
  matchups: Matchup[];
  tiebreak: string;
  readOnly: boolean;
  showMissing: boolean;
  results?: boolean;
  confirmedMatchups?: ReadonlySet<string>;
  playerOutcomes?: ReadonlyMap<string, ZBowlPickOutcome>;
  onPick: (gameKey: string, teamId: string) => void;
  onTiebreakChange: (value: string) => void;
};
const roundDate = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });

function roundMetadata(games: Matchup[], round: number) {
  const dates = games.map(({ game }) => Date.parse(game.kickoff_at)).filter(Number.isFinite);
  const date = !dates.length ? "" : roundDate.formatRange(new Date(Math.min(...dates)), new Date(Math.max(...dates)));
  const pts = zbowlRoundPoints(round);
  return [date, `${pts} ${pts === 1 ? "pt" : "pts"} per game`].filter(Boolean).join(" · ");
}

function PickCard({ matchup, readOnly, showMissing, results, confirmedMatchups, playerOutcomes, onPick, mobileRole }: {
  matchup: Matchup;
  readOnly: boolean;
  showMissing: boolean;
  results?: boolean;
  confirmedMatchups?: BracketProps["confirmedMatchups"];
  playerOutcomes?: BracketProps["playerOutcomes"];
  onPick: BracketProps["onPick"];
  mobileRole?: "current" | "preview";
}) {
  const { game, top, bottom, winner } = matchup;
  const preview = mobileRole === "preview";
  if (results) {
    const showGameDetails = game.status !== "scheduled" || game.round_number === 1 || Boolean(confirmedMatchups?.has(game.game_key));
    return (
      <div className={styles.playoffCard} data-matchup-id={game.game_key} data-mobile-role={mobileRole} aria-hidden={preview || undefined}>
        <BowlResultCard matchup={matchup} compact showGameDetails={showGameDetails}
          unscheduledText="TBD" playerBracket={Boolean(playerOutcomes)} outcome={playerOutcomes?.get(game.game_key)} />
      </div>
    );
  }
  const disabled = readOnly || game.status === "canceled";
  const missing = showMissing && !winner && Boolean(top || bottom) && game.status !== "canceled";
  return (
    <div className={styles.playoffCard} data-matchup-id={game.game_key} data-mobile-role={mobileRole} aria-hidden={preview || undefined}>
      <article className={`${bracket.matchup} ${missing ? bracket.missingMatchup : ""}`} aria-label={game.title}>
        {[top, bottom].map((team, index) => {
          const selected = team != null && team.id === winner?.id;
          const label = <><strong>{team?.seed ? `#${team.seed}` : ""}</strong><span>{team?.name ?? "Awaiting pick"}</span></>;
          const rowClass = `${team ? bracket.teamButton : bracket.awaitingTeam} ${styles.playoffTeam} ${selected ? bracket.selectedTeam : ""}`;
          return (
            <div className={bracket.teamSlot} key={index}>
              {team && !preview ? (
                <button type="button" className={rowClass} aria-pressed={selected} title={team.name}
                  aria-label={`Pick ${team.name} to win`} disabled={disabled} onClick={() => onPick(game.game_key, team.id)}>
                  {label}
                </button>
              ) : <div className={rowClass}>{label}</div>}
              {team && selected && !disabled && !preview && (
                <button type="button" className={bracket.clearPickButton} aria-label={`Clear ${team.name} as the winner`}
                  onClick={() => onPick(game.game_key, team.id)}><X size={12} strokeWidth={3} aria-hidden="true" /></button>
              )}
            </div>
          );
        })}
      </article>
    </div>
  );
}

function FinalSummary({ champion, tiebreak, onTiebreakChange, readOnly, showMissing, results, playerOutcomes, mobileRole }: {
  champion: ZBowlTeam | null | undefined;
  mobileRole?: "current" | "preview";
} & Pick<BracketProps, "tiebreak" | "onTiebreakChange" | "readOnly" | "showMissing" | "results" | "playerOutcomes">) {
  const preview = mobileRole === "preview";
  const missing = showMissing && !isZBowlTiebreakValid(tiebreak);
  const title = playerOutcomes ? "Tiebreak" : "Total points";
  return (
    <div className={`${bracket.championResultRow} ${styles.playoffSummary}`}
      data-mobile-detail-id="cfp-final-summary" data-mobile-detail-role={mobileRole} aria-hidden={preview || undefined}>
      <div className={bracket.championCard}>
        <Trophy size={19} aria-hidden="true" /><span>{playerOutcomes ? "Champion pick" : "National champion"}</span>
        <strong title={champion?.name}>{champion ? `${champion.seed ? `#${champion.seed} ` : ""}${champion.name}` : results ? "To be decided" : "Make your final pick"}</strong>
      </div>
      {preview || results ? (
        <div className={bracket.totalPoints}><span>{title}</span><div className={styles.peekTotal}>{tiebreak || (results ? "—" : "0")}</div></div>
      ) : (
        <label className={`${bracket.totalPoints} ${missing ? bracket.missingTiebreaker : ""}`}>
          <span>{title}</span>
          <input type="number" min={0} step={1} inputMode="numeric" placeholder="0" value={tiebreak} disabled={readOnly}
            aria-invalid={missing || undefined} onChange={(event) => onTiebreakChange(event.target.value)} />
        </label>
      )}
    </div>
  );
}

type Round = { number: number; label: string; metadata: string; games: Matchup[] };

function MobilePlayoff({ rounds, ...props }: Omit<BracketProps, "matchups"> & { rounds: Round[] }) {
  const { activeRoundIndex, roundTransition: transition, roundViewport, moveRound, showRound } = useMobileRoundMotion(rounds.length);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const activeRound = rounds[activeRoundIndex];

  function startSwipe(event: TouchEvent) {
    const touch = event.touches[0];
    touchStart.current = event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : null;
  }

  function endSwipe(event: TouchEvent) {
    const start = touchStart.current;
    touchStart.current = null;
    const end = event.changedTouches[0];
    if (!start || !end) return;
    const x = end.clientX - start.x, y = end.clientY - start.y;
    if (Math.abs(x) >= 48 && Math.abs(x) > Math.abs(y) * 1.2) moveRound(x < 0 ? 1 : -1);
  }

  function renderRound(index: number, inactive: boolean) {
    const round = rounds[index];
    const next = rounds[index + 1];
    const remaining = new Map(round.games.map((item) => [item.game.game_key, item]));
    const branches: { key: string; current: Matchup[]; preview?: Matchup }[] = (next?.games ?? []).flatMap((item) => {
      const feeders = [item.game.top_from, item.game.bottom_from].flatMap((key) => {
        if (!key) return [];
        const game = remaining.get(key);
        remaining.delete(key);
        return game ? [game] : [];
      });
      return feeders.length ? [{ key: item.game.game_key, current: feeders, preview: item }] : [];
    });
    for (const [key, game] of remaining) branches.push({ key, current: [game] });

    return (
      <div className={styles.mobileBranches}>
        {branches.map(({ key, current, preview }) => (
          <div className={styles.mobileBranch} key={key} data-peek={Boolean(preview)}>
            <div className={styles.mobileCurrent}>
              {current.map((item) => (
                <div key={item.game.game_key} className={styles.mobileGame}>
                  <span className={styles.mobileGameName} data-mobile-detail-id={item.game.game_key} data-mobile-detail-role="current">{item.game.title}</span>
                  <PickCard matchup={item} {...props} readOnly={inactive || props.readOnly} mobileRole="current" />
                  {item.game.is_championship && <FinalSummary {...props} champion={item.winner} readOnly={inactive || props.readOnly} mobileRole="current" />}
                </div>
              ))}
            </div>
            {preview && (
              <div className={styles.mobilePeek} aria-hidden="true">
                <span className={styles.mobileGameName} data-mobile-detail-id={preview.game.game_key} data-mobile-detail-role="preview">{preview.game.title}</span>
                <PickCard matchup={preview} {...props} readOnly mobileRole="preview" />
                {preview.game.is_championship && <FinalSummary {...props} champion={preview.winner} mobileRole="preview" />}
              </div>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <section className={styles.mobilePlayoff} aria-label="Playoff rounds"
      data-tournament-round-swipes={props.results
        ? [activeRoundIndex > 0 ? "previous" : "", activeRoundIndex < rounds.length - 1 ? "next" : ""].filter(Boolean).join(" ")
        : undefined}
      onTouchStart={startSwipe} onTouchEnd={endSwipe} onTouchCancel={() => { touchStart.current = null; }}>
      <header className={bracket.mobileRoundHeader}>
        <button type="button" aria-label="Previous round" onClick={() => moveRound(-1)} disabled={activeRoundIndex === 0}><ChevronLeft aria-hidden="true" /></button>
        <div><span>ROUND {activeRoundIndex + 1} OF {rounds.length}</span><h3>{activeRound.label}</h3><p>{activeRound.metadata}</p></div>
        <button type="button" aria-label="Next round" onClick={() => moveRound(1)} disabled={activeRoundIndex === rounds.length - 1}><ChevronRight aria-hidden="true" /></button>
      </header>
      <div className={bracket.mobileRoundSteps} aria-label="Jump to a round">
        {rounds.map((round, index) => {
          const needsAttention = props.showMissing && round.games.some(({ game, winner }) =>
            (game.status !== "canceled" && !winner) || (game.is_championship && !isZBowlTiebreakValid(props.tiebreak)),
          );
          return (
            <button key={round.number} type="button" className={[
              index === activeRoundIndex ? bracket.activeRoundStep : "", needsAttention ? bracket.missingRoundStep : "",
            ].join(" ")} onClick={() => showRound(index)}
              aria-label={`Show ${round.label}${needsAttention ? ", incomplete" : ""}`}
              aria-current={index === activeRoundIndex ? "step" : undefined} />
          );
        })}
      </div>
      <div ref={roundViewport} className={[
        bracket.mobileRoundViewport, transition ? bracket.mobileRoundTransitioning : "",
        transition?.shared ? (transition.direction === 1 ? bracket.mobileRoundSharedForward : bracket.mobileRoundSharedBackward) : "",
      ].join(" ")}>
        {transition && (
          <div key={`outgoing-${transition.fromIndex}`} inert className={[
            bracket.mobileRoundPanel, bracket.mobileRoundSlide, bracket.mobileRoundOutgoing,
            !transition.shared ? (transition.direction === 1 ? bracket.mobileRoundExitLeft : bracket.mobileRoundExitRight) : "",
          ].join(" ")}>{renderRound(transition.fromIndex, true)}</div>
        )}
        <div key={`current-${activeRoundIndex}`} data-mobile-panel={transition ? "incoming" : undefined} className={[
          bracket.mobileRoundPanel, bracket.mobileRoundSlide, transition ? bracket.mobileRoundIncoming : "",
          transition && !transition.shared ? (transition.direction === 1 ? bracket.mobileRoundEnterRight : bracket.mobileRoundEnterLeft) : "",
        ].join(" ")}>{renderRound(activeRoundIndex, false)}</div>
      </div>
      <nav className={bracket.mobileRoundFooter} aria-label="Round navigation">
        <button type="button" onClick={() => moveRound(-1)} disabled={activeRoundIndex === 0}><ChevronLeft aria-hidden="true" /> Previous</button>
        <button type="button" onClick={() => moveRound(1)} disabled={activeRoundIndex === rounds.length - 1}>Next <ChevronRight aria-hidden="true" /></button>
      </nav>
    </section>
  );
}

export function PlayoffBracket({ matchups, ...props }: BracketProps) {
  const { rounds, rows, columns } = useMemo(() => {
    const playoff = matchups.filter(({ game }) => game.round_number > 0);
    const lastRound = playoff.at(-1)?.game.round_number ?? 0;
    const grouped = new Map<number, Matchup[]>();
    for (const item of playoff) {
      const group = grouped.get(item.game.round_number);
      if (group) group.push(item);
      else grouped.set(item.game.round_number, [item]);
    }
    const rounds = Array.from(grouped, ([number, games]) => ({
      number, games, label: zbowlRoundLabel(number, lastRound), metadata: roundMetadata(games, number),
    }));
    const { rows, positions } = layoutZBowlPlayoff(playoff.map(({ game }) => game));
    const columns = rounds.map((round) => ({
      ...round,
      isChampionship: round.games.some(({ game }) => game.is_championship),
      slots: round.games.map((item) => ({ item, center: positions.get(item.game.game_key) ?? 0.5 }))
        .sort((a, b) => a.center - b.center),
    }));
    return { rounds, rows, columns };
  }, [matchups]);

  if (!rounds.length) return <p>The playoff bracket hasn’t been published yet.</p>;
  return (
    <>
      <MobilePlayoff key={rounds.map((round) => round.number).join("-")} rounds={rounds} {...props} />
      <div className={styles.desktopPlayoff} aria-label="Playoff bracket" style={{
        gridTemplateColumns: columns.map((column) => column.isChampionship ? "minmax(0, 1.3fr)" : "minmax(0, 1fr)").join(" "),
      }}>
        {columns.map(({ isChampionship, label, metadata, number, slots }) => (
          <div className={styles.desktopRound} data-round={number} key={number}>
            <div className={styles.roundHeading}><h3>{isChampionship ? "National Championship" : label}</h3><span>{metadata}</span></div>
            <div className={styles.desktopSlots} style={{ minHeight: Math.max(280, rows * 99) }}>
              {slots.map(({ item, center }) => (
                <div className={styles.desktopGame} data-championship={item.game.is_championship} style={{ top: `${center * 100}%` }} key={item.game.game_key}>
                  <PickCard matchup={item} {...props} />
                  {item.game.is_championship && <FinalSummary champion={item.winner} {...props} />}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

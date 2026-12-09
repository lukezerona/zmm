"use client";

import {
  ChevronLeft,
  ChevronRight,
  Trophy,
} from "lucide-react";
import { useMemo, useRef, type TouchEvent } from "react";
import {
  BracketMatchup,
  Region,
  RegionRounds,
  TournamentModel,
} from "../bracket/bracket-types";
import { useMobileRoundMotion } from "../bracket/use-mobile-round-motion";
import bracketStyles from "../bracket/bracket.module.css";
import {
  BracketView,
  buildMasterTeamOrder,
  MasterGameCard,
  masterMatchups,
  PlayerPickCard,
} from "./tournament-bracket-canvas";
import { buildMasterGameIndex } from "./tournament-utils";
import styles from "./march-madness.module.css";

const REGION_NAMES: Record<Region, string> = {
  east: "East",
  west: "West",
  south: "South",
  midwest: "Midwest",
};

const MOBILE_TOURNAMENT_ROUNDS = [
  {
    id: "roundOf64",
    label: "Round of 64",
    dateKey: "roundOf64",
  },
  {
    id: "roundOf32",
    label: "Round of 32",
    dateKey: "roundOf32",
  },
  {
    id: "sweet16",
    label: "Sweet 16",
    dateKey: "sweet16",
  },
  {
    id: "elite8",
    label: "Elite 8",
    dateKey: "elite8",
  },
  {
    id: "finalFour",
    label: "Final Four",
    dateKey: "finalFour",
  },
  {
    id: "championship",
    label: "Championship",
    dateKey: "championship",
  },
] as const;

type MobileTournamentRound = (typeof MOBILE_TOURNAMENT_ROUNDS)[number];
type RegionalRoundId = keyof RegionRounds;
type MatchupRole = "current" | "preview";

const NEXT_REGIONAL_ROUND: Record<
  Exclude<RegionalRoundId, "elite8">,
  RegionalRoundId
> = {
  roundOf64: "roundOf32",
  roundOf32: "sweet16",
  sweet16: "elite8",
};

function emptyFinalMatchup(id: string, roundNumber: number): BracketMatchup {
  return {
    id,
    roundNumber,
    matchupIndex: id === "final-four-1" ? 1 : 0,
    options: [null, null],
  };
}

export function MobileTournamentBracket({
  model,
  view,
}: {
  model: TournamentModel;
  view: BracketView;
}) {
  const {
    activeRoundIndex,
    roundTransition: transition,
    roundViewport,
    showRound,
    moveRound,
    finishRoundTransition,
  } = useMobileRoundMotion(MOBILE_TOURNAMENT_ROUNDS.length);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const orderedRegions = useMemo(
    () => [
      model.regionLayout.topLeft,
      model.regionLayout.bottomLeft,
      model.regionLayout.topRight,
      model.regionLayout.bottomRight,
    ],
    [model],
  );
  const teamOrder = useMemo(() => buildMasterTeamOrder(model), [model]);
  const gameIndex = useMemo(
    () =>
      view.type === "master"
        ? buildMasterGameIndex(model, view.games)
        : new Map(),
    [model, view],
  );
  const activeRound = MOBILE_TOURNAMENT_ROUNDS[activeRoundIndex];

  function handleTouchStart(event: TouchEvent<HTMLElement>) {
    const touch = event.touches[0];
    touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
  }

  function handleTouchEnd(event: TouchEvent<HTMLElement>) {
    const start = touchStart.current;
    const touch = event.changedTouches[0];
    touchStart.current = null;
    if (!start || !touch || event.currentTarget.closest("[data-tournament-swiping]")) return;

    const horizontalDistance = touch.clientX - start.x;
    const verticalDistance = touch.clientY - start.y;
    if (
      Math.abs(horizontalDistance) < 48 ||
      Math.abs(horizontalDistance) <= Math.abs(verticalDistance) * 1.2
    ) {
      return;
    }

    moveRound(horizontalDistance < 0 ? 1 : -1);
  }

  function renderMatchup(matchup: BracketMatchup, role: MatchupRole) {
    return view.type === "master" ? (
      <MasterGameCard
        key={matchup.id}
        matchupId={matchup.id}
        roundNumber={matchup.roundNumber}
        game={gameIndex.get(matchup.id)}
        confirmedGameIds={view.confirmedGameIds}
        teamOrder={teamOrder}
        hideTbdTeamNames
        unscheduledText="TBD"
        mobileRole={role}
        projectedOptions={
          view.fieldOnly && matchup.roundNumber === 1
            ? matchup.options
            : undefined
        }
      />
    ) : (
      <PlayerPickCard
        key={matchup.id}
        matchup={matchup}
        pickedId={view.picks[matchup.id]}
        actualWinnerId={view.actualPicks[matchup.id]}
        mobileRole={role}
      />
    );
  }

  function regionalMatchups(region: Region): RegionRounds {
    return view.type === "master"
      ? masterMatchups(region, model)
      : view.bracket.regions[region];
  }

  function matchupLabel(
    matchup: BracketMatchup,
    role: MatchupRole,
    label?: string,
  ) {
    return label ? (
      <span
        className={bracketStyles.mobileMatchupLabel}
        data-mobile-detail-id={`label:${matchup.id}`}
        data-mobile-detail-role={role}
      >
        {label}
      </span>
    ) : null;
  }

  function currentMatchup(matchup: BracketMatchup | undefined, label?: string) {
    return matchup ? (
      <div className={bracketStyles.mobileLabeledMatchup}>
        {matchupLabel(matchup, "current", label)}
        {renderMatchup(matchup, "current")}
      </div>
    ) : null;
  }

  function nextMatchup(
    matchup: BracketMatchup,
    label?: string,
    showChampion = false,
  ) {
    return (
      <div
        className={bracketStyles.mobileNextMatchupPreview}
        aria-hidden="true"
        inert
      >
        {matchupLabel(matchup, "preview", label)}
        {renderMatchup(matchup, "preview")}
        {showChampion ? championResult("preview") : null}
      </div>
    );
  }

  function regionalRound(roundId: Exclude<RegionalRoundId, "elite8">) {
    const nextRoundId = NEXT_REGIONAL_ROUND[roundId];

    return (
      <div className={styles.mobileTournamentRegionList}>
        {orderedRegions.map((region) => {
          const rounds = regionalMatchups(region);
          const matchups = rounds[roundId];

          return (
            <section
              className={bracketStyles.mobileRegion}
              key={`${region}-${roundId}`}
            >
              <header>
                <h3>{REGION_NAMES[region]} Region</h3>
                <span>
                  {matchups.length} {matchups.length === 1 ? "game" : "games"}
                </span>
              </header>
              <div className={styles.mobileTournamentMatchupList}>
                {rounds[nextRoundId].map((next, index) => (
                  <div className={bracketStyles.mobileMatchupBranch} key={next.id}>
                    {currentMatchup(matchups[index * 2])}
                    {nextMatchup(
                      next,
                      nextRoundId === "elite8"
                        ? `${REGION_NAMES[region]} Region`
                        : undefined,
                    )}
                    {currentMatchup(matchups[index * 2 + 1])}
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    );
  }

  function finalFourMatchup(index: 0 | 1) {
    return view.type === "master"
      ? emptyFinalMatchup(`final-four-${index}`, 5)
      : view.bracket.finalFour[index];
  }

  function finalFourLabel(index: number) {
    return model.finalFourPairings[index]
      .map((region) => REGION_NAMES[region])
      .join(" vs. ");
  }

  function eliteEightRound() {
    return (
      <div className={styles.mobileTournamentRegionList}>
        {([0, 1] as const).map((index) => {
          const [first, second] = model.finalFourPairings[index];
          return (
            <section className={bracketStyles.mobileRegion} key={`${first}-${second}`}>
              <header>
                <h3>{finalFourLabel(index)}</h3>
                <span>Regional finals</span>
              </header>
              <div className={styles.mobileTournamentMatchupList}>
                <div className={bracketStyles.mobileMatchupBranch}>
                  {currentMatchup(
                    regionalMatchups(first).elite8[0],
                    `${REGION_NAMES[first]} Region`,
                  )}
                  {nextMatchup(finalFourMatchup(index), finalFourLabel(index))}
                  {currentMatchup(
                    regionalMatchups(second).elite8[0],
                    `${REGION_NAMES[second]} Region`,
                  )}
                </div>
              </div>
            </section>
          );
        })}
      </div>
    );
  }

  const championshipMatchup =
    view.type === "master"
      ? emptyFinalMatchup("championship", 6)
      : view.bracket.championship;

  function finalFourRound() {
    return (
      <section className={bracketStyles.mobileRegion}>
        <header>
          <h3>National Semifinals</h3>
          <span>2 games</span>
        </header>
        <div className={styles.mobileTournamentMatchupList}>
          <div className={bracketStyles.mobileMatchupBranch}>
            {currentMatchup(finalFourMatchup(0), finalFourLabel(0))}
            {nextMatchup(championshipMatchup, undefined, true)}
            {currentMatchup(finalFourMatchup(1), finalFourLabel(1))}
          </div>
        </div>
      </section>
    );
  }

  function championResult(role: MatchupRole) {
    const championshipGame =
      view.type === "master" ? gameIndex.get("championship") : undefined;
    const champion =
      view.type === "master"
        ? championshipGame?.completed
          ? championshipGame.home_winner
            ? `${championshipGame.home_team_seed ? `#${championshipGame.home_team_seed} ` : ""}${championshipGame.home_team_name}`
            : `${championshipGame.away_team_seed ? `#${championshipGame.away_team_seed} ` : ""}${championshipGame.away_team_name}`
          : null
        : view.bracket.champion
          ? `#${view.bracket.champion.seed} ${view.bracket.champion.name}`
          : null;

    return (
      <div
        className={styles.mobileTournamentChampionResult}
        data-mobile-detail-id="champion:championship"
        data-mobile-detail-role={role}
      >
        <div className={styles.mobileTournamentChampion}>
          <Trophy size={25} aria-hidden="true" />
          <span>National Champion</span>
          <strong>{champion ?? "To be decided"}</strong>
        </div>
        {view.type === "player" && (
          <div className={styles.mobileTournamentTiebreaker}>
            <span>Total points</span>
            <strong>{view.tiebreaker ?? "—"}</strong>
          </div>
        )}
      </div>
    );
  }

  function championshipRound() {
    return (
      <section className={`${bracketStyles.mobileRegion} ${styles.mobileTournamentChampionship}`}>
        <div className={styles.mobileTournamentMatchupList}>
          {renderMatchup(championshipMatchup, "current")}
        </div>
        {championResult("current")}
      </section>
    );
  }

  function renderRound(round: MobileTournamentRound) {
    if (round.id === "finalFour") return finalFourRound();
    if (round.id === "championship") return championshipRound();
    if (round.id === "elite8") return eliteEightRound();
    return regionalRound(round.id);
  }

  return (
    <section
      className={styles.mobileTournamentBracket}
      aria-label="Bracket organized by round"
      data-tournament-round-swipes={[
        (transition || activeRoundIndex > 0) && "previous",
        (transition || activeRoundIndex < MOBILE_TOURNAMENT_ROUNDS.length - 1) && "next",
      ].filter(Boolean).join(" ")}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={() => {
        touchStart.current = null;
      }}
    >
      <header className={styles.mobileTournamentRoundHeader}>
        <button
          type="button"
          onClick={() => moveRound(-1)}
          disabled={activeRoundIndex === 0 || Boolean(transition)}
          aria-label="Previous round"
        >
          <ChevronLeft aria-hidden="true" />
        </button>
        <div>
          <span>
            ROUND {activeRoundIndex + 1} OF {MOBILE_TOURNAMENT_ROUNDS.length}
          </span>
          <h2>{activeRound.label}</h2>
          <p>{model.roundDates[activeRound.dateKey]}</p>
        </div>
        <button
          type="button"
          onClick={() => moveRound(1)}
          disabled={
            activeRoundIndex === MOBILE_TOURNAMENT_ROUNDS.length - 1 ||
            Boolean(transition)
          }
          aria-label="Next round"
        >
          <ChevronRight aria-hidden="true" />
        </button>
      </header>

      <div className={styles.mobileTournamentRoundSteps}>
        {MOBILE_TOURNAMENT_ROUNDS.map((round, index) => (
          <button
            type="button"
            key={round.id}
            className={
              index === activeRoundIndex
                ? styles.mobileTournamentRoundStepActive
                : ""
            }
            onClick={() => showRound(index)}
            disabled={Boolean(transition)}
            aria-label={`Show ${round.label}`}
            aria-current={index === activeRoundIndex ? "step" : undefined}
          />
        ))}
      </div>

      <div
        className={[
          bracketStyles.mobileRoundViewport,
          transition ? bracketStyles.mobileRoundTransitioning : "",
          transition?.shared
            ? transition.direction === 1
              ? bracketStyles.mobileRoundSharedForward
              : bracketStyles.mobileRoundSharedBackward
            : "",
        ].join(" ")}
        aria-live="polite"
        ref={roundViewport}
      >
        {transition ? (
          <>
            <div
              className={[
                bracketStyles.mobileRoundSlide,
                bracketStyles.mobileRoundOutgoing,
                transition.shared
                  ? ""
                  : transition.direction === 1
                    ? bracketStyles.mobileRoundExitLeft
                    : bracketStyles.mobileRoundExitRight,
              ].join(" ")}
              key={`outgoing-${transition.fromIndex}`}
              aria-hidden="true"
              inert
            >
              {renderRound(
                MOBILE_TOURNAMENT_ROUNDS[transition.fromIndex],
              )}
            </div>
            <div
              className={[
                bracketStyles.mobileRoundSlide,
                bracketStyles.mobileRoundIncoming,
                transition.shared
                  ? ""
                  : transition.direction === 1
                    ? bracketStyles.mobileRoundEnterRight
                    : bracketStyles.mobileRoundEnterLeft,
              ].join(" ")}
              key={`incoming-${transition.toIndex}`}
              data-mobile-panel="incoming"
              onAnimationEnd={(event) => {
                if (!transition.shared && event.target === event.currentTarget) {
                  finishRoundTransition();
                }
              }}
            >
              {renderRound(MOBILE_TOURNAMENT_ROUNDS[transition.toIndex])}
            </div>
          </>
        ) : (
          <div className={bracketStyles.mobileRoundSlide}>
            {renderRound(activeRound)}
          </div>
        )}
      </div>

      <footer className={styles.mobileTournamentRoundFooter}>
        <button
          type="button"
          onClick={() => moveRound(-1)}
          disabled={activeRoundIndex === 0 || Boolean(transition)}
        >
          <ChevronLeft size={18} aria-hidden="true" />
          Previous
        </button>
        <button
          type="button"
          onClick={() => moveRound(1)}
          disabled={
            activeRoundIndex === MOBILE_TOURNAMENT_ROUNDS.length - 1 ||
            Boolean(transition)
          }
        >
          Next
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </footer>
    </section>
  );
}

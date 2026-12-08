"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LiveRefreshButton, LiveUpdateStatus, type LiveUpdateState } from "@/components/live-update-status";
import { getZBowlNamedPlayoffRound, selectZBowlGameDay, type deriveZBowlBoard } from "@/lib/zbowl";
import { GameDayDate } from "../zmm/game-day-date";
import zmm from "../zmm/march-madness.module.css";
import { BowlResultCard } from "./bowl-games-result-card";
import styles from "./bowl-games.module.css";

type Matchup = ReturnType<typeof deriveZBowlBoard>["board"][number];

export function BowlGamesGameDay({ matchups, entryCutoff, liveUpdateState, lastUpdated, onRefresh }: {
  matchups: Matchup[];
  entryCutoff?: ReactNode;
  liveUpdateState: LiveUpdateState;
  lastUpdated: Date;
  onRefresh: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const track = useRef<HTMLDivElement>(null);
  const day = useMemo(() => selectZBowlGameDay(matchups.map(({ game }) => game), now), [matchups, now]);
  const byKey = useMemo(() => new Map(matchups.map((matchup) => [matchup.game.game_key, matchup])), [matchups]);
  const lastRound = matchups.reduce((round, { game }) => Math.max(round, game.round_number), 0);

  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  function scroll(direction: -1 | 1) {
    const carousel = track.current;
    if (!carousel) return;
    const firstCard = carousel.firstElementChild;
    const secondCard = firstCard?.nextElementSibling;
    const useCardStep = window.matchMedia("(max-width: 760px)").matches && firstCard && secondCard;
    const step = useCardStep
      ? secondCard.getBoundingClientRect().left - firstCard.getBoundingClientRect().left
      : Math.max(carousel.clientWidth * 0.72, 260);
    carousel.scrollBy({
      left: direction * step,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }

  return (
    <section className={`${zmm.desktopGameDayCarousel} ${styles.gameDay}`} aria-labelledby="zbowl-game-day">
      <div className={zmm.desktopGameDayHeading}>
        <div className={zmm.gameDayDateLine}>
          <GameDayDate id="zbowl-game-day" label={day.label} />
          {entryCutoff}
        </div>
        <div className={styles.gameDayActions}>
          <div className={zmm.desktopGameDayControls}>
            <span>{day.games.length} {day.games.length === 1 ? "game" : "games"}</span>
            {day.games.length > 1 && <>
              <button type="button" aria-label="Show earlier games" onClick={() => scroll(-1)}><ChevronLeft size={19} aria-hidden="true" /></button>
              <button type="button" aria-label="Show later games" onClick={() => scroll(1)}><ChevronRight size={19} aria-hidden="true" /></button>
            </>}
          </div>
          <LiveRefreshButton className={styles.gameDayRefresh} onRefresh={onRefresh} refreshing={liveUpdateState === "updating"} size={18} />
        </div>
      </div>
      <div className={styles.gameDayLiveStatus}>
        <LiveUpdateStatus state={liveUpdateState} />
        <span className={zmm.updatedAt}>
          Updated {lastUpdated.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
        </span>
      </div>
      {day.games.length > 0 ? (
        <div
          className={`${zmm.desktopGameDayTrack} ${styles.gameDayTrack}${day.games.length > 1 ? ` ${zmm.mobilePeekingGameTrack} ${styles.peekingGameDayTrack}` : ""}`}
          ref={track}
          key={day.label}
          role={day.games.length > 1 ? "region" : undefined}
          aria-label={day.games.length > 1 ? "Game Day carousel" : undefined}
          tabIndex={day.games.length > 1 ? 0 : undefined}
        >
          {day.games.map((game) => {
            const matchup = byKey.get(game.game_key);
            return matchup ? <BowlResultCard key={game.game_key} matchup={matchup}
              playoffRoundLabel={getZBowlNamedPlayoffRound(game, lastRound)} /> : null;
          })}
        </div>
      ) : (
        <div className={zmm.desktopGameDayEmpty}>
          <strong>No games today.</strong>
          {day.nextGameDayLabel && <span>Next game day: {day.nextGameDayLabel}</span>}
        </div>
      )}
    </section>
  );
}

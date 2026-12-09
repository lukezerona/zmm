"use client";

import { ChevronLeft, ChevronRight, Radio } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LiveRefreshButton, LiveUpdateStatus, type LiveUpdateState } from "@/components/live-update-status";
import { getZBowlNamedPlayoffRound, selectZBowlGameDay, type deriveZBowlBoard } from "@/lib/zbowl";
import { GameDayDate } from "../zmm/game-day-date";
import zmm from "../zmm/march-madness.module.css";
import { BowlResultCard } from "./bowl-games-result-card";
import styles from "./bowl-games.module.css";

type Matchup = ReturnType<typeof deriveZBowlBoard>["board"][number];

export function BowlGamesGameDay({ matchups, entryCutoff, liveUpdateState, lastUpdated, onRefresh, mobile = false }: {
  matchups: Matchup[];
  entryCutoff?: ReactNode;
  liveUpdateState: LiveUpdateState;
  lastUpdated: Date;
  onRefresh: () => void;
  mobile?: boolean;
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
    carousel.scrollBy({
      left: direction * Math.max(carousel.clientWidth * 0.72, 320),
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }

  const multipleGames = day.games.length > 1;
  const gameCount = `${day.games.length} ${day.games.length === 1 ? "game" : "games"}`;
  const nextGameDay = day.nextGameDayLabel ? `Next game day: ${day.nextGameDayLabel}` : null;
  const gameCards = day.games.map((game) => {
    const matchup = byKey.get(game.game_key);
    return matchup ? <BowlResultCard key={game.game_key} matchup={matchup}
      playoffRoundLabel={getZBowlNamedPlayoffRound(game, lastRound)} /> : null;
  });
  const carouselProps = {
    role: multipleGames ? "region" : undefined,
    "aria-label": multipleGames ? "Game Day carousel" : undefined,
    tabIndex: multipleGames ? 0 : undefined,
  };

  if (mobile) {
    return (
      <section className={`${zmm.mobileGameDay} ${styles.gameDay} ${styles.mobileGameDay}`} aria-labelledby="zbowl-game-day">
        <div className={zmm.mobileOverviewHeading}>
          <div className={zmm.gameDayDateLine}>
            <GameDayDate as="h1" id="zbowl-game-day" label={day.label} />
            {entryCutoff}
          </div>
          <LiveRefreshButton onRefresh={onRefresh} refreshing={liveUpdateState === "updating"} size={18} />
        </div>
        <div className={zmm.mobileLiveUpdateRow}>
          <span className={zmm.updatedAt}>
            Updated {lastUpdated.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
          </span>
          <LiveUpdateStatus state={liveUpdateState} />
        </div>
        {day.games.length > 0 ? (
          <div className={zmm.mobileGameSection}>
            <p className={zmm.mobileGameCount}>{gameCount}</p>
            <div key={day.label} className={`${zmm.mobileGameList} ${styles.gameDayTrack}${multipleGames
              ? ` ${zmm.mobileGameDayTrack} ${zmm.mobilePeekingGameTrack}` : ""}`}
              {...carouselProps}>
              {gameCards}
            </div>
          </div>
        ) : (
          <div className={zmm.mobileNoGames}>
            <Radio size={22} aria-hidden="true" />
            <div><strong>No games today.</strong>{nextGameDay && <p>{nextGameDay}</p>}</div>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className={`${zmm.desktopGameDayCarousel} ${styles.gameDay}`} aria-labelledby="zbowl-game-day">
      <div className={zmm.desktopGameDayHeading}>
        <div className={zmm.gameDayDateLine}>
          <GameDayDate id="zbowl-game-day" label={day.label} />
          {entryCutoff}
        </div>
        <div className={zmm.desktopGameDayControls}>
          <span>{gameCount}</span>
          {multipleGames && <>
            <button type="button" aria-label="Show earlier games" onClick={() => scroll(-1)}><ChevronLeft size={19} aria-hidden="true" /></button>
            <button type="button" aria-label="Show later games" onClick={() => scroll(1)}><ChevronRight size={19} aria-hidden="true" /></button>
          </>}
        </div>
      </div>
      {day.games.length > 0 ? (
        <div
          className={`${zmm.desktopGameDayTrack} ${styles.gameDayTrack}`}
          ref={track}
          key={day.label}
          {...carouselProps}
        >
          {gameCards}
        </div>
      ) : (
        <div className={zmm.desktopGameDayEmpty}>
          <strong>No games today.</strong>
          {nextGameDay && <span>{nextGameDay}</span>}
        </div>
      )}
    </section>
  );
}

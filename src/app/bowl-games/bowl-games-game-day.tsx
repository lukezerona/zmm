"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getZBowlNamedPlayoffRound, selectZBowlGameDay, type deriveZBowlBoard } from "@/lib/zbowl";
import zmm from "../zmm/march-madness.module.css";
import { BowlResultCard } from "./bowl-games-result-card";
import styles from "./bowl-games.module.css";

type Matchup = ReturnType<typeof deriveZBowlBoard>["board"][number];

export function BowlGamesGameDay({ matchups, entryCutoff }: { matchups: Matchup[]; entryCutoff?: ReactNode }) {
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
      left: direction * Math.max(carousel.clientWidth * 0.72, 260),
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }

  return (
    <section className={`${zmm.desktopGameDayCarousel} ${styles.gameDay}`} aria-labelledby="zbowl-game-day">
      <div className={zmm.desktopGameDayHeading}>
        <div>
          <span>GAME DAY</span>
          <div className={zmm.gameDayDateLine}>
            <h2 id="zbowl-game-day">{day.label}</h2>
            {entryCutoff}
          </div>
        </div>
        <div className={zmm.desktopGameDayControls}>
          <span>{day.games.length} {day.games.length === 1 ? "game" : "games"}</span>
          {day.games.length > 1 && <>
            <button type="button" aria-label="Show earlier games" onClick={() => scroll(-1)}><ChevronLeft size={19} aria-hidden="true" /></button>
            <button type="button" aria-label="Show later games" onClick={() => scroll(1)}><ChevronRight size={19} aria-hidden="true" /></button>
          </>}
        </div>
      </div>
      {day.games.length > 0 ? (
        <div className={`${zmm.desktopGameDayTrack} ${styles.gameDayTrack}`} ref={track} key={day.label}>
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

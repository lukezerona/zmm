"use client";

import { ChevronDown } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { BOWL_GAMES_PATH, MARCH_MADNESS_PATH } from "@/lib/tournament-navigation";
import { getBowlStartingEntryPath, getTournamentStartingPath, rememberTournamentSport, subscribeToTournamentStartingScreen } from "@/lib/tournament-preference";
import styles from "./game-branding.module.css";

const headerLogos = {
  "march-madness": {
    src: "/zmm-logo.png", alt: "Zerona March Madness", width: 855, height: 483,
    sizes: "(max-width: 760px) 96px, 108px",
  },
  "bowl-games": {
    src: "/zbowl-logo.png", alt: "Zerona Bowl Games", width: 1712, height: 667,
    sizes: "(max-width: 760px) 126px, 160px",
  },
} as const;

type GameId = keyof typeof headerLogos;

type GameOption = { id: GameId; label: string; href: string };

const games: readonly GameOption[] = [
  { id: "march-madness", label: "March Madness", href: MARCH_MADNESS_PATH },
  { id: "bowl-games", label: "Bowl Games", href: BOWL_GAMES_PATH },
];

export function ZeronaGamesLogo({ className }: { className?: string }) {
  return (
    <Image
      className={[styles.gamesLogo, className].filter(Boolean).join(" ")}
      src="/zerona-games-logo-v1.png"
      alt="Zerona Games"
      width={1920}
      height={819}
      sizes="(max-width: 500px) calc(100vw - 64px), 400px"
      loading="eager"
    />
  );
}

type HeaderBrandProps = {
  className?: string;
  canNavigateHome?: () => boolean;
};

export function ZmmHeaderBrand(props: HeaderBrandProps) {
  return <GameHeaderBrand {...props} activeGame="march-madness" />;
}

export function GameHeaderBrand({
  activeGame,
  className,
  canNavigateHome,
}: HeaderBrandProps & { activeGame: GameId }) {
  const isBowl = activeGame === "bowl-games";
  const { alt, ...image } = headerLogos[activeGame];
  useEffect(() => rememberTournamentSport(activeGame), [activeGame]);

  return (
    <div className={[styles.brand, className].filter(Boolean).join(" ")} data-game={activeGame}>
      <Link
        href={isBowl ? BOWL_GAMES_PATH : MARCH_MADNESS_PATH}
        aria-label={`${alt} home`}
        onNavigate={(event) => {
          if (canNavigateHome?.() === false) event.preventDefault();
        }}
      >
        <Image
          {...image}
          alt={alt}
          className={isBowl ? styles.bowlLogo : styles.zmmLogo}
          preload={!isBowl}
          loading={isBowl ? "eager" : undefined}
        />
      </Link>
      <GameSwitcher activeGame={activeGame} canNavigate={canNavigateHome} />
    </div>
  );
}

function GameSwitchLink({ game, canNavigate, onNavigate }: {
  game: GameOption;
  canNavigate?: () => boolean;
  onNavigate: () => void;
}) {
  const { id, href, label } = game;
  const subscribe = useCallback((onChange: () => void) => subscribeToTournamentStartingScreen(onChange, id), [id]);
  const getHref = useCallback(() => id === "bowl-games" ? getBowlStartingEntryPath() : getTournamentStartingPath(id), [id]);
  const startingHref = useSyncExternalStore(subscribe, getHref, () => href);

  return (
    <Link className={styles.option} href={startingHref} onNavigate={(event) => {
      if (canNavigate?.() === false) event.preventDefault();
      else onNavigate();
    }}>
      {label}
    </Link>
  );
}

function GameSwitcher({ activeGame, canNavigate }: { activeGame: GameId; canNavigate?: () => boolean }) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    function onOutsidePointer(event: PointerEvent) {
      if (event.target instanceof Node && !switcherRef.current?.contains(event.target)) {
        setOpen(false);
      }
    }

    document.addEventListener("pointerdown", onOutsidePointer);
    return () => document.removeEventListener("pointerdown", onOutsidePointer);
  }, [open]);

  return (
    <div
      className={styles.switcher}
      ref={switcherRef}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }}
    >
      <button
        className={styles.trigger}
        type="button"
        ref={triggerRef}
        aria-label="Switch games"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
      >
        <ChevronDown size={18} aria-hidden="true" />
      </button>
      <nav id={panelId} className={styles.panel} aria-label="Games" hidden={!open}>
        <ul className={styles.options}>
          {games.map((game) => (
            <li key={game.id}>
              {game.id === activeGame ? (
                <span className={`${styles.option} ${styles.activeGame}`} aria-current="true">
                  {game.label}
                </span>
              ) : (
                <GameSwitchLink game={game} canNavigate={canNavigate} onNavigate={() => setOpen(false)} />
              )}
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

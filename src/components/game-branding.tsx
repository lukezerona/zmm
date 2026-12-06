"use client";

import { ChevronDown } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { MARCH_MADNESS_PATH } from "@/lib/tournament-navigation";
import styles from "./game-branding.module.css";

const games: readonly { id: string; label: string; href?: string }[] = [
  { id: "march-madness", label: "March Madness", href: MARCH_MADNESS_PATH },
  { id: "bowl-games", label: "Bowl Games" },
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

export function ZmmHeaderBrand({
  className,
  canNavigateHome,
}: {
  className?: string;
  canNavigateHome?: () => boolean;
}) {
  return (
    <div className={[styles.brand, className].filter(Boolean).join(" ")}>
      <Link
        href={MARCH_MADNESS_PATH}
        aria-label="Zerona March Madness home"
        onNavigate={(event) => {
          if (canNavigateHome?.() === false) event.preventDefault();
        }}
      >
        <Image
          src="/zmm-logo.png"
          alt="Zerona March Madness"
          width={855}
          height={483}
          priority
        />
      </Link>
      <GameSwitcher />
    </div>
  );
}

export function GameSwitcher({
  activeGame = "march-madness",
}: {
  activeGame?: string;
}) {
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
          {games.map(({ id, label, href }) => (
            <li key={id}>
              {id === activeGame ? (
                <span className={`${styles.option} ${styles.activeGame}`} aria-current="true">
                  {label}
                </span>
              ) : href ? (
                <Link className={styles.option} href={href} onClick={() => setOpen(false)}>
                  {label}
                </Link>
              ) : (
                <button className={styles.option} type="button" disabled>
                  {label}
                </button>
              )}
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

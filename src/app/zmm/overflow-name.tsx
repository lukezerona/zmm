"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./overflow-name.module.css";

const MIN_READABLE_WIDTH = 40;
const measureByViewport = new WeakMap<Element, () => void>();
let resizeObserver: ResizeObserver | undefined;

function observeWidth(viewport: HTMLElement, measure: () => void) {
  resizeObserver ??= new ResizeObserver((entries) => {
    for (const { target } of entries) measureByViewport.get(target)?.();
  });

  measureByViewport.set(viewport, measure);
  resizeObserver.observe(viewport);

  return () => {
    resizeObserver?.unobserve(viewport);
    measureByViewport.delete(viewport);
  };
}

export function OverflowName({
  text,
  autoScrollOnMobile = false,
  revealOnPress = false,
  tabStop = true,
}: {
  text: string;
  autoScrollOnMobile?: boolean;
  revealOnPress?: boolean;
  tabStop?: boolean;
}) {
  const viewportRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [{ distance, compact }, setOverflow] = useState({
    distance: 0,
    compact: false,
  });
  const [hint, setHint] = useState<CSSProperties | null>(null);
  const [pressReveal, setPressReveal] = useState(false);

  useEffect(() => {
    const viewport = viewportRef.current;
    const label = textRef.current;
    if (!viewport || !label) return;

    function measure() {
      if (!viewport || !label) return;
      // Width is stable during translation; retain fractional pixels at the clip edge.
      const width = viewport.getBoundingClientRect().width;
      const distance = Math.max(
        0,
        Math.ceil(label.getBoundingClientRect().width - width),
      );
      const compact = distance > 0 && width < MIN_READABLE_WIDTH;
      setOverflow((previous) =>
        previous.distance === distance && previous.compact === compact
          ? previous
          : { distance, compact },
      );
    }

    const stopObserving = observeWidth(viewport, measure);
    let active = true;
    void document.fonts.ready.then(() => {
      if (active) measure();
    });

    return () => {
      active = false;
      stopObserving();
    };
  }, [text]);

  useEffect(() => {
    if (!hint) return;

    const dismiss = () => setHint(null);
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("keydown", handleKey);
    };
  }, [hint]);

  function showHint(viewport: HTMLSpanElement) {
    if (!compact && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const rect = viewport.getBoundingClientRect();
    const availableWidth = document.documentElement.clientWidth;
    const maxWidth = Math.min(280, availableWidth - 16);
    const width = Math.min((textRef.current?.offsetWidth ?? 0) + 24, maxWidth);
    const above = rect.top > 64;

    setHint({
      left: Math.max(8, Math.min(rect.left, availableWidth - width - 8)),
      maxWidth,
      top: above ? rect.top - 6 : rect.bottom + 6,
      transform: above ? "translateY(-100%)" : undefined,
    });
  }

  const clipped = distance > 0;
  const pressable = revealOnPress && clipped;

  function revealLabel(viewport: HTMLSpanElement) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      showHint(viewport);
    } else {
      setPressReveal(true);
    }
  }

  return (
    <span
      ref={viewportRef}
      className={styles.viewport}
      data-clipped={clipped || undefined}
      data-auto-scroll-mobile={autoScrollOnMobile || undefined}
      data-overflow-compact={compact || undefined}
      data-press-reveal={pressable && pressReveal ? true : undefined}
      role={pressable ? "button" : undefined}
      tabIndex={clipped && tabStop ? 0 : undefined}
      title={clipped && !compact ? text : undefined}
      onClick={pressable ? (event) => revealLabel(event.currentTarget) : undefined}
      onKeyDown={pressable ? (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          revealLabel(event.currentTarget);
        }
      } : undefined}
      onPointerEnter={clipped ? (event) => {
        if (event.pointerType !== "touch") showHint(event.currentTarget);
      } : undefined}
      onPointerLeave={clipped ? (event) => {
        if (!event.currentTarget.matches(":focus-visible")) setHint(null);
      } : undefined}
      onFocus={clipped ? (event) => {
        if (event.currentTarget.matches(":focus-visible")) {
          showHint(event.currentTarget);
        }
      } : undefined}
      onBlur={clipped ? (event) => {
        if (!event.currentTarget.matches(":hover")) setHint(null);
      } : undefined}
      style={
        clipped
          ? ({
              "--name-scroll-offset": `${-distance}px`,
              "--name-scroll-duration": `${Math.max(1.6, distance / 22)}s`,
            } as CSSProperties)
          : undefined
      }
    >
      <span
        ref={textRef}
        className={styles.text}
        onAnimationEnd={pressReveal ? () => setPressReveal(false) : undefined}
      >
        {text}
      </span>
      {hint && clipped
        ? createPortal(
            <span className={styles.fullNameHint} style={hint} aria-hidden="true">
              {text}
            </span>,
            document.body,
          )
        : null}
    </span>
  );
}

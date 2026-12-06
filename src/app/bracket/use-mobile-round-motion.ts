"use client";

import { useLayoutEffect, useRef, useState } from "react";

type RoundRole = "current" | "preview";
type RoundTransition = {
  fromIndex: number;
  toIndex: number;
  direction: -1 | 1;
  shared: boolean;
};

const SHARED_DURATION = 560;
const SLIDE_DURATION = 430;
const EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

function roundParts(container: HTMLElement, role: RoundRole) {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      `[data-mobile-role="${role}"][data-matchup-id], ` +
        `[data-mobile-detail-role="${role}"][data-mobile-detail-id]`,
    ),
    (element) => {
      const key = element.dataset.mobileDetailId
        ? `detail:${element.dataset.mobileDetailId}`
        : `matchup:${element.dataset.matchupId}`;
      return { element, key };
    },
  );
}

export function useMobileRoundMotion(roundCount: number) {
  const [activeRoundIndex, setActiveRoundIndex] = useState(0);
  const [roundTransition, setRoundTransition] =
    useState<RoundTransition | null>(null);
  const roundViewport = useRef<HTMLDivElement>(null);
  const outgoingRound =
    useRef<{ rects: Map<string, DOMRect>; height: number } | null>(null);

  function showRound(targetIndex: number) {
    const nextIndex = Math.min(roundCount - 1, Math.max(0, targetIndex));
    if (nextIndex === activeRoundIndex || roundTransition) return;

    const viewport = roundViewport.current;
    if (
      !viewport ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      setActiveRoundIndex(nextIndex);
      return;
    }

    const direction = nextIndex > activeRoundIndex ? 1 : -1;
    const shared = Math.abs(nextIndex - activeRoundIndex) === 1;
    const sourceRole = direction === 1 ? "preview" : "current";
    outgoingRound.current = shared
      ? {
          rects: new Map(
            roundParts(viewport, sourceRole).map(({ key, element }) => [
              key,
              element.getBoundingClientRect(),
            ]),
          ),
          height: viewport.getBoundingClientRect().height,
        }
      : null;

    setRoundTransition({
      fromIndex: activeRoundIndex,
      toIndex: nextIndex,
      direction,
      shared,
    });
    setActiveRoundIndex(nextIndex);
  }

  function finishRoundTransition() {
    setRoundTransition((current) =>
      current === roundTransition ? null : current,
    );
  }

  useLayoutEffect(() => {
    if (!roundTransition) return;

    const viewport = roundViewport.current;
    const outgoing = outgoingRound.current;
    const incoming = viewport?.querySelector<HTMLElement>(
      '[data-mobile-panel="incoming"]',
    );
    const animations: Animation[] = [];
    if (roundTransition.shared && outgoing && viewport && incoming) {
      const targetRole = roundTransition.direction === 1 ? "current" : "preview";
      const incomingHeight = incoming.getBoundingClientRect().height;
      // Read the destination positions before moving any of the shared cards.
      const positions = roundParts(incoming, targetRole).flatMap(
        ({ key, element }) => {
          const start = outgoing.rects.get(key);
          if (!start) return [];
          const end = element.getBoundingClientRect();
          return [{ element, dx: start.left - end.left, dy: start.top - end.top }];
        },
      );

      for (const { element, dx, dy } of positions) {
        animations.push(
          element.animate(
            [
              { transform: `translate(${dx}px, ${dy}px)` },
              { transform: "translate(0, 0)" },
            ],
            { duration: SHARED_DURATION, easing: EASING, fill: "both" },
          ),
        );
      }

      viewport.style.height = `${outgoing.height}px`;
      viewport.getBoundingClientRect();
      viewport.style.height = `${incomingHeight}px`;
    }

    const timeout = window.setTimeout(
      () =>
        setRoundTransition((current) =>
          current === roundTransition ? null : current,
        ),
      (roundTransition.shared ? SHARED_DURATION : SLIDE_DURATION) + 20,
    );

    return () => {
      window.clearTimeout(timeout);
      animations.forEach((animation) => animation.cancel());
      if (viewport) viewport.style.height = "";
    };
  }, [roundTransition]);

  return {
    activeRoundIndex,
    roundTransition,
    roundViewport,
    showRound,
    moveRound: (direction: -1 | 1) => showRound(activeRoundIndex + direction),
    finishRoundTransition,
  };
}

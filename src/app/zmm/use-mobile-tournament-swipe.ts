import { useCallback, useLayoutEffect, useRef, type PointerEvent } from "react";

export const MOBILE_TOURNAMENT_TABS = [
  ["games", "Games"],
  ["leaderboard", "Leaderboard"],
  ["bracket", "Bracket"],
] as const;

export type MobileTournamentView = (typeof MOBILE_TOURNAMENT_TABS)[number][0];

type Drag<View extends string> = {
  id: number;
  x: number;
  y: number;
  width: number;
  round: HTMLElement | null;
  slide?: { view: View; side: 1 | -1; distance: number; scrollTop: number };
};

const SETTLE_MS = 220;

export function useMobileTournamentSwipe<View extends string>({
  tabs,
  activeView,
  onSwipe,
  nestedCarouselSelector,
  keepWorkspacePosition = false,
}: {
  tabs: readonly (readonly [View, string])[];
  activeView: View;
  onSwipe: (view: View) => void;
  nestedCarouselSelector?: string;
  keepWorkspacePosition?: boolean;
}) {
  const workspaceRef = useRef<HTMLElement>(null);
  const tabBarRef = useRef<HTMLElement>(null);
  const dragRef = useRef<Drag<View> | null>(null);
  const previewRef = useRef<HTMLElement | null>(null);
  const settleTimer = useRef<number | null>(null);
  const removeSettleListener = useRef<(() => void) | null>(null);
  const pendingSwipe = useRef<{ view: View; scrollTop: number } | null>(null);

  const stopSettling = useCallback(() => {
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    settleTimer.current = null;
    removeSettleListener.current?.();
    removeSettleListener.current = null;
  }, []);

  const resetSwipe = useCallback(() => {
    stopSettling();
    dragRef.current = null;
    pendingSwipe.current = null;
    previewRef.current?.removeAttribute("data-tournament-swipe-preview");
    previewRef.current = null;
    const workspace = workspaceRef.current;
    workspace?.removeAttribute("data-tournament-swiping");
    workspace?.style.removeProperty("--tournament-swipe-x");
    workspace?.style.removeProperty("--tournament-swipe-side");
    workspace?.style.removeProperty("--tournament-swipe-top");
    workspace?.style.removeProperty("--tournament-swipe-duration");
  }, [stopSettling]);

  useLayoutEffect(() => resetSwipe, [resetSwipe]);

  useLayoutEffect(() => {
    const swipe = pendingSwipe.current;
    if (swipe?.view !== activeView) return;
    // Keep the incoming panel visible until the new tab is committed. Then
    // restore normal layout and scroll before the browser can paint either.
    resetSwipe();
    window.scrollTo({ top: swipe.scrollTop, behavior: "instant" });
  }, [activeView, resetSwipe]);

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    const target = event.target;
    const workspace = workspaceRef.current;
    if (
      !event.isPrimary || event.button !== 0 || !workspace ||
      settleTimer.current !== null || pendingSwipe.current !== null || !(target instanceof Element) ||
      target.closest("input, textarea, [contenteditable]") ||
      (target.closest("select") && (
        event.pointerType !== "touch" || !target.closest("[data-tournament-swipe-select]")
      )) ||
      (nestedCarouselSelector && target.closest(nestedCarouselSelector))
    ) return;

    dragRef.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      width: workspace.getBoundingClientRect().width,
      round: target.closest("[data-tournament-round-swipes]"),
    };
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    const workspace = workspaceRef.current;
    if (!drag || drag.id !== event.pointerId || !workspace) return;

    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.slide) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;
      if (Math.abs(dx) <= Math.abs(dy) * 1.25) {
        dragRef.current = null;
        return;
      }

      const side = dx < 0 ? 1 : -1;
      const roundSwipes = drag.round?.dataset.tournamentRoundSwipes;
      const roundOwnsSwipe = roundSwipes?.includes(side === 1 ? "next" : "previous");
      const index = tabs.findIndex(([view]) => view === activeView);
      const view = tabs[index + side]?.[0];
      const preview = view && workspace.querySelector<HTMLElement>(
        `[data-tournament-swipe-panel="${view}"]`,
      );
      if (roundOwnsSwipe || !view || !preview) {
        dragRef.current = null;
        return;
      }

      const paddingTop = Number.parseFloat(getComputedStyle(workspace).paddingTop) || 0;
      const stickyBottom = tabBarRef.current?.getBoundingClientRect().bottom ?? 0;
      const workspaceTop = workspace.getBoundingClientRect().top;
      const scrollOffset = Math.max(0, stickyBottom - workspaceTop);
      workspace.style.setProperty("--tournament-swipe-top", `${paddingTop + scrollOffset}px`);
      workspace.style.setProperty("--tournament-swipe-side", String(side));
      workspace.setAttribute("data-tournament-swiping", "");
      preview.setAttribute("data-tournament-swipe-preview", "");
      previewRef.current = preview;
      drag.slide = {
        view,
        side,
        distance: 0,
        scrollTop: keepWorkspacePosition ? Math.max(0, window.scrollY - scrollOffset) : 0,
      };
      // Only capture after committing to horizontal motion, so taps and scroll still work.
      event.currentTarget.setPointerCapture(event.pointerId);
    }

    drag.slide.distance = Math.min(drag.width, Math.max(0, -dx * drag.slide.side));
    workspace.style.setProperty("--tournament-swipe-x", `${-drag.slide.side * drag.slide.distance}px`);
  }

  function onPointerUp(event: PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    dragRef.current = null;
    const workspace = workspaceRef.current;
    const slide = drag.slide;
    if (!workspace || !slide) return;

    const commit = slide.distance >= Math.min(76, drag.width * 0.22);
    const finish = () => {
      if (!commit) {
        resetSwipe();
        return;
      }
      stopSettling();
      pendingSwipe.current = slide;
      onSwipe(slide.view);
    };
    const destination = commit ? drag.width : 0;
    if (
      Math.abs(slide.distance - destination) < 0.5 ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      finish();
      return;
    }

    const animatedPanel = commit
      ? previewRef.current
      : workspace.querySelector("[data-tournament-swipe-active]");
    const onTransitionEnd = (transition: TransitionEvent) => {
      if (transition.target === animatedPanel && transition.propertyName === "transform") finish();
    };
    workspace.addEventListener("transitionend", onTransitionEnd);
    removeSettleListener.current = () => workspace.removeEventListener("transitionend", onTransitionEnd);
    workspace.style.setProperty("--tournament-swipe-duration", `${SETTLE_MS}ms`);
    workspace.style.setProperty("--tournament-swipe-x", `${-slide.side * destination}px`);
    settleTimer.current = window.setTimeout(finish, SETTLE_MS + 120);
  }

  function onPointerCancel(event: PointerEvent<HTMLElement>) {
    if (dragRef.current?.id === event.pointerId) resetSwipe();
  }

  return {
    workspaceRef,
    tabBarRef,
    resetSwipe,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel },
  };
}

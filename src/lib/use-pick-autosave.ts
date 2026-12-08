"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

const AUTOSAVE_DELAY_MS = 1_000;
const CUTOFF_HEAD_START_MS = 500;

export function usePickEdits() {
  const latest = useRef(0);
  const [revision, setRevision] = useState(0);
  function markEdited() {
    latest.current += 1;
    setRevision(latest.current);
  }
  return { revision, latest, markEdited };
}

export function usePickAutosave({
  enabled,
  revision,
  deadline,
  save,
}: {
  enabled: boolean;
  revision: number;
  deadline: string | null;
  save: () => Promise<void>;
}) {
  const lastAttempt = useRef<number | null>(null);
  const activeWrite = useRef(false);
  const run = useEffectEvent((scheduledRevision: number) => {
    if (enabled && scheduledRevision === revision) void save();
  });

  useEffect(() => {
    if (!enabled || activeWrite.current || lastAttempt.current === revision) return;
    const cutoff = deadline ? Date.parse(deadline) : Number.POSITIVE_INFINITY;
    const remaining = cutoff - Date.now();
    if (!(remaining > 0)) return;
    const delay = Math.max(0, Math.min(AUTOSAVE_DELAY_MS, remaining - CUTOFF_HEAD_START_MS));
    const timer = window.setTimeout(() => {
      if (Date.now() < cutoff) run(revision);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [enabled, revision, deadline]);

  return {
    begin() {
      if (activeWrite.current) return false;
      activeWrite.current = true;
      lastAttempt.current = revision;
      return true;
    },
    end() {
      activeWrite.current = false;
    },
  };
}

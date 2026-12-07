"use client";

import { Clock3, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { formatEntryCountdown } from "@/lib/entry-countdown";
import styles from "./entry-deadline-countdown.module.css";

const URGENT_WINDOW_MS = 24 * 60 * 60 * 1_000;

export default function EntryDeadlineCountdown({ deadline, onExpire }: {
  deadline: string;
  onExpire?: () => void;
}) {
  const expiresAt = Date.parse(deadline);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!Number.isFinite(expiresAt)) return;
    let timer: number;

    function scheduleTick(milliseconds: number) {
      timer = window.setTimeout(tick, milliseconds % 1_000 || 1_000);
    }

    function tick() {
      window.clearTimeout(timer);
      const now = Date.now();
      setNow(now);
      const remaining = expiresAt - now;
      if (remaining > 0) {
        scheduleTick(remaining);
      } else {
        document.removeEventListener("visibilitychange", tick);
        onExpire?.();
      }
    }

    const remaining = expiresAt - Date.now();
    if (remaining > 0) {
      scheduleTick(remaining);
      document.addEventListener("visibilitychange", tick);
    } else {
      timer = window.setTimeout(tick, 0);
    }

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [expiresAt, onExpire]);

  const remaining = expiresAt - now;
  if (!Number.isFinite(remaining) || remaining <= 0) return null;

  const urgent = remaining < URGENT_WINDOW_MS;
  const Icon = urgent ? TriangleAlert : Clock3;
  return (
    <time className={styles.countdown} dateTime={deadline} data-urgent={urgent}>
      <Icon size={15} aria-hidden="true" />
      <span>Entries lock in</span>
      <strong>{formatEntryCountdown(remaining)}</strong>
    </time>
  );
}

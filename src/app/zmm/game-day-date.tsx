"use client";

import { useLayoutEffect, useRef } from "react";
import styles from "./march-madness.module.css";

export function GameDayDate({ label, as: Heading = "h2", id }: {
  label: string;
  as?: "h1" | "h2";
  id?: string;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const heading = headingRef.current;
    const measure = measureRef.current;
    const text = textRef.current;
    if (!heading || !measure || !text) return;

    const fitDate = () => {
      const available = heading.getBoundingClientRect().width;
      const natural = measure.getBoundingClientRect().width;
      if (available <= 0 || natural <= 0) return;

      text.style.fontSize = natural > available ? `${available / natural}em` : "";
    };

    fitDate();
    const observer = new ResizeObserver(fitDate);
    observer.observe(heading);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [Heading, label]);

  return (
    <Heading id={id} ref={headingRef}>
      <span ref={measureRef} className={styles.gameDayDateMeasure} aria-hidden="true">{label}</span>
      <span ref={textRef} className={styles.gameDayDateText}>{label}</span>
    </Heading>
  );
}

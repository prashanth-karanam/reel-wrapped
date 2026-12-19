import { useEffect, useRef, useState } from 'react';

interface AnimatedNumberProps {
  value: number;
  /** Formats the number while it counts up. Defaults to en-US thousands. */
  format?: (n: number) => string;
  className?: string;
  durationMs?: number;
}

function defaultFormat(n: number): string {
  return new Intl.NumberFormat('en-US').format(Math.round(n));
}

/**
 * Counts up (or down) to a new value with a short ease-out animation.
 * The first render starts at 0 so a fresh import visibly climbs to its total.
 * Falls back to the plain value when the user prefers reduced motion.
 */
export function AnimatedNumber({
  value,
  format = defaultFormat,
  className = '',
  durationMs = 340,
}: AnimatedNumberProps) {
  const safeValue = Number.isFinite(value) ? Math.round(value) : 0;
  const [display, setDisplay] = useState(0);
  const fromRef = useRef(0);
  const displayRef = useRef(0);

  useEffect(() => {
    const reduce =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = fromRef.current;
    if (reduce || from === safeValue) {
      fromRef.current = safeValue;
      displayRef.current = safeValue;
      setDisplay(safeValue);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const diff = safeValue - from;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = Math.round(from + diff * eased);
      displayRef.current = next;
      setDisplay(next);
      if (t < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        fromRef.current = safeValue;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      fromRef.current = displayRef.current;
    };
  }, [safeValue, durationMs]);

  return (
    <span className={className} aria-label={format(safeValue)}>
      {format(display)}
    </span>
  );
}

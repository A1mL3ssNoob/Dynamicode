import { useEffect, useState } from 'react';

/**
 * Live ticking elapsed seconds timer (0.1s resolution) while `active` is true.
 * Automatically resets to 0 when inactive and cleans up its interval on unmount.
 */
export function useElapsedSeconds(active: boolean): number {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!active) {
      setElapsed(0);
      return;
    }
    const startedAt = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => {
      setElapsed((Date.now() - startedAt) / 1000);
    }, 100);
    return () => window.clearInterval(timer);
  }, [active]);

  return elapsed;
}

export function formatElapsed(seconds: number): string {
  if (seconds < 10) {
    return `${seconds.toFixed(1)}s`;
  }
  return `${Math.round(seconds)}s`;
}

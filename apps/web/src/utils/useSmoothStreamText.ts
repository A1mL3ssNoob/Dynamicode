import { useEffect, useRef, useState } from 'react';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Smoothly reveals streaming text at 60/120/144Hz via `requestAnimationFrame`,
 * adapting catch-up speed to buffer backlog while staying UTF-16 surrogate-pair safe.
 *
 * When `active === false` (or `prefers-reduced-motion: reduce` is enabled),
 * returns `targetText` immediately with zero lag.
 */
export function useSmoothStreamText(targetText: string, active: boolean): string {
  const reducedMotion = prefersReducedMotion();
  const [displayedLen, setDisplayedLen] = useState<number>(() =>
    active && !reducedMotion ? 0 : targetText.length,
  );

  const displayedLenRef = useRef<number>(displayedLen);
  const lastPrefixRef = useRef<string>(
    active && !reducedMotion ? '' : targetText,
  );
  const targetRef = useRef<string>(targetText);
  const rafRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number>(0);

  targetRef.current = targetText;

  // Detect non-append reset (new turn / session switch) synchronously during render
  const currentPrefix = lastPrefixRef.current;
  const isReset =
    active &&
    !reducedMotion &&
    currentPrefix.length > 0 &&
    !targetText.startsWith(currentPrefix);

  useEffect(() => {
    const cancel = () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastFrameTsRef.current = 0;
    };

    if (!active || reducedMotion) {
      cancel();
      displayedLenRef.current = targetText.length;
      lastPrefixRef.current = targetText;
      setDisplayedLen(targetText.length);
      return;
    }

    // Reset if text switched to a new turn that doesn't extend previous prefix
    if (
      lastPrefixRef.current.length > 0 &&
      !targetText.startsWith(lastPrefixRef.current)
    ) {
      displayedLenRef.current = 0;
      lastPrefixRef.current = '';
      setDisplayedLen(0);
    }

    if (displayedLenRef.current >= targetText.length) {
      cancel();
      if (displayedLenRef.current > targetText.length) {
        displayedLenRef.current = targetText.length;
        lastPrefixRef.current = targetText;
        setDisplayedLen(targetText.length);
      }
      return;
    }

    if (rafRef.current !== null) return;

    const tick = (now: number) => {
      rafRef.current = null;
      const target = targetRef.current;
      const cur = displayedLenRef.current;

      if (cur >= target.length) {
        lastFrameTsRef.current = 0;
        return;
      }

      const prevTs = lastFrameTsRef.current || now - 16.67;
      lastFrameTsRef.current = now;
      const dt = Math.min(64, Math.max(4, now - prevTs));
      const frameScale = dt / 16.67;

      const backlog = target.length - cur;
      const baseStep =
        backlog > 400
          ? Math.ceil(backlog * 0.45)
          : Math.max(2, Math.ceil(backlog * 0.22));
      const step = Math.max(1, Math.round(baseStep * frameScale));

      let nextLen = Math.min(target.length, cur + step);
      // Never split a UTF-16 surrogate pair
      if (nextLen > 0 && nextLen < target.length) {
        const code = target.charCodeAt(nextLen - 1);
        if (code >= 0xd800 && code <= 0xdbff) {
          nextLen += 1;
        }
      }

      displayedLenRef.current = nextLen;
      lastPrefixRef.current = target.slice(0, nextLen);
      setDisplayedLen(nextLen);

      if (nextLen < target.length) {
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        lastFrameTsRef.current = 0;
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);

    return () => {
      // Keep running across incremental targetText updates; only clean up on unmount or deactivation
    };
  }, [targetText, active, reducedMotion]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  if (!active || reducedMotion) {
    return targetText;
  }

  if (isReset) {
    return '';
  }

  const clamped = Math.min(displayedLen, targetText.length);
  return clamped >= targetText.length ? targetText : targetText.slice(0, clamped);
}

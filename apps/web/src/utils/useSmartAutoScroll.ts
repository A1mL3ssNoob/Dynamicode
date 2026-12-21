import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export interface SmartAutoScrollResult {
  showScrollToBottom: boolean;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  pinToBottom: () => void;
}

const RELEASE_THRESHOLD_PX = 40;
const REARM_THRESHOLD_PX = 24;
const SHOW_BUTTON_DEBOUNCE_MS = 150;

/**
 * Smart timeline auto-scroll hook modeled on T3 Code's `useTimelineFollow`.
 *
 * - Starts pinned to bottom on mount and whenever `resetKey` (sessionId/channelId) changes.
 * - Releases follow immediately if the user scrolls up (> 40px from bottom) and shows
 *   `showScrollToBottom` after a 150ms debounce to avoid flicker during streaming layout shifts.
 * - Re-arms follow when the user scrolls back within <= 24px of bottom, or calls `pinToBottom()`.
 */
export function useSmartAutoScroll(
  scrollRef: RefObject<HTMLElement | null>,
  triggerKey: string | number,
  resetKey: string | number,
): SmartAutoScrollResult {
  const isFollowingRef = useRef<boolean>(true);
  const debounceTimerRef = useRef<number | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState<boolean>(false);

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = 'smooth') => {
      const el = scrollRef.current;
      clearDebounce();
      isFollowingRef.current = true;
      setShowScrollToBottom(false);
      if (!el) return;
      el.scrollTo({ top: el.scrollHeight, behavior });
    },
    [clearDebounce, scrollRef],
  );

  const pinToBottom = useCallback(() => {
    const el = scrollRef.current;
    clearDebounce();
    isFollowingRef.current = true;
    setShowScrollToBottom(false);
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [clearDebounce, scrollRef]);

  // Reset follow state whenever active session / channel changes
  useEffect(() => {
    clearDebounce();
    isFollowingRef.current = true;
    setShowScrollToBottom(false);
    const raf = window.requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [clearDebounce, resetKey, scrollRef]);

  // Follow content updates only while pinned
  useEffect(() => {
    if (!isFollowingRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const raf = window.requestAnimationFrame(() => {
      if (isFollowingRef.current && scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [triggerKey, scrollRef]);

  // Track user scroll/wheel/touch interactions
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const evaluatePosition = () => {
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distanceFromBottom <= REARM_THRESHOLD_PX) {
        isFollowingRef.current = true;
        clearDebounce();
        setShowScrollToBottom(false);
      } else if (distanceFromBottom > RELEASE_THRESHOLD_PX) {
        isFollowingRef.current = false;
        if (debounceTimerRef.current === null) {
          debounceTimerRef.current = window.setTimeout(() => {
            debounceTimerRef.current = null;
            const current = scrollRef.current;
            if (!current) return;
            const dist = current.scrollHeight - current.scrollTop - current.clientHeight;
            if (!isFollowingRef.current && dist > RELEASE_THRESHOLD_PX) {
              setShowScrollToBottom(true);
            }
          }, SHOW_BUTTON_DEBOUNCE_MS);
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) {
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (dist > RELEASE_THRESHOLD_PX) {
          isFollowingRef.current = false;
        }
      }
    };

    el.addEventListener('scroll', evaluatePosition, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchmove', evaluatePosition, { passive: true });
    return () => {
      el.removeEventListener('scroll', evaluatePosition);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchmove', evaluatePosition);
      clearDebounce();
    };
  }, [clearDebounce, resetKey, scrollRef]);

  return { showScrollToBottom, scrollToBottom, pinToBottom };
}

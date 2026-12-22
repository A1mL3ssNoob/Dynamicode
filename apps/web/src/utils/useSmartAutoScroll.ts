import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export interface SmartAutoScrollResult {
  showScrollToBottom: boolean;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  pinToBottom: () => void;
  /** Call before jumping to a place in the conversation: the user wants to read there */
  release: () => void;
}

const BOTTOM_PX = 24;
const SHOW_BUTTON_PX = 40;
/** A wheel or touch keeps the view moving for a moment after the last input */
const USER_SCROLL_MS = 400;
const JUMP_MS = 1200;

/**
 * Keeps a conversation at its latest line. Only the user can stop that, by scrolling away from the
 * bottom; content that grows, however fast, never does. Being at the bottom again resumes it.
 */
export function useSmartAutoScroll(
  scrollRef: RefObject<HTMLElement | null>,
  resetKey: string | number,
): SmartAutoScrollResult {
  const followingRef = useRef(true);
  const userUntilRef = useRef(0);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  const pinToBottom = useCallback(() => {
    followingRef.current = true;
    setShowScrollToBottom(false);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scrollRef]);

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = 'smooth') => {
      followingRef.current = true;
      setShowScrollToBottom(false);
      const el = scrollRef.current;
      el?.scrollTo({ top: el.scrollHeight, behavior });
    },
    [scrollRef],
  );

  const release = useCallback(() => {
    followingRef.current = false;
    userUntilRef.current = Date.now() + JUMP_MS;
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    pinToBottom();

    const distance = (): number => el.scrollHeight - el.scrollTop - el.clientHeight;
    const byUser = (): void => {
      userUntilRef.current = Date.now() + USER_SCROLL_MS;
    };
    const onPointerDown = (e: PointerEvent): void => {
      // On the scrollbar, which lies outside the content box
      if (e.target === el && e.offsetX >= el.clientWidth) userUntilRef.current = Infinity;
    };
    const onPointerUp = (): void => {
      if (userUntilRef.current === Infinity) byUser();
    };
    const onScroll = (): void => {
      const away = distance();
      if (away <= BOTTOM_PX) followingRef.current = true;
      else if (Date.now() < userUntilRef.current) followingRef.current = false;
      setShowScrollToBottom(!followingRef.current && away > SHOW_BUTTON_PX);
    };

    const onResize = (): void => {
      if (followingRef.current) el.scrollTop = el.scrollHeight;
      else setShowScrollToBottom(distance() > SHOW_BUTTON_PX);
    };
    const sizes = new ResizeObserver(onResize);
    const observe = (): void => {
      sizes.disconnect();
      sizes.observe(el);
      for (const child of Array.from(el.children)) sizes.observe(child);
    };
    observe();
    const children = new MutationObserver(observe);
    children.observe(el, { childList: true });

    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', byUser, { passive: true });
    el.addEventListener('touchmove', byUser, { passive: true });
    el.addEventListener('keydown', byUser);
    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      sizes.disconnect();
      children.disconnect();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', byUser);
      el.removeEventListener('touchmove', byUser);
      el.removeEventListener('keydown', byUser);
      el.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [pinToBottom, resetKey, scrollRef]);

  return { showScrollToBottom, scrollToBottom, pinToBottom, release };
}

import React, { useEffect, useState } from 'react';
import type { TranscriptItem } from '@dynamic/protocol';

export interface JumpScrubberProps {
  sessionId: string;
  items: TranscriptItem[];
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onJump: () => void;
}

/**
 * Right-edge jump scrubber aligned to the transcript content column (`.scrub` in views.css).
 * One tick per user message; active tick is darker; hover elongates tick and shows preview card
 * on the left; click smoothly scrolls to the target turn and flashes a highlight ring.
 */
export const JumpScrubber: React.FC<JumpScrubberProps> = ({
  sessionId,
  items,
  scrollRef,
  onJump,
}) => {
  const userInputs = items.filter((x): x is Extract<TranscriptItem, { k: 'user' }> => x.k === 'user');
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc || userInputs.length < 2) return;

    const updateActive = () => {
      const scRect = sc.getBoundingClientRect();
      const msgs = Array.from(sc.querySelectorAll<HTMLElement>('.tr-user[data-u]'));
      let cur = 0;
      msgs.forEach((m, i) => {
        const relTop = sc.scrollTop + (m.getBoundingClientRect().top - scRect.top);
        if (relTop <= sc.scrollTop + 80) cur = i;
      });
      setActiveIdx(cur);
    };

    updateActive();
    sc.addEventListener('scroll', updateActive, { passive: true });
    return () => sc.removeEventListener('scroll', updateActive);
  }, [scrollRef, sessionId, userInputs.length]);

  if (userInputs.length < 2) return null;

  const jumpTo = (index: number) => {
    const sc = scrollRef.current;
    if (!sc) return;
    const target = sc.querySelector<HTMLElement>(`.tr-user[data-u="${index}"]`);
    if (!target) return;
    const scRect = sc.getBoundingClientRect();
    onJump();
    const targetTop = sc.scrollTop + (target.getBoundingClientRect().top - scRect.top) - 16;
    sc.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    target.classList.remove('flash');
    void target.offsetWidth;
    target.classList.add('flash');
    setActiveIdx(index);
  };

  return (
    <div className="scrub" data-sid={sessionId} aria-label="对话跳转条">
      {userInputs.map((msg, i) => (
        <button
          key={msg.id}
          type="button"
          className={`scrub-tick ${activeIdx === i ? 'on' : ''}`}
          aria-label={msg.text}
          onClick={() => jumpTo(i)}
        >
          <i />
          <span className="scrub-tip">{msg.text}</span>
        </button>
      ))}
    </div>
  );
};

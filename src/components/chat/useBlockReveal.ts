import { useEffect, useRef, useState } from "react";
import { STREAM_BLOCK_FADE_MS, STREAM_BLOCK_INTERVAL_MS } from "../../lib/stream-block";

export interface BlockRevealState {
  displayed: string;
  /** True for the short fade window after streaming stops, keeping word spans alive. */
  settling: boolean;
}

/**
 * Reveal streamed text in accumulated blocks (~every 0.1s), not word by word.
 * The whole block fades in slowly as one unit. On stream end the hidden
 * remainder flushes immediately and keeps the fade alive until the CSS opacity
 * animation has finished, then settles to the plain final Markdown without
 * remounting the animated tree in between (which would restart every fade).
 */
export function useBlockReveal(target: string, active: boolean): BlockRevealState {
  const [displayed, setDisplayed] = useState(() => (active ? "" : target));
  const [, setSettleTick] = useState(0);
  const targetRef = useRef(target);
  const activeRef = useRef(active);
  const displayedRef = useRef(displayed);
  const revealTimerRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const fadeUntilRef = useRef(0);
  targetRef.current = target;
  activeRef.current = active;
  displayedRef.current = displayed;

  const clearRevealTimer = () => {
    if (revealTimerRef.current != null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
  };
  const clearSettleTimer = () => {
    if (settleTimerRef.current != null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!active) return;
    clearSettleTimer();
    const tick = () => {
      revealTimerRef.current = null;
      if (!activeRef.current) return;
      const next = targetRef.current;
      if (next !== displayedRef.current) {
        displayedRef.current = next;
        setDisplayed(next);
        fadeUntilRef.current = performance.now() + STREAM_BLOCK_FADE_MS;
      }
      revealTimerRef.current = window.setTimeout(tick, STREAM_BLOCK_INTERVAL_MS);
    };
    revealTimerRef.current = window.setTimeout(tick, STREAM_BLOCK_INTERVAL_MS);
    return () => clearRevealTimer();
  }, [active]);

  useEffect(() => {
    if (active) return;
    clearRevealTimer();
    const next = targetRef.current;
    const now = performance.now();
    const pending = displayedRef.current !== next;
    if (pending) {
      displayedRef.current = next;
      setDisplayed(next);
      fadeUntilRef.current = now + STREAM_BLOCK_FADE_MS;
    }
    const until = fadeUntilRef.current;
    if (pending || until > now) {
      clearSettleTimer();
      // Timer callbacks can fire a fraction of a millisecond before the fade
      // deadline; add a small cushion so the next render always sees it passed.
      const wait = Math.max(0, until - performance.now()) + 16;
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        setSettleTick((value) => value + 1);
      }, wait);
      return () => clearSettleTimer();
    }
    return undefined;
  }, [active, target]);

  useEffect(
    () => () => {
      clearRevealTimer();
      clearSettleTimer();
    },
    [],
  );

  const now = performance.now();
  const settling = !active && (displayed !== target || fadeUntilRef.current > now);
  return { displayed: active ? displayed : target, settling };
}

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconBulb, IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { useChatScrollPin } from "./chat-scroll-context";
import { useBlockReveal } from "./useBlockReveal";
import {
  commitStreamWordTracker,
  createStreamWordTracker,
  segmentStreamTextTail,
  type StreamWordTracker,
} from "../../lib/stream-markdown";

const FadingThinkingText = React.memo(function FadingThinkingText({ text, animate }: { text: string; animate: boolean }) {
  const trackerRef = useRef<StreamWordTracker | null>(null);
  if (!trackerRef.current) trackerRef.current = createStreamWordTracker();
  const tracker = trackerRef.current;
  useLayoutEffect(() => {
    if (animate) commitStreamWordTracker(tracker);
  });
  if (!animate) return <>{text}</>;
  const { prefix, segments } = segmentStreamTextTail(text, tracker, performance.now());
  return (
    <>
      {prefix}
      {segments.map((segment) =>
        segment.isWord && segment.isNew ? (
          <span key={`w-${segment.start}`} className="stream-word is-new" data-stream-word="new">
            {segment.text}
          </span>
        ) : (
          <React.Fragment key={`t-${segment.start}`}>{segment.text}</React.Fragment>
        ),
      )}
    </>
  );
});

export const ThinkingBlock = React.memo(function ThinkingBlock({
  thinking,
  streaming,
  pace = false,
}: {
  thinking: string;
  streaming?: boolean;
  pace?: boolean;
}) {
  const [open, setOpen] = useState(Boolean(streaming));
  const bodyRef = useRef<HTMLDivElement>(null);
  const wasStreamingRef = useRef(Boolean(streaming));
  const scrollRafRef = useRef<number | null>(null);
  const thinkingActive = Boolean(pace && streaming);
  const { displayed: displayThinking, settling: thinkingSettling } = useBlockReveal(thinking, thinkingActive);
  const thinkingAnimating = thinkingActive || thinkingSettling;
  useChatScrollPin(displayThinking, Boolean(open && streaming && pace));

  useEffect(() => {
    if (streaming) {
      setOpen(true);
    } else if (wasStreamingRef.current) {
      // Keep the transcript calm: live reasoning is visible while it streams,
      // then collapses to a single quiet line once the block is complete.
      setOpen(false);
    }
    wasStreamingRef.current = Boolean(streaming);
  }, [streaming]);

  // Keep the thinking view pinned to the bottom while the model streams,
  // coalescing multiple deltas into one scroll per animation frame.
  useLayoutEffect(() => {
    if (!open || !streaming) return;
    if (scrollRafRef.current != null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = bodyRef.current;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
    });
  }, [displayThinking, streaming, open]);

  useEffect(
    () => () => {
      if (scrollRafRef.current != null) cancelAnimationFrame(scrollRafRef.current);
    },
    [],
  );

  if (!displayThinking.trim() && !streaming) return null;
  return (
    <div className={`thinking-block ${open ? "is-open" : ""} ${streaming ? "is-live" : ""}`}>
      <button
        className="thinking-head"
        onClick={() => setOpen((v) => !v)}
        type="button"
        aria-expanded={open}
        title={open ? "Collapse reasoning" : "Show reasoning"}
      >
        {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        <IconBulb size={14} />
        <span className="thinking-label">Thinking</span>
        {streaming && <span className="thinking-live">streaming</span>}
      </button>
      {open && (
        <div className="thinking-body" ref={bodyRef}>
          {displayThinking ? <FadingThinkingText text={displayThinking} animate={thinkingAnimating} /> : "…"}
        </div>
      )}
    </div>
  );
});

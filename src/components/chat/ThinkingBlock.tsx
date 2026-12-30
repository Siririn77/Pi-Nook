import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconBulb, IconChevronDown, IconChevronRight } from "@tabler/icons-react";

export const ThinkingBlock = React.memo(function ThinkingBlock({
  thinking,
  streaming,
}: {
  thinking: string;
  streaming?: boolean;
}) {
  const [open, setOpen] = useState(Boolean(streaming));
  const bodyRef = useRef<HTMLDivElement>(null);
  const wasStreamingRef = useRef(Boolean(streaming));
  const scrollRafRef = useRef<number | null>(null);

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
  }, [thinking, streaming, open]);

  useEffect(
    () => () => {
      if (scrollRafRef.current != null) cancelAnimationFrame(scrollRafRef.current);
    },
    [],
  );

  if (!thinking.trim() && !streaming) return null;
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
          {thinking || "…"}
        </div>
      )}
    </div>
  );
});

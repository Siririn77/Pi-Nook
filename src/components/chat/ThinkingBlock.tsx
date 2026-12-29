import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconBulb, IconChevronDown, IconChevronRight } from "@tabler/icons-react";

export function ThinkingBlock({ thinking, streaming }: { thinking: string; streaming?: boolean }) {
  const [open, setOpen] = useState(Boolean(streaming));
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (streaming) setOpen(true);
  }, [streaming]);

  // Keep the thinking view pinned to the bottom while the model streams.
  useLayoutEffect(() => {
    if (!open || !streaming) return;
    const el = bodyRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [thinking, streaming, open]);

  if (!thinking.trim() && !streaming) return null;
  return (
    <div className={`thinking-block ${open ? "is-open" : ""}`}>
      <button className="thinking-head" onClick={() => setOpen((v) => !v)} type="button">
        {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        <IconBulb size={14} />
        <span>Thinking</span>
        {streaming && <span className="thinking-live">streaming…</span>}
      </button>
      {open && (
        <div className="thinking-body" ref={bodyRef}>
          {thinking || "…"}
        </div>
      )}
    </div>
  );
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconArrowDown, IconChevronUp } from "@tabler/icons-react";
import { useApp } from "../../state/store";
import { MessageItem } from "./MessageItem";
import { EmptyState } from "./EmptyState";

const PAGE_SIZE = 60;

export function MessageList() {
  const messages = useApp((s) => s.messages);
  const toolExec = useApp((s) => s.toolExec);
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const setModal = useApp((s) => s.setModal);
  const editMessage = useApp((s) => s.editMessage);
  const rollbackMessage = useApp((s) => s.rollbackMessage);
  const retryMessage = useApp((s) => s.retryMessage);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const scrollRafRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const toolResultsRef = useRef<Record<string, any>>({});
  const [showJump, setShowJump] = useState(false);
  const lastUserKeyRef = useRef<string | null>(null);
  const prevMessageCountRef = useRef(messages.length);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const toolResults = useMemo(() => {
    const next: Record<string, any> = {};
    for (const message of messages) {
      if (message.role === "toolResult" && message.toolCallId) next[message.toolCallId] = message;
    }
    const prev = toolResultsRef.current;
    const prevKeys = Object.keys(prev);
    if (prevKeys.length === Object.keys(next).length && prevKeys.every((key) => prev[key] === next[key])) {
      return prev;
    }
    toolResultsRef.current = next;
    return next;
  }, [messages]);

  const visible = useMemo(
    () => messages.filter((m) => m.role !== "system" && m.role !== "toolResult"),
    [messages],
  );

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    atBottomRef.current = true;
    lastUserKeyRef.current = null;
  }, [activeSessionPath]);

  const hiddenCount = Math.max(0, visible.length - visibleCount);
  const shown = hiddenCount > 0 ? visible.slice(hiddenCount) : visible;

  const ordinals = useMemo(() => {
    const map: Record<string, number> = {};
    let userOrdinal = 0;
    let assistantOrdinal = 0;
    for (let i = visible.length - 1; i >= 0; i--) {
      const item = visible[i];
      if (item.role === "user") {
        userOrdinal += 1;
        map[item.key] = userOrdinal;
      } else if (item.role === "assistant") {
        assistantOrdinal += 1;
        map[item.key] = assistantOrdinal;
      }
    }
    return map;
  }, [visible]);

  const actionsDisabledReason = compacting
    ? "Compacting context — wait for it to finish"
    : busy
      ? "Stop the current run to edit messages"
      : null;

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    atBottomRef.current = true;
    setShowJump(false);
  }, []);

  const scheduleScroll = useCallback(() => {
    if (scrollRafRef.current != null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      if (!atBottomRef.current) return;
      const el = scrollRef.current;
      if (!el) return;
      // "instant" overrides CSS scroll-behavior:smooth; otherwise every
      // follow tick restarts a long animation that content growth outruns.
      el.scrollTo({ top: el.scrollHeight, behavior: "instant" as ScrollBehavior });
    });
  }, []);

  useEffect(() => {
    if (messages.length < prevMessageCountRef.current) {
      atBottomRef.current = true;
      scheduleScroll();
    }
    prevMessageCountRef.current = messages.length;
  }, [messages.length, scheduleScroll]);

  useEffect(() => {
    const last = visible[visible.length - 1];
    const isNewUser = last?.role === "user" && last.key !== lastUserKeyRef.current;
    if (last?.role === "user") lastUserKeyRef.current = last.key;
    if (isNewUser) atBottomRef.current = true;
    if (atBottomRef.current) scheduleScroll();
  }, [messages, busy, scheduleScroll]);

  useEffect(
    () => () => {
      if (scrollRafRef.current != null) cancelAnimationFrame(scrollRafRef.current);
    },
    [],
  );

  // Keep the latest message pinned even when content-visibility rows above
  // finish measuring and change the thread height asynchronously.
  useEffect(() => {
    const content = contentRef.current;
    const scroller = scrollRef.current;
    if ((!content && !scroller) || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => scheduleScroll());
    if (content) observer.observe(content);
    if (scroller) observer.observe(scroller);
    return () => observer.disconnect();
  }, [scheduleScroll]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      const top = el.scrollTop;
      const distance = el.scrollHeight - top - el.clientHeight;
      const atBottom = distance < 100;
      if (atBottom) {
        atBottomRef.current = true;
        setShowJump(false);
      } else if (top < lastScrollTopRef.current - 2) {
        // Only an upward scroll is a user opting out of follow-mode. Content
        // growth (streaming text, content-visibility rows) must not unpin it.
        atBottomRef.current = false;
        setShowJump(true);
      } else if (!atBottomRef.current) {
        setShowJump(true);
      }
      lastScrollTopRef.current = top;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const openPlan = useCallback(() => setModal({ kind: "plan" }), [setModal]);

  return (
    <div className="chat-area">
      <div className="chat-scroll" ref={scrollRef}>
        <div className="thread" ref={contentRef}>
          {visible.length === 0 ? (
            <EmptyState />
          ) : (
            <>
              {hiddenCount > 0 && (
                <button className="load-earlier" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
                  <IconChevronUp size={15} />
                  <span>Show {Math.min(PAGE_SIZE, hiddenCount)} earlier messages · {hiddenCount} hidden</span>
                </button>
              )}
              {shown.map((message) => (
                <MessageItem
                  key={message.key}
                  message={message}
                  toolResults={toolResults}
                  toolExec={toolExec}
                  onOpenPlan={openPlan}
                  ordinal={ordinals[message.key] ?? 0}
                  actionsDisabledReason={actionsDisabledReason}
                  onEditMessage={editMessage}
                  onRollbackMessage={rollbackMessage}
                  onRetryMessage={retryMessage}
                />
              ))}
            </>
          )}
        </div>
      </div>
      {showJump && (
        <button className="jump-bottom" onClick={() => scrollToBottom()} title="Scroll to latest">
          <IconArrowDown size={16} />
          <span>Latest</span>
        </button>
      )}
    </div>
  );
}

import React, { useEffect, useMemo, useRef, useState } from "react";
import { IconArrowDown, IconChevronUp } from "@tabler/icons-react";
import { useApp } from "../../state/store";
import { MessageItem } from "./MessageItem";
import { EmptyState } from "./EmptyState";

const PAGE_SIZE = 60;

export function MessageList() {
  const messages = useApp((s) => s.messages);
  const toolExec = useApp((s) => s.toolExec);
  const busy = useApp((s) => s.busy);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const setRightRailTab = useApp((s) => s.setRightRailTab);

  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const lastUserKeyRef = useRef<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const toolResults = useMemo(() => {
    const map: Record<string, any> = {};
    for (const message of messages) {
      if (message.role === "toolResult" && message.toolCallId) map[message.toolCallId] = message;
    }
    return map;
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

  const scrollToBottom = (behavior: ScrollBehavior = "smooth") => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    atBottomRef.current = true;
    setShowJump(false);
  };

  useEffect(() => {
    const last = visible[visible.length - 1];
    const isNewUser = last?.role === "user" && last.key !== lastUserKeyRef.current;
    if (last?.role === "user") lastUserKeyRef.current = last.key;
    if (isNewUser) atBottomRef.current = true;
    if (atBottomRef.current) {
      requestAnimationFrame(() => scrollToBottom(isNewUser ? "auto" : "auto"));
    }
  }, [visible.length, visible[visible.length - 1]?.content, busy]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      const atBottom = distance < 100;
      atBottomRef.current = atBottom;
      setShowJump(!atBottom);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <div className="chat-area">
      <div className="chat-scroll" ref={scrollRef}>
        <div className="thread">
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
                  onOpenPlan={() => setRightRailTab("plan")}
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

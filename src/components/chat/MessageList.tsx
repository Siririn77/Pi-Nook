import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IconArrowDown, IconChevronUp } from "@tabler/icons-react";
import { useApp } from "../../state/store";
import { MessageItem } from "./MessageItem";
import { EmptyState } from "./EmptyState";
import { contentToText } from "../../lib/messages";
import { liveTurnMessageKeys } from "../../lib/tool-collapse";
import { useI18n } from "../../lib/i18n";
import { ChatScrollContext } from "./chat-scroll-context";
import type { RecallJump, UIMessage } from "../../types";

const PAGE_SIZE = 60;

function messageKeySelector(key: string): string {
  return `[data-message-key="${key.replace(/"/g, '\\"')}"]`;
}

function normalizeMatch(value: unknown): string {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function messageSearchText(message: UIMessage): string {
  const parts = [contentToText(message.content)];
  if (message.summary) parts.push(String(message.summary));
  if (message.command) parts.push(String(message.command));
  if (message.output) parts.push(String(message.output));
  if (Array.isArray(message.content)) {
    for (const block of message.content as any[]) {
      if (block && (block.type === "toolCall" || block.type === "toolResult")) {
        try {
          parts.push(JSON.stringify(block));
        } catch {}
      }
    }
  }
  return normalizeMatch(parts.join(" "));
}

function findRecallTarget(
  jump: RecallJump,
  messages: UIMessage[],
  visible: UIMessage[],
): { key: string; index: number; fallback?: boolean } | null {
  const fullNeedle = normalizeMatch(jump.text);
  const needles = [fullNeedle.slice(0, 600), fullNeedle.slice(0, 160)].filter(Boolean);
  const isTool = jump.role === "toolResult" || jump.role === "toolCall" || jump.role === "bashExecution";
  if (jump.role === "toolResult" && jump.toolCallId) {
    const resultMessage = messages.find((m) => m.role === "toolResult" && m.toolCallId === jump.toolCallId);
    if (resultMessage) {
      for (let i = visible.length - 1; i >= 0; i--) {
        const m = visible[i];
        if (m.role !== "assistant") continue;
        try {
          if (JSON.stringify(m.content || "").includes(jump.toolCallId)) return { key: m.key, index: i };
        } catch {}
      }
    }
  }
  if (!isTool && (jump.role === "user" || jump.role === "assistant")) {
    for (const needle of needles) {
      for (let i = visible.length - 1; i >= 0; i--) {
        const m = visible[i];
        if (m.role !== jump.role) continue;
        if (messageSearchText(m).includes(needle)) return { key: m.key, index: i };
      }
    }
  }
  for (const needle of needles) {
    for (let i = visible.length - 1; i >= 0; i--) {
      const m = visible[i];
      if (messageSearchText(m).includes(needle)) return { key: m.key, index: i };
    }
  }
  if (isTool && needles.length > 0) {
    const argsNeedle = jump.toolName && fullNeedle.startsWith(jump.toolName)
      ? fullNeedle.slice(jump.toolName.length).trim()
      : fullNeedle;
    for (let i = visible.length - 1; i >= 0; i--) {
      const m = visible[i];
      if (m.role !== "assistant") continue;
      let raw = "";
      try {
        raw = normalizeMatch(JSON.stringify(m.content || ""));
      } catch {}
      if (!raw) continue;
      if (argsNeedle && raw.includes(argsNeedle.slice(0, 120))) return { key: m.key, index: i };
      if (jump.toolName && raw.includes(`"name":"${jump.toolName}"`)) return { key: m.key, index: i };
    }
  }
  const targetMs = jump.timestamp ? new Date(jump.timestamp).getTime() : NaN;
  if (Number.isFinite(targetMs)) {
    let bestIndex = -1;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let i = 0; i < visible.length; i++) {
      const m = visible[i];
      const roleOk =
        jump.role === "user"
          ? m.role === "user"
          : jump.role === "assistant" || isTool || jump.role === "summary"
            ? m.role === "assistant" || m.role === "user" || m.role === "compactionSummary"
            : true;
      if (!roleOk) continue;
      const diff = Math.abs((m.timestamp || 0) - targetMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIndex = i;
      }
    }
    if (bestIndex >= 0) return { key: visible[bestIndex].key, index: bestIndex, fallback: true };
  }
  return null;
}

export function MessageList() {
  const { t } = useI18n();
  const messages = useApp((s) => s.messages);
  const toolExec = useApp((s) => s.toolExec);
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const setModal = useApp((s) => s.setModal);
  const editMessage = useApp((s) => s.editMessage);
  const rollbackMessage = useApp((s) => s.rollbackMessage);
  const retryMessage = useApp((s) => s.retryMessage);
  const openRewindAtMessage = useApp((s) => s.openRewindAtMessage);
  const recallJump = useApp((s) => s.recallJump);
  const chatJump = useApp((s) => s.chatJump);
  const rpcStatus = useApp((s) => s.rpcStatus);
  const pushToast = useApp((s) => s.pushToast);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const scrollRafRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  const userScrollUpRef = useRef(0);
  const toolResultsRef = useRef<Record<string, any>>({});
  const [showJump, setShowJump] = useState(false);
  const lastUserKeyRef = useRef<string | null>(null);
  const prevMessageCountRef = useRef(messages.length);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const handledRecallSeqRef = useRef(0);
  const handledChatJumpSeqRef = useRef(0);
  const highlightTimerRef = useRef<number | null>(null);
  const pendingRevealRef = useRef<{ key: string } | null>(null);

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
  const liveTurnKeys = useMemo(() => liveTurnMessageKeys(visible, busy), [visible, busy]);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    atBottomRef.current = true;
    lastUserKeyRef.current = null;
    pendingRevealRef.current = null;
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

  const actionsDisabledReason = compacting ? t("messageList.compactingReason") : null;

  const revealMessage = useCallback(
    (key: string, index: number) => {
      atBottomRef.current = false;
      setShowJump(true);
      const needed = visible.length - index;
      pendingRevealRef.current = { key };
      if (needed > visibleCount) setVisibleCount(needed);
      setHighlightedKey(key);
      if (highlightTimerRef.current != null) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => {
        highlightTimerRef.current = null;
        setHighlightedKey(null);
      }, 3600);
      const scrollAttempt = (attempt: number) => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        const node = scroller.querySelector(messageKeySelector(key)) as HTMLElement | null;
        if (node) {
          if (pendingRevealRef.current?.key === key) pendingRevealRef.current = null;
          node.scrollIntoView({ block: "center" });
          return;
        }
        if (attempt < 24) {
          requestAnimationFrame(() => scrollAttempt(attempt + 1));
        }
      };
      requestAnimationFrame(() => {
        requestAnimationFrame(() => scrollAttempt(0));
      });
    },
    [visible.length, visibleCount],
  );

  // When a jump asks for a message beyond the current pagination window, wait for
  // the expanded rows to commit, then reveal the exact node (the initial rAF
  // attempts may run before React finishes rendering the newly shown rows).
  useEffect(() => {
    const pending = pendingRevealRef.current;
    if (!pending) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const node = scroller.querySelector(messageKeySelector(pending.key)) as HTMLElement | null;
    if (!node) return;
    pendingRevealRef.current = null;
    node.scrollIntoView({ block: "center" });
  }, [visible, visibleCount]);

  useEffect(() => {
    const jump = recallJump;
    if (!jump) return;
    if (jump.seq === handledRecallSeqRef.current) return;
    if (activeSessionPath !== jump.sessionPath) return;
    if (messages.length === 0 && rpcStatus !== "ready") return;
    const target = messages.length > 0 ? findRecallTarget(jump, messages, visible) : null;
    handledRecallSeqRef.current = jump.seq;
    if (!target) {
      if (rpcStatus === "ready") {
        pushToast(t("messageList.recallNotFound"), "info");
      }
      return;
    }
    if (target.fallback) {
      pushToast(t("messageList.recallFallback"), "info");
    }
    revealMessage(target.key, target.index);
  }, [recallJump, activeSessionPath, messages, rpcStatus, visible, pushToast, t, revealMessage]);

  useEffect(() => {
    const jump = chatJump;
    if (!jump || jump.seq === handledChatJumpSeqRef.current) return;
    handledChatJumpSeqRef.current = jump.seq;
    const index = visible.findIndex((message) => message.key === jump.key);
    if (index < 0) {
      if (rpcStatus === "ready") pushToast("That message is not in the current chat history", "info");
      return;
    }
    revealMessage(jump.key, index);
  }, [chatJump, visible, rpcStatus, pushToast, revealMessage]);

  useEffect(
    () => () => {
      if (highlightTimerRef.current != null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    },
    [],
  );

  const pinNow = useCallback(() => {
    if (!atBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    // Synchronous pin inside the pacer's layout effect keeps the newest line
    // glued to the bottom in the same frame as the text reveal. "instant"
    // overrides CSS scroll-behavior:smooth, which would otherwise lag behind
    // the per-frame growth and accumulate a gap.
    el.scrollTo({ top: el.scrollHeight, behavior: "instant" as ScrollBehavior });
  }, []);
  const scrollController = useMemo(() => ({ pinNow, isPinned: () => atBottomRef.current }), [pinNow]);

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

  // Non-paced commits (message_end swap, tool cards, final Markdown, row
  // class changes) must pin synchronously too, otherwise the final layout can
  // land a frame below the viewport.
  useLayoutEffect(() => {
    if (!atBottomRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "instant" as ScrollBehavior });
  }, [messages, busy, compacting]);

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
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) userScrollUpRef.current = Date.now();
    };
    const onScroll = () => {
      const top = el.scrollTop;
      const height = el.scrollHeight;
      const distance = height - top - el.clientHeight;
      const atBottom = distance < 100;
      const scrolledUp = top < lastScrollTopRef.current - 2;
      const grew = height > lastScrollHeightRef.current + 1;
      const shrank = height < lastScrollHeightRef.current - 1;
      const wheelUp = Date.now() - userScrollUpRef.current < 700;
      if (atBottom) {
        atBottomRef.current = true;
        setShowJump(false);
      } else if (scrolledUp && !shrank && (!grew || wheelUp)) {
        // Only an upward scroll is a user opting out of follow-mode. Streaming
        // growth and content-visibility remeasurement must not unpin the view.
        atBottomRef.current = false;
        setShowJump(true);
      } else if (!atBottomRef.current) {
        setShowJump(true);
      }
      lastScrollTopRef.current = top;
      lastScrollHeightRef.current = height;
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", onScroll);
    };
  }, []);

  const openPlan = useCallback(() => setModal({ kind: "plan" }), [setModal]);

  return (
    <ChatScrollContext.Provider value={scrollController}>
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
                  <span>{t("messageList.showEarlier", { shown: Math.min(PAGE_SIZE, hiddenCount), hidden: hiddenCount })}</span>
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
                  runActive={busy}
                  liveTurn={liveTurnKeys.has(message.key)}
                  onEditMessage={editMessage}
                  onRollbackMessage={rollbackMessage}
                  onRetryMessage={retryMessage}
                  onRestoreFiles={openRewindAtMessage}
                  highlighted={highlightedKey === message.key}
                />
              ))}
            </>
          )}
        </div>
      </div>
        {showJump && (
          <button className="jump-bottom" onClick={() => scrollToBottom()} title={t("messageList.scrollToLatest")}>
            <IconArrowDown size={16} />
            <span>{t("messageList.latest")}</span>
          </button>
        )}
      </div>
    </ChatScrollContext.Provider>
  );
}

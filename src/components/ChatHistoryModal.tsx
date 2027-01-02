import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowUpRight,
  IconFileText,
  IconListSearch,
  IconMessage2,
  IconMessages,
  IconSearch,
  IconTerminal2,
  IconTool,
  IconUser,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { formatTime } from "../lib/format";
import { isComposingEvent } from "../lib/keyboard";
import {
  buildChatHistoryUserItems,
  chatHistoryNoticeText,
  filterChatHistoryUserItems,
  getChatHistoryMessages,
  getChatHistoryStats,
  getUserMessageBody,
  reconcileChatHistoryMessages,
  summarizeChatHistoryToolCall,
  type ChatHistoryUserItem,
} from "../lib/chat-history";
import type { UIMessage } from "../types";
import { Markdown } from "./chat/Markdown";
import { ModalShell } from "./ModalShell";

function escapeAttr(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function findKeyNode(root: HTMLElement | null, attr: string, key: string): HTMLElement | null {
  if (!root) return null;
  return root.querySelector<HTMLElement>(`[${attr}="${escapeAttr(key)}"]`);
}

function noticeLabel(message: UIMessage): string {
  if (message.role === "compactionSummary") return "Context compacted";
  if (message.role === "branchSummary") return "Branch summary";
  if (message.role === "bashExecution") return "Shell command";
  if (message.role === "custom") return message.customType || "Notice";
  return "Notice";
}

function noticeIcon(message: UIMessage) {
  if (message.role === "bashExecution") return <IconTerminal2 size={13} />;
  if (message.role === "user") return <IconUser size={13} />;
  if (message.role === "assistant") return <IconMessage2 size={13} />;
  return <IconListSearch size={13} />;
}

function UserBody({ message }: { message: UIMessage }) {
  const body = useMemo(() => getUserMessageBody(message), [message]);
  const hasImages = body.images.length > 0;
  const hasAttachments = body.attachments.length > 0;
  if (!body.text && !hasImages && !hasAttachments) {
    return <div className="chat-history-text chat-history-text-muted">[empty message]</div>;
  }
  return (
    <>
      {body.text && <div className="chat-history-text">{body.text}</div>}
      {hasAttachments && (
        <div className="chat-history-attachments">
          {body.attachments.map((attachment, index) => (
            <span className="chat-history-attachment" key={`${attachment.path}-${index}`} title={attachment.path}>
              <IconFileText size={12} />
              <span>{attachment.name}</span>
            </span>
          ))}
        </div>
      )}
      {hasImages && (
        <div className="chat-history-images">
          {body.images.map((image, index) =>
            image.data ? (
              <img
                key={`image-${index}`}
                className="chat-history-image"
                src={`data:${image.mimeType};base64,${image.data}`}
                alt="Attachment"
                loading="lazy"
                decoding="async"
              />
            ) : (
              <span className="chat-history-attachment" key={`image-${index}`} title={image.mimeType || "image"}>
                <IconFileText size={12} />
                <span>{image.mimeType || "image"}</span>
              </span>
            ),
          )}
        </div>
      )}
    </>
  );
}

function AssistantBody({ message }: { message: UIMessage }) {
  const blocks = Array.isArray(message.content) ? message.content : [];
  const rendered: React.ReactNode[] = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (!block || typeof block !== "object") continue;
    if (block.type === "text") {
      const text = String(block.text || "");
      if (!text.trim()) continue;
      rendered.push(
        <Markdown key={`text-${index}`} compact>
          {text}
        </Markdown>,
      );
      continue;
    }
    if (block.type === "thinking") {
      const thinking = String(block.thinking || "");
      if (!thinking.trim()) continue;
      rendered.push(
        <details className="chat-history-thinking" key={`thinking-${index}`}>
          <summary>Thinking</summary>
          <div className="chat-history-thinking-body">{thinking}</div>
        </details>,
      );
      continue;
    }
    if (block.type === "toolCall") {
      const name = String(block.name || "");
      const summary = summarizeChatHistoryToolCall(block);
      if (!summary) continue;
      rendered.push(
        <div className="chat-history-tool" key={block.id || `tool-${index}`} data-history-tool={name}>
          <IconTool size={12} />
          <span className="chat-history-tool-label">{summary}</span>
        </div>,
      );
      continue;
    }
    if (block.type === "image" && (block.omitted || typeof block.data === "string")) {
      const mimeType = typeof block.mimeType === "string" && block.mimeType.startsWith("image/") ? block.mimeType : "image/png";
      if (block.omitted || !block.data) {
        rendered.push(
          <span className="chat-history-attachment" key={`image-${index}`} title={mimeType}>
            <IconFileText size={12} />
            <span>{mimeType}</span>
          </span>,
        );
        continue;
      }
      const src = block.data.startsWith("data:") ? block.data : `data:${mimeType};base64,${block.data}`;
      rendered.push(
        <img
          key={`image-${index}`}
          className="chat-history-image"
          src={src}
          alt="Assistant image"
          loading="lazy"
          decoding="async"
        />,
      );
    }
  }
  if (rendered.length === 0) {
    const fallback = String(message.content || "").trim();
    if (fallback) rendered.push(<div className="chat-history-text chat-history-text-muted" key="fallback">{fallback}</div>);
  }
  return (
    <>
      {rendered}
      {message.errorMessage && <div className="chat-history-error">{message.errorMessage}</div>}
    </>
  );
}

function NoticeBody({ message }: { message: UIMessage }) {
  if (message.role === "bashExecution") {
    const text = chatHistoryNoticeText(message);
    return <pre className="chat-history-bash">{text}</pre>;
  }
  const text =
    message.role === "compactionSummary" || message.role === "branchSummary"
      ? String(message.summary || "")
      : chatHistoryNoticeText(message);
  if (!text.trim()) return <div className="chat-history-text chat-history-text-muted">[no text stored]</div>;
  if (message.role === "compactionSummary" || message.role === "branchSummary") {
    return (
      <Markdown compact>
        {text}
      </Markdown>
    );
  }
  return <div className="chat-history-text">{text}</div>;
}

interface HistoryEntryProps {
  message: UIMessage;
  selected: boolean;
  flash: boolean;
  userLabel: string;
  assistantLabel: string;
}

const HistoryEntry = React.memo(function HistoryEntry({
  message,
  selected,
  flash,
  userLabel,
  assistantLabel,
}: HistoryEntryProps) {
  const isUser = message.role === "user";
  const isAssistant = message.role === "assistant";
  const kind = isUser ? "user" : isAssistant ? "assistant" : "notice";
  const label = isUser ? userLabel : isAssistant ? assistantLabel : noticeLabel(message);
  const time = message.timestamp ? formatTime(message.timestamp) : "";
  return (
    <article
      className={`chat-history-entry chat-history-entry-${kind} ${selected ? "is-selected" : ""} ${flash ? "is-flash" : ""}`.trim()}
      data-history-key={message.key}
      data-history-role={message.role}
    >
      <header className="chat-history-entry-head">
        <span className="chat-history-entry-role">
          {noticeIcon(message)}
          <span>{label}</span>
        </span>
        {time && <time className="chat-history-entry-time">{time}</time>}
      </header>
      <div className="chat-history-entry-body">
        {isUser ? <UserBody message={message} /> : isAssistant ? <AssistantBody message={message} /> : <NoticeBody message={message} />}
      </div>
    </article>
  );
});

export function ChatHistoryModal() {
  const { t } = useI18n();
  const messages = useApp((s) => s.messages);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const chatHistory = useApp((s) => s.chatHistory);
  const loadChatHistory = useApp((s) => s.loadChatHistory);
  const activeTitle = useApp((s) => s.activeTitle);
  const reducedMotion = useApp((s) => s.uiPrefs.reducedMotion);
  const setModal = useApp((s) => s.setModal);
  const userLabel = t("reader.roleUser");
  const assistantLabel = t("reader.roleAssistant");

  const projectedHistory =
    chatHistory && chatHistory.sessionPath === activeSessionPath && chatHistory.messages.length > 0
      ? chatHistory.messages
      : null;
  const historySource = useMemo(
    () => (projectedHistory ? reconcileChatHistoryMessages(projectedHistory, messages) : messages),
    [projectedHistory, messages],
  );
  const historyTruncated = Boolean(projectedHistory && chatHistory?.truncated);
  const sourceMarker = `${activeSessionPath || "new"}:${projectedHistory ? "full" : "live"}`;
  const historyMessages = useMemo(() => getChatHistoryMessages(historySource), [historySource]);
  const userItems = useMemo(() => buildChatHistoryUserItems(historySource), [historySource]);
  const stats = useMemo(() => getChatHistoryStats(historySource), [historySource]);
  const [query, setQuery] = useState("");
  const filteredUserItems = useMemo(() => filterChatHistoryUserItems(userItems, query), [userItems, query]);
  const [selectedKey, setSelectedKey] = useState<string | null>(() => userItems[userItems.length - 1]?.key ?? null);
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const flashTimerRef = useRef<number | null>(null);
  const initializedRef = useRef<string | null>(null);
  const previousMessagesRef = useRef(messages);
  const previousPathRef = useRef(activeSessionPath);

  // Hydrate full active-branch history from disk when the modal opens and on session change.
  useEffect(() => {
    void loadChatHistory({ force: true });
  }, [activeSessionPath, loadChatHistory]);

  // Live refresh while the modal is open (debounced so streaming deltas do not flood IPC).
  useEffect(() => {
    const pathChanged = previousPathRef.current !== activeSessionPath;
    previousPathRef.current = activeSessionPath;
    if (previousMessagesRef.current === messages) return;
    previousMessagesRef.current = messages;
    if (pathChanged) return;
    const timer = window.setTimeout(() => {
      void loadChatHistory();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [messages, activeSessionPath, loadChatHistory]);

  const selectedExists = Boolean(selectedKey && userItems.some((item) => item.key === selectedKey));
  const jumpTargetKey = selectedExists ? selectedKey : null;

  useEffect(() => {
    const fallback = userItems[userItems.length - 1]?.key ?? null;
    if (selectedKey && !userItems.some((item) => item.key === selectedKey)) setSelectedKey(fallback);
    else if (!selectedKey && fallback) setSelectedKey(fallback);
  }, [userItems, selectedKey]);

  useEffect(() => {
    if (initializedRef.current === sourceMarker || historyMessages.length === 0) return;
    initializedRef.current = sourceMarker;
    const transcript = transcriptRef.current;
    if (transcript) transcript.scrollTop = transcript.scrollHeight;
    const list = listRef.current;
    if (list && selectedKey) {
      const node = findKeyNode(list, "data-history-user-key", selectedKey);
      node?.scrollIntoView({ block: "nearest" });
    }
  }, [historyMessages.length, selectedKey, sourceMarker]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(raf);
  }, []);

  useEffect(
    () => () => {
      if (flashTimerRef.current != null) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    },
    [],
  );

  const flashUserMessage = useCallback(
    (key: string) => {
      setFlashKey(key);
      if (flashTimerRef.current != null) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = window.setTimeout(() => {
        flashTimerRef.current = null;
        setFlashKey(null);
      }, 1800);
    },
    [],
  );

  const selectUserMessage = useCallback(
    (key: string) => {
      setSelectedKey(key);
      flashUserMessage(key);
      const transcript = transcriptRef.current;
      const target = findKeyNode(transcript, "data-history-key", key);
      if (transcript && target) {
        const top = Math.max(0, target.offsetTop - 10);
        transcript.scrollTo({ top, behavior: reducedMotion ? "auto" : "smooth" });
      }
      const list = listRef.current;
      const row = findKeyNode(list, "data-history-user-key", key);
      row?.scrollIntoView({ block: "nearest" });
    },
    [flashUserMessage, reducedMotion],
  );

  const jumpToChat = useCallback(
    (key?: string) => {
      const target = key || jumpTargetKey;
      if (!target) return;
      useApp.getState().jumpToChatMessage(target);
    },
    [jumpTargetKey],
  );

  const handleListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isComposingEvent(event)) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    if (filteredUserItems.length === 0) return;
    event.preventDefault();
    const currentIndex = filteredUserItems.findIndex((item) => item.key === selectedKey);
    let nextIndex = currentIndex;
    if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = filteredUserItems.length - 1;
    else if (event.key === "ArrowDown") nextIndex = currentIndex < 0 ? 0 : Math.min(filteredUserItems.length - 1, currentIndex + 1);
    else if (event.key === "ArrowUp") nextIndex = currentIndex < 0 ? filteredUserItems.length - 1 : Math.max(0, currentIndex - 1);
    const next = filteredUserItems[nextIndex];
    if (!next) return;
    selectUserMessage(next.key);
    window.requestAnimationFrame(() => {
      findKeyNode(listRef.current, "data-history-user-key", next.key)?.focus({ preventScroll: true });
    });
  };

  const subtitle = `${activeTitle ? `${activeTitle} · ` : ""}${stats.total} ${stats.total === 1 ? "message" : "messages"} · ${stats.user} from you`;

  return (
    <ModalShell
      title="Chat history"
      subtitle={subtitle}
      size="xlarge"
      className="chat-history-modal"
      onClose={() => setModal(null)}
    >
      <div className="chat-history-toolbar">
        <div className="chat-history-search">
          <IconSearch size={14} aria-hidden="true" />
          <input
            ref={searchRef}
            className="chat-history-search-input"
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter your messages…"
            aria-label="Filter your messages"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="chat-history-search-clear"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
              aria-label="Clear message filter"
              title="Clear filter"
            >
              <IconX size={12} />
            </button>
          )}
        </div>
        <span className="chat-history-toolbar-hint">
          <IconMessages size={14} aria-hidden="true" />
          {stats.total} messages
        </span>
        {historyTruncated && (
          <span
            className="chat-history-toolbar-hint chat-history-truncated"
            role="status"
            title="Some long messages or images were shortened for this view"
            data-chat-history-truncated="true"
          >
            Shortened
          </span>
        )}
        <button
          type="button"
          className="btn btn-accent btn-small chat-history-jump"
          onClick={() => jumpToChat()}
          disabled={!jumpTargetKey}
          title="Close history and scroll the chat to this message"
        >
          <IconArrowUpRight size={14} />
          Jump in chat
        </button>
      </div>
      <div className="chat-history-layout">
        <aside className="chat-history-sidebar" aria-label="Your messages">
          <div className="chat-history-sidebar-head">
            <span className="chat-history-sidebar-title">Your messages</span>
            <span className="chat-history-sidebar-count">
              {query ? `${filteredUserItems.length} / ${userItems.length}` : userItems.length}
            </span>
          </div>
          <div
            ref={listRef}
            className="chat-history-user-list"
            role="listbox"
            aria-label="Your messages"
            onKeyDown={handleListKeyDown}
          >
            {userItems.length === 0 ? (
              <div className="chat-history-sidebar-empty">
                <IconUser size={18} />
                <span>No messages from you yet.</span>
              </div>
            ) : filteredUserItems.length === 0 ? (
              <div className="chat-history-sidebar-empty">
                <IconSearch size={18} />
                <span>No messages match this filter.</span>
              </div>
            ) : (
              filteredUserItems.map((item: ChatHistoryUserItem) => (
                <button
                  key={item.key}
                  type="button"
                  role="option"
                  aria-selected={selectedKey === item.key}
                  className={`chat-history-user-item ${selectedKey === item.key ? "is-selected" : ""}`.trim()}
                  data-history-user-key={item.key}
                  onClick={() => selectUserMessage(item.key)}
                  onDoubleClick={() => jumpToChat(item.key)}
                  title="Show this message in the history"
                >
                  <span className="chat-history-user-ordinal">#{item.ordinal}</span>
                  <span className="chat-history-user-main">
                    <span className="chat-history-user-preview">{item.preview}</span>
                    <span className="chat-history-user-meta">
                      {item.timestamp ? formatTime(item.timestamp) : ""}
                      {item.attachmentCount > 0
                        ? ` · ${item.attachmentCount} ${item.attachmentCount === 1 ? "attachment" : "attachments"}`
                        : ""}
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
        </aside>
        <section className="chat-history-transcript-wrap" aria-label="Full chat history">
          <div className="chat-history-transcript-head">
            <span>Full chat history</span>
            <span>
              {stats.total} {stats.total === 1 ? "message" : "messages"}
            </span>
          </div>
          <div
            ref={transcriptRef}
            className="chat-history-transcript"
            tabIndex={0}
            aria-label="Full chat history transcript"
          >
            {historyMessages.length === 0 ? (
              <div className="chat-history-empty">
                <IconMessages size={22} />
                <span>No messages in this chat yet.</span>
              </div>
            ) : (
              historyMessages.map((message) => (
                <HistoryEntry
                  key={message.key}
                  message={message}
                  selected={selectedKey === message.key}
                  flash={flashKey === message.key}
                  userLabel={userLabel}
                  assistantLabel={assistantLabel}
                />
              ))
            )}
          </div>
        </section>
      </div>
    </ModalShell>
  );
}

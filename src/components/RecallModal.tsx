import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconBrain,
  IconFileText,
  IconMessage2,
  IconRefresh,
  IconSearch,
  IconTool,
  IconUser,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import type { MemorySearchResult, RecallProgress, RecallSearchResult, RecallStats } from "../types";
import { formatTime, homeShorten } from "../lib/format";

const HIGHLIGHT_OPEN = "⟦";
const HIGHLIGHT_CLOSE = "⟧";

type Tab = "all" | "chats" | "facts";

interface ChatGroup {
  sessionPath: string;
  title: string;
  cwd: string | null;
  updatedAt: string | null;
  items: Array<RecallSearchResult & { flatIndex: number }>;
}

function HighlightedText({ text, open, close }: { text: string; open: string; close: string }) {
  if (!text) return null;
  if (!text.includes(open) || !text.includes(close)) return <>{text}</>;
  const nodes: React.ReactNode[] = [];
  let rest = text;
  let key = 0;
  while (rest.length > 0) {
    const start = rest.indexOf(open);
    if (start < 0) {
      nodes.push(rest);
      break;
    }
    const end = rest.indexOf(close, start + open.length);
    if (end < 0) {
      nodes.push(rest);
      break;
    }
    if (start > 0) nodes.push(rest.slice(0, start));
    nodes.push(
      <mark key={`hl-${key++}`} className="recall-snippet-mark">
        {rest.slice(start + open.length, end)}
      </mark>,
    );
    rest = rest.slice(end + close.length);
  }
  return <>{nodes}</>;
}

function roleIcon(role: string) {
  if (role === "user") return <IconUser size={12} />;
  if (role === "toolCall" || role === "toolResult" || role === "bashExecution") return <IconTool size={12} />;
  if (role === "summary") return <IconFileText size={12} />;
  return <IconMessage2 size={12} />;
}

function roleLabel(result: RecallSearchResult): string {
  if (result.toolName) return result.toolName;
  if (result.role === "toolCall") return "tool call";
  if (result.role === "toolResult") return "tool output";
  if (result.role === "bashExecution") return "bash";
  if (result.role === "summary") return "summary";
  if (result.role === "assistant") return "assistant";
  if (result.role === "user") return "you";
  return result.role;
}

function normalizeTime(iso: string | null): string {
  if (!iso) return "";
  return formatTime(iso);
}

export function RecallModal() {
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const jumpToRecallResult = useApp((s) => s.jumpToRecallResult);
  const appInfo = useApp((s) => s.appInfo);
  const initialQuery = typeof modal?.payload?.query === "string" ? modal.payload.query : "";
  const [query, setQuery] = useState(initialQuery);
  const [tab, setTab] = useState<Tab>("all");
  const [chats, setChats] = useState<RecallSearchResult[]>([]);
  const [facts, setFacts] = useState<MemorySearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState<RecallStats | null>(null);
  const [progress, setProgress] = useState<RecallProgress | null>(null);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestSeq = useRef(0);
  const home = appInfo?.homeDir || "";

  const close = () => setModal(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setModal]);

  useEffect(() => {
    let alive = true;
    if (!window.piDesktop?.recall) return;
    window.piDesktop.recall
      .stats()
      .then((next) => {
        if (alive && next) setStats(next);
      })
      .catch(() => {});
    const off = window.piDesktop.recall.onProgress((next) => {
      if (!alive || !next) return;
      setProgress(next);
      if (next.phase === "done") {
        window.piDesktop.recall
          .stats()
          .then((fresh) => {
            if (alive && fresh) setStats(fresh);
          })
          .catch(() => {});
      } else if (next.phase === "error") {
        setStats((prev) => (prev ? { ...prev, indexing: false } : prev));
      } else {
        setStats((prev) => (prev ? { ...prev, indexing: true } : prev));
      }
    });
    return () => {
      alive = false;
      try {
        off?.();
      } catch {}
    };
  }, []);

  useEffect(() => {
    const q = query.trim();
    const seq = ++requestSeq.current;
    if (!q) {
      setChats([]);
      setFacts([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const [chatResults, factResults] = await Promise.all([
          tab !== "facts" ? window.piDesktop.recall.search({ query: q, limit: 50 }) : Promise.resolve([]),
          tab !== "chats" ? window.piDesktop.memory.facts.search(q, 20) : Promise.resolve([]),
        ]);
        if (seq !== requestSeq.current) return;
        setChats(Array.isArray(chatResults) ? chatResults : []);
        setFacts(Array.isArray(factResults) ? factResults : []);
      } catch {
        if (seq === requestSeq.current) {
          setChats([]);
          setFacts([]);
        }
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [query, tab]);

  useEffect(() => {
    setSelected(0);
  }, [query, tab]);

  const groups = useMemo<ChatGroup[]>(() => {
    if (tab === "facts") return [];
    const map = new Map<string, Omit<ChatGroup, "items"> & { items: RecallSearchResult[] }>();
    for (const result of chats) {
      let group = map.get(result.sessionPath);
      if (!group) {
        group = {
          sessionPath: result.sessionPath,
          title: result.sessionTitle || "Untitled chat",
          cwd: result.cwd,
          updatedAt: result.timestamp,
          items: [],
        };
        map.set(result.sessionPath, group);
      }
      if (!group.updatedAt && result.timestamp) group.updatedAt = result.timestamp;
      if (!group.cwd && result.cwd) group.cwd = result.cwd;
      group.items.push(result);
    }
    let flatIndex = 0;
    return [...map.values()].map((group) => ({
      ...group,
      items: group.items.map((result) => ({ ...result, flatIndex: flatIndex++ })),
    }));
  }, [chats, tab]);

  const chatCount = useMemo(() => groups.reduce((sum, group) => sum + group.items.length, 0), [groups]);
  const flatItems = useMemo(() => {
    const items: Array<{ kind: "chat"; result: RecallSearchResult; index: number } | { kind: "fact"; fact: MemorySearchResult; index: number }> = [];
    if (tab !== "facts") {
      for (const group of groups) {
        for (const item of group.items) items.push({ kind: "chat", result: item, index: item.flatIndex });
      }
    }
    if (tab !== "chats") {
      let index = tab === "all" ? chatCount : 0;
      for (const fact of facts) items.push({ kind: "fact", fact, index: index++ });
    }
    return items;
  }, [groups, facts, tab, chatCount]);

  useEffect(() => {
    if (selected >= flatItems.length) setSelected(Math.max(0, flatItems.length - 1));
  }, [flatItems.length, selected]);

  useEffect(() => {
    const node = document.querySelector(".recall-result.is-selected, .recall-fact.is-selected");
    node?.scrollIntoView({ block: "nearest" });
  }, [selected, tab, chats, facts]);

  const openChatResult = (result: RecallSearchResult) => {
    void jumpToRecallResult({
      sessionPath: result.sessionPath,
      entryId: result.entryId,
      role: result.role,
      text: result.text,
      timestamp: result.timestamp,
      toolName: result.toolName,
      toolCallId: result.toolCallId,
      sessionTitle: result.sessionTitle,
      sessionId: result.sessionId,
      cwd: result.cwd,
    });
  };

  const activateFlat = (index: number) => {
    const item = flatItems.find((entry) => entry.index === index) || flatItems[index];
    if (!item) return;
    if (item.kind === "chat") openChatResult(item.result);
    else setModal({ kind: "memory", payload: { factId: item.fact.id } });
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelected((index) => Math.min(Math.max(0, flatItems.length - 1), index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelected((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = flatItems[selected];
      if (item) activateFlat(item.index);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  const reindex = async () => {
    try {
      const result = await window.piDesktop.recall.reindex();
      if (result?.started) {
        setProgress({ phase: "scanning", current: 0, total: 0, sessions: 0, messages: 0, indexing: true });
        setStats((prev) => (prev ? { ...prev, indexing: true } : prev));
      }
    } catch {}
  };

  const indexedText = stats
    ? `${stats.sessions} chat${stats.sessions === 1 ? "" : "s"} · ${stats.messages.toLocaleString()} indexed message${stats.messages === 1 ? "" : "s"}`
    : "Loading index…";
  const progressText =
    progress && progress.phase !== "done"
      ? progress.phase === "error"
        ? `Index error: ${progress.error || "unknown"}`
        : progress.total > 0
          ? `Indexing ${Math.min(progress.current + 1, progress.total)}/${progress.total}${progress.file ? ` · ${progress.file}` : ""}`
          : "Indexing…"
      : stats?.indexing
        ? "Indexing…"
        : indexedText;

  return (
    <div className="modal-overlay recall-overlay" onClick={close}>
      <div
        className="modal-card modal-xlarge recall-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Recall"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <div className="modal-title">Recall</div>
            <div className="modal-subtitle">Search every chat branch, tool output and long-term memory</div>
          </div>
          <button className="icon-btn" onClick={close} aria-label="Close recall">
            <IconX size={17} />
          </button>
        </div>

        <div className="recall-search-row">
          <div className="recall-search-box">
            <IconSearch size={16} />
            <input
              ref={inputRef}
              className="recall-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onInputKeyDown}
              placeholder="Search messages, decisions, tools, files…"
              spellCheck={false}
              aria-label="Search all chats and memory"
            />
          </div>
          <button
            type="button"
            className="recall-reindex-btn"
            onClick={() => void reindex()}
            title="Rebuild the recall index"
            aria-label="Rebuild recall index"
          >
            <IconRefresh size={14} />
          </button>
        </div>
        <div className="recall-status-row">
          <span className={`recall-index-status ${stats?.indexing || (progress && progress.phase !== "done") ? "is-indexing" : ""}`}>
            {progressText}
          </span>
          <span className="recall-shortcut-hint">Ctrl/Cmd+Shift+F · ↑↓ Enter · Esc</span>
        </div>

        <div className="recall-tabs" role="tablist" aria-label="Recall scope">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "all"}
            className={`recall-tab ${tab === "all" ? "is-active" : ""}`}
            onClick={() => setTab("all")}
          >
            All
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "chats"}
            className={`recall-tab ${tab === "chats" ? "is-active" : ""}`}
            onClick={() => setTab("chats")}
          >
            Chats{query.trim() && tab !== "facts" ? ` · ${chatCount}` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "facts"}
            className={`recall-tab ${tab === "facts" ? "is-active" : ""}`}
            onClick={() => setTab("facts")}
          >
            Facts{query.trim() && tab !== "chats" ? ` · ${facts.length}` : ""}
          </button>
        </div>

        <div className="modal-scroll recall-results">
          {!query.trim() && (
            <div className="recall-empty">
              <IconSearch size={26} />
              <div className="recall-empty-title">Search everything you and Pi have worked through</div>
              <div className="recall-empty-sub">
                Every branch of every chat — including rolled-back turns and tool output — plus long-term memory facts.
              </div>
            </div>
          )}
          {query.trim() && loading && flatItems.length === 0 && <div className="modal-empty">Searching…</div>}
          {query.trim() && !loading && flatItems.length === 0 && (
            <div className="modal-empty">No matches for “{query.trim()}”.</div>
          )}

          {tab !== "facts" &&
            groups.map((group) => (
              <section key={group.sessionPath} className="recall-group">
                <div className="recall-group-head">
                  <span className="recall-group-title">{group.title}</span>
                  <span className="recall-group-meta">
                    {group.cwd && <span>{homeShorten(group.cwd, home)}</span>}
                    {group.updatedAt && <span>{normalizeTime(group.updatedAt)}</span>}
                  </span>
                </div>
                {group.items.map((result) => {
                  const active = selected === result.flatIndex;
                  return (
                    <button
                      key={`${result.sessionPath}:${result.entryId}`}
                      type="button"
                      className={`recall-result ${active ? "is-selected" : ""}`}
                      onMouseEnter={() => setSelected(result.flatIndex)}
                      onClick={() => openChatResult(result)}
                    >
                      <div className="recall-result-head">
                        <span className={`recall-role recall-role-${result.role}`}>
                          {roleIcon(result.role)}
                          <span>{roleLabel(result)}</span>
                        </span>
                        <span className="recall-result-time">{normalizeTime(result.timestamp)}</span>
                      </div>
                      <div className="recall-snippet">
                        <HighlightedText text={result.snippet} open={HIGHLIGHT_OPEN} close={HIGHLIGHT_CLOSE} />
                      </div>
                    </button>
                  );
                })}
              </section>
            ))}

          {tab !== "chats" && facts.length > 0 && (
            <section className="recall-group recall-facts-group">
              <div className="recall-group-head">
                <span className="recall-group-title">
                  <IconBrain size={14} /> Memory facts
                </span>
                <span className="recall-group-meta">{facts.length} match{facts.length === 1 ? "" : "es"}</span>
              </div>
              {facts.map((fact, idx) => {
                const flatIndex = (tab === "all" ? chatCount : 0) + idx;
                const active = selected === flatIndex;
                return (
                  <button
                    key={fact.id}
                    type="button"
                    className={`recall-fact ${active ? "is-selected" : ""}`}
                    onMouseEnter={() => setSelected(flatIndex)}
                    onClick={() => setModal({ kind: "memory", payload: { factId: fact.id } })}
                  >
                    <div className="recall-result-head">
                      <span className="recall-role recall-role-fact">
                        <IconBrain size={12} />
                        <span>{fact.id}</span>
                      </span>
                      <span className="recall-fact-title">{fact.title}</span>
                    </div>
                    <div className="recall-snippet">
                      <HighlightedText text={fact.snippet} open="[" close="]" />
                    </div>
                    {fact.tags.length > 0 && (
                      <div className="recall-fact-tags">
                        {fact.tags.map((tag) => (
                          <span key={tag} className="recall-fact-tag">
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </button>
                );
              })}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

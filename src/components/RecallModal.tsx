import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconBraces,
  IconBrain,
  IconDownload,
  IconFileText,
  IconMessage2,
  IconRefresh,
  IconSearch,
  IconTool,
  IconUser,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { HarnessSelect } from "./HarnessSelect";
import { EmptyState, SearchInput } from "./ui";
import type { MemorySearchResult, RecallProgress, RecallSearchResult, RecallStats } from "../types";
import { formatNumber, formatTime, homeShorten } from "../lib/format";
import { isComposingEvent } from "../lib/keyboard";
import { isTopDialogLayer, useDialogFocus } from "./dialog-focus";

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

const RECALL_STORAGE_KEY = "pi-nook-recall-filters-v1";

interface StoredRecallState {
  query: string;
  tab: Tab;
  roleFilter: string;
  kindFilter: string;
  toolFilter: string;
  fromFilter: string;
  toFilter: string;
  onlyChat: boolean;
  onlyWorkspace: boolean;
  workspaceScope: string;
}

function loadStoredRecallState(): Partial<StoredRecallState> {
  try {
    const raw = localStorage.getItem(RECALL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as Partial<StoredRecallState>;
  } catch {
    return {};
  }
}

function saveStoredRecallState(state: StoredRecallState): void {
  try {
    localStorage.setItem(RECALL_STORAGE_KEY, JSON.stringify(state));
  } catch {}
}

export function RecallModal() {
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const jumpToRecallResult = useApp((s) => s.jumpToRecallResult);
  const appInfo = useApp((s) => s.appInfo);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const cwd = useApp((s) => s.cwd);
  const payload = modal?.kind === "recall" ? modal.payload || {} : {};
  const stored = useMemo(() => loadStoredRecallState(), []);
  const payloadHasScope =
    payload.onlyChat !== undefined ||
    payload.onlyWorkspace !== undefined ||
    Boolean(payload.workspace) ||
    Boolean(payload.sessionPath);
  const initialQuery = typeof payload.query === "string" ? payload.query : stored.query || "";
  const [query, setQuery] = useState(initialQuery);
  const [tab, setTab] = useState<Tab>(
    typeof payload.query === "string"
      ? "all"
      : stored.tab === "chats" || stored.tab === "facts"
        ? stored.tab
        : "all",
  );
  const [chats, setChats] = useState<RecallSearchResult[]>([]);
  const [facts, setFacts] = useState<MemorySearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState<RecallStats | null>(null);
  const [progress, setProgress] = useState<RecallProgress | null>(null);
  const [selected, setSelected] = useState(0);
  const [roleFilter, setRoleFilter] = useState(typeof payload.role === "string" ? payload.role : stored.roleFilter || "");
  const [kindFilter, setKindFilter] = useState(typeof payload.kind === "string" ? payload.kind : stored.kindFilter || "");
  const [toolFilter, setToolFilter] = useState(typeof payload.tool === "string" ? payload.tool : stored.toolFilter || "");
  const [fromFilter, setFromFilter] = useState(stored.fromFilter || "");
  const [toFilter, setToFilter] = useState(stored.toFilter || "");
  const [onlyChat, setOnlyChat] = useState(
    Boolean(payload.onlyChat ?? (payload.sessionPath ? true : payloadHasScope ? false : stored.onlyChat)),
  );
  const [onlyWorkspace, setOnlyWorkspace] = useState(
    Boolean(payload.onlyWorkspace ?? (payload.workspace ? true : payloadHasScope ? false : stored.onlyWorkspace)),
  );
  const [workspaceScope, setWorkspaceScope] = useState(
    typeof payload.workspace === "string" ? payload.workspace : stored.workspaceScope || "",
  );
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);
  const home = appInfo?.homeDir || "";
  const q = query.trim();
  const effectiveSessionPath = onlyChat ? activeSessionPath || "" : "";
  const effectiveWorkspace = onlyWorkspace ? workspaceScope || cwd || "" : "";
  const fromIso = fromFilter ? `${fromFilter}T00:00:00.000Z` : "";
  const toIso = toFilter ? `${toFilter}T23:59:59.999Z` : "";
  const hasFilters = Boolean(
    roleFilter || kindFilter || toolFilter.trim() || fromIso || toIso || effectiveSessionPath || effectiveWorkspace,
  );
  const shouldSearch = Boolean(q) || hasFilters;

  const close = () => setModal(null);
  const dialogLayerRef = useDialogFocus({
    containerRef: dialogRef,
    initialFocusRef: inputRef,
  });

  useEffect(() => {
    saveStoredRecallState({
      query,
      tab,
      roleFilter,
      kindFilter,
      toolFilter,
      fromFilter,
      toFilter,
      onlyChat,
      onlyWorkspace,
      workspaceScope,
    });
  }, [query, tab, roleFilter, kindFilter, toolFilter, fromFilter, toFilter, onlyChat, onlyWorkspace, workspaceScope]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isTopDialogLayer(dialogLayerRef.current)) return;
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
    const seq = ++requestSeq.current;
    const chatActive = tab !== "facts" && shouldSearch;
    const factsActive = tab !== "chats" && Boolean(q);
    if (!chatActive && !factsActive) {
      setChats([]);
      setFacts([]);
      setTotal(0);
      setNextCursor(null);
      setLoading(false);
      setLoadingMore(false);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const [page, factResults] = await Promise.all([
          chatActive
            ? window.piDesktop.recall.searchPage({
                query: q,
                workspace: effectiveWorkspace || null,
                role: roleFilter || null,
                tool: toolFilter.trim() || null,
                sessionPath: effectiveSessionPath || null,
                from: fromIso || null,
                to: toIso || null,
                kind: kindFilter || null,
                limit: 50,
              })
            : Promise.resolve(null),
          factsActive ? window.piDesktop.memory.facts.search(q, 20) : Promise.resolve([]),
        ]);
        if (seq !== requestSeq.current) return;
        setChats(Array.isArray(page?.results) ? page.results : []);
        setNextCursor(page?.nextCursor || null);
        setTotal(page?.total || 0);
        setFacts(Array.isArray(factResults) ? factResults : []);
      } catch {
        if (seq === requestSeq.current) {
          setChats([]);
          setFacts([]);
          setTotal(0);
          setNextCursor(null);
        }
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [query, tab, roleFilter, kindFilter, toolFilter, fromFilter, toFilter, onlyChat, onlyWorkspace, activeSessionPath, cwd]);

  useEffect(() => {
    setSelected(0);
  }, [query, tab, roleFilter, kindFilter, toolFilter, fromFilter, toFilter, onlyChat, onlyWorkspace]);

  useEffect(() => {
    if (!exportOpen) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest(".recall-export-wrap")) setExportOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [exportOpen]);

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
    } else if (event.key === "Enter" && !isComposingEvent(event)) {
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

  const filterPayload = () => ({
    query: q,
    workspace: effectiveWorkspace || null,
    role: roleFilter || null,
    tool: toolFilter.trim() || null,
    sessionPath: effectiveSessionPath || null,
    from: fromIso || null,
    to: toIso || null,
    kind: kindFilter || null,
  });

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    const seq = requestSeq.current;
    setLoadingMore(true);
    try {
      const page = await window.piDesktop.recall.searchPage({ ...filterPayload(), cursor: nextCursor, limit: 50 });
      if (seq !== requestSeq.current) return;
      setChats((prev) => {
        const seen = new Set(prev.map((item) => `${item.sessionPath}:${item.entryId}`));
        return [...prev, ...page.results.filter((item) => !seen.has(`${item.sessionPath}:${item.entryId}`))];
      });
      setNextCursor(page.nextCursor || null);
      setTotal(page.total || 0);
    } catch {
    } finally {
      setLoadingMore(false);
    }
  };

  const exportTrail = async (format: "json" | "md") => {
    setExportOpen(false);
    if (exporting) return;
    setExporting(true);
    setExportStatus(null);
    try {
      const result = await window.piDesktop.recall.export({ ...filterPayload(), format, limit: 500 });
      if (result?.canceled) setExportStatus("Export canceled");
      else setExportStatus(`Exported ${result.count ?? 0} event${result.count === 1 ? "" : "s"} to ${result.filePath || "file"}`);
    } catch (err) {
      setExportStatus(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  const clearFilters = () => {
    setRoleFilter("");
    setKindFilter("");
    setToolFilter("");
    setFromFilter("");
    setToFilter("");
    setOnlyChat(false);
    setOnlyWorkspace(false);
    setWorkspaceScope("");
  };

  const indexedText = stats
    ? `${stats.sessions} chat${stats.sessions === 1 ? "" : "s"} · ${formatNumber(stats.messages)} indexed message${stats.messages === 1 ? "" : "s"}`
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
        ref={dialogRef}
        className="modal-card modal-xlarge recall-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Recall"
        tabIndex={-1}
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
          <SearchInput
            unstyled
            className="recall-search-box"
            inputRef={inputRef}
            type="text"
            inputClassName="recall-input"
            iconSize={16}
            showClear={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="Search messages, decisions, tools, files…"
            spellCheck={false}
            aria-label="Search all chats and memory"
          />
          <div className="recall-export-wrap">
            <button
              type="button"
              className="recall-reindex-btn recall-export-btn"
              onClick={() => setExportOpen((value) => !value)}
              disabled={exporting || !shouldSearch}
              title="Export trail (JSON or Markdown)"
              aria-label="Export recall trail"
              aria-haspopup="menu"
              aria-expanded={exportOpen}
            >
              <IconDownload size={14} />
            </button>
            {exportOpen && (
              <div className="recall-export-menu" role="menu" aria-label="Export format">
                <button type="button" role="menuitem" className="recall-export-item" onClick={() => void exportTrail("md")}>
                  <IconFileText size={14} /> Markdown (.md)
                </button>
                <button type="button" role="menuitem" className="recall-export-item" onClick={() => void exportTrail("json")}>
                  <IconBraces size={14} /> JSON (.json)
                </button>
              </div>
            )}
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
          {exportStatus && <span className="recall-export-status">{exportStatus}</span>}
          <span className="recall-shortcut-hint">Ctrl/Cmd+Shift+F · ↑↓ Enter · Esc</span>
        </div>
        <div className="recall-filter-row" role="group" aria-label="Recall filters">
          <HarnessSelect
            className="recall-filter-select"
            value={roleFilter}
            onChange={setRoleFilter}
            ariaLabel="Filter by role"
            data-recall-filter="role"
            options={[
              { value: "", label: "Any role" },
              { value: "user", label: "user" },
              { value: "assistant", label: "assistant" },
              { value: "tool", label: "tools" },
              { value: "toolCall", label: "tool call" },
              { value: "toolResult", label: "tool output" },
              { value: "bashExecution", label: "bash" },
              { value: "summary", label: "summary" },
            ]}
          />
          <HarnessSelect
            className="recall-filter-select"
            value={kindFilter}
            onChange={setKindFilter}
            ariaLabel="Filter by kind"
            data-recall-filter="kind"
            options={[
              { value: "", label: "Any kind" },
              { value: "tool_call", label: "tool_call" },
              { value: "tool_result", label: "tool_result" },
              { value: "compaction", label: "compaction" },
              { value: "branch_summary", label: "branch_summary" },
              { value: "custom", label: "custom" },
              { value: "summary", label: "summary" },
            ]}
          />
          <input
            className="recall-filter-input"
            value={toolFilter}
            onChange={(event) => setToolFilter(event.target.value)}
            placeholder="Tool (bash, edit…)"
            aria-label="Filter by tool name"
            spellCheck={false}
            data-recall-filter="tool"
          />
          <input
            type="date"
            className="recall-filter-input recall-filter-date"
            value={fromFilter}
            onChange={(event) => setFromFilter(event.target.value)}
            aria-label="From date"
            title="From date (UTC)"
            data-recall-filter="from"
          />
          <input
            type="date"
            className="recall-filter-input recall-filter-date"
            value={toFilter}
            onChange={(event) => setToFilter(event.target.value)}
            aria-label="To date"
            title="To date (UTC)"
            data-recall-filter="to"
          />
          <button
            type="button"
            className={`recall-filter-toggle recall-scope-chip ${onlyChat ? "is-active" : ""}`}
            aria-pressed={onlyChat}
            disabled={!activeSessionPath}
            onClick={() => setOnlyChat((value) => !value)}
            title={activeSessionPath ? "Only results from the active chat" : "No active chat"}
            data-recall-filter="chat"
          >
            This chat
          </button>
          <button
            type="button"
            className={`recall-filter-toggle recall-scope-chip ${onlyWorkspace ? "is-active" : ""}`}
            aria-pressed={onlyWorkspace}
            disabled={!cwd}
            onClick={() => setOnlyWorkspace((value) => !value)}
            title={cwd || "No workspace"}
            data-recall-filter="workspace"
          >
            This workspace
          </button>
          {hasFilters && (
            <button type="button" className="recall-filter-clear" onClick={clearFilters}>
              Clear filters
            </button>
          )}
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
            Chats{shouldSearch && tab !== "facts" ? ` · ${total || chatCount}` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "facts"}
            className={`recall-tab ${tab === "facts" ? "is-active" : ""}`}
            onClick={() => setTab("facts")}
          >
            Facts{q && tab !== "chats" ? ` · ${facts.length}` : ""}
          </button>
        </div>

        <div className="modal-scroll recall-results">
          {!shouldSearch && (
            <EmptyState
              unstyled
              className="recall-empty"
              icon={<IconSearch size={26} />}
              title="Search everything you and Pi have worked through"
              titleClassName="recall-empty-title"
              message="Every branch of every chat — including rolled-back turns and tool output — plus long-term memory facts. Narrow results with role, kind, tool, date, chat or workspace filters."
              messageClassName="recall-empty-sub"
            />
          )}
          {shouldSearch && loading && flatItems.length === 0 && <div className="modal-empty">Searching…</div>}
          {shouldSearch && !loading && flatItems.length === 0 && (
            <EmptyState
              unstyled
              className="modal-empty"
              title={q ? `No matches for “${q}”.` : "No matches for the current filters."}
            />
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
                      {(result.checkpointId || (result.kind && (result.kind === "custom" || result.kind !== result.role))) && (
                        <div className="recall-result-flags">
                          {result.checkpointId && <span className="recall-flag is-checkpoint">checkpoint</span>}
                          {result.kind &&
                            (result.kind === "custom" || result.kind !== result.role) &&
                            result.kind !== "tool_call" &&
                            result.kind !== "tool_result" && (
                              <span className="recall-flag">
                                {result.kind === "custom" ? result.customType || result.kind : result.kind}
                              </span>
                            )}
                        </div>
                      )}
                      {result.toolArgs && <div className="recall-args">{result.toolArgs}</div>}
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

          {tab !== "facts" && nextCursor && (
            <button type="button" className="recall-load-more" onClick={() => void loadMore()} disabled={loadingMore}>
              {loadingMore ? "Loading…" : `Load more · ${chats.length} of ${total}`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

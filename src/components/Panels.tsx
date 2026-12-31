import React, { useEffect, useMemo, useState } from "react";
import {
  IconBrain,
  IconCheck,
  IconCircleCheck,
  IconClipboardList,
  IconAlertTriangle,
  IconMap,
  IconCpu,
  IconCopy,
  IconFolder,
  IconFileText,
  IconRefresh,
  IconDeviceFloppy,
  IconExternalLink,
  IconFolderOpen,
  IconCoin,
  IconDatabase,
  IconPlus,
  IconTrash,
  IconSearch,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { hasTaskNumberPrefix } from "../lib/todo";
import { basenameOf, formatBytes, formatCost, formatNumber, formatTime, homeShorten } from "../lib/format";
import { effectiveContextBudget } from "../lib/context";
import { Markdown } from "./chat/Markdown";
import { ContextBreakdown } from "./ContextBreakdown";
import { Spinner } from "./Spinner";
import { HarnessSelect } from "./HarnessSelect";
import type {
  MemoryFact,
  MemoryFactSummary,
  MemoryFileInfo,
  MemoryIndexInfo,
  MemorySearchResult,
  TodoItem,
} from "../types";

export function PlanPanel() {
  const planState = useApp((s) => s.planState);
  const [copied, setCopied] = useState(false);
  const steps = planState.plan
    ? planState.plan.split("\n").filter((line) => /^\s*(?:\d+[.)]|[-*])\s+/.test(line)).length
    : 0;
  if (!planState.plan && !planState.active) {
    return (
      <div className="rail-empty">
        <div className="rail-empty-icon">
          <IconMap size={26} />
        </div>
        <div className="rail-empty-title">No plan yet</div>
        <p>Switch to Plan mode in the composer and ask the agent to research and draft a plan.</p>
      </div>
    );
  }
  return (
    <div className="plan-panel">
      <div className="plan-panel-head">
        <div>
          <div className="rail-eyebrow">
            {planState.active ? <span className="badge badge-accent">Plan mode active</span> : <span className="badge">Saved plan</span>}
          </div>
          <h2 className="plan-panel-title">{planState.title || "Implementation plan"}</h2>
          <div className="plan-panel-meta">
            {steps > 0 && <span>{steps} step{steps === 1 ? "" : "s"}</span>}
            {planState.updatedAt && <span>Updated {formatTime(planState.updatedAt)}</span>}
          </div>
        </div>
        <button
          className="icon-btn"
          title="Copy plan"
          onClick={() => {
            void navigator.clipboard?.writeText(planState.plan);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <IconCheck size={15} /> : <IconCopy size={15} />}
        </button>
      </div>
      {planState.plan ? (
        <div className="plan-panel-body">
          <Markdown compact>{planState.plan}</Markdown>
        </div>
      ) : (
        <div className="rail-empty-inline">Plan mode is on — the agent hasn't published a plan yet.</div>
      )}
    </div>
  );
}

function TodoStatusIcon({ status }: { status: TodoItem["status"] }) {
  if (status === "done") return <IconCircleCheck size={17} />;
  if (status === "in_progress") return <Spinner size={17} />;
  if (status === "blocked") return <IconAlertTriangle size={17} />;
  return <span className="todo-pending-dot" />;
}

export function TodoPanel() {
  const items = useApp((s) => s.todoItems);
  const done = items.filter((i) => i.status === "done").length;
  const percent = items.length ? Math.round((done / items.length) * 100) : 0;
  if (!items.length) {
    return (
      <div className="rail-empty">
        <div className="rail-empty-icon">
          <IconClipboardList size={26} />
        </div>
        <div className="rail-empty-title">No task list yet</div>
        <p>For multi-step work the agent maintains a visible todo list with completion reports.</p>
      </div>
    );
  }
  return (
    <div className="todo-panel">
      <div className="todo-panel-head">
        <div className="todo-progress-row">
          <span className="todo-progress-label">
            {done}/{items.length} done
          </span>
          <span className="todo-progress-percent">{percent}%</span>
        </div>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${percent}%` }} />
        </div>
      </div>
      <div className="todo-list">
        {items.map((item) => (
          <div key={item.id} className={`todo-card status-${item.status}`}>
            <div className="todo-card-head">
              <span className="todo-card-icon">
                <TodoStatusIcon status={item.status} />
              </span>
              <div className="todo-card-main">
                <div className="todo-card-title">
                  {!hasTaskNumberPrefix(item.title) && <span className="todo-id">#{item.id}</span>}
                  {item.title}
                </div>
                <div className="todo-card-status">{item.status.replace("_", " ")}</div>
              </div>
            </div>
            {item.details && <div className="todo-card-details">{item.details}</div>}
            {item.report && (
              <div className={`todo-card-report ${item.status === "blocked" ? "is-blocked" : ""}`}>
                <span className="todo-report-label">{item.status === "blocked" ? "Blocker" : "Report"}</span>
                {item.report}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function MemoryPanel({ initialFactId, embedded }: { initialFactId?: string; embedded?: boolean } = {}) {
  const pushToast = useApp((s) => s.pushToast);
  const modal = useApp((s) => s.modal);
  const linkedFactId = initialFactId ?? (modal?.kind === "memory" && typeof modal.payload?.factId === "string" ? modal.payload.factId : null);
  const [tab, setTab] = useState<"facts" | "docs">("facts");
  const [indexInfo, setIndexInfo] = useState<MemoryIndexInfo | null>(null);
  const [docs, setDocs] = useState<MemoryFileInfo[]>([]);

  // Facts state
  const [facts, setFacts] = useState<MemoryFactSummary[]>([]);
  const [searchResults, setSearchResults] = useState<MemorySearchResult[] | null>(null);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<MemoryFact | null>(null);
  const [isDraft, setIsDraft] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editTags, setEditTags] = useState("");
  const [factLoading, setFactLoading] = useState(false);
  const [factSaving, setFactSaving] = useState(false);
  const [listLoading, setListLoading] = useState(false);

  // Protected docs state
  const [docName, setDocName] = useState("soul.md");
  const [docContent, setDocContent] = useState("");
  const [docSaved, setDocSaved] = useState("");
  const [docLoading, setDocLoading] = useState(false);
  const [docSaving, setDocSaving] = useState(false);

  const factDirty = isDraft
    ? Boolean(editTitle.trim() || editBody.trim() || editTags.trim())
    : Boolean(
        loaded &&
          (editTitle !== loaded.title ||
            editBody !== loaded.body ||
            editTags !== loaded.tags.join(", ")),
      );
  const docDirty = docContent !== docSaved;

  const refreshIndex = async () => {
    try {
      const info = await window.piDesktop.memory.index();
      setIndexInfo(info);
      setDocs(info.docs || []);
      return info;
    } catch (error) {
      pushToast(`Memory index failed: ${error instanceof Error ? error.message : String(error)}`, "error");
      return null;
    }
  };

  const loadFacts = async (q: string) => {
    setListLoading(true);
    try {
      if (q.trim()) {
        const results = await window.piDesktop.memory.facts.search(q.trim(), 50);
        setSearchResults(results);
      } else {
        const list = await window.piDesktop.memory.facts.list({ limit: 1000 });
        setFacts(list);
        setSearchResults(null);
      }
    } catch (error) {
      pushToast(`Memory list failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      setListLoading(false);
    }
  };

  const loadDoc = async (name: string) => {
    setDocLoading(true);
    try {
      const data = await window.piDesktop.memory.read(name);
      setDocName(name);
      setDocContent(data.content || "");
      setDocSaved(data.content || "");
    } catch (error) {
      pushToast(`Document read failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      setDocLoading(false);
    }
  };

  useEffect(() => {
    void refreshIndex();
    void loadFacts("");
    void loadDoc("soul.md");
  }, []);

  useEffect(() => {
    if (tab !== "facts") return;
    const timer = window.setTimeout(() => {
      void loadFacts(query);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [query, tab]);

  const switchTab = (next: "facts" | "docs") => {
    if (next === tab) return;
    if (tab === "facts" && factDirty && !window.confirm("Discard unsaved fact changes?")) return;
    if (tab === "docs" && docDirty && !window.confirm(`Discard unsaved changes in ${docName}?`)) return;
    setTab(next);
  };

  const selectDoc = (name: string) => {
    if (name === docName) return;
    if (docDirty && !window.confirm(`Discard unsaved changes in ${docName}?`)) return;
    void loadDoc(name);
  };

  const saveDoc = async () => {
    if (!docDirty || docSaving) return;
    setDocSaving(true);
    try {
      const info = await window.piDesktop.memory.write(docName, docContent);
      setDocSaved(docContent);
      setDocs((prev) => prev.map((doc) => (doc.name === docName ? { ...doc, ...info } : doc)));
      await refreshIndex();
      pushToast(`Saved ${docName}`, "info");
    } catch (error) {
      pushToast(`Save failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      setDocSaving(false);
    }
  };

  const loadFact = async (id: string) => {
    setFactLoading(true);
    try {
      const fact = await window.piDesktop.memory.facts.get(id);
      if (!fact) {
        pushToast(`Fact not found: ${id}`, "error");
        return;
      }
      setSelectedId(fact.id);
      setLoaded(fact);
      setIsDraft(false);
      setEditTitle(fact.title);
      setEditBody(fact.body);
      setEditTags(fact.tags.join(", "));
    } catch (error) {
      pushToast(`Fact read failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      setFactLoading(false);
    }
  };

  const selectFact = (id: string) => {
    if (id === selectedId && !isDraft) return;
    if (factDirty && !window.confirm("Discard unsaved fact changes?")) return;
    void loadFact(id);
  };

  useEffect(() => {
    if (!linkedFactId) return;
    setTab("facts");
    void loadFact(linkedFactId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedFactId]);

  const startNewFact = () => {
    if (factDirty && !window.confirm("Discard unsaved fact changes?")) return;
    setSelectedId(null);
    setLoaded(null);
    setIsDraft(true);
    setEditTitle("");
    setEditBody("");
    setEditTags("");
  };

  const cancelDraft = () => {
    setSelectedId(null);
    setLoaded(null);
    setIsDraft(false);
    setEditTitle("");
    setEditBody("");
    setEditTags("");
  };

  const saveFact = async () => {
    if (factSaving) return;
    const title = editTitle.trim();
    if (!title) {
      pushToast("Fact title is required", "warning");
      return;
    }
    setFactSaving(true);
    try {
      const tags = editTags
        .split(/[,\n]/g)
        .map((tag) => tag.trim())
        .filter(Boolean);
      const fact = isDraft || !selectedId
        ? await window.piDesktop.memory.facts.add({ title, body: editBody, tags })
        : await window.piDesktop.memory.facts.update(selectedId, { title, body: editBody, tags });
      setSelectedId(fact.id);
      setLoaded(fact);
      setIsDraft(false);
      setEditTitle(fact.title);
      setEditBody(fact.body);
      setEditTags(fact.tags.join(", "));
      await refreshIndex();
      await loadFacts(query);
      pushToast(`Saved ${fact.id}`, "info");
    } catch (error) {
      pushToast(`Save failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      setFactSaving(false);
    }
  };

  const deleteFact = async () => {
    if (isDraft) {
      cancelDraft();
      return;
    }
    if (!selectedId) return;
    if (!window.confirm(`Delete ${selectedId}?`)) return;
    setFactSaving(true);
    try {
      await window.piDesktop.memory.facts.delete(selectedId);
      pushToast(`Deleted ${selectedId}`, "info");
      setSelectedId(null);
      setLoaded(null);
      setEditTitle("");
      setEditBody("");
      setEditTags("");
      await refreshIndex();
      await loadFacts(query);
    } catch (error) {
      pushToast(`Delete failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      setFactSaving(false);
    }
  };

  const renderSnippet = (snippet: string) => {
    const parts = snippet.split(/(\[[^\]]+\])/g);
    return parts.map((part, index) =>
      part.startsWith("[") && part.endsWith("]") ? (
        <mark key={index} className="memory-snippet-mark">
          {part.slice(1, -1)}
        </mark>
      ) : (
        <React.Fragment key={index}>{part}</React.Fragment>
      ),
    );
  };

  const docsTab = (
    <div className="memory-docs">
      <div className="memory-toolbar">
        <HarnessSelect
          className="select-input"
          value={docName}
          onChange={selectDoc}
          disabled={docLoading}
          ariaLabel="Protected document"
          options={docs.map((doc) => ({
            value: doc.name,
            label: `${doc.name}${doc.kind === "agents" ? " · instructions" : ""}${!doc.exists ? " (missing)" : ""}`,
          }))}
        />
        <button className="icon-btn" title="Reload memory" onClick={() => void refreshIndex()}>
          <IconRefresh size={15} />
        </button>
        <button
          className={`btn btn-primary btn-small ${docDirty ? "" : "is-muted"}`}
          onClick={() => void saveDoc()}
          disabled={!docDirty || docSaving}
          title="Save document"
        >
          {docSaving ? <Spinner size={14} /> : <IconDeviceFloppy size={14} />}
          <span>Save</span>
        </button>
      </div>
      <div className="memory-meta">
        <span>
          <IconFileText size={13} /> {docName}
        </span>
        {docs.find((doc) => doc.name === docName)?.exists ? (
          <span>{formatBytes(docs.find((doc) => doc.name === docName)?.size || 0)}</span>
        ) : (
          <span>missing</span>
        )}
        {docDirty && <span className="memory-dirty">unsaved changes</span>}
      </div>
      {docName === "AGENTS.md" ? (
        <div className="memory-warning">
          <IconAlertTriangle size={14} />
          <span>Instructions &amp; learning protocol for every session. Applies from the next request.</span>
        </div>
      ) : docName === "soul.md" ? (
        <div className="memory-warning">
          <IconAlertTriangle size={14} />
          <span>Core identity — edit gently. It cannot be deleted or emptied and is injected first into every prompt.</span>
        </div>
      ) : (
        <div className="memory-warning">
          <IconAlertTriangle size={14} />
          <span>Protected user document — loaded in full into every prompt. Edit sparingly.</span>
        </div>
      )}
      <textarea
        className="memory-editor"
        value={docContent}
        onChange={(e) => setDocContent(e.target.value)}
        spellCheck={false}
        disabled={docLoading}
        placeholder={docLoading ? "Loading…" : "Document is empty"}
      />
      <div className="memory-hint">
        Protected documents are loaded in full. All other durable knowledge lives as facts in SQLite and is indexed by ID — Title.
      </div>
    </div>
  );

  const factsList = searchResults !== null ? searchResults : facts;
  const listEmpty = !listLoading && factsList.length === 0;

  const factsTab = (
    <div className="memory-facts-layout">
      <div className="memory-facts-side">
        <div className="memory-search-row">
          <IconSearch size={14} />
          <input
            className="memory-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search facts…"
            aria-label="Search memory facts"
          />
          {listLoading && <Spinner size={13} />}
        </div>
        <div className="memory-index-meta">
          {indexInfo ? (
            <>
              <span>{indexInfo.factCount} facts</span>
              <span>index {formatBytes(indexInfo.indexBytes)}</span>
            </>
          ) : (
            <span>loading…</span>
          )}
        </div>
        <div className="memory-fact-list" role="listbox" aria-label="Memory facts">
          {factsList.map((item) => {
            const active = item.id === selectedId;
            const tags = item.tags.slice(0, 3).join(", ");
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={active}
                className={`memory-fact-item ${active ? "is-active" : ""}`}
                onClick={() => selectFact(item.id)}
                title={item.title}
              >
                <span className="memory-fact-id">{item.id}</span>
                <span className="memory-fact-title">{item.title}</span>
                {"snippet" in item ? (
                  <span className="memory-fact-snippet">{renderSnippet((item as MemorySearchResult).snippet)}</span>
                ) : tags ? (
                  <span className="memory-fact-tags">{tags}</span>
                ) : null}
              </button>
            );
          })}
          {listEmpty && (
            <div className="memory-empty compact">
              <div>{query.trim() ? `No facts matched “${query.trim()}”` : "No facts yet"}</div>
            </div>
          )}
        </div>
        {indexInfo?.warning && (
          <div className="memory-warning compact">
            <IconAlertTriangle size={13} />
            <span>{indexInfo.warning}</span>
          </div>
        )}
        <div className="memory-side-footer">
          <button className="btn btn-primary btn-small" onClick={startNewFact} title="Create a new fact">
            <IconPlus size={14} />
            <span>New fact</span>
          </button>
        </div>
      </div>
      <div className="memory-fact-editor">
        {isDraft || loaded ? (
          <>
            <div className="memory-meta">
              <span>
                <IconDatabase size={13} /> {isDraft ? "new fact" : loaded?.id || selectedId}
              </span>
              {loaded?.updatedAt ? <span>Updated {formatTime(loaded.updatedAt)}</span> : null}
              {factDirty && <span className="memory-dirty">unsaved changes</span>}
            </div>
            <input
              className="memory-input memory-title-input"
              value={editTitle}
              maxLength={120}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder="Fact title (≤120 characters)"
              aria-label="Fact title"
              disabled={factLoading}
            />
            <input
              className="memory-input"
              value={editTags}
              onChange={(e) => setEditTags(e.target.value)}
              placeholder="tags (comma separated, e.g. preferences, ui)"
              aria-label="Fact tags"
              disabled={factLoading}
            />
            <textarea
              className="memory-editor memory-fact-body"
              value={editBody}
              onChange={(e) => setEditBody(e.target.value)}
              spellCheck={false}
              placeholder="Fact body — full text loaded on demand by the memory tool"
              disabled={factLoading}
            />
            <div className="memory-fact-actions">
              <button
                className={`btn btn-primary btn-small ${factDirty ? "" : "is-muted"}`}
                onClick={() => void saveFact()}
                disabled={!factDirty || factSaving || !editTitle.trim()}
                title="Save fact"
              >
                {factSaving ? <Spinner size={14} /> : <IconDeviceFloppy size={14} />}
                <span>Save</span>
              </button>
              <button
                className="btn btn-small"
                onClick={() => void deleteFact()}
                disabled={factSaving}
                title="Delete fact"
              >
                <IconTrash size={14} />
                <span>Delete</span>
              </button>
              {isDraft && (
                <button className="btn btn-small" onClick={cancelDraft} disabled={factSaving}>
                  Cancel
                </button>
              )}
            </div>
            <div className="memory-hint">
              Only ID — Title is injected into the prompt; the body is loaded on demand via the memory tool.
            </div>
          </>
        ) : (
          <div className="memory-empty">
            <div className="memory-empty-icon">
              <IconDatabase size={26} />
            </div>
            <div className="memory-empty-title">Select a fact or create a new one</div>
            <p>Facts live in SQLite/FTS5. The prompt receives only a compact ID — Title index; bodies load with memory get/search.</p>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className={`memory-panel ${embedded ? "is-embedded" : ""}`}>
      <div className="memory-tabs" role="tablist" aria-label="Memory sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "facts"}
          className={`memory-tab ${tab === "facts" ? "is-active" : ""}`}
          onClick={() => switchTab("facts")}
        >
          <IconDatabase size={14} />
          <span>Facts</span>
          {indexInfo ? <span className="memory-tab-count">{indexInfo.factCount}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "docs"}
          className={`memory-tab ${tab === "docs" ? "is-active" : ""}`}
          onClick={() => switchTab("docs")}
        >
          <IconFileText size={14} />
          <span>Docs</span>
        </button>
        <div className="memory-tab-spacer" />
        <button
          className="icon-btn"
          title="Reload memory"
          onClick={() => {
            void refreshIndex();
            void loadFacts(query);
            if (tab === "docs") void loadDoc(docName);
          }}
        >
          <IconRefresh size={15} />
        </button>
      </div>
      {tab === "facts" ? factsTab : docsTab}
    </div>
  );
}

function CompactionSection() {
  const model = useApp((s) => s.model);
  const stats = useApp((s) => s.stats);
  const rpcStatus = useApp((s) => s.rpcStatus);
  const compacting = useApp((s) => s.compacting);
  const autoCompactionEnabled = useApp((s) => s.autoCompactionEnabled);
  const compactionSettings = useApp((s) => s.compactionSettings);
  const compactionLoading = useApp((s) => s.compactionLoading);
  const compactionSaving = useApp((s) => s.compactionSaving);
  const loadCompactionSettings = useApp((s) => s.loadCompactionSettings);
  const setAutoCompaction = useApp((s) => s.setAutoCompaction);
  const updateCompactionSettings = useApp((s) => s.updateCompactionSettings);
  const [limitText, setLimitText] = useState("");
  const [keepText, setKeepText] = useState("");

  useEffect(() => {
    void loadCompactionSettings();
  }, [loadCompactionSettings, model?.provider, model?.id, model?.contextWindow]);

  useEffect(() => {
    if (!compactionSettings) return;
    setLimitText(String(compactionSettings.limit || ""));
    setKeepText(String(compactionSettings.keepRecentTokens));
  }, [compactionSettings?.modelKey, compactionSettings?.limit, compactionSettings?.keepRecentTokens]);

  const window = Math.max(0, Number(model?.contextWindow || compactionSettings?.contextWindow || 0));
  if (!compactionSettings) {
    return (
      <section className="context-section compaction-section">
        <div className="context-section-title">Compaction</div>
        <div className="context-empty">
          {compactionLoading ? "Loading compaction settings…" : "Compaction settings are unavailable."}
        </div>
        {!compactionLoading && (
          <div className="compaction-actions">
            <span className="compaction-status">Could not read Pi settings</span>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => void loadCompactionSettings()}>
              <IconRefresh size={13} /> Retry
            </button>
          </div>
        )}
      </section>
    );
  }

  const limitValue = Number(limitText);
  const keepValue = Number(keepText);
  const limitValid = Number.isSafeInteger(limitValue) && limitValue > 1024;
  const keepValid = Number.isSafeInteger(keepValue) && keepValue >= 0;
  let validationError = "";
  if (!window || window <= 2048) {
    validationError = "Context window is too small to configure compaction.";
  } else if (!limitValid) {
    validationError = "Context limit must be an integer greater than 1024 tokens.";
  } else if (limitValue > window - 1024) {
    validationError = `Context limit must be at most ${formatNumber(window - 1024)} tokens (1024 reserve is required).`;
  } else if (!keepValid) {
    validationError = "Keep recent must be a non-negative integer.";
  } else if (!(keepValue < limitValue - 1024)) {
    validationError = `Keep recent must be less than ${formatNumber(Math.max(0, limitValue - 1024))} tokens.`;
  }

  const dirty = limitValue !== compactionSettings.limit || keepValue !== compactionSettings.keepRecentTokens;
  const hasOverride = Boolean(compactionSettings.hasOverride);
  const minLimit = Math.min(2048, Math.max(1025, window - 1024));
  const maxLimit = Math.max(minLimit, window - 1024);
  const rangeValue = Math.min(maxLimit, Math.max(minLimit, Number.isFinite(limitValue) && limitValue > 0 ? limitValue : compactionSettings.limit));
  const displayLimit = limitValid ? limitValue : compactionSettings.limit;
  const limitPct = window > 0 ? Math.max(0, Math.min(100, (Math.min(displayLimit, window) / window) * 100)) : 0;
  const tokens = stats?.contextUsage?.tokens ?? null;
  const usagePct = tokens != null && window > 0 ? Math.max(0, Math.min(100, (tokens / window) * 100)) : 0;
  const usageOfLimit = tokens != null && displayLimit > 0 ? (tokens / displayLimit) * 100 : null;
  const highUsage = usageOfLimit != null && usageOfLimit >= 85;
  const applyDisabled = Boolean(validationError) || !dirty || compactionSaving || rpcStatus !== "ready";

  const handleApply = async () => {
    if (applyDisabled) return;
    await updateCompactionSettings({ limit: limitValue, keepRecentTokens: keepValue });
  };

  return (
    <section className="context-section compaction-section">
      <div className="compaction-head">
        <div className="context-section-title">Compaction</div>
        <div className="compaction-auto">
          <span className="compaction-auto-label">Auto-compaction</span>
          <span className="compaction-auto-state">{autoCompactionEnabled ? "On" : "Off"}</span>
          <button
            type="button"
            className={`toggle ${autoCompactionEnabled ? "is-on" : ""}`}
            onClick={() => void setAutoCompaction(!autoCompactionEnabled)}
            aria-label="Auto-compaction"
            aria-pressed={autoCompactionEnabled}
            title={autoCompactionEnabled ? "Auto-compaction is on — click to turn it off" : "Auto-compaction is off — click to turn it on"}
            disabled={rpcStatus !== "ready" || compactionSaving}
          >
            <span />
          </button>
        </div>
      </div>

      {!autoCompactionEnabled && (
        <div className="compaction-warning">
          <IconAlertTriangle size={14} />
          <span>Auto-compaction is off — context will grow until you compact manually.</span>
        </div>
      )}

      <div className="compaction-bar-wrap">
        <div
          className="compaction-bar"
          role="img"
          aria-label={`Context ${tokens != null ? formatNumber(tokens) : "0"} of ${formatNumber(window)} window; compaction limit ${formatNumber(displayLimit)}`}
        >
          <div className={`compaction-bar-usage ${highUsage ? "is-high" : ""}`} style={{ width: `${usagePct}%` }} />
          <div className="compaction-bar-limit-zone" style={{ left: `${limitPct}%` }} />
          <input
            type="range"
            className="compaction-range"
            min={minLimit}
            max={maxLimit}
            step={1}
            value={rangeValue}
            onChange={(e) => setLimitText(e.target.value)}
            aria-label="Context compaction limit"
            title={`Drag to set the compaction limit (${formatNumber(rangeValue)} tokens)`}
            disabled={Boolean(validationError && !limitValid) || compactionSaving}
          />
        </div>
        <div className="compaction-scale">
          <span>0</span>
          <span>Limit {formatNumber(displayLimit)}</span>
          <span>Window {formatNumber(window)}</span>
        </div>
      </div>

      <div className="compaction-fields">
        <label className="compaction-field">
          <span className="compaction-field-label">Context limit</span>
          <input
            className="text-input compaction-input"
            type="number"
            inputMode="numeric"
            value={limitText}
            onChange={(e) => setLimitText(e.target.value)}
            disabled={compactionSaving || rpcStatus !== "ready"}
            aria-label="Context limit in tokens"
          />
          <span className="compaction-field-hint">Compacts when context exceeds this budget</span>
        </label>
        <label className="compaction-field">
          <span className="compaction-field-label">Keep recent</span>
          <input
            className="text-input compaction-input"
            type="number"
            inputMode="numeric"
            value={keepText}
            onChange={(e) => setKeepText(e.target.value)}
            disabled={compactionSaving || rpcStatus !== "ready"}
            aria-label="Recent tokens kept unsummarized"
          />
          <span className="compaction-field-hint">Recent tokens kept out of the summary</span>
        </label>
      </div>

      {validationError && (
        <div className="compaction-error" role="alert">
          <IconAlertTriangle size={14} />
          <span>{validationError}</span>
        </div>
      )}

      <div className="compaction-actions">
        <span className="compaction-status">
          {hasOverride ? "Saved for this model" : "Uses global defaults"}
        </span>
        <div className="compaction-buttons">
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={() => void updateCompactionSettings({ reset: true })}
            disabled={!hasOverride || compactionSaving || rpcStatus !== "ready"}
            title="Remove the model override and use global compaction defaults"
          >
            Reset
          </button>
          <button
            type="button"
            className="btn btn-primary btn-small"
            onClick={() => void handleApply()}
            disabled={applyDisabled}
            title={validationError || (dirty ? "Save and apply compaction settings" : "No changes to apply")}
          >
            {compactionSaving ? <Spinner size={13} /> : <IconDeviceFloppy size={13} />}
            Apply
          </button>
        </div>
      </div>

      {compacting && (
        <div className="compaction-pending-note">
          Compaction is running — changes here will apply after it finishes and won’t affect this run.
        </div>
      )}
      <div className="compaction-note">
        Limit = window − reserve ({formatNumber(compactionSettings.reserveTokens)} reserved).
        Global defaults: reserve {formatNumber(compactionSettings.globals.reserveTokens)}, keep recent {" "}
        {formatNumber(compactionSettings.globals.keepRecentTokens)}.
      </div>
    </section>
  );
}

export function ContextPanel() {
  const appInfo = useApp((s) => s.appInfo);
  const cwd = useApp((s) => s.cwd);
  const model = useApp((s) => s.model);
  const thinkingLevel = useApp((s) => s.thinkingLevel);
  const stats = useApp((s) => s.stats);
  const compactionSettings = useApp((s) => s.compactionSettings);
  const autoCompactionEnabled = useApp((s) => s.autoCompactionEnabled);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const activeSessionId = useApp((s) => s.activeSessionId);
  const sessionName = useApp((s) => s.sessionName);
  const activeTitle = useApp((s) => s.activeTitle);
  const messages = useApp((s) => s.messages);
  const openPath = (target: string) => {
    void window.piDesktop.openPath(target).catch(() => undefined);
  };

  const changedFiles = useMemo(() => {
    const map = new Map<string, string>();
    for (const message of messages) {
      if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block?.type !== "toolCall") continue;
        if (!["edit", "write"].includes(block.name)) continue;
        const args = block.arguments || {};
        const path = args.path || args.file_path || args.filePath;
        if (typeof path === "string" && path.trim()) map.set(path, block.name);
      }
    }
    return Array.from(map.entries()).map(([path, tool]) => ({ path, tool }));
  }, [messages]);

  const usage = stats?.contextUsage;
  const estimated = Boolean(usage?.estimated);
  const budget = effectiveContextBudget(model, compactionSettings, usage?.contextWindow);
  const limit = budget.limit || budget.window;
  const tokens = usage && typeof usage.tokens === "number" && Number.isFinite(usage.tokens) ? usage.tokens : null;
  const rawPercent =
    tokens != null && limit > 0
      ? (tokens / limit) * 100
      : typeof usage?.percent === "number" && Number.isFinite(usage.percent)
        ? usage.percent
        : null;
  const percent = rawPercent != null ? Math.max(0, Math.min(100, rawPercent)) : 0;
  const remaining = tokens != null && limit > 0 ? Math.max(0, limit - tokens) : null;
  const home = appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "");

  return (
    <div className="context-panel">
      <ContextBreakdown />
      <section className="context-section">
        <div className="context-section-title">Session</div>
        <div className="context-row">
          <span className="context-label">Title</span>
          <span className="context-value">{sessionName || activeTitle}</span>
        </div>
        <div className="context-row">
          <span className="context-label">Workspace</span>
          <button className="context-value context-link" title={cwd} onClick={() => openPath(cwd)}>
            <IconFolder size={13} /> {homeShorten(cwd, home)}
          </button>
        </div>
        <div className="context-row">
          <span className="context-label">Session</span>
          <span className="context-value context-mono" title={activeSessionPath || ""}>
            {activeSessionId || "new session"}
          </span>
        </div>
        {activeSessionPath && (
          <div className="context-row">
            <span className="context-label">File</span>
            <button className="context-value context-link context-mono" title={activeSessionPath} onClick={() => openPath(activeSessionPath)}>
              {basenameOf(activeSessionPath)}
              <IconExternalLink size={12} />
            </button>
          </div>
        )}
      </section>

      <section className="context-section">
        <div className="context-section-title">Model</div>
        <div className="context-row">
          <span className="context-label">Model</span>
          <span className="context-value context-mono">{model?.id || "—"}</span>
        </div>
        <div className="context-row">
          <span className="context-label">Provider</span>
          <span className="context-value">{model?.provider || "—"}</span>
        </div>
        <div className="context-row">
          <span className="context-label">Thinking</span>
          <span className="context-value">
            <span className="badge badge-accent">{thinkingLevel}</span>
          </span>
        </div>
        {model?.contextWindow && (
          <div className="context-row">
            <span className="context-label">Window</span>
            <span className="context-value">{formatNumber(model.contextWindow)} tokens</span>
          </div>
        )}
      </section>

      <section className="context-section">
        <div className="context-section-title">Context usage</div>
        <div className="context-usage">
          <div className="context-usage-head">
            <span>
              {usage || limit > 0
                ? `${estimated ? "≈ " : ""}${tokens != null ? formatNumber(tokens) : "—"} / ${formatNumber(limit)}`
                : "No usage yet"}
            </span>
            <span>{rawPercent != null ? `${rawPercent.toFixed(1)}%` : "—"}</span>
          </div>
          <div className="progress-track">
            <div
              className={`progress-fill ${rawPercent != null && rawPercent >= 85 ? "is-high" : ""}`}
              style={{ width: `${percent}%`, opacity: estimated ? 0.78 : 1 }}
            />
          </div>
          <div className="context-usage-note">
            {estimated ? "Estimated from messages · switches to provider usage after the next response" : "Live provider usage"}
            {remaining != null ? ` · ${formatNumber(remaining)} tokens left before compaction` : ""}
            {budget.hasSettings && budget.window > 0
              ? ` · limit ${formatNumber(limit)} of ${formatNumber(budget.window)} model window${autoCompactionEnabled ? "" : " · auto-compaction off"}`
              : ""}
          </div>
        </div>
        <div className="context-stats-grid">
          <div className="stat-card">
            <span className="stat-label">Messages</span>
            <span className="stat-value">{stats?.totalMessages ?? messages.length}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Tool calls</span>
            <span className="stat-value">{stats?.toolCalls ?? 0}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Tokens</span>
            <span className="stat-value">{formatNumber(stats?.tokens?.total ?? 0)}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">Cost</span>
            <span className="stat-value">{formatCost(stats?.cost)}</span>
          </div>
        </div>
        <div className="context-token-breakdown">
          <span>in {formatNumber(stats?.tokens?.input ?? 0)}</span>
          <span>out {formatNumber(stats?.tokens?.output ?? 0)}</span>
          <span>cache {formatNumber(stats?.tokens?.cacheRead ?? 0)}</span>
        </div>
      </section>

      <CompactionSection />

      <section className="context-section">
        <div className="context-section-title">
          Changed files {changedFiles.length > 0 && <span className="badge">{changedFiles.length}</span>}
        </div>
        {changedFiles.length === 0 ? (
          <div className="context-empty">No files edited in this conversation yet.</div>
        ) : (
          <div className="changed-files">
            {changedFiles.map((file) => (
              <button key={file.path} className="changed-file" title={file.path} onClick={() => openPath(file.path)}>
                <IconFileText size={14} />
                <span className="changed-file-path">{file.path}</span>
                <span className={`badge ${file.tool === "write" ? "badge-accent" : ""}`}>{file.tool}</span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}


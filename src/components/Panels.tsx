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
import { useI18n } from "../lib/i18n";
import { hasTaskNumberPrefix } from "../lib/todo";
import { basenameOf, formatBytes, formatCost, formatNumber, formatTime, homeShorten } from "../lib/format";
import { effectiveContextBudget } from "../lib/context";
import { Markdown } from "./chat/Markdown";
import { ContextBreakdown } from "./ContextBreakdown";
import { Spinner } from "./Spinner";
import { HarnessSelect } from "./HarnessSelect";
import { Badge, EmptyState, ProgressBar, Toggle } from "./ui";
import type {
  MemoryFact,
  MemoryFactSummary,
  MemoryFileInfo,
  MemoryIndexInfo,
  MemorySearchResult,
  TodoItem,
} from "../types";

export function PlanPanel() {
  const { t } = useI18n();
  const planState = useApp((s) => s.planState);
  const [copied, setCopied] = useState(false);
  const steps = planState.plan
    ? planState.plan.split("\n").filter((line) => /^\s*(?:\d+[.)]|[-*])\s+/.test(line)).length
    : 0;
  if (!planState.plan && !planState.active) {
    return (
      <EmptyState
        unstyled
        className="rail-empty"
        icon={
          <div className="rail-empty-icon">
            <IconMap size={26} />
          </div>
        }
        title={t("panels.plan.emptyTitle")}
        titleClassName="rail-empty-title"
      >
        <p>{t("panels.plan.emptyBody")}</p>
      </EmptyState>
    );
  }
  return (
    <div className="plan-panel">
      <div className="plan-panel-head">
        <div>
          <div className="rail-eyebrow">
            {planState.active ? <Badge tone="accent">{t("panels.plan.activeBadge")}</Badge> : <Badge>{t("panels.plan.savedBadge")}</Badge>}
          </div>
          <h2 className="plan-panel-title">{planState.title || t("panels.plan.defaultTitle")}</h2>
          <div className="plan-panel-meta">
            {steps > 0 && <span>{t("panels.plan.steps", { count: steps })}</span>}
            {planState.updatedAt && <span>{t("context.updated", { time: formatTime(planState.updatedAt) })}</span>}
          </div>
        </div>
        <button
          className="icon-btn"
          title={t("panels.plan.copy")}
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
        <div className="rail-empty-inline">{t("panels.plan.pending")}</div>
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
  const { t } = useI18n();
  const items = useApp((s) => s.todoItems);
  const done = items.filter((i) => i.status === "done").length;
  const percent = items.length ? Math.round((done / items.length) * 100) : 0;
  const progressValue = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  if (!items.length) {
    return (
      <EmptyState
        unstyled
        className="rail-empty"
        icon={
          <div className="rail-empty-icon">
            <IconClipboardList size={26} />
          </div>
        }
        title={t("panels.todo.emptyTitle")}
        titleClassName="rail-empty-title"
      >
        <p>{t("panels.todo.emptyBody")}</p>
      </EmptyState>
    );
  }
  return (
    <div className="todo-panel">
      <div className="todo-panel-head">
        <div className="todo-progress-row">
          <span className="todo-progress-label">
            {t("panels.todo.doneCount", { done, total: items.length })}
          </span>
          <span className="todo-progress-percent">{percent}%</span>
        </div>
        <ProgressBar
          bare
          className="progress-track"
          barClassName="progress-fill"
          value={progressValue}
          role="progressbar"
          aria-label={t("panels.todo.doneCount", { done, total: items.length })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressValue}
        />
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
                <div className="todo-card-status">{t(`panels.todo.status.${item.status}`) === `panels.todo.status.${item.status}` ? item.status.replace("_", " ") : t(`panels.todo.status.${item.status}`)}</div>
              </div>
            </div>
            {item.details && <div className="todo-card-details">{item.details}</div>}
            {item.report && (
              <div className={`todo-card-report ${item.status === "blocked" ? "is-blocked" : ""}`}>
                <span className="todo-report-label">{item.status === "blocked" ? t("panels.todo.blocker") : t("panels.todo.report")}</span>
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
  const { t } = useI18n();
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
      pushToast(t("panels.memory.indexFailed", { error: error instanceof Error ? error.message : String(error) }), "error");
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
      pushToast(t("panels.memory.listFailed", { error: error instanceof Error ? error.message : String(error) }), "error");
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
      pushToast(t("panels.memory.docReadFailed", { error: error instanceof Error ? error.message : String(error) }), "error");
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
    if (tab === "facts" && factDirty && !window.confirm(t("panels.memory.discardFactChanges"))) return;
    if (tab === "docs" && docDirty && !window.confirm(t("panels.memory.discardDocChanges", { name: docName }))) return;
    setTab(next);
  };

  const selectDoc = (name: string) => {
    if (name === docName) return;
    if (docDirty && !window.confirm(t("panels.memory.discardDocChanges", { name: docName }))) return;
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
      pushToast(t("panels.memory.savedDoc", { name: docName }), "info");
    } catch (error) {
      pushToast(t("panels.memory.saveFailed", { error: error instanceof Error ? error.message : String(error) }), "error");
    } finally {
      setDocSaving(false);
    }
  };

  const loadFact = async (id: string) => {
    setFactLoading(true);
    try {
      const fact = await window.piDesktop.memory.facts.get(id);
      if (!fact) {
        pushToast(t("panels.memory.factNotFound", { id }), "error");
        return;
      }
      setSelectedId(fact.id);
      setLoaded(fact);
      setIsDraft(false);
      setEditTitle(fact.title);
      setEditBody(fact.body);
      setEditTags(fact.tags.join(", "));
    } catch (error) {
      pushToast(t("panels.memory.factReadFailed", { error: error instanceof Error ? error.message : String(error) }), "error");
    } finally {
      setFactLoading(false);
    }
  };

  const selectFact = (id: string) => {
    if (id === selectedId && !isDraft) return;
    if (factDirty && !window.confirm(t("panels.memory.discardFactChanges"))) return;
    void loadFact(id);
  };

  useEffect(() => {
    if (!linkedFactId) return;
    setTab("facts");
    void loadFact(linkedFactId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedFactId]);

  const startNewFact = () => {
    if (factDirty && !window.confirm(t("panels.memory.discardFactChanges"))) return;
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
      pushToast(t("panels.memory.factTitleRequired"), "warning");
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
      pushToast(t("panels.memory.savedFact", { id: fact.id }), "info");
    } catch (error) {
      pushToast(t("panels.memory.saveFailed", { error: error instanceof Error ? error.message : String(error) }), "error");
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
    if (!window.confirm(t("panels.memory.deleteConfirm", { id: selectedId }))) return;
    setFactSaving(true);
    try {
      await window.piDesktop.memory.facts.delete(selectedId);
      pushToast(t("panels.memory.deletedFact", { id: selectedId }), "info");
      setSelectedId(null);
      setLoaded(null);
      setEditTitle("");
      setEditBody("");
      setEditTags("");
      await refreshIndex();
      await loadFacts(query);
    } catch (error) {
      pushToast(t("panels.memory.deleteFailed", { error: error instanceof Error ? error.message : String(error) }), "error");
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
          ariaLabel={t("panels.memory.protectedDocAria")}
          options={docs.map((doc) => ({
            value: doc.name,
            label: `${doc.name}${doc.kind === "agents" ? t("panels.memory.instructionsTag") : ""}${!doc.exists ? t("panels.memory.missingTag") : ""}`,
          }))}
        />
        <button className="icon-btn" title={t("panels.memory.reload")} onClick={() => void refreshIndex()}>
          <IconRefresh size={15} />
        </button>
        <button
          className={`btn btn-primary btn-small ${docDirty ? "" : "is-muted"}`}
          onClick={() => void saveDoc()}
          disabled={!docDirty || docSaving}
          title={t("panels.memory.saveDoc")}
        >
          {docSaving ? <Spinner size={14} /> : <IconDeviceFloppy size={14} />}
          <span>{t("common.save")}</span>
        </button>
      </div>
      <div className="memory-meta">
        <span>
          <IconFileText size={13} /> {docName}
        </span>
        {docs.find((doc) => doc.name === docName)?.exists ? (
          <span>{formatBytes(docs.find((doc) => doc.name === docName)?.size || 0)}</span>
        ) : (
          <span>{t("panels.memory.missing")}</span>
        )}
        {docDirty && <span className="memory-dirty">{t("panels.memory.unsaved")}</span>}
      </div>
      {docName === "AGENTS.md" ? (
        <div className="memory-warning">
          <IconAlertTriangle size={14} />
          <span>{t("panels.memory.agentsNote")}</span>
        </div>
      ) : docName === "soul.md" ? (
        <div className="memory-warning">
          <IconAlertTriangle size={14} />
          <span>{t("panels.memory.soulNote")}</span>
        </div>
      ) : (
        <div className="memory-warning">
          <IconAlertTriangle size={14} />
          <span>{t("panels.memory.userNote")}</span>
        </div>
      )}
      <textarea
        className="memory-editor"
        value={docContent}
        onChange={(e) => setDocContent(e.target.value)}
        spellCheck={false}
        disabled={docLoading}
        placeholder={docLoading ? t("panels.memory.loading") : t("panels.memory.docEmpty")}
      />
      <div className="memory-hint">
        {t("panels.memory.protectedHint")}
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
            placeholder={t("panels.memory.searchFacts")}
            aria-label={t("panels.memory.searchFactsAria")}
          />
          {listLoading && <Spinner size={13} />}
        </div>
        <div className="memory-index-meta">
          {indexInfo ? (
            <>
              <span>{t("panels.memory.factsCount", { count: indexInfo.factCount })}</span>
              <span>{t("panels.memory.indexSize", { size: formatBytes(indexInfo.indexBytes) })}</span>
            </>
          ) : (
            <span>{t("panels.memory.loadingLower")}</span>
          )}
        </div>
        <div className="memory-fact-list" role="listbox" aria-label={t("panels.memory.factsAria")}>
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
            <EmptyState
              unstyled
              className="memory-empty compact"
              title={query.trim() ? t("panels.memory.noFactsMatched", { query: query.trim() }) : t("panels.memory.noFacts")}
            />
          )}
        </div>
        {indexInfo?.warning && (
          <div className="memory-warning compact">
            <IconAlertTriangle size={13} />
            <span>{indexInfo.warning}</span>
          </div>
        )}
        <div className="memory-side-footer">
          <button className="btn btn-primary btn-small" onClick={startNewFact} title={t("panels.memory.newFactTitle")}>
            <IconPlus size={14} />
            <span>{t("panels.memory.newFact")}</span>
          </button>
        </div>
      </div>
      <div className="memory-fact-editor">
        {isDraft || loaded ? (
          <>
            <div className="memory-meta">
              <span>
                <IconDatabase size={13} /> {isDraft ? t("panels.memory.newFactLower") : loaded?.id || selectedId}
              </span>
              {loaded?.updatedAt ? <span>{t("context.updated", { time: formatTime(loaded.updatedAt) })}</span> : null}
              {factDirty && <span className="memory-dirty">{t("panels.memory.unsaved")}</span>}
            </div>
            <input
              className="memory-input memory-title-input"
              value={editTitle}
              maxLength={120}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder={t("panels.memory.factTitlePlaceholder")}
              aria-label={t("panels.memory.factTitleAria")}
              disabled={factLoading}
            />
            <input
              className="memory-input"
              value={editTags}
              onChange={(e) => setEditTags(e.target.value)}
              placeholder={t("panels.memory.factTagsPlaceholder")}
              aria-label={t("panels.memory.factTagsAria")}
              disabled={factLoading}
            />
            <textarea
              className="memory-editor memory-fact-body"
              value={editBody}
              onChange={(e) => setEditBody(e.target.value)}
              spellCheck={false}
              placeholder={t("panels.memory.factBodyPlaceholder")}
              disabled={factLoading}
            />
            <div className="memory-fact-actions">
              <button
                className={`btn btn-primary btn-small ${factDirty ? "" : "is-muted"}`}
                onClick={() => void saveFact()}
                disabled={!factDirty || factSaving || !editTitle.trim()}
                title={t("panels.memory.saveFact")}
              >
                {factSaving ? <Spinner size={14} /> : <IconDeviceFloppy size={14} />}
                <span>{t("common.save")}</span>
              </button>
              <button
                className="btn btn-small"
                onClick={() => void deleteFact()}
                disabled={factSaving}
                title={t("panels.memory.deleteFact")}
              >
                <IconTrash size={14} />
                <span>{t("panels.memory.delete")}</span>
              </button>
              {isDraft && (
                <button className="btn btn-small" onClick={cancelDraft} disabled={factSaving}>
                  {t("common.cancel")}
                </button>
              )}
            </div>
            <div className="memory-hint">
              {t("panels.memory.onlyIdHint")}
            </div>
          </>
        ) : (
          <EmptyState
            unstyled
            className="memory-empty"
            icon={
              <div className="memory-empty-icon">
                <IconDatabase size={26} />
              </div>
            }
            title={t("panels.memory.selectFact")}
            titleClassName="memory-empty-title"
          >
            <p>{t("panels.memory.emptyCopy")}</p>
          </EmptyState>
        )}
      </div>
    </div>
  );

  return (
    <div className={`memory-panel ${embedded ? "is-embedded" : ""}`}>
      <div className="memory-tabs" role="tablist" aria-label={t("panels.memory.sectionsAria")}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "facts"}
          className={`memory-tab ${tab === "facts" ? "is-active" : ""}`}
          onClick={() => switchTab("facts")}
        >
          <IconDatabase size={14} />
          <span>{t("panels.memory.factsTab")}</span>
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
          <span>{t("panels.memory.docsTab")}</span>
        </button>
        <div className="memory-tab-spacer" />
        <button
          className="icon-btn"
          title={t("panels.memory.reload")}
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
  const { t } = useI18n();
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
        <div className="context-section-title">{t("panels.compaction.title")}</div>
        <EmptyState
          unstyled
          className="context-empty"
          title={compactionLoading ? t("panels.compaction.loading") : t("panels.compaction.unavailable")}
        />
        {!compactionLoading && (
          <div className="compaction-actions">
            <span className="compaction-status">{t("panels.compaction.cannotRead")}</span>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => void loadCompactionSettings()}>
              <IconRefresh size={13} /> {t("panels.compaction.retry")}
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
    validationError = t("panels.compaction.windowTooSmall");
  } else if (!limitValid) {
    validationError = t("panels.compaction.limitInteger");
  } else if (limitValue > window - 1024) {
    validationError = t("panels.compaction.limitMax", { limit: formatNumber(window - 1024) });
  } else if (!keepValid) {
    validationError = t("panels.compaction.keepInteger");
  } else if (!(keepValue < limitValue - 1024)) {
    validationError = t("panels.compaction.keepMax", { limit: formatNumber(Math.max(0, limitValue - 1024)) });
  }

  const dirty = limitValue !== compactionSettings.limit || keepValue !== compactionSettings.keepRecentTokens;
  const hasOverride = Boolean(compactionSettings.hasOverride);
  const minLimit = Math.min(2048, Math.max(1025, window - 1024));
  const maxLimit = Math.max(minLimit, window - 1024);
  const rangeValue = Math.min(maxLimit, Math.max(minLimit, Number.isFinite(limitValue) && limitValue > 0 ? limitValue : compactionSettings.limit));
  const displayLimit = limitValid ? limitValue : compactionSettings.limit;
  const limitPct = window > 0 ? Math.max(0, Math.min(100, (Math.min(displayLimit, window) / window) * 100)) : 0;
  const tokens = stats?.contextUsage?.tokens ?? null;
  const usagePct = tokens != null && Number.isFinite(tokens) && window > 0 ? Math.max(0, Math.min(100, (tokens / window) * 100)) : 0;
  const usageValue = Math.round(usagePct * 10) / 10;
  const usageOfLimit = tokens != null && Number.isFinite(tokens) && displayLimit > 0 ? (tokens / displayLimit) * 100 : null;
  const highUsage = usageOfLimit != null && usageOfLimit >= 85;
  const applyDisabled = Boolean(validationError) || !dirty || compactionSaving || rpcStatus !== "ready";

  const handleApply = async () => {
    if (applyDisabled) return;
    await updateCompactionSettings({ limit: limitValue, keepRecentTokens: keepValue });
  };

  return (
    <section className="context-section compaction-section">
      <div className="compaction-head">
        <div className="context-section-title">{t("panels.compaction.title")}</div>
        <div className="compaction-auto">
          <span className="compaction-auto-label">{t("panels.compaction.auto")}</span>
          <span className="compaction-auto-state">{autoCompactionEnabled ? t("panels.compaction.on") : t("panels.compaction.off")}</span>
          <Toggle
            checked={autoCompactionEnabled}
            onChange={(next) => void setAutoCompaction(next)}
            aria-label={t("panels.compaction.auto")}
            title={autoCompactionEnabled ? t("panels.compaction.autoOnTitle") : t("panels.compaction.autoOffTitle")}
            disabled={rpcStatus !== "ready" || compactionSaving}
          />
        </div>
      </div>

      {!autoCompactionEnabled && (
        <div className="compaction-warning">
          <IconAlertTriangle size={14} />
          <span>{t("panels.compaction.offWarning")}</span>
        </div>
      )}

      <div className="compaction-bar-wrap">
        <div className="compaction-bar" role="group" aria-label={t("panels.compaction.title")}>
          <div
            className={`compaction-bar-usage ${highUsage ? "is-high" : ""}`}
            role="progressbar"
            aria-label={t("panels.compaction.barAria", { tokens: tokens != null ? formatNumber(tokens) : "0", window: formatNumber(window), limit: formatNumber(displayLimit) })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={usageValue}
            style={{ width: `${usagePct}%` }}
          />
          <div className="compaction-bar-limit-zone" style={{ left: `${limitPct}%` }} />
          <input
            type="range"
            className="compaction-range"
            min={minLimit}
            max={maxLimit}
            step={1}
            value={rangeValue}
            onChange={(e) => setLimitText(e.target.value)}
            aria-label={t("panels.compaction.rangeAria")}
            title={t("panels.compaction.rangeTitle", { tokens: formatNumber(rangeValue) })}
            disabled={Boolean(validationError && !limitValid) || compactionSaving}
          />
        </div>
        <div className="compaction-scale">
          <span>0</span>
          <span>{t("panels.compaction.limitLabel", { tokens: formatNumber(displayLimit) })}</span>
          <span>{t("panels.compaction.windowLabel", { tokens: formatNumber(window) })}</span>
        </div>
      </div>

      <div className="compaction-fields">
        <label className="compaction-field">
          <span className="compaction-field-label">{t("panels.compaction.contextLimit")}</span>
          <input
            className="text-input compaction-input"
            type="number"
            inputMode="numeric"
            value={limitText}
            onChange={(e) => setLimitText(e.target.value)}
            disabled={compactionSaving || rpcStatus !== "ready"}
            aria-label={t("panels.compaction.contextLimitAria")}
          />
          <span className="compaction-field-hint">{t("panels.compaction.contextLimitHint")}</span>
        </label>
        <label className="compaction-field">
          <span className="compaction-field-label">{t("panels.compaction.keepRecent")}</span>
          <input
            className="text-input compaction-input"
            type="number"
            inputMode="numeric"
            value={keepText}
            onChange={(e) => setKeepText(e.target.value)}
            disabled={compactionSaving || rpcStatus !== "ready"}
            aria-label={t("panels.compaction.keepRecentAria")}
          />
          <span className="compaction-field-hint">{t("panels.compaction.keepRecentHint")}</span>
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
          {hasOverride ? t("panels.compaction.savedForModel") : t("panels.compaction.globalDefaults")}
        </span>
        <div className="compaction-buttons">
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={() => void updateCompactionSettings({ reset: true })}
            disabled={!hasOverride || compactionSaving || rpcStatus !== "ready"}
            title={t("panels.compaction.resetTitle")}
          >
            {t("common.reset")}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-small"
            onClick={() => void handleApply()}
            disabled={applyDisabled}
            title={validationError || (dirty ? t("panels.compaction.applyTitle") : t("panels.compaction.noChanges"))}
          >
            {compactionSaving ? <Spinner size={13} /> : <IconDeviceFloppy size={13} />}
            {t("panels.compaction.apply")}
          </button>
        </div>
      </div>

      {compacting && (
        <div className="compaction-pending-note">{t("panels.compaction.runningNote")}</div>
      )}
      <div className="compaction-note">
        {t("panels.compaction.note", {
          reserve: formatNumber(compactionSettings.reserveTokens),
          globalReserve: formatNumber(compactionSettings.globals.reserveTokens),
          globalKeep: formatNumber(compactionSettings.globals.keepRecentTokens),
        })}
      </div>
    </section>
  );
}

export function ContextPanel() {
  const { t } = useI18n();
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
  const progressValue = Number.isFinite(percent) ? Math.round(percent * 10) / 10 : 0;
  const remaining = tokens != null && limit > 0 ? Math.max(0, limit - tokens) : null;
  const home = appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "");

  return (
    <div className="context-panel">
      <ContextBreakdown />
      <section className="context-section">
        <div className="context-section-title">{t("panels.context.session")}</div>
        <div className="context-row">
          <span className="context-label">{t("panels.context.title")}</span>
          <span className="context-value">{sessionName || activeTitle}</span>
        </div>
        <div className="context-row">
          <span className="context-label">{t("panels.context.workspace")}</span>
          <button className="context-value context-link" title={cwd} onClick={() => openPath(cwd)}>
            <IconFolder size={13} /> {homeShorten(cwd, home)}
          </button>
        </div>
        <div className="context-row">
          <span className="context-label">{t("panels.context.session")}</span>
          <span className="context-value context-mono" title={activeSessionPath || ""}>
            {activeSessionId || t("panels.context.newSession")}
          </span>
        </div>
        {activeSessionPath && (
          <div className="context-row">
            <span className="context-label">{t("panels.context.file")}</span>
            <button className="context-value context-link context-mono" title={activeSessionPath} onClick={() => openPath(activeSessionPath)}>
              {basenameOf(activeSessionPath)}
              <IconExternalLink size={12} />
            </button>
          </div>
        )}
      </section>

      <section className="context-section">
        <div className="context-section-title">{t("panels.context.model")}</div>
        <div className="context-row">
          <span className="context-label">{t("panels.context.model")}</span>
          <span className="context-value context-mono">{model?.id || "—"}</span>
        </div>
        <div className="context-row">
          <span className="context-label">{t("panels.context.provider")}</span>
          <span className="context-value">{model?.provider || "—"}</span>
        </div>
        <div className="context-row">
          <span className="context-label">{t("panels.context.thinking")}</span>
          <span className="context-value">
            <Badge tone="accent">{thinkingLevel}</Badge>
          </span>
        </div>
        {model?.contextWindow && (
          <div className="context-row">
            <span className="context-label">{t("panels.context.window")}</span>
            <span className="context-value">{t("panels.context.windowTokens", { tokens: formatNumber(model.contextWindow) })}</span>
          </div>
        )}
      </section>

      <section className="context-section">
        <div className="context-section-title">{t("panels.context.usage")}</div>
        <div className="context-usage">
          <div className="context-usage-head">
            <span>
              {usage || limit > 0
                ? `${estimated ? "≈ " : ""}${tokens != null ? formatNumber(tokens) : "—"} / ${formatNumber(limit)}`
                : t("panels.context.noUsage")}
            </span>
            <span>{rawPercent != null ? `${rawPercent.toFixed(1)}%` : "—"}</span>
          </div>
          <ProgressBar
            bare
            className="progress-track"
            barClassName={`progress-fill ${rawPercent != null && rawPercent >= 85 ? "is-high" : ""}`}
            value={progressValue}
            barStyle={{ opacity: estimated ? 0.78 : 1 }}
            role="progressbar"
            aria-label={t("panels.context.usage")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressValue}
          />
          <div className="context-usage-note">
            {estimated ? t("panels.context.estimatedNote") : t("panels.context.liveUsage")}
            {remaining != null ? t("panels.context.remaining", { tokens: formatNumber(remaining) }) : ""}
            {budget.hasSettings && budget.window > 0
              ? t("panels.context.limitOfWindow", { limit: formatNumber(limit), window: formatNumber(budget.window) }) +
                (autoCompactionEnabled ? "" : t("panels.context.autoOffSuffix"))
              : ""}
          </div>
        </div>
        <div className="context-stats-grid">
          <div className="stat-card">
            <span className="stat-label">{t("panels.context.messages")}</span>
            <span className="stat-value">{stats?.totalMessages ?? messages.length}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">{t("panels.context.toolCalls")}</span>
            <span className="stat-value">{stats?.toolCalls ?? 0}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">{t("panels.context.tokens")}</span>
            <span className="stat-value">{formatNumber(stats?.tokens?.total ?? 0)}</span>
          </div>
          <div className="stat-card">
            <span className="stat-label">{t("panels.context.cost")}</span>
            <span className="stat-value">{formatCost(stats?.cost)}</span>
          </div>
        </div>
        <div className="context-token-breakdown">
          <span>{t("panels.context.in", { tokens: formatNumber(stats?.tokens?.input ?? 0) })}</span>
          <span>{t("panels.context.out", { tokens: formatNumber(stats?.tokens?.output ?? 0) })}</span>
          <span>{t("panels.context.cache", { tokens: formatNumber(stats?.tokens?.cacheRead ?? 0) })}</span>
        </div>
      </section>

      <CompactionSection />

      <section className="context-section">
        <div className="context-section-title">
          {t("panels.context.changedFiles")} {changedFiles.length > 0 && <Badge>{changedFiles.length}</Badge>}
        </div>
        {changedFiles.length === 0 ? (
          <EmptyState unstyled className="context-empty" title={t("panels.context.noChangedFiles")} />
        ) : (
          <div className="changed-files">
            {changedFiles.map((file) => (
              <button key={file.path} className="changed-file" title={file.path} onClick={() => openPath(file.path)}>
                <IconFileText size={14} />
                <span className="changed-file-path">{file.path}</span>
                <Badge tone={file.tool === "write" ? "accent" : "neutral"}>{file.tool}</Badge>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}


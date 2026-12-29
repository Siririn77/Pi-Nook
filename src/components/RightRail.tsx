import React, { useEffect, useMemo, useState } from "react";
import {
  IconBrain,
  IconCheck,
  IconCircleCheck,
  IconClipboardList,
  IconAlertTriangle,
  IconLoader2,
  IconMap,
  IconCpu,
  IconCopy,
  IconX,
  IconFolder,
  IconFileText,
  IconRefresh,
  IconDeviceFloppy,
  IconExternalLink,
  IconFolderOpen,
  IconCoin,
  IconDatabase,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { basenameOf, formatBytes, formatCost, formatNumber, formatTime, homeShorten } from "../lib/format";
import { Markdown } from "./chat/Markdown";
import type { MemoryFileInfo, TodoItem } from "../types";

function PlanPanel() {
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
        <p>Enable Plan mode in the top bar and ask the agent to research and draft a plan.</p>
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
  if (status === "in_progress") return <IconLoader2 size={17} className="spin" />;
  if (status === "blocked") return <IconAlertTriangle size={17} />;
  return <span className="todo-pending-dot" />;
}

function TodoPanel() {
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
                  {!/^\s*#?\d+[.)]?\s/.test(item.title) && <span className="todo-id">#{item.id}</span>}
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

function MemoryPanel() {
  const [files, setFiles] = useState<MemoryFileInfo[]>([]);
  const [selected, setSelected] = useState<string>("soul.md");
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const pushToast = useApp((s) => s.pushToast);
  const dirty = content !== savedContent;

  const loadList = async (keepSelection = true) => {
    try {
      const list = await window.piDesktop.memory.list();
      setFiles(list);
      if (!keepSelection || !list.some((f) => f.name === selected)) {
        const first = list[0]?.name || "soul.md";
        setSelected(first);
        await loadFile(first);
      }
    } catch (error) {
      pushToast(`Memory list failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  };

  const loadFile = async (name: string) => {
    setLoading(true);
    try {
      const data = await window.piDesktop.memory.read(name);
      setSelected(name);
      setContent(data.content);
      setSavedContent(data.content);
    } catch (error) {
      pushToast(`Memory read failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadList(false);
  }, []);

  const selectFile = (name: string) => {
    if (name === selected) return;
    if (dirty && !window.confirm(`Discard unsaved changes in ${selected}?`)) return;
    void loadFile(name);
  };

  const save = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      const info = await window.piDesktop.memory.write(selected, content);
      setSavedContent(content);
      setFiles((prev) => prev.map((f) => (f.name === selected ? { ...f, size: info.size, mtime: info.mtime } : f)));
      pushToast(`Saved ${selected}`, "info");
    } catch (error) {
      pushToast(`Save failed: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const current = files.find((f) => f.name === selected);
  return (
    <div className="memory-panel">
      <div className="memory-toolbar">
        <select
          className="select-input"
          value={selected}
          onChange={(e) => selectFile(e.target.value)}
          disabled={loading}
        >
          {files.map((file) => (
            <option key={file.name} value={file.name}>
              {file.name}
              {file.kind === "agents" ? " · instructions" : ""}
            </option>
          ))}
        </select>
        <button className="icon-btn" title="Reload files" onClick={() => void loadList(true)}>
          <IconRefresh size={15} />
        </button>
        <button
          className={`btn btn-primary btn-small ${dirty ? "" : "is-muted"}`}
          onClick={() => void save()}
          disabled={!dirty || saving}
          title="Save memory file"
        >
          {saving ? <IconLoader2 size={14} className="spin" /> : <IconDeviceFloppy size={14} />}
          <span>Save</span>
        </button>
      </div>
      <div className="memory-meta">
        <span>
          <IconFileText size={13} /> {selected}
        </span>
        {current && <span>{formatBytes(current.size)}</span>}
        {dirty && <span className="memory-dirty">unsaved changes</span>}
      </div>
      {current?.kind === "agents" ? (
        <div className="memory-warning">
          <IconAlertTriangle size={14} />
          <span>Instructions &amp; learning protocol for every session. Applies from the next request.</span>
        </div>
      ) : current?.core ? (
        <div className="memory-warning">
          <IconAlertTriangle size={14} />
          <span>Core identity — edit gently. This file is injected first into every prompt.</span>
        </div>
      ) : null}
      <textarea
        className="memory-editor"
        value={content}
        onChange={(e) => setContent(e.target.value)}
        spellCheck={false}
        disabled={loading}
        placeholder={loading ? "Loading…" : "Memory file is empty"}
      />
      <div className="memory-hint">
        Files in ~/.pi/agent/memory are injected into the system prompt on every launch.
      </div>
    </div>
  );
}

function ContextPanel() {
  const appInfo = useApp((s) => s.appInfo);
  const cwd = useApp((s) => s.cwd);
  const model = useApp((s) => s.model);
  const thinkingLevel = useApp((s) => s.thinkingLevel);
  const stats = useApp((s) => s.stats);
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
  const percent = usage?.percent != null ? Math.max(0, Math.min(100, usage.percent)) : 0;
  const home = appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "");

  return (
    <div className="context-panel">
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
              {usage ? `${formatNumber(usage.tokens ?? 0)} / ${formatNumber(usage.contextWindow)}` : "No usage yet"}
            </span>
            <span>{usage?.percent != null ? `${usage.percent.toFixed(1)}%` : "—"}</span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${percent}%` }} />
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

export function RightRail() {
  const open = useApp((s) => s.rightRailOpen);
  const tab = useApp((s) => s.rightRailTab);
  const setTab = useApp((s) => s.setRightRailTab);
  const setOpen = useApp((s) => s.setRightRailOpen);
  const planState = useApp((s) => s.planState);
  const todoItems = useApp((s) => s.todoItems);
  if (!open) return null;
  const todoDone = todoItems.filter((i) => i.status === "done").length;

  const tabs = [
    { id: "plan" as const, label: "Plan", icon: <IconMap size={15} /> },
    { id: "todo" as const, label: "Todo", icon: <IconListCheckIcon /> },
    { id: "memory" as const, label: "Memory", icon: <IconBrain size={15} /> },
    { id: "context" as const, label: "Context", icon: <IconDatabase size={15} /> },
  ];

  return (
    <aside className="right-rail">
      <div className="right-rail-head">
        <div className="right-rail-tabs">
          {tabs.map((item) => (
            <button
              key={item.id}
              className={`rail-tab ${tab === item.id ? "is-active" : ""}`}
              onClick={() => setTab(item.id)}
              title={item.id === "todo" && todoItems.length ? `${item.label} \u00b7 ${todoDone}/${todoItems.length}` : item.id === "plan" && planState.active ? `${item.label} \u00b7 active` : item.label}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
        <button className="icon-btn" onClick={() => setOpen(false)} title="Close panel">
          <IconX size={16} />
        </button>
      </div>
      <div className="right-rail-body">
        {tab === "plan" && <PlanPanel />}
        {tab === "todo" && <TodoPanel />}
        {tab === "memory" && <MemoryPanel />}
        {tab === "context" && <ContextPanel />}
      </div>
    </aside>
  );
}

function IconListCheckIcon() {
  return <IconClipboardList size={15} />;
}

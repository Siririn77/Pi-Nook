import React, { useEffect, useMemo, useState } from "react";
import {
  IconAlertTriangle,
  IconBrain,
  IconCircleCheck,
  IconCircleX,
  IconFileCode,
  IconFileText,
  IconGitBranch,
  IconHistory,
  IconLayoutDashboard,
  IconRefresh,
  IconSearch,
  IconStethoscope,
  IconSitemap,
  IconTerminal2,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { ModalShell } from "./ModalShell";
import { GitPanel } from "./GitPanel";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { MemoryPanel } from "./Panels";
import { Spinner } from "./Spinner";
import { cleanLabel, formatBytes, formatDuration, formatTime, homeShorten } from "../lib/format";
import { matchesCommandQuery } from "../lib/commands";
import type { FlightEventSummary, MemoryIndexInfo, WorkbenchTab, WorkbenchTarget, WorkspaceFileReadResult } from "../types";

const TABS: Array<{ id: WorkbenchTab; label: string; icon: React.ReactNode }> = [
  { id: "overview", label: "Overview", icon: <IconLayoutDashboard size={14} /> },
  { id: "files", label: "Files", icon: <IconFileText size={14} /> },
  { id: "changes", label: "Changes", icon: <IconGitBranch size={14} /> },
  { id: "diagnostics", label: "Diagnostics", icon: <IconStethoscope size={14} /> },
  { id: "memory", label: "Memory", icon: <IconBrain size={14} /> },
  { id: "history", label: "History", icon: <IconHistory size={14} /> },
];

function targetSummary(target: WorkbenchTarget): string {
  if (target.file) return target.file;
  if (target.factId) return `fact ${target.factId}`;
  if (target.checkpointId) return `checkpoint ${target.checkpointId}`;
  if (target.query) return `“${target.query}”`;
  return "";
}

function WorkbenchOverview() {
  const workbench = useApp((s) => s.workbench);
  const setWorkbenchTab = useApp((s) => s.setWorkbenchTab);
  const setModal = useApp((s) => s.setModal);
  const cwd = useApp((s) => s.cwd);
  const sessions = useApp((s) => s.sessions);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const gitInfo = useApp((s) => s.gitInfo);
  const lspState = useApp((s) => s.lspState);
  const swarmGroups = useApp((s) => s.swarmGroups);
  const skillsState = useApp((s) => s.skillsState);
  const mcpState = useApp((s) => s.mcpState);
  const appInfo = useApp((s) => s.appInfo);
  const refreshGit = useApp((s) => s.refreshGit);
  const refreshLsp = useApp((s) => s.refreshLsp);
  const [memoryInfo, setMemoryInfo] = useState<MemoryIndexInfo | null>(null);

  useEffect(() => {
    void refreshGit(true);
    void refreshLsp(false);
    let alive = true;
    window.piDesktop.memory
      .index()
      .then((info) => {
        if (alive) setMemoryInfo(info);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [cwd, refreshGit, refreshLsp]);

  const home = appInfo?.homeDir || "";
  const session = sessions.find((item) => item.path === activeSessionPath) || null;
  const sessionTitle = cleanLabel(session?.title || session?.name || "No active chat");
  const changedCount = gitInfo?.isRepo ? gitInfo.changedCount : 0;
  const runningGroups = swarmGroups.filter((group) => group.status === "running");
  const activeAgents = runningGroups.reduce(
    (sum, group) => sum + group.agents.filter((agent) => agent.status === "running" || agent.status === "queued").length,
    0,
  );
  const targetText = targetSummary(workbench.target);

  return (
    <div className="workbench-overview">
      {targetText && (
        <div className="workbench-deeplink">
          <span>Target</span>
          <code title={targetText}>{targetText}</code>
          {workbench.target.file && (
            <button className="btn btn-ghost btn-small workbench-open-target" onClick={() => setWorkbenchTab("files", workbench.target)}>
              Open file
            </button>
          )}
          {workbench.target.factId && (
            <button className="btn btn-ghost btn-small workbench-open-target" onClick={() => setWorkbenchTab("memory", workbench.target)}>
              Open fact
            </button>
          )}
        </div>
      )}
      <div className="workbench-cards">
        <button type="button" className="workbench-card" data-card="session" onClick={() => setModal({ kind: "context" })}>
          <span className="workbench-card-label">Session</span>
          <span className="workbench-card-value">{sessionTitle}</span>
          <span className="workbench-card-meta">{cwd ? homeShorten(cwd, home) : "No workspace"}</span>
        </button>
        <button type="button" className="workbench-card" data-card="changes" onClick={() => setWorkbenchTab("changes")}>
          <span className="workbench-card-label">Changes</span>
          <span className="workbench-card-value">
            {gitInfo?.isRepo ? `${changedCount} changed` : "No repository"}
          </span>
          <span className="workbench-card-meta">
            {gitInfo?.isRepo ? `${gitInfo.detached ? "detached HEAD" : gitInfo.branch || "HEAD"}${gitInfo.head ? ` · ${gitInfo.head}` : ""}` : "Git not initialized"}
          </span>
        </button>
        <button type="button" className="workbench-card" data-card="diagnostics" onClick={() => setWorkbenchTab("diagnostics")}>
          <span className="workbench-card-label">Diagnostics</span>
          <span className="workbench-card-value">
            {lspState ? `${lspState.errors} errors · ${lspState.warnings} warnings` : "Not checked"}
          </span>
          <span className="workbench-card-meta">
            {lspState
              ? `${lspState.servers.filter((s) => s.availability === "available").length}/${lspState.servers.length} servers available`
              : "LSP diagnostics"}
          </span>
        </button>
        <button type="button" className="workbench-card" data-card="memory" onClick={() => setWorkbenchTab("memory")}>
          <span className="workbench-card-label">Memory</span>
          <span className="workbench-card-value">{memoryInfo ? `${memoryInfo.factCount} facts` : "…"}</span>
          <span className="workbench-card-meta">{memoryInfo ? `${memoryInfo.docs.length} protected docs` : "Loading memory index"}</span>
        </button>
        <button type="button" className="workbench-card" data-card="swarm" onClick={() => setModal({ kind: "swarm", payload: { view: "list" } })}>
          <span className="workbench-card-label">Swarm</span>
          <span className="workbench-card-value">{runningGroups.length ? `${runningGroups.length} running` : "Idle"}</span>
          <span className="workbench-card-meta">{activeAgents ? `${activeAgents} active agents` : "No active subagents"}</span>
        </button>
        <button type="button" className="workbench-card" data-card="integrations" onClick={() => setModal({ kind: "mcp" })}>
          <span className="workbench-card-label">Integrations</span>
          <span className="workbench-card-value">
            {mcpState ? `${mcpState.servers.length} MCP` : "MCP"} · {skillsState ? `${skillsState.skills.filter((s) => s.enabled && s.status === "ok").length} skills` : "skills"}
          </span>
          <span className="workbench-card-meta">MCP servers, LSP and skills</span>
        </button>
      </div>
      <div className="workbench-quick-links">
        <button type="button" className="btn btn-ghost btn-small workbench-quick" onClick={() => setWorkbenchTab("files")}>
          <IconFileText size={13} /> Files
        </button>
        <button type="button" className="btn btn-ghost btn-small workbench-quick" onClick={() => setWorkbenchTab("changes")}>
          <IconGitBranch size={13} /> Changes
        </button>
        <button type="button" className="btn btn-ghost btn-small workbench-quick" onClick={() => setWorkbenchTab("diagnostics")}>
          <IconStethoscope size={13} /> Diagnostics
        </button>
        <button type="button" className="btn btn-ghost btn-small workbench-quick" onClick={() => setWorkbenchTab("memory")}>
          <IconBrain size={13} /> Memory
        </button>
        <button type="button" className="btn btn-ghost btn-small workbench-quick" onClick={() => setWorkbenchTab("history")}>
          <IconHistory size={13} /> History
        </button>
        <button type="button" className="btn btn-ghost btn-small workbench-quick" onClick={() => setModal({ kind: "flight" })}>
          Flight Recorder
        </button>
      </div>
    </div>
  );
}

function WorkbenchFiles({ targetFile }: { targetFile?: string }) {
  const cwd = useApp((s) => s.cwd);
  const [files, setFiles] = useState<string[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState("");
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string>(targetFile || "");
  const [fileData, setFileData] = useState<WorkspaceFileReadResult | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (targetFile) {
      setSelected(targetFile);
      setFilter("");
    }
  }, [targetFile]);

  useEffect(() => {
    let alive = true;
    if (!cwd) {
      setFiles([]);
      setListError("No workspace folder selected.");
      return;
    }
    setLoading(true);
    setListError("");
    window.piDesktop.files
      .list(cwd)
      .then((result) => {
        if (!alive) return;
        const next = Array.isArray(result?.files) ? result.files : [];
        setFiles(next);
        setTruncated(Boolean(result?.truncated));
        setSelected((current) => {
          if (current) return current;
          if (targetFile) return targetFile;
          return next[0] || "";
        });
      })
      .catch((error: any) => {
        if (!alive) return;
        setFiles([]);
        setListError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [cwd, targetFile, reloadNonce]);

  useEffect(() => {
    let alive = true;
    if (!cwd || !selected) {
      setFileData(null);
      setFileError("");
      setFileLoading(false);
      return;
    }
    setFileLoading(true);
    setFileError("");
    window.piDesktop.files
      .read({ cwd, path: selected })
      .then((result) => {
        if (alive) setFileData(result);
      })
      .catch((error: any) => {
        if (!alive) return;
        setFileData(null);
        setFileError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (alive) setFileLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [cwd, selected, reloadNonce]);

  const filtered = useMemo(() => {
    const q = filter.trim();
    if (!q) return files;
    return files.filter((path) => matchesCommandQuery(q, [path]));
  }, [files, filter]);
  const visible = filtered.slice(0, 400);

  return (
    <div className="workbench-files">
      <div className="workbench-files-side">
        <div className="workbench-files-toolbar">
          <div className="workbench-file-search-wrap">
            <IconSearch size={14} />
            <input
              className="input workbench-file-search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter files…"
              spellCheck={false}
              aria-label="Filter workspace files"
            />
          </div>
          <button
            type="button"
            className="icon-btn"
            title="Refresh files"
            aria-label="Refresh files"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            {loading ? <Spinner size={14} /> : <IconRefresh size={14} />}
          </button>
        </div>
        <div className="workbench-files-meta">
          {loading
            ? "Loading files…"
            : listError
              ? listError
              : `${filtered.length} of ${files.length} file${files.length === 1 ? "" : "s"}${truncated ? " · list truncated" : ""}`}
        </div>
        <div className="workbench-file-list" role="listbox" aria-label="Workspace files">
          {visible.map((path) => (
            <button
              key={path}
              type="button"
              role="option"
              aria-selected={path === selected}
              className={`workbench-file-row ${path === selected ? "is-active" : ""}`}
              data-file={path}
              onClick={() => setSelected(path)}
              title={path}
            >
              <IconFileText size={13} />
              <span>{path}</span>
            </button>
          ))}
          {filtered.length > visible.length && (
            <div className="workbench-hint">Showing first {visible.length} matches — refine the filter.</div>
          )}
          {!loading && !listError && filtered.length === 0 && (
            <div className="workbench-hint">{files.length ? "No matching files." : "No workspace files."}</div>
          )}
        </div>
      </div>
      <div className="workbench-file-preview">
        <div className="workbench-file-preview-head">
          <div className="workbench-file-preview-title">
            <IconFileText size={14} />
            <span className="workbench-file-preview-path" title={selected || "No file selected"}>
              {selected || "No file selected"}
            </span>
          </div>
          {fileData && (
            <div className="workbench-file-preview-meta">
              <span>{formatBytes(fileData.size)}</span>
              <span>{fileData.kind}</span>
              {fileData.truncated && <span className="workbench-badge">truncated</span>}
            </div>
          )}
        </div>
        <div className="workbench-file-preview-body">
          {fileLoading ? (
            <div className="workbench-loading">
              <Spinner size={15} /> Loading file…
            </div>
          ) : fileError ? (
            <div className="workbench-error">
              <IconAlertTriangle size={15} /> {fileError}
            </div>
          ) : !selected ? (
            <div className="workbench-hint">Pick a file to preview it.</div>
          ) : fileData?.kind === "image" ? (
            <div className="workbench-image-wrap">
              <img
                className="workbench-image-preview"
                src={fileData.preview || `data:${fileData.mimeType};base64,${fileData.data || ""}`}
                alt={fileData.name}
              />
              <div className="workbench-image-caption">
                {fileData.name} · {fileData.mimeType} · {formatBytes(fileData.size)}
              </div>
            </div>
          ) : fileData?.kind === "binary" ? (
            <div className="workbench-hint">Binary file ({fileData.mimeType || "unknown type"}) — preview unavailable.</div>
          ) : (
            <pre className="workbench-file-text">{fileData?.text ?? ""}</pre>
          )}
        </div>
      </div>
    </div>
  );
}

function WorkbenchHistory({ targetCheckpointId }: { targetCheckpointId?: string }) {
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const setModal = useApp((s) => s.setModal);
  const [events, setEvents] = useState<FlightEventSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [nonce, setNonce] = useState(0);
  const [meta, setMeta] = useState<{ total: number; checkpointsLinked: number; title: string } | null>(null);

  useEffect(() => {
    let alive = true;
    if (!activeSessionPath) {
      setEvents([]);
      setMeta(null);
      setError("");
      return;
    }
    setLoading(true);
    setError("");
    window.piDesktop.flight
      .timeline({ sessionPath: activeSessionPath, limit: 40 })
      .then((result) => {
        if (!alive) return;
        setEvents(Array.isArray(result?.events) ? result.events : []);
        setMeta({
          total: result?.filteredTotal ?? result?.events?.length ?? 0,
          checkpointsLinked: result?.checkpointsLinked ?? 0,
          title: result?.title || "Active branch",
        });
      })
      .catch((err: any) => {
        if (!alive) return;
        setEvents([]);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [activeSessionPath, nonce]);

  return (
    <div className="workbench-history">
      <div className="workbench-history-toolbar">
        <div className="workbench-history-meta">
          {loading
            ? "Reading timeline…"
            : meta
              ? `${meta.total} event${meta.total === 1 ? "" : "s"} on the active branch · ${meta.checkpointsLinked} linked checkpoint${meta.checkpointsLinked === 1 ? "" : "s"}`
              : "No active session"}
        </div>
        <div className="workbench-history-actions">
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setNonce((n) => n + 1)} disabled={loading}>
            {loading ? <Spinner size={13} /> : <IconRefresh size={13} />} Refresh
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-small workbench-open-flight"
            onClick={() => setModal({ kind: "flight" })}
            disabled={!activeSessionPath}
          >
            Open Flight Recorder
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={() => setModal({ kind: "rewind", payload: targetCheckpointId ? { checkpointId: targetCheckpointId } : {} })}
          >
            Open Rewind
          </button>
        </div>
      </div>
      {error && (
        <div className="workbench-error">
          <IconAlertTriangle size={15} /> {error}
        </div>
      )}
      {!loading && !error && events.length === 0 && (
        <div className="workbench-hint">No recorded events on the active branch yet.</div>
      )}
      {events.length > 0 && (
        <div className="workbench-history-list">
          {events.map((event) => {
            const isTarget = Boolean(targetCheckpointId && event.checkpointId === targetCheckpointId);
            return (
              <div key={event.id} className={`workbench-history-row ${isTarget ? "is-target" : ""}`} data-kind={event.kind}>
                <span className="workbench-history-time">{formatTime(event.timestamp)}</span>
                <span className={`workbench-history-kind kind-${event.group}`}>{event.kind.replace(/_/g, " ")}</span>
                <span className="workbench-history-main">
                  <span className="workbench-history-title">{event.title}</span>
                  <span className="workbench-history-summary">{event.summary}</span>
                </span>
                {event.checkpointId && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-small workbench-history-rewind"
                    onClick={() => setModal({ kind: "rewind", payload: { checkpointId: event.checkpointId! } })}
                    title="Open this checkpoint in Rewind"
                  >
                    Rewind
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function WorkbenchBody({ tab, target }: { tab: WorkbenchTab; target: WorkbenchTarget }) {
  const setWorkbenchTab = useApp((s) => s.setWorkbenchTab);
  if (tab === "overview") return <WorkbenchOverview />;
  if (tab === "files") return <WorkbenchFiles targetFile={target.file} />;
  if (tab === "changes") return <GitPanel initialPath={target.file} />;
  if (tab === "diagnostics") {
    return <DiagnosticsPanel onOpenFile={(path) => setWorkbenchTab("files", { file: path })} />;
  }
  if (tab === "memory") return <MemoryPanel initialFactId={target.factId} embedded />;
  if (tab === "history") return <WorkbenchHistory targetCheckpointId={target.checkpointId} />;
  return null;
}

const TAB_SUBTITLES: Record<WorkbenchTab, string> = {
  overview: "Workspace, session and tool state at a glance",
  files: "Browse and preview workspace files",
  changes: "Repository status, diffs and history",
  diagnostics: "Language server diagnostics",
  memory: "Facts and protected documents",
  history: "Flight timeline and checkpoints for the active branch",
};

export function WorkbenchModal() {
  const workbench = useApp((s) => s.workbench);
  const setWorkbenchTab = useApp((s) => s.setWorkbenchTab);
  const closeWorkbench = useApp((s) => s.closeWorkbench);
  const activeTab: WorkbenchTab = TABS.some((tab) => tab.id === workbench.tab) ? workbench.tab : "overview";
  const target = workbench.target || {};

  return (
    <ModalShell
      title="Workbench"
      subtitle={TAB_SUBTITLES[activeTab]}
      size="xlarge"
      onClose={closeWorkbench}
    >
      <div className="workbench">
        <div className="workbench-tabs" role="tablist" aria-label="Workbench sections">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`workbench-tab ${activeTab === tab.id ? "is-active" : ""}`}
              data-tab={tab.id}
              onClick={() => setWorkbenchTab(tab.id)}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        <div className="workbench-body" role="tabpanel" data-tab={activeTab}>
          <div className="workbench-panel" data-tab={activeTab}>
            <WorkbenchBody tab={activeTab} target={target} />
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

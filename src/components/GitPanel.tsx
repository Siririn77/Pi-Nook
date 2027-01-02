import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconArchive,
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconCircleCheck,
  IconClock,
  IconCopy,
  IconFileDiff,
  IconFileText,
  IconFolderOpen,
  IconGitBranch,
  IconGitCommit,
  IconGitCompare,
  IconRefresh,
  IconTag,
  IconWorld,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { Spinner } from "./Spinner";
import { basenameOf, formatTime, homeShorten } from "../lib/format";
import type { GitCommit, GitFileChange, GitFileDiff, GitCommitDiff } from "../types";

type GitTab = "changes" | "commits" | "repository";
type DiffSide = "worktree" | "staged";
type FileGroup = "conflicted" | "staged" | "worktree" | "untracked";

interface DiffRow {
  kind: "meta" | "hunk" | "add" | "del" | "context" | "plain";
  sign: string;
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

function splitPath(value: string): { name: string; dir: string } {
  const idx = value.lastIndexOf("/");
  if (idx < 0) return { name: value, dir: "" };
  return { name: value.slice(idx + 1), dir: value.slice(0, idx) };
}

function relativeDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return formatTime(iso);
}

function parseDiffRows(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  const metaPrefixes = [
    "index ",
    "new file mode",
    "deleted file mode",
    "similarity index",
    "rename from ",
    "rename to ",
    "old mode",
    "new mode",
    "Binary files ",
    "\\ No newline",
  ];
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]) || 0;
      newNo = Number(hunk[2]) || 0;
      inHunk = true;
      rows.push({ kind: "hunk", sign: "", text: line, oldNo: null, newNo: null });
      continue;
    }
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      rows.push({ kind: "meta", sign: "", text: line, oldNo: null, newNo: null });
      continue;
    }
    if (line.startsWith("--- ") || line.startsWith("+++ ") || metaPrefixes.some((prefix) => line.startsWith(prefix))) {
      rows.push({ kind: "meta", sign: "", text: line, oldNo: null, newNo: null });
      continue;
    }
    if (!inHunk) {
      rows.push({ kind: "plain", sign: "", text: line, oldNo: null, newNo: null });
      continue;
    }
    if (line.startsWith("+")) {
      rows.push({ kind: "add", sign: "+", text: line.slice(1), oldNo: null, newNo: newNo++ });
      continue;
    }
    if (line.startsWith("-")) {
      rows.push({ kind: "del", sign: "-", text: line.slice(1), oldNo: oldNo++, newNo: null });
      continue;
    }
    if (line.startsWith(" ")) {
      rows.push({ kind: "context", sign: " ", text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
      continue;
    }
    if (!line) {
      rows.push({ kind: "plain", sign: "", text: "", oldNo: null, newNo: null });
      continue;
    }
    rows.push({ kind: "plain", sign: "", text: line, oldNo: null, newNo: null });
  }
  while (rows.length && rows[rows.length - 1].kind === "plain" && !rows[rows.length - 1].text) rows.pop();
  return rows;
}

export function DiffViewer({ diff, binary, truncated }: { diff: string; binary?: boolean; truncated?: boolean }) {
  const rows = useMemo(() => parseDiffRows(diff), [diff]);
  if (binary) {
    return (
      <div className="git-empty-inline">
        <IconFileDiff size={18} />
        <span>Binary file — no textual diff to display.</span>
      </div>
    );
  }
  if (!rows.length) {
    return (
      <div className="git-empty-inline">
        <IconFileDiff size={18} />
        <span>No textual changes for this side.</span>
      </div>
    );
  }
  return (
    <div className="git-diff-lines">
      {rows.map((row, idx) => (
        <div key={idx} className={`git-diff-line is-${row.kind}`}>
          {row.kind === "hunk" || row.kind === "plain" || row.kind === "meta" ? (
            <span className="git-diff-full">{row.text || " "}</span>
          ) : (
            <>
              <span className="git-diff-num">{row.oldNo ?? ""}</span>
              <span className="git-diff-num">{row.newNo ?? ""}</span>
              <span className="git-diff-sign">{row.sign === " " ? "" : row.sign}</span>
              <span className="git-diff-text">{row.text || " "}</span>
            </>
          )}
        </div>
      ))}
      {truncated && <div className="git-diff-truncated">Diff truncated — open the file in your editor for the full patch.</div>}
    </div>
  );
}

function statusBadge(file: GitFileChange, group: FileGroup): { label: string; tone: string; title: string } {
  if (file.conflicted || group === "conflicted") return { label: "!", tone: "conflict", title: `Conflicted (${file.index}${file.worktree})` };
  if (file.untracked || group === "untracked") return { label: "?", tone: "untracked", title: "Untracked" };
  const char = group === "staged" ? file.index.trim() || "M" : file.worktree.trim() || file.index.trim() || "M";
  const tone =
    char === "A" ? "added" : char === "D" ? "deleted" : char === "R" || char === "C" ? "renamed" : char === "T" ? "typechange" : "modified";
  return { label: char, tone, title: `Status: ${file.index}${file.worktree}` };
}

function CopyButton({ text, title = "Copy" }: { text: string; title?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="git-icon-btn"
      title={title}
      aria-label={title}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        });
      }}
    >
      {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
    </button>
  );
}

function ChangedFileRow({
  file,
  group,
  active,
  onSelect,
}: {
  file: GitFileChange;
  group: FileGroup;
  active: boolean;
  onSelect: () => void;
}) {
  const badge = statusBadge(file, group);
  const groupAdds = group === "staged" ? file.stagedAdditions : group === "worktree" ? file.worktreeAdditions : file.additions;
  const groupDels = group === "staged" ? file.stagedDeletions : group === "worktree" ? file.worktreeDeletions : file.deletions;
  const hasStats = !file.binary && (groupAdds != null || groupDels != null);
  const adds = groupAdds ?? 0;
  const dels = groupDels ?? 0;
  const statsLabel = file.binary
    ? "Binary file"
    : hasStats
      ? `${adds} line${adds === 1 ? "" : "s"} added, ${dels} line${dels === 1 ? "" : "s"} deleted`
      : undefined;
  const parts = splitPath(file.origPath && file.index === "R" ? `${file.origPath} → ${file.path}` : file.path);
  return (
    <button
      type="button"
      className={`git-file-row ${active ? "is-active" : ""}`}
      onClick={onSelect}
      title={file.path}
    >
      <span className={`git-status-badge is-${badge.tone}`} title={badge.title}>
        {badge.label}
      </span>
      <span className="git-file-main">
        <span className="git-file-name">{parts.name}</span>
        {parts.dir && <span className="git-file-dir">{parts.dir}</span>}
      </span>
      <span className="git-file-stats" aria-label={statsLabel} title={statsLabel}>
        {file.binary ? (
          <span className="git-stat-bin" title="Binary file">-</span>
        ) : hasStats ? (
          <>
            <span className="git-stat-add">+{adds}</span>
            <span className="git-stat-del">-{dels}</span>
          </>
        ) : file.untracked ? (
          <span className="git-stat-new">new</span>
        ) : null}
      </span>
    </button>
  );
}

function EmptyState({
  icon,
  title,
  message,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  message: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="git-empty">
      <div className="git-empty-icon">{icon}</div>
      <div className="git-empty-title">{title}</div>
      <p>{message}</p>
      {action}
    </div>
  );
}

export function GitPanel({ initialPath }: { initialPath?: string } = {}) {
  const cwd = useApp((s) => s.cwd);
  const info = useApp((s) => s.gitInfo);
  const loading = useApp((s) => s.gitLoading);
  const error = useApp((s) => s.gitError);
  const refreshGit = useApp((s) => s.refreshGit);
  const appInfo = useApp((s) => s.appInfo);

  const [tab, setTab] = useState<GitTab>("changes");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffSide, setDiffSide] = useState<DiffSide>("worktree");
  const [diff, setDiff] = useState<GitFileDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState("");
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const [commitDiff, setCommitDiff] = useState<GitCommitDiff | null>(null);
  const [commitLoading, setCommitLoading] = useState(false);
  const [commitError, setCommitError] = useState("");

  useEffect(() => {
    void refreshGit();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshGit(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [cwd, refreshGit]);

  const files = info?.files || [];
  const filesRef = useRef(files);
  filesRef.current = files;
  const appliedInitialRef = useRef<string | null>(null);
  const pendingInitialRef = useRef<string | null>(null);
  const selectedFile = files.find((file) => file.path === selectedPath) || null;
  const groups = useMemo(
    () =>
      [
        { id: "conflicted" as FileGroup, label: "Conflicts", files: files.filter((file) => file.conflicted) },
        { id: "staged" as FileGroup, label: "Staged", files: files.filter((file) => file.staged && !file.conflicted) },
        { id: "worktree" as FileGroup, label: "Changes", files: files.filter((file) => file.unstaged && !file.conflicted) },
        { id: "untracked" as FileGroup, label: "Untracked", files: files.filter((file) => file.untracked) },
      ].filter((group) => group.files.length > 0),
    [files],
  );

  // Apply an external deep-link target once per target/cwd change. The 5s
  // background refresh replaces `files`, so it must never re-run this effect
  // and reset the user's tab/selection.
  useEffect(() => {
    const key = `${cwd || ""}\u0000${initialPath || ""}`;
    if (appliedInitialRef.current === key) return;
    appliedInitialRef.current = key;
    pendingInitialRef.current = null;
    if (!initialPath) return;
    setTab("changes");
    const currentFiles = filesRef.current;
    const target = currentFiles.find((file) => file.path === initialPath);
    if (target) {
      setSelectedPath(initialPath);
      setDiffSide(target.untracked || target.unstaged ? "worktree" : "staged");
      return;
    }
    if (currentFiles.length) {
      const first = currentFiles[0];
      setSelectedPath((prev) => (prev === first.path ? prev : first.path));
      setDiffSide(first.untracked ? "worktree" : first.unstaged ? "worktree" : "staged");
      return;
    }
    // Files are still loading: remember the target and resolve it once data lands.
    pendingInitialRef.current = initialPath;
    setSelectedPath(initialPath);
  }, [initialPath, cwd]);

  // Resolve a pending deep-link target once files arrive, without touching the
  // selection on later refreshes. Missing targets fall back exactly once.
  useEffect(() => {
    const pending = pendingInitialRef.current;
    if (pending) {
      const target = files.find((file) => file.path === pending);
      if (target) {
        pendingInitialRef.current = null;
        if (selectedPath !== pending) setSelectedPath(pending);
        setDiffSide(target.untracked || target.unstaged ? "worktree" : "staged");
        return;
      }
      if (!files.length) return;
      pendingInitialRef.current = null;
    }
    if (!files.length) {
      setSelectedPath((prev) => (prev === null ? prev : null));
      return;
    }
    const effectiveSelection =
      selectedPath || (initialPath && files.some((file) => file.path === initialPath) ? initialPath : null);
    if (!effectiveSelection || !files.some((file) => file.path === effectiveSelection)) {
      const first = files[0];
      setSelectedPath(first.path);
      setDiffSide(first.untracked ? "worktree" : first.unstaged ? "worktree" : "staged");
    }
  }, [files, selectedPath, initialPath]);

  useEffect(() => {
    if (tab !== "changes" || !selectedFile || !cwd) {
      if (tab !== "changes") setDiff(null);
      return;
    }
    let alive = true;
    setDiffLoading(true);
    setDiffError("");
    window.piDesktop.git
      .diff({
        cwd,
        path: selectedFile.path,
        staged: !selectedFile.untracked && diffSide === "staged",
        untracked: selectedFile.untracked,
        origPath: selectedFile.origPath,
      })
      .then((result) => {
        if (!alive) return;
        setDiff(result);
      })
      .catch((err: any) => {
        if (!alive) return;
        setDiff(null);
        setDiffError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setDiffLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [cwd, tab, selectedFile?.path, selectedFile?.untracked, selectedFile?.origPath, diffSide, info?.fetchedAt]);

  useEffect(() => {
    if (tab !== "commits" || !cwd) return;
    const commits = info?.commits || [];
    if (!commits.length) {
      setSelectedCommit(null);
      setCommitDiff(null);
      return;
    }
    if (!selectedCommit || !commits.some((commit) => commit.hash === selectedCommit)) {
      setSelectedCommit(commits[0].hash);
    }
  }, [tab, cwd, info?.commits, info?.fetchedAt, selectedCommit]);

  useEffect(() => {
    if (tab !== "commits" || !selectedCommit || !cwd) return;
    let alive = true;
    setCommitLoading(true);
    setCommitError("");
    window.piDesktop.git
      .commit({ cwd, hash: selectedCommit })
      .then((result) => {
        if (alive) setCommitDiff(result);
      })
      .catch((err: any) => {
        if (!alive) return;
        setCommitDiff(null);
        setCommitError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setCommitLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [cwd, tab, selectedCommit]);

  const selectFile = (file: GitFileChange, group: FileGroup) => {
    setSelectedPath(file.path);
    if (file.untracked) setDiffSide("worktree");
    else if (group === "staged") setDiffSide("staged");
    else setDiffSide("worktree");
  };

  const openRoot = () => {
    const target = info?.root || cwd;
    if (target) void window.piDesktop.openPath(target).catch(() => undefined);
  };

  const home = appInfo?.homeDir;

  if (!info && loading) {
    return (
      <div className="git-panel">
        <EmptyState
          icon={<Spinner size={26} />}
          title="Reading repository…"
          message="Inspecting branch, changed files and recent commits."
        />
      </div>
    );
  }

  if (!info || !info.isRepo) {
    return (
      <div className="git-panel">
        <EmptyState
          icon={<IconGitBranch size={28} />}
          title={info?.available === false ? "Git is not available" : "Not a git repository"}
          message={
            error && error !== "Not a git repository"
              ? error
              : info?.error && info.error !== "Not a git repository"
                ? info.error
                : "This workspace is not tracked by Git. Choose a Git workspace folder to inspect its changes."
          }
          action={
            <div className="git-empty-actions">
              <button type="button" className="btn btn-ghost btn-small" onClick={() => void refreshGit()}>
                <IconRefresh size={14} /> Refresh
              </button>
              <button type="button" className="btn btn-ghost btn-small" onClick={openRoot}>
                <IconFolderOpen size={14} /> Open folder
              </button>
            </div>
          }
        />
      </div>
    );
  }

  const root = info.root || cwd;
  const changedText = info.changedCount === 0 ? "Working tree clean" : `${info.changedCount} changed file${info.changedCount === 1 ? "" : "s"}`;
  const totalAdditions = info.stats?.additions ?? info.insertions ?? 0;
  const totalDeletions = info.stats?.deletions ?? info.deletions ?? 0;
  const hasLineTotals = info.changedCount > 0 && (totalAdditions > 0 || totalDeletions > 0);
  const commitDiffRowsReady = Boolean(commitDiff?.diff);
  const selectedCommitInfo = (info.commits || []).find((commit) => commit.hash === selectedCommit) || null;

  return (
    <div className="git-panel">
      <div className="git-hero">
        <div className="git-hero-main">
          <div className="git-repo-line">
            <span className="git-repo-icon">
              <IconGitBranch size={17} />
            </span>
            <span className="git-repo-name">{basenameOf(root)}</span>
            <button type="button" className="git-repo-path" title={root} onClick={openRoot}>
              {homeShorten(root, home)}
            </button>
            <CopyButton text={root} title="Copy repository path" />
          </div>
          <div className="git-branch-line">
            <span className={`git-branch-pill ${info.detached ? "is-detached" : ""}`}>
              <IconGitBranch size={13} />
              {info.detached ? "detached HEAD" : info.branch}
            </span>
            {info.head && <code className="git-head-hash">{info.head}</code>}
            {info.upstream ? (
              <span className="git-upstream" title={`Tracking ${info.upstream}`}>
                <IconGitCompare size={13} /> {info.upstream}
                {info.ahead > 0 && (
                  <span className="git-sync-count is-ahead" title={`${info.ahead} commit(s) ahead`}>
                    <IconArrowUp size={11} /> {info.ahead}
                  </span>
                )}
                {info.behind > 0 && (
                  <span className="git-sync-count is-behind" title={`${info.behind} commit(s) behind`}>
                    <IconArrowDown size={11} /> {info.behind}
                  </span>
                )}
              </span>
            ) : (
              <span className="git-upstream is-none">no upstream</span>
            )}
            <span className={`git-worktree-pill ${info.changedCount > 0 ? "is-dirty" : "is-clean"}`}>
              {info.changedCount > 0 ? (
                <>
                  <span className="git-dirty-dot" />
                  {changedText}
                  {hasLineTotals && (
                    <span
                      className="git-total-stats"
                      role="group"
                      aria-label={`Total diff: ${totalAdditions} additions, ${totalDeletions} deletions`}
                    >
                      <span className="git-stat-add" title={`${totalAdditions} lines added`}>
                        +{totalAdditions}
                      </span>
                      <span className="git-stat-del" title={`${totalDeletions} lines deleted`}>
                        -{totalDeletions}
                      </span>
                    </span>
                  )}
                </>
              ) : (
                <>
                  <IconCircleCheck size={13} /> {changedText}
                </>
              )}
            </span>
          </div>
        </div>
        <div className="git-hero-actions">
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={() => void refreshGit()}
            disabled={loading}
            title="Refresh repository status"
          >
            {loading ? <Spinner size={14} /> : <IconRefresh size={14} />} Refresh
          </button>
          <button type="button" className="btn btn-ghost btn-small" onClick={openRoot} title="Open repository folder">
            <IconFolderOpen size={14} /> Open folder
          </button>
        </div>
      </div>

      <div className="git-stats">
        <div className="git-stat-card">
          <span className="git-stat-label">Staged</span>
          <span className="git-stat-value">{info.stagedCount}</span>
        </div>
        <div className="git-stat-card">
          <span className="git-stat-label">Changes</span>
          <span className="git-stat-value">{info.unstagedCount}</span>
        </div>
        <div className="git-stat-card">
          <span className="git-stat-label">Untracked</span>
          <span className="git-stat-value">{info.untrackedCount}</span>
        </div>
        <div className={`git-stat-card ${info.conflictedCount > 0 ? "is-conflict" : ""}`}>
          <span className="git-stat-label">Conflicts</span>
          <span className="git-stat-value">{info.conflictedCount}</span>
        </div>
      </div>

      <div className="git-tabs" role="tablist" aria-label="Git views">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "changes"}
          className={`git-tab ${tab === "changes" ? "is-active" : ""}`}
          onClick={() => setTab("changes")}
        >
          <IconFileDiff size={14} /> Changes
          {info.changedCount > 0 && <span className="git-tab-count">{info.changedCount}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "commits"}
          className={`git-tab ${tab === "commits" ? "is-active" : ""}`}
          onClick={() => setTab("commits")}
        >
          <IconGitCommit size={14} /> Commits
          {info.commits.length > 0 && <span className="git-tab-count">{info.commits.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "repository"}
          className={`git-tab ${tab === "repository" ? "is-active" : ""}`}
          onClick={() => setTab("repository")}
        >
          <IconWorld size={14} /> Repository
        </button>
        <span className="git-tabs-meta" title="Last refreshed">
          <IconClock size={12} /> {formatTime(info.fetchedAt)}
        </span>
      </div>

      {tab === "changes" && (
        <div className="git-split">
          <div className="git-pane git-files-pane">
            {files.length === 0 ? (
              <div className="git-pane-empty">
                <IconCircleCheck size={20} />
                <span>Working tree clean</span>
              </div>
            ) : (
              groups.map((group) => (
                <div key={group.id} className="git-group">
                  <div className="git-group-head">
                    <span>{group.label}</span>
                    <span className="git-group-count">{group.files.length}</span>
                  </div>
                  {group.files.map((file) => (
                    <ChangedFileRow
                      key={`${group.id}:${file.path}`}
                      file={file}
                      group={group.id}
                      active={selectedPath === file.path}
                      onSelect={() => selectFile(file, group.id)}
                    />
                  ))}
                </div>
              ))
            )}
          </div>
          <div className="git-pane git-preview-pane">
            {!selectedFile ? (
              <div className="git-pane-empty">
                <IconFileDiff size={22} />
                <span>Select a file to inspect its changes</span>
              </div>
            ) : (
              <>
                <div className="git-preview-head">
                  <div className="git-preview-file">
                    <IconFileText size={15} />
                    <span className="git-preview-path" title={selectedFile.path}>
                      {selectedFile.origPath ? `${selectedFile.origPath} → ${selectedFile.path}` : selectedFile.path}
                    </span>
                    <span className={`git-status-badge is-${statusBadge(selectedFile, selectedFile.conflicted ? "conflicted" : selectedFile.untracked ? "untracked" : selectedFile.staged && !selectedFile.unstaged ? "staged" : "worktree").tone}`}>
                      {statusBadge(selectedFile, selectedFile.conflicted ? "conflicted" : selectedFile.untracked ? "untracked" : selectedFile.staged && !selectedFile.unstaged ? "staged" : "worktree").label}
                    </span>
                  </div>
                  <div className="git-preview-actions">
                    {!selectedFile.untracked && selectedFile.staged && selectedFile.unstaged && (
                      <div className="git-side-toggle">
                        <button
                          type="button"
                          className={diffSide === "staged" ? "is-active" : ""}
                          onClick={() => setDiffSide("staged")}
                        >
                          Staged
                        </button>
                        <button
                          type="button"
                          className={diffSide === "worktree" ? "is-active" : ""}
                          onClick={() => setDiffSide("worktree")}
                        >
                          Working tree
                        </button>
                      </div>
                    )}
                    {selectedFile.binary ? <span className="git-stat-bin">binary</span> : null}
                    <CopyButton text={selectedFile.path} title="Copy file path" />
                  </div>
                </div>
                <div className="git-diff-scroll">
                  {diffLoading ? (
                    <div className="git-empty-inline">
                      <Spinner size={18} />
                      <span>Loading diff…</span>
                    </div>
                  ) : diffError ? (
                    <div className="git-empty-inline is-error">
                      <IconAlertTriangle size={18} />
                      <span>{diffError}</span>
                    </div>
                  ) : diff ? (
                    <DiffViewer diff={diff.diff} binary={diff.binary} truncated={diff.truncated} />
                  ) : (
                    <div className="git-empty-inline">
                      <IconFileDiff size={18} />
                      <span>No diff available.</span>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {tab === "commits" && (
        <div className="git-split">
          <div className="git-pane git-files-pane git-commits-pane">
            {info.commits.length === 0 ? (
              <div className="git-pane-empty">
                <IconGitCommit size={20} />
                <span>No commits yet</span>
              </div>
            ) : (
              info.commits.map((commit: GitCommit) => (
                <button
                  key={commit.hash}
                  type="button"
                  className={`git-commit-row ${selectedCommit === commit.hash ? "is-active" : ""}`}
                  onClick={() => setSelectedCommit(commit.hash)}
                  title={`${commit.hash}\n${commit.subject}`}
                >
                  <span className="git-commit-hash">{commit.shortHash}</span>
                  <span className="git-commit-main">
                    <span className="git-commit-subject">{commit.subject}</span>
                    <span className="git-commit-meta">
                      {commit.author} · {relativeDate(commit.date)}
                    </span>
                    {commit.refs.length > 0 && (
                      <span className="git-commit-refs">
                        {commit.refs.map((ref) => (
                          <span key={ref} className="git-ref-chip">
                            {ref}
                          </span>
                        ))}
                      </span>
                    )}
                  </span>
                </button>
              ))
            )}
          </div>
          <div className="git-pane git-preview-pane">
            {!selectedCommit ? (
              <div className="git-pane-empty">
                <IconGitCommit size={22} />
                <span>Select a commit to inspect its patch</span>
              </div>
            ) : (
              <>
                <div className="git-preview-head">
                  <div className="git-preview-file">
                    <IconGitCommit size={15} />
                    <span className="git-preview-path">{selectedCommitInfo?.shortHash || selectedCommit.slice(0, 7)}</span>
                    {selectedCommitInfo && <span className="git-commit-preview-subject">{selectedCommitInfo.subject}</span>}
                  </div>
                  <div className="git-preview-actions">
                    <CopyButton text={selectedCommit} title="Copy commit hash" />
                  </div>
                </div>
                <div className="git-diff-scroll">
                  {commitLoading ? (
                    <div className="git-empty-inline">
                      <Spinner size={18} />
                      <span>Loading commit…</span>
                    </div>
                  ) : commitError ? (
                    <div className="git-empty-inline is-error">
                      <IconAlertTriangle size={18} />
                      <span>{commitError}</span>
                    </div>
                  ) : commitDiffRowsReady ? (
                    <DiffViewer diff={commitDiff?.diff || ""} binary={commitDiff?.binary} truncated={commitDiff?.truncated} />
                  ) : (
                    <div className="git-empty-inline">
                      <IconGitCommit size={18} />
                      <span>No patch available.</span>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {tab === "repository" && (
        <div className="git-repo-scroll">
          <div className="git-repo-grid">
            <section className="git-info-card">
              <div className="git-info-title">
                <IconGitBranch size={15} /> Repository
              </div>
              <div className="git-info-row">
                <span>Root</span>
                <button type="button" className="git-info-link" title={root} onClick={openRoot}>
                  {homeShorten(root, home)}
                </button>
              </div>
              <div className="git-info-row">
                <span>Branch</span>
                <code>{info.detached ? "detached HEAD" : info.branch}</code>
              </div>
              <div className="git-info-row">
                <span>HEAD</span>
                <code>{info.head || "—"}</code>
              </div>
              <div className="git-info-row">
                <span>Upstream</span>
                <code>{info.upstream || "—"}</code>
              </div>
              <div className="git-info-row">
                <span>Sync</span>
                <span>
                  {info.upstream ? `↑ ${info.ahead} ahead · ↓ ${info.behind} behind` : "No upstream configured"}
                </span>
              </div>
            </section>

            <section className="git-info-card">
              <div className="git-info-title">
                <IconWorld size={15} /> Remotes
              </div>
              {info.remotes.length === 0 ? (
                <div className="git-info-empty">No remotes configured.</div>
              ) : (
                info.remotes.map((remote) => (
                  <div key={remote.name} className="git-remote-row">
                    <span className="git-remote-name">{remote.name}</span>
                    <code className="git-remote-url" title={remote.url}>
                      {remote.url}
                    </code>
                    <CopyButton text={remote.url} title="Copy remote URL" />
                  </div>
                ))
              )}
            </section>

            <section className="git-info-card">
              <div className="git-info-title">
                <IconGitBranch size={15} /> Branches
              </div>
              {info.branches.length === 0 ? (
                <div className="git-info-empty">No local branches yet.</div>
              ) : (
                <div className="git-branch-list">
                  {info.branches.map((branch) => (
                    <div key={branch.name} className={`git-branch-row ${branch.current ? "is-current" : ""}`}>
                      <span className="git-branch-name">
                        {branch.current && <IconCheck size={13} />}
                        {branch.name}
                      </span>
                      <code className="git-branch-hash">{branch.hash}</code>
                      {branch.upstream && <span className="git-branch-upstream">{branch.upstream}</span>}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="git-info-card">
              <div className="git-info-title">
                <IconTag size={15} /> Tags &amp; stashes
              </div>
              <div className="git-subhead">Tags</div>
              {info.tags.length === 0 ? (
                <div className="git-info-empty">No tags.</div>
              ) : (
                <div className="git-tag-list">
                  {info.tags.map((tag) => (
                    <span key={tag} className="git-tag-chip">
                      <IconTag size={11} /> {tag}
                    </span>
                  ))}
                </div>
              )}
              <div className="git-subhead">Stashes</div>
              {info.stashes.length === 0 ? (
                <div className="git-info-empty">No stashes.</div>
              ) : (
                <div className="git-stash-list">
                  {info.stashes.map((stash) => (
                    <div key={stash.ref} className="git-stash-row">
                      <IconArchive size={13} />
                      <code>{stash.ref}</code>
                      <span>{stash.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

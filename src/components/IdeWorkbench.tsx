import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconCheck,
  IconDeviceFloppy,
  IconFileCode,
  IconFileText,
  IconFolder,
  IconFolderOpen,
  IconMessage,
  IconPlus,
  IconRefresh,
  IconSend,
  IconSparkles,
  IconWindowMaximize,
  IconX,
} from "@tabler/icons-react";
import { useI18n } from "../lib/i18n";
import type { UiIdePrefs } from "../lib/settings-registry";
import type { IdeChangedPayload, IdeComment, IdeProposal, IdeProposalEvent, IdeTreeEntry } from "../types";

export interface IdeWorkbenchProps {
  workspaceRoot: string;
  initialFile?: string | null;
  uiPrefs: UiIdePrefs;
  detached?: boolean;
  onClose?: () => void;
  onSendPrompt?: (text: string) => Promise<boolean>;
  inlineAiAvailable?: boolean;
}

interface EditorTab {
  path: string;
  name: string;
  text: string;
  savedText: string;
  hash: string | null;
  mtime?: string;
  loading?: boolean;
  saving?: boolean;
  readOnly?: boolean;
  error?: string;
}

interface DiffRow {
  type: "ctx" | "add" | "del" | "hunk";
  text: string;
  oldLine?: number;
  newLine?: number;
}

const FILE_CODE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".scss", ".html", ".htm", ".json", ".jsonc", ".py", ".rs", ".go", ".sh", ".bash", ".yml", ".yaml", ".toml", ".xml", ".sql", ".c", ".h", ".cpp", ".java", ".rb", ".php",
]);

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\s*/, "").replace(/^Error:\s*/, "");
}

function basenameOf(filePath: string): string {
  const parts = filePath.split("/");
  return parts[parts.length - 1] || filePath;
}

function lineAtOffset(text: string, offset: number): number {
  const clamped = Math.max(0, Math.min(text.length, offset));
  let line = 1;
  for (let index = 0; index < clamped; index++) {
    if (text.charCodeAt(index) === 10) line += 1;
  }
  return line;
}

function buildDiffRows(oldText: string, newText: string): DiffRow[] {
  const a = String(oldText ?? "").split("\n");
  const b = String(newText ?? "").split("\n");
  if (!oldText) return b.map((text, index) => ({ type: "add" as const, text, newLine: index + 1 }));
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }
  const rows: DiffRow[] = [];
  const ctxStart = Math.max(0, start - 2);
  for (let index = ctxStart; index < start; index++) {
    rows.push({ type: "ctx", text: a[index], oldLine: index + 1, newLine: index + 1 });
  }
  if (endA >= start || endB >= start) {
    rows.push({
      type: "hunk",
      text: `@@ -${start + 1},${Math.max(1, endA - start + 1)} +${start + 1},${Math.max(1, endB - start + 1)} @@`,
    });
    for (let index = start; index <= endA; index++) rows.push({ type: "del", text: a[index], oldLine: index + 1 });
    for (let index = start; index <= endB; index++) rows.push({ type: "add", text: b[index], newLine: index + 1 });
  }
  const ctxEnd = Math.min(a.length - 1, endA + 3);
  for (let index = Math.max(endA + 1, start); index <= ctxEnd; index++) {
    rows.push({ type: "ctx", text: a[index], oldLine: index + 1, newLine: index + 1 });
  }
  return rows;
}

export function IdeWorkbench({
  workspaceRoot,
  initialFile,
  uiPrefs,
  detached = false,
  onClose,
  onSendPrompt,
  inlineAiAvailable = true,
}: IdeWorkbenchProps) {
  const { t } = useI18n();
  const [tree, setTree] = useState<IdeTreeEntry[]>([]);
  const [treeTruncated, setTreeTruncated] = useState(false);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [cursorLine, setCursorLine] = useState(1);
  const [comments, setComments] = useState<IdeComment[]>([]);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentText, setEditingCommentText] = useState("");
  const [proposals, setProposals] = useState<IdeProposal[]>([]);
  const [proposalBusyId, setProposalBusyId] = useState<string | null>(null);
  const [proposalError, setProposalError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [inlinePrompt, setInlinePrompt] = useState("");
  const [inlineStatus, setInlineStatus] = useState<string | null>(null);
  const [inlineSending, setInlineSending] = useState(false);
  const [openingWindow, setOpeningWindow] = useState(false);

  const tabsRef = useRef<EditorTab[]>([]);
  tabsRef.current = tabs;
  const activePathRef = useRef<string | null>(null);
  activePathRef.current = activePath;
  const workspaceRef = useRef(workspaceRoot);
  workspaceRef.current = workspaceRoot;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const selectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const openingRef = useRef<Set<string>>(new Set());
  const autoSaveTimerRef = useRef<number | null>(null);

  const activeTab = useMemo(() => tabs.find((tab) => tab.path === activePath) || null, [tabs, activePath]);
  const activeComments = useMemo(
    () => comments.filter((comment) => comment.filePath === activePath).sort((a, b) => a.line - b.line || a.createdAt.localeCompare(b.createdAt)),
    [comments, activePath],
  );
  const commentLines = useMemo(() => {
    const map = new Map<number, IdeComment[]>();
    for (const comment of activeComments) {
      const list = map.get(comment.line) || [];
      list.push(comment);
      map.set(comment.line, list);
    }
    return map;
  }, [activeComments]);
  const activeProposals = useMemo(() => proposals.filter((proposal) => proposal.workspaceRoot === workspaceRoot), [proposals, workspaceRoot]);
  const dirty = activeTab ? activeTab.text !== activeTab.savedText : false;
  const lineCount = activeTab ? activeTab.text.split("\n").length : 1;

  const refreshTree = useCallback(async () => {
    if (!workspaceRoot) {
      setTree([]);
      setTreeError(t("ide.noWorkspace"));
      return;
    }
    setTreeLoading(true);
    setTreeError(null);
    try {
      const result = await window.piDesktop.ide.tree(workspaceRoot);
      setTree(Array.isArray(result?.entries) ? result.entries : []);
      setTreeTruncated(Boolean(result?.truncated));
    } catch (error) {
      setTree([]);
      setTreeError(errorMessage(error));
    } finally {
      setTreeLoading(false);
    }
  }, [workspaceRoot, t]);

  const refreshComments = useCallback(async () => {
    if (!workspaceRoot) return;
    try {
      const result = await window.piDesktop.ide.comments.list({ workspaceRoot });
      setComments(Array.isArray(result) ? result : []);
    } catch (error) {
      setCommentError(errorMessage(error));
    }
  }, [workspaceRoot]);

  const refreshProposals = useCallback(async () => {
    if (!workspaceRoot) return;
    try {
      const result = await window.piDesktop.ide.proposals.list({ workspaceRoot });
      setProposals(Array.isArray(result) ? result : []);
    } catch (error) {
      setProposalError(errorMessage(error));
    }
  }, [workspaceRoot]);

  const openFile = useCallback(
    async (filePath: string) => {
      if (!filePath) return;
      setActivePath(filePath);
      setSaveError(null);
      setStatus(null);
      if (tabsRef.current.some((tab) => tab.path === filePath) || openingRef.current.has(filePath)) return;
      openingRef.current.add(filePath);
      const tab: EditorTab = {
        path: filePath,
        name: basenameOf(filePath),
        text: "",
        savedText: "",
        hash: null,
        loading: true,
      };
      setTabs((prev) => [...prev, tab]);
      try {
        const file = await window.piDesktop.ide.read({ workspaceRoot, path: filePath });
        setTabs((prev) =>
          prev.map((item) =>
            item.path === filePath
              ? {
                  ...item,
                  text: file.text,
                  savedText: file.text,
                  hash: file.hash,
                  mtime: file.mtime,
                  loading: false,
                  readOnly: false,
                  error: undefined,
                }
              : item,
          ),
        );
      } catch (error) {
        setTabs((prev) =>
          prev.map((item) =>
            item.path === filePath
              ? { ...item, loading: false, readOnly: true, error: errorMessage(error) }
              : item,
          ),
        );
      } finally {
        openingRef.current.delete(filePath);
      }
    },
    [workspaceRoot],
  );

  const reloadTab = useCallback(
    async (filePath: string) => {
      setSaveError(null);
      try {
        const file = await window.piDesktop.ide.read({ workspaceRoot, path: filePath });
        setTabs((prev) =>
          prev.map((item) =>
            item.path === filePath
              ? {
                  ...item,
                  text: file.text,
                  savedText: file.text,
                  hash: file.hash,
                  mtime: file.mtime,
                  loading: false,
                  readOnly: false,
                  error: undefined,
                }
              : item,
          ),
        );
      } catch (error) {
        setTabs((prev) =>
          prev.map((item) =>
            item.path === filePath
              ? { ...item, loading: false, readOnly: true, error: errorMessage(error) }
              : item,
          ),
        );
      }
    },
    [workspaceRoot],
  );

  // Initial load and workspace switches.
  useEffect(() => {
    setTabs([]);
    setActivePath(null);
    setComments([]);
    setProposals([]);
    setFilter("");
    setTreeError(null);
    void refreshTree();
    void refreshComments();
    void refreshProposals();
    if (initialFile) void openFile(initialFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceRoot]);

  useEffect(() => {
    if (initialFile && workspaceRoot) void openFile(initialFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  // Broadcast listeners: comments/proposals/files stay in sync between the main
  // window, the detached window and the agent bridge.
  useEffect(() => {
    const offChanged = window.piDesktop.ide.onChanged((payload: IdeChangedPayload) => {
      if (!payload || payload.workspaceRoot !== workspaceRef.current) return;
      if (payload.kind === "comments") void refreshComments();
      else if (payload.kind === "proposals") void refreshProposals();
      else if (payload.kind === "file") {
        void refreshTree();
        const target = payload.filePath;
        for (const tab of tabsRef.current) {
          if (target && tab.path !== target) continue;
          if (tab.text === tab.savedText && !tab.loading) void reloadTab(tab.path);
        }
      }
    });
    const offProposal = window.piDesktop.ide.onProposal((payload: IdeProposalEvent) => {
      if (!payload) return;
      const proposal = payload.proposal;
      if (proposal && proposal.workspaceRoot !== workspaceRef.current) return;
      void refreshProposals();
    });
    return () => {
      offChanged?.();
      offProposal?.();
    };
  }, [refreshComments, refreshProposals, refreshTree, reloadTab]);

  const updateActiveTab = useCallback(
    (updater: (tab: EditorTab) => EditorTab) => {
      const path = activePathRef.current;
      if (!path) return;
      setTabs((prev) => prev.map((tab) => (tab.path === path ? updater(tab) : tab)));
    },
    [],
  );

  const saveTab = useCallback(
    async (targetPath?: string) => {
      const path = targetPath || activePathRef.current;
      if (!path) return;
      const tab = tabsRef.current.find((item) => item.path === path);
      if (!tab || tab.readOnly || tab.loading || tab.saving) return;
      if (tab.text === tab.savedText && tab.hash) return;
      setSaveError(null);
      setTabs((prev) => prev.map((item) => (item.path === path ? { ...item, saving: true } : item)));
      try {
        const content = tab.text;
        const result = await window.piDesktop.ide.save({
          workspaceRoot,
          path,
          content,
          expectedHash: tab.hash,
        });
        setTabs((prev) =>
          prev.map((item) =>
            item.path === path
              ? {
                  ...item,
                  savedText: content,
                  hash: result.hash,
                  mtime: result.mtime,
                  saving: false,
                }
              : item,
          ),
        );
        setStatus(t("ide.saved"));
      } catch (error) {
        const message = errorMessage(error);
        setTabs((prev) => prev.map((item) => (item.path === path ? { ...item, saving: false } : item)));
        setSaveError(/changed on disk|ECONFLICT/i.test(message) ? t("ide.conflict") : `${t("ide.saveFailed")}: ${message}`);
      }
    },
    [workspaceRoot, t],
  );

  // Auto-save (debounced) when enabled in Settings → Editor & IDE.
  useEffect(() => {
    if (!uiPrefs.autoSave || !activeTab || activeTab.readOnly || activeTab.loading) return;
    if (activeTab.text === activeTab.savedText) return;
    if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      void saveTab(activeTab.path);
    }, 900);
    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [uiPrefs.autoSave, activeTab, saveTab]);

  const closeTab = (filePath: string) => {
    setTabs((prev) => prev.filter((tab) => tab.path !== filePath));
    if (activePathRef.current === filePath) {
      const remaining = tabsRef.current.filter((tab) => tab.path !== filePath);
      setActivePath(remaining.length ? remaining[remaining.length - 1].path : null);
    }
  };

  const visibleEntries = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const result: IdeTreeEntry[] = [];
    for (const entry of tree) {
      if (query) {
        if (!entry.path.toLowerCase().includes(query)) continue;
        result.push(entry);
        continue;
      }
      const parts = entry.path.split("/");
      let hidden = false;
      let prefix = "";
      for (let index = 0; index < parts.length - 1; index++) {
        prefix = prefix ? `${prefix}/${parts[index]}` : parts[index];
        if (collapsed.has(prefix)) {
          hidden = true;
          break;
        }
      }
      if (!hidden) result.push(entry);
    }
    return result;
  }, [tree, filter, collapsed]);

  const syncCursor = () => {
    const textarea = textareaRef.current;
    if (!textarea || !activeTab) return;
    selectionRef.current = { start: textarea.selectionStart, end: textarea.selectionEnd };
    setCursorLine(lineAtOffset(textarea.value, textarea.selectionStart));
  };

  const jumpToLine = (line: number) => {
    const textarea = textareaRef.current;
    const tab = activeTab;
    if (!textarea || !tab) return;
    const lines = tab.text.split("\n");
    let offset = 0;
    for (let index = 0; index < Math.min(line - 1, lines.length); index++) offset += lines[index].length + 1;
    textarea.focus();
    textarea.setSelectionRange(offset, offset + (lines[line - 1]?.length || 0));
    selectionRef.current = { start: offset, end: offset };
    setCursorLine(line);
  };

  const handleEditorKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void saveTab();
      return;
    }
    if (event.key === "Tab" && activeTab && !activeTab.readOnly) {
      event.preventDefault();
      const textarea = event.currentTarget;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const tabSize = Math.max(1, Number(uiPrefs.tabSize) || 2);
      const value = activeTab.text;
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const column = start - lineStart;
      const spaces = " ".repeat(tabSize - (column % tabSize));
      const nextValue = value.slice(0, start) + spaces + value.slice(end);
      updateActiveTab((tab) => ({ ...tab, text: nextValue }));
      const nextOffset = start + spaces.length;
      selectionRef.current = { start: nextOffset, end: nextOffset };
      setCursorLine(lineAtOffset(nextValue, nextOffset));
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) el.setSelectionRange(nextOffset, nextOffset);
      });
    }
  };

  const addComment = async () => {
    if (!activePath || !commentDraft.trim()) return;
    setCommentError(null);
    try {
      await window.piDesktop.ide.comments.add({
        workspaceRoot,
        filePath: activePath,
        line: cursorLine,
        text: commentDraft,
      });
      setCommentDraft("");
      await refreshComments();
    } catch (error) {
      setCommentError(errorMessage(error));
    }
  };

  const saveEditedComment = async (id: string) => {
    if (!editingCommentText.trim()) return;
    setCommentError(null);
    try {
      await window.piDesktop.ide.comments.update({ id, text: editingCommentText });
      setEditingCommentId(null);
      setEditingCommentText("");
      await refreshComments();
    } catch (error) {
      setCommentError(errorMessage(error));
    }
  };

  const deleteComment = async (id: string) => {
    setCommentError(null);
    try {
      await window.piDesktop.ide.comments.delete(id);
      await refreshComments();
    } catch (error) {
      setCommentError(errorMessage(error));
    }
  };

  const toggleCommentResolved = async (comment: IdeComment) => {
    setCommentError(null);
    try {
      await window.piDesktop.ide.comments.update({ id: comment.id, resolved: !comment.resolved });
      await refreshComments();
    } catch (error) {
      setCommentError(errorMessage(error));
    }
  };

  const acceptProposal = async (proposal: IdeProposal) => {
    setProposalBusyId(proposal.id);
    setProposalError(null);
    try {
      await window.piDesktop.ide.proposals.accept(proposal.id);
      await refreshProposals();
      await refreshTree();
      if (tabsRef.current.some((tab) => tab.path === proposal.filePath)) {
        await reloadTab(proposal.filePath);
      }
      setStatus(t("ide.proposalAccepted"));
    } catch (error) {
      const message = errorMessage(error);
      setProposalError(/changed on disk|already exists|removed since|no longer applies|stale/i.test(message) ? t("ide.proposalConflict") : message);
    } finally {
      setProposalBusyId(null);
    }
  };

  const rejectProposal = async (proposal: IdeProposal) => {
    setProposalBusyId(proposal.id);
    setProposalError(null);
    try {
      await window.piDesktop.ide.proposals.reject(proposal.id);
      await refreshProposals();
      setStatus(t("ide.proposalRejected"));
    } catch (error) {
      setProposalError(errorMessage(error));
    } finally {
      setProposalBusyId(null);
    }
  };

  const sendInlineAi = async (kind: "ask" | "propose") => {
    if (!activeTab || !inlinePrompt.trim()) return;
    if (!onSendPrompt) {
      setInlineStatus(t("ide.inlineAiDetached"));
      return;
    }
    if (!inlineAiAvailable) {
      setInlineStatus(t("ide.inlineAiNoSession"));
      return;
    }
    const selection = activeTab.text.slice(selectionRef.current.start, selectionRef.current.end);
    const filePath = activeTab.path;
    const extension = filePath.includes(".") ? filePath.slice(filePath.lastIndexOf(".") + 1) : "text";
    const request = inlinePrompt.trim();
    const message =
      kind === "propose"
        ? `In Pi Nook IDE, propose an edit to the workspace file "${filePath}" (${extension}) using the propose_edit tool. The file is at workspace-relative path "${filePath}". Do not modify it directly. Request: ${request}${selection ? `\n\nSelected text:\n${selection}` : ""}`
        : `In Pi Nook IDE, help with the workspace file "${filePath}" (${extension}). Request: ${request}${selection ? `\n\nSelected text:\n${selection}` : ""}`;
    setInlineSending(true);
    setInlineStatus(null);
    try {
      const ok = await onSendPrompt(message);
      if (ok) {
        setInlinePrompt("");
        setInlineStatus(t("ide.inlineAiSent"));
      } else {
        setInlineStatus(t("ide.inlineAiNoSession"));
      }
    } catch (error) {
      setInlineStatus(`${t("ide.inlineAiFailed")} ${errorMessage(error)}`);
    } finally {
      setInlineSending(false);
    }
  };

  const openDetachedWindow = async () => {
    if (detached) return;
    setOpeningWindow(true);
    setStatus(null);
    try {
      await window.piDesktop.ide.openWindow({ workspaceRoot, filePath: activePath || undefined });
      setStatus(t("ide.detachedOpened"));
    } catch (error) {
      setSaveError(errorMessage(error));
    } finally {
      setOpeningWindow(false);
    }
  };

  const handleClose = () => {
    if (onClose) onClose();
    else if (detached) void window.piDesktop.window.close();
  };

  const commentsPanel = (
    <section className="ide-panel-section ide-comments-section" aria-label={t("ide.comments")}>
      <div className="ide-panel-title">
        <IconMessage size={14} /> {t("ide.comments")}
        {activePath ? <span className="ide-panel-count">{activeComments.length}</span> : null}
      </div>
      {!activePath ? (
        <div className="ide-empty">{t("ide.openFile")}</div>
      ) : (
        <>
          <div className="ide-comment-form">
            <div className="ide-comment-form-head">
              <span className="ide-comment-line-tag">{t("ide.commentLine", { line: cursorLine })}</span>
            </div>
            <textarea
              className="ide-comment-input"
              value={commentDraft}
              placeholder={t("ide.commentPlaceholder")}
              onChange={(event) => setCommentDraft(event.target.value)}
              rows={2}
              dir="auto"
            />
            <button
              type="button"
              className="ide-btn ide-btn-accent ide-comment-post"
              onClick={() => void addComment()}
              disabled={!commentDraft.trim()}
            >
              <IconPlus size={14} /> {t("ide.commentPost")}
            </button>
          </div>
          {commentError ? (
            <div className="ide-inline-error" role="alert">
              <IconAlertTriangle size={14} /> {commentError}
            </div>
          ) : null}
          <div className="ide-comment-list">
            {!activeComments.length ? (
              <div className="ide-empty">{t("ide.commentEmpty")}</div>
            ) : (
              activeComments.map((comment) => (
                <article
                  key={comment.id}
                  className={`ide-comment ${comment.resolved ? "is-resolved" : ""}`}
                  data-comment-id={comment.id}
                  data-comment-line={comment.line}
                >
                  <div className="ide-comment-head">
                    <span className={`ide-comment-author is-${comment.author}`}>
                      {comment.author === "agent" ? t("ide.commentAuthorAgent") : t("ide.commentAuthorUser")}
                    </span>
                    <button
                      type="button"
                      className="ide-comment-jump"
                      title={t("ide.commentLine", { line: comment.line })}
                      onClick={() => jumpToLine(comment.line)}
                    >
                      {t("ide.commentLine", { line: comment.line })}
                    </button>
                  </div>
                  {editingCommentId === comment.id ? (
                    <>
                      <textarea
                        className="ide-comment-input ide-comment-edit-input"
                        value={editingCommentText}
                        onChange={(event) => setEditingCommentText(event.target.value)}
                        rows={3}
                        dir="auto"
                      />
                      <div className="ide-comment-actions">
                        <button
                          type="button"
                          className="ide-btn ide-btn-accent ide-comment-save"
                          onClick={() => void saveEditedComment(comment.id)}
                        >
                          {t("ide.commentSave")}
                        </button>
                        <button
                          type="button"
                          className="ide-btn ide-comment-cancel"
                          onClick={() => {
                            setEditingCommentId(null);
                            setEditingCommentText("");
                          }}
                        >
                          {t("ide.commentCancel")}
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="ide-comment-text" dir="auto">
                        {comment.text}
                      </p>
                      <div className="ide-comment-actions">
                        <button
                          type="button"
                          className="ide-btn ide-btn-ghost ide-comment-edit"
                          onClick={() => {
                            setEditingCommentId(comment.id);
                            setEditingCommentText(comment.text);
                          }}
                        >
                          {t("ide.commentEdit")}
                        </button>
                        <button
                          type="button"
                          className="ide-btn ide-btn-ghost ide-comment-resolve"
                          onClick={() => void toggleCommentResolved(comment)}
                        >
                          {comment.resolved ? <IconCheck size={13} /> : null} {t("ide.commentResolved")}
                        </button>
                        <button
                          type="button"
                          className="ide-btn ide-btn-ghost ide-comment-delete"
                          onClick={() => void deleteComment(comment.id)}
                        >
                          {t("ide.commentDelete")}
                        </button>
                      </div>
                    </>
                  )}
                </article>
              ))
            )}
          </div>
        </>
      )}
    </section>
  );

  return (
    <div className={`ide-workbench ${detached ? "is-detached" : ""}`} data-ide-workspace={workspaceRoot}>
      <header className={`ide-header ${detached ? "ide-drag-region" : ""}`}>
        <div className="ide-header-title">
          <IconFileCode size={16} />
          <span className="ide-title">{t("ide.title")}</span>
          <span className="ide-workspace-label" title={workspaceRoot}>
            {workspaceRoot}
          </span>
        </div>
        <div className="ide-header-actions">
          {status ? (
            <span className="ide-status" role="status">
              {status}
            </span>
          ) : null}
          {!detached ? (
            <button
              type="button"
              className="ide-btn ide-open-window-btn"
              onClick={() => void openDetachedWindow()}
              disabled={openingWindow || !workspaceRoot}
              title={t("ide.detachedOpen")}
            >
              <IconWindowMaximize size={14} /> {t("ide.detachedOpen")}
            </button>
          ) : null}
          <button type="button" className="ide-btn ide-btn-ghost ide-close-btn" onClick={handleClose} aria-label={t("ide.close")}>
            <IconX size={15} />
            <span className="ide-close-label">{detached ? t("ide.close") : t("ide.close")}</span>
          </button>
        </div>
      </header>

      <div className="ide-body">
        <aside className="ide-sidebar" aria-label={t("ide.files")}>
          <div className="ide-sidebar-head">
            <span className="ide-panel-title">
              <IconFolder size={14} /> {t("ide.files")}
            </span>
            <button type="button" className="ide-icon-btn" onClick={() => void refreshTree()} title={t("ide.reload")} aria-label={t("ide.reload")}>
              <IconRefresh size={14} />
            </button>
          </div>
          <input
            className="ide-filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={t("ide.filterFiles")}
            aria-label={t("ide.filterFiles")}
            spellCheck={false}
          />
          <div className="ide-tree" role="tree" aria-label={t("ide.files")}>
            {treeLoading ? <div className="ide-empty">{t("ide.loading")}</div> : null}
            {treeError ? (
              <div className="ide-inline-error" role="alert">
                <IconAlertTriangle size={14} /> {treeError}
              </div>
            ) : null}
            {!treeLoading && !treeError && !visibleEntries.length ? <div className="ide-empty">{t("ide.treeEmpty")}</div> : null}
            {visibleEntries.map((entry) => {
              const isDir = entry.type === "dir";
              const isOpen = isDir && !collapsed.has(entry.path);
              const isCode = FILE_CODE_EXTENSIONS.has(`.${entry.name.split(".").pop()?.toLowerCase() || ""}`);
              return (
                <button
                  key={entry.path}
                  type="button"
                  role="treeitem"
                  className={`ide-tree-row ${entry.path === activePath ? "is-active" : ""} ${isDir ? "is-dir" : "is-file"}`}
                  style={{ paddingInlineStart: `${8 + entry.depth * 12}px` }}
                  onClick={() => {
                    if (isDir) {
                      setCollapsed((prev) => {
                        const next = new Set(prev);
                        if (next.has(entry.path)) next.delete(entry.path);
                        else next.add(entry.path);
                        return next;
                      });
                    } else {
                      void openFile(entry.path);
                    }
                  }}
                  title={entry.path}
                  data-path={entry.path}
                  data-type={entry.type}
                >
                  {isDir ? (
                    isOpen ? (
                      <IconFolderOpen size={14} />
                    ) : (
                      <IconFolder size={14} />
                    )
                  ) : isCode ? (
                    <IconFileCode size={14} />
                  ) : (
                    <IconFileText size={14} />
                  )}
                  <span className="ide-tree-name">{entry.name}</span>
                  {!isDir && entry.tooLarge ? <span className="ide-badge-warn">!</span> : null}
                </button>
              );
            })}
            {treeTruncated ? <div className="ide-empty">{t("ide.tooLarge")}</div> : null}
          </div>
        </aside>

        <main className="ide-main">
          <div className="ide-tabs" role="tablist" aria-label={t("ide.tabsAria")}>
            {tabs.map((tab) => {
              const isActive = tab.path === activePath;
              const isDirty = tab.text !== tab.savedText;
              return (
                <div key={tab.path} className={`ide-tab ${isActive ? "is-active" : ""} ${isDirty ? "is-dirty" : ""}`} role="tab" aria-selected={isActive}>
                  <button type="button" className="ide-tab-label" onClick={() => setActivePath(tab.path)} title={tab.path} data-tab-path={tab.path}>
                    <span className="ide-tab-name">{tab.name}</span>
                    {isDirty ? <span className="ide-tab-dirty" title={t("ide.unsaved")} aria-label={t("ide.unsaved")} /> : null}
                  </button>
                  <button type="button" className="ide-tab-close" onClick={() => closeTab(tab.path)} aria-label={t("ide.closeTab")} title={t("ide.closeTab")}>
                    <IconX size={12} />
                  </button>
                </div>
              );
            })}
          </div>

          {!activeTab ? (
            <div className="ide-editor-empty">
              <IconFileCode size={28} />
              <div>{t("ide.openFile")}</div>
            </div>
          ) : (
            <div className="ide-editor-pane">
              <div className="ide-editor-toolbar">
                <span className="ide-editor-file" title={activeTab.path}>
                  {activeTab.path}
                </span>
                <span className={`ide-dirty-pill ${dirty ? "is-dirty" : ""}`}>
                  {activeTab.saving ? t("ide.saving") : dirty ? t("ide.unsaved") : t("ide.saved")}
                </span>
                <button
                  type="button"
                  className="ide-btn ide-btn-accent ide-save-btn"
                  onClick={() => void saveTab()}
                  disabled={!dirty || Boolean(activeTab.readOnly) || Boolean(activeTab.saving)}
                  title={`${t("ide.save")} (Ctrl/Cmd+S)`}
                >
                  <IconDeviceFloppy size={14} /> {activeTab.saving ? t("ide.saving") : t("ide.save")}
                </button>
                <button type="button" className="ide-btn ide-btn-ghost ide-reload-btn" onClick={() => void reloadTab(activeTab.path)} title={t("ide.reload")}>
                  <IconRefresh size={14} /> {t("ide.reload")}
                </button>
              </div>
              {saveError ? (
                <div className="ide-banner-error ide-save-error" role="alert">
                  <IconAlertTriangle size={14} /> {saveError}
                </div>
              ) : null}
              {activeTab.loading ? (
                <div className="ide-editor-empty">{t("ide.loading")}</div>
              ) : activeTab.readOnly ? (
                <div className="ide-editor-readonly" role="note">
                  <IconAlertTriangle size={16} />
                  <div>
                    <strong>{t("ide.readOnly")}</strong>
                    <p>{activeTab.error || t("ide.binaryHint")}</p>
                  </div>
                </div>
              ) : (
                <div
                  className={`ide-editor-wrap ${uiPrefs.wordWrap ? "is-wrap" : "is-nowrap"}`}
                  data-word-wrap={uiPrefs.wordWrap ? "true" : "false"}
                  data-font-size={String(uiPrefs.fontSize)}
                  data-tab-size={String(uiPrefs.tabSize)}
                >
                  <div className="ide-lines" ref={gutterRef} dir="ltr" aria-hidden="true" style={{ fontSize: `${uiPrefs.fontSize}px` }}>
                    {Array.from({ length: lineCount }, (_, index) => {
                      const line = index + 1;
                      const hasComment = commentLines.has(line);
                      return (
                        <div
                          key={line}
                          className={`ide-line-num ${line === cursorLine ? "is-current" : ""} ${hasComment ? "has-comment" : ""}`}
                          data-line={line}
                          onClick={() => jumpToLine(line)}
                        >
                          {line}
                          {hasComment ? <span className="ide-line-comment-dot" title={t("ide.comments")} /> : null}
                        </div>
                      );
                    })}
                  </div>
                  <textarea
                    ref={textareaRef}
                    className="ide-editor-textarea"
                    dir="ltr"
                    lang="en"
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    wrap={uiPrefs.wordWrap ? "soft" : "off"}
                    aria-label={t("ide.editorAria")}
                    value={activeTab.text}
                    style={{
                      fontSize: `${uiPrefs.fontSize}px`,
                      tabSize: String(uiPrefs.tabSize) as any,
                      whiteSpace: uiPrefs.wordWrap ? "pre-wrap" : "pre",
                      overflowWrap: uiPrefs.wordWrap ? "anywhere" : "normal",
                    }}
                    onChange={(event) => {
                      const value = event.target.value;
                      const offset = event.target.selectionStart;
                      selectionRef.current = { start: offset, end: event.target.selectionEnd };
                      setCursorLine(lineAtOffset(value, offset));
                      updateActiveTab((tab) => ({ ...tab, text: value }));
                    }}
                    onKeyDown={handleEditorKeyDown}
                    onKeyUp={syncCursor}
                    onClick={syncCursor}
                    onSelect={syncCursor}
                    onScroll={(event) => {
                      if (gutterRef.current) gutterRef.current.scrollTop = event.currentTarget.scrollTop;
                    }}
                  />
                </div>
              )}
              <div className="ide-inline-ai">
                <div className="ide-panel-title">
                  <IconSparkles size={14} /> {t("ide.inlineAiTitle")}
                </div>
                <textarea
                  className="ide-inline-input"
                  value={inlinePrompt}
                  onChange={(event) => setInlinePrompt(event.target.value)}
                  placeholder={t("ide.inlineAiPlaceholder")}
                  rows={2}
                  aria-label={t("ide.inlineAiTitle")}
                  dir="auto"
                />
                <div className="ide-inline-actions">
                  <button
                    type="button"
                    className="ide-btn ide-inline-ask"
                    onClick={() => void sendInlineAi("ask")}
                    disabled={inlineSending || !inlinePrompt.trim() || !activeTab}
                  >
                    <IconSend size={13} /> {t("ide.inlineAiSend")}
                  </button>
                  <button
                    type="button"
                    className="ide-btn ide-btn-accent ide-inline-propose"
                    onClick={() => void sendInlineAi("propose")}
                    disabled={inlineSending || !inlinePrompt.trim() || !activeTab}
                  >
                    <IconSparkles size={13} /> {t("ide.inlineAiPropose")}
                  </button>
                </div>
                {inlineStatus ? (
                  <div className="ide-inline-status" role="status">
                    {inlineStatus}
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </main>

        <aside className="ide-side" aria-label={t("ide.proposals")}>
          <section className="ide-panel-section ide-proposals-section" aria-label={t("ide.proposals")}>
            <div className="ide-panel-title">
              <IconSparkles size={14} /> {t("ide.proposals")}
              <span className="ide-panel-count">{activeProposals.length}</span>
            </div>
            {proposalError ? (
              <div className="ide-inline-error ide-proposal-conflict" role="alert">
                <IconAlertTriangle size={14} /> {proposalError}
              </div>
            ) : null}
            <div className="ide-proposal-list">
              {!activeProposals.length ? (
                <div className="ide-empty">{t("ide.proposalsEmpty")}</div>
              ) : (
                activeProposals.map((proposal) => {
                  const rows = buildDiffRows(proposal.oldText, proposal.newText);
                  const shown = rows.slice(0, 320);
                  return (
                    <article key={proposal.id} className="ide-proposal" data-proposal-id={proposal.id} data-proposal-file={proposal.filePath}>
                      <div className="ide-proposal-head">
                        <span className="ide-proposal-file" title={proposal.filePath}>
                          {proposal.filePath}
                        </span>
                        <span className="ide-proposal-source">
                          {proposal.isNewFile
                            ? t("ide.proposalNewFile")
                            : proposal.source === "inline-ai"
                              ? t("ide.proposalSourceInline")
                              : t("ide.proposalSourceAgent")}
                        </span>
                      </div>
                      {proposal.title ? <div className="ide-proposal-title">{proposal.title}</div> : null}
                      <div className="ide-proposal-meta">
                        <span className="ide-diff-add-count">+{proposal.additions} {t("ide.proposalAdditions")}</span>
                        <span className="ide-diff-del-count">-{proposal.deletions} {t("ide.proposalDeletions")}</span>
                      </div>
                      <div className="ide-diff" dir="ltr">
                        {shown.length ? (
                          shown.map((row, index) => (
                            <div key={index} className={`ide-diff-row is-${row.type}`}>
                              <span className="ide-diff-sign">{row.type === "add" ? "+" : row.type === "del" ? "-" : row.type === "hunk" ? "@@" : " "}</span>
                              <span className="ide-diff-text">
                                {row.type === "ctx" ? row.text || " " : row.text || " "}
                              </span>
                            </div>
                          ))
                        ) : (
                          <div className="ide-diff-empty">{t("ide.proposalNoDiff")}</div>
                        )}
                        {rows.length > shown.length ? <div className="ide-diff-more">… +{rows.length - shown.length}</div> : null}
                      </div>
                      <div className="ide-proposal-actions">
                        <button
                          type="button"
                          className="ide-btn ide-btn-accent ide-proposal-accept"
                          onClick={() => void acceptProposal(proposal)}
                          disabled={proposalBusyId === proposal.id}
                        >
                          {proposalBusyId === proposal.id ? t("ide.proposalAccepting") : t("ide.proposalAccept")}
                        </button>
                        <button
                          type="button"
                          className="ide-btn ide-proposal-reject"
                          onClick={() => void rejectProposal(proposal)}
                          disabled={proposalBusyId === proposal.id}
                        >
                          {t("ide.proposalReject")}
                        </button>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </section>
          {commentsPanel}
        </aside>
      </div>
    </div>
  );
}

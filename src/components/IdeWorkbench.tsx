import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowsMaximize,
  IconCheck,
  IconChevronRight,
  IconCircleCheck,
  IconCircleDot,
  IconCornerDownLeft,
  IconDeviceFloppy,
  IconFileCode,
  IconFileDiff,
  IconFileText,
  IconFiles,
  IconFilter,
  IconFolder,
  IconFolderOpen,
  IconLayoutSidebarLeftCollapse,
  IconMessage,
  IconMinus,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSend,
  IconSparkles,
  IconTrash,
  IconWindowMaximize,
  IconX,
} from "@tabler/icons-react";
import { useI18n } from "../lib/i18n";
import { isComposingEvent } from "../lib/keyboard";
import { highlight as highlightIdeCode, languageForFile, languageLabelFor } from "../lib/ide-syntax";
import type { UiIdePrefs } from "../lib/settings-registry";
import type { IdeChangedPayload, IdeComment, IdeProposal, IdeProposalEvent, IdeTreeEntry } from "../types";
import { LogoMark } from "./LogoMark";
import { ConfirmDialog } from "./ConfirmDialog";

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

type PendingClose =
  | { kind: "tab"; path: string; name: string }
  | { kind: "ide"; count: number }
  | { kind: "window"; count: number };

interface DiffRow {
  type: "ctx" | "add" | "del" | "hunk";
  text: string;
  oldLine?: number;
  newLine?: number;
}

type FileKind = "ts" | "js" | "css" | "html" | "json" | "md" | "code" | "text";

type RightView = "proposals" | "comments";

const SIDEBAR_WIDTH_KEY = "pi-nook.ide.sidebarWidth";
const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 440;
const SIDEBAR_DEFAULT = 248;
const SIDEBAR_NARROW = 188;
const NARROW_BREAKPOINT = 1080;
const QUICK_OPEN_LIMIT = 50;

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");

const KIND_BY_EXT: Record<string, FileKind> = {
  ts: "ts",
  tsx: "ts",
  mts: "ts",
  cts: "ts",
  js: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  vue: "html",
  svelte: "html",
  json: "json",
  jsonc: "json",
  md: "md",
  mdx: "md",
  markdown: "md",
  py: "code",
  rs: "code",
  go: "code",
  sh: "code",
  bash: "code",
  zsh: "code",
  yml: "code",
  yaml: "code",
  toml: "code",
  xml: "code",
  sql: "code",
  c: "code",
  h: "code",
  cpp: "code",
  java: "code",
  rb: "code",
  php: "code",
};

const INLINE_CHIPS = [
  { key: "ide.inlineChipExplain", prompt: "Explain this file" },
  { key: "ide.inlineChipReview", prompt: "Review this file for bugs and edge cases" },
  { key: "ide.inlineChipRefactor", prompt: "Suggest a focused refactor for this file" },
  { key: "ide.inlineChipTests", prompt: "Add tests for this file" },
] as const;

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\s*/, "").replace(/^Error:\s*/, "");
}

function basenameOf(filePath: string): string {
  const parts = String(filePath || "").split("/");
  return parts[parts.length - 1] || filePath;
}

function dirnameOf(filePath: string): string {
  const index = filePath.lastIndexOf("/");
  return index > 0 ? filePath.slice(0, index) : "";
}

function extensionOf(name: string): string {
  const base = basenameOf(name);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot + 1).toLowerCase();
}

function fileKindOf(name: string): FileKind {
  const ext = extensionOf(name);
  if (!ext) return "text";
  return KIND_BY_EXT[ext] || "text";
}

function FileGlyph({ kind, size = 15 }: { kind: FileKind; size?: number }) {
  if (kind === "text" || kind === "md") return <IconFileText size={size} stroke={1.7} />;
  return <IconFileCode size={size} stroke={1.7} />;
}

function positionAtOffset(text: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(text.length, offset));
  let line = 1;
  let lineStart = 0;
  for (let index = 0; index < clamped; index++) {
    if (text.charCodeAt(index) === 10) {
      line += 1;
      lineStart = index + 1;
    }
  }
  return { line, column: clamped - lineStart + 1 };
}

function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT;
  return Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)));
}

function loadSidebarWidth(): number {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY);
    if (raw == null) return SIDEBAR_DEFAULT;
    const value = Number(raw);
    return Number.isFinite(value) ? clampSidebarWidth(value) : SIDEBAR_DEFAULT;
  } catch {
    return SIDEBAR_DEFAULT;
  }
}

function saveSidebarWidth(width: number): void {
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(clampSidebarWidth(width)));
  } catch {
    // localStorage unavailable — keep the in-memory width.
  }
}

function fuzzyScore(query: string, target: string): number | null {
  let qi = 0;
  let score = 0;
  let streak = 0;
  let lastIndex = -1;
  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target[ti] === query[qi]) {
      streak = lastIndex === ti - 1 ? streak + 1 : 0;
      score += 1 + streak * 0.5;
      const prev = ti > 0 ? target[ti - 1] : "";
      if (ti === 0 || prev === "/" || prev === "." || prev === "-" || prev === "_") score += 2;
      lastIndex = ti;
      qi += 1;
    }
  }
  return qi === query.length ? score : null;
}

function renderHighlighted(text: string, query: string): React.ReactNode {
  const q = query.trim().toLowerCase();
  if (!q) return text;
  const lower = text.toLowerCase();
  const index = lower.indexOf(q);
  if (index >= 0) {
    return (
      <>
        {text.slice(0, index)}
        <mark className="ide-quickopen-match">{text.slice(index, index + q.length)}</mark>
        {text.slice(index + q.length)}
      </>
    );
  }
  const nodes: React.ReactNode[] = [];
  let nodeStart = 0;
  let qi = 0;
  for (let index2 = 0; index2 < text.length && qi < q.length; index2++) {
    if (lower[index2] === q[qi]) {
      if (index2 > nodeStart) nodes.push(text.slice(nodeStart, index2));
      nodes.push(
        <mark key={index2} className="ide-quickopen-match">
          {text[index2]}
        </mark>,
      );
      nodeStart = index2 + 1;
      qi += 1;
    }
  }
  if (nodeStart < text.length) nodes.push(text.slice(nodeStart));
  return <>{nodes}</>;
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

const HIGHLIGHT_DEBOUNCE_MS = 150;
const GUTTER_LINE_HEIGHT = 1.6;
const GUTTER_OVERSCAN = 12;
const GUTTER_PAD_Y = 10;
const HIGHLIGHT_EOL_HTML = '<span class="ide-highlight-eol">\u200b</span>';

function countLines(text: string): number {
  let lines = 1;
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) lines += 1;
  }
  return lines;
}

function buildHighlightHtml(html: string, text: string): string {
  if (html === "") return HIGHLIGHT_EOL_HTML;
  return text.endsWith("\n") ? `${html}${HIGHLIGHT_EOL_HTML}` : html;
}

interface IdeEditorMetrics {
  path: string;
  padTop: number;
  contentWidth: number;
  lineHeight: number;
  fontSize: number;
  tabSize: number;
  wordWrap: boolean;
  mirrorStyles: {
    font: string;
    fontFamily: string;
    fontSize: string;
    lineHeight: string;
    letterSpacing: string;
    tabSize: string;
    whiteSpace: string;
    overflowWrap: string;
    wordBreak: string;
  };
}

interface IdeGutterProps {
  scrollKey: string;
  lineCount: number;
  cursorLine: number;
  commentLines: Map<number, IdeComment[]>;
  fontSize: number;
  gutterDigits: number;
  commentsTitle: string;
  onJump: (line: number) => void;
}

const IdeGutter = React.memo(
  React.forwardRef<HTMLDivElement, IdeGutterProps>(function IdeGutter(
    { scrollKey, lineCount, cursorLine, commentLines, fontSize, gutterDigits, commentsTitle, onJump },
    forwardedRef,
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [scrollTop, setScrollTop] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(0);
    const setRefs = useCallback(
      (node: HTMLDivElement | null) => {
        containerRef.current = node;
        if (typeof forwardedRef === "function") forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
      },
      [forwardedRef],
    );
    useLayoutEffect(() => {
      const el = containerRef.current;
      if (!el) return undefined;
      setViewportHeight(el.clientHeight);
      if (typeof ResizeObserver === "undefined") return undefined;
      const observer = new ResizeObserver(() => setViewportHeight(el.clientHeight));
      observer.observe(el);
      return () => observer.disconnect();
    }, []);
    const lineHeight = Math.max(1, fontSize * GUTTER_LINE_HEIGHT);
    const viewport = viewportHeight > 0 ? viewportHeight : 800;
    useLayoutEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const actual = el.scrollTop;
      setScrollTop((previous) => (previous === actual ? previous : actual));
    }, [scrollKey, lineCount]);
    const maxScroll = Math.max(0, lineCount * lineHeight + GUTTER_PAD_Y * 2 - viewport);
    const effectiveScrollTop = Math.max(0, Math.min(scrollTop, maxScroll));
    const maxFirst = Math.max(0, lineCount - 1);
    const first = Math.min(
      maxFirst,
      Math.max(0, Math.floor((effectiveScrollTop - GUTTER_PAD_Y) / lineHeight) - GUTTER_OVERSCAN),
    );
    const count = Math.ceil(viewport / lineHeight) + GUTTER_OVERSCAN * 2 + 2;
    const last = Math.min(lineCount, first + count);
    const topSpacer = first * GUTTER_LINE_HEIGHT;
    const bottomSpacer = Math.max(0, lineCount - last) * GUTTER_LINE_HEIGHT;
    const rows: React.ReactNode[] = [];
    for (let index = first; index < last; index += 1) {
      const line = index + 1;
      const hasComment = commentLines.has(line);
      rows.push(
        <div
          key={line}
          className={`ide-line-num ${line === cursorLine ? "is-current" : ""} ${hasComment ? "has-comment" : ""}`}
          data-line={line}
          onClick={() => onJump(line)}
        >
          {line}
          {hasComment ? <span className="ide-line-comment-dot" title={commentsTitle} /> : null}
        </div>,
      );
    }
    return (
      <div
        className="ide-lines"
        ref={setRefs}
        dir="ltr"
        aria-hidden="true"
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        style={
          {
            fontSize: `${fontSize}px`,
            "--ide-gutter-ch": gutterDigits,
          } as React.CSSProperties
        }
      >
        {topSpacer > 0 ? <div aria-hidden="true" style={{ height: `${topSpacer}em` }} /> : null}
        {rows}
        {bottomSpacer > 0 ? <div aria-hidden="true" style={{ height: `${bottomSpacer}em` }} /> : null}
      </div>
    );
  }),
);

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
  const [cursorColumn, setCursorColumn] = useState(1);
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
  const [savePulse, setSavePulse] = useState(0);
  const [inlinePrompt, setInlinePrompt] = useState("");
  const [inlineStatus, setInlineStatus] = useState<string | null>(null);
  const [inlineSending, setInlineSending] = useState(false);
  const [openingWindow, setOpeningWindow] = useState(false);
  const [pendingClose, setPendingClose] = useState<PendingClose | null>(null);

  // Workbench chrome state: activity rail, explorer (collapsible + resizable) and side tabs.
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => loadSidebarWidth());
  const [narrow, setNarrow] = useState<boolean>(
    () => typeof window !== "undefined" && window.innerWidth <= NARROW_BREAKPOINT,
  );
  const [resizing, setResizing] = useState(false);
  const [rightView, setRightView] = useState<RightView>("proposals");

  // Active line highlight measurement.
  const [activeLineTop, setActiveLineTop] = useState(0);

  // Quick Open palette.
  const [quickOpenOpen, setQuickOpenOpen] = useState(false);
  const [quickQuery, setQuickQuery] = useState("");
  const [quickIndex, setQuickIndex] = useState(0);

  const tabsRef = useRef<EditorTab[]>([]);
  tabsRef.current = tabs;
  const activePathRef = useRef<string | null>(null);
  activePathRef.current = activePath;
  const workspaceRef = useRef(workspaceRoot);
  workspaceRef.current = workspaceRoot;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const inlineInputRef = useRef<HTMLTextAreaElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLDivElement | null>(null);
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const highlightRef = useRef<HTMLPreElement | null>(null);
  const selectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const openingRef = useRef<Set<string>>(new Set());
  const autoSaveTimerRef = useRef<number | null>(null);
  const autoSavePathRef = useRef<string | null>(null);
  const savePromisesRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const saveTabRef = useRef<(targetPath?: string) => Promise<boolean>>(() => Promise.resolve(false));
  const closeFocusRef = useRef<HTMLElement | null>(null);
  const closingRef = useRef(false);
  const allowUnloadRef = useRef(false);
  const quickInputRef = useRef<HTMLInputElement | null>(null);
  const quickRestoreRef = useRef<HTMLElement | null>(null);
  const quickOpenOpenRef = useRef(false);
  quickOpenOpenRef.current = quickOpenOpen;
  const resizeDragRef = useRef<{ startX: number; startWidth: number; rtl: boolean } | null>(null);
  const previousProposalIdsRef = useRef<Set<string>>(new Set());
  const cursorLineRef = useRef(1);
  cursorLineRef.current = cursorLine;
  const uiPrefsRef = useRef(uiPrefs);
  uiPrefsRef.current = uiPrefs;
  const pendingEditRef = useRef<{ path: string; text: string } | null>(null);
  const [, setHighlightTick] = useState(0);
  const editorMetricsRef = useRef<IdeEditorMetrics | null>(null);
  const lastMirrorKeyRef = useRef("");
  const scrollbarSizeRef = useRef({ width: 0, height: 0 });

  const activeTab = useMemo(() => tabs.find((tab) => tab.path === activePath) || null, [tabs, activePath]);
  const activeComments = useMemo(
    () =>
      comments
        .filter((comment) => comment.filePath === activePath)
        .sort((a, b) => a.line - b.line || a.createdAt.localeCompare(b.createdAt)),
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
  const activeProposals = useMemo(
    () => proposals.filter((proposal) => proposal.workspaceRoot === workspaceRoot),
    [proposals, workspaceRoot],
  );
  const dirty = activeTab ? activeTab.text !== activeTab.savedText : false;
  const lineCount = useMemo(() => (activeTab ? countLines(activeTab.text) : 1), [activeTab?.text]);
  const highlightPath = activeTab ? activeTab.path || activeTab.name : "";
  const highlightReady = Boolean(activeTab && !activeTab.loading && !activeTab.readOnly);
  const pendingEdit = pendingEditRef.current;
  const isPendingEdit = Boolean(
    highlightReady && pendingEdit && pendingEdit.path === highlightPath && pendingEdit.text === activeTab?.text,
  );
  // Highlighting is computed immediately for opened/reloaded files, but typing
  // hides the token overlay for a short debounce window so each keystroke does
  // not run highlight.js over the whole file. While pending, the native
  // textarea text is shown instead of rebuilding escaped overlay HTML per key;
  // the overlay comes back as soon as the debounce fires. A trailing newline
  // (or empty file) needs a zero-width anchor so the <pre> overlay keeps the
  // same line count and scroll height as the textarea.
  const fullHighlight = useMemo(() => {
    if (!highlightReady || isPendingEdit) return null;
    const text = activeTab?.text ?? "";
    const result = highlightIdeCode(text, highlightPath);
    return { ...result, html: buildHighlightHtml(result.html, text) };
  }, [highlightReady, isPendingEdit, activeTab?.text, highlightPath]);
  const interimHighlight = useMemo(() => {
    if (!highlightReady || !isPendingEdit) return null;
    const language = languageForFile(highlightPath);
    return {
      language: language ? language.id : null,
      label: languageLabelFor(highlightPath, t("ide.plainText")),
      html: "",
      highlighted: false,
    };
  }, [highlightReady, isPendingEdit, highlightPath, t]);
  const highlightResult = isPendingEdit ? interimHighlight : fullHighlight;
  useEffect(() => {
    if (!isPendingEdit) return undefined;
    const timer = window.setTimeout(() => {
      pendingEditRef.current = null;
      setHighlightTick((value) => value + 1);
    }, HIGHLIGHT_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [isPendingEdit, activeTab?.text, highlightPath]);
  useEffect(() => {
    if (
      pendingEditRef.current &&
      (pendingEditRef.current.path !== highlightPath || pendingEditRef.current.text !== activeTab?.text)
    ) {
      pendingEditRef.current = null;
    }
  }, [activeTab?.text, highlightPath]);
  const renderedSidebarWidth = narrow ? Math.min(sidebarWidth, SIDEBAR_NARROW) : sidebarWidth;

  const treeFiles = useMemo(() => tree.filter((entry) => entry.type === "file"), [tree]);
  const dirtyPaths = useMemo(
    () => new Set(tabs.filter((tab) => tab.text !== tab.savedText).map((tab) => tab.path)),
    [tabs],
  );
  const commentCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const comment of comments) {
      if (comment.resolved) continue;
      map.set(comment.filePath, (map.get(comment.filePath) || 0) + 1);
    }
    return map;
  }, [comments]);

  const suggestedFiles = useMemo(() => {
    const byPath = new Map(treeFiles.map((entry) => [entry.path, entry]));
    const result: IdeTreeEntry[] = [];
    const seen = new Set<string>();
    for (const tab of [...tabs].reverse()) {
      if (seen.has(tab.path)) continue;
      seen.add(tab.path);
      const entry =
        byPath.get(tab.path) ||
        ({
          path: tab.path,
          name: tab.name,
          type: "file",
          depth: tab.path.split("/").length - 1,
        } as IdeTreeEntry);
      result.push(entry);
    }
    for (const entry of treeFiles) {
      if (result.length >= 6) break;
      if (seen.has(entry.path) || entry.tooLarge) continue;
      seen.add(entry.path);
      result.push(entry);
    }
    return result.slice(0, 6);
  }, [treeFiles, tabs]);

  const crumbs = useMemo(() => {
    if (!activeTab) return [] as Array<{ name: string; path: string }>;
    const parts = activeTab.path.split("/").filter(Boolean);
    return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join("/") }));
  }, [activeTab]);

  const quickResults = useMemo(() => {
    const query = quickQuery.trim().toLowerCase();
    if (!query) return treeFiles.slice(0, 40);
    const scored: Array<{ entry: IdeTreeEntry; score: number }> = [];
    for (const entry of treeFiles) {
      const nameLower = entry.name.toLowerCase();
      const pathLower = entry.path.toLowerCase();
      const nameIndex = nameLower.indexOf(query);
      if (nameIndex >= 0) {
        scored.push({ entry, score: 120 - nameIndex * 2 - (entry.name.length - query.length) * 0.1 });
        continue;
      }
      const pathIndex = pathLower.indexOf(query);
      if (pathIndex >= 0) {
        scored.push({ entry, score: 80 - Math.min(30, pathIndex * 0.1) });
        continue;
      }
      const nameFuzzy = fuzzyScore(query, nameLower);
      if (nameFuzzy !== null) {
        scored.push({ entry, score: 50 + nameFuzzy - (entry.name.length - query.length) * 0.05 });
        continue;
      }
      const pathFuzzy = fuzzyScore(query, pathLower);
      if (pathFuzzy !== null) scored.push({ entry, score: 20 + pathFuzzy });
    }
    scored.sort((a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path));
    return scored.slice(0, QUICK_OPEN_LIMIT).map((item) => item.entry);
  }, [treeFiles, quickQuery]);
  const activeQuickIndex = Math.min(quickIndex, Math.max(0, quickResults.length - 1));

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
            item.path === filePath ? { ...item, loading: false, readOnly: true, error: errorMessage(error) } : item,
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
            item.path === filePath ? { ...item, loading: false, readOnly: true, error: errorMessage(error) } : item,
          ),
        );
      }
    },
    [workspaceRoot],
  );

  const openQuickOpen = useCallback(() => {
    const active = document.activeElement as HTMLElement | null;
    if (active && !active.classList.contains("ide-quickopen-input")) {
      quickRestoreRef.current = active;
    }
    setQuickQuery("");
    setQuickIndex(0);
    setQuickOpenOpen(true);
  }, []);

  const closeQuickOpen = useCallback(() => {
    setQuickOpenOpen(false);
    const restore = quickRestoreRef.current;
    quickRestoreRef.current = null;
    requestAnimationFrame(() => {
      try {
        restore?.focus?.();
      } catch {
        // element may be gone after a tab change
      }
    });
  }, []);

  // Initial load and workspace switches.
  useEffect(() => {
    setTabs([]);
    setActivePath(null);
    setComments([]);
    setProposals([]);
    setFilter("");
    setTreeError(null);
    setQuickOpenOpen(false);
    setCursorLine(1);
    setCursorColumn(1);
    previousProposalIdsRef.current = new Set();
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

  // Detached window: open files requested by a reused ide:open-window call, and
  // announce readiness so the main process can flush a pending initialFile.
  useEffect(() => {
    if (!detached) return;
    const offOpenFile = window.piDesktop?.ide?.onOpenFile?.((payload) => {
      if (!payload || payload.workspaceRoot !== workspaceRef.current) return;
      if (typeof payload.filePath === "string" && payload.filePath) void openFile(payload.filePath);
    });
    let cancelled = false;
    const ready = window.piDesktop?.ide?.uiReady?.();
    if (ready && typeof (ready as Promise<unknown>).then === "function") {
      void (ready as Promise<{ workspaceRoot: string; filePath: string | null }>)
        .then((pending) => {
          if (!pending) return;
          if (pending.workspaceRoot !== workspaceRef.current) return;
          if (typeof pending.filePath === "string" && pending.filePath) void openFile(pending.filePath);
        })
        .catch(() => {});
    }
    return () => {
      offOpenFile?.();
    };
  }, [detached, openFile]);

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

  // Auto-focus the new proposal so the review panel is visible when the agent
  // (or inline AI) proposes an edit.
  useEffect(() => {
    const current = new Set(activeProposals.map((proposal) => proposal.id));
    let hasNew = false;
    for (const id of current) {
      if (!previousProposalIdsRef.current.has(id)) hasNew = true;
    }
    previousProposalIdsRef.current = current;
    if (hasNew) setRightView("proposals");
  }, [activeProposals]);

  // Explorer resize: track window width so 1024px layouts stay usable.
  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth <= NARROW_BREAKPOINT);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    saveSidebarWidth(sidebarWidth);
  }, [sidebarWidth]);

  // Quick Open shortcut (Ctrl/Cmd+P) and focus management.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();
        event.stopPropagation();
        if (quickOpenOpenRef.current) closeQuickOpen();
        else openQuickOpen();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [closeQuickOpen, openQuickOpen]);

  useEffect(() => {
    if (!quickOpenOpen) return;
    const raf = requestAnimationFrame(() => quickInputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [quickOpenOpen]);

  useEffect(() => {
    if (!quickOpenOpen) return;
    const option = document.getElementById(`ide-quickopen-option-${activeQuickIndex}`);
    option?.scrollIntoView({ block: "nearest" });
  }, [quickOpenOpen, activeQuickIndex, quickResults.length]);

  // Reset cursor position when switching files / after a tab finishes loading.
  useEffect(() => {
    if (!activeTab || activeTab.loading || activeTab.readOnly) return;
    const raf = requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      selectionRef.current = { start: textarea.selectionStart, end: textarea.selectionEnd };
      const position = positionAtOffset(textarea.value, textarea.selectionStart);
      setCursorLine(position.line);
      setCursorColumn(position.column);
    });
    return () => cancelAnimationFrame(raf);
  }, [activePath, activeTab?.loading, activeTab?.readOnly]);

  const syncCursor = () => {
    const textarea = textareaRef.current;
    if (!textarea || !activeTab) return;
    selectionRef.current = { start: textarea.selectionStart, end: textarea.selectionEnd };
    const position = positionAtOffset(textarea.value, textarea.selectionStart);
    setCursorLine(position.line);
    setCursorColumn(position.column);
  };

  const syncHighlight = useCallback(() => {
    const textarea = textareaRef.current;
    const overlay = highlightRef.current;
    if (!textarea || !overlay) return;
    const { width, height } = scrollbarSizeRef.current;
    const widthValue = `${width}px`;
    const heightValue = `${height}px`;
    if (overlay.style.getPropertyValue("--ide-scrollbar-w") !== widthValue) {
      overlay.style.setProperty("--ide-scrollbar-w", widthValue);
    }
    if (overlay.style.getPropertyValue("--ide-scrollbar-h") !== heightValue) {
      overlay.style.setProperty("--ide-scrollbar-h", heightValue);
    }
    overlay.scrollTop = textarea.scrollTop;
    overlay.scrollLeft = textarea.scrollLeft;
  }, []);

  // Keep the overlay aligned after the interim/debounced highlight swap (the
  // hidden overlay can clamp scrollTop while its HTML is cleared).
  useLayoutEffect(() => {
    syncHighlight();
  }, [highlightResult, syncHighlight]);

  const refreshOverlayMetrics = useCallback(() => {
    const textarea = textareaRef.current;
    const overlay = highlightRef.current;
    if (!textarea || !overlay) return;
    const width = Math.max(0, textarea.offsetWidth - textarea.clientWidth);
    const height = Math.max(0, textarea.offsetHeight - textarea.clientHeight);
    scrollbarSizeRef.current = { width, height };
    overlay.style.setProperty("--ide-scrollbar-w", `${width}px`);
    overlay.style.setProperty("--ide-scrollbar-h", `${height}px`);
    overlay.scrollTop = textarea.scrollTop;
    overlay.scrollLeft = textarea.scrollLeft;
  }, []);

  const measureEditorMetrics = useCallback((): IdeEditorMetrics | null => {
    const textarea = textareaRef.current;
    if (!textarea) {
      editorMetricsRef.current = null;
      return null;
    }
    const styles = window.getComputedStyle(textarea);
    const prefs = uiPrefsRef.current;
    const padTop = parseFloat(styles.paddingTop) || 0;
    const padLeft = parseFloat(styles.paddingLeft) || 0;
    const padRight = parseFloat(styles.paddingRight) || 0;
    const contentWidth = Math.max(40, textarea.clientWidth - padLeft - padRight);
    const mirrorStyles = {
      font: styles.font,
      fontFamily: styles.fontFamily,
      fontSize: styles.fontSize,
      lineHeight: styles.lineHeight,
      letterSpacing: styles.letterSpacing,
      tabSize: styles.getPropertyValue("tab-size") || String(prefs.tabSize),
      whiteSpace: styles.whiteSpace,
      overflowWrap: styles.overflowWrap,
      wordBreak: styles.wordBreak,
    };
    const metrics: IdeEditorMetrics = {
      path: activePathRef.current || "",
      padTop,
      contentWidth,
      lineHeight: parseFloat(styles.lineHeight) || prefs.fontSize * 1.6,
      fontSize: prefs.fontSize,
      tabSize: prefs.tabSize,
      wordWrap: prefs.wordWrap,
      mirrorStyles,
    };
    editorMetricsRef.current = metrics;
    const mirror = mirrorRef.current;
    if (mirror) {
      mirror.style.width = `${contentWidth}px`;
      mirror.style.setProperty("font", mirrorStyles.font);
      mirror.style.setProperty("font-family", mirrorStyles.fontFamily);
      mirror.style.setProperty("font-size", mirrorStyles.fontSize);
      mirror.style.setProperty("line-height", mirrorStyles.lineHeight);
      mirror.style.setProperty("letter-spacing", mirrorStyles.letterSpacing);
      mirror.style.setProperty("tab-size", mirrorStyles.tabSize);
      mirror.style.setProperty("white-space", mirrorStyles.whiteSpace);
      mirror.style.setProperty("overflow-wrap", mirrorStyles.overflowWrap);
      mirror.style.setProperty("word-break", mirrorStyles.wordBreak);
      mirror.style.setProperty("text-align", "left");
      mirror.style.setProperty("direction", "ltr");
      mirror.style.setProperty("padding", "0");
      mirror.style.setProperty("border", "0");
      mirror.style.setProperty("box-sizing", "content-box");
    }
    return metrics;
  }, []);

  const measureActiveLine = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const path = activePathRef.current || "";
    const tab = tabsRef.current.find((item) => item.path === path) || null;
    if (!tab || tab.loading) {
      syncHighlight();
      return;
    }
    const prefs = uiPrefsRef.current;
    let metrics = editorMetricsRef.current;
    if (
      !metrics ||
      metrics.path !== path ||
      metrics.wordWrap !== prefs.wordWrap ||
      metrics.fontSize !== prefs.fontSize ||
      metrics.tabSize !== prefs.tabSize
    ) {
      metrics = measureEditorMetrics();
    }
    if (!metrics) {
      syncHighlight();
      return;
    }
    const line = cursorLineRef.current;
    if (!prefs.wordWrap) {
      lastMirrorKeyRef.current = "";
      setActiveLineTop(metrics.padTop + (line - 1) * metrics.lineHeight);
      syncHighlight();
      return;
    }
    const mirror = mirrorRef.current;
    if (!mirror) {
      lastMirrorKeyRef.current = "";
      setActiveLineTop(metrics.padTop + (line - 1) * metrics.lineHeight);
      syncHighlight();
      return;
    }
    const text = tab.text;
    const offset = Math.max(0, Math.min(text.length, selectionRef.current.start));
    const lineStart = offset <= 0 ? 0 : text.lastIndexOf("\n", offset - 1) + 1;
    // Only the prefix before the active line affects its top offset. Skip the
    // mirror layout when typing/cursor movement stays on the same line start.
    const mirrorKey = `${path}\u0000${line}\u0000${lineStart}\u0000${metrics.contentWidth}\u0000${metrics.fontSize}\u0000${metrics.tabSize}\u0000${tab.hash || ""}\u0000${tab.savedText.length}`;
    if (lastMirrorKeyRef.current === mirrorKey) {
      syncHighlight();
      return;
    }
    lastMirrorKeyRef.current = mirrorKey;
    mirror.textContent = "";
    if (lineStart > 0) {
      mirror.appendChild(document.createTextNode(text.slice(0, lineStart)));
    }
    const lineEnd = text.indexOf("\n", lineStart);
    const lineText = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd);
    const marker = document.createElement("span");
    marker.textContent = lineText ? lineText.slice(0, 256) : " ";
    mirror.appendChild(marker);
    const top = marker.offsetTop;
    setActiveLineTop(metrics.padTop + (Number.isFinite(top) ? top : 0));
    syncHighlight();
  }, [measureEditorMetrics, syncHighlight]);

  useLayoutEffect(() => {
    refreshOverlayMetrics();
    measureEditorMetrics();
    const raf = requestAnimationFrame(() => {
      measureActiveLine();
      const textarea = textareaRef.current;
      if (activeLineRef.current && textarea) {
        activeLineRef.current.style.transform = `translateY(${-textarea.scrollTop}px)`;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [
    refreshOverlayMetrics,
    measureEditorMetrics,
    measureActiveLine,
    activePath,
    activeTab?.loading,
    activeTab?.readOnly,
    uiPrefs.fontSize,
    uiPrefs.tabSize,
    uiPrefs.wordWrap,
  ]);

  useEffect(() => {
    if (!activeTab || activeTab.loading || activeTab.readOnly) return;
    const raf = requestAnimationFrame(() => {
      measureActiveLine();
      const textarea = textareaRef.current;
      if (activeLineRef.current && textarea) {
        activeLineRef.current.style.transform = `translateY(${-textarea.scrollTop}px)`;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [measureActiveLine, activeTab?.loading, activeTab?.readOnly, activeTab?.text, cursorLine]);

  useEffect(() => {
    if (!activeTab || activeTab.loading || activeTab.readOnly) return;
    if (typeof ResizeObserver === "undefined") return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    const observer = new ResizeObserver(() => {
      refreshOverlayMetrics();
      measureEditorMetrics();
      measureActiveLine();
    });
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [measureActiveLine, measureEditorMetrics, refreshOverlayMetrics, activePath, activeTab?.loading, activeTab?.readOnly]);

  const updateActiveTab = useCallback((updater: (tab: EditorTab) => EditorTab) => {
    const path = activePathRef.current;
    if (!path) return;
    setTabs((prev) => prev.map((tab) => (tab.path === path ? updater(tab) : tab)));
  }, []);

  const saveTab = useCallback(
    async (targetPath?: string): Promise<boolean> => {
      const path = targetPath || activePathRef.current;
      if (!path) return false;
      const inFlight = savePromisesRef.current.get(path);
      if (inFlight) return inFlight;
      const tab = tabsRef.current.find((item) => item.path === path);
      if (!tab || tab.readOnly || tab.loading) return false;
      if (tab.text === tab.savedText && tab.hash) return true;
      const task = (async (): Promise<boolean> => {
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
          // Keep the synchronous ref in step so close guards see the saved
          // state immediately after an awaited save.
          tabsRef.current = tabsRef.current.map((item) =>
            item.path === path
              ? {
                  ...item,
                  savedText: content,
                  hash: result.hash,
                  mtime: result.mtime,
                  saving: false,
                }
              : item,
          );
          setStatus(t("ide.saved"));
          setSavePulse((value) => value + 1);
          return true;
        } catch (error) {
          const message = errorMessage(error);
          setTabs((prev) => prev.map((item) => (item.path === path ? { ...item, saving: false } : item)));
          setSaveError(/changed on disk|ECONFLICT/i.test(message) ? t("ide.conflict") : `${t("ide.saveFailed")}: ${message}`);
          return false;
        } finally {
          savePromisesRef.current.delete(path);
        }
      })();
      savePromisesRef.current.set(path, task);
      return task;
    },
    [workspaceRoot, t],
  );
  saveTabRef.current = saveTab;

  const clearPendingAutoSave = useCallback((path?: string) => {
    if (path !== undefined && autoSavePathRef.current !== path) return;
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    autoSavePathRef.current = null;
  }, []);

  const flushPendingAutoSave = useCallback(() => {
    const path = autoSavePathRef.current;
    clearPendingAutoSave();
    if (path) void saveTabRef.current(path);
  }, [clearPendingAutoSave]);

  // Flush a pending debounced auto-save on unmount instead of dropping the edit.
  useEffect(() => () => flushPendingAutoSave(), [flushPendingAutoSave]);

  // Auto-save (debounced) when enabled in Settings → Editor & IDE.
  useEffect(() => {
    if (!uiPrefs.autoSave) {
      flushPendingAutoSave();
      return;
    }
    const tabPath = activeTab?.path || null;
    const pendingPath = autoSavePathRef.current;
    if (pendingPath && (!tabPath || pendingPath !== tabPath)) flushPendingAutoSave();
    else clearPendingAutoSave();
    if (!tabPath || !activeTab || activeTab.readOnly || activeTab.loading) return;
    if (activeTab.text === activeTab.savedText) return;
    autoSavePathRef.current = tabPath;
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      autoSavePathRef.current = null;
      void saveTab(tabPath);
    }, 900);
  }, [
    uiPrefs.autoSave,
    activeTab?.path,
    activeTab?.text,
    activeTab?.savedText,
    activeTab?.readOnly,
    activeTab?.loading,
    saveTab,
    clearPendingAutoSave,
    flushPendingAutoSave,
  ]);

  const performCloseTab = (filePath: string) => {
    setTabs((prev) => prev.filter((tab) => tab.path !== filePath));
    if (activePathRef.current === filePath) {
      const remaining = tabsRef.current.filter((tab) => tab.path !== filePath);
      setActivePath(remaining.length ? remaining[remaining.length - 1].path : null);
    }
  };

  const closeTab = (filePath: string) => {
    const tab = tabsRef.current.find((item) => item.path === filePath);
    if (!tab) return;
    if (tab.text === tab.savedText) {
      performCloseTab(filePath);
      return;
    }
    if (pendingClose) return;
    closeFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPendingClose({ kind: "tab", path: filePath, name: tab.name });
  };

  const revealInExplorer = (folderPath: string) => {
    setExplorerOpen(true);
    setFilter("");
    setCollapsed((prev) => {
      const next = new Set(prev);
      const parts = folderPath.split("/");
      let prefix = "";
      for (let index = 0; index < parts.length - 1; index++) {
        prefix = prefix ? `${prefix}/${parts[index]}` : parts[index];
        next.delete(prefix);
      }
      next.delete(folderPath);
      return next;
    });
    requestAnimationFrame(() => {
      try {
        const row = document.querySelector<HTMLElement>(
          `.ide-tree-row[data-path="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(folderPath) : folderPath}"]`,
        );
        row?.scrollIntoView({ block: "nearest" });
        row?.focus();
      } catch {
        // ignore lookup errors
      }
    });
  };

  const applySidebarWidth = useCallback((width: number) => {
    setSidebarWidth(clampSidebarWidth(width));
  }, []);

  const onResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeDragRef.current = {
      startX: event.clientX,
      startWidth: renderedSidebarWidth,
      rtl: document.documentElement.dir === "rtl",
    };
    setResizing(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // pointer capture unsupported
    }
  };

  const onResizePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current;
    if (!drag) return;
    const delta = (event.clientX - drag.startX) * (drag.rtl ? -1 : 1);
    applySidebarWidth(drag.startWidth + delta);
  };

  const onResizePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeDragRef.current) return;
    resizeDragRef.current = null;
    setResizing(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  };

  const onResizeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" && isComposingEvent(event)) return;
    const rtl = document.documentElement.dir === "rtl";
    let next: number | null = null;
    if (event.key === "ArrowRight") next = renderedSidebarWidth + (rtl ? -16 : 16);
    else if (event.key === "ArrowLeft") next = renderedSidebarWidth + (rtl ? 16 : -16);
    else if (event.key === "Home") next = SIDEBAR_MIN;
    else if (event.key === "End") next = SIDEBAR_MAX;
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setExplorerOpen((value) => !value);
      return;
    }
    if (next !== null) {
      event.preventDefault();
      applySidebarWidth(next);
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

  const toggleDir = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleTreeKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, entry: IdeTreeEntry) => {
    const treeEl = event.currentTarget.closest(".ide-tree");
    if (!treeEl) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const rows = Array.from(treeEl.querySelectorAll<HTMLButtonElement>(".ide-tree-row"));
      const index = rows.indexOf(event.currentTarget);
      const nextIndex = Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)));
      rows[nextIndex]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const rows = Array.from(treeEl.querySelectorAll<HTMLButtonElement>(".ide-tree-row"));
      rows[event.key === "Home" ? 0 : rows.length - 1]?.focus();
    } else if (event.key === "ArrowRight" && entry.type === "dir") {
      event.preventDefault();
      setCollapsed((prev) => {
        if (!prev.has(entry.path)) return prev;
        const next = new Set(prev);
        next.delete(entry.path);
        return next;
      });
    } else if (event.key === "ArrowLeft" && entry.type === "dir") {
      event.preventDefault();
      setCollapsed((prev) => {
        if (prev.has(entry.path)) return prev;
        const next = new Set(prev);
        next.add(entry.path);
        return next;
      });
    }
  };

  const jumpToLine = useCallback((line: number) => {
    const textarea = textareaRef.current;
    const tab = tabsRef.current.find((item) => item.path === activePathRef.current) || null;
    if (!textarea || !tab) return;
    let offset = 0;
    for (let index = 0; index < line - 1; index++) {
      const next = tab.text.indexOf("\n", offset);
      if (next < 0) break;
      offset = next + 1;
    }
    const lineEnd = tab.text.indexOf("\n", offset);
    const length = lineEnd < 0 ? tab.text.length - offset : lineEnd - offset;
    textarea.focus();
    textarea.setSelectionRange(offset, offset + Math.max(0, length));
    selectionRef.current = { start: offset, end: offset };
    setCursorLine(line);
    setCursorColumn(1);
  }, []);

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
      pendingEditRef.current = { path: activeTab.path || activeTab.name, text: nextValue };
      updateActiveTab((tab) => ({ ...tab, text: nextValue }));
      const nextOffset = start + spaces.length;
      selectionRef.current = { start: nextOffset, end: nextOffset };
      const position = positionAtOffset(nextValue, nextOffset);
      setCursorLine(position.line);
      setCursorColumn(position.column);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) el.setSelectionRange(nextOffset, nextOffset);
      });
    }
  };

  const handleQuickDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" && isComposingEvent(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeQuickOpen();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setQuickIndex((index) => Math.min(Math.max(0, quickResults.length - 1), index + 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setQuickIndex((index) => Math.max(0, index - 1));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const entry = quickResults[activeQuickIndex];
      if (entry) {
        void openFile(entry.path);
        closeQuickOpen();
      }
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      quickInputRef.current?.focus();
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
      setRightView("comments");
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
      setProposalError(
        /changed on disk|already exists|removed since|no longer applies|stale/i.test(message)
          ? t("ide.proposalConflict")
          : message,
      );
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

  const saveDirtyTabs = async (): Promise<boolean> => {
    const dirtyPathsToSave = tabsRef.current
      .filter((tab) => tab.text !== tab.savedText && !tab.readOnly && !tab.loading)
      .map((tab) => tab.path);
    for (const path of dirtyPathsToSave) {
      let ok = await saveTabRef.current(path);
      if (!ok) return false;
      const current = tabsRef.current.find((tab) => tab.path === path);
      if (current && current.text !== current.savedText) {
        ok = await saveTabRef.current(path);
        if (!ok) return false;
      }
    }
    return true;
  };

  const performWindowClose = () => {
    allowUnloadRef.current = true;
    try {
      const result = window.piDesktop?.window?.close?.();
      if (result && typeof (result as Promise<unknown>).catch === "function") {
        void (result as Promise<unknown>).catch(() => {});
      }
    } catch {
      // window already gone
    }
  };

  const performCloseIde = () => {
    if (detached) {
      performWindowClose();
      return;
    }
    if (onClose) onClose();
  };

  const requestIdeClose = () => {
    const dirtyTabs = tabsRef.current.filter((tab) => tab.text !== tab.savedText);
    if (!dirtyTabs.length) {
      if (detached) performWindowClose();
      else if (onClose) onClose();
      return;
    }
    if (pendingClose) return;
    closeFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPendingClose({ kind: detached ? "window" : "ide", count: dirtyTabs.length });
  };

  const handleClose = () => {
    if (!detached && !onClose) return;
    requestIdeClose();
  };

  const cancelPendingClose = () => {
    closeFocusRef.current = null;
    setPendingClose(null);
  };

  const confirmPendingClose = async () => {
    const pending = pendingClose;
    if (!pending || closingRef.current) return;
    closingRef.current = true;
    try {
      if (pending.kind === "tab") {
        if (uiPrefs.autoSave) {
          clearPendingAutoSave(pending.path);
          let saved = await saveTabRef.current(pending.path);
          if (saved) {
            const current = tabsRef.current.find((tab) => tab.path === pending.path);
            if (current && current.text !== current.savedText) {
              saved = await saveTabRef.current(pending.path);
            }
          }
          if (!saved) {
            setPendingClose(null);
            return;
          }
        } else {
          clearPendingAutoSave(pending.path);
        }
        performCloseTab(pending.path);
        setPendingClose(null);
        return;
      }
      if (uiPrefs.autoSave) {
        clearPendingAutoSave();
        const saved = await saveDirtyTabs();
        if (!saved) {
          setPendingClose(null);
          return;
        }
      } else {
        clearPendingAutoSave();
      }
      setPendingClose(null);
      if (pending.kind === "window") performWindowClose();
      else performCloseIde();
    } finally {
      closingRef.current = false;
    }
  };

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (allowUnloadRef.current) return;
      const dirtyTabs = tabsRef.current.filter((tab) => tab.text !== tab.savedText);
      if (!dirtyTabs.length) return;
      flushPendingAutoSave();
      event.preventDefault();
      event.returnValue = "Unsaved changes";
      setPendingClose((prev) => (prev?.kind === "window" ? prev : { kind: "window", count: dirtyTabs.length }));
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [flushPendingAutoSave]);

  const commentsPanel = (
    <section className="ide-panel-section ide-comments-section" aria-label={t("ide.comments")}>
      <div className="ide-panel-title">
        <IconMessage size={14} /> {t("ide.comments")}
        {activePath ? <span className="ide-panel-count">{activeComments.length}</span> : null}
      </div>
      {!activePath ? (
        <div className="ide-empty ide-empty-centered">
          <IconMessage size={20} />
          <span>{t("ide.openFile")}</span>
        </div>
      ) : (
        <>
          <div className="ide-comment-form">
            <div className="ide-comment-form-head">
              <span className="ide-comment-line-tag">{t("ide.commentLine", { line: cursorLine })}</span>
              <span className="ide-comment-form-file" dir="ltr" title={activeTab?.path}>
                {activeTab?.name}
              </span>
            </div>
            <textarea
              className="ide-comment-input"
              value={commentDraft}
              placeholder={t("ide.commentPlaceholder")}
              aria-label={t("ide.commentPlaceholder")}
              onChange={(event) => setCommentDraft(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !isComposingEvent(event)) {
                  event.preventDefault();
                  void addComment();
                }
              }}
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
              <div className="ide-empty ide-empty-centered ide-comment-empty">
                <IconMessage size={20} />
                <span>{t("ide.commentEmpty")}</span>
              </div>
            ) : (
              activeComments.map((comment) => (
                <article
                  key={comment.id}
                  className={`ide-comment is-${comment.author} ${comment.resolved ? "is-resolved" : ""}`}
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
                        aria-label={t("ide.commentEdit")}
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
                          <IconPencil size={12} /> {t("ide.commentEdit")}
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
                          <IconTrash size={12} /> {t("ide.commentDelete")}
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

  const proposalsPanel = (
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
          <div className="ide-empty ide-empty-centered ide-proposal-empty">
            <IconFileDiff size={22} />
            <span>{t("ide.proposalsEmpty")}</span>
          </div>
        ) : (
          activeProposals.map((proposal) => {
            const rows = buildDiffRows(proposal.oldText, proposal.newText);
            const shown = rows.slice(0, 320);
            const kind = fileKindOf(proposal.filePath);
            return (
              <article
                key={proposal.id}
                className="ide-proposal"
                data-proposal-id={proposal.id}
                data-proposal-file={proposal.filePath}
              >
                <div className="ide-proposal-head">
                  <span className={`ide-proposal-file-icon is-kind-${kind}`} aria-hidden="true">
                    <FileGlyph kind={kind} size={15} />
                  </span>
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
                        <span className="ide-diff-lineno is-old" aria-hidden="true">
                          {row.oldLine ?? ""}
                        </span>
                        <span className="ide-diff-lineno is-new" aria-hidden="true">
                          {row.newLine ?? ""}
                        </span>
                        <span className="ide-diff-sign" aria-hidden="true">
                          {row.type === "add" ? "+" : row.type === "del" ? "-" : " "}
                        </span>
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
  );

  const workspaceName = basenameOf(workspaceRoot) || t("ide.noWorkspace");
  const activeKind = activeTab ? fileKindOf(activeTab.name) : "text";
  const activeLanguage = activeTab
    ? languageLabelFor(activeTab.path || activeTab.name, t("ide.plainText"))
    : t("ide.plainText");
  const gutterDigits = Math.max(2, String(lineCount).length);
  const quickListId = "ide-quickopen-list";
  const quickOptionId = (index: number) => `ide-quickopen-option-${index}`;
  const pendingTabName =
    pendingClose?.kind === "tab"
      ? tabs.find((tab) => tab.path === pendingClose.path)?.name || pendingClose.name
      : "";
  const pendingDirtyCount = pendingClose?.kind === "tab" ? 1 : pendingClose ? pendingClose.count : 0;
  const pendingMessage = !pendingClose
    ? ""
    : pendingClose.kind === "tab"
      ? uiPrefs.autoSave
        ? `“${pendingTabName}” has unsaved changes. Save it before closing this tab?`
        : `“${pendingTabName}” has unsaved changes. Closing this tab will discard them.`
      : uiPrefs.autoSave
        ? `${pendingDirtyCount} file${pendingDirtyCount === 1 ? "" : "s"} ${pendingDirtyCount === 1 ? "has" : "have"} unsaved changes. Save all before closing?`
        : `${pendingDirtyCount} file${pendingDirtyCount === 1 ? "" : "s"} ${pendingDirtyCount === 1 ? "has" : "have"} unsaved changes. Closing will discard them.`;
  const pendingConfirmLabel = !pendingClose
    ? ""
    : uiPrefs.autoSave
      ? `${t("common.save")}${pendingClose.kind === "tab" ? "" : " all"} & ${t("common.close")}`
      : "Discard & close";

  return (
    <div className={`ide-workbench ${detached ? "is-detached" : ""}`} data-ide-workspace={workspaceRoot}>
      <header className={`ide-header ${detached ? "ide-drag-region is-detached" : ""}`}>
        <div className="ide-header-title">
          <span className="ide-header-mark" aria-hidden="true">
            <LogoMark size={22} />
          </span>
          <span className="ide-title">{t("ide.title")}</span>
          <span className="ide-header-divider" aria-hidden="true" />
          <span className="ide-workspace-label" title={workspaceRoot}>
            <IconFolder size={12} aria-hidden="true" />
            <span dir="ltr">{workspaceRoot || t("ide.noWorkspace")}</span>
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
              <IconWindowMaximize size={14} /> <span className="ide-btn-label">{t("ide.detachedOpen")}</span>
            </button>
          ) : null}
          {detached ? (
            <>
              <button
                type="button"
                className="ide-icon-btn ide-window-btn ide-minimize-btn"
                data-window-control="minimize"
                onClick={() => void window.piDesktop?.window?.minimize?.()}
                aria-label={t("titlebar.minimize")}
                title={t("titlebar.minimize")}
              >
                <IconMinus size={15} />
              </button>
              <button
                type="button"
                className="ide-icon-btn ide-window-btn ide-maximize-btn"
                data-window-control="maximize"
                onClick={() => void window.piDesktop?.window?.maximize?.()}
                aria-label={t("titlebar.maximize")}
                title={t("titlebar.maximize")}
              >
                <IconArrowsMaximize size={13} />
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="ide-btn ide-btn-ghost ide-close-btn"
            onClick={handleClose}
            aria-label={t("ide.close")}
          >
            <IconX size={15} />
            <span className="ide-close-label">{t("ide.close")}</span>
          </button>
        </div>
      </header>

      <div className="ide-body">
        <nav className="ide-activity-rail" aria-label={t("ide.activityRail")}>
          <div className="ide-rail-group">
            <button
              type="button"
              className={`ide-rail-btn ${explorerOpen ? "is-active" : ""}`}
              onClick={() => setExplorerOpen((value) => !value)}
              aria-pressed={explorerOpen}
              aria-label={explorerOpen ? t("ide.collapseExplorer") : t("ide.expandExplorer")}
              title={`${t("ide.files")} · ${explorerOpen ? t("ide.collapseExplorer") : t("ide.expandExplorer")}`}
              data-rail="explorer"
            >
              <IconFiles size={19} stroke={1.7} />
              <span className="ide-rail-indicator" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ide-rail-btn ide-rail-search"
              onClick={() => openQuickOpen()}
              aria-label={t("ide.quickOpen")}
              title={`${t("ide.quickOpen")} (${IS_MAC ? "⌘" : "Ctrl"}+P)`}
              data-rail="search"
            >
              <IconSearch size={18} stroke={1.7} />
            </button>
            <button
              type="button"
              className={`ide-rail-btn ${rightView === "proposals" ? "is-active" : ""}`}
              onClick={() => setRightView("proposals")}
              aria-pressed={rightView === "proposals"}
              aria-label={t("ide.proposals")}
              title={t("ide.proposals")}
              data-rail="proposals"
            >
              <IconFileDiff size={18} stroke={1.7} />
              {activeProposals.length > 0 ? <span className="ide-rail-badge">{activeProposals.length}</span> : null}
              <span className="ide-rail-indicator" aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`ide-rail-btn ${rightView === "comments" ? "is-active" : ""}`}
              onClick={() => setRightView("comments")}
              aria-pressed={rightView === "comments"}
              aria-label={t("ide.comments")}
              title={t("ide.comments")}
              data-rail="comments"
            >
              <IconMessage size={18} stroke={1.7} />
              {comments.length > 0 ? <span className="ide-rail-badge">{comments.length}</span> : null}
              <span className="ide-rail-indicator" aria-hidden="true" />
            </button>
          </div>
          <div className="ide-rail-group ide-rail-bottom">
            {!detached ? (
              <button
                type="button"
                className="ide-rail-btn ide-rail-detach"
                onClick={() => void openDetachedWindow()}
                disabled={openingWindow || !workspaceRoot}
                aria-label={t("ide.detachedOpen")}
                title={t("ide.detachedOpen")}
                data-rail="detach"
              >
                <IconWindowMaximize size={17} stroke={1.7} />
              </button>
            ) : null}
          </div>
        </nav>

        <aside
          className={`ide-sidebar ${explorerOpen ? "" : "is-collapsed"}`}
          aria-label={t("ide.files")}
          data-collapsed={explorerOpen ? "false" : "true"}
          data-resizing={resizing ? "true" : "false"}
          style={{
            width: explorerOpen ? `${renderedSidebarWidth}px` : "0px",
            flexBasis: explorerOpen ? `${renderedSidebarWidth}px` : "0px",
          }}
        >
          {explorerOpen ? (
            <>
              <div className="ide-sidebar-head">
                <div className="ide-workspace-head" title={workspaceRoot}>
                  <span className="ide-workspace-name">
                    <IconFolderOpen size={14} aria-hidden="true" />
                    <span>{workspaceName}</span>
                  </span>
                  <span className="ide-workspace-path" dir="ltr">
                    {workspaceRoot}
                  </span>
                </div>
                <button
                  type="button"
                  className="ide-icon-btn"
                  onClick={() => setExplorerOpen(false)}
                  title={t("ide.collapseExplorer")}
                  aria-label={t("ide.collapseExplorer")}
                  data-explorer-collapse="true"
                >
                  <IconLayoutSidebarLeftCollapse size={15} />
                </button>
              </div>
              <div className="ide-sidebar-tools">
                <div className="ide-filter-wrap">
                  <IconSearch size={13} className="ide-filter-icon" aria-hidden="true" />
                  <input
                    ref={filterInputRef}
                    className="ide-filter"
                    value={filter}
                    onChange={(event) => setFilter(event.target.value)}
                    placeholder={t("ide.filterFiles")}
                    aria-label={t("ide.filterFiles")}
                    spellCheck={false}
                    dir="ltr"
                  />
                  {filter ? (
                    <button
                      type="button"
                      className="ide-filter-clear"
                      onClick={() => {
                        setFilter("");
                        filterInputRef.current?.focus();
                      }}
                      aria-label={t("ide.clearFilter")}
                      title={t("ide.clearFilter")}
                    >
                      <IconX size={12} />
                    </button>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="ide-icon-btn"
                  onClick={() => void refreshTree()}
                  title={t("ide.reload")}
                  aria-label={t("ide.reload")}
                >
                  <IconRefresh size={14} />
                </button>
              </div>
              <div className="ide-tree-meta">
                <span className="ide-panel-title">
                  <IconFolder size={13} /> {t("ide.files")}
                </span>
                <span className="ide-panel-count" title={t("ide.fileCount", { count: treeFiles.length })}>
                  {treeFiles.length}
                </span>
              </div>
              <div className="ide-tree" role="tree" aria-label={t("ide.files")}>
                {treeLoading ? (
                  <div className="ide-tree-loading" role="status">
                    <span className="ide-spinner" aria-hidden="true" />
                    {t("ide.loading")}
                  </div>
                ) : null}
                {treeError ? (
                  <div className="ide-inline-error" role="alert">
                    <IconAlertTriangle size={14} />
                    <span>{treeError}</span>
                    <button
                      type="button"
                      className="ide-btn ide-btn-ghost ide-tree-retry"
                      onClick={() => void refreshTree()}
                    >
                      {t("ide.reload")}
                    </button>
                  </div>
                ) : null}
                {!treeLoading && !treeError && !visibleEntries.length ? (
                  <div className="ide-empty ide-empty-centered">{t("ide.treeEmpty")}</div>
                ) : null}
                {visibleEntries.map((entry) => {
                  const isDir = entry.type === "dir";
                  const isOpen = isDir && !collapsed.has(entry.path);
                  const kind = fileKindOf(entry.name);
                  const isActive = entry.path === activePath;
                  const isDirtyFile = !isDir && dirtyPaths.has(entry.path);
                  const fileComments = !isDir ? commentCounts.get(entry.path) || 0 : 0;
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      role="treeitem"
                      aria-level={entry.depth + 1}
                      aria-selected={isActive}
                      aria-expanded={isDir ? isOpen : undefined}
                      className={`ide-tree-row ${isActive ? "is-active" : ""} ${isDir ? "is-dir" : "is-file"} ${
                        isOpen ? "is-open" : ""
                      }`}
                      onClick={() => {
                        if (isDir) toggleDir(entry.path);
                        else void openFile(entry.path);
                      }}
                      onKeyDown={(event) => handleTreeKeyDown(event, entry)}
                      title={entry.path}
                      data-path={entry.path}
                      data-type={entry.type}
                    >
                      {Array.from({ length: entry.depth }).map((_, index) => (
                        <span key={index} className="ide-tree-guide" aria-hidden="true" />
                      ))}
                      <span className="ide-tree-chevron" aria-hidden="true">
                        {isDir ? <IconChevronRight size={12} /> : null}
                      </span>
                      <span className={`ide-tree-icon is-kind-${kind}`} aria-hidden="true">
                        {isDir ? (
                          isOpen ? (
                            <IconFolderOpen size={15} stroke={1.7} />
                          ) : (
                            <IconFolder size={15} stroke={1.7} />
                          )
                        ) : (
                          <FileGlyph kind={kind} size={15} />
                        )}
                      </span>
                      <span className="ide-tree-name">{entry.name}</span>
                      {isDirtyFile ? (
                        <span className="ide-tree-dirty" title={t("ide.unsaved")} aria-label={t("ide.unsaved")} />
                      ) : null}
                      {fileComments > 0 ? (
                        <span
                          className="ide-tree-comment"
                          title={t("ide.comments")}
                          aria-label={`${t("ide.comments")} (${fileComments})`}
                        >
                          <IconMessage size={11} />
                        </span>
                      ) : null}
                      {!isDir && entry.tooLarge ? <span className="ide-badge-warn">!</span> : null}
                    </button>
                  );
                })}
                {treeTruncated ? <div className="ide-empty">{t("ide.tooLarge")}</div> : null}
              </div>
              <div
                className="ide-resize-handle"
                role="separator"
                aria-orientation="vertical"
                aria-label={t("ide.resizeExplorer")}
                aria-valuemin={SIDEBAR_MIN}
                aria-valuemax={SIDEBAR_MAX}
                aria-valuenow={Math.round(renderedSidebarWidth)}
                tabIndex={0}
                onPointerDown={onResizePointerDown}
                onPointerMove={onResizePointerMove}
                onPointerUp={onResizePointerUp}
                onPointerCancel={onResizePointerUp}
                onKeyDown={onResizeKeyDown}
                onDoubleClick={() => applySidebarWidth(SIDEBAR_DEFAULT)}
                title={t("ide.resizeExplorer")}
              />
            </>
          ) : null}
        </aside>

        <main className="ide-main">
          <div className="ide-tabs">
            {tabs.length ? (
              <div className="ide-tabs-scroll" role="tablist" aria-label={t("ide.tabsAria")}>
                {tabs.map((tab) => {
                  const isActive = tab.path === activePath;
                  const isDirty = tab.text !== tab.savedText;
                  const kind = fileKindOf(tab.name);
                  return (
                    <div
                      key={tab.path}
                      className={`ide-tab ${isActive ? "is-active" : ""} ${isDirty ? "is-dirty" : ""}`}
                      role="tab"
                      aria-selected={isActive}
                      data-tab-path={tab.path}
                    >
                      <button
                        type="button"
                        className="ide-tab-label"
                        onClick={() => setActivePath(tab.path)}
                        onAuxClick={(event) => {
                          if (event.button === 1) closeTab(tab.path);
                        }}
                        title={tab.path}
                        data-tab-path={tab.path}
                        tabIndex={isActive ? 0 : -1}
                      >
                        <span className={`ide-tab-icon is-kind-${kind}`} aria-hidden="true">
                          <FileGlyph kind={kind} size={14} />
                        </span>
                        <span className="ide-tab-name">{tab.name}</span>
                        {isDirty ? (
                          <span className="ide-tab-dirty" title={t("ide.unsaved")} aria-label={t("ide.unsaved")} />
                        ) : isActive && !tab.loading ? (
                          <span className="ide-tab-saved" title={t("ide.saved")} aria-hidden="true">
                            <IconCheck size={12} />
                          </span>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        className="ide-tab-close"
                        onClick={() => closeTab(tab.path)}
                        aria-label={t("ide.closeTab")}
                        title={t("ide.closeTab")}
                      >
                        <IconX size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <span className="ide-tabs-empty">{t("ide.noTabs")}</span>
            )}
          </div>

          {!activeTab ? (
            <div className="ide-welcome" data-ide-welcome="true">
              <div className="ide-welcome-inner">
                <div className="ide-welcome-mark">
                  <span className="ide-welcome-halo" aria-hidden="true" />
                  <span className="ide-welcome-ring" aria-hidden="true" />
                  <LogoMark size={86} />
                </div>
                <div className="ide-welcome-kicker">
                  <span className="ide-welcome-kicker-line" aria-hidden="true" />
                  Pi Nook · IDE
                  <span className="ide-welcome-kicker-line" aria-hidden="true" />
                </div>
                <h2 className="ide-welcome-title">{t("ide.welcomeTitle")}</h2>
                <p className="ide-welcome-subtitle">{t("ide.welcomeSubtitle")}</p>
                <div className="ide-welcome-workspace" title={workspaceRoot}>
                  <IconFolderOpen size={14} aria-hidden="true" />
                  <span className="ide-welcome-workspace-name">{workspaceName}</span>
                  <small dir="ltr">{workspaceRoot}</small>
                </div>
                <div className="ide-welcome-actions">
                  <button
                    type="button"
                    className="ide-welcome-action ide-welcome-action-primary"
                    onClick={() => openQuickOpen()}
                    data-welcome-action="quick-open"
                  >
                    <IconSearch size={15} />
                    <span>{t("ide.welcomeQuickOpen")}</span>
                    <kbd>{IS_MAC ? "⌘" : "Ctrl"}</kbd>
                    <kbd>P</kbd>
                  </button>
                  <button
                    type="button"
                    className="ide-welcome-action"
                    onClick={() => {
                      setExplorerOpen(true);
                      requestAnimationFrame(() => filterInputRef.current?.focus());
                    }}
                    data-welcome-action="filter"
                  >
                    <IconFilter size={15} />
                    <span>{t("ide.welcomeFilterFiles")}</span>
                  </button>
                </div>
                <div className="ide-welcome-shortcuts" aria-label={t("ide.activityRail")}>
                  <span className="ide-welcome-shortcut">
                    <kbd>{IS_MAC ? "⌘" : "Ctrl"}</kbd>
                    <kbd>S</kbd> {t("ide.save")}
                  </span>
                  <span className="ide-welcome-shortcut">
                    <kbd>{IS_MAC ? "⌘" : "Ctrl"}</kbd>
                    <kbd>P</kbd> {t("ide.quickOpen")}
                  </span>
                </div>
                <div className="ide-welcome-suggested">
                  <div className="ide-welcome-section-title">{t("ide.welcomeSuggested")}</div>
                  {suggestedFiles.length ? (
                    <div className="ide-welcome-suggestions">
                      {suggestedFiles.map((file) => {
                        const kind = fileKindOf(file.name);
                        const dir = dirnameOf(file.path);
                        return (
                          <button
                            key={file.path}
                            type="button"
                            className="ide-welcome-suggestion"
                            onClick={() => void openFile(file.path)}
                            title={file.path}
                            data-path={file.path}
                          >
                            <span className={`ide-welcome-suggestion-icon is-kind-${kind}`} aria-hidden="true">
                              <FileGlyph kind={kind} size={15} />
                            </span>
                            <span className="ide-welcome-suggestion-name">{file.name}</span>
                            <span className="ide-welcome-suggestion-path" dir="ltr">
                              {dir || "./"}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="ide-empty">{t("ide.treeEmpty")}</div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="ide-editor-pane">
              <div className="ide-editor-toolbar">
                <nav className="ide-breadcrumbs ide-editor-file" aria-label={t("ide.breadcrumbs")} dir="ltr">
                  <button
                    type="button"
                    className="ide-crumb ide-crumb-root"
                    onClick={() => {
                      setExplorerOpen(true);
                      setFilter("");
                      requestAnimationFrame(() => filterInputRef.current?.focus());
                    }}
                    title={workspaceRoot}
                  >
                    <IconFolder size={13} aria-hidden="true" />
                    <span>{workspaceName}</span>
                  </button>
                  {crumbs.map((crumb, index) => {
                    const isLast = index === crumbs.length - 1;
                    return (
                      <React.Fragment key={crumb.path}>
                        <span className="ide-crumb-sep" aria-hidden="true">
                          <IconChevronRight size={12} />
                        </span>
                        {isLast ? (
                          <span className={`ide-crumb is-file is-kind-${activeKind}`} aria-current="page">
                            <FileGlyph kind={activeKind} size={13} />
                            <span>{crumb.name}</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="ide-crumb is-dir"
                            onClick={() => revealInExplorer(crumb.path)}
                            title={crumb.path}
                          >
                            {crumb.name}
                          </button>
                        )}
                      </React.Fragment>
                    );
                  })}
                </nav>
                <div className="ide-toolbar-actions">
                  <span className={`ide-dirty-pill ${dirty ? "is-dirty" : ""}`}>
                    {activeTab.saving ? t("ide.saving") : dirty ? t("ide.unsaved") : t("ide.saved")}
                  </span>
                  <button
                    type="button"
                    className="ide-btn ide-btn-accent ide-save-btn"
                    onClick={() => void saveTab()}
                    disabled={!dirty || Boolean(activeTab.readOnly) || Boolean(activeTab.saving)}
                    title={`${t("ide.save")} (${IS_MAC ? "⌘" : "Ctrl"}+S)`}
                  >
                    <IconDeviceFloppy size={14} /> {activeTab.saving ? t("ide.saving") : t("ide.save")}
                  </button>
                  <button
                    type="button"
                    className="ide-btn ide-btn-ghost ide-reload-btn"
                    onClick={() => void reloadTab(activeTab.path)}
                    title={t("ide.reload")}
                  >
                    <IconRefresh size={14} /> <span className="ide-btn-label">{t("ide.reload")}</span>
                  </button>
                </div>
              </div>
              {saveError ? (
                <div className="ide-banner-error ide-save-error" role="alert">
                  <IconAlertTriangle size={14} /> {saveError}
                </div>
              ) : null}
              {activeTab.loading ? (
                <div className="ide-editor-empty ide-editor-loading" role="status">
                  <span className="ide-spinner" aria-hidden="true" />
                  <div>{t("ide.loading")}</div>
                </div>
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
                  style={{ "--ide-font-size": `${uiPrefs.fontSize}px` } as React.CSSProperties}
                >
                  <IdeGutter
                    ref={gutterRef}
                    scrollKey={activePath || ""}
                    lineCount={lineCount}
                    cursorLine={cursorLine}
                    commentLines={commentLines}
                    fontSize={uiPrefs.fontSize}
                    gutterDigits={gutterDigits}
                    commentsTitle={t("ide.comments")}
                    onJump={jumpToLine}
                  />
                  <div className="ide-editor-stage">
                    <div
                      ref={activeLineRef}
                      className="ide-active-line"
                      aria-hidden="true"
                      style={{ top: `${activeLineTop}px` }}
                    />
                    <pre
                      ref={highlightRef}
                      className={`ide-highlight ${highlightResult?.highlighted ? "has-tokens" : "is-plain"}`}
                      aria-hidden="true"
                      dir="ltr"
                      lang="en"
                      data-language={highlightResult?.language || "plain"}
                      data-highlighted={highlightResult?.highlighted ? "true" : "false"}
                      style={{
                        fontSize: `${uiPrefs.fontSize}px`,
                        tabSize: String(uiPrefs.tabSize) as any,
                        whiteSpace: uiPrefs.wordWrap ? "pre-wrap" : "pre",
                        overflowWrap: uiPrefs.wordWrap ? "anywhere" : "normal",
                        visibility: isPendingEdit ? "hidden" : undefined,
                      }}
                    >
                      <code
                        className="hljs"
                        dangerouslySetInnerHTML={{ __html: highlightResult?.html || "" }}
                      />
                    </pre>
                    <div ref={mirrorRef} className="ide-editor-mirror" aria-hidden="true" />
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
                        ...(isPendingEdit
                          ? { color: "var(--code-text)", WebkitTextFillColor: "var(--code-text)" }
                          : null),
                      }}
                      onChange={(event) => {
                        const value = event.target.value;
                        const offset = event.target.selectionStart;
                        selectionRef.current = { start: offset, end: event.target.selectionEnd };
                        const position = positionAtOffset(value, offset);
                        setCursorLine(position.line);
                        setCursorColumn(position.column);
                        pendingEditRef.current = { path: activeTab.path || activeTab.name, text: value };
                        updateActiveTab((tab) => ({ ...tab, text: value }));
                      }}
                      onKeyDown={handleEditorKeyDown}
                      onKeyUp={syncCursor}
                      onClick={syncCursor}
                      onSelect={syncCursor}
                      onScroll={(event) => {
                        const scrollTop = event.currentTarget.scrollTop;
                        if (gutterRef.current) gutterRef.current.scrollTop = scrollTop;
                        if (activeLineRef.current) {
                          activeLineRef.current.style.transform = `translateY(${-scrollTop}px)`;
                        }
                        syncHighlight();
                      }}
                    />
                  </div>
                </div>
              )}
              <div className="ide-inline-ai">
                <div className="ide-inline-head">
                  <div className="ide-panel-title">
                    <IconSparkles size={14} /> {t("ide.inlineAiTitle")}
                  </div>
                  {activeTab ? (
                    <span className="ide-inline-context" title={activeTab.path}>
                      <span className={`ide-inline-context-icon is-kind-${activeKind}`} aria-hidden="true">
                        <FileGlyph kind={activeKind} size={13} />
                      </span>
                      <span dir="ltr">{activeTab.name}</span>
                    </span>
                  ) : null}
                </div>
                <div className="ide-inline-chips" role="group" aria-label={t("ide.inlineChipsAria")}>
                  {INLINE_CHIPS.map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      className="ide-inline-chip"
                      onClick={() => {
                        setInlinePrompt(chip.prompt);
                        requestAnimationFrame(() => inlineInputRef.current?.focus());
                      }}
                    >
                      {t(chip.key)}
                    </button>
                  ))}
                </div>
                <div className="ide-inline-composer">
                  <textarea
                    ref={inlineInputRef}
                    className="ide-inline-input"
                    value={inlinePrompt}
                    onChange={(event) => setInlinePrompt(event.target.value)}
                    onKeyDown={(event) => {
                      if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !isComposingEvent(event)) {
                        event.preventDefault();
                        if (!inlineSending && inlinePrompt.trim()) void sendInlineAi("ask");
                      }
                    }}
                    placeholder={t("ide.inlineAiPlaceholder")}
                    rows={2}
                    aria-label={t("ide.inlineAiTitle")}
                    dir="auto"
                  />
                  <div className="ide-inline-actions">
                    <span className="ide-inline-hint">
                      <kbd>{IS_MAC ? "⌘" : "Ctrl"}</kbd>
                      <kbd>↵</kbd> {t("ide.inlineHint")}
                    </span>
                    <button
                      type="button"
                      className="ide-btn ide-inline-ask"
                      onClick={() => void sendInlineAi("ask")}
                      disabled={inlineSending || !inlinePrompt.trim() || !activeTab}
                    >
                      {inlineSending ? <span className="ide-spinner ide-spinner-sm" aria-hidden="true" /> : <IconSend size={13} />}{" "}
                      {t("ide.inlineAiSend")}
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

        <aside className="ide-side" aria-label={t("ide.sidePanelAria")}>
          <div className="ide-side-tabs" role="tablist" aria-label={t("ide.sidePanelAria")}>
            <button
              type="button"
              role="tab"
              aria-selected={rightView === "proposals"}
              className={`ide-side-tab ${rightView === "proposals" ? "is-active" : ""}`}
              onClick={() => setRightView("proposals")}
              data-side-tab="proposals"
            >
              <IconFileDiff size={14} aria-hidden="true" />
              <span>{t("ide.proposalsTab")}</span>
              <span className="ide-panel-count">{activeProposals.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightView === "comments"}
              className={`ide-side-tab ${rightView === "comments" ? "is-active" : ""}`}
              onClick={() => setRightView("comments")}
              data-side-tab="comments"
            >
              <IconMessage size={14} aria-hidden="true" />
              <span>{t("ide.comments")}</span>
              <span className="ide-panel-count">{activeComments.length}</span>
            </button>
          </div>
          <div className="ide-side-panes">
            <div
              className="ide-side-pane"
              role="tabpanel"
              hidden={rightView !== "proposals"}
              data-side-pane="proposals"
            >
              {proposalsPanel}
            </div>
            <div
              className="ide-side-pane"
              role="tabpanel"
              hidden={rightView !== "comments"}
              data-side-pane="comments"
            >
              {commentsPanel}
            </div>
          </div>
        </aside>
      </div>

      <footer className="ide-status-bar" aria-label={t("ide.statusBar")}>
        <div className="ide-status-group">
          {activeTab ? (
            <>
              <span className="ide-status-item ide-status-position" dir="ltr">
                {t("ide.statusPosition", { line: cursorLine, col: cursorColumn })}
              </span>
              <span className="ide-status-sep" aria-hidden="true" />
              <span
                className="ide-status-item ide-status-lang"
                data-language={highlightResult?.language || "plain"}
              >
                <span className={`ide-status-lang-dot is-kind-${activeKind}`} aria-hidden="true" />
                {activeLanguage}
              </span>
              <span className="ide-status-item ide-status-encoding" dir="ltr">
                UTF-8
              </span>
              <span className="ide-status-item ide-status-indent">
                {t("ide.statusIndent", { count: uiPrefs.tabSize })}
              </span>
              <span className="ide-status-item ide-status-wrap">
                {uiPrefs.wordWrap ? t("ide.statusWrapOn") : t("ide.statusWrapOff")}
              </span>
            </>
          ) : (
            <span className="ide-status-item ide-status-idle">{t("ide.noFileOpen")}</span>
          )}
        </div>
        <div className="ide-status-group ide-status-right">
          {uiPrefs.autoSave ? (
            <span className="ide-status-item ide-status-autosave">
              <IconCircleCheck size={12} aria-hidden="true" /> {t("ide.autoSaveOn")}
            </span>
          ) : null}
          {activeTab ? (
            <span
              key={savePulse}
              className={`ide-status-item ide-status-save ${dirty ? "is-dirty" : "is-saved"} ${
                activeTab.saving ? "is-saving" : ""
              } ${saveError ? "is-error" : ""} ${savePulse > 0 && !dirty ? "is-pulse" : ""}`}
              data-save-state={saveError ? "conflict" : dirty ? "unsaved" : "saved"}
              title={saveError || undefined}
            >
              {saveError ? (
                <IconAlertTriangle size={12} aria-hidden="true" />
              ) : dirty ? (
                <IconCircleDot size={12} aria-hidden="true" />
              ) : (
                <IconCheck size={12} aria-hidden="true" />
              )}
              {activeTab.saving
                ? t("ide.saving")
                : saveError
                  ? saveError === t("ide.conflict")
                    ? t("ide.statusConflict")
                    : t("ide.saveFailed")
                  : dirty
                    ? t("ide.unsaved")
                    : t("ide.saved")}
            </span>
          ) : null}
          <span
            className="ide-status-item ide-status-count"
            dir="ltr"
            title={t("ide.fileCount", { count: treeFiles.length })}
          >
            {treeFiles.length} {t("ide.files").toLowerCase()}
          </span>
        </div>
      </footer>

      {quickOpenOpen ? (
        <div
          className="ide-quickopen-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeQuickOpen();
          }}
        >
          <div
            className="ide-quickopen"
            role="dialog"
            aria-modal="true"
            aria-label={t("ide.quickOpen")}
            onKeyDown={handleQuickDialogKeyDown}
          >
            <div className="ide-quickopen-head">
              <IconSearch size={16} className="ide-quickopen-icon" aria-hidden="true" />
              <input
                ref={quickInputRef}
                className="ide-quickopen-input"
                value={quickQuery}
                onChange={(event) => {
                  setQuickQuery(event.target.value);
                  setQuickIndex(0);
                }}
                placeholder={t("ide.quickOpenPlaceholder")}
                role="combobox"
                aria-expanded="true"
                aria-controls={quickListId}
                aria-activedescendant={quickResults.length ? quickOptionId(activeQuickIndex) : undefined}
                aria-autocomplete="list"
                aria-label={t("ide.quickOpenPlaceholder")}
                spellCheck={false}
                dir="ltr"
                autoComplete="off"
                autoFocus
              />
              <kbd className="ide-quickopen-esc">Esc</kbd>
            </div>
            <div className="ide-quickopen-list" id={quickListId} role="listbox" aria-label={t("ide.quickOpen")}>
              {quickResults.length ? (
                quickResults.map((entry, index) => {
                  const active = index === activeQuickIndex;
                  const kind = fileKindOf(entry.name);
                  const dir = dirnameOf(entry.path);
                  return (
                    <div
                      key={entry.path}
                      id={quickOptionId(index)}
                      role="option"
                      aria-selected={active}
                      className={`ide-quickopen-item ${active ? "is-active" : ""}`}
                      data-path={entry.path}
                      onMouseEnter={() => setQuickIndex(index)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        void openFile(entry.path);
                        closeQuickOpen();
                      }}
                    >
                      <span className={`ide-quickopen-file-icon is-kind-${kind}`} aria-hidden="true">
                        <FileGlyph kind={kind} size={14} />
                      </span>
                      <span className="ide-quickopen-name">{renderHighlighted(entry.name, quickQuery)}</span>
                      <span className="ide-quickopen-dir" dir="ltr">
                        {dir || "./"}
                      </span>
                    </div>
                  );
                })
              ) : (
                <div className="ide-quickopen-empty" role="status">
                  <IconSearch size={18} aria-hidden="true" />
                  <span>{t("ide.quickOpenEmpty")}</span>
                </div>
              )}
            </div>
            <div className="ide-quickopen-foot">
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> {t("ide.quickOpenNavigate")}
              </span>
              <span>
                <kbd>
                  <IconCornerDownLeft size={10} aria-hidden="true" />
                </kbd>{" "}
                {t("ide.quickOpenOpen")}
              </span>
              <span>
                <kbd>Esc</kbd> {t("ide.quickOpenClose")}
              </span>
            </div>
          </div>
        </div>
      ) : null}
      {pendingClose ? (
        <ConfirmDialog
          title={t("ide.unsaved")}
          message={pendingMessage}
          confirmLabel={pendingConfirmLabel}
          cancelLabel={t("common.cancel")}
          danger={!uiPrefs.autoSave}
          returnFocusTo={closeFocusRef.current}
          onConfirm={() => void confirmPendingClose()}
          onCancel={cancelPendingClose}
        />
      ) : null}
    </div>
  );
}

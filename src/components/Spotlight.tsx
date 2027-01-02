import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconArchive,
  IconArrowRight,
  IconBolt,
  IconBook2,
  IconBrain,
  IconCheck,
  IconClipboardList,
  IconClock,
  IconCommand,
  IconCpu,
  IconDownload,
  IconFileText,
  IconFolderOpen,
  IconGitBranch,
  IconHelp,
  IconHistory,
  IconInbox,
  IconInfoCircle,
  IconKeyboard,
  IconLayoutDashboard,
  IconLayoutSidebarLeftCollapse,
  IconMap,
  IconMessages,
  IconPalette,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconRotateClockwise,
  IconSearch,
  IconServer,
  IconSettings,
  IconSitemap,
  IconSparkles,
  IconStethoscope,
  IconTarget,
  IconTerminal2,
  IconUserCircle,
  IconWorld,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { isComposingEvent } from "../lib/keyboard";
import {
  buildSpotlightResults,
  commandContextFromState,
  hasPrimarySpotlightResults,
  loadSpotlightRecents,
  parseSpotlightQuery,
  recordSpotlightRecent,
  type HighlightRange,
  type SpotlightProviders,
  type SpotlightResult,
  type SpotlightSection,
} from "../lib/spotlight";
import { loadRecentCommands, recordRecentCommand, type CommandContext } from "../lib/commands";
import type { MemorySearchResult, SessionInfo } from "../types";

const COMMAND_ICON_IDS: Record<string, React.ReactNode> = {
  new: <IconPlus size={15} />,
  recall: <IconHistory size={15} />,
  "chat-history": <IconMessages size={15} />,
  workbench: <IconLayoutDashboard size={15} />,
  "workbench-files": <IconFileText size={15} />,
  "workbench-changes": <IconGitBranch size={15} />,
  "workbench-diagnostics": <IconStethoscope size={15} />,
  "workbench-memory": <IconBrain size={15} />,
  "workbench-history": <IconHistory size={15} />,
  browser: <IconWorld size={15} />,
  workspace: <IconFolderOpen size={15} />,
  sidebar: <IconLayoutSidebarLeftCollapse size={15} />,
  plan: <IconMap size={15} />,
  "plan-view": <IconMap size={15} />,
  todo: <IconClipboardList size={15} />,
  memory: <IconBrain size={15} />,
  context: <IconInfoCircle size={15} />,
  git: <IconGitBranch size={15} />,
  rewind: <IconHistory size={15} />,
  stage: <IconGitBranch size={15} />,
  chronicle: <IconHistory size={15} />,
  flight: <IconHistory size={15} />,
  mcp: <IconServer size={15} />,
  diagnostics: <IconStethoscope size={15} />,
  skills: <IconBook2 size={15} />,
  terminal: <IconTerminal2 size={15} />,
  swarm: <IconSitemap size={15} />,
  "swarm-office": <IconSitemap size={15} />,
  "swarm-mode": <IconSitemap size={15} />,
  model: <IconCpu size={15} />,
  providers: <IconServer size={15} />,
  profiles: <IconUserCircle size={15} />,
  doctor: <IconStethoscope size={15} />,
  thinking: <IconBolt size={15} />,
  rename: <IconPencil size={15} />,
  clone: <IconGitBranch size={15} />,
  fork: <IconGitBranch size={15} />,
  compact: <IconRotateClockwise size={15} />,
  export: <IconDownload size={15} />,
  stats: <IconRefresh size={15} />,
  "import-sessions": <IconDownload size={15} />,
  reload: <IconRefresh size={15} />,
  shortcuts: <IconKeyboard size={15} />,
  "theme-studio": <IconPalette size={15} />,
  settings: <IconSettings size={15} />,
  about: <IconSparkles size={15} />,
  "quick-capture": <IconInbox size={15} />,
  inbox: <IconInbox size={15} />,
  focus: <IconTarget size={15} />,
  help: <IconHelp size={15} />,
  "whats-new": <IconSparkles size={15} />,
  "replay-onboarding": <IconSparkles size={15} />,
};

function iconForResult(result: SpotlightResult): React.ReactNode {
  if (result.action.type === "command") {
    return COMMAND_ICON_IDS[result.action.commandId] || <IconCommand size={15} />;
  }
  switch (result.action.type) {
    case "quick-capture":
      return <IconPlus size={15} />;
    case "open-inbox":
      return <IconInbox size={15} />;
    case "open-settings":
      return <IconSettings size={15} />;
    case "open-theme-studio":
      return <IconPalette size={15} />;
    case "open-focus":
      return <IconTarget size={15} />;
    case "start-focus":
      return <IconClock size={15} />;
    case "open-remote":
      return <IconWorld size={15} />;
    case "open-ide":
      return <IconFileText size={15} />;
    case "open-git":
      return <IconGitBranch size={15} />;
    case "toggle-plan":
      return <IconMap size={15} />;
    case "open-command-deck":
      return <IconCommand size={15} />;
    case "open-help":
      return <IconHelp size={15} />;
    case "open-whats-new":
      return <IconSparkles size={15} />;
    case "replay-onboarding":
      return <IconSparkles size={15} />;
    case "new-chat":
      return <IconPlus size={15} />;
    case "open-session":
      return <IconHistory size={15} />;
    case "open-file":
      return <IconFileText size={15} />;
    case "open-memory-fact":
      return <IconBrain size={15} />;
    case "search-recall":
      return <IconSearch size={15} />;
    case "insert-composer":
      return <IconInbox size={15} />;
    default:
      break;
  }
  if (result.dataKind === "inbox") return <IconInbox size={15} />;
  if (result.dataKind === "setting") return <IconSettings size={15} />;
  if (result.dataKind === "file") return <IconFileText size={15} />;
  if (result.dataKind === "chat") return <IconHistory size={15} />;
  if (result.dataKind === "fact") return <IconBrain size={15} />;
  if (result.dataKind === "query") return <IconSearch size={15} />;
  return <IconSparkles size={15} />;
}

function renderHighlighted(text: string, ranges: HighlightRange[] | undefined): React.ReactNode {
  const value = String(text ?? "");
  const safe = (ranges || []).filter((range) => range.start >= 0 && range.end <= value.length && range.end > range.start);
  if (!safe.length) return value;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  safe.forEach((range, index) => {
    if (range.start > cursor) parts.push(value.slice(cursor, range.start));
    parts.push(
      <mark key={`${range.start}-${index}`} className="spotlight-mark">
        {value.slice(range.start, range.end)}
      </mark>,
    );
    cursor = range.end;
  });
  if (cursor < value.length) parts.push(value.slice(cursor));
  return parts;
}

function runCommandId(id: string): void {
  const app = useApp.getState();
  const handlers: Record<string, () => void> = {
    new: () => void app.newChat(app.cwd),
    recall: () => app.setModal({ kind: "recall" }),
    "chat-history": () => app.setModal({ kind: "chatHistory" }),
    workbench: () => app.openWorkbench("overview", {}),
    "workbench-files": () => app.openWorkbench("files", {}),
    "workbench-changes": () => app.openWorkbench("changes", {}),
    "workbench-diagnostics": () => app.openWorkbench("diagnostics", {}),
    "workbench-memory": () => app.openWorkbench("memory", {}),
    "workbench-history": () => app.openWorkbench("history", {}),
    browser: () => void app.toggleBrowser(),
    workspace: () => void app.chooseWorkspace(),
    sidebar: () => app.setSidebarOpen(!app.sidebarOpen),
    plan: () => void app.togglePlanMode(),
    "plan-view": () => app.setModal({ kind: "plan" }),
    todo: () => app.setModal({ kind: "todo" }),
    memory: () => app.setModal({ kind: "memory" }),
    context: () => app.setModal({ kind: "context" }),
    git: () => app.setModal({ kind: "git" }),
    rewind: () => app.setModal({ kind: "rewind" }),
    stage: () => app.setModal({ kind: "stage" }),
    chronicle: () => app.setModal({ kind: "chronicle" }),
    flight: () => app.setModal({ kind: "flight" }),
    mcp: () => app.setModal({ kind: "mcp" }),
    diagnostics: () => app.setModal({ kind: "diagnostics" }),
    skills: () => app.setModal({ kind: "skills" }),
    providers: () => app.setModal({ kind: "providers" }),
    profiles: () => app.setModal({ kind: "profiles" }),
    doctor: () => app.setModal({ kind: "doctor" }),
    terminal: () => app.toggleTerminal(),
    swarm: () => app.setModal({ kind: "swarm", payload: { view: "list" } }),
    "swarm-office": () => app.setModal({ kind: "swarm", payload: { view: "office" } }),
    "swarm-mode": () => void app.setSwarmMode(!app.swarmModeActive),
    model: () => app.setModal({ kind: "model" }),
    thinking: () => app.setModal({ kind: "thinking" }),
    rename: () => app.setModal({ kind: "rename" }),
    clone: () => void app.cloneSession(),
    fork: () => app.setModal({ kind: "fork" }),
    compact: () => void app.compactSession(),
    export: () => void app.exportSessionHtml(),
    stats: () => void app.refreshStats(),
    "import-sessions": () => void app.importPiSessions(),
    reload: () => void app.reloadApp(),
    shortcuts: () => app.setModal({ kind: "shortcuts" }),
    "theme-studio": () => app.setModal({ kind: "themeStudio" }),
    settings: () => app.setModal({ kind: "settings" }),
    about: () => app.setModal({ kind: "about" }),
    "quick-capture": () => app.setModal({ kind: "quickCapture" }),
    inbox: () => app.setModal({ kind: "inbox" }),
    spotlight: () => app.setModal({ kind: "spotlight" }),
    reader: () => app.setModal({ kind: "reader" }),
    help: () => app.openHelp(),
    "whats-new": () => app.openWhatsNew(),
    "replay-onboarding": () => app.reopenOnboarding({ replay: true }),
  };
  const handler = handlers[id];
  if (!handler) return;
  const closes = !id.startsWith("workbench");
  if (closes) app.setModal(null);
  window.setTimeout(() => handler(), 0);
}

function rememberResult(result: SpotlightResult): void {
  recordSpotlightRecent(result.id);
  if (result.action.type === "command") recordRecentCommand(result.action.commandId);
}

function runSpotlightResult(result: SpotlightResult): void {
  const app = useApp.getState();
  rememberResult(result);
  const action = result.action;
  switch (action.type) {
    case "command":
      runCommandId(action.commandId);
      return;
    case "new-chat":
      app.setModal(null);
      window.setTimeout(() => void app.newChat(app.cwd), 0);
      return;
    case "quick-capture":
      app.setModal({ kind: "quickCapture", payload: action.text ? { text: action.text, kind: action.kind } : {} });
      return;
    case "open-inbox":
      app.setModal({ kind: "inbox", payload: action.itemId ? { itemId: action.itemId } : {} });
      return;
    case "open-settings":
      app.setModal({
        kind: "settings",
        payload: {
          ...(action.category ? { category: action.category as any } : {}),
          ...(action.section ? { section: action.section } : {}),
        },
      });
      return;
    case "open-theme-studio":
      app.setModal({ kind: "themeStudio" });
      return;
    case "open-focus":
      app.setModal({ kind: "focus" });
      return;
    case "start-focus":
      app.setModal({ kind: "focus", payload: { start: true } });
      return;
    case "open-visual-capture":
      app.setModal({
        kind: "visualCapture",
        payload: {
          ...(action.tab ? { tab: action.tab } : {}),
          ...(action.startPicker ? { startPicker: true } : {}),
        },
      });
      return;
    case "open-remote":
      app.setModal({ kind: "settings", payload: { category: "remote" } });
      return;
    case "open-ide":
      app.setModal(null);
      window.setTimeout(() => app.openIde(), 0);
      return;
    case "open-git":
      app.setModal({ kind: "git" });
      return;
    case "toggle-plan":
      app.setModal(null);
      window.setTimeout(() => void app.togglePlanMode(), 0);
      return;
    case "open-command-deck":
      app.setModal({ kind: "command" });
      return;
    case "open-help":
      app.openHelp(action.topicId ? { topicId: action.topicId } : {});
      return;
    case "open-whats-new":
      app.openWhatsNew(action.version ? { version: action.version } : {});
      return;
    case "replay-onboarding":
      app.reopenOnboarding({ replay: true });
      return;
    case "open-session":
      app.setModal(null);
      window.setTimeout(() => {
        void app.openSession({
          path: action.sessionPath ?? null,
          cwd: action.cwd,
          id: action.sessionId ?? undefined,
          title: action.title,
          name: action.name ?? null,
        });
      }, 0);
      return;
    case "open-file":
      app.setModal(null);
      window.setTimeout(() => app.openWorkbench("files", { file: action.path }), 0);
      return;
    case "open-memory-fact":
      app.setModal(null);
      window.setTimeout(() => app.openWorkbench("memory", { factId: action.factId }), 0);
      return;
    case "search-recall":
      app.setModal({ kind: "recall", payload: { query: action.query } });
      return;
    case "insert-composer":
      app.setModal(null);
      window.setTimeout(() => app.setComposerPatch(action.text), 0);
      return;
    default:
      return;
  }
}

interface SpotlightGroup {
  key: string;
  section: SpotlightSection;
  labelKey?: string;
  customLabel?: string;
  rows: Array<{ result: SpotlightResult; index: number }>;
}

function groupLabelKey(section: SpotlightSection): string {
  return `spotlight.section.${section}`;
}

export function Spotlight() {
  const { t, meta } = useI18n();
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const cwd = useApp((s) => s.cwd);
  const sessions = useApp((s) => s.sessions);
  const inbox = useApp((s) => s.inbox);
  const browserOpen = useApp((s) => s.browserOpen);
  const terminalOpen = useApp((s) => s.terminalOpen);
  const planActive = useApp((s) => s.planState.active);
  const swarmModeActive = useApp((s) => s.swarmModeActive);

  const initialQuery = modal?.kind === "spotlight" && typeof modal.payload?.query === "string" ? modal.payload.query : "";
  const [raw, setRaw] = useState(initialQuery);
  const [selected, setSelected] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>(() => {
    const merged: string[] = [];
    const push = (id: string) => {
      if (id && !merged.includes(id)) merged.push(id);
    };
    for (const id of loadRecentCommands()) push(`command:${id}`);
    for (const id of loadSpotlightRecents()) push(id);
    return merged;
  });
  const [filesState, setFilesState] = useState<{ files: string[]; truncated: boolean } | null>(null);
  const [facts, setFacts] = useState<MemorySearchResult[] | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [loadingFacts, setLoadingFacts] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);

  const parsed = useMemo(() => parseSpotlightQuery(raw), [raw]);
  const q = parsed.query;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const seq = ++requestSeq.current;
    const mode = parsed.mode;
    const query = q;
    const needsFiles = mode === "files" || (mode === "all" && query.length > 0);
    const needsFacts = mode === "facts";
    if (!needsFiles) setLoadingFiles(false);
    if (!needsFacts) setLoadingFacts(false);
    const timer = window.setTimeout(async () => {
      if (needsFiles) {
        setLoadingFiles(true);
        try {
          const result = await window.piDesktop.files.list(cwd);
          if (seq !== requestSeq.current || useApp.getState().cwd !== cwd) return;
          setFilesState({
            files: Array.isArray(result?.files) ? result.files : [],
            truncated: Boolean(result?.truncated),
          });
        } catch {
          if (seq === requestSeq.current) setFilesState({ files: [], truncated: false });
        } finally {
          if (seq === requestSeq.current) setLoadingFiles(false);
        }
      }
      if (needsFacts) {
        setLoadingFacts(true);
        try {
          let next: MemorySearchResult[] = [];
          if (query) {
            next = await window.piDesktop.memory.facts.search(query, 30);
          } else {
            const list = await window.piDesktop.memory.facts.list({ limit: 20 });
            next = (list || []).map((fact) => ({
              id: fact.id,
              title: fact.title,
              tags: fact.tags || [],
              updatedAt: fact.updatedAt,
              snippet: "",
            }));
          }
          if (seq !== requestSeq.current) return;
          setFacts(Array.isArray(next) ? next : []);
        } catch {
          if (seq === requestSeq.current) setFacts([]);
        } finally {
          if (seq === requestSeq.current) setLoadingFacts(false);
        }
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [raw, cwd, parsed.mode, q]);

  const ctx: CommandContext = useMemo(
    () => commandContextFromState({ browserOpen, terminalOpen, planActive, swarmModeActive }),
    [browserOpen, terminalOpen, planActive, swarmModeActive],
  );

  const results = useMemo<SpotlightResult[]>(() => {
    const providers: SpotlightProviders = {
      commandContext: ctx,
      sessions: sessions.map((session: SessionInfo) => ({
        path: session.path,
        id: session.id,
        title: session.title || session.name || t("common.untitledChat"),
        name: session.name,
        cwd: session.cwd,
        preview: session.preview,
        updatedAt: session.updatedAt,
      })),
      inbox: inbox.map((item) => ({
        id: item.id,
        kind: item.kind,
        text: item.text,
        title: item.title,
        tags: item.tags,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        done: item.done,
        archived: item.archived,
      })),
      files: filesState?.files,
      facts: facts
        ? facts.map((fact) => ({
            id: fact.id,
            title: fact.title,
            tags: fact.tags || [],
            snippet: fact.snippet || "",
            updatedAt: fact.updatedAt as unknown as string,
          }))
        : undefined,
      recents: recentIds,
    };
    return buildSpotlightResults(parsed, providers);
  }, [parsed, ctx, sessions, inbox, filesState, facts, recentIds, meta.revision]);

  const groups = useMemo<SpotlightGroup[]>(() => {
    const list: SpotlightGroup[] = [];
    const indexByKey = new Map<string, number>();
    results.forEach((result, index) => {
      const key = result.groupLabel ? `label:${result.groupLabel}` : `section:${result.section}`;
      let groupIndex = indexByKey.get(key);
      if (groupIndex === undefined) {
        groupIndex = list.length;
        indexByKey.set(key, groupIndex);
        list.push({
          key,
          section: result.section,
          customLabel: result.groupLabel,
          labelKey: groupLabelKey(result.section),
          rows: [],
        });
      }
      list[groupIndex].rows.push({ result, index });
    });
    return list;
  }, [results]);

  const activeRow = results[selected];
  const hasPrimary = hasPrimarySpotlightResults(results);
  const showEmpty = !hasPrimary && !(parsed.mode === "files" && loadingFiles) && !(parsed.mode === "facts" && loadingFacts);

  useEffect(() => {
    setSelected(0);
  }, [raw]);

  useEffect(() => {
    if (selected >= results.length) setSelected(Math.max(0, results.length - 1));
  }, [results.length, selected]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(".spotlight-item.is-active");
    node?.scrollIntoView({ block: "nearest" });
  }, [selected, results.length]);

  const close = () => setModal(null);

  const toggleTaskDone = (result: SpotlightResult | undefined) => {
    if (!result || result.action.type !== "insert-composer" || result.action.itemKind !== "task") return;
    const app = useApp.getState();
    const itemId = result.action.itemId;
    void app.toggleInboxItem(itemId).then(() => {
      const state = useApp.getState();
      const updated = state.inbox.find((item) => item.id === itemId);
      if (updated) state.pushToast(updated.done ? t("spotlight.taskDone") : t("spotlight.taskReopened"), "info");
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (isComposingEvent(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelected((index) => Math.min(Math.max(0, results.length - 1), index + 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelected((index) => Math.max(0, index - 1));
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setSelected(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      setSelected(Math.max(0, results.length - 1));
      return;
    }
    if (event.key === "Tab") {
      const card = cardRef.current;
      if (!card) return;
      const nodes = Array.from(
        card.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"])'),
      ).filter((el) => el.getClientRects().length > 0 && el.tabIndex >= 0);
      if (!nodes.length) {
        event.preventDefault();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (!card.contains(active) || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!card.contains(active) || active === last) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    if (event.key === "Enter") {
      const mod = event.ctrlKey || event.metaKey;
      if (mod && activeRow) {
        event.preventDefault();
        if (activeRow.action.type === "insert-composer") {
          close();
          setModal({ kind: "inbox", payload: { itemId: activeRow.action.itemId } });
        } else {
          const text = parsed.mode === "all" ? q : "";
          setModal({ kind: "quickCapture", payload: text ? { text } : {} });
        }
        return;
      }
      if (event.shiftKey && activeRow && activeRow.action.type === "insert-composer" && activeRow.action.itemKind === "task") {
        event.preventDefault();
        toggleTaskDone(activeRow);
        return;
      }
      event.preventDefault();
      if (activeRow) runSpotlightResult(activeRow);
      return;
    }
  };

  const modeLabel = (mode: "actions" | "files" | "facts", value: string) => {
    if (parsed.mode !== mode) return value;
    const status =
      mode === "files"
        ? loadingFiles
          ? t("spotlight.loadingFiles")
          : filesState?.truncated
            ? t("spotlight.filesTruncated")
            : filesState
              ? t("spotlight.filesCount", { count: filesState.files.length })
              : ""
        : mode === "facts"
          ? loadingFacts
            ? t("spotlight.loadingFacts")
            : ""
          : "";
    return status || value;
  };

  const hintForRow = (result: SpotlightResult): string => {
    if (result.shortcut) return result.shortcut;
    if (result.action.type === "insert-composer") return t("spotlight.enterInsert");
    if (result.action.type === "open-file") return t("spotlight.openWorkbench");
    return "";
  };

  const emptyQueryText = q ? t("spotlight.emptyTitle", { query: q }) : t("spotlight.empty");

  return (
    <div className="spotlight-overlay modal-overlay" onClick={close} data-spotlight-mode={parsed.mode}>
      <div
        ref={cardRef}
        className="spotlight deck"
        role="dialog"
        aria-modal="true"
        aria-labelledby="spotlight-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="spotlight-head">
          <div className="spotlight-head-main">
            <span className="spotlight-badge" aria-hidden="true">
              <IconSparkles size={15} />
            </span>
            <div className="spotlight-heading">
              <div className="spotlight-title modal-title" id="spotlight-title">
                {t("spotlight.title")}
              </div>
              <div className="spotlight-subtitle modal-subtitle">{t("spotlight.subtitle")}</div>
            </div>
          </div>
          <button type="button" className="spotlight-close icon-btn" onClick={close} aria-label={t("spotlight.close")} title={t("spotlight.close")}>
            <IconX size={16} />
          </button>
        </div>

        <div className="spotlight-search">
          <IconSearch size={17} className="spotlight-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            className="spotlight-input deck-input"
            value={raw}
            onChange={(event) => setRaw(event.target.value)}
            placeholder={t("spotlight.placeholder")}
            spellCheck={false}
            autoComplete="off"
            role="combobox"
            aria-label={t("spotlight.inputAria")}
            dir="auto"
            aria-expanded="true"
            aria-controls="spotlight-listbox"
            aria-autocomplete="list"
            aria-activedescendant={activeRow ? `spotlight-option-${selected}` : undefined}
          />
          <kbd className="spotlight-keycap spotlight-input-hint">Esc</kbd>
        </div>

        <div className="spotlight-scopes" aria-hidden="true">
          <span className={`spotlight-scope deck-scope-chip ${parsed.mode === "actions" ? "is-active" : ""}`}>
            {modeLabel("actions", t("spotlight.scope.actions"))}
          </span>
          <span className={`spotlight-scope deck-scope-chip ${parsed.mode === "files" ? "is-active" : ""}`}>
            {modeLabel("files", t("spotlight.scope.files"))}
          </span>
          <span className={`spotlight-scope deck-scope-chip ${parsed.mode === "facts" ? "is-active" : ""}`}>
            {modeLabel("facts", t("spotlight.scope.facts"))}
          </span>
        </div>

        <div
          ref={listRef}
          className="spotlight-list deck-list palette-list modal-scroll"
          role="listbox"
          id="spotlight-listbox"
          aria-label={t("spotlight.listAria")}
        >
          {groups.map((group) => {
            const label = group.customLabel
              ? group.customLabel === "Search"
                ? t("spotlight.section.search")
                : group.customLabel
              : parsed.mode === "facts" && group.section === "files"
                ? t("spotlight.section.facts")
                : t(group.labelKey || "spotlight.section.actions");
            return (
              <div key={group.key} className="spotlight-section deck-section" data-section={group.section} role="group" aria-label={label}>
                <div className="spotlight-section-title deck-section-title">{label}</div>
                {group.rows.map(({ result, index }) => {
                  const active = index === selected;
                  const isPath = result.action.type === "open-file";
                  const isLink = result.action.type === "insert-composer" && result.action.itemKind === "link";
                  return (
                    <button
                      key={result.id}
                      type="button"
                      id={`spotlight-option-${index}`}
                      role="option"
                      aria-selected={active}
                      tabIndex={-1}
                      className={`spotlight-item palette-item deck-item ${active ? "is-active" : ""} spotlight-kind-${result.dataKind || "action"}`}
                      data-kind={result.dataKind || "action"}
                      data-index={index}
                      data-result-id={result.id}
                      onMouseMove={() => {
                        if (selected !== index) setSelected(index);
                      }}
                      onClick={() => runSpotlightResult(result)}
                    >
                      <span className={`spotlight-item-icon palette-icon deck-item-icon spotlight-icon-${result.section}`} aria-hidden="true">
                        {iconForResult(result)}
                      </span>
                      <span className="spotlight-item-main deck-item-main">
                        <span
                          className="spotlight-item-title palette-label deck-item-label"
                          dir={isPath || isLink ? "ltr" : undefined}
                        >
                          {renderHighlighted(result.title, result.highlights)}
                        </span>
                        {result.subtitle && (
                          <span className="spotlight-item-subtitle deck-item-meta" dir={isPath ? "ltr" : undefined}>
                            {result.subtitle}
                          </span>
                        )}
                      </span>
                      {result.dataKind === "inbox" && result.action.type === "insert-composer" && result.action.itemKind === "task" && (
                        <span className="spotlight-item-pill" aria-hidden="true">
                          {t("spotlight.hintTask")}
                        </span>
                      )}
                      {hintForRow(result) && (
                        <span className="spotlight-shortcut palette-hint deck-item-hint">{hintForRow(result)}</span>
                      )}
                      <IconArrowRight size={14} className="spotlight-item-go rtl-flip" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            );
          })}

          {showEmpty && (
            <div className="spotlight-empty" role="status">
              <div className="spotlight-empty-title">{emptyQueryText}</div>
              <div className="spotlight-empty-hint">{t("spotlight.emptyHint")}</div>
            </div>
          )}
          {parsed.mode === "files" && loadingFiles && !results.length && <div className="spotlight-empty">{t("spotlight.loadingFiles")}</div>}
          {parsed.mode === "facts" && loadingFacts && !results.length && <div className="spotlight-empty">{t("spotlight.loadingFacts")}</div>}
        </div>

        <div className="spotlight-footer deck-footer" aria-hidden="true">
          <span className="spotlight-footer-hint">
            <kbd className="spotlight-keycap">↑↓</kbd> {t("spotlight.hintNavigate")}
          </span>
          <span className="spotlight-footer-hint">
            <kbd className="spotlight-keycap">↵</kbd> {t("spotlight.hintOpen")}
          </span>
          <span className="spotlight-footer-hint">
            <kbd className="spotlight-keycap">Shift+↵</kbd> {t("spotlight.hintDone")}
          </span>
          <span className="spotlight-footer-hint">
            <kbd className="spotlight-keycap">Ctrl+↵</kbd> {t("spotlight.hintCapture")}
          </span>
          <span className="spotlight-footer-hint">
            <kbd className="spotlight-keycap">Esc</kbd> {t("spotlight.hintClose")}
          </span>
        </div>
      </div>
    </div>
  );
}

export { runSpotlightResult };
export default Spotlight;

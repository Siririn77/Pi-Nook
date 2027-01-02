import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconBolt,
  IconBook2,
  IconBrain,
  IconClipboardList,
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
  IconTerminal2,
  IconUserCircle,
  IconWorld,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { ModalShell } from "./ModalShell";
import { isComposingEvent } from "../lib/keyboard";
import {
  COMMAND_BY_ID,
  COMMAND_SPECS,
  commandLabel,
  filterCommandSpecs,
  loadRecentCommands,
  parseDeckQuery,
  recordRecentCommand,
  type CommandContext,
} from "../lib/commands";
import { cleanLabel, homeShorten } from "../lib/format";
import { matchesCommandQuery } from "../lib/commands";
import type { MemorySearchResult, SessionInfo } from "../types";

const ACTION_ICONS: Record<string, React.ReactNode> = {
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
  settings: <IconSettings size={15} />,
  about: <IconSparkles size={15} />,
  spotlight: <IconSearch size={15} />,
  "quick-capture": <IconInbox size={15} />,
  inbox: <IconInbox size={15} />,
  help: <IconHelp size={15} />,
  "whats-new": <IconSparkles size={15} />,
  "replay-onboarding": <IconSparkles size={15} />,
};

type DeckRow = {
  key: string;
  kind: "action" | "chat" | "file" | "fact" | "query";
  section: string;
  label: string;
  hint?: string;
  meta?: string;
  icon: React.ReactNode;
  run: () => void;
};

const SECTION_KEYS: Record<string, string> = {
  recents: "spotlight.section.recent",
  actions: "spotlight.section.actions",
  chats: "spotlight.section.sessions",
  files: "spotlight.section.files",
  facts: "spotlight.section.facts",
  query: "spotlight.section.search",
};

export function CommandDeck() {
  const { t, tp, meta } = useI18n();
  const setModal = useApp((s) => s.setModal);
  const cwd = useApp((s) => s.cwd);
  const sessions = useApp((s) => s.sessions);
  const appInfo = useApp((s) => s.appInfo);
  const planActive = useApp((s) => s.planState.active);
  const browserOpen = useApp((s) => s.browserOpen);
  const terminalOpen = useApp((s) => s.terminalOpen);
  const swarmModeActive = useApp((s) => s.swarmModeActive);
  const ctx: CommandContext = { browserOpen, terminalOpen, planActive, swarmModeActive };
  const home = appInfo?.homeDir || "";

  const [raw, setRaw] = useState("");
  const [selected, setSelected] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>(() => loadRecentCommands());
  const [filesState, setFilesState] = useState<{ files: string[]; truncated: boolean } | null>(null);
  const [facts, setFacts] = useState<MemorySearchResult[] | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [loadingFacts, setLoadingFacts] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);

  const parsed = useMemo(() => parseDeckQuery(raw), [raw]);
  const q = parsed.query;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const seq = ++requestSeq.current;
    const mode = parsed.mode;
    const query = q;
    const needsFiles = mode === "files" || (mode === "all" && query.length > 0);
    const needsFacts = mode === "facts" || (mode === "all" && query.length >= 2);
    if (!needsFiles) setLoadingFiles(false);
    if (!needsFacts) setLoadingFacts(false);
    const timer = window.setTimeout(async () => {
      if (needsFiles) {
        setLoadingFiles(true);
        try {
          const result = await window.piDesktop.files.list(cwd);
          if (seq !== requestSeq.current || useApp.getState().cwd !== cwd) return;
          setFilesState({ files: Array.isArray(result?.files) ? result.files : [], truncated: Boolean(result?.truncated) });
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
            next = await window.piDesktop.memory.facts.search(query, mode === "facts" ? 30 : 6);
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

  const remember = (id: string) => {
    setRecentIds(recordRecentCommand(id));
  };

  const runCommand = (id: string) => {
    const app = useApp.getState();
    remember(id);
    const specs: Record<string, () => void> = {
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
      spotlight: () => app.setModal({ kind: "spotlight" }),
      "quick-capture": () => app.setModal({ kind: "quickCapture" }),
      inbox: () => app.setModal({ kind: "inbox" }),
      help: () => app.openHelp(),
      "whats-new": () => app.openWhatsNew(),
      "replay-onboarding": () => app.reopenOnboarding({ replay: true }),
    };
    const handler = specs[id];
    if (!handler) return;
    const closes = !id.startsWith("workbench");
    if (closes) app.setModal(null);
    window.setTimeout(() => handler(), 0);
  };

  const rows = useMemo<DeckRow[]>(() => {
    const list: DeckRow[] = [];
    const mode = parsed.mode;
    const query = parsed.query;
    const actionSpecs = filterCommandSpecs(query, ctx);
    const addAction = (id: string, section: string) => {
      const spec = COMMAND_BY_ID[id];
      if (!spec) return;
      list.push({
        key: `${section}:action:${spec.id}`,
        kind: "action",
        section,
        label: commandLabel(spec, ctx),
        hint: spec.shortcut,
        meta: spec.group,
        icon: ACTION_ICONS[spec.id] || <IconCommand size={15} />,
        run: () => runCommand(spec.id),
      });
    };

    if (mode === "all" && !query) {
      for (const id of recentIds) if (COMMAND_BY_ID[id]) addAction(id, "recents");
      for (const spec of actionSpecs) addAction(spec.id, "actions");
    } else if (mode === "actions" || mode === "all") {
      for (const spec of actionSpecs) addAction(spec.id, "actions");
    }

    if (mode === "all") {
      const matchedChats: SessionInfo[] = (query ? sessions : sessions.slice(0, 4)).filter((session) =>
        query
          ? matchesCommandQuery(query, [session.title || "", session.name || "", session.cwd || "", session.preview || ""])
          : true,
      );
      for (const session of matchedChats.slice(0, query ? 6 : 4)) {
        const title = cleanLabel(session.title || session.name || t("common.untitledChat"));
        list.push({
          key: `chat:${session.path}`,
          kind: "chat",
          section: "chats",
          label: title,
          hint: session.cwd ? homeShorten(session.cwd, home) : undefined,
          icon: <IconHistory size={15} />,
          run: () => {
            setModal(null);
            void useApp.getState().openSession(session);
          },
        });
      }
    }

    if ((mode === "files" || (mode === "all" && query.length > 0)) && filesState) {
      const source = filesState.files;
      const filtered = query ? source.filter((path) => matchesCommandQuery(query, [path])) : source;
      const sorted = query
        ? [...filtered].sort((a, b) => {
            const aStarts = a.toLowerCase().startsWith(query.toLowerCase()) ? 0 : 1;
            const bStarts = b.toLowerCase().startsWith(query.toLowerCase()) ? 0 : 1;
            return aStarts - bStarts || a.length - b.length || a.localeCompare(b);
          })
        : filtered;
      const limit = mode === "files" ? 20 : 5;
      for (const path of sorted.slice(0, limit)) {
        list.push({
          key: `file:${path}`,
          kind: "file",
          section: "files",
          label: path,
          hint: t("spotlight.openWorkbench"),
          icon: <IconFileText size={15} />,
          run: () => {
            setModal(null);
            window.setTimeout(() => useApp.getState().openWorkbench("files", { file: path }), 0);
          },
        });
      }
    }

    if ((mode === "facts" || mode === "all") && facts && (mode === "facts" || query.length >= 2)) {
      const limit = mode === "facts" ? 30 : 5;
      for (const fact of facts.slice(0, limit)) {
        list.push({
          key: `fact:${fact.id}`,
          kind: "fact",
          section: "facts",
          label: fact.title,
          hint: fact.id,
          meta: fact.snippet ? fact.snippet.replace(/\[|\]/g, "").slice(0, 90) : fact.tags.slice(0, 3).join(", "),
          icon: <IconBrain size={15} />,
          run: () => {
            setModal(null);
            window.setTimeout(() => useApp.getState().openWorkbench("memory", { factId: fact.id }), 0);
          },
        });
      }
    }

    if (mode === "all" && query) {
      list.push({
        key: "query:recall",
        kind: "query",
        section: "query",
        label: t("commandDeck.searchAllChats", { query }),
        hint: t("commandDeck.recall"),
        meta: t("commandDeck.searchMeta"),
        icon: <IconSearch size={15} />,
        run: () => {
          setModal(null);
          window.setTimeout(() => useApp.getState().setModal({ kind: "recall", payload: { query } }), 0);
        },
      });
    }
    return list;
  }, [parsed, ctx.browserOpen, ctx.terminalOpen, ctx.planActive, ctx.swarmModeActive, recentIds, sessions, filesState, facts, home, q, meta.revision]);

  useEffect(() => {
    setSelected(0);
  }, [raw]);

  useEffect(() => {
    if (selected >= rows.length) setSelected(Math.max(0, rows.length - 1));
  }, [rows.length, selected]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(".palette-item.is-active");
    node?.scrollIntoView({ block: "nearest" });
  }, [selected, rows.length]);

  const runRow = (row: DeckRow | undefined) => {
    if (!row) return;
    row.run();
  };

  let lastSection = "";
  let sectionsRendered = 0;
  const grouped: Array<{ section: string; rows: Array<{ row: DeckRow; index: number }> }> = [];
  rows.forEach((row, index) => {
    if (row.section !== lastSection) {
      grouped.push({ section: row.section, rows: [] });
      lastSection = row.section;
      sectionsRendered += 1;
    }
    grouped[grouped.length - 1].rows.push({ row, index });
  });

  const noRows =
    rows.length === 0 &&
    !(parsed.mode === "files" && loadingFiles) &&
    !(parsed.mode === "facts" && loadingFacts);
  const filesHint =
    parsed.mode === "files"
      ? loadingFiles
        ? t("spotlight.loadingFiles")
        : filesState?.truncated
          ? t("commandDeck.filesTruncated")
          : filesState
            ? tp("commandDeck.workspaceFiles", filesState.files.length)
            : ""
      : "";
  const factsHint = parsed.mode === "facts" ? (loadingFacts ? t("spotlight.loadingFacts") : "") : "";

  return (
    <ModalShell
      title={t("app.commandDeck")}
      subtitle={t("commandDeck.subtitle")}
      size="medium"
      onClose={() => setModal(null)}
    >
      <div className="deck">
        <div className="modal-search deck-search">
          <IconCommand size={15} />
          <input
            ref={inputRef}
            className="deck-input"
            value={raw}
            onChange={(event) => setRaw(event.target.value)}
            placeholder={t("commandDeck.placeholder")}
            spellCheck={false}
            aria-label={t("commandDeck.searchAria")}
            autoComplete="off"
            role="combobox"
            aria-expanded="true"
            aria-controls="deck-listbox"
            aria-autocomplete="list"
            aria-activedescendant={rows[selected] ? `deck-option-${selected}` : undefined}
            onKeyDown={(event) => {
              if (isComposingEvent(event)) return;
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSelected((index) => Math.min(Math.max(0, rows.length - 1), index + 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setSelected((index) => Math.max(0, index - 1));
              } else if (event.key === "Home") {
                event.preventDefault();
                setSelected(0);
              } else if (event.key === "End") {
                event.preventDefault();
                setSelected(Math.max(0, rows.length - 1));
              } else if (event.key === "Enter") {
                event.preventDefault();
                runRow(rows[selected]);
              }
            }}
          />
        </div>
        <div className="deck-scope-row" aria-hidden="true">
          <span className={`deck-scope-chip ${parsed.mode === "actions" ? "is-active" : ""}`}>{t("spotlight.scope.actions")}</span>
          <span className={`deck-scope-chip ${parsed.mode === "files" ? "is-active" : ""}`}>{t("spotlight.scope.files")}</span>
          <span className={`deck-scope-chip ${parsed.mode === "facts" ? "is-active" : ""}`}>{t("spotlight.scope.facts")}</span>
          {(filesHint || factsHint) && <span className="deck-scope-status">{filesHint || factsHint}</span>}
        </div>
        <div
          className="modal-scroll palette-list deck-list"
          ref={listRef}
          role="listbox"
          id="deck-listbox"
          aria-label={t("commandDeck.resultsAria")}
        >
          {grouped.map((group) => (
            <div key={group.section} className="deck-section" data-section={group.section}>
              <div className="deck-section-title">{t(SECTION_KEYS[group.section] || group.section)}</div>
              {group.rows.map(({ row, index }) => (
                <button
                  key={row.key}
                  type="button"
                  id={`deck-option-${index}`}
                  role="option"
                  aria-selected={index === selected}
                  tabIndex={-1}
                  className={`palette-item deck-item ${index === selected ? "is-active" : ""} deck-kind-${row.kind}`}
                  data-kind={row.kind}
                  data-index={index}
                  onMouseMove={() => {
                    if (selected !== index) setSelected(index);
                  }}
                  onClick={() => runRow(row)}
                >
                  <span className="palette-icon deck-item-icon">{row.icon}</span>
                  <span className="deck-item-main">
                    <span className="palette-label deck-item-label">{row.label}</span>
                    {row.meta && <span className="deck-item-meta">{row.meta}</span>}
                  </span>
                  {row.hint && <span className="palette-hint deck-item-hint">{row.hint}</span>}
                </button>
              ))}
            </div>
          ))}
          {parsed.mode === "files" && loadingFiles && rows.length === 0 && (
            <div className="modal-empty">{t("spotlight.loadingFiles")}</div>
          )}
          {parsed.mode === "facts" && loadingFacts && rows.length === 0 && (
            <div className="modal-empty">{t("spotlight.loadingFacts")}</div>
          )}
          {noRows && (
            <div className="modal-empty">
              {parsed.mode === "files"
                ? t("commandDeck.noMatchingFiles")
                : parsed.mode === "facts"
                  ? t("commandDeck.noMatchingFacts")
                  : t("commandDeck.noMatchingCommands")}
            </div>
          )}
        </div>
        <div className="deck-footer" aria-hidden="true">
          <span>↑↓ {t("spotlight.hintNavigate")}</span>
          <span>Enter {t("spotlight.hintOpen")}</span>
          <span>{t("spotlight.scope.actions")}</span>
          <span>{t("spotlight.scope.files")}</span>
          <span>{t("spotlight.scope.facts")}</span>
          <span>Esc {t("spotlight.hintClose")}</span>
        </div>
      </div>
    </ModalShell>
  );
}

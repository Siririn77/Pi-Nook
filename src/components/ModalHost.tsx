import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  IconBolt,
  IconBrain,
  IconCommand,
  IconCpu,
  IconDownload,
  IconFolder,
  IconFolderOpen,
  IconGitBranch,
  IconHistory,
  IconWorld,
  IconInfoCircle,
  IconKeyboard,
  IconMap,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconRotateClockwise,
  IconSettings,
  IconX,
  IconCheck,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarRightCollapse,
  IconClipboardList,
  IconSearch,
  IconSparkles,
  IconExternalLink,
  IconSitemap,
  IconTerminal2,
  IconServer,
  IconStethoscope,
  IconBook2,
  IconArrowLeft,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { LogoMark } from "./LogoMark";
import { cleanLabel, homeShorten } from "../lib/format";
import { PlanPanel, TodoPanel, MemoryPanel, ContextPanel } from "./Panels";
import { GitPanel } from "./GitPanel";
import { SwarmPanel } from "./SwarmPanel";
import { RecallModal } from "./RecallModal";
import { BrowserSettingsSection } from "./BrowserSettingsSection";
import { RewindModal } from "./RewindModal";
import { FlightRecorderModal } from "./FlightRecorderModal";
import { McpPanel } from "./McpPanel";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { SkillsPanel } from "./SkillsPanel";
import { SHORTCUT_ROWS } from "../lib/keymap";
import { matchesCommandQuery } from "../lib/commands";

function ModalShell({
  title,
  subtitle,
  size = "medium",
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  size?: "small" | "medium" | "large" | "xlarge";
  onClose: () => void;
  children: React.ReactNode;
}) {
  const titleId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const hasBack = useApp((s) => s.modalBack.length > 0);
  const backModal = useApp((s) => s.backModal);

  useEffect(() => {
    const card = cardRef.current;
    if (!card || card.contains(document.activeElement)) return;
    const first = card.querySelector<HTMLElement>(
      'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])',
    );
    (first || card).focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const card = cardRef.current;
      if (!card) return;
      const nodes = Array.from(
        card.querySelectorAll<HTMLElement>(
          'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.getClientRects().length > 0);
      if (!nodes.length) {
        e.preventDefault();
        card.focus();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (!card.contains(active) || active === first || active === card) {
          e.preventDefault();
          last.focus();
        }
      } else if (!card.contains(active) || active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        ref={cardRef}
        className={`modal-card modal-${size}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="modal-head-main">
            {hasBack && (
              <button type="button" className="icon-btn modal-back-btn" onClick={backModal} aria-label="Back" title="Back">
                <IconArrowLeft size={16} />
              </button>
            )}
            <div>
              <div className="modal-title" id={titleId}>{title}</div>
              {subtitle && <div className="modal-subtitle">{subtitle}</div>}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close modal">
            <IconX size={17} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
function ModelPicker() {
  const models = useApp((s) => s.availableModels);
  const current = useApp((s) => s.model);
  const setModel = useApp((s) => s.setModel);
  const setModal = useApp((s) => s.setModal);
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models.filter((m) => !q || `${m.provider} ${m.id} ${m.name || ""}`.toLowerCase().includes(q));
  }, [models, query]);
  const grouped = useMemo(() => {
    const map = new Map<string, typeof filtered>();
    for (const m of filtered) {
      const provider = m.provider || "provider";
      if (!map.has(provider)) map.set(provider, []);
      map.get(provider)!.push(m);
    }
    return Array.from(map.entries());
  }, [filtered]);

  return (
    <ModalShell title="Model" subtitle={`${models.length} available`} size="medium" onClose={() => setModal(null)}>
      <div className="modal-search">
        <IconSearch size={15} />
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search models…" spellCheck={false} />
      </div>
      <div className="modal-scroll model-list">
        {!grouped.length && <div className="modal-empty">No models match your search.</div>}
        {grouped.map(([provider, list]) => (
          <div key={provider} className="model-group">
            <div className="model-group-label">{provider}</div>
            {list.map((model) => {
              const active = current?.provider === model.provider && current?.id === model.id;
              return (
                <button
                  key={`${model.provider}/${model.id}`}
                  className={`model-option ${active ? "is-active" : ""}`}
                  onClick={() => {
                    void setModel(model.provider, model.id);
                    setModal(null);
                  }}
                >
                  <span className="model-option-main">
                    <span className="model-option-id">{model.id}</span>
                    {model.name && model.name !== model.id && <span className="model-option-name">{model.name}</span>}
                  </span>
                  <span className="model-option-meta">
                    {model.reasoning && <span className="badge">reasoning</span>}
                    {active && <IconCheck size={16} className="model-check" />}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </ModalShell>
  );
}

const THINKING_HINTS: Record<string, string> = {
  off: "No reasoning tokens",
  minimal: "Shortest reasoning",
  low: "Light reasoning",
  medium: "Balanced reasoning",
  high: "Deep reasoning",
  xhigh: "Extra deep reasoning",
  max: "Maximum reasoning depth",
};

function ThinkingPicker() {
  const levels = useApp((s) => s.availableThinking);
  const current = useApp((s) => s.thinkingLevel);
  const setThinkingLevel = useApp((s) => s.setThinkingLevel);
  const setModal = useApp((s) => s.setModal);
  return (
    <ModalShell title="Reasoning" subtitle="How hard the model thinks before answering" size="small" onClose={() => setModal(null)}>
      <div className="thinking-list">
        {levels.map((level) => {
          const active = level === current;
          return (
            <button
              key={level}
              className={`thinking-option ${active ? "is-active" : ""}`}
              onClick={() => {
                void setThinkingLevel(level);
                setModal(null);
              }}
            >
              <span className="thinking-option-main">
                <span className="thinking-option-name">{level}</span>
                <span className="thinking-option-hint">{THINKING_HINTS[level] || "Reasoning level"}</span>
              </span>
              {active && <IconCheck size={16} />}
            </button>
          );
        })}
      </div>
    </ModalShell>
  );
}

function RenameModal() {
  const sessionName = useApp((s) => s.sessionName);
  const activeTitle = useApp((s) => s.activeTitle);
  const renameSession = useApp((s) => s.renameSession);
  const setModal = useApp((s) => s.setModal);
  const [value, setValue] = useState(sessionName || activeTitle || "");
  const submit = async () => {
    if (value.trim()) await renameSession(value);
    setModal(null);
  };
  return (
    <ModalShell title="Rename chat" size="small" onClose={() => setModal(null)}>
      <input
        className="text-input"
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
        }}
        placeholder="Chat name"
      />
      <div className="modal-actions">
        <button className="btn btn-ghost" onClick={() => setModal(null)}>
          Cancel
        </button>
        <button className="btn btn-primary" onClick={() => void submit()}>
          Save
        </button>
      </div>
    </ModalShell>
  );
}

function ForkPicker() {
  const setModal = useApp((s) => s.setModal);
  const forkSession = useApp((s) => s.forkSession);
  const [messages, setMessages] = useState<{ entryId: string; text: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    window.piDesktop.rpc
      .command({ type: "get_fork_messages" })
      .then((data: any) => {
        if (!alive) return;
        setMessages(Array.isArray(data?.messages) ? data.messages : []);
      })
      .catch((err: any) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <ModalShell title="Fork from a prompt" subtitle="Create a new session from an earlier user message" size="medium" onClose={() => setModal(null)}>
      <div className="modal-scroll fork-list">
        {loading && <div className="modal-empty">Loading prompts…</div>}
        {error && <div className="modal-empty modal-error">{error}</div>}
        {!loading && !error && messages.length === 0 && <div className="modal-empty">No user prompts to fork yet.</div>}
        {messages.map((item, idx) => (
          <button
            key={item.entryId}
            className="fork-option"
            onClick={() => {
              setModal(null);
              void forkSession(item.entryId);
            }}
          >
            <span className="fork-index">#{idx + 1}</span>
            <span className="fork-text">{item.text}</span>
          </button>
        ))}
      </div>
    </ModalShell>
  );
}

function SettingsModal() {
  const settings = useApp((s) => s.settings);
  const updateSettings = useApp((s) => s.updateSettings);
  const appInfo = useApp((s) => s.appInfo);
  const setModal = useApp((s) => s.setModal);
  const importPiSessions = useApp((s) => s.importPiSessions);
  const pushModal = useApp((s) => s.pushModal);
  const home = appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "");
  const [migration, setMigration] = useState<any>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<any>(null);

  useEffect(() => {
    let alive = true;
    window.piDesktop.migration
      .info()
      .then((info) => {
        if (alive) setMigration(info);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const handleImport = async () => {
    setImporting(true);
    const result = await importPiSessions();
    if (result) setImportResult(result);
    setImporting(false);
    window.piDesktop.migration.info().then(setMigration).catch(() => undefined);
  };

  return (
    <ModalShell title="Settings" subtitle="Pi Nook · Nocturne" size="medium" onClose={() => setModal(null)}>
      <div className="settings-body">
        <section className="settings-section">
          <div className="settings-section-title">Appearance</div>
          <div className="settings-row">
            <div>
              <div className="settings-label">Theme</div>
              <div className="settings-desc">One dark stage, cobalt accent — built for long sessions.</div>
            </div>
            <span className="badge badge-accent">Nocturne</span>
          </div>
          <div className="settings-row">
            <div>
              <div className="settings-label">Font size</div>
              <div className="settings-desc">Scales chat typography across the app.</div>
            </div>
            <div className="segmented">
              {(["small", "medium", "large"] as const).map((scale) => (
                <button
                  key={scale}
                  className={settings.fontScale === scale ? "is-active" : ""}
                  onClick={() => updateSettings({ fontScale: scale })}
                >
                  {scale}
                </button>
              ))}
            </div>
          </div>
          <div className="settings-row">
            <div>
              <div className="settings-label">Reduced motion</div>
              <div className="settings-desc">Disable non-essential transitions and animations.</div>
            </div>
            <button
              className={`toggle ${settings.reducedMotion ? "is-on" : ""}`}
              onClick={() => updateSettings({ reducedMotion: !settings.reducedMotion })}
              aria-pressed={settings.reducedMotion}
            >
              <span />
            </button>
          </div>
        </section>

        <section className="settings-section">
          <div className="settings-section-title">Notifications</div>
          <div className="settings-row">
            <div>
              <div className="settings-label">Native notifications</div>
              <div className="settings-desc">Notify when a run finishes while the window is in the background.</div>
            </div>
            <button
              className={`toggle ${settings.notifications ? "is-on" : ""}`}
              onClick={() => updateSettings({ notifications: !settings.notifications })}
              aria-pressed={settings.notifications}
            >
              <span />
            </button>
          </div>
        </section>

        <BrowserSettingsSection />

        <section className="settings-section">
          <div className="settings-section-title">Migration from Pi</div>
          <div className="settings-row">
            <div>
              <div className="settings-label">Import sessions from Pi</div>
              <div className="settings-desc">
                Copy sessions from Pi ({homeShorten(migration?.legacySessionRoot || appInfo?.legacySessionRoot || "~/.pi/agent/sessions", home)}) into Pi Nook's own storage. Existing Pi Nook sessions are kept; Pi files are not modified.
              </div>
            </div>
            <button className="btn btn-ghost btn-small" disabled={importing} onClick={() => void handleImport()}>
              <IconDownload size={14} /> {importing ? "Importing…" : "Import sessions"}
            </button>
          </div>
          <div className="settings-desc settings-migration-note">
            {importResult
              ? `Last import: ${importResult.copied} copied · ${importResult.skipped} skipped · ${importResult.total} total`
              : migration
                ? `Legacy sessions: ${migration.legacySessionCount} · Pi Nook sessions: ${migration.nookSessionCount}`
                : "Pi Nook uses its own agent directory; Pi data is only read when you import."}
          </div>
        </section>

        <section className="settings-section">
          <div className="settings-section-title">Integrations</div>
          <div className="settings-row">
            <div>
              <div className="settings-label">MCP servers</div>
              <div className="settings-desc">Inspect stdio/HTTP servers, tools, trust and configuration.</div>
            </div>
            <button className="btn btn-ghost btn-small" onClick={() => pushModal({ kind: "mcp" })}>
              <IconServer size={14} /> Open MCP
            </button>
          </div>
          <div className="settings-row">
            <div>
              <div className="settings-label">LSP diagnostics</div>
              <div className="settings-desc">Auto-detected language servers and read-only diagnostics.</div>
            </div>
            <button className="btn btn-ghost btn-small" onClick={() => pushModal({ kind: "diagnostics" })}>
              <IconStethoscope size={14} /> Open diagnostics
            </button>
          </div>
          <div className="settings-row">
            <div>
              <div className="settings-label">Skills</div>
              <div className="settings-desc">Agent Skills from user, project, .agents and packages.</div>
            </div>
            <button className="btn btn-ghost btn-small" onClick={() => pushModal({ kind: "skills" })}>
              <IconBook2 size={14} /> Open skills
            </button>
          </div>
        </section>

        <section className="settings-section">
          <div className="settings-section-title">Paths</div>
          <div className="path-row">
            <span className="settings-label">Pi runtime</span>
            <code title={appInfo?.piEntry || appInfo?.piBinary}>
              {appInfo?.piRuntime === "embedded"
                ? `Embedded Pi Agent ${appInfo?.piVersion || ""}`
                : appInfo?.piRuntime === "external"
                  ? "External pi binary"
                  : "Missing"}
            </code>
          </div>
          <div className="path-row">
            <span className="settings-label">Agent directory</span>
            <code title={appInfo?.agentDir}>{homeShorten(appInfo?.agentDir || "", home)}</code>
          </div>
          <div className="path-row">
            <span className="settings-label">Sessions</span>
            <code title={appInfo?.sessionRoot}>{homeShorten(appInfo?.sessionRoot || "", home)}</code>
          </div>
          <div className="settings-actions">
            <button className="btn btn-ghost btn-small" onClick={() => void window.piDesktop.openPath(appInfo?.agentDir || "")}>
              <IconFolderOpen size={14} /> Open agent folder
            </button>
            <button className="btn btn-ghost btn-small" onClick={() => void window.piDesktop.openPath(appInfo?.sessionRoot || "")}>
              <IconFolder size={14} /> Open sessions
            </button>
            <button className="btn btn-ghost btn-small" onClick={() => void window.piDesktop.openExternal("https://pi.dev")}>
              <IconSparkles size={14} /> pi.dev
            </button>
          </div>
        </section>
      </div>
    </ModalShell>
  );
}


function ShortcutsModal() {
  const setModal = useApp((s) => s.setModal);
  return (
    <ModalShell title="Keyboard shortcuts" size="medium" onClose={() => setModal(null)}>
      <div className="shortcuts-grid">
        {SHORTCUT_ROWS.map(([keys, action]) => (
          <div key={keys} className="shortcut-row">
            <span className="shortcut-keys">{keys}</span>
            <span className="shortcut-action">{action}</span>
          </div>
        ))}
      </div>
    </ModalShell>
  );
}

function AboutModal() {
  const info = useApp((s) => s.appInfo);
  const setModal = useApp((s) => s.setModal);
  const runtimeLabel =
    info?.piRuntime === "embedded"
      ? `Embedded Pi Agent ${info.piVersion || ""}`
      : info?.piRuntime === "external"
        ? "External pi binary"
        : "Missing";
  return (
    <ModalShell title="About" size="small" onClose={() => setModal(null)}>
      <div className="about-card">
        <LogoMark size={58} />
        <div className="about-name">Pi Nook</div>
        <div className="about-tagline">Nocturne — a quiet desktop harness built on Pi.</div>
        <div className="about-grid">
          <span>App version</span>
          <code>{info?.version || "0.2.0"}</code>
          <span>Runtime</span>
          <code title={info?.piEntry || info?.piBinary}>{runtimeLabel}</code>
          <span>Electron</span>
          <code>{info?.electron || "—"}</code>
          <span>Node</span>
          <code>{info?.piNodeVersion || info?.node || "—"}</code>
          <span>Agent dir</span>
          <code title={info?.agentDir}>{homeShorten(info?.agentDir || "", info?.homeDir)}</code>
        </div>
        <div className="about-credit">
          <div className="about-credit-title">
            <span className="built-on-mark">π</span> Built on Pi
          </div>
          <p>
            Pi Nook embeds Pi Agent — an open-source coding agent harness by Mario Zechner and contributors —
            and talks to it over the official RPC protocol.
          </p>
          <div className="about-links">
            <button className="about-link" onClick={() => void window.piDesktop.openExternal("https://pi.dev")}>
              pi.dev <IconExternalLink size={12} />
            </button>
            <button
              className="about-link"
              onClick={() => void window.piDesktop.openExternal("https://github.com/earendil-works/pi")}
            >
              github.com/earendil-works/pi <IconExternalLink size={12} />
            </button>
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

function CommandPalette() {
  const setModal = useApp((s) => s.setModal);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const actions = useMemo(() => {
    const app = useApp.getState();
    const list = [
      { id: "new", label: "New chat", hint: "Ctrl+N", icon: <IconPlus size={16} />, run: () => void app.newChat(app.cwd) },
      { id: "recall", label: "Search all chats (Recall)", hint: "Ctrl+Shift+F", icon: <IconHistory size={16} />, run: () => app.setModal({ kind: "recall" }) },
      { id: "browser", label: app.browserOpen ? "Hide browser" : "Open browser", hint: "Ctrl+Shift+B", icon: <IconWorld size={16} />, run: () => app.toggleBrowser() },
      { id: "workspace", label: "Open workspace folder…", hint: "", icon: <IconFolderOpen size={16} />, run: () => void app.chooseWorkspace() },
      { id: "sidebar", label: "Toggle sidebar", hint: "Ctrl+B", icon: <IconLayoutSidebarLeftCollapse size={16} />, run: () => app.setSidebarOpen(!app.sidebarOpen) },
      { id: "plan", label: app.planState.active ? "Exit plan mode" : "Enter plan mode", hint: "F3", icon: <IconMap size={16} />, run: () => void app.togglePlanMode() },
      { id: "plan-view", label: "Open plan", hint: "Ctrl+1 · F4", icon: <IconMap size={16} />, run: () => app.setModal({ kind: "plan" }) },
      { id: "todo", label: "Open todo", hint: "Ctrl+2 · F2", icon: <IconClipboardList size={16} />, run: () => app.setModal({ kind: "todo" }) },
      { id: "memory", label: "Open memory editor", hint: "Ctrl+3", icon: <IconBrain size={16} />, run: () => app.setModal({ kind: "memory" }) },
      { id: "context", label: "Open context", hint: "Ctrl+4", icon: <IconInfoCircle size={16} />, run: () => app.setModal({ kind: "context" }) },
      { id: "git", label: "Open git repository", hint: "Ctrl+5", icon: <IconGitBranch size={16} />, run: () => app.setModal({ kind: "git" }) },
      { id: "rewind", label: "Open file checkpoints (Rewind)", hint: "Ctrl+6", icon: <IconHistory size={16} />, run: () => app.setModal({ kind: "rewind" }) },
      { id: "flight", label: "Open Flight Recorder", hint: "Ctrl+7", icon: <IconHistory size={16} />, run: () => app.setModal({ kind: "flight" }) },
      { id: "mcp", label: "Open MCP servers", hint: "", icon: <IconServer size={16} />, run: () => app.setModal({ kind: "mcp" }) },
      { id: "diagnostics", label: "Open LSP diagnostics", hint: "", icon: <IconStethoscope size={16} />, run: () => app.setModal({ kind: "diagnostics" }) },
      { id: "skills", label: "Open skills", hint: "", icon: <IconBook2 size={16} />, run: () => app.setModal({ kind: "skills" }) },
      { id: "terminal", label: app.terminalOpen ? "Hide terminal" : "Open terminal", hint: "Ctrl+`", icon: <IconTerminal2 size={16} />, run: () => app.toggleTerminal() },
      { id: "swarm", label: "Open Swarm Mission Control", hint: "F6", icon: <IconSitemap size={16} />, run: () => app.setModal({ kind: "swarm" }) },
      {
        id: "swarm-mode",
        label: app.swarmModeActive ? "Turn off Swarm mode" : "Turn on Swarm mode",
        hint: "",
        icon: <IconSitemap size={16} />,
        run: () => void app.setSwarmMode(!app.swarmModeActive),
      },
      { id: "model", label: "Switch model…", hint: "", icon: <IconCpu size={16} />, run: () => app.setModal({ kind: "model" }) },
      { id: "thinking", label: "Switch reasoning level…", hint: "", icon: <IconBolt size={16} />, run: () => app.setModal({ kind: "thinking" }) },
      { id: "rename", label: "Rename chat…", hint: "", icon: <IconPencil size={16} />, run: () => app.setModal({ kind: "rename" }) },
      { id: "clone", label: "Clone session", hint: "", icon: <IconGitBranch size={16} />, run: () => void app.cloneSession() },
      { id: "fork", label: "Fork from a prompt…", hint: "", icon: <IconGitBranch size={16} />, run: () => app.setModal({ kind: "fork" }) },
      { id: "compact", label: "Compact context", hint: "", icon: <IconRotateClockwise size={16} />, run: () => void app.compactSession() },
      { id: "export", label: "Export session as HTML", hint: "", icon: <IconDownload size={16} />, run: () => void app.exportSessionHtml() },
      { id: "stats", label: "Refresh stats", hint: "", icon: <IconRefresh size={16} />, run: () => void app.refreshStats() },
      { id: "import-sessions", label: "Import sessions from Pi", hint: "", icon: <IconDownload size={16} />, run: () => void app.importPiSessions() },
      { id: "reload", label: "Reload Pi Nook", hint: "F5", icon: <IconRefresh size={16} />, run: () => void app.reloadApp() },
      { id: "shortcuts", label: "Keyboard shortcuts", hint: "", icon: <IconKeyboard size={16} />, run: () => app.setModal({ kind: "shortcuts" }) },
      { id: "settings", label: "Settings", hint: "Ctrl+,", icon: <IconSettings size={16} />, run: () => app.setModal({ kind: "settings" }) },
      { id: "about", label: "About Pi Nook", hint: "", icon: <IconSparkles size={16} />, run: () => app.setModal({ kind: "about" }) },
    ];
    return list;
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? actions.filter((a) => matchesCommandQuery(q, [a.label, a.id])) : actions;
  }, [actions, query]);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const runSelected = (index: number) => {
    const action = filtered[index];
    if (!action) return;
    setModal(null);
    setTimeout(() => action.run(), 0);
  };

  return (
    <ModalShell title="Command palette" size="medium" onClose={() => setModal(null)}>
      <div className="modal-search">
        <IconCommand size={15} />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Type a command…"
          spellCheck={false}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSelected((s) => Math.min(filtered.length - 1, s + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSelected((s) => Math.max(0, s - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              runSelected(selected);
            }
          }}
        />
      </div>
      <div className="modal-scroll palette-list">
        {filtered.map((action, idx) => (
          <button
            key={action.id}
            className={`palette-item ${idx === selected ? "is-active" : ""}`}
            onMouseEnter={() => setSelected(idx)}
            onClick={() => runSelected(idx)}
          >
            <span className="palette-icon">{action.icon}</span>
            <span className="palette-label">{action.label}</span>
            {action.hint && <span className="palette-hint">{action.hint}</span>}
          </button>
        ))}
        {!filtered.length && <div className="modal-empty">No matching commands.</div>}
      </div>
    </ModalShell>
  );
}

function PanelModal({ kind }: { kind: "plan" | "todo" | "memory" | "context" }) {
  const setModal = useApp((s) => s.setModal);
  const planState = useApp((s) => s.planState);
  const todoItems = useApp((s) => s.todoItems);
  const steps = planState.plan
    ? planState.plan.split("\n").filter((line) => /^\s*(?:\d+[.)]|[-*])\s+/.test(line)).length
    : 0;
  const todoDone = todoItems.filter((i) => i.status === "done").length;
  const meta = {
    plan: {
      title: "Plan",
      subtitle: planState.active ? `Plan mode active${steps ? ` · ${steps} step${steps === 1 ? "" : "s"}` : ""}` : planState.plan ? "Saved plan" : "No plan yet",
      size: "large" as const,
    },
    todo: {
      title: "Todo",
      subtitle: todoItems.length ? `${todoDone}/${todoItems.length} done` : "No task list yet",
      size: "large" as const,
    },
    memory: { title: "Memory", subtitle: "Pi Nook agent memory", size: "large" as const },
    context: { title: "Context", subtitle: "Session, model, usage and changed files", size: "medium" as const },
  }[kind];
  return (
    <ModalShell title={meta.title} subtitle={meta.subtitle} size={meta.size} onClose={() => setModal(null)}>
      <div className={`panel-modal-body panel-modal-${kind}`}>
        {kind === "plan" && <PlanPanel />}
        {kind === "todo" && <TodoPanel />}
        {kind === "memory" && <MemoryPanel />}
        {kind === "context" && <ContextPanel />}
      </div>
    </ModalShell>
  );
}

function SwarmModal() {
  const setModal = useApp((s) => s.setModal);
  const modal = useApp((s) => s.modal);
  const payload = modal?.kind === "swarm" ? modal.payload || {} : {};
  const groups = useApp((s) => s.swarmGroups);
  const runningGroups = groups.filter((group) => group.status === "running");
  const activeAgents = runningGroups.reduce(
    (sum, group) => sum + group.agents.filter((agent) => agent.status === "running" || agent.status === "queued").length,
    0,
  );
  const subtitle =
    runningGroups.length > 0
      ? `${runningGroups.length} running group${runningGroups.length === 1 ? "" : "s"} · ${activeAgents} active agent${activeAgents === 1 ? "" : "s"}`
      : groups.length > 0
        ? `${groups.length} group${groups.length === 1 ? "" : "s"} · idle`
        : "Subagents, roles, isolation and budgets";
  return (
    <ModalShell title="Swarm" subtitle={subtitle} size="xlarge" onClose={() => setModal(null)}>
      <div className="swarm-modal-body">
        <SwarmPanel
          initialView={payload.view === "board" || payload.view === "office" || payload.view === "list" ? payload.view : undefined}
          initialGroupId={typeof payload.groupId === "string" ? payload.groupId : undefined}
          initialAgentId={typeof payload.agentId === "string" ? payload.agentId : undefined}
        />
      </div>
    </ModalShell>
  );
}

function GitModal() {
  const info = useApp((s) => s.gitInfo);
  const error = useApp((s) => s.gitError);
  const loading = useApp((s) => s.gitLoading);
  const setModal = useApp((s) => s.setModal);
  let subtitle = "Repository status, changed files and history";
  if (loading && !info) subtitle = "Reading repository…";
  else if (info?.isRepo) {
    const changes = info.changedCount === 0 ? "working tree clean" : `${info.changedCount} changed file${info.changedCount === 1 ? "" : "s"}`;
    subtitle = `${info.detached ? "detached HEAD" : info.branch}${info.head ? ` · ${info.head}` : ""} · ${changes}`;
  } else if (error || info?.error) {
    subtitle = info?.available === false ? "git is not available" : "Not a git repository";
  }
  return (
    <ModalShell title="Git" subtitle={subtitle} size="xlarge" onClose={() => setModal(null)}>
      <div className="git-modal-body">
        <GitPanel />
      </div>
    </ModalShell>
  );
}

function McpModal() {
  const state = useApp((s) => s.mcpState);
  const loading = useApp((s) => s.mcpLoading);
  const setModal = useApp((s) => s.setModal);
  const servers = state?.servers || [];
  const connected = servers.filter((server) => server.status === "connected").length;
  const subtitle = !state
    ? loading
      ? "Checking MCP servers…"
      : "MCP servers, trust and tools"
    : `${servers.length} server${servers.length === 1 ? "" : "s"} · ${connected} connected${state.hasProjectConfig ? (state.projectTrusted ? " · project trusted" : " · project needs trust") : ""}`;
  return (
    <ModalShell title="MCP servers" subtitle={subtitle} size="xlarge" onClose={() => setModal(null)}>
      <div className="mcp-modal-body">
        <McpPanel />
      </div>
    </ModalShell>
  );
}

function DiagnosticsModal() {
  const state = useApp((s) => s.lspState);
  const setModal = useApp((s) => s.setModal);
  const subtitle = !state
    ? "LSP diagnostics"
    : `${state.errors} error${state.errors === 1 ? "" : "s"} · ${state.warnings} warning${state.warnings === 1 ? "" : "s"} · ${state.servers.filter((s) => s.availability === "available").length} server${state.servers.filter((s) => s.availability === "available").length === 1 ? "" : "s"} available`;
  return (
    <ModalShell title="Diagnostics" subtitle={subtitle} size="xlarge" onClose={() => setModal(null)}>
      <div className="diagnostics-modal-body">
        <DiagnosticsPanel />
      </div>
    </ModalShell>
  );
}

function SkillsModal() {
  const state = useApp((s) => s.skillsState);
  const setModal = useApp((s) => s.setModal);
  const skills = state?.skills || [];
  const active = skills.filter((skill) => skill.enabled && skill.status === "ok").length;
  const subtitle = !state
    ? "Agent Skills"
    : `${skills.length} skill${skills.length === 1 ? "" : "s"} · ${active} active`;
  return (
    <ModalShell title="Skills" subtitle={subtitle} size="xlarge" onClose={() => setModal(null)}>
      <div className="skills-modal-body">
        <SkillsPanel />
      </div>
    </ModalShell>
  );
}

export function ModalHost() {
  const modal = useApp((s) => s.modal);
  const prevOpenRef = useRef(false);
  const openerRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const open = Boolean(modal);
    if (open && !prevOpenRef.current) {
      const active = document.activeElement;
      openerRef.current =
        active instanceof HTMLElement && !active.closest('[role="dialog"]') ? active : null;
    } else if (!open && prevOpenRef.current) {
      const opener = openerRef.current;
      openerRef.current = null;
      window.requestAnimationFrame(() => {
        if (opener?.isConnected) opener.focus();
      });
    }
    prevOpenRef.current = open;
  }, [modal]);

  if (!modal) return null;
  switch (modal.kind) {
    case "model":
      return <ModelPicker />;
    case "thinking":
      return <ThinkingPicker />;
    case "rename":
      return <RenameModal />;
    case "fork":
      return <ForkPicker />;
    case "settings":
      return <SettingsModal />;
    case "shortcuts":
      return <ShortcutsModal />;
    case "about":
      return <AboutModal />;
    case "command":
      return <CommandPalette />;
    case "recall":
      return <RecallModal />;
    case "rewind":
      return <RewindModal />;
    case "flight":
      return <FlightRecorderModal />;
    case "plan":
    case "todo":
    case "memory":
    case "context":
      return <PanelModal kind={modal.kind} />;
    case "git":
      return <GitModal />;
    case "swarm":
      return <SwarmModal />;
    case "mcp":
      return <McpModal />;
    case "diagnostics":
      return <DiagnosticsModal />;
    case "skills":
      return <SkillsModal />;
    default:
      return null;
  }
}

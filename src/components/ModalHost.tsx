import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconBolt,
  IconBrain,
  IconCommand,
  IconCpu,
  IconDownload,
  IconFolder,
  IconFolderOpen,
  IconGitBranch,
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
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { LogoMark } from "./LogoMark";
import { cleanLabel, homeShorten } from "../lib/format";

function ModalShell({
  title,
  subtitle,
  size = "medium",
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  size?: "small" | "medium" | "large";
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className={`modal-card modal-${size}`} role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="modal-title">{title}</div>
            {subtitle && <div className="modal-subtitle">{subtitle}</div>}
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
  const home = appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "");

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

const SHORTCUTS = [
  ["Ctrl/Cmd + N", "New chat"],
  ["Ctrl/Cmd + B", "Toggle sidebar"],
  ["Ctrl/Cmd + K", "Command palette"],
  ["Ctrl/Cmd + Shift + P", "Toggle right panel"],
  ["Ctrl/Cmd + ,", "Settings"],
  ["Enter", "Send message"],
  ["Shift + Enter", "New line in composer"],
  ["Esc", "Stop run / close dialog"],
  ["Ctrl/Cmd + 1", "Plan panel"],
  ["Ctrl/Cmd + 2", "Todo panel"],
  ["Ctrl/Cmd + 3", "Memory panel"],
  ["Ctrl/Cmd + 4", "Context panel"],
];

function ShortcutsModal() {
  const setModal = useApp((s) => s.setModal);
  return (
    <ModalShell title="Keyboard shortcuts" size="medium" onClose={() => setModal(null)}>
      <div className="shortcuts-grid">
        {SHORTCUTS.map(([keys, action]) => (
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
          <code title={info?.agentDir}>~/.pi/agent</code>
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
      { id: "workspace", label: "Open workspace folder…", hint: "", icon: <IconFolderOpen size={16} />, run: () => void app.chooseWorkspace() },
      { id: "sidebar", label: "Toggle sidebar", hint: "Ctrl+B", icon: <IconLayoutSidebarLeftCollapse size={16} />, run: () => app.setSidebarOpen(!app.sidebarOpen) },
      { id: "rail", label: "Toggle right panel", hint: "Ctrl+Shift+P", icon: <IconLayoutSidebarRightCollapse size={16} />, run: () => app.setRightRailOpen(!app.rightRailOpen) },
      { id: "plan", label: app.planState.active ? "Exit plan mode" : "Enter plan mode", hint: "", icon: <IconMap size={16} />, run: () => void app.togglePlanMode() },
      { id: "plan-view", label: "Open plan panel", hint: "Ctrl+1", icon: <IconMap size={16} />, run: () => app.setRightRailTab("plan") },
      { id: "todo", label: "Open todo panel", hint: "Ctrl+2", icon: <IconClipboardList size={16} />, run: () => app.setRightRailTab("todo") },
      { id: "memory", label: "Open memory editor", hint: "Ctrl+3", icon: <IconBrain size={16} />, run: () => app.setRightRailTab("memory") },
      { id: "context", label: "Open context panel", hint: "Ctrl+4", icon: <IconInfoCircle size={16} />, run: () => app.setRightRailTab("context") },
      { id: "model", label: "Switch model…", hint: "", icon: <IconCpu size={16} />, run: () => app.setModal({ kind: "model" }) },
      { id: "thinking", label: "Switch reasoning level…", hint: "", icon: <IconBolt size={16} />, run: () => app.setModal({ kind: "thinking" }) },
      { id: "rename", label: "Rename chat…", hint: "", icon: <IconPencil size={16} />, run: () => app.setModal({ kind: "rename" }) },
      { id: "clone", label: "Clone session", hint: "", icon: <IconGitBranch size={16} />, run: () => void app.cloneSession() },
      { id: "fork", label: "Fork from a prompt…", hint: "", icon: <IconGitBranch size={16} />, run: () => app.setModal({ kind: "fork" }) },
      { id: "compact", label: "Compact context", hint: "", icon: <IconRotateClockwise size={16} />, run: () => void app.compactSession() },
      { id: "export", label: "Export session as HTML", hint: "", icon: <IconDownload size={16} />, run: () => void app.exportSessionHtml() },
      { id: "stats", label: "Refresh stats", hint: "", icon: <IconRefresh size={16} />, run: () => void app.refreshStats() },
      { id: "shortcuts", label: "Keyboard shortcuts", hint: "", icon: <IconKeyboard size={16} />, run: () => app.setModal({ kind: "shortcuts" }) },
      { id: "settings", label: "Settings", hint: "Ctrl+,", icon: <IconSettings size={16} />, run: () => app.setModal({ kind: "settings" }) },
      { id: "about", label: "About Pi Nook", hint: "", icon: <IconSparkles size={16} />, run: () => app.setModal({ kind: "about" }) },
    ];
    return list;
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? actions.filter((a) => `${a.label} ${a.id}`.toLowerCase().includes(q)) : actions;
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

export function ModalHost() {
  const modal = useApp((s) => s.modal);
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
    default:
      return null;
  }
}

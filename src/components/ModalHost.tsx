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
import { useI18n } from "../lib/i18n";
import { ModalShell } from "./ModalShell";
import { LogoMark } from "./LogoMark";
import { cleanLabel, homeShorten } from "../lib/format";
import { PlanPanel, TodoPanel, MemoryPanel, ContextPanel } from "./Panels";
import { GitPanel } from "./GitPanel";
import { SwarmPanel } from "./SwarmPanel";
import { RecallModal } from "./RecallModal";
import { RewindModal } from "./RewindModal";
import { StageModal } from "./StageModal";
import { ChronicleModal } from "./ChronicleModal";
import { ProfilesModal } from "./ProfilesModal";
import { FlightRecorderModal } from "./FlightRecorderModal";
import { McpPanel } from "./McpPanel";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { SkillsPanel } from "./SkillsPanel";
import { SHORTCUT_ROWS } from "../lib/keymap";
import { CommandDeck } from "./CommandDeck";
import { Spotlight } from "./Spotlight";
import { QuickCapture } from "./QuickCapture";
import { VisualCapture } from "./VisualCapture";
import { InboxModal } from "./InboxModal";
import { FocusSessionModal } from "./FocusCoach";
import { WorkbenchModal } from "./Workbench";
import { ProviderHub } from "./ProviderHub";
import { DoctorModal } from "./DoctorModal";
import { SettingsModal } from "./SettingsModal";
import { ThemeStudio } from "./ThemeStudio";
import { ReaderOverlay } from "./ReaderOverlay";
import { OnboardingWizard } from "./OnboardingWizard";
import { WhatsNewModal } from "./WhatsNewModal";
import { HelpCenterModal } from "./HelpCenterModal";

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
        {!models.length && (
          <div className="modal-empty model-empty-connect">
            <div>No models configured yet.</div>
            <button className="btn btn-accent btn-small" onClick={() => setModal({ kind: "providers" })}>
              <IconSettings size={14} /> Connect a provider
            </button>
          </div>
        )}
        {Boolean(models.length) && !grouped.length && <div className="modal-empty">No models match your search.</div>}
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
      <div className="model-picker-footer">
        <button className="btn btn-ghost btn-small" onClick={() => setModal({ kind: "providers" })}>
          <IconSettings size={14} /> Providers & Models
        </button>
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

function PanelModal({ kind }: { kind: "plan" | "todo" | "memory" | "context" }) {
  const { t } = useI18n();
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
    context: { title: t("context.modalTitle"), subtitle: t("context.modalSubtitle"), size: "large" as const },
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
  const restoreRafRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const open = Boolean(modal);
    if (open && !prevOpenRef.current) {
      if (restoreRafRef.current !== null) {
        window.cancelAnimationFrame(restoreRafRef.current);
        restoreRafRef.current = null;
      }
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body && !active.closest('[role="dialog"]')) {
        openerRef.current = active;
      }
    } else if (!open && prevOpenRef.current) {
      const opener = openerRef.current;
      if (restoreRafRef.current !== null) window.cancelAnimationFrame(restoreRafRef.current);
      restoreRafRef.current = window.requestAnimationFrame(() => {
        restoreRafRef.current = null;
        if (!useApp.getState().modal && opener?.isConnected) opener.focus();
      });
    }
    prevOpenRef.current = open;
  }, [modal]);

  useEffect(() => {
    return () => {
      if (restoreRafRef.current !== null) window.cancelAnimationFrame(restoreRafRef.current);
    };
  }, []);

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
    case "themeStudio":
      return <ThemeStudio />;
    case "shortcuts":
      return <ShortcutsModal />;
    case "about":
      return <AboutModal />;
    case "command":
      return <CommandDeck />;
    case "spotlight":
      return <Spotlight />;
    case "quickCapture":
      return <QuickCapture />;
    case "visualCapture":
      return <VisualCapture />;
    case "inbox":
      return <InboxModal />;
    case "focus":
      return <FocusSessionModal />;
    case "workbench":
      return <WorkbenchModal />;
    case "recall":
      return <RecallModal />;
    case "rewind":
      return <RewindModal />;
    case "stage":
      return <StageModal />;
    case "chronicle":
      return <ChronicleModal />;
    case "profiles":
      return <ProfilesModal />;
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
    case "providers":
      return <ProviderHub />;
    case "doctor":
      return <DoctorModal />;
    case "reader":
      return <ReaderOverlay />;
    case "onboarding":
      return <OnboardingWizard />;
    case "whats-new":
      return <WhatsNewModal />;
    case "help":
      return <HelpCenterModal />;
    default:
      return null;
  }
}

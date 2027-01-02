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
import { isComposingEvent } from "../lib/keyboard";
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
import { ChatHistoryModal } from "./ChatHistoryModal";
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
  const { t } = useI18n();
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
    <ModalShell title={t("composer.model")} subtitle={t("modal.modelAvailable", { count: models.length })} size="medium" onClose={() => setModal(null)}>
      <div className="modal-search">
        <IconSearch size={15} />
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("modal.searchModels")} spellCheck={false} />
      </div>
      <div className="modal-scroll model-list">
        {!models.length && (
          <div className="modal-empty model-empty-connect">
            <div>{t("modal.noModels")}</div>
            <button className="btn btn-accent btn-small" onClick={() => setModal({ kind: "providers" })}>
              <IconSettings size={14} /> {t("onboarding.providers.connect")}
            </button>
          </div>
        )}
        {Boolean(models.length) && !grouped.length && <div className="modal-empty">{t("modal.noModelsMatch")}</div>}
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
                    {model.reasoning && <span className="badge">{t("modal.reasoningBadge")}</span>}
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
          <IconSettings size={14} /> {t("settings.v3.section.integrations.providers")}
        </button>
      </div>
    </ModalShell>
  );
}

const THINKING_HINT_KEYS: Record<string, string> = {
  off: "modal.thinkingHint.off",
  minimal: "modal.thinkingHint.minimal",
  low: "modal.thinkingHint.low",
  medium: "modal.thinkingHint.medium",
  high: "modal.thinkingHint.high",
  xhigh: "modal.thinkingHint.xhigh",
  max: "modal.thinkingHint.max",
};

function ThinkingPicker() {
  const { t } = useI18n();
  const levels = useApp((s) => s.availableThinking);
  const current = useApp((s) => s.thinkingLevel);
  const setThinkingLevel = useApp((s) => s.setThinkingLevel);
  const setModal = useApp((s) => s.setModal);
  return (
    <ModalShell title={t("modal.reasoningTitle")} subtitle={t("modal.reasoningSubtitle")} size="small" onClose={() => setModal(null)}>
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
                <span className="thinking-option-hint">
                  {THINKING_HINT_KEYS[level] ? t(THINKING_HINT_KEYS[level]) : t("modal.reasoningLevel")}
                </span>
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
  const { t } = useI18n();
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
    <ModalShell title={t("modal.renameChat")} size="small" onClose={() => setModal(null)}>
      <input
        className="text-input"
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !isComposingEvent(e)) void submit();
        }}
        placeholder={t("modal.chatName")}
      />
      <div className="modal-actions">
        <button className="btn btn-ghost" onClick={() => setModal(null)}>
          {t("common.cancel")}
        </button>
        <button className="btn btn-primary" onClick={() => void submit()}>
          {t("common.save")}
        </button>
      </div>
    </ModalShell>
  );
}

function ForkPicker() {
  const { t } = useI18n();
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
    <ModalShell title={t("modal.forkTitle")} subtitle={t("modal.forkSubtitle")} size="medium" onClose={() => setModal(null)}>
      <div className="modal-scroll fork-list">
        {loading && <div className="modal-empty">{t("modal.forkLoading")}</div>}
        {error && <div className="modal-empty modal-error">{error}</div>}
        {!loading && !error && messages.length === 0 && <div className="modal-empty">{t("modal.forkEmpty")}</div>}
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
  const { t } = useI18n();
  const setModal = useApp((s) => s.setModal);
  return (
    <ModalShell title={t("help.shortcutsTitle")} size="medium" onClose={() => setModal(null)}>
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
  const { t } = useI18n();
  const info = useApp((s) => s.appInfo);
  const setModal = useApp((s) => s.setModal);
  const runtimeLabel =
    info?.piRuntime === "embedded"
      ? `${t("settings.v3.runtime.embedded")} ${info.piVersion || ""}`
      : info?.piRuntime === "external"
        ? t("settings.v3.runtime.external")
        : t("settings.v3.runtime.missing");
  return (
    <ModalShell title={t("modal.aboutTitle")} size="small" onClose={() => setModal(null)}>
      <div className="about-card">
        <LogoMark size={58} />
        <div className="about-name">Pi Nook</div>
        <div className="about-tagline">{t("modal.aboutTagline")}</div>
        <div className="about-grid">
          <span>{t("modal.appVersion")}</span>
          <code>{info?.version || "0.2.0"}</code>
          <span>{t("settings.v3.about.runtime")}</span>
          <code title={info?.piEntry || info?.piBinary}>{runtimeLabel}</code>
          <span>Electron</span>
          <code>{info?.electron || "—"}</code>
          <span>Node</span>
          <code>{info?.piNodeVersion || info?.node || "—"}</code>
          <span>{t("modal.agentDir")}</span>
          <code title={info?.agentDir}>{homeShorten(info?.agentDir || "", info?.homeDir)}</code>
        </div>
        <div className="about-credit">
          <div className="about-credit-title">
            <span className="built-on-mark">π</span> {t("modal.builtOnPi")}
          </div>
          <p>{t("modal.aboutBuiltOnPi")}</p>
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
  const { t, tp } = useI18n();
  const setModal = useApp((s) => s.setModal);
  const planState = useApp((s) => s.planState);
  const todoItems = useApp((s) => s.todoItems);
  const steps = planState.plan
    ? planState.plan.split("\n").filter((line) => /^\s*(?:\d+[.)]|[-*])\s+/.test(line)).length
    : 0;
  const todoDone = todoItems.filter((i) => i.status === "done").length;
  const meta = {
    plan: {
      title: t("composer.plan"),
      subtitle: planState.active
        ? `${t("panels.plan.activeBadge")}${steps ? ` · ${tp("panels.plan.steps", steps)}` : ""}`
        : planState.plan
          ? t("panels.plan.savedBadge")
          : t("panels.plan.emptyTitle"),
      size: "large" as const,
    },
    todo: {
      title: t("modal.todoTitle"),
      subtitle: todoItems.length
        ? t("panels.todo.doneCount", { done: todoDone, total: todoItems.length })
        : t("panels.todo.emptyTitle"),
      size: "large" as const,
    },
    memory: { title: t("app.memory"), subtitle: t("modal.memorySubtitle"), size: "large" as const },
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
  const { t, tp } = useI18n();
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
      ? `${tp("topbar.runningGroups", runningGroups.length)} · ${tp("topbar.activeAgents", activeAgents)}`
      : groups.length > 0
        ? tp("modal.groupsIdle", groups.length)
        : t("modal.swarmSubtitle");
  return (
    <ModalShell title={t("topbar.swarm")} subtitle={subtitle} size="xlarge" onClose={() => setModal(null)}>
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
  const { t, tp } = useI18n();
  const info = useApp((s) => s.gitInfo);
  const error = useApp((s) => s.gitError);
  const loading = useApp((s) => s.gitLoading);
  const setModal = useApp((s) => s.setModal);
  let subtitle = t("modal.gitSubtitle");
  if (loading && !info) subtitle = t("modal.gitReading");
  else if (info?.isRepo) {
    const changes = info.changedCount === 0 ? t("modal.gitClean") : tp("topbar.changedFiles", info.changedCount);
    subtitle = `${info.detached ? t("modal.gitDetached") : info.branch}${info.head ? ` · ${info.head}` : ""} · ${changes}`;
  } else if (error || info?.error) {
    subtitle = info?.available === false ? t("modal.gitUnavailable") : t("modal.gitNotRepo");
  }
  return (
    <ModalShell title={t("modal.gitTitle")} subtitle={subtitle} size="xlarge" onClose={() => setModal(null)}>
      <div className="git-modal-body">
        <GitPanel />
      </div>
    </ModalShell>
  );
}

function McpModal() {
  const { t, tp } = useI18n();
  const state = useApp((s) => s.mcpState);
  const loading = useApp((s) => s.mcpLoading);
  const setModal = useApp((s) => s.setModal);
  const servers = state?.servers || [];
  const connected = servers.filter((server) => server.status === "connected").length;
  const subtitle = !state
    ? loading
      ? t("modal.mcpChecking")
      : t("modal.mcpSubtitle")
    : `${tp("modal.mcpServers", servers.length)} · ${t("modal.mcpConnected", { count: connected })}${state.hasProjectConfig ? ` · ${state.projectTrusted ? t("modal.mcpProjectTrusted") : t("modal.mcpProjectNeedsTrust")}` : ""}`;
  return (
    <ModalShell title={t("launchpad.mcp")} subtitle={subtitle} size="xlarge" onClose={() => setModal(null)}>
      <div className="mcp-modal-body">
        <McpPanel />
      </div>
    </ModalShell>
  );
}

function DiagnosticsModal() {
  const { t, tp } = useI18n();
  const state = useApp((s) => s.lspState);
  const setModal = useApp((s) => s.setModal);
  const availableServers = state ? state.servers.filter((s) => s.availability === "available").length : 0;
  const subtitle = !state
    ? t("settings.v3.extensions.lspDiagnostics")
    : `${tp("topbar.errorCount", state.errors)} · ${tp("topbar.warningCount", state.warnings)} · ${tp("modal.serversAvailable", availableServers)}`;
  return (
    <ModalShell title={t("topbar.diagnostics")} subtitle={subtitle} size="xlarge" onClose={() => setModal(null)}>
      <div className="diagnostics-modal-body">
        <DiagnosticsPanel />
      </div>
    </ModalShell>
  );
}

function SkillsModal() {
  const { t, tp } = useI18n();
  const state = useApp((s) => s.skillsState);
  const setModal = useApp((s) => s.setModal);
  const skills = state?.skills || [];
  const active = skills.filter((skill) => skill.enabled && skill.status === "ok").length;
  const subtitle = !state
    ? t("modal.agentSkills")
    : `${tp("plugins.skillCount", skills.length)} · ${t("modal.activeCount", { count: active })}`;
  return (
    <ModalShell title={t("launchpad.skills")} subtitle={subtitle} size="xlarge" onClose={() => setModal(null)}>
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
    case "chatHistory":
      return <ChatHistoryModal />;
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

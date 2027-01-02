import React, { useState } from "react";
import {
  IconAppWindow,
  IconCode,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconFolder,
  IconMap,
  IconMessageCircleQuestion,
  IconGitBranch,
  IconHistory,
  IconMessages,
  IconWorld,
  IconSitemap,
  IconTerminal2,
  IconStethoscope,
  IconSearch,
  IconInbox,
  IconBook2,
  IconHelp,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { basenameOf, formatNumber, homeShorten } from "../lib/format";
import { ContextRing } from "./ContextRing";
import { MoreMenu } from "./MoreMenu";
import { FocusHud } from "./FocusCoach";
import { useI18n } from "../lib/i18n";

export function TopBar() {
  const { t, tp } = useI18n();
  const cwd = useApp((s) => s.cwd);
  const inboxOpen = useApp((s) => s.inboxCounts.open);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const setSidebarOpen = useApp((s) => s.setSidebarOpen);
  const planState = useApp((s) => s.planState);
  const agentMode = planState.mode || (planState.active ? "plan" : "build");
  const setModal = useApp((s) => s.setModal);
  const ideOpen = useApp((s) => s.ideOpen);
  const openIde = useApp((s) => s.openIde);
  const pushToast = useApp((s) => s.pushToast);
  const [openingIdeWindow, setOpeningIdeWindow] = useState(false);
  const appInfo = useApp((s) => s.appInfo);
  const gitInfo = useApp((s) => s.gitInfo);
  const terminalOpen = useApp((s) => s.terminalOpen);
  const toggleTerminal = useApp((s) => s.toggleTerminal);
  const browserOpen = useApp((s) => s.browserOpen);
  const toggleBrowser = useApp((s) => s.toggleBrowser);
  const swarmGroups = useApp((s) => s.swarmGroups);
  const lspState = useApp((s) => s.lspState);
  const diagErrors = lspState?.errors || 0;
  const diagWarnings = lspState?.warnings || 0;
  const swampRunningGroups = swarmGroups.filter((group) => group.status === "running");
  const swarmActiveAgents = swampRunningGroups.reduce(
    (sum, group) => sum + group.agents.filter((agent) => agent.status === "running" || agent.status === "queued").length,
    0,
  );

  const gitBranch = gitInfo?.isRepo ? (gitInfo.detached ? "HEAD" : gitInfo.branch) : "Git";
  const gitDirty = Boolean(gitInfo?.isRepo && gitInfo.changedCount > 0);
  const gitAdditions = Math.max(0, gitInfo?.insertions ?? gitInfo?.stats?.additions ?? 0);
  const gitDeletions = Math.max(0, gitInfo?.deletions ?? gitInfo?.stats?.deletions ?? 0);
  const gitHasLineTotals = Boolean(gitDirty && (gitAdditions > 0 || gitDeletions > 0));
  const gitDetail = gitInfo?.isRepo
    ? gitDirty
      ? t("topbar.gitChanged", {
          files: tp("topbar.changedFiles", gitInfo.changedCount),
          diff: gitHasLineTotals
            ? t("topbar.gitDiff", { additions: formatNumber(gitAdditions), deletions: formatNumber(gitDeletions) })
            : "",
        })
      : t("topbar.gitClean")
    : "";
  const gitTitle = gitInfo?.isRepo
    ? t("topbar.gitTitle", { branch: gitBranch, detail: gitDetail })
    : t("topbar.gitOpenRepo");
  const ideWindowAvailable = typeof window !== "undefined" && typeof window.piDesktop?.ide?.openWindow === "function";
  const ideOpenTitle = cwd ? t("ide.open") : `${t("ide.open")} · ${t("ide.noWorkspace")}`;
  const ideWindowTitle = cwd ? t("ide.detachedOpen") : `${t("ide.detachedOpen")} · ${t("ide.noWorkspace")}`;

  const openIdeWindow = async () => {
    const workspaceRoot = cwd;
    if (!workspaceRoot || openingIdeWindow) return;
    const openWindow = window.piDesktop?.ide?.openWindow;
    if (typeof openWindow !== "function") return;
    setOpeningIdeWindow(true);
    try {
      await openWindow({ workspaceRoot });
      pushToast(t("ide.detachedOpened"), "info");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      pushToast(`${t("ide.detachedOpen")}: ${message}`, "error");
    } finally {
      setOpeningIdeWindow(false);
    }
  };

  return (
    <div className="topbar">
      <div className="topbar-left">
        <button
          className="icon-btn"
          onClick={() => setSidebarOpen(!sidebarOpen)}
          title={sidebarOpen ? t("topbar.hideSidebar") : t("topbar.showSidebar")}
          aria-label={t("topbar.toggleSidebar")}
        >
          {sidebarOpen ? <IconLayoutSidebarLeftCollapse size={18} /> : <IconLayoutSidebarLeftExpand size={18} />}
        </button>
        <span className="topbar-workspace" title={cwd}>
          <IconFolder size={14} />
          <span>{basenameOf(cwd)}</span>
          <small>{homeShorten(cwd, appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, ""))}</small>
        </span>
        {agentMode !== "build" && (
          <span
            className="topbar-mode"
            title={agentMode === "ask" ? t("topbar.askModeTitle") : t("topbar.planModeTitle")}
          >
            {agentMode === "ask" ? <IconMessageCircleQuestion size={13} /> : <IconMap size={13} />}
            <span>{agentMode === "ask" ? t("topbar.askMode") : t("topbar.planMode")}</span>
          </span>
        )}
      </div>

      <div className="topbar-right">
        {(diagErrors > 0 || diagWarnings > 0) && (
          <button
            className={`topbar-quiet topbar-diagnostics ${diagErrors > 0 ? "is-error" : "is-warning"}`}
            onClick={() => setModal({ kind: "diagnostics" })}
            title={t("topbar.diagnosticsTitle", {
              errors: tp("topbar.errorCount", diagErrors),
              warnings: tp("topbar.warningCount", diagWarnings),
            })}
          >
            <IconStethoscope size={14} />
            <span>{t("topbar.diagnostics")}</span>
            <span className="topbar-diagnostics-count">{diagErrors > 0 ? diagErrors : diagWarnings}</span>
          </button>
        )}
        {swampRunningGroups.length > 0 && (
          <button
            className="topbar-quiet topbar-swarm"
            onClick={() => setModal({ kind: "swarm" })}
            title={t("topbar.swarmTitle", {
              groups: tp("topbar.runningGroups", swampRunningGroups.length),
              agents: tp("topbar.activeAgents", swarmActiveAgents),
            })}
          >
            <IconSitemap size={14} />
            <span>{t("topbar.swarm")}</span>
            <span className="topbar-swarm-count">{swarmActiveAgents}</span>
          </button>
        )}
        <button
          className={`topbar-quiet topbar-git ${gitDirty ? "is-dirty" : ""}`}
          onClick={() => setModal({ kind: "git" })}
          title={gitTitle}
        >
          <IconGitBranch size={14} />
          <span className="topbar-git-label">{gitBranch}</span>
          {gitDirty &&
            (gitHasLineTotals ? (
              <span
                className="topbar-git-stats"
                role="group"
                aria-label={t("topbar.gitDiffAria", {
                  additions: tp("topbar.additions", gitAdditions),
                  deletions: tp("topbar.deletions", gitDeletions),
                })}
                title={t("topbar.gitDiffTitle", {
                  additions: tp("topbar.additions", gitAdditions),
                  deletions: tp("topbar.deletions", gitDeletions),
                })}
              >
                <span className="topbar-git-add">+{gitAdditions}</span>
                <span className="topbar-git-del">-{gitDeletions}</span>
              </span>
            ) : (
              <span className="topbar-git-count">{gitInfo?.changedCount}</span>
            ))}
        </button>
        <button
          className={`icon-btn topbar-browser ${browserOpen ? "is-active" : ""}`}
          onClick={() => toggleBrowser()}
          title={browserOpen ? t("topbar.hideBrowser") : t("topbar.openBrowser")}
          aria-label={t("topbar.toggleBrowser")}
          aria-pressed={browserOpen}
        >
          <IconWorld size={17} />
        </button>
        <button
          className="icon-btn topbar-recall"
          onClick={() => setModal({ kind: "recall" })}
          title={t("topbar.searchAllChatsHint")}
          aria-label={t("topbar.searchAllChats")}
        >
          <IconHistory size={17} />
        </button>
        <button
          className="icon-btn topbar-chat-history"
          onClick={() => setModal({ kind: "chatHistory" })}
          title="Chat history — full transcript and your messages"
          aria-label="Open chat history"
        >
          <IconMessages size={17} />
        </button>
        <button
          className={`topbar-quiet topbar-terminal ${terminalOpen ? "is-active" : ""}`}
          onClick={() => toggleTerminal()}
          title={terminalOpen ? t("topbar.hideTerminal") : t("topbar.openTerminal")}
          aria-pressed={terminalOpen}
        >
          <IconTerminal2 size={14} />
          <span>{t("topbar.terminal")}</span>
        </button>
        <button
          className={`icon-btn topbar-ide-open ${ideOpen ? "is-active" : ""}`}
          onClick={() => openIde()}
          title={ideOpenTitle}
          aria-label={t("ide.open")}
          aria-pressed={ideOpen}
          disabled={!cwd}
        >
          <IconCode size={17} />
        </button>
        <button
          className="icon-btn topbar-ide-window"
          onClick={() => void openIdeWindow()}
          title={ideWindowTitle}
          aria-label={t("ide.detachedOpen")}
          aria-busy={openingIdeWindow || undefined}
          disabled={!cwd || !ideWindowAvailable || openingIdeWindow}
        >
          <IconAppWindow size={17} />
        </button>
        <button
          className="icon-btn topbar-spotlight"
          onClick={() => setModal({ kind: "spotlight" })}
          title={`${t("spotlight.title")} (Ctrl/Cmd+K)`}
          aria-label={t("spotlight.title")}
        >
          <IconSearch size={17} />
        </button>
        <button
          className={`icon-btn topbar-inbox ${inboxOpen > 0 ? "has-items" : ""}`}
          onClick={() => setModal({ kind: "inbox" })}
          title={`${t("inbox.title")}${inboxOpen > 0 ? ` · ${t("inbox.statOpen", { count: inboxOpen })}` : ""}`}
          aria-label={t("inbox.open")}
        >
          <IconInbox size={17} />
          {inboxOpen > 0 && (
            <span className="topbar-inbox-count" aria-hidden="true">
              {inboxOpen > 99 ? "99+" : inboxOpen}
            </span>
          )}
        </button>
        <button
          className="icon-btn topbar-reader"
          onClick={() => setModal({ kind: "reader" })}
          title={`${t("reader.open")} (Ctrl/Cmd+Shift+M)`}
          aria-label={t("reader.open")}
        >
          <IconBook2 size={17} />
        </button>
        <button
          className="icon-btn topbar-help"
          onClick={() => useApp.getState().openHelp()}
          title={`${t("help.title")} (Ctrl/Cmd+Shift+H)`}
          aria-label={t("help.title")}
        >
          <IconHelp size={17} />
        </button>
        <button
          className="context-ring-btn"
          onClick={() => setModal({ kind: "context" })}
          title={t("topbar.openContext")}
          aria-label={t("topbar.openContext")}
        >
          <ContextRing />
        </button>
        <FocusHud />
        <MoreMenu placement="down" buttonClassName="topbar-more-btn" />
      </div>
    </div>
  );
}

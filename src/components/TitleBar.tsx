import React, { useEffect, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowsMaximize,
  IconCheck,
  IconCircleFilled,
  IconDownload,
  IconExternalLink,
  IconMinus,
  IconRefresh,
  IconX,
} from "@tabler/icons-react";
import { useI18n } from "../lib/i18n";
import { isRetryableDownloadError, isUpdateInProgress, type UpdateStatus } from "../lib/updater-spec";
import { APP_CODENAME } from "../lib/help-content";
import { useApp } from "../state/store";
import { LogoMark } from "./LogoMark";
import { cleanLabel } from "../lib/format";
import { Spinner } from "./Spinner";

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function displayVersion(version: string | null | undefined): string {
  const trimmed = String(version || "").trim();
  if (!trimmed) return "";
  return /^v/i.test(trimmed) ? trimmed : `v${trimmed}`;
}

type HeaderUpdateActionKind = "download" | "cancel" | "install" | "release" | "check";

interface HeaderUpdateAction {
  kind: HeaderUpdateActionKind;
  label: string;
  ariaLabel: string;
  title: string;
  icon: React.ReactNode;
  disabled?: boolean;
}

export function TitleBar() {
  const { t } = useI18n();
  const activeTitle = useApp((s) => s.activeTitle);
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const runningToolName = useApp((s) => {
    let name = "";
    for (const tool of Object.values(s.toolExec)) {
      if (tool.status === "running") name = tool.name;
    }
    return name;
  });
  const rpcStatus = useApp((s) => s.rpcStatus);
  const appInfo = useApp((s) => s.appInfo);
  const reloadApp = useApp((s) => s.reloadApp);
  const updateState = useApp((s) => s.updateState);
  const updateActionError = useApp((s) => s.updateActionError);
  const checkForUpdates = useApp((s) => s.checkForUpdates);
  const downloadUpdate = useApp((s) => s.downloadUpdate);
  const cancelUpdate = useApp((s) => s.cancelUpdate);
  const installUpdate = useApp((s) => s.installUpdate);
  const openUpdateRelease = useApp((s) => s.openUpdateRelease);
  const [elapsed, setElapsed] = useState(0);
  const startRef = useRef<number | null>(null);

  useEffect(() => {
    if (!busy) {
      startRef.current = null;
      setElapsed(0);
      return;
    }
    if (startRef.current == null) startRef.current = Date.now();
    const tick = () => setElapsed(Math.floor((Date.now() - (startRef.current ?? Date.now())) / 1000));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [busy]);

  const runningTool = runningToolName ? cleanLabel(runningToolName) : "";

  const statusLabel =
    rpcStatus === "error" || rpcStatus === "exited"
      ? t("titlebar.status.disconnected")
      : busy
        ? t("titlebar.status.working")
        : rpcStatus === "starting"
          ? t("titlebar.status.starting")
          : t("titlebar.status.ready");

  const busyDetail = compacting
    ? t("titlebar.status.compacting")
    : runningTool
      ? t("titlebar.status.running", { tool: runningTool })
      : t("titlebar.status.thinking");
  const statusTitle = busy ? `${busyDetail} · ${formatElapsed(elapsed)}` : statusLabel;

  // ---- Updater state (header version + latest-status indicator) ----
  const rawCurrentVersion = String(updateState?.currentVersion || appInfo?.version || "0.2.0").trim() || "0.2.0";
  const currentVersion = displayVersion(rawCurrentVersion);
  const latestVersion = displayVersion(updateState?.latestVersion);
  const rawStatus: UpdateStatus = updateState?.status || "idle";
  const updaterAvailable = typeof window !== "undefined" && Boolean(window.piDesktop?.updates);
  const updateBusy = isUpdateInProgress(rawStatus);
  const progress = Math.min(100, Math.max(0, Math.round(Number(updateState?.progress) || 0)));
  const hasActionError = Boolean(updateActionError);
  const updateUnavailable = !updaterAvailable || (!updateState && hasActionError);
  const updateDisplayStatus: UpdateStatus | "unavailable" = updateUnavailable
    ? "unavailable"
    : hasActionError && rawStatus !== "error"
      ? "error"
      : rawStatus;
  const updateHasReleaseInfo = Boolean(updateState?.latestVersion);
  const updateErrorText = updateActionError
    ? updateActionError
    : rawStatus === "error"
      ? updateState?.errorCode === "ENO_RELEASE"
        ? t("updates.errorNoRelease")
        : updateState?.errorCode === "E_DEV_BUILD"
          ? t("updates.devBuild")
          : updateState?.errorCode === "E_UNSUPPORTED_PLATFORM"
            ? t("updates.manualRequired")
            : updateState?.errorMessage || t("updates.errorGeneric", { error: updateState?.errorCode || "unknown" })
      : "";

  let updateStatusText: string;
  let updateStatusTitle: string;
  switch (updateDisplayStatus) {
    case "checking":
      updateStatusText = t("updates.headerChecking");
      updateStatusTitle = t("updates.checking");
      break;
    case "up_to_date":
      updateStatusText = t("updates.headerLatest");
      updateStatusTitle = t("updates.upToDate");
      break;
    case "available":
      updateStatusText = latestVersion ? t("updates.headerAvailable", { version: latestVersion }) : t("updates.headerUpdate");
      updateStatusTitle = latestVersion ? t("updates.available", { version: latestVersion }) : t("updates.statusLabel");
      break;
    case "downloading":
      updateStatusText = t("updates.headerDownloading", { percent: progress });
      updateStatusTitle = `${t("updates.downloading")} ${t("updates.percent", { percent: progress })}`;
      break;
    case "verifying":
      updateStatusText = t("updates.headerVerifying");
      updateStatusTitle = t("updates.verifying");
      break;
    case "ready":
      updateStatusText = t("updates.headerReady");
      updateStatusTitle = t("updates.ready");
      break;
    case "installing":
      updateStatusText = t("updates.headerInstalling");
      updateStatusTitle = t("updates.installing");
      break;
    case "error":
      updateStatusText = updateHasReleaseInfo ? t("updates.headerUpdateError") : t("updates.headerError");
      updateStatusTitle = updateErrorText || t("updates.errorStatus");
      break;
    case "unavailable":
      updateStatusText = t("updates.headerUnavailable");
      updateStatusTitle = updateErrorText || t("updates.statusLabel");
      break;
    default:
      updateStatusText = t("updates.headerIdle");
      updateStatusTitle = t("updates.idle");
      break;
  }

  let primaryAction: HeaderUpdateAction | null = null;
  let showCheckButton = false;
  if (updateDisplayStatus === "available") {
    if (updateState?.assetName) {
      primaryAction = {
        kind: "download",
        label: t("updates.headerUpdate"),
        ariaLabel: t("updates.download"),
        title: t("updates.download"),
        icon: <IconDownload size={12} />,
      };
    } else if (updaterAvailable) {
      primaryAction = {
        kind: "release",
        label: t("updates.headerRelease"),
        ariaLabel: t("updates.openRelease"),
        title: t("updates.manualRequired"),
        icon: <IconExternalLink size={12} />,
      };
    }
  } else if (updateDisplayStatus === "downloading" || updateDisplayStatus === "verifying") {
    primaryAction = {
      kind: "cancel",
      label: t("updates.cancel"),
      ariaLabel: t("updates.cancel"),
      title: t("updates.cancel"),
      icon: <IconX size={12} />,
    };
  } else if (updateDisplayStatus === "ready") {
    if (updateState?.canAutoInstall) {
      primaryAction = {
        kind: "install",
        label: t("updates.install"),
        ariaLabel: t("updates.install"),
        title: t("updates.installHint"),
        icon: <IconCheck size={12} />,
      };
    } else if (updaterAvailable) {
      primaryAction = {
        kind: "release",
        label: t("updates.headerRelease"),
        ariaLabel: t("updates.openRelease"),
        title: t("updates.manualRequired"),
        icon: <IconExternalLink size={12} />,
      };
    }
  } else if (updateDisplayStatus === "installing") {
    primaryAction = {
      kind: "install",
      label: t("updates.install"),
      ariaLabel: t("updates.install"),
      title: t("updates.installing"),
      icon: <Spinner size={10} />,
      disabled: true,
    };
  } else if (updateDisplayStatus === "unavailable") {
    if (updaterAvailable) {
      primaryAction = {
        kind: "check",
        label: t("updates.headerRetry"),
        ariaLabel: t("updates.check"),
        title: updateErrorText || t("updates.check"),
        icon: <IconRefresh size={12} />,
      };
    }
  } else if (updateDisplayStatus === "error") {
    if (rawStatus === "error" && isRetryableDownloadError(updateState?.errorCode) && updateState?.assetName) {
      primaryAction = {
        kind: "download",
        label: t("updates.headerRetry"),
        ariaLabel: t("updates.retryDownload"),
        title: updateErrorText || t("updates.retryDownload"),
        icon: <IconRefresh size={12} />,
      };
    } else if (rawStatus === "ready") {
      if (updateState?.canAutoInstall) {
        primaryAction = {
          kind: "install",
          label: t("updates.install"),
          ariaLabel: t("updates.install"),
          title: t("updates.installHint"),
          icon: <IconCheck size={12} />,
        };
      } else if (updaterAvailable) {
        primaryAction = {
          kind: "release",
          label: t("updates.headerRelease"),
          ariaLabel: t("updates.openRelease"),
          title: updateErrorText || t("updates.manualRequired"),
          icon: <IconExternalLink size={12} />,
        };
      }
    } else if (rawStatus === "available" && updateState?.assetName) {
      primaryAction = {
        kind: "download",
        label: t("updates.headerRetry"),
        ariaLabel: t("updates.retryDownload"),
        title: updateErrorText || t("updates.retryDownload"),
        icon: <IconRefresh size={12} />,
      };
    } else if (updateHasReleaseInfo) {
      primaryAction = updaterAvailable
        ? {
            kind: "release",
            label: t("updates.headerRelease"),
            ariaLabel: t("updates.openRelease"),
            title: updateErrorText || t("updates.openRelease"),
            icon: <IconExternalLink size={12} />,
          }
        : null;
    } else if (updaterAvailable) {
      primaryAction = {
        kind: "check",
        label: t("updates.headerRetry"),
        ariaLabel: t("updates.check"),
        title: updateErrorText || t("updates.check"),
        icon: <IconRefresh size={12} />,
      };
    }
  } else if (updateDisplayStatus === "idle" || updateDisplayStatus === "up_to_date" || updateDisplayStatus === "checking") {
    showCheckButton = updaterAvailable;
  }

  const updateCheckDisabled = updateDisplayStatus === "checking";
  const updateStatusAriaLabel = updateErrorText ? `${updateStatusText}: ${updateErrorText}` : undefined;

  const runUpdateAction = (kind: HeaderUpdateActionKind) => {
    if (kind === "download") void downloadUpdate();
    else if (kind === "cancel") void cancelUpdate();
    else if (kind === "install") void installUpdate();
    else if (kind === "release") void openUpdateRelease();
    else void checkForUpdates();
  };

  return (
    <header className="titlebar">
      <div className="titlebar-brand" title="Pi Nook">
        <LogoMark size={28} active={busy} />
        <span className="titlebar-name">Pi Nook</span>
        <span
          className="titlebar-version"
          title={`${t("titlebar.version", { version: rawCurrentVersion })} · ${APP_CODENAME}`}
          dir="ltr"
          data-titlebar-update-version
        >
          {currentVersion}
        </span>
        <span className="titlebar-codename" title={`Pi Nook ${currentVersion} — ${APP_CODENAME}`} dir="ltr">
          {APP_CODENAME}
        </span>
        <div
          className={`titlebar-update${updateDisplayStatus === "error" || updateDisplayStatus === "unavailable" ? " is-error" : ""}`}
          data-titlebar-update
          data-update-status={updateDisplayStatus}
        >
          <span
            className="titlebar-update-status"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            aria-busy={updateBusy}
            aria-label={updateStatusAriaLabel}
            title={updateStatusTitle}
            data-titlebar-update-status-text
          >
            {updateDisplayStatus === "checking" ||
            updateDisplayStatus === "downloading" ||
            updateDisplayStatus === "verifying" ||
            updateDisplayStatus === "installing" ? (
              <Spinner size={10} />
            ) : updateDisplayStatus === "error" || updateDisplayStatus === "unavailable" ? (
              <IconAlertTriangle size={11} className="titlebar-update-icon" />
            ) : (
              <span className="titlebar-update-dot" aria-hidden="true" />
            )}
            <span className="titlebar-update-text">{updateStatusText}</span>
            {updateDisplayStatus === "downloading" || updateDisplayStatus === "verifying" ? (
              <span
                className="titlebar-update-progress"
                role="progressbar"
                aria-label={t("updates.statusLabel")}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress}
                aria-valuetext={t("updates.percent", { percent: progress })}
              >
                <span className="titlebar-update-progress-fill" style={{ width: `${progress}%` }} />
              </span>
            ) : null}
          </span>
          {showCheckButton ? (
            <button
              type="button"
              className="titlebar-update-check"
              onClick={() => void checkForUpdates()}
              disabled={updateCheckDisabled}
              aria-label={t("updates.check")}
              aria-busy={updateCheckDisabled}
              title={t("updates.check")}
              data-titlebar-update-check
            >
              {updateCheckDisabled ? <Spinner size={10} /> : <IconRefresh size={12} />}
            </button>
          ) : null}
          {primaryAction ? (
            <button
              type="button"
              className="titlebar-update-btn"
              onClick={() => {
                if (!primaryAction.disabled) runUpdateAction(primaryAction.kind);
              }}
              disabled={Boolean(primaryAction.disabled)}
              aria-busy={primaryAction.disabled || undefined}
              aria-label={primaryAction.ariaLabel}
              title={primaryAction.title}
              data-titlebar-update-btn
            >
              {primaryAction.icon}
              <span>{primaryAction.label}</span>
            </button>
          ) : null}
        </div>
      </div>
      <div className="titlebar-drag">
        <div className="titlebar-session">
          <span className="titlebar-session-title">{activeTitle}</span>
        </div>
      </div>
      <div className="titlebar-meta">
        <span
          className={`titlebar-status ${busy ? "is-busy" : ""} ${rpcStatus === "error" || rpcStatus === "exited" ? "is-error" : ""}`}
          data-rpc-status={rpcStatus}
          data-busy={busy || compacting ? "true" : "false"}
          title={statusTitle}
        >
          <IconCircleFilled size={7} className="status-dot" />
          <span className="titlebar-status-label">{statusLabel}</span>
          {busy && <span className="titlebar-elapsed">{formatElapsed(elapsed)}</span>}
        </span>
      </div>
      <div className="window-controls">
        <button
          className="window-btn"
          onClick={() => void reloadApp()}
          aria-label={t("titlebar.reloadApp")}
          title={t("titlebar.reloadAppHint")}
        >
          <IconRefresh size={14} />
        </button>
        <button
          className="window-btn"
          onClick={() => void window.piDesktop.window.minimize()}
          aria-label={t("titlebar.minimize")}
          title={t("titlebar.minimize")}
        >
          <IconMinus size={15} />
        </button>
        <button
          className="window-btn"
          onClick={() => void window.piDesktop.window.maximize()}
          aria-label={t("titlebar.maximize")}
          title={t("titlebar.maximize")}
        >
          <IconArrowsMaximize size={13} />
        </button>
        <button
          className="window-btn window-btn-close"
          onClick={() => void window.piDesktop.window.close()}
          aria-label={t("titlebar.close")}
          title={t("titlebar.close")}
        >
          <IconX size={15} />
        </button>
      </div>
    </header>
  );
}

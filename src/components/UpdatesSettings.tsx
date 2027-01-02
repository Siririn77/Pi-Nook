import { useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconCheck,
  IconDownload,
  IconExternalLink,
  IconRefresh,
  IconX,
} from "@tabler/icons-react";
import { useI18n } from "../lib/i18n";
import {
  formatBytes,
  isRetryableDownloadError,
  isRetryableInstallError,
  isUpdateInProgress,
  type UpdateStatus,
} from "../lib/updater-spec";
import { useApp } from "../state/store";
import { ProgressBar, Toggle } from "./ui";

function displayVersion(version: string | null | undefined): string {
  const trimmed = String(version || "").trim();
  if (!trimmed) return "";
  return /^v/i.test(trimmed) ? trimmed : `v${trimmed}`;
}

function formatPublishedDate(value: string | null | undefined, language: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(language || undefined, { dateStyle: "medium" }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function setStoredAutoCheck(value: boolean): void {
  useApp.setState((state) => ({
    prefs: {
      ...(state.prefs || {}),
      updates: { ...(state.prefs?.updates || {}), autoCheck: value },
    },
  }));
}

export function UpdatesSettings({ fallbackVersion = "" }: { fallbackVersion?: string }) {
  const { t, language } = useI18n();
  const updateState = useApp((s) => s.updateState);
  const actionError = useApp((s) => s.updateActionError);
  const refreshUpdates = useApp((s) => s.refreshUpdates);
  const checkForUpdates = useApp((s) => s.checkForUpdates);
  const downloadUpdate = useApp((s) => s.downloadUpdate);
  const cancelUpdate = useApp((s) => s.cancelUpdate);
  const installUpdate = useApp((s) => s.installUpdate);
  const openUpdateRelease = useApp((s) => s.openUpdateRelease);
  const [installPending, setInstallPending] = useState(false);
  const installPendingRef = useRef(false);
  const storedAutoCheck = useApp((s) => Boolean(s.prefs?.updates?.autoCheck));
  const [autoCheck, setAutoCheck] = useState<boolean | null>(null);
  const autoCheckTouchedRef = useRef(false);
  const autoCheckOn = autoCheck ?? storedAutoCheck;
  const toggleAutoCheck = async (next: boolean) => {
    const previous = autoCheckOn;
    autoCheckTouchedRef.current = true;
    setAutoCheck(next);
    setStoredAutoCheck(next);
    try {
      const saved = await window.piDesktop.prefs.update({ updates: { autoCheck: next } });
      const persisted = typeof saved?.updates?.autoCheck === "boolean" ? saved.updates.autoCheck : next;
      setAutoCheck(persisted);
      setStoredAutoCheck(persisted);
    } catch {
      setAutoCheck(previous);
      setStoredAutoCheck(previous);
    }
  };

  // Rehydrate the toggle from prefs.json when the modal reopens so the UI
  // stays in sync even if the store boot snapshot predates a persisted change.
  useEffect(() => {
    let cancelled = false;
    const prefsApi = window.piDesktop?.prefs;
    if (!prefsApi?.get) return () => { cancelled = true; };
    Promise.resolve(prefsApi.get())
      .then((saved) => {
        if (cancelled || autoCheckTouchedRef.current) return;
        const persisted = saved?.updates?.autoCheck;
        if (typeof persisted === "boolean") {
          setAutoCheck(persisted);
          setStoredAutoCheck(persisted);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleInstallClick = async () => {
    if (installPendingRef.current) return;
    installPendingRef.current = true;
    setInstallPending(true);
    try {
      await installUpdate();
    } finally {
      installPendingRef.current = false;
      setInstallPending(false);
    }
  };

  useEffect(() => {
    void refreshUpdates();
  }, [refreshUpdates]);

  const status: UpdateStatus = updateState?.status || "idle";
  const busy = isUpdateInProgress(status);
  const currentVersion = displayVersion(updateState?.currentVersion || fallbackVersion);
  const latestVersion = displayVersion(updateState?.latestVersion);
  const assetName = updateState?.assetName || "";
  const assetSize = updateState?.assetSize || 0;
  const downloadedBytes = updateState?.downloadedBytes || 0;
  const progress = Math.min(100, Math.max(0, Math.round(Number(updateState?.progress) || 0)));
  const published = formatPublishedDate(updateState?.publishedAt, language);
  const hasRelease = Boolean(updateState?.latestVersion);
  const showDetails =
    hasRelease && status !== "idle" && status !== "checking" && status !== "up_to_date" && status !== "error"
      ? true
      : hasRelease && status === "error" && Boolean(updateState?.assetName);
  const showProgress = status === "downloading" || status === "verifying";
  const showCancel = status === "downloading" || status === "verifying";
  const retryableError = status === "error" && Boolean(updateState?.assetName) && isRetryableDownloadError(updateState?.errorCode);
  const showDownload = status === "available" || retryableError;
  const showInstall = status === "ready" && Boolean(updateState?.canAutoInstall);
  const showManualNote =
    Boolean(updateState?.manualRequired) && !busy && (status === "available" || status === "ready");
  const showReleaseButton = Boolean(updateState) && (hasRelease || status === "error");
  const statusErrorText =
    status === "error"
      ? updateState?.errorCode === "ENO_RELEASE"
        ? t("updates.errorNoRelease")
        : updateState?.errorCode === "E_DEV_BUILD"
          ? t("updates.devBuild")
          : updateState?.errorMessage || t("updates.errorGeneric", { error: updateState?.errorCode || "unknown" })
      : "";
  const readyErrorText =
    status === "ready" && isRetryableInstallError(updateState?.errorCode)
      ? updateState.errorMessage || t("updates.errorGeneric", { error: updateState.errorCode || "unknown" })
      : "";
  const errorText = actionError ? actionError : statusErrorText || readyErrorText;
  const macCaveat = (updateState?.platform || "") === "darwin" && (status === "ready" || status === "available");

  const progressText = useMemo(() => {
    const percent = t("updates.percent", { percent: progress });
    const bytes =
      assetSize > 0
        ? t("updates.bytesProgress", { downloaded: formatBytes(downloadedBytes), total: formatBytes(assetSize) })
        : t("updates.bytesUnknown", { downloaded: formatBytes(downloadedBytes) });
    return `${percent} · ${bytes}`;
  }, [assetSize, downloadedBytes, progress, t]);

  let statusText: string;
  switch (status) {
    case "checking":
      statusText = t("updates.checking");
      break;
    case "up_to_date":
      statusText = t("updates.upToDate");
      break;
    case "available":
      statusText = t("updates.available", { version: latestVersion });
      break;
    case "downloading":
      statusText = t("updates.downloading");
      break;
    case "verifying":
      statusText = t("updates.verifying");
      break;
    case "ready":
      statusText = t("updates.ready");
      break;
    case "installing":
      statusText = t("updates.installing");
      break;
    case "error":
      statusText = t("updates.errorStatus");
      break;
    default:
      statusText = t("updates.idle");
      break;
  }

  const assetMeta = assetName
    ? `${assetName}${assetSize > 0 ? ` · ${formatBytes(assetSize)}` : ""}`
    : "";

  return (
    <div className="updates-settings" data-updates-status={status} data-updates-platform={updateState?.platform || ""}>
      <div className="settings-row updates-main-row">
        <div>
          <div className="settings-label">{t("updates.currentVersion")}</div>
          <div className="settings-desc updates-current-line">
            <span className="settings-value-pill updates-version-pill" data-updates-current-version>
              {currentVersion || "Pi Nook"}
            </span>
            <span className="updates-status-text" role="status" aria-live="polite" data-updates-status-text>
              {statusText}
            </span>
          </div>
        </div>
        <div className="settings-actions updates-actions">
          <button
            type="button"
            className="btn btn-primary btn-small updates-check-btn"
            onClick={() => void checkForUpdates()}
            disabled={busy}
            aria-busy={status === "checking"}
            aria-label={t("updates.check")}
          >
            <IconRefresh size={14} /> {status === "checking" ? t("updates.checkingButton") : t("updates.check")}
          </button>
        </div>
      </div>

      <div className="settings-row updates-autocheck-row">
        <div>
          <div className="settings-label" id="updates-autocheck-label">
            {t("updates.autoCheck")}
          </div>
          <div className="settings-desc" id="updates-autocheck-hint">
            {t("updates.autoCheckHint")}
          </div>
        </div>
        <div className="settings-actions updates-actions">
          <Toggle
            checked={autoCheckOn}
            onChange={(next) => void toggleAutoCheck(next)}
            aria-labelledby="updates-autocheck-label"
            aria-describedby="updates-autocheck-hint"
            data-updates-autocheck
          />
        </div>
      </div>

      {errorText ? (
        <div className="settings-row updates-error-row" role="alert">
          <div className="updates-error">
            <IconAlertTriangle size={15} />
            <span>{errorText}</span>
          </div>
        </div>
      ) : null}

      {showDetails ? (
        <div className="updates-release" data-updates-release>
          <div className="updates-release-head">
            <div className="updates-release-copy">
              <div className="updates-release-name">
                {updateState?.releaseName || `Pi Nook ${latestVersion}`}
              </div>
              <div className="updates-release-meta">
                {latestVersion ? <span className="updates-release-version">{latestVersion}</span> : null}
                {published ? <span>{t("updates.published", { date: published })}</span> : null}
                {assetMeta ? <span className="updates-release-asset" title={assetMeta}>{assetMeta}</span> : null}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-small updates-github-btn"
              onClick={() => void openUpdateRelease()}
            >
              <IconExternalLink size={14} /> {t("updates.viewOnGitHub")}
            </button>
          </div>
          {updateState?.notes ? (
            <div className="updates-notes">
              <div className="updates-notes-title">{t("updates.releaseNotes")}</div>
              <div className="updates-notes-body">{updateState.notes}</div>
            </div>
          ) : null}
        </div>
      ) : null}

      {showProgress ? (
        <div className="updates-progress" data-updates-progress>
          <div className="updates-progress-head">
            <span>{status === "verifying" ? t("updates.verifying") : t("updates.downloading")}</span>
            <span className="updates-progress-value" data-updates-progress-value>
              {progressText}
            </span>
          </div>
          <ProgressBar
            bare
            barAs="span"
            className="updates-progress-track"
            barClassName={`updates-progress-fill${status === "verifying" ? " is-verifying" : ""}`}
            value={progress}
            role="progressbar"
            aria-label={t("updates.statusLabel")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
            aria-valuetext={progressText}
          />
        </div>
      ) : null}

      {(showDownload || showInstall || showCancel || showReleaseButton || showManualNote || macCaveat) && (
        <div className="settings-row updates-action-row">
          <div className="updates-action-copy">
            {status === "ready" && showInstall ? (
              <>
                <div className="settings-label">{t("updates.ready")}</div>
                <div className="settings-desc">{t("updates.installHint")}</div>
              </>
            ) : null}
            {showManualNote ? (
              <div className="updates-manual-note">
                <IconAlertTriangle size={14} />
                <span>{t("updates.manualRequired")}</span>
              </div>
            ) : null}
            {macCaveat ? <div className="updates-caveat">{t("updates.macGatekeeper")}</div> : null}
          </div>
          <div className="settings-actions updates-actions">
            {showCancel ? (
              <button
                type="button"
                className="btn btn-ghost btn-small updates-cancel-btn"
                onClick={() => void cancelUpdate()}
              >
                <IconX size={14} /> {t("updates.cancel")}
              </button>
            ) : null}
            {showDownload ? (
              <button
                type="button"
                className="btn btn-primary btn-small updates-download-btn"
                onClick={() => void downloadUpdate()}
              >
                <IconDownload size={14} /> {retryableError ? t("updates.retryDownload") : t("updates.download")}
              </button>
            ) : null}
            {showInstall ? (
              <button
                type="button"
                className="btn btn-primary btn-small updates-install-btn"
                onClick={() => void handleInstallClick()}
                disabled={installPending}
                aria-busy={installPending}
                data-updates-install-pending={installPending ? "true" : "false"}
              >
                <IconCheck size={14} /> {t("updates.install")}
              </button>
            ) : null}
            {showReleaseButton ? (
              <button
                type="button"
                className="btn btn-ghost btn-small updates-release-btn"
                onClick={() => void openUpdateRelease()}
              >
                <IconExternalLink size={14} /> {t("updates.openRelease")}
              </button>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

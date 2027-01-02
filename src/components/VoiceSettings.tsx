import React, { useEffect, useMemo, useState } from "react";
import {
  IconAlertTriangle,
  IconCheck,
  IconCpu,
  IconDownload,
  IconExternalLink,
  IconMicrophone,
  IconRefresh,
  IconShieldLock,
  IconWorld,
} from "@tabler/icons-react";
import { HarnessSelect, type HarnessSelectOption } from "./HarnessSelect";
import { useI18n } from "../lib/i18n";
import { useApp } from "../state/store";
import type { SttConfig, SttProvider } from "../types";

const PROVIDER_OPTIONS: Array<{ value: SttProvider; labelKey: string }> = [
  { value: "auto", labelKey: "voice.provider.auto" },
  { value: "telegram-tinyasr", labelKey: "voice.provider.tinyasr" },
  { value: "whisper-cpp", labelKey: "voice.provider.whisper" },
];

const LANGUAGE_OPTIONS: Array<{ value: string; label: string; labelKey?: string }> = [
  { value: "auto", label: "Auto detect", labelKey: "voice.language.auto" },
  { value: "en", label: "English" },
  { value: "ru", label: "Русский" },
  { value: "es", label: "Español" },
  { value: "fr", label: "Français" },
  { value: "de", label: "Deutsch" },
  { value: "pt", label: "Português" },
  { value: "zh", label: "中文" },
  { value: "hi", label: "हिन्दी" },
  { value: "bn", label: "বাংলা" },
  { value: "ar", label: "العربية" },
  { value: "ur", label: "اردو" },
  { value: "id", label: "Bahasa Indonesia" },
];

const MODEL_PACK_RE = /^[a-z0-9][a-z0-9-]{0,31}\.tzf\.gz$/;
const DEFAULT_MODEL_PACK = "en-ru-uk.tzf.gz";
const MAX_PATH_CHARS = 1024;
const TINYASR_SOURCE_URL = "https://github.com/dkaraush/tinyasr";
const TINYASR_MODEL_REPO_URL = "https://huggingface.co/TelegramMessenger/TinyASR";

// New one-click install copy. Kept here until the strings are added to the 12
// built-in locale packs (keys: voice.tinyasr.install*).
const INSTALL_COPY: Record<"en" | "ru", Record<string, string>> = {
  en: {
    install: "Download TinyASR",
    installing: "Installing TinyASR…",
    starting: "Preparing local install…",
    stepBinary: "Downloading the official TinyASR runtime…",
    stepHelpers: "Downloading TinyASR helper models…",
    stepModel: "Downloading model pack {pack}…",
    stepConfigure: "Configuring Pi Nook to use TinyASR locally…",
    installed: "TinyASR installed locally — {path} (model {pack})",
    failed: "TinyASR install failed: {error}",
    hint: "One click downloads the official TinyASR runtime and model pack into Pi Nook's local config. Audio is never uploaded.",
  },
  ru: {
    install: "Скачать TinyASR",
    installing: "Установка TinyASR…",
    starting: "Подготовка локальной установки…",
    stepBinary: "Загрузка официального рантайма TinyASR…",
    stepHelpers: "Загрузка вспомогательных моделей TinyASR…",
    stepModel: "Загрузка пакета модели {pack}…",
    stepConfigure: "Настройка Pi Nook для локального TinyASR…",
    installed: "TinyASR установлен локально — {path} (модель {pack})",
    failed: "Не удалось установить TinyASR: {error}",
    hint: "Одно нажатие скачивает официальный рантайм TinyASR и пакет модели в локальную конфигурацию Pi Nook. Аудио никуда не загружается.",
  },
};

function fillCopy(template: string, vars: Record<string, string> = {}): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => (Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : match));
}

function sanitizeError(value: unknown): string {
  return String(value ?? "")
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

export type LocalPathPlatform = "posix" | "win32";

function detectRendererPathPlatform(): LocalPathPlatform {
  const nav = typeof navigator !== "undefined" ? (navigator as unknown as { platform?: string; userAgent?: string; userAgentData?: { platform?: string } }) : undefined;
  const hint = String(nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || "");
  return /win/i.test(hint) ? "win32" : "posix";
}

/**
 * Renderer mirror of the backend absolute-path check. Accepts POSIX root paths
 * on POSIX and Windows drive (`C:\...`), UNC (`\\server\share`) or rooted
 * paths on Windows, while rejecting URLs, NUL, parent segments and oversize input.
 */
export function isAbsoluteLocalPathForPlatform(
  value: string,
  platform: LocalPathPlatform = detectRendererPathPlatform(),
): boolean {
  const raw = String(value ?? "").trim();
  if (!raw || raw.length > MAX_PATH_CHARS || raw.includes("\0")) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) return false;
  if (raw.split(/[\\/]+/).includes("..")) return false;
  if (platform === "win32") {
    const isDrive = /^[A-Za-z]:[\\/]/.test(raw);
    const isUnc = /^\\\\[^\\/]+[\\/][^\\/]+/.test(raw);
    const isRooted = raw.startsWith("/") || raw.startsWith("\\");
    return isDrive || isUnc || isRooted;
  }
  return raw.startsWith("/");
}

export function pathError(value: string, platform: LocalPathPlatform = detectRendererPathPlatform()): string | null {
  const raw = value.trim();
  if (!raw) return null;
  return isAbsoluteLocalPathForPlatform(raw, platform) ? null : "path";
}

function StatusPill({
  tone,
  text,
  attr,
}: {
  tone: "ok" | "missing" | "neutral";
  text: string;
  attr: string;
}) {
  return (
    <span className={`voice-status-pill ${tone === "ok" ? "is-ok" : tone === "missing" ? "is-missing" : ""}`.trim()} data-stt-pill={attr}>
      {tone === "ok" ? <IconCheck size={12} aria-hidden="true" /> : tone === "missing" ? <IconAlertTriangle size={12} aria-hidden="true" /> : null}
      <span>{text}</span>
    </span>
  );
}

export function VoiceSettings() {
  const { t, language: uiLanguage } = useI18n();
  const installCopy = INSTALL_COPY[uiLanguage === "ru" ? "ru" : "en"];
  const sttStatus = useApp((s) => s.sttStatus);
  const sttConfig = useApp((s) => s.sttConfig);
  const sttLoading = useApp((s) => s.sttLoading);
  const sttSaving = useApp((s) => s.sttSaving);
  const sttDownloading = useApp((s) => s.sttDownloading);
  const sttInstallStep = useApp((s) => s.sttInstallStep);
  const loadSttStatus = useApp((s) => s.loadSttStatus);
  const loadSttConfig = useApp((s) => s.loadSttConfig);
  const saveSttConfig = useApp((s) => s.saveSttConfig);
  const downloadSttModel = useApp((s) => s.downloadSttModel);
  const installSttTinyasr = useApp((s) => s.installSttTinyasr);

  const [provider, setProvider] = useState<SttProvider>("auto");
  const [fallbackEnabled, setFallbackEnabled] = useState(true);
  const [language, setLanguage] = useState("auto");
  const [autoSend, setAutoSend] = useState(false);
  const [tinyBin, setTinyBin] = useState("");
  const [tinyModelDir, setTinyModelDir] = useState("");
  const [tinyPack, setTinyPack] = useState("");
  const [whisperBin, setWhisperBin] = useState("");
  const [whisperModel, setWhisperModel] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const [saveError, setSaveError] = useState(false);
  const [downloadMessage, setDownloadMessage] = useState("");
  const [downloadError, setDownloadError] = useState(false);
  const [installBusy, setInstallBusy] = useState(false);
  const [testMessage, setTestMessage] = useState("");
  const [testError, setTestError] = useState(false);

  useEffect(() => {
    if (!sttConfig) void loadSttConfig();
    void loadSttStatus();
  }, [loadSttConfig, loadSttStatus]);

  useEffect(() => {
    if (!sttConfig) return;
    setProvider(sttConfig.provider || "auto");
    setFallbackEnabled(sttConfig.fallbackEnabled !== false);
    setLanguage(sttConfig.language || "auto");
    setAutoSend(sttConfig.autoSend === true);
    setTinyBin(sttConfig.tinyasr?.binPath || "");
    setTinyModelDir(sttConfig.tinyasr?.modelDir || "");
    setTinyPack(sttConfig.tinyasr?.modelPack || "");
    setWhisperBin(sttConfig.whisper?.binPath || "");
    setWhisperModel(sttConfig.whisper?.modelPath || "");
  }, [sttConfig]);

  const tinyStatus = sttStatus?.tinyasr || null;
  const whisperStatus = sttStatus?.whisper || null;
  const installedModels = tinyStatus?.installedModels || [];
  const modelsDir = tinyStatus?.modelDir || sttStatus?.modelsDir || "";
  const anyAvailable = Boolean(tinyStatus?.available || whisperStatus?.available);

  const errors = useMemo(() => {
    return {
      tinyBin: pathError(tinyBin) ? t("voice.error.path") : null,
      tinyModelDir: pathError(tinyModelDir) ? t("voice.error.path") : null,
      tinyPack: tinyPack.trim() && !MODEL_PACK_RE.test(tinyPack.trim()) ? t("voice.error.pack") : null,
      whisperBin: pathError(whisperBin) ? t("voice.error.path") : null,
      whisperModel: pathError(whisperModel) ? t("voice.error.path") : null,
    };
  }, [tinyBin, tinyModelDir, tinyPack, whisperBin, whisperModel, t]);
  const hasErrors = Boolean(errors.tinyBin || errors.tinyModelDir || errors.tinyPack || errors.whisperBin || errors.whisperModel);

  const providerOptions: HarnessSelectOption[] = useMemo(
    () => PROVIDER_OPTIONS.map((option) => ({ value: option.value, label: t(option.labelKey) })),
    [t],
  );
  const languageOptions: HarnessSelectOption[] = useMemo(
    () => LANGUAGE_OPTIONS.map((option) => ({ value: option.value, label: option.labelKey ? t(option.labelKey) : option.label })),
    [t],
  );

  const handleSave = async () => {
    if (hasErrors) return;
    setSaveMessage("");
    setSaveError(false);
    const config: SttConfig = {
      version: 1,
      provider,
      fallbackEnabled,
      language,
      autoSend,
      tinyasr: {
        ...(tinyBin.trim() ? { binPath: tinyBin.trim() } : {}),
        ...(tinyModelDir.trim() ? { modelDir: tinyModelDir.trim() } : {}),
        ...(tinyPack.trim() ? { modelPack: tinyPack.trim() } : {}),
      },
      whisper: {
        ...(whisperBin.trim() ? { binPath: whisperBin.trim() } : {}),
        ...(whisperModel.trim() ? { modelPath: whisperModel.trim() } : {}),
      },
    };
    const saved = await saveSttConfig(config);
    const err = sanitizeError(useApp.getState().sttError || "");
    if (saved) {
      setSaveMessage(t("voice.saved"));
      setSaveError(false);
      setTestMessage("");
    } else {
      setSaveMessage(t("voice.error.save", { error: err || "local save failed" }));
      setSaveError(true);
    }
  };

  const handleInstall = async () => {
    const pack = tinyPack.trim();
    if (errors.tinyPack) return;
    setInstallBusy(true);
    setDownloadMessage("");
    setDownloadError(false);
    setTestMessage("");
    try {
      const result = await installSttTinyasr(pack || undefined);
      if (result.ok === true) {
        const installedPath = result.binaryPath || result.filePath;
        setDownloadMessage(fillCopy(installCopy.installed, { path: installedPath, pack: result.pack }));
        setDownloadError(false);
      } else {
        setDownloadMessage(fillCopy(installCopy.failed, { error: sanitizeError(result.error) || "local install failed" }));
        setDownloadError(true);
      }
    } finally {
      setInstallBusy(false);
    }
  };

  const installStepText = (() => {
    if (!installBusy && !sttInstallStep) return "";
    const pack = tinyPack.trim() || DEFAULT_MODEL_PACK;
    if (sttInstallStep === "binary") return fillCopy(installCopy.stepBinary);
    if (sttInstallStep === "helpers") return fillCopy(installCopy.stepHelpers);
    if (sttInstallStep === "model") return fillCopy(installCopy.stepModel, { pack });
    if (sttInstallStep === "configure") return fillCopy(installCopy.stepConfigure);
    return installBusy ? fillCopy(installCopy.starting) : "";
  })();

  const handleDownload = async () => {
    const pack = tinyPack.trim();
    if (!pack || errors.tinyPack) return;
    setDownloadMessage(t("voice.tinyasr.downloading", { pack }));
    setDownloadError(false);
    const result = await downloadSttModel(pack);
    if (result.ok === true) {
      const status = useApp.getState().sttStatus;
      const packs = status?.tinyasr?.installedModels || [result.pack];
      setDownloadMessage(t("voice.tinyasr.modelsDetected", { packs: packs.join(", ") }));
      setDownloadError(false);
    } else {
      const failed = result as { ok: false; error?: string };
      setDownloadMessage(t("voice.error.download", { error: sanitizeError(failed.error) || "local download failed" }));
      setDownloadError(true);
    }
  };

  const handleTest = async () => {
    setTestMessage("");
    setTestError(false);
    const status = await loadSttStatus();
    const active = status?.activeChain || [];
    if (active.length > 0) {
      const names = active.map((item) => (item === "telegram-tinyasr" ? "Telegram TinyASR" : "whisper.cpp")).join(" → ");
      setTestMessage(t("voice.testReady", { provider: names }));
      setTestError(false);
    } else {
      setTestMessage(t("voice.testUnavailable"));
      setTestError(true);
    }
  };

  const openLink = (url: string) => {
    try {
      void window.piDesktop?.openExternal?.(url);
    } catch {
      // external link failures must not break Settings
    }
  };

  const readyText = anyAvailable ? t("voice.status.ready") : t("voice.status.unavailable");

  return (
    <div
      className="voice-settings"
      data-stt-ready={anyAvailable ? "true" : "false"}
      data-auto-send={autoSend ? "true" : "false"}
    >
      <section className="settings-section voice-section" data-settings-section="dictation" tabIndex={-1}>
        <div className="settings-section-head">
          <div className="settings-section-title">{t("settings.v3.section.voice.dictation")}</div>
          <div className="settings-section-subtitle">{t("settings.v3.sectionDesc.voice.dictation")}</div>
        </div>

        <div className="voice-hero">
          <div className="voice-hero-head">
            <div className="voice-hero-icon" aria-hidden="true">
              <IconMicrophone size={20} />
            </div>
            <div className="voice-hero-heading">
              <h3 className="voice-hero-title">{t("voice.heroTitle")}</h3>
              <p className="voice-hero-desc">{t("voice.heroDesc")}</p>
            </div>
            <span className="voice-local-pill">
              <IconShieldLock size={12} aria-hidden="true" />
              {t("voice.localOnlyPill")}
            </span>
          </div>
          <div className="voice-no-cloud" data-voice-no-cloud="true">
            {t("voice.noCloudNote")}
          </div>
        </div>

        <div className="voice-privacy-note" data-voice-privacy="true">
          <div className="voice-privacy-head">
            <IconShieldLock size={14} aria-hidden="true" />
            <span>{t("voice.privacy.title")}</span>
          </div>
          <p className="voice-privacy-text">{t("voice.privacy.note")}</p>
          <p className="voice-privacy-sub">{t("voice.privacy.mic")}</p>
        </div>

        <div className="voice-behavior-card">
          <div className="voice-row">
            <div className="voice-row-label">
              <div className="settings-label">{t("voice.autoSend.label")}</div>
              <div className="settings-desc">{t("voice.autoSend.desc")}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoSend}
              aria-label={t("voice.autoSend.label")}
              className={`toggle voice-toggle ${autoSend ? "is-on" : ""}`.trim()}
              data-voice-toggle="auto-send"
              onClick={() => {
                setAutoSend((value) => !value);
                setSaveMessage("");
              }}
            >
              <span />
            </button>
          </div>

          <div className="voice-row">
            <div className="voice-row-label">
              <div className="settings-label">{t("voice.language.label")}</div>
              <div className="settings-desc">{t("voice.chain.desc")}</div>
            </div>
            <HarnessSelect
              value={language}
              options={languageOptions}
              onChange={(value) => {
                setLanguage(value);
                setSaveMessage("");
              }}
              ariaLabel={t("voice.language.label")}
              className="voice-language-select"
              menuLabel={t("voice.language.label")}
            />
          </div>

          <div className="voice-row">
            <div className="voice-row-label">
              <div className="settings-label">{t("voice.provider.label")}</div>
              <div className="settings-desc">{t("voice.chain.title")}</div>
            </div>
            <HarnessSelect
              value={provider}
              options={providerOptions}
              onChange={(value) => {
                setProvider(value as SttProvider);
                setSaveMessage("");
              }}
              ariaLabel={t("voice.provider.label")}
              className="voice-provider-select"
              menuLabel={t("voice.provider.label")}
            />
          </div>

          <div className="voice-row">
            <div className="voice-row-label">
              <div className="settings-label">{t("voice.fallback.label")}</div>
              <div className="settings-desc">{t("voice.fallback.desc")}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={fallbackEnabled}
              aria-label={t("voice.fallback.label")}
              className={`toggle voice-toggle ${fallbackEnabled ? "is-on" : ""}`.trim()}
              data-voice-toggle="fallback"
              onClick={() => {
                setFallbackEnabled((value) => !value);
                setSaveMessage("");
              }}
            >
              <span />
            </button>
          </div>

          <div className="voice-chain" data-voice-chain="true">
            <span className="voice-chain-node">Telegram TinyASR</span>
            <span className="voice-chain-arrow" aria-hidden="true">
              →
            </span>
            <span className="voice-chain-node">local whisper.cpp</span>
            <span className="voice-chain-note">{t("voice.chain.desc")}</span>
          </div>
        </div>
      </section>

      <section className="settings-section voice-section" data-settings-section="stt" tabIndex={-1}>
        <div className="settings-section-head">
          <div className="settings-section-title">{t("settings.v3.section.voice.stt")}</div>
          <div className="settings-section-subtitle">{t("settings.v3.sectionDesc.voice.stt")}</div>
        </div>

        <div className="voice-provider-grid">
          <div className="voice-provider-card" data-provider="telegram-tinyasr" data-voice-provider="tinyasr">
            <div className="voice-card-head">
              <div className="voice-card-icon" aria-hidden="true">
                <IconCpu size={16} />
              </div>
              <div className="voice-card-heading">
                <div className="voice-provider-title">{t("voice.tinyasr.title")}</div>
                <p className="voice-provider-desc">{t("voice.tinyasr.desc")}</p>
              </div>
              <span className="voice-provider-pill">{t("voice.tinyasr.enginePill")}</span>
            </div>

            <div className="voice-status-row">
              <StatusPill
                attr="tinyasr-bin"
                tone={tinyStatus?.binFound ? "ok" : "missing"}
                text={tinyStatus?.binFound ? t("voice.status.found") : t("voice.status.missing")}
              />
              <StatusPill
                attr="tinyasr-model"
                tone={tinyStatus?.modelFound ? "ok" : "missing"}
                text={tinyStatus?.modelFound ? t("voice.status.modelFound") : t("voice.status.modelMissing")}
              />
              <StatusPill attr="tinyasr-state" tone={tinyStatus?.available ? "ok" : "missing"} text={tinyStatus?.available ? readyText : t("voice.status.unavailable")} />
            </div>

            <div className="voice-install-row">
              <button
                type="button"
                className="btn btn-small btn-primary voice-install-btn"
                data-voice-action="download"
                data-voice-install-btn="true"
                disabled={installBusy || Boolean(sttDownloading) || Boolean(errors.tinyPack)}
                onClick={() => void handleInstall()}
              >
                <IconDownload size={14} aria-hidden="true" />
                {installBusy ? installCopy.installing : installCopy.install}
              </button>
              <span className="voice-install-target" data-voice-install-target="true" dir="ltr">
                {tinyPack.trim() || DEFAULT_MODEL_PACK}
              </span>
            </div>
            {installStepText ? (
              <div className="voice-install-status is-busy" data-voice-install-status={sttInstallStep || "starting"} role="status">
                {installStepText}
              </div>
            ) : null}
            <div className="voice-field-hint voice-install-hint" data-voice-install-hint="true">
              {installCopy.hint}
            </div>

            <div className="voice-source-row">
              <button
                type="button"
                className="voice-source-link"
                data-voice-link="source"
                onClick={() => openLink(TINYASR_SOURCE_URL)}
              >
                github.com/dkaraush/tinyasr <IconExternalLink size={11} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="voice-source-link"
                data-voice-link="models"
                onClick={() => openLink(TINYASR_MODEL_REPO_URL)}
              >
                huggingface.co/TelegramMessenger/TinyASR <IconExternalLink size={11} aria-hidden="true" />
              </button>
            </div>

            <div className="voice-field">
              <label className="voice-field-label" htmlFor="voice-tinyasr-bin">
                {t("voice.tinyasr.binLabel")}
              </label>
              <input
                id="voice-tinyasr-bin"
                type="text"
                className="voice-input"
                data-voice-field="tinyasr-bin"
                value={tinyBin}
                placeholder={t("voice.tinyasr.binPlaceholder")}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setTinyBin(event.target.value);
                  setSaveMessage("");
                }}
              />
              {errors.tinyBin ? (
                <div className="voice-inline-error" data-voice-error="tinyasr-bin" role="alert">
                  {errors.tinyBin}
                </div>
              ) : null}
            </div>

            <div className="voice-field">
              <label className="voice-field-label" htmlFor="voice-tinyasr-model-dir">
                {t("voice.tinyasr.modelDirLabel")}
              </label>
              <input
                id="voice-tinyasr-model-dir"
                type="text"
                className="voice-input"
                data-voice-field="tinyasr-model-dir"
                value={tinyModelDir}
                placeholder={modelsDir || t("voice.tinyasr.modelDirPlaceholder")}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setTinyModelDir(event.target.value);
                  setSaveMessage("");
                }}
              />
              {errors.tinyModelDir ? (
                <div className="voice-inline-error" data-voice-error="tinyasr-model-dir" role="alert">
                  {errors.tinyModelDir}
                </div>
              ) : null}
            </div>

            <div className="voice-model-card" data-voice-model-card="tinyasr">
              <div className="voice-model-head">
                <div className="settings-label">{t("voice.tinyasr.modelPackLabel")}</div>
                <span className="voice-model-dir" dir="ltr">
                  {modelsDir}
                </span>
              </div>
              <div className="voice-model-row">
                <input
                  type="text"
                  className="voice-input voice-model-input"
                  data-voice-field="tinyasr-model-pack"
                  aria-label={t("voice.tinyasr.modelPackLabel")}
                  value={tinyPack}
                  placeholder={DEFAULT_MODEL_PACK}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => {
                    setTinyPack(event.target.value);
                    setDownloadMessage("");
                    setSaveMessage("");
                  }}
                />
                <button
                  type="button"
                  className="btn btn-small voice-download-btn"
                  data-voice-action="download-model"
                  disabled={Boolean(sttDownloading) || installBusy || !tinyPack.trim() || Boolean(errors.tinyPack)}
                  onClick={() => void handleDownload()}
                >
                  <IconDownload size={13} aria-hidden="true" />
                  {sttDownloading ? t("voice.tinyasr.downloading", { pack: sttDownloading }) : t("voice.tinyasr.download")}
                </button>
              </div>
              {errors.tinyPack ? (
                <div className="voice-inline-error" data-voice-error="tinyasr-model-pack" role="alert">
                  {errors.tinyPack}
                </div>
              ) : null}
              <div className="voice-model-list" data-voice-models="installed">
                {installedModels.length > 0
                  ? t("voice.tinyasr.modelsDetected", { packs: installedModels.join(", ") })
                  : t("voice.tinyasr.noModels")}
              </div>
              {downloadMessage ? (
                <div
                  className={`voice-download-status ${downloadError ? "is-error" : "is-ok"}`.trim()}
                  data-voice-download-status={downloadError ? "error" : "ok"}
                  role={downloadError ? "alert" : "status"}
                >
                  {downloadMessage}
                </div>
              ) : null}
              <div className="voice-field-hint">{t("voice.tinyasr.downloadHint")}</div>
            </div>

            <div className="voice-field-hint voice-setup-hint" data-voice-setup-hint="tinyasr">
              {t("voice.tinyasr.setupHint")}
            </div>
          </div>

          <div className="voice-provider-card" data-provider="whisper-cpp" data-voice-provider="whisper">
            <div className="voice-card-head">
              <div className="voice-card-icon" aria-hidden="true">
                <IconWorld size={16} />
              </div>
              <div className="voice-card-heading">
                <div className="voice-provider-title">{t("voice.whisper.title")}</div>
                <p className="voice-provider-desc">{t("voice.whisper.desc")}</p>
              </div>
              <span className="voice-provider-pill">{t("voice.tinyasr.enginePill")}</span>
            </div>

            <div className="voice-status-row">
              <StatusPill
                attr="whisper-bin"
                tone={whisperStatus?.binFound ? "ok" : "missing"}
                text={whisperStatus?.binFound ? t("voice.status.found") : t("voice.status.missing")}
              />
              <StatusPill
                attr="whisper-model"
                tone={whisperStatus?.modelFound ? "ok" : "missing"}
                text={whisperStatus?.modelFound ? t("voice.status.modelFound") : t("voice.status.modelMissing")}
              />
              <StatusPill attr="whisper-state" tone={whisperStatus?.available ? "ok" : "missing"} text={whisperStatus?.available ? readyText : t("voice.status.unavailable")} />
            </div>

            <div className="voice-field">
              <label className="voice-field-label" htmlFor="voice-whisper-bin">
                {t("voice.whisper.binLabel")}
              </label>
              <input
                id="voice-whisper-bin"
                type="text"
                className="voice-input"
                data-voice-field="whisper-bin"
                value={whisperBin}
                placeholder={t("voice.whisper.binPlaceholder")}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setWhisperBin(event.target.value);
                  setSaveMessage("");
                }}
              />
              {errors.whisperBin ? (
                <div className="voice-inline-error" data-voice-error="whisper-bin" role="alert">
                  {errors.whisperBin}
                </div>
              ) : null}
            </div>

            <div className="voice-field">
              <label className="voice-field-label" htmlFor="voice-whisper-model">
                {t("voice.whisper.modelLabel")}
              </label>
              <input
                id="voice-whisper-model"
                type="text"
                className="voice-input"
                data-voice-field="whisper-model"
                value={whisperModel}
                placeholder={t("voice.whisper.modelPlaceholder")}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setWhisperModel(event.target.value);
                  setSaveMessage("");
                }}
              />
              {errors.whisperModel ? (
                <div className="voice-inline-error" data-voice-error="whisper-model" role="alert">
                  {errors.whisperModel}
                </div>
              ) : null}
            </div>

            <div className="voice-field-hint">{t("voice.whisper.hint")}</div>
          </div>
        </div>

        <div className="voice-actions">
          <button
            type="button"
            className="btn btn-small btn-primary voice-save-btn"
            data-voice-action="save"
            disabled={sttSaving || hasErrors}
            onClick={() => void handleSave()}
          >
            {sttSaving ? t("voice.saving") : t("voice.save")}
          </button>
          <button
            type="button"
            className="btn btn-small voice-refresh-btn"
            data-voice-action="refresh"
            disabled={sttLoading}
            onClick={() => void loadSttStatus()}
          >
            <IconRefresh size={13} aria-hidden="true" />
            {t("voice.refresh")}
          </button>
          <button
            type="button"
            className="btn btn-small voice-test-btn"
            data-voice-action="test"
            disabled={!anyAvailable || sttLoading}
            title={anyAvailable ? t("voice.test") : t("voice.testUnavailable")}
            onClick={() => void handleTest()}
          >
            {t("voice.test")}
          </button>
          {saveMessage ? (
            <span
              className={`voice-save-status ${saveError ? "is-error" : "is-ok"}`.trim()}
              data-voice-save-status={saveError ? "error" : "ok"}
              role={saveError ? "alert" : "status"}
            >
              {saveMessage}
            </span>
          ) : null}
          {testMessage ? (
            <span
              className={`voice-test-status ${testError ? "is-error" : "is-ok"}`.trim()}
              data-voice-test-status={testError ? "error" : "ok"}
              role={testError ? "alert" : "status"}
            >
              {testMessage}
            </span>
          ) : null}
        </div>
      </section>

      <section className="settings-section voice-section" data-settings-section="read-aloud" tabIndex={-1}>
        <div className="settings-section-head">
          <div className="settings-section-title">{t("voice.readAloud.title")}</div>
          <div className="settings-section-subtitle">{t("settings.v3.sectionDesc.voice.read-aloud")}</div>
        </div>
        <div className="voice-readaloud-note" data-voice-readaloud="true">
          {t("voice.readAloud.note")}
        </div>
      </section>
    </div>
  );
}

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconAdjustments,
  IconBook2,
  IconCpu,
  IconDownload,
  IconExternalLink,
  IconFolder,
  IconFolderOpen,
  IconPlugConnected,
  IconServer,
  IconSettings,
  IconSparkles,
  IconStethoscope,
  IconShieldLock,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import type { SettingsCategory } from "../types";
import { ModalShell } from "./ModalShell";
import { BrowserSettingsSection } from "./BrowserSettingsSection";
import { PermissionsSettings } from "./PermissionsSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { LanguageSettings } from "./LanguageSettings";
import { PluginsSettings } from "./PluginsSettings";
import { useI18n } from "../lib/i18n";
import { homeShorten } from "../lib/format";

const CATEGORIES: Array<{ id: SettingsCategory; labelKey: string; label: string; icon: React.ReactNode }> = [
  { id: "general", labelKey: "settings.category.general", label: "General", icon: <IconAdjustments size={16} /> },
  { id: "permissions", labelKey: "settings.category.permissions", label: "Permissions & Sandbox", icon: <IconShieldLock size={16} /> },
  { id: "models", labelKey: "settings.category.models", label: "Models & Providers", icon: <IconCpu size={16} /> },
  { id: "integrations", labelKey: "settings.category.integrations", label: "Integrations", icon: <IconPlugConnected size={16} /> },
  { id: "diagnostics", labelKey: "settings.category.diagnostics", label: "Diagnostics", icon: <IconStethoscope size={16} /> },
  { id: "advanced", labelKey: "settings.category.advanced", label: "Advanced", icon: <IconSettings size={16} /> },
];

const CATEGORY_IDS = CATEGORIES.map((item) => item.id);

function isSettingsCategory(value: unknown): value is SettingsCategory {
  return typeof value === "string" && CATEGORY_IDS.includes(value as SettingsCategory);
}

export function SettingsModal() {
  const { t } = useI18n();
  const settings = useApp((s) => s.settings);
  const updateSettings = useApp((s) => s.updateSettings);
  const appInfo = useApp((s) => s.appInfo);
  const setModal = useApp((s) => s.setModal);
  const pushModal = useApp((s) => s.pushModal);
  const importPiSessions = useApp((s) => s.importPiSessions);
  const modal = useApp((s) => s.modal);
  const storedCategory = useApp((s) => s.settingsCategory);
  const setSettingsCategory = useApp((s) => s.setSettingsCategory);
  const model = useApp((s) => s.model);
  const availableModels = useApp((s) => s.availableModels);

  const payload = modal?.kind === "settings" ? modal.payload || {} : {};
  const payloadCategory = payload.category;
  const payloadSection = payload.section;
  const initialCategory: SettingsCategory = isSettingsCategory(payloadCategory)
    ? payloadCategory
    : isSettingsCategory(storedCategory)
      ? storedCategory
      : "general";
  const [category, setCategory] = useState<SettingsCategory>(initialCategory);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [migration, setMigration] = useState<any>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<any>(null);

  const home = appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "");

  useEffect(() => {
    if (isSettingsCategory(payloadCategory)) {
      setCategory(payloadCategory);
      setSettingsCategory(payloadCategory);
    } else if (isSettingsCategory(storedCategory) && storedCategory !== category) {
      setCategory(storedCategory);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payloadCategory]);

  useEffect(() => {
    setSettingsCategory(initialCategory);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (payloadSection !== "plugins" || category !== "integrations") return;
    const timer = window.setTimeout(() => {
      const section = document.querySelector<HTMLElement>(".plugins-section");
      if (!section) return;
      section.scrollIntoView({ block: "start" });
      section.focus({ preventScroll: true });
    }, 90);
    return () => window.clearTimeout(timer);
  }, [payloadSection, category]);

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

  const selectCategory = (next: SettingsCategory, focus = false) => {
    setCategory(next);
    setSettingsCategory(next);
    if (focus) tabRefs.current[next]?.focus();
  };

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: SettingsCategory) => {
    const index = CATEGORY_IDS.indexOf(current);
    let nextIndex = index;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") nextIndex = (index + 1) % CATEGORY_IDS.length;
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") nextIndex = (index - 1 + CATEGORY_IDS.length) % CATEGORY_IDS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = CATEGORY_IDS.length - 1;
    else return;
    event.preventDefault();
    event.stopPropagation();
    selectCategory(CATEGORY_IDS[nextIndex], true);
  };

  const modelLabel = useMemo(() => {
    if (!model?.id) return "No default model yet";
    return `${model.provider ? `${model.provider}/` : ""}${model.id}`;
  }, [model]);

  const runtimeLabel =
    appInfo?.piRuntime === "embedded"
      ? `Embedded Pi Agent ${appInfo?.piVersion || ""}`.trim()
      : appInfo?.piRuntime === "external"
        ? "External pi binary"
        : "Missing";

  return (
    <ModalShell title={t("settings.title")} subtitle={t("settings.subtitle")} size="settings" onClose={() => setModal(null)}>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t("settings.categories")}>
          <div className="settings-tablist" role="tablist" aria-orientation="vertical" aria-label={t("settings.categories")}>
            {CATEGORIES.map((item) => {
              const active = category === item.id;
              return (
                <button
                  key={item.id}
                  ref={(node) => {
                    tabRefs.current[item.id] = node;
                  }}
                  type="button"
                  role="tab"
                  id={`settings-tab-${item.id}`}
                  aria-selected={active}
                  aria-controls={`settings-panel-${item.id}`}
                  tabIndex={active ? 0 : -1}
                  className={`settings-tab ${active ? "is-active" : ""}`}
                  data-category={item.id}
                  onClick={() => selectCategory(item.id)}
                  onKeyDown={(event) => onTabKeyDown(event, item.id)}
                >
                  <span className="settings-tab-icon">{item.icon}</span>
                  <span className="settings-tab-label">{t(item.labelKey)}</span>
                </button>
              );
            })}
          </div>
          <div className="settings-nav-foot">Nocturne · {appInfo?.version ? `v${appInfo.version}` : "Pi Nook"}</div>
        </nav>

        <div className="settings-panes">
          <div
            className="settings-pane"
            role="tabpanel"
            id="settings-panel-general"
            aria-labelledby="settings-tab-general"
            hidden={category !== "general"}
          >
            <AppearanceSettings />

            <LanguageSettings />

            <section className="settings-section">
              <div className="settings-section-title">Notifications</div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Native notifications</div>
                  <div className="settings-desc">Notify when a run finishes while the window is in the background.</div>
                </div>
                <button
                  type="button"
                  className={`toggle ${settings.notifications ? "is-on" : ""}`}
                  onClick={() => updateSettings({ notifications: !settings.notifications })}
                  aria-pressed={settings.notifications}
                  aria-label="Native notifications"
                >
                  <span />
                </button>
              </div>
            </section>
          </div>

          <div
            className="settings-pane"
            role="tabpanel"
            id="settings-panel-permissions"
            aria-labelledby="settings-tab-permissions"
            hidden={category !== "permissions"}
          >
            <PermissionsSettings />
          </div>

          <div
            className="settings-pane"
            role="tabpanel"
            id="settings-panel-models"
            aria-labelledby="settings-tab-models"
            hidden={category !== "models"}
          >
            <section className="settings-section">
              <div className="settings-section-title">Default model</div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Active model</div>
                  <div className="settings-desc">
                    {modelLabel}
                    {availableModels.length > 0 ? ` · ${availableModels.length} available` : ""}
                  </div>
                </div>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => pushModal({ kind: "model" })}>
                  <IconCpu size={14} /> Switch model…
                </button>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">LLM providers</div>
                  <div className="settings-desc">Connect a provider, test the connection and choose a default model.</div>
                </div>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => pushModal({ kind: "providers" })}>
                  <IconServer size={14} /> Providers
                </button>
              </div>
            </section>
          </div>

          <div
            className="settings-pane"
            role="tabpanel"
            id="settings-panel-integrations"
            aria-labelledby="settings-tab-integrations"
            hidden={category !== "integrations"}
          >
            <BrowserSettingsSection />

            <section className="settings-section">
              <div className="settings-section-title">Integrations</div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">MCP servers</div>
                  <div className="settings-desc">Inspect stdio/HTTP servers, tools, trust and configuration.</div>
                </div>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => pushModal({ kind: "mcp" })}>
                  <IconServer size={14} /> Open MCP
                </button>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">LSP diagnostics</div>
                  <div className="settings-desc">Auto-detected language servers and read-only diagnostics.</div>
                </div>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => pushModal({ kind: "diagnostics" })}>
                  <IconStethoscope size={14} /> Open diagnostics
                </button>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Skills</div>
                  <div className="settings-desc">Agent Skills from user, project, .agents and packages.</div>
                </div>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => pushModal({ kind: "skills" })}>
                  <IconBook2 size={14} /> Open skills
                </button>
              </div>
            </section>

            <PluginsSettings />
          </div>

          <div
            className="settings-pane"
            role="tabpanel"
            id="settings-panel-diagnostics"
            aria-labelledby="settings-tab-diagnostics"
            hidden={category !== "diagnostics"}
          >
            <section className="settings-section">
              <div className="settings-section-title">Health</div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Doctor</div>
                  <div className="settings-desc">Check runtime, config permissions, provider, RPC, workspace and storage health.</div>
                </div>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => pushModal({ kind: "doctor" })}>
                  <IconStethoscope size={14} /> Open Doctor
                </button>
              </div>
            </section>

            <section className="settings-section">
              <div className="settings-section-title">Paths</div>
              <div className="path-row">
                <span className="settings-label">Pi runtime</span>
                <code title={appInfo?.piEntry || appInfo?.piBinary}>{runtimeLabel}</code>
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
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => void window.piDesktop.openPath(appInfo?.agentDir || "")}
                >
                  <IconFolderOpen size={14} /> Open agent folder
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => void window.piDesktop.openPath(appInfo?.sessionRoot || "")}
                >
                  <IconFolder size={14} /> Open sessions
                </button>
              </div>
            </section>
          </div>

          <div
            className="settings-pane"
            role="tabpanel"
            id="settings-panel-advanced"
            aria-labelledby="settings-tab-advanced"
            hidden={category !== "advanced"}
          >
            <section className="settings-section">
              <div className="settings-section-title">Migration from Pi</div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Import sessions from Pi</div>
                  <div className="settings-desc">
                    Copy sessions from Pi (
                    {homeShorten(migration?.legacySessionRoot || appInfo?.legacySessionRoot || "~/.pi/agent/sessions", home)}) into
                    Pi Nook&apos;s own storage. Existing Pi Nook sessions are kept; Pi files are not modified.
                  </div>
                </div>
                <button type="button" className="btn btn-ghost btn-small" disabled={importing} onClick={() => void handleImport()}>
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
              <div className="settings-section-title">External links</div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Pi</div>
                  <div className="settings-desc">Upstream Pi agent documentation and release notes.</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => void window.piDesktop.openExternal("https://pi.dev")}
                >
                  <IconSparkles size={14} /> pi.dev <IconExternalLink size={12} />
                </button>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Pi repository</div>
                  <div className="settings-desc">Open-source Pi agent source and issues on GitHub.</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => void window.piDesktop.openExternal("https://github.com/earendil-works/pi")}
                >
                  <IconExternalLink size={14} /> GitHub
                </button>
              </div>
            </section>
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

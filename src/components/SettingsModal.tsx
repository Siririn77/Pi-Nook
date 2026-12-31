import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAccessible,
  IconActivity,
  IconAdjustments,
  IconBook2,
  IconBrain,
  IconClock,
  IconCode,
  IconCpu,
  IconDownload,
  IconExternalLink,
  IconFolder,
  IconFolderOpen,
  IconInfoCircle,
  IconKey,
  IconLanguage,
  IconLock,
  IconMessage,
  IconMicrophone,
  IconPalette,
  IconPlugConnected,
  IconPuzzle,
  IconRadio,
  IconRobot,
  IconSearch,
  IconServer,
  IconShieldLock,
  IconSparkles,
  IconStethoscope,
  IconTarget,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { ModalShell } from "./ModalShell";
import { BrowserSettingsSection } from "./BrowserSettingsSection";
import { PermissionsSettings } from "./PermissionsSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { LanguageSettings } from "./LanguageSettings";
import { PluginsSettings } from "./PluginsSettings";
import { useI18n } from "../lib/i18n";
import { homeShorten } from "../lib/format";
import {
  SETTINGS_CATEGORIES,
  canonicalSettingsCategory,
  getSettingsCategory,
  searchSettings,
  settingsDeepLink,
  type SettingsCategoryDef,
  type SettingsCategoryId,
  type SettingsDeepLink,
  type SettingsSearchResult,
  type SettingsSectionDef,
} from "../lib/settings-registry";

const CATEGORY_ICONS: Record<SettingsCategoryId, React.ReactNode> = {
  general: <IconAdjustments size={16} />,
  appearance: <IconPalette size={16} />,
  focus: <IconTarget size={16} />,
  language: <IconLanguage size={16} />,
  chat: <IconMessage size={16} />,
  agent: <IconRobot size={16} />,
  routines: <IconClock size={16} />,
  models: <IconCpu size={16} />,
  permissions: <IconShieldLock size={16} />,
  secrets: <IconKey size={16} />,
  memory: <IconBrain size={16} />,
  extensions: <IconPuzzle size={16} />,
  integrations: <IconPlugConnected size={16} />,
  editor: <IconCode size={16} />,
  voice: <IconMicrophone size={16} />,
  accessibility: <IconAccessible size={16} />,
  remote: <IconRadio size={16} />,
  about: <IconInfoCircle size={16} />,
};

// Existing i18n keys are reused where the localized value matches the registry
// label; new Settings 3.0 categories keep their English registry labels until
// localization step 10 adds keys for them.
const CATEGORY_LABEL_KEYS: Partial<Record<SettingsCategoryId, string>> = {
  general: "settings.category.general",
  permissions: "settings.category.permissions",
  models: "settings.category.models",
  integrations: "settings.category.integrations",
};

const CATEGORY_IDS: readonly SettingsCategoryId[] = SETTINGS_CATEGORIES.map((category) => category.id);

const DENSITIES: ReadonlyArray<{ value: "compact" | "comfortable" | "spacious"; label: string }> = [
  { value: "compact", label: "Compact" },
  { value: "comfortable", label: "Comfortable" },
  { value: "spacious", label: "Spacious" },
];

const FOCUS_MODES: ReadonlyArray<{ value: "off" | "outline" | "dim"; label: string }> = [
  { value: "off", label: "Off" },
  { value: "outline", label: "Outline" },
  { value: "dim", label: "Dim" },
];

const CONTRASTS: ReadonlyArray<{ value: "normal" | "high"; label: string }> = [
  { value: "normal", label: "Normal" },
  { value: "high", label: "High" },
];

const PERMISSION_MODE_LABELS: Record<string, string> = {
  "always-ask": "Always ask",
  smart: "Smart ask",
  "never-ask": "Never ask",
};

const SANDBOX_MODE_LABELS: Record<string, string> = {
  off: "Off",
  "read-only": "Read-only",
  "workspace-write": "Workspace write",
};

function categoryLabel(def: SettingsCategoryDef, t: (key: string) => string): string {
  const key = CATEGORY_LABEL_KEYS[def.id];
  return key ? t(key) : def.label;
}

function sectionDef(categoryId: SettingsCategoryId, sectionId: string): SettingsSectionDef {
  const def = getSettingsCategory(categoryId);
  return (
    def?.sections.find((section) => section.id === sectionId) || {
      id: sectionId,
      title: sectionId,
      description: "",
    }
  );
}

function resolveDeepLink(raw: { category?: unknown; section?: unknown }): SettingsDeepLink | null {
  const direct = settingsDeepLink(raw);
  if (direct) return direct;
  const category = canonicalSettingsCategory(raw.category);
  if (!category) return null;
  // Legacy Settings 2.0 launchpad link: plugins moved from Integrations to Extensions.
  if (category === "integrations" && raw.section === "plugins") {
    return { category: "extensions", section: "plugins" };
  }
  if (typeof raw.section === "string" && raw.section.length > 0) {
    const def = getSettingsCategory(category);
    if (def?.sections.some((section) => section.id === raw.section)) {
      return { category, section: raw.section };
    }
  }
  return { category };
}

function sectionSelector(sectionId: string): string {
  const escaped =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(sectionId)
      : sectionId.replace(/["\\]/g, "\\$&");
  return `[data-settings-section="${escaped}"]`;
}

function resolveSectionTarget(pane: HTMLElement, sectionId: string): HTMLElement | null {
  return (
    pane.querySelector<HTMLElement>(sectionSelector(sectionId)) ||
    pane.querySelector<HTMLElement>(`.perm-section[data-perm-section="${sectionId}"]`) ||
    null
  );
}

function SectionHead({ title, description }: { title: string; description?: string }) {
  return (
    <div className="settings-section-head">
      <div className="settings-section-title">{title}</div>
      {description ? <div className="settings-section-subtitle">{description}</div> : null}
    </div>
  );
}

function RegistrySection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="settings-section" data-settings-section={id} tabIndex={-1}>
      <SectionHead title={title} description={description} />
      {children}
    </section>
  );
}

function PlannedSection({ section, note }: { section: SettingsSectionDef; note: string }) {
  return (
    <section
      className="settings-section settings-shell settings-planned"
      data-settings-section={section.id}
      tabIndex={-1}
    >
      <div className="settings-planned-head">
        <SectionHead title={section.title} description={section.description} />
        <span className="settings-planned-pill">Planned</span>
      </div>
      <div className="settings-planned-note">
        <IconSparkles size={13} aria-hidden="true" />
        <span>{note}</span>
      </div>
    </section>
  );
}

export function SettingsModal() {
  const { t } = useI18n();
  const appInfo = useApp((s) => s.appInfo);
  const setModal = useApp((s) => s.setModal);
  const pushModal = useApp((s) => s.pushModal);
  const importPiSessions = useApp((s) => s.importPiSessions);
  const modal = useApp((s) => s.modal);
  const storedCategory = useApp((s) => s.settingsCategory);
  const setSettingsCategory = useApp((s) => s.setSettingsCategory);
  const model = useApp((s) => s.model);
  const availableModels = useApp((s) => s.availableModels);
  const uiPrefs = useApp((s) => s.uiPrefs);
  const updateUiPrefs = useApp((s) => s.updateUiPrefs);
  const permissionsSnapshot = useApp((s) => s.permissionsSnapshot);
  const cwd = useApp((s) => s.cwd);
  const activeSessionPath = useApp((s) => s.activeSessionPath);

  const payload = modal?.kind === "settings" ? modal.payload || {} : {};
  const payloadCategory = payload.category;
  const payloadSection = payload.section;
  const payloadSignature = `${String(payloadCategory ?? "")}\u0000${String(payloadSection ?? "")}`;

  const initialLink = resolveDeepLink({ category: payloadCategory, section: payloadSection });
  const initialCategory: SettingsCategoryId =
    initialLink?.category || canonicalSettingsCategory(storedCategory) || "general";

  const [category, setCategory] = useState<SettingsCategoryId>(initialCategory);
  const [pendingSection, setPendingSection] = useState<{ id: string; nonce: number } | null>(
    initialLink?.section ? { id: initialLink.section, nonce: 0 } : null,
  );
  const [query, setQuery] = useState("");
  const trimmedQuery = query.trim();
  const results = useMemo(() => (trimmedQuery ? searchSettings(trimmedQuery, 20) : []), [trimmedQuery]);
  const [activeResult, setActiveResult] = useState(-1);
  const [migration, setMigration] = useState<any>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<any>(null);
  const [fontSizeDraft, setFontSizeDraft] = useState(String(uiPrefs.ide.fontSize));
  const [fontSizeError, setFontSizeError] = useState("");

  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const paneRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const resultRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const queryRef = useRef(query);
  queryRef.current = query;
  const nonceRef = useRef(1);
  const nextNonce = () => {
    nonceRef.current += 1;
    return nonceRef.current;
  };

  const home = appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "");

  useEffect(() => {
    setActiveResult(-1);
  }, [trimmedQuery]);

  // Escape clears an active search first; a second Escape reaches ModalShell and closes Settings.
  useEffect(() => {
    const onKeyCapture = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (!queryRef.current.trim()) return;
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      setActiveResult(-1);
      searchInputRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyCapture, true);
    return () => document.removeEventListener("keydown", onKeyCapture, true);
  }, []);

  // Deep links: open Settings at a category/section payload, tolerating legacy ids.
  useEffect(() => {
    const link = resolveDeepLink({ category: payloadCategory, section: payloadSection });
    if (link) {
      setCategory(link.category);
      setSettingsCategory(link.category);
      setPendingSection(link.section ? { id: link.section, nonce: nextNonce() } : null);
      return;
    }
    const stored = canonicalSettingsCategory(storedCategory);
    if (stored && stored !== category) {
      setCategory(stored);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payloadSignature]);

  // Scroll/focus the requested registry section after its pane is visible.
  useEffect(() => {
    if (!pendingSection) return;
    const targetId = pendingSection.id;
    const pane = paneRefs.current[category];
    if (!pane) return;
    const timer = window.setTimeout(() => {
      if (!pane.isConnected) return;
      const target = resolveSectionTarget(pane, targetId);
      if (target) {
        target.scrollIntoView({ block: "start" });
        target.focus({ preventScroll: true });
      } else {
        const head = pane.querySelector<HTMLElement>(".settings-pane-head");
        pane.scrollTop = 0;
        (head || pane).focus({ preventScroll: true });
      }
      setPendingSection((current) => (current && current.nonce === pendingSection.nonce ? null : current));
    }, 90);
    return () => window.clearTimeout(timer);
  }, [category, pendingSection]);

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

  useEffect(() => {
    setFontSizeDraft(String(uiPrefs.ide.fontSize));
    setFontSizeError("");
  }, [uiPrefs.ide.fontSize]);

  const handleImport = async () => {
    setImporting(true);
    const result = await importPiSessions();
    if (result) setImportResult(result);
    setImporting(false);
    window.piDesktop.migration.info().then(setMigration).catch(() => undefined);
  };

  const selectCategory = useCallback(
    (next: SettingsCategoryId, focusTab = false, section?: string) => {
      setCategory(next);
      setSettingsCategory(next);
      setPendingSection(section ? { id: section, nonce: nextNonce() } : null);
      if (!section) {
        const pane = paneRefs.current[next];
        if (pane) pane.scrollTop = 0;
      }
      if (focusTab) tabRefs.current[next]?.focus();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setSettingsCategory],
  );

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: SettingsCategoryId) => {
    const index = CATEGORY_IDS.indexOf(current);
    let nextIndex = index;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") nextIndex = (index + 1) % CATEGORY_IDS.length;
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft")
      nextIndex = (index - 1 + CATEGORY_IDS.length) % CATEGORY_IDS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = CATEGORY_IDS.length - 1;
    else return;
    event.preventDefault();
    event.stopPropagation();
    selectCategory(CATEGORY_IDS[nextIndex], true);
  };

  const clearSearch = () => {
    setQuery("");
    setActiveResult(-1);
    searchInputRef.current?.focus();
  };

  const openResult = (result: SettingsSearchResult) => {
    const targetCategory = result.category;
    const sectionId = result.sectionId;
    setQuery("");
    setActiveResult(-1);
    setCategory(targetCategory);
    setSettingsCategory(targetCategory);
    if (sectionId) {
      setPendingSection({ id: sectionId, nonce: nextNonce() });
    } else {
      setPendingSection(null);
      window.setTimeout(() => {
        const pane = paneRefs.current[targetCategory];
        if (!pane) return;
        const head = pane.querySelector<HTMLElement>(".settings-pane-head");
        pane.scrollTop = 0;
        (head || pane).focus({ preventScroll: true });
      }, 70);
    }
    searchInputRef.current?.blur();
  };

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      if (query) {
        event.preventDefault();
        event.stopPropagation();
        clearSearch();
      }
      return;
    }
    if (!trimmedQuery || results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      const next = activeResult < 0 || activeResult >= results.length - 1 ? 0 : activeResult + 1;
      setActiveResult(next);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      const next = activeResult <= 0 ? results.length - 1 : activeResult - 1;
      setActiveResult(next);
    } else if (event.key === "Home") {
      event.preventDefault();
      event.stopPropagation();
      setActiveResult(0);
    } else if (event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      setActiveResult(results.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      const target = results[activeResult >= 0 && activeResult < results.length ? activeResult : 0];
      if (target) openResult(target);
    }
  };

  const onResultKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (results.length === 0) return;
    if (event.key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      let next = index;
      if (event.key === "ArrowDown") next = (index + 1) % results.length;
      else if (event.key === "ArrowUp") next = (index - 1 + results.length) % results.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = results.length - 1;
      setActiveResult(next);
      resultRefs.current[next]?.focus();
    }
  };

  const describeResult = (result: SettingsSearchResult) => {
    const def = getSettingsCategory(result.category);
    if (result.sectionId) {
      const section = def?.sections.find((item) => item.id === result.sectionId);
      return {
        category: def ? categoryLabel(def, t) : result.categoryLabel,
        title: result.sectionTitle || section?.title || "",
        description: section?.description || "",
      };
    }
    return {
      category: "Category",
      title: def ? categoryLabel(def, t) : result.categoryLabel,
      description: def?.description || "",
    };
  };

  const onFontSizeChange = (value: string) => {
    setFontSizeDraft(value);
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      setFontSizeError("Enter a whole number between 10 and 24.");
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 10 || parsed > 24) {
      setFontSizeError("Enter a whole number between 10 and 24.");
      return;
    }
    setFontSizeError("");
    if (parsed !== uiPrefs.ide.fontSize) {
      void updateUiPrefs({ ide: { fontSize: parsed } });
    }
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

  const fontScaleLabel: Record<string, string> = {
    small: t("appearance.fontSmall"),
    medium: t("appearance.fontDefault"),
    large: t("appearance.fontLarge"),
  };

  const permissionModeLabel = permissionsSnapshot?.config?.mode
    ? PERMISSION_MODE_LABELS[permissionsSnapshot.config.mode] || permissionsSnapshot.config.mode
    : "Not loaded yet";
  const sandboxModeLabel = permissionsSnapshot?.config?.sandbox?.mode
    ? SANDBOX_MODE_LABELS[permissionsSnapshot.config.sandbox.mode] || permissionsSnapshot.config.sandbox.mode
    : "Off";

  const toggleNotifications = () => {
    void updateUiPrefs({ notifications: !uiPrefs.notifications });
  };

  const toggleLaunchpad = () => {
    void updateUiPrefs({ showNewChatSections: !uiPrefs.showNewChatSections });
  };

  const renderCategory = (def: SettingsCategoryDef): React.ReactNode => {
    switch (def.id) {
      case "general": {
        const startup = sectionDef("general", "startup");
        const notifications = sectionDef("general", "notifications");
        const updates = sectionDef("general", "updates");
        return (
          <>
            <RegistrySection id={startup.id} title={startup.title} description={startup.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Application</div>
                  <div className="settings-desc">Pi Nook desktop client built on the Pi agent runtime.</div>
                </div>
                <span className="settings-value-pill" data-app-version>
                  {appInfo?.version ? `v${appInfo.version}` : "Pi Nook"}
                </span>
              </div>
              <div className="path-row">
                <span className="settings-label">Workspace</span>
                <code title={cwd}>{homeShorten(cwd, home) || cwd || "No workspace"}</code>
              </div>
              <div className="path-row">
                <span className="settings-label">Session</span>
                <code title={activeSessionPath || undefined}>
                  {activeSessionPath ? homeShorten(activeSessionPath, home) : "No active session"}
                </code>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Session restore</div>
                  <div className="settings-desc">
                    Pi Nook reopens your last session and workspace automatically on launch.
                  </div>
                </div>
                <span className="settings-value-pill">Automatic</span>
              </div>
            </RegistrySection>

            <RegistrySection id={notifications.id} title={notifications.title} description={notifications.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Native notifications</div>
                  <div className="settings-desc">
                    Notify when a run finishes while the window is in the background.
                  </div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.notifications ? "is-on" : ""}`}
                  onClick={toggleNotifications}
                  aria-pressed={uiPrefs.notifications}
                  aria-label="Native notifications"
                >
                  <span />
                </button>
              </div>
            </RegistrySection>

            <RegistrySection id={updates.id} title={updates.title} description={updates.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Application updates</div>
                  <div className="settings-desc">
                    Current version {appInfo?.version ? `v${appInfo.version}` : "unknown"} · {runtimeLabel}.
                    Updates are delivered with your package or AppImage build.
                  </div>
                </div>
                <span className="settings-value-pill">{appInfo?.version ? `v${appInfo.version}` : "Pi Nook"}</span>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Pi repository</div>
                  <div className="settings-desc">Upstream Pi agent source, releases and documentation.</div>
                </div>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={() => void window.piDesktop.openExternal("https://pi.dev")}
                  >
                    <IconSparkles size={14} /> pi.dev <IconExternalLink size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={() => void window.piDesktop.openExternal("https://github.com/earendil-works/pi")}
                  >
                    <IconExternalLink size={14} /> GitHub
                  </button>
                </div>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "appearance": {
        const nookStyle = sectionDef("appearance", "nook-style");
        const density = sectionDef("appearance", "density");
        return (
          <>
            <AppearanceSettings />
            <RegistrySection id={nookStyle.id} title={nookStyle.title} description={nookStyle.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Nook colors</div>
                  <div className="settings-desc">
                    Customize the companion and Nook Office palette per profile in Agent Profiles.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "profiles" })}
                >
                  <IconPalette size={14} /> Nook colors…
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={density.id} title={density.title} description={density.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Interface density</div>
                  <div className="settings-desc">Tighten or relax spacing across Settings and app chrome.</div>
                </div>
                <div className="segmented" role="group" aria-label="Interface density">
                  {DENSITIES.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={uiPrefs.density === option.value ? "is-active" : ""}
                      aria-pressed={uiPrefs.density === option.value}
                      data-density-option={option.value}
                      data-density-value={option.value}
                      onClick={() => void updateUiPrefs({ density: option.value })}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "focus": {
        const nextAction = sectionDef("focus", "next-action");
        const sessions = sectionDef("focus", "sessions");
        const notifications = sectionDef("focus", "notifications");
        return (
          <>
            <PlannedSection
              section={nextAction}
              note="Coming in v0.5.0 · Focus Coach — focus strip and suggested next action."
            />
            <RegistrySection id={sessions.id} title={sessions.title} description={sessions.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Focus mode</div>
                  <div className="settings-desc">
                    Off keeps the full interface. Outline strengthens keyboard focus rings. Dim tones down
                    non-essential chrome and restores it on hover or focus.
                  </div>
                </div>
                <div className="segmented" role="group" aria-label="Focus mode">
                  {FOCUS_MODES.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={uiPrefs.focusMode === option.value ? "is-active" : ""}
                      aria-pressed={uiPrefs.focusMode === option.value}
                      data-focus-mode-option={option.value}
                      data-focus-mode-value={option.value}
                      onClick={() => void updateUiPrefs({ focusMode: option.value })}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Launchpad visibility</div>
                  <div className="settings-desc">
                    Show Skills, Plugins, MCP and LSP tiles on the empty new-chat screen.
                  </div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.showNewChatSections ? "is-on" : ""}`}
                  onClick={toggleLaunchpad}
                  aria-pressed={uiPrefs.showNewChatSections}
                  aria-label="Launchpad visibility"
                >
                  <span />
                </button>
              </div>
              <div className="settings-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-small settings-calm-defaults"
                  onClick={() =>
                    void updateUiPrefs({ focusMode: "off", density: "comfortable", contrast: "normal" })
                  }
                >
                  Calm defaults
                </button>
                <span className="settings-desc settings-inline-desc">
                  Resets focus mode, contrast and density to calm defaults.
                </span>
              </div>
            </RegistrySection>
            <RegistrySection
              id={notifications.id}
              title={notifications.title}
              description={notifications.description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">Quiet notifications</div>
                  <div className="settings-desc">
                    Silence native desktop notifications. Shared with General → Notifications.
                  </div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.notifications ? "is-on" : ""}`}
                  onClick={toggleNotifications}
                  aria-pressed={uiPrefs.notifications}
                  aria-label="Quiet notifications"
                >
                  <span />
                </button>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "language": {
        const formats = sectionDef("language", "formats");
        return (
          <>
            <LanguageSettings />
            <PlannedSection
              section={formats}
              note="Planned · Regional date, time and number formats follow the interface language for now."
            />
          </>
        );
      }
      case "chat": {
        const composer = sectionDef("chat", "composer");
        const messages = sectionDef("chat", "messages");
        const contextUsage = sectionDef("chat", "context-usage");
        const behavior = sectionDef("chat", "behavior");
        return (
          <>
            <RegistrySection id={composer.id} title={composer.title} description={composer.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Launchpad visibility</div>
                  <div className="settings-desc">
                    Show Skills, Plugins, MCP and LSP tiles on the empty new-chat screen.
                  </div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.showNewChatSections ? "is-on" : ""}`}
                  onClick={toggleLaunchpad}
                  aria-pressed={uiPrefs.showNewChatSections}
                  aria-label="Launchpad visibility"
                >
                  <span />
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={messages.id} title={messages.title} description={messages.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Message rendering</div>
                  <div className="settings-desc">
                    Markdown, code highlighting, Mermaid diagrams and rich media render with the built-in message
                    renderer.
                  </div>
                </div>
                <span className="settings-value-pill">Built-in</span>
              </div>
              <div className="settings-planned-note">
                <IconSparkles size={13} aria-hidden="true" />
                <span>Planned · Per-message display options.</span>
              </div>
            </RegistrySection>
            <RegistrySection id={contextUsage.id} title={contextUsage.title} description={contextUsage.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Context breakdown</div>
                  <div className="settings-desc">
                    Inspect how the context window is used: system, tools, memory, messages, tool output and
                    attachments.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small settings-open-context"
                  onClick={() => pushModal({ kind: "context" })}
                >
                  <IconActivity size={14} /> Open Context Breakdown
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={behavior.id} title={behavior.title} description={behavior.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Auto-scroll</div>
                  <div className="settings-desc">
                    Follows streaming output until you scroll up; upward scroll pins the view.
                  </div>
                </div>
                <span className="settings-value-pill">Built-in</span>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Queued prompts</div>
                  <div className="settings-desc">
                    Steer or queue follow-up prompts from the composer while a run is active.
                  </div>
                </div>
                <span className="settings-value-pill">Composer</span>
              </div>
              <div className="settings-planned-note">
                <IconSparkles size={13} aria-hidden="true" />
                <span>Planned · Configurable chat defaults and retry behavior.</span>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "agent": {
        const delegation = sectionDef("agent", "delegation");
        const permissionsSummary = sectionDef("agent", "permissions-summary");
        const tools = sectionDef("agent", "tools");
        const loop = sectionDef("agent", "loop");
        return (
          <>
            <RegistrySection id={delegation.id} title={delegation.title} description={delegation.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Delegation modes</div>
                  <div className="settings-desc">
                    Run solo by default, or switch the composer agent to Swarm for parallel subagents with isolated
                    worktrees.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "swarm" })}
                >
                  <IconRobot size={14} /> Open Swarm panel
                </button>
              </div>
              <div className="settings-planned-note">
                <IconSparkles size={13} aria-hidden="true" />
                <span>Planned · Delegation presets and budgets.</span>
              </div>
            </RegistrySection>
            <RegistrySection
              id={permissionsSummary.id}
              title={permissionsSummary.title}
              description={permissionsSummary.description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">Permission mode</div>
                  <div className="settings-desc">Current approval policy for tool calls.</div>
                </div>
                <span className="settings-value-pill" data-agent-permission-mode>
                  {permissionModeLabel}
                </span>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Sandbox</div>
                  <div className="settings-desc">Filesystem and network isolation for shell commands and writes.</div>
                </div>
                <span className="settings-value-pill" data-agent-sandbox-mode>
                  {sandboxModeLabel}
                </span>
              </div>
              <div className="settings-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-small settings-goto-permissions"
                  onClick={() => selectCategory("permissions")}
                >
                  <IconShieldLock size={14} /> Configure permissions
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={tools.id} title={tools.title} description={tools.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Tool catalog</div>
                  <div className="settings-desc">
                    Tool availability is governed by the active mode and permission rules; skills and MCP servers add
                    capabilities.
                  </div>
                </div>
              </div>
              <div className="settings-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "skills" })}
                >
                  <IconBook2 size={14} /> Open skills
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "mcp" })}
                >
                  <IconServer size={14} /> Open MCP
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={loop.id} title={loop.title} description={loop.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Steering &amp; follow-up</div>
                  <div className="settings-desc">
                    Send steer or queued prompts from the composer while the agent runs.
                  </div>
                </div>
                <span className="settings-value-pill">Composer</span>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Thinking</div>
                  <div className="settings-desc">Choose the reasoning level from the composer Thinking control.</div>
                </div>
                <span className="settings-value-pill">Composer</span>
              </div>
              <div className="settings-planned-note">
                <IconSparkles size={13} aria-hidden="true" />
                <span>Planned · Configurable loop limits and retry budgets.</span>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "routines": {
        return (
          <>
            <PlannedSection
              section={sectionDef("routines", "list")}
              note="Coming in v0.5.0 · Routines & Automations — scheduled and automated routines."
            />
            <PlannedSection
              section={sectionDef("routines", "triggers")}
              note="Coming in v0.5.0 · Routines & Automations — event, cron and webhook triggers."
            />
            <PlannedSection
              section={sectionDef("routines", "run-history")}
              note="Coming in v0.5.0 · Routines & Automations — run history and outcomes."
            />
          </>
        );
      }
      case "models": {
        const defaults = sectionDef("models", "defaults");
        const providers = sectionDef("models", "providers");
        const routing = sectionDef("models", "routing");
        return (
          <>
            <RegistrySection id={defaults.id} title={defaults.title} description={defaults.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Active model</div>
                  <div className="settings-desc">
                    {modelLabel}
                    {availableModels.length > 0 ? ` · ${availableModels.length} available` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "model" })}
                >
                  <IconCpu size={14} /> Switch model…
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={providers.id} title={providers.title} description={providers.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">LLM providers</div>
                  <div className="settings-desc">
                    Connect a provider, test the connection and choose a default model.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "providers" })}
                >
                  <IconServer size={14} /> Providers
                </button>
              </div>
            </RegistrySection>
            <PlannedSection
              section={routing}
              note="Coming in v0.5.0 · Task-based model routing and fallbacks."
            />
          </>
        );
      }
      case "permissions":
        return <PermissionsSettings />;
      case "secrets": {
        return (
          <>
            <div className="settings-callout settings-security-note" role="note">
              <IconLock size={15} aria-hidden="true" />
              <div>
                <strong>Security note</strong>
                <span>
                  Secrets &amp; Vault arrives in v0.5.0. Pi Nook never stores provider keys or tokens in plaintext in
                  the renderer; credentials stay in the main process (auth.json, 0600).
                </span>
              </div>
            </div>
            <PlannedSection
              section={sectionDef("secrets", "vault")}
              note="Coming in v0.5.0 · Encrypted secrets vault for provider keys and tokens."
            />
            <PlannedSection
              section={sectionDef("secrets", "env")}
              note="Coming in v0.5.0 · Vault-backed environment variables for the agent."
            />
            <PlannedSection
              section={sectionDef("secrets", "backup")}
              note="Coming in v0.5.0 · Encrypted backup and restore."
            />
          </>
        );
      }
      case "memory": {
        return (
          <>
            <RegistrySection
              id={sectionDef("memory", "memory-docs").id}
              title={sectionDef("memory", "memory-docs").title}
              description={sectionDef("memory", "memory-docs").description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">Protected docs</div>
                  <div className="settings-desc">
                    soul.md, 01-user.md and AGENTS.md live in the active profile and are never silently overwritten.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small settings-open-memory"
                  onClick={() => pushModal({ kind: "memory" })}
                >
                  <IconBrain size={14} /> Open Memory
                </button>
              </div>
            </RegistrySection>
            <RegistrySection
              id={sectionDef("memory", "facts").id}
              title={sectionDef("memory", "facts").title}
              description={sectionDef("memory", "facts").description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">Durable facts</div>
                  <div className="settings-desc">
                    Facts live in the profile memory database; search, inspect and curate them in the Memory modal.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "memory" })}
                >
                  <IconBrain size={14} /> Open Memory
                </button>
              </div>
            </RegistrySection>
            <RegistrySection
              id={sectionDef("memory", "project-map").id}
              title={sectionDef("memory", "project-map").title}
              description={sectionDef("memory", "project-map").description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">PROJECT-MAP.md &amp; AGENTS.md</div>
                  <div className="settings-desc">
                    PROJECT-MAP.md is generated deterministically by /init in the workspace; AGENTS.md holds project
                    instructions. The full facts sidecar stays in the agent cache.
                  </div>
                </div>
              </div>
            </RegistrySection>
            <RegistrySection
              id={sectionDef("memory", "context").id}
              title={sectionDef("memory", "context").title}
              description={sectionDef("memory", "context").description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">Context snapshots</div>
                  <div className="settings-desc">
                    Environment, project and memory snapshots are injected with change-only markers after compaction
                    or branching.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small settings-open-context-memory"
                  onClick={() => pushModal({ kind: "context" })}
                >
                  <IconActivity size={14} /> Open Context Breakdown
                </button>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "extensions": {
        const skills = sectionDef("extensions", "skills");
        const mcp = sectionDef("extensions", "mcp");
        const lsp = sectionDef("extensions", "lsp");
        return (
          <>
            <RegistrySection id={skills.id} title={skills.title} description={skills.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Agent skills</div>
                  <div className="settings-desc">
                    Inspect skills from user, project, .agents and packages, and their trust status.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "skills" })}
                >
                  <IconBook2 size={14} /> Open skills
                </button>
              </div>
            </RegistrySection>
            <PluginsSettings />
            <RegistrySection id={mcp.id} title={mcp.title} description={mcp.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">MCP servers</div>
                  <div className="settings-desc">Inspect stdio/HTTP servers, tools, trust and configuration.</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "mcp" })}
                >
                  <IconServer size={14} /> Open MCP
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={lsp.id} title={lsp.title} description={lsp.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">LSP diagnostics</div>
                  <div className="settings-desc">Auto-detected language servers and read-only diagnostics.</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "diagnostics" })}
                >
                  <IconStethoscope size={14} /> Open diagnostics
                </button>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "integrations": {
        const providers = sectionDef("integrations", "providers");
        return (
          <>
            <RegistrySection id={providers.id} title={providers.title} description={providers.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Provider hub</div>
                  <div className="settings-desc">
                    Connect providers, manage keys and model discovery in Provider Hub.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "providers" })}
                >
                  <IconServer size={14} /> Open Provider Hub
                </button>
              </div>
            </RegistrySection>
            <BrowserSettingsSection />
          </>
        );
      }
      case "editor": {
        const workspace = sectionDef("editor", "workspace");
        const editorPrefs = sectionDef("editor", "editor-prefs");
        const inlineAi = sectionDef("editor", "inline-ai");
        return (
          <>
            <RegistrySection id={workspace.id} title={workspace.title} description={workspace.description}>
              <div className="path-row">
                <span className="settings-label">Current workspace</span>
                <code title={cwd}>{homeShorten(cwd, home) || cwd || "No workspace"}</code>
              </div>
              <div className="settings-desc">
                Workspace folders, trust and recent projects are managed from the sidebar workspace switcher.
              </div>
            </RegistrySection>
            <RegistrySection id={editorPrefs.id} title={editorPrefs.title} description={editorPrefs.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Word wrap</div>
                  <div className="settings-desc">Wrap long lines in editor views.</div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.ide.wordWrap ? "is-on" : ""}`}
                  onClick={() => void updateUiPrefs({ ide: { wordWrap: !uiPrefs.ide.wordWrap } })}
                  aria-pressed={uiPrefs.ide.wordWrap}
                  aria-label="Word wrap"
                >
                  <span />
                </button>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Font size</div>
                  <div className="settings-desc">Editor text size in pixels (10–24).</div>
                </div>
                <div className="settings-number-control">
                  <input
                    className="text-input settings-number-input editor-font-size"
                    type="number"
                    min={10}
                    max={24}
                    step={1}
                    value={fontSizeDraft}
                    aria-label="Editor font size"
                    aria-invalid={fontSizeError ? "true" : "false"}
                    onChange={(event) => onFontSizeChange(event.target.value)}
                  />
                  <span className="settings-number-unit">px</span>
                </div>
              </div>
              {fontSizeError ? (
                <div className="settings-field-error" role="alert">
                  {fontSizeError}
                </div>
              ) : null}
              <div className="settings-row">
                <div>
                  <div className="settings-label">Tab size</div>
                  <div className="settings-desc">Number of spaces per tab.</div>
                </div>
                <div className="segmented" role="group" aria-label="Tab size">
                  {[2, 4, 8].map((size) => (
                    <button
                      key={size}
                      type="button"
                      className={uiPrefs.ide.tabSize === size ? "is-active" : ""}
                      aria-pressed={uiPrefs.ide.tabSize === size}
                      data-tab-size={size}
                      onClick={() => void updateUiPrefs({ ide: { tabSize: size } })}
                    >
                      {size}
                    </button>
                  ))}
                </div>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Auto-save</div>
                  <div className="settings-desc">Save editor changes automatically.</div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.ide.autoSave ? "is-on" : ""}`}
                  onClick={() => void updateUiPrefs({ ide: { autoSave: !uiPrefs.ide.autoSave } })}
                  aria-pressed={uiPrefs.ide.autoSave}
                  aria-label="Auto-save"
                >
                  <span />
                </button>
              </div>
            </RegistrySection>
            <PlannedSection
              section={inlineAi}
              note="Coming in v0.5.0 · Inline AI completions and editing actions."
            />
          </>
        );
      }
      case "voice": {
        return (
          <>
            <PlannedSection
              section={sectionDef("voice", "dictation")}
              note="Coming in v0.5.0 · Voice dictation and speech input."
            />
            <PlannedSection
              section={sectionDef("voice", "stt")}
              note="Coming in v0.5.0 · Speech-to-text providers and models."
            />
            <PlannedSection
              section={sectionDef("voice", "read-aloud")}
              note="Coming in v0.5.0 · Text-to-speech and read aloud voices."
            />
          </>
        );
      }
      case "accessibility": {
        const dyslexia = sectionDef("accessibility", "dyslexia");
        const readingMode = sectionDef("accessibility", "reading-mode");
        const motion = sectionDef("accessibility", "motion");
        const contrast = sectionDef("accessibility", "contrast");
        return (
          <>
            <PlannedSection
              section={dyslexia}
              note="Planned · Dyslexia-friendly typography and spacing."
            />
            <PlannedSection
              section={readingMode}
              note="Planned · Focused reading layout and width."
            />
            <RegistrySection id={motion.id} title={motion.title} description={motion.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("appearance.reducedMotion")}</div>
                  <div className="settings-desc">{t("appearance.reducedMotionDesc")}</div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.reducedMotion ? "is-on" : ""}`}
                  onClick={() => void updateUiPrefs({ reducedMotion: !uiPrefs.reducedMotion })}
                  aria-pressed={uiPrefs.reducedMotion}
                  aria-label={t("appearance.reducedMotion")}
                >
                  <span />
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={contrast.id} title={contrast.title} description={contrast.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Contrast</div>
                  <div className="settings-desc">
                    High contrast strengthens secondary text and hairlines across the interface.
                  </div>
                </div>
                <div className="segmented" role="group" aria-label="Contrast">
                  {CONTRASTS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={uiPrefs.contrast === option.value ? "is-active" : ""}
                      aria-pressed={uiPrefs.contrast === option.value}
                      data-contrast-option={option.value}
                      data-contrast-value={option.value}
                      onClick={() => void updateUiPrefs({ contrast: option.value })}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("appearance.fontSize")}</div>
                  <div className="settings-desc">{t("appearance.fontSizeDesc")}</div>
                </div>
                <div className="segmented" role="group" aria-label={t("appearance.fontSize")}>
                  {(["small", "medium", "large"] as const).map((scale) => (
                    <button
                      key={scale}
                      type="button"
                      className={uiPrefs.fontScale === scale ? "is-active" : ""}
                      aria-pressed={uiPrefs.fontScale === scale}
                      data-font-scale={scale}
                      onClick={() => void updateUiPrefs({ fontScale: scale })}
                    >
                      {fontScaleLabel[scale] || scale}
                    </button>
                  ))}
                </div>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "remote": {
        return (
          <>
            <div className="settings-callout" role="note">
              <IconRadio size={15} aria-hidden="true" />
              <div>
                <strong>Remote access is not available yet</strong>
                <span>Telegram · Matrix · Mattermost · WeCom connectors are coming later in v0.4.0.</span>
              </div>
            </div>
            <PlannedSection
              section={sectionDef("remote", "accounts")}
              note="Coming later in v0.4.0 · Telegram · Matrix · Mattermost · WeCom"
            />
            <PlannedSection
              section={sectionDef("remote", "pairing")}
              note="Coming later in v0.4.0 · Device pairing for remote companions."
            />
            <PlannedSection
              section={sectionDef("remote", "audit")}
              note="Coming later in v0.4.0 · Audit log of remote access activity."
            />
          </>
        );
      }
      case "about": {
        const data = sectionDef("about", "data");
        const diagnostics = sectionDef("about", "diagnostics");
        const migrationDef = sectionDef("about", "migration");
        const version = sectionDef("about", "version");
        return (
          <>
            <RegistrySection id={data.id} title={data.title} description={data.description}>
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
            </RegistrySection>
            <RegistrySection id={diagnostics.id} title={diagnostics.title} description={diagnostics.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Doctor</div>
                  <div className="settings-desc">
                    Check runtime, config permissions, provider, RPC, workspace and storage health.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "doctor" })}
                >
                  <IconStethoscope size={14} /> Open Doctor
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={migrationDef.id} title={migrationDef.title} description={migrationDef.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Import sessions from Pi</div>
                  <div className="settings-desc">
                    Copy sessions from Pi (
                    {homeShorten(
                      migration?.legacySessionRoot || appInfo?.legacySessionRoot || "~/.pi/agent/sessions",
                      home,
                    )}
                    ) into Pi Nook&apos;s own storage. Existing Pi Nook sessions are kept; Pi files are not modified.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  disabled={importing}
                  onClick={() => void handleImport()}
                >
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
            </RegistrySection>
            <RegistrySection id={version.id} title={version.title} description={version.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Application version</div>
                  <div className="settings-desc">Pi Nook desktop client.</div>
                </div>
                <span className="settings-value-pill">{appInfo?.version ? `v${appInfo.version}` : "Unknown"}</span>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">Runtime</div>
                  <div className="settings-desc">
                    {runtimeLabel}
                    {appInfo?.electron ? ` · Electron ${appInfo.electron}` : ""}
                  </div>
                </div>
                <span className="settings-value-pill">{appInfo?.platform || "desktop"}</span>
              </div>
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
              <div className="settings-credit">
                Built on Pi Agent — open-source harness by Mario Zechner and contributors.
              </div>
            </RegistrySection>
          </>
        );
      }
      default:
        return null;
    }
  };

  return (
    <ModalShell
      title={t("settings.title")}
      subtitle={t("settings.subtitle")}
      size="settings"
      onClose={() => setModal(null)}
    >
      <div className="settings-layout settings-v3">
        <nav className="settings-nav" aria-label={t("settings.categories")}>
          <div className="settings-search-wrap">
            <div className="settings-search" role="search">
              <IconSearch size={14} className="settings-search-icon" aria-hidden="true" />
              <input
                ref={searchInputRef}
                type="search"
                className="settings-search-input"
                aria-label="Search settings"
                placeholder="Search settings…"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={onSearchKeyDown}
              />
              {query ? (
                <button
                  type="button"
                  className="settings-search-clear"
                  aria-label="Clear search"
                  onClick={clearSearch}
                >
                  <IconX size={12} />
                </button>
              ) : null}
            </div>
          </div>

          {trimmedQuery ? (
            <div
              className="settings-search-results"
              id="settings-search-results"
              role="listbox"
              aria-label="Settings search results"
            >
              {results.length === 0 ? (
                <div className="settings-search-empty" role="status">
                  No settings found
                </div>
              ) : (
                results.map((result, index) => {
                  const info = describeResult(result);
                  const selected = index === activeResult;
                  return (
                    <button
                      key={`${result.category}:${result.sectionId || "category"}`}
                      ref={(node) => {
                        resultRefs.current[index] = node;
                      }}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      tabIndex={index === (activeResult >= 0 ? activeResult : 0) ? 0 : -1}
                      className={`settings-search-result ${selected ? "is-active" : ""}`}
                      data-search-result-category={result.category}
                      data-search-result-section={result.sectionId || ""}
                      onMouseEnter={() => setActiveResult(index)}
                      onFocus={() => setActiveResult(index)}
                      onClick={() => openResult(result)}
                      onKeyDown={(event) => onResultKeyDown(event, index)}
                    >
                      <span className="settings-search-result-category">{info.category}</span>
                      <span className="settings-search-result-title">{info.title}</span>
                      {info.description ? (
                        <span className="settings-search-result-desc">{info.description}</span>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          ) : (
            <div
              className="settings-tablist"
              role="tablist"
              aria-orientation="vertical"
              aria-label={t("settings.categories")}
            >
              {SETTINGS_CATEGORIES.map((item) => {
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
                    title={item.description}
                    onClick={() => selectCategory(item.id)}
                    onKeyDown={(event) => onTabKeyDown(event, item.id)}
                  >
                    <span className="settings-tab-icon" aria-hidden="true">
                      {CATEGORY_ICONS[item.id]}
                    </span>
                    <span className="settings-tab-label">{categoryLabel(item, t)}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="settings-nav-foot">Nocturne · {appInfo?.version ? `v${appInfo.version}` : "Pi Nook"}</div>
        </nav>

        <div className="settings-panes">
          {SETTINGS_CATEGORIES.map((item) => (
            <div
              key={item.id}
              ref={(node) => {
                paneRefs.current[item.id] = node;
              }}
              className="settings-pane"
              role="tabpanel"
              id={`settings-panel-${item.id}`}
              aria-labelledby={`settings-tab-${item.id}`}
              hidden={category !== item.id}
              tabIndex={-1}
            >
              <header className="settings-pane-head" tabIndex={-1}>
                <span className="settings-pane-icon" aria-hidden="true">
                  {CATEGORY_ICONS[item.id]}
                </span>
                <div className="settings-pane-heading">
                  <h2 className="settings-pane-title">{categoryLabel(item, t)}</h2>
                  <p className="settings-pane-desc">{item.description}</p>
                </div>
              </header>
              {renderCategory(item)}
            </div>
          ))}
        </div>
      </div>
    </ModalShell>
  );
}

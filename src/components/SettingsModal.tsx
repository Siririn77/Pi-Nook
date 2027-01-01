import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAccessible,
  IconActivity,
  IconAdjustments,
  IconBell,
  IconBook2,
  IconBrain,
  IconClock,
  IconCode,
  IconCpu,
  IconDownload,
  IconExternalLink,
  IconFolder,
  IconFolderOpen,
  IconHelp,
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
import { RemoteAccessSettings } from "./RemoteAccessSettings";
import { SecretsVaultSettings } from "./SecretsVaultSettings";
import { RoutinesSettings } from "./RoutinesSettings";
import { ModelRouterSettings } from "./ModelRouterSettings";
import { AccessibilitySettings } from "./AccessibilitySettings";
import { FocusSettingsSection } from "./FocusCoach";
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

const CATEGORY_IDS: readonly SettingsCategoryId[] = SETTINGS_CATEGORIES.map((category) => category.id);

const DENSITIES: ReadonlyArray<{ value: "compact" | "comfortable" | "spacious"; label: string; labelKey: string }> = [
  { value: "compact", label: "Compact", labelKey: "settings.v3.appearance.compact" },
  { value: "comfortable", label: "Comfortable", labelKey: "settings.v3.appearance.comfortable" },
  { value: "spacious", label: "Spacious", labelKey: "settings.v3.appearance.spacious" },
];

const FOCUS_MODES: ReadonlyArray<{ value: "off" | "outline" | "dim"; label: string; labelKey: string }> = [
  { value: "off", label: "Off", labelKey: "settings.v3.focus.off" },
  { value: "outline", label: "Outline", labelKey: "settings.v3.focus.outline" },
  { value: "dim", label: "Dim", labelKey: "settings.v3.focus.dim" },
];

const CONTRASTS: ReadonlyArray<{ value: "normal" | "high"; label: string; labelKey: string }> = [
  { value: "normal", label: "Normal", labelKey: "settings.v3.accessibility.normal" },
  { value: "high", label: "High", labelKey: "settings.v3.accessibility.high" },
];

const PERMISSION_MODE_KEYS: Record<string, string> = {
  "always-ask": "settings.v3.agent.alwaysAsk",
  smart: "settings.v3.agent.smartAsk",
  "never-ask": "settings.v3.agent.neverAsk",
};

const SANDBOX_MODE_KEYS: Record<string, string> = {
  "read-only": "settings.v3.agent.readOnly",
  "workspace-write": "settings.v3.agent.workspaceWrite",
};

function translatedOr(t: (key: string) => string, key: string, fallback: string): string {
  const value = t(key);
  return value && value !== key ? value : fallback;
}

function categoryLabel(def: SettingsCategoryDef, t: (key: string) => string): string {
  return translatedOr(t, `settings.v3.category.${def.id}`, def.label);
}

function categoryDescription(def: SettingsCategoryDef, t: (key: string) => string): string {
  return translatedOr(t, `settings.v3.categoryDesc.${def.id}`, def.description);
}

const PLANNED_NOTES: Record<string, [string, string]> = {
  "Coming in v0.5.0 · Focus Coach — focus strip and suggested next action.": ["settings.v3.comingSoon", "settings.v3.planned.focusCoach"],
  "Planned · Regional date, time and number formats follow the interface language for now.": ["settings.v3.planned", "settings.v3.planned.formats"],
  "Planned · Per-message display options.": ["settings.v3.planned", "settings.v3.planned.perMessage"],
  "Planned · Configurable chat defaults and retry behavior.": ["settings.v3.planned", "settings.v3.planned.chatDefaults"],
  "Planned · Delegation presets and budgets.": ["settings.v3.planned", "settings.v3.planned.delegation"],
  "Planned · Configurable loop limits and retry budgets.": ["settings.v3.planned", "settings.v3.planned.loopLimits"],
  "Coming in v0.5.0 · Routines & Automations — scheduled and automated routines.": ["settings.v3.comingSoon", "settings.v3.planned.routines"],
  "Coming in v0.5.0 · Routines & Automations — event, cron and webhook triggers.": ["settings.v3.comingSoon", "settings.v3.planned.triggers"],
  "Coming in v0.5.0 · Routines & Automations — run history and outcomes.": ["settings.v3.comingSoon", "settings.v3.planned.runHistory"],
  "Coming in v0.5.0 · Task-based model routing and fallbacks.": ["settings.v3.comingSoon", "settings.v3.planned.routing"],
  "Coming in v0.5.0 · Encrypted secrets vault for provider keys and tokens.": ["settings.v3.comingSoon", "settings.v3.planned.vault"],
  "Coming in v0.5.0 · Vault-backed environment variables for the agent.": ["settings.v3.comingSoon", "settings.v3.planned.env"],
  "Coming in v0.5.0 · Encrypted backup and restore.": ["settings.v3.comingSoon", "settings.v3.planned.backup"],
  "Coming in v0.5.0 · Inline AI completions and editing actions.": ["settings.v3.comingSoon", "settings.v3.planned.inlineAi"],
  "Coming in v0.5.0 · Voice dictation and speech input.": ["settings.v3.comingSoon", "settings.v3.planned.dictation"],
  "Coming in v0.5.0 · Speech-to-text providers and models.": ["settings.v3.comingSoon", "settings.v3.planned.stt"],
  "Coming in v0.5.0 · Text-to-speech and read aloud voices.": ["settings.v3.comingSoon", "settings.v3.planned.readAloud"],
  "Planned · Dyslexia-friendly typography and spacing.": ["settings.v3.planned", "settings.v3.planned.dyslexia"],
  "Planned · Focused reading layout and width.": ["settings.v3.planned", "settings.v3.planned.readingMode"],
  "Coming later in v0.4.0 · Telegram · Matrix · Mattermost · WeCom": ["settings.v3.comingLater", "settings.v3.planned.remoteAccounts"],
  "Coming later in v0.4.0 · Device pairing for remote companions.": ["settings.v3.comingLater", "settings.v3.planned.pairing"],
  "Coming later in v0.4.0 · Audit log of remote access activity.": ["settings.v3.comingLater", "settings.v3.planned.audit"],
};

function plannedNoteText(note: string, t: (key: string) => string): string {
  const entry = PLANNED_NOTES[note];
  if (!entry) return note;
  return t(entry[0]) + " · " + t(entry[1]);
}

function sectionDef(categoryId: SettingsCategoryId, sectionId: string, t: (key: string) => string): SettingsSectionDef {
  const def = getSettingsCategory(categoryId);
  const found = def?.sections.find((section) => section.id === sectionId) || {
    id: sectionId,
    title: sectionId,
    description: "",
  };
  return {
    ...found,
    title: translatedOr(t, "settings.v3.section." + categoryId + "." + found.id, found.title),
    description: found.description
      ? translatedOr(t, "settings.v3.sectionDesc." + categoryId + "." + found.id, found.description)
      : found.description,
  };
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
  const { t } = useI18n();
  return (
    <section
      className="settings-section settings-shell settings-planned"
      data-settings-section={section.id}
      tabIndex={-1}
    >
      <div className="settings-planned-head">
        <SectionHead title={section.title} description={section.description} />
        <span className="settings-planned-pill">{t("settings.v3.planned")}</span>
      </div>
      <div className="settings-planned-note">
        <IconSparkles size={13} aria-hidden="true" />
        <span>{plannedNoteText(note, t)}</span>
      </div>
    </section>
  );
}

export function SettingsModal() {
  const { t, language } = useI18n();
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
  const openIde = useApp((s) => s.openIde);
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
      const title = section
        ? translatedOr(t, `settings.v3.section.${result.category}.${section.id}`, section.title)
        : result.sectionTitle || "";
      const description = section?.description
        ? translatedOr(t, `settings.v3.sectionDesc.${result.category}.${section.id}`, section.description)
        : "";
      return {
        category: def ? categoryLabel(def, t) : result.categoryLabel,
        title,
        description,
      };
    }
    return {
      category: t("settings.v3.categoryBadge"),
      title: def ? categoryLabel(def, t) : result.categoryLabel,
      description: def ? categoryDescription(def, t) : "",
    };
  };

  const onFontSizeChange = (value: string) => {
    setFontSizeDraft(value);
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      setFontSizeError(t("settings.v3.editor.invalidFont"));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 10 || parsed > 24) {
      setFontSizeError(t("settings.v3.editor.invalidFont"));
      return;
    }
    setFontSizeError("");
    if (parsed !== uiPrefs.ide.fontSize) {
      void updateUiPrefs({ ide: { fontSize: parsed } });
    }
  };

  const modelLabel = useMemo(() => {
    if (!model?.id) return t("settings.v3.models.noModel");
    return `${model.provider ? `${model.provider}/` : ""}${model.id}`;
  }, [model, language]);

  const runtimeLabel =
    appInfo?.piRuntime === "embedded"
      ? `${t("settings.v3.runtime.embedded")} ${appInfo?.piVersion || ""}`.trim()
      : appInfo?.piRuntime === "external"
        ? t("settings.v3.runtime.external")
        : t("settings.v3.runtime.missing");

  const fontScaleLabel: Record<string, string> = {
    small: t("appearance.fontSmall"),
    medium: t("appearance.fontDefault"),
    large: t("appearance.fontLarge"),
  };

  const permissionMode = permissionsSnapshot?.config?.mode;
  const permissionModeLabel = permissionMode
    ? PERMISSION_MODE_KEYS[permissionMode]
      ? t(PERMISSION_MODE_KEYS[permissionMode])
      : permissionMode
    : t("settings.v3.agent.notLoaded");
  const sandboxMode = permissionsSnapshot?.config?.sandbox?.mode;
  const sandboxModeLabel = sandboxMode
    ? SANDBOX_MODE_KEYS[sandboxMode]
      ? t(SANDBOX_MODE_KEYS[sandboxMode])
      : sandboxMode
    : t("settings.v3.focus.off");

  const toggleNotifications = () => {
    void updateUiPrefs({ notifications: !uiPrefs.notifications });
  };

  const toggleLaunchpad = () => {
    void updateUiPrefs({ showNewChatSections: !uiPrefs.showNewChatSections });
  };

  const renderCategory = (def: SettingsCategoryDef): React.ReactNode => {
    switch (def.id) {
      case "general": {
        const startup = sectionDef("general", "startup", t);
        const notifications = sectionDef("general", "notifications", t);
        const updates = sectionDef("general", "updates", t);
        return (
          <>
            <RegistrySection id={startup.id} title={startup.title} description={startup.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.general.application")}</div>
                  <div className="settings-desc">{t("settings.v3.general.appDesc")}</div>
                </div>
                <span className="settings-value-pill" data-app-version>
                  {appInfo?.version ? `v${appInfo.version}` : "Pi Nook"}
                </span>
              </div>
              <div className="path-row">
                <span className="settings-label">{t("settings.v3.general.workspace")}</span>
                <code title={cwd}>{homeShorten(cwd, home) || cwd || t("settings.v3.common.noWorkspace")}</code>
              </div>
              <div className="path-row">
                <span className="settings-label">{t("settings.v3.general.session")}</span>
                <code title={activeSessionPath || undefined}>
                  {activeSessionPath ? homeShorten(activeSessionPath, home) : t("settings.v3.common.noActiveSession")}
                </code>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.general.sessionRestore")}</div>
                  <div className="settings-desc">{t("settings.v3.general.sessionRestoreDesc")}</div>
                </div>
                <span className="settings-value-pill">{t("settings.v3.general.automatic")}</span>
              </div>
            </RegistrySection>

            <RegistrySection id={notifications.id} title={notifications.title} description={notifications.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.general.nativeNotifications")}</div>
                  <div className="settings-desc">{t("settings.v3.general.notificationsDesc")}</div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.notifications ? "is-on" : ""}`}
                  onClick={toggleNotifications}
                  aria-pressed={uiPrefs.notifications}
                  aria-label={t("settings.v3.general.nativeNotifications")}
                >
                  <span />
                </button>
              </div>
            </RegistrySection>

            <RegistrySection id={updates.id} title={updates.title} description={updates.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.general.appUpdates")}</div>
                  <div className="settings-desc">
                    {t("settings.v3.general.updatesDesc", {
                      version: appInfo?.version ? `v${appInfo.version}` : t("settings.v3.general.versionUnknown"),
                      runtime: runtimeLabel,
                    })}
                  </div>
                </div>
                <span className="settings-value-pill">{appInfo?.version ? `v${appInfo.version}` : "Pi Nook"}</span>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.general.piRepository")}</div>
                  <div className="settings-desc">{t("settings.v3.general.piRepositoryDesc")}</div>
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
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("help.title")}</div>
                  <div className="settings-desc">{t("help.subtitle")}</div>
                </div>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small settings-open-help"
                    onClick={() => pushModal({ kind: "help" })}
                  >
                    <IconHelp size={14} /> {t("help.openCenter")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small settings-open-whats-new"
                    onClick={() => pushModal({ kind: "whats-new" })}
                  >
                    <IconBell size={14} /> {t("whatsNew.title")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small settings-replay-onboarding"
                    onClick={() => pushModal({ kind: "onboarding", payload: { replay: true } })}
                  >
                    <IconSparkles size={14} /> {t("onboarding.replay")}
                  </button>
                </div>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "appearance": {
        const nookStyle = sectionDef("appearance", "nook-style", t);
        const density = sectionDef("appearance", "density", t);
        return (
          <>
            <AppearanceSettings />
            <RegistrySection id={nookStyle.id} title={nookStyle.title} description={nookStyle.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.appearance.nookColors")}</div>
                  <div className="settings-desc">{t("settings.v3.appearance.nookDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "profiles" })}
                >
                  <IconPalette size={14} /> {t("settings.v3.appearance.nookColors")}…
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={density.id} title={density.title} description={density.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.appearance.density")}</div>
                  <div className="settings-desc">{t("settings.v3.appearance.densityDesc")}</div>
                </div>
                <div className="segmented" role="group" aria-label={t("settings.v3.appearance.density")}>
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
                      {t(option.labelKey)}
                    </button>
                  ))}
                </div>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "focus": {
        const nextAction = sectionDef("focus", "next-action", t);
        const sessions = sectionDef("focus", "sessions", t);
        const notifications = sectionDef("focus", "notifications", t);
        return (
          <>
            <RegistrySection id={nextAction.id} title={nextAction.title} description={nextAction.description}>
              <FocusSettingsSection />
            </RegistrySection>
            <RegistrySection id={sessions.id} title={sessions.title} description={sessions.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.focus.mode")}</div>
                  <div className="settings-desc">{t("settings.v3.focus.modeDesc")}</div>
                </div>
                <div className="segmented" role="group" aria-label={t("settings.v3.focus.mode")}>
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
                      {t(option.labelKey)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.focus.launchpad")}</div>
                  <div className="settings-desc">{t("settings.v3.focus.launchpadDesc")}</div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.showNewChatSections ? "is-on" : ""}`}
                  onClick={toggleLaunchpad}
                  aria-pressed={uiPrefs.showNewChatSections}
                  aria-label={t("settings.v3.focus.launchpad")}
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
                  {t("settings.v3.focus.calmDefaults")}
                </button>
                <span className="settings-desc settings-inline-desc">{t("settings.v3.focus.calmDefaultsDesc")}</span>
              </div>
            </RegistrySection>
            <RegistrySection
              id={notifications.id}
              title={notifications.title}
              description={notifications.description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.focus.quietNotifications")}</div>
                  <div className="settings-desc">{t("settings.v3.focus.quietDesc")}</div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.notifications ? "is-on" : ""}`}
                  onClick={toggleNotifications}
                  aria-pressed={uiPrefs.notifications}
                  aria-label={t("settings.v3.focus.quietNotifications")}
                >
                  <span />
                </button>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "language": {
        const formats = sectionDef("language", "formats", t);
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
        const composer = sectionDef("chat", "composer", t);
        const messages = sectionDef("chat", "messages", t);
        const contextUsage = sectionDef("chat", "context-usage", t);
        const behavior = sectionDef("chat", "behavior", t);
        return (
          <>
            <RegistrySection id={composer.id} title={composer.title} description={composer.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.focus.launchpad")}</div>
                  <div className="settings-desc">{t("settings.v3.focus.launchpadDesc")}</div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.showNewChatSections ? "is-on" : ""}`}
                  onClick={toggleLaunchpad}
                  aria-pressed={uiPrefs.showNewChatSections}
                  aria-label={t("settings.v3.focus.launchpad")}
                >
                  <span />
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={messages.id} title={messages.title} description={messages.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.chat.messageRendering")}</div>
                  <div className="settings-desc">{t("settings.v3.chat.messageRenderingDesc")}</div>
                </div>
                <span className="settings-value-pill">{t("settings.v3.common.builtIn")}</span>
              </div>
              <div className="settings-planned-note">
                <IconSparkles size={13} aria-hidden="true" />
                <span>{plannedNoteText("Planned · Per-message display options.", t)}</span>
              </div>
            </RegistrySection>
            <RegistrySection id={contextUsage.id} title={contextUsage.title} description={contextUsage.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.chat.contextBreakdown")}</div>
                  <div className="settings-desc">{t("settings.v3.chat.contextBreakdownDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small settings-open-context"
                  onClick={() => pushModal({ kind: "context" })}
                >
                  <IconActivity size={14} /> {t("settings.v3.chat.openContext")}
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={behavior.id} title={behavior.title} description={behavior.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.chat.autoScroll")}</div>
                  <div className="settings-desc">{t("settings.v3.chat.autoScrollDesc")}</div>
                </div>
                <span className="settings-value-pill">{t("settings.v3.common.builtIn")}</span>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.chat.queuedPrompts")}</div>
                  <div className="settings-desc">{t("settings.v3.chat.queuedPromptsDesc")}</div>
                </div>
                <span className="settings-value-pill">{t("settings.v3.common.composer")}</span>
              </div>
              <div className="settings-planned-note">
                <IconSparkles size={13} aria-hidden="true" />
                <span>{plannedNoteText("Planned · Configurable chat defaults and retry behavior.", t)}</span>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "agent": {
        const delegation = sectionDef("agent", "delegation", t);
        const permissionsSummary = sectionDef("agent", "permissions-summary", t);
        const tools = sectionDef("agent", "tools", t);
        const loop = sectionDef("agent", "loop", t);
        return (
          <>
            <RegistrySection id={delegation.id} title={delegation.title} description={delegation.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.agent.delegationModes")}</div>
                  <div className="settings-desc">{t("settings.v3.agent.delegationModesDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "swarm" })}
                >
                  <IconRobot size={14} /> {t("settings.v3.agent.openSwarm")}
                </button>
              </div>
              <div className="settings-planned-note">
                <IconSparkles size={13} aria-hidden="true" />
                <span>{plannedNoteText("Planned · Delegation presets and budgets.", t)}</span>
              </div>
            </RegistrySection>
            <RegistrySection
              id={permissionsSummary.id}
              title={permissionsSummary.title}
              description={permissionsSummary.description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.agent.permissionMode")}</div>
                  <div className="settings-desc">{t("settings.v3.agent.permissionModeDesc")}</div>
                </div>
                <span className="settings-value-pill" data-agent-permission-mode>
                  {permissionModeLabel}
                </span>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.agent.sandbox")}</div>
                  <div className="settings-desc">{t("settings.v3.agent.sandboxDesc")}</div>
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
                  <IconShieldLock size={14} /> {t("settings.v3.agent.configurePermissions")}
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={tools.id} title={tools.title} description={tools.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.agent.toolCatalog")}</div>
                  <div className="settings-desc">{t("settings.v3.agent.toolCatalogDesc")}</div>
                </div>
              </div>
              <div className="settings-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "skills" })}
                >
                  <IconBook2 size={14} /> {t("settings.v3.agent.openSkills")}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "mcp" })}
                >
                  <IconServer size={14} /> {t("settings.v3.agent.openMcp")}
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={loop.id} title={loop.title} description={loop.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.agent.steering")}</div>
                  <div className="settings-desc">{t("settings.v3.agent.steeringDesc")}</div>
                </div>
                <span className="settings-value-pill">{t("settings.v3.common.composer")}</span>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.agent.thinking")}</div>
                  <div className="settings-desc">{t("settings.v3.agent.thinkingDesc")}</div>
                </div>
                <span className="settings-value-pill">{t("settings.v3.common.composer")}</span>
              </div>
              <div className="settings-planned-note">
                <IconSparkles size={13} aria-hidden="true" />
                <span>{plannedNoteText("Planned · Configurable loop limits and retry budgets.", t)}</span>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "routines":
        return <RoutinesSettings />;
      case "models": {
        const defaults = sectionDef("models", "defaults", t);
        const providers = sectionDef("models", "providers", t);
        const routing = sectionDef("models", "routing", t);
        return (
          <>
            <RegistrySection id={defaults.id} title={defaults.title} description={defaults.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.models.activeModel")}</div>
                  <div className="settings-desc">
                    {modelLabel}
                    {availableModels.length > 0 ? ` · ${t("settings.v3.models.available", { count: availableModels.length })}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "model" })}
                >
                  <IconCpu size={14} /> {t("settings.v3.models.switch")}
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={providers.id} title={providers.title} description={providers.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.models.llmProviders")}</div>
                  <div className="settings-desc">{t("settings.v3.models.llmProvidersDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "providers" })}
                >
                  <IconServer size={14} /> {t("settings.v3.models.providers")}
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={routing.id} title={routing.title} description={routing.description}>
              <ModelRouterSettings />
            </RegistrySection>
          </>
        );
      }
      case "permissions":
        return <PermissionsSettings />;
      case "secrets":
        return <SecretsVaultSettings />;
      case "memory": {
        return (
          <>
            <RegistrySection
              id={sectionDef("memory", "memory-docs", t).id}
              title={sectionDef("memory", "memory-docs", t).title}
              description={sectionDef("memory", "memory-docs", t).description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.memory.protectedDocs")}</div>
                  <div className="settings-desc">{t("settings.v3.memory.protectedDocsDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small settings-open-memory"
                  onClick={() => pushModal({ kind: "memory" })}
                >
                  <IconBrain size={14} /> {t("settings.v3.memory.openMemory")}
                </button>
              </div>
            </RegistrySection>
            <RegistrySection
              id={sectionDef("memory", "facts", t).id}
              title={sectionDef("memory", "facts", t).title}
              description={sectionDef("memory", "facts", t).description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.memory.durableFacts")}</div>
                  <div className="settings-desc">{t("settings.v3.memory.durableFactsDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "memory" })}
                >
                  <IconBrain size={14} /> {t("settings.v3.memory.openMemory")}
                </button>
              </div>
            </RegistrySection>
            <RegistrySection
              id={sectionDef("memory", "project-map", t).id}
              title={sectionDef("memory", "project-map", t).title}
              description={sectionDef("memory", "project-map", t).description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.memory.projectDocs")}</div>
                  <div className="settings-desc">{t("settings.v3.memory.projectDocsDesc")}</div>
                </div>
              </div>
            </RegistrySection>
            <RegistrySection
              id={sectionDef("memory", "context", t).id}
              title={sectionDef("memory", "context", t).title}
              description={sectionDef("memory", "context", t).description}
            >
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.memory.contextSnapshots")}</div>
                  <div className="settings-desc">{t("settings.v3.memory.contextSnapshotsDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small settings-open-context-memory"
                  onClick={() => pushModal({ kind: "context" })}
                >
                  <IconActivity size={14} /> {t("settings.v3.chat.openContext")}
                </button>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "extensions": {
        const skills = sectionDef("extensions", "skills", t);
        const mcp = sectionDef("extensions", "mcp", t);
        const lsp = sectionDef("extensions", "lsp", t);
        return (
          <>
            <RegistrySection id={skills.id} title={skills.title} description={skills.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.extensions.agentSkills")}</div>
                  <div className="settings-desc">{t("settings.v3.extensions.agentSkillsDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "skills" })}
                >
                  <IconBook2 size={14} /> {t("settings.v3.agent.openSkills")}
                </button>
              </div>
            </RegistrySection>
            <PluginsSettings />
            <RegistrySection id={mcp.id} title={mcp.title} description={mcp.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.extensions.mcpServers")}</div>
                  <div className="settings-desc">{t("settings.v3.extensions.mcpServersDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "mcp" })}
                >
                  <IconServer size={14} /> {t("settings.v3.agent.openMcp")}
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={lsp.id} title={lsp.title} description={lsp.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.extensions.lspDiagnostics")}</div>
                  <div className="settings-desc">{t("settings.v3.extensions.lspDiagnosticsDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "diagnostics" })}
                >
                  <IconStethoscope size={14} /> {t("settings.v3.extensions.openDiagnostics")}
                </button>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "integrations": {
        const providers = sectionDef("integrations", "providers", t);
        return (
          <>
            <RegistrySection id={providers.id} title={providers.title} description={providers.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.integrations.providerHub")}</div>
                  <div className="settings-desc">{t("settings.v3.integrations.providerHubDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "providers" })}
                >
                  <IconServer size={14} /> {t("settings.v3.integrations.openProviderHub")}
                </button>
              </div>
            </RegistrySection>
            <BrowserSettingsSection />
          </>
        );
      }
      case "editor": {
        const workspace = sectionDef("editor", "workspace", t);
        const editorPrefs = sectionDef("editor", "editor-prefs", t);
        const inlineAi = sectionDef("editor", "inline-ai", t);
        return (
          <>
            <RegistrySection id={workspace.id} title={workspace.title} description={workspace.description}>
              <div className="path-row">
                <span className="settings-label">{t("settings.v3.editor.currentWorkspace")}</span>
                <code title={cwd}>{homeShorten(cwd, home) || cwd || t("settings.v3.common.noWorkspace")}</code>
              </div>
              <div className="settings-desc">{t("settings.v3.editor.workspaceDesc")}</div>
              <div className="settings-row settings-ide-entry">
                <div>
                  <div className="settings-label">{t("ide.open")}</div>
                  <div className="settings-desc">{t("ide.openDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-accent btn-small settings-open-ide"
                  onClick={() => openIde()}
                  disabled={!cwd}
                >
                  <IconCode size={14} /> {t("ide.open")}
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={editorPrefs.id} title={editorPrefs.title} description={editorPrefs.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.editor.wordWrap")}</div>
                  <div className="settings-desc">{t("settings.v3.editor.wordWrapDesc")}</div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.ide.wordWrap ? "is-on" : ""}`}
                  onClick={() => void updateUiPrefs({ ide: { wordWrap: !uiPrefs.ide.wordWrap } })}
                  aria-pressed={uiPrefs.ide.wordWrap}
                  aria-label={t("settings.v3.editor.wordWrap")}
                >
                  <span />
                </button>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.editor.fontSize")}</div>
                  <div className="settings-desc">{t("settings.v3.editor.fontSizeDesc")}</div>
                </div>
                <div className="settings-number-control">
                  <input
                    className="text-input settings-number-input editor-font-size"
                    type="number"
                    min={10}
                    max={24}
                    step={1}
                    value={fontSizeDraft}
                    aria-label={t("settings.v3.editor.fontSizeAria")}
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
                  <div className="settings-label">{t("settings.v3.editor.tabSize")}</div>
                  <div className="settings-desc">{t("settings.v3.editor.tabSizeDesc")}</div>
                </div>
                <div className="segmented" role="group" aria-label={t("settings.v3.editor.tabSize")}>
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
                  <div className="settings-label">{t("settings.v3.editor.autoSave")}</div>
                  <div className="settings-desc">{t("settings.v3.editor.autoSaveDesc")}</div>
                </div>
                <button
                  type="button"
                  className={`toggle ${uiPrefs.ide.autoSave ? "is-on" : ""}`}
                  onClick={() => void updateUiPrefs({ ide: { autoSave: !uiPrefs.ide.autoSave } })}
                  aria-pressed={uiPrefs.ide.autoSave}
                  aria-label={t("settings.v3.editor.autoSave")}
                >
                  <span />
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={inlineAi.id} title={inlineAi.title} description={inlineAi.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("ide.inlineAiTitle")}</div>
                  <div className="settings-desc">{t("ide.openDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-small settings-open-ide-inline"
                  onClick={() => openIde()}
                  disabled={!cwd}
                >
                  <IconSparkles size={14} /> {t("ide.open")}
                </button>
              </div>
            </RegistrySection>
          </>
        );
      }
      case "voice": {
        return (
          <>
            <PlannedSection
              section={sectionDef("voice", "dictation", t)}
              note="Coming in v0.5.0 · Voice dictation and speech input."
            />
            <PlannedSection
              section={sectionDef("voice", "stt", t)}
              note="Coming in v0.5.0 · Speech-to-text providers and models."
            />
            <PlannedSection
              section={sectionDef("voice", "read-aloud", t)}
              note="Coming in v0.5.0 · Text-to-speech and read aloud voices."
            />
          </>
        );
      }
      case "accessibility": {
        const motion = sectionDef("accessibility", "motion", t);
        const contrast = sectionDef("accessibility", "contrast", t);
        return (
          <>
            <AccessibilitySettings />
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
                  <div className="settings-label">{t("settings.v3.accessibility.contrast")}</div>
                  <div className="settings-desc">{t("settings.v3.accessibility.contrastDesc")}</div>
                </div>
                <div className="segmented" role="group" aria-label={t("settings.v3.accessibility.contrast")}>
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
                      {t(option.labelKey)}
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
          <RemoteAccessSettings
            active={category === "remote"}
            sections={{
              accounts: sectionDef("remote", "accounts", t),
              pairing: sectionDef("remote", "pairing", t),
              audit: sectionDef("remote", "audit", t),
            }}
          />
        );
      }
      case "about": {
        const data = sectionDef("about", "data", t);
        const diagnostics = sectionDef("about", "diagnostics", t);
        const migrationDef = sectionDef("about", "migration", t);
        const version = sectionDef("about", "version", t);
        return (
          <>
            <RegistrySection id={data.id} title={data.title} description={data.description}>
              <div className="path-row">
                <span className="settings-label">{t("settings.v3.about.piRuntime")}</span>
                <code title={appInfo?.piEntry || appInfo?.piBinary}>{runtimeLabel}</code>
              </div>
              <div className="path-row">
                <span className="settings-label">{t("settings.v3.about.agentDirectory")}</span>
                <code title={appInfo?.agentDir}>{homeShorten(appInfo?.agentDir || "", home)}</code>
              </div>
              <div className="path-row">
                <span className="settings-label">{t("settings.v3.about.sessions")}</span>
                <code title={appInfo?.sessionRoot}>{homeShorten(appInfo?.sessionRoot || "", home)}</code>
              </div>
              <div className="settings-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => void window.piDesktop.openPath(appInfo?.agentDir || "")}
                >
                  <IconFolderOpen size={14} /> {t("settings.v3.about.openAgentFolder")}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => void window.piDesktop.openPath(appInfo?.sessionRoot || "")}
                >
                  <IconFolder size={14} /> {t("settings.v3.about.openSessions")}
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={diagnostics.id} title={diagnostics.title} description={diagnostics.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.about.doctor")}</div>
                  <div className="settings-desc">{t("settings.v3.about.doctorDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => pushModal({ kind: "doctor" })}
                >
                  <IconStethoscope size={14} /> {t("settings.v3.about.openDoctor")}
                </button>
              </div>
            </RegistrySection>
            <RegistrySection id={migrationDef.id} title={migrationDef.title} description={migrationDef.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.about.importFromPi")}</div>
                  <div className="settings-desc">
                    {t("settings.v3.about.importDesc", {
                      path: homeShorten(
                        migration?.legacySessionRoot || appInfo?.legacySessionRoot || "~/.pi/agent/sessions",
                        home,
                      ),
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  disabled={importing}
                  onClick={() => void handleImport()}
                >
                  <IconDownload size={14} /> {importing ? t("settings.v3.about.importing") : t("settings.v3.about.importSessions")}
                </button>
              </div>
              <div className="settings-desc settings-migration-note">
                {importResult
                  ? t("settings.v3.about.lastImport", {
                      copied: importResult.copied,
                      skipped: importResult.skipped,
                      total: importResult.total,
                    })
                  : migration
                    ? t("settings.v3.about.legacySessions", {
                        legacy: migration.legacySessionCount,
                        nook: migration.nookSessionCount,
                      })
                    : t("settings.v3.about.noImport")}
              </div>
            </RegistrySection>
            <RegistrySection id={version.id} title={version.title} description={version.description}>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.about.applicationVersion")}</div>
                  <div className="settings-desc">{t("settings.v3.about.appDesc")}</div>
                </div>
                <span className="settings-value-pill">{appInfo?.version ? `v${appInfo.version}` : t("settings.v3.about.unknown")}</span>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.about.runtime")}</div>
                  <div className="settings-desc">
                    {runtimeLabel}
                    {appInfo?.electron ? ` · Electron ${appInfo.electron}` : ""}
                  </div>
                </div>
                <span className="settings-value-pill">{appInfo?.platform || "desktop"}</span>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("settings.v3.about.pi")}</div>
                  <div className="settings-desc">{t("settings.v3.about.piDesc")}</div>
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
                  <div className="settings-label">{t("settings.v3.general.piRepository")}</div>
                  <div className="settings-desc">{t("settings.v3.about.piRepoDesc")}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => void window.piDesktop.openExternal("https://github.com/earendil-works/pi")}
                >
                  <IconExternalLink size={14} /> GitHub
                </button>
              </div>
              <div className="settings-row">
                <div>
                  <div className="settings-label">{t("help.title")}</div>
                  <div className="settings-desc">{t("help.subtitle")}</div>
                </div>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small settings-about-open-help"
                    onClick={() => pushModal({ kind: "help" })}
                  >
                    <IconHelp size={14} /> {t("help.openCenter")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small settings-about-open-whats-new"
                    onClick={() => pushModal({ kind: "whats-new" })}
                  >
                    <IconBell size={14} /> {t("whatsNew.title")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small settings-about-replay-onboarding"
                    onClick={() => pushModal({ kind: "onboarding", payload: { replay: true } })}
                  >
                    <IconSparkles size={14} /> {t("onboarding.replay")}
                  </button>
                </div>
              </div>
              <div className="settings-credit">{t("settings.v3.about.credit")}</div>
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
                aria-label={t("settings.v3.searchAria")}
                placeholder={t("settings.v3.searchPlaceholder")}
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
                  aria-label={t("settings.v3.clearSearch")}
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
              aria-label={t("settings.v3.searchResultsAria")}
            >
              {results.length === 0 ? (
                <div className="settings-search-empty" role="status">
                  {t("settings.v3.noResults")}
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
                    title={categoryDescription(item, t)}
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
                  <p className="settings-pane-desc">{categoryDescription(item, t)}</p>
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

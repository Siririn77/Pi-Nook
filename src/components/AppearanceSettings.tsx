import React, { useMemo } from "react";
import { IconCheck, IconPalette } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";

export function AppearanceSettings({ onOpenStudio }: { onOpenStudio?: () => void }) {
  const { t } = useI18n();
  const themes = useApp((s) => s.themes);
  const activeThemeId = useApp((s) => s.activeThemeId);
  const setActiveTheme = useApp((s) => s.setActiveTheme);
  const settings = useApp((s) => s.settings);
  const updateSettings = useApp((s) => s.updateSettings);
  const pushModal = useApp((s) => s.pushModal);

  const activeTheme = useMemo(
    () => themes.find((theme) => theme.id === activeThemeId) || themes.find((theme) => theme.id === "nocturne") || null,
    [themes, activeThemeId],
  );
  const activeName = activeTheme?.name || "Nocturne";
  const fontScaleLabel: Record<string, string> = {
    small: t("appearance.fontSmall"),
    medium: t("appearance.fontDefault"),
    large: t("appearance.fontLarge"),
  };
  const openStudio = onOpenStudio || (() => pushModal({ kind: "themeStudio" }));

  return (
    <>
      <section className="settings-section appearance-section" data-settings-section="themes" tabIndex={-1}>
        <div className="settings-section-title">{t("appearance.title")}</div>
        <div className="settings-row">
          <div>
            <div className="settings-label">{t("appearance.theme")}</div>
            <div className="settings-desc">
              {activeTheme?.description || t("appearance.themeDescFallback")}
            </div>
          </div>
          <span className="badge badge-accent" data-theme-active-badge>{activeName}</span>
        </div>
        <div className="settings-row appearance-theme-row" data-settings-section="theme-studio" tabIndex={-1}>
          <div>
            <div className="settings-label">{t("appearance.themeLibrary")}</div>
            <div className="settings-desc">{t("appearance.themeLibraryDesc")}</div>
          </div>
          <button type="button" className="btn btn-ghost btn-small appearance-open-studio" onClick={openStudio}>
            <IconPalette size={14} /> {t("appearance.themeStudio")}
          </button>
        </div>
        <div className="settings-theme-strip" role="group" aria-label={t("appearance.themeLibrary")}>
          {themes.map((theme) => {
            const active = theme.id === activeThemeId;
            return (
              <button
                key={theme.id}
                type="button"
                className={`settings-theme-chip ${active ? "is-active" : ""}`}
                aria-pressed={active}
                onClick={() => void setActiveTheme(theme.id)}
                title={theme.description || theme.name}
                data-theme-id={theme.id}
              >
                <span
                  className="settings-theme-swatch"
                  style={{ background: theme.tokens.bg, borderColor: theme.tokens.border }}
                  aria-hidden="true"
                >
                  <span style={{ background: theme.tokens.surface }} />
                  <span style={{ background: theme.tokens.accent }} />
                  <span style={{ background: theme.tokens.accentAlt }} />
                </span>
                <span className="settings-theme-name">{theme.name}</span>
                {active && <IconCheck size={12} className="settings-theme-check" />}
              </button>
            );
          })}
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
                className={settings.fontScale === scale ? "is-active" : ""}
                aria-pressed={settings.fontScale === scale}
                data-font-scale={scale}
                onClick={() => updateSettings({ fontScale: scale })}
              >
                {fontScaleLabel[scale] || scale}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-row">
          <div>
            <div className="settings-label">{t("appearance.reducedMotion")}</div>
            <div className="settings-desc">{t("appearance.reducedMotionDesc")}</div>
          </div>
          <button
            type="button"
            className={`toggle ${settings.reducedMotion ? "is-on" : ""}`}
            onClick={() => updateSettings({ reducedMotion: !settings.reducedMotion })}
            aria-pressed={settings.reducedMotion}
            aria-label={t("appearance.reducedMotion")}
          >
            <span />
          </button>
        </div>
        <div className="settings-actions">
          <button type="button" className="btn btn-ghost btn-small" onClick={openStudio}>
            <IconPalette size={14} /> {t("appearance.customize")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={() => void setActiveTheme("nocturne")}
            disabled={activeThemeId === "nocturne"}
          >
            {t("appearance.reset")}
          </button>
        </div>
      </section>
    </>
  );
}

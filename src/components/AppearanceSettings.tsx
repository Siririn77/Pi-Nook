import React, { useMemo } from "react";
import { IconCheck, IconPalette } from "@tabler/icons-react";
import { useApp } from "../state/store";

export function AppearanceSettings({ onOpenStudio }: { onOpenStudio?: () => void }) {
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
  const openStudio = onOpenStudio || (() => pushModal({ kind: "themeStudio" }));

  return (
    <>
      <section className="settings-section appearance-section">
        <div className="settings-section-title">Appearance</div>
        <div className="settings-row">
          <div>
            <div className="settings-label">Theme</div>
            <div className="settings-desc">
              {activeTheme?.description || "Pick a theme or build your own in Theme Studio."}
            </div>
          </div>
          <span className="badge badge-accent" data-theme-active-badge>{activeName}</span>
        </div>
        <div className="settings-row appearance-theme-row">
          <div>
            <div className="settings-label">Theme library</div>
            <div className="settings-desc">Built-in palettes and your custom themes. Changes apply live per profile.</div>
          </div>
          <button type="button" className="btn btn-ghost btn-small appearance-open-studio" onClick={openStudio}>
            <IconPalette size={14} /> Theme Studio
          </button>
        </div>
        <div className="settings-theme-strip" role="group" aria-label="Theme library">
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
            <div className="settings-label">Font size</div>
            <div className="settings-desc">Scales chat typography across the app.</div>
          </div>
          <div className="segmented" role="group" aria-label="Font size">
            {(["small", "medium", "large"] as const).map((scale) => (
              <button
                key={scale}
                type="button"
                className={settings.fontScale === scale ? "is-active" : ""}
                aria-pressed={settings.fontScale === scale}
                data-font-scale={scale}
                onClick={() => updateSettings({ fontScale: scale })}
              >
                {scale}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-row">
          <div>
            <div className="settings-label">Reduced motion</div>
            <div className="settings-desc">Disable non-essential transitions and animations.</div>
          </div>
          <button
            type="button"
            className={`toggle ${settings.reducedMotion ? "is-on" : ""}`}
            onClick={() => updateSettings({ reducedMotion: !settings.reducedMotion })}
            aria-pressed={settings.reducedMotion}
            aria-label="Reduced motion"
          >
            <span />
          </button>
        </div>
        <div className="settings-actions">
          <button type="button" className="btn btn-ghost btn-small" onClick={openStudio}>
            <IconPalette size={14} /> Customize theme…
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={() => void setActiveTheme("nocturne")}
            disabled={activeThemeId === "nocturne"}
          >
            Reset to Nocturne
          </button>
        </div>
      </section>
    </>
  );
}

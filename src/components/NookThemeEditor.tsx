import React, { useEffect, useMemo, useRef, useState } from "react";
import { IconCheck, IconDeviceFloppy, IconPalette, IconRotateClockwise, IconTrash, IconX } from "@tabler/icons-react";
import { useApp } from "../state/store";
import type { AgentProfileInfo, NookTheme } from "../types";
import {
  DEFAULT_NOOK_THEME,
  NOOK_THEME_PRESETS,
  isHexColor,
  nookThemeStyle,
  normalizeNookTheme,
  resolveProfileNookTheme,
  sameNookTheme,
} from "../lib/nook-theme";
import { isComposingEvent } from "../lib/keyboard";
import { NookFigure } from "./NookFigure";

export interface NookThemeEditorProps {
  profile: AgentProfileInfo;
  busy?: boolean;
  disabled?: boolean;
  onClose?: () => void;
}

const FIELDS: Array<{ key: keyof NookTheme; label: string; hint: string }> = [
  { key: "primary", label: "Body", hint: "Head gradient start" },
  { key: "secondary", label: "Mid", hint: "Head gradient middle, aura and outlines" },
  { key: "accent", label: "Accent", hint: "Head gradient end, hands and details" },
  { key: "eyes", label: "Eyes", hint: "Eye color" },
];

export function NookThemeEditor({ profile, busy = false, disabled = false, onClose }: NookThemeEditorProps) {
  const setNookTheme = useApp((s) => s.setNookTheme);
  const nookPresets = useApp((s) => s.nookPresets);
  const loadNookPresets = useApp((s) => s.loadNookPresets);
  const saveNookPreset = useApp((s) => s.saveNookPreset);
  const deleteNookPreset = useApp((s) => s.deleteNookPreset);
  const [draft, setDraft] = useState<NookTheme>(() => resolveProfileNookTheme(profile));
  const [saving, setSaving] = useState<"save" | "reset" | null>(null);
  const [presetName, setPresetName] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);
  const [removingPresetId, setRemovingPresetId] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const loadedPresetsRef = useRef(false);

  // Load the global custom preset library once per editor mount.
  useEffect(() => {
    if (loadedPresetsRef.current) return;
    loadedPresetsRef.current = true;
    void loadNookPresets().catch(() => undefined);
  }, [loadNookPresets]);

  // Re-sync only when this profile's saved palette changes (or the profile itself changes),
  // so unrelated store updates never clobber an unsaved draft.
  const savedKey = `${profile.id}:${profile.nook ? JSON.stringify(profile.nook) : ""}:${profile.nookCustom ? "1" : "0"}`;
  const syncedKeyRef = useRef(savedKey);
  useEffect(() => {
    if (syncedKeyRef.current === savedKey) return;
    syncedKeyRef.current = savedKey;
    setDraft(resolveProfileNookTheme(profile));
  }, [profile, savedKey]);

  const fieldValidity = useMemo(
    () => ({
      primary: isHexColor(draft.primary),
      secondary: isHexColor(draft.secondary),
      accent: isHexColor(draft.accent),
      eyes: isHexColor(draft.eyes),
    }),
    [draft],
  );
  const valid = fieldValidity.primary && fieldValidity.secondary && fieldValidity.accent && fieldValidity.eyes;
  const customPresets = useMemo(
    () =>
      (Array.isArray(nookPresets) ? nookPresets : []).filter((preset) =>
        Boolean(preset && typeof preset.id === "string" && preset.id && typeof preset.name === "string" && preset.name && preset.theme),
      ),
    [nookPresets],
  );
  const presetItems = useMemo(
    () => [
      ...NOOK_THEME_PRESETS.map((preset) => ({ key: preset.id, name: preset.name, theme: preset.theme, custom: false })),
      ...customPresets.map((preset) => ({ key: `custom:${preset.id}`, name: preset.name, theme: preset.theme, custom: true })),
    ],
    [customPresets],
  );
  const locked = Boolean(busy || disabled || saving || savingPreset || removingPresetId);
  const canReset = !locked && Boolean(profile.nookCustom || profile.nook);
  const canSave = valid && !locked;
  const canSavePreset = valid && !locked && presetName.trim().length > 0;

  const updateField = (key: keyof NookTheme, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const normalizeField = (key: keyof NookTheme) => {
    setDraft((current) => {
      const value = current[key];
      return isHexColor(value) ? { ...current, [key]: value.toLowerCase() } : current;
    });
  };

  const save = async () => {
    if (locked || inFlightRef.current) return;
    const theme = normalizeNookTheme(draft);
    if (!theme) return;
    inFlightRef.current = true;
    setSaving("save");
    try {
      const ok = await setNookTheme(profile.id, theme);
      if (ok) setDraft(theme);
    } finally {
      inFlightRef.current = false;
      setSaving(null);
    }
  };

  const reset = async () => {
    if (!canReset || inFlightRef.current) return;
    inFlightRef.current = true;
    setSaving("reset");
    try {
      const ok = await setNookTheme(profile.id, null);
      if (ok) setDraft({ ...DEFAULT_NOOK_THEME });
    } finally {
      inFlightRef.current = false;
      setSaving(null);
    }
  };

  const savePreset = async () => {
    if (locked || inFlightRef.current) return;
    const theme = normalizeNookTheme(draft);
    const name = presetName.trim();
    if (!theme || !name) return;
    inFlightRef.current = true;
    setSavingPreset(true);
    try {
      const saved = await saveNookPreset(name, theme);
      if (saved) setPresetName("");
    } finally {
      inFlightRef.current = false;
      setSavingPreset(false);
    }
  };

  const removePreset = async (id: string) => {
    if (locked || inFlightRef.current) return;
    inFlightRef.current = true;
    setRemovingPresetId(id);
    try {
      await deleteNookPreset(id);
    } finally {
      inFlightRef.current = false;
      setRemovingPresetId(null);
    }
  };

  const onPresetKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const key = event.key;
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(key)) return;
    event.preventDefault();
    const count = presetItems.length;
    if (!count) return;
    let nextIndex = index;
    if (key === "ArrowRight" || key === "ArrowDown") nextIndex = (index + 1) % count;
    else if (key === "ArrowLeft" || key === "ArrowUp") nextIndex = (index - 1 + count) % count;
    else if (key === "Home") nextIndex = 0;
    else if (key === "End") nextIndex = count - 1;
    const group = event.currentTarget.closest(".nook-presets");
    const buttons = group ? Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]')) : [];
    buttons[nextIndex]?.focus();
    if (!locked) setDraft({ ...presetItems[nextIndex].theme });
  };

  return (
    <section
      className={`nook-theme-editor ${locked ? "is-busy" : ""}`.trim()}
      aria-label={`Nook colors for ${profile.name}`}
      data-nook-editor-profile={profile.id}
    >
      <div className="nook-editor-head">
        <div className="nook-theme-preview" style={nookThemeStyle(draft)} data-nook-preview="true">
          <NookFigure state="rest" decorative />
        </div>
        <div className="nook-editor-heading">
          <div className="nook-editor-title-row">
            <span className="nook-editor-title">
              <IconPalette size={15} aria-hidden="true" />
              <span>Nook colors</span>
            </span>
            <span className="nook-editor-profile-name">{profile.name}</span>
            {onClose && (
              <button
                type="button"
                className="nook-editor-close"
                aria-label="Close Nook color editor"
                title="Close Nook color editor"
                onClick={onClose}
              >
                <IconX size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="nook-editor-preview-label">Live preview · {profile.name}</div>
          <div className="nook-editor-note">Saved per profile — export carries the palette, never secrets.</div>
        </div>
      </div>

      <div className="nook-presets" role="radiogroup" aria-label="Nook palette presets">
        {NOOK_THEME_PRESETS.map((preset, index) => {
          const active = sameNookTheme(draft, preset.theme);
          return (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`nook-preset ${active ? "is-active" : ""}`.trim()}
              title={preset.description || preset.name}
              disabled={locked}
              onClick={() => setDraft({ ...preset.theme })}
              onKeyDown={(event) => onPresetKeyDown(event, index)}
            >
              <span className="nook-preset-swatch" aria-hidden="true">
                <span style={{ background: preset.theme.primary }} />
                <span style={{ background: preset.theme.secondary }} />
                <span style={{ background: preset.theme.accent }} />
              </span>
              <span className="nook-preset-name">{preset.name}</span>
            </button>
          );
        })}
        {customPresets.map((preset, index) => {
          const active = sameNookTheme(draft, preset.theme);
          const removing = removingPresetId === preset.id;
          return (
            <div className="nook-preset-wrap" key={`custom:${preset.id}`}>
              <button
                type="button"
                role="radio"
                aria-checked={active}
                className={`nook-preset is-custom ${active ? "is-active" : ""}`.trim()}
                title={`${preset.name} · custom preset`}
                disabled={locked}
                onClick={() => setDraft({ ...preset.theme })}
                onKeyDown={(event) => onPresetKeyDown(event, NOOK_THEME_PRESETS.length + index)}
              >
                <span className="nook-preset-swatch" aria-hidden="true">
                  <span style={{ background: preset.theme.primary }} />
                  <span style={{ background: preset.theme.secondary }} />
                  <span style={{ background: preset.theme.accent }} />
                </span>
                <span className="nook-preset-name">{preset.name}</span>
                <span className="nook-preset-custom-badge">Custom</span>
              </button>
              <button
                type="button"
                className="nook-preset-remove"
                aria-label={`Delete preset ${preset.name}`}
                title="Delete preset"
                disabled={locked || removing}
                onClick={() => void removePreset(preset.id)}
              >
                <IconTrash size={12} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>

      <div className="nook-preset-form">
        <input
          type="text"
          className="nook-preset-name-input"
          aria-label="Preset name"
          placeholder="Save current colors as preset…"
          maxLength={40}
          value={presetName}
          spellCheck={false}
          autoComplete="off"
          disabled={locked}
          onChange={(event) => setPresetName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isComposingEvent(event)) {
              event.preventDefault();
              void savePreset();
            }
          }}
        />
        <button
          type="button"
          className="nook-preset-add-btn"
          onClick={() => void savePreset()}
          disabled={!canSavePreset}
        >
          <IconDeviceFloppy size={14} aria-hidden="true" />
          {savingPreset ? "Saving…" : "Save preset"}
        </button>
      </div>

      <div className="nook-color-grid">
        {FIELDS.map((field) => {
          const value = draft[field.key];
          const invalid = value.length > 0 && !isHexColor(value);
          const errorId = `nook-color-error-${profile.id}-${field.key}`;
          return (
            <div className="nook-color-row" key={field.key} data-nook-field={field.key}>
              <span className="nook-color-label">{field.label}</span>
              <input
                type="color"
                className="nook-color-input"
                aria-label={`${field.label} color picker`}
                value={fieldValidity[field.key] ? value.toLowerCase() : DEFAULT_NOOK_THEME[field.key]}
                disabled={locked}
                onChange={(event) => updateField(field.key, event.target.value.toLowerCase())}
              />
              <input
                type="text"
                className={`nook-color-hex ${invalid ? "is-invalid" : ""}`.trim()}
                dir="ltr"
                aria-label={`${field.label} hex color`}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? errorId : undefined}
                value={value}
                maxLength={7}
                spellCheck={false}
                autoComplete="off"
                disabled={locked}
                title={field.hint}
                onChange={(event) => updateField(field.key, event.target.value)}
                onBlur={() => normalizeField(field.key)}
              />
              {invalid && (
                <span className="nook-editor-error" id={errorId} role="alert">
                  Use #rrggbb
                </span>
              )}
            </div>
          );
        })}
      </div>

      <div className="nook-editor-actions">
        <button
          type="button"
          className="btn btn-ghost btn-small nook-editor-reset"
          onClick={() => void reset()}
          disabled={!canReset}
        >
          <IconRotateClockwise size={14} aria-hidden="true" />
          {saving === "reset" ? "Resetting…" : "Reset"}
        </button>
        <button
          type="button"
          className="btn btn-accent btn-small nook-editor-save"
          onClick={() => void save()}
          disabled={!canSave}
        >
          <IconCheck size={14} aria-hidden="true" />
          {saving === "save" ? "Saving…" : "Save"}
        </button>
      </div>
    </section>
  );
}

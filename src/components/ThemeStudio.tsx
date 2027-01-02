import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconCheck,
  IconCopy,
  IconDownload,
  IconPalette,
  IconPlus,
  IconRefresh,
  IconTrash,
  IconUpload,
  IconWand,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { ModalShell } from "./ModalShell";
import { ColorField, normalizeHexColor } from "./ui";
import {
  NOCTURNE_THEME_SPEC,
  NOCTURNE_TOKEN_DEFAULTS,
  auditThemeContrast,
  autoFixThemeContrast,
  deriveThemeTokens,
  normalizeThemeSpec,
  type ThemeRecord,
  type ThemeSaveInput,
  type ThemeSpec,
  type ThemeTokens,
} from "../lib/theme-spec";
import { applyThemeToDocument } from "../lib/theme-css";
import { useI18n } from "../lib/i18n";

interface Draft {
  themeId?: string;
  source: "custom" | "nook";
  name: string;
  description: string;
  spec: ThemeSpec;
}

function cloneSpec(spec: ThemeSpec): ThemeSpec {
  return JSON.parse(JSON.stringify(spec)) as ThemeSpec;
}

function specFromTheme(theme: ThemeRecord | null | undefined): ThemeSpec {
  if (theme?.spec) {
    const normalized = normalizeThemeSpec(theme.spec);
    if (normalized) return cloneSpec(normalized);
  }
  const tokens = theme?.tokens;
  if (!tokens) return cloneSpec(NOCTURNE_THEME_SPEC);
  return {
    schema: 1,
    seeds: {
      background: tokens.bg,
      surface: tokens.surface,
      accent: tokens.accent,
      accentAlt: tokens.accentAlt,
      nook: { ...tokens.nook },
    },
    style: { ...NOCTURNE_THEME_SPEC.style },
  };
}

function draftFromTheme(theme: ThemeRecord, asCopy: boolean, copyName: (name: string) => string): Draft {
  const editable = theme.source !== "builtin" && !asCopy;
  return {
    ...(editable ? { themeId: theme.id } : {}),
    source: theme.source === "nook" ? "nook" : "custom",
    name: editable ? theme.name : copyName(theme.name),
    description: theme.description || "",
    spec: specFromTheme(theme),
  };
}

function newDraft(defaultName: string): Draft {
  return {
    source: "custom",
    name: defaultName,
    description: "",
    spec: cloneSpec(NOCTURNE_THEME_SPEC),
  };
}

function StudioColorField({
  label,
  value,
  onChange,
  ariaLabel,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
}) {
  const { t } = useI18n();
  const effectiveLabel = ariaLabel || label;
  const invalid = normalizeHexColor(value) === null;
  // ThemeStudio keeps spec-level hex validation (normalizeThemeSpec) and its own skin classes.
  return (
    <ColorField
      label={label}
      value={value}
      onChange={(next) => {
        const trimmed = next.trim();
        const normalized = normalizeHexColor(trimmed);
        onChange(normalized && !trimmed.startsWith("#") ? normalized : trimmed);
      }}
      error={invalid ? t("studio.errSeeds") : undefined}
      validate={false}
      className="theme-studio-color-field"
      labelClassName="theme-studio-field-label"
      rowClassName="theme-studio-color-input"
      swatchClassName=""
      hexClassName="theme-studio-hex-input"
      swatchLabel={t("studio.colorAria", { label: effectiveLabel })}
      hexAriaLabel={t("studio.hexAria", { label: effectiveLabel })}
      hexDir="ltr"
      maxLength={7}
      placeholder=""
    />
  );
}

function StyleSegmented<T extends string>({
  label,
  value,
  options,
  optionLabels,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly T[];
  optionLabels?: Record<string, string>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="theme-studio-style-row">
      <span className="theme-studio-field-label">{label}</span>
      <div className="segmented theme-studio-seg" role="group" aria-label={label}>
        {options.map((option) => (
          <button
            key={option}
            type="button"
            className={value === option ? "is-active" : ""}
            aria-pressed={value === option}
            onClick={() => onChange(option)}
          >
            {optionLabels?.[option] || option}
          </button>
        ))}
      </div>
    </div>
  );
}

function Swatch({ theme, size = "md" }: { theme: ThemeRecord; size?: "sm" | "md" | "lg" }) {
  return (
    <span
      className={`theme-studio-swatch theme-studio-swatch-${size}`}
      style={{ background: theme.tokens.bg, borderColor: theme.tokens.border }}
      aria-hidden="true"
    >
      <span style={{ background: theme.tokens.surface }} />
      <span style={{ background: theme.tokens.accent }} />
      <span style={{ background: theme.tokens.accentAlt }} />
    </span>
  );
}

export function ThemeStudio() {
  const { t, tp, language } = useI18n();
  const themes = useApp((s) => s.themes);
  const activeThemeId = useApp((s) => s.activeThemeId);
  const setActiveTheme = useApp((s) => s.setActiveTheme);
  const saveTheme = useApp((s) => s.saveTheme);
  const deleteTheme = useApp((s) => s.deleteTheme);
  const refreshThemes = useApp((s) => s.refreshThemes);
  const pushToast = useApp((s) => s.pushToast);
  const setModal = useApp((s) => s.setModal);

  const activeTheme = useMemo(
    () => themes.find((theme) => theme.id === activeThemeId) || themes.find((theme) => theme.id === "nocturne") || null,
    [themes, activeThemeId],
  );
  const initialTheme = activeTheme || themes[0] || null;
  const [selectedId, setSelectedId] = useState<string>(initialTheme ? initialTheme.id : "__new__");
  const [draft, setDraft] = useState<Draft>(() =>
    initialTheme
      ? draftFromTheme(initialTheme, initialTheme.source === "builtin", (name) =>
          t("studio.copyName", { name }),
        )
      : newDraft(t("studio.defaultName")),
  );
  const [fixedTokens, setFixedTokens] = useState<ThemeTokens | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeThemeRef = useRef<ThemeRecord | null>(activeTheme);
  activeThemeRef.current = activeTheme;

  useEffect(() => {
    if (themes.length === 0) void refreshThemes();
  }, [themes.length, refreshThemes]);

  const normalizedSpec = useMemo(() => (draft ? normalizeThemeSpec(draft.spec) : null), [draft]);
  const derived = useMemo(() => {
    if (!normalizedSpec || !draft) return null;
    return deriveThemeTokens(normalizedSpec, {
      name: draft.name.trim() || t("studio.untitled"),
      description: draft.description.trim() || undefined,
      source: draft.source,
    });
  }, [normalizedSpec, draft, language]);
  const effectiveTokens = fixedTokens || derived;
  const audit = useMemo(() => (effectiveTokens ? auditThemeContrast(effectiveTokens) : null), [effectiveTokens]);
  const previewTheme = useMemo<ThemeRecord | null>(() => {
    if (!draft || !normalizedSpec || !effectiveTokens) return null;
    const now = Date.now();
    return {
      id: draft.themeId || "theme-studio-preview",
      name: draft.name.trim() || t("studio.untitled"),
      description: draft.description.trim() || undefined,
      tokens: effectiveTokens,
      spec: normalizedSpec,
      source: draft.source,
      createdAt: now,
      updatedAt: now,
    };
  }, [draft, normalizedSpec, effectiveTokens, language]);

  useEffect(() => {
    if (previewTheme) applyThemeToDocument(previewTheme, { preview: true });
  }, [previewTheme]);

  useEffect(() => {
    return () => {
      const state = useApp.getState();
      const current = state.themes.find((theme) => theme.id === state.activeThemeId) || null;
      applyThemeToDocument(current);
    };
  }, []);

  const selectedTheme = useMemo(() => themes.find((theme) => theme.id === selectedId) || null, [themes, selectedId]);
  const customCount = useMemo(() => themes.filter((theme) => theme.source !== "builtin").length, [themes]);

  const patchDraft = (patch: Partial<Draft>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    setFixedTokens(null);
    setSaveError("");
  };

  const patchSeed = (key: "background" | "surface" | "accent" | "accentAlt", value: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return { ...prev, spec: { ...prev.spec, seeds: { ...prev.spec.seeds, [key]: value } } };
    });
    setFixedTokens(null);
    setSaveError("");
  };

  const patchNook = (key: keyof ThemeSpec["seeds"]["nook"], value: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        spec: { ...prev.spec, seeds: { ...prev.spec.seeds, nook: { ...prev.spec.seeds.nook, [key]: value } } },
      };
    });
    setFixedTokens(null);
    setSaveError("");
  };

  const patchStyle = (key: keyof ThemeSpec["style"], value: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return { ...prev, spec: { ...prev.spec, style: { ...prev.spec.style, [key]: value } } };
    });
    setFixedTokens(null);
    setSaveError("");
  };

  const selectTheme = (theme: ThemeRecord) => {
    setSelectedId(theme.id);
    setDraft(draftFromTheme(theme, theme.source === "builtin", (name) => t("studio.copyName", { name })));
    setFixedTokens(null);
    setSaveError("");
  };

  const beginNewTheme = () => {
    setSelectedId("__new__");
    setDraft(newDraft(t("studio.defaultName")));
    setFixedTokens(null);
    setSaveError("");
  };

  const duplicateDraft = () => {
    if (!draft) return;
    setSelectedId("__new__");
    setDraft({
      ...draft,
      themeId: undefined,
      name: t("studio.copyName", { name: draft.name.trim() || t("studio.untitled") }).slice(0, 80),
      source: "custom",
    });
    setFixedTokens(null);
    setSaveError("");
  };

  const resetDraft = () => {
    if (selectedId === "__new__") {
      beginNewTheme();
      return;
    }
    if (selectedTheme) selectTheme(selectedTheme);
  };

  const handleAutoFix = () => {
    if (!effectiveTokens) return;
    const fixed = autoFixThemeContrast(effectiveTokens);
    setFixedTokens(fixed.tokens);
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        spec: {
          ...prev.spec,
          seeds: {
            ...prev.spec.seeds,
            background: fixed.tokens.bg,
            surface: fixed.tokens.surface,
            accent: fixed.tokens.accent,
            accentAlt: fixed.tokens.accentAlt,
            nook: { ...fixed.tokens.nook },
          },
        },
      };
    });
    setSaveError("");
  };

  const handleSave = async () => {
    if (!draft || !normalizedSpec || !effectiveTokens || !audit?.pass) return;
    const name = draft.name.trim();
    if (!name) {
      setSaveError(t("studio.errName"));
      return;
    }
    setSaving(true);
    setSaveError("");
    const payload: ThemeSaveInput = {
      name,
      description: draft.description.trim() || undefined,
      spec: normalizedSpec,
      tokens: effectiveTokens,
      source: draft.source,
    };
    if (draft.themeId) payload.id = draft.themeId;
    const result = await saveTheme(payload);
    setSaving(false);
    if (!result) {
      setSaveError(t("studio.errSave"));
      return;
    }
    setSelectedId(result.theme.id);
    setDraft({
      themeId: result.theme.id,
      source: result.theme.source === "nook" ? "nook" : "custom",
      name: result.theme.name,
      description: result.theme.description || "",
      spec: specFromTheme(result.theme),
    });
    setFixedTokens(null);
    pushToast(t("studio.toastSaved", { name: result.theme.name }), "info");
  };

  const handleApply = async (theme: ThemeRecord) => {
    const ok = await setActiveTheme(theme.id);
    if (ok) pushToast(t("studio.toastApplied", { name: theme.name }), "info");
  };

  const handleDelete = async (theme: ThemeRecord) => {
    if (theme.source === "builtin") return;
    if (!window.confirm(t("studio.confirmDelete", { name: theme.name }))) return;
    const result = await deleteTheme(theme.id);
    if (!result?.deleted) return;
    pushToast(t("studio.toastDeleted", { name: theme.name }), "info");
    const next = result.themes.find((item) => item.id === result.activeThemeId) || result.themes[0] || null;
    if (selectedId === theme.id && next) selectTheme(next);
  };

  const handleExport = async () => {
    try {
      const api = window.piDesktop.themes;
      const exportable = selectedTheme && selectedTheme.source !== "builtin" ? selectedTheme : null;
      if (!exportable && customCount === 0) return;
      const result = exportable ? await api.export({ ids: [exportable.id] }) : await api.export();
      if (!result?.json) return;
      const blob = new Blob([result.json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = exportable ? `${exportable.id}.json` : "pi-nook-themes.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      pushToast(tp("studio.toastExported", result.count), "info");
    } catch (error) {
      pushToast(t("studio.toastExportFailed", { error: error instanceof Error ? error.message : String(error) }), "error");
    }
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setImporting(true);
    try {
      const text = await file.text();
      const result = await window.piDesktop.themes.import({ json: text, overwrite: false });
      await refreshThemes();
      if (result.imported.length > 0) {
        const first = result.imported[0];
        setSelectedId(first.id);
        setDraft(draftFromTheme(first, false, (name) => t("studio.copyName", { name })));
        setFixedTokens(null);
      }
      const skipped = result.skipped.length > 0 ? ` · ${tp("studio.toastSkipped", result.skipped.length)}` : "";
      pushToast(`${tp("studio.toastImported", result.imported.length)}${skipped}`, result.imported.length > 0 ? "info" : "warning");
    } catch (error) {
      pushToast(t("studio.toastImportFailed", { error: error instanceof Error ? error.message : String(error) }), "error");
    } finally {
      setImporting(false);
    }
  };

  const nameValid = Boolean(draft?.name.trim());
  const specValid = Boolean(normalizedSpec);
  const contrastPass = Boolean(audit?.pass);
  const saveDisabled = saving || !draft || !nameValid || !specValid || !contrastPass || !effectiveTokens;
  const isExisting = Boolean(draft?.themeId);

  return (
    <ModalShell
      title={t("studio.title")}
      subtitle={t("studio.subtitle")}
      size="xlarge"
      onClose={() => setModal(null)}
    >
      <div className="theme-studio" data-testid="theme-studio">
        <aside className="theme-studio-library" aria-label={t("studio.themes")}>
          <div className="theme-studio-library-head">
            <div>
              <div className="theme-studio-library-title">{t("studio.themes")}</div>
              <div className="theme-studio-library-meta">
                {t("studio.libraryMeta", { total: themes.length, custom: customCount })}
              </div>
            </div>
            <button type="button" className="btn btn-primary btn-small theme-studio-new" onClick={beginNewTheme}>
              <IconPlus size={14} /> {t("studio.new")}
            </button>
          </div>
          <div className="theme-studio-library-actions">
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={() => fileInputRef.current?.click()}
              disabled={importing}
            >
              <IconUpload size={13} /> {importing ? t("studio.import") + "…" : t("studio.import")}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => void handleExport()} disabled={customCount === 0}>
              <IconDownload size={13} /> {t("studio.export")}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="theme-studio-file-input"
              aria-label={t("studio.import")}
              onChange={(event) => void handleImportFile(event)}
            />
          </div>
          <div className="theme-studio-list" role="list">
            {themes.map((theme) => {
              const active = theme.id === activeThemeId;
              const selected = theme.id === selectedId;
              const editable = theme.source !== "builtin";
              return (
                <div
                  key={theme.id}
                  role="listitem"
                  className={`theme-studio-card ${selected ? "is-selected" : ""} ${active ? "is-active" : ""}`}
                  data-theme-id={theme.id}
                >
                  <button
                    type="button"
                    className="theme-studio-card-main"
                    onClick={() => selectTheme(theme)}
                    aria-pressed={selected}
                    title={theme.description || theme.name}
                  >
                    <Swatch theme={theme} size="md" />
                    <span className="theme-studio-card-text">
                      <span className="theme-studio-card-name">{theme.name}</span>
                      <span className="theme-studio-card-meta">
                        {theme.source === "builtin" ? t("studio.builtin") : theme.source === "nook" ? t("studio.nook") : t("studio.custom")}
                      </span>
                    </span>
                    {active ? (
                      <span className="badge badge-accent theme-studio-active-badge">
                        <IconCheck size={11} /> {t("studio.active")}
                      </span>
                    ) : null}
                  </button>
                  <div className="theme-studio-card-actions">
                    {!active && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-small theme-studio-use"
                        onClick={() => void handleApply(theme)}
                      >
                        {t("studio.use")}
                      </button>
                    )}
                    {editable && (
                      <button
                        type="button"
                        className="icon-btn theme-studio-delete"
                        aria-label={t("studio.deleteAria", { name: theme.name })}
                        title={t("studio.deleteTitle")}
                        onClick={() => void handleDelete(theme)}
                      >
                        <IconTrash size={13} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </aside>

        <section className="theme-studio-editor" aria-label={t("studio.title")}>
          <div className="theme-studio-editor-head">
            <div className="theme-studio-editor-title">
              <IconPalette size={16} />
              <span>{isExisting ? `${t("studio.identity")}: ${draft?.name || t("studio.themes")}` : selectedTheme?.source === "builtin" ? `${t("studio.duplicate")} · ${selectedTheme.name}` : t("studio.new")}</span>
            </div>
            <div className="theme-studio-editor-head-actions">
              {selectedTheme && selectedTheme.source !== "builtin" && selectedTheme.id !== activeThemeId && (
                <button type="button" className="btn btn-ghost btn-small" onClick={() => void handleApply(selectedTheme)}>
                  {t("studio.use")}
                </button>
              )}
              <button type="button" className="btn btn-ghost btn-small" onClick={duplicateDraft} disabled={!draft}>
                <IconCopy size={13} /> {t("studio.duplicate")}
              </button>
              <button type="button" className="btn btn-ghost btn-small" onClick={resetDraft}>
                <IconRefresh size={13} /> {t("studio.reset")}
              </button>
            </div>
          </div>

          <div className="theme-studio-scroll">
            <div className="theme-studio-preview-card" style={{ background: effectiveTokens?.bg || NOCTURNE_TOKEN_DEFAULTS.bg, borderColor: effectiveTokens?.border || NOCTURNE_TOKEN_DEFAULTS.border }}>
              <div className="theme-studio-preview-top">
                <div>
                  <div className="theme-studio-preview-eyebrow" style={{ color: effectiveTokens?.textDim || NOCTURNE_TOKEN_DEFAULTS.textDim }}>
                    {t("studio.livePreview")}
                  </div>
                  <div className="theme-studio-preview-title" style={{ color: effectiveTokens?.text || NOCTURNE_TOKEN_DEFAULTS.text }}>
                    {draft?.name.trim() || t("studio.untitled")}
                  </div>
                </div>
                <div className="theme-studio-preview-swatches" aria-hidden="true">
                  {effectiveTokens
                    ? [effectiveTokens.bg, effectiveTokens.surface, effectiveTokens.surfaceActive, effectiveTokens.accent, effectiveTokens.accentAlt].map((color) => (
                        <span key={color} style={{ background: color, borderColor: effectiveTokens.border }} />
                      ))
                    : null}
                </div>
              </div>
              <div
                className="theme-studio-preview-panel"
                style={{
                  background: effectiveTokens?.surface || NOCTURNE_TOKEN_DEFAULTS.surface,
                  borderColor: effectiveTokens?.border || NOCTURNE_TOKEN_DEFAULTS.border,
                  color: effectiveTokens?.text || NOCTURNE_TOKEN_DEFAULTS.text,
                }}
              >
                <div className="theme-studio-preview-panel-head" style={{ color: effectiveTokens?.textDim || NOCTURNE_TOKEN_DEFAULTS.textDim }}>
                  {t("studio.surfaceSample")}
                </div>
                <div style={{ color: effectiveTokens?.text || NOCTURNE_TOKEN_DEFAULTS.text }}>{t("studio.readablePrimary")}</div>
                <div style={{ color: effectiveTokens?.textDim || NOCTURNE_TOKEN_DEFAULTS.textDim }}>{t("studio.secondaryText")}</div>
                <div style={{ color: effectiveTokens?.textFaint || NOCTURNE_TOKEN_DEFAULTS.textFaint }}>{t("studio.faintLabels")}</div>
                <div className="theme-studio-preview-buttons">
                  <span
                    className="theme-studio-preview-btn"
                    style={{ background: effectiveTokens?.accent || NOCTURNE_TOKEN_DEFAULTS.accent, color: effectiveTokens?.accentContrast || NOCTURNE_TOKEN_DEFAULTS.accentContrast }}
                  >
                    {t("studio.nookPrimary")}
                  </span>
                  <span
                    className="theme-studio-preview-btn is-ghost"
                    style={{ color: effectiveTokens?.accent || NOCTURNE_TOKEN_DEFAULTS.accent, borderColor: effectiveTokens?.borderStrong || NOCTURNE_TOKEN_DEFAULTS.borderStrong }}
                  >
                    {t("studio.nookSecondary")}
                  </span>
                  <span
                    className="theme-studio-preview-btn is-alt"
                    style={{ background: effectiveTokens?.accentAlt || NOCTURNE_TOKEN_DEFAULTS.accentAlt, color: effectiveTokens?.accentContrast || NOCTURNE_TOKEN_DEFAULTS.accentContrast }}
                  >
                    {t("studio.accent")}
                  </span>
                  <span style={{ color: effectiveTokens?.danger || NOCTURNE_TOKEN_DEFAULTS.danger }}>{t("studio.danger")}</span>
                  <span style={{ color: effectiveTokens?.warning || NOCTURNE_TOKEN_DEFAULTS.warning }}>{t("studio.warning")}</span>
                  <span style={{ color: effectiveTokens?.success || NOCTURNE_TOKEN_DEFAULTS.success }}>{t("studio.success")}</span>
                </div>
              </div>
            </div>

            <div className="theme-studio-grid">
              <div className="theme-studio-block">
                <div className="theme-studio-block-title">{t("studio.identity")}</div>
                <label className="theme-studio-field">
                  <span className="theme-studio-field-label">{t("studio.name")}</span>
                  <input
                    className="text-input theme-studio-name"
                    value={draft?.name || ""}
                    maxLength={80}
                    placeholder={t("studio.name")}
                    aria-label={t("studio.name")}
                    onChange={(event) => patchDraft({ name: event.target.value })}
                  />
                </label>
                <label className="theme-studio-field">
                  <span className="theme-studio-field-label">{t("studio.description")}</span>
                  <textarea
                    className="text-input theme-studio-description"
                    value={draft?.description || ""}
                    maxLength={400}
                    rows={2}
                    placeholder={t("studio.description")}
                    aria-label={t("studio.description")}
                    onChange={(event) => patchDraft({ description: event.target.value })}
                  />
                </label>
              </div>

              <div className="theme-studio-block">
                <div className="theme-studio-block-title">{t("studio.seeds")}</div>
                <div className="theme-studio-colors">
                  <StudioColorField
                    label={t("studio.background")}
                    value={draft?.spec.seeds.background || ""}
                    onChange={(value) => patchSeed("background", value)}
                  />
                  <StudioColorField
                    label={t("studio.surface")}
                    value={draft?.spec.seeds.surface || ""}
                    onChange={(value) => patchSeed("surface", value)}
                  />
                  <StudioColorField
                    label={t("studio.accent")}
                    value={draft?.spec.seeds.accent || ""}
                    onChange={(value) => patchSeed("accent", value)}
                  />
                  <StudioColorField
                    label={t("studio.accentAlt")}
                    value={draft?.spec.seeds.accentAlt || ""}
                    onChange={(value) => patchSeed("accentAlt", value)}
                  />
                </div>
              </div>

              <div className="theme-studio-block">
                <div className="theme-studio-block-title">{t("studio.style")}</div>
                <StyleSegmented
                  label={t("studio.surfaceTone")}
                  value={draft?.spec.style.surfaceTone || "balanced"}
                  options={["deep", "balanced", "flat"] as const}
                  optionLabels={{ deep: t("studio.deep"), balanced: t("studio.balanced"), flat: t("studio.flat") }}
                  onChange={(value) => patchStyle("surfaceTone", value)}
                />
                <StyleSegmented
                  label={t("studio.accentIntensity")}
                  value={draft?.spec.style.accentIntensity || "balanced"}
                  options={["soft", "balanced", "vivid"] as const}
                  optionLabels={{ soft: t("studio.soft"), balanced: t("studio.balanced"), vivid: t("studio.vivid") }}
                  onChange={(value) => patchStyle("accentIntensity", value)}
                />
                <StyleSegmented
                  label={t("studio.glow")}
                  value={draft?.spec.style.glow || "subtle"}
                  options={["off", "subtle", "strong"] as const}
                  optionLabels={{ off: t("studio.off"), subtle: t("studio.subtle"), strong: t("studio.strong") }}
                  onChange={(value) => patchStyle("glow", value)}
                />
                <StyleSegmented
                  label={t("studio.radius")}
                  value={draft?.spec.style.radius || "rounded"}
                  options={["sharp", "rounded", "soft"] as const}
                  optionLabels={{ sharp: t("studio.sharp"), rounded: t("studio.rounded"), soft: t("studio.soft") }}
                  onChange={(value) => patchStyle("radius", value)}
                />
                <StyleSegmented
                  label={t("studio.backdrop")}
                  value={draft?.spec.style.backdrop || "glass"}
                  options={["solid", "tinted", "glass"] as const}
                  optionLabels={{ solid: t("studio.solid"), tinted: t("studio.tinted"), glass: t("studio.glass") }}
                  onChange={(value) => patchStyle("backdrop", value)}
                />
              </div>

              <div className="theme-studio-block">
                <div className="theme-studio-block-title">{t("studio.nookPalette")}</div>
                <div className="theme-studio-colors">
                  <StudioColorField
                    label={t("studio.nookPrimary")}
                    value={draft?.spec.seeds.nook.primary || ""}
                    onChange={(value) => patchNook("primary", value)}
                  />
                  <StudioColorField
                    label={t("studio.nookSecondary")}
                    value={draft?.spec.seeds.nook.secondary || ""}
                    onChange={(value) => patchNook("secondary", value)}
                  />
                  <StudioColorField
                    label={t("studio.accent")}
                    ariaLabel={`${t("studio.nook")} ${t("studio.accent")}`}
                    value={draft?.spec.seeds.nook.accent || ""}
                    onChange={(value) => patchNook("accent", value)}
                  />
                  <StudioColorField
                    label={t("studio.nookEyes")}
                    value={draft?.spec.seeds.nook.eyes || ""}
                    onChange={(value) => patchNook("eyes", value)}
                  />
                </div>
                <div className="theme-studio-hint">{t("studio.nookHint")}</div>
              </div>
            </div>

            <div className={`theme-studio-audit ${audit?.pass ? "is-pass" : "is-fail"}`}>
              <div className="theme-studio-audit-head">
                <div>
                  <div className="theme-studio-audit-title">
                    {audit?.pass
                      ? `${t("studio.contrastOk")} · ${audit.checks.length}/${audit.checks.length}`
                      : audit
                        ? `${t("studio.contrastFailed")} · ${audit.failures.length}`
                        : t("studio.contrastFailed")}
                  </div>
                  <div className="theme-studio-audit-desc">
                    {audit?.pass
                      ? t("studio.auditPassDesc")
                      : t("studio.auditFailDesc")}
                  </div>
                </div>
                {audit && !audit.pass && effectiveTokens && (
                  <button type="button" className="btn btn-primary btn-small theme-studio-autofix" onClick={handleAutoFix}>
                    <IconWand size={13} /> {t("studio.autofix")}
                  </button>
                )}
              </div>
              {audit && !audit.pass && (
                <div className="theme-studio-audit-list">
                  {audit.failures.slice(0, 6).map((failure) => (
                    <div key={failure.id} className="theme-studio-audit-row">
                      <code>{failure.id}</code>
                      <span>
                        {failure.ratio.toFixed(2)}:1 / {failure.required}:1
                      </span>
                    </div>
                  ))}
                  {audit.failures.length > 6 && (
                    <div className="theme-studio-audit-more">{t("studio.more", { count: audit.failures.length - 6 })}</div>
                  )}
                </div>
              )}
            </div>

            {!specValid && <div className="theme-studio-error" role="alert">{t("studio.errSeeds")}</div>}
            {!nameValid && <div className="theme-studio-error" role="alert">{t("studio.errName")}</div>}
            {saveError && <div className="theme-studio-error" role="alert">{saveError}</div>}
          </div>

          <div className="theme-studio-footer">
            <div className="theme-studio-footer-note">
              {isExisting ? t("studio.save") : t("studio.saveNew")}
            </div>
            <div className="theme-studio-footer-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setModal(null)}>
                {t("studio.close")}
              </button>
              <button
                type="button"
                className="btn btn-primary theme-studio-save"
                onClick={() => void handleSave()}
                disabled={saveDisabled}
                title={
                  !contrastPass
                    ? t("studio.saveDisabledContrast")
                    : !nameValid
                      ? t("studio.saveDisabledName")
                      : undefined
                }
              >
                {saving ? t("common.save") + "…" : isExisting ? t("studio.save") : t("studio.saveNew")}
              </button>
            </div>
          </div>
        </section>
      </div>
    </ModalShell>
  );
}

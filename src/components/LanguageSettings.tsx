import React, { useMemo, useRef, useState } from "react";
import {
  IconDownload,
  IconPlus,
  IconTrash,
  IconUpload,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { BASE_STRINGS } from "../locales";
import type { LocaleDir, LocalePack, LocaleSaveInput } from "../lib/locale-spec";
import { HarnessSelect } from "./HarnessSelect";

interface LocaleDraft {
  id?: string;
  name: string;
  nativeName: string;
  locale: string;
  dir: LocaleDir;
  base: string;
  version: string;
  strings: Record<string, string>;
}

function draftFromPack(pack: LocalePack): LocaleDraft {
  return {
    id: pack.id,
    name: pack.name,
    nativeName: pack.nativeName,
    locale: pack.locale,
    dir: pack.dir,
    base: pack.base,
    version: pack.version,
    strings: { ...pack.strings },
  };
}

function newDraft(): LocaleDraft {
  return {
    name: "Custom locale",
    nativeName: "Custom locale",
    locale: "xx",
    dir: "ltr",
    base: "en",
    version: "1.0.0",
    strings: { ...BASE_STRINGS },
  };
}

function downloadJson(filename: string, json: string): void {
  try {
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 500);
  } catch {
    // download is best-effort (headless evals may not support blobs)
  }
}

export function LanguageSettings() {
  const { t, languages } = useI18n();
  const uiPrefs = useApp((s) => s.uiPrefs);
  const customLocales = useApp((s) => s.customLocales);
  const updateUiPrefs = useApp((s) => s.updateUiPrefs);
  const saveLocalePack = useApp((s) => s.saveLocalePack);
  const deleteLocalePack = useApp((s) => s.deleteLocalePack);
  const importLocalePack = useApp((s) => s.importLocalePack);
  const exportLocalePack = useApp((s) => s.exportLocalePack);
  const pushToast = useApp((s) => s.pushToast);
  const [editor, setEditor] = useState<LocaleDraft | null>(null);
  const [editorError, setEditorError] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const languageOptions = useMemo(
    () => languages.map((item) => ({ value: item.id, label: `${item.nativeName} — ${item.name}` })),
    [languages],
  );
  const baseOptions = useMemo(
    () => languages.filter((item) => item.builtin).map((item) => ({ value: item.id, label: `${item.nativeName} — ${item.name}` })),
    [languages],
  );
  const activeLanguage = useMemo(
    () => languages.find((item) => item.id === uiPrefs.uiLanguage) || languages[0],
    [languages, uiPrefs.uiLanguage],
  );
  const stringKeys = useMemo(() => {
    if (!editor) return [];
    const keys = Object.keys(BASE_STRINGS);
    for (const key of Object.keys(editor.strings)) {
      if (!keys.includes(key)) keys.push(key);
    }
    return keys;
  }, [editor]);

  const selectLanguage = (value: string) => {
    if (!value || value === uiPrefs.uiLanguage) return;
    void updateUiPrefs({ uiLanguage: value });
  };

  const startNew = () => {
    setEditorError("");
    setEditor(newDraft());
  };

  const startEdit = (pack: LocalePack) => {
    setEditorError("");
    setEditor(draftFromPack(pack));
  };

  const patchDraft = (patch: Partial<LocaleDraft>) => {
    setEditor((previous) => (previous ? { ...previous, ...patch } : previous));
  };

  const setStringValue = (key: string, value: string) => {
    setEditor((previous) => (previous ? { ...previous, strings: { ...previous.strings, [key]: value } } : previous));
  };

  const saveEditor = async () => {
    if (!editor || busy) return;
    const name = editor.name.trim();
    const nativeName = editor.nativeName.trim();
    const locale = editor.locale.trim();
    if (!name || !nativeName || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(locale)) {
      setEditorError("Check name, native name and locale tag before saving.");
      return;
    }
    setBusy(true);
    setEditorError("");
    const payload: LocaleSaveInput = {
      schema: 1,
      ...(editor.id ? { id: editor.id } : {}),
      locale,
      name,
      nativeName,
      dir: editor.dir,
      base: editor.base,
      version: editor.version.trim() || "1.0.0",
      strings: editor.strings,
    };
    const result = await saveLocalePack(payload);
    setBusy(false);
    if (!result) {
      setEditorError("Could not save locale pack. Check name, locale, base and direction.");
      return;
    }
    setEditor(draftFromPack(result.pack));
    pushToast(t("language.packSaved"), "info");
  };

  const removePack = async (pack: LocalePack) => {
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(t("language.deleteConfirm"))) {
      return;
    }
    const result = await deleteLocalePack(pack.id);
    if (result?.deleted) {
      pushToast(t("language.packDeleted"), "info");
      if (editor?.id === pack.id) setEditor(null);
    }
  };

  const exportPacks = async (ids?: string[]) => {
    const result = await exportLocalePack(ids && ids.length > 0 ? { ids } : undefined);
    if (!result) return;
    const filename = ids && ids.length === 1 ? `${ids[0]}.json` : "pi-nook-locales.json";
    downloadJson(filename, result.json);
    pushToast(`Exported ${result.count} locale pack${result.count === 1 ? "" : "s"}`, "info");
  };

  const importFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 1024 * 1024) {
      pushToast("Locale pack file is too large (max 1 MB)", "error");
      return;
    }
    let text = "";
    try {
      text = await file.text();
    } catch {
      pushToast("Could not read the selected file", "error");
      return;
    }
    const result = await importLocalePack({ json: text, overwrite: false });
    if (!result) return;
    if (result.imported.length === 0) {
      const suffix = result.skipped.length > 0 ? ` (${t("language.importSkipped", { count: result.skipped.length })})` : "";
      pushToast(`${t("language.importEmpty")}${suffix}`, "warning");
      return;
    }
    pushToast(t("language.importDone", { count: result.imported.length }), "info");
  };

  return (
    <section className="settings-section language-section" data-testid="language-settings" data-settings-section="ui-language" tabIndex={-1}>
      <div className="settings-section-title">{t("language.title")}</div>
      <div className="language-subtitle">{t("language.subtitle")}</div>

      <div className="settings-row language-language-row">
        <div>
          <div className="settings-label">{t("language.uiLanguage")}</div>
          <div className="settings-desc">{t("language.uiLanguageHint")}</div>
        </div>
        <div className="language-language-control">
          <HarnessSelect
            value={uiPrefs.uiLanguage}
            options={languageOptions}
            onChange={selectLanguage}
            ariaLabel={t("language.uiLanguage")}
            className="language-select"
            data-language-select="true"
          />
          <span className="language-current-pill" data-language-active>
            {activeLanguage?.nativeName || "English"} · {activeLanguage?.dir === "rtl" ? t("language.rtl") : t("language.ltr")}
          </span>
        </div>
      </div>

      <div className="language-sample" dir={activeLanguage?.dir || "ltr"} aria-label="Language preview">
        <div className="language-sample-title">{t("app.settings")}</div>
        <div className="language-sample-desc">{t("language.subtitle")}</div>
        <div className="language-sample-actions">
          <span className="language-sample-btn">{t("composer.send")}</span>
          <span className="language-sample-ghost">{t("common.cancel")}</span>
          <span className="language-sample-ghost">{t("common.save")}</span>
        </div>
      </div>

      <div className="language-section-head" data-settings-section="locale-packs" tabIndex={-1}>
        <div>
          <div className="settings-label">{t("language.customPacks")}</div>
          <div className="settings-desc">{t("language.customPacksDesc")}</div>
        </div>
        <div className="language-actions">
          <button type="button" className="btn btn-ghost btn-small language-new-pack" onClick={startNew}>
            <IconPlus size={14} /> {t("language.newPack")}
          </button>
          <button type="button" className="btn btn-ghost btn-small language-import" onClick={() => fileRef.current?.click()}>
            <IconUpload size={14} /> {t("language.import")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-small language-export-all"
            onClick={() => void exportPacks()}
            disabled={customLocales.length === 0}
          >
            <IconDownload size={14} /> {t("language.export")}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="language-file-input"
            onChange={importFile}
            aria-label={t("language.import")}
          />
        </div>
      </div>

      {editor ? (
        <div className="language-pack-editor" data-testid="locale-editor">
          <div className="language-editor-head">
            <div>
              <div className="language-editor-title">{t("language.editorTitle")}</div>
              <div className="language-editor-id">{editor.id || "New locale-<slug> pack"}</div>
            </div>
            <div className="language-editor-head-actions">
              <button
                type="button"
                className="btn btn-ghost btn-small language-editor-cancel"
                onClick={() => {
                  setEditor(null);
                  setEditorError("");
                }}
                disabled={busy}
              >
                {t("language.cancel")}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-small language-editor-save"
                onClick={() => void saveEditor()}
                disabled={busy || !editor.name.trim() || !editor.nativeName.trim()}
              >
                {t("language.save")}
              </button>
            </div>
          </div>
          {editorError ? <div className="language-editor-error">{editorError}</div> : null}
          <div className="language-editor-fields">
            <label className="language-field">
              <span>{t("language.name")}</span>
              <input
                className="text-input language-editor-name"
                value={editor.name}
                aria-label={t("language.name")}
                onChange={(event) => patchDraft({ name: event.target.value })}
              />
            </label>
            <label className="language-field">
              <span>{t("language.nativeName")}</span>
              <input
                className="text-input language-editor-native"
                value={editor.nativeName}
                aria-label={t("language.nativeName")}
                onChange={(event) => patchDraft({ nativeName: event.target.value })}
              />
            </label>
            <label className="language-field">
              <span>{t("language.locale")}</span>
              <input
                className="text-input language-editor-locale"
                value={editor.locale}
                aria-label={t("language.locale")}
                onChange={(event) => patchDraft({ locale: event.target.value })}
              />
            </label>
            <div className="language-field">
              <span>{t("language.direction")}</span>
              <div className="segmented language-editor-dir" role="group" aria-label={t("language.direction")}>
                {(["ltr", "rtl"] as const).map((direction) => (
                  <button
                    key={direction}
                    type="button"
                    className={editor.dir === direction ? "is-active" : ""}
                    aria-pressed={editor.dir === direction}
                    data-locale-dir={direction}
                    onClick={() => patchDraft({ dir: direction })}
                  >
                    {direction === "ltr" ? t("language.ltr") : t("language.rtl")}
                  </button>
                ))}
              </div>
            </div>
            <div className="language-field">
              <span>{t("language.base")}</span>
              <HarnessSelect
                value={editor.base}
                options={baseOptions}
                onChange={(value) => patchDraft({ base: value })}
                ariaLabel={t("language.base")}
                className="language-editor-base"
                data-locale-base="true"
              />
            </div>
          </div>
          <div className="language-strings-head">
            <span>{t("language.stringsCount", { count: Object.keys(editor.strings).length })}</span>
          </div>
          <div className="language-strings">
            {stringKeys.map((key) => (
              <label key={key} className="language-string-row">
                <span className="language-string-key">{key}</span>
                <span className="language-string-base" title={BASE_STRINGS[key] || ""}>
                  {BASE_STRINGS[key] || ""}
                </span>
                <input
                  className="text-input language-string-input"
                  aria-label={`Translation for ${key}`}
                  value={editor.strings[key] ?? ""}
                  onChange={(event) => setStringValue(key, event.target.value)}
                />
              </label>
            ))}
          </div>
        </div>
      ) : null}

      <div className="language-pack-list">
        {customLocales.length === 0 ? (
          <div className="language-empty">{t("language.empty")}</div>
        ) : (
          customLocales.map((pack) => (
            <div key={pack.id} className="language-pack-card" data-locale-id={pack.id}>
              <div className="language-pack-top">
                <div>
                  <div className="language-pack-native">{pack.nativeName}</div>
                  <div className="language-pack-name">
                    {pack.name} · <span className="language-pack-id">{pack.id}</span>
                  </div>
                </div>
                <div className="language-pack-meta">
                  <span>{pack.locale}</span>
                  <span>{pack.dir.toUpperCase()}</span>
                  <span>{t("language.stringsCount", { count: Object.keys(pack.strings).length })}</span>
                </div>
              </div>
              <div className="language-pack-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-small language-pack-use"
                  disabled={uiPrefs.uiLanguage === pack.id}
                  onClick={() => selectLanguage(pack.id)}
                >
                  {uiPrefs.uiLanguage === pack.id ? t("language.active") : t("language.use")}
                </button>
                <button type="button" className="btn btn-ghost btn-small language-pack-edit" onClick={() => startEdit(pack)}>
                  {t("language.edit")}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small language-pack-export"
                  onClick={() => void exportPacks([pack.id])}
                >
                  {t("language.export")}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-small language-pack-delete"
                  aria-label={`Delete locale pack ${pack.nativeName}`}
                  onClick={() => void removePack(pack)}
                >
                  <IconTrash size={13} /> {t("language.delete")}
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

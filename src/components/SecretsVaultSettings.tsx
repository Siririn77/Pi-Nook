/**
 * Settings → Secrets & Vault (v0.5.0 step 22).
 *
 * Write-only secrets vault UI + passphrase-encrypted backup export/preview/import.
 * Security invariants:
 *  - secret values are never returned by the main process; the UI never shows,
 *    logs or re-renders them after save (password inputs are cleared on save);
 *  - copy-to-clipboard runs in the main process (no value crosses back);
 *  - env injection is explicit opt-in per secret with a warning + confirmation;
 *  - vault unavailable fails closed (add/edit/copy/env/secret backup disabled);
 *  - backup passphrases are local state only, never persisted or logged.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconCheck,
  IconCopy,
  IconDownload,
  IconEdit,
  IconKey,
  IconLock,
  IconPlus,
  IconRefresh,
  IconShieldCheck,
  IconTrash,
  IconUpload,
  IconX,
} from "@tabler/icons-react";
import { HarnessSelect, type HarnessSelectOption } from "./HarnessSelect";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { formatBytes } from "../lib/format";
import { BACKUP_IMPORT_NON_SECRET_SECTIONS, backupPreviewMatchesInputs, isAbsoluteBackupPath, selectBackupImportSections } from "../lib/backup-import";
import type {
  BackupExportOptions,
  BackupImportOptions,
  BackupNonSecretSectionId,
  BackupPreview,
  BackupSectionId,
  VaultCategory,
  VaultSecretMetadata,
  VaultSetInput,
} from "../types";

const NON_SECRET_SECTIONS = BACKUP_IMPORT_NON_SECRET_SECTIONS;

const CATEGORIES: VaultCategory[] = ["api_key", "token", "env", "other"];
const NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const MAX_VALUE_CHARS = 32768;
const MAX_DESCRIPTION_CHARS = 240;
const MIN_PASSPHRASE_CHARS = 8;
const MAX_PASSPHRASE_CHARS = 1024;

type EditorMode = "create" | "edit";

interface EditorDraft {
  mode: EditorMode;
  id?: string;
  name: string;
  value: string;
  description: string;
  category: VaultCategory;
  env: boolean;
  envWasEnabled: boolean;
  error: string;
}

type ConfirmState =
  | { kind: "delete"; secret: VaultSecretMetadata }
  | { kind: "env"; draft: EditorDraft }
  | { kind: "overwrite"; options: BackupExportOptions; passphrase: string; passphraseConfirm: string }
  | { kind: "import"; options: BackupImportOptions; importPassphrase: string };

function blankEditor(): EditorDraft {
  return {
    mode: "create",
    name: "",
    value: "",
    description: "",
    category: "api_key",
    env: false,
    envWasEnabled: false,
    error: "",
  };
}

function editorFromSecret(secret: VaultSecretMetadata): EditorDraft {
  return {
    mode: "edit",
    id: secret.id,
    name: secret.name,
    value: "",
    description: secret.description || "",
    category: secret.category,
    env: secret.env,
    envWasEnabled: secret.env,
    error: "",
  };
}

function formatTimestamp(ms: number, language: string): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat(language || undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function formatIso(iso: string, language: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(language || undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function passphraseStrength(value: string): "weak" | "fair" | "strong" {
  const length = value.length;
  let classes = 0;
  if (/[a-z]/.test(value)) classes += 1;
  if (/[A-Z]/.test(value)) classes += 1;
  if (/[0-9]/.test(value)) classes += 1;
  if (/[^A-Za-z0-9]/.test(value)) classes += 1;
  if (length >= 16 && classes >= 3) return "strong";
  if (length >= 12 && classes >= 2) return "fair";
  if (length >= 16) return "fair";
  return "weak";
}

export function SecretsVaultSettings() {
  const { t, language } = useI18n();
  const vaultStatus = useApp((s) => s.vaultStatus);
  const vaultSecrets = useApp((s) => s.vaultSecrets);
  const vaultLoading = useApp((s) => s.vaultLoading);
  const vaultSaving = useApp((s) => s.vaultSaving);
  const vaultError = useApp((s) => s.vaultError);
  const backupPreview = useApp((s) => s.backupPreview);
  const backupPreviewInput = useApp((s) => s.backupPreviewInput);
  const backupBusy = useApp((s) => s.backupBusy);
  const backupError = useApp((s) => s.backupError);
  const loadVault = useApp((s) => s.loadVault);
  const saveVaultSecret = useApp((s) => s.saveVaultSecret);
  const deleteVaultSecret = useApp((s) => s.deleteVaultSecret);
  const copyVaultSecret = useApp((s) => s.copyVaultSecret);
  const exportBackup = useApp((s) => s.exportBackup);
  const previewBackup = useApp((s) => s.previewBackup);
  const importBackup = useApp((s) => s.importBackup);
  const clearBackupPreview = useApp((s) => s.clearBackupPreview);
  const pushToast = useApp((s) => s.pushToast);

  const vaultAvailable = vaultStatus?.available === true;

  const [editor, setEditor] = useState<EditorDraft | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [listError, setListError] = useState("");
  const cancelRef = useRef<HTMLButtonElement>(null);

  const [exportPath, setExportPath] = useState("");
  const [exportPassphrase, setExportPassphrase] = useState("");
  const [exportConfirm, setExportConfirm] = useState("");
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [selectedSections, setSelectedSections] = useState<Record<BackupNonSecretSectionId, boolean>>(() => {
    const initial = {} as Record<BackupNonSecretSectionId, boolean>;
    for (const id of NON_SECRET_SECTIONS) initial[id] = true;
    return initial;
  });
  const [exportError, setExportError] = useState("");
  const [exportSummary, setExportSummary] = useState("");

  const [importPath, setImportPath] = useState("");
  const [importPassphrase, setImportPassphrase] = useState("");
  const [importVaultOverwrite, setImportVaultOverwrite] = useState(false);
  const [importError, setImportError] = useState("");
  const [importSummary, setImportSummary] = useState("");
  const previewMatches = backupPreviewMatchesInputs(backupPreviewInput, importPath, importPassphrase);

  useEffect(() => {
    if (!confirm) return;
    const timer = window.setTimeout(() => cancelRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [confirm]);

  useEffect(() => {
    if (!vaultAvailable) setIncludeSecrets(false);
  }, [vaultAvailable]);

  useEffect(() => {
    if (!backupPreview?.includeSecrets) setImportVaultOverwrite(false);
  }, [backupPreview]);

  const categoryOptions = useMemo<HarnessSelectOption[]>(
    () => CATEGORIES.map((category) => ({ value: category, label: t(`vault.category.${category}`) })),
    [t],
  );

  const envSecrets = useMemo(() => vaultSecrets.filter((secret) => secret.env), [vaultSecrets]);

  const vaultErrorText = useCallback(
    (result: { errorCode?: string; error?: string } | null | undefined, fallbackKey: string): string => {
      const code = result?.errorCode;
      switch (code) {
        case "VAULT_UNAVAILABLE":
          return t("vault.unavailableAction");
        case "VAULT_ERROR":
          return t("vault.errorGeneric", { error: result?.error || code });
        case "ENOENT":
          return t("vault.errorGeneric", { error: "Secret not found" });
        case "EFULL":
          return t("vault.errorGeneric", { error: "Vault is full (max 200 secrets)" });
        case "ESECRET":
          return t("vault.errorGeneric", { error: "Secret descriptions must not contain credentials" });
        default:
          return result?.error ? t("vault.errorGeneric", { error: result.error }) : t(fallbackKey);
      }
    },
    [t],
  );

  const backupErrorText = useCallback(
    (result: { errorCode?: string; error?: string } | null | undefined, fallbackKey: string): string => {
      switch (result?.errorCode) {
        case "WRONG_PASSPHRASE_OR_CORRUPT":
          return t("backup.wrongPassphrase");
        case "UNSUPPORTED_BACKUP_VERSION":
          return t("backup.unsupportedVersion");
        case "INVALID_BACKUP":
          return t("backup.invalidBackup");
        case "INVALID_PASSPHRASE":
          return t("backup.invalidPassphrase");
        case "VAULT_UNAVAILABLE":
          return t("backup.vaultUnavailableError");
        case "EVAULT_OVERWRITE_REQUIRED":
          return t("backup.overwriteRequired");
        case "ETOOLARGE":
          return t("backup.fileTooLarge");
        case "EEXIST":
          return t("backup.exportFailed");
        default:
          return result?.error ? t("backup.errorGeneric", { error: result.error }) : t(fallbackKey);
      }
    },
    [t],
  );

  const openCreate = () => {
    if (!vaultAvailable) return;
    setListError("");
    setEditor(blankEditor());
  };

  const openEdit = (secret: VaultSecretMetadata) => {
    if (!vaultAvailable) return;
    setListError("");
    setEditor(editorFromSecret(secret));
  };

  const validateEditor = (draft: EditorDraft): EditorDraft | null => {
    const name = draft.name.trim();
    if (!NAME_RE.test(name)) return { ...draft, error: t("vault.nameInvalid") };
    if (draft.mode === "create" && !draft.value) return { ...draft, error: t("vault.valueRequired") };
    if (draft.value && draft.value.length > MAX_VALUE_CHARS) return { ...draft, error: t("vault.valueTooLong") };
    if (draft.description.trim().length > MAX_DESCRIPTION_CHARS) return { ...draft, error: t("vault.descriptionTooLong") };
    return null;
  };

  const persistDraft = async (draft: EditorDraft) => {
    const input: VaultSetInput = {
      ...(draft.id ? { id: draft.id } : {}),
      name: draft.name.trim(),
      ...(draft.value ? { value: draft.value } : {}),
      description: draft.description.trim() ? draft.description.trim() : null,
      category: draft.category,
      env: draft.env,
    };
    const result = await saveVaultSecret(input);
    if (result?.ok) {
      const wasEdit = draft.mode === "edit";
      setEditor(null);
      setConfirm(null);
      pushToast(wasEdit ? t("vault.secretUpdated") : t("vault.secretSaved"), "info");
    } else {
      setEditor({ ...draft, error: vaultErrorText(result, "vault.saveFailed") });
      setConfirm(null);
    }
  };

  const handleEditorSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!editor || !vaultAvailable) return;
    const invalid = validateEditor(editor);
    if (invalid) {
      setEditor(invalid);
      return;
    }
    const needsEnvConfirm = editor.env && !editor.envWasEnabled;
    if (needsEnvConfirm) {
      setConfirm({ kind: "env", draft: editor });
      return;
    }
    void persistDraft(editor);
  };

  const handleCopy = async (secret: VaultSecretMetadata) => {
    setListError("");
    const result = await copyVaultSecret(secret.id);
    if (result?.ok) pushToast(t("vault.copied"), "info");
    else {
      const message = vaultErrorText(result, "vault.copyFailed");
      setListError(message);
      pushToast(message, "error");
    }
  };

  const handleConfirmDelete = async (secret: VaultSecretMetadata) => {
    const result = await deleteVaultSecret(secret.id);
    setConfirm(null);
    if (result?.ok) pushToast(t("vault.deleted"), "info");
    else {
      const message = vaultErrorText(result, "vault.deleteFailed");
      setListError(message);
    }
  };

  const handleExportClick = (event: React.FormEvent) => {
    event.preventDefault();
    setExportError("");
    setExportSummary("");
    const targetPath = exportPath.trim();
    if (!isAbsoluteBackupPath(targetPath)) {
      setExportError(t("backup.pathInvalid"));
      return;
    }
    if (exportPassphrase.length < MIN_PASSPHRASE_CHARS) {
      setExportError(t("backup.passphraseShort"));
      return;
    }
    if (exportPassphrase.length > MAX_PASSPHRASE_CHARS) {
      setExportError(t("backup.passphraseTooLong"));
      return;
    }
    if (exportPassphrase !== exportConfirm) {
      setExportError(t("backup.passphraseMismatch"));
      return;
    }
    const sections = NON_SECRET_SECTIONS.filter((id) => selectedSections[id]);
    if (sections.length === 0 && !(includeSecrets && vaultAvailable)) {
      setExportError(t("backup.noSectionsSelected"));
      return;
    }
    const options: BackupExportOptions = {
      targetPath,
      passphrase: exportPassphrase,
      sections,
      includeSecrets: includeSecrets && vaultAvailable,
    };
    void runExport(options);
  };

  const runExport = async (options: BackupExportOptions) => {
    setExportError("");
    const result = await exportBackup(options);
    if (result?.ok) {
      setConfirm(null);
      const passphrase = options.passphrase;
      setExportPassphrase("");
      setExportConfirm("");
      const size = typeof result.sizeBytes === "number" ? formatBytes(result.sizeBytes) : "";
      const summary = t("backup.exported", { size });
      setExportSummary(summary);
      void passphrase;
      pushToast(summary, "info");
      return;
    }
    if (result?.errorCode === "EEXIST") {
      setConfirm({
        kind: "overwrite",
        options,
        passphrase: options.passphrase,
        passphraseConfirm: options.passphrase,
      });
      return;
    }
    const message = backupErrorText(result, "backup.exportFailed");
    setExportError(message);
  };

  const handlePreview = async () => {
    setImportError("");
    setImportSummary("");
    const filePath = importPath.trim();
    if (!isAbsoluteBackupPath(filePath)) {
      setImportError(t("backup.pathInvalid"));
      return;
    }
    if (importPassphrase.length < MIN_PASSPHRASE_CHARS) {
      setImportError(t("backup.passphraseShort"));
      return;
    }
    const result = await previewBackup({ filePath, passphrase: importPassphrase });
    if (!result?.ok) {
      setImportError(backupErrorText(result, "backup.previewFailed"));
    }
  };

  const handleImportClick = () => {
    setImportError("");
    setImportSummary("");
    if (!backupPreview || !previewMatches) {
      setImportError(t("backup.previewRequired"));
      return;
    }
    if (importPassphrase.length < MIN_PASSPHRASE_CHARS) {
      setImportError(t("backup.passphraseShort"));
      return;
    }
    const selection = selectBackupImportSections(selectedSections, backupPreview, {
      overwriteSecrets: importVaultOverwrite,
      vaultAvailable,
    });
    if (selection.sections.length === 0) {
      setImportError(t("backup.noSectionsSelected"));
      return;
    }
    const options: BackupImportOptions = {
      filePath: importPath.trim(),
      passphrase: importPassphrase,
      sections: selection.sections,
      overwriteSecrets: selection.overwriteSecrets,
    };
    setConfirm({ kind: "import", options, importPassphrase });
  };

  const runImport = async (options: BackupImportOptions, passphrase: string) => {
    const result = await importBackup(options);
    setConfirm(null);
    if (result?.ok) {
      setImportPassphrase("");
      setImportVaultOverwrite(false);
      clearBackupPreview();
      const applied = Array.isArray(result.applied) ? result.applied : [];
      const sectionsLabel = applied.map((item) => `${t(`backup.section.${item.id}`)} (${item.count})`).join(", ");
      const summary = applied.length > 0 ? t("backup.importSummary", { sections: sectionsLabel }) : t("backup.imported");
      setImportSummary(t("backup.imported") + (applied.length > 0 ? ` — ${summary}` : ""));
      pushToast(t("backup.imported"), "info");
      void passphrase;
    } else {
      setImportError(backupErrorText(result, "backup.importFailed"));
    }
  };

  const handleBrowse = async (kind: "export" | "import") => {
    try {
      const result = await window.piDesktop?.backup?.pickPath?.(kind);
      if (!result || result.canceled || !result.path) return;
      if (kind === "export") setExportPath(result.path);
      else {
        setImportPath(result.path);
        setImportError("");
        clearBackupPreview();
      }
    } catch {
      // file picker is optional; manual path input remains available
    }
  };

  const toggleSection = (id: BackupNonSecretSectionId, checked: boolean) => {
    setSelectedSections((prev) => ({ ...prev, [id]: checked }));
  };

  const strength = passphraseStrength(exportPassphrase);
  const strengthLabel =
    strength === "strong" ? t("backup.strengthStrong") : strength === "fair" ? t("backup.strengthFair") : t("backup.strengthWeak");

  const confirmCopy = useMemo(() => {
    if (!confirm) return null;
    if (confirm.kind === "delete") {
      return {
        title: t("vault.deleteTitle"),
        desc: t("vault.deleteDesc", { name: confirm.secret.name }),
        cancel: t("vault.cancel"),
        accept: t("vault.deleteConfirm"),
        danger: true,
      };
    }
    if (confirm.kind === "env") {
      return {
        title: t("vault.envConfirmTitle"),
        desc: t("vault.envConfirmDesc", { name: confirm.draft.name.trim() || "SECRET_NAME" }),
        cancel: t("vault.cancel"),
        accept: t("vault.envConfirm"),
        danger: true,
      };
    }
    if (confirm.kind === "overwrite") {
      return {
        title: t("backup.overwriteTitle"),
        desc: t("backup.overwriteDesc", { path: confirm.options.targetPath }),
        cancel: t("vault.cancel"),
        accept: t("backup.overwriteConfirm"),
        danger: true,
      };
    }
    return {
      title: t("backup.importTitle"),
      desc: `${t("backup.importDesc")} ${confirm.options.filePath}`,
      cancel: t("vault.cancel"),
      accept: t("backup.importConfirm"),
      danger: true,
    };
  }, [confirm, t]);

  const acceptConfirm = () => {
    if (!confirm) return;
    const current = confirm;
    if (current.kind === "delete") {
      void handleConfirmDelete(current.secret);
    } else if (current.kind === "env") {
      void persistDraft(current.draft);
    } else if (current.kind === "overwrite") {
      void runExport({ ...current.options, overwrite: true });
    } else if (current.kind === "import") {
      void runImport(current.options, current.importPassphrase);
    }
  };

  const previewSections: Array<{ id: BackupSectionId; count: number; bytes: number }> = backupPreview?.sections || [];

  return (
    <div className="vault-settings" data-vault-available={vaultAvailable ? "true" : "false"}>
      <section className="settings-section vault-section vault-hero-section" data-settings-section="vault" tabIndex={-1}>
        <div className="settings-section-head">
          <div className="settings-section-title">{t("settings.v3.section.secrets.vault")}</div>
          <div className="settings-section-subtitle">{t("settings.v3.sectionDesc.secrets.vault")}</div>
        </div>

        <div className={`vault-hero ${vaultAvailable ? "is-available" : "is-unavailable"}`} data-vault-hero="true">
          <div className="vault-hero-head">
            <span className="vault-hero-icon" aria-hidden="true">
              <IconLock size={18} />
            </span>
            <div className="vault-hero-copy">
              <h3 className="vault-hero-title">{t("vault.securityTitle")}</h3>
              <p className="vault-hero-desc">{t("vault.securityNote")}</p>
            </div>
            <span className={`vault-status-pill ${vaultAvailable ? "is-ok" : "is-blocked"}`} data-vault-status={vaultAvailable ? "available" : "unavailable"}>
              {vaultAvailable ? <IconShieldCheck size={13} aria-hidden="true" /> : <IconAlertTriangle size={13} aria-hidden="true" />}
              {vaultAvailable ? t("vault.available") : t("vault.unavailable")}
            </span>
          </div>
          <div className="vault-hero-facts">
            <span className="vault-stat">
              <IconKey size={12} aria-hidden="true" /> {t("vault.count", { count: vaultStatus?.count ?? vaultSecrets.length })}
            </span>
            <span className="vault-stat">
              <IconShieldCheck size={12} aria-hidden="true" /> {t("vault.envCount", { count: vaultStatus?.envEnabledCount ?? envSecrets.length })}
            </span>
            {vaultStatus?.backend ? <span className="vault-stat">{t("vault.backend", { backend: vaultStatus.backend })}</span> : null}
            {vaultStatus?.maxSecrets ? <span className="vault-stat">{t("vault.max", { max: vaultStatus.maxSecrets })}</span> : null}
          </div>
        </div>

        {!vaultAvailable ? (
          <div className="vault-fail-closed" role="alert" data-vault-fail-closed="true">
            <IconAlertTriangle size={16} aria-hidden="true" />
            <div className="vault-fail-closed-copy">
              <strong>{t("vault.failClosedTitle")}</strong>
              <span>{t("vault.failClosedNote")}</span>
            </div>
            <button type="button" className="btn btn-ghost btn-small vault-retry" onClick={() => void loadVault()}>
              <IconRefresh size={13} /> {t("vault.retry")}
            </button>
          </div>
        ) : null}

        <div className="vault-list-head">
          <div className="vault-list-summary">
            <span className="vault-list-title">{t("vault.listTitle")}</span>
            <span className="vault-list-hint">{t("vault.listHint")}</span>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-small vault-add-secret"
            disabled={!vaultAvailable || vaultSaving}
            title={!vaultAvailable ? t("vault.unavailableAction") : undefined}
            onClick={openCreate}
          >
            <IconPlus size={14} /> {t("vault.add")}
          </button>
        </div>

        {listError || vaultError ? (
          <div className="vault-inline-error" role="alert">
            <IconAlertTriangle size={14} aria-hidden="true" /> {listError || vaultError}
          </div>
        ) : null}

        {editor ? (
          <form className="vault-secret-form" onSubmit={handleEditorSubmit} noValidate data-vault-mode={editor.mode}>
            <div className="vault-secret-form-head">
              <h4>{editor.mode === "edit" ? t("vault.editTitle") : t("vault.newTitle")}</h4>
              <button type="button" className="vault-form-close" aria-label={t("vault.cancel")} onClick={() => setEditor(null)}>
                <IconX size={14} />
              </button>
            </div>
            <div className="vault-form-grid">
              <label className="vault-field">
                <span className="vault-label">{t("vault.name")}</span>
                <input
                  type="text"
                  className="vault-input vault-name-input"
                  dir="ltr"
                  value={editor.name}
                  maxLength={64}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t("vault.namePlaceholder")}
                  aria-invalid={editor.error === t("vault.nameInvalid") ? "true" : undefined}
                  onChange={(event) => setEditor({ ...editor, name: event.target.value, error: "" })}
                />
                <span className="vault-field-hint">{t("vault.nameHint")}</span>
              </label>
              <label className="vault-field">
                <span className="vault-label">{t("vault.value")}</span>
                <input
                  type="password"
                  className="vault-input vault-value-input"
                  dir="ltr"
                  value={editor.value}
                  maxLength={MAX_VALUE_CHARS}
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder={editor.mode === "edit" ? t("vault.valuePlaceholderEdit") : t("vault.valuePlaceholder")}
                  onChange={(event) => setEditor({ ...editor, value: event.target.value, error: "" })}
                />
                <span className="vault-field-hint">{t("vault.valueWriteOnly")}</span>
              </label>
              <label className="vault-field">
                <span className="vault-label">{t("vault.category")}</span>
                <HarnessSelect
                  value={editor.category}
                  options={categoryOptions}
                  onChange={(value) => setEditor({ ...editor, category: value as VaultCategory, error: "" })}
                  ariaLabel={t("vault.category")}
                  className="vault-category-select"
                  data-vault-select="category"
                  disabled={!vaultAvailable}
                />
              </label>
              <label className="vault-field vault-field-wide">
                <span className="vault-label">{t("vault.description")}</span>
                <input
                  type="text"
                  className="vault-input vault-description-input"
                  value={editor.description}
                  maxLength={MAX_DESCRIPTION_CHARS}
                  autoComplete="off"
                  placeholder={t("vault.descriptionPlaceholder")}
                  onChange={(event) => setEditor({ ...editor, description: event.target.value, error: "" })}
                />
              </label>
            </div>

            <label className={`vault-env-toggle ${editor.env ? "is-checked" : ""}`}>
              <input
                type="checkbox"
                className="vault-env-checkbox"
                checked={editor.env}
                disabled={!vaultAvailable}
                onChange={(event) => setEditor({ ...editor, env: event.target.checked, error: "" })}
              />
              <span className="vault-env-toggle-copy">
                <span className="vault-env-toggle-label">{t("vault.envToggle")}</span>
                <span className="vault-env-toggle-hint">{t("vault.envToggleHint")}</span>
              </span>
            </label>
            {editor.env ? (
              <div className="vault-env-warning" role="note" data-vault-env-warning="true">
                <IconAlertTriangle size={14} aria-hidden="true" />
                <span>{t("vault.envWarning")}</span>
              </div>
            ) : null}

            {editor.error ? (
              <div className="vault-form-error" role="alert">
                <IconAlertTriangle size={14} aria-hidden="true" /> {editor.error}
              </div>
            ) : null}

            <div className="vault-form-actions">
              <button type="button" className="btn btn-ghost btn-small vault-form-cancel" onClick={() => setEditor(null)}>
                {t("vault.cancel")}
              </button>
              <button type="submit" className="btn btn-primary btn-small vault-form-save" disabled={!vaultAvailable || vaultSaving}>
                <IconCheck size={14} /> {vaultSaving ? t("vault.saving") : t("vault.save")}
              </button>
            </div>
          </form>
        ) : null}

        {vaultLoading && vaultSecrets.length === 0 ? (
          <div className="vault-empty">
            <IconLock size={22} aria-hidden="true" />
            <div className="vault-empty-title">{t("vault.loading")}</div>
          </div>
        ) : vaultSecrets.length === 0 ? (
          <div className="vault-empty">
            <span className="vault-empty-icon" aria-hidden="true">
              <IconKey size={22} />
            </span>
            <div className="vault-empty-title">{t("vault.emptyTitle")}</div>
            <div className="vault-empty-hint">{t("vault.emptyHint")}</div>
            <button type="button" className="btn btn-primary btn-small vault-empty-add" disabled={!vaultAvailable} onClick={openCreate}>
              <IconPlus size={14} /> {t("vault.add")}
            </button>
          </div>
        ) : (
          <div className="vault-secret-list" aria-live="polite">
            {vaultSecrets.map((secret) => (
              <article
                key={secret.id}
                className="vault-secret-row"
                data-secret-id={secret.id}
                data-secret-name={secret.name}
                data-env={secret.env ? "true" : "false"}
              >
                <div className="vault-secret-main">
                  <div className="vault-secret-head">
                    <span className="vault-secret-name" dir="ltr">
                      {secret.name}
                    </span>
                    <span className={`vault-secret-badge vault-category-${secret.category}`}>{t(`vault.category.${secret.category}`)}</span>
                    {secret.env ? (
                      <span className="vault-env-badge">
                        <IconShieldCheck size={12} aria-hidden="true" /> {t("vault.envBadge")}
                      </span>
                    ) : null}
                  </div>
                  {secret.description ? <p className="vault-secret-desc">{secret.description}</p> : null}
                  <div className="vault-secret-meta">{t("vault.updated", { time: formatTimestamp(secret.updatedAt, language) })}</div>
                </div>
                <div className="vault-secret-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small vault-secret-edit"
                    disabled={!vaultAvailable || vaultSaving}
                    onClick={() => openEdit(secret)}
                  >
                    <IconEdit size={13} /> {t("vault.edit")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small vault-secret-copy"
                    disabled={!vaultAvailable || vaultSaving}
                    onClick={() => void handleCopy(secret)}
                  >
                    <IconCopy size={13} /> {t("vault.copy")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small vault-secret-delete"
                    onClick={() => setConfirm({ kind: "delete", secret })}
                  >
                    <IconTrash size={13} /> {t("vault.delete")}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="settings-section vault-section" data-settings-section="env" tabIndex={-1}>
        <div className="settings-section-head">
          <div className="settings-section-title">{t("settings.v3.section.secrets.env")}</div>
          <div className="settings-section-subtitle">{t("settings.v3.sectionDesc.secrets.env")}</div>
        </div>
        <div className="vault-env-card">
          <div className="vault-env-card-head">
            <span className="vault-env-card-icon" aria-hidden="true">
              <IconShieldCheck size={16} />
            </span>
            <div>
              <div className="vault-env-card-title">{t("vault.envScopeTitle")}</div>
              <p className="vault-env-card-desc">{t("vault.envScopeNote")}</p>
            </div>
          </div>
          {envSecrets.length > 0 ? (
            <div className="vault-env-list">
              {envSecrets.map((secret) => (
                <span key={secret.id} className="vault-env-pill" data-env-secret-name={secret.name}>
                  <IconKey size={12} aria-hidden="true" />
                  <span dir="ltr">{secret.name}</span>
                </span>
              ))}
            </div>
          ) : (
            <div className="vault-env-empty">{t("vault.envEmpty")}</div>
          )}
          <div className="vault-env-warning vault-env-warning-static" role="note">
            <IconAlertTriangle size={14} aria-hidden="true" />
            <span>{t("vault.envWarning")}</span>
          </div>
        </div>
      </section>

      <section className="settings-section vault-section" data-settings-section="backup" tabIndex={-1}>
        <div className="settings-section-head">
          <div className="settings-section-title">{t("settings.v3.section.secrets.backup")}</div>
          <div className="settings-section-subtitle">{t("settings.v3.sectionDesc.secrets.backup")}</div>
        </div>

        <div className="vault-backup-card">
          <div className="vault-backup-hero">
            <span className="vault-backup-icon" aria-hidden="true">
              <IconLock size={17} />
            </span>
            <div>
              <h3 className="vault-backup-title">{t("backup.title")}</h3>
              <p className="vault-backup-desc">{t("backup.subtitle")}</p>
            </div>
          </div>
          <p className="vault-backup-privacy">{t("backup.privacyNote")}</p>

          <div className="vault-backup-sections-block">
            <div className="vault-backup-block-title">{t("backup.sections")}</div>
            <div className="vault-backup-sections">
              {NON_SECRET_SECTIONS.map((id) => (
                <label key={id} className="vault-backup-section">
                  <input
                    type="checkbox"
                    className="vault-backup-section-check"
                    data-backup-section={id}
                    checked={selectedSections[id]}
                    onChange={(event) => toggleSection(id, event.target.checked)}
                  />
                  <span>{t(`backup.section.${id}`)}</span>
                </label>
              ))}
            </div>
            <div className="vault-backup-hint">{t("backup.sectionsHint")}</div>
          </div>

          <div className="vault-backup-columns">
            <form className="vault-backup-export" onSubmit={handleExportClick} noValidate>
              <div className="vault-backup-block-title">{t("backup.exportTitle")}</div>
              <label className="vault-field">
                <span className="vault-label">{t("backup.path")}</span>
                <div className="vault-path-row">
                  <input
                    type="text"
                    className="vault-input vault-ltr vault-backup-path"
                    dir="ltr"
                    value={exportPath}
                    placeholder={t("backup.pathPlaceholder")}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                      setExportPath(event.target.value);
                      setExportError("");
                      setExportSummary("");
                    }}
                  />
                  <button type="button" className="btn btn-ghost btn-small vault-browse-export" onClick={() => void handleBrowse("export")}>
                    {t("backup.browse")}
                  </button>
                </div>
              </label>
              <div className="vault-backup-pass-row">
                <label className="vault-field">
                  <span className="vault-label">{t("backup.passphrase")}</span>
                  <input
                    type="password"
                    className="vault-input vault-ltr vault-backup-passphrase"
                    dir="ltr"
                    value={exportPassphrase}
                    maxLength={MAX_PASSPHRASE_CHARS}
                    autoComplete="new-password"
                    placeholder={t("backup.passphrasePlaceholder")}
                    onChange={(event) => {
                      setExportPassphrase(event.target.value);
                      setExportError("");
                    }}
                  />
                </label>
                <label className="vault-field">
                  <span className="vault-label">{t("backup.passphraseConfirm")}</span>
                  <input
                    type="password"
                    className="vault-input vault-ltr vault-backup-passphrase-confirm"
                    dir="ltr"
                    value={exportConfirm}
                    maxLength={MAX_PASSPHRASE_CHARS}
                    autoComplete="new-password"
                    placeholder={t("backup.passphraseConfirmPlaceholder")}
                    onChange={(event) => {
                      setExportConfirm(event.target.value);
                      setExportError("");
                    }}
                  />
                </label>
              </div>
              <div className="vault-backup-strength" data-strength={exportPassphrase ? strength : "empty"}>
                <span>{t("backup.strengthLabel")}:</span> <strong>{strengthLabel}</strong>
                <span className="vault-backup-hint">{t("backup.passphraseHint")}</span>
              </div>

              <label className={`vault-backup-include ${includeSecrets ? "is-checked" : ""}`}>
                <input
                  type="checkbox"
                  className="vault-backup-include-secrets"
                  checked={includeSecrets}
                  disabled={!vaultAvailable}
                  onChange={(event) => {
                    setIncludeSecrets(event.target.checked);
                    setExportError("");
                  }}
                />
                <span className="vault-backup-include-copy">
                  <span className="vault-backup-include-label">{t("backup.includeSecrets")}</span>
                  <span className="vault-backup-hint">
                    {vaultAvailable ? t("backup.includeSecretsHint") : t("backup.includeSecretsUnavailable")}
                  </span>
                </span>
              </label>
              {includeSecrets ? (
                <div className="vault-env-warning" role="note" data-backup-secrets-warning="true">
                  <IconAlertTriangle size={14} aria-hidden="true" />
                  <span>{t("backup.includeSecretsWarning")}</span>
                </div>
              ) : null}

              {exportError ? (
                <div className="vault-backup-error" role="alert">
                  <IconAlertTriangle size={14} aria-hidden="true" /> {exportError}
                </div>
              ) : null}
              {exportSummary ? (
                <div className="vault-backup-result" role="status">
                  <IconCheck size={14} aria-hidden="true" /> {exportSummary}
                </div>
              ) : null}

              <div className="vault-backup-actions">
                <button type="submit" className="btn btn-primary btn-small vault-backup-export-btn" disabled={backupBusy || !vaultStatus}>
                  <IconDownload size={14} /> {backupBusy ? t("backup.exporting") : t("backup.exportButton")}
                </button>
              </div>
            </form>

            <div className="vault-backup-import">
              <div className="vault-backup-block-title">{t("backup.importTitle")}</div>
              <label className="vault-field">
                <span className="vault-label">{t("backup.importPath")}</span>
                <div className="vault-path-row">
                  <input
                    type="text"
                    className="vault-input vault-ltr vault-backup-import-path"
                    dir="ltr"
                    value={importPath}
                    placeholder={t("backup.importPathPlaceholder")}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                      setImportPath(event.target.value);
                      setImportError("");
                      setImportSummary("");
                      clearBackupPreview();
                    }}
                  />
                  <button type="button" className="btn btn-ghost btn-small vault-browse-import" onClick={() => void handleBrowse("import")}>
                    {t("backup.browse")}
                  </button>
                </div>
              </label>
              <label className="vault-field">
                <span className="vault-label">{t("backup.importPassphrase")}</span>
                <input
                  type="password"
                  className="vault-input vault-ltr vault-backup-import-passphrase"
                  dir="ltr"
                  value={importPassphrase}
                  maxLength={MAX_PASSPHRASE_CHARS}
                  autoComplete="new-password"
                  placeholder={t("backup.importPassphrasePlaceholder")}
                  onChange={(event) => {
                    setImportPassphrase(event.target.value);
                    setImportError("");
                    setImportSummary("");
                    clearBackupPreview();
                  }}
                />
              </label>
              <div className="vault-backup-actions vault-backup-preview-actions">
                <button type="button" className="btn btn-ghost btn-small vault-backup-preview-btn" disabled={backupBusy} onClick={() => void handlePreview()}>
                  <IconRefresh size={14} /> {backupBusy ? t("backup.previewing") : t("backup.previewButton")}
                </button>
              </div>

              {backupPreview ? (
                <div className="vault-backup-preview" data-backup-includes-secrets={backupPreview.includeSecrets ? "true" : "false"}>
                  <div className="vault-backup-preview-head">
                    <strong>{t("backup.previewTitle")}</strong>
                    {backupPreview.includeSecrets ? (
                      <span className="vault-backup-secrets-badge">
                        <IconAlertTriangle size={12} aria-hidden="true" /> {t("backup.previewSecretsBadge")}
                      </span>
                    ) : (
                      <span className="vault-backup-nosecrets-badge">{t("backup.previewNoSecrets")}</span>
                    )}
                  </div>
                  <div className="vault-backup-preview-meta">
                    <span>{t("backup.previewCreated", { time: formatIso(backupPreview.createdAt, language) })}</span>
                    {backupPreview.appVersion ? (
                      <span>
                        {t("backup.previewVersion")}: {backupPreview.appVersion}
                      </span>
                    ) : null}
                    <span>{formatBytes(backupPreview.totalBytes)}</span>
                  </div>
                  {previewSections.length > 0 ? (
                    <ul className="vault-backup-preview-sections">
                      {previewSections.map((section) => (
                        <li key={section.id} className="vault-backup-preview-row" data-preview-section={section.id}>
                          <span className="vault-backup-preview-name">{t(`backup.section.${section.id}`)}</span>
                          <span className="vault-backup-preview-count">{t("backup.previewCount", { count: section.count })}</span>
                          <span className="vault-backup-preview-bytes">{formatBytes(section.bytes)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="vault-backup-hint">{t("backup.previewEmpty")}</div>
                  )}
                  {backupPreview.includeSecrets ? (
                    <div className="vault-env-warning" role="note">
                      <IconAlertTriangle size={14} aria-hidden="true" />
                      <span>{t("backup.previewSecretsNote")}</span>
                    </div>
                  ) : null}
                  <label className={`vault-backup-include ${importVaultOverwrite ? "is-checked" : ""}`}>
                    <input
                      type="checkbox"
                      className="vault-backup-import-vault"
                      checked={importVaultOverwrite}
                      disabled={!vaultAvailable || !backupPreview.includeSecrets}
                      onChange={(event) => setImportVaultOverwrite(event.target.checked)}
                    />
                    <span className="vault-backup-include-copy">
                      <span className="vault-backup-include-label">{t("backup.importVaultOption")}</span>
                      <span className="vault-backup-hint">
                        {!vaultAvailable
                          ? t("backup.importVaultUnavailable")
                          : !backupPreview.includeSecrets
                            ? t("backup.importVaultNotIncluded")
                            : t("backup.includeSecretsHint")}
                      </span>
                    </span>
                  </label>
                </div>
              ) : null}

              {importError || (backupError && !backupPreview) ? (
                <div className="vault-backup-error" role="alert">
                  <IconAlertTriangle size={14} aria-hidden="true" /> {importError || backupError}
                </div>
              ) : null}
              {importSummary ? (
                <div className="vault-backup-result" role="status">
                  <IconCheck size={14} aria-hidden="true" /> {importSummary}
                </div>
              ) : null}

              <div className="vault-backup-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-small vault-backup-import-btn"
                  disabled={backupBusy || !backupPreview || !previewMatches || importPassphrase.length < MIN_PASSPHRASE_CHARS}
                  title={!backupPreview || !previewMatches ? t("backup.previewRequired") : undefined}
                  onClick={handleImportClick}
                >
                  <IconUpload size={14} /> {backupBusy ? t("backup.importing") : t("backup.importButton")}
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {confirm && confirmCopy ? (
        <div className="vault-confirm-backdrop" onClick={() => setConfirm(null)}>
          <div
            className="vault-confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="vault-confirm-title"
            aria-describedby="vault-confirm-desc"
            data-confirm-kind={confirm.kind}
            data-confirm-path={
              confirm.kind === "import" ? confirm.options.filePath : confirm.kind === "overwrite" ? confirm.options.targetPath : undefined
            }
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                event.preventDefault();
                setConfirm(null);
              }
            }}
          >
            <div className="vault-confirm-head">
              <span className="vault-confirm-icon" aria-hidden="true">
                <IconAlertTriangle size={17} />
              </span>
              <h4 id="vault-confirm-title" className="vault-confirm-title">
                {confirmCopy.title}
              </h4>
            </div>
            <p id="vault-confirm-desc" className="vault-confirm-desc">
              {confirmCopy.desc}
            </p>
            <div className="vault-confirm-actions">
              <button ref={cancelRef} type="button" className="btn btn-ghost btn-small vault-confirm-cancel" onClick={() => setConfirm(null)}>
                {confirmCopy.cancel}
              </button>
              <button
                type="button"
                className={`btn btn-small vault-confirm-accept ${confirmCopy.danger ? "vault-confirm-danger" : "btn-primary"}`}
                onClick={acceptConfirm}
                disabled={vaultSaving || backupBusy}
              >
                {confirmCopy.accept}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

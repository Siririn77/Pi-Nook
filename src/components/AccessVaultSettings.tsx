/**
 * Settings → Secrets & Vault → SSH & FTP Access Vault.
 *
 * Write-only credential vault for SSH, SFTP, FTP and FTPS connection profiles.
 * Security invariants:
 *  - secret values are never returned by the main process; the UI never shows,
 *    logs or re-renders them after save (password inputs are cleared on save);
 *  - copy-to-clipboard runs in the main process (no value crosses back);
 *  - metadata-only list with stored-secret badges, never values;
 *  - vault unavailable fails closed (add/edit/copy/delete disabled, no
 *    plaintext fallback);
 *  - connection hints and notes never contain credentials.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconCheck,
  IconCopy,
  IconEdit,
  IconKey,
  IconLock,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconServer,
  IconShield,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import { HarnessSelect, type HarnessSelectOption } from "./HarnessSelect";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import type {
  AccessAuthMethod,
  AccessConnectionMetadata,
  AccessProtocol,
  AccessSecretField,
  AccessVaultSaveInput,
} from "../types";

const PROTOCOLS: AccessProtocol[] = ["ssh", "sftp", "ftp", "ftps"];
const DEFAULT_PORTS: Record<AccessProtocol, number> = { ssh: 22, sftp: 22, ftp: 21, ftps: 21 };
const MAX_LABEL_CHARS = 80;
const MAX_HOST_CHARS = 253;
const MAX_USERNAME_CHARS = 128;
const MAX_NOTES_CHARS = 240;
const MAX_PASSWORD_CHARS = 4096;
const MAX_PRIVATE_KEY_CHARS = 32768;
const MAX_PASSPHRASE_CHARS = 4096;

type EditorMode = "create" | "edit";
type ErrorField = "label" | "host" | "port" | "username" | "password" | "privateKey" | "passphrase" | "notes" | "auth";

interface EditorDraft {
  mode: EditorMode;
  id?: string;
  protocol: AccessProtocol;
  label: string;
  host: string;
  port: string;
  username: string;
  authMethod: AccessAuthMethod;
  notes: string;
  password: string;
  privateKey: string;
  passphrase: string;
  error: string;
  errorField?: ErrorField;
}

type ConfirmState = { kind: "delete"; connection: AccessConnectionMetadata };

function authMethodsFor(protocol: AccessProtocol): AccessAuthMethod[] {
  return protocol === "ftp" || protocol === "ftps" ? ["password"] : ["password", "privateKey", "agent"];
}

function defaultPortFor(protocol: AccessProtocol): number {
  return DEFAULT_PORTS[protocol] || 22;
}

function blankEditor(): EditorDraft {
  return {
    mode: "create",
    protocol: "ssh",
    label: "",
    host: "",
    port: String(DEFAULT_PORTS.ssh),
    username: "",
    authMethod: "password",
    notes: "",
    password: "",
    privateKey: "",
    passphrase: "",
    error: "",
  };
}

function editorFromConnection(connection: AccessConnectionMetadata): EditorDraft {
  return {
    mode: "edit",
    id: connection.id,
    protocol: connection.protocol,
    label: connection.label,
    host: connection.host,
    port: String(connection.port),
    username: connection.username,
    authMethod: connection.authMethod,
    notes: connection.notes || "",
    password: "",
    privateKey: "",
    passphrase: "",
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

function connectionHint(connection: AccessConnectionMetadata): string {
  if (connection.protocol === "ssh") return `ssh ${connection.username}@${connection.host} -p ${connection.port}`;
  if (connection.protocol === "sftp") return `sftp -P ${connection.port} ${connection.username}@${connection.host}`;
  if (connection.protocol === "ftps") return `ftps://${connection.username}@${connection.host}:${connection.port}`;
  return `ftp://${connection.username}@${connection.host}:${connection.port}`;
}

function connectionTarget(connection: Pick<AccessConnectionMetadata, "host" | "port" | "username">): string {
  return `${connection.username}@${connection.host}:${connection.port}`;
}

export function AccessVaultSettings() {
  const { t, language } = useI18n();
  const accessVaultStatus = useApp((s) => s.accessVaultStatus);
  const accessConnections = useApp((s) => s.accessConnections);
  const accessVaultLoading = useApp((s) => s.accessVaultLoading);
  const accessVaultSaving = useApp((s) => s.accessVaultSaving);
  const accessVaultError = useApp((s) => s.accessVaultError);
  const loadAccessVault = useApp((s) => s.loadAccessVault);
  const saveAccessConnection = useApp((s) => s.saveAccessConnection);
  const deleteAccessConnection = useApp((s) => s.deleteAccessConnection);
  const copyAccessSecret = useApp((s) => s.copyAccessSecret);
  const pushToast = useApp((s) => s.pushToast);

  const available = accessVaultStatus?.available === true;

  const [editor, setEditor] = useState<EditorDraft | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [listError, setListError] = useState("");
  const [filter, setFilter] = useState("");
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!confirm) return;
    const timer = window.setTimeout(() => cancelRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [confirm]);

  useEffect(() => {
    if (!available) setEditor(null);
  }, [available]);

  const protocolOptions = useMemo<HarnessSelectOption[]>(
    () => PROTOCOLS.map((protocol) => ({ value: protocol, label: t(`accessVault.protocol.${protocol}`) })),
    [t],
  );

  const authOptions = useMemo<HarnessSelectOption[]>(() => {
    const protocol = editor?.protocol || "ssh";
    return authMethodsFor(protocol).map((method) => ({ value: method, label: t(`accessVault.auth.${method}`) }));
  }, [editor?.protocol, t]);

  const sshCount = useMemo(
    () => accessConnections.filter((item) => item.protocol === "ssh" || item.protocol === "sftp").length,
    [accessConnections],
  );
  const ftpCount = useMemo(
    () => accessConnections.filter((item) => item.protocol === "ftp" || item.protocol === "ftps").length,
    [accessConnections],
  );

  const filteredConnections = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return accessConnections;
    return accessConnections.filter((item) =>
      [item.label, item.host, item.username, item.protocol, item.authMethod].some((value) => value.toLowerCase().includes(query)),
    );
  }, [accessConnections, filter]);

  const accessErrorText = useCallback(
    (result: { errorCode?: string; error?: string } | null | undefined, fallbackKey: string): string => {
      switch (result?.errorCode) {
        case "VAULT_UNAVAILABLE":
          return t("accessVault.unavailableAction");
        case "VAULT_ERROR":
          return t("accessVault.errorGeneric", { error: result?.error || result?.errorCode || "" });
        case "ENOENT":
          return t("accessVault.errorGeneric", { error: t("accessVault.errorNotFound") });
        case "EFULL":
          return t("accessVault.errorGeneric", { error: t("accessVault.errorFull") });
        case "ESECRET":
          return t("accessVault.errorGeneric", { error: t("accessVault.errorSecret") });
        default:
          return result?.error ? t("accessVault.errorGeneric", { error: result.error }) : t(fallbackKey);
      }
    },
    [t],
  );

  const openCreate = () => {
    if (!available) return;
    setListError("");
    setEditor(blankEditor());
  };

  const openEdit = (connection: AccessConnectionMetadata) => {
    if (!available) return;
    setListError("");
    setEditor(editorFromConnection(connection));
  };

  const changeProtocol = (next: AccessProtocol) => {
    setEditor((prev) => {
      if (!prev) return prev;
      const oldDefault = defaultPortFor(prev.protocol);
      const nextDefault = defaultPortFor(next);
      const portIsDefault = !prev.port.trim() || Number(prev.port) === oldDefault;
      const allowed = authMethodsFor(next);
      const authMethod = allowed.includes(prev.authMethod) ? prev.authMethod : "password";
      return {
        ...prev,
        protocol: next,
        port: portIsDefault ? String(nextDefault) : prev.port,
        authMethod,
        password: authMethod === "password" ? prev.password : "",
        privateKey: authMethod === "privateKey" ? prev.privateKey : "",
        passphrase: authMethod === "privateKey" ? prev.passphrase : "",
        error: "",
        errorField: undefined,
      };
    });
  };

  const changeAuthMethod = (next: AccessAuthMethod) => {
    setEditor((prev) => {
      if (!prev) return prev;
      if (!authMethodsFor(prev.protocol).includes(next)) return prev;
      return {
        ...prev,
        authMethod: next,
        // Clear secret inputs that no longer apply to the selected method.
        password: next === "password" ? prev.password : "",
        privateKey: next === "privateKey" ? prev.privateKey : "",
        passphrase: next === "privateKey" ? prev.passphrase : "",
        error: "",
        errorField: undefined,
      };
    });
  };

  const validateEditor = (draft: EditorDraft): { error: string; field: ErrorField } | null => {
    const label = draft.label.trim();
    if (!label) return { error: t("accessVault.labelRequired"), field: "label" };
    if (label.length > MAX_LABEL_CHARS) return { error: t("accessVault.labelTooLong"), field: "label" };
    const host = draft.host.trim();
    if (!host) return { error: t("accessVault.hostRequired"), field: "host" };
    if (host.length > MAX_HOST_CHARS) return { error: t("accessVault.hostTooLong"), field: "host" };
    if (/[\s\u0000-\u001f\u007f/\\@?#]/.test(host) || host.includes("://")) return { error: t("accessVault.hostInvalid"), field: "host" };
    const portText = draft.port.trim();
    const port = Number(portText);
    if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) {
      return { error: t("accessVault.portInvalid"), field: "port" };
    }
    const username = draft.username.trim();
    if (!username) return { error: t("accessVault.usernameRequired"), field: "username" };
    if (username.length > MAX_USERNAME_CHARS) return { error: t("accessVault.usernameTooLong"), field: "username" };
    if (/[\s\u0000-\u001f\u007f]/.test(username)) return { error: t("accessVault.usernameInvalid"), field: "username" };
    if (draft.notes.trim().length > MAX_NOTES_CHARS) return { error: t("accessVault.notesTooLong"), field: "notes" };
    if (!authMethodsFor(draft.protocol).includes(draft.authMethod)) {
      return { error: t("accessVault.authInvalid"), field: "auth" };
    }
    const existing = draft.mode === "edit" && draft.id ? accessConnections.find((item) => item.id === draft.id) : undefined;
    if (draft.authMethod === "password") {
      const hasStored = Boolean(existing && existing.authMethod === "password" && existing.hasPassword);
      if (!hasStored && !draft.password) return { error: t("accessVault.passwordRequired"), field: "password" };
      if (draft.password.length > MAX_PASSWORD_CHARS) return { error: t("accessVault.passwordTooLong"), field: "password" };
      if (draft.password.includes("\0")) return { error: t("accessVault.secretInvalid"), field: "password" };
    } else if (draft.authMethod === "privateKey") {
      const hasStoredKey = Boolean(existing && existing.authMethod === "privateKey" && existing.hasPrivateKey);
      if (!hasStoredKey && !draft.privateKey) return { error: t("accessVault.privateKeyRequired"), field: "privateKey" };
      if (draft.privateKey.length > MAX_PRIVATE_KEY_CHARS) return { error: t("accessVault.privateKeyTooLong"), field: "privateKey" };
      if (draft.privateKey.includes("\0")) return { error: t("accessVault.secretInvalid"), field: "privateKey" };
      if (draft.passphrase.length > MAX_PASSPHRASE_CHARS) return { error: t("accessVault.passphraseTooLong"), field: "passphrase" };
      if (draft.passphrase.includes("\0")) return { error: t("accessVault.secretInvalid"), field: "passphrase" };
    }
    return null;
  };

  const handleEditorSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editor || !available) return;
    const invalid = validateEditor(editor);
    if (invalid) {
      setEditor({ ...editor, error: invalid.error, errorField: invalid.field });
      return;
    }
    const input: AccessVaultSaveInput = {
      ...(editor.id ? { id: editor.id } : {}),
      protocol: editor.protocol,
      label: editor.label.trim(),
      host: editor.host.trim(),
      port: Number(editor.port.trim()),
      username: editor.username.trim(),
      authMethod: editor.authMethod,
      notes: editor.notes.trim() ? editor.notes.trim() : null,
      ...(editor.authMethod === "password" && editor.password ? { password: editor.password } : {}),
      ...(editor.authMethod === "privateKey" && editor.privateKey ? { privateKey: editor.privateKey } : {}),
      ...(editor.authMethod === "privateKey" && editor.passphrase ? { passphrase: editor.passphrase } : {}),
    };
    const draft = editor;
    const result = await saveAccessConnection(input);
    if (result?.ok) {
      setEditor(null);
      setConfirm(null);
      pushToast(draft.mode === "edit" ? t("accessVault.updated") : t("accessVault.saved"), "info");
    } else {
      setEditor({ ...draft, error: accessErrorText(result, "accessVault.saveFailed"), errorField: undefined });
    }
  };

  const handleCopySecret = async (connection: AccessConnectionMetadata, field: AccessSecretField) => {
    setListError("");
    const result = await copyAccessSecret(connection.id, field);
    if (result?.ok) {
      pushToast(t("accessVault.copied"), "info");
    } else {
      const message = accessErrorText(result, "accessVault.copyFailed");
      setListError(message);
      pushToast(message, "error");
    }
  };

  const handleCopyHint = async (connection: AccessConnectionMetadata) => {
    const hint = connectionHint(connection);
    try {
      const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (!clip || typeof clip.writeText !== "function") throw new Error("clipboard unavailable");
      await clip.writeText(hint);
      pushToast(t("accessVault.hintCopied"), "info");
    } catch {
      pushToast(t("accessVault.hintCopyFailed"), "error");
    }
  };

  const handleConfirmDelete = async (connection: AccessConnectionMetadata) => {
    const result = await deleteAccessConnection(connection.id);
    setConfirm(null);
    if (result?.ok) pushToast(t("accessVault.deleted"), "info");
    else {
      const message = accessErrorText(result, "accessVault.deleteFailed");
      setListError(message);
      pushToast(message, "error");
    }
  };

  const confirmCopy = useMemo(() => {
    if (!confirm) return null;
    return {
      title: t("accessVault.deleteTitle"),
      desc: t("accessVault.deleteDesc", { label: confirm.connection.label, target: connectionTarget(confirm.connection) }),
      cancel: t("accessVault.cancel"),
      accept: t("accessVault.deleteConfirm"),
    };
  }, [confirm, t]);

  const currentEditConnection =
    editor?.mode === "edit" && editor.id ? accessConnections.find((item) => item.id === editor.id) : undefined;
  const passwordStored = Boolean(currentEditConnection && currentEditConnection.authMethod === "password" && currentEditConnection.hasPassword);
  const privateKeyStored = Boolean(
    currentEditConnection && currentEditConnection.authMethod === "privateKey" && currentEditConnection.hasPrivateKey,
  );
  const passphraseStored = Boolean(
    currentEditConnection && currentEditConnection.authMethod === "privateKey" && currentEditConnection.hasPassphrase,
  );

  const fieldError = (field: ErrorField): "true" | undefined => (editor?.errorField === field ? "true" : undefined);

  const renderSecretBadges = (connection: AccessConnectionMetadata) => (
    <div className="access-vault-secret-badges">
      {connection.hasPassword ? (
        <span className="access-vault-secret-badge" data-secret-kind="password">
          <IconKey size={11} aria-hidden="true" /> {t("accessVault.secretBadge.password")}
        </span>
      ) : null}
      {connection.hasPrivateKey ? (
        <span className="access-vault-secret-badge" data-secret-kind="privateKey">
          <IconKey size={11} aria-hidden="true" /> {t("accessVault.secretBadge.privateKey")}
        </span>
      ) : null}
      {connection.hasPassphrase ? (
        <span className="access-vault-secret-badge" data-secret-kind="passphrase">
          <IconKey size={11} aria-hidden="true" /> {t("accessVault.secretBadge.passphrase")}
        </span>
      ) : null}
    </div>
  );

  return (
    <div className="access-vault-settings" data-access-vault-available={available ? "true" : "false"}>
      <section className="settings-section access-vault-section" data-settings-section="access-vault" tabIndex={-1}>
        <div className="settings-section-head">
          <div className="settings-section-title">{t("settings.v3.section.secrets.access-vault")}</div>
          <div className="settings-section-subtitle">{t("settings.v3.sectionDesc.secrets.access-vault")}</div>
        </div>

        <div className={`access-vault-hero ${available ? "is-available" : "is-unavailable"}`} data-access-vault-hero="true">
          <div className="access-vault-hero-head">
            <span className="access-vault-hero-icon" aria-hidden="true">
              <IconServer size={18} />
            </span>
            <div className="access-vault-hero-copy">
              <h3 className="access-vault-hero-title">{t("accessVault.securityTitle")}</h3>
              <p className="access-vault-hero-desc">{t("accessVault.securityNote")}</p>
            </div>
            <span
              className={`access-vault-status-pill ${available ? "is-ok" : "is-blocked"}`}
              data-access-vault-status={available ? "available" : "unavailable"}
            >
              {available ? <IconShield size={13} aria-hidden="true" /> : <IconAlertTriangle size={13} aria-hidden="true" />}
              {available ? t("accessVault.available") : t("accessVault.unavailable")}
            </span>
          </div>
          <div className="access-vault-hero-facts">
            <span className="access-vault-stat">
              <IconServer size={12} aria-hidden="true" /> {t("accessVault.count", { count: accessVaultStatus?.count ?? accessConnections.length })}
            </span>
            <span className="access-vault-stat">
              <IconLock size={12} aria-hidden="true" /> {t("accessVault.sshCount", { count: sshCount })}
            </span>
            <span className="access-vault-stat">
              <IconLock size={12} aria-hidden="true" /> {t("accessVault.ftpCount", { count: ftpCount })}
            </span>
            {accessVaultStatus?.backend ? (
              <span className="access-vault-stat">{t("accessVault.backend", { backend: accessVaultStatus.backend })}</span>
            ) : null}
            {accessVaultStatus?.maxConnections ? (
              <span className="access-vault-stat">{t("accessVault.max", { max: accessVaultStatus.maxConnections })}</span>
            ) : null}
          </div>
        </div>

        {!available ? (
          <div className="access-vault-fail-closed" role="alert" data-access-vault-fail-closed="true">
            <IconAlertTriangle size={16} aria-hidden="true" />
            <div className="access-vault-fail-closed-copy">
              <strong>{t("accessVault.failClosedTitle")}</strong>
              <span>{t("accessVault.failClosedNote")}</span>
            </div>
            <button type="button" className="btn btn-ghost btn-small access-vault-retry" onClick={() => void loadAccessVault()}>
              <IconRefresh size={13} /> {t("accessVault.retry")}
            </button>
          </div>
        ) : null}

        <div className="access-vault-list-head">
          <div className="access-vault-list-summary">
            <span className="access-vault-list-title">{t("accessVault.listTitle")}</span>
            <span className="access-vault-list-hint">{t("accessVault.listHint")}</span>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-small access-vault-add"
            disabled={!available || accessVaultSaving}
            title={!available ? t("accessVault.unavailableAction") : undefined}
            onClick={openCreate}
          >
            <IconPlus size={14} /> {t("accessVault.add")}
          </button>
        </div>

        {listError || accessVaultError ? (
          <div className="access-vault-inline-error" role="alert">
            <IconAlertTriangle size={14} aria-hidden="true" /> {listError || accessVaultError}
          </div>
        ) : null}

        {editor ? (
          <form className="access-vault-form" onSubmit={handleEditorSubmit} noValidate data-access-vault-mode={editor.mode}>
            <div className="access-vault-form-head">
              <h4>{editor.mode === "edit" ? t("accessVault.editTitle") : t("accessVault.newTitle")}</h4>
              <button
                type="button"
                className="access-vault-form-close"
                aria-label={t("accessVault.cancel")}
                onClick={() => setEditor(null)}
              >
                <IconX size={14} />
              </button>
            </div>

            <div className="access-vault-form-grid">
              <label className="access-vault-field">
                <span className="access-vault-label">{t("accessVault.label")}</span>
                <input
                  type="text"
                  className="access-vault-input access-vault-label-input"
                  value={editor.label}
                  maxLength={MAX_LABEL_CHARS}
                  autoComplete="off"
                  placeholder={t("accessVault.labelPlaceholder")}
                  aria-invalid={fieldError("label")}
                  onChange={(event) => setEditor({ ...editor, label: event.target.value, error: "", errorField: undefined })}
                />
              </label>

              <label className="access-vault-field">
                <span className="access-vault-label">{t("accessVault.protocol")}</span>
                <HarnessSelect
                  value={editor.protocol}
                  options={protocolOptions}
                  onChange={(value) => changeProtocol(value as AccessProtocol)}
                  ariaLabel={t("accessVault.protocol")}
                  className="access-vault-select access-vault-protocol-select"
                  data-access-vault-select="protocol"
                  disabled={!available}
                />
              </label>

              <label className="access-vault-field">
                <span className="access-vault-label">{t("accessVault.host")}</span>
                <input
                  type="text"
                  className="access-vault-input access-vault-host-input"
                  dir="ltr"
                  value={editor.host}
                  maxLength={MAX_HOST_CHARS}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t("accessVault.hostPlaceholder")}
                  aria-invalid={fieldError("host")}
                  onChange={(event) => setEditor({ ...editor, host: event.target.value, error: "", errorField: undefined })}
                />
              </label>

              <label className="access-vault-field access-vault-field-port">
                <span className="access-vault-label">{t("accessVault.port")}</span>
                <input
                  type="text"
                  inputMode="numeric"
                  className="access-vault-input access-vault-port-input"
                  dir="ltr"
                  value={editor.port}
                  maxLength={5}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={fieldError("port")}
                  onChange={(event) => setEditor({ ...editor, port: event.target.value, error: "", errorField: undefined })}
                />
              </label>

              <label className="access-vault-field">
                <span className="access-vault-label">{t("accessVault.username")}</span>
                <input
                  type="text"
                  className="access-vault-input access-vault-username-input"
                  dir="ltr"
                  value={editor.username}
                  maxLength={MAX_USERNAME_CHARS}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t("accessVault.usernamePlaceholder")}
                  aria-invalid={fieldError("username")}
                  onChange={(event) => setEditor({ ...editor, username: event.target.value, error: "", errorField: undefined })}
                />
              </label>

              <label className="access-vault-field">
                <span className="access-vault-label">{t("accessVault.authMethod")}</span>
                <HarnessSelect
                  value={editor.authMethod}
                  options={authOptions}
                  onChange={(value) => changeAuthMethod(value as AccessAuthMethod)}
                  ariaLabel={t("accessVault.authMethod")}
                  className="access-vault-select access-vault-auth-select"
                  data-access-vault-select="auth"
                  disabled={!available || authOptions.length <= 1}
                />
              </label>

              {editor.authMethod === "password" ? (
                <label className="access-vault-field access-vault-field-wide">
                  <span className="access-vault-label">
                    {t("accessVault.password")}
                    {passwordStored ? <span className="access-vault-stored-badge">{t("accessVault.storedBadge")}</span> : null}
                  </span>
                  <input
                    type="password"
                    className="access-vault-input access-vault-password-input"
                    dir="ltr"
                    value={editor.password}
                    maxLength={MAX_PASSWORD_CHARS}
                    autoComplete="new-password"
                    spellCheck={false}
                    placeholder={passwordStored ? t("accessVault.passwordPlaceholderEdit") : t("accessVault.passwordPlaceholder")}
                    aria-invalid={fieldError("password")}
                    onChange={(event) => setEditor({ ...editor, password: event.target.value, error: "", errorField: undefined })}
                  />
                  <span className="access-vault-field-hint">
                    {passwordStored ? `${t("accessVault.secretReplaceHint")} ` : ""}
                    {t("accessVault.secretWriteOnly")}
                  </span>
                </label>
              ) : null}

              {editor.authMethod === "privateKey" ? (
                <>
                  <label className="access-vault-field access-vault-field-wide">
                    <span className="access-vault-label">
                      {t("accessVault.privateKey")}
                      {privateKeyStored ? <span className="access-vault-stored-badge">{t("accessVault.storedBadge")}</span> : null}
                    </span>
                    <textarea
                      className="access-vault-input access-vault-textarea access-vault-privatekey-input"
                      dir="ltr"
                      rows={4}
                      value={editor.privateKey}
                      maxLength={MAX_PRIVATE_KEY_CHARS}
                      autoComplete="new-password"
                      spellCheck={false}
                      placeholder={privateKeyStored ? t("accessVault.privateKeyPlaceholderEdit") : t("accessVault.privateKeyPlaceholder")}
                      aria-invalid={fieldError("privateKey")}
                      onChange={(event) => setEditor({ ...editor, privateKey: event.target.value, error: "", errorField: undefined })}
                    />
                    <span className="access-vault-field-hint">
                      {privateKeyStored ? `${t("accessVault.secretReplaceHint")} ` : ""}
                      {t("accessVault.secretWriteOnly")}
                    </span>
                  </label>
                  <label className="access-vault-field access-vault-field-wide">
                    <span className="access-vault-label">
                      {t("accessVault.passphrase")} <span className="access-vault-optional">({t("accessVault.optional")})</span>
                      {passphraseStored ? <span className="access-vault-stored-badge">{t("accessVault.storedBadge")}</span> : null}
                    </span>
                    <input
                      type="password"
                      className="access-vault-input access-vault-passphrase-input"
                      dir="ltr"
                      value={editor.passphrase}
                      maxLength={MAX_PASSPHRASE_CHARS}
                      autoComplete="new-password"
                      spellCheck={false}
                      placeholder={passphraseStored ? t("accessVault.passphrasePlaceholderEdit") : t("accessVault.passphrasePlaceholder")}
                      aria-invalid={fieldError("passphrase")}
                      onChange={(event) => setEditor({ ...editor, passphrase: event.target.value, error: "", errorField: undefined })}
                    />
                    <span className="access-vault-field-hint">
                      {passphraseStored ? `${t("accessVault.secretReplaceHint")} ` : ""}
                      {t("accessVault.keyReplaceClearsPassphrase")}
                    </span>
                  </label>
                </>
              ) : null}

              {editor.authMethod === "agent" ? (
                <div className="access-vault-agent-note" role="note">
                  <IconKey size={14} aria-hidden="true" />
                  <span>{t("accessVault.agentNote")}</span>
                </div>
              ) : null}

              <label className="access-vault-field access-vault-field-wide">
                <span className="access-vault-label">{t("accessVault.notes")}</span>
                <input
                  type="text"
                  className="access-vault-input access-vault-notes-input"
                  value={editor.notes}
                  maxLength={MAX_NOTES_CHARS}
                  autoComplete="off"
                  placeholder={t("accessVault.notesPlaceholder")}
                  aria-invalid={fieldError("notes")}
                  onChange={(event) => setEditor({ ...editor, notes: event.target.value, error: "", errorField: undefined })}
                />
                <span className="access-vault-field-hint">{t("accessVault.notesHint")}</span>
              </label>
            </div>

            <div className="access-vault-writeonly-note" role="note">
              <IconLock size={14} aria-hidden="true" />
              <span>{t("accessVault.formWriteOnlyNote")}</span>
            </div>
            <div className="access-vault-metadata-note">{t("accessVault.metadataNote")}</div>

            {editor.error ? (
              <div className="access-vault-form-error" role="alert">
                <IconAlertTriangle size={14} aria-hidden="true" /> {editor.error}
              </div>
            ) : null}

            <div className="access-vault-form-actions">
              <button type="button" className="btn btn-ghost btn-small access-vault-form-cancel" onClick={() => setEditor(null)}>
                {t("accessVault.cancel")}
              </button>
              <button
                type="submit"
                className="btn btn-primary btn-small access-vault-form-save"
                disabled={!available || accessVaultSaving}
              >
                <IconCheck size={14} /> {accessVaultSaving ? t("accessVault.saving") : t("accessVault.save")}
              </button>
            </div>
          </form>
        ) : null}

        {accessConnections.length > 0 ? (
          <div className="access-vault-search-row">
            <span className="access-vault-search-icon" aria-hidden="true">
              <IconSearch size={14} />
            </span>
            <input
              type="search"
              className="access-vault-input access-vault-search-input"
              value={filter}
              autoComplete="off"
              spellCheck={false}
              placeholder={t("accessVault.searchPlaceholder")}
              aria-label={t("accessVault.searchPlaceholder")}
              onChange={(event) => setFilter(event.target.value)}
            />
            {filter ? (
              <button
                type="button"
                className="btn btn-ghost btn-small access-vault-search-clear"
                onClick={() => setFilter("")}
              >
                {t("accessVault.searchClear")}
              </button>
            ) : null}
          </div>
        ) : null}

        {accessVaultLoading && accessConnections.length === 0 ? (
          <div className="access-vault-empty">
            <IconServer size={22} aria-hidden="true" />
            <div className="access-vault-empty-title">{t("accessVault.loading")}</div>
          </div>
        ) : accessConnections.length === 0 ? (
          <div className="access-vault-empty">
            <span className="access-vault-empty-icon" aria-hidden="true">
              <IconServer size={22} />
            </span>
            <div className="access-vault-empty-title">{t("accessVault.emptyTitle")}</div>
            <div className="access-vault-empty-hint">{t("accessVault.emptyHint")}</div>
            <button type="button" className="btn btn-primary btn-small access-vault-empty-add" disabled={!available} onClick={openCreate}>
              <IconPlus size={14} /> {t("accessVault.add")}
            </button>
          </div>
        ) : filteredConnections.length === 0 ? (
          <div className="access-vault-empty access-vault-filter-empty">
            <span className="access-vault-empty-icon" aria-hidden="true">
              <IconSearch size={22} />
            </span>
            <div className="access-vault-empty-title">{t("accessVault.filterEmptyTitle")}</div>
            <div className="access-vault-empty-hint">{t("accessVault.filterEmptyHint")}</div>
            <button type="button" className="btn btn-ghost btn-small access-vault-empty-clear" onClick={() => setFilter("")}>
              {t("accessVault.searchClear")}
            </button>
          </div>
        ) : (
          <div className="access-vault-list" aria-live="polite">
            {filteredConnections.map((connection) => {
              const target = connectionTarget(connection);
              return (
                <article
                  key={connection.id}
                  className="access-vault-row"
                  data-connection-id={connection.id}
                  data-protocol={connection.protocol}
                  data-auth-method={connection.authMethod}
                  data-has-password={connection.hasPassword ? "true" : "false"}
                  data-has-private-key={connection.hasPrivateKey ? "true" : "false"}
                  data-has-passphrase={connection.hasPassphrase ? "true" : "false"}
                >
                  <div className="access-vault-row-main">
                    <div className="access-vault-row-head">
                      <span className={`access-vault-proto-badge access-vault-proto-${connection.protocol}`}>
                        {t(`accessVault.protocol.${connection.protocol}`)}
                      </span>
                      <span className="access-vault-name">{connection.label}</span>
                      <span className="access-vault-auth-badge">
                        {t(`accessVault.authBadge.${connection.authMethod}`)}
                      </span>
                      {renderSecretBadges(connection)}
                    </div>
                    <div className="access-vault-target" dir="ltr">
                      <IconServer size={12} aria-hidden="true" />
                      <span className="access-vault-username">{connection.username}</span>
                      <span className="access-vault-target-sep">@</span>
                      <span className="access-vault-host">{connection.host}</span>
                      <span className="access-vault-target-sep">:</span>
                      <span className="access-vault-port">{connection.port}</span>
                    </div>
                    {connection.notes ? <p className="access-vault-notes">{connection.notes}</p> : null}
                    <div className="access-vault-meta">
                      {t("accessVault.updatedAt", { time: formatTimestamp(connection.updatedAt, language) })}
                    </div>
                  </div>
                  <div className="access-vault-row-actions">
                    {connection.hasPassword ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-small access-vault-copy-secret access-vault-copy-password"
                        data-copy-field="password"
                        disabled={!available || accessVaultSaving}
                        onClick={() => void handleCopySecret(connection, "password")}
                      >
                        <IconCopy size={13} /> {t("accessVault.copyPassword")}
                      </button>
                    ) : null}
                    {connection.hasPrivateKey ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-small access-vault-copy-secret access-vault-copy-privatekey"
                        data-copy-field="privateKey"
                        disabled={!available || accessVaultSaving}
                        onClick={() => void handleCopySecret(connection, "privateKey")}
                      >
                        <IconCopy size={13} /> {t("accessVault.copyPrivateKey")}
                      </button>
                    ) : null}
                    {connection.hasPassphrase ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-small access-vault-copy-secret access-vault-copy-passphrase"
                        data-copy-field="passphrase"
                        disabled={!available || accessVaultSaving}
                        onClick={() => void handleCopySecret(connection, "passphrase")}
                      >
                        <IconCopy size={13} /> {t("accessVault.copyPassphrase")}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn-ghost btn-small access-vault-copy-hint"
                      title={t("accessVault.copyHint")}
                      disabled={!available}
                      onClick={() => void handleCopyHint(connection)}
                    >
                      <IconCopy size={13} /> {t("accessVault.copyHint")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small access-vault-edit"
                      disabled={!available || accessVaultSaving}
                      onClick={() => openEdit(connection)}
                    >
                      <IconEdit size={13} /> {t("accessVault.edit")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small access-vault-delete"
                      disabled={!available || accessVaultSaving}
                      onClick={() => setConfirm({ kind: "delete", connection })}
                    >
                      <IconTrash size={13} /> {t("accessVault.delete")}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {confirm && confirmCopy ? (
        <div className="access-vault-confirm-backdrop" onClick={() => setConfirm(null)}>
          <div
            className="access-vault-confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="access-vault-confirm-title"
            aria-describedby="access-vault-confirm-desc"
            data-confirm-kind={confirm.kind}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                event.preventDefault();
                setConfirm(null);
              }
            }}
          >
            <div className="access-vault-confirm-head">
              <span className="access-vault-confirm-icon" aria-hidden="true">
                <IconAlertTriangle size={17} />
              </span>
              <h4 id="access-vault-confirm-title" className="access-vault-confirm-title">
                {confirmCopy.title}
              </h4>
            </div>
            <p id="access-vault-confirm-desc" className="access-vault-confirm-desc">
              {confirmCopy.desc}
            </p>
            <div className="access-vault-confirm-actions">
              <button
                ref={cancelRef}
                type="button"
                className="btn btn-ghost btn-small access-vault-confirm-cancel"
                onClick={() => setConfirm(null)}
              >
                {confirmCopy.cancel}
              </button>
              <button
                type="button"
                className="btn btn-small access-vault-confirm-accept access-vault-confirm-danger"
                disabled={accessVaultSaving}
                onClick={() => void handleConfirmDelete(confirm.connection)}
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

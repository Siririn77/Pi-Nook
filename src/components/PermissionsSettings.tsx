import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconCheck,
  IconInfoCircle,
  IconShieldCheck,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import type { PermissionMode, PermissionsConfig, ToolCatalogEntry } from "../types";
import {
  PERMISSION_MODES,
  cloneConfig,
  configsEqual,
  fallbackPermissionsSnapshot,
  normalizeConfig,
  validateConfig,
} from "./permissions/model";
import { ToolRulesSection } from "./permissions/ToolRulesSection";
import { BashPresetsSection } from "./permissions/BashPresetsSection";
import { SandboxSection } from "./permissions/SandboxSection";

const MODE_INFO: Array<{ value: PermissionMode; title: string; desc: string; warn?: boolean }> = [
  {
    value: "always-ask",
    title: "Always ask",
    desc: "Prompt before every tool call that is not explicitly allowed by a rule.",
  },
  {
    value: "smart",
    title: "Smart ask",
    desc: "Read-only tools run automatically; writes, shell commands and network calls ask first.",
  },
  {
    value: "never-ask",
    title: "Never ask",
    desc: "Run all tools without approval prompts.",
    warn: true,
  },
];

export type ConfigUpdater = (updater: (current: PermissionsConfig) => PermissionsConfig) => void;

export function PermissionsSettings() {
  const snapshot = useApp((s) => s.permissionsSnapshot);
  const loading = useApp((s) => s.permissionsLoading);
  const storeError = useApp((s) => s.permissionsError);
  const loadPermissions = useApp((s) => s.loadPermissions);
  const savePermissions = useApp((s) => s.savePermissions);
  const resetPermissions = useApp((s) => s.resetPermissions);
  const pushToast = useApp((s) => s.pushToast);

  const fallback = useMemo(() => fallbackPermissionsSnapshot(), []);
  const apiAvailable = typeof window !== "undefined" && Boolean(window.piDesktop?.permissions?.get);
  const serverConfig = useMemo(() => normalizeConfig(snapshot?.config ?? fallback.config), [snapshot, fallback]);
  const catalog: ToolCatalogEntry[] = snapshot?.catalog?.length ? snapshot.catalog : fallback.catalog;
  const sandbox = snapshot?.sandbox ?? fallback.sandbox;

  const [draft, setDraft] = useState<PermissionsConfig>(() => cloneConfig(serverConfig));
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);

  const dirty = useMemo(() => !configsEqual(draft, serverConfig), [draft, serverConfig]);
  const validation = useMemo(() => validateConfig(draft), [draft]);
  const syncedServerRef = useRef(serverConfig);

  useEffect(() => {
    const previous = syncedServerRef.current;
    syncedServerRef.current = serverConfig;
    const wasDirty = !configsEqual(draft, previous);
    if (!wasDirty) setDraft(cloneConfig(serverConfig));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverConfig]);

  useEffect(() => {
    void loadPermissions(true);
  }, [loadPermissions]);

  const update = useCallback<ConfigUpdater>((updater) => {
    setDraft((prev) => normalizeConfig(updater(cloneConfig(prev))));
  }, []);

  const handleSave = async () => {
    if (!dirty || saving || validation.errors.length > 0) return;
    if (!apiAvailable) {
      pushToast("Permissions backend is unavailable in this build.", "error");
      return;
    }
    setSaving(true);
    try {
      const saved = await savePermissions(normalizeConfig(draft));
      if (saved?.config) setDraft(cloneConfig(saved.config));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!apiAvailable) {
      pushToast("Permissions backend is unavailable in this build.", "error");
      return;
    }
    setResetting(true);
    try {
      const saved = await resetPermissions();
      if (saved?.config) setDraft(cloneConfig(saved.config));
    } finally {
      setResetting(false);
    }
  };

  if (loading && !snapshot) {
    return (
      <div className="permissions-settings perm-loading" data-perm-loading="true">
        Loading permission settings…
      </div>
    );
  }

  const canSave = dirty && !saving && validation.errors.length === 0 && apiAvailable;

  return (
    <div className="permissions-settings" data-dirty={dirty ? "true" : "false"}>
      {!apiAvailable && (
        <div className="perm-callout is-warn" data-perm-unavailable="true">
          <IconInfoCircle size={16} />
          <div>
            <strong>Permissions backend unavailable</strong>
            <span>
              Showing safe local defaults. Saving and resetting are disabled until the preload bridge exposes
              {" "}
              <code>window.piDesktop.permissions</code>.
            </span>
          </div>
        </div>
      )}
      {apiAvailable && storeError && (
        <div className="perm-callout is-error" role="alert">
          <IconAlertTriangle size={16} />
          <div>
            <strong>Could not load permission settings</strong>
            <span>{storeError}</span>
          </div>
          <button type="button" className="btn btn-ghost btn-small" onClick={() => void loadPermissions()}>
            Retry
          </button>
        </div>
      )}

      <section className="perm-section" data-perm-section="mode" data-settings-section="mode" tabIndex={-1}>
        <div className="perm-section-head">
          <div>
            <div className="settings-section-title">Permission mode</div>
            <div className="perm-section-desc">Choose how often Pi Nook asks before tools run.</div>
          </div>
          <span className="perm-section-icon">
            <IconShieldCheck size={17} />
          </span>
        </div>
        <div className="perm-mode-grid" role="radiogroup" aria-label="Permission mode">
          {MODE_INFO.map((mode) => {
            const active = draft.mode === mode.value;
            return (
              <button
                key={mode.value}
                type="button"
                role="radio"
                aria-checked={active}
                data-mode={mode.value}
                className={`perm-mode-card ${active ? "is-active" : ""} ${mode.warn ? "is-warn" : ""}`}
                onClick={() => update((current) => ({ ...current, mode: mode.value }))}
              >
                <span className="perm-mode-top">
                  <span className="perm-mode-name">{mode.title}</span>
                  {active && <IconCheck size={14} />}
                </span>
                <span className="perm-mode-desc">{mode.desc}</span>
              </button>
            );
          })}
        </div>
        {draft.mode === "never-ask" && (
          <div className="perm-warning" role="status" data-mode-warning="true">
            <IconAlertTriangle size={15} />
            <span>
              <strong>Never ask</strong> lets tools write files, run shell commands and reach the network without
              confirmation. Only enable this in workspaces you fully trust.
            </span>
          </div>
        )}
        <div className="perm-hint">
          Mode ordering: {PERMISSION_MODES.join(" → ")}. Explicit tool and bash rules take precedence over the mode.
        </div>
      </section>

      <ToolRulesSection config={draft} catalog={catalog} update={update} />
      <BashPresetsSection config={draft} update={update} />
      <SandboxSection config={draft} update={update} sandbox={sandbox} />

      <div className="perm-footer">
        <div className="perm-footer-status">
          {dirty ? (
            <span className="perm-dirty" data-dirty-indicator="true">
              <span className="perm-dirty-dot" /> Unsaved changes
            </span>
          ) : (
            <span className="perm-clean" data-clean-indicator="true">
              All changes saved
            </span>
          )}
          {validation.errors.length > 0 && (
            <span className="perm-validation" role="alert" title={validation.errors.join(" ")}>
              {validation.errors[0]}
              {validation.errors.length > 1 ? ` (+${validation.errors.length - 1} more)` : ""}
            </span>
          )}
        </div>
        <div className="perm-footer-actions">
          <button
            type="button"
            className="btn btn-ghost btn-small perm-reset-btn"
            disabled={resetting || saving || !apiAvailable}
            title={apiAvailable ? "Restore built-in permission defaults" : "Permissions backend unavailable"}
            onClick={() => void handleReset()}
          >
            {resetting ? "Resetting…" : "Reset defaults"}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-small perm-save-btn"
            disabled={!canSave}
            title={
              !apiAvailable
                ? "Permissions backend unavailable"
                : validation.errors.length > 0
                  ? validation.errors[0]
                  : dirty
                    ? "Save permission settings"
                    : "No unsaved changes"
            }
            onClick={() => void handleSave()}
          >
            {saving ? "Saving…" : "Save changes"}
          </button>
        </div>
      </div>
    </div>
  );
}

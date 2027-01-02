import React, { useState } from "react";
import { IconAlertTriangle, IconPlus, IconTrash } from "@tabler/icons-react";
import type { PermissionSandboxConfig, PermissionsConfig, SandboxMode, SandboxNetwork, SandboxStatus } from "../../types";
import type { ConfigUpdater } from "../PermissionsSettings";
import { SANDBOX_MODES, SANDBOX_NETWORKS } from "./model";
import { isComposingEvent } from "../../lib/keyboard";

const SANDBOX_MODE_INFO: Array<{ value: SandboxMode; title: string; desc: string; warn?: boolean }> = [
  {
    value: "off",
    title: "Off",
    desc: "No sandbox. Commands run with your full user permissions.",
    warn: true,
  },
  {
    value: "read-only",
    title: "Read-only",
    desc: "Commands can read the workspace but cannot write files or reach the network.",
  },
  {
    value: "workspace-write",
    title: "Workspace write",
    desc: "Commands can write inside the workspace and extra writable paths; network follows the toggle below.",
  },
];

export function SandboxSection({
  config,
  update,
  sandbox,
}: {
  config: PermissionsConfig;
  update: ConfigUpdater;
  sandbox: SandboxStatus;
}) {
  const [pathInput, setPathInput] = useState("");
  const [pathError, setPathError] = useState("");

  const updateSandbox = (patch: Partial<PermissionSandboxConfig>) => {
    update((current) => ({ ...current, sandbox: { ...current.sandbox, ...patch } }));
  };

  const addPath = () => {
    const value = pathInput.trim();
    if (!value) {
      setPathError("Enter a path to add.");
      return;
    }
    if (config.sandbox.extraWritablePaths.includes(value)) {
      setPathError("Path is already listed.");
      return;
    }
    updateSandbox({ extraWritablePaths: [...config.sandbox.extraWritablePaths, value] });
    setPathInput("");
    setPathError("");
  };

  const removePath = (target: string) => {
    updateSandbox({ extraWritablePaths: config.sandbox.extraWritablePaths.filter((item) => item !== target) });
  };

  const backendLabel = sandbox.backend === "bwrap" ? "bwrap" : sandbox.backend === "sandbox-exec" ? "sandbox-exec" : "Unavailable";

  return (
    <section className="perm-section" data-perm-section="sandbox" data-settings-section="sandbox" tabIndex={-1}>
      <div className="perm-section-head">
        <div>
          <div className="settings-section-title">Sandbox</div>
          <div className="perm-section-desc">OS-level isolation for shell commands and file writes.</div>
        </div>
      </div>

      <div className="perm-sandbox-status" data-sandbox-backend={sandbox.backend} data-sandbox-available={sandbox.available ? "true" : "false"}>
        <span className={`perm-sandbox-badge ${sandbox.available ? "is-available" : "is-unavailable"}`}>
          {backendLabel}
        </span>
        <span className="perm-badge perm-platform">{sandbox.platform || "unknown"}</span>
        <span className={`perm-badge ${sandbox.available ? "perm-ok" : "perm-warn-badge"}`}>
          {sandbox.available ? "Available" : "Unavailable"}
        </span>
        {sandbox.detail && <span className="perm-sandbox-detail">{sandbox.detail}</span>}
      </div>

      {!sandbox.available && (
        <div className="perm-warning" role="status" data-sandbox-warning="true">
          <IconAlertTriangle size={15} />
          <span>
            <strong>Sandbox backend unavailable.</strong>{" "}
            {config.sandbox.failClosed
              ? "Fail-closed is enabled: sandboxed actions are blocked instead of running unsandboxed."
              : config.sandbox.mode !== "off"
                ? `Degraded: ${config.sandbox.mode} mode cannot be enforced unless fail-closed is enabled.`
                : "Sandbox mode is off, so commands run unsandboxed."}
          </span>
        </div>
      )}

      <div className="perm-mode-grid" role="radiogroup" aria-label="Sandbox mode">
        {SANDBOX_MODE_INFO.map((mode) => {
          const active = config.sandbox.mode === mode.value;
          return (
            <button
              key={mode.value}
              type="button"
              role="radio"
              aria-checked={active}
              data-sandbox-mode={mode.value}
              className={`perm-mode-card ${active ? "is-active" : ""} ${mode.warn ? "is-warn" : ""}`}
              onClick={() => updateSandbox({ mode: mode.value })}
            >
              <span className="perm-mode-top">
                <span className="perm-mode-name">{mode.title}</span>
              </span>
              <span className="perm-mode-desc">{mode.desc}</span>
            </button>
          );
        })}
      </div>

      <div className="settings-row">
        <div>
          <div className="settings-label">Network access</div>
          <div className="settings-desc">Allow sandboxed commands to reach the network. Off is the safest default.</div>
        </div>
        <div className="segmented" role="group" aria-label="Sandbox network">
          {SANDBOX_NETWORKS.map((network: SandboxNetwork) => (
            <button
              key={network}
              type="button"
              className={config.sandbox.network === network ? "is-active" : ""}
              aria-pressed={config.sandbox.network === network}
              data-network={network}
              onClick={() => updateSandbox({ network })}
            >
              {network === "off" ? "Off" : "On"}
            </button>
          ))}
        </div>
      </div>

      <div className="settings-row">
        <div>
          <div className="settings-label">Fail closed</div>
          <div className="settings-desc">
            If the sandbox backend is unavailable, block sandboxed actions instead of running them unsandboxed.
          </div>
        </div>
        <button
          type="button"
          className={`toggle ${config.sandbox.failClosed ? "is-on" : ""}`}
          aria-pressed={config.sandbox.failClosed}
          aria-label="Fail closed"
          onClick={() => updateSandbox({ failClosed: !config.sandbox.failClosed })}
        >
          <span />
        </button>
      </div>

      <div className="perm-sandbox-paths">
        <div className="perm-subhead">
          Extra writable paths <span className="perm-count">{config.sandbox.extraWritablePaths.length}</span>
        </div>
        <div className="perm-path-list">
          {config.sandbox.extraWritablePaths.map((item) => (
            <div className="perm-path-row" key={item} data-path={item}>
              <code title={item}>{item}</code>
              <button
                type="button"
                className="icon-btn perm-path-remove"
                aria-label={`Remove writable path ${item}`}
                title="Remove path"
                onClick={() => removePath(item)}
              >
                <IconTrash size={14} />
              </button>
            </div>
          ))}
          {config.sandbox.extraWritablePaths.length === 0 && (
            <div className="perm-empty-small">No extra writable paths.</div>
          )}
        </div>
        <div className="perm-path-add">
          <input
            className="text-input perm-path-input"
            value={pathInput}
            placeholder="/absolute/path/to/extra"
            aria-label="Extra writable path"
            spellCheck={false}
            onChange={(event) => {
              setPathInput(event.target.value);
              setPathError("");
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !isComposingEvent(event)) {
                event.preventDefault();
                addPath();
              }
            }}
          />
          <button type="button" className="btn btn-ghost btn-small perm-path-add-btn" onClick={addPath}>
            <IconPlus size={13} /> Add path
          </button>
        </div>
        {pathError && (
          <div className="perm-error" role="alert">
            {pathError}
          </div>
        )}
      </div>
    </section>
  );
}

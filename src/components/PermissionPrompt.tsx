import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowRight,
  IconShieldLock,
  IconTerminal2,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { HarnessSelect } from "./HarnessSelect";
import type { PermissionRequest, PermissionResponse, PermissionRuleRef } from "../types";
import {
  analyzeBashPattern,
  describeRuleRef,
  extractCommand,
  isBashLikeRequest,
  redactPreviewText,
  requestInputPreview,
  suggestBashPattern,
} from "./permissions/model";

function shortId(value: string): string {
  if (!value) return "";
  if (value.length <= 18) return value;
  return `${value.slice(0, 14)}…${value.slice(-4)}`;
}

function hasRequesterInfo(requester: Record<string, unknown> | undefined): boolean {
  if (!requester) return false;
  return Boolean(
    requester.profileId ||
      requester.profileName ||
      requester.agentName ||
      requester.agentId ||
      requester.role ||
      requester.groupId ||
      requester.sessionId ||
      requester.cwd,
  );
}

function ruleSummary(rule: PermissionRuleRef | undefined): string {
  if (!rule) return "";
  return `${describeRuleRef(rule)}`;
}

export function PermissionPrompt() {
  const { t } = useI18n();
  const requests = useApp((s) => s.permissionRequests);
  const respondPermission = useApp((s) => s.respondPermission);
  const permissionsSnapshot = useApp((s) => s.permissionsSnapshot);
  const loadPermissions = useApp((s) => s.loadPermissions);
  const request = requests[0] || null;
  const requestId = request?.id || "";
  const titleId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  const denyRef = useRef<HTMLButtonElement>(null);
  const patternRef = useRef<HTMLInputElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  const [submitting, setSubmitting] = useState<string | null>(null);
  const [bashOpen, setBashOpen] = useState(false);
  const [pattern, setPattern] = useState("");
  const [presetId, setPresetId] = useState("");
  const [editorError, setEditorError] = useState("");

  const presets = permissionsSnapshot?.config?.bash?.presets || [];
  const activePresetIds = permissionsSnapshot?.config?.bash?.activePresetIds || [];
  const command = request ? extractCommand(request) : "";
  const suggested = useMemo(() => suggestBashPattern(command), [command]);
  const bashLike = request ? isBashLikeRequest(request) : false;
  const analysis = useMemo(() => analyzeBashPattern(pattern), [pattern]);
  const selectedPreset = presets.find((preset) => preset.id === presetId) || null;

  useEffect(() => {
    if (!permissionsSnapshot) void loadPermissions(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Hydrate pending requests included in permissions:get / permissions:changed
  // snapshots (renderer reload or replacement while a request is still open).
  useEffect(() => {
    const snapshot = permissionsSnapshot as (typeof permissionsSnapshot & {
      pending?: unknown;
      pendingRequests?: unknown;
    }) | null;
    const rawPending = Array.isArray(snapshot?.pendingRequests)
      ? snapshot.pendingRequests
      : Array.isArray(snapshot?.pending)
        ? snapshot.pending
        : [];
    if (rawPending.length === 0) return;
    const pending = rawPending.filter(
      (item): item is PermissionRequest => Boolean(item && typeof item === "object" && typeof (item as any).id === "string"),
    );
    if (pending.length === 0) return;
    useApp.setState((state) => {
      const existing = new Set(state.permissionRequests.map((item) => item.id));
      const additions = pending.filter((item) => !existing.has(item.id));
      if (additions.length === 0) return state;
      return { permissionRequests: [...state.permissionRequests, ...additions] };
    });
  }, [permissionsSnapshot]);

  useEffect(() => {
    if (requestId) {
      if (!wasOpenRef.current) {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body) prevFocusRef.current = active;
      }
      wasOpenRef.current = true;
      setSubmitting(null);
      setBashOpen(false);
      setEditorError("");
      const nextCommand = request ? extractCommand(request) : "";
      setPattern(suggestBashPattern(nextCommand));
      const defaultPreset =
        activePresetIds.find((id) => presets.some((preset) => preset.id === id)) || presets[0]?.id || "";
      setPresetId(defaultPreset);
      const timer = window.setTimeout(() => denyRef.current?.focus(), 0);
      return () => window.clearTimeout(timer);
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const opener = prevFocusRef.current;
      prevFocusRef.current = null;
      const timer = window.setTimeout(() => {
        if (opener?.isConnected && document.contains(opener) && !document.querySelector(".permission-card")) opener.focus();
      }, 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId]);

  useEffect(() => {
    if (!requestId) return;
    if (presetId && presets.some((preset) => preset.id === presetId)) return;
    const defaultPreset =
      activePresetIds.find((id) => presets.some((preset) => preset.id === id)) || presets[0]?.id || "";
    if (defaultPreset) setPresetId(defaultPreset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, permissionsSnapshot]);

  useEffect(() => {
    if (!bashOpen) return undefined;
    const timer = window.setTimeout(() => {
      patternRef.current?.focus();
      patternRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [bashOpen]);

  const submit = async (action: PermissionResponse["action"], extra: Partial<PermissionResponse> = {}) => {
    if (!request || submitting) return;
    setSubmitting(action);
    setEditorError("");
    try {
      const payload: PermissionResponse = { id: request.id, action, ...extra };
      const accepted = await respondPermission(payload);
      if (!accepted && action === "always-allow-command") {
        setEditorError("Could not save the command rule. Check the pattern or try again.");
      }
    } finally {
      setSubmitting(null);
    }
  };

  useEffect(() => {
    if (!request) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        const active = document.activeElement as HTMLElement | null;
        if (active?.closest?.('[data-harness-select="true"][aria-expanded="true"]')) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (!submitting) void submit("deny");
        return;
      }
      if (event.key !== "Tab") return;
      event.stopImmediatePropagation();
      const card = cardRef.current;
      if (!card) return;
      const nodes = Array.from(
        card.querySelectorAll<HTMLElement>(
          'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.getClientRects().length > 0);
      if (nodes.length === 0) {
        event.preventDefault();
        card.focus();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (!card.contains(active) || active === first || active === card) {
          event.preventDefault();
          last.focus();
        }
      } else if (!card.contains(active) || active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, submitting, bashOpen, pattern, presetId]);

  if (!request) return null;

  const requester = request.requester || {};
  const hasRequester = hasRequesterInfo(requester as Record<string, unknown>);
  const busy = Boolean(submitting);
  const queueCount = requests.length;

  return (
    <div className="modal-overlay modal-overlay-top permission-overlay" data-permission-overlay="true">
      <div
        ref={cardRef}
        className="modal-card permission-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-request-id={request.id}
        data-tool={request.toolName}
        data-queue-count={queueCount}
      >
        <div className="permission-head">
          <div className="permission-head-main">
            <div className="permission-title-row">
              <span className="permission-icon">
                <IconShieldLock size={18} />
              </span>
              <div className="modal-title" id={titleId}>
                {t("permission.title")}
              </div>
              <span className={`perm-risk-badge risk-${request.risk}`}>{request.risk} risk</span>
              {request.sandbox && (
                <span
                  className={`permission-sandbox-badge ${request.sandbox.available ? "is-available" : "is-unavailable"}`}
                  data-sandbox-backend={request.sandbox.backend}
                >
                  Sandbox:{" "}
                  {request.sandbox.backend === "bwrap"
                    ? "bwrap"
                    : request.sandbox.backend === "sandbox-exec"
                      ? "sandbox-exec"
                      : "unavailable"}
                </span>
              )}
            </div>
            <div className="permission-subline">
              <code className="permission-tool-name">{request.toolName}</code>
              {queueCount > 1 && (
                <span className="permission-queue" data-queue-count={queueCount}>
                  1 of {queueCount} · {queueCount - 1} waiting
                </span>
              )}
            </div>
          </div>
          <div className="permission-head-actions">
            {queueCount > 1 && (
              <span className="permission-queue-badge" title="Waiting permission requests">
                {queueCount}
              </span>
            )}
            <button
              type="button"
              className="icon-btn permission-close"
              aria-label="Deny request and close"
              title="Deny (Esc)"
              disabled={busy}
              onClick={() => void submit("deny")}
            >
              <IconX size={17} />
            </button>
          </div>
        </div>

        <div className="permission-body">
          <div className="permission-reason-row">
            <div className="permission-reason">
              {redactPreviewText(request.reason || "This tool requires your approval before it can run.")}
            </div>
            {request.matchedRule && (
              <div className="permission-matched-rule" data-rule-kind={request.matchedRule.kind}>
                <span className="permission-label">Matched rule</span>
                <code>{ruleSummary(request.matchedRule)}</code>
              </div>
            )}
          </div>

          <div className="permission-requester">
            <div className="permission-label">Requested by</div>
            <div className="permission-requester-grid">
              {(requester.profileId || requester.profileName) && (
                <div className="permission-meta-item">
                  <span>Profile</span>
                  <strong title={requester.profileId || requester.profileName}>
                    {requester.profileName && requester.profileId && requester.profileName !== requester.profileId
                      ? `${requester.profileName} (${requester.profileId})`
                      : requester.profileName || requester.profileId}
                  </strong>
                </div>
              )}
              {(requester.agentName || requester.agentId) && (
                <div className="permission-meta-item">
                  <span>Agent</span>
                  <strong>{requester.agentName || requester.agentId}</strong>
                </div>
              )}
              {requester.role && (
                <div className="permission-meta-item">
                  <span>Role</span>
                  <strong className={`permission-role role-${requester.role}`}>{requester.role}</strong>
                </div>
              )}
              {requester.groupId && (
                <div className="permission-meta-item">
                  <span>Group</span>
                  <code title={requester.groupId}>{shortId(requester.groupId)}</code>
                </div>
              )}
              {requester.sessionId && (
                <div className="permission-meta-item">
                  <span>Session</span>
                  <code title={requester.sessionId}>{shortId(requester.sessionId)}</code>
                </div>
              )}
              {requester.cwd && (
                <div className="permission-meta-item permission-meta-wide">
                  <span>Working directory</span>
                  <code title={requester.cwd}>{requester.cwd}</code>
                </div>
              )}
              {!hasRequester && (
                <div className="permission-meta-item permission-meta-wide">
                  <span>Main session</span>
                </div>
              )}
            </div>
          </div>

          <div className="permission-preview-wrap">
            <div className="permission-label-row">
              <span className="permission-label">{bashLike ? "Command preview" : "Input preview"}</span>
              <span className="permission-redact-note">Redacted & truncated</span>
            </div>
            <pre className="permission-preview" data-preview="true">
              {requestInputPreview(request)}
            </pre>
          </div>

          {bashOpen && bashLike && (
            <div className="permission-bash-editor" data-bash-editor="true">
              <div className="permission-bash-head">
                <IconTerminal2 size={15} />
                <span>Always allow command</span>
              </div>
              <label className="permission-field">
                <span>Command pattern (prefix)</span>
                <input
                  ref={patternRef}
                  className="text-input permission-pattern-input"
                  value={pattern}
                  onChange={(event) => {
                    setPattern(event.target.value);
                    setEditorError("");
                  }}
                  spellCheck={false}
                  aria-label="Command pattern"
                  placeholder='e.g. "git status"'
                />
              </label>
              <div className="permission-bash-hint">
                Matches commands starting with this prefix.
                {suggested && suggested !== pattern.trim() && (
                  <button
                    type="button"
                    className="permission-suggest-btn"
                    onClick={() => {
                      setPattern(suggested);
                      setEditorError("");
                    }}
                  >
                    Use suggestion: <code>{suggested}</code>
                  </button>
                )}
              </div>
              {analysis.error && (
                <div className="perm-error permission-pattern-error" role="alert">
                  {analysis.error}
                </div>
              )}
              {!analysis.error && analysis.warning && (
                <div className="permission-pattern-warning">
                  <IconAlertTriangle size={13} /> {analysis.warning}
                </div>
              )}
              {presets.length > 0 ? (
                <label className="permission-field">
                  <span>Add rule to preset</span>
                  <HarnessSelect
                    className="text-input permission-preset-select"
                    value={presetId}
                    ariaLabel="Preset"
                    onChange={setPresetId}
                    options={presets.map((preset) => ({
                      value: preset.id,
                      label: `${preset.name}${preset.builtin ? " (builtin)" : ""}${
                        activePresetIds.includes(preset.id) ? " · active" : ""
                      }`,
                    }))}
                  />
                </label>
              ) : (
                <div className="permission-bash-hint">No bash presets loaded; the rule will be sent without a preset.</div>
              )}
              <div className="permission-rule-preview" data-rule-preview="true">
                <span className="permission-label">Rule preview</span>
                <div className="permission-rule-preview-row">
                  <code>{redactPreviewText(pattern.trim() || "…", 240)}</code>
                  <IconArrowRight size={13} />
                  <span className="perm-decision-badge decision-allow">allow</span>
                  {selectedPreset && <span className="permission-rule-preset">in preset “{selectedPreset.name}”</span>}
                </div>
              </div>
              {editorError && (
                <div className="perm-error" role="alert">
                  {editorError}
                </div>
              )}
              <div className="permission-bash-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-small permission-bash-cancel"
                  disabled={busy}
                  onClick={() => setBashOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-small permission-save-command"
                  disabled={Boolean(analysis.error) || !pattern.trim() || busy}
                  onClick={() =>
                    void submit("always-allow-command", {
                      pattern: pattern.trim(),
                      toolName: request.toolName,
                      ...(presetId ? { presetId } : {}),
                    })
                  }
                >
                  {submitting === "always-allow-command" ? "Saving…" : "Save & allow"}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="permission-actions">
          <button
            ref={denyRef}
            type="button"
            className="btn btn-ghost permission-deny"
            disabled={busy}
            onClick={() => void submit("deny")}
          >
            {submitting === "deny" ? "Denying…" : t("permission.deny")}
          </button>
          <button
            type="button"
            className="btn btn-primary permission-allow-once"
            disabled={busy}
            onClick={() => void submit("allow-once")}
          >
            {submitting === "allow-once" ? "Allowing…" : t("permission.allowOnce")}
          </button>
          <button
            type="button"
            className="btn btn-ghost permission-allow-session"
            disabled={busy}
            onClick={() => void submit("allow-session")}
          >
            {submitting === "allow-session" ? "Allowing…" : t("permission.allowSession")}
          </button>
          {bashLike ? (
            <button
              type="button"
              className="btn btn-ghost permission-always-command"
              disabled={busy}
              aria-expanded={bashOpen}
              onClick={() => setBashOpen((value) => !value)}
            >
              <IconTerminal2 size={14} /> Always allow command…
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost permission-always-tool"
              disabled={busy}
              onClick={() => void submit("always-allow-tool", { toolName: request.toolName })}
            >
              {submitting === "always-allow-tool" ? "Allowing…" : "Always allow tool"}
            </button>
          )}
        </div>
        <div className="permission-footnote">
          Esc denies. Tab cycles actions. Tool calls stay blocked until you choose.
        </div>
      </div>
    </div>
  );
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconCircleX,
  IconCopy,
  IconDeviceMobile,
  IconFolder,
  IconFolderOpen,
  IconHistory,
  IconKey,
  IconLock,
  IconMessage,
  IconPlugConnected,
  IconPlus,
  IconRadio,
  IconRefresh,
  IconRobot,
  IconShieldLock,
  IconTrash,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { isComposingEvent } from "../lib/keyboard";
import { HarnessSelect } from "./HarnessSelect";
import { useDialogFocus } from "./dialog-focus";
import {
  REMOTE_PLATFORM_IDS,
  REMOTE_PLATFORM_LABELS,
  type RemoteAdapterConfig,
  type RemoteAdapterRuntimeState,
  type RemoteAdapterStatus,
  type RemoteAuditEntry,
  type RemoteDevicePublic,
  type RemotePlatform,
  type RemoteWecomMode,
} from "../lib/remote-spec";
import type { SettingsSectionDef } from "../lib/settings-registry";
import { formatDateTimeFull } from "../lib/format";

export interface RemoteAccessSettingsProps {
  active: boolean;
  sections: {
    accounts: SettingsSectionDef;
    pairing: SettingsSectionDef;
    audit: SettingsSectionDef;
  };
}

interface AdapterDraft {
  allowedUserIds: string;
  allowedChatIds: string;
  homeserverUrl: string;
  userId: string;
  roomAllowlist: string;
  baseUrl: string;
  teamId: string;
  channelAllowlist: string;
  wecomMode: RemoteWecomMode;
  corpId: string;
  agentId: string;
  appId: string;
}

type ConfirmState = { kind: "approvals" } | { kind: "revoke"; device: RemoteDevicePublic } | null;

const PLATFORM_ICONS: Record<RemotePlatform, React.ReactNode> = {
  telegram: <IconMessage size={16} aria-hidden="true" />,
  matrix: <IconLock size={16} aria-hidden="true" />,
  mattermost: <IconPlugConnected size={16} aria-hidden="true" />,
  wecom: <IconRobot size={16} aria-hidden="true" />,
};

const PLATFORM_DESC_KEYS: Record<RemotePlatform, string> = {
  telegram: "remote.platformDescTelegram",
  matrix: "remote.platformDescMatrix",
  mattermost: "remote.platformDescMattermost",
  wecom: "remote.platformDescWecom",
};

const PLATFORM_SECRET_KEYS: Record<RemotePlatform, Array<{ key: string; labelKey: string; modes?: RemoteWecomMode[] }>> = {
  telegram: [{ key: "bot-token", labelKey: "remote.botToken" }],
  matrix: [{ key: "access-token", labelKey: "remote.accessToken" }],
  mattermost: [{ key: "access-token", labelKey: "remote.accessToken" }],
  wecom: [
    { key: "corp-secret", labelKey: "remote.corpSecret", modes: ["wecom"] },
    { key: "app-secret", labelKey: "remote.appSecret", modes: ["official-account"] },
    { key: "callback-token", labelKey: "remote.callbackToken" },
    { key: "encoding-aes-key", labelKey: "remote.encodingAesKey" },
  ],
};

const AUDIT_ACTIONS = [
  "config.update",
  "adapter.config.update",
  "adapter.secret.set",
  "adapter.secret.clear",
  "adapter.start",
  "adapter.stop",
  "adapter.test",
  "adapter.register",
  "pairing.create",
  "pairing.redeem",
  "device.revoke",
  "command.received",
  "command.rejected",
  "command.invalid",
  "auth.rejected",
  "inbound.rejected",
  "rate.limited",
  "manager.start",
  "manager.stop",
];

const SAFE_META_KEYS = [
  "sessionId",
  "session",
  "workspace",
  "textChars",
  "messageChars",
  "fields",
  "enabled",
  "remoteApprovals",
  "workspaceRoots",
  "adapters",
  "key",
  "ttlMs",
  "cleared",
  "allowlist",
  "workspaceTargeted",
];

function optionString(options: Record<string, unknown>, key: string): string {
  const value = options[key];
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

function optionList(options: Record<string, unknown>, key: string): string {
  const value = options[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").join(", ") : "";
}

function draftFromAdapter(adapter: RemoteAdapterStatus): AdapterDraft {
  const config: RemoteAdapterConfig = adapter.config || { enabled: false, allowedUserIds: [], allowedChatIds: [] };
  const options = config.options || {};
  const mode = options.mode === "official-account" ? "official-account" : "wecom";
  return {
    allowedUserIds: (config.allowedUserIds || []).join(", "),
    allowedChatIds: (config.allowedChatIds || []).join(", "),
    homeserverUrl: optionString(options, "homeserverUrl"),
    userId: optionString(options, "userId"),
    roomAllowlist: optionList(options, "roomAllowlist"),
    baseUrl: optionString(options, "baseUrl"),
    teamId: optionString(options, "teamId"),
    channelAllowlist: optionList(options, "channelAllowlist"),
    wecomMode: mode,
    corpId: optionString(options, "corpId"),
    agentId: optionString(options, "agentId"),
    appId: optionString(options, "appId"),
  };
}

function splitList(value: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of String(value || "").split(/[,\n]/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function maskId(value: string): string {
  const text = String(value || "");
  if (!text) return "—";
  if (text.length <= 6) return text;
  return `${text.slice(0, 3)}…${text.slice(-3)}`;
}

function formatTimestamp(value: string | number | undefined, language: string, withYear: boolean): string {
  if (value === undefined || value === null || value === "") return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const options: Intl.DateTimeFormatOptions = withYear
    ? { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }
    : { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };
  try {
    return date.toLocaleString(language || undefined, options);
  } catch {
    return formatDateTimeFull(date.getTime());
  }
}

function statusKey(state: RemoteAdapterRuntimeState): string {
  switch (state) {
    case "connected":
      return "remote.stateConnected";
    case "running":
      return "remote.stateRunning";
    case "starting":
      return "remote.stateStarting";
    case "error":
      return "remote.stateError";
    case "missing_dependency":
      return "remote.stateMissingDependency";
    case "unconfigured":
      return "remote.stateUnconfigured";
    case "unregistered":
      return "remote.stateUnregistered";
    case "stopped":
    default:
      return "remote.stateStopped";
  }
}

function statusTone(state: RemoteAdapterRuntimeState): string {
  if (state === "connected" || state === "running") return "is-ok";
  if (state === "error") return "is-error";
  if (state === "missing_dependency") return "is-warning";
  if (state === "starting") return "is-info";
  if (state === "unconfigured" || state === "unregistered") return "is-muted";
  return "is-muted";
}

function summarizeMeta(meta: Record<string, unknown> | undefined): Array<{ key: string; value: string }> {
  if (!meta || typeof meta !== "object") return [];
  const out: Array<{ key: string; value: string }> = [];
  for (const key of SAFE_META_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(meta, key)) continue;
    const raw = meta[key];
    let text = "";
    if (typeof raw === "string") text = raw;
    else if (typeof raw === "number" || typeof raw === "boolean") text = String(raw);
    else if (Array.isArray(raw)) {
      text = raw
        .filter((item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean")
        .map(String)
        .join(", ");
    } else continue;
    if (!text) continue;
    if (text.length > 96) text = `${text.slice(0, 95)}…`;
    out.push({ key, value: text });
    if (out.length >= 6) break;
  }
  return out;
}

function SectionHead({ title, description }: { title: string; description?: string }) {
  return (
    <div className="settings-section-head">
      <div className="settings-section-title">{title}</div>
      {description ? <div className="settings-section-subtitle">{description}</div> : null}
    </div>
  );
}

export function RemoteAccessSettings({ active, sections }: RemoteAccessSettingsProps) {
  const { t, language } = useI18n();
  const remoteStatus = useApp((s) => s.remoteStatus);
  const remoteConfig = useApp((s) => s.remoteConfig);
  const remoteVault = useApp((s) => s.remoteVault);
  const remoteAudit = useApp((s) => s.remoteAudit);
  const remoteAdapters = useApp((s) => s.remoteAdapters);
  const remoteError = useApp((s) => s.remoteError);
  const refreshRemote = useApp((s) => s.refreshRemote);
  const loadRemoteAudit = useApp((s) => s.loadRemoteAudit);
  const loadMoreRemoteAudit = useApp((s) => s.loadMoreRemoteAudit);
  const updateRemoteConfig = useApp((s) => s.updateRemoteConfig);
  const createRemotePairingCode = useApp((s) => s.createRemotePairingCode);
  const revokeRemoteDevice = useApp((s) => s.revokeRemoteDevice);
  const updateRemoteAdapterConfig = useApp((s) => s.updateRemoteAdapterConfig);
  const setRemoteAdapterSecret = useApp((s) => s.setRemoteAdapterSecret);
  const clearRemoteAdapterSecret = useApp((s) => s.clearRemoteAdapterSecret);
  const startRemoteAdapter = useApp((s) => s.startRemoteAdapter);
  const stopRemoteAdapter = useApp((s) => s.stopRemoteAdapter);
  const testRemoteAdapter = useApp((s) => s.testRemoteAdapter);
  const pushToast = useApp((s) => s.pushToast);

  const hasApi = typeof window !== "undefined" && Boolean(window.piDesktop?.remote);
  const enabled = Boolean(remoteStatus?.enabled ?? remoteConfig?.enabled);
  const approvals = Boolean(remoteStatus?.remoteApprovals ?? remoteConfig?.remoteApprovals);
  const roots = useMemo(
    () => (remoteStatus?.workspaceRoots || remoteConfig?.workspaceRoots || []).slice(),
    [remoteStatus?.workspaceRoots, remoteConfig?.workspaceRoots],
  );
  const vaultAvailable = Boolean((remoteVault || remoteStatus?.vault)?.available);
  const adapters = useMemo<RemoteAdapterStatus[]>(() => {
    const list = remoteStatus?.adapters && remoteStatus.adapters.length > 0 ? remoteStatus.adapters : remoteAdapters;
    return Array.isArray(list) ? list : [];
  }, [remoteStatus?.adapters, remoteAdapters]);
  const devices = useMemo<RemoteDevicePublic[]>(() => remoteStatus?.devices || [], [remoteStatus?.devices]);

  const [busy, setBusy] = useState<string | null>(null);
  const [rootDraft, setRootDraft] = useState("");
  const [rootError, setRootError] = useState("");
  const [adapterErrors, setAdapterErrors] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, AdapterDraft>>({});
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});
  const [pairPlatform, setPairPlatform] = useState<RemotePlatform>("telegram");
  const [pairing, setPairing] = useState<{ code: string; platform: RemotePlatform; expiresAt: number; ttlMs: number } | null>(null);
  const [pairingError, setPairingError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [confirmState, setConfirmState] = useState<ConfirmState>(null);
  const [auditAction, setAuditAction] = useState("");
  const [auditStatus, setAuditStatus] = useState<"all" | "ok" | "failed">("all");
  const [auditError, setAuditError] = useState("");
  const syncedSigs = useRef<Record<string, string>>({});
  const confirmDialogRef = useRef<HTMLDivElement | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);

  useDialogFocus({
    active: Boolean(confirmState),
    containerRef: confirmDialogRef,
    onEscape: () => setConfirmState(null),
    initialFocusRef: confirmCancelRef,
  });

  const platformLabel = useCallback((platform: RemotePlatform) => REMOTE_PLATFORM_LABELS[platform] || platform, []);

  const failureText = useCallback(
    (fallbackKey: string) => useApp.getState().remoteError || t(fallbackKey),
    [t],
  );

  const syncDrafts = useCallback((list: RemoteAdapterStatus[], force = false) => {
    setDrafts((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const adapter of list) {
        const sig = JSON.stringify(adapter.config || {});
        if (!force && syncedSigs.current[adapter.id] === sig) continue;
        syncedSigs.current[adapter.id] = sig;
        next[adapter.id] = draftFromAdapter(adapter);
        changed = true;
      }
      return changed ? next : previous;
    });
  }, []);

  useEffect(() => {
    syncDrafts(adapters);
  }, [adapters, syncDrafts]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    void (async () => {
      await refreshRemote(true);
      if (!alive) return;
      await loadRemoteAudit({ action: auditAction || undefined, limit: 100 });
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    if (!pairing) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [pairing]);

  const refreshAudit = useCallback(async () => {
    setAuditError("");
    const result = await loadRemoteAudit({ action: auditAction || undefined, limit: 100 });
    if (!result) setAuditError(failureText("remote.actionFailed"));
  }, [auditAction, failureText, loadRemoteAudit]);

  const runBusy = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy((current) => (current === key ? null : current));
    }
  };

  const toggleEnabled = async () => {
    if (busy || !hasApi) return;
    await runBusy("enable", async () => {
      const ok = await updateRemoteConfig({ enabled: !enabled });
      if (ok) await refreshAudit();
    });
  };

  const requestApprovalsToggle = () => {
    if (busy || !hasApi) return;
    if (approvals) {
      void runBusy("approvals", async () => {
        const ok = await updateRemoteConfig({ remoteApprovals: false });
        if (ok) await refreshAudit();
      });
      return;
    }
    setConfirmState({ kind: "approvals" });
  };

  const acceptConfirm = async () => {
    const state = confirmState;
    if (!state) return;
    setConfirmState(null);
    if (state.kind === "approvals") {
      await runBusy("approvals", async () => {
        const ok = await updateRemoteConfig({ remoteApprovals: true });
        if (ok) await refreshAudit();
      });
      return;
    }
    const device = state.device;
    await runBusy(`revoke:${device.id}`, async () => {
      const ok = await revokeRemoteDevice(device.id);
      if (ok) await refreshAudit();
    });
  };

  const addRoot = async (value?: string) => {
    if (busy || !hasApi) return;
    const candidate = String(value !== undefined ? value : rootDraft).trim();
    setRootError("");
    if (!candidate) {
      setRootError(t("remote.rootInvalid"));
      return;
    }
    if (!candidate.startsWith("/") || candidate.split("/").some((segment) => segment === ".." || segment === ".")) {
      setRootError(t("remote.rootInvalid"));
      return;
    }
    if (roots.includes(candidate)) {
      setRootError(t("remote.rootExists"));
      return;
    }
    if (roots.length >= 16) {
      setRootError(t("remote.rootInvalid"));
      return;
    }
    await runBusy("root", async () => {
      const ok = await updateRemoteConfig({ workspaceRoots: [...roots, candidate] });
      if (!ok) {
        setRootError(failureText("remote.rootInvalid"));
        return;
      }
      setRootDraft("");
      await refreshAudit();
    });
  };

  const browseRoot = async () => {
    if (busy || !hasApi) return;
    try {
      const picked = await window.piDesktop?.dialog?.chooseDirectory?.();
      if (picked) await addRoot(picked);
    } catch {
      setRootError(t("remote.rootInvalid"));
    }
  };

  const removeRoot = async (root: string) => {
    if (busy || !hasApi) return;
    setRootError("");
    await runBusy("root", async () => {
      const ok = await updateRemoteConfig({ workspaceRoots: roots.filter((item) => item !== root) });
      if (ok) await refreshAudit();
    });
  };

  const draftFor = (adapter: RemoteAdapterStatus): AdapterDraft => drafts[adapter.id] || draftFromAdapter(adapter);

  const patchDraft = (platform: RemotePlatform, patch: Partial<AdapterDraft>) => {
    setDrafts((previous) => {
      const adapter = adapters.find((item) => item.id === platform);
      const base = previous[platform] || (adapter ? draftFromAdapter(adapter) : null);
      if (!base) return previous;
      return { ...previous, [platform]: { ...base, ...patch } };
    });
  };

  const setAdapterError = (platform: RemotePlatform, message: string) => {
    setAdapterErrors((previous) => ({ ...previous, [platform]: message }));
  };

  const saveAdapterConfig = async (adapter: RemoteAdapterStatus) => {
    if (busy || !hasApi) return;
    const platform = adapter.id;
    const draft = draftFor(adapter);
    setAdapterError(platform, "");
    let payload: Record<string, unknown> = { allowedUserIds: splitList(draft.allowedUserIds) };
    if (platform === "telegram") {
      payload = {
        allowedUserIds: splitList(draft.allowedUserIds),
        allowedChatIds: splitList(draft.allowedChatIds),
      };
    } else if (platform === "matrix") {
      payload = {
        homeserverUrl: draft.homeserverUrl.trim(),
        userId: draft.userId.trim(),
        roomAllowlist: splitList(draft.roomAllowlist),
      };
    } else if (platform === "mattermost") {
      payload = {
        baseUrl: draft.baseUrl.trim(),
        teamId: draft.teamId.trim(),
        channelAllowlist: splitList(draft.channelAllowlist),
      };
    } else if (platform === "wecom") {
      payload = {
        mode: draft.wecomMode,
        allowedUserIds: splitList(draft.allowedUserIds),
      };
      if (draft.wecomMode === "official-account") {
        payload.appId = draft.appId.trim();
      } else {
        payload.corpId = draft.corpId.trim();
        payload.agentId = draft.agentId.trim();
      }
    }
    await runBusy(`adapter:${platform}:config`, async () => {
      const ok = await updateRemoteAdapterConfig(platform, payload);
      if (!ok) {
        setAdapterError(platform, failureText("remote.actionFailed"));
        return;
      }
      await refreshAudit();
    });
  };

  const saveAdapterSecret = async (platform: RemotePlatform, key: string) => {
    if (busy || !hasApi || !vaultAvailable) return;
    const value = secretDrafts[`${platform}:${key}`] || "";
    if (!value) {
      setAdapterError(platform, t("remote.secretEnter"));
      return;
    }
    setAdapterError(platform, "");
    await runBusy(`secret:${platform}:${key}`, async () => {
      const ok = await setRemoteAdapterSecret(platform, key, value);
      if (!ok) {
        setAdapterError(platform, failureText("remote.actionFailed"));
        return;
      }
      setSecretDrafts((previous) => ({ ...previous, [`${platform}:${key}`]: "" }));
      await refreshAudit();
    });
  };

  const clearAdapterSecret = async (platform: RemotePlatform, key: string) => {
    if (busy || !hasApi || !vaultAvailable) return;
    setAdapterError(platform, "");
    await runBusy(`secret:${platform}:${key}`, async () => {
      const ok = await clearRemoteAdapterSecret(platform, key);
      if (!ok) {
        setAdapterError(platform, failureText("remote.actionFailed"));
        return;
      }
      setSecretDrafts((previous) => ({ ...previous, [`${platform}:${key}`]: "" }));
      await refreshAudit();
    });
  };

  const toggleAdapterEnabled = async (adapter: RemoteAdapterStatus) => {
    if (busy || !hasApi) return;
    const platform = adapter.id;
    setAdapterError(platform, "");
    await runBusy(`adapter:${platform}:enabled`, async () => {
      const ok = await updateRemoteAdapterConfig(platform, { enabled: !adapter.enabled });
      if (!ok) setAdapterError(platform, failureText("remote.actionFailed"));
    });
  };

  const startAdapter = async (adapter: RemoteAdapterStatus) => {
    if (busy || !hasApi) return;
    const platform = adapter.id;
    setAdapterError(platform, "");
    await runBusy(`adapter:${platform}:start`, async () => {
      const ok = await startRemoteAdapter(platform);
      if (!ok) setAdapterError(platform, failureText("remote.actionFailed"));
      await refreshAudit();
    });
  };

  const stopAdapter = async (adapter: RemoteAdapterStatus) => {
    if (busy || !hasApi) return;
    const platform = adapter.id;
    setAdapterError(platform, "");
    await runBusy(`adapter:${platform}:stop`, async () => {
      const ok = await stopRemoteAdapter(platform);
      if (!ok) setAdapterError(platform, failureText("remote.actionFailed"));
      await refreshAudit();
    });
  };

  const testAdapter = async (adapter: RemoteAdapterStatus) => {
    if (busy || !hasApi) return;
    const platform = adapter.id;
    setAdapterError(platform, "");
    await runBusy(`adapter:${platform}:test`, async () => {
      const ok = await testRemoteAdapter(platform);
      if (!ok) setAdapterError(platform, failureText("remote.actionFailed"));
      await refreshAudit();
    });
  };

  const refreshAll = async () => {
    if (busy || !hasApi) return;
    await runBusy("refresh", async () => {
      await refreshRemote(true);
      await refreshAudit();
    });
  };

  const selectedPairAdapter = adapters.find((adapter) => adapter.id === pairPlatform);
  const pairingPrereq = !vaultAvailable
    ? t("remote.pairingVaultRequired")
    : !enabled || !selectedPairAdapter?.enabled
      ? t("remote.pairingPrereq", { platform: platformLabel(pairPlatform) })
      : "";
  const canCreatePairing = hasApi && vaultAvailable && enabled && Boolean(selectedPairAdapter?.enabled) && !busy;

  const createPairing = async () => {
    if (!canCreatePairing) return;
    setPairingError("");
    await runBusy("pairing", async () => {
      const result = await createRemotePairingCode(pairPlatform);
      if (!result?.ok || !result.code) {
        setPairingError(result?.error || failureText("remote.pairingFailed"));
        return;
      }
      const expiresAt = typeof result.expiresAt === "number" ? result.expiresAt : Date.now() + (result.ttlMs || 600000);
      setPairing({
        code: result.code,
        platform: result.platform || pairPlatform,
        expiresAt,
        ttlMs: result.ttlMs || 600000,
      });
      setNow(Date.now());
      await refreshAudit();
    });
  };

  const copyPairingCode = async () => {
    if (!pairing) return;
    try {
      await navigator.clipboard.writeText(pairing.code);
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = pairing.code;
        area.setAttribute("readonly", "true");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      } catch {
        // Clipboard is best-effort in headless environments.
      }
    }
    pushToast(t("remote.copied"), "info");
  };

  const changeAuditAction = async (value: string) => {
    setAuditAction(value);
    setAuditError("");
    const result = await loadRemoteAudit({ action: value || undefined, limit: 100 });
    if (!result) setAuditError(failureText("remote.actionFailed"));
  };

  const loadMoreAudit = async () => {
    if (busy) return;
    setAuditError("");
    await runBusy("audit-more", async () => {
      const result = await loadMoreRemoteAudit({ action: auditAction || undefined, limit: 100 });
      if (!result) setAuditError(failureText("remote.actionFailed"));
    });
  };

  const connectedCount = adapters.filter((adapter) => adapter.state === "connected" || adapter.state === "running").length;
  const auditEntries = remoteAudit?.entries || [];
  const filteredAudit = useMemo(() => {
    if (auditStatus === "all") return auditEntries;
    return auditEntries.filter((entry) => (auditStatus === "ok" ? entry.ok : !entry.ok));
  }, [auditEntries, auditStatus]);
  const auditActionOptions = useMemo(() => {
    const known = new Set<string>(AUDIT_ACTIONS);
    for (const entry of auditEntries) known.add(entry.action);
    return [
      { value: "", label: t("remote.auditAllActions") },
      ...Array.from(known)
        .sort()
        .map((action) => ({ value: action, label: action })),
    ];
  }, [auditEntries, t]);
  const auditStatusOptions = useMemo(
    () => [
      { value: "all", label: t("remote.auditAllStatus") },
      { value: "ok", label: t("remote.auditOk") },
      { value: "failed", label: t("remote.auditFailed") },
    ],
    [t],
  );
  const pairingRemainingMs = pairing ? Math.max(0, pairing.expiresAt - now) : 0;
  const pairingSeconds = Math.ceil(pairingRemainingMs / 1000);
  const pairingExpired = Boolean(pairing) && pairingRemainingMs <= 0;
  const pairingCountdown = `${Math.floor(pairingSeconds / 60)}:${String(pairingSeconds % 60).padStart(2, "0")}`;

  const confirmDialog =
    confirmState && typeof document !== "undefined"
      ? createPortal(
          <div
            className="remote-confirm-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setConfirmState(null);
            }}
          >
            <div
              ref={confirmDialogRef}
              className="remote-confirm-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="remote-confirm-title"
              aria-describedby="remote-confirm-desc"
              data-confirm-kind={confirmState.kind}
              tabIndex={-1}
            >
              <div className="remote-confirm-icon" aria-hidden="true">
                <IconAlertTriangle size={18} />
              </div>
              <div className="remote-confirm-copy">
                <h3 id="remote-confirm-title" className="remote-confirm-title">
                  {confirmState.kind === "approvals"
                    ? t("remote.approvalsConfirmTitle")
                    : t("remote.confirmRevokeTitle")}
                </h3>
                <p id="remote-confirm-desc" className="remote-confirm-desc">
                  {confirmState.kind === "approvals"
                    ? t("remote.approvalsConfirmDesc")
                    : t("remote.confirmRevokeDesc", {
                        name: confirmState.device.displayName || confirmState.device.id,
                      })}
                </p>
              </div>
              <div className="remote-confirm-actions">
                <button
                  ref={confirmCancelRef}
                  type="button"
                  className="btn btn-ghost btn-small remote-confirm-cancel"
                  onClick={() => setConfirmState(null)}
                >
                  {t("remote.cancel")}
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-small remote-confirm-accept"
                  onClick={() => void acceptConfirm()}
                >
                  {confirmState.kind === "approvals" ? t("remote.confirmEnable") : t("remote.confirmRevoke")}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="remote-settings" data-remote-busy={busy || ""}>
      <div className="remote-hero" data-remote-enabled={enabled ? "true" : "false"}>
        <div className="remote-hero-head">
          <span className="remote-hero-icon" aria-hidden="true">
            <IconShieldLock size={19} />
          </span>
          <div className="remote-hero-copy">
            <h3 className="remote-hero-title">{t("remote.heroTitle")}</h3>
            <p className="remote-hero-desc">{t("remote.heroDesc")}</p>
          </div>
        </div>
        <div className="remote-hero-pills">
          <span
            className={`remote-status-pill ${enabled ? "is-ok" : "is-muted"}`}
            data-state={enabled ? "enabled" : "disabled"}
            data-remote-enabled-pill="true"
          >
            {enabled ? t("remote.stateEnabled") : t("remote.stateDisabled")}
          </span>
          <span
            className={`remote-stat remote-vault-pill ${vaultAvailable ? "is-ok" : "is-warning"}`}
            data-remote-vault={vaultAvailable ? "available" : "unavailable"}
          >
            <IconLock size={12} aria-hidden="true" />
            {vaultAvailable ? t("remote.vaultAvailable") : t("remote.vaultUnavailable")}
          </span>
          <span className="remote-stat">
            <IconRadio size={12} aria-hidden="true" />
            {t("remote.adaptersConnected", { connected: connectedCount, total: adapters.length })}
          </span>
          <span className="remote-stat">
            <IconFolder size={12} aria-hidden="true" />
            {t("remote.rootsCount", { count: roots.length })}
          </span>
          <span className="remote-stat">
            <IconHistory size={12} aria-hidden="true" />
            {t("remote.auditEntries", {
              entries: remoteStatus?.audit?.entries ?? remoteAudit?.entries?.length ?? 0,
              failures: remoteStatus?.audit?.failures ?? 0,
            })}
          </span>
        </div>

        {!vaultAvailable ? (
          <div className="remote-warning remote-vault-banner" role="alert" data-remote-vault-banner="true">
            <IconAlertTriangle size={15} aria-hidden="true" />
            <div>
              <strong>{t("remote.vaultUnavailableTitle")}</strong>
              <span>{t("remote.vaultUnavailableDesc")}</span>
            </div>
          </div>
        ) : null}

        {!hasApi ? (
          <div className="remote-warning" role="alert">
            <IconAlertTriangle size={15} aria-hidden="true" />
            <div>
              <span>{t("remote.unavailable")}</span>
            </div>
          </div>
        ) : null}

        {remoteError ? (
          <div className="remote-warning remote-error-banner" role="alert" data-remote-error-banner="true">
            <IconAlertTriangle size={15} aria-hidden="true" />
            <div>
              <strong>{t("remote.lastError")}</strong>
              <span>{remoteError}</span>
            </div>
          </div>
        ) : null}

        <div className="remote-hero-controls">
          <div className="remote-toggle-row">
            <div className="remote-toggle-copy">
              <div className="remote-toggle-label">{t("remote.enableTitle")}</div>
              <div className="remote-toggle-desc">{t("remote.enableDesc")}</div>
            </div>
            <button
              type="button"
              className={`toggle remote-toggle ${enabled ? "is-on" : ""}`}
              role="switch"
              aria-checked={enabled}
              aria-label={t("remote.enableTitle")}
              data-remote-master-toggle="true"
              disabled={!hasApi || busy === "enable"}
              onClick={() => void toggleEnabled()}
            >
              <span />
            </button>
          </div>
          <div className={`remote-toggle-row remote-approvals-row ${approvals ? "is-danger" : ""}`}>
            <div className="remote-toggle-copy">
              <div className="remote-toggle-label">{t("remote.approvalsTitle")}</div>
              <div className="remote-toggle-desc">{t("remote.approvalsDesc")}</div>
            </div>
            <button
              type="button"
              className={`toggle remote-toggle ${approvals ? "is-on is-danger" : ""}`}
              role="switch"
              aria-checked={approvals}
              aria-label={t("remote.approvalsTitle")}
              data-remote-approvals-toggle="true"
              disabled={!hasApi || busy === "approvals"}
              onClick={requestApprovalsToggle}
            >
              <span />
            </button>
          </div>
          <div
            className={`remote-warning remote-approvals-warning ${approvals ? "is-danger" : ""}`}
            role="note"
            data-remote-approvals-warning="true"
          >
            <IconAlertTriangle size={15} aria-hidden="true" />
            <span>{approvals ? t("remote.approvalsOnWarning") : t("remote.approvalsWarning")}</span>
          </div>
        </div>
      </div>

      <section className="settings-section remote-section" data-settings-section={sections.accounts.id} tabIndex={-1}>
        <SectionHead title={sections.accounts.title} description={sections.accounts.description} />

        <div className="remote-card remote-roots-card">
          <div className="remote-card-head">
            <div className="remote-card-heading">
              <span className="remote-card-icon" aria-hidden="true">
                <IconFolder size={15} />
              </span>
              <div>
                <div className="remote-card-title">{t("remote.rootsTitle")}</div>
                <div className="remote-card-desc">{t("remote.rootsDesc")}</div>
              </div>
            </div>
          </div>
          <div className="remote-roots-list">
            {roots.length === 0 ? (
              <div className="remote-empty remote-roots-empty">{t("remote.rootsEmpty")}</div>
            ) : (
              roots.map((root) => (
                <div className="remote-root-row" key={root} data-root={root}>
                  <span className="remote-root-icon" aria-hidden="true">
                    <IconFolder size={14} />
                  </span>
                  <code className="remote-root-path remote-mono" dir="ltr" title={root}>
                    {root}
                  </code>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small remote-root-remove"
                    aria-label={t("remote.removeRootAria", { path: root })}
                    disabled={!hasApi || busy === "root"}
                    onClick={() => void removeRoot(root)}
                  >
                    <IconTrash size={13} aria-hidden="true" />
                  </button>
                </div>
              ))
            )}
          </div>
          <div className="remote-root-form">
            <input
              type="text"
              className="remote-input remote-root-input"
              aria-label={t("remote.rootInputAria")}
              placeholder={t("remote.rootInputPlaceholder")}
              dir="ltr"
              value={rootDraft}
              spellCheck={false}
              autoComplete="off"
              disabled={!hasApi || busy === "root"}
              onChange={(event) => {
                setRootDraft(event.target.value);
                if (rootError) setRootError("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isComposingEvent(event)) {
                  event.preventDefault();
                  void addRoot();
                }
              }}
            />
            <div className="remote-actions">
              <button
                type="button"
                className="btn btn-primary btn-small remote-root-add"
                disabled={!hasApi || busy === "root"}
                onClick={() => void addRoot()}
              >
                <IconPlus size={13} aria-hidden="true" /> {t("remote.addRoot")}
              </button>
              {typeof window !== "undefined" && window.piDesktop?.dialog?.chooseDirectory ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-small remote-root-browse"
                  disabled={!hasApi || busy === "root"}
                  onClick={() => void browseRoot()}
                >
                  <IconFolderOpen size={13} aria-hidden="true" /> {t("remote.browse")}
                </button>
              ) : null}
            </div>
          </div>
          {rootError ? (
            <div className="remote-field-error" role="alert">
              {rootError}
            </div>
          ) : null}
        </div>

        <div className="remote-subhead">
          <div>
            <div className="remote-subhead-title">{t("remote.adaptersHeading")}</div>
            <div className="remote-card-desc">{t("remote.adaptersDesc")}</div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-small remote-refresh"
            disabled={!hasApi || busy === "refresh"}
            onClick={() => void refreshAll()}
          >
            <IconRefresh size={13} aria-hidden="true" /> {t("remote.refresh")}
          </button>
        </div>

        {adapters.length === 0 ? (
          <div className="remote-empty">{t("remote.unavailable")}</div>
        ) : (
          <div className="remote-adapters-grid">
            {REMOTE_PLATFORM_IDS.map((platform) => {
              const adapter = adapters.find((item) => item.id === platform);
              if (!adapter) return null;
              const draft = draftFor(adapter);
              const secrets = adapter.secrets || {};
              const adapterBusyPrefix = `adapter:${platform}:`;
              const anyAdapterBusy = Boolean(busy && (busy.startsWith(adapterBusyPrefix) || busy.startsWith(`secret:${platform}:`)));
              const isActiveState = adapter.state === "connected" || adapter.state === "running" || adapter.state === "starting";
              const adapterError = adapterErrors[platform] || "";
              const detailText =
                adapter.error || adapter.lastError || (adapter.state !== "stopped" ? adapter.detail || "" : "");
              const secretDefs = PLATFORM_SECRET_KEYS[platform].filter(
                (item) => !item.modes || item.modes.includes(draft.wecomMode),
              );
              return (
                <div
                  className={`remote-card remote-adapter-card ${adapter.enabled ? "is-enabled" : ""}`}
                  key={platform}
                  data-platform={platform}
                  data-state={adapter.state}
                >
                  <div className="remote-adapter-head">
                    <div className="remote-adapter-heading">
                      <span className="remote-adapter-icon" aria-hidden="true">
                        {PLATFORM_ICONS[platform]}
                      </span>
                      <div className="remote-adapter-title-wrap">
                        <div className="remote-adapter-title">{adapter.label || platformLabel(platform)}</div>
                        <div className="remote-adapter-sub">{t(PLATFORM_DESC_KEYS[platform])}</div>
                      </div>
                    </div>
                    <div className="remote-adapter-head-side">
                      <span
                        className={`remote-status-pill ${statusTone(adapter.state)}`}
                        data-adapter-state={adapter.state}
                        data-adapter-state-pill={platform}
                      >
                        {t(statusKey(adapter.state))}
                      </span>
                      <button
                        type="button"
                        className={`toggle remote-toggle ${adapter.enabled ? "is-on" : ""}`}
                        role="switch"
                        aria-checked={adapter.enabled}
                        aria-label={t("remote.enableAdapterAria", { platform: adapter.label || platformLabel(platform) })}
                        data-remote-adapter-toggle={platform}
                        disabled={!hasApi || anyAdapterBusy}
                        onClick={() => void toggleAdapterEnabled(adapter)}
                      >
                        <span />
                      </button>
                    </div>
                  </div>

                  {platform === "wecom" ? (
                    <div className="remote-note remote-wecom-note" data-wecom-official-note="true">
                      <IconShieldLock size={13} aria-hidden="true" />
                      <span>{t("remote.wecomOfficialNote")}</span>
                    </div>
                  ) : null}
                  {platform === "matrix" ? (
                    <div
                      className={`remote-note remote-matrix-note ${adapter.state === "missing_dependency" ? "is-warning" : ""}`}
                      data-matrix-e2ee-note="true"
                    >
                      <IconAlertTriangle size={13} aria-hidden="true" />
                      <span>{t("remote.matrixE2eeNote")}</span>
                    </div>
                  ) : null}

                  {detailText ? (
                    <div className="remote-adapter-detail" data-adapter-detail={platform}>
                      {detailText}
                    </div>
                  ) : null}

                  <div className="remote-adapter-body">
                    {platform === "telegram" ? (
                      <div className="remote-adapter-fields">
                        <label className="remote-field">
                          <span className="remote-field-label">{t("remote.allowedUsers")}</span>
                          <input
                            type="text"
                            className="remote-input"
                            dir="ltr"
                            placeholder={t("remote.allowlistPlaceholder")}
                            spellCheck={false}
                            autoComplete="off"
                            data-adapter-field="allowedUserIds"
                            value={draft.allowedUserIds}
                            onChange={(event) => patchDraft(platform, { allowedUserIds: event.target.value })}
                          />
                        </label>
                        <label className="remote-field">
                          <span className="remote-field-label">{t("remote.allowedChats")}</span>
                          <input
                            type="text"
                            className="remote-input"
                            dir="ltr"
                            placeholder={t("remote.allowlistPlaceholder")}
                            spellCheck={false}
                            autoComplete="off"
                            data-adapter-field="allowedChatIds"
                            value={draft.allowedChatIds}
                            onChange={(event) => patchDraft(platform, { allowedChatIds: event.target.value })}
                          />
                        </label>
                      </div>
                    ) : null}

                    {platform === "matrix" ? (
                      <div className="remote-adapter-fields">
                        <label className="remote-field">
                          <span className="remote-field-label">{t("remote.homeserverUrl")}</span>
                          <input
                            type="text"
                            className="remote-input"
                            dir="ltr"
                            placeholder={t("remote.urlPlaceholder")}
                            spellCheck={false}
                            autoComplete="off"
                            data-adapter-field="homeserverUrl"
                            value={draft.homeserverUrl}
                            onChange={(event) => patchDraft(platform, { homeserverUrl: event.target.value })}
                          />
                        </label>
                        <label className="remote-field">
                          <span className="remote-field-label">{t("remote.matrixUserId")}</span>
                          <input
                            type="text"
                            className="remote-input"
                            dir="ltr"
                            placeholder={t("remote.matrixUserPlaceholder")}
                            spellCheck={false}
                            autoComplete="off"
                            data-adapter-field="userId"
                            value={draft.userId}
                            onChange={(event) => patchDraft(platform, { userId: event.target.value })}
                          />
                        </label>
                        <label className="remote-field">
                          <span className="remote-field-label">{t("remote.roomAllowlist")}</span>
                          <input
                            type="text"
                            className="remote-input"
                            dir="ltr"
                            placeholder={t("remote.roomAllowlistPlaceholder")}
                            spellCheck={false}
                            autoComplete="off"
                            data-adapter-field="roomAllowlist"
                            value={draft.roomAllowlist}
                            onChange={(event) => patchDraft(platform, { roomAllowlist: event.target.value })}
                          />
                        </label>
                      </div>
                    ) : null}

                    {platform === "mattermost" ? (
                      <div className="remote-adapter-fields">
                        <label className="remote-field">
                          <span className="remote-field-label">{t("remote.baseUrl")}</span>
                          <input
                            type="text"
                            className="remote-input"
                            dir="ltr"
                            placeholder={t("remote.urlPlaceholder")}
                            spellCheck={false}
                            autoComplete="off"
                            data-adapter-field="baseUrl"
                            value={draft.baseUrl}
                            onChange={(event) => patchDraft(platform, { baseUrl: event.target.value })}
                          />
                        </label>
                        <label className="remote-field">
                          <span className="remote-field-label">{t("remote.teamId")}</span>
                          <input
                            type="text"
                            className="remote-input"
                            dir="ltr"
                            spellCheck={false}
                            autoComplete="off"
                            data-adapter-field="teamId"
                            value={draft.teamId}
                            onChange={(event) => patchDraft(platform, { teamId: event.target.value })}
                          />
                        </label>
                        <label className="remote-field">
                          <span className="remote-field-label">{t("remote.channelAllowlist")}</span>
                          <input
                            type="text"
                            className="remote-input"
                            dir="ltr"
                            placeholder={t("remote.channelAllowlistPlaceholder")}
                            spellCheck={false}
                            autoComplete="off"
                            data-adapter-field="channelAllowlist"
                            value={draft.channelAllowlist}
                            onChange={(event) => patchDraft(platform, { channelAllowlist: event.target.value })}
                          />
                        </label>
                      </div>
                    ) : null}

                    {platform === "wecom" ? (
                      <div className="remote-adapter-fields">
                        <div className="remote-field">
                          <span className="remote-field-label">{t("remote.wecomMode")}</span>
                          <HarnessSelect
                            value={draft.wecomMode}
                            options={[
                              { value: "wecom", label: t("remote.wecomModeWecom") },
                              { value: "official-account", label: t("remote.wecomModeOfficial") },
                            ]}
                            onChange={(value) => patchDraft(platform, { wecomMode: value as RemoteWecomMode })}
                            ariaLabel={t("remote.wecomMode")}
                            className="remote-select remote-wecom-mode-select"
                            data-remote-wecom-mode="true"
                          />
                        </div>
                        {draft.wecomMode === "official-account" ? (
                          <label className="remote-field">
                            <span className="remote-field-label">{t("remote.appId")}</span>
                            <input
                              type="text"
                              className="remote-input"
                              dir="ltr"
                              spellCheck={false}
                              autoComplete="off"
                              data-adapter-field="appId"
                              value={draft.appId}
                              onChange={(event) => patchDraft(platform, { appId: event.target.value })}
                            />
                          </label>
                        ) : (
                          <>
                            <label className="remote-field">
                              <span className="remote-field-label">{t("remote.corpId")}</span>
                              <input
                                type="text"
                                className="remote-input"
                                dir="ltr"
                                spellCheck={false}
                                autoComplete="off"
                                data-adapter-field="corpId"
                                value={draft.corpId}
                                onChange={(event) => patchDraft(platform, { corpId: event.target.value })}
                              />
                            </label>
                            <label className="remote-field">
                              <span className="remote-field-label">{t("remote.agentId")}</span>
                              <input
                                type="text"
                                className="remote-input"
                                dir="ltr"
                                spellCheck={false}
                                autoComplete="off"
                                data-adapter-field="agentId"
                                value={draft.agentId}
                                onChange={(event) => patchDraft(platform, { agentId: event.target.value })}
                              />
                            </label>
                          </>
                        )}
                        <label className="remote-field">
                          <span className="remote-field-label">{t("remote.allowedUsers")}</span>
                          <input
                            type="text"
                            className="remote-input"
                            dir="ltr"
                            placeholder={t("remote.allowlistPlaceholder")}
                            spellCheck={false}
                            autoComplete="off"
                            data-adapter-field="allowedUserIds"
                            value={draft.allowedUserIds}
                            onChange={(event) => patchDraft(platform, { allowedUserIds: event.target.value })}
                          />
                        </label>
                      </div>
                    ) : null}

                    <div className="remote-secret-section">
                      <div className="remote-secret-head">
                        <span className="remote-secret-title">
                          <IconKey size={12} aria-hidden="true" /> {t("remote.secretWriteOnlyNote")}
                        </span>
                      </div>
                      <div className="remote-secret-list">
                        {secretDefs.map((secretDef) => {
                          const secretId = `${platform}:${secretDef.key}`;
                          const present = Boolean(secrets[secretDef.key]);
                          const secretBusy = busy === `secret:${secretId}`;
                          const value = secretDrafts[secretId] || "";
                          const inputId = `remote-secret-${platform}-${secretDef.key}`;
                          return (
                            <div
                              className="remote-secret-field"
                              key={secretDef.key}
                              data-secret-field={secretDef.key}
                              data-secret-present={present ? "true" : "false"}
                            >
                              <label className="remote-field-label" htmlFor={inputId}>
                                {t(secretDef.labelKey)}
                              </label>
                              <div className="remote-secret-input-wrap">
                                <input
                                  id={inputId}
                                  type="password"
                                  className="remote-input remote-secret-input"
                                  dir="ltr"
                                  autoComplete="new-password"
                                  spellCheck={false}
                                  placeholder={present ? t("remote.secretStored") : t("remote.secretEnter")}
                                  data-secret-key={secretDef.key}
                                  value={value}
                                  disabled={!hasApi || !vaultAvailable || secretBusy}
                                  onChange={(event) =>
                                    setSecretDrafts((previous) => ({ ...previous, [secretId]: event.target.value }))
                                  }
                                  onKeyDown={(event) => {
                                    if (event.key === "Enter" && !isComposingEvent(event)) {
                                      event.preventDefault();
                                      void saveAdapterSecret(platform, secretDef.key);
                                    }
                                  }}
                                />
                                <span
                                  className={`remote-secret-presence ${present ? "is-present" : ""}`}
                                  data-secret-presence={present ? "stored" : "empty"}
                                >
                                  {present ? t("remote.secretStored") : t("remote.secretEnter")}
                                </span>
                              </div>
                              <div className="remote-actions remote-secret-actions">
                                <button
                                  type="button"
                                  className="btn btn-primary btn-small remote-secret-save"
                                  data-secret-save={secretDef.key}
                                  disabled={!hasApi || !vaultAvailable || secretBusy || !value}
                                  onClick={() => void saveAdapterSecret(platform, secretDef.key)}
                                >
                                  {t("remote.saveSecret")}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-small remote-secret-clear"
                                  data-secret-clear={secretDef.key}
                                  disabled={!hasApi || !vaultAvailable || secretBusy || !present}
                                  onClick={() => void clearAdapterSecret(platform, secretDef.key)}
                                >
                                  {t("remote.clearSecret")}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {adapterError ? (
                      <div className="remote-field-error remote-adapter-error" role="alert">
                        {adapterError}
                      </div>
                    ) : null}

                    <div className="remote-actions remote-adapter-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-small remote-adapter-save"
                        data-adapter-save={platform}
                        disabled={!hasApi || anyAdapterBusy}
                        onClick={() => void saveAdapterConfig(adapter)}
                      >
                        {t("remote.saveConfig")}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-small remote-adapter-start"
                        data-adapter-start={platform}
                        disabled={!hasApi || !enabled || !adapter.enabled || anyAdapterBusy || isActiveState}
                        onClick={() => void startAdapter(adapter)}
                      >
                        {t("remote.start")}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-small remote-adapter-stop"
                        data-adapter-stop={platform}
                        disabled={!hasApi || adapter.state === "stopped" || adapter.state === "unregistered" || anyAdapterBusy}
                        onClick={() => void stopAdapter(adapter)}
                      >
                        {t("remote.stop")}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-small remote-adapter-test"
                        data-adapter-test={platform}
                        disabled={!hasApi || !adapter.enabled || anyAdapterBusy}
                        onClick={() => void testAdapter(adapter)}
                      >
                        {t("remote.test")}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="settings-section remote-section" data-settings-section={sections.pairing.id} tabIndex={-1}>
        <SectionHead title={sections.pairing.title} description={sections.pairing.description} />

        <div className="remote-card remote-pairing-card">
          <div className="remote-card-head">
            <div className="remote-card-heading">
              <span className="remote-card-icon" aria-hidden="true">
                <IconDeviceMobile size={15} />
              </span>
              <div>
                <div className="remote-card-title">{t("remote.pairingCreate")}</div>
                <div className="remote-card-desc">{t("remote.pairingSecurityNote")}</div>
              </div>
            </div>
            {remoteStatus?.pairing ? (
              <span className="remote-stat remote-pairing-pending" data-remote-pairing-pending="true">
                {t("remote.pairingPending", { count: remoteStatus.pairing.pending })}
              </span>
            ) : null}
          </div>

          {!vaultAvailable ? (
            <div className="remote-warning remote-pairing-vault-warning" role="alert">
              <IconAlertTriangle size={15} aria-hidden="true" />
              <span>{t("remote.pairingVaultRequired")}</span>
            </div>
          ) : null}

          <div className="remote-pairing-controls">
            <div className="remote-field remote-pairing-platform-field">
              <span className="remote-field-label">{t("remote.pairingPlatform")}</span>
              <HarnessSelect
                value={pairPlatform}
                options={REMOTE_PLATFORM_IDS.map((platform) => ({
                  value: platform,
                  label: platformLabel(platform),
                }))}
                onChange={(value) => setPairPlatform(value as RemotePlatform)}
                ariaLabel={t("remote.pairingPlatform")}
                className="remote-select remote-pairing-platform-select"
                data-remote-pairing-platform="true"
              />
            </div>
            <button
              type="button"
              className="btn btn-primary btn-small remote-pairing-create"
              data-remote-pairing-create="true"
              disabled={!canCreatePairing}
              onClick={() => void createPairing()}
            >
              <IconKey size={13} aria-hidden="true" /> {t("remote.pairingCreate")}
            </button>
          </div>
          {pairingPrereq ? <div className="remote-note remote-pairing-reason">{pairingPrereq}</div> : null}
          {pairingError ? (
            <div className="remote-field-error" role="alert">
              {pairingError}
            </div>
          ) : null}

          {pairing ? (
            <div className="remote-pairing-result" data-remote-pairing-result="true">
              <div className="remote-pairing-code-row">
                <code className="remote-pairing-code remote-mono" dir="ltr" data-remote-pairing-code="true">
                  {pairing.code}
                </code>
                <button
                  type="button"
                  className="btn btn-ghost btn-small remote-copy"
                  data-remote-pairing-copy="true"
                  onClick={() => void copyPairingCode()}
                >
                  <IconCopy size={13} aria-hidden="true" /> {t("remote.copyCode")}
                </button>
              </div>
              <div className="remote-pairing-meta">
                <span className="remote-status-pill is-info">{platformLabel(pairing.platform)}</span>
                <span
                  className={`remote-pairing-countdown ${pairingExpired ? "is-expired" : ""}`}
                  data-remote-pairing-countdown="true"
                  aria-live="polite"
                >
                  {pairingExpired
                    ? t("remote.pairingExpired")
                    : t("remote.pairingExpiresIn", { time: pairingCountdown })}
                </span>
              </div>
              <div className="remote-note remote-pairing-instructions" data-remote-pairing-instructions="true">
                {t("remote.pairingInstructions", { platform: platformLabel(pairing.platform) })}
              </div>
            </div>
          ) : (
            <div className="remote-empty remote-pairing-empty">{t("remote.pairingEmpty")}</div>
          )}
        </div>

        <div className="remote-card remote-devices-card">
          <div className="remote-card-head">
            <div className="remote-card-heading">
              <span className="remote-card-icon" aria-hidden="true">
                <IconDeviceMobile size={15} />
              </span>
              <div>
                <div className="remote-card-title">{t("remote.devicesTitle")}</div>
                <div className="remote-card-desc">{t("remote.devicesDesc")}</div>
              </div>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-small remote-devices-refresh"
              disabled={!hasApi || busy === "refresh"}
              onClick={() => void refreshAll()}
            >
              <IconRefresh size={13} aria-hidden="true" /> {t("remote.refresh")}
            </button>
          </div>
          {devices.length === 0 ? (
            <div className="remote-empty remote-devices-empty">{t("remote.devicesEmpty")}</div>
          ) : (
            <div className="remote-device-list">
              {devices.map((device) => {
                const active = device.active;
                return (
                  <div
                    className={`remote-device-row ${active ? "" : "is-revoked"}`}
                    key={device.id}
                    data-device-id={device.id}
                    data-device-revoked={active ? "false" : "true"}
                  >
                    <div className="remote-device-main">
                      <div className="remote-device-title-row">
                        <span className="remote-badge remote-device-platform">
                          {platformLabel(device.platform)}
                        </span>
                        <span className="remote-device-name">{device.displayName || device.id}</span>
                        <span
                          className={`remote-status-pill ${active ? "is-ok" : "is-error"}`}
                          data-device-status={active ? "active" : "revoked"}
                        >
                          {active ? t("remote.deviceActive") : t("remote.deviceRevoked")}
                        </span>
                      </div>
                      <div className="remote-device-meta">
                        <span>
                          {t("remote.deviceUser")}:{" "}
                          <code className="remote-mono" dir="ltr">
                            {maskId(device.remoteUserId)}
                          </code>
                        </span>
                        <span>
                          {t("remote.deviceChat")}:{" "}
                          <code className="remote-mono" dir="ltr">
                            {maskId(device.chatId)}
                          </code>
                        </span>
                        {device.workspaceRoot ? (
                          <span title={device.workspaceRoot}>
                            {t("remote.deviceWorkspace")}:{" "}
                            <code className="remote-mono" dir="ltr">
                              {device.workspaceRoot}
                            </code>
                          </span>
                        ) : null}
                        <span>{t("remote.deviceCreated", { time: formatTimestamp(device.createdAt, language, false) })}</span>
                        {device.lastSeenAt ? (
                          <span>{t("remote.deviceLastSeen", { time: formatTimestamp(device.lastSeenAt, language, false) })}</span>
                        ) : null}
                        {device.revokedAt ? (
                          <span>{t("remote.deviceRevoked", {})}: {formatTimestamp(device.revokedAt, language, false)}</span>
                        ) : null}
                      </div>
                    </div>
                    {active ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-small remote-device-revoke"
                        data-device-revoke={device.id}
                        aria-label={t("remote.revokeAria", { name: device.displayName || device.id })}
                        disabled={!hasApi || busy === `revoke:${device.id}`}
                        onClick={() => setConfirmState({ kind: "revoke", device })}
                      >
                        <IconTrash size={13} aria-hidden="true" /> {t("remote.revoke")}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section className="settings-section remote-section" data-settings-section={sections.audit.id} tabIndex={-1}>
        <SectionHead title={sections.audit.title} description={sections.audit.description} />

        <div className="remote-card remote-audit-card">
          <div className="remote-audit-toolbar">
            <div className="remote-audit-filters">
              <div className="remote-field remote-audit-filter-field">
                <span className="remote-field-label">{t("remote.auditActionFilter")}</span>
                <HarnessSelect
                  value={auditAction}
                  options={auditActionOptions}
                  onChange={(value) => void changeAuditAction(value)}
                  ariaLabel={t("remote.auditActionFilter")}
                  className="remote-select remote-audit-action-select"
                  data-remote-audit-action="true"
                />
              </div>
              <div className="remote-field remote-audit-filter-field">
                <span className="remote-field-label">{t("remote.auditStatusFilter")}</span>
                <HarnessSelect
                  value={auditStatus}
                  options={auditStatusOptions}
                  onChange={(value) => setAuditStatus(value as "all" | "ok" | "failed")}
                  ariaLabel={t("remote.auditStatusFilter")}
                  className="remote-select remote-audit-status-select"
                  data-remote-audit-status="true"
                />
              </div>
            </div>
            <div className="remote-audit-toolbar-side">
              <span className="remote-stat remote-audit-stats">
                {t("remote.auditEntries", {
                  entries: remoteStatus?.audit?.entries ?? auditEntries.length,
                  failures: remoteStatus?.audit?.failures ?? auditEntries.filter((entry) => !entry.ok).length,
                })}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-small remote-refresh"
                disabled={!hasApi || busy === "refresh"}
                onClick={() => void refreshAll()}
              >
                <IconRefresh size={13} aria-hidden="true" /> {t("remote.refresh")}
              </button>
            </div>
          </div>
          <div className="remote-card-desc">{t("remote.auditDesc")}</div>
          {auditError ? (
            <div className="remote-field-error" role="alert">
              {auditError}
            </div>
          ) : null}

          {remoteAudit === null ? (
            <div className="remote-empty remote-audit-loading">{t("remote.loading")}</div>
          ) : filteredAudit.length === 0 ? (
            <div className="remote-empty remote-audit-empty">
              {auditEntries.length === 0 ? t("remote.auditEmpty") : t("remote.auditNoMatch")}
            </div>
          ) : (
            <div className="remote-audit-list" role="list" data-remote-audit-list="true">
              {filteredAudit.map((entry: RemoteAuditEntry) => {
                const metaItems = summarizeMeta(entry.meta);
                return (
                  <div
                    className={`remote-audit-row ${entry.ok ? "is-ok" : "is-failed"}`}
                    key={entry.id}
                    role="listitem"
                    data-audit-id={entry.id}
                    data-audit-action={entry.action}
                    data-audit-ok={entry.ok ? "true" : "false"}
                  >
                    <span
                      className={`remote-status-pill ${entry.ok ? "is-ok" : "is-error"}`}
                      data-audit-status-pill={entry.ok ? "ok" : "failed"}
                    >
                      {entry.ok ? (
                        <IconCircleCheck size={12} aria-hidden="true" />
                      ) : (
                        <IconCircleX size={12} aria-hidden="true" />
                      )}
                      {entry.ok ? t("remote.auditOk") : t("remote.auditFailed")}
                    </span>
                    <div className="remote-audit-main">
                      <div className="remote-audit-title-row">
                        <code className="remote-audit-action remote-mono" dir="ltr">
                          {entry.action}
                        </code>
                        {entry.platform ? (
                          <span className="remote-badge remote-audit-platform">{platformLabel(entry.platform)}</span>
                        ) : null}
                        {entry.deviceId ? (
                          <code className="remote-audit-device remote-mono" dir="ltr" title={entry.deviceId}>
                            {entry.deviceId}
                          </code>
                        ) : null}
                        {entry.errorCode ? (
                          <code className="remote-audit-error-code remote-mono" dir="ltr">
                            {entry.errorCode}
                          </code>
                        ) : null}
                      </div>
                      {metaItems.length > 0 ? (
                        <div className="remote-audit-meta">
                          {metaItems.map((item) => (
                            <span className="remote-audit-meta-item" key={item.key}>
                              <span className="remote-audit-meta-key">{item.key}</span>{" "}
                              <code className="remote-mono" dir="ltr">
                                {item.value}
                              </code>
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <time className="remote-audit-time" dateTime={entry.timestamp} title={entry.timestamp}>
                      {formatTimestamp(entry.timestamp, language, true)}
                    </time>
                  </div>
                );
              })}
            </div>
          )}

          {remoteAudit?.hasMore ? (
            <div className="remote-audit-footer">
              <button
                type="button"
                className="btn btn-ghost btn-small remote-load-more"
                disabled={!hasApi || busy === "audit-more"}
                onClick={() => void loadMoreAudit()}
              >
                {t("remote.auditLoadMore")}
              </button>
            </div>
          ) : null}
        </div>
      </section>

      {confirmDialog}
    </div>
  );
}

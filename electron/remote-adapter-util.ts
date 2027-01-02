/**
 * Shared helpers for Remote Access platform adapters (Telegram / Matrix /
 * Mattermost / WeCom). Pure Node — no Electron imports — so adapters can be
 * bundled and unit tested with injected transports.
 *
 * Safety rules enforced here:
 *   - Outbound replies contain only safe structured result text (no device
 *     tokens, no secret values, no prompt-body echoes).
 *   - Error/log strings are redacted both structurally and against the exact
 *     bound secret values the adapter currently holds.
 *   - Pairing codes are never echoed back or logged by adapters.
 */
import {
  REMOTE_HELP_COMMANDS,
  redactSecretString,
  type RemoteAdapterConfig,
  type RemoteAdapterContext,
  type RemoteDispatchResult,
} from "../src/lib/remote-spec.ts";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export class AdapterHttpError extends Error {
  readonly status?: number;
  readonly body?: unknown;

  constructor(message: string, options?: { status?: number; body?: unknown }) {
    super(message);
    this.name = "AdapterHttpError";
    if (options?.status !== undefined) this.status = options.status;
    if (options?.body !== undefined) this.body = options.body;
  }
}

export function resolveFetch(option?: FetchLike | null): FetchLike {
  if (typeof option === "function") return option;
  const globalFetch = (globalThis as any).fetch;
  if (typeof globalFetch !== "function") {
    throw new Error("fetch is not available in this runtime");
  }
  return globalFetch.bind(globalThis) as FetchLike;
}

export function redactWithSecrets(input: unknown, secrets: Array<string | null | undefined> = []): string {
  let text = String(input ?? "");
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.length < 4) continue;
    text = text.split(secret).join("[redacted]");
  }
  return redactSecretString(text);
}

export function safeErrorText(error: unknown, secrets: Array<string | null | undefined> = [], maxLength = 240): string {
  const raw = error instanceof Error ? error.message : String(error ?? "Adapter error");
  const redacted = redactWithSecrets(raw, secrets);
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}…` : redacted;
}

export function isAbortError(error: unknown): boolean {
  if (!error) return false;
  const name = (error as any).name;
  const code = (error as any).code;
  return name === "AbortError" || code === "ABORT_ERR" || /aborted/i.test(String((error as any).message || ""));
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  const delay = Math.max(0, Math.floor(Number(ms) || 0));
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, delay);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export function adapterConfigFromContext(ctx: RemoteAdapterContext): RemoteAdapterConfig {
  try {
    const direct = ctx.getAdapterConfig?.();
    if (direct) return direct;
  } catch {
    // fall through to status snapshot
  }
  try {
    const found = ctx.getStatus().adapters.find((adapter) => adapter.id === ctx.platform);
    if (found?.config) return found.config;
  } catch {
    // ignore status failure
  }
  return { enabled: false, allowedUserIds: [], allowedChatIds: [] };
}

export function adapterOptionsFromContext(ctx: RemoteAdapterContext): Record<string, unknown> {
  const config = adapterConfigFromContext(ctx);
  return config.options && typeof config.options === "object" ? { ...config.options } : {};
}

export function readAdapterSecret(ctx: RemoteAdapterContext, key: string): string | null {
  try {
    const value = ctx.getSecret?.(key);
    if (typeof value !== "string" || !value.trim()) return null;
    return value;
  } catch {
    return null;
  }
}

/**
 * Bounded per-adapter persisted state (cursors, seen IDs) provided by the
 * manager context. Returns null when unavailable (adapters keep in-memory state).
 */
export function loadAdapterState<T extends Record<string, any>>(ctx: RemoteAdapterContext | null | undefined): T | null {
  try {
    const raw = ctx?.loadState?.();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    return raw as T;
  } catch {
    return null;
  }
}

export function saveAdapterState(ctx: RemoteAdapterContext | null | undefined, state: Record<string, any>): boolean {
  try {
    ctx?.saveState?.(state);
    return true;
  } catch {
    return false;
  }
}

/** Bound a list/set of IDs to the most recent `max` entries. */
export function boundRecentIds(ids: Iterable<string>, max: number): string[] {
  const list = [...ids].filter((id) => typeof id === "string" && id.length > 0);
  const limit = Math.max(1, Math.floor(max));
  return list.length > limit ? list.slice(list.length - limit) : list;
}

export function resolveInboundDeviceToken(
  ctx: RemoteAdapterContext,
  remoteUserId: string,
  chatId: string,
): string | undefined {
  try {
    const token = ctx.getDeviceToken?.(remoteUserId, chatId);
    if (typeof token === "string" && token) return token;
  } catch {
    // Adapter never logs auth failure details here; manager enforces pairing.
  }
  return undefined;
}

export function adapterLog(ctx: RemoteAdapterContext | null, message: string, secrets: Array<string | null | undefined> = []): void {
  if (!ctx?.log) return;
  try {
    ctx.log(redactWithSecrets(message, secrets));
  } catch {
    // logging must never break adapters
  }
}

/**
 * Normalize chat commands from platform text conventions into the structured
 * command text accepted by the manager parser:
 *   "/pair@pinook ABCD2345" → "pair ABCD2345"
 *   "!status"               → "status"
 *   "@pinook sessions"      → "sessions"
 *   plain text              → unchanged (manager rejects/parses it)
 */
export function normalizeChatCommand(raw: string, botMention?: string | null): string {
  let text = String(raw ?? "").trim();
  if (!text) return "";
  const mention = typeof botMention === "string" ? botMention.replace(/^@/, "").trim().toLowerCase() : "";
  if (mention && text.startsWith("@")) {
    const spaceIndex = text.search(/\s/);
    const head = (spaceIndex < 0 ? text : text.slice(0, spaceIndex)).slice(1).toLowerCase();
    if (head === mention) {
      text = spaceIndex < 0 ? "" : text.slice(spaceIndex).trim();
    }
  }
  if (!text) return "";
  const first = text[0];
  if (first === "/" || first === "!") {
    const withoutPrefix = text.slice(1);
    const match = /^([A-Za-z0-9_-]+)(?:@[A-Za-z0-9_.-]+)?(?:\s+([\s\S]*))?$/.exec(withoutPrefix);
    if (!match) return withoutPrefix.trim();
    const head = match[1].toLowerCase();
    const rest = (match[2] || "").trim();
    return rest ? `${head} ${rest}` : head;
  }
  return text;
}

function stringifySafe(value: unknown, maxLength = 3500): string {
  let text: string;
  if (typeof value === "string") text = value;
  else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  const redacted = redactSecretString(String(text ?? ""));
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}…` : redacted;
}

function replyLine(label: string, value: unknown): string {
  return `${label}: ${stringifySafe(value, 200)}`;
}

/**
 * Convert a manager dispatch result into safe chat reply text. Only allowlisted
 * structured fields are rendered; prompt bodies, device tokens and pairing
 * codes are never echoed.
 */
export function formatRemoteReply(result: RemoteDispatchResult | null | undefined): string {
  if (!result || typeof result !== "object") return "Remote Access error: empty response";
  if (!result.ok) {
    const code = stringifySafe(result.errorCode || "HOST_ERROR", 64);
    const message = stringifySafe(result.message || "Remote request failed", 600);
    return `${message}\n[${code}]`;
  }
  const data: any = result.data && typeof result.data === "object" ? result.data : {};
  const command = String(result.command || "");
  switch (command) {
    case "pair": {
      const device = data.device || {};
      const id = stringifySafe(device.id || "unknown", 64);
      const name = device.displayName ? ` (${stringifySafe(device.displayName, 80)})` : "";
      const workspace = device.workspaceRoot ? `\nWorkspace: ${stringifySafe(device.workspaceRoot, 300)}` : "";
      return `Paired successfully. Device ${id}${name} is now active.${workspace}`;
    }
    case "status": {
      const lines = [
        "Remote Access status",
        `Enabled: ${data.enabled ? "yes" : "no"}`,
        `Remote approvals: ${data.remoteApprovals ? "on" : "off (default)"}`,
      ];
      if (Array.isArray(data.workspaceRoots)) lines.push(`Workspace roots: ${data.workspaceRoots.length}`);
      if (data.device?.id) lines.push(`Device: ${stringifySafe(data.device.id, 64)}`);
      lines.push(`Manager running: ${data.running ? "yes" : "no"}`);
      if (typeof data.approvalsNote === "string") lines.push(stringifySafe(data.approvalsNote, 240));
      return lines.join("\n");
    }
    case "help": {
      const commands = Array.isArray(data.commands) && data.commands.length > 0 ? data.commands : REMOTE_HELP_COMMANDS;
      const lines = ["Remote Access commands (structured control surface, not a shell):"];
      for (const item of commands.slice(0, 20)) {
        if (!item || typeof item !== "object") continue;
        lines.push(`- ${stringifySafe(item.usage, 120)}: ${stringifySafe(item.description, 240)}`);
      }
      if (typeof data.note === "string") lines.push(stringifySafe(data.note, 300));
      return lines.join("\n");
    }
    case "list_sessions": {
      const sessions = Array.isArray(data.sessions) ? data.sessions : [];
      if (sessions.length === 0) return "No sessions inside the allowed workspace roots.";
      const lines = [`Sessions (${sessions.length}):`];
      for (const session of sessions.slice(0, 20)) {
        if (!session || typeof session !== "object") continue;
        const busy = session.busy ? " [busy]" : "";
        const title = typeof session.title === "string" && session.title ? ` — ${stringifySafe(session.title, 120)}` : "";
        lines.push(`- ${stringifySafe(session.id, 160)}${title}${busy}`);
      }
      if (sessions.length > 20) lines.push(`…and ${sessions.length - 20} more`);
      return lines.join("\n");
    }
    case "get_session": {
      const lines = [
        `Session: ${stringifySafe(data.id || "", 160)}`,
        replyLine("Title", data.title || ""),
        replyLine("Workspace", data.workspace || ""),
        replyLine("Messages", data.messageCount ?? 0),
        replyLine("Busy", data.busy ? "yes" : "no"),
      ];
      return lines.join("\n");
    }
    case "new_session":
      return `Session created: ${stringifySafe(data.sessionId || "", 160)}\nWorkspace: ${stringifySafe(data.workspace || "", 300)}`;
    case "send_prompt":
      return `Prompt accepted for session ${stringifySafe(data.sessionId || "", 160)} (${Number(data.textChars) || 0} chars)${data.queued ? ", queued" : ""}.`;
    case "stop_run":
      return `Stop requested for session ${stringifySafe(data.sessionId || "", 160)}: ${data.stopped ? "stopped" : "no active run"}.`;
    case "respond_permission":
      return `Permission response recorded for ${stringifySafe(data.requestId || "", 160)}: ${stringifySafe(data.decision || "", 32)}.`;
    case "list_devices": {
      const devices = Array.isArray(data.devices) ? data.devices : [];
      if (devices.length === 0) return "No paired devices for this sender.";
      return devices
        .slice(0, 20)
        .map((device: any) => `- ${stringifySafe(device.id, 64)} ${stringifySafe(device.displayName || "", 80)}${device.active ? "" : " (revoked)"}`)
        .join("\n");
    }
    default: {
      const payload = stringifySafe(data, 3000);
      return payload && payload !== "{}" ? payload : "OK";
    }
  }
}

export function clampText(text: string, maxLength = 4000): string {
  const value = String(text ?? "");
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}

export function asRecord(value: unknown): Record<string, any> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : null;
}

export function parseJsonSafe(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

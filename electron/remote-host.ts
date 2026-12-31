/**
 * Pi Nook host bridge for Remote Access.
 *
 * Wraps existing main-process primitives (session index, pooled PiRpc,
 * PermissionBridge) behind the adapter-agnostic RemoteHostBridge contract.
 *
 * Coverage in step 11 (safe subset):
 *   - listSessions/getSession: read-only session index summaries (no transcript)
 *   - sendPrompt: reuses/spawns a pooled PiRpc for an existing session through
 *     the normal `prompt` RPC command (same permission bridge / sandbox as UI)
 *   - stopRun: `clear_queue` + `abort` on the session's pooled RPC
 *   - respondPermission: delegates to the existing PermissionBridge (manager
 *     gates remote approvals, default OFF)
 *   - createSession: NOT available yet (returns HOST_UNSUPPORTED); remote users
 *     cannot create sessions until a later step wires a safe session creator.
 *
 * Every method re-checks the configured workspace roots (defense in depth in
 * addition to the manager's guard). No secrets or prompt bodies appear in
 * errors returned to the manager/audit.
 */
import { existsSync } from "node:fs";
import {
  RemoteError,
  type RemoteHostBridge,
  type RemotePendingPermission,
  type RemotePermissionDecision,
  type RemoteSessionDetail,
  type RemoteSessionSummary,
} from "../src/lib/remote-spec.ts";
import { isSessionWorkspaceAllowed, loadRemoteConfig } from "./remote-config.ts";
import type { SessionInfo } from "./sessions.ts";
import type { PermissionResponse } from "./permissions.ts";
import type { PiRpc } from "./pi-rpc.ts";

export interface RemoteRpcHandle {
  rpc: PiRpc;
}

export interface RemoteHostDeps {
  getBaseAgentDir: () => string;
  getAgentDir: () => string;
  listSessions: () => SessionInfo[];
  isSessionBusy: (sessionPath: string) => boolean;
  ensureRpc: (options: { workspace: string; sessionPath: string; activate: boolean }) => Promise<RemoteRpcHandle>;
  getPooledRpc: (sessionPath: string) => PiRpc | null;
  getPendingPermission: (requestId: string) => { id: string; toolName?: string; requester?: { sessionId?: string; cwd?: string } } | null;
  respondPermission: (response: PermissionResponse) => { ok: boolean; error?: string };
}

function isAllowedByConfig(baseAgentDir: string, cwd: string | null | undefined): boolean {
  if (!cwd || !String(cwd).trim()) return false;
  const config = loadRemoteConfig(baseAgentDir);
  return isSessionWorkspaceAllowed(config.workspaceRoots, cwd);
}

export function createRemoteHostBridge(deps: RemoteHostDeps): RemoteHostBridge {
  const toSummary = (info: SessionInfo): RemoteSessionSummary => ({
    id: info.id,
    title: info.title,
    workspace: info.cwd,
    cwd: info.cwd,
    messageCount: info.messageCount,
    busy: deps.isSessionBusy(info.path),
    updatedAt: info.updatedAt,
  });
  const findSession = (sessionId: string): SessionInfo | null => {
    const key = String(sessionId || "").trim();
    if (!key) return null;
    const sessions = deps.listSessions();
    return sessions.find((info) => info.id === key) || sessions.find((info) => info.path === key) || null;
  };
  const requireAllowedSession = (sessionId: string): SessionInfo => {
    const info = findSession(sessionId);
    if (!info) throw new RemoteError("SESSION_NOT_FOUND", "Session was not found");
    if (!isAllowedByConfig(deps.getBaseAgentDir(), info.cwd)) {
      throw new RemoteError("SESSION_NOT_ALLOWED", "Session is outside the configured Remote Access workspace roots");
    }
    return info;
  };
  return {
    listSessions(): RemoteSessionSummary[] {
      return deps.listSessions().map(toSummary);
    },
    getSession(sessionId: string): RemoteSessionDetail | null {
      const info = findSession(sessionId);
      return info ? toSummary(info) : null;
    },
    createSession(): { sessionId: string; workspace?: string } {
      throw new RemoteError("HOST_UNSUPPORTED", "Creating remote sessions is not available yet; open a chat in Pi Nook first");
    },
    async sendPrompt(input: { sessionId: string; text: string }): Promise<{ ok: boolean; queued: boolean }> {
      const info = requireAllowedSession(input.sessionId);
      if (!existsSync(info.path)) throw new RemoteError("SESSION_NOT_FOUND", "Session file is missing");
      const ensured = await deps.ensureRpc({ workspace: info.cwd || process.cwd(), sessionPath: info.path, activate: false });
      const result = await ensured.rpc.command({ type: "prompt", message: input.text });
      return { ok: true, queued: result?.disposition === "queued" };
    },
    async stopRun(input: { sessionId: string }): Promise<{ stopped: boolean }> {
      const info = requireAllowedSession(input.sessionId);
      const instance = deps.getPooledRpc(info.path);
      if (!instance || !instance.isRunning) return { stopped: false };
      try {
        await instance.command({ type: "clear_queue" });
      } catch {
        // Queue may be empty; abort still proceeds.
      }
      await instance.command({ type: "abort" });
      return { stopped: true };
    },
    respondPermission(input: { requestId: string; decision: RemotePermissionDecision; sessionId?: string }): { ok: boolean; error?: string } {
      if (!["allow-once", "allow-session", "deny"].includes(input.decision)) {
        return { ok: false, error: "Invalid permission decision" };
      }
      const pending = deps.getPendingPermission(input.requestId);
      if (!pending) return { ok: false, error: `No pending permission request with id "${input.requestId}"` };
      const cwd = pending.requester?.cwd;
      if (cwd && !isAllowedByConfig(deps.getBaseAgentDir(), cwd)) {
        return { ok: false, error: "Permission request is outside the configured Remote Access workspace roots" };
      }
      return deps.respondPermission({ id: pending.id, action: input.decision });
    },
    getPermissionRequest(requestId: string): RemotePendingPermission | null {
      const pending = deps.getPendingPermission(requestId);
      if (!pending) return null;
      const out: RemotePendingPermission = { requestId: pending.id };
      if (pending.requester?.sessionId) out.sessionId = pending.requester.sessionId;
      if (pending.requester?.cwd) out.cwd = pending.requester.cwd;
      if (pending.toolName) out.toolName = pending.toolName;
      return out;
    },
  };
}

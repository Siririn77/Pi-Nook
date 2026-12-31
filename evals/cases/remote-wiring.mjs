/**
 * remote-wiring — Remote Access v0.4.0 step 11 wiring checks:
 * pure-core isolation (no Electron imports), main/preload/types/store/main.tsx
 * integration, IPC channel names, no secret token getters over IPC,
 * remote:changed broadcast, safeStorage fail-closed wiring, no shell/exec in
 * core modules, planned Remote Settings shell untouched, plus a bundled
 * RemoteHostBridge behavior test (coverage limits + workspace defense).
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
};
let checks = 0;
const ok = (cond, msg) => {
  assert(cond, msg);
  checks += 1;
};

const root = process.env.PI_NOOK_EVAL_ROOT || path.resolve(new URL("../..", import.meta.url).pathname);
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const tmp = mkdtempSync(path.join(os.tmpdir(), "remote-wiring-unit-"));

try {
  const files = {
    spec: read("src/lib/remote-spec.ts"),
    vault: read("electron/remote-vault.ts"),
    config: read("electron/remote-config.ts"),
    pairing: read("electron/remote-pairing.ts"),
    audit: read("electron/remote-audit.ts"),
    manager: read("electron/remote-manager.ts"),
    adapters: read("electron/remote-adapters.ts"),
    host: read("electron/remote-host.ts"),
    main: read("electron/main.ts"),
    preload: read("electron/preload.ts"),
    types: read("src/types.ts"),
    store: read("src/state/store.ts"),
    entry: read("src/main.tsx"),
    settingsModal: read("src/components/SettingsModal.tsx"),
    agents: read("AGENTS.md"),
  };

  // 1. Pure/injected core modules do not import Electron or React.
  ok(!/from\s+["']electron["']/.test(files.spec), "remote-spec has no Electron import");
  ok(!/from\s+["'](?:node:|react)/.test(files.spec), "remote-spec is pure (no Node/React imports)");
  for (const key of ["vault", "config", "pairing", "audit", "manager", "adapters", "host"]) {
    ok(!/from\s+["']electron["']/.test(files[key]), `${key} module has no Electron import`);
    ok(!/from\s+["']react/.test(files[key]), `${key} module has no React import`);
  }
  // 2. No raw shell/exec/spawn in Remote core modules.
  for (const key of ["spec", "vault", "config", "pairing", "audit", "manager", "adapters", "host"]) {
    ok(!/child_process|\bexecSync\b|\bexecFileSync\b|\bspawnSync\b|\bexec\(|\bspawn\(/.test(files[key]), `${key} has no shell/exec/spawn usage`);
  }
  ok(!/child_process/.test(files.manager), "manager never shells out");
  // 3. Vault fail-closed + safeStorage adapter isolation.
  ok(/createSafeStorageSecretBox/.test(files.vault) && /VAULT_UNAVAILABLE/.test(files.vault), "vault has safeStorage adapter + fail closed");
  ok(/isEncryptionAvailable/.test(files.vault), "safeStorage availability checked");
  const vaultCode = files.vault.split("\n").filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line)).join("\n");
  ok(!/fallback|plaintext/i.test(vaultCode), "vault has no plaintext fallback branch");
  ok(!/writeFileSync\([^)]*plain/.test(vaultCode), "vault never writes plaintext");
  // 4. Main wiring.
  ok(/import \{ RemoteManager \} from "\.\/remote-manager\.ts"/.test(files.main), "main imports RemoteManager");
  ok(/import \{ createSafeStorageSecretBox \} from "\.\/remote-vault\.ts"/.test(files.main), "main imports safeStorage secret box adapter");
  ok(/import \{ createRemoteHostBridge \} from "\.\/remote-host\.ts"/.test(files.main), "main imports host bridge factory");
  ok(/safeStorage/.test(files.main) && /createSafeStorageSecretBox\(safeStorage\)/.test(files.main), "main wires Electron safeStorage");
  ok(/new RemoteManager\(/.test(files.main) && /remoteManager\.start\(\)/.test(files.main), "main instantiates and starts RemoteManager");
  ok(/void remoteManager\.stop\(\)/.test(files.main), "main stops RemoteManager on before-quit");
  ok(/broadcastToWindows\("remote:changed"/.test(files.main), "main broadcasts remote:changed");
  for (const channel of [
    "remote:status",
    "remote:config:get",
    "remote:config:set",
    "remote:pairing:create",
    "remote:devices:list",
    "remote:devices:revoke",
    "remote:audit:list",
    "remote:vault:status",
  ]) {
    ok(files.main.includes(`ipcMain.handle("${channel}"`) && files.preload.includes(`ipcRenderer.invoke("${channel}"`), `IPC channel wired main+preload: ${channel}`);
  }
  ok(/REMOTE_APPROVALS_DISABLED/.test(files.manager), "manager enforces REMOTE_APPROVALS_DISABLED");
  ok(/isSessionWorkspaceAllowed/.test(files.manager) && /resolveAllowedWorkspace/.test(files.manager), "manager enforces workspace containment");
  // 5. Preload/types/store/main.tsx wiring.
  ok(/remote:\s*\{/.test(files.preload), "preload exposes window.piDesktop.remote");
  ok(/onChanged:\s*\(callback/.test(files.preload) && /"remote:changed"/.test(files.preload), "preload subscribes to remote:changed");
  ok(/remote\?:\s*\{/.test(files.types) && /RemoteManagerStatus/.test(files.types) && /RemoteAuditQueryResult/.test(files.types), "types declare remote API");
  ok(/remoteStatus/.test(files.store) && /remoteConfig/.test(files.store) && /remoteAudit/.test(files.store), "store has remote state");
  for (const action of ["refreshRemote", "loadRemoteConfig", "updateRemoteConfig", "createRemotePairingCode", "revokeRemoteDevice", "loadRemoteAudit"]) {
    ok(files.store.includes(`${action}:`), `store implements action ${action}`);
  }
  ok(/remoteStatus:\s*remoteHydration/.test(files.store) || /remoteStatus:\s*remoteHydration\.status/.test(files.store), "store hydrates remote state on boot");
  ok(/window\.piDesktop\?\.remote\?\.onChanged/.test(files.entry) && /refreshRemote\(true\)/.test(files.entry), "renderer listens for remote:changed");
  // No token getter crosses IPC/preload/renderer.
  ok(!/getDeviceToken/.test(files.preload) && !/getDeviceToken/.test(files.types) && !/getDeviceToken/.test(files.store), "device token getter never exposed to preload/types/store");
  ok(!/ipcMain\.handle\("remote:[^"]*token/.test(files.main), "no IPC channel exposes tokens");
  // Step 13: Settings Remote renders the real Remote Access component.
  const remoteUi = read("src/components/RemoteAccessSettings.tsx");
  const remoteCss = read("src/styles/remote.css");
  ok(/case "remote":/.test(files.settingsModal) && /RemoteAccessSettings/.test(files.settingsModal), "Settings Remote renders RemoteAccessSettings");
  ok(/remote-hero/.test(remoteUi) && /type="password"/.test(remoteUi) && /alertdialog/.test(remoteUi), "Remote UI has security hero, write-only secret inputs and confirmation alertdialog");
  ok(/remote-pairing-code/.test(remoteUi) && /remote-audit-row/.test(remoteUi) && /remote-adapter-card/.test(remoteUi), "Remote UI exposes stable pairing, audit and adapter classes");
  ok(!/getAdapterSecret|getDeviceToken/.test(remoteUi), "Remote UI never calls main-only secret/token getters");
  ok(/\.remote-hero/.test(remoteCss) && /\.remote-pairing-code/.test(remoteCss) && /\.remote-audit-row/.test(remoteCss), "remote.css styles the stable Remote UI classes");
  ok(/import "\.\/styles\/remote\.css";/.test(files.entry) && files.entry.indexOf("remote.css") < files.entry.indexOf("theme-coverage.css"), "main.tsx imports remote.css before theme-coverage.css");
  // AGENTS.md documents Remote core + keeps broad-pkill safety rule.
  ok(/Remote Access core|Remote core/i.test(files.agents), "AGENTS.md documents Remote core");
  ok(/pkill/.test(files.agents) && /user's running Pi Nook/.test(files.agents), "AGENTS.md keeps no-broad-pkill safety rule");

  // 6. RemoteHostBridge behavior (bundled from electron/remote-host.ts).
  const hostOut = path.join(tmp, "remote-host.mjs");
  const configOut = path.join(tmp, "remote-config.mjs");
  await build({ entryPoints: ["electron/remote-host.ts"], bundle: true, format: "esm", outfile: hostOut, platform: "node" });
  await build({ entryPoints: ["electron/remote-config.ts"], bundle: true, format: "esm", outfile: configOut, platform: "node" });
  const hostMod = await import(pathToFileURL(hostOut).href);
  const configMod = await import(pathToFileURL(configOut).href);
  const base = path.join(tmp, "host-test", "pi-nook", "agent");
  const allowedDir = path.join(tmp, "host-workspaces", "allowed");
  const allowedChild = path.join(allowedDir, "child");
  const outsideDir = path.join(tmp, "host-workspaces", "outside");
  mkdirSync(base, { recursive: true });
  mkdirSync(allowedChild, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  configMod.updateRemoteConfig(base, { enabled: true, workspaceRoots: [allowedDir] });
  const allowedReal = configMod.normalizeExistingWorkspaceRoot(allowedDir);
  const childReal = configMod.normalizeExistingWorkspaceRoot(allowedChild);
  const outsideReal = configMod.normalizeExistingWorkspaceRoot(outsideDir);
  const sessionFile = path.join(tmp, "host-test", "session.jsonl");
  writeFileSync(sessionFile, "{}\n");
  const calls = [];
  const rpcCommands = [];
  const pending = new Map([
    ["perm-ok", { id: "perm-ok", toolName: "bash", requester: { sessionId: "sess-a", cwd: allowedReal } }],
    ["perm-out", { id: "perm-out", toolName: "bash", requester: { sessionId: "sess-out", cwd: outsideReal } }],
  ]);
  const fakeRpc = {
    isRunning: true,
    async command(cmd) {
      rpcCommands.push(cmd);
      return cmd.type === "prompt" ? { disposition: "started" } : { ok: true };
    },
  };
  const bridge = hostMod.createRemoteHostBridge({
    getBaseAgentDir: () => base,
    getAgentDir: () => base,
    listSessions: () => [
      { path: sessionFile, id: "sess-a", name: null, title: "Allowed", cwd: allowedReal, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", messageCount: 2, preview: "secret preview", size: 10 },
      { path: path.join(tmp, "host-test", "outside.jsonl"), id: "sess-out", name: null, title: "Outside", cwd: outsideReal, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", messageCount: 1, preview: "secret", size: 10 },
    ],
    isSessionBusy: (p) => p === sessionFile,
    ensureRpc: async (options) => {
      calls.push({ method: "ensureRpc", ...options });
      return { rpc: fakeRpc };
    },
    getPooledRpc: (p) => (p === sessionFile ? fakeRpc : null),
    getPendingPermission: (id) => pending.get(id) || null,
    respondPermission: (response) => {
      calls.push({ method: "respondPermission", response });
      return { ok: true };
    },
  });
  const listed = bridge.listSessions();
  ok(listed.length === 2 && listed[0].id === "sess-a" && listed[0].busy === true && listed[0].cwd === allowedReal, "host listSessions maps summaries + busy");
  ok(!JSON.stringify(listed).includes("secret preview"), "host listSessions never returns previews");
  ok((await bridge.getSession("sess-a"))?.id === "sess-a" && (await bridge.getSession("nope")) === null, "host getSession lookup");
  let createErr = null;
  try {
    bridge.createSession({ workspace: allowedReal });
  } catch (error) {
    createErr = error;
  }
  ok(createErr && createErr.code === "HOST_UNSUPPORTED", "host createSession documented unsupported in step 11");
  const sent = await bridge.sendPrompt({ sessionId: "sess-a", text: "hello prompt" });
  ok(sent.ok === true && calls.some((c) => c.method === "ensureRpc" && c.sessionPath === sessionFile && c.workspace === allowedReal && c.activate === false), "host sendPrompt ensures background RPC (activate=false)");
  ok(rpcCommands.some((cmd) => cmd.type === "prompt" && cmd.message === "hello prompt"), "host sendPrompt uses normal prompt RPC command");
  let outsideErr = null;
  try {
    await bridge.sendPrompt({ sessionId: "sess-out", text: "nope" });
  } catch (error) {
    outsideErr = error;
  }
  ok(outsideErr && (outsideErr.code === "SESSION_NOT_ALLOWED" || outsideErr.code === "SESSION_NOT_FOUND"), "host sendPrompt outside workspace rejected");
  let missingErr = null;
  try {
    await bridge.sendPrompt({ sessionId: "missing", text: "nope" });
  } catch (error) {
    missingErr = error;
  }
  ok(missingErr && missingErr.code === "SESSION_NOT_FOUND", "host sendPrompt missing session");
  const stopped = await bridge.stopRun({ sessionId: "sess-a" });
  ok(stopped.stopped === true && rpcCommands.some((cmd) => cmd.type === "abort") && rpcCommands.some((cmd) => cmd.type === "clear_queue"), "host stopRun aborts pooled RPC through clear_queue+abort");
  let noRpcErr = null;
  try {
    await bridge.stopRun({ sessionId: "sess-out" });
  } catch (error) {
    noRpcErr = error;
  }
  ok(noRpcErr && noRpcErr.code === "SESSION_NOT_ALLOWED", "host stopRun outside workspace rejected");
  const permInfo = bridge.getPermissionRequest("perm-ok");
  ok(permInfo && permInfo.requestId === "perm-ok" && permInfo.cwd === allowedReal && !("inputSummary" in permInfo) && !("input" in permInfo), "host getPermissionRequest returns minimal safe info");
  const responded = bridge.respondPermission({ requestId: "perm-ok", decision: "allow-once" });
  ok(responded.ok === true && calls.some((c) => c.method === "respondPermission" && c.response.id === "perm-ok" && c.response.action === "allow-once"), "host respondPermission delegates to existing PermissionBridge");
  const outResponse = bridge.respondPermission({ requestId: "perm-out", decision: "deny" });
  ok(outResponse.ok === false && !calls.some((c) => c.method === "respondPermission" && c.response.id === "perm-out"), "host respondPermission outside workspace rejected before bridge");
  const missingResponse = bridge.respondPermission({ requestId: "perm-missing", decision: "deny" });
  ok(missingResponse.ok === false && /No pending/.test(missingResponse.error || ""), "host respondPermission missing request error");
  const badDecision = bridge.respondPermission({ requestId: "perm-ok", decision: "always" });
  ok(badDecision.ok === false && /Invalid/.test(badDecision.error || ""), "host respondPermission invalid decision rejected");

  console.log(`remote-wiring: ${checks} checks passed`);
} catch (error) {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

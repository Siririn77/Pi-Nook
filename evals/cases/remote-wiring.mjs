/**
 * remote-wiring — Remote Access v0.4.0 step 11 wiring checks:
 * pure-core isolation (no Electron imports), main/preload/types/store/main.tsx
 * integration, IPC channel names, no secret token getters over IPC,
 * remote:changed broadcast, safeStorage fail-closed wiring, no shell/exec in
 * core modules, planned Remote Settings shell untouched, plus a bundled
 * RemoteHostBridge behavior test (coverage limits + workspace defense).
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  const confirmDialogUi = read("src/components/ConfirmDialog.tsx");
  ok(/case "remote":/.test(files.settingsModal) && /RemoteAccessSettings/.test(files.settingsModal), "Settings Remote renders RemoteAccessSettings");
  ok(
    /remote-hero/.test(remoteUi) &&
      /type="password"/.test(remoteUi) &&
      /from "\.\/ConfirmDialog"/.test(remoteUi) &&
      /<ConfirmDialog\b/.test(remoteUi) &&
      /role="alertdialog"/.test(confirmDialogUi),
    "Remote UI has security hero, write-only secret inputs and shared ConfirmDialog alertdialog",
  );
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

  // P1-3: CLI/MCP binaries ship in packaged resources + packaged E2E asserts them.
  const builder = read("electron-builder.yml");
  ok(/extraResources:[\s\S]*from:\s*bin\s*\n\s*to:\s*bin/.test(builder), "electron-builder packages bin/** into resources/bin");
  const afterPack = read("scripts/after-pack.cjs");
  ok(/^afterPack:\s*scripts\/after-pack\.cjs\s*$/m.test(builder) && afterPack.includes("package.json") && afterPack.includes("resources") && !/extraResources:[\s\S]*from:\s*package\.json/.test(builder), "electron-builder afterPack ships resources/package.json for CLI --version without excluding it from app.asar");
  const pkgE2e = read("scripts/packaged-e2e.mjs");
  ok(/resources"/.test(pkgE2e) && /nook\.mjs/.test(pkgE2e) && /nook-mcp\.mjs/.test(pkgE2e), "packaged-e2e asserts packaged nook/nook-mcp binaries");
  ok(/--version/.test(pkgE2e) && /protocolVersion/.test(pkgE2e), "packaged-e2e runs nook --version and nook-mcp initialize");
  const cliMain = read("bin/nook.mjs");
  const mcpMain = read("bin/nook-mcp.mjs");
  ok(cliMain.includes("readPackageVersion") && mcpMain.includes("runMcpBridge") && mcpMain.includes("readPackageVersion"), "bin entrypoints are self-contained CLI/MCP resources");
  const helpBlock = (files.spec.match(/REMOTE_HELP_COMMANDS[\s\S]*?\];/) || [""])[0];
  ok(helpBlock.length > 0 && !/new_session|new <workspace>/.test(helpBlock), "REMOTE_HELP_COMMANDS does not advertise unsupported new_session");

  // 7. Platform shell / config root / window lifecycle / updater / detached IDE wiring
  // (PLAT-02, PLAT-03, PLAT-04, PLAT-05, PLAT-09, PLAT-10, PLAT-17, INT-07).
  {
    const piBinarySrc = read("electron/pi-binary.ts");
    const terminalSrc = read("electron/terminal.ts");
    const ideWorkbenchSrc = read("src/components/IdeWorkbench.tsx");
    const mainSrc = files.main;

    // PLAT-02: config root is stable and never derived from agent dir parent.
    ok(/PI_NOOK_CONFIG_DIR/.test(piBinarySrc) && /export function resolveConfigRoot/.test(piBinarySrc), "pi-binary exports config-root resolver honoring PI_NOOK_CONFIG_DIR");
    ok(/import \{[^}]*resolveConfigRoot[^}]*\} from "\.\/pi-binary\.ts"/.test(mainSrc), "main imports resolveConfigRoot");
    ok(/function inboxConfigRoot\(\): string \{\s*return resolveConfigRoot\(\);\s*\}/.test(mainSrc), "inboxConfigRoot returns stable resolveConfigRoot()");
    ok(!/path\.dirname\(getBaseAgentDir\(\)\)/.test(mainSrc), "main never derives config root from dirname(agentDir)");
    ok(/configDir: \(\) => inboxConfigRoot\(\)/.test(mainSrc) && /configRoot: \(\) => inboxConfigRoot\(\)/.test(mainSrc), "updater/stt/ide/local-api use inboxConfigRoot()");

    const pluginsSrc = read("electron/plugins.ts");
    const themesSrc = read("electron/themes.ts");
    const localesSrc = read("electron/locales.ts");
    const profilesSrc = read("electron/profiles.ts");
    for (const [label, source] of [
      ["plugins", pluginsSrc],
      ["themes", themesSrc],
      ["locales", localesSrc],
      ["profiles", profilesSrc],
      ["remote-config", files.config],
    ]) {
      ok(/import \{[^}]*resolveServiceConfigRoot[^}]*\} from "\.\/config-root\.ts"/.test(source), `${label} uses shared stable config-root resolver`);
      ok(!/path\.dirname\(path\.resolve\(String\(baseAgentDir/.test(source) && !/path\.dirname\(path\.resolve\(baseAgentDir/.test(source), `${label} never derives config root from dirname(baseAgentDir)`);
    }
    ok(/resolvePiNookConfigRoot/.test(read("electron/prefs.ts")) && /resolvePiNookConfigRoot/.test(read("electron/permissions.ts")), "prefs and permissions honor PI_NOOK_CONFIG_DIR via shared resolver");
    ok(/PI_NOOK_CONFIG_DIR/.test(read("agent/extensions/mcp-control.ts")) && /PI_NOOK_CONFIG_DIR/.test(read("agent/extensions/ui/verbose-log.ts")), "agent MCP/verbose extensions honor PI_NOOK_CONFIG_DIR");

    const piBinaryOut = path.join(tmp, "pi-binary.mjs");
    const prefsOut = path.join(tmp, "prefs-mod.mjs");
    const updaterOut = path.join(tmp, "updater-mod.mjs");
    const terminalOut = path.join(tmp, "terminal-mod.mjs");
    const configRootOut = path.join(tmp, "config-root-mod.mjs");
    const pluginsOut = path.join(tmp, "plugins-mod.mjs");
    await build({ entryPoints: ["electron/pi-binary.ts"], bundle: true, format: "esm", outfile: piBinaryOut, platform: "node" });
    await build({ entryPoints: ["electron/prefs.ts"], bundle: true, format: "esm", outfile: prefsOut, platform: "node" });
    await build({ entryPoints: ["electron/updater.ts"], bundle: true, format: "esm", outfile: updaterOut, platform: "node" });
    await build({ entryPoints: ["electron/terminal.ts"], bundle: true, format: "esm", outfile: terminalOut, platform: "node" });
    await build({ entryPoints: ["electron/config-root.ts"], bundle: true, format: "esm", outfile: configRootOut, platform: "node" });
    await build({ entryPoints: ["electron/plugins.ts"], bundle: true, format: "esm", outfile: pluginsOut, platform: "node" });
    const piBinary = await import(pathToFileURL(piBinaryOut).href);
    const prefsMod = await import(pathToFileURL(prefsOut).href);
    const updaterMod = await import(pathToFileURL(updaterOut).href);
    const terminalMod = await import(pathToFileURL(terminalOut).href);
    const configRootMod = await import(pathToFileURL(configRootOut).href);
    const pluginsMod = await import(pathToFileURL(pluginsOut).href);

    const savedEnv = {
      PI_NOOK_CONFIG_DIR: process.env.PI_NOOK_CONFIG_DIR,
      PI_NOOK_AGENT_DIR: process.env.PI_NOOK_AGENT_DIR,
      XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    };
    try {
      delete process.env.PI_NOOK_CONFIG_DIR;
      const xdg = path.join(tmp, "platform-xdg");
      const customWorkspace = path.join(tmp, "platform-workspace");
      const customAgentDir = path.join(customWorkspace, "agent");
      mkdirSync(customAgentDir, { recursive: true });
      process.env.XDG_CONFIG_HOME = xdg;
      process.env.PI_NOOK_AGENT_DIR = customAgentDir;
      ok(path.resolve(piBinary.resolveConfigRoot()) === path.resolve(xdg, "pi-nook"), "custom PI_NOOK_AGENT_DIR does not redirect config root: " + piBinary.resolveConfigRoot());
      ok(piBinary.resolveAgentDir({}) === customAgentDir, "resolveAgentDir still honors PI_NOOK_AGENT_DIR");
      const expectedStableRoot = path.resolve(xdg, "pi-nook");
      ok(path.resolve(configRootMod.resolveServiceConfigRoot(customAgentDir)) === expectedStableRoot, "custom agent dir resolves app stores under stable XDG config root");
      ok(path.resolve(configRootMod.resolveServiceConfigRoot(path.join(tmp, "legacy", "pi-nook", "agent"))) === path.resolve(tmp, "legacy", "pi-nook"), "canonical /pi-nook/agent layout keeps backward-compatible config root");
      ok(path.resolve(prefsMod.prefsFile()) === path.join(expectedStableRoot, "prefs.json"), "prefs.json lives under stable config root for custom agent dir");
      process.env.PI_NOOK_CONFIG_DIR = path.join(tmp, "platform-explicit-config");
      ok(path.resolve(piBinary.resolveConfigRoot()) === path.resolve(tmp, "platform-explicit-config"), "PI_NOOK_CONFIG_DIR overrides XDG config root");
      ok(path.resolve(prefsMod.prefsFile()) === path.join(path.resolve(tmp, "platform-explicit-config"), "prefs.json"), "prefs.json honors PI_NOOK_CONFIG_DIR");
      delete process.env.PI_NOOK_CONFIG_DIR;

      // Global stores must not write/chmod an arbitrary custom agent-dir parent.
      const projectParent = path.join(tmp, "platform-workspace");
      mkdirSync(projectParent, { recursive: true, mode: 0o755 });
      chmodSync(projectParent, 0o755);
      const pluginsRoot = path.resolve(pluginsMod.configRoot(customAgentDir));
      ok(pluginsRoot === expectedStableRoot, "plugins config root stays under stable config root for custom agent dir");
      const savedPlugin = pluginsMod.savePlugin(customAgentDir, { name: "Stable Root Probe" });
      ok(Boolean(savedPlugin?.plugin?.id), "plugin save succeeds with custom agent dir");
      const savedPluginId = savedPlugin.plugin.id;
      ok(existsSync(path.join(expectedStableRoot, "plugins", savedPluginId, "plugin.json")), "plugin manifest written under stable config root");
      ok(!existsSync(path.join(projectParent, "plugins.json")) && !existsSync(path.join(projectParent, "plugins")), "custom agent-dir parent receives no plugin store files");
      ok((statSync(projectParent).mode & 0o777) === 0o755, "custom agent-dir parent permissions are not chmodded to 0700");
      ok(path.resolve(configRootMod.resolveServiceConfigRoot(customAgentDir)) === expectedStableRoot, "custom config root stays stable after store writes");

      // Sibling <agentParent>/updates must survive updater startup force-cleanup.
      const siblingUpdates = path.join(customWorkspace, "updates");
      mkdirSync(siblingUpdates, { recursive: true });
      writeFileSync(path.join(siblingUpdates, "keep.txt"), "do not delete");
      const configUpdates = path.join(xdg, "pi-nook", "updates");
      mkdirSync(configUpdates, { recursive: true });
      writeFileSync(path.join(configUpdates, "stale.bin"), "stale");
      const updaterSvc = new updaterMod.UpdaterService({
        fetchImpl: async () => {
          throw new Error("unexpected fetch in remote-wiring eval");
        },
        platform: "linux",
        arch: "x64",
        currentVersion: "0.5.0",
        isPackaged: false,
        configDir: () => piBinary.resolveConfigRoot(),
        app: { relaunch: () => {}, exit: () => {}, quit: () => {} },
      });
      await updaterSvc.cleanupStaging({ force: true });
      ok(existsSync(path.join(siblingUpdates, "keep.txt")), "sibling <agentParent>/updates directory is untouched by updater cleanup");
      ok(!existsSync(path.join(configUpdates, "stale.bin")), "<configRoot>/updates is still cleaned");
    } finally {
      if (savedEnv.PI_NOOK_CONFIG_DIR === undefined) delete process.env.PI_NOOK_CONFIG_DIR;
      else process.env.PI_NOOK_CONFIG_DIR = savedEnv.PI_NOOK_CONFIG_DIR;
      if (savedEnv.PI_NOOK_AGENT_DIR === undefined) delete process.env.PI_NOOK_AGENT_DIR;
      else process.env.PI_NOOK_AGENT_DIR = savedEnv.PI_NOOK_AGENT_DIR;
      if (savedEnv.XDG_CONFIG_HOME === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = savedEnv.XDG_CONFIG_HOME;
    }

    // PLAT-03: Windows terminal shell resolution never falls back to POSIX bash.
    ok(/export function resolveTerminalShell\(/.test(terminalSrc), "terminal exports platform-injectable resolveTerminalShell");
    const winFallback = terminalMod.resolveTerminalShell("win32", {}, () => false);
    ok(winFallback.executable.toLowerCase() === "cmd.exe" && winFallback.args[0] === "/d" && !/bash/i.test(winFallback.executable), "win32 terminal fallback is cmd.exe /d (not bash): " + JSON.stringify(winFallback));
    const winComspec = terminalMod.resolveTerminalShell(
      "win32",
      { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
      (candidate) => candidate.toLowerCase() === "c:\\windows\\system32\\cmd.exe",
    );
    ok(winComspec.executable === "C:\\Windows\\System32\\cmd.exe" && winComspec.args[0] === "/d", "win32 prefers ComSpec cmd.exe with /d: " + JSON.stringify(winComspec));
    const winPwsh = terminalMod.resolveTerminalShell(
      "win32",
      { Path: "C:\\Tools", PATHEXT: ".COM;.EXE;.CMD" },
      (candidate) => candidate.toLowerCase().replace(/\\/g, "/") === "c:/tools/pwsh.exe",
    );
    ok(/pwsh\.exe$/i.test(winPwsh.executable) && winPwsh.args[0] === "-NoLogo", "win32 PATH+PATHEXT resolves pwsh.exe: " + JSON.stringify(winPwsh));
    const winBash = terminalMod.resolveTerminalShell(
      "win32",
      { PI_NOOK_TERMINAL_SHELL: "C:\\Program Files\\Git\\bin\\bash.exe" },
      (candidate) => candidate === "C:\\Program Files\\Git\\bin\\bash.exe",
    );
    ok(winBash.label === "bash.exe" && winBash.args[0] === "-l", "win32 explicit PI_NOOK_TERMINAL_SHELL is honored");
    const posixFallback = terminalMod.resolveTerminalShell("linux", {}, () => false);
    ok(posixFallback.executable === "bash" && posixFallback.args[0] === "-l", "POSIX terminal fallback remains bash -l");
    const posixBash = terminalMod.resolveTerminalShell("linux", { SHELL: "/bin/zsh" }, (candidate) => candidate === "/bin/bash" || candidate === "/bin/zsh");
    ok(posixBash.executable === "/bin/bash" && posixBash.args[0] === "-l", "POSIX keeps /bin/bash precedence");

    // PLAT-04: macOS gets role-based menu; other platforms stay menu-less.
    ok(/role: "appMenu"/.test(mainSrc) && /role: "editMenu"/.test(mainSrc) && /role: "windowMenu"/.test(mainSrc) && /Menu\.buildFromTemplate\(template\)/.test(mainSrc), "main builds macOS role menu (appMenu/editMenu/windowMenu)");
    ok(/process\.platform !== "darwin"[\s\S]{0,160}Menu\.setApplicationMenu\(null\)/.test(mainSrc), "non-darwin still sets application menu null");

    // PLAT-05: updater quit bypasses dirty-IDE beforeunload without disabling normal prompts.
    ok(/webContents\.on\("will-prevent-unload"/.test(mainSrc) && /isQuittingForUpdate\(\)\) event\.preventDefault\(\)/.test(mainSrc), "main allows unload during updater install/quit");
    ok(/quittingForUpdate = true;/.test(mainSrc) && /updaterService\?\.getState\(\)\.status === "installing"/.test(mainSrc), "updater quit shim and installing state set the unload override");

    // PLAT-09: detached IDE controls, guarded inline AI, broadcast events, initialFile reuse.
    ok(/ide-minimize-btn/.test(ideWorkbenchSrc) && /ide-maximize-btn/.test(ideWorkbenchSrc), "detached IDE header has minimize/maximize controls");
    ok(/window\.piDesktop\?\.window\?\.minimize\?\.\(\)/.test(ideWorkbenchSrc) && /window\.piDesktop\?\.window\?\.maximize\?\.\(\)/.test(ideWorkbenchSrc), "detached IDE controls call existing window.minimize/maximize API");
    ok(/function sendToRenderer\(channel: string, payload\?: unknown\): void \{[\s\S]*?broadcastToWindows\(channel, payload\);/.test(mainSrc), "sendToRenderer broadcasts to all app windows");
    ok(/ide:open-file/.test(mainSrc) && /ide:ui-ready/.test(mainSrc), "main wires detached IDE initialFile reuse events");
    ok(/onOpenFile/.test(files.preload) && /uiReady/.test(files.preload) && /uiReady: \(\)/.test(files.types) && /onOpenFile:/.test(files.types), "preload/types expose detached IDE open-file/ui-ready contract");
    ok(/rpc\.sendPrompt\?\.\(text\)/.test(files.entry) && !/rpc\.command\(\{ type: "prompt"/.test(files.entry), "detached inline AI uses guarded sendPrompt bridge (no raw rpc.command prompt)");
    ok(/rpc:send-prompt/.test(mainSrc) && /rpc:prompt-request/.test(mainSrc) && /rpc:prompt-response/.test(mainSrc), "main bridges detached inline AI through main-window sendPrompt");
    ok(/sendPrompt: \(text: string\)/.test(files.preload) && /onPromptRequest/.test(files.preload) && /respondPromptRequest/.test(files.preload), "preload exposes prompt-request bridge");
    ok(/sendPrompt: \(text: string\)/.test(files.types) && /onPromptRequest/.test(files.types) && /respondPromptRequest/.test(files.types), "types declare prompt-request bridge");
    ok(/onOpenRequest/.test(files.preload) && /onOpenRequest\?:/.test(files.types), "preload/types expose app open-request event");
    ok(/IS_DETACHED_IDE_ROUTE/.test(files.entry) && /attachMainWindowListeners/.test(files.entry), "detached renderer skips main-window store listeners");

    // PLAT-10: lifecycle argv / open-file / open-url wiring and safe argv parser.
    ok(/app\.on\("second-instance", \(_event, commandLine, workingDirectory\)/.test(mainSrc), "second-instance handler captures commandLine + workingDirectory");
    ok(/app\.on\("open-file"/.test(mainSrc) && /app\.on\("open-url"/.test(mainSrc), "macOS open-file/open-url listeners wired");
    ok(/parseLaunchOpenRequest/.test(mainSrc) && /parseRendererOpenRequest\(process\.argv/.test(mainSrc), "initial process.argv open request is parsed");
    const launchDir = path.join(tmp, "launch-workspace");
    const launchFile = path.join(launchDir, "src", "a.ts");
    mkdirSync(path.dirname(launchFile), { recursive: true });
    writeFileSync(launchFile, "export const a = 1;\n");
    const launchWsReq = piBinary.parseLaunchOpenRequest(["/usr/bin/electron", "--no-sandbox", launchDir], { cwd: tmp, skipPaths: ["/usr/bin/electron"] });
    ok(launchWsReq && launchWsReq.kind === "workspace" && path.resolve(launchWsReq.path) === path.resolve(launchDir), "argv parser opens workspace directory");
    const launchFileReq = piBinary.parseLaunchOpenRequest(["--remote-debugging-port=0", launchFile], { cwd: tmp });
    ok(launchFileReq && launchFileReq.kind === "file" && path.resolve(launchFileReq.path) === path.resolve(launchFile) && launchFileReq.filePath === "a.ts", "argv parser resolves file open request");
    const launchFileUrlReq = piBinary.parseLaunchOpenRequest([pathToFileURL(launchFile).href], { cwd: tmp });
    ok(launchFileUrlReq && launchFileUrlReq.kind === "file" && path.resolve(launchFileUrlReq.path) === path.resolve(launchFile), "argv parser accepts file:// deep links");
    const launchSchemeReq = piBinary.parseLaunchOpenRequest([`pi-nook://open?path=${encodeURIComponent(launchDir)}`], { cwd: tmp });
    ok(launchSchemeReq && launchSchemeReq.kind === "workspace" && path.resolve(launchSchemeReq.path) === path.resolve(launchDir), "argv parser accepts pi-nook:// open links");
    ok(piBinary.parseLaunchOpenRequest(["/usr/bin/electron", launchDir], { cwd: tmp, skipPaths: [launchDir] }) === null, "argv parser skips executable/app path");
    ok(piBinary.parseLaunchOpenRequest(["--no-sandbox", "/does/not/exist"], { cwd: tmp }) === null, "argv parser ignores missing paths");

    // PLAT-17: restored window bounds clamp / recenter across display changes.
    ok(/export function clampWindowBoundsToDisplays/.test(read("electron/prefs.ts")), "prefs exports display bounds clamp helper");
    const primary = { x: 0, y: 0, width: 1920, height: 1080 };
    const secondary = { x: 1920, y: 0, width: 1920, height: 1080 };
    const inside = prefsMod.clampWindowBoundsToDisplays({ x: 100, y: 100, width: 1200, height: 800 }, [primary, secondary], primary);
    ok(inside.x === 100 && inside.y === 100 && inside.width === 1200 && inside.height === 800, "valid saved bounds are preserved");
    const offscreen = prefsMod.clampWindowBoundsToDisplays({ x: 5000, y: 3000, width: 1200, height: 800 }, [primary], primary);
    ok(offscreen.x === 360 && offscreen.y === 140, "offscreen bounds recenter on primary display: " + JSON.stringify(offscreen));
    const partial = prefsMod.clampWindowBoundsToDisplays({ x: -500, y: -200, width: 1200, height: 800 }, [primary], primary);
    ok(partial.x === 0 && partial.y === 0 && partial.width === 1200 && partial.height === 800, "partially offscreen bounds clamp into work area: " + JSON.stringify(partial));
    const oversized = prefsMod.clampWindowBoundsToDisplays({ x: 0, y: 0, width: 3000, height: 2000 }, [primary], primary);
    ok(oversized.width === 1920 && oversized.height === 1080 && oversized.x === 0 && oversized.y === 0, "oversized bounds clamp to work area: " + JSON.stringify(oversized));
    const noScreen = prefsMod.clampWindowBoundsToDisplays({ x: 100, y: 100, width: 1200, height: 800, maximized: true }, [], null);
    ok(noScreen.x === undefined && noScreen.y === undefined && noScreen.maximized === true, "without display data position is dropped and maximized kept");
    ok(/resolvedInitialBounds\(prefs\)/.test(mainSrc) && /clampWindowBoundsToDisplays\(prefs\.windowBounds/.test(mainSrc), "main clamps restored bounds after app ready");

    // INT-07: bridge credential rotation stops pooled RPCs holding stale bridge env.
    ok(/bridgeEpoch/.test(mainSrc) && /bridgeEpoch \+= 1/.test(mainSrc), "main tracks bridge rotation epoch");
    ok(/async function stopPooledRpcsWithStaleBridges/.test(mainSrc) && /entry\.bridgeEpoch !== bridgeEpoch/.test(mainSrc), "main stops pooled RPCs with stale bridge env");
    ok(/await stopPooledRpcsWithStaleBridges\(\);/.test(mainSrc), "profile switch/rollback invokes stale bridge RPC cleanup");
    ok(/profileId\?: string;[^\n]*bridgeEpoch\?: number/.test(mainSrc) || /bridgeEpoch\?: number/.test(mainSrc), "pool entries carry bridgeEpoch");
  }

  console.log(`remote-wiring: ${checks} checks passed`);
} catch (error) {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

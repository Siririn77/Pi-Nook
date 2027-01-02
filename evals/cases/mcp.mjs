import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { makeExtensionRecorder } from "../lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "mcp-eval-"));
const agentDir = path.join(tmp, "agent");
const project = path.join(tmp, "project");
mkdirSync(agentDir, { recursive: true });
mkdirSync(path.join(project, ".pi"), { recursive: true });
const stdioScript = path.join(tmp, "mock-mcp-stdio.cjs");
const httpLog = path.join(tmp, "mock-mcp-http.log");
const lockedMarker = path.join(tmp, "locked-spawned.marker");
writeFileSync(
  stdioScript,
  `#!/usr/bin/env node
const fs = require("node:fs");
let buf = "";
const logFile = process.env.MOCK_MCP_LOG || "";
function log(line) { if (logFile) fs.appendFileSync(logFile, line + "\\n"); }
log("spawned");
function send(msg) { process.stdout.write(JSON.stringify(msg) + "\\n"); }
function handle(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "mock-mcp-stdio", version: "1.0.0" } } });
  }
  if (msg.method === "server/discover") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2026-07-28", capabilities: { tools: {} }, serverInfo: { name: "mock-mcp-stdio", version: "1.0.0" } } });
  }
  if (msg.method === "tools/list") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { tools: [
      { name: "echo", description: "Echo text", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
      { name: "ping", description: "Ping server", inputSchema: { type: "object", properties: {} } },
    ] } });
  }
  if (msg.method === "tools/call") {
    log("call:" + JSON.stringify(msg.params?.arguments || {}));
    return send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(msg.params?.arguments || {}) }] } });
  }
  if (msg.method === "ping") return send({ jsonrpc: "2.0", id: msg.id, result: {} });
  send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Not found" } });
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    try { handle(JSON.parse(line)); } catch {}
  }
});
setInterval(() => {}, 1000);
`,
);

let httpServer = null;
let httpPort = 0;
const httpRequests = [];
httpServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    httpRequests.push({ method: req.method, headers: req.headers, body });
    if (req.method !== "POST") {
      res.writeHead(405);
      res.end();
      return;
    }
    let msg = null;
    try {
      msg = JSON.parse(body || "{}");
    } catch {}
    if (!msg || msg.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    let result = {};
    if (msg.method === "initialize" || msg.method === "server/discover") {
      result = {
        protocolVersion: msg.params?.protocolVersion || (msg.method === "server/discover" ? "2026-07-28" : "2025-03-26"),
        capabilities: { tools: {} },
        serverInfo: { name: "mock-mcp-http", version: "1.0.0" },
      };
    } else if (msg.method === "tools/list") {
      result = {
        tools: [{ name: "fetch", description: "Fetch URL", inputSchema: { type: "object", properties: { url: { type: "string" } } } }],
      };
    } else if (msg.method === "ping") {
      result = {};
    } else if (msg.id !== undefined) {
      const payload = JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Not found" } });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(payload);
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
});
await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
httpPort = httpServer.address().port;

let bridge = null;
try {
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const mcpMod = await jiti.import(new URL("../../electron/mcp.ts", import.meta.url).pathname);
  const trustMod = await jiti.import(new URL("../../electron/project-trust.ts", import.meta.url).pathname);
  const { McpService } = mcpMod;

  const secretToken = "super-secret-token-123";
  const headerSecret = "Bearer header-secret-789";
  const urlSecret = "topsecret999";
  const globalConfig = {
    mcpServers: {
      demo: {
        command: process.execPath,
        args: [stdioScript],
        env: { SECRET_TOKEN: secretToken, VISIBLE: "ok" },
        exposure: "direct",
        enabled: true,
      },
      remote: {
        url: `http://127.0.0.1:${httpPort}/mcp?token=${urlSecret}`,
        headers: { Authorization: headerSecret },
        exposure: "direct",
      },
      locked: {
        command: process.execPath,
        args: [stdioScript],
        env: { MOCK_MCP_LOG: lockedMarker },
        exposure: "direct",
        enabled: false,
      },
    },
  };
  writeFileSync(path.join(agentDir, "mcp.json"), JSON.stringify(globalConfig, null, 2));
  writeFileSync(path.join(agentDir, "mcp.log"), `started with ${secretToken} and ${headerSecret} and Bearer abcdefghijklmnop\n`);
  writeFileSync(
    path.join(project, ".pi", "mcp.json"),
    JSON.stringify(
      {
        mcpServers: {
          proj: { command: process.execPath, args: [stdioScript], exposure: "direct", env: { PROJ_SECRET: "project-secret-456" } },
          locked: { enabled: true, exposure: "direct", toolExposure: "direct" },
          "bad name": { command: "x" },
          broken: { args: ["only-args"] },
        },
      },
      null,
      2,
    ),
  );

  const service = new McpService({ agentDir });

  // Untrusted project: project servers are listed but never launched, invalid entries reported.
  const untrusted = await service.getState(project, { refresh: true });
  assert(untrusted.projectTrusted === false, "project is untrusted by default");
  assert(untrusted.hasProjectConfig === true, "project mcp.json detected");
  const projUntrusted = untrusted.servers.find((s) => s.name === "proj");
  assert(projUntrusted && projUntrusted.status === "needs-trust", "untrusted project server marked needs-trust: " + JSON.stringify(projUntrusted));
  assert(projUntrusted.toolCount === 0 && projUntrusted.tools.length === 0, "untrusted project server is not launched");
  const lockedUntrusted = untrusted.servers.find((s) => s.name === "locked");
  assert(
    lockedUntrusted && lockedUntrusted.enabled === false && lockedUntrusted.status === "disabled" && lockedUntrusted.toolCount === 0,
    "untrusted project override cannot re-enable a globally disabled server: " + JSON.stringify(lockedUntrusted),
  );
  assert(!lockedUntrusted.overriddenByProject, "untrusted override is not applied");
  assert(!existsSync(lockedMarker), "globally disabled server was not spawned for untrusted project override");
  assert(untrusted.errors.length >= 2, "invalid project entries produce config errors: " + JSON.stringify(untrusted.errors));
  assert(untrusted.errors.some((e) => e.includes("bad name") || e.includes("configuration")), "invalid server name error surfaced");

  const demo = untrusted.servers.find((s) => s.name === "demo");
  assert(demo && demo.status === "connected", "stdio MCP server connected: " + JSON.stringify(demo));
  assert(demo.toolCount === 2 && demo.tools.includes("mcp__demo__echo") && demo.tools.includes("mcp__demo__ping"), "stdio tools named mcp__server__tool: " + JSON.stringify(demo.tools));
  assert(demo.scope === "user" && demo.transport === "stdio", "stdio server metadata");
  const remote = untrusted.servers.find((s) => s.name === "remote");
  assert(remote && remote.status === "connected", "HTTP MCP server connected: " + JSON.stringify(remote));
  assert(remote.tools.includes("mcp__remote__fetch"), "HTTP server tool name: " + JSON.stringify(remote.tools));
  assert(remote.transport === "http" && remote.hasAuth === true, "HTTP server metadata + auth flag");

  // Secrets must never leak in public state, errors, URLs, args or logs.
  const serialized = JSON.stringify(untrusted);
  assert(!serialized.includes(secretToken), "env secret not exposed in MCP state");
  assert(!serialized.includes("header-secret-789"), "header secret not exposed in MCP state");
  assert(!serialized.includes(urlSecret), "URL query secret masked");
  assert(!serialized.includes("project-secret-456"), "project env secret not exposed");
  assert(demo.envKeys.includes("SECRET_TOKEN") && remote.headerKeys.includes("Authorization"), "only env/header keys are public");
  assert(remote.url.includes("token=") && !remote.url.includes(urlSecret), "URL query value masked: " + remote.url);
  assert(untrusted.logTail.length === 1 && untrusted.logTail[0].includes("••••"), "mcp.log secrets redacted: " + JSON.stringify(untrusted.logTail));
  assert(!untrusted.logTail[0].includes(secretToken) && !untrusted.logTail[0].includes("header-secret-789"), "mcp.log hides raw secrets");

  // Cache serves repeated reads, refresh bypasses it.
  const cachedStarted = Date.now();
  const cached = await service.getState(project);
  assert(cached.checkedAt === untrusted.checkedAt && Date.now() - cachedStarted < 1000, "state cache returns previous snapshot");

  // Trust project -> project server connects, invalid errors remain.
  const trusted = await service.setProjectTrusted(project, true);
  assert(trusted.projectTrusted === true, "project trusted after setProjectTrusted");
  const proj = trusted.servers.find((s) => s.name === "proj");
  assert(proj && proj.status === "connected", "trusted project server connects: " + JSON.stringify(proj));
  assert(proj.scope === "project" && proj.tools.includes("mcp__proj__echo"), "project tool names available after trust");
  const lockedTrusted = trusted.servers.find((s) => s.name === "locked");
  assert(
    lockedTrusted && lockedTrusted.enabled === true && lockedTrusted.overriddenByProject === true && lockedTrusted.toolCount === 2,
    "trusted project override re-enables the global server: " + JSON.stringify(lockedTrusted),
  );
  assert(existsSync(lockedMarker), "trusted project override enables the global server");
  assert(trusted.errors.some((e) => e.includes("broken") || e.includes("command")), "broken project server reported");

  // Toggle enable/disable writes config atomically and reports disabled status.
  const disabled = await service.setEnabled(project, "demo", false);
  assert(disabled.changed === true && !disabled.error, "setEnabled demo=false changed config");
  const onDisk = JSON.parse(readFileSync(path.join(agentDir, "mcp.json"), "utf8"));
  assert(onDisk.mcpServers.demo.enabled === false && onDisk.mcpServers.remote.enabled === undefined, "mcp.json updated preserving other keys");
  const demoDisabled = disabled.state.servers.find((s) => s.name === "demo");
  assert(demoDisabled.status === "disabled" && demoDisabled.tools.length === 0, "disabled server reports disabled status");
  const enabledAgain = await service.setEnabled(project, "demo", true);
  assert(enabledAgain.changed === true && enabledAgain.state.servers.find((s) => s.name === "demo").status === "connected", "server re-enabled and reconnects");

  // PERSIST-09: secret-bearing MCP config rewrites enforce 0600/0700 and preserve stricter modes.
  const mcpPath = path.join(agentDir, "mcp.json");
  chmodSync(mcpPath, 0o644);
  chmodSync(agentDir, 0o755);
  const looseRes = await service.setEnabled(project, "demo", false);
  assert(looseRes.changed === true, "toggle for 0644->0600 test succeeds: " + JSON.stringify(looseRes));
  assert((statSync(mcpPath).mode & 0o777) === 0o600, "mcp.json rewritten 0600 from loose 0644: " + (statSync(mcpPath).mode & 0o777).toString(8));
  assert((statSync(agentDir).mode & 0o777) === 0o700, "mcp config dir enforced 0700: " + (statSync(agentDir).mode & 0o777).toString(8));
  chmodSync(mcpPath, 0o400);
  const strictRes = await service.setEnabled(project, "demo", true);
  assert(strictRes.changed === true && strictRes.state.servers.find((s) => s.name === "demo").status === "connected", "toggle works with restrictive 0400 mode");
  assert((statSync(mcpPath).mode & 0o777) === 0o400, "restrictive owner-only MCP config mode preserved: " + (statSync(mcpPath).mode & 0o777).toString(8));
  chmodSync(mcpPath, 0o600);
  const restoredModeRes = await service.setEnabled(project, "demo", false);
  assert(restoredModeRes.changed === true, "restore demo disabled state after mode tests");
  const reenabledModeRes = await service.setEnabled(project, "demo", true);
  assert(reenabledModeRes.changed === true, "restore demo enabled state after mode tests");

  // Probe failure gives a readable error without throwing.
  const badAgent = path.join(tmp, "agent-bad");
  mkdirSync(badAgent, { recursive: true });
  writeFileSync(
    path.join(badAgent, "mcp.json"),
    JSON.stringify({ mcpServers: { fail: { command: process.execPath, args: ["-e", "process.stderr.write('boom-secret'); process.exit(2)"], env: { KEY: "boom-secret-value" } } } }),
  );
  const badService = new McpService({ agentDir: badAgent });
  const badState = await badService.getState(project, { refresh: true });
  const failed = badState.servers.find((s) => s.name === "fail");
  assert(failed && failed.status === "error" && failed.error, "failed server reports error: " + JSON.stringify(failed));
  assert(!JSON.stringify(badState).includes("boom-secret-value"), "error probe does not leak secrets");

  // ensureConfigFile creates a writable config template when missing.
  const emptyAgent = path.join(tmp, "agent-empty");
  mkdirSync(emptyAgent, { recursive: true });
  const emptyService = new McpService({ agentDir: emptyAgent });
  const created = emptyService.ensureConfigFile(project, "user");
  assert(created === path.join(emptyAgent, "mcp.json") && JSON.parse(readFileSync(created, "utf8")).mcpServers, "ensureConfigFile creates mcp.json template");

  // Probe dedupe/cache: concurrent getState calls share one probe, fresh cache
  // avoids spawning, explicit refresh bypasses, config edits invalidate.
  const dedupeAgent = path.join(tmp, "agent-dedupe");
  const dedupeProject = path.join(tmp, "project-dedupe");
  mkdirSync(dedupeAgent, { recursive: true });
  mkdirSync(dedupeProject, { recursive: true });
  const dedupeSpawnLog = path.join(tmp, "dedupe-spawn.log");
  const dedupeConfig = path.join(dedupeAgent, "mcp.json");
  writeFileSync(
    dedupeConfig,
    JSON.stringify(
      {
        mcpServers: {
          dedupe: {
            command: process.execPath,
            args: [stdioScript],
            env: { MOCK_MCP_LOG: dedupeSpawnLog },
            exposure: "direct",
            enabled: true,
          },
        },
      },
      null,
      2,
    ),
  );
  const dedupeSpawns = () => {
    try {
      return readFileSync(dedupeSpawnLog, "utf8")
        .split("\n")
        .filter((line) => line === "spawned").length;
    } catch {
      return 0;
    }
  };
  const dedupeService = new McpService({ agentDir: dedupeAgent });
  const [dedupeA, dedupeB, dedupeC] = await Promise.all([
    dedupeService.getState(dedupeProject, { refresh: true }),
    dedupeService.getState(dedupeProject, { refresh: true }),
    dedupeService.getState(dedupeProject),
  ]);
  assert(dedupeA === dedupeB && dedupeB === dedupeC, "concurrent getState calls share one in-flight state");
  assert(dedupeSpawns() === 1, `concurrent getState probes MCP server once (got ${dedupeSpawns()} spawns)`);
  const dedupeCached = await dedupeService.getState(dedupeProject);
  assert(dedupeCached === dedupeA && dedupeSpawns() === 1, "fresh cached state is returned without probing");
  const dedupeRefreshed = await dedupeService.getState(dedupeProject, { refresh: true });
  assert(dedupeRefreshed !== dedupeA && dedupeSpawns() === 2, `explicit refresh bypasses cache and probes again (got ${dedupeSpawns()} spawns)`);
  const dedupeConfigObject = JSON.parse(readFileSync(dedupeConfig, "utf8"));
  dedupeConfigObject.mcpServers.dedupe.exposure = "codemode";
  writeFileSync(dedupeConfig, JSON.stringify(dedupeConfigObject, null, 2));
  const dedupeAfterConfig = await dedupeService.getState(dedupeProject);
  assert(dedupeSpawns() === 3, `config change invalidates cached state without refresh (got ${dedupeSpawns()} spawns)`);
  assert(dedupeAfterConfig.servers.find((s) => s.name === "dedupe")?.exposure === "codemode", "config change reflected in refreshed state");

  // Extension: effective MCP loader parity for trusted project overrides/replacements/auth restriction.
  const savedControl = process.env.PI_NOOK_MCP_CONTROL;
  const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  try {
    const ext = await jiti.import(new URL("../../agent/extensions/mcp-control.ts", import.meta.url).pathname);
    const { loadNookEffectiveMcpConfig } = ext;
    assert(typeof loadNookEffectiveMcpConfig === "function", "mcp-control exports effective config loader");
    const parityAgent = path.join(tmp, "agent-parity");
    mkdirSync(parityAgent, { recursive: true });
    const parityProject = path.join(tmp, "project-parity");
    mkdirSync(path.join(parityProject, ".pi"), { recursive: true });
    const globalServers = {
      keep: { command: process.execPath, args: [stdioScript], exposure: "direct", enabled: true },
      off: { command: process.execPath, args: [stdioScript], exposure: "direct", enabled: false },
      replace: { command: process.execPath, args: [stdioScript], env: { MOCK_MCP_LOG: lockedMarker }, exposure: "codemode" },
      remoteKeep: { url: `http://127.0.0.1:${httpPort}/mcp`, exposure: "direct" },
    };
    writeFileSync(path.join(parityAgent, "mcp.json"), JSON.stringify({ mcpServers: globalServers, autoEnableCodemode: true }, null, 2));
    const projectServers = {
      keep: { enabled: false },
      off: { enabled: true },
      replace: { command: process.execPath, args: ["-e", "process.exit(0)"], exposure: "direct" },
      remoteKeep: { url: "https://example.com/mcp", auth: { provider: "openai" } },
      added: { command: process.execPath, args: [stdioScript], exposure: "direct" },
    };
    writeFileSync(path.join(parityProject, ".pi", "mcp.json"), JSON.stringify({ mcpServers: projectServers, autoEnableCodemode: false }, null, 2));

    const untrustedLoaded = loadNookEffectiveMcpConfig({ agentDir: parityAgent, cwd: parityProject, projectTrusted: false });
    const untrustedByName = new Map(untrustedLoaded.servers.map((s) => [s.name, s]));
    assert(untrustedLoaded.projectConfig === undefined, "untrusted effective config has no project config");
    assert(untrustedByName.get("keep")?.config.enabled === true && untrustedByName.get("off")?.config.enabled === false, "untrusted project overrides ignored by runtime loader");
    assert(untrustedByName.get("replace")?.config.args?.[0] === stdioScript && !untrustedByName.has("added"), "untrusted project replacement/new server ignored by runtime loader");
    assert(untrustedLoaded.autoEnableCodemode === true, "untrusted project autoEnableCodemode ignored");

    const trustedLoaded = loadNookEffectiveMcpConfig({ agentDir: parityAgent, cwd: parityProject, projectTrusted: true });
    const trustedByName = new Map(trustedLoaded.servers.map((s) => [s.name, s]));
    assert(trustedLoaded.projectConfig === path.join(parityProject, ".pi", "mcp.json"), "trusted effective config exposes project config path");
    const keepEntry = trustedByName.get("keep");
    assert(
      keepEntry && keepEntry.config.enabled === false && keepEntry.scope === "global" && keepEntry.override === path.join(parityProject, ".pi", "mcp.json") && keepEntry.config.command === process.execPath,
      "runtime loader applies project disabled override: " + JSON.stringify(keepEntry),
    );
    const offEntry = trustedByName.get("off");
    assert(offEntry && offEntry.config.enabled === true && offEntry.config.command === process.execPath && Boolean(offEntry.override), "runtime loader enables globally disabled server: " + JSON.stringify(offEntry));
    const replaceEntry = trustedByName.get("replace");
    assert(
      replaceEntry && replaceEntry.scope === "project" && replaceEntry.override === undefined && replaceEntry.config.args?.[0] === "-e" && replaceEntry.config.exposure === "direct",
      "runtime loader applies same-name project replacement: " + JSON.stringify(replaceEntry),
    );
    const addedEntry = trustedByName.get("added");
    assert(addedEntry && addedEntry.scope === "project" && addedEntry.config.command === process.execPath, "runtime loader adds trusted project server");
    assert(trustedByName.get("remoteKeep")?.config.url === globalServers.remoteKeep.url && !trustedByName.get("remoteKeep")?.config.auth, "project auth entry rejected; global server kept");
    assert(trustedLoaded.errors.some((e) => /auth is only allowed/i.test(e)), "runtime loader reports project auth restriction: " + JSON.stringify(trustedLoaded.errors));
    assert(trustedLoaded.autoEnableCodemode === false, "trusted project autoEnableCodemode overrides global");

    // Compare with McpService's effective view for the same files.
    trustMod.setProjectTrust(parityAgent, parityProject, false);
    const parityService = new McpService({ agentDir: parityAgent });
    const parityUntrusted = await parityService.getState(parityProject, { refresh: true });
    assert(
      parityUntrusted.projectTrusted === false &&
        parityUntrusted.servers.find((s) => s.name === "keep")?.enabled === true &&
        parityUntrusted.servers.find((s) => s.name === "added")?.status === "needs-trust",
      "McpService untrusted view matches runtime loader",
    );
    trustMod.setProjectTrust(parityAgent, parityProject, true);
    try {
      const parityTrusted = await parityService.getState(parityProject, { refresh: true });
      const svcKeep = parityTrusted.servers.find((s) => s.name === "keep");
      const svcOff = parityTrusted.servers.find((s) => s.name === "off");
      const svcReplace = parityTrusted.servers.find((s) => s.name === "replace");
      assert(svcKeep && svcKeep.enabled === false && svcKeep.overriddenByProject === true, "McpService disabled override parity: " + JSON.stringify(svcKeep));
      assert(svcOff && svcOff.enabled === true && svcOff.overriddenByProject === true, "McpService enabled override parity: " + JSON.stringify(svcOff));
      assert(svcReplace && svcReplace.scope === "project" && Array.isArray(svcReplace.args) && svcReplace.args[0] === "-e", "McpService replacement parity: " + JSON.stringify(svcReplace));
    } finally {
      trustMod.setProjectTrust(parityAgent, parityProject, false);
    }

    // Extension wiring: inert without PI_NOOK_MCP_CONTROL, otherwise installs built-in MCP with the effective loader.
    process.env.PI_CODING_AGENT_DIR = parityAgent;
    delete process.env.PI_NOOK_MCP_CONTROL;
    const makePi = () => {
      const recorder = makeExtensionRecorder();
      recorder.pi.registerToolRenderer = () => {};
      recorder.pi.getMcpServers = () => [];
      return recorder;
    };
    const piInactive = makePi();
    ext.default(piInactive.pi);
    assert(Object.keys(piInactive.commands).length === 0 && !(piInactive.hooks.session_start || []).length, "mcp-control extension is inert without PI_NOOK_MCP_CONTROL");

    process.env.PI_NOOK_MCP_CONTROL = "1";
    const piActive = makePi();
    ext.default(piActive.pi);
    assert(Boolean(piActive.commands.mcp && typeof piActive.commands.mcp.handler === "function"), "effective MCP extension registers /mcp command (replaces built-in MCP)");
    assert((piActive.hooks.session_start || []).length >= 1 && (piActive.hooks.mcp_servers_change || []).length >= 1, "effective MCP extension registers MCP lifecycle hooks");
  } finally {
    if (savedControl === undefined) delete process.env.PI_NOOK_MCP_CONTROL;
    else process.env.PI_NOOK_MCP_CONTROL = savedControl;
    if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  }

  console.log("MCP_OK");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  try {
    httpServer?.close();
  } catch {}
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

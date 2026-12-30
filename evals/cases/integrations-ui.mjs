import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sendPrompt,
  sleep,
  startMockProvider,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish, failures } = createReporter("integrations-ui");
const temp = makeTempEnv("pi-nook-integrations-");
const logs = [];
let mock;
let app;

try {
  const workspace = temp.workspace;
  const agentDir = temp.agentDir;
  const secretToken = "super-secret-token-123";
  writeFileSync(path.join(workspace, "app.ts"), 'const x: number = "bad";\nfunction hello() { return x; }\n');

  // Mock MCP stdio server (used by both global and project servers).
  const mcpScript = path.join(temp.tmp, "mock-mcp-stdio.cjs");
  writeFileSync(
    mcpScript,
    `#!/usr/bin/env node
let buf = "";
function send(msg) { process.stdout.write(JSON.stringify(msg) + "\\n"); }
function handle(msg) {
  if (!msg || typeof msg !== "object" || msg.id === undefined) return;
  if (msg.method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "mock-mcp-ui", version: "1.0.0" } } });
  if (msg.method === "server/discover") return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2026-07-28", capabilities: { tools: {} }, serverInfo: { name: "mock-mcp-ui", version: "1.0.0" } } });
  if (msg.method === "tools/list") return send({ jsonrpc: "2.0", id: msg.id, result: { tools: [
    { name: "echo", description: "Echo text", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
    { name: "ping", description: "Ping server", inputSchema: { type: "object", properties: {} } },
  ] } });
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

  // Mock LSP server: publishes one error + one warning for every opened TS file.
  const lspScript = path.join(temp.tmp, "mock-lsp.cjs");
  writeFileSync(
    lspScript,
    `#!/usr/bin/env node
let buffer = Buffer.alloc(0);
function send(msg) {
  const payload = Buffer.from(JSON.stringify(msg), "utf8");
  process.stdout.write("Content-Length: " + payload.length + "\\r\\n\\r\\n");
  process.stdout.write(payload);
}
function publish(uri, changed) {
  const diagnostics = changed
    ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, severity: 1, code: 2322, source: "mock", message: "Changed type error" }]
    : [
        { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, severity: 1, code: 2322, source: "mock", message: "Type error demo" },
        { range: { start: { line: 1, character: 2 }, end: { line: 1, character: 8 } }, severity: 2, code: "unused", source: "mock", message: "Unused variable" },
      ];
  send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics } });
}
function handle(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.id !== undefined && typeof msg.method !== "string") return;
  const method = msg.method;
  if (method === "initialize") return send({ jsonrpc: "2.0", id: msg.id, result: { capabilities: { textDocumentSync: 1, hoverProvider: true }, serverInfo: { name: "mock-lsp-ui", version: "1.0.0" } } });
  if (method === "textDocument/didOpen") { publish(msg.params?.textDocument?.uri, false); return; }
  if (method === "textDocument/didChange") { publish(msg.params?.textDocument?.uri, true); return; }
  if (method === "initialized" || method === "textDocument/didClose") return;
  if (method === "shutdown") return send({ jsonrpc: "2.0", id: msg.id, result: null });
  if (method === "exit") return process.exit(0);
  if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Not found" } });
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const headerEnd = buffer.indexOf("\\r\\n\\r\\n");
    if (headerEnd < 0) return;
    const header = buffer.subarray(0, headerEnd).toString("ascii");
    const match = /content-length:\\s*(\\d+)/i.exec(header);
    if (!match) { buffer = buffer.subarray(headerEnd + 4); continue; }
    const length = Number(match[1]);
    const total = headerEnd + 4 + length;
    if (buffer.length < total) return;
    const body = buffer.subarray(headerEnd + 4, total).toString("utf8");
    buffer = buffer.subarray(total);
    try { handle(JSON.parse(body)); } catch {}
  }
});
setInterval(() => {}, 1000);
`,
  );

  // Global MCP server with a secret env value, project MCP server gated by trust.
  writeFileSync(
    path.join(agentDir, "mcp.json"),
    JSON.stringify(
      {
        mcpServers: {
          demo: { command: process.execPath, args: [mcpScript], env: { API_TOKEN: secretToken }, exposure: "direct" },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(path.join(agentDir, "mcp.log"), `started with ${secretToken}\n`);
  mkdirSync(path.join(workspace, ".pi"), { recursive: true });
  writeFileSync(
    path.join(workspace, ".pi", "mcp.json"),
    JSON.stringify({ mcpServers: { projsrv: { command: process.execPath, args: [mcpScript], exposure: "direct", env: { PROJ_SECRET: "project-secret-456" } } } }, null, 2),
  );

  // LSP configs: global mock server + project LSP server gated by trust.
  writeFileSync(
    path.join(agentDir, "lsp.json"),
    JSON.stringify({ autoDetect: false, servers: { mock: { command: process.execPath, args: [lspScript], extensions: [".ts", ".tsx"] } } }, null, 2),
  );
  writeFileSync(
    path.join(workspace, ".pi", "lsp.json"),
    JSON.stringify({ servers: { projmock: { command: process.execPath, args: [lspScript], extensions: [".go"] } } }, null, 2),
  );

  // User skill + project skill (gated by trust).
  mkdirSync(path.join(agentDir, "skills", "ui-skill"), { recursive: true });
  writeFileSync(
    path.join(agentDir, "skills", "ui-skill", "SKILL.md"),
    ["---", "name: ui-skill", "description: User skill visible in the UI modal", "license: MIT", "---", "# UI skill", "UI skill body text."].join("\n"),
  );
  mkdirSync(path.join(workspace, ".pi", "skills", "proj-skill"), { recursive: true });
  writeFileSync(
    path.join(workspace, ".pi", "skills", "proj-skill", "SKILL.md"),
    ["---", "name: proj-skill", "description: Project skill gated by trust", "---", "Project skill body."].join("\n"),
  );

  mock = await startMockProvider(({ res, payload, record, helpers }) => {
    if (/CHECK_LSP/.test(record.lastUserText)) {
      const lastRole = record.messages[record.messages.length - 1]?.role || "";
      if (lastRole === "tool") {
        helpers.sendText(res, payload, "LSP_CHECK_DONE", { delayMs: 20 });
      } else {
        helpers.sendToolCall(res, payload, "write", { path: "app.ts", content: 'const x: number = "bad";\n// changed by agent\n' });
      }
      return;
    }
    helpers.sendText(res, payload, "MOCK_INTEGRATIONS");
  });
  writeMockModelFiles(agentDir, mock.url);
  const session = writeSessionFixture({
    agentDir,
    workspace,
    sessionId: "77777777-7777-4777-8777-777777777777",
    prefix: "2026-02-12T00-00-00-000Z",
    turns: [{ text: "Initial integrations turn", replyText: "Initial integrations reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: session.file, workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);

  const openMoreItem = async (label) => {
    await app.evaluate(`document.querySelector('.topbar-more-btn').click()`);
    await waitFor(() => app.evaluate(`Boolean(document.querySelector('.topbar-more-btn + .dropdown-menu, .more-menu-wrap.is-down .dropdown-menu, .dropdown-menu'))`), 4000);
    await app.evaluate(`(() => {
      const item = Array.from(document.querySelectorAll('.dropdown-menu .menu-item')).find((el) => el.innerText.includes(${JSON.stringify(label)}));
      item?.click();
    })()`);
  };
  const closeModal = async () => {
    await app.key("Escape", "Escape", 27);
    await waitFor(() => app.evaluate(`!document.querySelector('.modal-title')`), 4000);
  };

  // ---- MCP modal (project untrusted) ----
  await openMoreItem("MCP servers");
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'MCP servers'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.mcp-server-card .mcp-server-name'))`), 12000);
  const mcpUntrusted = await app.evaluate(`(() => {
    const modal = document.querySelector('.modal');
    const cards = Array.from(document.querySelectorAll('.mcp-server-card')).map((card) => ({
      name: card.querySelector('.mcp-server-name')?.textContent || '',
      text: card.innerText.replace(/\\s+/g, ' '),
      status: card.querySelector('.mcp-status-label')?.textContent?.trim() || '',
      tools: Array.from(card.querySelectorAll('.mcp-tool-chip')).map((el) => el.textContent.trim()),
      cls: card.className,
    }));
    const log = document.querySelector('.mcp-log');
    if (log) log.open = true;
    return {
      cards,
      banner: document.querySelector('.mcp-trust-banner')?.innerText.replace(/\\s+/g, ' ') || '',
      bodyText: document.body.innerText,
      logText: document.querySelector('.mcp-log-content')?.textContent || '',
    };
  })()`);
  const demoCard = mcpUntrusted.cards.find((card) => card.name === "demo");
  ok(demoCard && /Connected/i.test(demoCard.status), "MCP modal lists global server as connected: " + JSON.stringify(demoCard));
  ok(demoCard.tools.includes("mcp__demo__echo") && demoCard.tools.includes("mcp__demo__ping"), "MCP modal shows mcp__server__tool names: " + JSON.stringify(demoCard.tools));
  ok(/env:\s*API_TOKEN/i.test(demoCard.text), "env key name shown without value");
  ok(!mcpUntrusted.bodyText.includes(secretToken) && !mcpUntrusted.logText.includes(secretToken), "secret token never rendered in MCP modal or log tail");
  ok(mcpUntrusted.logText.includes("••••"), "mcp.log tail is masked: " + JSON.stringify(mcpUntrusted.logText));
  ok(/Project MCP config is not trusted/i.test(mcpUntrusted.banner) && /Trust project/i.test(mcpUntrusted.banner), "untrusted project config shows trust banner");
  const projUntrusted = mcpUntrusted.cards.find((card) => card.name === "projsrv");
  ok(projUntrusted && /Needs trust/i.test(projUntrusted.status), "untrusted project MCP server is shown as Needs trust: " + JSON.stringify(projUntrusted));
  await app.screenshot(artifactPath("integrations-mcp.png"));

  // Toggle demo off -> config persists enabled:false -> re-enable.
  await app.evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.mcp-server-card')).find((el) => el.querySelector('.mcp-server-name')?.textContent === 'demo');
    card?.querySelector('.toggle')?.click();
  })()`);
  const disabledState = await waitFor(
    () =>
      app.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.mcp-server-card')).find((el) => el.querySelector('.mcp-server-name')?.textContent === 'demo');
        if (!card || !card.classList.contains('is-disabled')) return null;
        return {
          status: card.querySelector('.mcp-status-label')?.textContent?.trim() || '',
          disk: window.piDesktop ? null : null,
        };
      })()`),
    10000,
    150,
  );
  ok(disabledState && /Disabled/i.test(disabledState.status), "toggling MCP server disables it in UI: " + JSON.stringify(disabledState));
  const diskAfterDisable = JSON.parse(readFileSync(path.join(agentDir, "mcp.json"), "utf8"));
  ok(diskAfterDisable.mcpServers.demo.enabled === false, "MCP toggle persists enabled:false to mcp.json");
  await app.evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.mcp-server-card')).find((el) => el.querySelector('.mcp-server-name')?.textContent === 'demo');
    card?.querySelector('.toggle')?.click();
  })()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.mcp-server-card')).find((el) => el.querySelector('.mcp-server-name')?.textContent === 'demo');
        return Boolean(card && card.classList.contains('is-connected'));
      })()`),
    12000,
    200,
  );
  ok(true, "re-enabling MCP server reconnects it");
  await closeModal();

  // ---- Skills modal (project untrusted) ----
  await openMoreItem("Skills");
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Skills'`), 5000);
  await waitFor(() => app.evaluate(`Array.from(document.querySelectorAll('.skill-name')).some((el) => el.textContent === 'ui-skill')`), 8000);
  const skillsUntrusted = await app.evaluate(`({
    names: Array.from(document.querySelectorAll('.skill-name')).map((el) => el.textContent),
    banner: document.querySelector('.mcp-trust-banner')?.innerText.replace(/\\s+/g, ' ') || '',
    text: document.querySelector('.skills-panel')?.innerText || '',
  })`);
  ok(skillsUntrusted.names.includes("ui-skill") && /User skill visible in the UI modal/.test(skillsUntrusted.text), "Skills modal lists user skill with description");
  ok(!skillsUntrusted.names.includes("proj-skill"), "untrusted project skill is hidden in Skills modal");
  ok(/Project skills are hidden/i.test(skillsUntrusted.banner), "Skills modal shows trust banner: " + skillsUntrusted.banner.slice(0, 120));

  // Preview SKILL.md.
  await app.evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.skill-card')).find((el) => el.querySelector('.skill-name')?.textContent === 'ui-skill');
    Array.from(card?.querySelectorAll('button') || []).find((b) => /View SKILL\\.md/.test(b.innerText))?.click();
  })()`);
  const preview = await waitFor(
    () => app.evaluate(`document.querySelector('.skill-preview-content')?.textContent || ''`),
    6000,
    120,
  );
  ok(preview.includes("UI skill body text") && preview.includes("name: ui-skill"), "skill preview shows SKILL.md content");

  // Disable + re-enable through settings.json patterns.
  await app.evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.skill-card')).find((el) => el.querySelector('.skill-name')?.textContent === 'ui-skill');
    card?.querySelector('.toggle')?.click();
  })()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.skill-card')).find((el) => el.querySelector('.skill-name')?.textContent === 'ui-skill');
        return Boolean(card && card.classList.contains('is-disabled'));
      })()`),
    8000,
    150,
  );
  const settingsAfterSkill = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  ok(Array.isArray(settingsAfterSkill.skills) && settingsAfterSkill.skills.some((p) => p.startsWith("-") && p.endsWith("ui-skill/SKILL.md")), "disabling skill writes negative pattern to settings.json: " + JSON.stringify(settingsAfterSkill.skills));
  await app.evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('.skill-card')).find((el) => el.querySelector('.skill-name')?.textContent === 'ui-skill');
    card?.querySelector('.toggle')?.click();
  })()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const card = Array.from(document.querySelectorAll('.skill-card')).find((el) => el.querySelector('.skill-name')?.textContent === 'ui-skill');
        return Boolean(card && !card.classList.contains('is-disabled'));
      })()`),
    8000,
    150,
  );
  ok(true, "skill re-enable removes the exclusion");
  await closeModal();

  // ---- LSP diagnostics via real write tool hook + bridge ----
  await sendPrompt(app, mock, "CHECK_LSP", { settleMs: 300 });
  await waitFor(() => readFileSync(path.join(workspace, "app.ts"), "utf8").includes("changed by agent"), 8000, 150);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.topbar-diagnostics'))`), 15000, 200);
  const chip = await app.evaluate(`({ text: document.querySelector('.topbar-diagnostics')?.innerText.replace(/\\s+/g, ' ').trim() || '', title: document.querySelector('.topbar-diagnostics')?.title || '' })`);
  ok(/Diagnostics/i.test(chip.text) && /\d/.test(chip.text), "top bar shows quiet diagnostics chip: " + JSON.stringify(chip));

  await app.evaluate(`document.querySelector('.topbar-diagnostics').click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Diagnostics'`), 5000);
  await waitFor(
    () =>
      app.evaluate(`document.querySelectorAll('.lsp-file-card').length > 0 && /Type error|Changed type error/.test(document.querySelector('.lsp-file-list')?.innerText || '')`),
    10000,
    200,
  );
  const diagUntrusted = await app.evaluate(`({
    files: Array.from(document.querySelectorAll('.lsp-file-card')).map((el) => el.innerText.replace(/\\s+/g, ' ').trim()),
    servers: Array.from(document.querySelectorAll('.lsp-server-card')).map((el) => ({ name: el.querySelector('.lsp-server-name')?.textContent || '', text: el.innerText.replace(/\\s+/g, ' ').trim(), cls: el.className })),
    banner: document.querySelector('.mcp-trust-banner')?.innerText.replace(/\\s+/g, ' ') || '',
  })`);
  const appFile = diagUntrusted.files.find((text) => text.includes("app.ts"));
  ok(appFile && /Type error|Changed type error/.test(appFile) && /warning|Unused variable/i.test(appFile), "Diagnostics modal lists file diagnostics: " + JSON.stringify(appFile));
  ok(diagUntrusted.servers.some((s) => s.name === "mock" && /Available/i.test(s.text)), "configured LSP server shown as available");
  ok(diagUntrusted.servers.some((s) => s.name === "projmock" && /Needs trust/i.test(s.text)), "untrusted project LSP server needs trust: " + JSON.stringify(diagUntrusted.servers.map((s) => s.text)));
  ok(/Project LSP config is not trusted/i.test(diagUntrusted.banner), "Diagnostics modal shows LSP trust banner");
  await app.screenshot(artifactPath("integrations-diagnostics.png"));

  // Trust the project from the Diagnostics banner; project LSP + MCP + skills refresh.
  await app.evaluate(`(() => {
    const banner = document.querySelector('.diagnostics-panel .mcp-trust-banner');
    Array.from(banner?.querySelectorAll('button') || []).find((b) => /Trust project/i.test(b.innerText))?.click();
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.diagnostics-panel .mcp-trusted-row'))`), 8000);
  await waitFor(
    () =>
      app.evaluate(`Array.from(document.querySelectorAll('.lsp-server-card')).some((el) => el.querySelector('.lsp-server-name')?.textContent === 'projmock' && /Available/i.test(el.innerText))`),
    12000,
    200,
  );
  ok(true, "Trust project unlocks the project LSP server");
  await closeModal();

  // Reopen MCP: project server appears; reopen Skills: project skill appears.
  await openMoreItem("MCP servers");
  await waitFor(
    () => app.evaluate(`Array.from(document.querySelectorAll('.mcp-server-card')).some((el) => el.querySelector('.mcp-server-name')?.textContent === 'projsrv' && el.classList.contains('is-connected'))`),
    15000,
    200,
  );
  const trustedMcp = await app.evaluate(`({
    banner: Boolean(document.querySelector('.mcp-trust-banner')),
    row: document.querySelector('.mcp-trusted-row')?.innerText.replace(/\\s+/g, ' ') || '',
    proj: Array.from(document.querySelectorAll('.mcp-server-card')).find((el) => el.querySelector('.mcp-server-name')?.textContent === 'projsrv')?.innerText.replace(/\\s+/g, ' ') || '',
  })`);
  ok(!trustedMcp.banner && /Project trusted/i.test(trustedMcp.row), "MCP modal shows trusted state");
  ok(/Project/i.test(trustedMcp.proj) && /Connected/i.test(trustedMcp.proj), "project MCP server connects after trust: " + trustedMcp.proj.slice(0, 160));
  ok(!trustedMcp.proj.includes("project-secret-456") && !(await app.evaluate(`document.body.innerText.includes('project-secret-456')`)), "project MCP secret stays masked");
  await closeModal();

  await openMoreItem("Skills");
  await waitFor(
    () => app.evaluate(`Array.from(document.querySelectorAll('.skill-name')).some((el) => el.textContent === 'proj-skill')`),
    8000,
    200,
  );
  const trustedSkills = await app.evaluate(`({
    names: Array.from(document.querySelectorAll('.skill-name')).map((el) => el.textContent),
    projText: Array.from(document.querySelectorAll('.skill-card')).find((el) => el.querySelector('.skill-name')?.textContent === 'proj-skill')?.innerText.replace(/\\s+/g, ' ') || '',
  })`);
  ok(trustedSkills.names.includes("proj-skill") && /Project/i.test(trustedSkills.projText), "trusted project skill appears in Skills modal");
  await closeModal();

  // Command palette entries exist for the new modals.
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.palette-item').length > 0`), 4000);
  const paletteText = await app.evaluate(`Array.from(document.querySelectorAll('.palette-item')).map((el) => el.innerText.replace(/\\s+/g, ' ').trim()).join(' | ')`);
  ok(/Open MCP servers/i.test(paletteText) && /Open LSP diagnostics/i.test(paletteText) && /Open skills/i.test(paletteText), "Command Palette lists MCP, LSP diagnostics and Skills");
  await closeModal();

  // Settings exposes the Integrations section.
  await openMoreItem("Settings");
  await waitFor(() => app.evaluate(`/Integrations/i.test(document.querySelector('.modal-card')?.innerText || '')`), 5000);
  ok(true, "Settings modal exposes the Integrations section");
  await closeModal();

  const sessionEntries = readFileSync(session.file, "utf8").split("\n").filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return {}; } });
  const contextMarkers = sessionEntries.filter((entry) => entry.type === "custom" && entry.customType === "nook-context-marker");
  const markerKeys = contextMarkers.map((entry) => `${entry.data?.key}:${entry.data?.hash}`);
  ok(contextMarkers.length > 0 && new Set(markerKeys).size === markerKeys.length, "context snapshot markers persisted without repeats: " + JSON.stringify(contextMarkers.map((e) => e.data?.key)));
  const errors = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(errors.length === 0, "no renderer errors during integrations flow: " + JSON.stringify(errors.slice(0, 3)));
  console.log(failures.length === 0 ? "INTEGRATIONS_UI_OK" : "INTEGRATIONS_UI_FAILED=" + failures.length);
  finish();
} catch (error) {
  console.error("TEST_ERROR", error);
  console.error(logs.join("").slice(-1800));
  process.exitCode = 1;
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    mock?.server?.closeAllConnections?.();
    await mock?.close();
  } catch {}
  temp.cleanup();
  process.exit(process.exitCode || 0);
}

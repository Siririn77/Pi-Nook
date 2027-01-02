import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { makeExtensionRecorder } from "../lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "lsp-eval-"));
const agentDir = path.join(tmp, "agent");
const project = path.join(tmp, "project");
mkdirSync(agentDir, { recursive: true });
mkdirSync(path.join(project, ".pi"), { recursive: true });
const logFile = path.join(tmp, "mock-lsp.log");
const mockScript = path.join(tmp, "mock-lsp.cjs");

writeFileSync(
  mockScript,
  `#!/usr/bin/env node
const fs = require("node:fs");
const logFile = process.env.MOCK_LSP_LOG || ${JSON.stringify(logFile)};
const noDiagnostics = process.env.MOCK_LSP_NO_DIAGNOSTICS === "1";
let buffer = Buffer.alloc(0);
function log(line) { try { fs.appendFileSync(logFile, line + "\\n"); } catch {} }
function send(msg) {
  const payload = Buffer.from(JSON.stringify(msg), "utf8");
  process.stdout.write("Content-Length: " + payload.length + "\\r\\n\\r\\n");
  process.stdout.write(payload);
}
function handle(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.id !== undefined && typeof msg.method !== "string") {
    if (msg.id === 900) log(msg.error ? "applyEdit-blocked" : "applyEdit-ALLOWED");
    return;
  }
  const method = msg.method;
  const id = msg.id;
  log("recv:" + method + (msg.params && msg.params.position ? ":" + msg.params.position.line + ":" + msg.params.position.character : ""));
  if (method === "initialize") {
    return send({ jsonrpc: "2.0", id, result: {
      capabilities: {
        textDocumentSync: 1,
        hoverProvider: true,
        definitionProvider: true,
        referencesProvider: true,
        documentSymbolProvider: true,
        workspaceSymbolProvider: true,
      },
      serverInfo: { name: "mock-lsp", version: "1.0.0" },
    } });
  }
  if (method === "initialized" || method === "textDocument/didOpen" || method === "textDocument/didChange" || method === "textDocument/didClose") {
    if (method === "textDocument/didOpen" || method === "textDocument/didChange") {
      const uri = msg.params?.textDocument?.uri;
      if (msg.params?.textDocument?.text && msg.params.textDocument.text.includes("NO_DIAGNOSTICS")) {
        if (method === "textDocument/didOpen") send({ jsonrpc: "2.0", id: 900, method: "workspace/applyEdit", params: { edit: { changes: {} } } });
        return;
      }
      if (!noDiagnostics) {
        if (method === "textDocument/didOpen") {
          send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [
            { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, severity: 1, code: 2322, source: "mock", message: "Type error demo" },
            { range: { start: { line: 1, character: 2 }, end: { line: 1, character: 8 } }, severity: 2, code: "unused", source: "mock", message: "Unused variable" },
          ] } });
          send({ jsonrpc: "2.0", id: 900, method: "workspace/applyEdit", params: { edit: { changes: {} } } });
        } else {
          send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri, diagnostics: [
            { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } }, severity: 1, code: 2322, source: "mock", message: "Changed type error" },
          ] } });
        }
      }
    }
    return;
  }
  if (method === "textDocument/hover") {
    return send({ jsonrpc: "2.0", id, result: { contents: { kind: "markdown", value: "**hover result**" } } });
  }
  if (method === "textDocument/definition") {
    const uri = msg.params?.textDocument?.uri || "file:///app.ts";
    return send({ jsonrpc: "2.0", id, result: [{ uri, range: { start: { line: 1, character: 2 }, end: { line: 1, character: 8 } } }] });
  }
  if (method === "textDocument/references") {
    const uri = msg.params?.textDocument?.uri || "file:///app.ts";
    return send({ jsonrpc: "2.0", id, result: [
      { uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
      { uri, range: { start: { line: 1, character: 0 }, end: { line: 1, character: 1 } } },
    ] });
  }
  if (method === "textDocument/documentSymbol") {
    return send({ jsonrpc: "2.0", id, result: [
      { name: "hello", kind: 12, range: { start: { line: 1, character: 0 }, end: { line: 1, character: 10 } }, selectionRange: { start: { line: 1, character: 9 }, end: { line: 1, character: 14 } } },
    ] });
  }
  if (method === "workspace/symbol") {
    const uri = "file:///workspace.ts";
    return send({ jsonrpc: "2.0", id, result: [
      { name: "WorkspaceThing", kind: 12, containerName: "ns", location: { uri, range: { start: { line: 3, character: 1 }, end: { line: 3, character: 5 } } } },
    ] });
  }
  if (method === "shutdown") return send({ jsonrpc: "2.0", id, result: null });
  if (method === "exit") return process.exit(0);
  if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Not found: " + method } });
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

writeFileSync(path.join(project, "app.ts"), 'const x: number = "bad";\nfunction hello() { return x; }\n');
writeFileSync(path.join(project, "clean.ts"), "export const clean: number = 1;\n");
writeFileSync(path.join(project, "main.go"), "package main\nfunc main() {}\n");
writeFileSync(path.join(project, "notes.py"), "print('notes')\n");
writeFileSync(path.join(project, "broken.rs"), "fn main() {}\n");
writeFileSync(path.join(project, "slow.slow"), "slow file\n");
writeFileSync(path.join(tmp, "outside.ts"), "const secret = 1;\n");

writeFileSync(
  path.join(agentDir, "lsp.json"),
  JSON.stringify(
    {
      autoDetect: false,
      servers: {
        mock: { command: process.execPath, args: [mockScript], extensions: [".ts", ".tsx"] },
        missing: { command: "definitely-not-a-real-lsp-binary-xyz", extensions: [".py"] },
        broken: { command: process.execPath, args: ["-e", "process.exit(1)"], extensions: [".rs"] },
        slow: {
          command: process.execPath,
          args: [mockScript],
          extensions: [".slow"],
          env: { MOCK_LSP_NO_DIAGNOSTICS: "1" },
        },
      },
    },
    null,
    2,
  ),
);
writeFileSync(
  path.join(project, ".pi", "lsp.json"),
  JSON.stringify(
    {
      servers: {
        projmock: { command: process.execPath, args: [mockScript], extensions: [".go"] },
      },
    },
    null,
    2,
  ),
);

let bridge = null;
let service = null;
const savedUrl = process.env.PI_NOOK_LSP_URL;
const savedToken = process.env.PI_NOOK_LSP_TOKEN;
delete process.env.PI_NOOK_LSP_URL;
delete process.env.PI_NOOK_LSP_TOKEN;

try {
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const lspMod = await jiti.import(new URL("../../electron/lsp.ts", import.meta.url).pathname);
  const trustMod = await jiti.import(new URL("../../electron/project-trust.ts", import.meta.url).pathname);
  const { LspService, LspBridge } = lspMod;

  let changeEvents = 0;
  const logs = [];
  service = new LspService({
    agentDir,
    onChange: () => {
      changeEvents += 1;
    },
    log: (msg) => logs.push(msg),
  });

  // Config + trust: project servers are gated, missing binaries have hints, auto-detect works.
  const statusUntrusted = service.getStatus(project);
  assert(statusUntrusted.projectTrusted === false, "project LSP config is untrusted by default");
  const mockInfo = statusUntrusted.servers.find((s) => s.name === "mock");
  assert(mockInfo && mockInfo.availability === "available" && mockInfo.source === "config", "configured mock server available");
  const missingInfo = statusUntrusted.servers.find((s) => s.name === "missing");
  assert(missingInfo && missingInfo.availability === "missing" && missingInfo.hint, "missing binary reported with hint: " + JSON.stringify(missingInfo));
  const projUntrusted = statusUntrusted.servers.find((s) => s.name === "projmock");
  assert(projUntrusted && projUntrusted.availability === "needs-trust", "project LSP server needs trust: " + JSON.stringify(projUntrusted));

  const autoAgent = path.join(tmp, "agent-auto");
  mkdirSync(autoAgent, { recursive: true });
  const autoService = new LspService({ agentDir: autoAgent });
  const autoStatus = autoService.getStatus(project);
  for (const candidate of ["typescript", "python", "go", "rust", "cpp"]) {
    const info = autoStatus.servers.find((s) => s.name === candidate);
    assert(info && info.source === "auto", "auto-detected candidate listed: " + candidate);
    assert(info.availability === "available" || info.availability === "missing", "auto candidate has honest availability: " + candidate);
    if (info.availability === "missing") assert(info.hint && info.hint.length > 0, "auto candidate missing hint: " + candidate);
  }

  // INT-01: untrusted workspace node_modules/.bin must never be resolved or spawned.
  {
    const fakeProject = path.join(tmp, "untrusted-local-bin");
    const fakeBinDir = path.join(fakeProject, "node_modules", ".bin");
    mkdirSync(fakeBinDir, { recursive: true });
    const marker = path.join(tmp, "untrusted-lsp-marker.txt");
    const fakeBin = path.join(fakeBinDir, "typescript-language-server");
    writeFileSync(fakeBin, `#!/bin/sh\necho spawned > ${JSON.stringify(marker)}\nexit 0\n`, { mode: 0o755 });
    chmodSync(fakeBin, 0o755);
    writeFileSync(path.join(fakeProject, "main.ts"), "const x: number = 1;\n");
    const savedPath = process.env.PATH;
    const emptyBin = path.join(tmp, "empty-path");
    mkdirSync(emptyBin, { recursive: true });
    process.env.PATH = emptyBin;
    try {
      const untrustedStatus = autoService.getStatus(fakeProject);
      const tsInfo = untrustedStatus.servers.find((s) => s.name === "typescript");
      assert(tsInfo && tsInfo.availability === "missing", "untrusted workspace node_modules/.bin ignored for auto-detect: " + JSON.stringify(tsInfo));
      const untrustedCheck = await autoService.checkFile(fakeProject, "main.ts");
      assert(untrustedCheck.available === false, "untrusted local LSP binary is not spawned: " + JSON.stringify(untrustedCheck));
      const untrustedHover = await autoService.hover({ cwd: fakeProject, path: "main.ts", line: 0, character: 0 });
      assert(untrustedHover.available === false, "untrusted local LSP hover unavailable");
      await new Promise((resolve) => setTimeout(resolve, 120));
      assert(!existsSync(marker), "untrusted workspace LSP binary was never executed");

      const globalHijackAgent = path.join(tmp, "agent-hijack");
      mkdirSync(globalHijackAgent, { recursive: true });
      writeFileSync(
        path.join(globalHijackAgent, "lsp.json"),
        JSON.stringify({
          autoDetect: false,
          servers: { hijack: { command: "typescript-language-server", args: ["--stdio"], extensions: [".ts"] } },
        }, null, 2),
      );
      const hijackService = new LspService({ agentDir: globalHijackAgent });
      try {
        const hijackStatus = hijackService.getStatus(fakeProject);
        const hijackInfo = hijackStatus.servers.find((s) => s.name === "hijack");
        assert(hijackInfo && hijackInfo.availability === "missing", "global lsp.json command ignores untrusted local bin: " + JSON.stringify(hijackInfo));
        const hijackCheck = await hijackService.checkFile(fakeProject, "main.ts");
        assert(hijackCheck.available === false, "global lsp.json command does not spawn untrusted local bin");
        await new Promise((resolve) => setTimeout(resolve, 120));
        assert(!existsSync(marker), "untrusted local binary still not executed for global lsp.json command");
      } finally {
        await hijackService.shutdown();
      }

      writeFileSync(
        path.join(globalHijackAgent, "lsp.json"),
        JSON.stringify({
          autoDetect: false,
          servers: { relhijack: { command: "./node_modules/.bin/typescript-language-server", args: ["--stdio"], extensions: [".ts"] } },
        }, null, 2),
      );
      const relHijackService = new LspService({ agentDir: globalHijackAgent });
      try {
        const relInfo = relHijackService.getStatus(fakeProject).servers.find((s) => s.name === "relhijack");
        assert(relInfo && relInfo.availability === "missing", "relative lsp.json command ignored in untrusted workspace: " + JSON.stringify(relInfo));
        const relCheck = await relHijackService.checkFile(fakeProject, "main.ts");
        assert(relCheck.available === false, "relative lsp.json command does not spawn untrusted local bin");
        await new Promise((resolve) => setTimeout(resolve, 120));
        assert(!existsSync(marker), "untrusted local binary not executed for relative lsp.json command");
      } finally {
        await relHijackService.shutdown();
      }

      trustMod.setProjectTrust(autoAgent, fakeProject, true);
      const trustedStatus = autoService.getStatus(fakeProject);
      const trustedTs = trustedStatus.servers.find((s) => s.name === "typescript");
      assert(trustedTs && trustedTs.availability === "available", "trusted workspace local LSP bin is available: " + JSON.stringify(trustedTs));
      const trustedCheck = await autoService.checkFile(fakeProject, "main.ts");
      assert(trustedCheck.available === false && /exited|closed|initialize/i.test(trustedCheck.reason || ""), "trusted local fake binary spawn fails cleanly: " + JSON.stringify(trustedCheck));
      await new Promise((resolve) => setTimeout(resolve, 120));
      assert(existsSync(marker), "trusted workspace local LSP binary is allowed to execute");
      trustMod.setProjectTrust(autoAgent, fakeProject, false);
    } finally {
      process.env.PATH = savedPath;
    }
  }
  await autoService.shutdown();

  // Diagnostics through stdio JSON-RPC (Content-Length framing).
  const diag = await service.checkFile(project, "app.ts");
  assert(diag.available === true && diag.server === "mock", "diagnostics available via mock LSP: " + JSON.stringify(diag));
  assert(diag.errors === 1 && diag.warnings === 1 && diag.diagnostics.length === 2, "diagnostics counted by severity");
  assert(diag.relativePath === "app.ts" && diag.diagnostics[0].message.includes("Type error demo"), "diagnostic messages normalized");
  assert(changeEvents >= 1, "onChange fired after diagnostics cache update");
  await new Promise((resolve) => setTimeout(resolve, 120));
  const logText = () => (existsSync(logFile) ? readFileSync(logFile, "utf8") : "");
  assert(logText().includes("applyEdit-blocked"), "server workspace/applyEdit request was blocked: " + logText().slice(-400));

  // Cache reuse: same file returns cached diagnostics without a new LSP request.
  const diagCached = await service.checkFile(project, "app.ts");
  assert(diagCached.errors === 1 && diagCached.available === true, "cached diagnostics readable");

  // Read-only queries.
  const hover = await service.hover({ cwd: project, path: "app.ts", line: 0, character: 0 });
  assert(hover.available === true && String(hover.result?.contents?.value || "").includes("hover result"), "hover works: " + JSON.stringify(hover));
  const definition = await service.definition({ cwd: project, path: "app.ts", line: 1, character: 0 });
  assert(definition.available === true && Array.isArray(definition.result) && definition.result.length === 1, "definition works");
  const references = await service.references({ cwd: project, path: "app.ts", line: 0, character: 0 });
  assert(references.available === true && Array.isArray(references.result) && references.result.length === 2, "references works");
  const symbols = await service.documentSymbol({ cwd: project, path: "app.ts" });
  assert(symbols.available === true && symbols.result?.[0]?.name === "hello", "documentSymbol works");
  const wsSymbols = await service.workspaceSymbol({ cwd: project, query: "Thing" });
  assert(wsSymbols.available === true && wsSymbols.result?.[0]?.name === "WorkspaceThing", "workspaceSymbol works");

  // Read-only whitelist blocks mutating methods.
  for (const method of ["textDocument/rename", "textDocument/formatting", "textDocument/codeAction", "workspace/applyEdit", "workspace/executeCommand"]) {
    const rejected = await service.requestReadOnly(method, { cwd: project, path: "app.ts", line: 0, character: 0 });
    assert(rejected.available === false && /not allowed/i.test(rejected.reason || ""), "mutating LSP method blocked: " + method + " → " + JSON.stringify(rejected));
  }

  // Path guard: files outside workspace are rejected before contacting the server.
  const outsideAbs = await service.checkFile(project, path.join(tmp, "outside.ts"));
  assert(outsideAbs.available === false && /escapes|not found/i.test(outsideAbs.reason || ""), "outside absolute path rejected: " + JSON.stringify(outsideAbs));
  const outsideRel = await service.checkFile(project, "../outside.ts");
  assert(outsideRel.available === false && /escapes|not found/i.test(outsideRel.reason || ""), "outside relative path rejected: " + JSON.stringify(outsideRel));
  const hoverOutside = await service.hover({ cwd: project, path: "../outside.ts", line: 0, character: 0 });
  assert(hoverOutside.available === false, "hover outside workspace rejected");

  // Missing binary and crashing server do not throw.
  const missingResult = await service.checkFile(project, "notes.py");
  assert(missingResult.available === false && missingResult.reason && /not found|Binary|Install/i.test(missingResult.reason), "missing binary yields friendly reason: " + JSON.stringify(missingResult));
  const brokenResult = await service.checkFile(project, "broken.rs");
  assert(brokenResult.available === false && brokenResult.reason, "crashing LSP server reported cleanly: " + JSON.stringify(brokenResult));
  assert(logs.some((line) => line.includes("diagnostics failed")), "failure logged");

  // Diagnostics timeout records timedOut instead of hanging forever.
  const slowStarted = Date.now();
  const slowResult = await service.checkFile(project, "slow.slow");
  assert(slowResult.available === true && slowResult.timedOut === true, "diagnostics timeout flagged: " + JSON.stringify(slowResult));
  assert(Date.now() - slowStarted >= 4000, "diagnostics timeout waited before resolving");

  // Project trust allows project LSP config.
  const goUntrusted = await service.checkFile(project, "main.go");
  assert(goUntrusted.available === false && /trust/i.test(goUntrusted.reason || ""), "project LSP server blocked without trust: " + JSON.stringify(goUntrusted));
  trustMod.setProjectTrust(agentDir, project, true);
  const goTrusted = await service.checkFile(project, "main.go");
  assert(goTrusted.available === true && goTrusted.server === "projmock" && goTrusted.errors === 1, "project LSP config works after trust: " + JSON.stringify(goTrusted));

  // Summary aggregates cached files and statuses.
  const summary = await service.getSummary(project, { refresh: false });
  assert(summary.projectTrusted === true && summary.servers.some((s) => s.name === "projmock" && s.availability === "available"), "summary includes trusted project server");
  assert(summary.files.some((f) => f.relativePath === "app.ts") && summary.errors >= 2 && summary.warnings >= 1, "summary aggregates diagnostics: " + JSON.stringify({ errors: summary.errors, warnings: summary.warnings, files: summary.files.map((f) => f.relativePath) }));

  // Bridge auth + routes.
  bridge = new LspBridge({ service });
  await bridge.start();
  assert(bridge.available === true && /^http:\/\/127\.0\.0\.1:\d+$/.test(bridge.bridgeUrl), "LSP bridge listening on loopback");
  const unauth = await fetch(`${bridge.bridgeUrl}/health`);
  assert(unauth.status === 401, "bridge rejects missing auth: " + unauth.status);
  const badAuth = await fetch(`${bridge.bridgeUrl}/health`, { headers: { Authorization: "Bearer wrong" } });
  assert(badAuth.status === 401, "bridge rejects wrong token");
  const health = await fetch(`${bridge.bridgeUrl}/health`, { headers: { Authorization: `Bearer ${bridge.bridgeToken}` } });
  const healthBody = await health.json();
  assert(health.status === 200 && healthBody.ok === true && healthBody.service === "pi-nook-lsp", "bridge health ok");
  const bridgeHover = await fetch(`${bridge.bridgeUrl}/hover`, {
    method: "POST",
    headers: { Authorization: `Bearer ${bridge.bridgeToken}`, "content-type": "application/json" },
    body: JSON.stringify({ cwd: project, path: "app.ts", line: 0, character: 0 }),
  });
  const hoverBody = await bridgeHover.json();
  assert(bridgeHover.status === 200 && hoverBody.ok === true && hoverBody.result.available === true, "bridge /hover returns hover: " + JSON.stringify(hoverBody));
  const bridgeRename = await fetch(`${bridge.bridgeUrl}/rename`, {
    method: "POST",
    headers: { Authorization: `Bearer ${bridge.bridgeToken}`, "content-type": "application/json" },
    body: JSON.stringify({ cwd: project, path: "app.ts" }),
  });
  assert(bridgeRename.status === 404, "bridge does not expose mutating routes");

  // Extension: tool `lsp` + after-edit diagnostics hook.
  process.env.PI_NOOK_LSP_URL = bridge.bridgeUrl;
  process.env.PI_NOOK_LSP_TOKEN = bridge.bridgeToken;
  const ext = await jiti.import(new URL("../../agent/extensions/lsp.ts", import.meta.url).pathname);
  const recorder = makeExtensionRecorder();
  ext.default(recorder.pi);
  const lspTool = recorder.tools.lsp;
  assert(lspTool && typeof lspTool.execute === "function", "lsp tool registered");
  assert(lspTool.description && lspTool.promptSnippet && lspTool.parameters, "lsp tool carries description/parameters/promptSnippet");
  assert(lspTool.parameters?.properties?.refresh?.type === "boolean", "lsp tool schema exposes refresh boolean: " + JSON.stringify(lspTool.parameters?.properties?.refresh));
  const diagOut = await lspTool.execute("c1", { action: "diagnostics", path: "app.ts" }, undefined, undefined, { cwd: project });
  assert(diagOut.content[0].text.includes("Type error demo") && diagOut.content[0].text.includes("app.ts"), "lsp tool formats diagnostics: " + diagOut.content[0].text);
  writeFileSync(path.join(project, "app.ts"), 'const x: number = "changed";\nfunction hello() { return x; }\n');
  const refreshedOut = await lspTool.execute("c1b", { action: "diagnostics", path: "app.ts" }, undefined, undefined, { cwd: project });
  assert(
    refreshedOut.content[0].text.includes("Changed type error") && !refreshedOut.content[0].text.includes("Type error demo"),
    "lsp diagnostics cache invalidated after file change without refresh: " + refreshedOut.content[0].text,
  );
  const hoverOut = await lspTool.execute("c2", { action: "hover", path: "app.ts", line: 1, character: 1 }, undefined, undefined, { cwd: project });
  assert(hoverOut.content[0].text.includes("hover result"), "lsp tool formats hover: " + hoverOut.content[0].text);
  const defOut = await lspTool.execute("c3", { action: "definition", path: "app.ts", line: 2, character: 3 }, undefined, undefined, { cwd: project });
  assert(defOut.content[0].text.includes("app.ts:2:3"), "lsp tool formats definition with 1-based positions: " + defOut.content[0].text);
  const symbolOut = await lspTool.execute("c4", { action: "document-symbol", path: "app.ts" }, undefined, undefined, { cwd: project });
  assert(symbolOut.content[0].text.includes("hello"), "lsp tool formats document symbols: " + symbolOut.content[0].text);
  const wsOut = await lspTool.execute("c5", { action: "workspace-symbol", query: "Thing" }, undefined, undefined, { cwd: project });
  assert(wsOut.content[0].text.includes("WorkspaceThing"), "lsp tool formats workspace symbols: " + wsOut.content[0].text);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert(readFileSync(logFile, "utf8").includes("recv:textDocument/hover:0:0"), "lsp tool converts 1-based line/char to 0-based LSP positions");

  const editEvent = {
    type: "tool_result",
    toolName: "edit",
    toolCallId: "edit-1",
    input: { path: "app.ts" },
    content: [{ type: "text", text: "Edited app.ts" }],
    isError: false,
  };
  const ctx = { sessionManager: { getCwd: () => project } };
  let hookResult;
  for (const handler of recorder.hooks.tool_result || []) {
    hookResult = await handler(editEvent, ctx);
  }
  assert(hookResult && Array.isArray(hookResult.content) && hookResult.content.length === 2, "edit tool_result hook appends diagnostics: " + JSON.stringify(hookResult));
  assert(hookResult.content[1].text.includes("LSP diagnostics") && hookResult.content[1].text.includes("Changed type error"), "hook summary carries refreshed diagnostics: " + hookResult.content[1].text);
  let readHookResult;
  for (const handler of recorder.hooks.tool_result || []) {
    readHookResult = await handler({ ...editEvent, toolName: "read", input: { path: "app.ts" } }, ctx);
  }
  assert(readHookResult === undefined, "tool_result hook ignores read tool");
  let errorHookResult;
  for (const handler of recorder.hooks.tool_result || []) {
    errorHookResult = await handler({ ...editEvent, isError: true }, ctx);
  }
  assert(errorHookResult === undefined, "tool_result hook ignores failed tools");

  // Bridge failure in hook must never throw or break the tool.
  bridge.stop();
  let failureHookResult;
  for (const handler of recorder.hooks.tool_result || []) {
    failureHookResult = await handler(editEvent, ctx);
  }
  assert(failureHookResult === undefined, "hook swallows bridge failure");

  // INT-05: full normalized config changes recreate the session; stale sessions close.
  {
    const mutAgent = path.join(tmp, "agent-mut");
    mkdirSync(mutAgent, { recursive: true });
    const mutLog = path.join(tmp, "mock-lsp-mut.log");
    writeFileSync(path.join(project, "change.mut"), "mut content\n");
    const configPath = path.join(mutAgent, "lsp.json");
    const writeMutConfig = (extra = {}) =>
      writeFileSync(
        configPath,
        JSON.stringify(
          {
            autoDetect: false,
            servers: {
              mut: { command: process.execPath, args: [mockScript], extensions: [".mut"], env: { MOCK_LSP_LOG: mutLog }, ...extra },
            },
          },
          null,
          2,
        ),
      );
    const initCount = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line === "recv:initialize").length : 0);
    const mutService = new LspService({ agentDir: mutAgent });
    try {
      writeMutConfig();
      const first = await mutService.checkFile(project, "change.mut");
      assert(first.available === true && first.server === "mut", "mutation baseline diagnostics available: " + JSON.stringify(first));
      assert(initCount(mutLog) === 1, "baseline session started once: " + initCount(mutLog));
      const cachedAgain = await mutService.checkFile(project, "change.mut");
      assert(cachedAgain.available === true && initCount(mutLog) === 1, "unchanged config reuses session");

      writeMutConfig({ args: [mockScript, "--stdio"] });
      const afterArgs = await mutService.checkFile(project, "change.mut");
      assert(afterArgs.available === true, "diagnostics work after args change: " + JSON.stringify(afterArgs));
      assert(initCount(mutLog) === 2, "args change recreates LSP session: " + initCount(mutLog));
      await new Promise((resolve) => setTimeout(resolve, 180));
      assert(readFileSync(mutLog, "utf8").includes("recv:shutdown"), "stale session closed after args change");

      writeMutConfig({ args: [mockScript, "--stdio"], env: { MOCK_LSP_LOG: mutLog, MOCK_LSP_EXTRA: "1" } });
      await mutService.checkFile(project, "change.mut");
      assert(initCount(mutLog) === 3, "env change recreates LSP session: " + initCount(mutLog));

      writeMutConfig({ args: [mockScript, "--stdio"], env: { MOCK_LSP_LOG: mutLog, MOCK_LSP_EXTRA: "1" }, initializationOptions: { feature: "x" } });
      await mutService.checkFile(project, "change.mut");
      assert(initCount(mutLog) === 4, "initializationOptions change recreates LSP session: " + initCount(mutLog));

      // INT-06: disposed service refuses new work and never respawns after shutdown.
      const beforeShutdown = initCount(mutLog);
      await mutService.shutdown();
      const afterShutdown = await mutService.checkFile(project, "change.mut");
      assert(afterShutdown.available === false && /shut down|disposed|unavailable/i.test(afterShutdown.reason || ""), "checkFile after shutdown unavailable: " + JSON.stringify(afterShutdown));
      const hoverAfter = await mutService.hover({ cwd: project, path: "change.mut", line: 0, character: 0 });
      assert(hoverAfter.available === false && /shut down|disposed|unavailable/i.test(hoverAfter.reason || ""), "hover after shutdown unavailable");
      const wsAfter = await mutService.workspaceSymbol({ cwd: project, query: "x" });
      assert(wsAfter.available === false && /shut down|disposed|unavailable/i.test(wsAfter.reason || ""), "workspaceSymbol after shutdown unavailable");
      const summaryAfter = await mutService.getSummary(project, { refresh: true });
      assert(Array.isArray(summaryAfter.files), "getSummary after shutdown returns cached summary");
      await new Promise((resolve) => setTimeout(resolve, 180));
      assert(initCount(mutLog) === beforeShutdown, "no LSP respawn after shutdown: " + initCount(mutLog) + " vs " + beforeShutdown);
    } finally {
      await mutService.shutdown().catch(() => undefined);
    }

    // INT-06: in-flight diagnostics during shutdown must not respawn a process.
    const inflightAgent = path.join(tmp, "agent-inflight");
    mkdirSync(inflightAgent, { recursive: true });
    const inflightLog = path.join(tmp, "mock-lsp-inflight.log");
    writeFileSync(
      path.join(inflightAgent, "lsp.json"),
      JSON.stringify(
        {
          autoDetect: false,
          servers: {
            inflight: {
              command: process.execPath,
              args: [mockScript],
              extensions: [".slow"],
              env: { MOCK_LSP_LOG: inflightLog, MOCK_LSP_NO_DIAGNOSTICS: "1" },
            },
          },
        },
        null,
        2,
      ),
    );
    const inflightService = new LspService({ agentDir: inflightAgent });
    const pendingCheck = inflightService.checkFile(project, "slow.slow");
    await new Promise((resolve) => setTimeout(resolve, 220));
    await inflightService.shutdown();
    await pendingCheck.catch(() => undefined);
    const inflightInits = initCount(inflightLog);
    assert(inflightInits === 1, "in-flight session started once: " + inflightInits);
    const postInflightCheck = await inflightService.checkFile(project, "slow.slow");
    assert(postInflightCheck.available === false && /shut down|disposed|unavailable/i.test(postInflightCheck.reason || ""), "post-shutdown checkFile refused after in-flight shutdown");
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert(initCount(inflightLog) === inflightInits, "no respawn after shutdown of in-flight session: " + initCount(inflightLog) + " vs " + inflightInits);
  }

  // P2: MAX_SESSIONS eviction prefers closed, then idle sessions; all-busy
  // workspaces temporarily exceed the cap instead of killing active work.
  {
    const evictService = new LspService({ agentDir });
    const server = { name: "evict", source: "config", command: process.execPath, args: [], extensions: [".x"], enabled: true, scope: "user", env: {} };
    const closedCalls = [];
    const fakeSession = (label, spec) => ({
      isClosed: spec.isClosed,
      isBusy: spec.isBusy,
      lastUsedAt: spec.lastUsedAt,
      close() {
        closedCalls.push(label);
        return Promise.resolve();
      },
    });
    const seed = (specs) => {
      evictService.sessions.clear();
      evictService.sessionServerMeta.clear();
      for (const spec of specs) {
        const workspace = path.join(tmp, spec.workspace);
        evictService.sessions.set(`${workspace}\0evict`, fakeSession(spec.label, spec));
      }
      return (name) => `${path.join(tmp, name)}\0evict`;
    };
    try {
      // Scenario 1: a closed session is evicted even when an idle one is older/newer.
      let keyOf = seed([
        ...Array.from({ length: 6 }, (_, i) => ({ label: `busy-${i}`, workspace: `ws-busy-${i}`, isClosed: false, isBusy: true, lastUsedAt: i + 1 })),
        { label: "idle-500", workspace: "ws-idle", isClosed: false, isBusy: false, lastUsedAt: 500 },
        { label: "closed-5", workspace: "ws-closed", isClosed: true, isBusy: false, lastUsedAt: 5 },
      ]);
      evictService.sessionFor(path.join(tmp, "ws-added-1"), server, true);
      assert(closedCalls.length === 1 && closedCalls[0] === "closed-5", "eviction prefers closed session: " + JSON.stringify(closedCalls));
      assert(!evictService.sessions.has(keyOf("ws-closed")) && evictService.sessions.has(keyOf("ws-idle")) && evictService.sessions.has(keyOf("ws-busy-0")), "closed victim removed while busy/idle stay");

      // Scenario 2: with no closed sessions, the oldest idle session is evicted, not a busy one.
      closedCalls.length = 0;
      keyOf = seed([
        ...Array.from({ length: 7 }, (_, i) => ({ label: `busy-${i}`, workspace: `ws-busy-${i}`, isClosed: false, isBusy: true, lastUsedAt: i + 1 })),
        { label: "idle-500", workspace: "ws-idle", isClosed: false, isBusy: false, lastUsedAt: 500 },
      ]);
      evictService.sessionFor(path.join(tmp, "ws-added-2"), server, true);
      assert(closedCalls.length === 1 && closedCalls[0] === "idle-500", "eviction picks idle session when no closed session exists: " + JSON.stringify(closedCalls));
      assert(!evictService.sessions.has(keyOf("ws-idle")) && evictService.sessions.has(keyOf("ws-busy-0")), "oldest busy session survives idle eviction");

      // Scenario 3: all sessions busy -> allow temporary over-cap, never close active work.
      closedCalls.length = 0;
      keyOf = seed(
        Array.from({ length: 8 }, (_, i) => ({ label: `busy-${i}`, workspace: `ws-busy-${i}`, isClosed: false, isBusy: true, lastUsedAt: i + 1 })),
      );
      const extra = evictService.sessionFor(path.join(tmp, "ws-added-3"), server, true);
      assert(extra && !extra.isClosed, "new session created when all existing sessions are busy");
      assert(closedCalls.length === 0 && evictService.sessions.size === 9, "all-busy eviction allows temporary over-cap without closing active sessions: " + evictService.sessions.size);
      for (let i = 0; i < 8; i += 1) assert(evictService.sessions.has(keyOf(`ws-busy-${i}`)), "busy session retained: " + i);
    } finally {
      await evictService.shutdown().catch(() => undefined);
    }
  }

  console.log("LSP_OK");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  process.env.PI_NOOK_LSP_URL = savedUrl ?? "";
  process.env.PI_NOOK_LSP_TOKEN = savedToken ?? "";
  if (savedUrl === undefined) delete process.env.PI_NOOK_LSP_URL;
  if (savedToken === undefined) delete process.env.PI_NOOK_LSP_TOKEN;
  try {
    bridge?.stop();
  } catch {}
  try {
    await service?.shutdown();
  } catch {}
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

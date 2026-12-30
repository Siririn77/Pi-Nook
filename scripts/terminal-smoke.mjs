#!/usr/bin/env node
/**
 * Pi Nook terminal smoke / regression guard.
 *
 * Launches an isolated copy of the app (temp XDG config, temp user-data,
 * two temp workspaces + fixture sessions) and checks the full-bleed Bash
 * terminal dock:
 *   - opens via TopBar button and Command Palette / Ctrl+`
 *   - spans 100% of the main pane, from the sidebar edge to the window edge
 *   - accepts input, runs echo/pwd, shows output
 *   - drag resize, clamp + double-click reset, height persistence
 *   - Clear / Restart / exit → exited → Restart
 *   - hide/show preserves the shell buffer
 *   - workspace switch restarts the shell in the new cwd
 *   - clean shutdown leaves no PTY/bash processes behind
 *   - console errors are empty
 *
 * Usage:
 *   npm run build
 *   npm run smoke:terminal
 *
 * Env controls:
 *   TERMINAL_CDP_PORT=<port>         CDP port (default 9388)
 *   TERMINAL_SMOKE_KEEP=1           keep temp dirs for debugging
 *   TERMINAL_SMOKE_SCREENSHOT=<path> capture a PNG after the terminal is open
 */

delete process.env.ELECTRON_RUN_AS_NODE;

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const electronBin = path.join(root, "node_modules", ".bin", "electron");
const cdpPort = Number(process.env.TERMINAL_CDP_PORT || 9388);
const keepTemp = process.env.TERMINAL_SMOKE_KEEP === "1";
const screenshotPath = process.env.TERMINAL_SMOKE_SCREENSHOT || "";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "pi-nook-terminal-"));
const xdg = path.join(tmpRoot, "config");
const profile = path.join(tmpRoot, "profile");
const workspaceA = path.join(tmpRoot, "workspace-a");
const workspaceB = path.join(tmpRoot, "workspace-b");
const legacyDir = path.join(tmpRoot, "no-legacy");
const agentDir = path.join(xdg, "pi-nook", "agent");
const sessionIdA = "00000000-0000-4000-8000-0000000000a1";
const sessionIdB = "00000000-0000-4000-8000-0000000000b2";

function log(message) {
  console.log(`[terminal] ${message}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function approx(actual, expected, tolerance = 2) {
  return Math.abs(Number(actual) - Number(expected)) <= tolerance;
}

function makeFixtureSession(id, cwd, title) {
  const clock = Date.parse("2026-01-01T00:00:00.000Z");
  const ts = (offset) => new Date(clock + offset).toISOString();
  const entries = [
    { type: "session", version: 3, id, timestamp: ts(0), cwd },
    {
      id: "p0000001",
      parentId: null,
      timestamp: ts(10),
      type: "message",
      message: {
        role: "user",
        content: [{ type: "text", text: title }],
        timestamp: clock + 10,
      },
    },
    {
      id: "p0000002",
      parentId: "p0000001",
      timestamp: ts(20),
      type: "message",
      message: {
        role: "assistant",
        model: "mock-model",
        provider: "mock",
        api: "openai-completions",
        stopReason: "stop",
        timestamp: clock + 20,
        usage: {
          input: 10,
          output: 5,
          totalTokens: 15,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        content: [{ type: "text", text: "Ready." }],
      },
    },
  ];
  return entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

function writeFixture() {
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(profile, { recursive: true });
  mkdirSync(workspaceA, { recursive: true });
  mkdirSync(workspaceB, { recursive: true });
  writeFileSync(path.join(workspaceA, "README.md"), "# Workspace A\n");
  writeFileSync(path.join(workspaceB, "README.md"), "# Workspace B\n");

  writeFileSync(
    path.join(agentDir, "models.json"),
    JSON.stringify(
      {
        providers: {
          mock: {
            baseUrl: "http://127.0.0.1:9/v1",
            apiKey: "mock-key",
            api: "openai-completions",
            authHeader: true,
            models: [
              {
                id: "mock-model",
                name: "Mock Model",
                input: ["text"],
                contextWindow: 1048576,
                maxTokens: 32768,
                reasoning: false,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              },
            ],
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    path.join(agentDir, "settings.json"),
    JSON.stringify(
      {
        defaultProvider: "mock",
        defaultModel: "mock-model",
        defaultThinkingLevel: "off",
        packages: [],
      },
      null,
      2,
    ),
  );
  writeFileSync(path.join(agentDir, "auth.json"), "{}");

  const dirFor = (cwd) => `--${cwd.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "")}--`;
  const pathA = path.join(agentDir, "sessions", dirFor(workspaceA), `2026-01-01T00-00-00-000Z_${sessionIdA}.jsonl`);
  const pathB = path.join(agentDir, "sessions", dirFor(workspaceB), `2026-01-01T00-00-01-000Z_${sessionIdB}.jsonl`);
  mkdirSync(path.dirname(pathA), { recursive: true });
  mkdirSync(path.dirname(pathB), { recursive: true });
  writeFileSync(pathA, makeFixtureSession(sessionIdA, workspaceA, "Workspace A chat"));
  writeFileSync(pathB, makeFixtureSession(sessionIdB, workspaceB, "Workspace B chat"));

  writeFileSync(
    path.join(xdg, "pi-nook", "prefs.json"),
    JSON.stringify(
      {
        windowBounds: { x: 20, y: 20, width: 1320, height: 860, maximized: false },
        lastSessionPath: pathA,
        lastWorkspace: workspaceA,
        recentWorkspaces: [workspaceA, workspaceB],
      },
      null,
      2,
    ),
  );
}

function childEnv() {
  const env = { ...process.env };
  env.XDG_CONFIG_HOME = xdg;
  env.PI_NOOK_LEGACY_AGENT_DIR = legacyDir;
  env.PI_NOOK_EVAL_HEADLESS = "1";
  env.PI_NOOK_AGENT_DIR = agentDir;
  env.PI_NOOK_SESSION_DIR = path.join(agentDir, "sessions");
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.PI_CODING_AGENT_DIR;
  delete env.PI_CODING_AGENT_SESSION_DIR;
  return env;
}

async function connectCdp(port) {
  let target = null;
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`);
      const targets = await res.json();
      target = targets.find((item) => item.type === "page");
      if (target) break;
    } catch {
      // devtools endpoint not up yet
    }
    await sleep(200);
  }
  if (!target) throw new Error("DevTools target did not appear");

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const consoleEvents = [];
  ws.addEventListener("close", () => {
    for (const { reject } of pending.values()) reject(new Error("CDP socket closed"));
    pending.clear();
  });
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
      return;
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      consoleEvents.push({
        type: "console-error",
        text: message.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" "),
      });
    } else if (message.method === "Runtime.exceptionThrown") {
      consoleEvents.push({
        type: "exception",
        text:
          (message.params.exceptionDetails?.text || "") +
          " " +
          (message.params.exceptionDetails?.exception?.description || ""),
      });
    } else if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
      consoleEvents.push({ type: "log-error", text: message.params.entry.text });
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(
        (result.exceptionDetails.text || "Runtime.evaluate failed") +
          " " +
          (result.exceptionDetails.exception?.description || ""),
      );
    }
    return result.result?.value;
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Log.enable");
  await send("Page.bringToFront").catch(() => {});
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  return {
    send,
    evaluate,
    consoleEvents,
    close: () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    },
  };
}

async function waitFor(cdp, expression, description, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await cdp.evaluate(expression);
      if (last) return last;
    } catch {
      // expression may race with a re-render
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${description} (last=${JSON.stringify(last)})`);
}

async function pressKey(cdp, key, code, virtualKeyCode, modifiers = 0, text) {
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code,
    modifiers,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
    ...(text ? { text } : {}),
  });
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    modifiers,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
  });
}

async function typeTerminalCommand(cdp, text) {
  await cdp.evaluate(`document.querySelector('.terminal-xterm .xterm-helper-textarea')?.focus()`);
  await cdp.send("Input.insertText", { text });
  await pressKey(cdp, "Enter", "Enter", 13, 0, "\r");
}

async function terminalRowsText(cdp) {
  return await cdp.evaluate(`document.querySelector('.xterm-rows')?.textContent || ''`);
}

function findTerminalProcesses(markerEnv) {
  if (!existsSync("/proc")) return [];
  const leftovers = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (pid === process.pid) continue;
    try {
      const cmdline = readFileSync(`/proc/${entry}/cmdline`, "utf8").replace(/\0/g, " ").trim();
      if (!/bash/i.test(cmdline)) continue;
      const environ = readFileSync(`/proc/${entry}/environ`, "utf8");
      if (environ.includes(`TERM_PROGRAM=PiNook`) && environ.includes(`XDG_CONFIG_HOME=${markerEnv}`)) {
        leftovers.push({ pid, cmdline });
      }
    } catch {
      // process exited or not readable
    }
  }
  return leftovers;
}

async function main() {
  if (!existsSync(electronBin)) throw new Error("Electron is not installed (node_modules missing)");
  if (!existsSync(path.join(root, "dist", "index.html")) || !existsSync(path.join(root, "dist-electron", "main.mjs"))) {
    throw new Error("dist is missing; run `npm run build` before `npm run smoke:terminal`");
  }
  writeFixture();
  log(`isolated config: ${tmpRoot}`);
  log(`workspace A: ${workspaceA}`);
  log(`workspace B: ${workspaceB}`);

  const logs = [];
  const child = spawn(
    electronBin,
    [
      ".",
      "--no-sandbox",
      `--remote-debugging-port=${cdpPort}`,
      "--disable-features=WaylandWindowDecorations",
      `--user-data-dir=${profile}`,
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
    ],
    {
      cwd: root,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: childEnv(),
    },
  );
  child.stdout.on("data", (data) => logs.push(data.toString()));
  child.stderr.on("data", (data) => logs.push(data.toString()));
  let childExitCode = null;
  child.on("exit", (code) => {
    childExitCode = code;
  });

  const killChild = async () => {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        // already gone
      }
    }
    await sleep(500);
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
  };

  let cdp = null;
  const checks = {};
  let report = null;
  let consoleEventsRef = [];
  try {
    cdp = await connectCdp(cdpPort);
    consoleEventsRef = cdp.consoleEvents;
    const ready = await waitFor(
      cdp,
      `(() => {
        const status = document.querySelector('.titlebar-status')?.innerText.replace(/\\s+/g, ' ').trim() || '';
        const model = document.querySelector('.composer-chip-model')?.innerText.trim() || '';
        return status.includes('Ready') && model !== 'No model' && !!document.querySelector('.topbar-terminal');
      })()`,
      "app Ready + terminal button",
      20000,
    );
    assert(ready, "app did not become Ready");
    await sleep(1000);

    // Open via TopBar button.
    await cdp.evaluate(`document.querySelector('.topbar-terminal')?.click()`);
    await waitFor(
      cdp,
      `(() => {
        const p = document.querySelector('.terminal-panel');
        return !!p && !p.classList.contains('is-hidden') && p.dataset.status === 'running' && !!document.querySelector('.xterm');
      })()`,
      "terminal panel running",
    );
    await sleep(400);
    checks.opened = true;

    const geometryOpen = await cdp.evaluate(`(() => {
      const panel = document.querySelector('.terminal-panel');
      const main = document.querySelector('.main-pane');
      const sidebar = document.querySelector('.sidebar');
      const composer = document.querySelector('.composer-wrap');
      const pr = panel.getBoundingClientRect();
      const mr = main.getBoundingClientRect();
      const sr = sidebar ? sidebar.getBoundingClientRect() : null;
      const cr = composer.getBoundingClientRect();
      return {
        panelLeft: pr.left,
        panelRight: pr.right,
        panelTop: pr.top,
        panelBottom: pr.bottom,
        panelWidth: pr.width,
        panelHeight: pr.height,
        mainLeft: mr.left,
        mainRight: mr.right,
        sidebarRight: sr ? sr.right : 0,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        composerBottom: cr.bottom,
      };
    })()`);
    assert(approx(geometryOpen.panelLeft, geometryOpen.mainLeft), `terminal left ${geometryOpen.panelLeft} != main left ${geometryOpen.mainLeft}`);
    assert(approx(geometryOpen.panelLeft, geometryOpen.sidebarRight), `terminal left ${geometryOpen.panelLeft} != sidebar right ${geometryOpen.sidebarRight}`);
    assert(approx(geometryOpen.panelRight, geometryOpen.innerWidth), `terminal right ${geometryOpen.panelRight} != window width ${geometryOpen.innerWidth}`);
    assert(approx(geometryOpen.panelWidth, geometryOpen.mainRight - geometryOpen.mainLeft), `terminal width ${geometryOpen.panelWidth} != main width`);
    assert(approx(geometryOpen.panelTop, geometryOpen.composerBottom), `terminal top ${geometryOpen.panelTop} != composer bottom ${geometryOpen.composerBottom}`);
    assert(approx(geometryOpen.panelBottom, geometryOpen.innerHeight), `terminal bottom ${geometryOpen.panelBottom} != window height ${geometryOpen.innerHeight}`);
    assert(geometryOpen.panelHeight >= 160, `terminal height ${geometryOpen.panelHeight} below min`);
    checks.geometryOpen = geometryOpen;

    // Interactive shell: output marker must not be present in the typed input.
    await typeTerminalCommand(cdp, "echo $((424200+43))");
    await waitFor(cdp, `(document.querySelector('.xterm-rows')?.textContent || '').includes('424243')`, "echo output 424243");
    await typeTerminalCommand(cdp, "pwd");
    await waitFor(
      cdp,
      `(document.querySelector('.xterm-rows')?.textContent || '').includes(${JSON.stringify(workspaceA)})`,
      "pwd output workspace A",
    );
    const headerCwdA = await cdp.evaluate(`document.querySelector('.terminal-cwd')?.title || ''`);
    assert(headerCwdA === workspaceA, `terminal header cwd ${headerCwdA} != ${workspaceA}`);
    checks.shellInputOutput = true;
    checks.shellCwd = headerCwdA;

    // Resize by dragging the top edge; clamp; double-click reset; localStorage persistence.
    const handleBox = await cdp.evaluate(`(() => {
      const r = document.querySelector('.terminal-resize-handle').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, height: document.querySelector('.terminal-panel').getBoundingClientRect().height };
    })()`);
    const dragHeight = handleBox.height + 70;
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: handleBox.x, y: handleBox.y, pointerType: "mouse" });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: handleBox.x, y: handleBox.y, button: "left", buttons: 1, clickCount: 1, pointerType: "mouse" });
    await sleep(60);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: handleBox.x, y: handleBox.y - 70, button: "left", buttons: 1, pointerType: "mouse" });
    await sleep(60);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: handleBox.x, y: handleBox.y - 70, button: "left", buttons: 0, clickCount: 1, pointerType: "mouse" });
    await sleep(300);
    const resized = await cdp.evaluate(`(() => ({
      height: document.querySelector('.terminal-panel').getBoundingClientRect().height,
      stored: Number(localStorage.getItem('pi-nook-terminal-height-v1')),
    }))()`);
    assert(approx(resized.height, dragHeight, 8), `drag resize height ${resized.height} != ${dragHeight}`);
    assert(resized.stored >= 160, `stored height ${resized.stored} invalid`);

    // Drag past the minimum → clamped to 160.
    const handleBox2 = await cdp.evaluate(`(() => {
      const r = document.querySelector('.terminal-resize-handle').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: handleBox2.x, y: handleBox2.y, pointerType: "mouse" });
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: handleBox2.x, y: handleBox2.y, button: "left", buttons: 1, clickCount: 1, pointerType: "mouse" });
    await sleep(60);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: handleBox2.x, y: geometryOpen.innerHeight - 40, button: "left", buttons: 1, pointerType: "mouse" });
    await sleep(60);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: handleBox2.x, y: geometryOpen.innerHeight - 40, button: "left", buttons: 0, clickCount: 1, pointerType: "mouse" });
    await sleep(250);
    const clampedHeight = await cdp.evaluate(`document.querySelector('.terminal-panel').getBoundingClientRect().height`);
    assert(approx(clampedHeight, 160, 4), `min clamp height ${clampedHeight} != 160`);

    // Double-click the handle → reset to 280.
    await cdp.evaluate(`document.querySelector('.terminal-resize-handle').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))`);
    await sleep(300);
    const resetHeight = await cdp.evaluate(`(() => ({
      height: document.querySelector('.terminal-panel').getBoundingClientRect().height,
      stored: Number(localStorage.getItem('pi-nook-terminal-height-v1')),
    }))()`);
    assert(approx(resetHeight.height, 280, 3), `reset height ${resetHeight.height} != 280`);
    assert(resetHeight.stored === 280, `stored height ${resetHeight.stored} != 280`);
    checks.resize = { resized, clampedHeight, resetHeight };

    // Restart clears screen + spawns a fresh shell.
    await cdp.evaluate(`document.querySelector('[aria-label="Restart terminal"]')?.click()`);
    await waitFor(
      cdp,
      `(() => {
        const p = document.querySelector('.terminal-panel');
        return p?.dataset.status === 'running' && !(document.querySelector('.xterm-rows')?.textContent || '').includes('424243');
      })()`,
      "restart fresh shell",
    );
    await typeTerminalCommand(cdp, "echo $((1000+23))");
    await waitFor(cdp, `(document.querySelector('.xterm-rows')?.textContent || '').includes('1023')`, "post-restart output");
    checks.restart = true;

    // Clear removes screen content without killing the shell.
    await cdp.evaluate(`document.querySelector('[aria-label="Clear terminal"]')?.click()`);
    await waitFor(cdp, `!(document.querySelector('.xterm-rows')?.textContent || '').includes('1023')`, "clear terminal");
    await typeTerminalCommand(cdp, "echo $((2000+24))");
    await waitFor(cdp, `(document.querySelector('.xterm-rows')?.textContent || '').includes('2024')`, "post-clear output");
    checks.clear = true;

    // Exit → exited status; Restart restores a working shell.
    await typeTerminalCommand(cdp, "exit");
    await waitFor(
      cdp,
      `(() => {
        const p = document.querySelector('.terminal-panel');
        return p?.dataset.status === 'exited' && (document.querySelector('.terminal-shell')?.textContent || '').includes('exited');
      })()`,
      "shell exited status",
    );
    await cdp.evaluate(`document.querySelector('[aria-label="Restart terminal"]')?.click()`);
    await waitFor(cdp, `document.querySelector('.terminal-panel')?.dataset.status === 'running'`, "restart after exit");
    await typeTerminalCommand(cdp, "echo $((3000+25))");
    await waitFor(cdp, `(document.querySelector('.xterm-rows')?.textContent || '').includes('3025')`, "output after exit restart");
    checks.exitRestart = true;

    const waitForProcessCount = async (expected, timeoutMs = 5000) => {
      const deadline = Date.now() + timeoutMs;
      let last = [];
      while (Date.now() < deadline) {
        last = findTerminalProcesses(xdg);
        if (last.length === expected) return last;
        await sleep(100);
      }
      throw new Error(`expected ${expected} terminal process(es), got ${JSON.stringify(last)}`);
    };

    // Multiple parallel terminals: separate xterm+PTY per tab, background keeps running.
    await cdp.evaluate(`document.querySelector('[aria-label="New terminal"]')?.click()`);
    await waitFor(
      cdp,
      `(() => {
        const p = document.querySelector('.terminal-panel');
        const tabs = Array.from(document.querySelectorAll('.terminal-tab'));
        return Number(p?.dataset.tabs) === 2 && tabs.length === 2 && p?.dataset.status === 'running' &&
          (document.querySelector('.terminal-tab.is-active')?.textContent || '').includes('Terminal 2') &&
          document.querySelectorAll('.terminal-session').length === 2 &&
          document.querySelectorAll('.terminal-session.is-hidden').length === 1;
      })()`,
      "second terminal tab active",
    );
    await waitForProcessCount(2);
    await typeTerminalCommand(cdp, "echo $((5000+26))");
    await waitFor(cdp, `(document.querySelector('.terminal-session:not(.is-hidden) .xterm-rows')?.textContent || '').includes('5026')`, "second tab output 5026");
    await waitFor(
      cdp,
      `Array.from(document.querySelectorAll('.terminal-tab')).every((tab) => tab.dataset.status === 'running')`,
      "both tabs running",
    );
    const processesWithTwoTabs = findTerminalProcesses(xdg).length;

    // Switch to the first tab: its buffer survived while tab 2 was running.
    await cdp.evaluate(`document.querySelector('.terminal-tab-label')?.click()`);
    await waitFor(cdp, `(document.querySelector('.terminal-tab.is-active')?.textContent || '').includes('Terminal 1')`, "tab 1 active");
    await waitFor(
      cdp,
      `(document.querySelector('.terminal-session:not(.is-hidden) .xterm-rows')?.textContent || '').includes('3025')`,
      "tab 1 buffer preserved",
    );
    await cdp.evaluate(`Array.from(document.querySelectorAll('.terminal-tab-label')).find((el) => (el.textContent || '').includes('Terminal 2'))?.click()`);
    await waitFor(cdp, `(document.querySelector('.terminal-tab.is-active')?.textContent || '').includes('Terminal 2')`, "tab 2 active again");
    await waitFor(
      cdp,
      `(document.querySelector('.terminal-session:not(.is-hidden) .xterm-rows')?.textContent || '').includes('5026')`,
      "tab 2 buffer preserved",
    );

    // Closing tab 2 kills only its PTY and returns to tab 1.
    await cdp.evaluate(`document.querySelector('[aria-label="Close Terminal 2"]')?.click()`);
    await waitFor(
      cdp,
      `Number(document.querySelector('.terminal-panel')?.dataset.tabs) === 1 &&
        !!document.querySelector('.terminal-tab.is-active') &&
        (document.querySelector('.terminal-tab.is-active')?.textContent || '').includes('Terminal 1')`,
      "tab 2 closed, tab 1 active",
    );
    await waitForProcessCount(1);
    checks.multiTerminal = {
      processesWithTwoTabs,
      processesAfterClose: findTerminalProcesses(xdg).length,
    };

    // Hide/show via Ctrl+` preserves buffer and reactivates topbar chip.
    await pressKey(cdp, "`", "Backquote", 192, 2);
    await waitFor(cdp, `document.querySelector('.terminal-panel')?.classList.contains('is-hidden')`, "terminal hidden");
    const hiddenDisplay = await cdp.evaluate(`getComputedStyle(document.querySelector('.terminal-panel')).display`);
    assert(hiddenDisplay === "none", `hidden terminal display ${hiddenDisplay}`);
    await pressKey(cdp, "`", "Backquote", 192, 2);
    await waitFor(cdp, `!document.querySelector('.terminal-panel')?.classList.contains('is-hidden')`, "terminal shown");
    await waitFor(cdp, `(document.querySelector('.xterm-rows')?.textContent || '').includes('3025')`, "buffer preserved after hide/show");
    checks.hideShow = true;

    // Hide sidebar → terminal runs edge to edge (left 0 → right innerWidth).
    await cdp.evaluate(`document.querySelector('.topbar-left .icon-btn')?.click()`);
    await waitFor(cdp, `!document.querySelector('.sidebar')`, "sidebar hidden");
    await sleep(250);
    const geometryNoSidebar = await cdp.evaluate(`(() => {
      const pr = document.querySelector('.terminal-panel').getBoundingClientRect();
      const mr = document.querySelector('.main-pane').getBoundingClientRect();
      return { left: pr.left, right: pr.right, width: pr.width, mainLeft: mr.left, innerWidth: window.innerWidth };
    })()`);
    assert(approx(geometryNoSidebar.left, 0), `no-sidebar terminal left ${geometryNoSidebar.left} != 0`);
    assert(approx(geometryNoSidebar.right, geometryNoSidebar.innerWidth), `no-sidebar terminal right ${geometryNoSidebar.right} != innerWidth ${geometryNoSidebar.innerWidth}`);
    assert(approx(geometryNoSidebar.width, geometryNoSidebar.innerWidth), `no-sidebar terminal width ${geometryNoSidebar.width} != innerWidth`);
    checks.geometryNoSidebar = geometryNoSidebar;

    // Restore sidebar geometry.
    await cdp.evaluate(`document.querySelector('.topbar-left .icon-btn')?.click()`);
    await waitFor(cdp, `!!document.querySelector('.sidebar')`, "sidebar shown");
    await sleep(250);
    const geometryRestored = await cdp.evaluate(`(() => {
      const pr = document.querySelector('.terminal-panel').getBoundingClientRect();
      const sr = document.querySelector('.sidebar').getBoundingClientRect();
      return { left: pr.left, right: pr.right, sidebarRight: sr.right, innerWidth: window.innerWidth };
    })()`);
    assert(approx(geometryRestored.left, geometryRestored.sidebarRight), `restored terminal left ${geometryRestored.left} != sidebar right ${geometryRestored.sidebarRight}`);
    assert(approx(geometryRestored.right, geometryRestored.innerWidth), "restored terminal right mismatch");

    // Workspace switch via session click: existing tabs keep running; a new tab
    // opens in the newly selected workspace.
    // Sidebar is workspace-first: expand the workspace B group if it is collapsed.
    await cdp.evaluate(`(() => {
      const sections = Array.from(document.querySelectorAll('.workspace-group'));
      const sec = sections.find((el) => (el.dataset.workspace || '').endsWith('workspace-b'));
      const toggle = sec?.querySelector('.workspace-group-toggle');
      if (sec && toggle && !sec.querySelector('.session-item')) toggle.click();
    })()`);
    await sleep(180);
    const clickedSessionB = await cdp.evaluate(`(() => {
      const items = Array.from(document.querySelectorAll('.session-item'));
      const target = items.find((el) => (el.title || '').startsWith('Workspace B chat') || (el.textContent || '').includes('Workspace B chat'));
      if (!target) return false;
      target.click();
      return true;
    })()`);
    assert(clickedSessionB, "Workspace B session item not found in sidebar");
    await waitFor(
      cdp,
      `(document.querySelector('.topbar-workspace')?.textContent || '').includes('workspace-b') &&
        (document.querySelector('.titlebar-status')?.innerText || '').includes('Ready')`,
      "workspace B active",
      12000,
    );
    await waitFor(cdp, `document.querySelector('.terminal-panel')?.dataset.status === 'running'`, "existing terminal still running in workspace A");
    const cwdAfterSwitch = await cdp.evaluate(`document.querySelector('.terminal-cwd')?.title || ''`);
    assert(cwdAfterSwitch === workspaceA, `existing terminal cwd changed to ${cwdAfterSwitch}`);

    await cdp.evaluate(`document.querySelector('[aria-label="New terminal"]')?.click()`);
    await waitFor(
      cdp,
      `Number(document.querySelector('.terminal-panel')?.dataset.tabs) === 2 &&
        document.querySelectorAll('.terminal-tab.is-active').length === 1 &&
        !(document.querySelector('.terminal-tab.is-active')?.textContent || '').includes('Terminal 1')`,
      "new tab in workspace B",
    );
    await waitFor(
      cdp,
      `document.querySelector('.terminal-cwd')?.title === ${JSON.stringify(workspaceB)} && document.querySelector('.terminal-panel')?.dataset.status === 'running'`,
      "new tab shell running in workspace B",
      12000,
    );
    await typeTerminalCommand(cdp, "pwd");
    await waitFor(
      cdp,
      `(document.querySelector('.terminal-session:not(.is-hidden) .xterm-rows')?.textContent || '').includes(${JSON.stringify(workspaceB)})`,
      "pwd output workspace B",
    );
    await waitForProcessCount(2);

    // Tab 1 is still alive and still attached to workspace A.
    await cdp.evaluate(`document.querySelector('.terminal-tab-label')?.click()`);
    await waitFor(
      cdp,
      `(document.querySelector('.terminal-tab.is-active')?.textContent || '').includes('Terminal 1') &&
        document.querySelector('.terminal-cwd')?.title === ${JSON.stringify(workspaceA)} &&
        document.querySelector('.terminal-panel')?.dataset.status === 'running'`,
      "tab 1 preserved in workspace A",
    );
    // Bring the new tab back for the optional multi-tab screenshot.
    await cdp.evaluate(`Array.from(document.querySelectorAll('.terminal-tab-label')).at(-1)?.click()`);
    await waitFor(
      cdp,
      `document.querySelectorAll('.terminal-tab.is-active').length === 1 &&
        !(document.querySelector('.terminal-tab.is-active')?.textContent || '').includes('Terminal 1')`,
      "new workspace B tab active for screenshot",
    );
    await sleep(250);
    if (screenshotPath) {
      try {
        const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
        writeFileSync(screenshotPath, Buffer.from(shot.data, "base64"));
        log(`screenshot: ${screenshotPath}`);
      } catch {
        // screenshot is optional diagnostics
      }
    }
    checks.workspaceSwitch = { existingTabCwd: cwdAfterSwitch, newTabCwd: workspaceB };

    // Close the window gracefully so before-quit/closed kills all PTYs.
    await cdp.evaluate(`(() => { setTimeout(() => { void window.piDesktop.window.close(); }, 50); return true; })()`);
    await sleep(120);
    cdp.close();
    cdp = null;
    let exited = false;
    for (let i = 0; i < 50; i++) {
      if (childExitCode !== null || child.exitCode !== null) {
        exited = true;
        break;
      }
      await sleep(100);
    }
    await killChild();
    await sleep(400);
    const leftovers = findTerminalProcesses(xdg);
    assert(leftovers.length === 0, `terminal processes left after quit: ${JSON.stringify(leftovers)}`);
    checks.gracefulClose = exited;
    checks.leftoverProcesses = leftovers;

    const consoleErrors = consoleEventsRef;
    checks.consoleErrors = consoleErrors;
    assert(consoleErrors.length === 0, `console errors: ${JSON.stringify(consoleErrors)}`);

    report = { ok: true, checks, tmpRoot, keepTemp };
    log(`console errors: ${consoleEventsRef.length}`);
    console.log("TERMINAL_SMOKE:", JSON.stringify(report));
  } catch (error) {
    const message = error instanceof Error ? error.stack || error.message : String(error);
    console.error("TERMINAL_SMOKE_ERROR:", message);
    if (cdp) {
      try {
        report = {
          ok: false,
          error: message,
          checks,
          consoleEvents: cdp.consoleEvents,
        };
        console.log("TERMINAL_SMOKE:", JSON.stringify(report));
      } catch {
        // ignore
      }
    }
    process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    await killChild();
    if (!keepTemp) {
      try {
        rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        // ignore cleanup failures
      }
    } else {
      log(`kept temp dir: ${tmpRoot}`);
    }
  }
}

main().catch((error) => {
  console.error("TERMINAL_SMOKE_FATAL:", error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});

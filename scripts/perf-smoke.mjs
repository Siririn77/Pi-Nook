#!/usr/bin/env node
/**
 * Pi Nook performance smoke / regression guard.
 *
 * Launches a fully isolated copy of the app (temp XDG config, temp user-data,
 * temp synthetic session with 60 messages / 90 tool calls, local mock OpenAI
 * provider) and checks:
 *   - idle renderer/GPU/main CPU via /proc
 *   - no running CSS/JS animations at idle
 *   - streaming 400 deltas: frame timings, long tasks, main-thread work
 *   - autoscroll stays pinned to the bottom after the stream
 *   - typing latency and scroll responsiveness
 *   - console errors are empty
 *
 * Usage:
 *   npm run build
 *   npm run perf:smoke
 *
 * Env controls:
 *   PERF_CDP_PORT=<port>        CDP port (default: ephemeral free port on 127.0.0.1)
 *   PERF_ATTEMPTS=<n>           attempt count for debugging (default: 1, no hidden retry)
 *   PERF_TIMEOUT_MS=<ms>        global watchdog timeout (default: 120000)
 *   PERF_KEEP=1                 keep temp dirs for debugging
 *   PERF_SMOKE_REPORT=<path>    also write the JSON report to a file
 */

delete process.env.ELECTRON_RUN_AS_NODE;

import { spawn, spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const electronBin = path.join(root, "node_modules", ".bin", "electron");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const keepTemp = process.env.PERF_KEEP === "1";
const tmpRoot = process.env.PERF_SMOKE_CHILD === "1" ? mkdtempSync(path.join(os.tmpdir(), "pi-nook-perf-")) : "";
const xdg = path.join(tmpRoot, "config");
const profile = path.join(tmpRoot, "profile");
const workspace = path.join(tmpRoot, "workspace");
const legacyDir = path.join(tmpRoot, "no-legacy");
const sessionId = "00000000-0000-4000-8000-000000000001";

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function writeReportFile(report) {
  const target = process.env.PERF_SMOKE_REPORT;
  if (!target || !report) return;
  try {
    writeFileSync(target, JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(`PERF_SMOKE_REPORT write failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const perfProfile = process.env.PERF_PROFILE || "default";
const baseThresholds = {
  idleRendererMaxPct: 3,
  idleGpuMaxPct: 3,
  idleMainMaxPct: 3,
  idleAnimationsMax: 0,
  streamMaxFrameMs: 40,
  streamP95FrameMs: 16.8,
  streamMaxFrameTargetMs: 25,
  streamFramesOver50: 0,
  streamLongTasks: 0,
  streamTaskDurationMs: 1500,
  streamScriptDurationMs: 800,
  streamLayoutCount: 180,
  autoscrollGapPx: 2,
  typingMaxFrameMs: 50,
  typingP95FrameMs: 25,
  typingMaxInputMs: 16,
  typingLongTasks: 0,
  scrollMaxFrameMs: 50,
  scrollFramesOver50: 0,
  scrollLongTasks: 0,
};
// CI runs under Xvfb software compositing on shared runners; keep local defaults
// strict and apply an explicit, documented CI-only frame-jitter budget. Functional
// checks (stream completion, idle animations, long tasks, console errors and
// duration/layout work) stay enabled; the strict profile remains the default.
const thresholds = perfProfile === "ci-xvfb"
  ? {
      ...baseThresholds,
      streamMaxFrameMs: 150,
      streamP95FrameMs: 33.4,
      streamFramesOver50: 10,
      streamLongTasks: 10,
      streamTaskDurationMs: 5000,
      streamScriptDurationMs: 3000,
      streamLayoutCount: 600,
      scrollMaxFrameMs: 150,
      scrollFramesOver50: 35,
      scrollLongTasks: 30,
      typingMaxFrameMs: 120,
      typingP95FrameMs: 33.4,
      typingLongTasks: 2,
    }
  : { ...baseThresholds };

function log(msg) {
  console.log(`[perf] ${msg}`);
}

function readTextIfExists(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function makeFixtureSession(cwd) {
  let clock = Date.parse("2026-01-01T00:00:00.000Z");
  const ts = () => new Date((clock += 50)).toISOString();
  const header = {
    type: "session",
    version: 3,
    id: sessionId,
    timestamp: ts(),
    cwd,
  };
  let parentId = null;
  let counter = 0;
  const entries = [];
  const push = (entry) => {
    counter += 1;
    const id = `p${counter.toString(16).padStart(8, "0")}`;
    const full = { id, parentId, timestamp: ts(), ...entry };
    parentId = id;
    entries.push(full);
    return id;
  };
  push({ type: "model_change", provider: "mock", modelId: "mock-model" });
  push({ type: "thinking_level_change", thinkingLevel: "off" });
  for (let i = 0; i < 30; i++) {
    push({
      type: "message",
      message: {
        role: "user",
        content: [{ type: "text", text: `Perf turn ${i + 1}: inspect the synthetic workspace and summarize findings.` }],
        timestamp: Date.now() + i,
      },
    });
    const calls = [];
    for (let j = 0; j < 3; j++) {
      const callId = `call_${i}_${j}`;
      const toolName = j === 0 ? "bash" : j === 1 ? "read" : "grep";
      const args =
        j === 0
          ? { command: "git status --short && ls -la" }
          : j === 1
            ? { path: "src/main.tsx" }
            : { pattern: "refresh", path: "src" };
      calls.push({ type: "toolCall", id: callId, name: toolName, arguments: args });
    }
    const code = Array.from({ length: 12 }, (_, k) => `const value${k} = ${i} + ${k};`).join("\n");
    const md = [
      `## Turn ${i + 1} notes\n\n`,
      "Short **summary** with `inline code` and a list:\n\n",
      "- item one\n- item two\n- item three\n\n",
      "```ts\n" + code + "\n```\n\n",
      "| Field | Value |\n| --- | --- |\n",
      `| Turn | ${i + 1} |\n| Mode | synthetic |\n`,
    ].join("");
    push({
      type: "message",
      message: {
        role: "assistant",
        model: "mock-model",
        provider: "mock",
        api: "openai-completions",
        stopReason: "toolUse",
        timestamp: Date.now() + i,
        usage: { input: 1000, output: 200, totalTokens: 1200 },
        content: [
          { type: "thinking", thinking: "Inspecting synthetic workspace state." },
          ...calls,
          { type: "text", text: md },
        ],
      },
    });
    for (const call of calls) {
      push({
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: "text", text: `synthetic output for ${call.id}` }],
          isError: false,
          timestamp: Date.now() + i,
        },
      });
    }
  }
  return [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

function writeIsolatedConfig(mockPort) {
  mkdirSync(path.join(xdg, "pi-nook", "agent"), { recursive: true });
  mkdirSync(profile, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const agentDir = path.join(xdg, "pi-nook", "agent");
  const sessionDirName = `--${workspace.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "")}--`;
  const sessionDir = path.join(agentDir, "sessions", sessionDirName);
  mkdirSync(sessionDir, { recursive: true });
  const sessionPath = path.join(sessionDir, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`);
  writeFileSync(sessionPath, makeFixtureSession(workspace));
  writeFileSync(
    path.join(agentDir, "models.json"),
    JSON.stringify(
      {
        providers: {
          mock: {
            baseUrl: `http://127.0.0.1:${mockPort}/v1`,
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
  writeFileSync(
    path.join(xdg, "pi-nook", "prefs.json"),
    JSON.stringify(
      {
        windowBounds: { x: 20, y: 20, width: 1280, height: 800, maximized: false },
        lastSessionPath: sessionPath,
        lastWorkspace: workspace,
        recentWorkspaces: [workspace],
      },
      null,
      2,
    ),
  );
  return sessionPath;
}

function startMockProvider() {
  let streamCount = 0;
  const md = [
    "## Performance probe\n\n",
    "Here is a short explanation with **bold**, `inline code`, and a list:\n\n",
    "- first item with some text\n",
    "- second item with more text\n",
    "- third item with even more text\n\n",
    "```\n",
    Array.from({ length: 30 }, (_, i) => `const value${i} = computeSomething(${i}, "perf test");`).join("\n"),
    "\n```\n\n",
    "After the code block we continue with a table:\n\n",
    "| Metric | Value | Notes |\n| --- | --- | --- |\n",
    "| Frames | 60 | smooth |\n",
    "| Long tasks | 0 | ideal |\n\n",
  ].join("");
  const sizes = [3, 5, 4, 6, 2, 7];
  const deltas = [];
  let offset = 0;
  let sizeIndex = 0;
  while (offset < md.length) {
    const size = sizes[sizeIndex % sizes.length];
    deltas.push(md.slice(offset, offset + size));
    offset += size;
    sizeIndex += 1;
  }
  const chunk = (payload, delta, finish = null, usage = null) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-mock",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: payload.model || "mock-model",
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage ? { usage } : {}),
    })}\n\n`;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunkData) => (body += chunkData));
    req.on("end", () => {
      if (req.method !== "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "mock-model", object: "model" }] }));
        return;
      }
      let payload = {};
      try {
        payload = JSON.parse(body || "{}");
      } catch {}
      if (payload.stream === false) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "chatcmpl-mock",
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: payload.model || "mock-model",
            choices: [{ index: 0, message: { role: "assistant", content: md }, finish_reason: "stop" }],
            usage: { prompt_tokens: 1200, completion_tokens: deltas.length, total_tokens: 1200 + deltas.length },
          }),
        );
        return;
      }
      streamCount += 1;
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.flushHeaders();
      res.socket?.setNoDelay(true);
      res.write(chunk(payload, { role: "assistant", content: "" }));
      let index = 0;
      const timer = setInterval(() => {
        if (res.destroyed) {
          clearInterval(timer);
          return;
        }
        if (index < deltas.length) {
          res.write(chunk(payload, { content: deltas[index] }));
          index += 1;
          return;
        }
        clearInterval(timer);
        res.write(
          chunk(payload, {}, "stop", {
            prompt_tokens: 1200,
            completion_tokens: deltas.length,
            total_tokens: 1200 + deltas.length,
          }),
        );
        setTimeout(() => {
          if (!res.destroyed) {
            res.write("data: [DONE]\n\n");
            res.end();
          }
        }, 70);
      }, 10);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      let closePromise = null;
      const close = () => {
        if (closePromise) return closePromise;
        closePromise = new Promise((done) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            done();
          };
          try {
            server.closeAllConnections?.();
          } catch {}
          try {
            server.close(finish);
          } catch {
            finish();
          }
          const timer = setTimeout(finish, 500);
          if (typeof timer.unref === "function") timer.unref();
        });
        return closePromise;
      };
      resolve({
        server,
        port: address.port,
        get streamCount() {
          return streamCount;
        },
        close,
      });
    });
  });
}

async function connectCdp(port, timeoutMs = 30000, options = {}) {
  const { child = null, logs = null, getExitInfo = null } = options || {};
  const logTail = () => {
    if (typeof logs !== "function") return "";
    try {
      return String(logs() || "").slice(-2000);
    } catch {
      return "";
    }
  };
  const exitNow = () => {
    if (typeof getExitInfo === "function") {
      try {
        const info = getExitInfo();
        if (info) return info;
      } catch {}
    }
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      return { code: child.exitCode, signal: child.signalCode };
    }
    return null;
  };
  let target;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const exitInfo = exitNow();
    if (exitInfo) {
      const tail = logTail();
      const detail = exitInfo.error
        ? `: ${exitInfo.error}`
        : ` (code=${exitInfo.code ?? null}, signal=${exitInfo.signal ?? null})`;
      throw new Error(
        `Electron exited before CDP target appeared${detail}${tail ? `\n--- electron logs ---\n${tail}` : ""}`,
      );
    }
    try {
      const fetchOptions =
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? { signal: AbortSignal.timeout(2000) }
          : undefined;
      const res = await fetch(`http://127.0.0.1:${port}/json`, fetchOptions);
      const targets = await res.json();
      target = targets.find((item) => item.type === "page");
      if (target) break;
    } catch {}
    await sleep(250);
  }
  if (!target) {
    const tail = logTail();
    throw new Error(`CDP target did not appear on port ${port} after ${timeoutMs}ms${tail ? `\n--- electron logs ---\n${tail}` : ""}`);
  }
  let ws;
  try {
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.removeEventListener("open", onOpen);
        ws.removeEventListener("error", onError);
        if (error) reject(error);
        else resolve();
      };
      const onOpen = () => finish(null);
      const onError = (event) => finish(new Error(`CDP WebSocket error${event?.message ? `: ${event.message}` : ""}`));
      const timer = setTimeout(() => finish(new Error("CDP WebSocket open timeout after 10000ms")), 10000);
      ws.addEventListener("open", onOpen, { once: true });
      ws.addEventListener("error", onError, { once: true });
    });
  } catch (error) {
    try {
      ws?.close();
    } catch {}
    const tail = logTail();
    throw new Error(
      `CDP WebSocket failed on port ${port}: ${error?.message || error}${tail ? `\n--- electron logs ---\n${tail}` : ""}`,
    );
  }
  let nextId = 1;
  const pending = new Map();
  const consoleEvents = [];
  let closed = false;
  const rejectPending = (reason) => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      try {
        entry.reject(reason);
      } catch {}
    }
  };
  ws.addEventListener("close", () => {
    closed = true;
    rejectPending(new Error("CDP connection closed"));
  });
  ws.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (message.id && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
      return;
    }
    if (message.method === "Runtime.consoleAPICalled") {
      consoleEvents.push({
        type: message.params.type,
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
    } else if (message.method === "Log.entryAdded") {
      consoleEvents.push({
        type: "log-" + message.params.entry.level,
        text: message.params.entry.text,
      });
    }
  });
  const send = (method, params = {}, timeoutMs = 0) =>
    new Promise((resolve, reject) => {
      if (closed) {
        reject(new Error("CDP connection closed"));
        return;
      }
      const id = nextId++;
      let timer = null;
      const entry = {
        resolve: (value) => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          resolve(value);
        },
        reject: (error) => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          reject(error);
        },
      };
      pending.set(id, entry);
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!pending.has(id)) return;
          pending.delete(id);
          entry.reject(new Error(method === "Runtime.evaluate" ? "evaluate timeout" : `CDP ${method} timeout`));
        }, timeoutMs);
      }
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        if (pending.delete(id)) entry.reject(error);
      }
    });
  try {
    await send("Runtime.enable", {}, 10000);
    await send("Page.enable", {}, 10000);
    await send("Log.enable", {}, 10000);
  } catch (error) {
    closed = true;
    rejectPending(new Error("CDP connection closed"));
    try {
      ws.close();
    } catch {}
    const tail = logTail();
    throw new Error(
      `CDP setup failed on port ${port}: ${error?.message || error}${tail ? `\n--- electron logs ---\n${tail}` : ""}`,
    );
  }
  const evaluate = async (expression, timeoutMs = 15000) => {
    const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (res.exceptionDetails) {
      throw new Error(
        (res.exceptionDetails.text || "evaluate error") +
          " " +
          (res.exceptionDetails.exception?.description || ""),
      );
    }
    return res.result?.value;
  };
  const close = () => {
    if (closed) return;
    closed = true;
    rejectPending(new Error("CDP connection closed"));
    try {
      ws.close();
    } catch {}
  };
  return { send, evaluate, close, consoleEvents };
}

function childEnv() {
  const env = { ...process.env };
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "PI_CODING_AGENT",
    "PI_CODING_AGENT_DIR",
    "PI_CODING_AGENT_SESSION_DIR",
    "PI_MODEL",
    "PI_PROVIDER",
    "PI_REASONING_LEVEL",
    "PI_SESSION_FILE",
    "PI_SESSION_ID",
    "PI_NOOK_AGENT_DIR",
    "PI_NOOK_CONFIG_DIR",
    "PI_NOOK_SESSION_DIR",
    "PI_NOOK_EXTERNAL_PI",
    "PI_DESKTOP_PI_BINARY",
    "NODE_OPTIONS",
    "PI_NOOK_EVAL_CDP_PORT",
    "CDP_PORT",
  ]) {
    delete env[key];
  }
  env.XDG_CONFIG_HOME = xdg;
  env.PI_NOOK_LEGACY_AGENT_DIR = legacyDir;
  env.PI_NOOK_SMOKE_CLEAN = "1";
  env.PI_NOOK_EVAL_HEADLESS = "1";
  return env;
}

function listProcesses() {
  const result = [];
  let entries = [];
  try {
    entries = readdirSync("/proc");
  } catch {
    return result;
  }
  for (const pid of entries) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
      if (!cmd.includes(profile) || !/electron/i.test(cmd)) continue;
      if (cmd.includes("--type=zygote") || cmd.includes("--type=utility") || cmd.includes("--type=crashpad")) continue;
      if (cmd.includes("node_modules/.bin/electron") || /(^|\/)node\s/.test(cmd)) continue;
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const after = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ticks = Number(after[11]) + Number(after[12]);
      let kind = "main";
      if (cmd.includes("--type=renderer")) kind = "renderer";
      else if (cmd.includes("--type=gpu-process")) kind = "gpu";
      result.push({ pid: Number(pid), kind, ticks });
    } catch {}
  }
  return result;
}

async function measureIdleCpu(windowMs = 1800, warmMs = 500) {
  await sleep(warmMs);
  const before = listProcesses();
  const t0 = Date.now();
  await sleep(windowMs);
  const after = listProcesses();
  const dt = (Date.now() - t0) / 1000;
  const result = { renderer: 0, gpu: 0, main: 0 };
  for (const proc of after) {
    const previous = before.find((item) => item.pid === proc.pid)?.ticks ?? proc.ticks;
    const pct = ((proc.ticks - previous) / 100 / dt) * 100;
    if (proc.kind === "renderer") result.renderer += pct;
    else if (proc.kind === "gpu") result.gpu += pct;
    else result.main += pct;
  }
  return {
    renderer: Number(result.renderer.toFixed(1)),
    gpu: Number(result.gpu.toFixed(1)),
    main: Number(result.main.toFixed(1)),
  };
}

function frameStats(frames) {
  const sorted = frames.filter((value) => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const quantile = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    frames: sorted.length,
    avg: Number((sum / sorted.length).toFixed(1)),
    p50: Number(quantile(0.5).toFixed(1)),
    p95: Number(quantile(0.95).toFixed(1)),
    p99: Number(quantile(0.99).toFixed(1)),
    max: Number(sorted[sorted.length - 1].toFixed(1)),
    over33: sorted.filter((value) => value > 33).length,
    over50: sorted.filter((value) => value > 50).length,
    over100: sorted.filter((value) => value > 100).length,
  };
}

function readSystemCpuSnapshot() {
  const snapshot = new Map();
  let entries = [];
  try {
    entries = readdirSync("/proc");
  } catch {
    return snapshot;
  }
  for (const pid of entries) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const after = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const ticks = Number(after[11]) + Number(after[12]);
      const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim();
      snapshot.set(Number(pid), { ticks, cmd: cmd.slice(0, 160) });
    } catch {}
  }
  return snapshot;
}

async function collectSystemDiagnostics() {
  const before = readSystemCpuSnapshot();
  const t0 = Date.now();
  await sleep(300);
  const after = readSystemCpuSnapshot();
  const dt = Math.max(0.001, (Date.now() - t0) / 1000);
  const top = [];
  for (const [pid, proc] of after) {
    const prev = before.get(pid);
    const deltaTicks = proc.ticks - (prev?.ticks ?? proc.ticks);
    const cpuPct = (deltaTicks / 100 / dt) * 100;
    if (cpuPct >= 0.5) top.push({ pid, cpuPct: Number(cpuPct.toFixed(1)), cmd: proc.cmd });
  }
  top.sort((a, b) => b.cpuPct - a.cpuPct);
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  return {
    capturedAt: new Date().toISOString(),
    cores: os.cpus().length,
    loadavg: os.loadavg().map((value) => Number(value.toFixed(2))),
    freeMemPct: Number(((freeMem / totalMem) * 100).toFixed(1)),
    topCpuProcesses: top.slice(0, 6),
  };
}

async function main() {
  const logs = [];
  const explicitPortValue = process.env.PERF_CDP_PORT;
  let cdpPort = 0;
  let mock = null;
  let child = null;
  let spawnError = null;
  let cdp = null;
  let report = null;
  let watchdogTimer = null;
  let watchdogTriggered = false;
  let killPromise = null;

  const childExited = () => Boolean(child && (child.exitCode !== null || child.signalCode !== null));
  const waitChildExit = async (ms) => {
    const start = Date.now();
    while (!childExited() && Date.now() - start < ms) await sleep(25);
    return childExited();
  };
  const signalChild = (signal) => {
    if (!child?.pid) return false;
    try {
      process.kill(-child.pid, signal);
      return true;
    } catch {
      try {
        child.kill(signal);
        return true;
      } catch {
        return false;
      }
    }
  };
  const killChild = () => {
    if (killPromise) return killPromise;
    killPromise = (async () => {
      if (!child?.pid || childExited()) return;
      signalChild("SIGTERM");
      if (await waitChildExit(1500)) return;
      signalChild("SIGKILL");
      await waitChildExit(1000);
    })();
    return killPromise;
  };
  const makeErrorReport = (message, extra = {}) => ({
    ok: false,
    generatedAt: new Date().toISOString(),
    error: message,
    timedOut: extra.timedOut === true,
    thresholds,
    checks: {},
    failedChecks: [],
    cdpPort,
    ...extra,
  });

  try {
    if (!existsSync(electronBin)) throw new Error("Electron is not installed (node_modules missing)");
    if (!existsSync(path.join(root, "dist", "index.html")) || !existsSync(path.join(root, "dist-electron", "main.mjs"))) {
      throw new Error("dist is missing; run `npm run build` before `npm run perf:smoke`");
    }
    const sanitizedChildEnv = childEnv();
    if (explicitPortValue && String(explicitPortValue).trim()) {
      const parsed = Number(explicitPortValue);
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
        throw new Error(`Invalid PERF_CDP_PORT: ${explicitPortValue}`);
      }
      cdpPort = parsed;
      log(`cdp port: ${cdpPort} (PERF_CDP_PORT)`);
    } else {
      cdpPort = await findFreePort();
      log(`cdp port: ${cdpPort} (ephemeral)`);
    }
    mock = await startMockProvider();
    const sessionPath = writeIsolatedConfig(mock.port);
    log(`isolated config: ${tmpRoot}`);
    log(`session: ${sessionPath}`);
    log(`mock provider: http://127.0.0.1:${mock.port}/v1`);

    child = spawn(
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
        env: sanitizedChildEnv,
      },
    );
    child.stdout.on("data", (data) => logs.push(data.toString()));
    child.stderr.on("data", (data) => logs.push(data.toString()));
    child.once("error", (error) => {
      spawnError = error;
      logs.push(`[spawn error] ${error?.message || error}\n`);
    });

    const watchdogMsRaw = Number(process.env.PERF_TIMEOUT_MS || 120000);
    const watchdogMs = Number.isFinite(watchdogMsRaw) && watchdogMsRaw > 0 ? watchdogMsRaw : 120000;
    watchdogTimer = setTimeout(() => {
      if (watchdogTriggered) return;
      watchdogTriggered = true;
      const message = `perf smoke watchdog timeout after ${watchdogMs}ms`;
      const timedOutReport = makeErrorReport(message, {
        timedOut: true,
        failedChecks: ["watchdogTimeout"],
        logsTail: logs.join("").slice(-3000),
      });
      log("failed checks: watchdogTimeout");
      log(message);
      writeReportFile(timedOutReport);
      console.error("PERF_SMOKE_ERROR:", message);
      console.log("PERF_SMOKE:", JSON.stringify(timedOutReport));
      try {
        cdp?.close();
      } catch {}
      Promise.allSettled([killChild(), mock?.close?.()]).finally(() => {
        if (!keepTemp) {
          try {
            rmSync(tmpRoot, { recursive: true, force: true });
          } catch {}
        } else {
          log(`kept temp dir: ${tmpRoot}`);
        }
        process.exit(1);
      });
    }, watchdogMs);

    cdp = await connectCdp(cdpPort, 30000, {
      child,
      logs: () => logs.join(""),
      getExitInfo: () => {
        if (spawnError) return { error: spawnError?.message || String(spawnError), code: null, signal: null };
        if (child && (child.exitCode !== null || child.signalCode !== null)) {
          return { code: child.exitCode, signal: child.signalCode };
        }
        return null;
      },
    });
    const evalT = (expression, timeoutMs = 15000) => cdp.evaluate(expression, timeoutMs);
    try {
      await cdp.send("Page.bringToFront");
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    } catch {}
    await cdp.send("Performance.enable").catch(() => {});

    const waitReady = async () => {
      for (let i = 0; i < 180; i++) {
        await sleep(200);
        try {
          const state = await evalT(
            `(() => {
              const status = document.querySelector('.titlebar-status')?.innerText.replace(/\\s+/g, ' ').trim() || '';
              const model = document.querySelector('.composer-chip-model')?.innerText.trim() || '';
              return { status, model, rows: document.querySelectorAll('.message-row').length };
            })()`,
            4000,
          );
          if (state.status.includes("Ready") && state.model !== "No model" && state.rows >= 60) return true;
        } catch {}
      }
      return false;
    };
    const ready = await waitReady();
    if (!ready) {
      const snapshot = await evalT(
        `({ status: document.querySelector('.titlebar-status')?.innerText || null, rows: document.querySelectorAll('.message-row').length, model: document.querySelector('.composer-chip-model')?.innerText || null })`,
        3000,
      ).catch(() => null);
      throw new Error(`app did not reach Ready with fixture session: ${JSON.stringify(snapshot)}`);
    }
    await sleep(800);

    const modelSwitch = await evalT(
      `(async () => { try { return JSON.stringify(await window.piDesktop.rpc.command({ type: "set_model", provider: "mock", modelId: "mock-model" })); } catch (error) { return String(error); } })()`,
    );
    if (!String(modelSwitch).includes("mock-model") && !String(modelSwitch).includes("Mock Model")) {
      log(`set_model response: ${String(modelSwitch).slice(0, 160)}`);
    }
    await sleep(250);

    const dom = await evalT(
      `(() => {
        const rows = Array.from(document.querySelectorAll('.message-row'));
        const assistants = Array.from(document.querySelectorAll('.message-assistant'));
        const last = assistants[assistants.length - 1];
        const sc = document.querySelector('.chat-scroll');
        return {
          all: document.querySelectorAll('*').length,
          messages: rows.length,
          assistants: assistants.length,
          tools: document.querySelectorAll('.tool-card').length,
          spin: document.querySelectorAll('.spinner, .spin').length,
          codeBlocks: last?.querySelectorAll('.code-block').length || 0,
          tables: last?.querySelectorAll('table').length || 0,
          scrollHeight: sc?.scrollHeight || 0,
          gap: sc ? Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight) : null,
          runningAnimations: document.getAnimations?.().filter((a) => a.playState === "running").length ?? 0,
          backdropTopbar: getComputedStyle(document.querySelector('.topbar') || document.body).backdropFilter,
          backdropComposer: getComputedStyle(document.querySelector('.composer') || document.body).backdropFilter,
        };
      })()`,
    );

    // Let startup/background settling finish before the official idle sample.
    // CI runners can be much slower than local machines, so poll quiet short
    // windows until CPU/animations stay within the active profile's limits
    // (the official sample below still fails if real steady-state idle busy).
    const idleSettleDeadline = Date.now() + 15000;
    let idleSettleQuiet = 0;
    while (Date.now() < idleSettleDeadline && idleSettleQuiet < 2) {
      const sample = await measureIdleCpu(450, 50);
      let animations = 1;
      try {
        animations = await evalT(
          `document.getAnimations?.().filter((a) => a.playState === "running").length ?? 0`,
        );
      } catch {}
      const quiet =
        sample.renderer <= thresholds.idleRendererMaxPct &&
        sample.gpu <= thresholds.idleGpuMaxPct &&
        sample.main <= thresholds.idleMainMaxPct &&
        animations <= thresholds.idleAnimationsMax;
      idleSettleQuiet = quiet ? idleSettleQuiet + 1 : 0;
      if (!quiet) await sleep(250);
    }
    const idleCpu = await measureIdleCpu();
    const idleAnimations = await evalT(
      `document.getAnimations?.().filter((a) => a.playState === "running").length ?? 0`,
    );

    // ---------- Streaming performance ----------
    await evalT(`(() => {
      window.__perfSmoke = {
        frames: [], slowFrames: [], marks: {}, longtasks: [], mutations: 0, active: false, reveal: [], baselineAssistants: 0, baselineLastKey: "",
        start() {
          this.active = true; this.frames = []; this.slowFrames = []; this.marks = {}; this.longtasks = []; this.mutations = 0; this.reveal = []; this.t0 = performance.now();
          this.baselineAssistants = document.querySelectorAll('.message-assistant').length;
          this.baselineLastKey = document.querySelector('.message-assistant:last-child')?.getAttribute('data-message-key') || '';
          let last = this.t0;
          const tick = (t) => {
            if (!this.active) return;
            const dt = t - last;
            this.frames.push(dt);
            if (dt > 20 && this.slowFrames.length < 12) this.slowFrames.push({ atMs: Math.round(t - this.t0), frameMs: Math.round(dt * 10) / 10 });
            last = t;
            const rows = document.querySelectorAll('.message-assistant');
            const lastRow = rows[rows.length - 1];
            if (lastRow && lastRow.getAttribute('data-message-key') !== this.baselineLastKey) {
              const md = lastRow.querySelector('.markdown');
              this.reveal.push({ t: Math.round(t - this.t0), chars: md ? Number(md.getAttribute('data-stream-chars') || 0) : 0 });
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
          try {
            this.obs = new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) this.longtasks.push(Math.round(entry.duration));
            });
            this.obs.observe({ entryTypes: ["longtask"] });
          } catch {}
          const target = document.querySelector('.thread') || document.body;
          this.mo = new MutationObserver((records) => { this.mutations += records.length; });
          this.mo.observe(target, { subtree: true, childList: true, characterData: true, attributes: true });
        },
        mark(name) { this.marks[name] = Math.round(performance.now() - this.t0); },
        stop() {
          this.active = false;
          try { this.obs?.disconnect(); this.mo?.disconnect(); } catch {}
          return {
            frames: this.frames,
            slowFrames: this.slowFrames,
            marks: this.marks,
            longtaskCount: this.longtasks.length,
            longtaskMax: Math.max(0, ...this.longtasks),
            longtaskTotal: this.longtasks.reduce((a, b) => a + b, 0),
            mutations: this.mutations,
            reveal: this.reveal,
            duration: Math.round(performance.now() - this.t0),
          };
        },
      };
      return true;
    })()`);
    const getMetrics = async () =>
      Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((metric) => [metric.name, metric.value]));
    const durationMetricKeys = new Set(["TaskDuration", "ScriptDuration", "LayoutDuration", "RecalcStyleDuration"]);
    const rawMetricKeys = ["LayoutCount", "RecalcStyleCount", "Nodes", "JSHeapUsedSize"];
    const diffMetrics = (before, after) => {
      if (!before || typeof before !== "object" || !after || typeof after !== "object") {
        throw new Error("perf metrics unavailable: Performance.getMetrics returned no data");
      }
      const out = {};
      for (const key of [...durationMetricKeys, ...rawMetricKeys]) {
        const beforeValue = before[key];
        const afterValue = after[key];
        if (
          typeof beforeValue !== "number" ||
          typeof afterValue !== "number" ||
          !Number.isFinite(beforeValue) ||
          !Number.isFinite(afterValue)
        ) {
          throw new Error(
            `perf metric missing or non-numeric: ${key} (before=${String(beforeValue)}, after=${String(afterValue)})`,
          );
        }
        const delta = afterValue - beforeValue;
        // CDP duration metrics are reported in seconds; expose milliseconds so
        // the thresholds (streamTaskDurationMs / streamScriptDurationMs) are meaningful.
        out[key] = durationMetricKeys.has(key) ? Number((delta * 1000).toFixed(2)) : delta;
      }
      return out;
    };

    const streamsBefore = mock.streamCount;
    const metricsBefore = await getMetrics();
    await evalT(`window.__perfSmoke.start()`);
    await evalT(`(() => {
      const ta = document.querySelector('.composer-input');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(ta, "Run the synthetic perf stream");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      ta.focus();
    })()`);
    await sleep(60);
    const sendState = await evalT(
      `(() => { const b = document.querySelector('.composer-send-btn'); return { clicked: Boolean(b), disabled: b?.disabled }; })()`,
    );
    await evalT(`window.__perfSmoke.mark("send"); document.querySelector('.composer-send-btn')?.click()`);
    let sawBusy = false;
    for (let i = 0; i < 180; i++) {
      await sleep(30);
      try {
        const busy = await evalT(
          `Boolean(document.querySelector('.titlebar-status')?.innerText.includes('Working'))`,
          3000,
        );
        if (busy) {
          sawBusy = true;
          break;
        }
      } catch {}
    }
    let sawReady = false;
    for (let i = 0; i < 600; i++) {
      await sleep(40);
      try {
        const status = await evalT(
          `document.querySelector('.titlebar-status')?.innerText.replace(/\\s+/g, ' ').trim()`,
          3000,
        );
        if (status?.includes("Ready")) {
          sawReady = true;
          break;
        }
      } catch {}
    }
    await evalT(`window.__perfSmoke.mark("ready")`);
    await sleep(250);
    const streamRaw = await evalT(`window.__perfSmoke.mark("stop"); window.__perfSmoke.stop()`);
    const metricsAfter = await getMetrics();
    const streamFrames = frameStats(streamRaw.frames);
    const streamMetrics = diffMetrics(metricsBefore, metricsAfter);
    const revealSamples = Array.isArray(streamRaw.reveal) ? streamRaw.reveal : [];
    const cadence = (() => {
      let updates = 0;
      let maxStep = 0;
      let maxChars = 0;
      let lastChars = null;
      let lastChangeAt = null;
      const intervals = [];
      for (const sample of revealSamples) {
        const chars = Number(sample.chars) || 0;
        if (lastChars === null) {
          lastChars = chars;
          maxChars = Math.max(maxChars, chars);
          continue;
        }
        if (chars > lastChars) {
          updates += 1;
          maxStep = Math.max(maxStep, chars - lastChars);
          if (lastChangeAt !== null) intervals.push(sample.t - lastChangeAt);
          lastChangeAt = sample.t;
          lastChars = chars;
        } else if (chars < lastChars) {
          lastChars = chars;
        }
        maxChars = Math.max(maxChars, chars);
      }
      intervals.sort((a, b) => a - b);
      const p95IntervalMs = intervals.length ? intervals[Math.min(intervals.length - 1, Math.floor(intervals.length * 0.95))] : 0;
      const medianIntervalMs = intervals.length ? intervals[Math.floor(intervals.length / 2)] : 0;
      const span = revealSamples.length > 1 ? Math.max(1, revealSamples[revealSamples.length - 1].t - revealSamples[0].t) : 1;
      return {
        samples: revealSamples.length,
        updates,
        maxStep,
        maxChars,
        medianIntervalMs,
        p95IntervalMs,
        cadenceHz: Number(((updates * 1000) / span).toFixed(1)),
        firstSampleChars: revealSamples.length ? Number(revealSamples[0].chars) || 0 : 0,
      };
    })();
    const streamCheck = await evalT(
      `(() => {
        const assistants = Array.from(document.querySelectorAll('.message-assistant'));
        const last = assistants[assistants.length - 1];
        const text = last?.innerText || "";
        const sc = document.querySelector('.chat-scroll');
        return {
          probes: (text.match(/Performance probe/g) || []).length,
          afterCode: (text.match(/After the code block/g) || []).length,
          codeBlocks: last?.querySelectorAll('.code-block').length || 0,
          tables: last?.querySelectorAll('table').length || 0,
          textLength: text.length,
          activeMarks: document.querySelectorAll('.logo-mark.is-active').length,
          gap: sc ? Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight) : null,
        };
      })()`,
      5000,
    );

    // ---------- Typing responsiveness ----------
    const typing = await evalT(
      `(async () => {
        const input = document.querySelector('.composer-input');
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        const frames = [];
        let active = true;
        let last = performance.now();
        const tick = (t) => { if (!active) return; frames.push(t - last); last = t; requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
        const longtasks = [];
        let obs = null;
        try {
          obs = new PerformanceObserver((list) => { for (const entry of list.getEntries()) longtasks.push(Math.round(entry.duration)); });
          obs.observe({ entryTypes: ["longtask"] });
        } catch {}
        const latencies = [];
        for (let i = 0; i < 40; i++) {
          setter.call(input, "x".repeat((i % 12) + 1));
          const t0 = performance.now();
          input.dispatchEvent(new Event("input", { bubbles: true }));
          latencies.push(performance.now() - t0);
          await new Promise((resolve) => setTimeout(resolve, 16));
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        active = false;
        try { obs?.disconnect(); } catch {}
        setter.call(input, "");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return {
          frames,
          maxInputMs: Math.max(...latencies),
          avgInputMs: latencies.reduce((a, b) => a + b, 0) / latencies.length,
          longtaskCount: longtasks.length,
          longtaskMax: Math.max(0, ...longtasks),
        };
      })()`,
      20000,
    );
    const typingFrames = frameStats(typing.frames);

    // ---------- Scroll responsiveness ----------
    const scroll = await evalT(
      `(async () => {
        const sc = document.querySelector('.chat-scroll');
        const frames = [];
        let active = true;
        let last = performance.now();
        const tick = (t) => { if (!active) return; frames.push(t - last); last = t; requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
        const longtasks = [];
        let obs = null;
        try {
          obs = new PerformanceObserver((list) => { for (const entry of list.getEntries()) longtasks.push(Math.round(entry.duration)); });
          obs.observe({ entryTypes: ["longtask"] });
        } catch {}
        const max = Math.max(0, sc.scrollHeight - sc.clientHeight);
        for (let i = 0; i <= 20; i++) {
          sc.scrollTop = Math.round(max * (1 - i / 20));
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        for (let i = 0; i <= 20; i++) {
          sc.scrollTop = Math.round(max * (i / 20));
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        active = false;
        try { obs?.disconnect(); } catch {}
        sc.scrollTop = sc.scrollHeight;
        await new Promise((resolve) => requestAnimationFrame(resolve));
        return {
          frames,
          longtaskCount: longtasks.length,
          longtaskMax: Math.max(0, ...longtasks),
          gapAfter: Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight),
        };
      })()`,
      20000,
    );
    const scrollFrames = frameStats(scroll.frames);

    const consoleErrors = cdp.consoleEvents.filter(
      (event) => event.type === "error" || event.type === "exception" || event.type === "log-error",
    );

    const checks = {
      sessionLoaded: dom.messages >= 60 && dom.assistants >= 30 && dom.tools >= 80,
      sessionMarkdown: dom.codeBlocks >= 1 && dom.tables >= 1,
      idleRendererCpu: idleCpu.renderer <= thresholds.idleRendererMaxPct,
      idleGpuCpu: idleCpu.gpu <= thresholds.idleGpuMaxPct,
      idleMainCpu: idleCpu.main <= thresholds.idleMainMaxPct,
      idleNoRunningAnimations: idleAnimations <= thresholds.idleAnimationsMax,
      streamCompleted: sawBusy && sawReady && mock.streamCount - streamsBefore === 1,
      streamFramesMeasured: Boolean(streamFrames) && streamFrames.frames >= 30,
      streamMaxFrame: Boolean(streamFrames) && streamFrames.max <= thresholds.streamMaxFrameMs,
      streamP95Frame: Boolean(streamFrames) && streamFrames.p95 <= thresholds.streamP95FrameMs,
      streamFramesOver50: Boolean(streamFrames) && streamFrames.over50 <= thresholds.streamFramesOver50,
      streamLongTasks: streamRaw.longtaskCount <= thresholds.streamLongTasks,
      streamTaskDuration: streamMetrics.TaskDuration <= thresholds.streamTaskDurationMs,
      streamScriptDuration: streamMetrics.ScriptDuration <= thresholds.streamScriptDurationMs,
      streamLayoutCount: streamMetrics.LayoutCount <= thresholds.streamLayoutCount,
      streamContent: streamCheck.probes >= 1 && streamCheck.afterCode >= 1 && streamCheck.textLength >= 100,
      autoscrollPinned: streamCheck.gap !== null && Math.abs(streamCheck.gap) <= thresholds.autoscrollGapPx,
      typingMeasured: Boolean(typingFrames) && typingFrames.frames >= 10,
      typingMaxFrame: Boolean(typingFrames) && typingFrames.max <= thresholds.typingMaxFrameMs,
      typingP95Frame: Boolean(typingFrames) && typingFrames.p95 <= thresholds.typingP95FrameMs,
      typingMaxInput: typing.maxInputMs <= thresholds.typingMaxInputMs,
      typingLongTasks: typing.longtaskCount <= thresholds.typingLongTasks,
      scrollMeasured: Boolean(scrollFrames) && scrollFrames.frames >= 20,
      scrollMaxFrame: Boolean(scrollFrames) && scrollFrames.max <= thresholds.scrollMaxFrameMs,
      scrollFramesOver50: Boolean(scrollFrames) && scrollFrames.over50 <= thresholds.scrollFramesOver50,
      scrollLongTasks: scroll.longtaskCount <= thresholds.scrollLongTasks,
      consoleClean: consoleErrors.length === 0,
    };
    const ok = Object.values(checks).every(Boolean);
    const failed = Object.entries(checks)
      .filter(([, value]) => !value)
      .map(([key]) => key);
    report = {
      ok,
      timedOut: false,
      generatedAt: new Date().toISOString(),
      profile: perfProfile,
      cdpPort,
      thresholds,
      failedChecks: failed,
      advisory: {
        streamMaxFrameTargetMs: thresholds.streamMaxFrameTargetMs,
        withinTarget: Boolean(streamFrames && streamFrames.max <= thresholds.streamMaxFrameTargetMs),
      },
      checks,
      metrics: {
        dom,
        idle: { cpu: idleCpu, runningAnimations: idleAnimations },
        stream: {
          sawBusy,
          sawReady,
          streams: mock.streamCount - streamsBefore,
          frames: streamFrames,
          longtaskCount: streamRaw.longtaskCount,
          longtaskMax: streamRaw.longtaskMax,
          longtaskTotal: streamRaw.longtaskTotal,
          slowFrames: streamRaw.slowFrames,
          marks: streamRaw.marks,
          mutations: streamRaw.mutations,
          durationMs: streamRaw.duration,
          perf: streamMetrics,
          cadence,
          content: streamCheck,
        },
        typing: {
          frames: typingFrames,
          maxInputMs: Number(typing.maxInputMs.toFixed(2)),
          avgInputMs: Number(typing.avgInputMs.toFixed(2)),
          longtaskCount: typing.longtaskCount,
          longtaskMax: typing.longtaskMax,
        },
        scroll: {
          frames: scrollFrames,
          longtaskCount: scroll.longtaskCount,
          longtaskMax: scroll.longtaskMax,
          gapAfter: scroll.gapAfter,
        },
        sendState,
        modelSwitch: String(modelSwitch).slice(0, 120),
      },
      consoleErrors: consoleErrors.slice(0, 10),
    };
    if (failed.length) {
      log(`failed checks: ${failed.join(", ")}`);
      const diagnostics = await collectSystemDiagnostics();
      report.externalLoad = diagnostics;
      log(`external load diagnostics: ${JSON.stringify(diagnostics)}`);
    }
    log(`console errors: ${consoleErrors.length}`);
    writeReportFile(report);
    console.log("PERF_SMOKE:", JSON.stringify(report));
    if (!ok) process.exitCode = 1;
  } catch (error) {
    if (watchdogTriggered) {
      process.exitCode = 1;
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    const failureReport =
      report || makeErrorReport(message, { logsTail: logs.join("").slice(-3000), timedOut: false });
    failureReport.ok = false;
    if (!failureReport.error) failureReport.error = message;
    if (typeof failureReport.timedOut !== "boolean") failureReport.timedOut = false;
    if (!Array.isArray(failureReport.failedChecks)) failureReport.failedChecks = [];
    if (failureReport.failedChecks.length === 0 && !report) failureReport.failedChecks = ["unexpectedError"];
    if (!report) report = failureReport;
    writeReportFile(failureReport);
    console.error("PERF_SMOKE_ERROR:", error instanceof Error ? error.stack || error.message : String(error));
    if (logs.length) console.error("ELECTRON_LOGS:", logs.join("").slice(-3000));
    log(`failed checks: ${failureReport?.failedChecks?.length ? failureReport.failedChecks.join(", ") : "error"}`);
    console.log("PERF_SMOKE:", JSON.stringify(failureReport));
    process.exitCode = 1;
  } finally {
    if (watchdogTimer) {
      clearTimeout(watchdogTimer);
      watchdogTimer = null;
    }
    if (cdp) cdp.close();
    if (child) await killChild();
    if (mock) await mock.close();
    if (!keepTemp) {
      try {
        rmSync(tmpRoot, { recursive: true, force: true });
      } catch {}
    } else {
      log(`kept temp dir: ${tmpRoot}`);
    }
  }
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.env.PERF_SMOKE_CHILD === "1") {
  await main();
} else {
  const attempts = Math.max(1, Math.min(3, Number(process.env.PERF_ATTEMPTS || 1) || 1));
  let exitCode = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    log(`perf attempt ${attempt}/${attempts} (thresholds unchanged)`);
    const result = spawnSync(process.execPath, [scriptPath], {
      env: { ...process.env, PERF_SMOKE_CHILD: "1" },
      stdio: "inherit",
    });
    exitCode = typeof result.status === "number" ? result.status : 1;
    if (exitCode === 0) break;
    log(`perf attempt ${attempt} failed with exit ${exitCode}`);
    if (attempt < attempts) {
      const diagnostics = await collectSystemDiagnostics();
      log(`external load before retry: ${JSON.stringify(diagnostics)}`);
      log("retrying once on a fresh isolated profile (no threshold changes)");
    }
  }
  process.exit(exitCode);
}

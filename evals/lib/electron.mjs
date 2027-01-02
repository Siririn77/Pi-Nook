import { spawn } from "node:child_process";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { ARTIFACTS_DIR, ELECTRON_BIN, ROOT } from "./paths.mjs";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function findFreePort() {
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

export const freePort = findFreePort;

export async function waitFor(fn, timeout = 15000, interval = 100) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`waitFor timeout${lastError ? `: ${lastError.message}` : ""}`);
}

export function killProcessGroup(child, signal = "SIGKILL") {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {}
  }
}

function childExitState(child) {
  if (!child) return null;
  if (child.exitCode !== null && child.exitCode !== undefined) {
    return { code: child.exitCode, signal: child.signalCode ?? null };
  }
  if (child.signalCode) return { code: child.exitCode ?? null, signal: child.signalCode };
  return null;
}

function logString(logs) {
  if (typeof logs === "function") {
    try {
      return String(logs() || "");
    } catch {
      return "";
    }
  }
  if (Array.isArray(logs)) return logs.join("");
  if (typeof logs === "string") return logs;
  return "";
}

function tailOf(text, maxLen = 2000) {
  const value = String(text || "");
  return value.length > maxLen ? value.slice(-maxLen) : value;
}

export async function connectCdp(cdpPort, timeoutMs = 30000, options = {}) {
  if (typeof timeoutMs === "object" && timeoutMs !== null) {
    options = timeoutMs;
    timeoutMs = options.timeoutMs ?? 30000;
  }
  options = options && typeof options === "object" ? options : {};
  const {
    child = options.child || options.childProcess || null,
    logs = options.logs || options.logBuffer || options.logsProvider || null,
    getExitInfo = options.getExitInfo || null,
  } = options || {};
  const exitNow = () => {
    if (typeof getExitInfo === "function") {
      try {
        const info = getExitInfo();
        if (info) return info;
      } catch {}
    }
    if (getExitInfo && typeof getExitInfo === "object") return getExitInfo;
    return childExitState(child);
  };
  const describeLogs = () => {
    const tail = tailOf(logString(logs), 2000);
    return tail ? `\n--- electron logs ---\n${tail}` : "";
  };
  let target = null;
  let lastError = null;
  let exitInfo = null;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    exitInfo = exitNow();
    if (exitInfo) break;
    try {
      const fetchOptions =
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? { signal: AbortSignal.timeout(2000) }
          : undefined;
      const response = await fetch(`http://127.0.0.1:${cdpPort}/json`, fetchOptions);
      const targets = await response.json();
      target = targets.find((t) => t.type === "page");
      if (target) break;
    } catch (error) {
      lastError = error;
    }
    await sleep(200);
  }
  if (!target) {
    exitInfo = exitInfo || exitNow();
    const suffix = describeLogs();
    if (exitInfo) {
      const code = exitInfo.code ?? exitInfo.exitCode ?? null;
      const signal = exitInfo.signal ?? exitInfo.signalCode ?? null;
      const detail = exitInfo.error ? `: ${exitInfo.error}` : ` (code=${code}, signal=${signal})`;
      throw new Error(`No CDP target on port ${cdpPort}: Electron exited before CDP was ready${detail}${suffix}`);
    }
    throw new Error(
      `No CDP target on port ${cdpPort} after ${timeoutMs}ms${lastError ? `: ${lastError?.message || lastError}` : ""}${suffix}`,
    );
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
    const suffix = describeLogs();
    throw new Error(`No CDP target on port ${cdpPort}: ${error?.message || error}${suffix}`);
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
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
      else entry.resolve(msg.result);
      return;
    }
    if (msg.method === "Runtime.consoleAPICalled") {
      consoleEvents.push({ type: msg.params.type, text: msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ") });
    } else if (msg.method === "Runtime.exceptionThrown") {
      consoleEvents.push({ type: "exception", text: msg.params.exceptionDetails?.text + " " + (msg.params.exceptionDetails?.exception?.description || "") });
    } else if (msg.method === "Log.entryAdded") {
      consoleEvents.push({ type: `log-${msg.params.entry.level}`, text: msg.params.entry.text });
    }
  });
  const send = (method, params = {}, timeoutMs = 0) =>
    new Promise((resolve, reject) => {
      if (closed || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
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
          entry.reject(new Error(method === "Runtime.evaluate" ? "evaluate timeout" : `CDP ${method} timeout after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        if (pending.delete(id)) entry.reject(error);
      }
    });
  try {
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Log.enable");
    await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  } catch (error) {
    closed = true;
    try {
      ws.close();
    } catch {}
    const suffix = describeLogs();
    throw new Error(`CDP setup failed on port ${cdpPort}: ${error?.message || error}${suffix}`);
  }
  const evaluate = async (expression, timeout = 20000) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, timeout);
    if (result.exceptionDetails) {
      throw new Error((result.exceptionDetails.text || "") + " " + (result.exceptionDetails.exception?.description || ""));
    }
    return result.result?.value;
  };
  const screenshot = async (file) => {
    mkdirSync(path.dirname(file), { recursive: true });
    const shot = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(shot.data, "base64"));
    return file;
  };
  const key = async (keyName, code = keyName, keyCode = 0, text = undefined) => {
    await send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: keyName,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      ...(text ? { text } : {}),
    });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  };
  const close = () => {
    if (closed && ws.readyState === WebSocket.CLOSED) return;
    closed = true;
    rejectPending(new Error("CDP connection closed"));
    try {
      ws.close();
    } catch {}
  };
  const isClosed = () => closed || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING;
  return { send, evaluate, screenshot, key, consoleEvents, close, isClosed, cdpPort };
}

export async function launchElectron({ env, cdpPort, root = ROOT, extraArgs = [], logBuffer = [] }) {
  const buffer = Array.isArray(logBuffer) ? logBuffer : [];
  const child = spawn(
    ELECTRON_BIN,
    [
      ".",
      "--no-sandbox",
      `--remote-debugging-port=${cdpPort}`,
      "--disable-features=WaylandWindowDecorations",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      ...extraArgs,
    ],
    { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"], env },
  );
  child.stdout?.on("data", (data) => buffer.push(String(data)));
  child.stderr?.on("data", (data) => buffer.push(String(data)));

  let exitInfo = null;
  let spawnError = null;
  let settledExit = false;
  let pidRegistryFile = null;
  const removePidRegistry = () => {
    if (!pidRegistryFile) return;
    const file = pidRegistryFile;
    pidRegistryFile = null;
    try {
      rmSync(file, { force: true });
    } catch {}
  };
  const settleExit = (info) => {
    if (settledExit) return;
    settledExit = true;
    exitInfo = info;
  };
  const isExited = () => settledExit || child.exitCode !== null || child.signalCode !== null;
  const waitChildExit = async (ms) => {
    const start = Date.now();
    while (!isExited() && Date.now() - start < ms) await sleep(25);
    return isExited();
  };
  child.once("exit", (code, signal) => {
    settleExit({ code, signal });
    removePidRegistry();
  });
  child.once("error", (error) => {
    spawnError = error;
    buffer.push(`[spawn error] ${error?.message || error}\n`);
    settleExit({ error: error?.message || String(error), code: null, signal: null });
    removePidRegistry();
  });

  const pidDir = env?.PI_NOOK_EVAL_PID_DIR || process.env.PI_NOOK_EVAL_PID_DIR;
  if (pidDir && child.pid && !isExited()) {
    let tmpFile = null;
    try {
      mkdirSync(pidDir, { recursive: true });
      const file = path.join(pidDir, `electron-${child.pid}.json`);
      tmpFile = `${file}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(
        tmpFile,
        `${JSON.stringify({ pid: child.pid, cdpPort, startedAt: new Date().toISOString(), ppid: process.pid })}\n`,
        { mode: 0o600 },
      );
      renameSync(tmpFile, file);
      tmpFile = null;
      pidRegistryFile = file;
    } catch {
      if (tmpFile) {
        try {
          rmSync(tmpFile, { force: true });
        } catch {}
      }
    }
  }

  let cdp;
  try {
    cdp = await connectCdp(cdpPort, 30000, {
      child,
      logs: () => buffer.join(""),
      getExitInfo: () => (spawnError ? { error: spawnError.message, code: null, signal: null } : exitInfo || childExitState(child)),
    });
  } catch (error) {
    try {
      cdp?.close?.();
    } catch {}
    killProcessGroup(child, "SIGTERM");
    if (!(await waitChildExit(600))) {
      killProcessGroup(child, "SIGKILL");
      await waitChildExit(600);
    }
    removePidRegistry();
    const tail = tailOf(buffer.join(""), 2000);
    const message = error?.message || String(error);
    throw new Error(`launchElectron failed on port ${cdpPort}: ${message}${tail ? `\n--- electron logs ---\n${tail}` : ""}`);
  }

  let stopPromise = null;
  const stop = () => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      try {
        cdp.close();
      } catch {}
      if (!isExited()) {
        killProcessGroup(child, "SIGTERM");
        if (!(await waitChildExit(3000))) {
          killProcessGroup(child, "SIGKILL");
          await waitChildExit(1000);
        }
      }
      // Always sweep the process group after the main process exits so GPU/utility
      // helpers cannot linger and hold profile singleton sockets across relaunches.
      killProcessGroup(child, "SIGKILL");
      await sleep(60);
      removePidRegistry();
      try {
        child.stdout?.removeAllListeners?.("data");
      } catch {}
      try {
        child.stderr?.removeAllListeners?.("data");
      } catch {}
      try {
        child.removeAllListeners?.("exit");
      } catch {}
      try {
        child.removeAllListeners?.("error");
      } catch {}
      try {
        child.removeAllListeners?.("close");
      } catch {}
      if (isExited()) {
        try {
          child.stdout?.destroy?.();
        } catch {}
        try {
          child.stderr?.destroy?.();
        } catch {}
      }
    })();
    return stopPromise;
  };

  return {
    child,
    ...cdp,
    logs: () => buffer.join(""),
    stop,
    exited: isExited,
    isExited,
    exitInfo: () => exitInfo || (spawnError ? { error: spawnError.message } : null),
    pidRegistryFile: () => pidRegistryFile,
  };
}

export async function typeIntoComposer(cdp, text) {
  await cdp.evaluate(`document.querySelector('.composer-input')?.focus()`);
  await cdp.evaluate(`(() => {
    const ta = document.querySelector('.composer-input');
    if (!ta) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(60);
}

function isCdpUnavailable(cdp) {
  try {
    if (typeof cdp?.isClosed === "function" && cdp.isClosed() === true) return true;
    if (cdp?.isClosed === true) return true;
    if (cdp?.closed === true) return true;
    if (typeof cdp?.exited === "function" && cdp.exited() === true) return true;
    if (cdp?.exited === true) return true;
    if (cdp?.child && (typeof cdp.child.exitCode === "number" || Boolean(cdp.child.signalCode))) return true;
  } catch {}
  return false;
}

function readyCheckExpression(allowBusy = false) {
  return `(() => {
    const el = document.querySelector('.titlebar-status');
    if (!el) return false;
    if (el.hasAttribute('data-rpc-status')) {
      return el.getAttribute('data-rpc-status') === 'ready' && ${allowBusy ? "true" : "el.getAttribute('data-busy') !== 'true'"};
    }
    return (el.textContent || '').includes('Ready');
  })()`;
}

async function describeWaitReadyState(cdp, lastError) {
  let page = null;
  let probeError = null;
  if (isCdpUnavailable(cdp)) {
    probeError = "CDP/app closed";
  } else {
    try {
      page = await cdp.evaluate(
        `(() => {
          const el = document.querySelector('.titlebar-status');
          const attrs = {};
          if (el) {
            for (const attr of Array.from(el.attributes || [])) {
              if (attr.name.startsWith('data-')) attrs[attr.name] = attr.value;
            }
          }
          return {
            url: location.href,
            title: document.title,
            readyState: document.readyState,
            hasStatus: Boolean(el),
            statusText: el ? (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 200) : '',
            dataAttributes: attrs,
          };
        })()`,
        1500,
      );
    } catch (error) {
      probeError = error?.message || String(error);
    }
  }
  const parts = [];
  if (page && typeof page === "object") {
    parts.push(`url=${JSON.stringify(page.url)}`);
    parts.push(`titlebar-status=${page.hasStatus ? JSON.stringify(page.statusText) : "(missing)"}`);
    const attrs = page.dataAttributes && typeof page.dataAttributes === "object" ? Object.entries(page.dataAttributes) : [];
    parts.push(`titlebar data attributes: ${attrs.length ? attrs.map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(" ") : "(none)"}`);
    if (page.readyState) parts.push(`readyState=${page.readyState}`);
  } else {
    parts.push(`page state unavailable${probeError ? ` (${probeError})` : ""}`);
  }
  if (lastError) parts.push(`lastError=${lastError?.message || lastError}`);
  if (typeof cdp?.logs === "function") {
    try {
      const tail = tailOf(cdp.logs(), 1200);
      if (tail) parts.push(`logsTail=${JSON.stringify(tail)}`);
    } catch {}
  }
  return parts.join("; ");
}

export async function waitReady(cdp, timeout = 20000, options = {}) {
  const expression = readyCheckExpression(options.allowBusy === true);
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    if (isCdpUnavailable(cdp)) {
      const diagnostics = await describeWaitReadyState(cdp, lastError);
      throw new Error(`waitReady failed: CDP/app closed before ready: ${diagnostics}`);
    }
    const remaining = timeout - (Date.now() - start);
    const pollTimeout = Math.max(50, Math.min(2500, remaining));
    try {
      const ready = await cdp.evaluate(expression, pollTimeout);
      if (ready) return;
    } catch (error) {
      lastError = error;
      if (isCdpUnavailable(cdp)) {
        const diagnostics = await describeWaitReadyState(cdp, lastError);
        throw new Error(`waitReady failed: CDP/app closed before ready: ${diagnostics}`);
      }
    }
    const remainingAfter = timeout - (Date.now() - start);
    if (remainingAfter <= 0) break;
    await sleep(Math.min(100, remainingAfter));
  }
  const diagnostics = await describeWaitReadyState(cdp, lastError);
  throw new Error(`waitReady timeout after ${timeout}ms: ${diagnostics}`);
}

export async function reloadAndWaitReady(cdp, timeout = 20000, options = {}) {
  const started = Date.now();
  let preTimeOrigin = null;
  let preMarkerSet = false;
  try {
    const info = await cdp.evaluate(
      `(() => { window.__piNookEvalReload = true; return { timeOrigin: performance.timeOrigin, marker: true }; })()`,
      1500,
    );
    if (info && typeof info === "object") {
      if (typeof info.timeOrigin === "number" && Number.isFinite(info.timeOrigin)) preTimeOrigin = info.timeOrigin;
      preMarkerSet = info.marker === true;
    }
  } catch {}
  await cdp.send("Page.reload");
  const probeExpression = `({
    readyState: document.readyState,
    timeOrigin: Number(performance.timeOrigin) || 0,
    marker: window.__piNookEvalReload === true,
    url: location.href,
    title: document.title,
  })`;
  const deadline = started + timeout;
  let lastProbe = null;
  let lastProbeError = null;
  let state = null;
  try {
    state = await waitFor(
      async () => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return null;
        const probe = await cdp.evaluate(probeExpression, Math.max(50, Math.min(1500, remaining)));
        if (!probe || typeof probe !== "object") return null;
        lastProbe = probe;
        if (probe.readyState !== "complete") return null;
        const next = Number(probe.timeOrigin);
        const reloadedByTimeOrigin =
          preTimeOrigin !== null && Number.isFinite(next) && Math.abs(next - preTimeOrigin) >= 1;
        const reloadedByMarker = preMarkerSet && probe.marker === false;
        if (preTimeOrigin !== null && !reloadedByTimeOrigin && !reloadedByMarker) return null;
        if (preTimeOrigin === null && preMarkerSet && !reloadedByMarker) return null;
        return probe;
      },
      Math.max(100, deadline - Date.now()),
      100,
    );
  } catch (error) {
    lastProbeError = error;
  }
  if (!state) {
    const diagnostics = await describeWaitReadyState(cdp, lastProbeError);
    const probeSummary =
      lastProbe && typeof lastProbe === "object"
        ? `lastProbe readyState=${JSON.stringify(lastProbe.readyState)} timeOrigin=${JSON.stringify(lastProbe.timeOrigin)} marker=${JSON.stringify(lastProbe.marker)}`
        : "no readiness probe captured";
    throw new Error(
      `reloadAndWaitReady timeout after ${timeout}ms: page did not complete reload ` +
        `(preTimeOrigin=${preTimeOrigin === null ? "unavailable" : preTimeOrigin}; preMarker=${preMarkerSet}; ${probeSummary}): ${diagnostics}`,
    );
  }
  const remaining = Math.max(1000, timeout - (Date.now() - started));
  await waitReady(cdp, remaining, options);
  return cdp;
}

export async function sendPrompt(cdp, mock, text, options = {}) {
  const before = mock.requests.length;
  await typeIntoComposer(cdp, text);
  await cdp.key("Enter", "Enter", 13, "\r");
  await waitFor(() => mock.requests.length > before, options.timeout || 15000);
  if (options.waitDone !== false) {
    await waitReady(cdp, options.timeout || 20000);
    await sleep(options.settleMs ?? 160);
  }
}

export function artifactPath(name) {
  mkdirSync(ARTIFACTS_DIR, { recursive: true });
  return path.join(ARTIFACTS_DIR, name);
}

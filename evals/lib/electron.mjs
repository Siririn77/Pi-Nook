import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ARTIFACTS_DIR, ELECTRON_BIN, ROOT } from "./paths.mjs";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

export async function connectCdp(cdpPort, timeoutMs = 30000) {
  let target = null;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      target = targets.find((t) => t.type === "page");
      if (target) break;
    } catch {}
    await sleep(200);
  }
  if (!target) throw new Error(`No CDP target on port ${cdpPort}`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  const consoleEvents = [];
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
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
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Log.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  const evaluate = async (expression, timeout = 20000) => {
    const result = await Promise.race([
      send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("evaluate timeout")), timeout)),
    ]);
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
    try {
      ws.close();
    } catch {}
  };
  return { send, evaluate, screenshot, key, consoleEvents, close };
}

export async function launchElectron({ env, cdpPort, root = ROOT, extraArgs = [], logBuffer = [] }) {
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
  child.stdout.on("data", (data) => logBuffer.push(String(data)));
  child.stderr.on("data", (data) => logBuffer.push(String(data)));
  const cdp = await connectCdp(cdpPort);
  return {
    child,
    logs: () => logBuffer.join(""),
    ...cdp,
    stop: async () => {
      try {
        cdp.close();
      } catch {}
      killProcessGroup(child, "SIGTERM");
      await sleep(300);
      killProcessGroup(child, "SIGKILL");
    },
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

export async function waitReady(cdp, timeout = 20000) {
  await waitFor(
    () =>
      cdp.evaluate(`(() => {
        const el = document.querySelector('.titlebar-status');
        if (!el) return false;
        if (el.hasAttribute('data-rpc-status')) {
          return el.getAttribute('data-rpc-status') === 'ready' && el.getAttribute('data-busy') !== 'true';
        }
        return (el.textContent || '').includes('Ready');
      })()`),
    timeout,
  );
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

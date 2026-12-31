import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sleep,
  startMockProvider,
  typeIntoComposer,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

const { ok, finish, failures } = createReporter("nook-ui");
const temp = makeTempEnv("pi-nook-nook-");
const logs = [];
let app;
let mock;
let thinkRelease = null;

function holdThink(res, payload, helpers) {
  helpers.startStream(res);
  res.write(helpers.chunk(payload, { role: "assistant", content: "" }));
  res.write(helpers.chunk(payload, { content: "Thinking" }));
  let released = false;
  thinkRelease = () => {
    if (released || res.writableEnded || res.destroyed) return;
    released = true;
    res.write(helpers.chunk(payload, { content: " done" }));
    res.write(helpers.chunk(payload, {}, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }));
    setTimeout(() => {
      if (!res.destroyed && !res.writableEnded) {
        res.write("data: [DONE]\n\n");
        res.end();
      }
    }, 20);
  };
}

async function nookInfo() {
  return app.evaluate(`(() => {
    const root = document.querySelector('.nook-companion');
    const active = root?.querySelector('.nook-pose-wrap.is-active');
    const stage = root?.querySelector('.nook-stage');
    return {
      state: root?.dataset.state,
      title: root?.getAttribute('title') || '',
      pose: active?.querySelector('.nook-pose')?.getAttribute('class') || '',
      poses: root?.querySelectorAll('.nook-pose-wrap').length || 0,
      animations: root ? root.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length : -1,
      activeOpacity: active ? Number(getComputedStyle(active).opacity) : -1,
      hasStage: Boolean(stage),
      oldImgs: root?.querySelectorAll('img.nook-state').length || 0,
    };
  })()`);
}

async function waitState(state, timeout = 8000) {
  return waitFor(async () => {
    const info = await nookInfo();
    return info.state === state ? info : null;
  }, timeout, 60);
}

async function shotNook(name) {
  const box = await app.evaluate(`(() => {
    const r = document.querySelector('.nook-companion')?.getBoundingClientRect();
    return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  })()`);
  if (!box) return;
  const clip = { x: Math.max(0, box.x - 18), y: Math.max(0, box.y - 18), width: box.w + 36, height: box.h + 36, scale: 2 };
  const shot = await app.send("Page.captureScreenshot", { format: "png", clip });
  writeFileSync(artifactPath(name), Buffer.from(shot.data, "base64"));
}

async function composerGeometry() {
  return app.evaluate(`(() => {
    const q = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height,
        display: cs.display, paddingBottom: parseFloat(cs.paddingBottom),
      };
    };
    const ta = document.querySelector('.composer-input');
    return {
      wrap: q('.composer-wrap'),
      composer: q('.composer'),
      nook: q('.nook-companion'),
      queueBar: q('.queue-bar'),
      textareaHeight: ta ? ta.getBoundingClientRect().height : 0,
    };
  })()`);
}

async function submit(text) {
  await typeIntoComposer(app, text);
  await app.key("Enter", "Enter", 13, "\r");
}

try {
  mock = await startMockProvider(({ res, payload, record, helpers }) => {
    const last = record.lastUserText;
    const lastUserIndex = record.messages.map((m) => m.role).lastIndexOf("user");
    const hasToolResult = record.messages.slice(lastUserIndex + 1).some((m) => m.role === "tool");
    if (/SLOW_THINK/.test(last) && !hasToolResult) {
      holdThink(res, payload, helpers);
      return;
    }
    if (/RUN_BASH/.test(last)) {
      if (!hasToolResult) helpers.sendToolCall(res, payload, "bash", { command: "sleep 1.35; echo ok" });
      else helpers.sendText(res, payload, "bash finished", { delayMs: 10 });
      return;
    }
    if (/RUN_SWARM/.test(last)) {
      if (!hasToolResult) helpers.sendToolCall(res, payload, "subagent", { task: "CHILD_TASK say hi", role: "researcher" });
      else helpers.sendText(res, payload, "swarm finished", { delayMs: 10 });
      return;
    }
    if (/CHILD_TASK/.test(last)) {
      helpers.sendSlowStream(res, payload, "Child says hi", 6, 160);
      return;
    }
    helpers.sendText(res, payload, "ok", { delayMs: 10 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  mkdirSync(temp.workspace, { recursive: true });
  writeFileSync(path.join(temp.workspace, "README.md"), "# Nook UI fixture\n");
  const session = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "98989898-9898-4898-8898-989898989898",
    turns: [{ text: "hello", replyText: "Hi" }],
  });
  writePrefs(temp.xdg, { sessionPath: session.file, workspace: temp.workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 15000);
  await sleep(900);

  // Rest: layered HTML stage, 13 poses, no running CSS animations at idle.
  const rest = await nookInfo();
  console.log("REST", JSON.stringify(rest));
  ok(rest.state === "rest" && rest.pose.includes("nook-pose-rest") && rest.activeOpacity === 1, "Nook starts in rest pose");
  ok(rest.poses === 13 && rest.hasStage && rest.oldImgs === 0, "13 layered poses, no legacy flat-pack imgs");
  ok(rest.title === "Nook · Rest", "rest title is exposed for accessibility");
  ok(rest.animations === 0, "rest pose runs zero CSS animations at idle");
  await shotNook("nook-rest.png");

  // Anchor regression: Nook is bottom-anchored to the composer baseline, so composer growth
  // (multi-line textarea, attachments, queue-bar) must never move it vertically.
  const geomEmpty = await composerGeometry();
  console.log("ANCHOR_EMPTY", JSON.stringify(geomEmpty));
  ok(Boolean(geomEmpty.nook && geomEmpty.nook.display !== "none" && geomEmpty.nook.width > 0), "Nook visible in the 1440x920 left gutter");
  ok(Math.abs(geomEmpty.nook.bottom - geomEmpty.composer.bottom) <= 1, `Nook bottom sits on the composer baseline (empty): ${geomEmpty.nook.bottom} vs ${geomEmpty.composer.bottom}`);
  ok(geomEmpty.nook.right <= geomEmpty.composer.left + 1, "Nook stays in the left gutter, clear of the composer");

  await typeIntoComposer(app, Array.from({ length: 8 }, (_, i) => `anchor line ${i + 1}`).join("\n"));
  await sleep(200);
  const geomGrown = await composerGeometry();
  console.log("ANCHOR_GROWN", JSON.stringify(geomGrown));
  ok(geomGrown.composer.height > geomEmpty.composer.height + 60, "multi-line textarea grows the composer: " + geomEmpty.composer.height + " -> " + geomGrown.composer.height);
  const nookDelta = {
    top: Math.abs(geomGrown.nook.top - geomEmpty.nook.top),
    bottom: Math.abs(geomGrown.nook.bottom - geomEmpty.nook.bottom),
    width: Math.abs(geomGrown.nook.width - geomEmpty.nook.width),
    height: Math.abs(geomGrown.nook.height - geomEmpty.nook.height),
  };
  ok(nookDelta.top <= 1 && nookDelta.bottom <= 1 && nookDelta.width <= 1 && nookDelta.height <= 1, "Nook does not move when the composer grows: " + JSON.stringify(nookDelta));
  ok(Math.abs(geomGrown.nook.bottom - geomGrown.composer.bottom) <= 1, `Nook bottom stays on composer baseline (grown): ${geomGrown.nook.bottom} vs ${geomGrown.composer.bottom}`);

  await typeIntoComposer(app, "");
  await sleep(160);
  const geomCleared = await composerGeometry();
  ok(Math.abs(geomCleared.nook.top - geomEmpty.nook.top) <= 1 && Math.abs(geomCleared.nook.bottom - geomEmpty.nook.bottom) <= 1, "Nook returns to the same baseline when the composer shrinks");

  // Queue-bar layout probe (synchronous insert/measure/remove so React never sees the probe node):
  // the real .queue-bar CSS grows .composer-wrap upward and must not shift Nook.
  const queueProbe = await app.evaluate(`(() => {
    const wrap = document.querySelector('.composer-wrap');
    const composer = document.querySelector('.composer');
    const nook = document.querySelector('.nook-companion');
    const box = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; };
    const before = { wrap: box(wrap), composer: box(composer), nook: box(nook) };
    const bar = document.createElement('div');
    bar.className = 'queue-bar';
    bar.innerHTML = '<div class="queue-group"><span class="queue-label">Queued</span><span class="queue-chip">anchor queue probe</span></div>';
    wrap.insertBefore(bar, composer);
    const after = { wrap: box(wrap), composer: box(composer), nook: box(nook), bar: box(bar) };
    bar.remove();
    return { before, after };
  })()`);
  console.log("ANCHOR_QUEUE_BAR", JSON.stringify(queueProbe));
  ok(queueProbe.after.bar.height > 0 && queueProbe.after.wrap.height > queueProbe.before.wrap.height + 10, "queue-bar appearance grows the composer wrap upward");
  ok(Math.abs(queueProbe.after.nook.top - queueProbe.before.nook.top) <= 1 && Math.abs(queueProbe.after.nook.bottom - queueProbe.before.nook.bottom) <= 1, "queue-bar appearance does not move Nook");
  ok(Math.abs(queueProbe.after.nook.bottom - queueProbe.after.composer.bottom) <= 1, "Nook stays on the composer baseline with the queue-bar visible");

  // Compact 1024x600: the container query hides Nook and the baseline pad matches the compact composer.
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(220);
  const geomCompact = await composerGeometry();
  console.log("ANCHOR_COMPACT", JSON.stringify(geomCompact));
  ok(geomCompact.nook.display === "none", "Nook hides in the compact 1024x600 gutter");
  ok(Math.abs(geomCompact.wrap.paddingBottom - 8) <= 0.5, "compact composer baseline padding stays 8px: " + geomCompact.wrap.paddingBottom);
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await sleep(220);
  const geomRestored = await composerGeometry();
  ok(geomRestored.nook.display !== "none" && Math.abs(geomRestored.nook.bottom - geomRestored.composer.bottom) <= 1, "Nook returns to the composer baseline after compact viewport");

  // Think: slow streaming keeps busy with no tool; stepped animations must run.
  await submit("SLOW_THINK");
  await waitFor(() => mock.requests.length >= 1, 10000);
  const think = await waitState("think", 6000);
  await sleep(180);
  const thinkAnim = await nookInfo();
  console.log("THINK", JSON.stringify(think), JSON.stringify(thinkAnim));
  ok(think.pose.includes("nook-pose-think"), "slow stream shows think pose");
  ok(thinkAnim.animations > 0, "think pose animates (thought cells/hands/bob): " + thinkAnim.animations);
  await shotNook("nook-think.png");
  if (thinkRelease) thinkRelease();
  await waitReady(app, 15000);
  const done = await waitState("done", 2500);
  const doneAnim = await nookInfo();
  ok(done.pose.includes("nook-pose-done") && done.title === "Nook · Done", "successful settle shows transient done pose");
  ok(doneAnim.animations > 0, "done pose animates nod/sparkles");
  await shotNook("nook-done.png");
  const restAfterDone = await waitState("rest", 4500);
  await waitFor(async () => (await nookInfo()).animations === 0, 2500, 60);
  const restSettled = await nookInfo();
  ok(restAfterDone.pose.includes("nook-pose-rest") && restSettled.animations === 0, "done returns to static rest without running animations");

  // Browser panel open while idle maps to browser pose (wider viewport keeps the gutter visible).
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1820, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'B', ctrlKey: true, shiftKey: true, bubbles: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.browser-panel'))`), 5000);
  const browser = await waitState("browser", 5000);
  await sleep(160);
  const browserAnim = await nookInfo();
  const browserVisible = await app.evaluate(`(() => { const el = document.querySelector('.nook-companion'); const r = el?.getBoundingClientRect(); return { hidden: document.hidden, cls: el?.className || '', w: r?.width || 0, display: el ? getComputedStyle(el).display : '' }; })()`);
  console.log("BROWSER", JSON.stringify(browserAnim), JSON.stringify(browserVisible));
  ok(browser.pose.includes("nook-pose-browser") && browser.title === "Nook · Browser", "open browser panel shows browser pose");
  ok(browserAnim.animations > 0, "browser pose animates cursor/lines: " + browserAnim.animations);
  await shotNook("nook-browser.png");

  // Reduced motion disables all Nook animations even in an active pose.
  await app.evaluate(`document.documentElement.dataset.reducedMotion = 'true'`);
  await sleep(120);
  const reduced = await nookInfo();
  ok(reduced.animations === 0, "reduced motion stops all Nook animations");
  await app.evaluate(`document.documentElement.dataset.reducedMotion = 'false'`);
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'B', ctrlKey: true, shiftKey: true, bubbles: true }))`);
  await waitFor(() => app.evaluate(`!document.querySelector('.browser-panel')`), 5000);
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await waitState("rest", 4000);

  // Bash tool call keeps running long enough to show the terminal pose.
  const beforeBash = mock.requests.length;
  await submit("RUN_BASH");
  await waitFor(() => mock.requests.length > beforeBash, 10000);
  const terminal = await waitState("terminal", 4000);
  await sleep(160);
  const terminalAnim = await nookInfo();
  ok(terminal.pose.includes("nook-pose-terminal") && terminal.title === "Nook · Terminal", "running bash shows terminal pose");
  ok(terminalAnim.animations > 0, "terminal pose animates cursor/lines: " + terminalAnim.animations);
  await shotNook("nook-terminal.png");
  await waitReady(app, 15000);
  await waitState("done", 2500);
  await waitState("rest", 4500);

  // Swarm mode + real subagent tool call: parent → bridge → child Pi process.
  await app.evaluate(`document.querySelector('.composer-chip-agent')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.chip-select-menu'))`), 3000);
  await app.evaluate(`[...document.querySelectorAll('.chip-select-item')].find((el) => el.querySelector('.chip-select-label')?.textContent === 'Swarm')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.composer-chip-agent')?.classList.contains('is-active')`), 6000);
  await waitFor(
    () =>
      app.evaluate(`(async () => {
        try {
          const r = await window.piDesktop.rpc.command({ type: 'get_entries' });
          return (r.entries || []).some((e) => e.type === 'custom' && e.customType === 'swarm-mode' && e.data?.active === true);
        } catch {
          return false;
        }
      })()`),
    6000,
  );
  await sleep(150);
  const beforeSwarm = mock.requests.length;
  await submit("RUN_SWARM");
  await waitFor(() => mock.requests.length > beforeSwarm, 10000);
  const swarm = await waitState("swarm", 6000);
  await sleep(160);
  const swarmAnim = await nookInfo();
  ok(swarm.pose.includes("nook-pose-swarm") && swarm.title === "Nook · Swarm", "running subagent shows swarm pose");
  ok(swarmAnim.animations > 0, "swarm pose animates the six cells: " + swarmAnim.animations);
  await shotNook("nook-swarm.png");
  await waitReady(app, 25000);
  await waitState("done", 3000);
  await waitState("rest", 4500);

  const errors = app.consoleEvents.filter((entry) => entry.type === "error" || entry.type === "exception" || entry.type === "log-error");
  ok(errors.length === 0, "no renderer errors during Nook flow: " + JSON.stringify(errors.slice(0, 3)));
  console.log(failures.length === 0 ? "NOOK_UI_OK" : "NOOK_UI_FAILED=" + failures.length);
} catch (error) {
  console.log("TEST_ERROR", error?.stack || String(error));
  console.log("LOGS_TAIL", logs.join("").slice(-2500));
  ok(false, "unexpected error: " + (error?.message || String(error)));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    mock?.server?.closeAllConnections?.();
    await mock?.close();
  } catch {}
  temp.cleanup();
  finish();
  process.exit(process.exitCode || 0);
}

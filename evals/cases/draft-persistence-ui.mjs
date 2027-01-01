/**
 * draft-persistence-ui — unsent composer drafts survive chat switching,
 * quick switches before the debounce window, new-chat drafts, and a renderer
 * reload while the harness/RPC comes back up.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sleep,
  typeIntoComposer,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

const { ok, finish } = createReporter("draft-persistence-ui");
const temp = makeTempEnv("pi-nook-draft-ui-");
const logs = [];
let app;

const composerValue = () => app.evaluate(`document.querySelector('.composer-input')?.value ?? null`);

async function clickSession(text) {
  const clicked = await app.evaluate(`(() => {
    const rows = [...document.querySelectorAll('.session-item')];
    const row = rows.find((el) => (el.textContent || '').includes(${JSON.stringify(text)}));
    if (!row) return false;
    row.click();
    return true;
  })()`);
  if (!clicked) throw new Error("Session row not found: " + text);
  await sleep(450);
  await waitReady(app, 20000).catch(() => {});
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.composer-input'))`), 10000);
  await sleep(180);
}

try {
  mkdirSync(temp.workspace, { recursive: true });
  writeMockModelFiles(temp.agentDir, "http://127.0.0.1:9/v1");
  const alpha = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1",
    prefix: "2026-02-01T00-00-00-000Z",
    turns: [{ text: "SESSION_ALPHA", replyText: "Alpha reply." }],
  });
  const beta = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2",
    prefix: "2026-02-02T00-00-00-000Z",
    turns: [{ text: "SESSION_BETA", replyText: "Beta reply." }],
  });
  writePrefs(temp.xdg, { sessionPath: alpha.file, workspace: temp.workspace });
  console.log("FIXTURES", JSON.stringify({ alpha: alpha.file, beta: beta.file }));

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.composer-input'))`), 12000);
  await sleep(400);

  const alphaDraft = "alpha draft: keep this prompt\nsecond line";
  await typeIntoComposer(app, alphaDraft);
  await sleep(450);
  const storedAlpha = await app.evaluate(`localStorage.getItem('pi-nook-composer-drafts-v1') || ''`);
  ok(storedAlpha.includes("alpha draft: keep this prompt"), "typing debounces an unsent draft into localStorage");
  ok((await composerValue()) === alphaDraft, "active chat still shows the typed draft");

  // New chat starts clean, then keeps its own draft after leaving it.
  await app.evaluate(`document.querySelector('.btn-new-chat')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.empty-state'))`), 6000);
  await sleep(250);
  ok((await composerValue()) === "", "new chat starts with an empty composer");
  await typeIntoComposer(app, "new chat draft");
  await sleep(400);

  await clickSession("SESSION_BETA");
  ok((await composerValue()) === "", "switching to another chat does not leak the previous draft");
  await typeIntoComposer(app, "beta draft");
  await sleep(400);

  await clickSession("SESSION_ALPHA");
  ok((await composerValue()) === alphaDraft, "returning to a chat restores its unsent prompt");
  const shot = artifactPath("draft-restored-1440.png");
  await app.screenshot(shot);
  console.log("ARTIFACT", shot);

  // Quick switch before the debounce timer: the session-change flush must win.
  await typeIntoComposer(app, "quick alpha override");
  await app.evaluate(`(() => {
    const row = [...document.querySelectorAll('.session-item')].find((el) => (el.textContent || '').includes('SESSION_BETA'));
    row?.click();
  })()`);
  await sleep(450);
  await waitReady(app, 20000).catch(() => {});
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.composer-input'))`), 10000);
  await sleep(160);
  ok((await composerValue()) === "beta draft", "quick switch restores the other chat draft");

  await clickSession("SESSION_ALPHA");
  ok((await composerValue()) === "quick alpha override", "draft is flushed immediately even when switching inside the debounce window");

  await app.evaluate(`document.querySelector('.btn-new-chat')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.empty-state'))`), 6000);
  await sleep(250);
  ok((await composerValue()) === "new chat draft", "new-chat draft is restored when returning to a new chat");

  await clickSession("SESSION_ALPHA");
  ok((await composerValue()) === "quick alpha override", "existing chat draft survives round-tripping through new chat");

  // Renderer reload: persisted draft must come back even while a fresh harness starts.
  await app.send("Page.reload");
  await sleep(700);
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.composer-input'))`), 15000);
  await waitFor(() => app.evaluate(`document.querySelector('.composer-input')?.value === ${JSON.stringify("quick alpha override")}`), 8000);
  ok(true, "draft survives a full renderer reload / fresh harness startup");

  const badConsole = app.consoleEvents.filter((entry) => entry.type === "error" || entry.type === "exception" || entry.type === "log-error");
  ok(badConsole.length === 0, "no console errors during draft persistence flow: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-1800));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    temp.cleanup();
  } catch {}
  const passed = finish();
  process.exit(passed ? 0 : 1);
}

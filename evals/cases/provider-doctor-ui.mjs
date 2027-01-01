/**
 * provider-doctor-ui — Provider setup wizard, model picker CTA, Doctor modal
 * on an isolated profile with mock provider.
 */
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sleep,
  startMockProvider,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

const { ok, finish } = createReporter("provider-doctor-ui");
const temp = makeTempEnv("pi-nook-provider-");
const logs = [];
let mock;
let app;

const openDeck = async () => {
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }))`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.deck'))`), 5000);
  await waitFor(() => app.evaluate(`document.activeElement === document.querySelector('.deck-input')`), 3000);
};
const setDeckValue = async (value) => {
  await app.evaluate(`(() => {
    const input = document.querySelector('.deck-input');
    if (!input) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
};
const pressEnter = async () => app.key("Enter", "Enter", 13, "\r");
const runAction = async (query, title) => {
  await openDeck();
  await setDeckValue(query);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.deck-item[data-kind="action"]'))`), 4000);
  await sleep(120);
  await pressEnter();
  await waitFor(() => app.evaluate(`document.querySelector('.modal-title')?.textContent?.trim() === ${JSON.stringify(title)}`), 6000);
};

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 10 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "88888888-8888-4888-8888-888888888888",
    prefix: "2026-02-10T00-00-00-000Z",
    turns: [{ text: "Provider fixture prompt", replyText: "Provider fixture reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace: temp.workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);
  await sleep(250);

  // 1. Doctor via Command Deck
  await runAction(">doctor", "Doctor");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.doctor-row').length >= 8`), 8000);
  const doctorInfo = await app.evaluate(`(() => ({
    title: document.querySelector('.modal-title')?.textContent?.trim(),
    subtitle: document.querySelector('.modal-subtitle')?.textContent?.trim(),
    checks: [...document.querySelectorAll('.doctor-row')].map((el) => ({ id: el.dataset.check, status: el.className })),
    summary: document.querySelector('.doctor-summary')?.textContent?.replace(/\\s+/g, ' ').trim(),
    actions: [...document.querySelectorAll('.doctor-row-action button')].map((el) => el.textContent.trim()),
  }))()`);
  ok(doctorInfo.title === "Doctor", "Doctor opens from Command Deck");
  ok(doctorInfo.checks.some((c) => c.id === "runtime" && c.status.includes("status-ok")), "runtime check ok");
  ok(doctorInfo.checks.some((c) => c.id === "providers" && c.status.includes("status-ok")), "mock provider detected");
  ok(doctorInfo.checks.some((c) => c.id === "auth-permissions" && c.status.includes("status-ok")), "auth permissions ok");
  ok(doctorInfo.checks.some((c) => c.id === "provider-ping" && c.status.includes("status-info")), "live check skipped by default");
  ok(/ok/.test(doctorInfo.summary || "") && /info/.test(doctorInfo.summary || ""), "summary badges: " + doctorInfo.summary);
  await app.screenshot(artifactPath("doctor.png"));

  // 2. Open Providers from Doctor action
  await app.evaluate(`document.querySelector('.doctor-row[data-check="providers"] .doctor-row-action button')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.modal-title')?.textContent?.trim() === 'Providers & Models'`), 5000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.provider-row').length >= 5`), 6000);
  const hubInfo = await app.evaluate(`(() => ({
    connected: document.querySelectorAll('.provider-row:not(.is-available)').length,
    available: document.querySelectorAll('.provider-row.is-available').length,
    hasCustom: Boolean(document.querySelector('.provider-add-custom')),
    hasBack: Boolean(document.querySelector('.modal-back-btn')),
    footer: document.querySelector('.provider-footer-note')?.textContent?.trim(),
  }))()`);
  ok(hubInfo.connected >= 1, "fixture mock provider shown as configured: " + hubInfo.connected);
  ok(hubInfo.available >= 4, "available provider list rendered: " + hubInfo.available);
  ok(hubInfo.hasCustom, "custom endpoint card present");
  ok(hubInfo.hasBack, "modal back stack works from Doctor");
  ok(/0600/.test(hubInfo.footer || ""), "security note shown");

  // 3. Custom endpoint wizard
  await app.evaluate(`document.querySelector('.provider-add-custom')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.modal-title')?.textContent?.trim() === 'Connect Custom endpoint'`), 4000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.provider-form'))`), 4000);
  const customToken = "sk-custom-eval-token-123";
  const tokenField = await app.evaluate(`(() => {
    const el = document.querySelector('#provider-api-key-input');
    return el ? { type: el.type, placeholder: el.placeholder || '', label: el.closest('.provider-field')?.querySelector('.provider-label')?.textContent?.trim() || '', help: el.closest('.provider-field')?.querySelector('.provider-help')?.textContent?.trim() || '' } : null;
  })()`);
  ok(tokenField && tokenField.type === "password" && /API key \/ token/i.test(tokenField.label), "custom endpoint exposes an API key/token password field: " + JSON.stringify(tokenField));
  ok(tokenField && /auth\.json \(0600\)/i.test(tokenField.help), "custom endpoint explains main-process write-only storage");
  const customBase = mock.url;
  await app.evaluate(`(() => {
    const inputs = [...document.querySelectorAll('.provider-form input, .provider-form textarea')];
    const set = (el, value) => {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const base = inputs.find((el) => el.placeholder && el.placeholder.includes('localhost:11434'));
    if (base) set(base, ${JSON.stringify(customBase)});
    const token = document.querySelector('#provider-api-key-input');
    if (token) set(token, ${JSON.stringify(customToken)});
    const models = document.querySelector('.provider-models-text');
    if (models) set(models, 'custom-model');
  })()`);
  await sleep(100);
  await app.evaluate(`[...document.querySelectorAll('.provider-form button')].find((b) => b.textContent.includes('Save & use'))?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 12000);
  await waitFor(() => app.evaluate(`(document.querySelector('.titlebar-status')?.textContent || '').includes('Ready')`), 20000).catch(() => {});
  await sleep(300);

  const modelsJson = JSON.parse(readFileSync(path.join(temp.agentDir, "models.json"), "utf8"));
  const settingsJson = JSON.parse(readFileSync(path.join(temp.agentDir, "settings.json"), "utf8"));
  const authJson = JSON.parse(readFileSync(path.join(temp.agentDir, "auth.json"), "utf8"));
  const customIds = Object.keys(modelsJson.providers || {}).filter((id) => id.startsWith("custom-"));
  ok(customIds.length === 1, "custom provider saved in models.json");
  ok(modelsJson.providers[customIds[0]]?.baseUrl === customBase, "custom base URL saved: " + modelsJson.providers[customIds[0]]?.baseUrl);
  ok(modelsJson.providers[customIds[0]]?.models?.[0]?.id === "custom-model", "custom model saved");
  ok(settingsJson.defaultProvider === customIds[0] && settingsJson.defaultModel === "custom-model", "default provider/model set");
  ok(authJson[customIds[0]]?.key === customToken, "custom endpoint token persisted in main-process auth.json");
  ok((statSync(path.join(temp.agentDir, "auth.json")).mode & 0o777) === 0o600, "auth.json keeps 0600 permissions");
  ok(!JSON.stringify(modelsJson).includes(customToken) && !JSON.stringify(settingsJson).includes(customToken), "custom token is absent from models.json and settings.json");
  ok(!(await app.evaluate(`document.body.innerText`)).includes(customToken), "custom token is never rendered back after saving");

  // 4. Providers list shows connected provider; model picker has Manage providers CTA
  await runAction(">providers & models", "Providers & Models");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.provider-row:not(.is-available)').length >= 1`), 5000);
  const connectedRows = await app.evaluate(`[...document.querySelectorAll('.provider-row:not(.is-available)')].map((row) => ({
    text: row.textContent?.replace(/\\s+/g, ' ').trim(),
    badges: [...row.querySelectorAll('.badge')].map((b) => b.textContent.trim()),
  }))`);
  ok(connectedRows.some((row) => row.badges.includes("default") && /custom-/.test(row.text || "")), "custom provider marked default: " + JSON.stringify(connectedRows));
  ok(!JSON.stringify(connectedRows).includes(customToken), "provider list masks the custom token");
  await app.screenshot(artifactPath("provider-hub.png"));
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await sleep(150);
  await app.evaluate(`document.querySelector('.composer-chip-model')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.model-picker-footer button'))`), 5000);
  await waitFor(() => app.evaluate(`[...document.querySelectorAll('.model-option-id')].some((el) => el.textContent.trim() === 'custom-model')`), 5000);
  const pickerInfo = await app.evaluate(`(() => ({
    ids: [...document.querySelectorAll('.model-option-id')].map((el) => el.textContent.trim()),
    active: [...document.querySelectorAll('.model-option.is-active .model-option-id')].map((el) => el.textContent.trim()),
    chip: document.querySelector('.composer-chip-model')?.textContent?.replace(/\s+/g, ' ').trim(),
  }))()`);
  ok(pickerInfo.ids.includes("custom-model"), "custom model available in picker after reload: " + JSON.stringify(pickerInfo.ids));
  ok(pickerInfo.active.includes("custom-model") || /custom-model/.test(pickerInfo.chip || ""), "default switched to custom-model: " + JSON.stringify(pickerInfo));
  await app.screenshot(artifactPath("model-picker-provider.png"));
  await app.evaluate(`document.querySelector('.model-picker-footer button')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.modal-title')?.textContent?.trim() === 'Providers & Models'`), 5000);
  ok(true, "model picker opens Providers & Models");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);

  // 5. Doctor after configuration shows provider detail with custom default
  await runAction(">doctor", "Doctor");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.doctor-row[data-check="providers"]'))`), 6000);
  const providerCheck = await app.evaluate(`document.querySelector('.doctor-row[data-check="providers"]')?.textContent?.replace(/\\s+/g, ' ').trim()`);
  ok(/custom-/.test(providerCheck || "") && !/not configured/.test(providerCheck || ""), "doctor reports configured custom provider: " + providerCheck);
  ok(!/Mock Model/.test(JSON.stringify(authJson)) && !JSON.stringify(await app.evaluate(`(() => document.body.innerText)()`)).includes(customToken), "no raw secret rendered");

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
} finally {
  try { await app?.stop(); } catch {}
  try { mock?.server?.closeAllConnections?.(); mock?.server?.close?.(); } catch {}
  try { temp.cleanup(); } catch {}
  const passed = finish();
  process.exit(passed ? 0 : 1);
}

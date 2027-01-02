/**
 * remote-ui — Settings → Remote Access v0.4.0 step 13: security hero/status,
 * master enable + approvals confirmation, workspace roots manager, platform
 * adapter cards with write-only secrets (vault fail-closed branch when
 * unavailable), pairing codes/devices, redacted audit list + filters/pagination,
 * responsive 1024x600 fit, Forest Terminal recolor, RTL sanity and console
 * error checks. No real network calls.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  findFreePort,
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

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish } = createReporter("remote-ui");
const temp = makeTempEnv("pi-nook-remote-ui-");
const logs = [];
let mock;
let app;
let failTemp;

const configRoot = path.join(temp.xdg, "pi-nook");
const remoteDir = path.join(configRoot, "remote");
const configFile = path.join(remoteDir, "config.json");
const secretsFile = path.join(remoteDir, "secrets.json");
const auditFile = path.join(remoteDir, "audit.jsonl");

const TELEGRAM_SECRET = "123456:SENTINEL_TELEGRAM_SECRET_abcdefghijklmnop";
const MATRIX_SECRET = "syt_SENTINEL_MATRIX_SECRET_1234567890abcdef";
const AUDIT_SENTINELS = ["SENTINEL_TOKEN_ABCDEFGH", "SENTINEL_PROMPT_BODY", "SENTINEL_TEXT_BODY"];

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const readConfig = () => (existsSync(configFile) ? readJson(configFile) : null);
const modeOf = (file) => statSync(file).mode & 0o777;

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

async function setInput(selector, value) {
  const done = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  if (!done) throw new Error("Input not found: " + selector);
  await sleep(80);
}

async function waitDisk(check, timeout = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // file still being written
    }
    await sleep(70);
  }
  return false;
}

async function waitIdle(timeout = 4000) {
  await waitFor(() => app.evaluate(`!document.querySelector('.remote-settings')?.dataset.remoteBusy`), timeout);
}

async function waitConfig(predicate, timeout = 6000) {
  const okDisk = await waitDisk(() => {
    const config = readConfig();
    return Boolean(config && predicate(config));
  }, timeout);
  if (okDisk) await waitIdle(timeout).catch(() => {});
  return okDisk;
}

async function openSettings() {
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 4000);
  await sleep(180);
}

async function clickCategory(category) {
  await app.evaluate(`document.querySelector('.settings-tab[data-category="${category}"]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const tab = document.querySelector('.settings-tab[data-category="${category}"]');
        const pane = document.querySelector('#settings-panel-${category}');
        return tab?.getAttribute('aria-selected') === 'true' && pane && !pane.hidden && pane.getClientRects().length > 0;
      })()`),
    5000,
  );
  await sleep(140);
}

async function pickHarnessOption(triggerSelector, value) {
  await app.evaluate(`document.querySelector(${JSON.stringify(triggerSelector)})?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.harness-select-menu'))`), 3000);
  await app.evaluate(
    `document.querySelector('.harness-select-menu [role="option"][data-value=${JSON.stringify(value)}]')?.click()`,
  );
  await waitFor(
    () =>
      app.evaluate(
        `!document.querySelector('.harness-select-menu') && document.querySelector(${JSON.stringify(triggerSelector)})?.getAttribute('data-value') === ${JSON.stringify(value)}`,
      ),
    4000,
  );
  await sleep(120);
}

const quiet = () => sleep(4800);

const shot = async (name) => {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
};

const adapterState = (platform) =>
  app.evaluate(
    `(() => { const el = document.querySelector('[data-adapter-state-pill="${platform}"]'); return el ? { state: el.dataset.adapterState, text: el.textContent.trim() } : null; })()`,
  );

try {
  mkdirSync(remoteDir, { recursive: true });
  chmodSync(remoteDir, 0o700);
  const seedWorkspace = realpathSync(temp.workspace);

  // Seed one active device + a config with safe defaults (disabled, approvals off).
  const seedConfig = {
    version: 1,
    enabled: false,
    remoteApprovals: false,
    workspaceRoots: [],
    adapters: {
      telegram: { enabled: false, allowedUserIds: [], allowedChatIds: [] },
      matrix: { enabled: false, allowedUserIds: [], allowedChatIds: [] },
      mattermost: { enabled: false, allowedUserIds: [], allowedChatIds: [] },
      wecom: { enabled: false, allowedUserIds: [], allowedChatIds: [] },
    },
    devices: [
      {
        id: "dev-00000001",
        platform: "telegram",
        remoteUserId: "seed-user-1",
        chatId: "seed-chat-1",
        displayName: "Alice phone",
        workspaceRoot: seedWorkspace,
        createdAt: Date.now() - 3_600_000,
        lastSeenAt: Date.now() - 1_800_000,
      },
    ],
  };
  writeFileSync(configFile, JSON.stringify(seedConfig, null, 2) + "\n", { mode: 0o600 });
  chmodSync(configFile, 0o600);

  // Seed audit.jsonl: 100 filler entries + 3 meaningful entries (newest last).
  const baseTime = Date.now() - 120_000;
  const auditEntries = [];
  for (let i = 0; i < 100; i += 1) {
    auditEntries.push({
      id: `aud-fill-${String(i).padStart(4, "0")}`,
      timestamp: new Date(baseTime + i * 100).toISOString(),
      action: "config.update",
      ok: true,
      meta: { workspaceRoots: 0 },
    });
  }
  auditEntries.push({
    id: "aud-seedpair1",
    timestamp: new Date(baseTime + 20_000).toISOString(),
    platform: "telegram",
    deviceId: "dev-00000001",
    action: "pairing.redeem",
    ok: true,
    meta: {
      sessionId: "sess-safe-1",
      workspace: "/tmp/ws-safe",
      textChars: 42,
      token: AUDIT_SENTINELS[0],
      prompt: AUDIT_SENTINELS[1],
      text: AUDIT_SENTINELS[2],
    },
  });
  auditEntries.push({
    id: "aud-seedcmd2",
    timestamp: new Date(baseTime + 20_100).toISOString(),
    platform: "wecom",
    deviceId: "dev-00000001",
    action: "command.received",
    ok: false,
    errorCode: "REMOTE_APPROVALS_DISABLED",
    meta: { sessionId: "sess-safe-2", workspace: "/tmp/ws-safe", textChars: 12 },
  });
  auditEntries.push({
    id: "aud-seedcfg3",
    timestamp: new Date(baseTime + 20_200).toISOString(),
    platform: "matrix",
    action: "adapter.config.update",
    ok: true,
    meta: { fields: ["enabled"], key: "access-token" },
  });
  writeFileSync(auditFile, auditEntries.map((entry) => JSON.stringify(entry)).join("\n") + "\n", { mode: 0o600 });
  chmodSync(auditFile, 0o600);

  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "99999999-9999-4999-8999-999999999999",
    prefix: "2026-02-13T00-00-00-000Z",
    turns: [{ text: "Remote fixture prompt", replyText: "Remote fixture reply" }],
  });
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace: temp.workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await metrics(1440, 920);
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);
  await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 6000).catch(() => {});
  await sleep(200);

  const vaultAvailable = await app.evaluate(`(async () => Boolean((await window.piDesktop?.remote?.vaultStatus?.())?.available))()`);

  await openSettings();
  const tabs = await app.evaluate(`[...document.querySelectorAll('.settings-tab')].map((el) => el.dataset.category)`);
  ok(tabs.length === 18 && tabs.includes("remote"), "Settings still exposes all 18 categories including Remote Access");

  await clickCategory("remote");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.remote-hero'))`), 5000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('#settings-panel-remote .remote-adapter-card').length === 4`), 6000);

  // 1. Security hero, defaults and vault state.
  const initial = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-remote');
    const hero = pane?.querySelector('.remote-hero');
    const master = pane?.querySelector('[data-remote-master-toggle]');
    const approvals = pane?.querySelector('[data-remote-approvals-toggle]');
    return {
      hero: Boolean(hero),
      heroText: hero?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      master: master?.getAttribute('aria-checked'),
      approvals: approvals?.getAttribute('aria-checked'),
      warning: pane?.querySelector('[data-remote-approvals-warning]')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      vault: pane?.querySelector('[data-remote-vault]')?.getAttribute('data-remote-vault') || '',
      vaultBanner: Boolean(pane?.querySelector('[data-remote-vault-banner]')),
      planned: pane?.querySelectorAll('.settings-planned').length || 0,
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      nativeSelects: pane?.querySelectorAll('select').length || 0,
      cards: [...(pane?.querySelectorAll('.remote-adapter-card') || [])].map((el) => el.dataset.platform),
      wecomNote: pane?.querySelector('[data-wecom-official-note]')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      matrixNote: pane?.querySelector('[data-matrix-e2ee-note]')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      pills: [...(pane?.querySelectorAll('[data-adapter-state-pill]') || [])].map((el) => ({ id: el.dataset.adapterStatePill, state: el.dataset.adapterState, text: el.textContent.trim() })),
      deviceRows: pane?.querySelectorAll('.remote-device-row').length || 0,
      auditRows: pane?.querySelectorAll('.remote-audit-row').length || 0,
    };
  })()`);
  ok(initial.hero && initial.planned === 0 && ["accounts", "pairing", "audit"].every((id) => initial.sections.includes(id)), "Remote renders real hero/cards with accounts, pairing and audit anchors (no planned shells)");
  ok(/Control surface only/i.test(initial.heroText) && /no raw shell or RDP/i.test(initial.heroText) && /never bypass Pi permissions/i.test(initial.heroText), "Hero explains control-surface-only, no shell/RDP and permission boundary");
  ok(initial.master === "false" && initial.approvals === "false", "Remote Access and approvals are OFF by default");
  ok(/Remote approvals let paired devices approve permission requests; keep off unless you trust every paired chat/.test(initial.warning), "Approvals warning copy is pinned");
  ok(initial.cards.join(",") === "telegram,matrix,mattermost,wecom" && initial.nativeSelects === 0, "Four adapter cards render with zero native selects");
  ok(/Official paths only/i.test(initial.wecomNote) && /WeChat Official Account/i.test(initial.wecomNote) && /personal WeChat/i.test(initial.wecomNote), "WeCom card shows official-only note rejecting personal WeChat");
  ok(/matrix-js-sdk/.test(initial.matrixNote) && /fail-closed/i.test(initial.matrixNote) && /encrypted rooms/i.test(initial.matrixNote), "Matrix card shows missing-dependency / E2EE fail-closed note");
  ok(initial.pills.length === 4 && initial.pills.every((pill) => pill.state === "stopped" && /Stopped/i.test(pill.text)), "Adapter status pills show Stopped: " + JSON.stringify(initial.pills));
  ok(initial.deviceRows === 1, "Seeded paired device renders");
  ok(initial.auditRows > 0, "Audit list renders seeded entries (rows=" + initial.auditRows + ")");
  if (vaultAvailable) {
    ok(initial.vault === "available" && !initial.vaultBanner, "Vault status reports available without fail-closed banner");
    ok(!existsSync(secretsFile) || readJson(secretsFile).version === 1, "Vault available branch ready");
  } else {
    ok(initial.vault === "unavailable" && initial.vaultBanner, "Vault unavailable shows fail-closed banner");
  }
  await app.evaluate(`document.querySelector('#settings-panel-remote')?.scrollTo({ top: 0 })`);
  await sleep(120);
  await shot("remote-settings-1440.png");

  // 2. Master enable persists to config.json (0600).
  await app.evaluate(`document.querySelector('[data-remote-master-toggle]')?.click()`);
  ok(await waitConfig((config) => config.enabled === true), "Master enable persists enabled=true to config.json");
  await waitFor(() => app.evaluate(`document.querySelector('[data-remote-master-toggle]')?.getAttribute('aria-checked') === 'true'`), 4000);
  ok(modeOf(configFile) === 0o600 && modeOf(remoteDir) === 0o700, "config.json is 0600 in a 0700 remote dir");
  ok(readConfig().remoteApprovals === false, "Enabling Remote Access leaves approvals off");

  // 3. Workspace roots manager.
  const rootA = path.join(temp.tmp, "remote-ws-a");
  const rootB = path.join(temp.tmp, "remote-ws-b");
  mkdirSync(rootA, { recursive: true });
  mkdirSync(rootB, { recursive: true });
  const realA = realpathSync(rootA);
  const realB = realpathSync(rootB);

  await setInput(".remote-root-input", "/definitely/missing/remote-root-xyz");
  await app.evaluate(`document.querySelector('.remote-root-add')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.remote-roots-card .remote-field-error'))`), 5000);
  const invalidRoot = await app.evaluate(`(() => ({
    error: document.querySelector('.remote-roots-card .remote-field-error')?.textContent?.trim() || '',
    rows: document.querySelectorAll('.remote-root-row').length,
  }))()`);
  ok(invalidRoot.error.length > 0 && readConfig().workspaceRoots.length === 0, "Invalid workspace root shows inline error and does not persist: " + invalidRoot.error.slice(0, 80));

  await setInput(".remote-root-input", rootA);
  await app.evaluate(`document.querySelector('.remote-root-add')?.click()`);
  ok(await waitConfig((config) => Array.isArray(config.workspaceRoots) && config.workspaceRoots.includes(realA)), "Valid workspace root persists normalized real path");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.remote-root-row').length === 1`), 4000);
  const rootRow = await app.evaluate(`(() => ({
    path: document.querySelector('.remote-root-path')?.textContent?.trim() || '',
    dir: document.querySelector('.remote-root-path')?.getAttribute('dir') || '',
    input: document.querySelector('.remote-root-input')?.value || '',
  }))()`);
  ok(rootRow.path === realA && rootRow.dir === "ltr" && rootRow.input === "", "Root row shows LTR path and clears the input");

  await app.evaluate(`document.querySelector('.remote-root-remove')?.click()`);
  ok(await waitConfig((config) => Array.isArray(config.workspaceRoots) && config.workspaceRoots.length === 0), "Removing a workspace root persists an empty list");
  await setInput(".remote-root-input", rootB);
  await app.evaluate(`document.querySelector('.remote-root-add')?.click()`);
  ok(await waitConfig((config) => config.workspaceRoots.includes(realB)), "Second root added and kept for later checks");

  // 4. Approvals toggle requires explicit confirmation (cancel stays off, confirm persists on).
  await waitIdle();
  await app.evaluate(`document.querySelector('[data-remote-approvals-toggle]')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.remote-confirm-dialog[data-confirm-kind="approvals"]'))`), 4000);
  const dialogState = await app.evaluate(`(() => {
    const dlg = document.querySelector('.remote-confirm-dialog');
    return {
      role: dlg?.getAttribute('role'),
      modal: dlg?.getAttribute('aria-modal'),
      title: dlg?.querySelector('.remote-confirm-title')?.textContent?.trim() || '',
      desc: dlg?.querySelector('.remote-confirm-desc')?.textContent?.trim() || '',
    };
  })()`);
  ok(dialogState.role === "alertdialog" && dialogState.modal === "true" && /Enable remote approvals/i.test(dialogState.title) && /audit log/i.test(dialogState.desc), "Approvals toggle opens explicit alertdialog confirmation");
  await app.evaluate(`document.querySelector('.remote-confirm-cancel')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.remote-confirm-dialog')`), 3000);
  ok(readConfig().remoteApprovals === false && (await app.evaluate(`document.querySelector('[data-remote-approvals-toggle]')?.getAttribute('aria-checked')`)) === "false", "Cancelling confirmation keeps approvals OFF");

  await app.evaluate(`document.querySelector('[data-remote-approvals-toggle]')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.remote-confirm-dialog[data-confirm-kind="approvals"]'))`), 4000);
  await app.evaluate(`document.querySelector('.remote-confirm-accept')?.click()`);
  ok(await waitConfig((config) => config.remoteApprovals === true), "Confirming persists remoteApprovals=true (audited config.update)");
  await waitFor(() => app.evaluate(`document.querySelector('[data-remote-approvals-toggle]')?.getAttribute('aria-checked') === 'true'`), 4000);
  await waitIdle();
  const approvalsOn = await app.evaluate(`document.querySelector('[data-remote-approvals-warning]')?.textContent?.replace(/\\s+/g, ' ').trim() || ''`);
  ok(/Remote approvals are ON/i.test(approvalsOn), "Strong ON warning shown when approvals enabled");
  await sleep(150);
  ok(await waitDisk(() => readFileSync(auditFile, "utf8").includes('"remoteApprovals":true')), "Approvals change is audited in audit.jsonl");
  await waitIdle();
  await app.evaluate(`document.querySelector('[data-remote-approvals-toggle]')?.click()`);
  ok(await waitConfig((config) => config.remoteApprovals === false), "Turning approvals OFF persists immediately");
  await waitIdle();

  // 5. Adapter cards: config, write-only secrets, missing dependency, WeCom official-only.
  await setInput('[data-platform="telegram"] [data-adapter-field="allowedUserIds"]', "u-100, u-200");
  await setInput('[data-platform="telegram"] [data-adapter-field="allowedChatIds"]', "c-1, c-2");
  await waitIdle();
  await app.evaluate(`document.querySelector('[data-adapter-save="telegram"]')?.click()`);
  ok(
    await waitConfig(
      (config) =>
        config.adapters.telegram.allowedUserIds.join(",") === "u-100,u-200" &&
        config.adapters.telegram.allowedChatIds.join(",") === "c-1,c-2",
    ),
    "Telegram allowlists persist via adapter config",
  );
  await waitIdle();
  await app.evaluate(`document.querySelector('[data-remote-adapter-toggle="telegram"]')?.click()`);
  ok(await waitConfig((config) => config.adapters.telegram.enabled === true), "Telegram enabled toggle persists");

  const wecomUnofficial = await app.evaluate(
    `(async () => { const r = await window.piDesktop.remote.adapters.updateConfig('wecom', { mode: 'personal' }); return { ok: r?.ok, code: r?.errorCode || r?.error || '' }; })()`,
  );
  ok(wecomUnofficial.ok === false && /UNOFFICIAL_WECHAT_UNSUPPORTED/.test(wecomUnofficial.code), "Backend rejects unofficial personal WeChat mode: " + JSON.stringify(wecomUnofficial));

  if (vaultAvailable) {
    // Write-only Telegram secret: type=password, placeholder Enter secret; never pre-filled or echoed.
    const beforeSecret = await app.evaluate(`(() => {
      const input = document.querySelector('[data-platform="telegram"] [data-secret-key="bot-token"]');
      const field = input?.closest('.remote-secret-field');
      return {
        type: input?.getAttribute('type'),
        placeholder: input?.getAttribute('placeholder'),
        value: input?.value,
        autocomplete: input?.getAttribute('autocomplete'),
        present: field?.getAttribute('data-secret-present'),
        saveDisabled: document.querySelector('[data-platform="telegram"] [data-secret-save="bot-token"]')?.disabled,
      };
    })()`);
    ok(beforeSecret.type === "password" && beforeSecret.placeholder === "Enter secret" && beforeSecret.value === "" && beforeSecret.autocomplete === "new-password", "Secret input is password/empty with Enter secret placeholder and no autofill");
    ok(beforeSecret.present === "false" && beforeSecret.saveDisabled === true, "Secret starts absent; Save secret disabled while empty");

    await setInput('[data-platform="telegram"] [data-secret-key="bot-token"]', TELEGRAM_SECRET);
    await app.evaluate(`document.querySelector('[data-platform="telegram"] [data-secret-save="bot-token"]')?.click()`);
    const telegramPresent = await waitFor(
      () =>
        app.evaluate(`document.querySelector('[data-platform="telegram"] [data-secret-field="bot-token"]')?.getAttribute('data-secret-present') === 'true'`),
      6000,
    ).then(() => true).catch(() => false);
    ok(telegramPresent, "Secret save flips masked presence flag to stored");
    ok(await waitDisk(() => existsSync(secretsFile) && modeOf(secretsFile) === 0o600), "secrets.json created with 0600 mode");
    const afterSecret = await app.evaluate(`(() => {
      const input = document.querySelector('[data-platform="telegram"] [data-secret-key="bot-token"]');
      return {
        value: input?.value,
        placeholder: input?.getAttribute('placeholder'),
        bodyHasSecret: (document.body.textContent || '').includes(${JSON.stringify(TELEGRAM_SECRET)}),
        inputHasSecret: (document.querySelector('#settings-panel-remote')?.innerHTML || '').includes(${JSON.stringify(TELEGRAM_SECRET)}),
      };
    })()`);
    ok(afterSecret.value === "" && afterSecret.placeholder === "Stored" && !afterSecret.bodyHasSecret && !afterSecret.inputHasSecret, "Stored secret is never displayed or left in the secret input");

    const rawAfterSecret = [readFileSync(configFile, "utf8"), readFileSync(secretsFile, "utf8"), readFileSync(auditFile, "utf8"), logs.join("")].join("\n");
    ok(!rawAfterSecret.includes(TELEGRAM_SECRET), "Telegram secret never appears in config, secrets.json, audit or logs");

    await app.evaluate(`document.querySelector('[data-platform="telegram"] [data-secret-clear="bot-token"]')?.click()`);
    await waitFor(
      () =>
        app.evaluate(`document.querySelector('[data-platform="telegram"] [data-secret-field="bot-token"]')?.getAttribute('data-secret-present') === 'false'`),
      5000,
    );
    const cleared = await app.evaluate(`(() => ({
      placeholder: document.querySelector('[data-platform="telegram"] [data-secret-key="bot-token"]')?.getAttribute('placeholder'),
      present: document.querySelector('[data-platform="telegram"] [data-secret-field="bot-token"]')?.getAttribute('data-secret-present'),
    }))()`);
    ok(cleared.present === "false" && cleared.placeholder === "Enter secret", "Clear secret removes presence and restores Enter secret placeholder");

    // Matrix: config + secret + Start -> missing_dependency (SDK absent), no network.
    await waitIdle();
    await setInput('[data-platform="matrix"] [data-adapter-field="homeserverUrl"]', "https://matrix.example.org");
    await setInput('[data-platform="matrix"] [data-adapter-field="userId"]', "@bot:example.org");
    await setInput('[data-platform="matrix"] [data-adapter-field="roomAllowlist"]', "!room:example.org");
    await waitIdle();
    await app.evaluate(`document.querySelector('[data-adapter-save="matrix"]')?.click()`);
    ok(
      await waitConfig((config) => {
        const options = config.adapters.matrix.options || {};
        return options.homeserverUrl === "https://matrix.example.org" && options.userId === "@bot:example.org" && JSON.stringify(options.roomAllowlist) === JSON.stringify(["!room:example.org"]);
      }),
      "Matrix non-secret options persist",
    );
    await waitIdle();
    await app.evaluate(`document.querySelector('[data-remote-adapter-toggle="matrix"]')?.click()`);
    ok(await waitConfig((config) => config.adapters.matrix.enabled === true), "Matrix enabled toggle persists");
    await waitIdle();
    await waitFor(() => app.evaluate(`document.querySelector('[data-adapter-start="matrix"]')?.disabled === false`), 4000);
    await setInput('[data-platform="matrix"] [data-secret-key="access-token"]', MATRIX_SECRET);
    await app.evaluate(`document.querySelector('[data-platform="matrix"] [data-secret-save="access-token"]')?.click()`);
    await waitFor(
      () =>
        app.evaluate(`document.querySelector('[data-platform="matrix"] [data-secret-field="access-token"]')?.getAttribute('data-secret-present') === 'true'`),
      6000,
    );
    await app.evaluate(`document.querySelector('[data-adapter-start="matrix"]')?.click()`);
    await waitFor(
      () => app.evaluate(`document.querySelector('[data-adapter-state-pill="matrix"]')?.dataset.adapterState === 'missing_dependency'`),
      8000,
    );
    const matrixState = await adapterState("matrix");
    ok(matrixState.state === "missing_dependency" && /Missing dependency/i.test(matrixState.text), "Matrix start reports missing_dependency without matrix-js-sdk");
    const matrixCard = await app.evaluate(`(() => {
      const card = document.querySelector('[data-platform="matrix"]');
      return {
        detail: card?.querySelector('[data-adapter-detail="matrix"]')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
        note: card?.querySelector('[data-matrix-e2ee-note]')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
        bodyHasSecret: (card?.innerHTML || '').includes(${JSON.stringify(MATRIX_SECRET)}),
        error: card?.querySelector('.remote-adapter-error')?.textContent?.trim() || '',
      };
    })()`);
    ok(/matrix-js-sdk/i.test(matrixCard.detail + " " + matrixCard.error) && /fail-closed/i.test(matrixCard.note) && !matrixCard.bodyHasSecret, "Matrix missing-dependency error is sanitized and E2EE note stays visible");
    ok(!readFileSync(configFile, "utf8").includes(MATRIX_SECRET) && !readFileSync(secretsFile, "utf8").includes(MATRIX_SECRET) && !readFileSync(auditFile, "utf8").includes(MATRIX_SECRET) && !logs.join("").includes(MATRIX_SECRET), "Matrix secret never appears in config, secrets, audit or logs");
    await waitIdle();
    await app.evaluate(`document.querySelector('[data-adapter-stop="matrix"]')?.click()`);
    await waitFor(
      () => app.evaluate(`document.querySelector('[data-adapter-state-pill="matrix"]')?.dataset.adapterState === 'stopped'`),
      5000,
    );
    await waitIdle();
    ok(true, "Matrix adapter can be stopped after missing_dependency");
  } else {
    const failClosed = await app.evaluate(`(() => {
      const pane = document.querySelector('#settings-panel-remote');
      const secretInput = pane?.querySelector('[data-platform="telegram"] [data-secret-key="bot-token"]');
      const secretSave = pane?.querySelector('[data-platform="telegram"] [data-secret-save="bot-token"]');
      return {
        banner: Boolean(pane?.querySelector('[data-remote-vault-banner]')),
        secretDisabled: secretInput?.disabled === true && secretSave?.disabled === true,
        pairingDisabled: document.querySelector('[data-remote-pairing-create]')?.disabled === true,
        reason: pane?.querySelector('.remote-pairing-reason')?.textContent?.trim() || '',
      };
    })()`);
    ok(failClosed.banner && failClosed.secretDisabled && failClosed.pairingDisabled && /vault/i.test(failClosed.reason), "Vault unavailable disables secrets/pairing with fail-closed reason");
  }

  // WeCom official mode selector: switch to Official Account, save appId.
  await waitIdle();
  await pickHarnessOption('[data-remote-wecom-mode="true"]', "official-account");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-platform="wecom"] [data-adapter-field="appId"]'))`), 3000);
  await setInput('[data-platform="wecom"] [data-adapter-field="appId"]', "wx1234567890abcd");
  await waitIdle();
  await app.evaluate(`document.querySelector('[data-adapter-save="wecom"]')?.click()`);
  ok(
    await waitConfig((config) => {
      const options = config.adapters.wecom.options || {};
      return options.mode === "official-account" && options.appId === "wx1234567890abcd";
    }),
    "WeCom mode selector persists official-account + appId (no personal WeChat option)",
  );
  const wecomModes = await app.evaluate(`(async () => {
    const trigger = document.querySelector('[data-remote-wecom-mode="true"]');
    trigger?.click();
    await new Promise((r) => setTimeout(r, 120));
    const values = [...document.querySelectorAll('.harness-select-menu [role="option"]')].map((el) => el.dataset.value);
    trigger?.click();
    await new Promise((r) => setTimeout(r, 120));
    return values;
  })()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.harness-select-menu')`), 3000);
  ok(JSON.stringify(wecomModes) === JSON.stringify(["wecom", "official-account"]), "WeCom mode selector offers only official paths: " + JSON.stringify(wecomModes));

  await app.evaluate(`document.querySelector('.remote-adapters-grid')?.scrollIntoView({ block: 'start' })`);
  await quiet();
  await shot("remote-adapters-1440.png");

  // 6. Pairing code + devices.
  if (vaultAvailable) {
    await waitIdle();
    await app.evaluate(`document.querySelector('[data-settings-section="pairing"]')?.scrollIntoView({ block: 'start' })`);
    await waitFor(() => app.evaluate(`document.querySelector('[data-remote-pairing-create]')?.disabled === false`), 4000);
    await app.evaluate(`document.querySelector('[data-remote-pairing-create]')?.click()`);
    await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-remote-pairing-code]'))`), 6000);
    const pairing = await app.evaluate(`(() => {
      const code = document.querySelector('[data-remote-pairing-code]');
      const style = code ? getComputedStyle(code) : null;
      return {
        code: code?.textContent?.trim() || '',
        dir: code?.getAttribute('dir'),
        computedDir: style?.direction,
        family: style?.fontFamily || '',
        expiry: document.querySelector('[data-remote-pairing-countdown]')?.textContent?.trim() || '',
        instructions: document.querySelector('[data-remote-pairing-instructions]')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
        copy: Boolean(document.querySelector('[data-remote-pairing-copy]')),
        pending: document.querySelector('[data-remote-pairing-pending]')?.textContent?.trim() || '',
      };
    })()`);
    ok(/^[A-HJ-NP-Z2-9]{8}$/.test(pairing.code), "Pairing code renders as 8-char uppercase code");
    ok(pairing.dir === "ltr" && pairing.computedDir === "ltr" && /mono/i.test(pairing.family), "Pairing code is LTR monospace");
    ok(/^Expires in \d+:\d\d$/.test(pairing.expiry), "Pairing code shows TTL countdown: " + pairing.expiry);
    ok(/Send \/pair CODE/.test(pairing.instructions) && /bot\/chat/.test(pairing.instructions) && pairing.copy, "Pairing instructions and copy button are present");
    ok(/\b1 pending\b/.test(pairing.pending), "Pending pairing count updates to 1: " + pairing.pending);
    await app.evaluate(`document.querySelector('[data-remote-pairing-copy]')?.click()`);
    await sleep(120);
    await waitIdle();
    const pairFiles = [readFileSync(configFile, "utf8"), readFileSync(auditFile, "utf8"), logs.join("")].join("\n");
    ok(!pairFiles.includes(pairing.code), "Pairing code is never written to config, audit or logs");
  } else {
    const pairingDisabled = await app.evaluate(`document.querySelector('[data-remote-pairing-create]')?.disabled === true`);
    ok(pairingDisabled, "Pairing code creation disabled when vault unavailable");
  }

  // Device row + revoke confirmation.
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-device-revoke="dev-00000001"]'))`), 4000);
  const deviceRowText = await app.evaluate(`document.querySelector('.remote-device-row')?.innerText?.replace(/\\s+/g, ' ').trim() || ''`);
  ok(/Alice phone/.test(deviceRowText) && /Telegram/.test(deviceRowText) && /Active/.test(deviceRowText) && /see…r-1/.test(deviceRowText), "Device row shows name, platform, active status and masked user id");
  await waitIdle();
  await app.evaluate(`document.querySelector('[data-device-revoke="dev-00000001"]')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.remote-confirm-dialog[data-confirm-kind="revoke"]'))`), 4000);
  await app.evaluate(`document.querySelector('.remote-confirm-cancel')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.remote-confirm-dialog')`), 3000);
  ok(readConfig().devices[0].revokedAt === undefined, "Cancelling revoke keeps device active");
  await app.evaluate(`document.querySelector('[data-device-revoke="dev-00000001"]')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.remote-confirm-dialog[data-confirm-kind="revoke"]'))`), 4000);
  await app.evaluate(`document.querySelector('.remote-confirm-accept')?.click()`);
  ok(await waitConfig((config) => Boolean(config.devices[0].revokedAt)), "Confirming revoke persists revokedAt");
  await waitIdle();
  await waitFor(() => app.evaluate(`document.querySelector('.remote-device-row')?.dataset.deviceRevoked === 'true'`), 4000);
  const revokedRow = await app.evaluate(`(() => ({
    text: document.querySelector('.remote-device-row')?.innerText?.replace(/\\s+/g, ' ').trim() || '',
    revokeGone: !document.querySelector('[data-device-revoke="dev-00000001"]'),
  }))()`);
  ok(/Revoked/.test(revokedRow.text) && revokedRow.revokeGone, "Revoked device shows Revoked status and removes Revoke button");
  ok(await waitDisk(() => readFileSync(auditFile, "utf8").includes('"action":"device.revoke"')), "Device revoke is audited");

  await app.evaluate(`document.querySelector('[data-settings-section="pairing"]')?.scrollIntoView({ block: 'start' })`);
  await quiet();
  await shot("remote-pairing-1440.png");

  // 7. Audit list: safe metadata, newest first, filters, pagination.
  await app.evaluate(`document.querySelector('[data-settings-section="audit"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(160);
  const auditBefore = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-remote');
    const rows = [...document.querySelectorAll('.remote-audit-row')];
    const times = rows.map((el) => Date.parse(el.querySelector('time')?.getAttribute('datetime') || '')).filter((v) => Number.isFinite(v));
    const text = document.querySelector('.remote-audit-card')?.innerText || '';
    const redeem = document.querySelector('.remote-audit-row[data-audit-action="pairing.redeem"]');
    const failed = document.querySelector('.remote-audit-row[data-audit-action="command.received"]');
    return {
      rows: rows.length,
      newestFirst: times.every((value, index) => index === 0 || times[index - 1] >= value),
      text,
      redeemText: redeem?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      failedOk: failed?.dataset.auditOk,
      failedText: failed?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      loadMore: Boolean(document.querySelector('.remote-load-more')),
      sentinels: ${JSON.stringify(AUDIT_SENTINELS)}.filter((sentinel) => (pane?.innerText || '').includes(sentinel)),
      metaKeys: [...document.querySelectorAll('.remote-audit-meta-key')].map((el) => el.textContent.trim()),
      stats: document.querySelector('.remote-audit-stats')?.textContent?.trim() || '',
    };
  })()`);
  ok(auditBefore.rows > 0 && auditBefore.rows <= 100 && auditBefore.newestFirst, "Audit list renders newest-first entries: " + auditBefore.rows + " rows");
  ok(auditBefore.sentinels.length === 0 && !auditBefore.metaKeys.some((key) => /token|prompt|secret|password/i.test(key)), "Audit rows never render token/prompt sentinels or secret metadata keys: " + JSON.stringify([...new Set(auditBefore.metaKeys)]));
  ok(/pairing\.redeem/.test(auditBefore.redeemText) && /sess-safe-1/.test(auditBefore.redeemText) && /42/.test(auditBefore.redeemText) && /Success/.test(auditBefore.redeemText), "Audit row shows action, safe meta (session/workspace/chars) and success pill: " + auditBefore.redeemText.slice(0, 120));
  ok(auditBefore.failedOk === "false" && /Failed/.test(auditBefore.failedText) && /REMOTE_APPROVALS_DISABLED/.test(auditBefore.failedText), "Failed audit row shows failure pill and error code");
  ok(auditBefore.loadMore && /\d+ entries/.test(auditBefore.stats), "Audit pagination + stats visible when more entries exist: " + auditBefore.stats);

  // Action filter -> pairing.redeem then status filters.
  await pickHarnessOption('[data-remote-audit-action="true"]', "pairing.redeem");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.remote-audit-row').length === 1`), 5000);
  const filteredAction = await app.evaluate(`document.querySelector('.remote-audit-row')?.dataset.auditAction`);
  ok(filteredAction === "pairing.redeem", "Action filter queries pairing.redeem only");
  await pickHarnessOption('[data-remote-audit-status="true"]', "failed");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.remote-audit-empty'))`), 3000);
  const noMatch = await app.evaluate(`document.querySelector('.remote-audit-empty')?.textContent?.trim()`);
  ok(noMatch === "No audit entries match these filters.", "Status filter combines with action filter and shows empty state");
  await pickHarnessOption('[data-remote-audit-status="true"]', "ok");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.remote-audit-row').length === 1`), 3000);
  ok(true, "Status filter ok shows matching success entry");
  await pickHarnessOption('[data-remote-audit-action="true"]', "");
  await pickHarnessOption('[data-remote-audit-status="true"]', "all");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.remote-audit-row').length > 1`), 5000);

  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.remote-load-more'))`), 4000);
  const beforeMore = await app.evaluate(`document.querySelectorAll('.remote-audit-row').length`);
  await app.evaluate(`document.querySelector('.remote-load-more')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.remote-audit-row').length > ${beforeMore}`), 5000);
  const afterMore = await app.evaluate(`document.querySelectorAll('.remote-audit-row').length`);
  ok(afterMore > beforeMore, `Audit Load more appends older entries (${beforeMore} -> ${afterMore})`);

  await app.evaluate(`document.querySelector('.remote-audit-card')?.scrollIntoView({ block: 'start' })`);
  await quiet();
  await shot("remote-audit-1440.png");

  // 8. 1024x600 fit / zero horizontal overflow / modal vertical scrolling.
  await metrics(1024, 600);
  await sleep(220);
  await app.evaluate(`document.querySelector('#settings-panel-remote')?.scrollTo({ top: 0 })`);
  await quiet();
  const compact = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-settings')?.getBoundingClientRect();
    const pane = document.querySelector('#settings-panel-remote');
    const adapters = [...document.querySelectorAll('.remote-adapter-card')].map((el) => el.getBoundingClientRect().width);
    return {
      card: card ? { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top) } : null,
      paneOverflowX: pane ? pane.scrollWidth - pane.clientWidth : -1,
      paneOverflowY: pane ? getComputedStyle(pane).overflowY : '',
      scrollable: pane ? pane.scrollHeight > pane.clientHeight + 40 : false,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      maxAdapter: adapters.length ? Math.round(Math.max(...adapters)) : 0,
      paneWidth: pane ? Math.round(pane.getBoundingClientRect().width) : 0,
    };
  })()`);
  ok(compact.card && compact.card.w <= 1024 && compact.card.h <= 600 && compact.card.left >= 0 && compact.card.top >= 0, "Settings modal fits 1024x600 with Remote Access open: " + JSON.stringify(compact.card));
  ok(compact.paneOverflowX <= 1 && compact.docOverflow <= 0 && compact.bodyOverflow <= 0, `Remote pane has zero horizontal overflow at 1024x600 (${compact.paneOverflowX})`);
  ok(compact.paneOverflowY === "auto" && compact.scrollable, "Remote pane scrolls vertically at 1024x600");
  ok(compact.maxAdapter <= compact.paneWidth && compact.maxAdapter > 0, "Adapter cards stay inside the pane at 1024x600");
  await shot("remote-1024.png");
  await app.evaluate(`document.querySelector('#settings-panel-remote')?.scrollTo({ top: document.querySelector('#settings-panel-remote').scrollHeight })`);
  await sleep(120);
  const scrolledOverflow = await app.evaluate(`(() => { const pane = document.querySelector('#settings-panel-remote'); return pane.scrollWidth - pane.clientWidth; })()`);
  ok(scrolledOverflow <= 1, "Scrolled Remote pane still has zero horizontal overflow");
  await metrics(1440, 920);
  await sleep(220);

  // 9. Forest Terminal recolor via theme variables.
  await app.evaluate(`document.querySelector('[data-settings-section="accounts"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(140);
  const nocturne = await app.evaluate(`(() => {
    const hero = document.querySelector('.remote-hero');
    const card = document.querySelector('.remote-card');
    return {
      cardBg: card ? getComputedStyle(card).backgroundColor : '',
      heroBg: hero ? getComputedStyle(hero).backgroundImage : '',
      titleColor: getComputedStyle(document.querySelector('.remote-hero-title')).color,
      stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
    };
  })()`);
  const forestTheme = await app.evaluate(`(async () => {
    const list = await window.piDesktop.themes.list();
    const forest = list.themes.find((theme) => theme.id === 'forest-terminal');
    await window.piDesktop.themes.setActive('forest-terminal');
    return forest ? { bg: forest.tokens.bg.toLowerCase() } : null;
  })()`);
  ok(Boolean(forestTheme), "Forest Terminal theme available for Remote UI recolor check");
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'forest-terminal'`), 5000);
  await waitFor(
    () => app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim().toLowerCase() === ${JSON.stringify(forestTheme?.bg || "")}`),
    4000,
  );
  await sleep(180);
  const forest = await app.evaluate(`(() => {
    const hero = document.querySelector('.remote-hero');
    const card = document.querySelector('.remote-card');
    return {
      cardBg: card ? getComputedStyle(card).backgroundColor : '',
      heroBg: hero ? getComputedStyle(hero).backgroundImage : '',
      titleColor: getComputedStyle(document.querySelector('.remote-hero-title')).color,
      stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
    };
  })()`);
  ok(forest.stage === forestTheme.bg && forest.cardBg !== nocturne.cardBg && forest.heroBg !== nocturne.heroBg, "Remote cards/hero recolor under Forest Terminal via theme variables");
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await sleep(140);

  // 10. RTL sanity: mirroring direction, code blocks remain LTR, no overflow.
  const rtl = await app.evaluate(`(() => {
    document.documentElement.dir = 'rtl';
    document.documentElement.lang = 'ar';
    const settings = document.querySelector('.remote-settings');
    const code = document.querySelector('.remote-pairing-code');
    const hero = document.querySelector('.remote-hero');
    const pane = document.querySelector('#settings-panel-remote');
    const result = {
      dir: getComputedStyle(settings).direction,
      textAlign: getComputedStyle(hero).textAlign,
      codeDir: code ? getComputedStyle(code).direction : 'ltr',
      paneOverflowX: pane.scrollWidth - pane.clientWidth,
    };
    document.documentElement.dir = 'ltr';
    document.documentElement.lang = 'en';
    return result;
  })()`);
  ok(rtl.dir === "rtl" && rtl.textAlign === "right" && rtl.codeDir === "ltr" && rtl.paneOverflowX <= 1, "Remote UI mirrors in RTL while pairing code stays LTR without overflow");

  // 11. Final no-leak sweep + console errors.
  const finalFiles = [configFile, auditFile, secretsFile].filter((file) => existsSync(file)).map((file) => readFileSync(file, "utf8")).join("\n");
  const allLogs = logs.join("");
  for (const secret of [TELEGRAM_SECRET, MATRIX_SECRET]) {
    ok(!finalFiles.includes(secret), `No plaintext secret in remote files: ${secret.slice(0, 16)}…`);
    ok(!allLogs.includes(secret), `No secret in Electron logs: ${secret.slice(0, 16)}…`);
  }
  // The seeded audit fixture deliberately carries raw secret/prompt sentinels; they
  // must never surface in logs or the renderer, and backend-appended entries are clean.
  for (const sentinel of AUDIT_SENTINELS) {
    ok(!allLogs.includes(sentinel), `No seeded audit sentinel in Electron logs: ${sentinel.slice(0, 16)}…`);
  }
  const bodyText = await app.evaluate(`document.body.textContent || ''`);
  for (const sentinel of [TELEGRAM_SECRET, MATRIX_SECRET, ...AUDIT_SENTINELS]) {
    ok(!bodyText.includes(sentinel), `No sentinel in renderer DOM: ${sentinel.slice(0, 16)}…`);
  }
  const statusJson = await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.remote.status()))()`);
  ok(!statusJson.includes("rt_") && !statusJson.includes(TELEGRAM_SECRET) && !statusJson.includes(MATRIX_SECRET), "Remote status never exposes tokens or secret values");

  // 12. Vault fail-closed branch: fresh Electron app whose safeStorage is unavailable.
  const mainConsoleEvents = app.consoleEvents;
  await app.stop();
  app = null;
  failTemp = makeTempEnv("pi-nook-remote-ui-vault-fail-");
  const failRemoteDir = path.join(failTemp.xdg, "pi-nook", "remote");
  const failConfigFile = path.join(failRemoteDir, "config.json");
  const failSecretsFile = path.join(failRemoteDir, "secrets.json");
  mkdirSync(failRemoteDir, { recursive: true });
  chmodSync(failRemoteDir, 0o700);
  writeFileSync(
    failConfigFile,
    JSON.stringify(
      {
        version: 1,
        enabled: false,
        remoteApprovals: false,
        workspaceRoots: [],
        adapters: {
          telegram: { enabled: false, allowedUserIds: [], allowedChatIds: [] },
          matrix: { enabled: false, allowedUserIds: [], allowedChatIds: [] },
          mattermost: { enabled: false, allowedUserIds: [], allowedChatIds: [] },
          wecom: { enabled: false, allowedUserIds: [], allowedChatIds: [] },
        },
        devices: [],
      },
      null,
      2,
    ) + "\n",
    { mode: 0o600 },
  );
  chmodSync(failConfigFile, 0o600);
  writeMockModelFiles(failTemp.agentDir, mock.url);
  chmodSync(path.join(failTemp.agentDir, "auth.json"), 0o600);
  const failFixture = writeSessionFixture({
    agentDir: failTemp.agentDir,
    workspace: failTemp.workspace,
    sessionId: "88888888-8888-4888-8888-888888888888",
    prefix: "2026-02-13T00-00-00-000Z",
    turns: [{ text: "Vault fail-closed fixture prompt", replyText: "Vault fail-closed fixture reply" }],
  });
  writePrefs(failTemp.xdg, { sessionPath: failFixture.file, workspace: failTemp.workspace });
  const failLogs = [];
  const failPort = await findFreePort();
  app = await launchElectron({
    env: failTemp.env,
    cdpPort: failPort,
    extraArgs: [`--user-data-dir=${failTemp.profile}`, "--password-store=basic"],
    logBuffer: failLogs,
  });
  await metrics(1440, 920);
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);
  await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 6000).catch(() => {});
  await sleep(200);
  const failVaultStatus = await app.evaluate(`(async () => await window.piDesktop.remote.vaultStatus())()`);
  ok(failVaultStatus.available === false, "Electron launched with unavailable safeStorage reports vault unavailable: " + JSON.stringify(failVaultStatus));
  await openSettings();
  await clickCategory("remote");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.remote-hero'))`), 5000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('#settings-panel-remote .remote-adapter-card').length === 4`), 6000);
  const failUi = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-remote');
    const input = pane?.querySelector('[data-platform="telegram"] [data-secret-key="bot-token"]');
    const save = pane?.querySelector('[data-platform="telegram"] [data-secret-save="bot-token"]');
    const clear = pane?.querySelector('[data-platform="telegram"] [data-secret-clear="bot-token"]');
    return {
      pill: pane?.querySelector('[data-remote-vault]')?.getAttribute('data-remote-vault') || '',
      banner: Boolean(pane?.querySelector('[data-remote-vault-banner]')),
      bannerText: pane?.querySelector('[data-remote-vault-banner]')?.innerText?.replace(/\s+/g, ' ').trim() || '',
      secretDisabled: input?.disabled === true && save?.disabled === true && clear?.disabled === true,
      secretPlaceholder: input?.getAttribute('placeholder') || '',
      secretValue: input?.value || '',
      pairingDisabled: pane?.querySelector('[data-remote-pairing-create]')?.disabled === true,
      reason: pane?.querySelector('.remote-pairing-reason')?.textContent?.replace(/\s+/g, ' ').trim() || '',
    };
  })()`);
  ok(failUi.pill === "unavailable" && failUi.banner && /vault/i.test(failUi.bannerText) && /no plaintext fallback/i.test(failUi.bannerText), "Vault unavailable shows fail-closed banner with no plaintext fallback copy: " + failUi.bannerText.slice(0, 120));
  ok(failUi.secretDisabled && failUi.secretPlaceholder === "Enter secret" && failUi.secretValue === "", "Vault unavailable disables secret inputs/save/clear and keeps them empty");
  ok(failUi.pairingDisabled && /encrypted vault|secure storage/i.test(failUi.reason), "Vault unavailable disables pairing with fail-closed reason: " + failUi.reason);
  await app.evaluate(`document.querySelector('[data-remote-pairing-create]')?.click()`);
  await sleep(180);
  ok(!(await app.evaluate(`Boolean(document.querySelector('[data-remote-pairing-code]'))`)), "Disabled pairing create stays fail-closed (no code generated)");
  ok(!existsSync(failSecretsFile), "Vault unavailable branch never creates secrets.json");

  const badConsole = [...mainConsoleEvents, ...app.consoleEvents].filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during Remote Access UI flow: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-1800));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    await mock?.close();
  } catch {}
  try {
    temp.cleanup();
  } catch {}
  try {
    failTemp?.cleanup();
  } catch {}
  const passed = finish();
  process.exit(passed ? 0 : 1);
}

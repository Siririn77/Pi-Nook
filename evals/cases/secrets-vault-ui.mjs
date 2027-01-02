/**
 * secrets-vault-ui — Settings → Secrets & Vault (v0.5.0 step 22).
 *
 * Available flow (real OS safeStorage): security hero copy, write-only editor
 * validation + save (password input cleared, ciphertext-only on disk, 0600/0700
 * modes), strict write-only API (no copy/reveal), edit keeps blank value placeholder,
 * env opt-in warning + confirm + badge/env list, delete alertdialog, encrypted
 * backup export (path/passphrase validation, section selection, includeSecrets
 * warning, overwrite confirm), preview with wrong passphrase + tampered file
 * errors, import with explicit vault overwrite confirm, passphrase clearing,
 * screenshots at 1440x920 / 1024x600, zero native selects / reveal buttons.
 *
 * fail-closed branch (fresh Electron with --password-store=basic): unavailable
 * banner, disabled add/env/secret-backup, no copy API/button, direct IPC vault:set rejected
 * with VAULT_UNAVAILABLE and no vault directory created; non-secret export
 * still works.
 */
import { createDecipheriv, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
const { ok, finish } = createReporter("secrets-vault-ui");
const temp = makeTempEnv("pi-nook-secrets-vault-ui-");
const logs = [];
let mock;
let app;
let failTemp;

const configRoot = path.join(temp.xdg, "pi-nook");
const vaultDir = path.join(configRoot, "vault");
const metadataFile = path.join(vaultDir, "metadata.json");
const secretsFile = path.join(vaultDir, "secrets.json");
const inboxFile = path.join(configRoot, "inbox.json");
const backupsDir = path.join(temp.tmp, "backups");

const INBOX_SENTINEL = "INBOX_NOTE_SENTINEL_8823";
const SECRET_ONE = "sk-ui-SENTINEL_VALUE_ONE_91ab34cd";
const SECRET_TWO = "SENTINEL_ENV_TOKEN_TWO_77ef90ab";
const SECRET_THREE = "sk-ui-SENTINEL_VALUE_THREE_55cd12ef";
const PASSPHRASE = "Correct-Horse-Battery-42!";
const BACKUP_PASS_SHORT = "short11";
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const modeOf = (file) => statSync(file).mode & 0o777;
const writeMode = (file, mode) => chmodSync(file, mode);

function decryptBackup(file, passphrase) {
  const envelope = readJson(file);
  const key = scryptSync(passphrase, Buffer.from(envelope.kdf.salt, "base64"), envelope.kdf.keyLen, {
    N: envelope.kdf.N,
    r: envelope.kdf.r,
    p: envelope.kdf.p,
    maxmem: 256 * 1024 * 1024,
  });
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.cipher.iv, "base64"));
  decipher.setAAD(Buffer.from(`pi-nook-backup:${envelope.version}`, "utf8"));
  decipher.setAuthTag(Buffer.from(envelope.cipher.tag, "base64"));
  const plain = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]).toString("utf8");
  return JSON.parse(plain);
}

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
  await sleep(70);
}

async function click(selector) {
  const clicked = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!clicked) throw new Error("Click target not found: " + selector);
  await sleep(70);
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
  await sleep(100);
}

const shot = async (name) => {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
};

async function bootApp(instance, env, extraArgs, logBuffer) {
  app = await launchElectron({ env, cdpPort: EVAL_CDP_PORT, extraArgs, logBuffer });
  await metrics(1440, 920);
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);
  await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 6000).catch(() => {});
  await sleep(200);
}

async function paneState() {
  return app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-secrets');
    const root = pane?.querySelector('.vault-settings');
    return {
      available: root?.dataset.vaultAvailable || '',
      status: pane?.querySelector('[data-vault-status]')?.getAttribute('data-vault-status') || '',
      hero: Boolean(pane?.querySelector('.vault-hero')),
      heroText: pane?.querySelector('.vault-hero')?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      heroNote: pane?.querySelector('.vault-hero-desc')?.textContent?.trim() || '',
      failClosed: Boolean(pane?.querySelector('[data-vault-fail-closed]')),
      failClosedText: pane?.querySelector('[data-vault-fail-closed]')?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      planned: pane?.querySelectorAll('.settings-planned').length || 0,
      nativeSelects: pane?.querySelectorAll('select').length || 0,
      rows: [...(pane?.querySelectorAll('.vault-secret-row') || [])].map((el) => ({
        id: el.dataset.secretId,
        name: el.dataset.secretName,
        env: el.dataset.env,
        text: el.innerText.replace(/\\s+/g, ' ').trim(),
        envBadge: Boolean(el.querySelector('.vault-env-badge')),
        categoryBadge: el.querySelector('.vault-secret-badge')?.textContent?.trim() || '',
      })),
      backupCard: Boolean(pane?.querySelector('.vault-backup-card')),
      addDisabled: pane?.querySelector('.vault-add-secret')?.disabled === true,
      emptyAddDisabled: pane?.querySelector('.vault-empty-add')?.disabled === true,
      includeSecretsDisabled: pane?.querySelector('.vault-backup-include-secrets')?.disabled === true,
      revealButtons: [...(pane?.querySelectorAll('button') || [])].filter((el) =>
        /reveal|show (?:value|secret)|показать/i.test((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '')),
      ).length,
      copyButtons: pane?.querySelectorAll('.vault-secret-copy, [data-copy-field]').length || 0,
      rowPasswordInputs: pane?.querySelectorAll('.vault-secret-row input').length || 0,
      envPills: [...(pane?.querySelectorAll('[data-env-secret-name]') || [])].map((el) => el.dataset.envSecretName),
      errorText: pane?.querySelector('.vault-inline-error')?.textContent?.trim() || '',
    };
  })()`);
}

function seedStores(root) {
  mkdirSync(root, { recursive: true });
  writeFileSync(
    path.join(root, "inbox.json"),
    JSON.stringify(
      {
        version: 1,
        items: [
          {
            id: "inbox-seed-1",
            kind: "note",
            text: INBOX_SENTINEL,
            source: "manual",
            tags: [],
            createdAt: "2027-01-01T00:00:00.000Z",
            updatedAt: "2027-01-01T00:00:00.000Z",
            done: false,
            archived: false,
          },
        ],
      },
      null,
      2,
    ) + "\n",
    { mode: 0o600 },
  );
  writeMode(path.join(root, "inbox.json"), 0o600);
}

async function prepareTemp(instance) {
  mock = mock || (await startMockProvider(({ res, payload, helpers }) => helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 })));
  writeMockModelFiles(instance.agentDir, mock.url);
  writeMode(path.join(instance.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: instance.agentDir,
    workspace: instance.workspace,
    sessionId: "97777777-7777-4777-8777-777777777777",
    prefix: "2027-01-01T00-00-00-000Z",
    turns: [{ text: "Secrets vault fixture prompt", replyText: "Secrets vault fixture reply" }],
  });
  writePrefs(instance.xdg, { sessionPath: fixture.file, workspace: instance.workspace });
}

try {
  mkdirSync(backupsDir, { recursive: true });
  seedStores(configRoot);
  await prepareTemp(temp);

  await bootApp(temp, temp.env, [`--user-data-dir=${temp.profile}`], logs);

  const vaultStatus = await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.vault.status()))()`);
  const vaultAvailable = JSON.parse(vaultStatus).available === true;
  ok(vaultAvailable, "real OS safeStorage available for the available-flow run: " + vaultStatus);

  await openSettings();
  const tabs = await app.evaluate(`[...document.querySelectorAll('.settings-tab')].map((el) => el.dataset.category)`);
  ok(tabs.length === 18 && tabs.includes("secrets"), "Settings exposes all 18 categories including Secrets");
  await clickCategory("secrets");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-hero'))`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-backup-card'))`), 5000);

  // 1. Security hero, status, zero native selects/reveal buttons.
  const initial = await paneState();
  ok(initial.available === "true" && initial.status === "available" && initial.hero && !initial.failClosed, "Vault available hero/pill render without fail-closed banner");
  ok(/secrets stay in the main process/i.test(initial.heroText) && /safeStorage/i.test(initial.heroNote) && /write-only/i.test(initial.heroNote) && /never shown again/i.test(initial.heroNote), "Security hero copy pins main-process, safeStorage, write-only and never-shown-again");
  ok(initial.sections.join(",") === "vault,env,backup,access-vault" && initial.planned === 0 && initial.backupCard, "Secrets renders real vault/env/backup/access-vault sections (no planned shells)");
  ok(initial.nativeSelects === 0 && initial.revealButtons === 0 && initial.copyButtons === 0 && initial.rowPasswordInputs === 0, "No native selects, no reveal/copy buttons and no row inputs");
  ok(initial.rows.length === 0, "Vault starts empty");

  // 2. Add form validation: invalid name rejected, then saved write-only.
  await click(".vault-add-secret");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-secret-form'))`), 3000);
  const formAttrs = await app.evaluate(`(() => {
    const form = document.querySelector('.vault-secret-form');
    const value = form?.querySelector('.vault-value-input');
    return {
      mode: form?.dataset.vaultMode,
      type: value?.getAttribute('type'),
      autocomplete: value?.getAttribute('autocomplete'),
      valueValue: value?.value,
      categoryRole: form?.querySelector('.vault-category-select')?.getAttribute('role'),
    };
  })()`);
  ok(formAttrs.mode === "create" && formAttrs.type === "password" && formAttrs.autocomplete === "new-password" && formAttrs.valueValue === "" && formAttrs.categoryRole === "combobox", "Add form uses password input + autocomplete new-password + HarnessSelect combobox");
  await setInput(".vault-name-input", "bad name");
  await setInput(".vault-value-input", SECRET_ONE);
  await click(".vault-form-save");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-form-error'))`), 3000);
  const invalid = await app.evaluate(`(() => ({
    error: document.querySelector('.vault-form-error')?.textContent?.trim() || '',
    invalid: document.querySelector('.vault-name-input')?.getAttribute('aria-invalid') === 'true',
    rows: document.querySelectorAll('.vault-secret-row').length,
    disk: false,
  }))()`);
  ok(/uppercase letters, digits or underscore/i.test(invalid.error) && invalid.invalid && invalid.rows === 0, "Invalid name shows inline validation error and does not save: " + invalid.error);
  ok(!existsSync(metadataFile), "Invalid save writes no vault metadata");

  await setInput(".vault-name-input", "OPENAI_API_KEY");
  await setInput(".vault-value-input", SECRET_ONE);
  await setInput(".vault-description-input", "OpenAI production key");
  await pickHarnessOption(".vault-category-select", "token");
  await sleep(80);
  await click(".vault-form-save");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-secret-row[data-secret-name="OPENAI_API_KEY"]'))`), 6000);
  await waitFor(() => app.evaluate(`!document.querySelector('.vault-secret-form')`), 3000);
  const afterFirst = await paneState();
  ok(afterFirst.rows.length === 1 && afterFirst.rows[0].name === "OPENAI_API_KEY" && afterFirst.rows[0].categoryBadge === "Token" && /OpenAI production key/.test(afterFirst.rows[0].text) && /Updated /.test(afterFirst.rows[0].text), "Saved secret row shows name, category badge, description and updated timestamp");
  ok(afterFirst.rows[0].env === "false" && !afterFirst.rows[0].envBadge, "New secret defaults to env off without env badge");
  const formClosed = await app.evaluate(`Boolean(document.querySelector('.vault-value-input'))`);
  ok(!formClosed, "Editor closes and clears the password input after save");
  const listIpc = await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.vault.list()))()`);
  ok(!listIpc.includes(SECRET_ONE) && !listIpc.includes("sk-ui-"), "vault:list IPC returns metadata only (no values)");
  ok(!(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_ONE)})`)), "Secret value never appears in the DOM after save");
  ok(existsSync(metadataFile) && existsSync(secretsFile) && modeOf(vaultDir) === 0o700 && modeOf(metadataFile) === 0o600 && modeOf(secretsFile) === 0o600, "Vault dir 0700 and metadata/secrets files 0600");
  const rawMeta1 = readFileSync(metadataFile, "utf8");
  const rawSecrets1 = readFileSync(secretsFile, "utf8");
  ok(!rawMeta1.includes(SECRET_ONE) && !rawSecrets1.includes(SECRET_ONE) && !rawSecrets1.includes("sk-ui-"), "Vault files contain ciphertext only, never plaintext");
  ok(rawSecrets1.includes("ciphertext") && !rawSecrets1.includes("OPENAI_API_KEY"), "secrets.json stores only ciphertext entries keyed by id");
  const status1 = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.vault.status()))()`));
  ok(status1.count === 1 && status1.envEnabledCount === 0 && status1.available === true, "vault:status reports count 1 / env 0 without secrets: " + JSON.stringify(status1));
  ok(!JSON.stringify(status1).includes(SECRET_ONE), "vault:status exposes no values");

  // 3. Strict write-only: preload/UI expose no copy/reveal/getter/resolve.
  const apiProbe = await app.evaluate(`(async () => {
    const api = window.piDesktop.vault;
    return { keys: Object.keys(api).sort().join(','), hasReveal: Object.keys(api).some((k) => /get|reveal|value|resolve|copy/i.test(k)), hasCopy: 'copy' in api };
  })()`);
  ok(apiProbe.keys === "delete,list,onChanged,set,status" && apiProbe.hasReveal === false && apiProbe.hasCopy === false, "Preload vault API is strictly write-only with no copy/reveal/getter/resolve: " + apiProbe.keys);
  const copyAbsent = await app.evaluate(`typeof window.piDesktop.vault.copy === "undefined" && typeof window.piDesktop.vault.copySecret === "undefined"`);
  ok(copyAbsent && (await app.evaluate(`document.querySelectorAll('.vault-secret-copy').length`)) === 0, "No vault copy method or Copy button exists");
  ok(!(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_ONE)})`)), "Stored secret never appears in DOM after save");

  // 4. Edit: blank value placeholder, description update preserves value, replacement clears input.
  await click(`.vault-secret-row[data-secret-name="OPENAI_API_KEY"] .vault-secret-edit`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-secret-form'))`), 3000);
  const editAttrs = await app.evaluate(`(() => {
    const form = document.querySelector('.vault-secret-form');
    const value = form?.querySelector('.vault-value-input');
    return { mode: form?.dataset.vaultMode, type: value?.type, value: value?.value, placeholder: value?.placeholder, name: form?.querySelector('.vault-name-input')?.value, desc: form?.querySelector('.vault-description-input')?.value };
  })()`);
  ok(editAttrs.mode === "edit" && editAttrs.type === "password" && editAttrs.value === "" && /Enter new value to replace/.test(editAttrs.placeholder) && editAttrs.name === "OPENAI_API_KEY" && editAttrs.desc === "OpenAI production key", "Edit form prefills metadata, leaves password empty with replace placeholder");
  await setInput(".vault-description-input", "OpenAI key (edit kept value)");
  await click(".vault-form-save");
  await waitFor(() => app.evaluate(`!document.querySelector('.vault-secret-form')`), 5000);
  await waitFor(() => app.evaluate(`document.body.innerText.includes('OpenAI key (edit kept value)')`), 4000);
  const metaAfterEdit = readJson(metadataFile);
  const cipherAfterEdit = readJson(secretsFile);
  ok(JSON.stringify(metaAfterEdit).includes("OpenAI key (edit kept value)") && Object.keys(cipherAfterEdit.entries).length === 1 && !readFileSync(secretsFile, "utf8").includes(SECRET_ONE), "Editing metadata without a new value keeps one ciphertext-only entry and updates metadata");
  ok((await app.evaluate(`document.querySelectorAll('.vault-secret-copy').length`)) === 0 && !(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_ONE)})`)), "Metadata-only edit keeps rows copy-free and secret absent from DOM");

  // 5. Add env secret: category via HarnessSelect, warning + confirm, badge/env list/status.
  await click(".vault-add-secret");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-secret-form'))`), 3000);
  await setInput(".vault-name-input", "AGENT_ENV_TOKEN");
  await setInput(".vault-value-input", SECRET_TWO);
  await setInput(".vault-description-input", "Injected token for agent tools");
  await pickHarnessOption(".vault-category-select", "env");
  await click(".vault-env-checkbox");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-vault-env-warning]'))`), 3000);
  const warningText = await app.evaluate(`document.querySelector('[data-vault-env-warning]')?.textContent?.trim() || ''`);
  ok(/Injected into the Pi runtime environment — visible to agent tools in Pi sessions/.test(warningText), "Env toggle shows the required injection warning: " + warningText);
  await click(".vault-form-save");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-confirm-dialog[data-confirm-kind="env"]'))`), 4000);
  const envDialog = await app.evaluate(`(() => {
    const d = document.querySelector('.vault-confirm-dialog');
    return { role: d?.getAttribute('role'), modal: d?.getAttribute('aria-modal'), text: d?.innerText?.replace(/\\s+/g, ' ').trim() || '' };
  })()`);
  ok(envDialog.role === "alertdialog" && envDialog.modal === "true" && /Injected into the Pi runtime environment/.test(warningText) && /AGENT_ENV_TOKEN/.test(envDialog.text) && /Only enable this for secrets/.test(envDialog.text), "Env opt-in requires confirmation alertdialog naming the secret: " + envDialog.text);
  ok(!(await app.evaluate(`document.querySelectorAll('.vault-secret-row').length === 2`)), "Env secret is not saved before confirming the warning");
  await click(".vault-confirm-accept");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-secret-row[data-secret-name="AGENT_ENV_TOKEN"]'))`), 6000);
  await waitFor(() => app.evaluate(`!document.querySelector('.vault-confirm-dialog')`), 3000);
  const afterEnv = await paneState();
  const envRow = afterEnv.rows.find((row) => row.name === "AGENT_ENV_TOKEN");
  ok(envRow && envRow.env === "true" && envRow.envBadge && /Injected into Pi env/.test(envRow.text) && envRow.categoryBadge === "Environment variable", "Env secret row shows injected badge and category");
  ok(afterEnv.envPills.includes("AGENT_ENV_TOKEN") && !afterEnv.envPills.includes("OPENAI_API_KEY"), "Env section lists only env-enabled secrets");
  ok(!(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_TWO)})`)), "Env secret value never appears in DOM");
  const status2 = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.vault.status()))()`));
  ok(status2.count === 2 && status2.envEnabledCount === 1, "vault:status reports 2 secrets / 1 env-enabled");

  // 6. Screenshots: vault + editor.
  await app.evaluate(`document.querySelector('#settings-panel-secrets')?.scrollTo({ top: 0 })`);
  await sleep(160);
  await shot("secrets-vault-1440.png");
  await click(`.vault-secret-row[data-secret-name="OPENAI_API_KEY"] .vault-secret-edit`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-secret-form'))`), 3000);
  await app.evaluate(`document.querySelector('.vault-secret-form')?.scrollIntoView({ block: 'center' })`);
  await sleep(160);
  await shot("secret-editor-1440.png");
  await click(".vault-form-cancel");
  await waitFor(() => app.evaluate(`!document.querySelector('.vault-secret-form')`), 3000);

  // 7. Backup export validation + encrypted export.
  const backup1 = path.join(backupsDir, "ui-backup-1.nookbackup");
  const backup2 = path.join(backupsDir, "ui-backup-2.nookbackup");
  await app.evaluate(`document.querySelector('[data-settings-section="backup"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(140);
  const backupUi = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-secrets');
    return {
      checkedSections: [...pane.querySelectorAll('.vault-backup-section-check')].map((el) => ({ id: el.dataset.backupSection, checked: el.checked })),
      includeDisabled: pane.querySelector('.vault-backup-include-secrets')?.disabled === true,
      includeChecked: pane.querySelector('.vault-backup-include-secrets')?.checked === true,
      privacy: pane.querySelector('.vault-backup-privacy')?.textContent?.trim() || '',
      passwordTypes: [...pane.querySelectorAll('.vault-backup-card input[type="password"]')].map((el) => el.getAttribute('autocomplete')),
      nativeSelects: pane.querySelectorAll('select').length,
    };
  })()`);
  ok(backupUi.checkedSections.length === 9 && backupUi.checkedSections.every((s) => s.checked) && !backupUi.checkedSections.some((s) => s.id === "vault"), "Backup defaults to all 9 non-secret sections, vault off");
  ok(backupUi.includeDisabled === false && backupUi.includeChecked === false && backupUi.nativeSelects === 0, "Include-secrets checkbox enabled/unchecked when vault available, zero native selects");
  ok(/scrypt \+ AES-256-GCM/.test(backupUi.privacy) && /never include sessions, auth, provider keys or remote tokens/i.test(backupUi.privacy), "Backup privacy note pins authenticated encryption and exclusions");
  ok(backupUi.passwordTypes.length === 3 && backupUi.passwordTypes.every((v) => v === "new-password"), "Passphrase inputs use password type + new-password: " + JSON.stringify(backupUi.passwordTypes));

  // 7a. Path validation errors.
  await setInput(".vault-backup-path", "relative/backup.nookbackup");
  await setInput(".vault-backup-passphrase", PASSPHRASE);
  await setInput(".vault-backup-passphrase-confirm", PASSPHRASE);
  await click(".vault-backup-export-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-backup-export .vault-backup-error'))`), 3000);
  const pathErr = await app.evaluate(`document.querySelector('.vault-backup-export .vault-backup-error')?.textContent?.trim() || ''`);
  ok(/Enter an absolute backup file path without parent segments/.test(pathErr) && !existsSync(backup1), "Relative export path rejected inline: " + pathErr);
  for (const badPath of ["/tmp/../escape.nookbackup", "C:\\Users\\..\\escape.nookbackup", "C:/Users/../escape.nookbackup"]) {
    await setInput(".vault-backup-path", badPath);
    await click(".vault-backup-export-btn");
    await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-backup-export .vault-backup-error'))`), 3000);
    const badErr = await app.evaluate(`document.querySelector('.vault-backup-export .vault-backup-error')?.textContent?.trim() || ''`);
    ok(/Enter an absolute backup file path without parent segments/.test(badErr), `parent-segment export path rejected on both separators: ${badPath}`);
  }
  for (const winPath of ["C:\\Users\\me\\backup.nookbackup", "\\\\server\\share\\backup.nookbackup"]) {
    await setInput(".vault-backup-path", winPath);
    await setInput(".vault-backup-passphrase", BACKUP_PASS_SHORT);
    await setInput(".vault-backup-passphrase-confirm", BACKUP_PASS_SHORT);
    await click(".vault-backup-export-btn");
    await waitFor(() => app.evaluate(`(document.querySelector('.vault-backup-export .vault-backup-error')?.textContent || '').includes('at least 8')`), 3000);
    ok(true, `Windows/UNC export path passes client-side path validation: ${winPath}`);
  }

  // 7b. Short passphrase + mismatch errors.
  await setInput(".vault-backup-path", backup1);
  await setInput(".vault-backup-passphrase", BACKUP_PASS_SHORT);
  await setInput(".vault-backup-passphrase-confirm", BACKUP_PASS_SHORT);
  await click(".vault-backup-export-btn");
  await waitFor(() => app.evaluate(`(document.querySelector('.vault-backup-export .vault-backup-error')?.textContent || '').includes('at least 8')`), 3000);
  ok(!existsSync(backup1), "Short passphrase rejected before encryption");
  await setInput(".vault-backup-passphrase", PASSPHRASE);
  await setInput(".vault-backup-passphrase-confirm", PASSPHRASE + "x");
  await click(".vault-backup-export-btn");
  await waitFor(() => app.evaluate(`(document.querySelector('.vault-backup-export .vault-backup-error')?.textContent || '').includes('do not match')`), 3000);
  ok(!existsSync(backup1), "Mismatched passphrase confirmation rejected");

  // 7c. Valid non-secret export.
  await setInput(".vault-backup-passphrase", PASSPHRASE);
  await setInput(".vault-backup-passphrase-confirm", PASSPHRASE);
  await click(".vault-backup-export-btn");
  ok(await waitDisk(() => existsSync(backup1)), "Encrypted backup file written");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-backup-export .vault-backup-result'))`), 5000);
  const exportResult = await app.evaluate(`(() => ({
    text: document.querySelector('.vault-backup-export .vault-backup-result')?.textContent?.trim() || '',
    path: document.querySelector('.vault-backup-path')?.value || '',
    pass: document.querySelector('.vault-backup-passphrase')?.value || '',
    confirm: document.querySelector('.vault-backup-passphrase-confirm')?.value || '',
    error: document.querySelector('.vault-backup-export .vault-backup-error')?.textContent?.trim() || '',
    strength: document.querySelector('.vault-backup-strength')?.dataset.strength || '',
  }))()`);
  ok(/Encrypted backup exported/.test(exportResult.text) && exportResult.error === "", "Export success summary shown: " + exportResult.text);
  ok(exportResult.pass === "" && exportResult.confirm === "", "Passphrase inputs cleared after export");
  ok(modeOf(backup1) === 0o600 && !readFileSync(backup1, "utf8").includes(PASSPHRASE), "Backup file is 0600 and contains no passphrase");
  const env1 = readJson(backup1);
  ok(env1.format === "pi-nook-backup" && env1.version === 1 && env1.kdf.name === "scrypt" && env1.kdf.N === 16384 && env1.cipher.alg === "aes-256-gcm" && typeof env1.ciphertext === "string", "Backup envelope has scrypt KDF + AES-256-GCM fields");
  const rawBackup1 = readFileSync(backup1, "utf8");
  ok(!rawBackup1.includes(INBOX_SENTINEL) && !rawBackup1.includes(SECRET_ONE) && !rawBackup1.includes(SECRET_TWO), "Non-secret backup contains no plaintext inbox or secrets");
  const preview1 = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.backup.preview({ filePath: ${JSON.stringify(backup1)}, passphrase: ${JSON.stringify(PASSPHRASE)} })))()`));
  ok(preview1.ok === true && preview1.preview.includeSecrets === false && preview1.preview.sections.some((s) => s.id === "inbox" && s.count >= 1) && !preview1.preview.sections.some((s) => s.id === "vault"), "Preview shows sections/counts and no vault section for non-secret backup");
  ok(!JSON.stringify(preview1).includes(INBOX_SENTINEL) && !JSON.stringify(preview1).includes(SECRET_ONE), "Preview never returns values");

  // 7d. Export with includeSecrets + confirmation warning.
  await click(".vault-backup-include-secrets");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-backup-secrets-warning]'))`), 3000);
  const secretsWarning = await app.evaluate(`document.querySelector('[data-backup-secrets-warning]')?.textContent?.trim() || ''`);
  ok(/contains your vault secrets/i.test(secretsWarning), "Include-secrets warning explains backup contains vault secrets");
  await setInput(".vault-backup-path", backup2);
  await setInput(".vault-backup-passphrase", PASSPHRASE);
  await setInput(".vault-backup-passphrase-confirm", PASSPHRASE);
  await click(".vault-backup-export-btn");
  ok(await waitDisk(() => existsSync(backup2)), "Encrypted backup with secrets written");
  await waitFor(() => app.evaluate(`!document.querySelector('.vault-backup-passphrase')?.value`), 5000);
  const rawBackup2 = readFileSync(backup2, "utf8");
  ok(modeOf(backup2) === 0o600 && !rawBackup2.includes(SECRET_ONE) && !rawBackup2.includes(SECRET_TWO) && !rawBackup2.includes(INBOX_SENTINEL) && !rawBackup2.includes(PASSPHRASE), "Secret backup file contains no plaintext values or passphrase");
  const preview2 = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.backup.preview({ filePath: ${JSON.stringify(backup2)}, passphrase: ${JSON.stringify(PASSPHRASE)} })))()`));
  ok(preview2.ok === true && preview2.preview.includeSecrets === true && preview2.preview.sections.some((s) => s.id === "vault" && s.count === 2), "Preview reports includeSecrets + vault count 2");
  ok(!JSON.stringify(preview2).includes(SECRET_ONE) && !JSON.stringify(preview2).includes(SECRET_TWO), "Secret backup preview returns no values");
  const decrypted2 = decryptBackup(backup2, PASSPHRASE);
  const decryptedVault = decrypted2.sections?.vault?.entries || [];
  const decryptedInbox = decrypted2.sections?.inbox?.data?.items || [];
  ok(decrypted2.format === "pi-nook-backup-payload" && decryptedVault.length === 2, "Test decrypt confirms backup payload holds 2 vault entries");
  ok(decryptedVault.find((e) => e.name === "OPENAI_API_KEY")?.value === SECRET_ONE, "Metadata-only edit preserved the original secret value (decrypted in test)");
  ok(decryptedVault.find((e) => e.name === "AGENT_ENV_TOKEN")?.value === SECRET_TWO && decryptedVault.find((e) => e.name === "AGENT_ENV_TOKEN")?.env === true, "Env secret value + env flag stored encrypted in backup");
  ok(decryptedInbox[0]?.text === INBOX_SENTINEL && !JSON.stringify(decrypted2).includes(PASSPHRASE), "Decrypted backup contains inbox data and never the passphrase");

  // 7e. Overwrite existing path -> confirm dialog.
  await click(".vault-backup-include-secrets"); // off again for backup1 overwrite
  await setInput(".vault-backup-path", backup1);
  await setInput(".vault-backup-passphrase", PASSPHRASE);
  await setInput(".vault-backup-passphrase-confirm", PASSPHRASE);
  await click(".vault-backup-export-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-confirm-dialog[data-confirm-kind="overwrite"]'))`), 5000);
  const overwriteDialog = await app.evaluate(`(() => { const d = document.querySelector('.vault-confirm-dialog'); return { role: d?.getAttribute('role'), text: d?.innerText?.replace(/\\s+/g, ' ').trim() || '' }; })()`);
  ok(overwriteDialog.role === "alertdialog" && /Overwrite existing backup file/.test(overwriteDialog.text) && overwriteDialog.text.includes(backup1), "Existing target shows overwrite alertdialog naming the path");
  await click(".vault-confirm-cancel");
  await sleep(200);
  ok(!(await app.evaluate(`Boolean(document.querySelector('.vault-confirm-dialog'))`)), "Overwrite cancel closes dialog without overwriting");

  // 8. Preview wrong passphrase / tampered file failures.
  await setInput(".vault-backup-import-path", backup2);
  await setInput(".vault-backup-import-passphrase", "totally-wrong-passphrase");
  await click(".vault-backup-preview-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-backup-import .vault-backup-error'))`), 5000);
  const wrongErr = await app.evaluate(`document.querySelector('.vault-backup-import .vault-backup-error')?.textContent?.trim() || ''`);
  ok(/Wrong passphrase or corrupted backup file/.test(wrongErr) && !(await app.evaluate(`Boolean(document.querySelector('.vault-backup-preview'))`)), "Wrong passphrase shows safe error and no preview: " + wrongErr);
  const tamperedFile = path.join(backupsDir, "tampered.nookbackup");
  const tampered = readJson(backup2);
  const ct = Buffer.from(tampered.ciphertext, "base64");
  ct[0] ^= 0xff;
  tampered.ciphertext = ct.toString("base64");
  writeFileSync(tamperedFile, JSON.stringify(tampered), { mode: 0o600 });
  writeMode(tamperedFile, 0o600);
  await setInput(".vault-backup-import-path", tamperedFile);
  await setInput(".vault-backup-import-passphrase", PASSPHRASE);
  await click(".vault-backup-preview-btn");
  await waitFor(() => app.evaluate(`(document.querySelector('.vault-backup-import .vault-backup-error')?.textContent || '').includes('Wrong passphrase or corrupted')`), 5000);
  ok(true, "Tampered backup ciphertext fails closed with wrong-passphrase-or-corrupt error");

  // 8b. P2-11: a late preview response for an old path must not repopulate a stale preview.
  const staleTarget = path.join(backupsDir, "stale-target.nookbackup");
  await setInput(".vault-backup-import-path", backup1);
  await setInput(".vault-backup-import-passphrase", PASSPHRASE);
  const raceStarted = await app.evaluate(`(() => {
    const pathInput = document.querySelector('.vault-backup-import-path');
    const previewBtn = document.querySelector('.vault-backup-preview-btn');
    if (!pathInput || !previewBtn) return false;
    previewBtn.click();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(pathInput, ${JSON.stringify(staleTarget)});
    pathInput.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  ok(raceStarted, "stale preview race setup clicked preview then changed path");
  await sleep(700);
  const staleState = await app.evaluate(`(() => ({
    path: document.querySelector('.vault-backup-import-path')?.value || '',
    preview: Boolean(document.querySelector('.vault-backup-preview')),
    importDisabled: document.querySelector('.vault-backup-import-btn')?.disabled === true,
    previewBusy: document.querySelector('.vault-backup-preview-btn')?.disabled === true,
  }))()`);
  ok(
    staleState.path === staleTarget && !staleState.preview && staleState.importDisabled && !staleState.previewBusy,
    "late preview for previous path is ignored: preview stays null and Import disabled: " + JSON.stringify(staleState),
  );

  // 9. Preview correct + explicit vault overwrite import.
  // Mutate inbox on disk after export to prove restore.
  writeFileSync(inboxFile, JSON.stringify({ version: 1, items: [{ id: "mutated", kind: "note", text: "MUTATED_INBOX", source: "manual", tags: [], createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:00:00.000Z", done: false, archived: false }] }, null, 2) + "\n", { mode: 0o600 });
  writeMode(inboxFile, 0o600);
  await setInput(".vault-backup-import-path", backup2);
  await setInput(".vault-backup-import-passphrase", PASSPHRASE);
  await click(".vault-backup-preview-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-backup-preview'))`), 6000);
  const previewUi = await app.evaluate(`(() => {
    const card = document.querySelector('.vault-backup-preview');
    return {
      includesSecrets: card?.dataset.backupIncludesSecrets,
      text: card?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      badges: card?.querySelector('.vault-backup-secrets-badge')?.textContent?.trim() || '',
      rows: [...(card?.querySelectorAll('.vault-backup-preview-row') || [])].map((el) => ({ id: el.dataset.previewSection, text: el.innerText.replace(/\\s+/g, ' ').trim() })),
      vaultCheckbox: Boolean(document.querySelector('.vault-backup-import-vault')),
      importDisabled: document.querySelector('.vault-backup-import-btn')?.disabled === true,
      error: document.querySelector('.vault-backup-import .vault-backup-error')?.textContent?.trim() || '',
    };
  })()`);
  ok(previewUi.includesSecrets === "true" && /Contains vault secrets/.test(previewUi.badges) && previewUi.error === "", "Preview marks backup as containing vault secrets: " + previewUi.badges);
  ok(previewUi.rows.some((r) => r.id === "inbox") && previewUi.rows.some((r) => r.id === "vault"), "Preview lists inbox + vault sections: " + JSON.stringify(previewUi.rows.map((r) => r.id)));
  ok(/OpenAI|OPENAI_API_KEY|sk-ui-SENTINEL/.test(previewUi.text) === false && !previewUi.text.includes(INBOX_SENTINEL), "Preview text contains no secret values or inbox plaintext");
  ok(previewUi.vaultCheckbox && previewUi.importDisabled === false, "Explicit vault overwrite checkbox appears for secret backups; import enabled");
  const importVaultDefault = await app.evaluate(`document.querySelector('.vault-backup-import-vault')?.checked === true`);
  ok(importVaultDefault === false, "Vault overwrite checkbox is off by default (explicit opt-in)");
  await click(".vault-backup-import-vault");
  await click(".vault-backup-import-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-confirm-dialog[data-confirm-kind="import"]'))`), 4000);
  const importDialog = await app.evaluate(`(() => { const d = document.querySelector('.vault-confirm-dialog'); return { role: d?.getAttribute('role'), path: d?.getAttribute('data-confirm-path') || '', text: d?.innerText?.replace(/\\s+/g, ' ').trim() || '' }; })()`);
  ok(
    importDialog.role === "alertdialog" &&
      /Import encrypted backup/.test(importDialog.text) &&
      /cannot be undone/.test(importDialog.text) &&
      importDialog.text.includes(backup2) &&
      importDialog.path === backup2,
    "Import requires confirmation alertdialog naming the target path: " + importDialog.text,
  );
  await click(".vault-confirm-accept");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-backup-import .vault-backup-result'))`), 10000);
  await waitFor(() => app.evaluate(`(document.querySelector('.vault-backup-import .vault-backup-result')?.textContent || '').includes('Backup imported')`), 4000);
  const importResult = await app.evaluate(`(() => ({
    text: document.querySelector('.vault-backup-import .vault-backup-result')?.textContent?.trim() || '',
    pass: document.querySelector('.vault-backup-import-passphrase')?.value || '',
    error: document.querySelector('.vault-backup-import .vault-backup-error')?.textContent?.trim() || '',
    rowNames: [...document.querySelectorAll('.vault-secret-row')].map((el) => el.dataset.secretName),
    preview: Boolean(document.querySelector('.vault-backup-preview')),
  }))()`);
  ok(importResult.text.includes("Backup imported") && importResult.error === "" && importResult.pass === "" && importResult.preview === false, "Import success clears passphrase/preview and reports summary: " + importResult.text);
  ok(importResult.rowNames.includes("OPENAI_API_KEY") && importResult.rowNames.includes("AGENT_ENV_TOKEN"), "Vault rows remain after secret restore (broadcast hydration)");
  ok(readJson(inboxFile).items[0].text === INBOX_SENTINEL, "Inbox store restored from encrypted backup");
  ok(modeOf(inboxFile) === 0o600 && readFileSync(secretsFile, "utf8").includes("ciphertext") && !readFileSync(secretsFile, "utf8").includes(SECRET_ONE), "Restored stores remain 0600 and vault ciphertext-only");
  ok(!(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_ONE)}) || document.body.innerText.includes(${JSON.stringify(SECRET_TWO)})`)), "Restored secret values never appear in DOM");

  // Screenshot of backup card with preview + success summary.
  await app.evaluate(`document.querySelector('.vault-backup-card')?.scrollIntoView({ block: 'start' })`);
  await sleep(160);
  await shot("backup-1440.png");

  // 10. Delete flow (cancel then confirm).
  await app.evaluate(`document.querySelector('#settings-panel-secrets')?.scrollTo({ top: 0 })`);
  await sleep(120);
  await click(`.vault-secret-row[data-secret-name="AGENT_ENV_TOKEN"] .vault-secret-delete`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-confirm-dialog[data-confirm-kind="delete"]'))`), 3000);
  const deleteDialog = await app.evaluate(`(() => { const d = document.querySelector('.vault-confirm-dialog'); return { role: d?.getAttribute('role'), text: d?.innerText?.replace(/\\s+/g, ' ').trim() || '' }; })()`);
  ok(deleteDialog.role === "alertdialog" && /Delete secret\?/.test(deleteDialog.text) && /AGENT_ENV_TOKEN/.test(deleteDialog.text) && /cannot be undone/.test(deleteDialog.text), "Delete requires alertdialog naming the secret");
  await click(".vault-confirm-cancel");
  await sleep(200);
  ok((await paneState()).rows.length === 2, "Delete cancel keeps the secret");
  await click(`.vault-secret-row[data-secret-name="AGENT_ENV_TOKEN"] .vault-secret-delete`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-confirm-dialog[data-confirm-kind="delete"]'))`), 3000);
  await click(".vault-confirm-accept");
  await waitFor(() => app.evaluate(`!document.querySelector('.vault-secret-row[data-secret-name="AGENT_ENV_TOKEN"]')`), 5000);
  const afterDelete = await paneState();
  ok(afterDelete.rows.length === 1 && afterDelete.rows[0].name === "OPENAI_API_KEY" && afterDelete.envPills.length === 0, "Confirmed delete removes row and env entry");
  ok(!readFileSync(metadataFile, "utf8").includes("AGENT_ENV_TOKEN") && Object.keys(readJson(secretsFile).entries).length === 1, "Deleted secret removed from metadata/secrets files");
  const status3 = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.vault.status()))()`));
  ok(status3.count === 1 && status3.envEnabledCount === 0, "Status reflects deletion (1 secret, 0 env)");

  // 11. 1024x600 fit screenshot + layout bounds.
  await metrics(1024, 600);
  await app.evaluate(`document.querySelector('#settings-panel-secrets')?.scrollTo({ top: 0 })`);
  await sleep(220);
  const fit1024 = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-secrets');
    const card = document.querySelector('.vault-hero');
    const rect = card?.getBoundingClientRect();
    return {
      paneOverflow: pane ? pane.scrollWidth - pane.clientWidth : 999,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      visible: Boolean(rect && rect.width > 0 && rect.height > 0),
      within: rect ? rect.right <= window.innerWidth + 1 && rect.left >= -1 : false,
      height: window.innerHeight,
    };
  })()`);
  ok(fit1024.visible && fit1024.within && fit1024.paneOverflow <= 1 && fit1024.docOverflow <= 1 && fit1024.height === 600, "Vault pane fits 1024x600 without horizontal overflow: " + JSON.stringify(fit1024));
  await shot("secrets-vault-1024.png");
  await metrics(1440, 920);
  await sleep(120);

  // 12. No secret values in console/log output; no console errors.
  const consoleLeak = [...app.consoleEvents, ...logs].some((entry) => {
    const text = typeof entry === "string" ? entry : JSON.stringify(entry);
    return text.includes(SECRET_ONE) || text.includes(SECRET_TWO) || text.includes(SECRET_THREE) || text.includes(PASSPHRASE);
  });
  ok(!consoleLeak, "No secret value or passphrase appears in console/process logs");
  const badConsole1 = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole1.length === 0, "no console errors during secrets/vault available flow: " + JSON.stringify(badConsole1.slice(0, 3)));

  // 13. Fail-closed deterministic branch: safeStorage unavailable (--password-store=basic).
  const mainConsoleEvents = app.consoleEvents;
  await app.stop();
  app = null;
  failTemp = makeTempEnv("pi-nook-secrets-vault-ui-fail-");
  const failConfigRoot = path.join(failTemp.xdg, "pi-nook");
  seedStores(failConfigRoot);
  await prepareTemp(failTemp);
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
  const failStatus = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.vault.status()))()`));
  ok(failStatus.available === false && failStatus.count === 0, "safeStorage-unavailable Electron reports vault unavailable: " + JSON.stringify(failStatus));
  await openSettings();
  await clickCategory("secrets");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-hero'))`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-backup-card'))`), 5000);
  const failInitial = await paneState();
  ok(failInitial.available === "false" && failInitial.status === "unavailable" && failInitial.failClosed, "Fail-closed banner + unavailable pill render");
  ok(/Secrets vault is unavailable/i.test(failInitial.failClosedText) && /no plaintext fallback/i.test(failInitial.failClosedText), "Fail-closed banner explains no plaintext fallback: " + failInitial.failClosedText.slice(0, 140));
  ok(failInitial.addDisabled && failInitial.emptyAddDisabled && failInitial.includeSecretsDisabled, "Vault unavailable disables add and include-secrets backup");
  ok(failInitial.revealButtons === 0 && failInitial.copyButtons === 0 && failInitial.nativeSelects === 0, "Fail-closed pane has no reveal/copy buttons or native selects");
  ok(await app.evaluate(`typeof window.piDesktop.vault.copy === "undefined"`), "Fail-closed preload still exposes no vault copy method");
  const failIpc = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.vault.set({ name: "SHOULD_FAIL", value: "SENTINEL_FAIL_VALUE_123", category: "api_key", env: true })))()`));
  ok(failIpc.ok === false && failIpc.errorCode === "VAULT_UNAVAILABLE" && !JSON.stringify(failIpc).includes("SENTINEL_FAIL_VALUE_123"), "Direct vault:set IPC fails closed with VAULT_UNAVAILABLE and no value echo: " + JSON.stringify(failIpc));
  const failList = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.vault.list()))()`));
  ok(failList.secrets.length === 0 && failList.status.available === false, "vault:list returns empty unavailable state");
  await sleep(160);
  ok(!existsSync(path.join(failConfigRoot, "vault")), "Fail-closed branch never creates vault directory or plaintext fallback files");
  const failWarning = await app.evaluate(`document.querySelector('.vault-backup-include-copy')?.innerText?.replace(/\\s+/g, ' ').trim() || ''`);
  ok(/Vault unavailable — secret backup disabled/.test(failWarning), "Include-secrets checkbox explains vault unavailable: " + failWarning);
  // Non-secret encrypted backup still works with vault unavailable.
  const failBackup = path.join(failTemp.tmp, "fail-closed-backup.nookbackup");
  await app.evaluate(`document.querySelector('[data-settings-section="backup"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(120);
  await setInput(".vault-backup-path", failBackup);
  await setInput(".vault-backup-passphrase", PASSPHRASE);
  await setInput(".vault-backup-passphrase-confirm", PASSPHRASE);
  await click(".vault-backup-export-btn");
  ok(await waitDisk(() => existsSync(failBackup)), "Non-secret backup export succeeds while vault unavailable");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-backup-export .vault-backup-result'))`), 5000);
  const failPreview = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.backup.preview({ filePath: ${JSON.stringify(failBackup)}, passphrase: ${JSON.stringify(PASSPHRASE)} })))()`));
  ok(failPreview.ok === true && failPreview.preview.includeSecrets === false && !failPreview.preview.sections.some((s) => s.id === "vault"), "Fail-closed backup preview confirms no vault section");
  const failConsole = [...mainConsoleEvents, ...app.consoleEvents, ...failLogs].filter((e) => typeof e !== "string" && (e.type === "error" || e.type === "exception" || e.type === "log-error"));
  ok(failConsole.length === 0, "no console errors during fail-closed flow: " + JSON.stringify(failConsole.slice(0, 3)));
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

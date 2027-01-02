/**
 * access-vault-ui — Settings → Secrets & Vault → SSH & FTP Access Vault.
 *
 * Available flow (real OS safeStorage): hero + status, write-only add/edit
 * flows for SSH password, SFTP private key + passphrase and FTP (default
 * ports, protocol/auth HarnessSelects, zero native selects/reveal controls),
 * validation errors without writes, presence badges/metadata-only rows,
 * main-process copy + connection hint with no secret in DOM/IPC/logs,
 * metadata-only edit preserving ciphertext, key replacement clearing the
 * stored passphrase, filter/empty state, delete alertdialog (cancel/confirm),
 * encrypted backup export/preview + import with explicit overwrite + store
 * refresh via access-vault:changed, 0700/0600 storage, Forest Terminal
 * recolor, Arabic RTL with LTR hosts, 1440×920 + 1024×600 fit, screenshots.
 *
 * Fail-closed branch (fresh Electron with --password-store=basic): unavailable
 * banner, disabled add/backup-secret actions, direct save/copy IPC returning
 * VAULT_UNAVAILABLE without echoing values and no access-vault directory or
 * plaintext fallback.
 */
import { createDecipheriv, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
const { ok, finish } = createReporter("access-vault-ui");
const temp = makeTempEnv("pi-nook-access-vault-ui-");
const logs = [];
let mock;
let app;
let failTemp;

const configRoot = path.join(temp.xdg, "pi-nook");
const accessDir = path.join(configRoot, "access-vault");
const metadataFile = path.join(accessDir, "metadata.json");
const secretsFile = path.join(accessDir, "secrets.json");
const backupsDir = path.join(temp.tmp, "backups");

const SECRET_PW = "SENTINEL_UI_SSH_PASSWORD_a1b2c3";
const SECRET_KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nUI_SENTINEL_KEY_MATERIAL_9f8e\n-----END OPENSSH PRIVATE KEY-----";
const SECRET_KEY_2 = "-----BEGIN OPENSSH PRIVATE KEY-----\nUI_SENTINEL_KEY_ROTATED_44de\n-----END OPENSSH PRIVATE KEY-----";
const SECRET_PASS = "SENTINEL_UI_PASSPHRASE_c3d4e5";
const SECRET_FTP = "SENTINEL_UI_FTP_PASSWORD_e5f6g7";
const FAIL_SECRET = "SENTINEL_FAIL_PASSWORD_7788aa";
const BACKUP_PASS = "Access-UI-Backup-Pass-42!";
const SENTINELS = [SECRET_PW, SECRET_KEY, SECRET_KEY_2, SECRET_PASS, SECRET_FTP, FAIL_SECRET, BACKUP_PASS];

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const modeOf = (file) => statSync(file).mode & 0o777;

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

async function bootApp(env, extraArgs, logBuffer) {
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
    const root = pane?.querySelector('.access-vault-settings');
    const section = pane?.querySelector('[data-settings-section="access-vault"]');
    return {
      available: root?.dataset.accessVaultAvailable || '',
      status: section?.querySelector('[data-access-vault-status]')?.getAttribute('data-access-vault-status') || '',
      hero: Boolean(section?.querySelector('.access-vault-hero')),
      heroTitle: section?.querySelector('.access-vault-hero-title')?.textContent?.trim() || '',
      heroDesc: section?.querySelector('.access-vault-hero-desc')?.textContent?.trim() || '',
      failClosed: Boolean(section?.querySelector('[data-access-vault-fail-closed]')),
      failClosedText: section?.querySelector('[data-access-vault-fail-closed]')?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      planned: pane?.querySelectorAll('.settings-planned').length || 0,
      nativeSelects: pane?.querySelectorAll('select').length || 0,
      rows: [...(section?.querySelectorAll('.access-vault-row') || [])].map((el) => ({
        id: el.dataset.connectionId,
        protocol: el.dataset.protocol,
        auth: el.dataset.authMethod,
        hasPassword: el.dataset.hasPassword,
        hasKey: el.dataset.hasPrivateKey,
        hasPassphrase: el.dataset.hasPassphrase,
        text: el.innerText.replace(/\\s+/g, ' ').trim(),
        target: el.querySelector('.access-vault-target')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
        targetDir: el.querySelector('.access-vault-target')?.getAttribute('dir') || '',
        protocolBadge: el.querySelector('.access-vault-proto-badge')?.textContent?.trim() || '',
        authBadge: el.querySelector('.access-vault-auth-badge')?.textContent?.trim() || '',
        badges: [...el.querySelectorAll('.access-vault-secret-badge')].map((b) => b.dataset.secretKind),
        notes: el.querySelector('.access-vault-notes')?.textContent?.trim() || '',
        copyFields: [...el.querySelectorAll('.access-vault-copy-secret')].map((b) => b.dataset.copyField),
      })),
      addDisabled: section?.querySelector('.access-vault-add')?.disabled === true,
      emptyAddExists: Boolean(section?.querySelector('.access-vault-empty-add')),
      emptyAddDisabled: section?.querySelector('.access-vault-empty-add')?.disabled === true,
      stats: [...(section?.querySelectorAll('.access-vault-hero-facts .access-vault-stat') || [])].map((e) => e.textContent.trim()),
      revealButtons: [...(section?.querySelectorAll('button') || [])].filter((el) =>
        /reveal|show (?:value|secret)|показать/i.test((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '')),
      ).length,
      inlineError: section?.querySelector('.access-vault-inline-error')?.textContent?.trim() || '',
      form: Boolean(section?.querySelector('.access-vault-form')),
      backupIncludeCopy: pane?.querySelector('.vault-backup-include-copy')?.innerText?.replace(/\\s+/g, ' ').trim() || '',
      backupIncludeDisabled: pane?.querySelector('.vault-backup-include-secrets')?.disabled === true,
      backupCard: Boolean(pane?.querySelector('.vault-backup-card')),
    };
  })()`);
}

async function formState() {
  return app.evaluate(`(() => {
    const form = document.querySelector('.access-vault-form');
    if (!form) return null;
    const field = (sel) => form.querySelector(sel);
    return {
      mode: form.dataset.accessVaultMode || '',
      protocolValue: form.querySelector('.access-vault-protocol-select')?.getAttribute('data-value') || '',
      protocolRole: form.querySelector('.access-vault-protocol-select')?.getAttribute('role') || '',
      protocolDisabled: form.querySelector('.access-vault-protocol-select')?.disabled === true,
      authValue: form.querySelector('.access-vault-auth-select')?.getAttribute('data-value') || '',
      authDisabled: form.querySelector('.access-vault-auth-select')?.disabled === true,
      hostDir: field('.access-vault-host-input')?.getAttribute('dir') || '',
      port: field('.access-vault-port-input')?.value || '',
      label: field('.access-vault-label-input')?.value || '',
      host: field('.access-vault-host-input')?.value || '',
      username: field('.access-vault-username-input')?.value || '',
      notes: field('.access-vault-notes-input')?.value || '',
      password: field('.access-vault-password-input')?.value ?? null,
      passwordType: field('.access-vault-password-input')?.getAttribute('type') || '',
      passwordAutocomplete: field('.access-vault-password-input')?.getAttribute('autocomplete') || '',
      passwordPlaceholder: field('.access-vault-password-input')?.getAttribute('placeholder') || '',
      keyValue: field('.access-vault-privatekey-input')?.value ?? null,
      keyTag: field('.access-vault-privatekey-input')?.tagName || '',
      keyAutocomplete: field('.access-vault-privatekey-input')?.getAttribute('autocomplete') || '',
      keyDir: field('.access-vault-privatekey-input')?.getAttribute('dir') || '',
      passphraseValue: field('.access-vault-passphrase-input')?.value ?? null,
      passphraseType: field('.access-vault-passphrase-input')?.getAttribute('type') || '',
      passphraseAutocomplete: field('.access-vault-passphrase-input')?.getAttribute('autocomplete') || '',
      storedBadges: [...form.querySelectorAll('.access-vault-stored-badge')].map((el) => el.textContent.trim()),
      error: form.querySelector('.access-vault-form-error')?.textContent?.trim() || '',
      labelInvalid: field('.access-vault-label-input')?.getAttribute('aria-invalid') || '',
      hostInvalid: field('.access-vault-host-input')?.getAttribute('aria-invalid') || '',
      portInvalid: field('.access-vault-port-input')?.getAttribute('aria-invalid') || '',
      nativeSelects: form.querySelectorAll('select').length,
      agentNote: Boolean(form.querySelector('.access-vault-agent-note')),
      writeOnlyNote: form.querySelector('.access-vault-writeonly-note')?.textContent?.trim() || '',
    };
  })()`);
}

async function prepareTemp(instance) {
  mock = mock || (await startMockProvider(({ res, payload, helpers }) => helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 })));
  writeMockModelFiles(instance.agentDir, mock.url);
  chmodSync(path.join(instance.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: instance.agentDir,
    workspace: instance.workspace,
    sessionId: "96666666-6666-4666-8666-666666666666",
    prefix: "2027-01-01T00-00-00-000Z",
    turns: [{ text: "Access vault fixture prompt", replyText: "Access vault fixture reply" }],
  });
  writePrefs(instance.xdg, { sessionPath: fixture.file, workspace: instance.workspace });
}

const diskHasSentinel = (file) => {
  const raw = readFileSync(file, "utf8");
  return SENTINELS.some((value) => raw.includes(value));
};

try {
  mkdirSync(backupsDir, { recursive: true });
  await prepareTemp(temp);
  await bootApp(temp.env, [`--user-data-dir=${temp.profile}`], logs);

  const statusProbe = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.accessVault.status()))()`));
  ok(statusProbe.available === true, "real OS safeStorage available for available-flow run: " + JSON.stringify(statusProbe));

  await openSettings();
  const tabs = await app.evaluate(`[...document.querySelectorAll('.settings-tab')].map((el) => el.dataset.category)`);
  ok(tabs.length === 18 && tabs.includes("secrets"), "Settings exposes 18 categories including Secrets");
  await clickCategory("secrets");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-hero'))`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-backup-card'))`), 5000);

  // 1. Hero, status, write-only API surface, empty state, no native selects/reveal.
  const initial = await paneState();
  ok(initial.available === "true" && initial.status === "available" && initial.hero && !initial.failClosed, "Access vault hero/pill render available without fail-closed banner");
  ok(/SSH & FTP credentials stay in the main process/i.test(initial.heroTitle) && /safeStorage/.test(initial.heroDesc) && /write-only/i.test(initial.heroDesc) && /never shown again/.test(initial.heroDesc) && /no plaintext fallback/i.test(initial.heroDesc), "Hero pins main-process, safeStorage, write-only, never-shown-again and no plaintext fallback");
  ok(initial.sections.join(",") === "vault,env,backup,access-vault" && initial.planned === 0 && initial.backupCard, "Secrets pane renders real vault/env/backup/access-vault sections");
  ok(initial.nativeSelects === 0 && initial.revealButtons === 0 && initial.rows.length === 0, "Zero native selects, zero reveal buttons, empty list");
  ok(initial.emptyAddExists && !initial.emptyAddDisabled && !initial.addDisabled, "Empty state offers enabled Add connection");
  ok(/SSH\/FTP access profiles/.test(initial.backupIncludeCopy) && !initial.backupIncludeDisabled, "Backup include-secrets checkbox mentions SSH/FTP profiles and is enabled: " + initial.backupIncludeCopy);
  const apiProbe = await app.evaluate(`(async () => {
    const api = window.piDesktop.accessVault;
    const list = await api.list();
    const status = await api.status();
    return {
      keys: Object.keys(api).sort().join(','),
      hasGetter: Object.keys(api).some((k) => /get|reveal|value|resolve/i.test(k)),
      hasRevealProp: 'reveal' in api || 'getSecret' in api || 'get' in api,
      listOk: list.ok === true,
      listCount: Array.isArray(list.connections) ? list.connections.length : -1,
      statusAvailable: status.available === true,
      statusCount: status.count,
    };
  })()`);
  ok(apiProbe.keys === "copy,delete,list,onChanged,save,status" && !apiProbe.hasGetter && !apiProbe.hasRevealProp, "Preload accessVault API is write-only: " + apiProbe.keys);
  ok(apiProbe.listOk && apiProbe.listCount === 0 && apiProbe.statusAvailable && apiProbe.statusCount === 0, "access-vault list/status hydrate empty state");

  // 2. Add SSH password connection: validation errors first, then save write-only.
  await click(".access-vault-add");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-form'))`), 3000);
  const createAttrs = await formState();
  ok(createAttrs.mode === "create" && createAttrs.protocolValue === "ssh" && createAttrs.protocolRole === "combobox" && createAttrs.authValue === "password" && createAttrs.port === "22" && createAttrs.hostDir === "ltr", "Create form defaults ssh/22/password with HarnessSelect comboboxes and LTR host");
  ok(createAttrs.passwordType === "password" && createAttrs.passwordAutocomplete === "new-password" && createAttrs.keyValue === null && createAttrs.nativeSelects === 0, "Create form uses password input new-password and zero native selects");
  ok(/Write-only vault/.test(createAttrs.writeOnlyNote) && /never returned to the UI/.test(createAttrs.writeOnlyNote), "Form carries the write-only vault note");
  await click(".access-vault-form-save");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-form-error'))`), 3000);
  const emptyErr = await formState();
  ok(/Label is required/.test(emptyErr.error) && emptyErr.labelInvalid === "true" && !existsSync(accessDir), "Empty label rejected inline without creating access-vault directory");

  await setInput(".access-vault-label-input", "Prod web");
  await setInput(".access-vault-host-input", "bad host");
  await setInput(".access-vault-username-input", "deploy");
  await setInput(".access-vault-password-input", SECRET_PW);
  await click(".access-vault-form-save");
  await waitFor(() => app.evaluate(`(document.querySelector('.access-vault-form-error')?.textContent || '').includes('Host must not contain')`), 3000);
  const hostErr = await formState();
  ok(hostErr.hostInvalid === "true" && !existsSync(accessDir), "Invalid host rejected inline without writing");
  await setInput(".access-vault-host-input", "prod.example.com");
  await setInput(".access-vault-port-input", "70000");
  await click(".access-vault-form-save");
  await waitFor(() => app.evaluate(`(document.querySelector('.access-vault-form-error')?.textContent || '').includes('Port must be')`), 3000);
  ok((await formState()).portInvalid === "true", "Invalid port rejected inline");
  await setInput(".access-vault-port-input", "2222");
  await setInput(".access-vault-notes-input", "Production web");
  await click(".access-vault-form-save");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-row[data-protocol="ssh"]'))`), 6000);
  await waitFor(() => app.evaluate(`!document.querySelector('.access-vault-form')`), 3000);
  const afterSsh = await paneState();
  const sshRow = afterSsh.rows[0];
  ok(afterSsh.rows.length === 1 && sshRow.protocol === "ssh" && sshRow.auth === "password" && sshRow.hasPassword === "true" && sshRow.hasKey === "false" && sshRow.hasPassphrase === "false", "SSH row shows metadata + stored password flag only");
  ok(sshRow.targetDir === "ltr" && sshRow.target.includes("deploy") && sshRow.target.includes("@") && sshRow.target.includes("prod.example.com") && sshRow.target.includes("2222"), "Row target renders LTR user@host:port: " + sshRow.target);
  ok(sshRow.protocolBadge === "SSH" && sshRow.authBadge === "Password auth" && sshRow.badges.join(",") === "password" && sshRow.copyFields.join(",") === "password" && sshRow.notes === "Production web" && /Updated /.test(sshRow.text), "Row badges/copy/notes/timestamp render");
  ok(/3 connections/.test(afterSsh.stats.join(" ")) === false && /1 connection\b/.test(afterSsh.stats.join(" ")) && /SSH\/SFTP: 1/.test(afterSsh.stats.join(" ")) && /FTP\/FTPS: 0/.test(afterSsh.stats.join(" ")), "Hero stats reflect 1 SSH connection: " + JSON.stringify(afterSsh.stats));
  ok(!(await app.evaluate(`Boolean(document.querySelector('.access-vault-password-input'))`)), "Editor closes and clears password input after save");
  ok(!(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_PW)})`)), "Password never appears in DOM after save");
  ok(await waitDisk(() => existsSync(metadataFile) && existsSync(secretsFile)), "Access vault files written");
  ok(modeOf(accessDir) === 0o700 && modeOf(metadataFile) === 0o600 && modeOf(secretsFile) === 0o600, "Access vault dir 0700, metadata/secrets 0600");
  ok(!diskHasSentinel(metadataFile) && !diskHasSentinel(secretsFile), "Access vault files contain no plaintext sentinel");
  const meta1 = readJson(metadataFile);
  const secrets1 = readJson(secretsFile);
  ok(meta1.version === 1 && meta1.connections.length === 1 && meta1.connections[0].port === 2222 && meta1.connections[0].hasPassword === true && !JSON.stringify(meta1).includes("ciphertext"), "metadata.json stores non-secret metadata + flags only");
  ok(secrets1.version === 1 && Object.keys(secrets1.entries).length === 1 && typeof secrets1.entries[sshRow.id].password.ciphertext === "string" && readdirSync(accessDir).every((name) => !name.includes(".tmp")), "secrets.json stores ciphertext-only entry, no temp leftovers");
  const listIpc = await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.accessVault.list()))()`);
  ok(!SENTINELS.some((value) => listIpc.includes(value)) && JSON.parse(listIpc).connections.length === 1, "access-vault:list IPC returns metadata only");
  const status1 = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.accessVault.status()))()`));
  ok(status1.available === true && status1.count === 1 && !SENTINELS.some((value) => JSON.stringify(status1).includes(value)), "Status reports count 1 with no secret values");

  // 3. Copy password + connection hint in main; only {ok:true} returns, DOM stays clean.
  await click(`.access-vault-row[data-connection-id="${sshRow.id}"] .access-vault-copy-password`);
  await waitFor(() => app.evaluate(`document.body.innerText.includes('Secret copied to clipboard')`), 4000);
  ok(!(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_PW)})`)), "Copy password toast appears without secret in DOM");
  const directCopy = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.accessVault.copy(${JSON.stringify(sshRow.id)}, "password")))()`));
  ok(directCopy.ok === true && Object.keys(directCopy).join(",") === "ok" && !JSON.stringify(directCopy).includes(SECRET_PW), "access-vault:copy returns only {ok:true}");
  await click(`.access-vault-row[data-connection-id="${sshRow.id}"] .access-vault-copy-hint`);
  await waitFor(() => app.evaluate(`document.body.innerText.includes('Connection hint copied to clipboard')`), 4000);
  ok(!(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_PW)})`)), "Copy connection hint uses non-secret user@host:port only");

  // 4. Metadata-only edit: stored badge, blank keeps ciphertext, row updates.
  const cipherBeforeEdit = readJson(secretsFile).entries[sshRow.id].password.ciphertext;
  await click(`.access-vault-row[data-connection-id="${sshRow.id}"] .access-vault-edit`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-form'))`), 3000);
  const editAttrs = await formState();
  ok(editAttrs.mode === "edit" && editAttrs.label === "Prod web" && editAttrs.host === "prod.example.com" && editAttrs.port === "2222" && editAttrs.username === "deploy" && editAttrs.notes === "Production web", "Edit form prefills metadata");
  ok(editAttrs.password === "" && /leave blank to keep existing/.test(editAttrs.passwordPlaceholder) && editAttrs.storedBadges.includes("Stored") && editAttrs.passwordType === "password", "Edit form leaves password blank with Stored badge + replace placeholder");
  await setInput(".access-vault-host-input", "prod2.example.com");
  await setInput(".access-vault-port-input", "2200");
  await setInput(".access-vault-notes-input", "Updated notes");
  await click(".access-vault-form-save");
  await waitFor(() => app.evaluate(`!document.querySelector('.access-vault-form')`), 5000);
  await waitFor(() => app.evaluate(`document.body.innerText.includes('Updated notes')`), 4000);
  const afterEdit = await paneState();
  const sshEdited = afterEdit.rows.find((row) => row.id === sshRow.id);
  ok(sshEdited && sshEdited.target.includes("prod2.example.com") && sshEdited.target.includes("2200") && sshEdited.badges.join(",") === "password" && sshEdited.copyFields.join(",") === "password", "Metadata-only edit updates row, keeps password badge/copy");
  const cipherAfterEdit = readJson(secretsFile).entries[sshRow.id].password.ciphertext;
  ok(cipherAfterEdit === cipherBeforeEdit && readJson(metadataFile).connections[0].host === "prod2.example.com" && readJson(metadataFile).connections[0].port === 2200, "Metadata-only edit preserves password ciphertext");

  // 5. Add SFTP privateKey + passphrase; stored badges; replace key clears passphrase.
  await click(".access-vault-add");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-form'))`), 3000);
  await pickHarnessOption(".access-vault-protocol-select", "sftp");
  ok((await formState()).port === "22" && (await formState()).authValue === "password", "SFTP keeps default 22 and exposes password auth first");
  await pickHarnessOption(".access-vault-auth-select", "privateKey");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-privatekey-input'))`), 3000);
  const keyForm = await formState();
  ok(keyForm.keyTag === "TEXTAREA" && keyForm.keyAutocomplete === "new-password" && keyForm.keyDir === "ltr" && keyForm.passphraseType === "password" && keyForm.passphraseAutocomplete === "new-password" && keyForm.password === null, "Private-key form shows LTR textarea + password passphrase, hides password field");
  await setInput(".access-vault-label-input", "Backup SFTP");
  await setInput(".access-vault-host-input", "sftp.example.com");
  await setInput(".access-vault-port-input", "2222");
  await setInput(".access-vault-username-input", "files");
  await setInput(".access-vault-privatekey-input", SECRET_KEY);
  await setInput(".access-vault-passphrase-input", SECRET_PASS);
  await setInput(".access-vault-notes-input", "Nightly backups");
  await click(".access-vault-form-save");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-row[data-protocol="sftp"]'))`), 6000);
  await waitFor(() => app.evaluate(`!document.querySelector('.access-vault-form')`), 3000);
  const afterSftp = await paneState();
  const sftpRow = afterSftp.rows.find((row) => row.protocol === "sftp");
  ok(sftpRow.auth === "privateKey" && sftpRow.hasKey === "true" && sftpRow.hasPassphrase === "true" && sftpRow.hasPassword === "false" && sftpRow.protocolBadge === "SFTP" && sftpRow.authBadge === "Private key auth", "SFTP row shows private-key auth + stored key/passphrase flags");
  ok(sftpRow.badges.join(",") === "privateKey,passphrase" && sftpRow.copyFields.join(",") === "privateKey,passphrase" && sftpRow.target.includes("files") && sftpRow.target.includes("sftp.example.com") && sftpRow.target.includes("2222"), "SFTP row badges/copy buttons/target render");
  ok(!(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_KEY)}) || document.body.innerText.includes(${JSON.stringify(SECRET_PASS)})`)), "Private key + passphrase never appear in DOM after save");
  const sftpDisk = readJson(secretsFile).entries[sftpRow.id];
  ok(Object.keys(sftpDisk).sort().join(",") === "passphrase,privateKey" && !diskHasSentinel(metadataFile) && !diskHasSentinel(secretsFile), "SFTP secrets stored as ciphertext-only key+passphrase entries");
  await click(`.access-vault-row[data-connection-id="${sftpRow.id}"] .access-vault-copy-privatekey`);
  await waitFor(() => app.evaluate(`document.body.innerText.includes('Secret copied to clipboard')`), 4000);
  ok(!(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_KEY)})`)), "Copy private key toast appears with key absent from DOM");
  await click(`.access-vault-row[data-connection-id="${sftpRow.id}"] .access-vault-edit`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-form'))`), 3000);
  const sftpEdit = await formState();
  ok(sftpEdit.keyValue === "" && sftpEdit.passphraseValue === "" && sftpEdit.storedBadges.length === 2 && sftpEdit.keyTag === "TEXTAREA", "SFTP edit shows Stored badges for key and passphrase, both inputs blank");
  await setInput(".access-vault-privatekey-input", SECRET_KEY_2);
  await click(".access-vault-form-save");
  await waitFor(() => app.evaluate(`!document.querySelector('.access-vault-form')`), 5000);
  const afterKeyReplace = await paneState();
  const sftpReplaced = afterKeyReplace.rows.find((row) => row.id === sftpRow.id);
  ok(sftpReplaced.badges.join(",") === "privateKey" && sftpReplaced.copyFields.join(",") === "privateKey" && sftpReplaced.hasPassphrase === "false", "Replacing private key with blank passphrase clears stored passphrase in UI");
  const sftpDisk2 = readJson(secretsFile).entries[sftpRow.id];
  ok(Object.keys(sftpDisk2).sort().join(",") === "privateKey" && !diskHasSentinel(secretsFile), "Replaced key ciphertext retained, passphrase entry removed, no plaintext");

  // 6. Add FTP: protocol switch auto-changes default port to 21, auth limited to password (disabled select), saves.
  await click(".access-vault-add");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-form'))`), 3000);
  await pickHarnessOption(".access-vault-protocol-select", "ftp");
  const ftpForm = await formState();
  ok(ftpForm.protocolValue === "ftp" && ftpForm.port === "21" && ftpForm.authValue === "password" && ftpForm.authDisabled === true, "FTP protocol switch sets port 21 and locks auth to password");
  await setInput(".access-vault-label-input", "Legacy FTP");
  await setInput(".access-vault-host-input", "ftp.example.com");
  await setInput(".access-vault-username-input", "ftpuser");
  await setInput(".access-vault-password-input", SECRET_FTP);
  await setInput(".access-vault-notes-input", "Legacy NAS");
  await click(".access-vault-form-save");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-row[data-protocol="ftp"]'))`), 6000);
  await waitFor(() => app.evaluate(`!document.querySelector('.access-vault-form')`), 3000);
  const afterFtp = await paneState();
  const ftpRow = afterFtp.rows.find((row) => row.protocol === "ftp");
  ok(ftpRow && ftpRow.target.includes("ftpuser") && ftpRow.target.includes("ftp.example.com") && ftpRow.target.includes("21") && ftpRow.badges.join(",") === "password" && ftpRow.protocolBadge === "FTP", "FTP row shows port 21, password badge and target");
  ok(afterFtp.rows.length === 3 && /3 connections/.test(afterFtp.stats.join(" ")) && /SSH\/SFTP: 2/.test(afterFtp.stats.join(" ")) && /FTP\/FTPS: 1/.test(afterFtp.stats.join(" ")), "Hero stats reflect 3 connections / 2 SSH-SFTP / 1 FTP-FTPS: " + JSON.stringify(afterFtp.stats));
  ok(!(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_FTP)})`)), "FTP password never appears in DOM");

  // 7. Filter + empty/filter states + clear.
  await setInput(".access-vault-search-input", "sftp");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.access-vault-row').length === 1`), 3000);
  ok((await paneState()).rows[0].protocol === "sftp", "Filter narrows rows to SFTP");
  await setInput(".access-vault-search-input", "no-such-host");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-filter-empty'))`), 3000);
  ok(Boolean(await app.evaluate(`Boolean(document.querySelector('.access-vault-empty-clear'))`)), "Filter empty state renders Clear filter action");
  await click(".access-vault-empty-clear");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.access-vault-row').length === 3`), 3000);
  ok((await app.evaluate(`document.querySelector('.access-vault-search-input')?.value || ''`)) === "", "Clear filter restores full list");

  // 8. Screenshots: list + editor (write-only fields).
  await app.evaluate(`document.querySelector('[data-settings-section="access-vault"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(160);
  await shot("access-vault-1440.png");
  await click(`.access-vault-row[data-connection-id="${sshRow.id}"] .access-vault-edit`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-form'))`), 3000);
  await app.evaluate(`document.querySelector('.access-vault-form')?.scrollIntoView({ block: 'center' })`);
  await sleep(160);
  await shot("access-vault-editor-1440.png");
  await click(".access-vault-form-cancel");
  await waitFor(() => app.evaluate(`!document.querySelector('.access-vault-form')`), 3000);

  // 9. Backup wiring: encrypted export with includeSecrets carries encrypted access profiles, preview counts only, import requires overwrite + refreshes store.
  const backupFile = path.join(backupsDir, "access-ui-backup.nookbackup");
  const exportRes = JSON.parse(
    await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.backup.export({
      targetPath: ${JSON.stringify(backupFile)},
      passphrase: ${JSON.stringify(BACKUP_PASS)},
      sections: ["access-vault"],
      includeSecrets: true
    })))()`),
  );
  ok(exportRes.ok === true && exportRes.includeSecrets === true && exportRes.sections.includes("access-vault") && exportRes.counts["access-vault"] === 3, "Backup export includes access-vault with includeSecrets:true: " + JSON.stringify(exportRes.sections));
  ok(await waitDisk(() => existsSync(backupFile)), "Encrypted backup file written");
  ok(modeOf(backupFile) === 0o600 && !diskHasSentinel(backupFile), "Backup file 0600 with no plaintext access secrets or passphrase");
  const previewRes = JSON.parse(
    await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.backup.preview({ filePath: ${JSON.stringify(backupFile)}, passphrase: ${JSON.stringify(BACKUP_PASS)} })))()`),
  );
  ok(previewRes.ok === true && previewRes.preview.includeSecrets === true && previewRes.preview.sections.some((s) => s.id === "access-vault" && s.count === 3) && !SENTINELS.some((value) => JSON.stringify(previewRes).includes(value)), "Backup preview reports access-vault count 3 with no secret values");
  const decrypted = decryptBackup(backupFile, BACKUP_PASS);
  const decryptedAccess = decrypted.sections?.["access-vault"]?.entries || [];
  ok(decrypted.format === "pi-nook-backup-payload" && decryptedAccess.length === 3 && decryptedAccess.some((e) => e.password === SECRET_PW) && decryptedAccess.some((e) => e.privateKey === SECRET_KEY_2), "Test decrypt confirms access secrets are inside the encrypted backup payload");

  // 10. Delete alertdialog: cancel keeps row; confirm removes metadata + secrets.
  await click(`.access-vault-row[data-connection-id="${ftpRow.id}"] .access-vault-delete`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-confirm-dialog[data-confirm-kind="delete"]'))`), 3000);
  const deleteDialog = await app.evaluate(`(() => {
    const d = document.querySelector('.access-vault-confirm-dialog');
    return { role: d?.getAttribute('role'), modal: d?.getAttribute('aria-modal'), text: d?.innerText?.replace(/\\s+/g, ' ').trim() || '' };
  })()`);
  ok(deleteDialog.role === "alertdialog" && deleteDialog.modal === "true" && /Delete connection\?/.test(deleteDialog.text) && /Legacy FTP/.test(deleteDialog.text) && /ftpuser@ftp\.example\.com:21/.test(deleteDialog.text) && /cannot be undone/.test(deleteDialog.text), "Delete confirm alertdialog names connection and target: " + deleteDialog.text);
  await click(".access-vault-confirm-cancel");
  await sleep(200);
  ok((await paneState()).rows.length === 3, "Delete cancel keeps connection");
  await click(`.access-vault-row[data-connection-id="${ftpRow.id}"] .access-vault-delete`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-confirm-dialog'))`), 3000);
  await click(".access-vault-confirm-accept");
  await waitFor(() => app.evaluate(`!document.querySelector('.access-vault-row[data-connection-id="${ftpRow.id}"]')`), 5000);
  const afterDelete = await paneState();
  ok(afterDelete.rows.length === 2 && !readJson(metadataFile).connections.some((c) => c.id === ftpRow.id) && !(ftpRow.id in readJson(secretsFile).entries), "Confirmed delete removes connection and secrets from disk");
  const statusAfterDelete = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.accessVault.status()))()`));
  ok(statusAfterDelete.count === 2, "Status reflects deletion (2 connections)");

  // Restore deleted profile from encrypted backup: explicit overwrite required; broadcast refreshes UI.
  const importNoOverwrite = JSON.parse(
    await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.backup.import({
      filePath: ${JSON.stringify(backupFile)},
      passphrase: ${JSON.stringify(BACKUP_PASS)},
      sections: ["access-vault"]
    })))()`),
  );
  ok(importNoOverwrite.ok === false && importNoOverwrite.errorCode === "EACCESS_OVERWRITE_REQUIRED" && (await paneState()).rows.length === 2, "Import without overwrite confirmation rejected and leaves UI unchanged");
  const importRes = JSON.parse(
    await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.backup.import({
      filePath: ${JSON.stringify(backupFile)},
      passphrase: ${JSON.stringify(BACKUP_PASS)},
      sections: ["access-vault"],
      overwriteSecrets: true
    })))()`),
  );
  ok(importRes.ok === true && importRes.accessVaultImported === true && importRes.counts["access-vault"] === 3, "Import with explicit overwrite restores access profiles: " + JSON.stringify(importRes));
  await waitFor(() => app.evaluate(`document.querySelectorAll('.access-vault-row').length === 3`), 6000);
  const restored = await paneState();
  const restoredFtp = restored.rows.find((row) => row.protocol === "ftp");
  ok(restoredFtp && restoredFtp.hasPassword === "true" && restoredFtp.badges.join(",") === "password", "Restored FTP row appears via access-vault:changed broadcast with stored badge");
  ok(!diskHasSentinel(metadataFile) && !diskHasSentinel(secretsFile), "Restored access vault files remain plaintext-free");
  await click(`.access-vault-row[data-connection-id="${restoredFtp.id}"] .access-vault-copy-password`);
  await waitFor(() => app.evaluate(`document.body.innerText.includes('Secret copied to clipboard')`), 4000);
  ok(!(await app.evaluate(`document.body.innerText.includes(${JSON.stringify(SECRET_FTP)})`)), "Restored secret copies in main without appearing in DOM");
  // Leave deleted FTP removed for final state.
  await click(`.access-vault-row[data-connection-id="${restoredFtp.id}"] .access-vault-delete`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-confirm-dialog'))`), 3000);
  await click(".access-vault-confirm-accept");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.access-vault-row').length === 2`), 5000);

  // 11. Theme: Forest Terminal recolors access vault surfaces; restore Nocturne.
  await app.evaluate(`document.querySelector('[data-settings-section="access-vault"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(120);
  const nocturneStyle = await app.evaluate(`(() => {
    const hero = document.querySelector('.access-vault-hero');
    const row = document.querySelector('.access-vault-row');
    return {
      themeId: document.querySelector('.app')?.dataset.themeId || '',
      heroBg: hero ? getComputedStyle(hero).backgroundColor : '',
      heroColor: hero ? getComputedStyle(hero).color : '',
      rowBg: row ? getComputedStyle(row).backgroundColor : '',
      rowBorder: row ? getComputedStyle(row).borderTopColor : '',
    };
  })()`);
  await app.evaluate(`window.piDesktop.themes.setActive('forest-terminal')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'forest-terminal'`), 5000);
  await sleep(180);
  const forestStyle = await app.evaluate(`(() => {
    const hero = document.querySelector('.access-vault-hero');
    const row = document.querySelector('.access-vault-row');
    const section = document.querySelector('.access-vault-section');
    return {
      themeId: document.querySelector('.app')?.dataset.themeId || '',
      heroBg: hero ? getComputedStyle(hero).backgroundColor : '',
      heroColor: hero ? getComputedStyle(hero).color : '',
      rowBg: row ? getComputedStyle(row).backgroundColor : '',
      rowBorder: row ? getComputedStyle(row).borderTopColor : '',
      sectionColor: section ? getComputedStyle(section).color : '',
    };
  })()`);
  ok(nocturneStyle.themeId === "nocturne" && forestStyle.themeId === "forest-terminal" && forestStyle.rowBg !== nocturneStyle.rowBg && forestStyle.rowBorder !== nocturneStyle.rowBorder && forestStyle.heroColor !== nocturneStyle.heroColor, "Forest Terminal recolors access vault hero/rows (theme variables): " + JSON.stringify({ nocturneStyle, forestStyle }));
  await shot("access-vault-forest-terminal-1440.png");
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await sleep(120);

  // 12. Arabic RTL: section mirrors, hosts/targets stay LTR, form host input LTR, no overflow.
  await clickCategory("language");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-language-select="true"]'))`), 4000);
  await pickHarnessOption('[data-language-select="true"]', "ar");
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl'`), 5000);
  await clickCategory("secrets");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-hero'))`), 4000);
  const rtlState = await app.evaluate(`(() => {
    const section = document.querySelector('.access-vault-section');
    const target = document.querySelector('.access-vault-target');
    const pane = document.querySelector('#settings-panel-secrets');
    return {
      lang: document.documentElement.lang,
      dir: document.documentElement.dir,
      sectionDir: section ? getComputedStyle(section).direction : '',
      targetDir: target ? getComputedStyle(target).direction : '',
      targetAttr: target?.getAttribute('dir') || '',
      rowDir: document.querySelector('.access-vault-row') ? getComputedStyle(document.querySelector('.access-vault-row')).direction : '',
      paneOverflow: pane ? pane.scrollWidth - pane.clientWidth : 999,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      hasArabic: /[\\u0600-\\u06FF]/.test(section?.textContent || ''),
    };
  })()`);
  ok(rtlState.lang === "ar" && rtlState.dir === "rtl" && rtlState.sectionDir === "rtl" && rtlState.rowDir === "rtl" && rtlState.hasArabic, "Arabic switches access vault section to RTL with localized copy");
  ok(rtlState.targetDir === "ltr" && rtlState.targetAttr === "ltr", "Connection target stays LTR under RTL");
  ok(rtlState.paneOverflow <= 1 && rtlState.docOverflow <= 1, "Arabic access vault has no horizontal overflow at 1440: " + JSON.stringify(rtlState));
  await shot("access-vault-rtl-1440.png");
  await click(".access-vault-add");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-form'))`), 3000);
  const rtlForm = await app.evaluate(`(() => {
    const form = document.querySelector('.access-vault-form');
    return {
      formDir: form ? getComputedStyle(form).direction : '',
      labelDir: form?.querySelector('.access-vault-label-input') ? getComputedStyle(form.querySelector('.access-vault-label-input')).direction : '',
      hostDir: form?.querySelector('.access-vault-host-input') ? getComputedStyle(form.querySelector('.access-vault-host-input')).direction : '',
      portDir: form?.querySelector('.access-vault-port-input') ? getComputedStyle(form.querySelector('.access-vault-port-input')).direction : '',
    };
  })()`);
  ok(rtlForm.formDir === "rtl" && rtlForm.labelDir === "rtl" && rtlForm.hostDir === "ltr" && rtlForm.portDir === "ltr", "RTL form uses logical layout with LTR host/port inputs: " + JSON.stringify(rtlForm));
  await click(".access-vault-form-cancel");
  await clickCategory("language");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-language-select="true"]'))`), 4000);
  await pickHarnessOption('[data-language-select="true"]', "en");
  await waitFor(() => app.evaluate(`document.documentElement.lang === 'en' && document.documentElement.dir === 'ltr'`), 5000);
  await clickCategory("secrets");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-hero'))`), 4000);

  // 13. 1024x600 fit + screenshot.
  await metrics(1024, 600);
  await app.evaluate(`document.querySelector('[data-settings-section="access-vault"]')?.scrollIntoView({ block: 'start' })`);
  await sleep(220);
  const fit1024 = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-secrets');
    const hero = document.querySelector('.access-vault-hero');
    const row = document.querySelector('.access-vault-row');
    const rect = hero?.getBoundingClientRect();
    return {
      paneOverflow: pane ? pane.scrollWidth - pane.clientWidth : 999,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      visible: Boolean(rect && rect.width > 0 && rect.height > 0),
      within: rect ? rect.right <= window.innerWidth + 1 && rect.left >= -1 : false,
      rowWithin: row ? row.getBoundingClientRect().right <= window.innerWidth + 1 : false,
      height: window.innerHeight,
    };
  })()`);
  ok(fit1024.visible && fit1024.within && fit1024.rowWithin && fit1024.paneOverflow <= 1 && fit1024.docOverflow <= 1 && fit1024.height === 600, "Access vault pane fits 1024x600 without horizontal overflow: " + JSON.stringify(fit1024));
  await shot("access-vault-1024.png");
  await metrics(1440, 920);
  await sleep(120);

  // 14. No secret values in console/process logs; no console errors.
  const consoleLeak = [...app.consoleEvents, ...logs].some((entry) => {
    const text = typeof entry === "string" ? entry : JSON.stringify(entry);
    return SENTINELS.some((value) => text.includes(value));
  });
  ok(!consoleLeak, "No secret value or passphrase appears in console/process logs");
  const badConsole1 = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole1.length === 0, "no console errors during available flow: " + JSON.stringify(badConsole1.slice(0, 3)));

  // 15. Fail-closed deterministic branch: safeStorage unavailable (--password-store=basic).
  const mainConsoleEvents = app.consoleEvents;
  await app.stop();
  app = null;
  failTemp = makeTempEnv("pi-nook-access-vault-ui-fail-");
  const failConfigRoot = path.join(failTemp.xdg, "pi-nook");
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
  const failStatus = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.accessVault.status()))()`));
  ok(failStatus.available === false && failStatus.count === 0, "safeStorage-unavailable Electron reports access vault unavailable: " + JSON.stringify(failStatus));
  await openSettings();
  await clickCategory("secrets");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.access-vault-hero'))`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.vault-backup-card'))`), 5000);
  const failInitial = await paneState();
  ok(failInitial.available === "false" && failInitial.status === "unavailable" && failInitial.failClosed, "Fail-closed banner + unavailable pill render");
  ok(/Access vault is unavailable/i.test(failInitial.failClosedText) && /no plaintext fallback/i.test(failInitial.failClosedText), "Fail-closed banner explains no plaintext fallback: " + failInitial.failClosedText.slice(0, 140));
  ok(failInitial.addDisabled && failInitial.emptyAddDisabled && failInitial.backupIncludeDisabled, "Unavailable vault disables Add connection and secret backup");
  ok(failInitial.revealButtons === 0 && failInitial.nativeSelects === 0, "Fail-closed pane has no reveal buttons or native selects");
  ok(/Vault unavailable — secret backup disabled/.test(failInitial.backupIncludeCopy), "Backup include-secrets explains vault unavailable: " + failInitial.backupIncludeCopy);
  const failSave = JSON.parse(
    await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.accessVault.save({
      protocol: "ssh",
      label: "Should fail",
      host: "fail.example.com",
      username: "deploy",
      authMethod: "password",
      password: ${JSON.stringify(FAIL_SECRET)}
    })))()`),
  );
  ok(failSave.ok === false && failSave.errorCode === "VAULT_UNAVAILABLE" && !JSON.stringify(failSave).includes(FAIL_SECRET), "Direct access-vault:save fails closed with VAULT_UNAVAILABLE and no value echo: " + JSON.stringify(failSave));
  const failList = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.accessVault.list()))()`));
  ok(failList.ok === true && failList.connections.length === 0 && failList.status.available === false, "access-vault:list returns empty unavailable state");
  const failCopy = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await window.piDesktop.accessVault.copy("conn-0000000000000000", "password")))()`));
  ok(failCopy.ok === false && failCopy.errorCode === "VAULT_UNAVAILABLE" && !JSON.stringify(failCopy).includes(FAIL_SECRET), "Direct access-vault:copy fails closed with VAULT_UNAVAILABLE");
  ok(!existsSync(path.join(failConfigRoot, "access-vault")), "Fail-closed branch never creates access-vault directory or plaintext fallback files");
  await shot("access-vault-fail-closed-1440.png");
  const failConsoleLeak = [...failLogs, ...app.consoleEvents].some((entry) => {
    const text = typeof entry === "string" ? entry : JSON.stringify(entry);
    return SENTINELS.some((value) => text.includes(value));
  });
  ok(!failConsoleLeak, "Fail-closed flow logs no secrets");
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

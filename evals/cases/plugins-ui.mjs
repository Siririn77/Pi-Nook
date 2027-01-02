/**
 * plugins-ui — Plugins section in Settings → Extensions (templates, create,
 * edit via plugins:get, enable/disable code confirmation, import/export,
 * delete, restart notice) and the new-chat launchpad (Skills / Plugins /
 * MCP servers / LSP) with live counts, deep links, responsive layout and
 * non-Nocturne theme coverage.
 */
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish } = createReporter("plugins-ui");
const temp = makeTempEnv("pi-nook-plugins-ui-");
const logs = [];
let mock;
let app;

const CATEGORIES = [
  ["general", "General"],
  ["appearance", "Appearance & Themes"],
  ["focus", "Focus & Coach"],
  ["language", "Language & Region"],
  ["chat", "Chat & Composer"],
  ["agent", "Agent & Delegation"],
  ["routines", "Routines & Automations"],
  ["models", "Models & Providers"],
  ["permissions", "Permissions & Sandbox"],
  ["secrets", "Secrets & Vault"],
  ["memory", "Memory & Context"],
  ["extensions", "Extensions (Skills/Plugins/MCP/LSP)"],
  ["integrations", "Integrations"],
  ["editor", "Editor & IDE"],
  ["voice", "Voice & Speech"],
  ["accessibility", "Accessibility & Reading"],
  ["remote", "Remote Access"],
  ["about", "Data, Diagnostics & About"],
];

const configRoot = path.join(temp.xdg, "pi-nook");
const pluginsRoot = path.join(configRoot, "plugins");
const registryFile = path.join(configRoot, "plugins.json");

// Static accessibility contract: plugin confirmation uses the shared ConfirmDialog/dialog-focus contract.
const pluginsSrc = readFileSync("src/components/PluginsSettings.tsx", "utf8");
const confirmDialogSrc = readFileSync("src/components/ConfirmDialog.tsx", "utf8");
ok(
  pluginsSrc.includes('from "./ConfirmDialog"') &&
    pluginsSrc.includes("<ConfirmDialog") &&
    pluginsSrc.includes("onCancel={cancelConfirm}") &&
    !pluginsSrc.includes("onConfirmKeyDown") &&
    !pluginsSrc.includes('addEventListener("keydown"'),
  "Plugins confirm uses shared ConfirmDialog/dialog-focus instead of bespoke key handling",
);
ok(
  confirmDialogSrc.includes('role="alertdialog"') &&
    confirmDialogSrc.includes('aria-modal="true"') &&
    pluginsSrc.includes('dialogClassName="plugin-confirm-dialog"') &&
    pluginsSrc.includes('overlayClassName="plugin-confirm-overlay"') &&
    pluginsSrc.includes('titleClassName="plugin-confirm-head"') &&
    pluginsSrc.includes('actionsClassName="plugin-confirm-actions"') &&
    pluginsSrc.includes("busy={busy}") &&
    pluginsSrc.includes("data-confirm-mode={confirmState.mode}"),
  "Plugins confirm relies on ConfirmDialog role semantics and keeps stable alertdialog classes, busy wiring and data hooks",
);
ok(
  /if \(!confirmExtension\) captureConfirmReturnFocus\(\);\s*setBusy\(true\);/.test(pluginsSrc) &&
    pluginsSrc.includes("returnFocusTo={confirmReturnRef.current}"),
  "Plugins saveEditor captures the opener before busy/await and passes it to ConfirmDialog",
);

const modeOf = (target) => statSync(target).mode & 0o777;
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const readRegistry = () => (existsSync(registryFile) ? readJson(registryFile) : { enabled: [] });
const pluginDir = (id) => path.join(pluginsRoot, id);
const pluginFile = (id) => path.join(pluginDir(id), "plugin.json");

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

async function setInput(selector, value) {
  const done = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!done) throw new Error("Input not found: " + selector);
  await sleep(60);
}

async function waitDisk(check, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // file still being written or removed
    }
    await sleep(60);
  }
  return false;
}

async function clearToasts() {
  await app.evaluate(`document.querySelectorAll('.toast-close').forEach((el) => el.click())`);
  await sleep(120);
}

async function clickCategory(category) {
  await app.evaluate(`document.querySelector('.settings-tab[data-category="${category}"]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const tab = document.querySelector('.settings-tab[data-category="${category}"]');
        const pane = document.querySelector('#settings-panel-${category}');
        return tab?.getAttribute('aria-selected') === 'true' && pane && !pane.hidden;
      })()`),
    5000,
  );
  await sleep(120);
}

async function openSettings() {
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 4000);
  await sleep(180);
}

async function closeModalViaEscape() {
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  await sleep(120);
}

async function importJsonViaInput(jsonText, filename = "pi-nook-plugins-import.json") {
  const filePath = path.join(temp.tmp, filename);
  writeFileSync(filePath, jsonText, "utf8");
  const doc = await app.send("DOM.getDocument", { depth: 1 });
  const node = await app.send("DOM.querySelector", { nodeId: doc.root.nodeId, selector: ".plugins-file-input" });
  if (!node?.nodeId) throw new Error("File input not found");
  await app.send("DOM.setFileInputFiles", { files: [filePath], nodeId: node.nodeId });
  await sleep(120);
}

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "aaaa5555-5555-4555-8555-555555555555",
    prefix: "2026-02-20T00-00-00-000Z",
    turns: [{ text: "Plugins fixture prompt", replyText: "Plugins fixture reply" }],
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
  await sleep(220);

  // 1. Settings → Extensions renders the Plugins section; 18 registry tabs/labels intact.
  await openSettings();
  await clickCategory("extensions");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugins-section'))`), 5000);
  await app.evaluate(`document.querySelector('.plugins-section')?.scrollIntoView({ block: 'start' })`);
  await sleep(150);

  const initial = await app.evaluate(`(() => {
    const section = document.querySelector('.plugins-section');
    const pane = document.querySelector('#settings-panel-extensions');
    const card = document.querySelector('.modal-settings')?.getBoundingClientRect();
    const tabs = [...document.querySelectorAll('.settings-tab')].map((el) => ({
      category: el.dataset.category,
      label: el.textContent.replace(/\\s+/g, ' ').trim(),
      selected: el.getAttribute('aria-selected'),
    }));
    const buttons = [...section.querySelectorAll('.plugins-actions button')].map((el) => ({
      text: el.textContent.replace(/\\s+/g, ' ').trim(),
      cls: el.className,
      disabled: Boolean(el.disabled),
    }));
    return {
      title: section.querySelector('.settings-section-title')?.textContent?.trim(),
      subtitle: section.querySelector('.plugins-subtitle')?.textContent?.trim(),
      count: section.querySelector('.plugin-count')?.textContent?.trim(),
      tabs,
      buttons,
      nativeSelects: document.querySelectorAll('select, option').length,
      hasEmpty: Boolean(section.querySelector('.plugins-empty')),
      emptyText: section.querySelector('.plugins-empty')?.innerText || '',
      emptyTemplates: [...section.querySelectorAll('.plugins-empty [data-template-id]')].map((el) => el.dataset.templateId),
      paneOverflowX: pane.scrollWidth - pane.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      card: card ? { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top) } : null,
      sectionBg: getComputedStyle(section).backgroundColor,
      modalSettings: Boolean(document.querySelector('.modal-settings')),
    };
  })()`);
  ok(initial.title === "Plugins", "Plugins section title renders: " + initial.title);
  ok((initial.subtitle || "").length > 20 && /disabled until you enable/i.test(initial.subtitle), "Plugins subtitle explains the disabled-by-default rule");
  ok(initial.count === "0/0", "Plugins count starts at 0/0: " + initial.count);
  ok(initial.tabs.length === 18 && CATEGORIES.every(([id, label], index) => initial.tabs[index]?.category === id && initial.tabs[index]?.label === label), "18 Settings tabs and registry labels unchanged: " + JSON.stringify(initial.tabs.map((t) => t.label)));
  ok(initial.buttons.some((b) => b.cls.includes("plugins-new-btn") && b.text === "New plugin"), "New plugin action present");
  ok(initial.buttons.some((b) => b.cls.includes("plugins-import-btn") && b.text === "Import"), "Import action present");
  ok(initial.buttons.some((b) => b.cls.includes("plugins-export-btn") && b.disabled), "Export action disabled with no plugins");
  ok(initial.nativeSelects === 0, "Plugins section renders zero native select/option controls: " + initial.nativeSelects);
  ok(initial.hasEmpty && /No local plugins yet/i.test(initial.emptyText), "Empty state invites creating the first plugin");
  ok(["empty", "skill-pack", "slash-commands", "extension-tool"].every((id) => initial.emptyTemplates.includes(id)), "Empty state exposes all four template cards: " + JSON.stringify(initial.emptyTemplates));
  ok(initial.paneOverflowX <= 1 && initial.docOverflow <= 0, `Extensions pane has no horizontal overflow at 1440 (${initial.paneOverflowX}/${initial.docOverflow})`);
  ok(initial.card && initial.card.w <= 1080 && initial.card.h <= 760 && initial.card.left >= 0 && initial.card.top >= 0, "Settings modal fits 1440x920: " + JSON.stringify(initial.card));
  await clearToasts();
  const shotSettings = artifactPath("plugins-settings-1440.png");
  await app.screenshot(shotSettings);
  console.log("ARTIFACT", shotSettings);

  // 2. Create a data-only plugin from the Skill pack template.
  await app.evaluate(`document.querySelector('.plugins-new-btn')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-editor'))`), 3000);
  const picker = await app.evaluate(`(() => ({
    templates: [...document.querySelectorAll('.plugin-editor .plugin-template-card')].map((el) => ({ id: el.dataset.templateId, pressed: el.getAttribute('aria-pressed') })),
    nativeSelects: document.querySelectorAll('.plugin-editor select, .plugin-editor option').length,
  }))()`);
  ok(
    picker.templates.length === 4 &&
      ["empty", "skill-pack", "slash-commands", "extension-tool"].every((id) => picker.templates.some((t) => t.id === id)),
    "Editor template picker offers four template cards (no native select): " + JSON.stringify(picker.templates.map((t) => t.id)),
  );
  ok(picker.nativeSelects === 0, "Editor has zero native select/option controls");

  await app.evaluate(`document.querySelector('.plugin-editor .plugin-template-card[data-template-id="skill-pack"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.plugin-field-name')?.value === 'Skill Pack'`), 3000);
  ok(
    await app.evaluate(`document.querySelectorAll('.plugin-editor .plugin-skill-row').length === 1 && document.querySelector('.plugin-skill-path')?.value === 'skills/example.md'`),
    "Skill pack template populates a skill path and content",
  );
  await setInput(".plugin-field-name", "UI Test Pack");
  await setInput(".plugin-field-version", "1.2.3");
  await setInput(".plugin-field-description", "UI-created data-only plugin");
  await setInput(".plugin-field-author", "Nook QA");
  await setInput(".plugin-field-tags", "alpha, beta");
  await setInput(".plugin-skill-path", "skills/ui-guide.md");
  await setInput(".plugin-skill-content", "# UI guide\n\nCreated from the plugins UI eval.\n");
  await app.evaluate(`document.querySelector('.plugin-add-command')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-command-row'))`), 2500);
  await setInput(".plugin-command-name", "ping");
  await setInput(".plugin-command-description", "Ping command");
  await setInput(".plugin-command-prompt", "Ping from the UI plugin");
  ok(
    await app.evaluate(`document.querySelectorAll('.plugin-editor .plugin-skill-row').length === 1 && document.querySelectorAll('.plugin-editor .plugin-command-row').length === 1`),
    "Editor supports adding skill and command rows",
  );
  await app.evaluate(`document.querySelector('.plugin-editor-save')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]'))`), 6000);
  await waitFor(
    () => app.evaluate(`document.querySelector('.plugin-editor')?.getAttribute('data-plugin-editor-id') === 'ui-test-pack'`),
    4000,
  );
  ok(true, "Creating a plugin refreshes the editor to the saved record and shows the card");

  ok(await waitDisk(() => existsSync(pluginFile("ui-test-pack"))), "plugin.json persisted on disk");
  ok(modeOf(pluginFile("ui-test-pack")) === 0o600, "plugin.json is 0600");
  ok(modeOf(pluginDir("ui-test-pack")) === 0o700, "plugin directory is 0700");
  ok(modeOf(pluginsRoot) === 0o700, "plugins root is 0700");
  const skillFile = path.join(pluginDir("ui-test-pack"), "skills", "ui-guide.md");
  ok(existsSync(skillFile) && modeOf(skillFile) === 0o600, "skill file persisted with 0600");
  const savedManifest = readJson(pluginFile("ui-test-pack"));
  ok(
    savedManifest.id === "ui-test-pack" &&
      savedManifest.name === "UI Test Pack" &&
      savedManifest.version === "1.2.3" &&
      savedManifest.description === "UI-created data-only plugin" &&
      savedManifest.author === "Nook QA" &&
      JSON.stringify(savedManifest.tags) === JSON.stringify(["alpha", "beta"]),
    "saved manifest fields match the editor form: " + JSON.stringify(savedManifest),
  );
  ok(
    JSON.stringify(savedManifest.skills) === JSON.stringify(["skills/ui-guide.md"]) &&
      savedManifest.commands?.length === 1 &&
      savedManifest.commands[0].name === "ping" &&
      savedManifest.commands[0].prompt === "Ping from the UI plugin" &&
      !("entry" in savedManifest) &&
      !("files" in savedManifest),
    "saved manifest stores skills/commands only (data-only, no entry/files key)",
  );
  ok(readFileSync(skillFile, "utf8").includes("Created from the plugins UI eval"), "skill content persisted");
  ok(readRegistry().enabled.length === 0, "new plugin is disabled by default (registry empty)");
  const createdCard = await app.evaluate(`(() => {
    const card = document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]');
    return {
      text: card?.innerText || '',
      enabled: card?.dataset.pluginEnabled,
      pills: [...card.querySelectorAll('.plugin-pill')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
      buttons: [...card.querySelectorAll('.plugin-card-actions button')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
      count: document.querySelector('.plugin-count')?.textContent?.trim(),
      restartNotice: document.querySelector('.plugins-restart-notice')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
    };
  })()`);
  ok(
    /UI Test Pack/.test(createdCard.text) &&
      /v1\.2\.3/.test(createdCard.text) &&
      /UI-created data-only plugin/.test(createdCard.text) &&
      /by Nook QA/.test(createdCard.text) &&
      /alpha/.test(createdCard.text) &&
      /beta/.test(createdCard.text) &&
      /1 skill/.test(createdCard.text) &&
      /1 command/.test(createdCard.text),
    "plugin card shows name, version, description, author, tags and counts",
  );
  ok(createdCard.enabled === "false" && createdCard.pills.includes("Disabled"), "new plugin card shows Disabled pill");
  ok(createdCard.count === "0/1", "count reflects 0/1 after create: " + createdCard.count);
  ok(createdCard.restartNotice && /next Pi session/i.test(createdCard.restartNotice) && /Reload app/i.test(createdCard.restartNotice), "restart notice appears after create");
  await app.evaluate(`document.querySelector('.plugin-editor')?.scrollIntoView({ block: 'start' })`);
  await clearToasts();
  await sleep(140);
  const shotEditor = artifactPath("plugin-editor-1440.png");
  await app.screenshot(shotEditor);
  console.log("ARTIFACT", shotEditor);

  // 3. Enable/disable a data-only plugin without code confirmation.
  await app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"] .plugin-toggle-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]')?.dataset.pluginEnabled === 'true'`), 5000);
  ok(await waitDisk(() => readRegistry().enabled.includes("ui-test-pack")), "data-only plugin enable updates plugins.json");
  ok(await app.evaluate(`!document.querySelector('.plugin-confirm-dialog')`), "data-only enable does not show a code confirmation dialog");
  ok(await app.evaluate(`document.querySelector('.plugin-count')?.textContent?.trim() === '1/1'`), "count updates to 1/1");
  ok(await app.evaluate(`Boolean(document.querySelector('.plugins-restart-notice'))`), "restart notice visible after enable");
  await app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"] .plugin-toggle-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]')?.dataset.pluginEnabled === 'false'`), 5000);
  ok(await waitDisk(() => !readRegistry().enabled.includes("ui-test-pack")), "data-only plugin disable updates plugins.json");

  // 4. Edit existing plugin files through plugins:get and save changes.
  await app.evaluate(`document.querySelector('.plugin-editor-cancel')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.plugin-editor')`), 3000);
  await app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"] .plugin-edit-btn')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('.plugin-editor')?.getAttribute('data-plugin-editor-id') === 'ui-test-pack' && document.querySelector('.plugin-field-name')?.value === 'UI Test Pack'`),
    5000,
  );
  const editLoaded = await app.evaluate(`(() => ({
    description: document.querySelector('.plugin-field-description')?.value,
    author: document.querySelector('.plugin-field-author')?.value,
    tags: document.querySelector('.plugin-field-tags')?.value,
    skillPath: document.querySelector('.plugin-skill-path')?.value,
    skillContent: document.querySelector('.plugin-skill-content')?.value,
    commandName: document.querySelector('.plugin-command-name')?.value,
    commandPrompt: document.querySelector('.plugin-command-prompt')?.value,
    templatesVisible: document.querySelectorAll('.plugin-editor .plugin-template-card').length,
  }))()`);
  ok(editLoaded.description === "UI-created data-only plugin" && editLoaded.author === "Nook QA" && editLoaded.tags === "alpha, beta", "Edit loads manifest fields from the record");
  ok(editLoaded.skillPath === "skills/ui-guide.md" && /Created from the plugins UI eval/.test(editLoaded.skillContent || ""), "Edit loads existing skill file content via plugins:get");
  ok(editLoaded.commandName === "ping" && editLoaded.commandPrompt === "Ping from the UI plugin", "Edit loads existing commands");
  ok(editLoaded.templatesVisible === 0, "Template picker is hidden while editing an existing plugin");
  await setInput(".plugin-field-description", "Edited from the plugins UI");
  await setInput(".plugin-skill-content", "# UI guide\n\nEdited content.\n");
  await app.evaluate(`document.querySelector('.plugin-editor-save')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]')?.innerText.includes('Edited from the plugins UI')`),
    5000,
  );
  ok(await waitDisk(() => readJson(pluginFile("ui-test-pack")).description === "Edited from the plugins UI"), "Edited description persisted to plugin.json");
  ok(await waitDisk(() => readFileSync(skillFile, "utf8").includes("Edited content")), "Edited skill content persisted");
  ok(modeOf(pluginFile("ui-test-pack")) === 0o600 && modeOf(pluginDir("ui-test-pack")) === 0o700, "Edited plugin keeps 0600/0700 modes");

  // 4b. Enabled data-only plugin adding a code entry requires save-time confirmation (INT-09).
  await app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"] .plugin-toggle-btn')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]')?.dataset.pluginEnabled === 'true'`),
    5000,
  );
  ok(await waitDisk(() => readRegistry().enabled.includes("ui-test-pack")), "data-only plugin re-enabled before adding a code entry");
  ok(await app.evaluate(`!document.querySelector('.plugin-confirm-dialog')`), "enabling a data-only plugin shows no code confirmation dialog");
  ok(
    await app.evaluate(`document.querySelector('.plugin-editor')?.getAttribute('data-plugin-editor-id') === 'ui-test-pack'`),
    "editor remains open on the enabled data-only plugin",
  );
  await app.evaluate(`document.querySelector('.plugin-add-entry')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-entry-path'))`), 2500);
  await setInput(".plugin-entry-path", "index.ts");
  await setInput(".plugin-entry-content", 'export default function pluginExtension() { return null; }\n');
  ok(
    await app.evaluate(`Boolean(document.querySelector('.plugin-code-warning')) && document.querySelector('.plugin-entry-path')?.value === 'index.ts'`),
    "editor shows the code warning after adding an entry",
  );
  const entryFile = path.join(pluginDir("ui-test-pack"), "index.ts");
  const manifestBeforeEntry = readJson(pluginFile("ui-test-pack"));
  ok(!("entry" in manifestBeforeEntry) && !existsSync(entryFile), "plugin on disk is still data-only before saving the new entry");

  await clearToasts();
  await app.evaluate(`document.querySelector('.plugin-editor-save')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-confirm-dialog'))`), 5000);
  await sleep(80);
  const saveConfirm = await app.evaluate(`(() => {
    const dialog = document.querySelector('.plugin-confirm-dialog');
    const cancel = dialog?.querySelector('.plugin-confirm-cancel');
    const confirm = dialog?.querySelector('.plugin-confirm-save');
    return {
      mode: dialog?.dataset.confirmMode,
      role: dialog?.getAttribute('role'),
      modal: dialog?.getAttribute('aria-modal'),
      overlay: Boolean(document.querySelector('.plugin-confirm-overlay')),
      title: dialog?.querySelector('.plugin-confirm-title')?.textContent?.trim() || '',
      warning: dialog?.querySelector('.plugin-confirm-warning')?.textContent?.trim() || '',
      note: dialog?.querySelector('.plugin-confirm-note')?.textContent?.trim() || '',
      cancelFocused: document.activeElement === cancel,
      cancelText: cancel?.textContent?.trim() || '',
      confirmText: confirm?.textContent?.trim() || '',
      cardEnabled: document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]')?.dataset.pluginEnabled,
      modalSettings: Boolean(document.querySelector('.modal-settings')),
    };
  })()`);
  ok(
    saveConfirm.role === "alertdialog" && saveConfirm.modal === "true" && saveConfirm.overlay && saveConfirm.mode === "save",
    "Saving a code entry on an enabled plugin opens the save-time confirmation alertdialog: " + JSON.stringify(saveConfirm),
  );
  ok(
    /UI Test Pack/.test(saveConfirm.title) && /Add entry/i.test(saveConfirm.title) && /Runs local code/i.test(saveConfirm.title) && /not OS-sandboxed/i.test(saveConfirm.warning) && /local code/i.test(saveConfirm.warning),
    "Save confirmation explains adding an entry will run local code, not OS-sandboxed: " + JSON.stringify({ title: saveConfirm.title, warning: saveConfirm.warning }),
  );
  ok(
    saveConfirm.cancelFocused && saveConfirm.cancelText === "Cancel" && saveConfirm.confirmText === "Save changes" && saveConfirm.note === "Changes apply on the next Pi session. Reload app to load them now.",
    "Save confirmation focuses Cancel, offers explicit Save changes and explains next-session loading: " + JSON.stringify({ cancel: saveConfirm.cancelText, confirm: saveConfirm.confirmText, note: saveConfirm.note }),
  );
  ok(saveConfirm.modalSettings && saveConfirm.cardEnabled === "true", "Settings stays open and the plugin stays enabled while save confirmation is pending");
  ok(await waitDisk(() => {
    const manifest = readJson(pluginFile("ui-test-pack"));
    return JSON.stringify(manifest) === JSON.stringify(manifestBeforeEntry) && !existsSync(entryFile) && readRegistry().enabled.includes("ui-test-pack");
  }), "nothing is written while save confirmation is pending (plugin without entry, still enabled)");

  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.plugin-confirm-dialog')`), 3000);
  const escapeSaveState = await app.evaluate(`(() => ({
    settingsOpen: Boolean(document.querySelector('.modal-settings')),
    editorOpen: Boolean(document.querySelector('.plugin-editor')),
    editorEntry: document.querySelector('.plugin-entry-path')?.value || '',
    cardEnabled: document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]')?.dataset.pluginEnabled,
  }))()`);
  ok(
    escapeSaveState.settingsOpen && escapeSaveState.editorOpen && escapeSaveState.editorEntry === "index.ts" && escapeSaveState.cardEnabled === "true",
    "Escape cancels save confirmation without closing Settings or losing the editor draft: " + JSON.stringify(escapeSaveState),
  );
  ok(await waitDisk(() => {
    const manifest = readJson(pluginFile("ui-test-pack"));
    return !("entry" in manifest) && !existsSync(entryFile) && readRegistry().enabled.includes("ui-test-pack");
  }), "Escape preserves the plugin without entry and still enabled");

  await clearToasts();
  await app.evaluate(`(() => {
    const btn = document.querySelector('.plugin-editor-save');
    btn?.focus();
    btn?.click();
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-confirm-dialog'))`), 5000);
  await app.evaluate(`document.querySelector('.plugin-confirm-cancel')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.plugin-confirm-dialog')`), 3000);
  const saveCancelFocus = await waitFor(
    () => app.evaluate(`Boolean(document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('plugin-editor-save'))`),
    2000,
    50,
  ).catch(() => false);
  ok(saveCancelFocus, "canceling save confirmation returns focus to the Save opener");
  ok(
    await app.evaluate(`Boolean(document.querySelector('.modal-settings')) && Boolean(document.querySelector('.plugin-editor')) && document.querySelector('.plugin-entry-path')?.value === 'index.ts' && document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]')?.dataset.pluginEnabled === 'true'`),
    "Cancel preserves the editor draft, Settings and the enabled plugin",
  );
  ok(await waitDisk(() => {
    const manifest = readJson(pluginFile("ui-test-pack"));
    return !("entry" in manifest) && !existsSync(entryFile) && readRegistry().enabled.includes("ui-test-pack");
  }), "Cancel preserves the plugin without entry and still enabled");

  await clearToasts();
  await app.evaluate(`(() => {
    const btn = document.querySelector('.plugin-editor-save');
    btn?.focus();
    btn?.click();
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-confirm-dialog'))`), 5000);
  await app.evaluate(`document.querySelector('.plugin-confirm-save')?.click()`);
  await waitFor(
    () => app.evaluate(`!document.querySelector('.plugin-confirm-dialog') && document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]')?.dataset.pluginEnabled === 'true'`),
    6000,
  );
  const saveConfirmFocus = await waitFor(
    () => app.evaluate(`Boolean(document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('plugin-editor-save'))`),
    2000,
    50,
  ).catch(() => false);
  ok(saveConfirmFocus, "confirmed save returns focus to the Save opener after the disable busy state");
  ok(await waitDisk(() => readJson(pluginFile("ui-test-pack")).entry === "index.ts"), "Confirm retries save with confirmExtension and persists the entry in plugin.json");
  ok(await waitDisk(() => existsSync(entryFile)), "entry source file persisted after Confirm");
  ok(modeOf(entryFile) === 0o600 && readFileSync(entryFile, "utf8").includes("pluginExtension"), "entry source content persisted with 0600 mode");
  ok(await waitDisk(() => readRegistry().enabled.includes("ui-test-pack")), "Confirm keeps the enabled plugin enabled");
  const afterSaveConfirm = await app.evaluate(`(() => ({
    cardEnabled: document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]')?.dataset.pluginEnabled,
    pills: [...document.querySelectorAll('.plugin-card[data-plugin-id="ui-test-pack"] .plugin-pill')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
    count: document.querySelector('.plugin-count')?.textContent?.trim(),
    editorError: document.querySelector('.plugin-editor-error')?.textContent?.trim() || '',
    editorEntry: document.querySelector('.plugin-entry-path')?.value || '',
    editorId: document.querySelector('.plugin-editor')?.getAttribute('data-plugin-editor-id') || '',
    restart: Boolean(document.querySelector('.plugins-restart-notice')),
    toasts: [...document.querySelectorAll('.toast')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
  }))()`);
  ok(
    afterSaveConfirm.editorId === "ui-test-pack" && afterSaveConfirm.editorEntry === "index.ts" && afterSaveConfirm.editorError === "",
    "Confirmed save refreshes the editor with the entry and no error: " + JSON.stringify(afterSaveConfirm),
  );
  ok(
    afterSaveConfirm.cardEnabled === "true" && afterSaveConfirm.pills.includes("Enabled") && afterSaveConfirm.pills.some((pill) => /Runs code/i.test(pill)),
    "Saved plugin card remains enabled and shows Runs code: " + JSON.stringify(afterSaveConfirm.pills),
  );
  ok(afterSaveConfirm.count === "1/1", "Plugin count stays 1/1 after confirmed save: " + afterSaveConfirm.count);
  ok(
    afterSaveConfirm.restart && afterSaveConfirm.toasts.some((text) => /Plugin "UI Test Pack" saved/.test(text)),
    "Confirmed save shows restart notice and saved toast: " + JSON.stringify(afterSaveConfirm.toasts),
  );

  // 5. Delete with mocked window.confirm: file removed and UI empty state restored.
  await app.evaluate(`document.querySelector('.plugin-editor-cancel')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.plugin-editor')`), 3000);
  await app.evaluate(`(() => {
    window.__confirmCalls = 0;
    window.__confirmMessage = '';
    window.confirm = (message) => {
      window.__confirmCalls += 1;
      window.__confirmMessage = String(message);
      return true;
    };
  })()`);
  await app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"] .plugin-delete-btn')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.plugin-card[data-plugin-id="ui-test-pack"]') && Boolean(document.querySelector('.plugins-empty'))`), 5000);
  const deleteInfo = await app.evaluate(`(() => ({
    calls: window.__confirmCalls,
    message: window.__confirmMessage,
    count: document.querySelector('.plugin-count')?.textContent?.trim(),
  }))()`);
  ok(deleteInfo.calls === 1 && /Delete plugin "UI Test Pack"/.test(deleteInfo.message), "Delete asks for confirmation with English copy");
  ok(await waitDisk(() => !existsSync(pluginDir("ui-test-pack"))), "Deleted plugin directory removed from disk");
  ok(deleteInfo.count === "0/0", "Count returns to 0/0 after delete");
  ok(await app.evaluate(`Boolean(document.querySelector('.plugins-empty')) && Boolean(document.querySelector('.plugins-section'))`), "Empty state returns after deleting the last plugin");

  // 6. Import a code-plugin bundle through the file input: imported + skipped summary, no auto-enable.
  const codeBundle = {
    schema: 1,
    plugins: [
      {
        id: "code-ext",
        name: "Code Ext",
        version: "1.0.0",
        description: "Plugin extension entry that registers a helper",
        author: "Nook QA",
        tags: ["code"],
        entry: "index.ts",
        files: { "index.ts": 'export default function pluginExtension() { return null; }\n' },
      },
      { id: "Bad Id", name: "Broken Plugin", version: "1.0.0" },
    ],
  };
  await importJsonViaInput(JSON.stringify(codeBundle));
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-card[data-plugin-id="code-ext"]'))`), 6000);
  await waitFor(
    () => app.evaluate(`(document.querySelector('.plugins-import-summary')?.textContent || '').includes('Imported 1')`),
    4000,
  );
  ok(await waitDisk(() => existsSync(pluginFile("code-ext"))), "Imported code plugin persisted on disk");
  ok(modeOf(pluginFile("code-ext")) === 0o600 && modeOf(pluginDir("code-ext")) === 0o700, "Imported plugin.json 0600 / dir 0700");
  ok(existsSync(path.join(pluginDir("code-ext"), "index.ts")) && modeOf(path.join(pluginDir("code-ext"), "index.ts")) === 0o600, "Imported entry file persisted with 0600");
  ok(readRegistry().enabled.length === 0, "imported plugin stays disabled (no auto-enable)");
  const importInfo = await app.evaluate(`(() => ({
    summary: document.querySelector('.plugins-import-summary')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
    cardText: document.querySelector('.plugin-card[data-plugin-id="code-ext"]')?.innerText || '',
    enabled: document.querySelector('.plugin-card[data-plugin-id="code-ext"]')?.dataset.pluginEnabled,
    pills: [...document.querySelectorAll('.plugin-card[data-plugin-id="code-ext"] .plugin-pill')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
    toasts: [...document.querySelectorAll('.toast')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
    restart: Boolean(document.querySelector('.plugins-restart-notice')),
    count: document.querySelector('.plugin-count')?.textContent?.trim(),
  }))()`);
  ok(/Imported 1 · Skipped 1/.test(importInfo.summary) && /Bad Id|invalid id/i.test(importInfo.summary), "Import summary reports imported and skipped entries safely: " + importInfo.summary);
  ok(importInfo.enabled === "false" && importInfo.pills.includes("Disabled") && importInfo.pills.some((pill) => /Runs code/i.test(pill)), "Imported code plugin card is disabled and marked Runs code");
  ok(/Code Ext/.test(importInfo.cardText) && /index\.ts/.test(importInfo.cardText), "Imported code card shows name and entry path");
  ok(importInfo.toasts.some((text) => /Imported 1 plugin/.test(text) && /skipped/i.test(text)), "Import toast reports imported/skipped counts: " + JSON.stringify(importInfo.toasts));
  ok(importInfo.restart && importInfo.count === "0/1", "Import shows restart notice and 0/1 count");

  // Export preload round-trip + button availability.
  const exported = await app.evaluate(`(async () => {
    const result = await window.piDesktop.plugins.export({ ids: ['code-ext'] });
    const parsed = JSON.parse(result.json);
    const got = await window.piDesktop.plugins.get('code-ext');
    return {
      count: result.count,
      id: parsed.plugins?.[0]?.id,
      hasFiles: Boolean(parsed.plugins?.[0]?.files?.['index.ts']),
      gotFiles: Boolean(got?.files?.['index.ts']),
      exportDisabled: Boolean(document.querySelector('.plugins-export-btn')?.disabled),
    };
  })()`);
  ok(exported.count === 1 && exported.id === "code-ext" && exported.hasFiles, "Export API returns the code plugin bundle with files");
  ok(exported.gotFiles, "plugins:get returns entry file content for editing");
  ok(exported.exportDisabled === false, "Export button is enabled when plugins exist");

  // Capture Nocturne computed colors for later theme comparison.
  const nocturneColors = await app.evaluate(`(() => {
    const section = document.querySelector('.plugins-section');
    const card = document.querySelector('.plugin-card[data-plugin-id="code-ext"]');
    const pill = card?.querySelector('.plugin-pill-code');
    const btn = section?.querySelector('.plugins-new-btn');
    return {
      sectionBg: getComputedStyle(section).backgroundColor,
      cardBg: getComputedStyle(card).backgroundColor,
      cardBorder: getComputedStyle(card).borderTopColor,
      pillColor: getComputedStyle(pill).color,
      pillBg: getComputedStyle(pill).backgroundColor,
      buttonColor: getComputedStyle(btn).color,
    };
  })()`);

  // 7. Code plugin enable requires explicit confirmation; Cancel/Escape keep it disabled.
  await app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="code-ext"] .plugin-toggle-btn')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-confirm-dialog'))`), 4000);
  const confirm = await app.evaluate(`(() => {
    const dialog = document.querySelector('.plugin-confirm-dialog');
    const cancel = dialog?.querySelector('.plugin-confirm-cancel');
    return {
      role: dialog?.getAttribute('role'),
      modal: dialog?.getAttribute('aria-modal'),
      title: dialog?.querySelector('.plugin-confirm-title')?.textContent?.trim() || '',
      warning: dialog?.querySelector('.plugin-confirm-warning')?.textContent?.trim() || '',
      cancelFocused: document.activeElement === cancel,
      cardEnabled: document.querySelector('.plugin-card[data-plugin-id="code-ext"]')?.dataset.pluginEnabled,
      registry: null,
      overlay: Boolean(document.querySelector('.plugin-confirm-overlay')),
    };
  })()`);
  ok(confirm.role === "alertdialog" && confirm.modal === "true" && confirm.overlay, "Code enable shows an alertdialog warning overlay");
  ok(/Code Ext/.test(confirm.title) && /not OS-sandboxed/i.test(confirm.warning) && /local code/i.test(confirm.warning), "Warning explains local code runs in Pi runtime, not OS-sandboxed");
  ok(confirm.cancelFocused, "Focus starts on Cancel for safety");
  ok(confirm.cardEnabled === "false" && readRegistry().enabled.length === 0, "Code plugin stays disabled while confirmation is open");
  await sleep(160);
  const shotConfirm = artifactPath("plugins-code-confirm-1440.png");
  await app.screenshot(shotConfirm);
  console.log("ARTIFACT", shotConfirm);

  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.plugin-confirm-dialog')`), 3000);
  ok(
    await app.evaluate(`Boolean(document.querySelector('.modal-settings')) && document.querySelector('.plugin-card[data-plugin-id="code-ext"]')?.dataset.pluginEnabled === 'false'`),
    "Escape cancels the confirmation without closing Settings and keeps the plugin disabled",
  );
  ok(readRegistry().enabled.length === 0, "Escape leaves registry unchanged");

  await app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="code-ext"] .plugin-toggle-btn')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-confirm-dialog'))`), 4000);
  await app.evaluate(`document.querySelector('.plugin-confirm-cancel')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.plugin-confirm-dialog')`), 3000);
  ok(
    await app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="code-ext"]')?.dataset.pluginEnabled === 'false'`),
    "Cancel leaves code plugin disabled",
  );
  ok(readRegistry().enabled.length === 0, "Cancel leaves registry unchanged");

  await app.evaluate(`document.querySelector('.plugin-card[data-plugin-id="code-ext"] .plugin-toggle-btn')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugin-confirm-dialog'))`), 4000);
  await app.evaluate(`document.querySelector('.plugin-confirm-enable')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.plugin-confirm-dialog') && document.querySelector('.plugin-card[data-plugin-id="code-ext"]')?.dataset.pluginEnabled === 'true'`), 5000);
  ok(await waitDisk(() => readRegistry().enabled.includes("code-ext")), "Confirm enables the code plugin and updates plugins.json");
  ok(await app.evaluate(`document.querySelector('.plugin-count')?.textContent?.trim() === '1/1'`), "Count updates to 1/1 after enabling code plugin");
  ok(await app.evaluate(`Boolean(document.querySelector('.plugins-restart-notice'))`), "Restart notice visible after code enable");
  ok(
    await app.evaluate(`[...document.querySelectorAll('.toast')].some((el) => /Code plugin "Code Ext" enabled/.test(el.textContent || ''))`),
    "Enable toast mentions code plugin and next Pi session/reload",
  );
  const listAfterEnable = await app.evaluate(`window.piDesktop.plugins.list()`);
  ok(listAfterEnable.enabled.includes("code-ext") && listAfterEnable.plugins.find((p) => p.id === "code-ext")?.enabled === true, "Plugins list reports code-ext enabled");

  // 8. New-chat launchpad with real counts and deep links.
  await closeModalViaEscape();
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.empty-state .new-chat-sections'))`), 8000);
  await waitReady(app, 15000);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const tiles = [...document.querySelectorAll('.launchpad-tile')];
        if (tiles.length !== 4) return false;
        const statuses = tiles.map((tile) => tile.querySelector('.launchpad-tile-status')?.textContent?.trim() || '').join(' | ');
        return statuses.includes('1 enabled · 1 installed') && !/Scanning|Checking|Not loaded/.test(statuses);
      })()`),
    20000,
  );

  const launchpad = await app.evaluate(`(() => {
    const tiles = [...document.querySelectorAll('.launchpad-tile')];
    const section = document.querySelector('.new-chat-sections');
    const tileRects = tiles.map((tile) => {
      const rect = tile.getBoundingClientRect();
      return { id: tile.dataset.launchpad, title: tile.querySelector('.launchpad-tile-title')?.textContent?.trim(), status: tile.querySelector('.launchpad-tile-status')?.textContent?.trim(), left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
    });
    const thread = document.querySelector('.thread');
    const scroll = document.querySelector('.chat-scroll');
    const cs = getComputedStyle(tiles[0]);
    const icon = getComputedStyle(tiles[0].querySelector('.launchpad-tile-icon'));
    return {
      tiles: tileRects,
      aria: section?.getAttribute('aria-label'),
      kicker: section?.querySelector('.launchpad-kicker')?.textContent?.trim(),
      tileBg: cs.backgroundColor,
      tileBorder: cs.borderTopColor,
      iconColor: icon.color,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      threadOverflow: thread ? thread.scrollWidth - thread.clientWidth : 0,
      scrollOverflow: scroll ? scroll.scrollWidth - scroll.clientWidth : 0,
      sectionWidth: Math.round(section.getBoundingClientRect().width),
    };
  })()`);
  ok(launchpad.aria === "Launchpad" && launchpad.kicker === "Launchpad", "Launchpad section renders inside the empty new-chat state");
  ok(
    launchpad.tiles.length === 4 &&
      launchpad.tiles[0].id === "skills" &&
      launchpad.tiles[1].id === "plugins" &&
      launchpad.tiles[2].id === "mcp" &&
      launchpad.tiles[3].id === "lsp" &&
      launchpad.tiles[0].title === "Skills" &&
      launchpad.tiles[1].title === "Plugins" &&
      launchpad.tiles[2].title === "MCP servers" &&
      launchpad.tiles[3].title === "LSP",
    "Launchpad renders Skills / Plugins / MCP servers / LSP tiles: " + JSON.stringify(launchpad.tiles.map((t) => `${t.id}:${t.title}`)),
  );
  ok(launchpad.tiles[1].status === "1 enabled · 1 installed", "Plugins tile shows real enabled/installed counts: " + launchpad.tiles[1].status);
  ok(
    /No skills found|\d+ active · \d+ total/.test(launchpad.tiles[0].status) &&
      /No servers configured|\d+ connected · \d+ server/.test(launchpad.tiles[2].status) &&
      /No language servers|\d+ available · \d+ error/.test(launchpad.tiles[3].status),
    "Launchpad tiles show honest statuses for Skills/MCP/LSP: " + JSON.stringify(launchpad.tiles.map((t) => t.status)),
  );
  ok(
    launchpad.tiles.every((tile) => Math.abs(tile.top - launchpad.tiles[0].top) <= 2) &&
      new Set(launchpad.tiles.map((tile) => tile.left)).size === 4,
    "Four launchpad tiles sit in one row at 1440: " + JSON.stringify(launchpad.tiles.map((t) => ({ left: t.left, top: t.top }))),
  );
  ok(launchpad.docOverflow <= 0 && launchpad.bodyOverflow <= 0 && launchpad.threadOverflow <= 1 && launchpad.scrollOverflow <= 1, `Launchpad has zero horizontal overflow at 1440 (${launchpad.docOverflow}/${launchpad.bodyOverflow}/${launchpad.threadOverflow}/${launchpad.scrollOverflow})`);
  await app.evaluate(`document.querySelector('.new-chat-sections')?.scrollIntoView({ block: 'center' })`);
  await clearToasts();
  await sleep(140);
  const shotLaunch1440 = artifactPath("new-chat-launchpad-1440.png");
  await app.screenshot(shotLaunch1440);
  console.log("ARTIFACT", shotLaunch1440);

  // Clicking Plugins opens Settings → Extensions and focuses/scrolls to .plugins-section.
  await app.evaluate(`document.querySelector('.launchpad-tile[data-launchpad="plugins"]')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  await waitFor(() => app.evaluate(`document.querySelector('.settings-tab[data-category="extensions"]')?.getAttribute('aria-selected') === 'true'`), 4000);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const section = document.querySelector('.plugins-section');
        const pane = document.querySelector('#settings-panel-extensions');
        if (!section || !pane || pane.hidden) return false;
        const sectionRect = section.getBoundingClientRect();
        const paneRect = pane.getBoundingClientRect();
        return sectionRect.width > 0 && sectionRect.top >= paneRect.top - 2 && sectionRect.top < paneRect.bottom && document.activeElement === section;
      })()`),
    5000,
  );
  const deepLink = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-extensions');
    const section = document.querySelector('.plugins-section');
    const sectionRect = section.getBoundingClientRect();
    const paneRect = pane.getBoundingClientRect();
    return {
      scrollTop: pane.scrollTop,
      scrollable: pane.scrollHeight > pane.clientHeight,
      visible: sectionRect.top >= paneRect.top - 2 && sectionRect.top < paneRect.bottom && sectionRect.bottom <= paneRect.bottom + 2,
      focused: document.activeElement === section,
      title: document.querySelector('.modal-title')?.textContent?.trim(),
      tabs: document.querySelectorAll('.settings-tab').length,
    };
  })()`);
  ok(deepLink.title === "Settings" && deepLink.tabs === 18 && deepLink.focused && deepLink.visible && (!deepLink.scrollable || deepLink.scrollTop >= 0), "Plugins tile opens Settings → Extensions, brings the plugins section into view and focuses it: " + JSON.stringify(deepLink));
  await closeModalViaEscape();

  // Other tiles open their existing modals.
  await app.evaluate(`document.querySelector('.launchpad-tile[data-launchpad="skills"]')?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Skills'`), 5000);
  ok(true, "Skills tile opens the Skills modal");
  await closeModalViaEscape();
  await app.evaluate(`document.querySelector('.launchpad-tile[data-launchpad="mcp"]')?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'MCP servers'`), 5000);
  ok(true, "MCP servers tile opens the MCP modal");
  await closeModalViaEscape();
  await app.evaluate(`document.querySelector('.launchpad-tile[data-launchpad="lsp"]')?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Diagnostics'`), 5000);
  ok(true, "LSP tile opens the Diagnostics (LSP) modal");
  await closeModalViaEscape();

  // 9. 1024x600: launchpad wraps to 2x2 with zero horizontal overflow; Settings fits.
  await metrics(1024, 600);
  await sleep(300);
  const compact = await app.evaluate(`(() => {
    const tiles = [...document.querySelectorAll('.launchpad-tile')];
    const rects = tiles.map((tile) => {
      const rect = tile.getBoundingClientRect();
      return { id: tile.dataset.launchpad, left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), width: Math.round(rect.width) };
    });
    const section = document.querySelector('.new-chat-sections');
    const sectionRect = section.getBoundingClientRect();
    return {
      rects,
      section: { left: Math.round(sectionRect.left), right: Math.round(sectionRect.right), width: Math.round(sectionRect.width) },
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      scrollOverflow: document.querySelector('.chat-scroll').scrollWidth - document.querySelector('.chat-scroll').clientWidth,
    };
  })()`);
  ok(
    compact.rects.length === 4 &&
      compact.rects[0].top === compact.rects[1].top &&
      compact.rects[2].top === compact.rects[3].top &&
      compact.rects[2].top > compact.rects[0].top &&
      compact.rects[0].left === compact.rects[2].left &&
      compact.rects[1].left === compact.rects[3].left,
    "Launchpad wraps to a 2x2 grid at 1024x600: " + JSON.stringify(compact.rects.map((r) => ({ l: r.left, t: r.top }))),
  );
  ok(
    compact.rects.every((rect) => rect.left >= 0 && rect.right <= 1024) &&
      compact.section.left >= 0 &&
      compact.section.right <= 1024 &&
      compact.docOverflow <= 0 &&
      compact.bodyOverflow <= 0 &&
      compact.scrollOverflow <= 1,
    `Launchpad fits 1024x600 with zero horizontal overflow (${compact.docOverflow}/${compact.bodyOverflow}/${compact.scrollOverflow})`,
  );
  await app.evaluate(`document.querySelector('.new-chat-sections')?.scrollIntoView({ block: 'center' })`);
  await clearToasts();
  await sleep(140);
  const shotLaunch1024 = artifactPath("new-chat-launchpad-1024.png");
  await app.screenshot(shotLaunch1024);
  console.log("ARTIFACT", shotLaunch1024);

  await openSettings();
  await clickCategory("extensions");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugins-section'))`), 4000);
  await app.evaluate(`document.querySelector('.plugins-section')?.scrollIntoView({ block: 'start' })`);
  await sleep(160);
  const compactSettings = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-settings').getBoundingClientRect();
    const pane = document.querySelector('#settings-panel-extensions');
    const section = document.querySelector('.plugins-section').getBoundingClientRect();
    const pluginCard = document.querySelector('.plugin-card')?.getBoundingClientRect();
    return {
      modal: { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top), right: Math.round(card.right), bottom: Math.round(card.bottom) },
      paneOverflowX: pane.scrollWidth - pane.clientWidth,
      section: { w: Math.round(section.width), left: Math.round(section.left), right: Math.round(section.right) },
      pluginCard: pluginCard ? { w: Math.round(pluginCard.width), left: Math.round(pluginCard.left), right: Math.round(pluginCard.right) } : null,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(
    compactSettings.modal.w <= 1024 &&
      compactSettings.modal.h <= 600 &&
      compactSettings.modal.left >= 0 &&
      compactSettings.modal.top >= 0 &&
      compactSettings.modal.right <= 1024 + 1 &&
      compactSettings.modal.bottom <= 600 + 1,
    "Settings modal fits 1024x600 with Plugins section: " + JSON.stringify(compactSettings.modal),
  );
  ok(
    compactSettings.paneOverflowX <= 1 &&
      compactSettings.section.right <= compactSettings.modal.right + 1 &&
      compactSettings.pluginCard &&
      compactSettings.pluginCard.right <= compactSettings.modal.right + 1 &&
      compactSettings.docOverflow <= 0,
    "Plugins section and cards fit the 1024x600 pane with no horizontal overflow: " + JSON.stringify(compactSettings),
  );
  await clearToasts();
  await sleep(100);
  const shotSettings1024 = artifactPath("plugins-settings-1024.png");
  await app.screenshot(shotSettings1024);
  console.log("ARTIFACT", shotSettings1024);
  await closeModalViaEscape();

  // 10. Non-Nocturne theme coverage: Forest Terminal recolors launchpad + plugins UI.
  await metrics(1440, 920);
  await sleep(200);
  const themeResult = await app.evaluate(`(async () => {
    const list = await window.piDesktop.themes.list();
    const forest = list.themes.find((theme) => theme.id === 'forest-terminal');
    await window.piDesktop.themes.setActive('forest-terminal');
    return forest ? { bg: forest.tokens.bg, surface: forest.tokens.surface, accent: forest.tokens.accent, accentAlt: forest.tokens.accentAlt, warning: forest.tokens.warning } : null;
  })()`);
  ok(Boolean(themeResult), "Forest Terminal built-in theme exists");
  await waitFor(
    () => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'forest-terminal'`),
    5000,
  );
  await waitFor(
    () => app.evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase() === ${JSON.stringify(themeResult.bg.toLowerCase())}`),
    4000,
  );
  await sleep(180);
  const forestLaunchpad = await app.evaluate(`(() => {
    const root = getComputedStyle(document.documentElement);
    const tile = document.querySelector('.launchpad-tile');
    const cs = getComputedStyle(tile);
    const icon = getComputedStyle(tile.querySelector('.launchpad-tile-icon'));
    return {
      stage: root.getPropertyValue('--stage').trim().toLowerCase(),
      panel: root.getPropertyValue('--panel').trim().toLowerCase(),
      surface: root.getPropertyValue('--surface').trim().toLowerCase(),
      accent: root.getPropertyValue('--accent').trim().toLowerCase(),
      tileBg: cs.backgroundColor,
      tileBorder: cs.borderTopColor,
      iconColor: icon.color,
      tileBgUsesTheme: getComputedStyle(tile).getPropertyValue('--stage').trim().toLowerCase(),
    };
  })()`);
  ok(
    forestLaunchpad.stage === themeResult.bg.toLowerCase() &&
      forestLaunchpad.panel === themeResult.surface.toLowerCase() &&
      forestLaunchpad.accent === themeResult.accent.toLowerCase(),
    "Forest Terminal theme vars apply to the document root: " + JSON.stringify(forestLaunchpad),
  );
  ok(
    forestLaunchpad.tileBg !== launchpad.tileBg &&
      forestLaunchpad.tileBorder !== launchpad.tileBorder &&
      forestLaunchpad.iconColor !== launchpad.iconColor,
    `Launchpad tiles recolor under Forest Terminal (Nocturne ${launchpad.tileBg}/${launchpad.iconColor} → forest ${forestLaunchpad.tileBg}/${forestLaunchpad.iconColor})`,
  );
  ok(forestLaunchpad.tileBgUsesTheme === themeResult.bg.toLowerCase(), "Launchpad inherits the active theme --stage variable");

  await openSettings();
  await clickCategory("extensions");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.plugins-section'))`), 4000);
  await app.evaluate(`document.querySelector('.plugins-section')?.scrollIntoView({ block: 'start' })`);
  await sleep(160);
  const forestPlugins = await app.evaluate(`(() => {
    const section = document.querySelector('.plugins-section');
    const card = document.querySelector('.plugin-card[data-plugin-id="code-ext"]');
    const pill = card?.querySelector('.plugin-pill-code');
    const btn = section.querySelector('.plugins-new-btn');
    const cs = getComputedStyle(section);
    return {
      sectionBg: cs.backgroundColor,
      sectionStageVar: cs.getPropertyValue('--stage').trim().toLowerCase(),
      sectionAccentVar: cs.getPropertyValue('--accent').trim().toLowerCase(),
      sectionWarningVar: cs.getPropertyValue('--warning').trim().toLowerCase(),
      cardBg: getComputedStyle(card).backgroundColor,
      cardBorder: getComputedStyle(card).borderTopColor,
      pillColor: getComputedStyle(pill).color,
      pillBg: getComputedStyle(pill).backgroundColor,
      buttonColor: getComputedStyle(btn).color,
      modalBg: getComputedStyle(document.querySelector('.modal-settings')).backgroundImage,
    };
  })()`);
  ok(
    forestPlugins.sectionStageVar === themeResult.bg.toLowerCase() &&
      forestPlugins.sectionAccentVar === themeResult.accent.toLowerCase() &&
      forestPlugins.sectionWarningVar === themeResult.warning.toLowerCase(),
    "Plugins section inherits Forest Terminal theme variables: " + JSON.stringify({ stage: forestPlugins.sectionStageVar, accent: forestPlugins.sectionAccentVar, warning: forestPlugins.sectionWarningVar }),
  );
  ok(
    forestPlugins.sectionBg !== nocturneColors.sectionBg &&
      forestPlugins.cardBg !== nocturneColors.cardBg &&
      forestPlugins.cardBorder !== nocturneColors.cardBorder &&
      forestPlugins.buttonColor !== nocturneColors.buttonColor,
    `Plugins section/cards recolor under Forest Terminal (card ${nocturneColors.cardBg} → ${forestPlugins.cardBg}, border ${nocturneColors.cardBorder} → ${forestPlugins.cardBorder})`,
  );
  ok(
    forestPlugins.pillColor === nocturneColors.pillColor ? forestPlugins.sectionWarningVar === themeResult.warning.toLowerCase() : true,
    "Code pill uses the theme warning variable (same amber hex in Forest Terminal)",
  );
  await clearToasts();
  await sleep(100);
  const shotForest = artifactPath("plugins-settings-forest-1440.png");
  await app.screenshot(shotForest);
  console.log("ARTIFACT", shotForest);

  // Restore Nocturne and verify the renderer settles back.
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await closeModalViaEscape();

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during Plugins/Launchpad flow: " + JSON.stringify(badConsole.slice(0, 4)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-2000));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    mock?.server?.closeAllConnections?.();
    mock?.server?.close?.();
  } catch {}
  try {
    temp.cleanup();
  } catch {}
  const passed = finish();
  process.exit(passed ? 0 : 1);
}

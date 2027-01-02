/**
 * theme-studio-ui — Theme Studio + Appearance: live theme switching from
 * Settings, custom theme creation with contrast audit/auto-fix/save, apply,
 * delete fallback to Nocturne, preview bar Keep/Discard, responsive layout.
 */
import { chmodSync, existsSync, readFileSync, statSync } from "node:fs";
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
const { ok, finish } = createReporter("theme-studio-ui");
const temp = makeTempEnv("pi-nook-theme-studio-ui-");
const logs = [];
let mock;
let app;

const appConfigDir = path.join(temp.xdg, "pi-nook");
const themesFile = path.join(appConfigDir, "themes.json");
const prefsFile = path.join(appConfigDir, "prefs.json");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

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

async function waitDisk(check, timeout = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // file still being written
    }
    await sleep(60);
  }
  return false;
}

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "99999999-9999-4999-8999-999999999999",
    prefix: "2026-02-11T00-00-00-000Z",
    turns: [{ text: "Theme fixture prompt", replyText: "Theme fixture reply" }],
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

  // Static accessibility/token contract: ThemeStudio fallbacks come from Nocturne token defaults.
  const studioSrc = readFileSync("src/components/ThemeStudio.tsx", "utf8");
  ok(!/#[0-9a-f]{3,8}\b/i.test(studioSrc), "ThemeStudio uses token defaults instead of hardcoded hex fallbacks");
  ok(
    studioSrc.includes("NOCTURNE_TOKEN_DEFAULTS.bg") &&
      studioSrc.includes("NOCTURNE_TOKEN_DEFAULTS.surface") &&
      studioSrc.includes("NOCTURNE_TOKEN_DEFAULTS.accent") &&
      studioSrc.includes("cloneSpec(NOCTURNE_THEME_SPEC)"),
    "ThemeStudio derives new drafts and preview fallbacks from Nocturne token constants",
  );

  // 1. Appearance settings live theme switching.
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 4000);
  await app.evaluate(`document.querySelector('.settings-tab[data-category="appearance"]')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('.settings-tab[data-category="appearance"]')?.getAttribute('aria-selected') === 'true' && !document.querySelector('#settings-panel-appearance')?.hidden`),
    4000,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.appearance-section'))`), 4000);
  const appearance = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-appearance');
    const chips = [...document.querySelectorAll('.appearance-section .settings-theme-chip')].map((el) => ({
      id: el.dataset.themeId,
      text: el.textContent.replace(/\\s+/g, ' ').trim(),
      pressed: el.getAttribute('aria-pressed'),
      active: el.classList.contains('is-active'),
    }));
    return {
      hasSection: Boolean(document.querySelector('.appearance-section')),
      hasOpen: Boolean(document.querySelector('.appearance-open-studio')),
      badge: document.querySelector('.appearance-section .badge')?.textContent?.trim(),
      chips,
      hasFont: Boolean(pane?.querySelector('[data-font-scale="large"]')),
      hasMotion: Boolean(pane?.querySelector('button[aria-label="Reduced motion"]')),
      hasNotifications: Boolean(document.querySelector('#settings-panel-general button[aria-label="Native notifications"]')),
    };
  })()`);
  ok(appearance.hasSection && appearance.hasOpen, "Appearance category shows Appearance section with Theme Studio button");
  ok(appearance.badge === "Nocturne", "active theme badge starts as Nocturne (got " + appearance.badge + ")");
  ok(appearance.chips.length >= 8 && appearance.chips[0].id === "nocturne" && appearance.chips[0].active, "theme library strip renders built-ins with Nocturne active");
  ok(appearance.hasFont && appearance.hasMotion && appearance.hasNotifications, "Appearance preserves font size and reduced motion; General keeps notifications");

  await app.evaluate(`document.querySelector('.appearance-section .settings-theme-chip[data-theme-id="neon-arcade"]')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'neon-arcade'`),
    5000,
  );
  const neonBg = await app.evaluate(`(async () => {
    const list = await window.piDesktop.themes.list();
    return list.themes.find((theme) => theme.id === 'neon-arcade')?.tokens?.bg?.toLowerCase() || '';
  })()`);
  await waitFor(
    () => app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim().toLowerCase() === ${JSON.stringify(neonBg)}`),
    5000,
  );
  ok(Boolean(neonBg) && (await app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim().toLowerCase()`)) === neonBg, "Neon Arcade applies inline theme vars live");
  ok(
    (await app.evaluate(`document.querySelector('.app')?.dataset.themeSource`)) === "builtin",
    "app data-theme-source labels built-in",
  );
  await waitFor(
    () => app.evaluate(`document.querySelector('.appearance-section .badge')?.textContent?.trim() === 'Neon Arcade'`),
    4000,
  );
  ok(true, "Appearance badge updates to the active theme");
  ok(await waitDisk(() => readJson(prefsFile).profiles?.default?.themeId === "neon-arcade"), "active themeId saved per profile in prefs.json");

  await app.evaluate(`document.querySelector('.appearance-section .settings-theme-chip[data-theme-id="nocturne"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await waitFor(() => app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim() === ''`), 4000);
  ok(true, "switching back to Nocturne clears inline overrides");
  ok(await waitDisk(() => readJson(prefsFile).profiles?.default?.themeId === "nocturne"), "Nocturne stored back in profile prefs");

  // 2. Open Theme Studio.
  await app.evaluate(`document.querySelector('.appearance-open-studio')?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Theme Studio'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.theme-studio'))`), 4000);
  const studio = await app.evaluate(`(() => {
    const root = document.querySelector('.theme-studio');
    const card = document.querySelector('.modal-card');
    const rect = card?.getBoundingClientRect();
    const cards = [...document.querySelectorAll('.theme-studio-card')].map((el) => el.dataset.themeId);
    return {
      cards,
      modal: rect ? { w: Math.round(rect.width), h: Math.round(rect.height), top: Math.round(rect.top), left: Math.round(rect.left) } : null,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      nameValue: document.querySelector('.theme-studio-name')?.value,
      auditClass: document.querySelector('.theme-studio-audit')?.className,
    };
  })()`);
  ok(studio.cards.length === 8 && studio.cards[0] === "nocturne", "Theme Studio lists eight built-ins");
  ok(studio.modal && studio.modal.w <= 1440 && studio.modal.h <= 920 && studio.modal.top >= 0 && studio.modal.left >= 0, "Theme Studio modal fits 1440x920: " + JSON.stringify(studio.modal));
  ok(studio.overflow <= 0, "no horizontal page overflow with Theme Studio");
  const accentAria = await app.evaluate(`(() => {
    const labels = [...document.querySelectorAll('.theme-studio-colors input[type="text"]')].map((el) => el.getAttribute('aria-label') || '');
    const seedAccent = document.querySelector('input[aria-label="Accent hex"]');
    const blocks = [...document.querySelectorAll('.theme-studio-block')];
    const seedBlock = blocks.find((block) => (block.querySelector('.theme-studio-block-title')?.textContent || '').trim() === 'Seeds');
    const nookBlock = blocks.find((block) => (block.querySelector('.theme-studio-block-title')?.textContent || '').trim() === 'Nook Palette');
    return {
      accentHexCount: labels.filter((label) => label === 'Accent hex').length,
      seedAccentInSeeds: Boolean(seedBlock && seedAccent && seedBlock.contains(seedAccent)),
      nookAccentLabel: Boolean(nookBlock?.querySelector('input[aria-label="Nook Accent hex"]')),
    };
  })()`);
  ok(accentAria.accentHexCount === 1 && accentAria.seedAccentInSeeds && accentAria.nookAccentLabel, "seed and Nook accent color fields expose distinct accessible names");

  // Invalid seed input wires aria-invalid/describedby to the field error and keeps the global alert.
  const seedAccentBefore = await app.evaluate(`document.querySelector('input[aria-label="Accent hex"]')?.value || ""`);
  await setInput('input[aria-label="Accent hex"]', "#zzzzzz");
  await waitFor(() => app.evaluate(`document.querySelector('input[aria-label="Accent hex"]')?.getAttribute('aria-invalid') === 'true'`), 3000);
  const invalidSeed = await app.evaluate(`(() => {
    const input = document.querySelector('input[aria-label="Accent hex"]');
    const describedBy = input?.getAttribute('aria-describedby') || '';
    const errorEl = describedBy ? document.getElementById(describedBy.split(/\\s+/)[0]) : null;
    return {
      invalid: input?.getAttribute('aria-invalid'),
      classInvalid: Boolean(input?.classList.contains('is-invalid')),
      describedBy,
      fieldError: errorEl?.textContent?.trim() || '',
      fieldRole: errorEl?.getAttribute('role') || '',
      globalError: document.querySelector('.theme-studio-error[role="alert"]')?.textContent?.trim() || '',
    };
  })()`);
  ok(
    invalidSeed.invalid === "true" &&
      invalidSeed.classInvalid &&
      Boolean(invalidSeed.describedBy) &&
      /Enter valid #rrggbb colors/i.test(invalidSeed.fieldError) &&
      invalidSeed.fieldRole === "alert" &&
      /Enter valid #rrggbb colors/i.test(invalidSeed.globalError),
    "invalid seed input exposes field aria-invalid/describedby error and preserves the global seed alert",
  );
  await setInput('input[aria-label="Accent hex"]', seedAccentBefore);
  await waitFor(() => app.evaluate(`!document.querySelector('.theme-studio-hex-input.is-invalid') && !document.querySelector('.theme-studio-error')`), 3000);
  ok(true, "valid seed input clears inline and global seed errors");
  const shot1 = artifactPath("theme-studio-1440x920.png");
  await app.screenshot(shot1);
  console.log("ARTIFACT", shot1);

  // 3. Create a custom theme: fail contrast → save disabled → auto-fix → save.
  await app.evaluate(`document.querySelector('.theme-studio-new')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.theme-studio-name')?.value === 'My Theme'`), 3000);
  await setInput(".theme-studio-name", "Studio E2E");
  await setInput('input[aria-label="Accent hex"]', "#1a2a44");
  await waitFor(() => app.evaluate(`document.querySelector('.theme-studio-audit')?.classList.contains('is-fail')`), 4000);
  const failedState = await app.evaluate(`(() => ({
    saveDisabled: Boolean(document.querySelector('.theme-studio-save')?.disabled),
    failures: document.querySelectorAll('.theme-studio-audit-row').length,
    auditTitle: document.querySelector('.theme-studio-audit-title')?.textContent?.trim(),
    autofix: Boolean(document.querySelector('.theme-studio-autofix')),
  }))()`);
  ok(failedState.saveDisabled, "Save is blocked for an unreadable/low-contrast theme");
  ok(failedState.failures > 0 && failedState.autofix, "audit lists failures and offers Auto-fix");

  await app.evaluate(`document.querySelector('.theme-studio-autofix')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.theme-studio-audit')?.classList.contains('is-pass')`), 4000);
  await waitFor(() => app.evaluate(`!document.querySelector('.theme-studio-save')?.disabled`), 4000);
  const afterFix = await app.evaluate(`(() => ({
    auditTitle: document.querySelector('.theme-studio-audit-title')?.textContent?.trim(),
    accent: document.querySelector('input[aria-label="Accent hex"]')?.value,
    saveDisabled: Boolean(document.querySelector('.theme-studio-save')?.disabled),
  }))()`);
  ok(!afterFix.saveDisabled && /Contrast OK/.test(afterFix.auditTitle), "Auto-fix resolves contrast and enables Save");
  ok(afterFix.accent !== "#1a2a44", "Auto-fix changed the low-contrast accent");

  await app.evaluate(`document.querySelector('.theme-studio-save')?.click()`);
  await waitFor(
    () => app.evaluate(`[...document.querySelectorAll('.theme-studio-card')].some((el) => el.dataset.themeId === 'theme-studio-e2e')`),
    5000,
  );
  ok(await waitDisk(() => existsSync(themesFile) && readJson(themesFile).themes.some((t) => t.id === "theme-studio-e2e" && t.name === "Studio E2E")), "custom theme persisted to themes.json");
  ok((statSync(themesFile).mode & 0o777) === 0o600, "themes.json is 0600");
  const customRecord = readJson(themesFile).themes.find((t) => t.id === "theme-studio-e2e");
  ok(customRecord && customRecord.tokens && customRecord.spec && customRecord.source === "custom", "custom theme stores tokens+spec");
  ok(await waitDisk(() => [...readFileSync(themesFile, "utf8")].length > 0), "themes.json readable");

  // 4. Apply custom theme live.
  await app.evaluate(`document.querySelector('.theme-studio-card[data-theme-id="theme-studio-e2e"] .theme-studio-use')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'theme-studio-e2e'`), 5000);
  await waitFor(() => app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim().length > 0`), 4000);
  ok(
    (await app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim().toLowerCase()`)) === customRecord.tokens.bg.toLowerCase(),
    "custom theme applied live with its own bg token",
  );
  ok(await waitDisk(() => readJson(prefsFile).profiles?.default?.themeId === "theme-studio-e2e"), "custom theme saved as active per profile");
  const shot2 = artifactPath("theme-studio-custom-applied.png");
  await app.screenshot(shot2);
  console.log("ARTIFACT", shot2);

  // 5. Delete custom theme (confirm mocked): falls back to Nocturne.
  await app.evaluate(`window.confirm = () => true; document.querySelector('button[aria-label="Delete theme Studio E2E"]')?.click()`);
  await waitFor(
    () => app.evaluate(`!document.querySelector('.theme-studio-card[data-theme-id="theme-studio-e2e"]')`),
    5000,
  );
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await waitFor(() => app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim() === ''`), 4000);
  ok(await waitDisk(() => readJson(themesFile).themes.every((t) => t.id !== "theme-studio-e2e")), "custom theme removed from themes.json");
  ok(true, "deleting active custom theme falls back to Nocturne");

  // 6. Close studio, test preview bar Keep/Discard flow.
  await app.evaluate(`[...document.querySelectorAll('.theme-studio-footer button')].find((b) => /Close/i.test(b.textContent || ''))?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.theme-studio')`), 4000);
  const previewStarted = await app.evaluate(`(async () => {
    const list = await window.piDesktop.themes.list();
    const theme = list.themes.find((item) => item.id === 'neon-arcade');
    if (!theme) return false;
    window.__nookPreviewAction = window.piDesktop.themes.preview({ theme, timeoutMs: 6000 }).then((res) => res.action);
    return true;
  })()`);
  ok(previewStarted, "preview IPC request started");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.theme-preview-bar'))`), 4000);
  const previewState = await app.evaluate(`(() => ({
    label: document.querySelector('.theme-preview-bar')?.textContent?.replace(/\\s+/g, ' ').trim(),
    previewAttr: document.documentElement.dataset.themePreview || null,
    themeId: document.querySelector('.app')?.dataset.themeId,
    keep: Boolean(document.querySelector('.theme-preview-keep')),
    discard: Boolean(document.querySelector('.theme-preview-discard')),
  }))()`);
  ok(/Previewing/.test(previewState.label || "") && /Neon Arcade/.test(previewState.label || ""), "preview bar shows previewing theme");
  ok(previewState.keep && previewState.discard, "preview bar has Keep and Discard buttons");
  ok(previewState.previewAttr === "true" && previewState.themeId === "neon-arcade", "preview theme applies live while bar is visible");
  await app.evaluate(`document.querySelector('.theme-preview-keep')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.theme-preview-bar')`), 4000);
  const action = await app.evaluate(`window.__nookPreviewAction`);
  ok(action === "keep", "preview Keep resolves the preview promise with keep (got " + action + ")");
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 4000);
  ok(true, "preview bar closes and restores active theme after Keep");

  // 7. 1024x600 layout check.
  await metrics(1024, 600);
  await sleep(150);
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 4000);
  await app.evaluate(`document.querySelector('.settings-tab[data-category="appearance"]')?.click()`);
  await waitFor(
    () => app.evaluate(`document.querySelector('.settings-tab[data-category="appearance"]')?.getAttribute('aria-selected') === 'true' && !document.querySelector('#settings-panel-appearance')?.hidden`),
    4000,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.appearance-open-studio'))`), 4000);
  await app.evaluate(`document.querySelector('.appearance-open-studio')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.theme-studio'))`), 4000);
  const small = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-card')?.getBoundingClientRect();
    const root = document.querySelector('.theme-studio')?.getBoundingClientRect();
    return {
      modal: card ? { w: Math.round(card.width), h: Math.round(card.height), left: Math.round(card.left), top: Math.round(card.top) } : null,
      studio: root ? { w: Math.round(root.width), h: Math.round(root.height) } : null,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(small.modal && small.modal.w <= 1024 && small.modal.h <= 600 && small.modal.left >= 0 && small.modal.top >= 0, "Theme Studio fits 1024x600: " + JSON.stringify(small.modal));
  ok(small.overflow <= 0, "no horizontal overflow at 1024x600");
  const shot3 = artifactPath("theme-studio-1024x600.png");
  await app.screenshot(shot3);
  console.log("ARTIFACT", shot3);

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during Theme Studio flow: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-1600));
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

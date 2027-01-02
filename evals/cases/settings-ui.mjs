/**
 * settings-ui — Settings 3.0: canonical 18-category registry shell, search and
 * deep links, relocated panels, live ADHD/focus/accessibility/density UiPrefs,
 * planned shells, preserved legacy capabilities and 1440x920 / 1024x600 fit.
 */
import { chmodSync, readFileSync } from "node:fs";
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
const { ok, finish } = createReporter("settings-ui");
const temp = makeTempEnv("pi-nook-settings-ui-");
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

const ALL_SECTIONS = [
  "startup", "notifications", "updates",
  "themes", "theme-studio", "nook-style", "density",
  "sessions",
  "ui-language", "locale-packs", "formats",
  "composer", "messages", "context-usage", "behavior",
  "delegation", "permissions-summary", "tools", "loop",
  "list", "triggers", "run-history",
  "defaults", "providers", "routing",
  "mode", "tool-rules", "bash-presets", "sandbox",
  "vault", "env", "backup", "access-vault",
  "memory-docs", "facts", "project-map", "context",
  "skills", "plugins", "mcp", "lsp",
  "browser", "search",
  "workspace", "editor-prefs", "inline-ai",
  "dictation", "stt", "read-aloud",
  "dyslexia", "reading-mode", "motion", "contrast",
  "accounts", "pairing", "audit",
  "data", "diagnostics", "migration", "version",
];

const prefsFile = path.join(temp.xdg, "pi-nook", "prefs.json");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const prefsUi = () => readJson(prefsFile).ui || {};

async function waitDisk(check, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // prefs file still being written
    }
    await sleep(60);
  }
  return false;
}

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

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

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
  await sleep(110);
}

const shot = async (name) => {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
};

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "88888888-8888-4888-8888-888888888888",
    prefix: "2026-02-10T00-00-00-000Z",
    turns: [{ text: "Settings fixture prompt", replyText: "Settings fixture reply" }],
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

  await openSettings();

  // 1. Settings 3.0 shell: registry order, labels, icons, nav scroll, panes, sections.
  const base = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-settings');
    const rect = card.getBoundingClientRect();
    const layout = document.querySelector('.settings-layout');
    const nav = document.querySelector('.settings-nav');
    const tablist = document.querySelector('.settings-tablist');
    const pane = document.querySelector('#settings-panel-general');
    const tabs = [...document.querySelectorAll('.settings-tab')].map((el) => ({
      category: el.dataset.category,
      label: el.textContent.replace(/\\s+/g, ' ').trim(),
      selected: el.getAttribute('aria-selected'),
      role: el.getAttribute('role'),
      controls: el.getAttribute('aria-controls'),
      tabindex: el.getAttribute('tabindex'),
      hasIcon: Boolean(el.querySelector('.settings-tab-icon svg')),
      iconBox: el.querySelector('.settings-tab-icon svg')?.getBoundingClientRect().width || 0,
    }));
    const panes = [...document.querySelectorAll('.settings-pane')].map((el) => ({
      id: el.id,
      role: el.getAttribute('role'),
      labelledby: el.getAttribute('aria-labelledby'),
      hidden: el.hidden,
      display: getComputedStyle(el).display,
      title: el.querySelector('.settings-pane-title')?.textContent?.trim() || '',
      desc: el.querySelector('.settings-pane-desc')?.textContent?.trim() || '',
    }));
    const sections = [...document.querySelectorAll('.settings-pane [data-settings-section]')].map((el) => el.dataset.settingsSection);
    return {
      title: document.querySelector('.modal-title')?.textContent?.trim(),
      subtitle: document.querySelector('.modal-subtitle')?.textContent?.trim(),
      rect: { w: rect.width, h: rect.height, top: rect.top, left: rect.left },
      gridColumns: getComputedStyle(layout).gridTemplateColumns,
      navWidth: nav.getBoundingClientRect().width,
      navOverflowY: getComputedStyle(nav).overflowY,
      navScrolls: nav.scrollHeight > nav.clientHeight + 2,
      navScrollHeight: nav.scrollHeight,
      navClientHeight: nav.clientHeight,
      tablistRole: tablist.getAttribute('role'),
      tablistOrientation: tablist.getAttribute('aria-orientation'),
      paneOverflowY: getComputedStyle(pane).overflowY,
      tabs, panes, sections,
      sectionCount: sections.length,
      uniqueSections: [...new Set(sections)].length,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      searchAria: document.querySelector('.settings-search-input')?.getAttribute('aria-label'),
      searchPlaceholder: document.querySelector('.settings-search-input')?.getAttribute('placeholder'),
    };
  })()`);
  ok(base.title === "Settings" && base.subtitle === "Pi Nook · Nocturne", "Settings modal title/subtitle preserved");
  ok(Math.round(base.rect.w) === 1080 && Math.round(base.rect.h) === 760, `Settings size at 1440x920 is 1080x760 (got ${base.rect.w}x${base.rect.h})`);
  ok(base.navWidth >= 230 && base.navWidth <= 250, `left nav rail is 230-250px (got ${base.navWidth})`);
  ok(base.gridColumns.split(" ").length === 2, `two-column layout (grid: ${base.gridColumns})`);
  ok(base.navOverflowY === "auto" && base.navScrolls, `18-entry nav scrolls cleanly (${base.navScrollHeight}/${base.navClientHeight})`);
  ok(base.tablistRole === "tablist" && base.tablistOrientation === "vertical", "tablist has vertical aria orientation");
  ok(base.searchAria === "Search settings" && base.searchPlaceholder === "Search settings…", "search input has label and placeholder");
  ok(base.tabs.length === 18, `18 categories rendered (got ${base.tabs.length})`);
  ok(
    CATEGORIES.every(([id, label], index) => base.tabs[index]?.category === id && base.tabs[index]?.label === label),
    "category order and labels match registry: " + JSON.stringify(base.tabs.map((t) => t.label)),
  );
  ok(base.tabs.every((tab) => tab.role === "tab" && tab.controls && tab.selected !== null && tab.hasIcon && tab.iconBox > 0), "each tab has role, aria-controls, icon and aria-selected");
  ok(base.tabs.filter((tab) => tab.selected === "true").length === 1 && base.tabs[0].selected === "true", "General tab active by default");
  ok(base.panes.length === 18 && base.panes.every((pane) => pane.role === "tabpanel" && pane.labelledby && pane.id.startsWith("settings-panel-")), "18 labelled tabpanels");
  ok(base.panes.every((pane, index) => pane.title === CATEGORIES[index][1] && pane.desc.length > 8), "every pane has a compact category header and description");
  ok(base.panes.filter((pane) => !pane.hidden).length === 1 && base.panes[0].display === "flex", "only active tabpanel is visible");
  ok(base.paneOverflowY === "auto", "right pane scrolls independently");
  ok(base.sectionCount === 62 && base.uniqueSections >= 60, `all 62 registry sections rendered (${base.uniqueSections} unique / ${base.sectionCount} anchors; notifications/providers repeat across categories)`);
  ok(ALL_SECTIONS.every((id) => base.sections.includes(id)), "every registry section id has a data-settings-section anchor");
  ok(base.docOverflow <= 0 && base.bodyOverflow <= 0, "no horizontal page overflow at 1440x920");
  await shot("settings-v3-general-1440.png");

  // 2. Search: live results, empty state, Escape clears search first, click/arrow/Enter navigation.
  await setInput(".settings-search-input", "theme");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.settings-search-result').length > 1`), 3000);
  const themeSearch = await app.evaluate(`(() => {
    const results = [...document.querySelectorAll('.settings-search-result')].map((el) => ({
      category: el.dataset.searchResultCategory,
      section: el.dataset.searchResultSection,
      categoryText: el.querySelector('.settings-search-result-category')?.textContent?.trim() || '',
      title: el.querySelector('.settings-search-result-title')?.textContent?.trim() || '',
      desc: el.querySelector('.settings-search-result-desc')?.textContent?.trim() || '',
    }));
    return {
      results,
      clear: Boolean(document.querySelector('.settings-search-clear')),
      tabsHidden: !document.querySelector('.settings-tablist'),
    };
  })()`);
  ok(themeSearch.results.length > 1 && themeSearch.results.some((r) => r.category === "appearance"), "search 'theme' returns Appearance matches");
  const themesResult = themeSearch.results.find((r) => r.section === "themes");
  ok(
    Boolean(themesResult) && themesResult.categoryText === "Appearance & Themes" && themesResult.title === "Themes" && themesResult.desc.length > 8,
    "search results show category + section title/description: " + JSON.stringify(themesResult),
  );
  ok(themeSearch.clear && themeSearch.tabsHidden, "search shows clear button and replaces tablist");
  await app.evaluate(`document.querySelector('.settings-search-input')?.focus()`);
  await app.key("Escape", "Escape", 27);
  await waitFor(
    () =>
      app.evaluate(`document.querySelector('.settings-search-input')?.value === '' && Boolean(document.querySelector('.settings-tablist')) && Boolean(document.querySelector('.modal-settings'))`),
    3000,
  );
  ok(true, "Escape clears search first and keeps Settings open");

  await setInput(".settings-search-input", "zzzzzz");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.settings-search-empty'))`), 3000);
  const emptyText = await app.evaluate(`document.querySelector('.settings-search-empty')?.textContent?.trim()`);
  ok(emptyText === "No settings found", "search empty state shows 'No settings found'");
  await app.evaluate(`document.querySelector('.settings-search-clear')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.settings-tablist'))`), 3000);

  const searchQueries = [
    ["theme", "appearance"],
    ["plugins", "extensions"],
    ["language", "language"],
    ["density", "appearance"],
    ["focus", "focus"],
    ["notifications", "general"],
    ["permissions", "permissions"],
    ["about", "about"],
  ];
  let searchesOk = true;
  for (const [query, expectedCategory] of searchQueries) {
    await setInput(".settings-search-input", query);
    await waitFor(
      () => app.evaluate(`[...document.querySelectorAll('.settings-search-result')].some((el) => el.dataset.searchResultCategory === ${JSON.stringify(expectedCategory)})`),
      3000,
    ).catch(() => {
      searchesOk = false;
    });
    await app.evaluate(`document.querySelector('.settings-search-clear')?.click()`);
    await waitFor(() => app.evaluate(`Boolean(document.querySelector('.settings-tablist'))`), 3000);
  }
  ok(searchesOk, "search finds theme, plugins, language, density, focus, notifications, permissions and about");

  // Click result navigates to category + scrolls/focuses section.
  await setInput(".settings-search-input", "plugins");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.settings-search-result[data-search-result-section="plugins"]'))`), 3000);
  await shot("settings-v3-search-1440.png");
  await app.evaluate(`document.querySelector('.settings-search-result[data-search-result-section="plugins"]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const tab = document.querySelector('.settings-tab[data-category="extensions"]');
        const pane = document.querySelector('#settings-panel-extensions');
        const section = document.querySelector('.plugins-section');
        return tab?.getAttribute('aria-selected') === 'true' && pane && !pane.hidden && document.activeElement === section && pane.scrollTop > 0;
      })()`),
    5000,
  );
  ok(true, "clicking a search result opens Extensions, scrolls and focuses the Plugins section");

  // Arrow + Enter navigation to a section result.
  await setInput(".settings-search-input", "word wrap");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.settings-search-result').length > 0`), 3000);
  await app.evaluate(`document.querySelector('.settings-search-input')?.focus()`);
  await app.key("ArrowDown", "ArrowDown", 40);
  const arrowState = await app.evaluate(`(() => {
    const active = document.querySelector('.settings-search-result.is-active');
    return {
      category: active?.dataset.searchResultCategory,
      section: active?.dataset.searchResultSection,
      selected: active?.getAttribute('aria-selected'),
      query: document.querySelector('.settings-search-input')?.value,
    };
  })()`);
  ok(
    arrowState.category === "editor" && arrowState.section === "editor-prefs" && arrowState.selected === "true" && arrowState.query === "word wrap",
    "ArrowDown highlights the editor-prefs section result: " + JSON.stringify(arrowState),
  );
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const tab = document.querySelector('.settings-tab[data-category="editor"]');
        const pane = document.querySelector('#settings-panel-editor');
        const section = document.querySelector('#settings-panel-editor [data-settings-section="editor-prefs"]');
        return tab?.getAttribute('aria-selected') === 'true' && pane && !pane.hidden && document.activeElement === section && document.querySelector('.settings-search-input')?.value === '';
      })()`),
    5000,
  );
  ok(true, "ArrowDown + Enter opens Editor and focuses the Editor Preferences section");

  // 3. General: startup info, notifications toggle + persistence, updates links.
  await clickCategory("general");
  const general = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-general');
    const text = pane?.innerText || '';
    const buttons = [...pane.querySelectorAll('button')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim());
    return { text, buttons, appVersion: pane?.querySelector('[data-app-version]')?.textContent?.trim() || '' };
  })()`);
  ok(/Startup/i.test(general.text) && /Workspace/i.test(general.text) && /Session/i.test(general.text), "General shows startup app/session/workspace info");
  ok(/^v\d+\.\d+\.\d+/.test(general.appVersion), "General shows application version: " + general.appVersion);
  ok(/Notifications/i.test(general.text) && /Updates/i.test(general.text), "General shows Notifications and Updates sections");
  ok(general.buttons.some((b) => b.includes("pi.dev")) && general.buttons.some((b) => b.includes("GitHub")), "General updates exposes pi.dev and GitHub links");

  const notifBefore = await app.evaluate(`document.querySelector('button[role="switch"][aria-label="Native notifications"]')?.getAttribute('aria-checked')`);
  await app.evaluate(`document.querySelector('button[aria-label="Native notifications"]')?.click()`);
  await sleep(100);
  const notifAfter = await app.evaluate(`document.querySelector('button[role="switch"][aria-label="Native notifications"]')?.getAttribute('aria-checked')`);
  ok(notifBefore === "true" && notifAfter === "false", `native notifications switch flips (${notifBefore} -> ${notifAfter})`);
  ok(await waitDisk(() => prefsUi().notifications === false), "native notifications persisted to prefs.json ui.notifications=false");
  await app.evaluate(`document.querySelector('button[aria-label="Native notifications"]')?.click()`);
  ok(await waitDisk(() => prefsUi().notifications === true), "native notifications restored to true");

  // 4. Appearance: AppearanceSettings preserved + density live + Nook colors link.
  await clickCategory("appearance");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.appearance-section'))`), 4000);
  const appearance = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-appearance');
    const chips = [...document.querySelectorAll('.appearance-section .settings-theme-chip')].map((el) => ({
      id: el.dataset.themeId,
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
      hasDensity: Boolean(pane?.querySelector('[data-density-option="compact"]')) && Boolean(pane?.querySelector('[data-density-option="comfortable"]')) && Boolean(pane?.querySelector('[data-density-option="spacious"]')),
      hasNook: [...pane.querySelectorAll('button')].some((el) => /Nook colors/i.test(el.textContent || '')),
    };
  })()`);
  ok(appearance.hasSection && appearance.hasOpen && appearance.badge === "Nocturne", "Appearance keeps AppearanceSettings with Nocturne badge and Theme Studio button");
  ok(appearance.chips.length >= 8 && appearance.chips[0].id === "nocturne" && appearance.chips[0].active, "theme library strip renders built-ins with Nocturne active");
  ok(appearance.hasFont && appearance.hasMotion, "Appearance keeps font size and reduced motion controls");
  ok(appearance.hasDensity && appearance.hasNook, "Appearance has density controls and Nook colors link");
  await shot("settings-v3-appearance-1440.png");

  // Density live apply: comfortable -> compact -> spacious.
  const gapComfortable = await app.evaluate(`getComputedStyle(document.querySelector('#settings-panel-appearance')).rowGap`);
  const padComfortable = await app.evaluate(`getComputedStyle(document.querySelector('#settings-panel-appearance')).paddingTop`);
  await app.evaluate(`document.querySelector('#settings-panel-appearance [data-density-option="compact"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.density === 'compact' && document.documentElement.dataset.density === 'compact'`), 3000);
  const compactStyles = await app.evaluate(`(() => ({
    gap: getComputedStyle(document.querySelector('#settings-panel-appearance')).rowGap,
    padding: getComputedStyle(document.querySelector('#settings-panel-appearance')).paddingTop,
    sectionPad: getComputedStyle(document.querySelector('#settings-panel-appearance .settings-section')).paddingTop,
    pressed: document.querySelector('#settings-panel-appearance [data-density-option="compact"]')?.getAttribute('aria-pressed'),
  }))()`);
  ok(compactStyles.pressed === "true" && compactStyles.gap !== gapComfortable && compactStyles.padding !== padComfortable, `compact density changes Settings spacing (${gapComfortable}/${padComfortable} -> ${compactStyles.gap}/${compactStyles.padding})`);
  ok(await waitDisk(() => prefsUi().density === "compact"), "density compact persisted to prefs.json");

  await app.evaluate(`document.querySelector('#settings-panel-appearance [data-density-option="spacious"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.density === 'spacious' && document.documentElement.dataset.density === 'spacious'`), 3000);
  const spaciousGap = await app.evaluate(`getComputedStyle(document.querySelector('#settings-panel-appearance')).rowGap`);
  ok(parseFloat(spaciousGap) > parseFloat(compactStyles.gap) && parseFloat(spaciousGap) > parseFloat(gapComfortable), `spacious density increases Settings spacing (${spaciousGap})`);
  ok(await waitDisk(() => prefsUi().density === "spacious"), "density spacious persisted to prefs.json");
  // Leave compact so Focus -> Calm defaults can restore comfortable.
  await app.evaluate(`document.querySelector('#settings-panel-appearance [data-density-option="compact"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.density === 'compact'`), 3000);

  // Nook colors opens Profiles modal with back-stack.
  await app.evaluate(`[...document.querySelectorAll('#settings-panel-appearance button')].find((el) => /Nook colors/i.test(el.textContent || ''))?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Agent Profiles'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-back-btn'))`), 3000);
  await app.evaluate(`document.querySelector('.modal-back-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.settings-tab[data-category="appearance"]')?.getAttribute('aria-selected') === 'true'`), 4000);
  ok(true, "Nook colors opens Agent Profiles and Back returns to Settings → Appearance");

  // Font size + reduced motion live in Appearance (synced with UiPrefs).
  await app.evaluate(`document.querySelector('#settings-panel-appearance [data-font-scale="large"]')?.click()`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.fontScale === 'large' && document.querySelector('.app') !== null`), 3000);
  ok(await waitDisk(() => prefsUi().fontScale === "large"), "font size large persisted to prefs.json ui.fontScale");
  await app.evaluate(`document.querySelector('#settings-panel-appearance [data-font-scale="medium"]')?.click()`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.fontScale === 'medium'`), 3000);
  await app.evaluate(`document.querySelector('#settings-panel-appearance button[aria-label="Reduced motion"]')?.click()`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.reducedMotion === 'true'`), 3000);
  ok(await waitDisk(() => prefsUi().reducedMotion === true), "reduced motion toggle persisted to prefs.json");
  await app.evaluate(`document.querySelector('#settings-panel-appearance button[aria-label="Reduced motion"]')?.click()`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.reducedMotion === 'false'`), 3000);

  // 5. Focus: Focus Sessions HUD/Open + focus mode live (offline/outline/dim), launchpad, quiet notifications, calm defaults; no Next Action controls.
  await clickCategory("focus");
  const focusPane = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-focus');
    const sessions = pane?.querySelector('[data-settings-section="sessions"]');
    return {
      planned: Boolean(pane?.querySelector('.settings-planned')),
      hasNextSection: Boolean(pane?.querySelector('[data-settings-section="next-action"]')),
      hasNextToggle: Boolean(pane?.querySelector('[data-focus-next-action-toggle]')),
      hasBusyToggle: Boolean(pane?.querySelector('[data-focus-busy-toggle]')),
      hasNextText: /Next Action/i.test(pane?.innerText || ''),
      hasHud: Boolean(sessions?.querySelector('.focus-settings-hud .focus-hud')),
      hasOpen: Boolean(sessions?.querySelector('.focus-settings-open')),
      hasFocusMode: Boolean(pane?.querySelector('[data-focus-mode-option="off"]') && pane?.querySelector('[data-focus-mode-option="outline"]') && pane?.querySelector('[data-focus-mode-option="dim"]')),
      hasLaunchpad: Boolean(pane?.querySelector('button[aria-label="Launchpad visibility"]')),
      hasQuiet: Boolean(pane?.querySelector('button[aria-label="Quiet notifications"]')),
      hasCalm: [...pane.querySelectorAll('button')].some((el) => /Calm defaults/i.test(el.textContent || '')),
    };
  })()`);
  ok(!focusPane.planned && !focusPane.hasNextSection && !focusPane.hasNextToggle && !focusPane.hasBusyToggle && !focusPane.hasNextText, "Focus has no Next Action section, toggles or copy");
  ok(focusPane.hasHud && focusPane.hasOpen, "Focus Sessions section exposes the session HUD and Open Focus Coach");
  ok(focusPane.hasFocusMode && focusPane.hasLaunchpad && focusPane.hasQuiet && focusPane.hasCalm, "Focus exposes focus mode, launchpad, quiet notifications and Calm defaults");
  await shot("settings-v3-focus-1440.png");

  // Outline focus mode.
  await app.evaluate(`document.querySelector('.settings-search-input')?.focus()`);
  const outlineOff = await app.evaluate(`(() => {
    const cs = getComputedStyle(document.querySelector('.settings-search-input'));
    return { style: cs.outlineStyle, width: cs.outlineWidth, offset: cs.outlineOffset, color: cs.outlineColor };
  })()`);
  await app.evaluate(`document.querySelector('#settings-panel-focus [data-focus-mode-option="outline"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.focusMode === 'outline' && document.documentElement.dataset.focusMode === 'outline'`), 3000);
  await app.evaluate(`document.querySelector('.settings-search-input')?.focus()`);
  const outlineOn = await app.evaluate(`(() => {
    const cs = getComputedStyle(document.querySelector('.settings-search-input'));
    return {
      style: cs.outlineStyle, width: cs.outlineWidth, offset: cs.outlineOffset, color: cs.outlineColor,
      accentStrong: getComputedStyle(document.querySelector('.app')).getPropertyValue('--accent-strong').trim(),
      match: document.querySelector('.settings-search-input')?.matches(':focus-visible'),
    };
  })()`);
  ok(outlineOn.style === "solid" && outlineOn.width === "2px" && outlineOn.offset === "1px" && outlineOn.color !== outlineOff.color, `focus mode outline paints a strong accent outline on focus-visible (${outlineOff.style}/${outlineOff.color} -> ${outlineOn.style}/${outlineOn.width}/${outlineOn.offset}/${outlineOn.color})`);
  ok(await waitDisk(() => prefsUi().focusMode === "outline"), "focusMode outline persisted to prefs.json");

  // Launchpad visibility toggle.
  await app.evaluate(`document.querySelector('#settings-panel-focus button[aria-label="Launchpad visibility"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('#settings-panel-focus button[role="switch"][aria-label="Launchpad visibility"]')?.getAttribute('aria-checked') === 'false'`), 3000);
  ok(await waitDisk(() => prefsUi().showNewChatSections === false), "launchpad visibility persisted to prefs.json");
  await app.evaluate(`document.querySelector('#settings-panel-focus button[aria-label="Launchpad visibility"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('#settings-panel-focus button[role="switch"][aria-label="Launchpad visibility"]')?.getAttribute('aria-checked') === 'true'`), 3000);

  // Quiet notifications syncs General toggle.
  await app.evaluate(`document.querySelector('#settings-panel-focus button[aria-label="Quiet notifications"]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`document.querySelector('#settings-panel-focus button[role="switch"][aria-label="Quiet notifications"]')?.getAttribute('aria-checked') === 'false' && document.querySelector('#settings-panel-general button[role="switch"][aria-label="Native notifications"]')?.getAttribute('aria-checked') === 'false'`),
    3000,
  );
  ok(await waitDisk(() => prefsUi().notifications === false), "quiet notifications and General toggle stay synced and persisted");
  await app.evaluate(`document.querySelector('#settings-panel-focus button[aria-label="Quiet notifications"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('#settings-panel-general button[role="switch"][aria-label="Native notifications"]')?.getAttribute('aria-checked') === 'true'`), 3000);

  // Calm defaults resets focusMode + density (compact -> comfortable).
  await app.evaluate(`[...document.querySelectorAll('#settings-panel-focus button')].find((el) => /Calm defaults/i.test(el.textContent || ''))?.click()`);
  await waitFor(
    () =>
      app.evaluate(`document.querySelector('.app')?.dataset.focusMode === 'off' && document.querySelector('.app')?.dataset.density === 'comfortable' && document.documentElement.dataset.focusMode === 'off'`),
    3000,
  );
  ok(await waitDisk(() => prefsUi().focusMode === "off" && prefsUi().density === "comfortable"), "Calm defaults resets focus mode and density in prefs.json");

  // Dim focus mode tones down non-essential chrome.
  await app.evaluate(`document.querySelector('#settings-panel-focus [data-focus-mode-option="dim"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.focusMode === 'dim'`), 3000);
  const dimOpacity = await app.evaluate(`getComputedStyle(document.querySelector('.sidebar')).opacity`);
  ok(parseFloat(dimOpacity) < 1, `dim focus mode tones down sidebar opacity (${dimOpacity})`);
  await app.evaluate(`document.querySelector('#settings-panel-focus [data-focus-mode-option="off"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.focusMode === 'off'`), 3000);
  const offOpacity = await app.evaluate(`getComputedStyle(document.querySelector('.sidebar')).opacity`);
  ok(parseFloat(offOpacity) === 1, `focus mode off restores chrome opacity (${offOpacity})`);

  // 6. Language pane keeps LanguageSettings.
  await clickCategory("language");
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const pane = document.querySelector('#settings-panel-language');
        const section = pane?.querySelector('.language-section');
        return Boolean(section) && !pane.hidden && section.getBoundingClientRect().height > 0;
      })()`),
    4000,
  );
  const language = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-language');
    const section = pane?.querySelector('.language-section');
    return {
      title: section?.querySelector('.settings-section-title')?.textContent?.trim(),
      select: Boolean(pane?.querySelector('[data-language-select="true"]')),
      hasNew: Boolean(pane?.querySelector('.language-new-pack')),
      nativeSelects: document.querySelectorAll('select, option').length,
      plannedFormats: Boolean(pane?.querySelector('[data-settings-section="formats"].settings-planned')),
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
    };
  })()`);
  ok(language.title === "Language & Region" && language.select && language.hasNew, "Language pane keeps LanguageSettings with HarnessSelect and custom packs");
  ok(language.nativeSelects === 0, "Settings renders zero native select/option controls");
  ok(language.plannedFormats && ["ui-language", "locale-packs", "formats"].every((id) => language.sections.includes(id)), "Language pane anchors ui-language, locale-packs and planned Formats");

  // 7. Chat: launchpad toggle, Context Breakdown action, behavior info.
  await clickCategory("chat");
  const chat = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-chat');
    return {
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      hasLaunchpad: Boolean(pane?.querySelector('button[aria-label="Launchpad visibility"]')),
      hasContext: [...(pane?.querySelectorAll('button') || [])].some((el) => /Open Context Breakdown/i.test(el.textContent || '')),
    };
  })()`);
  ok(["composer", "messages", "context-usage", "behavior"].every((id) => chat.sections.includes(id)), "Chat anchors composer, messages, context-usage and behavior");
  ok(chat.hasLaunchpad && chat.hasContext, "Chat exposes launchpad toggle and Open Context Breakdown");
  await app.evaluate(`[...document.querySelectorAll('#settings-panel-chat button')].find((el) => /Open Context Breakdown/i.test(el.textContent || ''))?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Context'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.context-breakdown'))`), 8000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-back-btn'))`), 3000);
  await app.evaluate(`document.querySelector('.modal-back-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.settings-tab[data-category="chat"]')?.getAttribute('aria-selected') === 'true'`), 4000);
  ok(true, "Open Context Breakdown opens the Context modal and Back returns to Chat");

  // 8. Agent: permission summary + links.
  await clickCategory("agent");
  await waitFor(
    () => app.evaluate(`['Smart ask', 'Always ask', 'Never ask'].includes(document.querySelector('[data-agent-permission-mode]')?.textContent?.trim() || '')`),
    4000,
  );
  const agent = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-agent');
    return {
      perm: pane?.querySelector('[data-agent-permission-mode]')?.textContent?.trim(),
      sandbox: pane?.querySelector('[data-agent-sandbox-mode]')?.textContent?.trim(),
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      buttons: [...(pane?.querySelectorAll('button') || [])].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
    };
  })()`);
  ok(["delegation", "permissions-summary", "tools", "loop"].every((id) => agent.sections.includes(id)), "Agent anchors delegation, permissions-summary, tools and loop");
  ok(Boolean(agent.perm) && Boolean(agent.sandbox), `Agent shows permission snapshot (${agent.perm}/${agent.sandbox})`);
  ok(agent.buttons.some((b) => b.includes("Open Swarm panel")) && agent.buttons.some((b) => b.includes("Open skills")) && agent.buttons.some((b) => b.includes("Open MCP")), "Agent exposes Swarm, skills and MCP links");
  await app.evaluate(`document.querySelector('#settings-panel-agent .settings-goto-permissions')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.settings-tab[data-category="permissions"]')?.getAttribute('aria-selected') === 'true' && Boolean(document.querySelector('#settings-panel-permissions .permissions-settings'))`), 4000);
  ok(true, "Configure permissions navigates to Permissions category");

  // 9. Permissions panel preserved.
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('#settings-panel-permissions .permissions-settings .perm-section'))`), 6000);
  const permissions = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-permissions');
    const sections = [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection);
    return {
      sections,
      hasFooter: Boolean(pane?.querySelector('.perm-footer')),
      hasMode: Boolean(pane?.querySelector('[data-perm-section="mode"]')),
      hasSave: Boolean(pane?.querySelector('.perm-save-btn')),
      hasReset: Boolean(pane?.querySelector('.perm-reset-btn')),
    };
  })()`);
  ok(permissions.hasFooter && permissions.hasMode && permissions.hasSave && permissions.hasReset, "PermissionsSettings preserved with footer, save and reset");
  ok(["mode", "tool-rules", "bash-presets", "sandbox"].every((id) => permissions.sections.includes(id)), "Permissions sections anchor registry ids");

  // 10. Routines, Secrets and Remote are real; Voice remains a planned shell.
  const plannedCheck = async (category, expectedIds, notePattern) => {
    await clickCategory(category);
    return app.evaluate(`(() => {
      const pane = document.querySelector('#settings-panel-${category}');
      const planned = [...(pane?.querySelectorAll('.settings-planned') || [])].map((el) => ({
        id: el.dataset.settingsSection,
        pill: el.querySelector('.settings-planned-pill')?.textContent?.trim() || '',
        note: el.querySelector('.settings-planned-note')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
        shell: el.classList.contains('settings-shell'),
      }));
      return {
        planned,
        controls: pane?.querySelectorAll('button, input, [role="switch"], .toggle').length || 0,
        text: pane?.innerText || '',
      };
    })()`).then((info) => {
      const ids = info.planned.map((p) => p.id);
      return (
        expectedIds.every((id) => ids.includes(id)) &&
        info.planned.every((p) => p.shell && p.pill === "Planned") &&
        info.planned.some((p) => notePattern.test(p.note)) &&
        info.controls === 0
      );
    });
  };
  await clickCategory("routines");
  const routinesUi = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-routines');
    return {
      planned: pane?.querySelectorAll('.settings-planned').length || 0,
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      hero: Boolean(pane?.querySelector('.routines-hero')),
      create: Boolean(pane?.querySelector('.routines-create')),
      history: Boolean(pane?.querySelector('.routines-history-toolbar')),
      nativeSelects: pane?.querySelectorAll('select').length || 0,
      text: pane?.innerText || '',
    };
  })()`);
  ok(routinesUi.planned === 0 && routinesUi.hero && routinesUi.create, "Routines renders the real RoutinesSettings UI, not planned shells");
  ok(["list", "triggers", "run-history"].every((id) => routinesUi.sections.includes(id)), "Routines keeps list/triggers/run-history registry anchors");
  ok(routinesUi.nativeSelects === 0 && routinesUi.history && /Safe, local-first automations/i.test(routinesUi.text) && /No routines yet/i.test(routinesUi.text), "Routines security hero + empty state with zero native selects");
  await clickCategory("secrets");
  const secrets = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-secrets');
    return {
      planned: pane?.querySelectorAll('.settings-planned').length || 0,
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      hero: Boolean(pane?.querySelector('.vault-hero')),
      backup: Boolean(pane?.querySelector('.vault-backup-card')),
      securityNote: pane?.querySelector('.vault-hero-desc')?.textContent?.trim() || '',
      nativeSelects: pane?.querySelectorAll('select').length || 0,
      controls: pane?.querySelectorAll('button, input').length || 0,
    };
  })()`);
  ok(secrets.planned === 0 && secrets.hero && secrets.backup, "Secrets renders the real SecretsVaultSettings UI, not planned shells");
  ok(["vault", "env", "backup"].every((id) => secrets.sections.includes(id)), "Secrets keeps vault/env/backup registry anchors");
  ok(secrets.nativeSelects === 0 && secrets.controls > 5 && /safeStorage/i.test(secrets.securityNote) && /write-only/i.test(secrets.securityNote), "Secrets security hero states main-process safeStorage + write-only with live controls and zero native selects");
  await clickCategory("voice");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('#settings-panel-voice .voice-settings'))`), 6000);
  const voiceUi = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-voice');
    const settings = pane?.querySelector('.voice-settings');
    const text = pane?.innerText || '';
    return {
      planned: pane?.querySelectorAll('.settings-planned').length || 0,
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      hero: Boolean(pane?.querySelector('.voice-hero')),
      cards: [...(pane?.querySelectorAll('.voice-provider-card') || [])].map((el) => el.dataset.provider),
      privacy: pane?.querySelector('.voice-privacy-note')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      nativeSelects: pane?.querySelectorAll('select').length || 0,
      autoSend: settings?.dataset.autoSend || '',
      hasApiKey: /api[_ ]?key/i.test([...pane?.querySelectorAll('.voice-field-label, .voice-input') || []].map((el) => (el.textContent || '') + ' ' + (el.getAttribute('placeholder') || '') + ' ' + (el.id || '')).join(' ')),
      hasOpenAi: /openai/i.test(text),
    };
  })()`);
  ok(voiceUi.planned === 0 && voiceUi.hero && voiceUi.cards.includes("telegram-tinyasr") && voiceUi.cards.includes("whisper-cpp"), "Voice renders real local-only VoiceSettings (TinyASR + whisper.cpp), not planned shells");
  ok(["dictation", "stt", "read-aloud"].every((id) => voiceUi.sections.includes(id)), "Voice keeps dictation/stt/read-aloud registry anchors");
  ok(/Audio is processed locally/.test(voiceUi.privacy) && /audio and transcripts are never uploaded, logged or stored/.test(voiceUi.privacy), "Voice shows local-only privacy note");
  ok(voiceUi.autoSend === "false", "Voice auto-send defaults OFF");
  ok(voiceUi.nativeSelects === 0 && !voiceUi.hasApiKey && !voiceUi.hasOpenAi, "Voice has zero native selects and no API key / OpenAI fields");
  await clickCategory("remote");
  await waitFor(() => app.evaluate(`document.querySelectorAll('#settings-panel-remote .remote-adapter-card').length === 4`), 4000).catch(() => {});
  const remote = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-remote');
    return {
      text: pane?.innerText || '',
      planned: [...(pane?.querySelectorAll('.settings-planned') || [])].map((el) => el.dataset.settingsSection),
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      hero: Boolean(pane?.querySelector('.remote-hero')),
      cards: pane?.querySelectorAll('.remote-card').length || 0,
      adapters: [...(pane?.querySelectorAll('.remote-adapter-card') || [])].map((el) => el.dataset.platform),
      master: pane?.querySelector('[data-remote-master-toggle]')?.getAttribute('aria-checked'),
      approvals: pane?.querySelector('[data-remote-approvals-toggle]')?.getAttribute('aria-checked'),
      warning: pane?.querySelector('[data-remote-approvals-warning]')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      nativeSelects: pane?.querySelectorAll('select').length || 0,
      controls: pane?.querySelectorAll('button, input').length || 0,
    };
  })()`);
  ok(remote.hero && remote.cards >= 5 && remote.planned.length === 0, `Remote renders the real security UI, not planned shells (cards=${remote.cards})`);
  ok(remote.adapters.join(",") === "telegram,matrix,mattermost,wecom", "Remote shows Telegram, Matrix, Mattermost and WeCom adapter cards: " + remote.adapters.join(","));
  ok(remote.master === "false" && remote.approvals === "false" && /keep off unless you trust every paired chat/.test(remote.warning), "Remote defaults off and approvals off with strong warning");
  ok(["accounts", "pairing", "audit"].every((id) => remote.sections.includes(id)), "Remote keeps accounts/pairing/audit registry anchors");
  ok(remote.controls > 10 && remote.nativeSelects === 0, "Remote has live controls and zero native selects");

  // 11. Models & Providers keeps default model + Provider hub.
  await clickCategory("models");
  const modelsInfo = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-models');
    return {
      text: pane?.innerText || '',
      buttons: [...pane.querySelectorAll('button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim()),
      planned: [...(pane?.querySelectorAll('.settings-planned') || [])].map((el) => el.dataset.settingsSection),
      routingLive: Boolean(pane?.querySelector('[data-settings-section="routing"] .model-router-settings')),
    };
  })()`);
  ok(/Active model/i.test(modelsInfo.text) && modelsInfo.text.includes("mock-model"), "Models shows active model: " + modelsInfo.text.replace(/\s+/g, " ").slice(0, 100));
  ok(modelsInfo.buttons.some((label) => label.includes("Providers")) && modelsInfo.buttons.some((label) => label.includes("Switch model")), "Models keeps Providers and Switch model actions");
  ok(modelsInfo.routingLive && modelsInfo.planned.length === 0, "Models renders live Model Router & Usage Guard settings instead of a planned routing shell");
  await app.evaluate(`[...document.querySelectorAll('#settings-panel-models button')].find((b) => b.textContent.includes('Providers'))?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Providers & Models'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-back-btn'))`), 4000);
  await app.evaluate(`document.querySelector('.modal-back-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.settings-tab[data-category="models"]')?.getAttribute('aria-selected') === 'true'`), 4000);
  ok(true, "Providers opens from Models and Back returns to Settings → Models");

  // 12. Memory actions.
  await clickCategory("memory");
  const memory = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-memory');
    return {
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      text: pane?.innerText || '',
      buttons: [...(pane?.querySelectorAll('button') || [])].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
    };
  })()`);
  ok(["memory-docs", "facts", "project-map", "context"].every((id) => memory.sections.includes(id)), "Memory anchors memory-docs, facts, project-map and context");
  ok(/PROJECT-MAP\.md/.test(memory.text) && /AGENTS\.md/.test(memory.text), "Memory explains PROJECT-MAP.md and AGENTS.md");
  ok(memory.buttons.some((b) => b.includes("Open Memory")) && memory.buttons.some((b) => b.includes("Open Context Breakdown")), "Memory exposes Open Memory and Context Breakdown actions");
  await app.evaluate(`[...document.querySelectorAll('#settings-panel-memory button')].find((b) => b.textContent.includes('Open Memory'))?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Memory'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-back-btn'))`), 4000);
  await app.evaluate(`document.querySelector('.modal-back-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.settings-tab[data-category="memory"]')?.getAttribute('aria-selected') === 'true'`), 4000);
  ok(true, "Open Memory opens the Memory modal and Back returns to Memory category");

  // 13. Extensions is the canonical Plugins home + Skills/MCP/LSP rows.
  await clickCategory("extensions");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('#settings-panel-extensions .plugins-section'))`), 5000);
  await app.evaluate(`document.querySelector('#settings-panel-extensions .plugins-section')?.scrollIntoView({ block: 'start' })`);
  await sleep(140);
  const extensions = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-extensions');
    const section = pane?.querySelector('.plugins-section');
    const buttons = [...(pane?.querySelectorAll('button') || [])].map((el) => el.textContent.replace(/\\s+/g, ' ').trim());
    return {
      inPane: Boolean(section),
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      pluginsTitle: section?.querySelector('.settings-section-title')?.textContent?.trim(),
      buttons,
      nativeSelects: document.querySelectorAll('select, option').length,
    };
  })()`);
  ok(extensions.inPane && extensions.pluginsTitle === "Plugins", "Extensions renders the canonical Plugins section");
  ok(["skills", "plugins", "mcp", "lsp"].every((id) => extensions.sections.includes(id)), "Extensions anchors skills, plugins, mcp and lsp");
  ok(
    extensions.buttons.some((b) => b.includes("Open MCP")) &&
      extensions.buttons.some((b) => b.includes("Open diagnostics")) &&
      extensions.buttons.some((b) => b.includes("Open skills")),
    "Extensions exposes Open skills, Open MCP and Open diagnostics",
  );
  ok(extensions.nativeSelects === 0, "Extensions renders zero native select controls");
  await shot("settings-v3-extensions-1440.png");
  await app.evaluate(`[...document.querySelectorAll('#settings-panel-extensions button')].find((b) => b.textContent.includes('Open MCP'))?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'MCP servers'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-back-btn'))`), 4000);
  await app.evaluate(`document.querySelector('.modal-back-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.settings-tab[data-category="extensions"]')?.getAttribute('aria-selected') === 'true'`), 4000);
  ok(true, "Extensions MCP back-stack returns to Extensions category");

  // 14. Integrations: BrowserSettingsSection + provider hub + provider picker contract.
  await clickCategory("integrations");
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const section = document.querySelector('.browser-settings-section');
        if (!section) return false;
        const rect = section.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })()`),
    5000,
  );
  const integrationsInfo = await app.evaluate(`(() => {
    const section = document.querySelector('.browser-settings-section');
    const pane = document.querySelector('#settings-panel-integrations');
    const text = section?.innerText || '';
    return {
      text,
      buttons: [...pane.querySelectorAll('button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim()),
      sections: [...pane.querySelectorAll('[data-settings-section]')].map((el) => el.dataset.settingsSection),
    };
  })()`);
  ok(/Search & Browser/i.test(integrationsInfo.text), "Integrations shows Search & Browser section");
  ok(integrationsInfo.text.includes("SearXNG") && integrationsInfo.text.includes("DuckDuckGo"), "Search provider rows preserved");
  ok(integrationsInfo.buttons.some((b) => b.includes("Open Provider Hub")), "Integrations exposes Provider Hub link");
  ok(["providers", "browser", "search"].every((id) => integrationsInfo.sections.includes(id)), "Integrations anchors providers, browser and search");

  await app.evaluate(`document.querySelector('.browser-settings-select')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.harness-select-menu'))`), 3000);
  const providerPicker = await app.evaluate(`(() => {
    const trigger = document.querySelector('.browser-settings-select');
    const menu = document.querySelector('.harness-select-menu');
    const rect = menu?.getBoundingClientRect();
    return {
      triggerRole: trigger?.getAttribute('role'),
      expanded: trigger?.getAttribute('aria-expanded'),
      haspopup: trigger?.getAttribute('aria-haspopup'),
      controls: trigger?.getAttribute('aria-controls'),
      menuId: menu?.id,
      menuRole: menu?.getAttribute('role'),
      menuLabel: menu?.getAttribute('aria-label'),
      options: [...(menu?.querySelectorAll('[role="option"]') || [])].map((el) => ({
        value: el.dataset.value,
        label: el.querySelector('.harness-select-option-label')?.textContent || '',
        selected: el.getAttribute('aria-selected'),
      })),
      rect: rect ? { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom } : null,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  })()`);
  ok(
    providerPicker.triggerRole === "combobox" &&
      providerPicker.expanded === "true" &&
      providerPicker.haspopup === "listbox" &&
      providerPicker.controls === providerPicker.menuId &&
      providerPicker.menuRole === "listbox",
    "Search provider trigger exposes combobox/listbox ARIA contract",
  );
  ok(
    providerPicker.options.length >= 2 &&
      providerPicker.options[0].value === "auto" &&
      providerPicker.options[0].label === "Auto (provider chain)" &&
      providerPicker.options[0].selected === "true",
    "Search provider listbox exposes options with selected state",
  );
  ok(
    Boolean(providerPicker.rect) &&
      providerPicker.rect.left >= 0 &&
      providerPicker.rect.right <= providerPicker.viewport.width &&
      providerPicker.rect.top >= 0 &&
      providerPicker.rect.bottom <= providerPicker.viewport.height,
    "Search provider menu fits inside the viewport: " + JSON.stringify(providerPicker.rect),
  );
  const searchProviderLabel = await app.evaluate(`(() => {
    const options = [...document.querySelectorAll('.harness-select-menu [role="option"]')];
    const target = options.find((el) => /SearXNG/i.test(el.textContent || '')) || options[1];
    const label = target?.querySelector('.harness-select-option-label')?.textContent || '';
    target?.click();
    return label;
  })()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const trigger = document.querySelector('.browser-settings-select');
        const label = trigger?.querySelector('.harness-select-value')?.textContent || '';
        return !document.querySelector('.harness-select-menu') && label === ${JSON.stringify(searchProviderLabel)} && label !== 'Auto (provider chain)';
      })()`),
    3000,
  );
  const providerAfter = await app.evaluate(`(() => {
    const trigger = document.querySelector('.browser-settings-select');
    return {
      label: trigger?.querySelector('.harness-select-value')?.textContent || '',
      expanded: trigger?.getAttribute('aria-expanded'),
      focused: document.activeElement === trigger,
    };
  })()`);
  ok(
    providerAfter.label === searchProviderLabel && providerAfter.expanded === "false" && providerAfter.focused,
    "Selecting a search provider updates trigger text and returns focus: " + JSON.stringify(providerAfter),
  );
  await app.evaluate(`document.querySelector('.browser-settings-select')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.harness-select-menu'))`), 3000);
  await app.evaluate(`document.querySelector('.harness-select-menu [role="option"][data-value="auto"]')?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.browser-settings-select .harness-select-value')?.textContent || '') === 'Auto (provider chain)'`), 3000);
  await app.evaluate(`document.querySelector('.browser-settings-select')?.focus()`);
  await app.key("ArrowDown", "ArrowDown", 40);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.harness-select-menu'))`), 3000);
  const keyboardOpen = await app.evaluate(`(() => {
    const trigger = document.querySelector('.browser-settings-select');
    const activeId = trigger?.getAttribute('aria-activedescendant');
    const activeOption = activeId ? document.getElementById(activeId) : null;
    return {
      expanded: trigger?.getAttribute('aria-expanded'),
      focused: document.activeElement === trigger,
      activeRole: activeOption?.getAttribute('role'),
      activeSelected: activeOption?.getAttribute('aria-selected'),
      activeLabel: activeOption?.querySelector('.harness-select-option-label')?.textContent,
    };
  })()`);
  ok(
    keyboardOpen.expanded === "true" &&
      keyboardOpen.focused &&
      keyboardOpen.activeRole === "option" &&
      keyboardOpen.activeSelected === "true" &&
      keyboardOpen.activeLabel === "Auto (provider chain)",
    "ArrowDown opens provider menu with aria-activedescendant on selected option: " + JSON.stringify(keyboardOpen),
  );
  await app.key("Escape", "Escape", 27);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const trigger = document.querySelector('.browser-settings-select');
        return !document.querySelector('.harness-select-menu') && trigger?.getAttribute('aria-expanded') === 'false' && document.activeElement === trigger && Boolean(document.querySelector('.modal-settings'));
      })()`),
    3000,
  );
  ok(true, "Escape closes provider menu, keeps Settings open and returns focus");

  // 15. Editor & IDE: real IDE prefs with validation feedback.
  await clickCategory("editor");
  const editorInfo = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-editor');
    return {
      sections: [...pane.querySelectorAll('[data-settings-section]')].map((el) => el.dataset.settingsSection),
      inlineAi: Boolean(pane.querySelector('[data-settings-section="inline-ai"]') && !pane.querySelector('[data-settings-section="inline-ai"].settings-planned')),
      openIde: Boolean(pane.querySelector('.settings-open-ide')),
      hasWrap: Boolean(pane.querySelector('button[aria-label="Word wrap"]')),
      hasFont: Boolean(pane.querySelector('input[aria-label="Editor font size"]')),
      hasTabs: Boolean(pane.querySelector('[data-tab-size="4"]')),
      hasAutoSave: Boolean(pane.querySelector('button[aria-label="Auto-save"]')),
    };
  })()`);
  ok(["workspace", "editor-prefs", "inline-ai"].every((id) => editorInfo.sections.includes(id)), "Editor anchors workspace, editor-prefs and inline-ai");
  ok(editorInfo.inlineAi && editorInfo.openIde && editorInfo.hasWrap && editorInfo.hasFont && editorInfo.hasTabs && editorInfo.hasAutoSave, "Editor exposes word wrap, font size, tab size, auto-save, live Inline AI section and Open IDE Mode entry");
  await app.evaluate(`document.querySelector('#settings-panel-editor button[aria-label="Word wrap"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('#settings-panel-editor button[role="switch"][aria-label="Word wrap"]')?.getAttribute('aria-checked') === 'true'`), 3000);
  ok(await waitDisk(() => prefsUi().ide?.wordWrap === true), "Editor word wrap persisted to prefs.json ui.ide.wordWrap");
  await setInput("#settings-panel-editor input[aria-label='Editor font size']", "10");
  ok(await waitDisk(() => prefsUi().ide?.fontSize === 10), "Editor font size 10 persisted to prefs.json ui.ide.fontSize");
  await setInput("#settings-panel-editor input[aria-label='Editor font size']", "99");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('#settings-panel-editor .settings-field-error'))`), 3000);
  const invalidFont = await app.evaluate(`(() => ({
    error: document.querySelector('#settings-panel-editor .settings-field-error')?.textContent?.trim() || '',
    invalid: document.querySelector('#settings-panel-editor input[aria-label="Editor font size"]')?.getAttribute('aria-invalid'),
    stored: true,
  }))()`);
  ok(/between 10 and 24/i.test(invalidFont.error) && invalidFont.invalid === "true" && prefsUi().ide?.fontSize === 10, "invalid editor font size shows validation feedback and does not persist");
  await setInput("#settings-panel-editor input[aria-label='Editor font size']", "18");
  await waitFor(() => app.evaluate(`!document.querySelector('#settings-panel-editor .settings-field-error')`), 3000);
  ok(await waitDisk(() => prefsUi().ide?.fontSize === 18), "valid editor font size 18 persists and clears the error");
  await app.evaluate(`document.querySelector('#settings-panel-editor [data-tab-size="4"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('#settings-panel-editor [data-tab-size="4"]')?.getAttribute('aria-pressed') === 'true'`), 3000);
  ok(await waitDisk(() => prefsUi().ide?.tabSize === 4), "Editor tab size 4 persisted to prefs.json ui.ide.tabSize");
  await app.evaluate(`document.querySelector('#settings-panel-editor button[aria-label="Auto-save"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('#settings-panel-editor button[role="switch"][aria-label="Auto-save"]')?.getAttribute('aria-checked') === 'false'`), 3000);
  ok(await waitDisk(() => prefsUi().ide?.autoSave === false), "Editor auto-save toggle persisted to prefs.json ui.ide.autoSave");

  // 16. Accessibility: live dyslexia/reading controls, motion + contrast + font scale synchronized with Appearance.
  await clickCategory("accessibility");
  const a11y = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-accessibility');
    return {
      sections: [...pane.querySelectorAll('[data-settings-section]')].map((el) => el.dataset.settingsSection),
      planned: [...pane.querySelectorAll('.settings-planned')].map((el) => el.dataset.settingsSection),
      hasContrast: Boolean(pane.querySelector('[data-contrast-option="normal"]') && pane.querySelector('[data-contrast-option="high"]')),
      hasMotion: Boolean(pane.querySelector('button[aria-label="Reduced motion"]')),
      hasFont: Boolean(pane.querySelector('[data-font-scale="large"]')),
      hasDyslexiaToggle: Boolean(pane.querySelector('[data-reading-toggle="dyslexia-font"]')),
      hasReadingModeToggle: Boolean(pane.querySelector('[data-reading-toggle="reading-mode"]')),
      hasBionicToggle: Boolean(pane.querySelector('[data-reading-toggle="bionic"]')),
      hasRulerToggle: Boolean(pane.querySelector('[data-reading-toggle="ruler"]')),
      hasWidth: Boolean(pane.querySelector('[data-reading-width="narrow"]') && pane.querySelector('[data-reading-width="wide"]')),
      hasLineHeight: Boolean(pane.querySelector('[data-reading-line-height="relaxed"]')),
      hasLetterSpacing: Boolean(pane.querySelector('[data-reading-letter-spacing="wide"]')),
      hasReaderFont: Boolean(pane.querySelector('[data-reader-font="dec"]') && pane.querySelector('[data-reader-font="inc"]')),
      hasOpenReader: Boolean(pane.querySelector('[data-reader-open]')),
      hasResetReading: Boolean(pane.querySelector('[data-reading-reset]')),
      hasPreview: Boolean(pane.querySelector('[data-a11y-preview="dyslexia"] .a11y-preview-text') && pane.querySelector('[data-a11y-preview="reading"] .a11y-preview-text')),
    };
  })()`);
  ok(["dyslexia", "reading-mode", "motion", "contrast"].every((id) => a11y.sections.includes(id)), "Accessibility anchors dyslexia, reading-mode, motion and contrast");
  ok(a11y.planned.length === 0, "Accessibility replaces planned dyslexia/reading shells with live settings");
  ok(
    a11y.hasContrast && a11y.hasMotion && a11y.hasFont && a11y.hasDyslexiaToggle && a11y.hasReadingModeToggle &&
      a11y.hasBionicToggle && a11y.hasRulerToggle && a11y.hasWidth && a11y.hasLineHeight && a11y.hasLetterSpacing &&
      a11y.hasReaderFont && a11y.hasOpenReader && a11y.hasResetReading && a11y.hasPreview,
    "Accessibility renders live reading controls, previews, motion, contrast and font scale controls",
  );

  const contrastBefore = await app.evaluate(`(() => {
    const appEl = document.querySelector('.app');
    const desc = document.querySelector('#settings-panel-accessibility .settings-desc');
    return {
      descColor: getComputedStyle(desc).color,
      dim: getComputedStyle(appEl).getPropertyValue('--dim').trim(),
      faint: getComputedStyle(appEl).getPropertyValue('--faint').trim(),
      rootDim: getComputedStyle(document.documentElement).getPropertyValue('--dim').trim(),
    };
  })()`);
  await app.evaluate(`document.querySelector('#settings-panel-accessibility [data-contrast-option="high"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.contrast === 'high' && document.documentElement.dataset.contrast === 'high'`), 3000);
  const contrastAfter = await app.evaluate(`(() => {
    const appEl = document.querySelector('.app');
    const desc = document.querySelector('#settings-panel-accessibility .settings-desc');
    return {
      descColor: getComputedStyle(desc).color,
      dim: getComputedStyle(appEl).getPropertyValue('--dim').trim(),
      faint: getComputedStyle(appEl).getPropertyValue('--faint').trim(),
      rootDim: getComputedStyle(document.documentElement).getPropertyValue('--dim').trim(),
      pressed: document.querySelector('#settings-panel-accessibility [data-contrast-option="high"]')?.getAttribute('aria-pressed'),
    };
  })()`);
  ok(contrastAfter.pressed === "true" && contrastAfter.descColor !== contrastBefore.descColor && contrastAfter.faint !== contrastBefore.faint, `high contrast boosts secondary text styles (${contrastBefore.descColor}/${contrastBefore.faint} -> ${contrastAfter.descColor}/${contrastAfter.faint})`);
  ok(contrastAfter.dim !== contrastBefore.dim && contrastAfter.rootDim !== contrastBefore.rootDim, `high contrast updates --dim on .app and root (${contrastBefore.rootDim} -> ${contrastAfter.rootDim})`);
  ok(await waitDisk(() => prefsUi().contrast === "high"), "contrast high persisted to prefs.json ui.contrast");
  await app.evaluate(`document.querySelector('#settings-panel-accessibility [data-contrast-option="normal"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.contrast === 'normal' && document.documentElement.dataset.contrast === 'normal'`), 3000);

  // Font scale + reduced motion sync from Accessibility back to Appearance's controls.
  await app.evaluate(`document.querySelector('#settings-panel-accessibility [data-font-scale="large"]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`document.documentElement.dataset.fontScale === 'large' && document.querySelector('#settings-panel-appearance [data-font-scale="large"]')?.getAttribute('aria-pressed') === 'true'`),
    3000,
  );
  ok(await waitDisk(() => prefsUi().fontScale === "large"), "accessibility font scale updates root dataset, Appearance control and prefs.json");
  await app.evaluate(`document.querySelector('#settings-panel-accessibility [data-font-scale="medium"]')?.click()`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.fontScale === 'medium'`), 3000);
  await app.evaluate(`document.querySelector('#settings-panel-accessibility button[aria-label="Reduced motion"]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`document.documentElement.dataset.reducedMotion === 'true' && document.querySelector('#settings-panel-appearance button[role="switch"][aria-label="Reduced motion"]')?.getAttribute('aria-checked') === 'true'`),
    3000,
  );
  ok(true, "accessibility reduced motion syncs with Appearance toggle");
  await app.evaluate(`document.querySelector('#settings-panel-accessibility button[aria-label="Reduced motion"]')?.click()`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.reducedMotion === 'false'`), 3000);

  // 17. About: Doctor, paths, migration, version, external links (old Diagnostics/Advanced content).
  await clickCategory("about");
  const about = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-about');
    return {
      sections: [...pane.querySelectorAll('[data-settings-section]')].map((el) => el.dataset.settingsSection),
      text: pane?.innerText || '',
      buttons: [...pane.querySelectorAll('button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim()),
      appVersion: [...pane.querySelectorAll('.settings-value-pill')].map((el) => el.textContent.trim()).join(' | '),
    };
  })()`);
  ok(["data", "diagnostics", "migration", "version"].every((id) => about.sections.includes(id)), "About anchors data, diagnostics, migration and version");
  ok(/Pi runtime/i.test(about.text) && /Agent directory/i.test(about.text) && /Sessions/i.test(about.text), "About shows Pi runtime, agent directory and sessions paths");
  ok(about.buttons.some((b) => b.includes("Open agent folder")) && about.buttons.some((b) => b.includes("Open sessions")), "About keeps open-folder buttons");
  ok(/Doctor/i.test(about.text) && about.buttons.some((b) => b.includes("Open Doctor")), "About keeps Doctor action");
  ok(/Migration from Pi/i.test(about.text) || /Import sessions from Pi/i.test(about.text) ? about.buttons.some((b) => b.includes("Import sessions")) : false, "About keeps Pi migration import");
  ok(about.buttons.some((b) => b.includes("pi.dev")) && about.buttons.some((b) => b.includes("GitHub")), "About exposes pi.dev and GitHub external links");
  ok(/v\d+\.\d+\.\d+/.test(about.appVersion), "About shows version info: " + about.appVersion);
  await app.evaluate(`[...document.querySelectorAll('#settings-panel-about button')].find((b) => b.textContent.includes('Open Doctor'))?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Doctor'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-back-btn'))`), 4000);
  await app.evaluate(`document.querySelector('.modal-back-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.settings-tab[data-category="about"]')?.getAttribute('aria-selected') === 'true'`), 4000);
  ok(true, "Doctor opens from About and Back returns to About category");

  // 18. 1024x600: modal fits, all 18 categories reachable, zero horizontal overflow, zero console errors.
  await metrics(1024, 600);
  await sleep(320);
  await clickCategory("general");
  const compact = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-settings');
    const rect = card.getBoundingClientRect();
    const layout = document.querySelector('.settings-layout');
    const nav = document.querySelector('.settings-nav');
    const pane = document.querySelector('#settings-panel-general');
    return {
      rect: { w: rect.width, h: rect.height, top: rect.top, left: rect.left },
      gridColumns: getComputedStyle(layout).gridTemplateColumns.split(' ').length,
      navWidth: nav.getBoundingClientRect().width,
      navLeft: nav.getBoundingClientRect().left,
      paneLeft: pane.getBoundingClientRect().left,
      navScrolls: nav.scrollHeight > nav.clientHeight + 2,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(Math.round(compact.rect.w) === 984, `Settings width fits 1024 viewport (${compact.rect.w})`);
  ok(compact.rect.h <= 516 + 1, `Settings height fits 600 viewport within 86vh (${compact.rect.h})`);
  ok(compact.rect.left >= 0 && compact.rect.top >= 0 && compact.rect.left + compact.rect.w <= 1024 && compact.rect.top + compact.rect.h <= 600, "Settings card stays inside the 1024x600 viewport");
  ok(compact.gridColumns === 2 && compact.navWidth >= 230 && compact.navWidth <= 250, `two-column layout with 230-250px nav remains at 1024x600 (${compact.navWidth})`);
  ok(compact.navLeft < compact.paneLeft && compact.navScrolls, "left nav sits beside content and scrolls at 1024x600");
  ok(compact.docOverflow <= 0 && compact.bodyOverflow <= 0, "no horizontal page overflow at 1024x600");
  await shot("settings-v3-1024.png");

  for (const [category] of CATEGORIES) {
    await clickCategory(category);
    const fit = await app.evaluate(`(() => {
      const pane = document.querySelector('#settings-panel-${category}');
      const card = document.querySelector('.modal-settings');
      const cr = card.getBoundingClientRect();
      return {
        paneOverflowX: pane.scrollWidth - pane.clientWidth,
        insideCard: pane.getBoundingClientRect().right <= cr.right + 1 && pane.getBoundingClientRect().bottom <= cr.bottom + 1,
        title: pane.querySelector('.settings-pane-title')?.textContent?.trim() || '',
      };
    })()`);
    ok(fit.paneOverflowX <= 1, `${category} pane has no horizontal overflow at 1024x600 (${fit.paneOverflowX})`);
    ok(fit.insideCard, `${category} pane stays inside the modal card`);
  }

  // Permissions sticky save bar at 1024x600.
  await clickCategory("permissions");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.perm-footer'))`), 4000);
  const permScroll = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-permissions');
    pane.scrollTop = pane.scrollHeight;
    const footer = document.querySelector('.perm-footer');
    const card = document.querySelector('.modal-settings');
    const fr = footer.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    return {
      scrollable: pane.scrollHeight > pane.clientHeight + 40,
      footerVisible: fr.top >= cr.top && fr.bottom <= cr.bottom + 1,
      sandboxVisible: Boolean(document.querySelector('[data-perm-section="sandbox"][data-settings-section="sandbox"]')),
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(permScroll.scrollable, "Permissions pane scrolls independently at 1024x600");
  ok(permScroll.footerVisible, "Permissions sticky save bar remains inside the modal while scrolled");
  ok(permScroll.sandboxVisible, "Sandbox section present at the bottom with registry anchor");
  ok(permScroll.docOverflow <= 0, "scrolled Permissions pane has no horizontal overflow");

  // Search remains usable at 1024x600.
  await metrics(1440, 920);
  await sleep(250);

  // Forest Terminal theme recolors Settings 3.0 surfaces via theme variables.
  await clickCategory("permissions");
  const settingsNocturne = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-settings');
    const pane = document.querySelector('#settings-panel-permissions');
    const section = pane?.querySelector('.perm-section');
    return {
      cardBg: getComputedStyle(card).backgroundColor,
      sectionBg: section ? getComputedStyle(section).backgroundColor : '',
      titleColor: getComputedStyle(pane.querySelector('.settings-pane-title')).color,
      descColor: getComputedStyle(pane.querySelector('.settings-pane-desc')).color,
      stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
    };
  })()`);
  const forestTheme = await app.evaluate(`(async () => {
    const list = await window.piDesktop.themes.list();
    const forest = list.themes.find((theme) => theme.id === 'forest-terminal');
    await window.piDesktop.themes.setActive('forest-terminal');
    return forest ? { bg: forest.tokens.bg.toLowerCase(), accent: forest.tokens.accent.toLowerCase() } : null;
  })()`);
  ok(Boolean(forestTheme), "Forest Terminal theme is available");
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'forest-terminal'`), 5000);
  await waitFor(() => app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim().toLowerCase() === ${JSON.stringify(forestTheme?.bg || "")}`), 4000);
  await sleep(160);
  const settingsForest = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-settings');
    const pane = document.querySelector('#settings-panel-permissions');
    const section = pane?.querySelector('.perm-section');
    return {
      cardBg: getComputedStyle(card).backgroundColor,
      sectionBg: section ? getComputedStyle(section).backgroundColor : '',
      titleColor: getComputedStyle(pane.querySelector('.settings-pane-title')).color,
      descColor: getComputedStyle(pane.querySelector('.settings-pane-desc')).color,
      stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
    };
  })()`);
  ok(settingsForest.stage === forestTheme.bg, `Forest Terminal --stage applies while Settings is open (${settingsForest.stage})`);
  ok(
    settingsForest.cardBg !== settingsNocturne.cardBg && settingsForest.sectionBg !== settingsNocturne.sectionBg,
    `Settings 3.0 modal and sections recolor under Forest Terminal (${settingsNocturne.sectionBg} -> ${settingsForest.sectionBg})`,
  );
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await sleep(120);

  // 19. Focus trap, Escape close, reopen remembers category, legacy category persistence tolerance.
  const contract = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-card[role="dialog"]');
    const labelId = card?.getAttribute('aria-labelledby') || '';
    const title = card?.querySelector('.modal-title')?.id || '';
    const inside = Boolean(card && card.contains(document.activeElement));
    const nodes = card
      ? [...card.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter((el) => el.getClientRects().length > 0)
      : [];
    nodes[nodes.length - 1]?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    const wrappedForward = document.activeElement === nodes[0];
    nodes[0]?.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    const wrappedBackward = document.activeElement === nodes[nodes.length - 1];
    return { labelId, title, inside, focusable: nodes.length, wrappedForward, wrappedBackward };
  })()`);
  ok(Boolean(contract.labelId) && contract.labelId === contract.title, "Settings modal uses aria-labelledby pointing at title");
  ok(contract.inside, "Settings focus moves inside on open");
  ok(contract.focusable > 5 && contract.wrappedForward && contract.wrappedBackward, "Tab focus is trapped inside Settings");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-overlay')`), 4000);
  ok(true, "Escape closes Settings when search is empty");
  await openSettings();
  const reopened = await app.evaluate(`document.querySelector('.settings-tab[aria-selected="true"]')?.dataset?.category`);
  ok(reopened === "permissions", "Settings reopens at the last active category: " + reopened);

  // Legacy Settings 2.0 category persistence (diagnostics -> about) is tolerated.
  await app.evaluate(`localStorage.setItem('pi-nook-settings-category-v1', 'diagnostics')`);
  await app.send("Page.reload");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 6000).catch(() => {});
  await sleep(250);
  await openSettings();
  const legacy = await app.evaluate(`(() => ({
    category: document.querySelector('.settings-tab[aria-selected="true"]')?.dataset?.category,
    paneVisible: !document.querySelector('#settings-panel-about')?.hidden,
  }))()`);
  ok(legacy.category === "about" && legacy.paneVisible, "legacy persisted category 'diagnostics' maps to About: " + JSON.stringify(legacy));

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during Settings 3.0 flow: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-1800));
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

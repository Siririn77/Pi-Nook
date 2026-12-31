/**
 * settings-ui — Settings 2.0: large two-column modal, six categories, keyboard
 * tab navigation, preserved settings sections, and 1440x920 / 1024x600 layout.
 */
import { chmodSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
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
  ["permissions", "Permissions & Sandbox"],
  ["models", "Models & Providers"],
  ["integrations", "Integrations"],
  ["diagnostics", "Diagnostics"],
  ["advanced", "Advanced"],
];

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

const clickCategory = async (category) => {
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
};

const shot = async (name) => {
  const file = `/tmp/settings-v2-${name}.png`;
  await app.screenshot(file);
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

  // Open Settings via Ctrl+, shortcut.
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 4000);
  await sleep(250);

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
    }));
    const panes = [...document.querySelectorAll('.settings-pane')].map((el) => ({
      id: el.id,
      role: el.getAttribute('role'),
      labelledby: el.getAttribute('aria-labelledby'),
      hidden: el.hidden,
      display: getComputedStyle(el).display,
    }));
    return {
      title: document.querySelector('.modal-title')?.textContent?.trim(),
      rect: { w: rect.width, h: rect.height, top: rect.top, left: rect.left },
      gridColumns: getComputedStyle(layout).gridTemplateColumns,
      navWidth: nav.getBoundingClientRect().width,
      tablistRole: tablist.getAttribute('role'),
      tablistOrientation: tablist.getAttribute('aria-orientation'),
      paneOverflowY: getComputedStyle(pane).overflowY,
      tabs, panes,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(base.title === "Settings", "Settings modal opens via Ctrl+,");
  ok(Math.round(base.rect.w) === 1080 && Math.round(base.rect.h) === 760, `Settings size at 1440x920 is 1080x760 (got ${base.rect.w}x${base.rect.h})`);
  ok(base.navWidth === 220, `left nav is 220px (got ${base.navWidth})`);
  ok(base.gridColumns.split(" ").length === 2, `two-column layout (grid: ${base.gridColumns})`);
  ok(base.tablistRole === "tablist" && base.tablistOrientation === "vertical", "tablist has vertical aria orientation");
  ok(base.tabs.length === 6, `six categories rendered (got ${base.tabs.length})`);
  ok(
    CATEGORIES.every(([id, label], index) => base.tabs[index]?.category === id && base.tabs[index]?.label === label),
    "category labels and order match spec: " + JSON.stringify(base.tabs.map((t) => t.label)),
  );
  ok(base.tabs.every((tab) => tab.role === "tab" && tab.controls && tab.selected !== null), "each tab has role, aria-controls and aria-selected");
  ok(base.tabs.filter((tab) => tab.selected === "true").length === 1 && base.tabs[0].selected === "true", "General tab active by default");
  ok(base.panes.length === 6 && base.panes.every((pane) => pane.role === "tabpanel" && pane.labelledby), "six labelled tabpanels");
  ok(base.panes.filter((pane) => !pane.hidden).length === 1 && base.panes[0].display === "flex", "only active tabpanel is visible");
  ok(base.paneOverflowY === "auto", "right pane scrolls independently");
  ok(base.docOverflow <= 0 && base.bodyOverflow <= 0, "no horizontal page overflow at 1440x920");
  await shot("general-1440x920");

  // 1. General controls still work.
  const generalState = await app.evaluate(`(() => {
    document.querySelector('.settings-tab[data-category="general"]')?.click();
    const pane = document.querySelector('#settings-panel-general');
    const text = pane?.innerText || '';
    const badge = pane?.querySelector('.badge')?.textContent?.trim();
    return {
      hasAppearance: /Appearance/i.test(text),
      hasNotifications: /Notifications/i.test(text),
      hasNocturne: /Nocturne/.test(text),
      badge,
      hasFontSize: /Font size/.test(text),
      hasReducedMotion: /Reduced motion/.test(text),
    };
  })()`);
  ok(generalState.hasAppearance && generalState.badge === "Nocturne", "General shows Appearance with Nocturne badge");
  ok(generalState.hasNotifications && generalState.hasFontSize && generalState.hasReducedMotion, "General preserves Notifications, font size and reduced motion");

  await app.evaluate(`document.querySelector('[data-font-scale="large"]')?.click()`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.fontScale === 'large'`), 2000);
  ok(true, "font size segmented control updates root font scale");
  await app.evaluate(`document.querySelector('[data-font-scale="medium"]')?.click()`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.fontScale === 'medium'`), 2000);

  await app.evaluate(`document.querySelector('button[aria-label="Reduced motion"]')?.click()`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.reducedMotion === 'true'`), 2000);
  ok(true, "reduced motion toggle updates root dataset");
  await app.evaluate(`document.querySelector('button[aria-label="Reduced motion"]')?.click()`);
  await waitFor(() => app.evaluate(`document.documentElement.dataset.reducedMotion === 'false'`), 2000);

  const notifBefore = await app.evaluate(`document.querySelector('button[aria-label="Native notifications"]')?.getAttribute('aria-pressed')`);
  await app.evaluate(`document.querySelector('button[aria-label="Native notifications"]')?.click()`);
  await sleep(80);
  const notifAfter = await app.evaluate(`document.querySelector('button[aria-label="Native notifications"]')?.getAttribute('aria-pressed')`);
  ok(notifBefore !== notifAfter, `native notifications toggle flips (${notifBefore} -> ${notifAfter})`);
  await app.evaluate(`document.querySelector('button[aria-label="Native notifications"]')?.click()`);

  // 2. Keyboard tab navigation: arrows wrap, Home/End jump.
  await app.evaluate(`document.querySelector('.settings-tab[data-category="general"]')?.focus()`);
  await app.key("ArrowDown", "ArrowDown", 40);
  await waitFor(
    () => app.evaluate(`document.activeElement?.dataset?.category === 'permissions' && document.activeElement?.getAttribute('aria-selected') === 'true'`),
    2500,
  );
  ok(true, "ArrowDown moves to Permissions & Sandbox tab");
  await app.key("End", "End", 35);
  await waitFor(
    () => app.evaluate(`document.activeElement?.dataset?.category === 'advanced' && document.activeElement?.getAttribute('aria-selected') === 'true'`),
    2500,
  );
  ok(true, "End jumps to Advanced tab");
  await app.key("ArrowDown", "ArrowDown", 40);
  await waitFor(
    () => app.evaluate(`document.activeElement?.dataset?.category === 'general' && document.activeElement?.getAttribute('aria-selected') === 'true'`),
    2500,
  );
  ok(true, "ArrowDown wraps from last tab to first");
  await app.key("ArrowUp", "ArrowUp", 38);
  await waitFor(
    () => app.evaluate(`document.activeElement?.dataset?.category === 'advanced' && document.activeElement?.getAttribute('aria-selected') === 'true'`),
    2500,
  );
  ok(true, "ArrowUp wraps from first tab to last");
  await app.key("Home", "Home", 36);
  await waitFor(
    () => app.evaluate(`document.activeElement?.dataset?.category === 'general' && document.activeElement?.getAttribute('aria-selected') === 'true'`),
    2500,
  );
  ok(true, "Home jumps back to General tab");
  await sleep(120);

  // 3. Permissions category renders permissions panel.
  await clickCategory("permissions");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.permissions-settings'))`), 5000);
  await shot("permissions-1440x920");

  // 4. Models & Providers keeps Provider Hub and default model controls.
  await clickCategory("models");
  const modelsInfo = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-models');
    const text = pane?.innerText || '';
    const buttons = [...pane.querySelectorAll('button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim());
    return { text, buttons };
  })()`);
  ok(/Active model/i.test(modelsInfo.text) && modelsInfo.text.includes("mock-model"), "Models & Providers shows active model: " + modelsInfo.text.replace(/\s+/g, " ").slice(0, 120));
  ok(modelsInfo.buttons.some((label) => label.includes("Providers")), "Models & Providers keeps Providers button");
  ok(modelsInfo.buttons.some((label) => label.includes("Switch model")), "Models & Providers exposes default model switch");
  await app.evaluate(`(() => {
    const btn = [...document.querySelectorAll('#settings-panel-models button')].find((b) => b.textContent.includes('Providers'));
    btn?.click();
  })()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Providers & Models'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-back-btn'))`), 4000);
  ok(true, "Providers opens from Settings with back-stack");
  await app.evaluate(`document.querySelector('.modal-back-btn')?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 5000);
  await waitFor(() => app.evaluate(`document.querySelector('.settings-tab[data-category="models"]')?.getAttribute('aria-selected') === 'true'`), 3000);
  ok(true, "Back returns to Settings at Models & Providers category");

  // 5. Integrations preserves Search & Browser, MCP, LSP diagnostics, Skills.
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
    const text = section?.innerText || '';
    const pane = document.querySelector('#settings-panel-integrations');
    const buttons = [...pane.querySelectorAll('button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim());
    return { text, buttons };
  })()`);
  ok(/Search & Browser/i.test(integrationsInfo.text), "Integrations shows Search & Browser section");
  ok(integrationsInfo.text.includes("SearXNG") && integrationsInfo.text.includes("DuckDuckGo"), "Search provider rows preserved");
  ok(
    integrationsInfo.buttons.some((b) => b.includes("Open MCP")) &&
      integrationsInfo.buttons.some((b) => b.includes("Open diagnostics")) &&
      integrationsInfo.buttons.some((b) => b.includes("Open skills")),
    "Integrations exposes Open MCP, Open diagnostics and Open skills",
  );
  const nativeControlCount = await app.evaluate(`document.querySelectorAll('select, option').length`);
  ok(nativeControlCount === 0, "Settings renders zero native select/option controls: " + nativeControlCount);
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
  await shot("integrations-provider-menu");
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
  await shot("integrations-1440x920");
  await app.evaluate(`(() => {
    const btn = [...document.querySelectorAll('#settings-panel-integrations button')].find((b) => b.textContent.includes('Open MCP'));
    btn?.click();
  })()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'MCP servers'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-back-btn'))`), 4000);
  await app.evaluate(`document.querySelector('.modal-back-btn')?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 5000);
  await waitFor(() => app.evaluate(`document.querySelector('.settings-tab[data-category="integrations"]')?.getAttribute('aria-selected') === 'true'`), 3000);
  ok(true, "Integrations MCP back-stack returns to Integrations category");

  // 6. Diagnostics preserves Doctor and paths/open-folder actions.
  await clickCategory("diagnostics");
  const diagnosticsInfo = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-diagnostics');
    const text = pane?.innerText || '';
    const buttons = [...pane.querySelectorAll('button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim());
    return { text, buttons };
  })()`);
  ok(/Doctor/.test(diagnosticsInfo.text) && diagnosticsInfo.buttons.some((b) => b.includes("Open Doctor")), "Diagnostics keeps Doctor action");
  ok(/Pi runtime/.test(diagnosticsInfo.text) && /Agent directory/.test(diagnosticsInfo.text) && /Sessions/.test(diagnosticsInfo.text), "Diagnostics shows Pi runtime, agent directory and sessions paths");
  ok(
    diagnosticsInfo.buttons.some((b) => b.includes("Open agent folder")) && diagnosticsInfo.buttons.some((b) => b.includes("Open sessions")),
    "Diagnostics keeps open-folder buttons",
  );
  await shot("diagnostics-1440x920");
  await app.evaluate(`(() => {
    const btn = [...document.querySelectorAll('#settings-panel-diagnostics button')].find((b) => b.textContent.includes('Open Doctor'));
    btn?.click();
  })()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Doctor'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-back-btn'))`), 4000);
  await app.evaluate(`document.querySelector('.modal-back-btn')?.click()`);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 5000);
  await waitFor(() => app.evaluate(`document.querySelector('.settings-tab[data-category="diagnostics"]')?.getAttribute('aria-selected') === 'true'`), 3000);
  ok(true, "Doctor opens from Diagnostics and returns to Settings");

  // 7. Advanced preserves migration and external links.
  await clickCategory("advanced");
  const advancedInfo = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-advanced');
    const text = pane?.innerText || '';
    const buttons = [...pane.querySelectorAll('button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim());
    return { text, buttons };
  })()`);
  ok(/Migration from Pi/i.test(advancedInfo.text) && advancedInfo.buttons.some((b) => b.includes("Import sessions")), "Advanced keeps Pi migration import");
  ok(advancedInfo.buttons.some((b) => b.includes("pi.dev")) && advancedInfo.buttons.some((b) => b.includes("GitHub")), "Advanced exposes external links");
  await shot("advanced-1440x920");

  // 8. 1024x600: two columns remain, right pane scrolls, no page overflow.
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
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(compact.rect.w <= 984 + 1 && Math.round(compact.rect.w) === 984, `Settings width fits 1024 viewport (${compact.rect.w})`);
  ok(compact.rect.h <= 516 + 1, `Settings height fits 600 viewport within 86vh (${compact.rect.h})`);
  ok(compact.rect.left >= 0 && compact.rect.top >= 0 && compact.rect.left + compact.rect.w <= 1024 && compact.rect.top + compact.rect.h <= 600, "Settings card stays inside the 1024x600 viewport");
  ok(compact.gridColumns === 2 && compact.navWidth === 220, "two-column layout with 220px nav remains at 1024x600");
  ok(compact.navLeft < compact.paneLeft, "left nav sits beside content pane");
  ok(compact.docOverflow <= 0 && compact.bodyOverflow <= 0, "no horizontal page overflow at 1024x600");
  await shot("general-1024x600");

  for (const [category] of CATEGORIES) {
    await clickCategory(category);
    const fit = await app.evaluate(`(() => {
      const pane = document.querySelector('#settings-panel-${category}');
      const card = document.querySelector('.modal-settings');
      const cr = card.getBoundingClientRect();
      return {
        paneOverflowX: pane.scrollWidth - pane.clientWidth,
        paneScrollable: pane.scrollHeight >= pane.clientHeight,
        insideCard: pane.getBoundingClientRect().right <= cr.right + 1 && pane.getBoundingClientRect().bottom <= cr.bottom + 1,
      };
    })()`);
    ok(fit.paneOverflowX <= 1, `${category} pane has no horizontal overflow at 1024x600 (${fit.paneOverflowX})`);
    ok(fit.insideCard, `${category} pane stays inside the modal card`);
    await shot(`${category}-1024x600`);
  }

  // Permissions pane scrolls separately and sticky save bar remains visible.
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
      sandboxVisible: Boolean(document.querySelector('[data-perm-section="sandbox"]')),
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(permScroll.scrollable, "Permissions pane scrolls independently at 1024x600");
  ok(permScroll.footerVisible, "Permissions sticky save bar remains inside the modal while scrolled");
  ok(permScroll.sandboxVisible, "Sandbox section present at the bottom of Permissions");
  ok(permScroll.docOverflow <= 0, "scrolled Permissions pane has no horizontal overflow");
  await sleep(150);
  await shot("permissions-sandbox-1024x600");

  // 9. Below 760px the nav falls back to horizontal category chips.
  await metrics(700, 600);
  await sleep(300);
  await clickCategory("general");
  const narrow = await app.evaluate(`(() => {
    const tablist = document.querySelector('.settings-tablist');
    const nav = document.querySelector('.settings-nav');
    const card = document.querySelector('.modal-settings');
    const cr = card.getBoundingClientRect();
    return {
      direction: getComputedStyle(tablist).flexDirection,
      navWidth: nav.getBoundingClientRect().width,
      cardWidth: cr.width,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      tabCount: document.querySelectorAll('.settings-tab').length,
    };
  })()`);
  ok(narrow.direction === "row", `narrow viewport switches category nav to horizontal row (${narrow.direction})`);
  ok(narrow.navWidth >= narrow.cardWidth - 12, "narrow nav spans the card width");
  ok(narrow.tabCount === 6 && narrow.docOverflow <= 0, "all six category chips fit without page overflow");
  await shot("general-700x600");

  // 10. Focus trap and Esc close.
  await metrics(1440, 920);
  await sleep(250);
  const contract = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-card[role="dialog"]');
    const labelId = card?.getAttribute('aria-labelledby') || '';
    const title = card?.querySelector('.modal-title')?.id || '';
    const inside = Boolean(card && card.contains(document.activeElement));
    const nodes = card
      ? [...card.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter((el) => el.getClientRects().length > 0)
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
  ok(true, "Escape closes Settings");

  // Reopen remembers last category (general) from the store.
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  const reopened = await app.evaluate(`document.querySelector('.settings-tab[aria-selected="true"]')?.dataset?.category`);
  ok(reopened === "general", "Settings reopens at the last active category: " + reopened);

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during Settings flow: " + JSON.stringify(badConsole.slice(0, 3)));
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

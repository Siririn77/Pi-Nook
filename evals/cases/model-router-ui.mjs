/**
 * model-router-ui — Settings → Models → Routing live Model Router & Usage Guard:
 * real panel replaces planned shell, disabled defaults, toggle persistence
 * (router.json 0600/0700), rule editor validation + create/edit/delete confirm,
 * fallback chain, preview target/reason/matched rule/guard/cost (prompt never
 * persisted), guard budgets validation + warn/block/downgrade previews, usage
 * summary/progress from recorded usage, reset confirm, routed send + usage
 * recording from assistant usage, 1024×600 fit, Forest Terminal recolor, RTL
 * sanity and zero console errors.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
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
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish } = createReporter("model-router-ui");
const temp = makeTempEnv("pi-nook-router-ui-");
const logs = [];
let mock;
let app;

const configRoot = path.join(temp.xdg, "pi-nook");
const routerFile = path.join(configRoot, "router.json");
const usageFile = path.join(configRoot, "usage-ledger.json");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const modeOf = (file) => statSync(file).mode & 0o777;
const diskConfig = () => (existsSync(routerFile) ? readJson(routerFile) : null);
const diskUsage = () => (existsSync(usageFile) ? readJson(usageFile) : { entries: [] });

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

async function waitDisk(check, timeout = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // file may be mid-write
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
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!done) throw new Error("Input not found: " + selector);
  await sleep(70);
}

async function clickSel(selector) {
  const done = await app.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    el.click();
    return true;
  })()`);
  if (!done) throw new Error("Click target not found: " + selector);
  await sleep(110);
}

async function pickHarness(triggerSelector, value) {
  await clickSel(triggerSelector);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.harness-select-menu .harness-select-option[data-value=${JSON.stringify(value)}]'))`), 3000);
  await clickSel(`.harness-select-menu .harness-select-option[data-value=${JSON.stringify(value)}]`);
  await sleep(120);
}

async function scrollToSelector(selector) {
  await app.evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'start', inline: 'nearest' })`);
  await sleep(140);
}

const shot = async (name) => {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
};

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
  await sleep(160);
}

async function panelState() {
  return app.evaluate(`(() => {
    const section = document.querySelector('#settings-panel-models [data-settings-section="routing"]');
    const settings = section?.querySelector('.model-router-settings');
    const q = (sel) => settings?.querySelector(sel);
    const cards = [...(settings?.querySelectorAll('.router-usage-card') || [])];
    return {
      hasSection: Boolean(section),
      hasSettings: Boolean(settings),
      plannedInPane: document.querySelectorAll('#settings-panel-models .settings-planned').length,
      plannedInSection: Boolean(section?.classList.contains('settings-planned')),
      heroTitle: q('.router-hero-title')?.textContent?.trim() || '',
      explainer: q('.router-hero-explainer')?.textContent?.trim() || '',
      routerToggle: q('[data-router-toggle="router"]')?.getAttribute('aria-checked') || '',
      guardToggle: q('[data-router-toggle="guard"]')?.getAttribute('aria-checked') || '',
      routerEnabled: settings?.dataset.routerEnabled || '',
      guardEnabled: settings?.dataset.guardEnabled || '',
      statePill: q('.router-state-pill')?.dataset.routerState || '',
      stateText: q('.router-state-pill')?.textContent?.trim() || '',
      usageCards: cards.map((card) => ({
        period: card.dataset.period,
        spent: card.dataset.spent,
        limit: card.dataset.limit,
        cost: card.querySelector('.router-usage-cost')?.textContent?.trim() || '',
        limitText: card.querySelector('.router-usage-limit')?.textContent?.trim() || '',
        barRole: card.querySelector('.router-usage-bar')?.getAttribute('role') || '',
        ariaNow: card.querySelector('.router-usage-bar')?.getAttribute('aria-valuenow') || '',
        ariaText: card.querySelector('.router-usage-bar')?.getAttribute('aria-valuetext') || '',
        fillWidth: card.querySelector('.router-usage-bar-fill')?.style?.width || '',
        fillClass: card.querySelector('.router-usage-bar-fill')?.className || '',
      })),
      rulesEmptyTitle: q('.router-rules-empty-title, .router-empty-title')?.textContent?.trim() || '',
      emptyCreate: Boolean(q('.router-rules-empty-add')),
      ruleCount: settings?.querySelectorAll('.router-rule-card').length || 0,
      ruleCards: [...(settings?.querySelectorAll('.router-rule-card') || [])].map((card) => ({
        id: card.dataset.ruleId,
        enabled: card.dataset.enabled,
        name: card.querySelector('.router-rule-name')?.textContent?.trim() || '',
        chips: [...card.querySelectorAll('.router-chip')].map((el) => el.textContent.trim()),
        target: card.querySelector('.router-rule-target')?.textContent?.trim() || '',
        fallback: card.querySelector('.router-rule-fallback')?.textContent?.trim() || '',
      })),
      nativeSelects: settings?.querySelectorAll('select, option').length || 0,
      guardInputs: {
        daily: q('.router-guard-daily')?.value ?? null,
        monthly: q('.router-guard-monthly')?.value ?? null,
        session: q('.router-guard-session')?.value ?? null,
        warn: q('.router-guard-warn')?.value ?? null,
      },
      guardAction: q('[data-router-select="guard-action"]')?.textContent?.trim() || '',
      guardDowngrade: q('[data-router-select="guard-downgrade"]')?.textContent?.trim() || '',
      guardError: q('.router-guard-error')?.textContent?.trim() || '',
      previewPromptPlaceholder: q('.router-preview-prompt')?.getAttribute('placeholder') || '',
      previewLabel: q('.router-preview-prompt')?.closest('.router-preview-card')?.querySelector('.router-preview-label, .router-field-label')?.textContent?.trim() || '',
      guardNote: q('.router-guard-note')?.textContent?.trim() || '',
      progressbars: settings?.querySelectorAll('[role="progressbar"]').length || 0,
      switches: settings?.querySelectorAll('[role="switch"]').length || 0,
      modelRows: [...(settings?.querySelectorAll('.router-usage-model-row') || [])].map((row) => ({
        model: row.dataset.model,
        text: row.textContent.replace(/\\s+/g, ' ').trim(),
      })),
    };
  })()`);
}

async function previewState() {
  return app.evaluate(`(() => {
    const result = document.querySelector('.router-preview-result');
    if (!result) return null;
    const q = (sel) => result.querySelector(sel);
    return {
      decision: result.dataset.decision || '',
      reasonCode: result.dataset.reasonCode || '',
      task: result.dataset.task || '',
      decisionText: q('.router-preview-decision')?.textContent?.trim() || '',
      code: q('.router-preview-code')?.textContent?.trim() || '',
      target: q('.router-preview-target')?.textContent?.trim() || '',
      reason: q('.router-preview-reason')?.textContent?.trim() || '',
      rule: q('.router-preview-rule')?.textContent?.trim() || '',
      taskText: q('.router-preview-task')?.textContent?.trim() || '',
      fallback: q('.router-preview-fallback')?.textContent?.trim() || '',
      guard: q('.router-preview-guard')?.textContent?.trim() || '',
      cost: q('.router-preview-cost')?.textContent?.trim() || '',
      note: q('.router-preview-note')?.textContent?.trim() || '',
    };
  })()`);
}

async function runPreview(prompt) {
  await setInput(".router-preview-prompt", prompt);
  await clickSel(".router-preview-btn");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-preview-result'))`), 5000);
  await sleep(120);
  return previewState();
}

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_ROUTER_OK", { delayMs: 5 });
  });
  const modelFiles = {
    providers: {
      mock: {
        baseUrl: mock.url,
        apiKey: "mock-key",
        api: "openai-completions",
        authHeader: true,
        models: [
          {
            id: "mock-model",
            name: "Mock Model",
            input: ["text"],
            contextWindow: 1048576,
            maxTokens: 32768,
            reasoning: false,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
          {
            id: "mock-pro",
            name: "Mock Pro",
            input: ["text"],
            contextWindow: 1048576,
            maxTokens: 32768,
            reasoning: false,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        ],
      },
    },
  };
  const { writeFileSync } = await import("node:fs");
  writeFileSync(path.join(temp.agentDir, "models.json"), JSON.stringify(modelFiles, null, 2));
  writeFileSync(
    path.join(temp.agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-model", defaultThinkingLevel: "off", packages: [] }, null, 2),
  );
  writeFileSync(path.join(temp.agentDir, "auth.json"), "{}");
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "88888888-8888-4888-8888-888888888888",
    prefix: "2026-02-12T00-00-00-000Z",
    turns: [{ text: "Router fixture prompt", replyText: "Router fixture reply" }],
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

  await openSettings();
  await clickCategory("models");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('#settings-panel-models [data-settings-section="routing"] .model-router-settings .router-hero'))`), 5000);
  await scrollToSelector('#settings-panel-models [data-settings-section="routing"]');

  // 1. Live router panel replaces planned shell; defaults off/unlimited; privacy copy.
  const initial = await panelState();
  ok(initial.hasSection && initial.hasSettings && initial.plannedInPane === 0 && !initial.plannedInSection, "Models → Routing renders live Model Router & Usage Guard, not a planned shell");
  ok(initial.heroTitle === "Model Router & Usage Guard", "hero title shown: " + initial.heroTitle);
  ok(
    initial.explainer.includes("Transparent rules") && initial.explainer.includes("Disabled by default") && initial.explainer.includes("no prompt bodies are stored") && initial.explainer.includes("never bypasses Pi permissions"),
    "hero explainer covers transparency, default off, privacy, permissions",
  );
  ok(initial.routerToggle === "false" && initial.guardToggle === "false" && initial.routerEnabled === "false" && initial.guardEnabled === "false", "router and guard toggles default off");
  ok(initial.statePill === "disabled" && initial.stateText === "Disabled", "status pill starts Disabled");
  ok(initial.usageCards.length === 3 && initial.usageCards.map((c) => c.period).join(",") === "daily,monthly,session", "usage summary shows daily/monthly/session cards");
  ok(initial.usageCards.every((c) => c.cost === "$0.0000" && c.limitText.includes("Unlimited") && c.barRole === "progressbar" && c.ariaNow === "0"), "usage cards start at $0.0000 unlimited with progressbars");
  ok(initial.usageCards.every((c) => c.ariaText === "Unlimited"), "unlimited progressbars expose aria-valuetext");
  ok(initial.rulesEmptyTitle === "No routing rules yet" && initial.emptyCreate && initial.ruleCount === 0, "rules empty state shown");
  ok(initial.nativeSelects === 0, "no native select/option controls in router panel");
  ok(initial.progressbars === 3 && initial.switches === 2, "accessible progressbars and router/guard switches rendered");
  ok(initial.guardInputs.daily === "" && initial.guardInputs.monthly === "" && initial.guardInputs.session === "" && initial.guardInputs.warn === "80", "guard budget fields start empty and warn at 80%");
  ok(initial.guardNote.includes("local estimates") && initial.guardNote.includes("never auto-approves permissions") && initial.guardNote.includes("never bypasses Pi safety checks"), "guard security note present");
  ok(initial.previewPromptPlaceholder.includes("Paste a sample prompt") && initial.previewLabel === "Test prompt", "preview test prompt textarea present");
  ok(!existsSync(routerFile), "no router.json written before user config changes");
  await shot("model-router-1440.png");

  // 2. Enable router + guard; persist router.json 0600 under configRoot 0700.
  await clickSel('[data-router-toggle="router"]');
  ok(await waitDisk(() => diskConfig()?.enabled === true), "router toggle persists enabled:true to router.json");
  ok(modeOf(routerFile) === 0o600, "router.json written 0600");
  ok(modeOf(configRoot) === 0o700, "router config dir ensured 0700");
  await waitFor(() => app.evaluate(`document.querySelector('[data-router-toggle="router"]')?.getAttribute('aria-checked') === 'true'`), 3000);
  await clickSel('[data-router-toggle="guard"]');
  ok(await waitDisk(() => diskConfig()?.guard?.enabled === true), "guard toggle persists guard.enabled:true");
  await waitFor(() => app.evaluate(`document.querySelector('[data-router-toggle="guard"]')?.getAttribute('aria-checked') === 'true'`), 3000);
  ok(!diskConfig().guard.dailyLimitUsd && !diskConfig().guard.monthlyLimitUsd && !diskConfig().guard.perSessionLimitUsd, "guard stays unlimited until budgets are set");

  // 3. Rule editor validation.
  await clickSel(".router-rule-add");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-rule-editor'))`), 2500);
  await clickSel(".router-rule-save");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-rule-editor-error'))`), 2000);
  const blankErr = await app.evaluate(`document.querySelector('.router-rule-editor-error')?.textContent?.trim()`);
  ok(/Rule name is required/.test(blankErr), "blank rule name validation shown: " + blankErr);

  await setInput(".router-rule-name-input", "Coding fast");
  await setInput(".router-rule-priority-input", "abc");
  await clickSel(".router-rule-save");
  const priorityErr = await app.evaluate(`document.querySelector('.router-rule-editor-error')?.textContent?.trim()`);
  ok(/Priority must be a whole number/.test(priorityErr), "invalid priority validation shown: " + priorityErr);

  await setInput(".router-rule-priority-input", "10");
  await setInput(".router-rule-min-context", "5000");
  await setInput(".router-rule-max-context", "100");
  await clickSel(".router-rule-save");
  const contextErr = await app.evaluate(`document.querySelector('.router-rule-editor-error')?.textContent?.trim()`);
  ok(/Context token limits/.test(contextErr), "min > max context validation shown: " + contextErr);

  await setInput(".router-rule-min-context", "0");
  await setInput(".router-rule-max-context", "100000");
  await setInput(".router-rule-keywords-input", "hotfix, refactor");
  await pickHarness('[data-router-select="task"]', "coding");
  await pickHarness('[data-router-select="provider"]', "mock");
  await pickHarness('[data-router-select="model"]', "mock-model");
  await pickHarness('[data-router-select="thinking"]', "high");
  await clickSel(".router-fallback-add");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-fallback-select'))`), 2000);
  await pickHarness('[data-router-select="fallback"]', "mock/mock-pro");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-model-cost')?.textContent?.trim())`), 2000);
  const editorCost = await app.evaluate(`document.querySelector('.router-model-cost')?.textContent?.trim()`);
  ok(/Pricing not configured/.test(editorCost) || /Input \$0\.00 \/ 1M/.test(editorCost), "editor shows target pricing note: " + editorCost);
  await scrollToSelector(".router-rule-editor");
  await shot("router-rule-editor-1440.png");
  await clickSel(".router-rule-save");
  ok(await waitDisk(() => diskConfig()?.rules?.length === 1), "rule saved to router.json");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.router-rule-card').length === 1`), 4000);
  const savedRule = diskConfig().rules[0];
  ok(savedRule.name === "Coding fast" && savedRule.enabled === true && savedRule.priority === 10, "saved rule name/enabled/priority persisted");
  ok(savedRule.match.task === "coding" && savedRule.match.keywords.join(",") === "hotfix,refactor" && savedRule.match.minContextTokens === 0 && savedRule.match.maxContextTokens === 100000, "saved rule match fields persisted: " + JSON.stringify(savedRule.match));
  ok(savedRule.target.provider === "mock" && savedRule.target.modelId === "mock-model" && savedRule.target.thinking === "high", "saved rule target/thinking persisted");
  ok(Array.isArray(savedRule.fallback) && savedRule.fallback.length === 1 && savedRule.fallback[0].provider === "mock" && savedRule.fallback[0].modelId === "mock-pro", "saved rule fallback persisted");

  const afterRule = await panelState();
  ok(afterRule.ruleCards.length === 1 && afterRule.ruleCards[0].name === "Coding fast" && afterRule.ruleCards[0].enabled === "true", "rule card renders enabled rule");
  ok(afterRule.ruleCards[0].chips.some((c) => /Coding task/.test(c)) && afterRule.ruleCards[0].chips.some((c) => c.includes("hotfix")) && afterRule.ruleCards[0].chips.some((c) => c.includes("0") || c.includes("100,000")), "rule card match chips render task/keywords/context: " + JSON.stringify(afterRule.ruleCards[0].chips));
  ok(afterRule.ruleCards[0].target.includes("mock/mock-model") && afterRule.ruleCards[0].target.includes("thinking high"), "rule card shows target and thinking");
  ok(afterRule.ruleCards[0].fallback.includes("mock/mock-pro"), "rule card shows fallback chain: " + afterRule.ruleCards[0].fallback);

  // 4. Preview: target/reason/matched rule/task/fallback/guard/cost; prompt never persisted.
  const promptSentinel = "ROUTER_SENTINEL_DO_NOT_STORE_77aa";
  const preview1 = await runPreview(`Fix this TypeScript bug hotfix ${promptSentinel}`);
  ok(preview1 && preview1.decision === "allow" && preview1.reasonCode === "rule_match" && preview1.task === "coding", "preview routes coding prompt via rule_match: " + JSON.stringify(preview1 && { d: preview1.decision, r: preview1.reasonCode, t: preview1.task }));
  ok(preview1.target === "mock/mock-model · thinking high", "preview shows routed target and thinking: " + preview1.target);
  ok(preview1.rule.includes("Coding fast") && preview1.rule.includes(savedRule.id), "preview shows matched rule name and id: " + preview1.rule);
  ok(preview1.reason.toLowerCase().includes("matched routing rule"), "preview shows human reason: " + preview1.reason);
  ok(preview1.taskText === "Coding", "preview shows detected task label");
  ok(preview1.fallback === "None — primary target is available", "preview shows fallback chain not needed: " + preview1.fallback);
  ok(preview1.guard === "OK · no limit reached", "preview shows guard ok (enabled, no limit): " + preview1.guard);
  ok(/Pricing unknown — no cost estimated|~\$0\.000000 \(estimated from configured pricing\)/.test(preview1.cost), "preview shows unknown pricing or zero-rate estimate without fake cost: " + preview1.cost);
  ok(preview1.note.includes("never sends or stores your prompt") && preview1.note.includes("Pi permissions"), "preview privacy note shown");
  await sleep(150);
  ok(!readFileSync(routerFile, "utf8").includes(promptSentinel), "preview prompt never written to router.json");
  ok(!existsSync(usageFile) || !readFileSync(usageFile, "utf8").includes(promptSentinel), "preview prompt never written to usage ledger");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.router-rule-card').length === 1`), 2000);

  // 5. Guard budget validation + save (block action).
  await setInput(".router-guard-daily", "-1");
  await clickSel(".router-guard-save");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-guard-error'))`), 2000);
  const limitErr = await app.evaluate(`document.querySelector('.router-guard-error')?.textContent?.trim()`);
  ok(/Limits must be empty/.test(limitErr), "negative budget validation shown: " + limitErr);
  await setInput(".router-guard-daily", "1");
  await setInput(".router-guard-monthly", "10");
  await setInput(".router-guard-session", "0.5");
  await setInput(".router-guard-warn", "75");
  await pickHarness('[data-router-select="guard-action"]', "block");
  await clickSel(".router-guard-save");
  ok(await waitDisk(() => diskConfig()?.guard?.dailyLimitUsd === 1 && diskConfig()?.guard?.monthlyLimitUsd === 10 && diskConfig()?.guard?.perSessionLimitUsd === 0.5 && diskConfig()?.guard?.warnAtPercent === 75 && diskConfig()?.guard?.action === "block"), "guard budgets/action persisted to router.json");
  await waitFor(() => app.evaluate(`document.querySelector('.router-guard-error') === null`), 2000);
  const guardSaved = await panelState();
  ok(guardSaved.guardInputs.daily === "1" && guardSaved.guardInputs.monthly === "10" && guardSaved.guardInputs.session === "0.5" && guardSaved.guardInputs.warn === "75", "guard inputs reflect saved budgets");
  ok(guardSaved.guardAction.includes("Block"), "guard action select shows Block");

  // Downgrade action validation requires a target model.
  await pickHarness('[data-router-select="guard-action"]', "downgrade");
  await clickSel(".router-guard-save");
  await waitFor(() => app.evaluate(`document.querySelector('.router-guard-error')?.textContent?.includes('Choose a downgrade')`), 2000);
  ok(true, "downgrade action without target model is rejected");
  // restore block action for seeded usage checks
  await pickHarness('[data-router-select="guard-action"]', "block");
  await clickSel(".router-guard-save");
  await waitDisk(() => diskConfig()?.guard?.action === "block");

  // 6. Usage summary + progress bars from recorded usage (warning at 90%).
  await app.evaluate(`window.piDesktop.router.recordUsage({ provider: "mock", modelId: "mock-model", inputTokens: 900, outputTokens: 100, costUsd: 0.9 })`);
  await clickSel(".router-usage-refresh");
  await waitFor(() => app.evaluate(`document.querySelector('.router-usage-card[data-period="daily"]')?.dataset.spent === "0.9"`), 4000);
  const usageWarn = await panelState();
  const dailyWarn = usageWarn.usageCards.find((c) => c.period === "daily");
  ok(dailyWarn.spent === "0.9" && dailyWarn.limit === "1" && dailyWarn.cost === "$0.9000" && dailyWarn.fillWidth === "90%" && /is-warning/.test(dailyWarn.fillClass), "daily usage progress bar shows 90% warning: " + JSON.stringify(dailyWarn));
  ok(dailyWarn.ariaNow === "90" && dailyWarn.ariaText === "$0.9000 of $1.00", "usage progressbar aria values reflect spend/limit");
  ok(usageWarn.modelRows.some((row) => row.model === "mock/mock-model" && row.text.includes("1,000") && row.text.includes("1 req") && row.text.includes("$0.9000")), "per-model usage breakdown shown: " + JSON.stringify(usageWarn.modelRows));
  ok(/Warning/.test(usageWarn.stateText) && usageWarn.statePill === "warning", "hero state pill shows Warning at 90% (warnAtPercent 75)");
  const warnPreview = await runPreview("Hello");
  ok(warnPreview && warnPreview.decision === "warn" && warnPreview.reasonCode === "guard_warn", "preview warns within guard threshold: " + JSON.stringify(warnPreview && { d: warnPreview.decision, r: warnPreview.reasonCode }));
  ok(warnPreview.guard.startsWith("Warning") && warnPreview.guard.includes("Today") && warnPreview.guard.includes("$0.9000 / $1.00"), "preview guard detail shows period/spend/limit: " + warnPreview.guard);

  // Exceed daily limit -> block decision + Limit reached pill.
  await app.evaluate(`window.piDesktop.router.recordUsage({ provider: "mock", modelId: "mock-model", inputTokens: 200, outputTokens: 50, costUsd: 0.2 })`);
  await clickSel(".router-usage-refresh");
  await waitFor(() => app.evaluate(`document.querySelector('.router-usage-card[data-period="daily"]')?.dataset.spent === "1.1"`), 4000);
  const usageLimit = await panelState();
  const dailyLimit = usageLimit.usageCards.find((c) => c.period === "daily");
  ok(dailyLimit.spent === "1.1" && dailyLimit.fillWidth === "100%" && /is-limit/.test(dailyLimit.fillClass), "usage bar clamps to 100% with limit tone: " + JSON.stringify(dailyLimit));
  ok(usageLimit.statePill === "limit" && usageLimit.stateText === "Limit reached", "hero state pill shows Limit reached: " + JSON.stringify({ s: usageLimit.statePill, t: usageLimit.stateText }));
  const blockPreview = await runPreview("Hello");
  ok(blockPreview && blockPreview.decision === "block" && blockPreview.reasonCode === "guard_limit_block" && blockPreview.decisionText === "Block", "preview blocks over-limit prompt: " + JSON.stringify(blockPreview && { d: blockPreview.decision, r: blockPreview.reasonCode }));
  ok(blockPreview.target === "No model change" && blockPreview.guard.startsWith("Limit reached") && blockPreview.guard.includes("Today") && blockPreview.guard.includes("$1.1000 / $1.00"), "blocked preview shows no target and limit details: " + JSON.stringify({ t: blockPreview.target, g: blockPreview.guard }));
  await scrollToSelector(".router-guard-section");
  await shot("router-guard-usage-1440.png");

  // 7. Downgrade action with target model -> preview downgrades.
  await pickHarness('[data-router-select="guard-action"]', "downgrade");
  await pickHarness('[data-router-select="guard-downgrade"]', "mock/mock-pro");
  await clickSel(".router-guard-save");
  ok(await waitDisk(() => diskConfig()?.guard?.action === "downgrade" && diskConfig()?.guard?.downgrade?.provider === "mock" && diskConfig()?.guard?.downgrade?.modelId === "mock-pro"), "downgrade action + target persisted");
  await clickSel(".router-usage-refresh");
  await waitFor(() => app.evaluate(`document.querySelector('.router-state-pill')?.dataset.routerState === 'downgrade'`), 4000);
  const downPreview = await runPreview("Hello");
  ok(downPreview && downPreview.decision === "downgrade" && downPreview.reasonCode === "guard_limit_downgrade" && downPreview.target === "mock/mock-pro", "preview downgrades to configured model: " + JSON.stringify(downPreview && { d: downPreview.decision, r: downPreview.reasonCode, t: downPreview.target }));

  // 8. Estimated cost preview with configured pricing (set via IPC -> broadcast reload).
  await app.evaluate(`(async () => {
    const cfg = await window.piDesktop.router.getConfig();
    cfg.pricing = { "mock/mock-model": { inputPerMillion: 2, outputPerMillion: 8 } };
    await window.piDesktop.router.setConfig(cfg);
  })()`);
  await sleep(260);
  const pricedCfg = diskConfig();
  ok(pricedCfg.pricing?.["mock/mock-model"]?.inputPerMillion === 2, "pricing config persisted through IPC");
  // Guard action downgrade over limit targets mock-pro which has unknown pricing; switch to warn to inspect routed target cost.
  await pickHarness('[data-router-select="guard-action"]', "block");
  await clickSel(".router-guard-save");
  await waitDisk(() => diskConfig()?.guard?.action === "block");
  const pricedPreview = await runPreview("Fix this TypeScript bug hotfix");
  ok(pricedPreview && pricedPreview.decision === "block", "preview still blocks over limit with pricing configured");
  // reset usage momentarily to preview allow + estimated cost
  await clickSel(".router-usage-reset");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-confirm-dialog'))`), 2500);
  const resetDialog = await app.evaluate(`(() => {
    const dialog = document.querySelector('.router-confirm-dialog');
    const accept = dialog?.querySelector('.router-confirm-accept');
    const cancel = dialog?.querySelector('.router-confirm-cancel');
    return {
      role: dialog?.getAttribute('role') || '',
      title: dialog?.querySelector('.router-confirm-title')?.textContent?.trim() || '',
      desc: dialog?.querySelector('.router-confirm-desc')?.textContent?.trim() || '',
      acceptText: accept?.textContent?.trim() || '',
      acceptClass: accept?.className || '',
      focusedCancel: document.activeElement === cancel,
    };
  })()`);
  ok(resetDialog.role === "alertdialog" && resetDialog.title === "Reset usage ledger" && resetDialog.desc.includes("cannot be undone") && resetDialog.desc.includes("Router rules and budgets stay unchanged"), "reset usage confirm dialog explains irreversibility and preservation: " + JSON.stringify(resetDialog));
  ok(resetDialog.acceptText === "Reset usage" && /btn-danger/.test(resetDialog.acceptClass) && resetDialog.focusedCancel === true, "reset confirm uses danger button and focuses cancel");
  await clickSel(".router-confirm-cancel");
  await waitFor(() => app.evaluate(`!document.querySelector('.router-confirm-dialog')`), 2000);
  ok(diskUsage().entries.length >= 2, "cancel reset keeps usage entries");
  await clickSel(".router-usage-reset");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-confirm-dialog'))`), 2500);
  await clickSel(".router-confirm-accept");
  ok(await waitDisk(() => diskUsage().entries.length === 0), "confirm reset clears usage ledger");
  await waitFor(() => app.evaluate(`document.querySelector('.router-usage-card[data-period="daily"]')?.dataset.spent === '0'`), 4000);
  const afterResetState = await panelState();
  ok(afterResetState.usageCards.every((c) => c.cost === "$0.0000") && afterResetState.statePill === "ok", "summary resets to zero and guard pill returns OK: " + JSON.stringify({ pill: afterResetState.statePill, cards: afterResetState.usageCards.map((c) => c.cost) }));
  ok(diskConfig().rules.length === 1 && diskConfig().guard.dailyLimitUsd === 1, "reset usage preserves rules and budgets");
  const resetPreview = await runPreview("Fix this TypeScript bug hotfix");
  ok(resetPreview && resetPreview.decision === "allow" && resetPreview.reasonCode === "rule_match", "preview allows again after reset");
  ok(/^~\$0\.\d{6} \(estimated from configured pricing\)$/.test(resetPreview.cost), "preview shows estimated cost from configured pricing: " + resetPreview.cost);

  // 9. Fallback preview when primary target unavailable (via IPC config update).
  await app.evaluate(`(async () => {
    const cfg = await window.piDesktop.router.getConfig();
    cfg.rules[0].target.modelId = "missing-model";
    await window.piDesktop.router.setConfig(cfg);
  })()`);
  await sleep(260);
  const fallbackPreview = await runPreview("Fix this TypeScript bug hotfix");
  ok(fallbackPreview && fallbackPreview.reasonCode === "fallback_used" && fallbackPreview.decision === "allow", "preview falls back when target is unavailable: " + JSON.stringify(fallbackPreview && { r: fallbackPreview.reasonCode, d: fallbackPreview.decision }));
  ok(fallbackPreview.target.startsWith("mock/mock-pro") && fallbackPreview.fallback.includes("Fallback used:") && fallbackPreview.fallback.includes("missing-model") && fallbackPreview.fallback.includes("(unavailable)") && fallbackPreview.fallback.includes("mock/mock-pro"), "preview fallback chain marks unavailable target and chosen fallback: " + fallbackPreview.fallback);
  await app.evaluate(`(async () => {
    const cfg = await window.piDesktop.router.getConfig();
    cfg.rules[0].target.modelId = "mock-model";
    await window.piDesktop.router.setConfig(cfg);
  })()`);
  await sleep(260);
  ok(diskConfig().rules[0].target.modelId === "mock-model", "rule target restored to mock-model");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-rule-card'))`), 3000);

  // 10. Rule edit/delete confirm (second temporary rule).
  await clickSel(".router-rule-add");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-rule-editor'))`), 2500);
  await setInput(".router-rule-name-input", "Temp rule");
  await pickHarness('[data-router-select="task"]', "general");
  await pickHarness('[data-router-select="provider"]', "mock");
  await pickHarness('[data-router-select="model"]', "mock-pro");
  await clickSel(".router-rule-save");
  ok(await waitDisk(() => diskConfig()?.rules?.length === 2), "second rule created");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.router-rule-card').length === 2`), 4000);
  const tempId = diskConfig().rules.find((r) => r.name === "Temp rule")?.id;
  await clickSel(`.router-rule-card[data-rule-id="${tempId}"] .router-rule-delete`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-confirm-dialog'))`), 2500);
  const delDialog = await app.evaluate(`(() => {
    const dialog = document.querySelector('.router-confirm-dialog');
    return {
      title: dialog?.querySelector('.router-confirm-title')?.textContent?.trim() || '',
      desc: dialog?.querySelector('.router-confirm-desc')?.textContent?.trim() || '',
      accept: dialog?.querySelector('.router-confirm-accept')?.textContent?.trim() || '',
    };
  })()`);
  ok(delDialog.title === "Delete routing rule" && delDialog.desc.includes("Temp rule") && delDialog.accept === "Delete rule", "delete rule confirmation shown: " + JSON.stringify(delDialog));
  await clickSel(".router-confirm-cancel");
  await waitFor(() => app.evaluate(`!document.querySelector('.router-confirm-dialog')`), 2000);
  ok(diskConfig().rules.length === 2, "cancel delete keeps rule");
  await clickSel(`.router-rule-card[data-rule-id="${tempId}"] .router-rule-delete`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.router-confirm-dialog'))`), 2500);
  await clickSel(".router-confirm-accept");
  ok(await waitDisk(() => diskConfig()?.rules?.length === 1), "confirm delete removes rule");
  await waitFor(() => app.evaluate(`document.querySelectorAll('.router-rule-card').length === 1`), 4000);

  // 11. Routed send + usage recording from assistant message_end.
  const beforeRequests = mock.requests.length;
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))`);
  await sleep(250);
  if (await app.evaluate(`Boolean(document.querySelector('.modal-settings'))`)) {
    await app.evaluate(`document.querySelector('.modal-settings .modal-close')?.click()`);
    await sleep(220);
  }
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-settings')`), 4000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.composer-input'))`), 4000);
  await app.evaluate(`document.querySelector('.composer-input')?.focus()`);
  await app.evaluate(`(() => {
    const ta = document.querySelector('.composer-input');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, "Fix this TypeScript bug hotfix");
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(80);
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(() => mock.requests.length > beforeRequests, 15000);
  await waitReady(app, 20000);
  await sleep(300);
  const sentLedger = diskUsage();
  ok(sentLedger.entries.length >= 1, "assistant usage recorded in usage ledger after routed send: " + sentLedger.entries.length);
  const lastEntry = sentLedger.entries[sentLedger.entries.length - 1];
  ok(lastEntry.provider === "mock" && lastEntry.modelId === "mock-model" && lastEntry.inputTokens === 100 && lastEntry.outputTokens === 20, "ledger entry stores provider/model/tokens from Pi usage: " + JSON.stringify(lastEntry));
  ok(lastEntry.estimated === true && typeof lastEntry.costUsd === "number" && lastEntry.costUsd >= 0, "ledger cost is computed/estimated, never fabricated actual");
  ok(!readFileSync(usageFile, "utf8").includes("Fix this TypeScript bug hotfix"), "usage ledger stores no prompt bodies");
  ok(await app.evaluate(`document.body.textContent.includes('Routed to mock/mock-model') || document.querySelectorAll('.toast').length > 0`), "routing toast or toast feedback shown after send");

  // Reopen settings for visual checks.
  await openSettings();
  await clickCategory("models");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('#settings-panel-models [data-settings-section="routing"] .model-router-settings .router-rule-card'))`), 5000);

  // 12. 1024×600 fit: no horizontal overflow, card/button containment, pane scrolls.
  await metrics(1024, 600);
  await sleep(320);
  await scrollToSelector('#settings-panel-models [data-settings-section="routing"]');
  const fit1024 = await app.evaluate(`(() => {
    const modal = document.querySelector('.modal-settings');
    const pane = document.querySelector('#settings-panel-models');
    const section = pane?.querySelector('[data-settings-section="routing"]');
    const settings = section?.querySelector('.model-router-settings');
    const paneRect = pane?.getBoundingClientRect();
    const overflowing = [...(settings?.querySelectorAll('*') || [])]
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && (rect.right > paneRect.right + 1 || rect.left < paneRect.left - 1);
      })
      .slice(0, 5)
      .map((el) => el.className || el.tagName);
    const card = settings?.querySelector('.router-rule-card');
    const cardRect = card?.getBoundingClientRect();
    const cardButtonsOverflow = [...(card?.querySelectorAll('button') || [])].some((button) => {
      const b = button.getBoundingClientRect();
      return b.left < cardRect.left - 1 || b.right > cardRect.right + 1;
    });
    const hero = settings?.querySelector('.router-hero');
    return {
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      bodyOverflow: document.body.scrollWidth - window.innerWidth,
      paneOverflow: pane ? pane.scrollWidth - pane.clientWidth : -1,
      settingsOverflow: settings ? settings.scrollWidth - settings.clientWidth : -1,
      modalRight: modal ? modal.getBoundingClientRect().right : 0,
      overflowing,
      cardButtonsOverflow,
      paneScrollable: pane ? pane.scrollHeight > pane.clientHeight + 10 : false,
      heroVisible: Boolean(hero?.getClientRects().length),
      usageCards: settings?.querySelectorAll('.router-usage-card').length || 0,
    };
  })()`);
  ok(fit1024.heroVisible && fit1024.usageCards === 3, "router panel visible with usage cards at 1024×600");
  ok(fit1024.docOverflow <= 0 && fit1024.bodyOverflow <= 0 && fit1024.paneOverflow <= 1 && fit1024.settingsOverflow <= 1, "no horizontal overflow at 1024×600: " + JSON.stringify(fit1024));
  ok(fit1024.overflowing.length === 0, "no router element escapes the settings pane at 1024×600: " + JSON.stringify(fit1024.overflowing));
  ok(fit1024.cardButtonsOverflow === false, "rule card buttons fit inside card at 1024×600");
  ok(fit1024.paneScrollable, "Models pane scrolls inside modal at 1024×600");
  await shot("model-router-1024.png");
  await metrics(1440, 920);
  await sleep(260);

  // 13. RTL sanity: layout flips, no horizontal overflow.
  await scrollToSelector('#settings-panel-models [data-settings-section="routing"]');
  await app.evaluate(`(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; })()`);
  await sleep(240);
  const rtl = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-models');
    const hero = document.querySelector('.model-router-settings .router-hero');
    const card = document.querySelector('.model-router-settings .router-rule-card');
    const usageRow = document.querySelector('.model-router-settings .router-usage-model-row');
    return {
      heroDir: getComputedStyle(hero).direction,
      cardDir: getComputedStyle(card).direction,
      usageDir: usageRow ? getComputedStyle(usageRow).direction : getComputedStyle(document.querySelector('.router-usage-card')).direction,
      paneDir: getComputedStyle(pane).direction,
      paneOverflow: pane.scrollWidth - pane.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);
  ok(rtl.heroDir === "rtl" && rtl.cardDir === "rtl" && rtl.usageDir === "rtl" && rtl.paneDir === "rtl", "router panel follows RTL direction: " + JSON.stringify(rtl));
  ok(rtl.paneOverflow <= 1 && rtl.docOverflow <= 0, "no horizontal overflow in RTL: " + JSON.stringify(rtl));
  await app.evaluate(`(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; })()`);
  await sleep(180);

  // 14. Forest Terminal recolor via theme variables.
  await clickCategory("models");
  const nocturne = await app.evaluate(`(() => {
    const hero = document.querySelector('.model-router-settings .router-hero');
    const section = document.querySelector('.model-router-settings .router-section');
    const card = document.querySelector('.model-router-settings .router-rule-card');
    return {
      heroBg: getComputedStyle(hero).backgroundColor,
      sectionBg: getComputedStyle(section).backgroundColor,
      cardBg: getComputedStyle(card).backgroundColor,
      cardBorder: getComputedStyle(card).borderColor,
      ruleNameColor: getComputedStyle(card.querySelector('.router-rule-name')).color,
    };
  })()`);
  const forestTheme = await app.evaluate(`(async () => {
    const list = await window.piDesktop.themes.list();
    const forest = list.themes.find((theme) => theme.id === 'forest-terminal');
    await window.piDesktop.themes.setActive('forest-terminal');
    return forest ? { bg: forest.tokens.bg.toLowerCase(), accent: forest.tokens.accent.toLowerCase() } : null;
  })()`);
  ok(Boolean(forestTheme), "Forest Terminal theme available");
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'forest-terminal'`), 5000);
  await waitFor(() => app.evaluate(`document.documentElement.style.getPropertyValue('--stage').trim().toLowerCase() === ${JSON.stringify(forestTheme?.bg || "")}`), 4000);
  await sleep(220);
  const forest = await app.evaluate(`(() => {
    const hero = document.querySelector('.model-router-settings .router-hero');
    const section = document.querySelector('.model-router-settings .router-section');
    const card = document.querySelector('.model-router-settings .router-rule-card');
    return {
      heroBg: getComputedStyle(hero).backgroundColor,
      sectionBg: getComputedStyle(section).backgroundColor,
      cardBg: getComputedStyle(card).backgroundColor,
      cardBorder: getComputedStyle(card).borderColor,
      ruleNameColor: getComputedStyle(card.querySelector('.router-rule-name')).color,
      stage: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim().toLowerCase(),
    };
  })()`);
  ok(forest.stage === forestTheme.bg, "Forest Terminal --stage active while router settings open");
  ok(
    forest.heroBg !== nocturne.heroBg && forest.sectionBg !== nocturne.sectionBg && forest.cardBg !== nocturne.cardBg && forest.cardBorder !== nocturne.cardBorder,
    `router hero/section/cards recolor under Forest Terminal (${nocturne.heroBg} -> ${forest.heroBg}; ${nocturne.cardBg} -> ${forest.cardBg})`,
  );
  await app.evaluate(`window.piDesktop.themes.setActive('nocturne')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'nocturne'`), 5000);
  await sleep(180);

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "no console errors during router flow: " + JSON.stringify(badConsole.slice(0, 3)));
  const fatalLogs = logs.join("").split("\n").filter((line) => /Unhandled|TypeError|ReferenceError/.test(line));
  ok(fatalLogs.length === 0, "no fatal main/renderer log errors: " + JSON.stringify(fatalLogs.slice(0, 3)));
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

/**
 * router-backend — Model Router + Usage/Cost Guard backend contract:
 * `<configRoot>/router.json` + `<configRoot>/usage-ledger.json` (0700 dir,
 * 0600 atomic writes, 2 MB cap, corrupt fallback, temp cleanup), strict config
 * validation, bounded usage ledger rollups (today/month/session/provider/model,
 * 90-day/5000-entry caps), pricing-derived cost, reset, preview route with no
 * prompt persistence, guard decisions, and static IPC/preload/UI wiring.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let checks = 0;
const ok = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
  checks += 1;
};

function expectThrow(fn, code, label, re) {
  let err = null;
  try {
    fn();
  } catch (error) {
    err = error;
  }
  ok(err instanceof Error, "throws: " + label);
  ok(err && err.code === code, `${label} code ${code} (got ${err ? err.code : "none"}: ${err ? err.message : ""})`);
  if (re) ok(err && re.test(err.message), `${label} message matches ${re}: ${err ? err.message : ""}`);
}

const tmp = mkdtempSync(path.join(os.tmpdir(), "router-backend-"));
const bundleFile = path.join(tmp, "router.mjs");
const modeOf = (file) => statSync(file).mode & 0o777;
const base = new Date(2027, 0, 15, 12, 0, 0, 0).getTime();

try {
  await build({ entryPoints: ["electron/router.ts"], bundle: true, format: "esm", outfile: bundleFile, platform: "node" });
  const router = await import(pathToFileURL(bundleFile).href);
  const {
    loadRouterConfig,
    saveRouterConfig,
    loadUsageLedger,
    recordUsage,
    getUsageSummary,
    resetUsage,
    previewRoute,
    routerConfigPath,
    usageLedgerPath,
    defaultRouterConfig,
    ROUTER_CONFIG_FILENAME,
    ROUTER_USAGE_FILENAME,
  } = router;

  const emptyRoot = path.join(tmp, "empty-config");
  ok(loadRouterConfig(emptyRoot).enabled === false && loadRouterConfig(emptyRoot).guard.enabled === false, "missing router.json loads disabled defaults");
  ok(!existsSync(emptyRoot), "loading missing config does not create directories");

  // 1. Config persistence, permissions, atomic temp cleanup.
  const root = path.join(tmp, "config", "pi-nook");
  const configPath = routerConfigPath(root);
  ok(configPath === path.join(root, ROUTER_CONFIG_FILENAME) && usageLedgerPath(root) === path.join(root, ROUTER_USAGE_FILENAME), "config paths resolve under configRoot");
  const config = {
    version: 1,
    enabled: true,
    rules: [
      {
        id: "coding-fast",
        name: "Coding to fast",
        enabled: true,
        priority: 10,
        match: { task: "coding", keywords: ["hotfix"] },
        target: { provider: "mock", modelId: "mock-model", thinking: "high" },
        fallback: [{ provider: "mock", modelId: "fallback-model" }],
      },
    ],
    guard: {
      enabled: true,
      dailyLimitUsd: 2,
      monthlyLimitUsd: 20,
      perSessionLimitUsd: 1,
      warnAtPercent: 80,
      action: "block",
      downgrade: { provider: "mock", modelId: "cheap-model" },
    },
    pricing: { "mock/mock-model": { inputPerMillion: 2, outputPerMillion: 8 } },
  };
  const saved = saveRouterConfig(root, config);
  ok(saved.enabled === true && saved.rules.length === 1 && saved.rules[0].id === "coding-fast", "saveRouterConfig returns normalized config");
  ok(existsSync(configPath), "router.json created");
  ok(modeOf(root) === 0o700, "config directory mode 0700");
  ok(modeOf(configPath) === 0o600, "router.json mode 0600");
  ok(readdirSync(root).every((name) => !name.endsWith(".tmp")), "no temp artifacts remain after config save");
  ok(JSON.parse(readFileSync(configPath, "utf8")).rules[0].target.thinking === "high", "router.json persists thinking level");
  ok(loadRouterConfig(root).guard.dailyLimitUsd === 2, "loadRouterConfig round-trips");
  chmodSync(configPath, 0o644);
  saveRouterConfig(root, { ...saved, enabled: false });
  ok(modeOf(configPath) === 0o600, "re-save restores 0600 permissions");

  // 2. Strict validation rejects bad config and leaves existing file intact.
  const before = readFileSync(configPath, "utf8");
  expectThrow(() => saveRouterConfig(root, { ...config, unknown: true }), "EINVAL", "unknown config field");
  expectThrow(() => saveRouterConfig(root, { ...config, apiKey: "sk-1234567890abcdefghijklmnop" }), "ESECRET", "secret config field");
  expectThrow(() => saveRouterConfig(root, { ...config, rules: [{ ...config.rules[0], id: "BAD ID" }] }), "EINVAL", "bad rule id");
  expectThrow(() => saveRouterConfig(root, { ...config, rules: [{ ...config.rules[0], name: "key sk-1234567890abcdefghijklmnop" }] }), "ESECRET", "secret in rule name");
  expectThrow(() => saveRouterConfig(root, { ...config, guard: { ...config.guard, dailyLimitUsd: -5 } }), "EINVAL", "negative limit");
  const downgradeNullConfig = saveRouterConfig(root, { ...config, guard: { ...config.guard, action: "downgrade", downgrade: null } });
  ok(downgradeNullConfig.guard.action === "downgrade" && downgradeNullConfig.guard.downgrade === null, "downgrade action without target is schema-valid and degrades to unavailable at evaluation");
  // restore previous config text comparison baseline after the intentional save
  writeFileSync(configPath, before, { mode: 0o600 });
  expectThrow(() => saveRouterConfig(root, { ...config, pricing: { "mock/m": { inputPerMillion: -1 } } }), "EINVAL", "negative pricing");
  expectThrow(() => saveRouterConfig(root, { ...config, pricing: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`mock/m${i}`, { inputPerMillion: 1 }])) }), "EINVAL", "pricing entries cap");
  ok(readFileSync(configPath, "utf8") === before, "failed config saves do not modify router.json");

  // 3. Corrupt/oversized config fallback.
  const corruptRoot = path.join(tmp, "corrupt-config");
  mkdirSync(corruptRoot, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(corruptRoot, ROUTER_CONFIG_FILENAME), "{not json", { mode: 0o600 });
  ok(loadRouterConfig(corruptRoot).enabled === false && loadRouterConfig(corruptRoot).rules.length === 0, "corrupt router.json falls back to defaults");
  writeFileSync(path.join(corruptRoot, ROUTER_CONFIG_FILENAME), JSON.stringify({ ...config, unknown: true }), { mode: 0o600 });
  ok(loadRouterConfig(corruptRoot).enabled === false, "invalid-schema router.json falls back to defaults");
  writeFileSync(path.join(corruptRoot, ROUTER_CONFIG_FILENAME), "x".repeat(2 * 1024 * 1024 + 100), { mode: 0o600 });
  ok(loadRouterConfig(corruptRoot).enabled === false, "oversized router.json ignored");

  // 4. Usage ledger: record, computed cost, unknown pricing, validation.
  const usageRoot = path.join(tmp, "usage-config");
  const usagePath = usageLedgerPath(usageRoot);
  saveRouterConfig(usageRoot, config);
  const rec1 = recordUsage(
    usageRoot,
    {
      provider: "mock",
      modelId: "mock-model",
      sessionId: "sess-1",
      inputTokens: 100000,
      outputTokens: 50000,
      cacheReadTokens: 1000,
      cacheWriteTokens: 500,
    },
    { now: base },
  );
  ok(rec1.ok === true && rec1.entry.id.startsWith("usg_") && rec1.entry.timestamp === new Date(base).toISOString(), "recordUsage creates id and ISO timestamp from injected clock");
  ok(Math.abs(rec1.entry.costUsd - (0.2 + 0.4)) < 1e-9, "recordUsage computes cost from config pricing");
  ok(rec1.entry.estimated === true && rec1.count === 1, "computed cost flagged estimated");
  ok(modeOf(usageRoot) === 0o700 && modeOf(usagePath) === 0o600, "usage ledger dir 0700 file 0600");
  const recUnknown = recordUsage(usageRoot, { provider: "mock", modelId: "no-pricing", inputTokens: 1000, outputTokens: 100 }, { now: base + 1000 });
  ok(recUnknown.entry.costUsd === 0 && recUnknown.entry.estimated === true, "unknown pricing records 0 + estimated:true (no fake cost)");
  const recActual = recordUsage(usageRoot, { provider: "mock", modelId: "mock-model", sessionId: "sess-1", inputTokens: 10, outputTokens: 5, costUsd: 0.3, estimated: false, durationMs: 42 }, { now: base + 2000 });
  ok(recActual.entry.costUsd === 0.3 && recActual.entry.estimated === undefined && recActual.entry.durationMs === 42, "explicit actual cost preserved without estimated flag");
  expectThrow(() => recordUsage(usageRoot, { provider: "mock", modelId: "m", prompt: "hello" }, { now: base }), "ESECRET", "record rejects prompt field");
  expectThrow(() => recordUsage(usageRoot, { provider: "mock", modelId: "m", body: "secret" }, { now: base }), "ESECRET", "record rejects body field");
  expectThrow(() => recordUsage(usageRoot, { provider: "mock", modelId: "sk-1234567890abcdefghijklmnop" }, { now: base }), "ESECRET", "record rejects secret in modelId");
  expectThrow(() => recordUsage(usageRoot, { provider: "mock", modelId: "m", inputTokens: -1 }, { now: base }), "EINVAL", "negative tokens rejected");
  expectThrow(() => recordUsage(usageRoot, { provider: "mock", modelId: "m", inputTokens: 1.5 }, { now: base }), "EINVAL", "fractional tokens rejected");
  expectThrow(() => recordUsage(usageRoot, { provider: "BAD PROVIDER", modelId: "m" }, { now: base }), "EINVAL", "bad provider id rejected");
  expectThrow(() => recordUsage(usageRoot, { provider: "mock", modelId: "m", costUsd: -1 }, { now: base }), "EINVAL", "negative cost rejected");
  expectThrow(() => recordUsage(usageRoot, { provider: "mock", modelId: "m", unknownField: 1 }, { now: base }), "EINVAL", "unknown usage field rejected");
  expectThrow(() => recordUsage(usageRoot, "nope", { now: base }), "EINVAL", "non-object usage rejected");
  const ledgerText = readFileSync(usagePath, "utf8");
  ok(!/prompt|messages|secret/i.test(ledgerText), "usage ledger contains no prompt/secret fields");

  // 5. Summary rollups and session filtering.
  const summary = getUsageSummary(usageRoot, { now: base + 3000, sessionId: "sess-1" });
  ok(summary.today.requests === 3 && summary.month.requests === 3, "summary today/month count recorded entries");
  ok(summary.session.requests === 2 && Math.abs(summary.session.costUsd - 0.9) < 1e-9, "summary session filters by sessionId");
  ok(summary.byModel["mock/mock-model"].requests === 2 && summary.byModel["mock/no-pricing"].requests === 1, "summary byModel rollup");
  ok(summary.byProvider.mock.requests === 3, "summary byProvider rollup");
  ok(summary.today.totalTokens === 100000 + 50000 + 1000 + 500 + 1000 + 100 + 10 + 5, "summary totalTokens sums all token fields");
  ok(summary.guard.enabled === true && summary.guard.status === "warning" && summary.guard.period === "session" && summary.guard.checks.daily.limitUsd === 2, "summary includes guard evaluation (session at 90% warns)");
  const noSession = getUsageSummary(usageRoot, { now: base + 3000 });
  ok(noSession.session.requests === 0 && noSession.sessionId === null, "summary without sessionId has empty session bucket");

  // 6. Day/month rollover with injected clock.
  const nextDay = new Date(2027, 0, 16, 9, 0, 0, 0).getTime();
  const nextDaySummary = getUsageSummary(usageRoot, { now: nextDay });
  ok(nextDaySummary.today.requests === 0 && nextDaySummary.month.requests === 3, "next local day resets today but keeps month");
  const nextMonth = new Date(2027, 1, 1, 9, 0, 0, 0).getTime();
  const nextMonthSummary = getUsageSummary(usageRoot, { now: nextMonth });
  ok(nextMonthSummary.today.requests === 0 && nextMonthSummary.month.requests === 0, "next local month resets both today and month buckets");
  // Fresh root for month rollover record: entry created in month A visible in month B? Summary computed from all entries filtered by month key.
  ok(nextMonthSummary.generatedAt === nextMonth, "summary uses injected clock");

  // 7. Ledger pruning/seeding: >90 days and >5000 entries bounded.
  const seedRoot = path.join(tmp, "seed-config");
  mkdirSync(seedRoot, { recursive: true, mode: 0o700 });
  const seedEntries = [];
  for (let i = 0; i < 5005; i += 1) {
    seedEntries.push({
      id: `seed${i}`,
      timestamp: new Date(base - 10 * 24 * 3600 * 1000 + i * 1000).toISOString(),
      provider: "mock",
      modelId: "m",
      inputTokens: 1,
      outputTokens: 1,
      costUsd: 0.01,
    });
  }
  seedEntries.push({ id: "old1", timestamp: new Date(base - 120 * 24 * 3600 * 1000).toISOString(), provider: "mock", modelId: "m", inputTokens: 1, outputTokens: 1, costUsd: 5 });
  seedEntries.push({ id: "bad1", timestamp: "not-a-date", provider: "mock", modelId: "m", inputTokens: 1, outputTokens: 1 });
  seedEntries.push({ id: "secret1", timestamp: new Date(base - 1000).toISOString(), provider: "mock", modelId: "m", sessionId: "sk-1234567890abcdefghijklmnop", inputTokens: 1, outputTokens: 1 });
  seedEntries.push({ id: "seed5004", timestamp: new Date(base - 500).toISOString(), provider: "mock", modelId: "m", inputTokens: 1, outputTokens: 1 });
  writeFileSync(path.join(seedRoot, ROUTER_USAGE_FILENAME), JSON.stringify({ version: 1, entries: seedEntries }, null, 2), { mode: 0o600, encoding: "utf8" });
  const seededLedger = loadUsageLedger(seedRoot, { now: base });
  ok(seededLedger.entries.length <= 5000, `ledger bounded to 5000 entries (got ${seededLedger.entries.length})`);
  ok(seededLedger.entries.length === 5000, "duplicate ids/old/bad/secret entries dropped before cap");
  ok(!seededLedger.entries.some((e) => e.id === "old1" || e.id === "bad1" || e.id === "secret1"), "expired/malformed/secret ledger entries skipped");
  ok(!seededLedger.entries.some((e) => e.id === "seed0" || e.id === "seed1" || e.id === "seed2" || e.id === "seed3" || e.id === "seed4"), "oldest entries pruned when over cap");
  ok(seededLedger.entries[seededLedger.entries.length - 1].id === "seed5004", "newest entry retained after pruning");
  const seedSummary = getUsageSummary(seedRoot, { now: base });
  ok(seedSummary.month.requests === 5000, "summary sees bounded entries");
  writeFileSync(path.join(seedRoot, ROUTER_USAGE_FILENAME), "{broken", { mode: 0o600 });
  ok(loadUsageLedger(seedRoot, { now: base }).entries.length === 0, "corrupt usage ledger falls back to empty");
  writeFileSync(path.join(seedRoot, ROUTER_USAGE_FILENAME), "x".repeat(2 * 1024 * 1024 + 100), { mode: 0o600 });
  ok(loadUsageLedger(seedRoot, { now: base }).entries.length === 0, "oversized usage ledger ignored");
  const recovered = recordUsage(seedRoot, { provider: "mock", modelId: "m", inputTokens: 5, outputTokens: 5 }, { now: base });
  ok(recovered.ok && recovered.count === 1, "ledger recovers after corrupt/oversized file");

  // 8. Reset usage.
  const reset = resetUsage(usageRoot, { now: base + 4000 });
  ok(reset.ok === true && reset.cleared === 3 && reset.summary.today.requests === 0 && reset.summary.month.costUsd === 0, "resetUsage clears ledger and returns summary");
  ok(JSON.parse(readFileSync(usagePath, "utf8")).entries.length === 0, "reset writes empty ledger");
  ok(getUsageSummary(usageRoot, { now: base + 4000 }).today.requests === 0, "summary empty after reset");
  ok(loadRouterConfig(usageRoot).rules.length === 1, "reset usage preserves router rules");

  // 9. Preview route: no prompt persistence, guard decisions.
  const promptSentinel = "UNIQUE_PROMPT_SENTINEL_9f8a7b6c";
  const preview = previewRoute(
    usageRoot,
    {
      prompt: `Fix this TypeScript bug hotfix ${promptSentinel}`,
      provider: "mock",
      modelId: "current-model",
      availableModels: [{ provider: "mock", id: "mock-model" }, { provider: "mock", id: "fallback-model" }, { provider: "mock", id: "cheap-model" }],
    },
    { now: base + 5000 },
  );
  ok(preview.decision === "allow" && preview.reasonCode === "rule_match" && preview.target.modelId === "mock-model", "previewRoute applies matching rule");
  ok(preview.matchedRuleId === "coding-fast" && preview.task === "coding", "previewRoute exposes matched rule and task");
  ok(!JSON.stringify(preview).includes(promptSentinel), "preview result never echoes prompt text");
  ok(!readFileSync(configPath, "utf8").includes(promptSentinel) && !readFileSync(usagePath, "utf8").includes(promptSentinel), "preview never persists prompt text");
  ok(!existsSync(path.join(usageRoot, ".router.json.tmp")) && readdirSync(usageRoot).every((n) => !n.endsWith(".tmp")), "preview creates no temp/extra files under config root");
  const disabledPreview = previewRoute(corruptRoot, { prompt: "Fix bug in code", provider: "mock", modelId: "current-model" }, { now: base });
  ok(disabledPreview.reasonCode === "router_disabled" && disabledPreview.target.modelId === "current-model", "preview respects disabled defaults");
  expectThrow(() => previewRoute(usageRoot, { prompt: "x", unknownField: 1 }, { now: base }), "EINVAL", "preview rejects unknown fields");
  expectThrow(() => previewRoute(usageRoot, { prompt: "x".repeat(200001) }, { now: base }), "EINVAL", "preview rejects oversized prompt");
  expectThrow(() => previewRoute(usageRoot, { prompt: 123 }, { now: base }), "EINVAL", "preview rejects non-string prompt");

  // Guard block via recorded usage.
  const guardRoot = path.join(tmp, "guard-config");
  saveRouterConfig(guardRoot, {
    version: 1,
    enabled: false,
    rules: [],
    guard: {
      enabled: true,
      dailyLimitUsd: 0.25,
      monthlyLimitUsd: null,
      perSessionLimitUsd: null,
      warnAtPercent: 80,
      action: "block",
      downgrade: null,
    },
    pricing: { "mock/mock-model": { inputPerMillion: 2, outputPerMillion: 8 } },
  });
  recordUsage(guardRoot, { provider: "mock", modelId: "mock-model", inputTokens: 100000, outputTokens: 10000 }, { now: base });
  const blocked = previewRoute(guardRoot, { prompt: "Hello", provider: "mock", modelId: "current-model", availableModels: [{ provider: "mock", id: "mock-model" }] }, { now: base + 1000 });
  ok(blocked.decision === "block" && blocked.reasonCode === "guard_limit_block" && blocked.target === null, "preview blocks when daily budget is exceeded");
  ok(blocked.guard.period === "daily" && blocked.guard.exceeded === true && blocked.guard.limitUsd === 0.25, "blocked preview reports guard period/spend/limit");
  const warnRoot = path.join(tmp, "warn-config");
  saveRouterConfig(warnRoot, {
    version: 1,
    enabled: false,
    rules: [],
    guard: { enabled: true, dailyLimitUsd: 0.25, monthlyLimitUsd: null, perSessionLimitUsd: null, warnAtPercent: 80, action: "warn", downgrade: null },
    pricing: { "mock/mock-model": { inputPerMillion: 2, outputPerMillion: 8 } },
  });
  recordUsage(warnRoot, { provider: "mock", modelId: "mock-model", inputTokens: 100000, outputTokens: 0 }, { now: base });
  const warned = previewRoute(warnRoot, { prompt: "Hello", provider: "mock", modelId: "current-model" }, { now: base + 1000 });
  ok(warned.decision === "warn" && warned.reasonCode === "guard_warn" && warned.guard.percent === 80, "preview warns at warnAtPercent threshold");
  const downRoot = path.join(tmp, "down-config");
  saveRouterConfig(downRoot, {
    version: 1,
    enabled: false,
    rules: [],
    guard: {
      enabled: true,
      dailyLimitUsd: 0.25,
      monthlyLimitUsd: null,
      perSessionLimitUsd: null,
      warnAtPercent: 80,
      action: "downgrade",
      downgrade: { provider: "mock", modelId: "cheap-model" },
    },
    pricing: { "mock/mock-model": { inputPerMillion: 2, outputPerMillion: 8 } },
  });
  recordUsage(downRoot, { provider: "mock", modelId: "mock-model", inputTokens: 100000, outputTokens: 10000 }, { now: base });
  const downgraded = previewRoute(downRoot, { prompt: "Hello", provider: "mock", modelId: "current-model", availableModels: [{ provider: "mock", id: "cheap-model" }] }, { now: base + 1000 });
  ok(downgraded.decision === "downgrade" && downgraded.reasonCode === "guard_limit_downgrade" && downgraded.target.modelId === "cheap-model", "preview downgrades to available downgrade target");
  const downgradedMissing = previewRoute(downRoot, { prompt: "Hello", provider: "mock", modelId: "current-model", availableModels: [] }, { now: base + 1000 });
  ok(downgradedMissing.decision === "block" && downgradedMissing.reasonCode === "guard_downgrade_unavailable", "preview blocks when downgrade target is unavailable");

  // 10. Static wiring: IPC handlers, preload, types, store send-flow + usage hook, Settings + CSS, no prompt persistence.
  const main = readFileSync("electron/main.ts", "utf8");
  for (const channel of ["router:config:get", "router:config:set", "router:preview", "router:usage", "router:record-usage", "router:reset-usage"]) {
    ok(main.includes(`ipcMain.handle("${channel}"`), `main registers IPC ${channel}`);
  }
  ok(main.includes('broadcastToWindows("router:changed"'), "main broadcasts router:changed");
  const preload = readFileSync("electron/preload.ts", "utf8");
  ok(/router:\s*\{/.test(preload) && preload.includes('ipcRenderer.invoke("router:config:get")') && preload.includes('ipcRenderer.invoke("router:preview"'), "preload exposes window.piDesktop.router");
  const types = readFileSync("src/types.ts", "utf8");
  ok(/router\?:\s*\{/.test(types) && types.includes("RouterPreviewRequest") && types.includes("RouterRecordUsageInput"), "types declare router bridge");
  const store = readFileSync("src/state/store.ts", "utf8");
  ok(store.includes("applyRouterBeforeSend") && store.includes("router:preview") === false && store.includes("api.preview(request)"), "store previews routing before sending");
  ok(store.includes("recordRouterUsageFromMessage(raw)") && store.includes("recordUsage"), "store records usage from assistant message_end");
  ok(store.includes('result.decision === "block"') && store.includes('result.decision === "downgrade"'), "send-flow handles block and downgrade decisions");
  ok(store.includes("loadRouterConfig") && store.includes("saveRouterConfig") && store.includes("resetRouterUsage"), "store exposes router config/usage actions");
  const settings = readFileSync("src/components/SettingsModal.tsx", "utf8");
  ok(settings.includes("ModelRouterSettings") && /<RegistrySection id=\{routing\.id\}[^>]*>\s*<ModelRouterSettings \/>/.test(settings), "Models settings hosts live ModelRouterSettings in routing section");
  const app = readFileSync("src/components/ModelRouterSettings.tsx", "utf8");
  ok(app.includes('data-router-toggle="router"') && app.includes('data-router-toggle="guard"'), "UI renders router/guard toggles");
  ok(app.includes('role="progressbar"') && app.includes('role="switch"'), "UI has accessible progress bars and switches");
  const mainTsx = readFileSync("src/main.tsx", "utf8");
  const routerCssIdx = mainTsx.indexOf('import "./styles/model-router.css";');
  const coverageIdx = mainTsx.indexOf('import "./styles/theme-coverage.css";');
  ok(routerCssIdx > 0 && coverageIdx > routerCssIdx, "model-router.css imported before theme-coverage.css");
  const css = readFileSync("src/styles/model-router.css", "utf8");
  ok(css.includes(".model-router-settings") && css.includes(".router-rule-card") && css.includes(".router-guard-card") && css.includes(".router-preview-result"), "CSS defines stable router classes");
  ok(/\[dir="rtl"\]/.test(css) && /padding-inline|margin-inline|inset-inline/.test(css), "CSS includes RTL and logical properties");
  ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(css.replace(/\/\*[\s\S]*?\*\//g, "")), "model-router.css uses no color literals (theme vars/color-mix only)");
  ok(!/<select\b/.test(app), "ModelRouterSettings uses no native select");

  console.log(`ROUTER_BACKEND_OK ${checks} checks`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

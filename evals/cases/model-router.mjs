/**
 * model-router — pure shared contract for Model Router + Usage/Cost Guard:
 * task classification heuristics, rule matching/priority/fallbacks, default
 * transparency, guard limit actions (warn/block/downgrade) and boundaries,
 * cost estimation (unknown pricing never fabricated), usage rollups, schema
 * limits, secret rejection and no prompt persistence.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let checks = 0;
const ok = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
  checks += 1;
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "model-router-"));
const bundleFile = path.join(tmp, "model-router.mjs");

try {
  await build({ entryPoints: ["src/lib/model-router.ts"], bundle: true, format: "esm", outfile: bundleFile, platform: "node" });
  const mr = await import(pathToFileURL(bundleFile).href);

  const {
    defaultRouterConfig,
    normalizeRouterConfig,
    classifyTask,
    estimateContextTokens,
    matchesModelPattern,
    getModelPricing,
    estimateCostUsd,
    buildUsageSummary,
    evaluateGuard,
    routePrompt,
    localDayKey,
    localMonthKey,
    formatRouterUsd,
    formatRouterTokens,
    formatRouterPercent,
    containsRouterSecret,
    redactRouterSecrets,
    redactPromptForPreview,
    ROUTER_MAX_RULES,
    ROUTER_MAX_FALLBACKS,
    ROUTER_MAX_KEYWORDS,
    ROUTER_PRIORITY_MIN,
    ROUTER_PRIORITY_MAX,
  } = mr;

  // 1. Defaults: router and guard disabled, unlimited.
  const def = defaultRouterConfig();
  ok(def.version === 1 && def.enabled === false, "default config version 1 and router disabled");
  ok(def.rules.length === 0, "default config has no rules");
  ok(def.guard.enabled === false && def.guard.dailyLimitUsd === null && def.guard.monthlyLimitUsd === null && def.guard.perSessionLimitUsd === null, "default guard disabled and unlimited");
  ok(def.guard.warnAtPercent === 80 && def.guard.action === "warn" && def.guard.downgrade === null, "default guard warn at 80, action warn, no downgrade");
  ok(normalizeRouterConfig({}).enabled === false, "empty object normalizes to disabled defaults");
  ok(normalizeRouterConfig(def).version === 1, "default config round-trips normalization");

  // 2. Classification heuristics.
  ok(classifyTask("Hello there").task === "quick", "short greeting classifies as quick");
  ok(classifyTask("Fix this TypeScript bug in the API endpoint").task === "coding", "coding keywords classify as coding");
  ok(classifyTask("Please review this code:\n```ts\nconst x = 1;\n```").scores.coding > 0, "code fence boosts coding");
  ok(classifyTask("Summarize recent research papers on climate change").task === "research", "research keywords classify as research");
  ok(classifyTask({ prompt: "What is in this screenshot?", hasImages: true }).task === "vision", "images classify as vision");
  ok(classifyTask({ prompt: "Continue", contextTokens: 40000 }).task === "long_context", "large context classifies as long_context");
  ok(classifyTask("x".repeat(13000)).task === "long_context", "long prompt classifies as long_context");
  ok(classifyTask({ prompt: "hello", attachments: 1 }).task !== "quick", "file attachment prevents quick classification");
  ok(classifyTask({ prompt: "hello", imageCount: 1 }).task === "vision", "imageCount implies vision");
  ok(classifyTask("").task === "general", "empty prompt classifies as general");
  const longClassify = classifyTask("a".repeat(20000));
  ok(longClassify.truncated === true && longClassify.promptChars === 20000, "long prompt flagged truncated with original char count");
  ok(estimateContextTokens("abcd", { hasImages: true, imageCount: 2 }) === 1 + 2000, "context estimate chars/4 + 1000/image");
  ok(estimateContextTokens("", { attachments: 3 }) === 300, "context estimate counts file attachments");

  // 3. Model pattern matching.
  ok(matchesModelPattern("*mini*", "gpt-4o-mini") === true, "glob pattern matches substring");
  ok(matchesModelPattern("claude-?-sonnet", "claude-3-sonnet") === true, "question mark glob");
  ok(matchesModelPattern("sonnet", "claude-3-5-sonnet") === true, "substring pattern case-insensitive");
  ok(matchesModelPattern("gpt*", "claude-3") === false, "non matching glob false");

  // 4. Schema validation limits and secret rejection.
  const manyRules = Array.from({ length: ROUTER_MAX_RULES }, (_, i) => ({
    id: `r${i}`,
    name: `Rule ${i}`,
    enabled: true,
    priority: 0,
    match: { task: "coding" },
    target: { provider: "mock", modelId: "mock-model" },
  }));
  ok(normalizeRouterConfig({ version: 1, rules: manyRules }).rules.length === ROUTER_MAX_RULES, "50 rules allowed");
  let threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [...manyRules, { ...manyRules[0], id: "r50" }] });
  } catch (e) {
    threw = e.code === "EINVAL";
  }
  ok(threw, "51 rules rejected");
  threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [{ id: "r1", name: "x", enabled: true, match: {}, target: { provider: "mock", modelId: "m" }, unknownField: true }] });
  } catch (e) {
    threw = e.code === "EINVAL";
  }
  ok(threw, "unknown field rejected");
  threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [{ id: "r1", name: "x", enabled: true, match: {}, target: { provider: "mock", modelId: "m" } }, { id: "r1", name: "dup", enabled: true, match: {}, target: { provider: "mock", modelId: "m" } }] });
  } catch (e) {
    threw = e.code === "EINVAL";
  }
  ok(threw, "duplicate rule ids rejected");
  threw = false;
  try {
    normalizeRouterConfig({ version: 2, rules: [] });
  } catch (e) {
    threw = e.code === "EINVAL";
  }
  ok(threw, "unsupported schema version rejected");
  threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [], apiKey: "nope" });
  } catch (e) {
    threw = e.code === "ESECRET";
  }
  ok(threw, "secret field in config rejected with ESECRET");
  threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [{ id: "r1", name: "sk-1234567890abcdefghijklmnop", enabled: true, match: {}, target: { provider: "mock", modelId: "m" } }] });
  } catch (e) {
    threw = e.code === "ESECRET";
  }
  ok(threw, "secret pattern in rule name rejected");
  threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [], guard: { enabled: true, dailyLimitUsd: -1 } });
  } catch (e) {
    threw = e.code === "EINVAL";
  }
  ok(threw, "negative guard limit rejected");
  threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [], guard: { enabled: true, warnAtPercent: 0 } });
  } catch (e) {
    threw = e.code === "EINVAL";
  }
  ok(threw, "warnAtPercent 0 rejected");
  threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [], guard: { enabled: true, action: "downgrade", downgrade: null }, pricing: { "mock/m": { inputPerMillion: -2 } } });
  } catch (e) {
    threw = e.code === "EINVAL";
  }
  ok(threw, "negative pricing rejected");
  threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [{ id: "r1", name: "x", enabled: true, match: { keywords: Array.from({ length: 21 }, (_, i) => `k${i}`) }, target: { provider: "mock", modelId: "m" } }] });
  } catch (e) {
    threw = e.code === "EINVAL";
  }
  ok(threw, "more than 20 keywords rejected");
  threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [{ id: "r1", name: "x", enabled: true, match: {}, target: { provider: "mock", modelId: "m" }, fallback: [{ provider: "a", modelId: "1" }, { provider: "b", modelId: "2" }, { provider: "c", modelId: "3" }, { provider: "d", modelId: "4" }] }] });
  } catch (e) {
    threw = e.code === "EINVAL";
  }
  ok(threw, "more than 3 fallbacks rejected");
  threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [], guard: { enabled: true, action: "downgrade", downgrade: { provider: "mock", modelId: "cheap" } } });
  } catch {
    threw = true;
  }
  ok(!threw, "downgrade config with target accepted");
  // Keyword length and priority bounds.
  const boundaryRule = normalizeRouterConfig({
    version: 1,
    rules: [{ id: "r1", name: "x", enabled: true, priority: ROUTER_PRIORITY_MIN, match: { keywords: ["a".repeat(64)] }, target: { provider: "mock", modelId: "m" } }],
  });
  ok(boundaryRule.rules[0].priority === ROUTER_PRIORITY_MIN, "priority lower bound accepted");
  threw = false;
  try {
    normalizeRouterConfig({ version: 1, rules: [{ id: "r1", name: "x", enabled: true, priority: ROUTER_PRIORITY_MAX + 1, match: {}, target: { provider: "mock", modelId: "m" } }] });
  } catch {
    threw = true;
  }
  ok(threw, "priority upper bound enforced");

  // 5. Secrets / redaction helpers.
  ok(containsRouterSecret("sk-abcdefghijklmnopqrstuv") === true, "detects sk-style secret");
  ok(containsRouterSecret("plain rule name") === false, "plain text is not a secret");
  ok(redactRouterSecrets("token sk-abcdefghijklmnopqrstuv end").includes("[redacted]") && !redactRouterSecrets("token sk-abcdefghijklmnopqrstuv end").includes("sk-abc"), "redactRouterSecrets masks secrets");
  ok(redactPromptForPreview("hello   world\nnext").includes("hello world"), "preview redaction collapses whitespace");
  ok(redactPromptForPreview("x".repeat(300)).length <= 121, "preview redaction truncates");

  // 6. Pricing + cost estimation.
  const cfgPriced = normalizeRouterConfig({
    version: 1,
    rules: [],
    pricing: { "mock/mock-model": { inputPerMillion: 2, outputPerMillion: 10, cacheReadPerMillion: 0.5 } },
  });
  const pricing = getModelPricing(cfgPriced, { provider: "mock", id: "mock-model" });
  ok(pricing && pricing.inputPerMillion === 2 && pricing.outputPerMillion === 10, "config pricing looked up by provider/model");
  ok(estimateCostUsd(pricing, { inputTokens: 1_000_000, outputTokens: 500_000, cacheReadTokens: 1_000_000 }) === 2 + 5 + 0.5, "cost estimate combines input/output/cache read rates");
  ok(estimateCostUsd(null, { inputTokens: 1000 }) === null, "unknown pricing returns null (no fake cost)");
  ok(getModelPricing(cfgPriced, { provider: "mock", id: "other" }) === null, "unconfigured model pricing null");
  ok(getModelPricing({ pricing: {} }, { provider: "mock", id: "m", cost: { input: 1.5, output: 3 } }).inputPerMillion === 1.5, "model cost metadata normalized");
  ok(formatRouterUsd(1.23456, 2) === "$1.23" && formatRouterUsd(null) === "—", "USD formatter");
  ok(formatRouterTokens(12345) === "12,345", "token formatter groups thousands");
  ok(formatRouterPercent(83.333) === "83.3%", "percent formatter one decimal");

  // 7. Usage summary rollups (local day/month/session/provider/model).
  const base = new Date(2027, 0, 15, 12, 0, 0, 0).getTime();
  const yesterday = new Date(2027, 0, 14, 12, 0, 0, 0).getTime();
  const lastMonth = new Date(2026, 11, 20, 12, 0, 0, 0).getTime();
  const entries = [
    { id: "e1", timestamp: new Date(base - 3600_000).toISOString(), provider: "mock", modelId: "mock-model", sessionId: "s1", inputTokens: 100, outputTokens: 50, cacheReadTokens: 10, cacheWriteTokens: 5, costUsd: 0.5 },
    { id: "e2", timestamp: new Date(yesterday).toISOString(), provider: "mock", modelId: "mock-model", sessionId: "s1", inputTokens: 200, outputTokens: 100, costUsd: 0.25 },
    { id: "e3", timestamp: new Date(lastMonth).toISOString(), provider: "other", modelId: "other-model", sessionId: "s2", inputTokens: 400, outputTokens: 50, costUsd: 0.1 },
  ];
  const summary = buildUsageSummary(entries, { now: base, sessionId: "s1" });
  ok(summary.today.requests === 1 && summary.today.totalTokens === 165 && Math.abs(summary.today.costUsd - 0.5) < 1e-9, "today bucket sums today's entries");
  ok(summary.month.requests === 2 && Math.abs(summary.month.costUsd - 0.75) < 1e-9, "month bucket sums current month entries");
  ok(summary.session.requests === 2 && Math.abs(summary.session.costUsd - 0.75) < 1e-9, "session bucket filters by sessionId");
  ok(summary.byProvider.mock.requests === 2 && summary.byProvider.other.requests === 1, "byProvider rollup");
  ok(summary.byModel["mock/mock-model"].requests === 2 && summary.byModel["other/other-model"].requests === 1, "byModel rollup keyed provider/model");
  ok(localDayKey(base) !== localDayKey(yesterday) && localMonthKey(base) !== localMonthKey(lastMonth), "local day/month keys roll over");

  // 8. Guard evaluation boundaries.
  const guardBase = { enabled: true, dailyLimitUsd: 1, monthlyLimitUsd: null, perSessionLimitUsd: null, warnAtPercent: 80, action: "block", downgrade: null };
  const usageWithCost = (cost) => ({
    today: { ...summary.today, costUsd: cost },
    month: { ...summary.month, costUsd: cost },
    session: { ...summary.session, costUsd: cost },
  });
  ok(evaluateGuard({ ...guardBase, enabled: false }, usageWithCost(999)).status === "disabled", "disabled guard returns disabled even over limit");
  ok(evaluateGuard(guardBase, usageWithCost(0)).status === "ok", "zero spend is ok");
  ok(evaluateGuard(guardBase, usageWithCost(0.79)).status === "ok", "below warn threshold is ok");
  ok(evaluateGuard(guardBase, usageWithCost(0.8)).status === "warning" && evaluateGuard(guardBase, usageWithCost(0.8)).exceeded === false, "at warn threshold triggers warning not limit");
  ok(evaluateGuard(guardBase, usageWithCost(0.99)).status === "warning", "just below limit warns");
  const atLimit = evaluateGuard(guardBase, usageWithCost(1));
  ok(atLimit.status === "limit" && atLimit.exceeded === true && atLimit.period === "daily" && atLimit.remainingUsd === 0, "at limit exceeds with zero remaining");
  const overLimit = evaluateGuard(guardBase, usageWithCost(1.5));
  ok(overLimit.percent === 150 && overLimit.spentUsd === 1.5, "over limit percent/spend reported");
  const zeroLimit = evaluateGuard({ ...guardBase, dailyLimitUsd: 0 }, usageWithCost(0));
  ok(zeroLimit.status === "limit" && zeroLimit.percent === 100 && zeroLimit.exceeded === true, "zero limit never divides by zero and is exhausted");
  const unlimited = evaluateGuard({ ...guardBase, dailyLimitUsd: null }, usageWithCost(50));
  ok(unlimited.status === "ok" && unlimited.period === null && unlimited.limitUsd === null, "enabled guard with no limits is ok/unlimited");
  ok(evaluateGuard({ ...guardBase, dailyLimitUsd: null, monthlyLimitUsd: 5, perSessionLimitUsd: 0.2 }, usageWithCost(0.3)).period === "session", "most constraining exceeded period wins");
  ok(evaluateGuard({ ...guardBase, dailyLimitUsd: 0.5, monthlyLimitUsd: 5 }, usageWithCost(0.45)).status === "warning" && evaluateGuard({ ...guardBase, dailyLimitUsd: 0.5, monthlyLimitUsd: 5 }, usageWithCost(0.45)).period === "daily", "warning period picked by percent");
  const actionWarn = evaluateGuard({ ...guardBase, action: "warn" }, usageWithCost(1.2));
  ok(actionWarn.status === "limit" && actionWarn.action === "warn", "warn action still reports limit status (route turns it into warn decision)");
  const actionDowngradeNoTarget = evaluateGuard({ ...guardBase, action: "downgrade", downgrade: null }, usageWithCost(1.2));
  ok(actionDowngradeNoTarget.status === "downgrade_unavailable", "downgrade without target is unavailable");
  const models = [
    { provider: "mock", id: "mock-model" },
    { provider: "mock", id: "cheap-model" },
    { provider: "mock", id: "disabled-cheap", enabled: false },
  ];
  const downgradeOk = evaluateGuard({ ...guardBase, action: "downgrade", downgrade: { provider: "mock", modelId: "cheap-model" } }, usageWithCost(1.2), { availableModels: models, validateDowngrade: true });
  ok(downgradeOk.status === "downgrade" && downgradeOk.downgradeTarget.modelId === "cheap-model", "downgrade validates available target");
  const downgradeDisabled = evaluateGuard({ ...guardBase, action: "downgrade", downgrade: { provider: "mock", modelId: "disabled-cheap" } }, usageWithCost(1.2), { availableModels: models, validateDowngrade: true });
  ok(downgradeDisabled.status === "downgrade_unavailable" && downgradeDisabled.downgradeTarget === null, "disabled downgrade target unavailable");
  const downgradeMissing = evaluateGuard({ ...guardBase, action: "downgrade", downgrade: { provider: "mock", modelId: "nope" } }, usageWithCost(1.2), { availableModels: models, validateDowngrade: true });
  ok(downgradeMissing.status === "downgrade_unavailable", "missing downgrade target unavailable");

  // 9. Routing: disabled router leaves model unchanged and ignores rules.
  const codingRule = {
    id: "coding-fast",
    name: "Coding to fast model",
    enabled: true,
    priority: 10,
    match: { task: "coding" },
    target: { provider: "mock", modelId: "mock-model", thinking: "high" },
  };
  const disabledRoute = routePrompt(
    { version: 1, enabled: false, rules: [codingRule], guard: { enabled: false, dailyLimitUsd: null, monthlyLimitUsd: null, perSessionLimitUsd: null, warnAtPercent: 80, action: "warn", downgrade: null } },
    { prompt: "Fix the TypeScript bug", provider: "mock", modelId: "current-model" },
    models,
    null,
    base,
  );
  ok(disabledRoute.decision === "allow" && disabledRoute.reasonCode === "router_disabled", "disabled router allows with router_disabled");
  ok(disabledRoute.target.provider === "mock" && disabledRoute.target.modelId === "current-model" && disabledRoute.routedTarget.modelId === "current-model", "disabled router leaves current model unchanged");
  ok(disabledRoute.matchedRuleId === undefined, "disabled router does not match rules");

  // 10. Routing: enabled router applies matching rule + thinking.
  const enabledCfg = {
    version: 1,
    enabled: true,
    rules: [codingRule],
    guard: { enabled: false, dailyLimitUsd: null, monthlyLimitUsd: null, perSessionLimitUsd: null, warnAtPercent: 80, action: "warn", downgrade: null },
  };
  const codingRoute = routePrompt(enabledCfg, { prompt: "Fix the TypeScript bug", provider: "mock", modelId: "current-model" }, models, null, base);
  ok(codingRoute.decision === "allow" && codingRoute.reasonCode === "rule_match", "matching rule routes with rule_match");
  ok(codingRoute.matchedRuleId === "coding-fast" && codingRoute.target.modelId === "mock-model" && codingRoute.target.thinking === "high" && codingRoute.task === "coding", "rule target and thinking applied");
  ok(codingRoute.candidates[0].source === "rule" && codingRoute.candidates[0].available === true, "candidate list records rule source");
  ok(codingRoute.guard.status === "disabled" && codingRoute.guard.enabled === false, "guard disabled evaluation included");
  ok(codingRoute.estimatedCostUsd === null, "unknown pricing yields null estimated cost");

  // 11. Priority order, array order tie-break, disabled rules ignored.
  const priorityCfg = normalizeRouterConfig({
    version: 1,
    enabled: true,
    rules: [
      { id: "low", name: "Low", enabled: true, priority: 1, match: { task: "coding" }, target: { provider: "mock", modelId: "low-model" } },
      { id: "high", name: "High", enabled: true, priority: 100, match: { task: "coding" }, target: { provider: "mock", modelId: "high-model" } },
      { id: "off", name: "Off", enabled: false, priority: 500, match: { task: "coding" }, target: { provider: "mock", modelId: "off-model" } },
    ],
  });
  const priorityModels = [...models, { provider: "mock", id: "low-model" }, { provider: "mock", id: "high-model" }, { provider: "mock", id: "off-model" }];
  const highRoute = routePrompt(priorityCfg, { prompt: "Fix bug in code", provider: "mock", modelId: "current" }, priorityModels, null, base);
  ok(highRoute.matchedRuleId === "high" && highRoute.target.modelId === "high-model", "higher priority rule wins; disabled ignored");
  const tieCfg = normalizeRouterConfig({
    version: 1,
    enabled: true,
    rules: [
      { id: "first", name: "First", enabled: true, priority: 5, match: { task: "coding" }, target: { provider: "mock", modelId: "first-model" } },
      { id: "second", name: "Second", enabled: true, priority: 5, match: { task: "coding" }, target: { provider: "mock", modelId: "second-model" } },
    ],
  });
  const tieRoute = routePrompt(tieCfg, { prompt: "Fix bug in code", provider: "mock", modelId: "current" }, [...models, { provider: "mock", id: "first-model" }, { provider: "mock", id: "second-model" }], null, base);
  ok(tieRoute.matchedRuleId === "first", "equal priority uses array order");

  // 12. Keyword, context, provider and model pattern matching.
  const keywordCfg = normalizeRouterConfig({
    version: 1,
    enabled: true,
    rules: [
      {
        id: "kw",
        name: "Keyword rule",
        enabled: true,
        match: { keywords: ["pull request", "hotfix"], minContextTokens: 100, maxContextTokens: 5000 },
        target: { provider: "mock", modelId: "kw-model" },
      },
    ],
  });
  const kwModels = [...models, { provider: "mock", id: "kw-model" }];
  ok(routePrompt(keywordCfg, { prompt: "Please HOTFIX this now", provider: "mock", modelId: "current", contextTokens: 200 }, kwModels, null, base).matchedRuleId === "kw", "keyword matching is case-insensitive phrase and respects context range");
  ok(routePrompt(keywordCfg, { prompt: "Please fix this", provider: "mock", modelId: "current", contextTokens: 200 }, kwModels, null, base).matchedRuleId === undefined, "keyword mismatch does not match");
  ok(routePrompt(keywordCfg, { prompt: "please hotfix", provider: "mock", modelId: "current", contextTokens: 50 }, kwModels, null, base).matchedRuleId === undefined, "below minContextTokens no match");
  ok(routePrompt(keywordCfg, { prompt: "please hotfix", provider: "mock", modelId: "current", contextTokens: 6000 }, kwModels, null, base).matchedRuleId === undefined, "above maxContextTokens no match");
  const providerCfg = normalizeRouterConfig({
    version: 1,
    enabled: true,
    rules: [
      { id: "prov", name: "Provider rule", enabled: true, match: { provider: "mock", modelPattern: "current*" }, target: { provider: "mock", modelId: "kw-model" } },
    ],
  });
  ok(routePrompt(providerCfg, { prompt: "anything general here", provider: "mock", modelId: "current-model" }, kwModels, null, base).matchedRuleId === "prov", "provider + modelPattern rule matches current model");
  ok(routePrompt(providerCfg, { prompt: "anything general here", provider: "other", modelId: "current-model" }, kwModels, null, base).matchedRuleId === undefined, "provider mismatch rule does not match");

  // 13. Fallback chain, unavailable targets, and transparent default.
  const fallbackCfg = normalizeRouterConfig({
    version: 1,
    enabled: true,
    rules: [
      {
        id: "fb",
        name: "Fallback rule",
        enabled: true,
        match: { task: "coding" },
        target: { provider: "mock", modelId: "missing-primary" },
        fallback: [
          { provider: "mock", modelId: "missing-1" },
          { provider: "mock", modelId: "mock-model" },
          { provider: "mock", modelId: "unused-3" },
        ],
      },
    ],
  });
  const fbRoute = routePrompt(fallbackCfg, { prompt: "Fix bug in code", provider: "mock", modelId: "current-model" }, models, null, base);
  ok(fbRoute.reasonCode === "fallback_used" && fbRoute.fallbackUsed === true && fbRoute.target.modelId === "mock-model", "unavailable primary falls to first available fallback");
  const fbSources = fbRoute.candidates.map((c) => `${c.source}:${c.modelId}:${c.available}`).join(",");
  ok(fbSources.includes("rule:missing-primary:false") && fbSources.includes("fallback:missing-1:false") && fbSources.includes("fallback:mock-model:true"), "candidate chain records unavailable and chosen fallback");
  const allMissingCfg = normalizeRouterConfig({
    version: 1,
    enabled: true,
    rules: [
      {
        id: "missing",
        name: "Missing",
        enabled: true,
        match: { task: "coding" },
        target: { provider: "mock", modelId: "missing-primary" },
        fallback: [{ provider: "mock", modelId: "missing-fb" }],
      },
    ],
  });
  const defaultRoute = routePrompt(allMissingCfg, { prompt: "Fix bug in code", provider: "mock", modelId: "current-model" }, models, null, base);
  ok(defaultRoute.reasonCode === "fallback_default" && defaultRoute.fallbackUsed === true && defaultRoute.target.modelId === "current-model", "all targets unavailable falls back transparently to current default");
  ok(defaultRoute.candidates.some((c) => c.source === "default" && c.modelId === "current-model"), "default candidate added after failed fallbacks");
  const noCurrentRoute = routePrompt(allMissingCfg, { prompt: "Fix bug in code" }, models, null, base);
  ok(noCurrentRoute.reasonCode === "target_unavailable" && noCurrentRoute.target === null && noCurrentRoute.decision === "allow", "no current model yields target_unavailable with allow");
  const noMatchRoute = routePrompt(priorityCfg, { prompt: "Hello there", provider: "mock", modelId: "current-model" }, priorityModels, null, base);
  ok(noMatchRoute.reasonCode === "no_match" && noMatchRoute.target.modelId === "current-model", "unmatched prompt keeps current model with no_match");
  const thinkingOnlyCfg = normalizeRouterConfig({
    version: 1,
    enabled: true,
    rules: [{ id: "think", name: "Think more", enabled: true, match: { task: "coding" }, target: { thinking: "max" } }],
  });
  const thinkRoute = routePrompt(thinkingOnlyCfg, { prompt: "Fix bug in code", provider: "mock", modelId: "current-model", thinking: "low" }, models, null, base);
  ok(thinkRoute.reasonCode === "rule_match" && thinkRoute.target.modelId === "current-model" && thinkRoute.target.thinking === "max", "thinking-only target resolves to current model");

  // 14. Guard integration in routing.
  const pricedCfg = normalizeRouterConfig({
    ...enabledCfg,
    pricing: { "mock/mock-model": { inputPerMillion: 1, outputPerMillion: 2 } },
  });
  const pricedRoute = routePrompt(pricedCfg, { prompt: "Fix the TypeScript bug", provider: "mock", modelId: "current-model", estimatedInputTokens: 1000, estimatedOutputTokens: 500 }, models, null, base);
  ok(pricedRoute.estimatedCostUsd === 0.002, "estimated cost uses configured pricing and explicit token estimates");
  const zeroCostModels = [{ provider: "mock", id: "mock-model", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }];
  const overrideRoute = routePrompt(pricedCfg, { prompt: "Fix the TypeScript bug", provider: "mock", modelId: "current-model", estimatedInputTokens: 1000, estimatedOutputTokens: 500 }, zeroCostModels, null, base);
  ok(overrideRoute.estimatedCostUsd === 0.002, "configured router pricing overrides zero model cost metadata: " + overrideRoute.estimatedCostUsd);
  const routeSummary = buildUsageSummary(
    [{ id: "g1", timestamp: new Date(base - 1000).toISOString(), provider: "mock", modelId: "mock-model", inputTokens: 10, outputTokens: 5, costUsd: 0.9 }],
    { now: base, sessionId: null },
  );
  const guardWarnCfg = normalizeRouterConfig({
    ...enabledCfg,
    guard: { enabled: true, dailyLimitUsd: 1, monthlyLimitUsd: null, perSessionLimitUsd: null, warnAtPercent: 80, action: "warn", downgrade: null },
  });
  const warnRoute = routePrompt(guardWarnCfg, { prompt: "Fix the TypeScript bug", provider: "mock", modelId: "current-model" }, models, routeSummary, base);
  ok(warnRoute.decision === "warn" && warnRoute.reasonCode === "guard_warn" && warnRoute.guard.status === "warning" && warnRoute.target.modelId === "mock-model", "guard warning produces warn decision and keeps routed target");
  const guardLimitWarnCfg = normalizeRouterConfig({
    ...enabledCfg,
    guard: { enabled: true, dailyLimitUsd: 0.5, monthlyLimitUsd: null, perSessionLimitUsd: null, warnAtPercent: 80, action: "warn", downgrade: null },
  });
  const limitWarnRoute = routePrompt(guardLimitWarnCfg, { prompt: "Fix the TypeScript bug", provider: "mock", modelId: "current-model" }, models, routeSummary, base);
  ok(limitWarnRoute.decision === "warn" && limitWarnRoute.reasonCode === "guard_limit_warn" && limitWarnRoute.target.modelId === "mock-model", "warn action over limit warns and still routes");
  const guardBlockCfg = normalizeRouterConfig({
    ...enabledCfg,
    guard: { enabled: true, dailyLimitUsd: 0.5, monthlyLimitUsd: null, perSessionLimitUsd: null, warnAtPercent: 80, action: "block", downgrade: null },
  });
  const blockRoute = routePrompt(guardBlockCfg, { prompt: "Fix the TypeScript bug", provider: "mock", modelId: "current-model" }, models, routeSummary, base);
  ok(blockRoute.decision === "block" && blockRoute.reasonCode === "guard_limit_block" && blockRoute.target === null && blockRoute.routedTarget.modelId === "mock-model", "block action over limit blocks with null target");
  const guardDownCfg = normalizeRouterConfig({
    ...enabledCfg,
    guard: { enabled: true, dailyLimitUsd: 0.5, monthlyLimitUsd: null, perSessionLimitUsd: null, warnAtPercent: 80, action: "downgrade", downgrade: { provider: "mock", modelId: "cheap-model" } },
  });
  const downRoute = routePrompt(guardDownCfg, { prompt: "Fix the TypeScript bug", provider: "mock", modelId: "current-model" }, models, routeSummary, base);
  ok(downRoute.decision === "downgrade" && downRoute.reasonCode === "guard_limit_downgrade" && downRoute.target.modelId === "cheap-model" && downRoute.candidates.some((c) => c.source === "downgrade"), "downgrade action switches to validated downgrade target");
  const guardDownMissingCfg = normalizeRouterConfig({
    ...enabledCfg,
    guard: { enabled: true, dailyLimitUsd: 0.5, monthlyLimitUsd: null, perSessionLimitUsd: null, warnAtPercent: 80, action: "downgrade", downgrade: { provider: "mock", modelId: "gone-model" } },
  });
  const downMissingRoute = routePrompt(guardDownMissingCfg, { prompt: "Fix the TypeScript bug", provider: "mock", modelId: "current-model" }, models, routeSummary, base);
  ok(downMissingRoute.decision === "block" && downMissingRoute.reasonCode === "guard_downgrade_unavailable" && downMissingRoute.target === null, "unavailable downgrade target blocks");
  const guardPerSessionCfg = normalizeRouterConfig({
    ...enabledCfg,
    guard: { enabled: true, dailyLimitUsd: null, monthlyLimitUsd: null, perSessionLimitUsd: 0.5, warnAtPercent: 80, action: "block", downgrade: null },
  });
  const sessionSummary = buildUsageSummary(
    [{ id: "g2", timestamp: new Date(base - 1000).toISOString(), provider: "mock", modelId: "mock-model", sessionId: "s9", inputTokens: 10, outputTokens: 5, costUsd: 0.6 }],
    { now: base, sessionId: "s9" },
  );
  const sessionRoute = routePrompt(guardPerSessionCfg, { prompt: "Fix bug in code", provider: "mock", modelId: "current", sessionId: "s9" }, models, sessionSummary, base);
  ok(sessionRoute.decision === "block" && sessionRoute.guard.period === "session", "per-session budget enforced when session summary provided");
  const otherSessionRoute = routePrompt(guardPerSessionCfg, { prompt: "Fix bug in code", provider: "mock", modelId: "current", sessionId: "other" }, models, buildUsageSummary([], { now: base, sessionId: "other" }), base);
  ok(otherSessionRoute.decision === "allow", "per-session budget not triggered for a different session");

  // 15. Guard-only mode with router disabled still evaluates guard.
  const guardOnlyCfg = normalizeRouterConfig({
    version: 1,
    enabled: false,
    rules: [],
    guard: { enabled: true, dailyLimitUsd: 0.5, monthlyLimitUsd: null, perSessionLimitUsd: null, warnAtPercent: 80, action: "block", downgrade: null },
  });
  const guardOnlyRoute = routePrompt(guardOnlyCfg, { prompt: "Hello", provider: "mock", modelId: "current-model" }, models, routeSummary, base);
  ok(guardOnlyRoute.decision === "block" && guardOnlyRoute.reasonCode === "guard_limit_block" && guardOnlyRoute.routedTarget.modelId === "current-model", "guard-only mode blocks while router stays disabled");

  // 16. No prompt text in route result (privacy).
  const secretPrompt = "my unique prompt body SECRET_SENTINEL_123456";
  const privacyRoute = routePrompt(enabledCfg, { prompt: secretPrompt, provider: "mock", modelId: "current-model" }, models, null, base);
  ok(!JSON.stringify(privacyRoute).includes("SECRET_SENTINEL_123456"), "route result never contains the prompt body");

  console.log(`MODEL_ROUTER_OK ${checks} checks`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

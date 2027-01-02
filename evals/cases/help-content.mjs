/**
 * help-content — unit contract for v0.5.0 step 24 pure Help/Onboarding/What's
 * New data and helpers: onboarding step contract, versioned What's New
 * highlights, ~20 help topics, safe URLs, quick actions + settings targets,
 * ranked search, shortcut reference, strict/lenient help state, and auto-open
 * gating (first run / unseen release / headless eval / force overrides).
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let checks = 0;
const ok = (cond, msg) => {
  checks += 1;
  if (!cond) throw new Error("ASSERT: " + msg);
};
const eq = (actual, expected, msg) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  checks += 1;
  if (a !== b) throw new Error(`ASSERT: ${msg}\n  actual:   ${a}\n  expected: ${b}`);
};
const throws = (fn, re, msg) => {
  let error = null;
  try {
    fn();
  } catch (err) {
    error = err;
  }
  checks += 1;
  if (!(error instanceof Error)) throw new Error("ASSERT (no throw): " + msg);
  checks += 1;
  if (re && !re.test(error.message)) throw new Error(`ASSERT (message ${error.message}): ${msg}`);
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "help-content-unit-"));
try {
  await build({
    entryPoints: ["src/lib/help-content.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "help-content.mjs"),
    platform: "node",
  });
  await build({
    entryPoints: ["src/locales/en.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "en.mjs"),
    platform: "node",
  });
  await build({
    entryPoints: ["src/lib/settings-registry.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "settings-registry.mjs"),
    platform: "node",
  });
  const help = await import(pathToFileURL(path.join(tmp, "help-content.mjs")).href);
  const en = (await import(pathToFileURL(path.join(tmp, "en.mjs")).href)).default;
  const registry = await import(pathToFileURL(path.join(tmp, "settings-registry.mjs")).href);

  // 1. Pure contract: no React/DOM/Node/Electron runtime imports.
  const source = readFileSync("src/lib/help-content.ts", "utf8");
  ok(!/from\s+["'](?:react|electron|node:|fs|path|os|http|https)["']/.test(source), "help-content has no React/Electron/Node/network imports");
  ok(/from\s+["']\.\/keymap["']/.test(source), "help-content derives shortcuts from the live keymap");
  ok(help.LATEST_APP_VERSION === "1.0.0" && help.LATEST_ONBOARDING_VERSION === "1.0.0" && help.LATEST_WHATS_NEW_VERSION === "1.0.0", "latest version constants are 1.0.0");
  ok(help.APP_CODENAME === "Glee", "app codename is Glee");

  // 2. Version validation, comparison and seen checks.
  ok(help.isValidHelpVersion("0.5.0") && help.isValidHelpVersion("1.2.3-beta.1") && help.isValidHelpVersion("0.4.0+local"), "valid semantic versions accepted");
  for (const bad of [null, undefined, 5, "", " 0.5.0", "v0.5.0", "0.5", "0.5.0 ", "a.b.c", "0.5.0.1", "0.5.0-", "x".repeat(40)]) {
    ok(!help.isValidHelpVersion(bad), "invalid version rejected: " + String(bad).slice(0, 20));
  }
  ok(help.isValidHelpTimestamp("2027-01-01T10:00:00.000Z") && help.isValidHelpTimestamp("2027-01-01T10:00:00+02:00"), "valid ISO timestamps accepted");
  for (const bad of [null, 42, "", "2027-01-01", "not-a-date", "2027-13-99T99:99:99Z", "2027-01-01T10:00:00.000Z".padEnd(60, "x")]) {
    ok(!help.isValidHelpTimestamp(bad), "invalid timestamp rejected: " + String(bad).slice(0, 24));
  }
  ok(help.compareVersions("0.4.0", "0.5.0") < 0 && help.compareVersions("0.5.0", "0.5.0") === 0 && help.compareVersions("0.5.1", "0.5.0") > 0, "semantic version comparison");
  ok(help.isVersionOlder("0.4.0", "0.5.0") && !help.isVersionOlder("0.5.0", "0.5.0") && !help.isVersionOlder("0.6.0", "0.5.0"), "isVersionOlder contract");
  ok(help.hasSeenWhatsNew("1.0.0") && help.hasSeenWhatsNew("1.2.0") && !help.hasSeenWhatsNew("0.5.0") && !help.hasSeenWhatsNew("0.4.0") && !help.hasSeenWhatsNew(undefined) && !help.hasSeenWhatsNew(null), "hasSeenWhatsNew requires current or newer version");

  // 3. Onboarding steps contract.
  const steps = help.getOnboardingSteps();
  eq(steps.map((step) => step.id), ["welcome", "modes", "providers", "privacy", "workflow", "done"], "six onboarding steps in order");
  eq(help.ONBOARDING_STEP_IDS, steps.map((step) => step.id), "ONBOARDING_STEP_IDS matches steps");
  for (const step of steps) {
    ok(Boolean(en[step.titleKey]), `step ${step.id} titleKey exists in en: ${step.titleKey}`);
    ok(Boolean(en[step.bodyKey]), `step ${step.id} bodyKey exists in en: ${step.bodyKey}`);
    ok(step.pointKeys.length >= 2, `step ${step.id} has at least two points`);
    for (const key of step.pointKeys) ok(Boolean(en[key]), `step ${step.id} point key exists in en: ${key}`);
  }
  ok(steps.find((step) => step.id === "providers")?.action === "providers", "providers step exposes Provider Hub CTA");
  ok(steps.find((step) => step.id === "workflow").pointKeys.some((key) => /Ctrl\/Cmd\+K/.test(en[key])), "workflow step documents Spotlight shortcut");
  ok(steps.find((step) => step.id === "workflow").pointKeys.some((key) => /Ctrl\/Cmd\+Shift\+Space/.test(en[key])), "workflow step documents Quick Capture shortcut");
  ok(steps.find((step) => step.id === "workflow").pointKeys.some((key) => /Ctrl\/Cmd\+Shift\+M/.test(en[key])), "workflow step documents Reader shortcut");
  ok(/Help Center/i.test(en["onboarding.replayNote"]) && /onboarding\.replay/.test(JSON.stringify(steps)) === false, "replay note points to Help Center");
  const copy = help.getOnboardingSteps();
  copy[0].pointKeys.push("mutated");
  ok(!help.getOnboardingSteps()[0].pointKeys.includes("mutated"), "getOnboardingSteps returns defensive copies");

  // 4. Versioned What's New contract.
  ok(help.latestWhatsNewVersion() === "1.0.0", "latestWhatsNewVersion is 1.0.0");
  const latest = help.getLatestWhatsNew();
  ok(latest.version === "1.0.0" && /^v?\d{4}-\d{2}-\d{2}$/.test(latest.date), "latest What's New is 1.0.0 with an ISO date");
  const previous = help.getPreviousWhatsNewReleases();
  eq(previous.map((entry) => entry.version), ["0.5.0", "0.4.0"], "previous What's New includes 0.5.0 and 0.4.0");
  const releases = [latest, ...previous];
  const expectedHighlights = {
    "1.0.0": ["files", "audio", "mentions", "startup", "polish"],
    "0.5.0": ["spotlight", "routines", "focus", "visual", "router", "vault", "reading", "help"],
    "0.4.0": ["settings", "themes", "locales", "plugins", "context", "remote", "git", "ide"],
  };
  for (const release of releases) {
    eq(release.highlights.map((item) => item.id), expectedHighlights[release.version], `${release.version} highlight ids/order`);
    ok(Boolean(en[release.nameKey]) && Boolean(en[release.subtitleKey]), `${release.version} release keys exist in en`);
    for (const item of release.highlights) {
      ok(Boolean(en[item.titleKey]) && Boolean(en[item.bodyKey]), `${release.version}/${item.id} keys exist in en`);
      ok(en[item.titleKey] !== item.titleKey && en[item.bodyKey] !== item.bodyKey, `${release.version}/${item.id} has English defaults`);
      ok(!item.shortcut || /Ctrl\/Cmd/.test(item.shortcut), `${release.version}/${item.id} shortcut is a renderer shortcut`);
    }
  }
  ok(help.getWhatsNew("0.5.0")?.highlights.some((item) => item.id === "help" && item.shortcut === "Ctrl/Cmd + Shift + H"), "v0.5.0 highlights Help Center shortcut");
  ok(help.getWhatsNew("1.0.0")?.highlights.some((item) => item.id === "audio" && /audio/i.test(en[item.bodyKey])), "v1.0.0 highlights the inline audio player");
  ok(help.getWhatsNew("0.4.0")?.version === "0.4.0" && help.getWhatsNew("9.9.9") === null, "getWhatsNew resolves known versions and rejects unknown ones");
  latest.highlights[0].titleKey = "mutated";
  ok(help.getLatestWhatsNew().highlights[0].titleKey !== "mutated", "Whats New getters return defensive copies");

  // 5. Help categories + topics coverage.
  ok(help.HELP_CATEGORIES.length === 6, "six help categories");
  eq(help.HELP_CATEGORY_IDS, help.HELP_CATEGORIES.map((category) => category.id), "HELP_CATEGORY_IDS matches categories");
  for (const category of help.HELP_CATEGORIES) ok(Boolean(en[category.labelKey]), "category label key exists: " + category.labelKey);
  const topics = help.getHelpTopics();
  ok(topics.length >= 20, `help has at least 20 topics (${topics.length})`);
  const topicIds = topics.map((topic) => topic.id);
  ok(new Set(topicIds).size === topicIds.length, "help topic ids are unique");
  const requiredTopicIds = [
    "getting-started",
    "modes",
    "permissions",
    "delegation",
    "providers",
    "themes",
    "plugins",
    "context-breakdown",
    "remote",
    "ide",
    "git",
    "routines",
    "focus",
    "capture",
    "visual",
    "router",
    "vault",
    "reading",
    "profiles",
    "shortcuts",
    "troubleshooting",
  ];
  for (const id of requiredTopicIds) ok(topicIds.includes(id), "required help topic present: " + id);
  const actionIds = new Set([
    "replay-onboarding",
    "open-whats-new",
    "open-doctor",
    "open-settings",
    "open-spotlight",
    "open-quick-capture",
    "open-inbox",
    "open-focus",
    "open-reader",
    "open-visual-capture",
    "open-providers",
    "open-help",
    "open-command-deck",
    "open-shortcuts",
    "open-swarm",
    "open-git",
    "open-profiles",
  ]);
  for (const topic of topics) {
    ok(help.HELP_CATEGORY_IDS.includes(topic.category), `topic ${topic.id} has a valid category`);
    ok(Boolean(en[topic.titleKey]), `topic ${topic.id} titleKey exists in en`);
    ok(Boolean(en[topic.summaryKey]), `topic ${topic.id} summaryKey exists in en`);
    ok(topic.title.length > 0 && topic.summary.length > 0 && topic.keywords.length >= 3, `topic ${topic.id} title/summary/keywords populated`);
    ok(Array.isArray(topic.body) && topic.body.length >= 1, `topic ${topic.id} has body paragraphs`);
    for (const paragraph of topic.body) ok(paragraph.length > 20, `topic ${topic.id} body paragraph substantive`);
    ok(Array.isArray(topic.steps) && topic.steps.length >= 2, `topic ${topic.id} has steps`);
    ok(Array.isArray(topic.tips) && topic.tips.length >= 1, `topic ${topic.id} has tips`);
    ok(JSON.stringify(topic).length < 20000, `topic ${topic.id} stays compact`);
    for (const link of topic.related || []) {
      ok(Boolean(link.label), `topic ${topic.id} related link has label`);
      const hasTarget = Boolean(link.action || link.topicId || link.url);
      ok(hasTarget, `topic ${topic.id} related link has a target: ${link.label}`);
      if (link.action) ok(actionIds.has(link.action), `topic ${topic.id} related action valid: ${link.action}`);
      if (link.topicId) ok(topicIds.includes(link.topicId), `topic ${topic.id} related topic valid: ${link.topicId}`);
      if (link.url) ok(help.isSafeHelpUrl(link.url), `topic ${topic.id} related URL is safe: ${link.url}`);
      if (link.labelKey) ok(Boolean(en[link.labelKey]), `topic ${topic.id} related labelKey exists: ${link.labelKey}`);
    }
  }
  const clonedTopic = help.getHelpTopic("getting-started");
  ok(Boolean(clonedTopic), "getHelpTopic returns a known topic");
  clonedTopic.body.push("mutated");
  ok(!help.getHelpTopic("getting-started").body.includes("mutated"), "getHelpTopic returns defensive copies");
  ok(help.getHelpTopic("nope") === null, "getHelpTopic returns null for unknown id");

  // 6. Safe external URL validation.
  for (const good of ["https://pi.dev/docs", "http://example.com/a?b=1#c", "HTTPS://EXAMPLE.COM/path"]) {
    ok(help.isSafeHelpUrl(good), "safe URL accepted: " + good);
  }
  for (const bad of [
    null, 12, "", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "ftp://example.com",
    "http://", "https:///path", "https://user:pass@example.com", "https://example.com/a b", "https://example.com/\n",
    "https://example.com/" + "a".repeat(2050), "mailto:a@b.com", "about:blank",
  ]) {
    ok(!help.isSafeHelpUrl(bad), "unsafe URL rejected: " + String(bad).slice(0, 32));
  }

  // 7. Quick actions + settings deep links.
  ok(help.HELP_QUICK_ACTIONS.length >= 8, "quick actions populated");
  const quickIds = help.HELP_QUICK_ACTIONS.map((item) => item.id);
  ok(new Set(quickIds).size === quickIds.length, "quick action ids unique");
  const quickActions = help.HELP_QUICK_ACTIONS.map((item) => item.action);
  ok(quickActions.includes("replay-onboarding") && quickActions.includes("open-whats-new") && quickActions.includes("open-doctor"), "quick actions cover replay onboarding, What's new and Doctor");
  ok(help.HELP_QUICK_ACTIONS.some((item) => item.category === "general") && help.HELP_QUICK_ACTIONS.some((item) => item.category === "models" && item.section === "providers"), "quick actions include Settings deep links");
  const categories = new Map(registry.SETTINGS_CATEGORIES.map((category) => [category.id, category]));
  for (const item of help.HELP_QUICK_ACTIONS) {
    ok(Boolean(en[item.labelKey]), "quick action labelKey exists: " + item.labelKey);
    ok(actionIds.has(item.action), "quick action action valid: " + item.action);
    if (item.category) {
      const category = categories.get(item.category);
      ok(Boolean(category), "quick action category valid: " + item.category);
      if (item.section && category) {
        ok(category.sections.some((section) => section.id === item.section), `quick action section valid: ${item.category}/${item.section}`);
      }
    }
  }
  ok(Boolean(en["help.quick.replayOnboarding"]) && Boolean(en["help.quick.whatsNew"]) && Boolean(en["help.quick.doctor"]), "quick action i18n keys present");

  // 8. Search ranking / category filters / fuzzy / translated fields.
  const allResults = help.searchHelpTopics("");
  ok(allResults.length === topics.length, "empty query returns all topics");
  ok(allResults.every((result) => result.topic && result.score >= 0), "search results carry topic + score");
  const spotlightSearch = help.searchHelpTopics("spotlight");
  ok(spotlightSearch.length > 0 && spotlightSearch[0].topic.id === "capture", "search ranks Spotlight topic first: " + spotlightSearch.map((r) => r.topic.id).join(","));
  const routinesSearch = help.searchHelpTopics("routines");
  ok(routinesSearch.some((result) => result.topic.id === "routines"), "search finds routines topic");
  const caseSearch = help.searchHelpTopics("SPOTLIGHT");
  ok(caseSearch.length === spotlightSearch.length && caseSearch[0].topic.id === "capture", "search is case-insensitive");
  const categoryFiltered = help.searchHelpTopics("", "security");
  ok(categoryFiltered.length > 0 && categoryFiltered.every((result) => result.topic.category === "security"), "category filter restricts results");
  const multiToken = help.searchHelpTopics("secret vault");
  ok(multiToken.length > 0 && multiToken.some((result) => result.topic.id === "vault"), "multi-token search ranks vault topic");
  const fuzzy = help.searchHelpTopics("trblshoot");
  ok(fuzzy.some((result) => result.topic.id === "troubleshooting"), "fuzzy subsequence search finds troubleshooting");
  ok(help.searchHelpTopics("zzzz-no-such-topic-zzzz").length === 0, "unmatched query returns empty results");
  ok(help.searchHelpTopics("   ").length === topics.length, "whitespace query returns all topics");
  const translated = help.searchHelpTopics("спотлайт", "all", { translate: (key) => (key === "help.topic.capture.title" ? "Спотлайт и Inbox" : "") });
  ok(translated.length > 0 && translated[0].topic.id === "capture", "search matches translated title fields via translate callback");
  const limited = help.searchHelpTopics("", "all", { limit: 3 });
  ok(limited.length === 3, "search respects limit option");
  const badLimit = help.searchHelpTopics("", "all", { limit: 9999 });
  ok(badLimit.length <= help.HELP_SEARCH_MAX_LIMIT, "search caps huge limits");
  eq(help.searchHelpTopics("", "not-a-category").length, topics.length, "unknown category falls back to all topics");

  // 9. Shortcut reference derived from keymap.
  const shortcuts = help.getHelpShortcuts();
  ok(shortcuts.length >= 20, `shortcut reference populated (${shortcuts.length})`);
  ok(new Set(shortcuts.map((row) => row.id)).size === shortcuts.length, "shortcut ids unique");
  ok(shortcuts.every((row) => row.id && row.keys && row.label && row.group), "every shortcut row has id/keys/label/group");
  const helpShortcut = shortcuts.find((row) => row.id === "openHelp");
  ok(Boolean(helpShortcut) && helpShortcut.keys === "Ctrl/Cmd + Shift + H" && helpShortcut.label === "Open Help Center" && helpShortcut.group === "Help", "openHelp shortcut is exposed in Help group");
  ok(shortcuts.some((row) => row.id === "quickCapture" && row.keys === "Ctrl/Cmd + Shift + Space"), "Quick Capture shortcut exposed");
  ok(shortcuts.some((row) => row.id === "openReader" && row.keys === "Ctrl/Cmd + Shift + M"), "Reader shortcut exposed");
  ok(shortcuts.some((row) => row.id === "focusTrap" && row.group === "Dialogs"), "dialog focus-trap shortcut listed");
  ok(help.filterHelpShortcuts("").length === Math.min(shortcuts.length, help.HELP_SHORTCUT_LIMIT), "empty shortcut query returns all capped rows");
  const helpFiltered = help.filterHelpShortcuts("help");
  ok(helpFiltered.some((row) => row.id === "openHelp") && helpFiltered[0].id === "openHelp", "shortcut search ranks openHelp first");
  ok(help.filterHelpShortcuts("shift").every((row) => /shift/i.test(row.keys + " " + row.label + " " + row.group)), "shortcut search shifts only matching rows");
  ok(help.filterHelpShortcuts("zzzz-no-such-shortcut").length === 0, "unmatched shortcut query empty");
  ok(help.filterHelpShortcuts("tab").some((row) => row.id === "focusTrap"), "shortcut search finds Tab row");

  // 10. Help state: lenient normalization, strict patches, immutable merge.
  eq(help.normalizeHelpState(null), {}, "normalizeHelpState null -> {}");
  eq(help.normalizeHelpState([]), {}, "normalizeHelpState array -> {}");
  eq(help.normalizeHelpState("nope"), {}, "normalizeHelpState string -> {}");
  const validState = {
    onboardingCompletedVersion: "1.0.0",
    onboardingCompletedAt: "2027-01-01T10:00:00.000Z",
    whatsNewSeenVersion: "1.0.0",
  };
  eq(help.normalizeHelpState(validState), validState, "normalizeHelpState keeps valid fields");
  eq(
    help.normalizeHelpState({ onboardingCompletedVersion: "v0.5.0", onboardingCompletedAt: "yesterday", whatsNewSeenVersion: 5, extra: "drop" }),
    {},
    "normalizeHelpState drops malformed/unknown fields",
  );
  const rawState = { ...validState, extra: 1 };
  const rawCopy = JSON.stringify(rawState);
  help.normalizeHelpState(rawState);
  ok(JSON.stringify(rawState) === rawCopy, "normalizeHelpState does not mutate input");

  throws(() => help.parseHelpStatePatch(null), /object/i, "null patch rejected");
  throws(() => help.parseHelpStatePatch([]), /object/i, "array patch rejected");
  throws(() => help.parseHelpStatePatch({ unknown: "x" }), /unknown/i, "unknown field rejected");
  throws(() => help.parseHelpStatePatch({ onboardingCompletedVersion: "bad version" }), /semantic version/i, "bad onboarding version rejected");
  throws(() => help.parseHelpStatePatch({ whatsNewSeenVersion: "v0.5.0" }), /semantic version/i, "v-prefixed whats new version rejected");
  throws(() => help.parseHelpStatePatch({ onboardingCompletedAt: "not-a-timestamp" }), /ISO-8601/i, "bad timestamp rejected");
  eq(help.parseHelpStatePatch({}), {}, "empty patch valid");
  eq(help.parseHelpStatePatch({ onboardingCompletedVersion: "0.5.0", whatsNewSeenVersion: null }), { onboardingCompletedVersion: "0.5.0", whatsNewSeenVersion: null }, "patch parses versions and null clears");

  const merged = help.applyHelpStatePatch(
    { onboardingCompletedVersion: "1.0.0", onboardingCompletedAt: "2027-01-01T10:00:00.000Z" },
    { whatsNewSeenVersion: "1.0.0" },
  );
  eq(merged, { ...validState }, "applyHelpStatePatch preserves untouched fields");
  eq(help.applyHelpStatePatch(validState, { whatsNewSeenVersion: null }), {
    onboardingCompletedVersion: "1.0.0",
    onboardingCompletedAt: "2027-01-01T10:00:00.000Z",
  }, "null removes a single field");
  eq(help.applyHelpStatePatch(validState, {
    onboardingCompletedVersion: null,
    onboardingCompletedAt: null,
    whatsNewSeenVersion: null,
  }), {}, "clearing all fields returns {}");
  eq(help.applyHelpStatePatch(null, { onboardingCompletedVersion: "0.5.0" }), { onboardingCompletedVersion: "0.5.0" }, "applyHelpStatePatch works from null current");
  eq(help.applyHelpStatePatch(validState, {}), validState, "empty patch preserves state");
  throws(() => help.applyHelpStatePatch(validState, { onboardingCompletedVersion: "nope" }), /semantic version/i, "applyHelpStatePatch rejects invalid patches");
  eq(help.getHelpStateDefault(), {}, "getHelpStateDefault is empty");

  // 11. Auto-open gating.
  const fresh = {};
  eq(help.resolveHelpAutoOpen({ help: fresh, env: {} }), { kind: "onboarding", reason: "first-run" }, "first run auto-opens onboarding");
  eq(help.resolveHelpAutoOpen({ help: validState, env: {} }), { kind: null, reason: "up-to-date" }, "completed+seen state stays closed");
  eq(help.resolveHelpAutoOpen({ help: { onboardingCompletedVersion: "0.5.0" }, env: {} }), { kind: "whats-new", reason: "unseen-release" }, "completed onboarding with unseen release auto-opens What's New");
  eq(help.resolveHelpAutoOpen({ help: { onboardingCompletedVersion: "1.0.0", whatsNewSeenVersion: "0.5.0" }, env: {} }), { kind: "whats-new", reason: "unseen-release" }, "older seen version auto-opens What's New");
  eq(help.resolveHelpAutoOpen({ help: null, env: {} }), { kind: "onboarding", reason: "first-run" }, "null help state treats as first run");
  eq(help.resolveHelpAutoOpen({ help: { onboardingCompletedVersion: "bad" }, env: {} }), { kind: "onboarding", reason: "first-run" }, "malformed stored state normalizes to first run");
  eq(help.resolveHelpAutoOpen({ help: fresh, headless: true, env: {} }), { kind: null, reason: "headless-eval" }, "headless flag suppresses normal auto-open");
  eq(help.resolveHelpAutoOpen({ help: fresh, env: { PI_NOOK_EVAL_HEADLESS: "1" } }), { kind: null, reason: "headless-eval" }, "headless env suppresses normal auto-open");
  eq(help.resolveHelpAutoOpen({ help: validState, env: { PI_NOOK_EVAL_HEADLESS: "1" } }), { kind: null, reason: "headless-eval" }, "headless env suppresses unseen-release auto-open");
  eq(help.resolveHelpAutoOpen({ help: validState, headless: true, env: { PI_NOOK_ONBOARDING: "force" } }), { kind: "onboarding", reason: "env-force-onboarding" }, "force onboarding overrides headless and completed state");
  eq(help.resolveHelpAutoOpen({ help: validState, headless: true, env: { PI_NOOK_WHATS_NEW: "force" } }), { kind: "whats-new", reason: "env-force-whats-new" }, "force What's New overrides headless and seen state");
  eq(help.resolveHelpAutoOpen({ help: fresh, env: { PI_NOOK_ONBOARDING: "force" } }), { kind: "onboarding", reason: "env-force-onboarding" }, "force onboarding wins on first run");
  eq(help.resolveHelpAutoOpen({ help: validState, env: { PI_NOOK_ONBOARDING: "yes" } }), { kind: null, reason: "up-to-date" }, "non-force onboarding env ignored");
  eq(help.resolveHelpAutoOpen({ help: validState, env: { PI_NOOK_WHATS_NEW: "0" } }), { kind: null, reason: "up-to-date" }, "non-force whats new env ignored");
  eq(help.resolveHelpAutoOpen({ help: validState, env: { PI_NOOK_EVAL_HEADLESS: "0" } }), { kind: null, reason: "up-to-date" }, "headless=0 is not headless");
  eq(help.resolveHelpAutoOpen({ help: { onboardingCompletedVersion: "1.0.0", whatsNewSeenVersion: "1.1.0" }, env: {} }), { kind: null, reason: "up-to-date" }, "newer seen version stays closed");
  ok(help.isHelpHeadlessEval({ PI_NOOK_EVAL_HEADLESS: "1" }) && !help.isHelpHeadlessEval({ PI_NOOK_EVAL_HEADLESS: "0" }) && !help.isHelpHeadlessEval({}), "isHelpHeadlessEval checks exact flag");
  ok(help.shouldAutoOpenOnboarding({ help: fresh, env: {} }) && !help.shouldAutoOpenOnboarding({ help: validState, env: {} }), "shouldAutoOpenOnboarding helper");
  ok(help.shouldAutoOpenWhatsNew({ help: { onboardingCompletedVersion: "0.5.0" }, env: {} }) && !help.shouldAutoOpenWhatsNew({ help: fresh, env: {} }), "shouldAutoOpenWhatsNew helper");

  console.log("HELP_CONTENT_OK " + JSON.stringify({ checks, topics: topics.length, shortcuts: shortcuts.length, quickActions: help.HELP_QUICK_ACTIONS.length }));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

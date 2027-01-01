/**
 * spotlight — pure universal palette core: query parsing, safe escaping,
 * highlight ranges, deterministic ranking bands, recents + recency boosts,
 * section caps/grouping, injected providers and localStorage recents helpers.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
};
let checks = 0;
const ok = (cond, msg) => {
  assert(cond, msg);
  checks += 1;
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "spotlight-unit-"));
const bundleFile = path.join(tmp, "spotlight.mjs");

try {
  const source = readFileSync("src/lib/spotlight.ts", "utf8");
  ok(!/from\s+["'](?:node:|electron|react|react-dom)/.test(source), "spotlight.ts has no Node/Electron/React imports");
  ok(!/window\.|document\.|require\(/.test(source), "spotlight.ts does not touch DOM/globals directly");

  await build({ entryPoints: ["src/lib/spotlight.ts"], bundle: true, format: "esm", outfile: bundleFile, platform: "node" });
  const s = await import(pathToFileURL(bundleFile).href);
  const {
    SPOTLIGHT_SECTION_ORDER,
    SPOTLIGHT_RECENTS_KEY,
    SPOTLIGHT_RECENTS_LIMIT,
    CORE_SPOTLIGHT_ACTIONS,
    SPOTLIGHT_ACTIONS,
    parseSpotlightQuery,
    escapeHtml,
    escapeRegExp,
    highlightRanges,
    scoreSpotlightText,
    rankSpotlightCandidates,
    groupSpotlightResults,
    buildActionCandidates,
    buildCommandCandidates,
    buildSettingsCandidates,
    buildSessionCandidates,
    buildInboxCandidates,
    buildFileCandidates,
    buildFactCandidates,
    buildSpotlightResults,
    hasPrimarySpotlightResults,
    loadSpotlightRecents,
    saveSpotlightRecents,
    rememberSpotlightRecent,
    recordSpotlightRecent,
    commandContextFromState,
    DEFAULT_SECTION_CAPS,
  } = s;

  // 1. Query parsing.
  ok(parseSpotlightQuery(">git").mode === "actions" && parseSpotlightQuery(">git").query === "git", "> enters actions mode");
  ok(parseSpotlightQuery("  @deck").mode === "files" && parseSpotlightQuery("  @deck").query === "deck", "@ enters files mode");
  ok(parseSpotlightQuery("#coffee").mode === "facts" && parseSpotlightQuery("#coffee").query === "coffee", "# enters facts mode");
  ok(parseSpotlightQuery("  hello world  ").mode === "all" && parseSpotlightQuery("  hello world  ").query === "hello world", "plain query trims in universal mode");
  ok(parseSpotlightQuery("").mode === "all" && parseSpotlightQuery("").query === "", "empty query");
  ok(parseSpotlightQuery(null).mode === "all", "null query tolerated");
  ok(parseSpotlightQuery(">  spaced  ").query === "spaced", "mode query trims after prefix");

  // 2. Escaping help.
  ok(escapeHtml(`<a href="x">'&</a>`) === "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&lt;/a&gt;", "escapeHtml escapes markup");
  ok(escapeRegExp("a+b.c?(d)[e]^$|\\") === "a\\+b\\.c\\?\\(d\\)\\[e\\]\\^\\$\\|\\\\", "escapeRegExp escapes regex metacharacters");
  ok(new RegExp(escapeRegExp("<script>")).test("<script>"), "escaped pattern matches literal markup safely");

  // 3. Highlight ranges.
  const r1 = highlightRanges("Open git repository", "git repo");
  ok(r1.some((r) => r.start === 5 && r.end === 8) && r1.some((r) => r.start === 9 && r.end === 13), "substring token ranges");
  ok(r1.every((r) => r.start >= 0 && r.end <= "Open git repository".length && r.end > r.start), "ranges in bounds");
  for (let i = 1; i < r1.length; i += 1) ok(r1[i].start >= r1[i - 1].end, "ranges sorted and non-overlapping");
  ok(highlightRanges("Open Git Repository", "GIT").length === 1, "highlights are case-insensitive");
  const fuzzy = highlightRanges("Spotlight", "spl");
  ok(fuzzy.length >= 1 && fuzzy[0].start === 0 && fuzzy[fuzzy.length - 1].end <= "Spotlight".length, "fuzzy subsequence highlight");
  ok(JSON.stringify(highlightRanges("ababa", "aba")) === JSON.stringify([{ start: 0, end: 3 }]), "repeated token finds non-overlapping occurrences");
  ok(JSON.stringify(highlightRanges("ab", "a b")) === JSON.stringify([{ start: 0, end: 2 }]), "adjacent token ranges merge");
  ok(highlightRanges("text", "").length === 0 && highlightRanges("", "x").length === 0, "empty text/query yields no ranges");
  ok(highlightRanges("hello", "zzz").length === 0, "unmatched query yields no ranges");
  ok(highlightRanges("<b>Open</b>", "open").length === 1, "highlight operates on raw text (escaped independently)");

  // 4. Scoring bands: exact/prefix > substring > fuzzy; all tokens required.
  const exact = scoreSpotlightText("new chat", "New chat");
  const prefix = scoreSpotlightText("new", "New chat");
  const wordStart = scoreSpotlightText("chat", "New chat");
  const substring = scoreSpotlightText("hat", "New chat");
  const fuzzyScore = scoreSpotlightText("nct", "New chat");
  const kw = scoreSpotlightText("jot", "New chat", ["jot", "note"]);
  const sub = scoreSpotlightText("conversation", "New chat", [], "Start a fresh conversation");
  const miss = scoreSpotlightText("zzzz", "New chat");
  ok(exact < prefix && prefix < substring && substring < fuzzyScore, `bands exact(${exact}) < prefix(${prefix}) < substring(${substring}) < fuzzy(${fuzzyScore})`);
  ok(wordStart < substring, `word-start(${wordStart}) < substring(${substring})`);
  ok(kw >= 0 && sub >= 0, "keyword and subtitle matches accepted");
  ok(miss === -1, "non-match is -1");
  ok(scoreSpotlightText("", "anything") === 0, "empty query scores 0");
  ok(scoreSpotlightText("new zz", "New chat") === -1, "multi-token requires every token to match some field");
  ok(scoreSpotlightText("new chat", "New chat", [], "Start a fresh conversation") < scoreSpotlightText("new", "New chat", [], "Start a fresh conversation"), "exact phrase gets an extra boost");

  // 5. Ranking candidates + recents + recency boosts.
  const cands = [
    { id: "a", section: "actions", title: "Deploy production", action: { type: "new-chat" } },
    { id: "b", section: "actions", title: "Deployment", action: { type: "new-chat" } },
    { id: "c", section: "inbox", title: "Deploy notes", action: { type: "open-inbox" }, updatedAt: "2026-01-01T00:00:00.000Z" },
    { id: "d", section: "actions", title: "deploy", action: { type: "new-chat" } },
  ];
  const ranked = rankSpotlightCandidates(cands, "deploy", { now: Date.parse("2026-01-02T00:00:00.000Z"), recents: [] });
  ok(ranked.map((r) => r.id).join(",") === "d,a,b,c", "exact (d) then prefix (a/b provider tie order) then word/substring (c): " + ranked.map((r) => `${r.id}:${r.score}`).join(","));
  ok(ranked.every((r) => Array.isArray(r.highlights) && Number.isFinite(r.score)), "ranked results get score + highlights");
  const boosted = rankSpotlightCandidates(cands, "deploy", { now: Date.parse("2026-01-02T00:00:00.000Z"), recents: ["b"] });
  ok(boosted.map((r) => r.id).join(",") === "b,d,a,c" || boosted[0].id === "d" && boosted[1].id === "b", "recent boost promotes b above a: " + boosted.map((r) => `${r.id}:${r.score}`).join(","));
  const recency = buildSpotlightResults(
    "deploy",
    {
      now: Date.parse("2026-01-02T00:00:00.000Z"),
      actions: [],
      commands: false,
      settings: false,
      sessions: [],
      files: [],
      facts: [],
      inbox: [
        { id: "old", kind: "note", text: "deploy note", updatedAt: "2025-01-01T00:00:00.000Z" },
        { id: "fresh", kind: "note", text: "deploy note", updatedAt: "2026-01-01T23:59:00.000Z" },
      ],
    },
    { includeQueryFallback: false },
  );
  ok(recency[0].id === "inbox:fresh", "recent timestamp wins between equal inbox titles: " + recency.map((r) => r.id).join(","));
  ok(rankSpotlightCandidates(cands, "zzzz").length === 0, "non-matching candidates dropped");

  // 6. Grouping order.
  const grouped = groupSpotlightResults([
    { id: "s1", section: "settings", title: "Theme", action: { type: "open-settings" } },
    { id: "f1", section: "files", title: "src/a.ts", action: { type: "open-file", path: "src/a.ts" } },
    { id: "a1", section: "actions", title: "New chat", action: { type: "new-chat" } },
    { id: "c1", section: "commands", title: "New chat", action: { type: "command", commandId: "new-chat" } },
    { id: "r1", section: "recent", title: "Recent item", action: { type: "new-chat" } },
    { id: "i1", section: "inbox", title: "Inbox item", action: { type: "open-inbox" } },
  ]);
  ok(grouped.map((g) => g.section).join(",") === "recent,actions,commands,inbox,files,settings", "group order matches section order: " + grouped.map((g) => g.section).join(","));
  ok(SPOTLIGHT_SECTION_ORDER.join(",") === "recent,actions,commands,inbox,sessions,files,settings", "section order exported");
  ok(DEFAULT_SECTION_CAPS.actions === 8 && DEFAULT_SECTION_CAPS.inbox === 4 && DEFAULT_SECTION_CAPS.sessions === 4, "section caps defaults");

  // 7. Action candidates + required actions.
  const actionResults = buildActionCandidates();
  const actionIds = actionResults.map((r) => r.id);
  ok(actionIds.includes("action:new-chat") && actionIds.includes("action:quick-capture") && actionIds.includes("action:open-inbox") && actionIds.includes("action:open-settings"), "core Spotlight actions present");
  ok(actionResults.every((r) => r.section === "actions" && r.dataKind === "action" && r.action && typeof r.action.type === "string"), "action result shape");
  ok(CORE_SPOTLIGHT_ACTIONS.some((a) => a.action.type === "open-inbox") && CORE_SPOTLIGHT_ACTIONS.some((a) => a.action.type === "quick-capture"), "capture/inbox action payloads");
  ok(SPOTLIGHT_ACTIONS.length >= CORE_SPOTLIGHT_ACTIONS.length, "settings categories added as actions");

  // 8. Command candidates + legacy `>git repository` ranking.
  const ctx = commandContextFromState({ browserOpen: false, terminalOpen: false, planActive: false, swarmModeActive: false });
  const commands = buildCommandCandidates(undefined, ctx);
  ok(commands.length > 5, "command candidates built from COMMAND_SPECS");
  ok(commands.every((c) => c.section === "commands" && c.dataKind === "action" && c.action.type === "command"), "command result shape");
  ok(commands.some((c) => c.action.commandId === "spotlight" && /Spotlight/i.test(c.title)), "spotlight command exists");
  const gitTop = buildSpotlightResults(">git repository", { commandContext: ctx, actions: [], sessions: [], inbox: [], files: [], facts: [] });
  ok(gitTop.length > 0 && /Open git repository/i.test(gitTop[0].title), "legacy >git repository ranks Open git repository first: " + (gitTop[0] && gitTop[0].title));
  ok(commands.some((c) => c.action.commandId === "quick-capture" && /Ctrl\+Shift\+Space/.test(c.shortcut || "")), "quick-capture command + shortcut present");
  ok(commands.some((c) => c.action.commandId === "inbox"), "inbox command present");

  // 9. Settings candidates.
  const settings = buildSettingsCandidates("theme");
  ok(settings.length > 0 && settings.every((r) => r.section === "settings" && r.action.type === "open-settings"), "settings search maps to open-settings action");
  ok(settings.some((r) => r.action.category === "appearance" || r.action.section?.includes("theme") || /theme/i.test(r.title)), "theme query hits appearance/theme section: " + JSON.stringify(settings[0]));
  ok(buildSettingsCandidates("   ").length === 0, "blank settings query returns nothing");
  ok(buildSettingsCandidates("theme", () => null).length === 0, "null settings provider tolerated");

  // 10. Session / inbox / file / fact candidate builders.
  const sessionResults = buildSessionCandidates([
    { path: "/sessions/a.jsonl", id: "a", title: "Refactor plan", cwd: "/work/app", preview: "spotlight work", updatedAt: "2026-01-01T10:00:00.000Z" },
    { path: "/sessions/b.jsonl", name: "Named chat", cwd: "/work/b" },
    { path: "/sessions/c.jsonl", title: "   ", cwd: "" },
  ]);
  ok(sessionResults[0].section === "sessions" && sessionResults[0].dataKind === "chat" && sessionResults[0].action.type === "open-session", "session result shape");
  ok(sessionResults[1].title === "Named chat" && sessionResults[2].title === "Untitled chat", "session title fallbacks");
  ok(sessionResults[0].keywords.includes("spotlight work"), "session preview indexed");
  ok(sessionResults[2].subtitle === "", "empty cwd tolerated");

  const inboxResults = buildInboxCandidates([
    { id: "i1", kind: "task", text: "Follow up\nsecond line", title: "Design follow-up", tags: ["work"], done: false, archived: false, updatedAt: "2026-01-01T12:00:00.000Z" },
    { id: "i2", kind: "link", text: "https://example.com", tags: [], archived: true },
    { id: "i3", kind: "idea", text: "First line idea", tags: ["a", "b", "c", "d"] },
  ]);
  ok(inboxResults.length === 2, "archived inbox items excluded from Spotlight");
  ok(inboxResults[0].id === "inbox:i1" && inboxResults[0].dataKind === "inbox" && inboxResults[0].action.type === "insert-composer", "inbox result shape");
  ok(inboxResults[0].title === "Design follow-up" && inboxResults[0].subtitle.includes("task") && inboxResults[0].subtitle.includes("#work"), "inbox subtitle has kind/tags");
  ok(inboxResults[1].title === "First line idea" && !inboxResults[1].subtitle.includes("#d"), "inbox tags capped at 3");
  ok(inboxResults[0].action.itemId === "i1" && inboxResults[0].action.text.includes("Follow up") && inboxResults[0].action.itemKind === "task", "inbox action carries item id/text/kind");

  const fileResults = buildFileCandidates(["src/App.tsx", "electron/inbox.ts"]);
  ok(fileResults[0].section === "files" && fileResults[0].dataKind === "file" && fileResults[0].action.type === "open-file" && fileResults[0].action.path === "src/App.tsx", "file result shape");
  const factResults = buildFactCandidates([{ id: "f1", title: "Coffee preference", tags: ["personal"], snippet: "[Memory] likes [flat white]" }]);
  ok(factResults[0].section === "files" && factResults[0].dataKind === "fact" && factResults[0].action.type === "open-memory-fact" && factResults[0].action.factId === "f1", "fact result shape");
  ok(factResults[0].subtitle === "Memory likes flat white", "fact snippet strips brackets");

  // 11. Universal build: caps, sections, fallback, recents, files/settings injection.
  const now = Date.parse("2026-01-02T00:00:00.000Z");
  const providers = {
    now,
    recents: ["action:quick-capture", "inbox:i1"],
    actions: CORE_SPOTLIGHT_ACTIONS,
    commandContext: ctx,
    sessions: sessionResults.map((r) => ({
      path: r.action.sessionPath,
      id: r.action.sessionId,
      title: r.title,
      cwd: r.action.cwd,
      preview: (r.keywords || []).join(" "),
      updatedAt: r.updatedAt,
    })),
    inbox: [
      { id: "i1", kind: "task", text: "Follow up", title: "Design follow-up", tags: ["work"], updatedAt: "2026-01-01T23:00:00.000Z" },
      { id: "i2", kind: "note", text: "Quick idea about deploy", tags: ["deploy"], updatedAt: "2025-01-01T00:00:00.000Z" },
    ],
    files: ["src/App.tsx", "src/components/Spotlight.tsx", "electron/inbox.ts"],
    facts: [{ id: "f1", title: "Coffee preference", tags: ["personal"] }],
  };
  const emptyQuery = buildSpotlightResults("", providers);
  ok(emptyQuery.some((r) => r.section === "recent" && r.id === "action:quick-capture"), "recents resolved into Recent section when query empty");
  ok(emptyQuery[0].section === "recent", "Recent section comes first");
  ok(emptyQuery.every((r) => r.id !== "recall:"), "no Recall fallback for empty query");
  ok(!emptyQuery.some((r) => r.section === "settings" || r.section === "files"), "files/settings only added for non-empty queries");
  ok(emptyQuery.filter((r) => r.section === "actions").length <= DEFAULT_SECTION_CAPS.actions, "actions capped");
  ok(emptyQuery.filter((r) => r.section === "commands").length <= DEFAULT_SECTION_CAPS.commands, "commands capped");
  ok(emptyQuery.filter((r) => r.section === "inbox").length <= DEFAULT_SECTION_CAPS.inbox, "inbox capped");
  ok(emptyQuery.filter((r) => r.section === "sessions").length <= DEFAULT_SECTION_CAPS.sessions, "sessions capped");
  ok(emptyQuery.filter((r) => r.section === "recent").length <= DEFAULT_SECTION_CAPS.recent, "recent capped");

  const gitQuery = buildSpotlightResults("git", providers);
  ok(gitQuery.length > 0 && /git/i.test(gitQuery[0].title), "git query ranks git result first: " + gitQuery[0].title);
  ok(gitQuery[0].highlights.some((r) => r.start === 0 && r.end === 3 || r.end - r.start === 3), "query results highlight match ranges");
  const fallback = gitQuery[gitQuery.length - 1];
  ok(fallback.dataKind === "query" && fallback.groupLabel === "Search" && fallback.action.type === "search-recall" && fallback.action.query === "git", "Recall fallback appended last");
  ok(hasPrimarySpotlightResults(gitQuery) === true, "primary results detected");
  const nothing = buildSpotlightResults("zzzz-nothing-matches", providers);
  ok(nothing.length === 1 && nothing[0].dataKind === "query", "only fallback when nothing matches");
  ok(hasPrimarySpotlightResults(nothing) === false, "fallback-only detection");
  const noFallback = buildSpotlightResults("zzzz-nothing-matches", providers, { includeQueryFallback: false });
  ok(noFallback.length === 0, "fallback can be disabled");

  const fileQuery = buildSpotlightResults("spotlight", providers);
  ok(fileQuery.some((r) => r.section === "files" && r.action.type === "open-file" && r.action.path === "src/components/Spotlight.tsx"), "file provider results injected in universal mode");
  ok(fileQuery.filter((r) => r.section === "files").length <= DEFAULT_SECTION_CAPS.files, "files capped in universal mode");
  const settingsQuery = buildSpotlightResults("theme", providers);
  ok(settingsQuery.some((r) => r.section === "settings" && r.action.type === "open-settings"), "settings provider injected in universal mode");
  ok(settingsQuery.filter((r) => r.section === "settings").length <= DEFAULT_SECTION_CAPS.settings, "settings capped");

  const recentOrder = buildSpotlightResults("design follow-up", providers);
  ok(recentOrder.some((r) => r.id === "inbox:i1"), "recent inbox item found for query");
  const customCap = buildSpotlightResults("new", { ...providers, actions: CORE_SPOTLIGHT_ACTIONS }, { perSection: { actions: 1 } });
  ok(customCap.filter((r) => r.section === "actions").length === 1, "perSection override caps actions");
  ok(customCap.filter((r) => r.section === "recent" && r.dataKind !== "query").length === 0, "recents only shown for empty query");

  const noCommands = buildSpotlightResults("new", { ...providers, commands: false });
  ok(!noCommands.some((r) => r.section === "commands"), "commands:false disables command provider");
  const noSettings = buildSpotlightResults("theme", { ...providers, settings: false });
  ok(!noSettings.some((r) => r.section === "settings"), "settings:false disables settings provider");
  ok(buildSpotlightResults({ mode: "all", query: "  theme  " }, providers).some((r) => r.section === "settings"), "pre-parsed SpotlightQuery accepted");

  // 12. Legacy modes.
  const actionsMode = buildSpotlightResults(">", providers);
  ok(actionsMode.length > 0 && actionsMode.every((r) => r.section === "commands"), "> mode returns commands only");
  ok(actionsMode.length <= 20, "> mode uses 20 cap");
  ok(actionsMode.every((r) => r.dataKind !== "query"), "> mode has no Recall fallback");
  const filesMode = buildSpotlightResults("@spotlight", providers);
  ok(filesMode.length > 0 && filesMode.every((r) => r.section === "files" && r.dataKind === "file"), "@ mode returns files only");
  ok(filesMode[0].action.path.includes("Spotlight"), "@ mode ranks matching file first: " + filesMode[0].action.path);
  const factsMode = buildSpotlightResults("#coffee", providers);
  ok(factsMode.length === 1 && factsMode[0].dataKind === "fact" && factsMode[0].section === "files", "# mode returns facts only");
  ok(buildSpotlightResults("@", { ...providers, files: [] }).length === 0, "@ mode without files returns empty");
  ok(buildSpotlightResults("#", { ...providers, facts: [] }).length === 0, "# mode without facts returns empty");

  // 13. Recents storage helpers.
  ok(SPOTLIGHT_RECENTS_KEY === "pi-nook-spotlight-recents-v1" && SPOTLIGHT_RECENTS_LIMIT === 16, "recents key/limit constants");
  const mapStorage = (initial = {}) => {
    const data = { ...initial };
    return { data, getItem: (key) => (key in data ? data[key] : null), setItem: (key, value) => { data[key] = String(value); } };
  };
  ok(loadSpotlightRecents(null).length === 0, "null storage tolerated");
  ok(loadSpotlightRecents(mapStorage()).length === 0, "empty storage yields []");
  ok(loadSpotlightRecents(mapStorage({ [SPOTLIGHT_RECENTS_KEY]: "{bad" })).length === 0, "corrupt recents ignored");
  ok(loadSpotlightRecents(mapStorage({ [SPOTLIGHT_RECENTS_KEY]: JSON.stringify({ not: "array" }) })).length === 0, "non-array recents ignored");
  const mixedStorage = mapStorage({ [SPOTLIGHT_RECENTS_KEY]: JSON.stringify(["a", 1, "", "a", "b", ...Array.from({ length: 20 }, (_, i) => `k${i}`)]) });
  const loaded = loadSpotlightRecents(mixedStorage);
  ok(loaded.length === SPOTLIGHT_RECENTS_LIMIT && loaded[0] === "a" && loaded[1] === "b" && new Set(loaded).size === loaded.length, "recents deduped/capped/filtered");
  const recStorage = mapStorage();
  recordSpotlightRecent("action:git", recStorage);
  recordSpotlightRecent("action:inbox", recStorage);
  recordSpotlightRecent("action:git", recStorage);
  ok(loadSpotlightRecents(recStorage).join(",") === "action:git,action:inbox", "record moves id to front and dedupes");
  ok(rememberSpotlightRecent(["a", "b"], "c", 2).join(",") === "c,a", "remember respects limit");
  ok(rememberSpotlightRecent(["a"], "").join(",") === "a", "empty id is no-op");
  saveSpotlightRecents(null, ["a"]);
  const throwingStorage = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  ok(loadSpotlightRecents(throwingStorage).length === 0, "throwing storage read ignored");
  let threw = false;
  try {
    saveSpotlightRecents(throwingStorage, ["a"]);
  } catch {
    threw = true;
  }
  ok(!threw, "throwing storage write ignored");

  console.log(`SPOTLIGHT_OK ${JSON.stringify({ checks })}`);
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

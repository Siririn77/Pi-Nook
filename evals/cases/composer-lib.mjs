/**
 * composer-lib — todo numbering guard, composer prompt history and draft persistence helpers.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const todoMod = await jiti.import(new URL("../../src/lib/todo.ts", import.meta.url).pathname);
const historyMod = await jiti.import(new URL("../../src/lib/prompt-history.ts", import.meta.url).pathname);
const draftsMod = await jiti.import(new URL("../../src/lib/composer-drafts.ts", import.meta.url).pathname);

// --- Task number prefix detection ---
for (const title of ["0.1: Единый verbose-логгер", "1. First step", "1) Step", "#3 Step", "10.1: Later step"]) {
  assert(todoMod.hasTaskNumberPrefix(title), `prefix detected: ${title}`);
}
for (const title of ["Plain title", "2026 roadmap", "3.14 is pi", "Fix #12 later", ""]) {
  assert(!todoMod.hasTaskNumberPrefix(title), `no prefix: ${title}`);
}

// --- Prompt history ---
const attachmentPrompt = "Inspect this\n\n<pi_nook_attachments>\n<attachment name=\"a.txt\" path=\"a.txt\" mime=\"text/plain\" size=\"3\" kind=\"text\">\nhi\n</attachment>\n</pi_nook_attachments>";
const messages = [
  { key: "1", role: "user", content: [{ type: "text", text: "first prompt" }], timestamp: 1 },
  { key: "2", role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: 2 },
  { key: "3", role: "user", content: "second prompt", timestamp: 3 },
  { key: "4", role: "user", content: [{ type: "text", text: "<!-- pi-nook:context:nook/mode_state:start -->\nmode\n<!-- pi-nook:context:nook/mode_state:end -->" }], timestamp: 4 },
  { key: "5", role: "user", content: [{ type: "text", text: "second prompt" }], timestamp: 5 },
  { key: "6", role: "user", content: [{ type: "text", text: attachmentPrompt }], timestamp: 6 },
];
const history = historyMod.promptHistoryFromMessages(messages, ["second prompt", "pending prompt", "pending prompt"]);
assert(JSON.stringify(history) === JSON.stringify(["first prompt", "second prompt", "Inspect this", "pending prompt"]), `history order/dedupe: ${JSON.stringify(history)}`);
const withExtraOnly = historyMod.promptHistoryFromMessages([], ["one", "two", "one"]);
assert(JSON.stringify(withExtraOnly) === JSON.stringify(["one", "two"]), "extra-only history dedupes already-seen prompts");

// --- Composer drafts: keys ---
assert(draftsMod.COMPOSER_DRAFTS_STORAGE_KEY === "pi-nook-composer-drafts-v1", "stable storage key");
assert(draftsMod.COMPOSER_DRAFTS_VERSION === 1, "schema version is 1");
assert(draftsMod.MAX_COMPOSER_DRAFTS === 100, "max drafts cap is 100");
assert(draftsMod.composerDraftKey("/tmp/sessions/a.jsonl", "/repo") === "session:/tmp/sessions/a.jsonl", "existing chat keyed by session path");
assert(draftsMod.composerDraftKey(null, "/repo/") === "new:/repo", "new chat keyed by normalized workspace");
assert(draftsMod.composerDraftKey(undefined, "C:\\Work\\Proj\\") === "new:C:/Work/Proj", "workspace key normalizes slashes");
assert(draftsMod.composerDraftKey(null, "   ") === "", "empty workspace has no key");
assert(draftsMod.sessionDraftKey("") === "" && draftsMod.newChatDraftKey("") === "", "empty identities have no key");
assert(draftsMod.sessionDraftKey("/" + "a".repeat(600)) === "", "overlong draft key rejected");
assert(draftsMod.isSessionDraftKey("session:/a") && !draftsMod.isSessionDraftKey("new:/a"), "session key classification");
assert(draftsMod.isNewChatDraftKey("new:/a") && !draftsMod.isNewChatDraftKey("session:/a"), "new-chat key classification");

// --- Composer drafts: set/get/empty cleanup/truncation ---
let draftState = draftsMod.emptyComposerDrafts();
draftState = draftsMod.setComposerDraft(draftState, "session:/a", "hello world", 1000);
assert(draftsMod.getComposerDraft(draftState, "session:/a") === "hello world", "draft roundtrip");
assert(draftsMod.getComposerDraft(draftState, "session:/missing") === "", "missing draft is empty");
assert(draftsMod.setComposerDraft(draftState, "", "ignored", 1001) === draftState, "invalid key ignored");
const trimmedState = draftsMod.setComposerDraft(draftState, "session:/a", "  \n\t ", 2000);
assert(draftsMod.getComposerDraft(trimmedState, "session:/a") === "", "whitespace-only draft removed");
assert(Object.keys(trimmedState.drafts).length === 0, "empty cleanup removes entry");
const preservedWhitespace = draftsMod.setComposerDraft(draftState, "session:/b", "  leading\n", 1500);
assert(draftsMod.getComposerDraft(preservedWhitespace, "session:/b") === "  leading\n", "draft text keeps user whitespace");
const hugeDraft = "x".repeat(draftsMod.MAX_COMPOSER_DRAFT_CHARS + 250);
const truncatedState = draftsMod.setComposerDraft(draftsMod.emptyComposerDrafts(), "session:/big", hugeDraft, 10);
assert(draftsMod.getComposerDraft(truncatedState, "session:/big").length === draftsMod.MAX_COMPOSER_DRAFT_CHARS, "per-draft cap truncates");

// --- Composer drafts: count and total caps (newest win) ---
let manyDrafts = draftsMod.emptyComposerDrafts();
for (let i = 1; i <= 105; i++) {
  manyDrafts = draftsMod.setComposerDraft(manyDrafts, `session:/s${i}`, `draft-${i}`, i);
}
assert(Object.keys(manyDrafts.drafts).length === draftsMod.MAX_COMPOSER_DRAFTS, "draft count capped at 100");
assert(draftsMod.getComposerDraft(manyDrafts, "session:/s105") === "draft-105", "newest draft kept");
assert(draftsMod.getComposerDraft(manyDrafts, "session:/s5") === "", "oldest draft evicted");
assert(draftsMod.getComposerDraft(manyDrafts, "session:/s6") === "draft-6", "oldest surviving draft kept");
let hugeDrafts = draftsMod.emptyComposerDrafts();
const chunk = "y".repeat(draftsMod.MAX_COMPOSER_DRAFT_CHARS);
for (let i = 1; i <= 6; i++) {
  hugeDrafts = draftsMod.setComposerDraft(hugeDrafts, `session:/h${i}`, chunk, i);
}
const totalChars = Object.values(hugeDrafts.drafts).reduce((sum, entry) => sum + entry.text.length, 0);
assert(totalChars <= draftsMod.MAX_COMPOSER_DRAFTS_TOTAL_CHARS, "total draft chars bounded");
assert(draftsMod.getComposerDraft(hugeDrafts, "session:/h1") === "", "oldest huge draft dropped");
assert(draftsMod.getComposerDraft(hugeDrafts, "session:/h6") === chunk, "newest huge draft kept");

// --- Composer drafts: safe parsing/versioning ---
assert(JSON.stringify(draftsMod.parseComposerDrafts(null)) === JSON.stringify({ version: 1, drafts: {} }), "null payload -> empty");
assert(Object.keys(draftsMod.parseComposerDrafts("{not json").drafts).length === 0, "malformed JSON -> empty");
assert(Object.keys(draftsMod.parseComposerDrafts(JSON.stringify({ version: 2, drafts: { "session:/a": { text: "x", updatedAt: 1 } } })).drafts).length === 0, "unknown version -> empty");
assert(Object.keys(draftsMod.parseComposerDrafts(JSON.stringify({ version: 1, drafts: [] })).drafts).length === 0, "array drafts -> empty");
assert(Object.keys(draftsMod.parseComposerDrafts(JSON.stringify(["x"])).drafts).length === 0, "array payload -> empty");
const longKey = "session:/" + "z".repeat(draftsMod.MAX_COMPOSER_DRAFT_KEY_CHARS + 5);
const parsedMixed = draftsMod.parseComposerDrafts(JSON.stringify({
  version: 1,
  drafts: {
    "session:/ok": { text: "ok", updatedAt: 5 },
    "": { text: "blank key", updatedAt: 5 },
    "session:/empty": { text: "   \n", updatedAt: 5 },
    "session:/num": { text: 123, updatedAt: 5 },
    "session:/arr": { text: ["no"], updatedAt: 5 },
    "session:/no-date": { text: "undated" },
    "session:/bad-date": { text: "bad date", updatedAt: -4 },
    "__proto__": { text: "nope", updatedAt: 99 },
    [longKey]: { text: "too long", updatedAt: 99 },
  },
}));
assert(JSON.stringify(Object.keys(parsedMixed.drafts).sort()) === JSON.stringify(["session:/bad-date", "session:/no-date", "session:/ok"]), "malformed/unsafe entries skipped: " + JSON.stringify(Object.keys(parsedMixed.drafts)));
assert(parsedMixed.drafts["session:/no-date"].updatedAt === 0 && parsedMixed.drafts["session:/bad-date"].updatedAt === 0, "bad timestamps normalize to 0");
const roundtrip = draftsMod.parseComposerDrafts(JSON.stringify(manyDrafts));
assert(JSON.stringify(roundtrip) === JSON.stringify(manyDrafts), "serialize/parse roundtrip");

// --- Composer drafts: migration and deleted-session cleanup ---
let migrated = draftsMod.setComposerDraft(draftsMod.emptyComposerDrafts(), "new:/repo", "unsent", 10);
migrated = draftsMod.migrateComposerDraft(migrated, "new:/repo", "session:/repo/a.jsonl", 50);
assert(draftsMod.getComposerDraft(migrated, "new:/repo") === "", "migration removes new-chat source");
assert(draftsMod.getComposerDraft(migrated, "session:/repo/a.jsonl") === "unsent", "migration preserves text under session key");
assert(migrated.drafts["session:/repo/a.jsonl"].updatedAt >= 50, "migration refreshes timestamp");
let targetNewer = draftsMod.emptyComposerDrafts();
targetNewer = draftsMod.setComposerDraft(targetNewer, "new:/repo", "older new", 10);
targetNewer = draftsMod.setComposerDraft(targetNewer, "session:/s", "newer session", 99);
targetNewer = draftsMod.migrateComposerDraft(targetNewer, "new:/repo", "session:/s", 5);
assert(draftsMod.getComposerDraft(targetNewer, "new:/repo") === "", "migration always clears source");
assert(draftsMod.getComposerDraft(targetNewer, "session:/s") === "newer session", "newer target draft wins");
let sourceNewer = draftsMod.emptyComposerDrafts();
sourceNewer = draftsMod.setComposerDraft(sourceNewer, "new:/repo", "newer new", 100);
sourceNewer = draftsMod.setComposerDraft(sourceNewer, "session:/s", "older session", 10);
sourceNewer = draftsMod.migrateComposerDraft(sourceNewer, "new:/repo", "session:/s", 120);
assert(draftsMod.getComposerDraft(sourceNewer, "session:/s") === "newer new", "newer source overwrites stale target");
let pruned = draftsMod.emptyComposerDrafts();
pruned = draftsMod.setComposerDraft(pruned, "session:/keep", "keep", 1);
pruned = draftsMod.setComposerDraft(pruned, "session:/gone", "gone", 2);
pruned = draftsMod.setComposerDraft(pruned, "new:/repo", "new draft", 3);
pruned = draftsMod.pruneDeletedSessionDrafts(pruned, ["/gone"]);
assert(draftsMod.getComposerDraft(pruned, "session:/keep") === "keep", "prune keeps other sessions");
assert(draftsMod.getComposerDraft(pruned, "session:/gone") === "", "prune removes deleted session draft");
assert(draftsMod.getComposerDraft(pruned, "new:/repo") === "new draft", "prune keeps new-chat drafts");

// --- Composer drafts: storage adapter (safe/failure-tolerant) ---
const makeStorage = (initial = {}) => {
  const data = { ...initial };
  return {
    data,
    getItem(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    setItem(key, value) { data[key] = String(value); },
    removeItem(key) { delete data[key]; },
  };
};
const storage = makeStorage();
draftsMod.writeStoredComposerDraft("session:/a", "hi", 1000, storage);
assert(draftsMod.readStoredComposerDraft("session:/a", storage) === "hi", "stored draft roundtrip");
assert(Boolean(storage.data[draftsMod.COMPOSER_DRAFTS_STORAGE_KEY]), "draft payload persisted under storage key");
draftsMod.writeStoredComposerDraft("session:/a", "   ", 2000, storage);
assert(draftsMod.readStoredComposerDraft("session:/a", storage) === "", "empty stored draft cleared");
const corruptStorage = makeStorage({ [draftsMod.COMPOSER_DRAFTS_STORAGE_KEY]: "{bad json" });
assert(draftsMod.readStoredComposerDraft("session:/a", corruptStorage) === "", "corrupt storage tolerated");
draftsMod.writeStoredComposerDraft("session:/a", "works", 3000, corruptStorage);
assert(draftsMod.readStoredComposerDraft("session:/a", corruptStorage) === "works", "storage recovers after corrupt payload");
const throwingStorage = { getItem() { return null; }, setItem() { throw new Error("quota"); } };
draftsMod.writeStoredComposerDraft("session:/a", "x", 1, throwingStorage);
assert(draftsMod.readStoredComposerDraft("session:/a", throwingStorage) === "", "quota failure tolerated");
const migrateStorage = makeStorage();
draftsMod.writeStoredComposerDraft("new:/repo", "draft", 1, migrateStorage);
draftsMod.migrateStoredComposerDraft("new:/repo", "session:/p", 5, migrateStorage);
assert(draftsMod.readStoredComposerDraft("new:/repo", migrateStorage) === "", "stored migration removes source");
assert(draftsMod.readStoredComposerDraft("session:/p", migrateStorage) === "draft", "stored migration writes target");
draftsMod.pruneDeletedStoredDrafts(["/p"], migrateStorage);
assert(draftsMod.readStoredComposerDraft("session:/p", migrateStorage) === "", "stored prune removes deleted session");
assert(draftsMod.writeComposerDrafts(draftsMod.emptyComposerDrafts(), null) === false, "missing storage fails safely");
assert(draftsMod.writeComposerDrafts(draftsMod.emptyComposerDrafts(), throwingStorage) === false, "throwing storage fails safely");

// --- Session runtime queue helpers (messages.ts) ---
const messagesMod = await jiti.import(new URL("../../src/lib/messages.ts", import.meta.url).pathname);
assert(messagesMod.sessionRuntimeKey("/sessions/a.jsonl", "/repo") === "session:/sessions/a.jsonl", "runtime key matches session draft key");
assert(messagesMod.sessionRuntimeKey(null, "/repo/") === "new:/repo", "runtime key matches new-chat draft/pool key");
assert(messagesMod.sessionRuntimeKey(undefined, "   ") === "", "empty runtime key rejected");
const reconciledEmpty = messagesMod.reconcileSessionQueues({ steering: ["s1"], followUp: ["f1"] }, 0);
assert(reconciledEmpty.steering.length === 0 && reconciledEmpty.followUp.length === 0, "pendingMessageCount 0 clears stale queues");
const reconciledKept = messagesMod.reconcileSessionQueues({ steering: ["s1", "s2"], followUp: ["f1"] }, 3);
assert(JSON.stringify(reconciledKept) === JSON.stringify({ steering: ["s1", "s2"], followUp: ["f1"] }), "matching pendingMessageCount keeps queues");
const reconciledTrimmed = messagesMod.reconcileSessionQueues({ steering: ["s1"], followUp: ["f1", "f2"] }, 2);
assert(JSON.stringify(reconciledTrimmed) === JSON.stringify({ steering: [], followUp: ["f1", "f2"] }), "stale snapshot trims oldest steering first: " + JSON.stringify(reconciledTrimmed));
const reconciledTrimmedFollow = messagesMod.reconcileSessionQueues({ steering: ["s1"], followUp: ["f1", "f2"] }, 1);
assert(JSON.stringify(reconciledTrimmedFollow) === JSON.stringify({ steering: [], followUp: ["f2"] }), "stale snapshot trims follow-ups after steering: " + JSON.stringify(reconciledTrimmedFollow));
const reconciledUnknown = messagesMod.reconcileSessionQueues({ steering: ["s1"], followUp: ["f1"] }, undefined);
assert(JSON.stringify(reconciledUnknown) === JSON.stringify({ steering: ["s1"], followUp: ["f1"] }), "unknown pendingMessageCount keeps queues untouched");

// --- Store session-state integration: timer, queues, session switch, Stop ---
{
  const { build } = await import("../../node_modules/esbuild/lib/main.js");
  const { pathToFileURL } = await import("node:url");
  const { rmSync } = await import("node:fs");
  const storeBundle = `/tmp/pi-nook-store-${process.pid}.mjs`;
  try {
    await build({
      entryPoints: [new URL("../../src/state/store.ts", import.meta.url).pathname],
      bundle: true,
      format: "esm",
      platform: "node",
      outfile: storeBundle,
      logLevel: "silent",
    });
    const storage = new Map();
    globalThis.localStorage = {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    };
    globalThis.document = {
      title: "",
      hidden: false,
      hasFocus: () => true,
      addEventListener() {},
      removeEventListener() {},
      documentElement: { dataset: {}, style: {}, setAttribute() {}, classList: { add() {}, remove() {}, toggle() {} } },
      body: { dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} } },
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, classList: { add() {} } }),
    };
    const sessionA = { path: "/repo/sessions/a.jsonl", id: "session-a", cwd: "/repo", title: "Chat A", name: null, updatedAt: 1, messageCount: 1, preview: "a", size: 1 };
    const sessionB = { path: "/repo/sessions/b.jsonl", id: "session-b", cwd: "/repo", title: "Chat B", name: null, updatedAt: 1, messageCount: 1, preview: "b", size: 1 };
    const rpcStates = new Map();
    const commands = [];
    let activeMockPath = sessionA.path;
    let promptDisposition = "started";
    let startGate = null;
    const emptyState = (sessionPath, sessionId) => ({
      model: { provider: "mock", id: "mock-model" },
      thinkingLevel: "off",
      isStreaming: false,
      isCompacting: false,
      sessionFile: sessionPath || null,
      sessionId: sessionId || null,
      sessionName: null,
      autoCompactionEnabled: true,
      pendingMessageCount: 0,
    });
    const rpcStateFor = (sessionPath, sessionId) => ({
      ...emptyState(sessionPath, sessionId),
      ...(rpcStates.get(sessionPath || `new:${sessionId}`) || {}),
    });
    globalThis.window = {
      piDesktop: {
        rpc: {
          start: async (options) => {
            if (startGate) await startGate;
            activeMockPath = options.sessionPath || "new:/repo";
            return {};
          },
          command: async (command) => {
            commands.push(command);
            if (command.type === "get_state") {
              if (activeMockPath === "new:/repo") {
                return { ...emptyState(null, "session-new"), ...(rpcStates.get("new:/repo") || {}) };
              }
              const id = activeMockPath === sessionA.path ? sessionA.id : sessionB.id;
              return rpcStateFor(activeMockPath, id);
            }
            if (command.type === "get_messages") return { messages: [] };
            if (command.type === "get_available_models") return { models: [] };
            if (command.type === "get_available_thinking_levels") return { levels: ["off"] };
            if (command.type === "get_commands") return { commands: [] };
            if (command.type === "get_session_stats") return null;
            if (command.type === "prompt") return { disposition: promptDisposition };
            if (command.type === "abort") return {};
            return {};
          },
          rekey: async () => true,
          stop: async () => {},
        },
        sessions: {
          list: async () => [sessionA, sessionB],
          busy: async () => [],
          branchState: async () => ({ plan: null, todo: [], swarmActive: false }),
          history: async () => null,
          delete: async () => {},
        },
        swarm: {
          list: async () => [],
          cancel: async () => {},
          steer: async () => ({}),
          extend: async () => ({}),
          recall: async () => ({}),
          events: async () => [],
          getGroup: async () => null,
          agentTranscript: async () => ({}),
          agentDiff: async () => ({}),
          apply: async () => ({}),
          applyGroup: async () => ({}),
          discard: async () => ({}),
        },
        prefs: { get: async () => null, update: async () => ({}) },
        git: {
          info: async () => ({ isRepo: false }),
          quick: async () => ({ isRepo: false, available: false, changedCount: 0 }),
        },
        mcp: { state: async () => null },
        lsp: { state: async () => null },
        skills: { list: async () => null },
        settings: { compaction: { get: async () => ({ enabled: true, reserveTokens: 0, keepRecentTokens: 0, limit: 0, globals: {}, models: {} }) } },
        notify: async () => {},
        memory: { index: async () => null },
        router: { recordUsage: async () => null },
      },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      confirm: () => true,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    };
    const storeMod = await import(pathToFileURL(storeBundle).href);
    const app = storeMod.useApp;
    const realDateNow = Date.now;
    let clock = 1_700_000_000_000;
    Date.now = () => clock;
    const flush = async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    };
    app.setState({
      sessions: [sessionA, sessionB],
      sessionsLoaded: true,
      prefs: { lastWorkspace: "/repo", lastSessionPath: null },
      rpcStatus: "ready",
      activeSessionPath: sessionA.path,
      activeSessionId: sessionA.id,
      cwd: "/repo",
      messages: [],
      busy: false,
      runStartedAt: null,
      queuedPrompts: [],
      queues: { steering: [], followUp: [] },
      settings: { notifications: false, reducedMotion: false, fontScale: "medium" },
    });

    // 1) Timer baseline + queues survive switching away and back.
    app.getState().handleRpcRecord({ type: "agent_start" });
    const startedAt = clock;
    assert(app.getState().busy === true && app.getState().runStartedAt === startedAt, "agent_start records per-session runStartedAt");
    app.getState().handleRpcRecord({ type: "queue_update", steering: ["STEER_A"], followUp: ["QUEUE_A"] });
    assert(
      JSON.stringify(app.getState().queues) === JSON.stringify({ steering: ["STEER_A"], followUp: ["QUEUE_A"] }),
      "queue_update stores steer and queued messages for the active session",
    );
    rpcStates.set(sessionA.path, { isStreaming: true, pendingMessageCount: 2 });
    clock += 3000;
    await app.getState().openSession({ ...sessionB });
    assert(app.getState().activeSessionPath === sessionB.path, "switched to session B");
    assert(app.getState().busy === false && app.getState().runStartedAt === null, "session B starts idle with its own timer");
    assert(app.getState().queues.steering.length === 0 && app.getState().queues.followUp.length === 0, "session B does not inherit session A queues");
    clock += 5000;
    rpcStates.set(sessionA.path, { isStreaming: true, pendingMessageCount: 2 });
    await app.getState().openSession({ ...sessionA });
    assert(app.getState().activeSessionPath === sessionA.path, "switched back to session A");
    assert(app.getState().busy === true, "session A restores busy from live isStreaming");
    assert(app.getState().runStartedAt === startedAt, "session A timer keeps the original start timestamp after switch: " + app.getState().runStartedAt + " vs " + startedAt);
    assert(
      JSON.stringify(app.getState().queues) === JSON.stringify({ steering: ["STEER_A"], followUp: ["QUEUE_A"] }),
      "session A restores steer + queued messages on switch back",
    );
    assert(clock - app.getState().runStartedAt === 8000, "elapsed baseline continues from original start, not 0");

    // 2) Background consumption reconcile: pendingMessageCount trims stale snapshot.
    rpcStates.set(sessionA.path, { isStreaming: true, pendingMessageCount: 1 });
    await app.getState().openSession({ ...sessionB });
    await app.getState().openSession({ ...sessionA });
    assert(
      JSON.stringify(app.getState().queues) === JSON.stringify({ steering: [], followUp: ["QUEUE_A"] }),
      "queue snapshot reconciles against live pendingMessageCount: " + JSON.stringify(app.getState().queues),
    );

    // 3) Stale records from the previous RPC are ignored while a session switch starts.
    rpcStates.set(sessionA.path, { isStreaming: true, pendingMessageCount: 1 });
    let releaseStart = null;
    startGate = new Promise((resolve) => { releaseStart = resolve; });
    const switching = app.getState().openSession({ ...sessionB });
    app.getState().handleRpcRecord({ type: "agent_settled", aborted: true });
    app.getState().handleRpcRecord({ type: "queue_update", steering: [], followUp: [] });
    assert(app.getState().activeSessionPath === sessionB.path && app.getState().queues.steering.length === 0, "session switch starts with restored target state");
    releaseStart();
    startGate = null;
    await switching;
    assert(app.getState().activeSessionPath === sessionB.path && app.getState().runStartedAt === null, "stale pre-switch records do not mutate the target session");

    // 4) Stop cancels only the run, never clears steer/queued messages; both survive + resume.
    rpcStates.set(sessionA.path, { isStreaming: true, pendingMessageCount: 2 });
    await app.getState().openSession({ ...sessionA });
    app.getState().handleRpcRecord({ type: "agent_start" });
    app.getState().handleRpcRecord({ type: "queue_update", steering: ["STEER_KEEP"], followUp: ["QUEUE_KEEP"] });
    app.setState({ queuedPrompts: [{ text: "LOCAL_KEEP" }] });
    commands.length = 0;
    await app.getState().stopAgent();
    app.getState().handleRpcRecord({ type: "agent_settled", aborted: true });
    await flush();
    const sentTypes = commands.map((command) => command.type);
    assert(sentTypes.includes("abort"), "Stop sends abort");
    assert(!sentTypes.includes("clear_queue"), "Stop never sends clear_queue (would discard Pi queue): " + JSON.stringify(sentTypes));
    assert(app.getState().busy === false && app.getState().runStartedAt === null, "Stop cancels the current run and clears its timer");
    assert(
      JSON.stringify(app.getState().queues) === JSON.stringify({ steering: ["STEER_KEEP"], followUp: ["QUEUE_KEEP"] }),
      "Stop keeps steer + queued messages visible: " + JSON.stringify(app.getState().queues),
    );
    assert(
      app.getState().queuedPrompts.length === 1 && app.getState().queuedPrompts[0].text === "LOCAL_KEEP",
      "Stop keeps locally queued prompts visible",
    );
    // Switch away/back after Stop: queues still restored; idle session auto-flushes the local queued prompt.
    rpcStates.set(sessionA.path, { isStreaming: false, pendingMessageCount: 2 });
    await app.getState().openSession({ ...sessionB });
    commands.length = 0;
    await app.getState().openSession({ ...sessionA });
    await flush();
    assert(
      JSON.stringify(app.getState().queues) === JSON.stringify({ steering: ["STEER_KEEP"], followUp: ["QUEUE_KEEP"] }),
      "Stopped session keeps queues after switching away and back: " + JSON.stringify(app.getState().queues),
    );
    assert(
      commands.some((command) => command.type === "prompt" && command.message === "LOCAL_KEEP"),
      "Stopped session's local queued prompt resumes when the session is reopened: " + JSON.stringify(commands.map((c) => c.type)),
    );
    assert(app.getState().queuedPrompts.length === 0, "Resumed local queued prompt leaves the UI queue");
    assert(app.getState().busy === true && app.getState().runStartedAt === clock, "Resumed local prompt starts the run");
    // Pi drains preserved queued messages via queue_update as the new run progresses.
    app.getState().handleRpcRecord({ type: "queue_update", steering: [], followUp: ["QUEUE_KEEP"] });
    assert(
      JSON.stringify(app.getState().queues) === JSON.stringify({ steering: [], followUp: ["QUEUE_KEEP"] }),
      "preserved steer was consumed, follow-up remains queued",
    );
    app.getState().handleRpcRecord({ type: "queue_update", steering: [], followUp: [] });
    assert(app.getState().queues.followUp.length === 0, "preserved follow-up drains after processing");
    await app.getState().stopAgent();
    app.getState().handleRpcRecord({ type: "agent_settled", aborted: true });
    await flush();
    // Resume with the next prompt after Stop: starts a fresh run and reaches Pi.
    rpcStates.set(sessionA.path, { isStreaming: false, pendingMessageCount: 0 });
    promptDisposition = "started";
    commands.length = 0;
    const resumed = await app.getState().sendPrompt("NEXT_TURN");
    assert(resumed === true && app.getState().busy === true && app.getState().runStartedAt === clock, "resume send starts a new run after Stop");
    assert(commands.some((command) => command.type === "prompt" && command.message === "NEXT_TURN"), "resume prompt reaches Pi");

    // 5) Single queued message only (no steer) is preserved across Stop too.
    app.getState().handleRpcRecord({ type: "agent_start" });
    app.getState().handleRpcRecord({ type: "queue_update", steering: [], followUp: ["ONLY_QUEUE"] });
    commands.length = 0;
    await app.getState().stopAgent();
    app.getState().handleRpcRecord({ type: "agent_settled", aborted: true });
    await flush();
    assert(!commands.some((command) => command.type === "clear_queue"), "single-message Stop never clears queue");
    assert(
      JSON.stringify(app.getState().queues) === JSON.stringify({ steering: [], followUp: ["ONLY_QUEUE"] }),
      "single queued message remains visible after Stop: " + JSON.stringify(app.getState().queues),
    );

    // 6) Background completion does not clear another session's timer/queue.
    rpcStates.set(sessionB.path, { isStreaming: true, pendingMessageCount: 1 });
    await app.getState().openSession({ ...sessionB });
    app.getState().handleRpcRecord({ type: "agent_start" });
    app.getState().handleRpcRecord({ type: "queue_update", steering: ["B_STEER"], followUp: [] });
    const bStartedAt = app.getState().runStartedAt;
    rpcStates.set(sessionA.path, { isStreaming: false, pendingMessageCount: 0 });
    // Simulate the main process's working-sessions broadcast when A settles in background.
    app.setState({ workingSessions: [] });
    assert(app.getState().activeSessionPath === sessionB.path, "session B stays active while background A settles");
    assert(app.getState().busy === true && app.getState().runStartedAt === bStartedAt, "background session completion leaves active timer untouched");
    assert(JSON.stringify(app.getState().queues) === JSON.stringify({ steering: ["B_STEER"], followUp: [] }), "background completion leaves active queues untouched");
    // Switch back to A: live state says finished -> stale snapshot cleared.
    await app.getState().openSession({ ...sessionA });
    assert(app.getState().busy === false && app.getState().runStartedAt === null, "finished background session hydrates idle");
    assert(app.getState().queues.steering.length === 0 && app.getState().queues.followUp.length === 0, "finished background session clears stale queue snapshot");

    // 7) New-chat runtime key (`new:<cwd>`) restores while the chat is still unsaved.
    const newState = { sessionFile: null, sessionId: "session-new", isStreaming: true, pendingMessageCount: 1 };
    rpcStates.set("new:/repo", newState);
    await app.getState().openSession({ path: null, cwd: "/repo", title: "New chat", name: null, id: null });
    app.getState().handleRpcRecord({ type: "queue_update", steering: [], followUp: ["NEW_CHAT_QUEUE"] });
    const newStartedAt = app.getState().runStartedAt;
    rpcStates.set(sessionA.path, { isStreaming: false, pendingMessageCount: 0 });
    await app.getState().openSession({ ...sessionA });
    rpcStates.set("new:/repo", newState);
    await app.getState().openSession({ path: null, cwd: "/repo", title: "New chat", name: null, id: null });
    assert(app.getState().activeSessionPath === null && app.getState().activeSessionId === "session-new", "new chat restored by new:<cwd> key");
    assert(app.getState().runStartedAt === newStartedAt && app.getState().busy === true, "new chat timer restores by workspace key");
    assert(
      JSON.stringify(app.getState().queues) === JSON.stringify({ steering: [], followUp: ["NEW_CHAT_QUEUE"] }),
      "new chat queue restores by workspace key: " + JSON.stringify(app.getState().queues),
    );
    Date.now = realDateNow;
  } finally {
    try { rmSync(storeBundle, { force: true }); } catch {}
  }
}

console.log("COMPOSER_LIB_OK");

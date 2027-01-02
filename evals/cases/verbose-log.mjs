/**
 * verbose-log — redaction, summaries, 0600 JSONL output and extension logger wiring.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { mkdtempSync, mkdirSync, existsSync, readFileSync, statSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const temp = mkdtempSync(path.join(os.tmpdir(), "nook-vlog-"));
process.env.PI_NOOK_AGENT_DIR = path.join(temp, "agent");
process.env.PI_NOOK_VERBOSE_LOG = "1";
process.env.PI_NOOK_VERBOSE_LOG_STDERR = "0";
mkdirSync(process.env.PI_NOOK_AGENT_DIR, { recursive: true });

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const mainLog = await jiti.import(new URL("../../electron/verbose-log.ts", import.meta.url).pathname);
const extLog = await jiti.import(new URL("../../agent/extensions/ui/verbose-log.ts", import.meta.url).pathname);

try {
  assert(mainLog.isVerboseLogEnabled(process.env.PI_NOOK_AGENT_DIR), "main logger follows env");
  assert(extLog.isVerboseEnabled(), "extension logger follows env");
  const secret = "sk-abcdefghijklmnop";
  const redacted = mainLog.redactValue({
    apiKey: secret,
    authorization: `Bearer ${secret}`,
    vaultSecret: "ghp_vaultSecretValue1234567890",
    vaultSecretJson: JSON.stringify({ vaultSecret: "ghp_vaultSecretValue1234567890" }),
    nested: { token: "tok-123456789", note: `key is ${secret}` },
    headers: { Authorization: "Bearer zzzzzzzz", "content-type": "application/json" },
  });
  assert(redacted.apiKey === "[redacted]", "key-based apiKey redaction");
  assert(redacted.authorization === "[redacted]", "key-based authorization redaction");
  assert(redacted.vaultSecret === "[redacted]", "key-based vaultSecret redaction");
  assert(!redacted.vaultSecretJson.includes("ghp_vaultSecretValue1234567890"), "JSON-quoted vaultSecret string redaction");
  assert(redacted.nested.note.includes("sk-***") && !redacted.nested.note.includes(secret), "inline sk- redaction");
  assert(redacted.headers.Authorization === "[redacted]", "authorization header redaction");
  assert(JSON.stringify(redacted).indexOf(secret) < 0, "secret absent from redacted payload");
  assert(!JSON.stringify(redacted).includes("ghp_vaultSecretValue1234567890"), "vault secret absent from redacted payload");
  const summary = mainLog.summarizeText("hello world");
  assert(summary.chars === 11 && summary.sha1.length === 12 && summary.preview === "hello world", "summarizeText shape");
  const clipped = mainLog.clipText("x".repeat(2000), 100);
  assert(clipped.includes("chars, sha1:"), "clipText appends size/hash");

  mainLog.appendVerboseLog(process.env.PI_NOOK_AGENT_DIR, "unit_event", { apiKey: secret, vaultSecret: "ghp_vaultSecretValue1234567890", value: 1 }, "main-test");
  extLog.vlog("unit_ext_event", { authorization: `Bearer ${secret}`, input: JSON.stringify({ vaultSecret: "ghp_vaultSecretValue1234567890" }), ok: true });
  const file = mainLog.verboseLogFile(process.env.PI_NOOK_AGENT_DIR);
  const raw = readFileSync(file, "utf8");
  const mode = statSync(file).mode & 0o777;
  const lines = raw.trim().split("\n").map((line) => JSON.parse(line));
  assert(mode === 0o600, `log file mode is 0600 (${mode.toString(8)})`);
  assert(lines.length === 2, `two log lines written (${lines.length})`);
  assert(lines.some((line) => line.event === "unit_event" && line.source === "main-test"), "main event written");
  assert(lines.some((line) => line.event === "unit_ext_event" && line.source === "pi-extension"), "extension event written");
  assert(!raw.includes(secret), "no secret leaks to verbose JSONL");
  assert(!raw.includes("ghp_vaultSecretValue1234567890"), "no vault secret leaks to verbose JSONL");
  // SEC-V-1 table-driven sentinel matrix across every redactor.
  const shared = await jiti.import(new URL("../../agent/extensions/ui/secret-redaction.ts", import.meta.url).pathname);
  const agentPerm = await jiti.import(new URL("../../agent/extensions/permissions.ts", import.meta.url).pathname);
  const bridge = await jiti.import(new URL("../../electron/permissions-bridge.ts", import.meta.url).pathname);
  const permModel = await jiti.import(new URL("../../src/components/permissions/model.ts", import.meta.url).pathname);
  const messages = await jiti.import(new URL("../../src/lib/messages.ts", import.meta.url).pathname);
  const recall = await jiti.import(new URL("../../electron/recall-indexer.ts", import.meta.url).pathname);
  const SENTINELS = {
    passphrase: "SENTINEL_PASS_PHRASE_918273",
    privateKey: "SENTINEL_PRIVATE_KEY_918273",
    credential: "SENTINEL_CREDENTIAL_918273",
    ghp: "ghp_SENTINEL_GITHUB_TOKEN_918273",
    githubPat: "github_pat_SENTINEL_FINE_GRAINED_918273",
    akia: "AKIAIOSFODNN7EXAMPLE",
    xox: "xoxb-SENTINEL-SLACK-TOKEN-918273",
    jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJTRU5USU5FTCJ9.SENTINEL_SIGNATURE_1234",
    bearer: "SENTINEL_BEARER_TOKEN_918273",
    pem: "SENTINEL_PEM_MATERIAL_918273",
    urlPass: "SENTINEL_URL_PASS_918273",
    apiKey: "SENTINEL_JSON_API_KEY_918273",
    vaultSecret: "SENTINEL_VAULT_SECRET_918273",
  };
  const S = SENTINELS;
  const PAYLOADS = [
    `passphrase: ${S.passphrase}`,
    JSON.stringify({ passphrase: S.passphrase }),
    JSON.stringify({ privateKey: S.privateKey }),
    JSON.stringify({ privateKeyJson: JSON.stringify({ privateKey: S.privateKey }) }),
    `private_key=${S.privateKey}`,
    `privateKey: ${S.privateKey}`,
    `credential=${S.credential}`,
    JSON.stringify({ credential: S.credential }),
    `credential: ${S.credential}`,
    `token ${S.ghp}`,
    `token=${S.githubPat}`,
    `key ${S.akia}`,
    `slack ${S.xox}`,
    `Authorization: Bearer ${S.bearer}`,
    `jwt ${S.jwt}`,
    `-----BEGIN OPENSSH PRIVATE KEY-----\n${S.pem}\n-----END OPENSSH PRIVATE KEY-----`,
    `https://user:${S.urlPass}@example.com`,
    JSON.stringify({ apiKey: S.apiKey }),
    JSON.stringify({ vaultSecret: S.vaultSecret }),
    `"vaultSecret": "${S.vaultSecret}"`,
  ];
  const assertNoSentinels = (value, label) => {
    const text = String(value ?? "");
    for (const [name, sentinel] of Object.entries(SENTINELS)) {
      assert(!text.includes(sentinel), `${label} leaks ${name}: ${text.slice(0, 160)}`);
    }
  };
  for (const payload of PAYLOADS) {
    for (const mask of ["[redacted]", "***", "••••"]) {
      assertNoSentinels(shared.redactSecretText(payload, mask), `shared.redactSecretText(${mask})`);
    }
    assertNoSentinels(JSON.stringify(mainLog.redactValue({ note: payload })), "main redactValue string");
    assertNoSentinels(JSON.stringify(extLog.redactValue({ note: payload })), "extension redactValue string");
    assertNoSentinels(mainLog.summarizeText(payload).preview, "main summarizeText preview");
    assertNoSentinels(extLog.summarizeText(payload).preview, "extension summarizeText preview");
    assertNoSentinels(mainLog.clipText(payload, 1200), "main clipText");
    assertNoSentinels(extLog.clipText(payload, 1200), "extension clipText");
    assertNoSentinels(agentPerm.redactText(payload), "permissions extension redactText");
    assertNoSentinels(JSON.stringify(agentPerm.summarizeInput("bash", { command: payload })), "permissions extension summarizeInput bash");
    assertNoSentinels(JSON.stringify(agentPerm.summarizeInput("mystery", { payload })), "permissions extension summarizeInput default");
    assertNoSentinels(bridge.redactSummary(payload), "permissions bridge redactSummary");
    assertNoSentinels(JSON.stringify(bridge.summarizeInput("bash", { command: payload })), "permissions bridge summarizeInput bash");
    assertNoSentinels(JSON.stringify(bridge.summarizeInput("mystery", { payload })), "permissions bridge summarizeInput default");
    assertNoSentinels(permModel.redactPreviewText(payload), "model redactPreviewText");
    assertNoSentinels(messages.toolSummary("bash", { command: payload }), "toolSummary bash");
    assertNoSentinels(messages.toolSummary("mystery", { note: payload }), "toolSummary default");
    assertNoSentinels(recall.redactSensitiveText(payload), "recall redactSensitiveText");
  }
  const KEYED = {
    passphrase: S.passphrase,
    privateKey: S.privateKey,
    private_key: S.privateKey,
    credential: S.credential,
    apiKey: S.apiKey,
    vaultSecret: S.vaultSecret,
    token: S.apiKey,
  };
  assertNoSentinels(JSON.stringify(mainLog.redactValue(KEYED)), "main redactValue keyed");
  assertNoSentinels(JSON.stringify(extLog.redactValue(KEYED)), "extension redactValue keyed");
  assertNoSentinels(JSON.stringify(agentPerm.sanitizeInputValue(KEYED)), "permissions extension sanitizeInputValue keyed");
  assertNoSentinels(JSON.stringify(bridge.sanitizeInputValue(KEYED)), "permissions bridge sanitizeInputValue keyed");
  assertNoSentinels(JSON.stringify(agentPerm.sanitizeInputValue({ nested: { passphrase: S.passphrase } })), "permissions extension sanitize nested");
  assertNoSentinels(JSON.stringify(bridge.sanitizeInputValue({ nested: { credential: S.credential } })), "permissions bridge sanitize nested");
  const redactedModel = mainLog.redactValue(KEYED);
  for (const key of Object.keys(KEYED)) assert(redactedModel[key] === "[redacted]", "keyed redaction for " + key);
  assert(String(mainLog.redactValue({ note: "key is sk-abcdefghijklmnop" }).note).includes("sk-***"), "verbose sk-*** style preserved");
  assert(bridge.redactSummary("password: hunter2").includes("[redacted]"), "bridge redaction style preserved");
  assert(permModel.redactPreviewText("password: hunter2").includes("••••"), "model redaction style preserved");
  assert(recall.redactSensitiveText("token=abcdef123456").includes("••••"), "recall redaction style preserved");
  assert(messages.toolSummary("mystery", { note: "hello world" }) === "hello world", "benign tool summary unchanged");
  assert(messages.toolSummary("mystery", { maxTokens: "4096" }) === "4096", "benign non-secret metadata preserved");

  // --- debug-log short-circuit when verbose is disabled ---
  const debugMod = await jiti.import(new URL("../../agent/extensions/debug-log.ts", import.meta.url).pathname, { default: true });
  const debugExtension = debugMod.default ?? debugMod;
  const originalAgentDir = process.env.PI_NOOK_AGENT_DIR;
  process.env.PI_NOOK_VERBOSE_LOG = "0";
  const debugDir = path.join(temp, "debug-agent");
  process.env.PI_NOOK_AGENT_DIR = debugDir;
  const debugHooks = {};
  const debugPi = {
    on(event, handler) { (debugHooks[event] ||= []).push(handler); },
    registerCommand() {},
    registerTool() {},
    registerShortcut() {},
    getActiveTools() { return ["read"]; },
    getAllTools() { return [{ name: "read", description: "Read files." }]; },
  };
  debugExtension(debugPi);
  let debugBranchCalls = 0;
  let debugEventReads = 0;
  const debugCtx = {
    cwd: temp,
    get model() { debugEventReads += 1; return null; },
    sessionManager: { getBranch() { debugBranchCalls += 1; return []; } },
  };
  const debugEvent = {};
  Object.defineProperty(debugEvent, "systemPrompt", { get() { debugEventReads += 1; return "x".repeat(4000); } });
  Object.defineProperty(debugEvent, "systemPromptOptions", { get() { debugEventReads += 1; return { sections: { a: "b" }, contextFiles: [] }; } });
  Object.defineProperty(debugEvent, "prompt", { get() { debugEventReads += 1; return "hello secret sk-abcdefghijklmnop"; } });
  await debugHooks.before_agent_start[0](debugEvent, debugCtx);
  await debugHooks.before_agent_start[0](debugEvent, debugCtx);
  assert(debugBranchCalls === 0, "verbose-disabled debug-log does not walk session branch");
  assert(debugEventReads === 0, "verbose-disabled debug-log does not read event diagnostics");
  assert(!existsSync(path.join(debugDir, "logs")), "verbose-disabled debug-log writes no log files");
  delete process.env.PI_NOOK_VERBOSE_LOG;
  await debugHooks.before_agent_start[0](debugEvent, debugCtx);
  assert(debugBranchCalls === 0 && debugEventReads === 0, "settings-disabled debug-log skips diagnostics too");
  assert(!existsSync(path.join(debugDir, "logs")), "settings-disabled debug-log writes no log files");

  // Verbose-enabled debug-log still records the same event diagnostics.
  process.env.PI_NOOK_VERBOSE_LOG = "1";
  process.env.PI_NOOK_AGENT_DIR = debugDir;
  const enabledEvent = { systemPromptOptions: { sections: { rules: "rule text" }, contextFiles: [] }, prompt: "hello" };
  debugBranchCalls = 0;
  const enabledCtx = { cwd: temp, model: null, sessionManager: { getBranch() { debugBranchCalls += 1; return [{ type: "message", id: "m1" }]; } } };
  await debugHooks.before_agent_start[0](enabledEvent, enabledCtx);
  assert(debugBranchCalls === 1, "verbose-enabled debug-log still walks session branch for diagnostics");
  const debugLogFile = extLog.verboseLogFile(new Date(), debugDir);
  assert(existsSync(debugLogFile), "verbose-enabled debug-log writes the event log");
  const debugLines = readFileSync(debugLogFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const debugEventLine = debugLines.find((line) => line.event === "before_agent_start");
  assert(debugEventLine && debugEventLine.data?.session?.branchEntries === 1 && debugEventLine.data?.sections?.rules?.preview === "rule text", "verbose-enabled debug-log keeps full diagnostics payload");

  // isVerboseEnabled settings cache is stat-validated per settings file (live toggles, create/delete/corrupt).
  delete process.env.PI_NOOK_VERBOSE_LOG;
  const settingsDirA = path.join(temp, "settings-a");
  const settingsDirB = path.join(temp, "settings-b");
  mkdirSync(settingsDirA, { recursive: true });
  mkdirSync(settingsDirB, { recursive: true });
  writeFileSync(path.join(settingsDirB, "settings.json"), JSON.stringify({ verboseLog: true }), "utf8");
  process.env.PI_NOOK_AGENT_DIR = settingsDirA;
  assert(extLog.isVerboseEnabled() === false, "settings-based verbose off for empty agent dir");
  process.env.PI_NOOK_AGENT_DIR = settingsDirB;
  assert(extLog.isVerboseEnabled() === true, "settings-based verbose re-read when agent dir changes");

  // P2: long-lived extension process notices create / same-size rewrite / delete / corrupt edits.
  const liveDir = path.join(temp, "verbose-live");
  mkdirSync(liveDir, { recursive: true });
  process.env.PI_NOOK_AGENT_DIR = liveDir;
  const liveSettings = path.join(liveDir, "settings.json");
  assert(extLog.isVerboseEnabled() === false, "missing settings disables verbose");
  writeFileSync(liveSettings, JSON.stringify({ verboseLog: true }), "utf8");
  assert(extLog.isVerboseEnabled() === true, "newly created settings enables verbose live");
  writeFileSync(liveSettings, '{"verboseLog":false}', "utf8");
  utimesSync(liveSettings, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
  assert(extLog.isVerboseEnabled() === false, "settings rewrite disables verbose live");
  // Same-size rewrite with only timestamp change must invalidate the cache.
  writeFileSync(liveSettings, '{"verboseLog":true }', "utf8");
  utimesSync(liveSettings, new Date(Date.now() + 4000), new Date(Date.now() + 4000));
  assert(extLog.isVerboseEnabled() === true, "same-size settings rewrite re-enables verbose live");
  writeFileSync(liveSettings, "{corrupt-json", "utf8");
  utimesSync(liveSettings, new Date(Date.now() + 6000), new Date(Date.now() + 6000));
  assert(extLog.isVerboseEnabled() === false, "corrupt settings fail closed");
  writeFileSync(liveSettings, JSON.stringify({ verbose: { enabled: true } }), "utf8");
  utimesSync(liveSettings, new Date(Date.now() + 8000), new Date(Date.now() + 8000));
  assert(extLog.isVerboseEnabled() === true, "repaired nested verbose.enabled enables live");
  rmSync(liveSettings);
  assert(extLog.isVerboseEnabled() === false, "deleted settings disables verbose live");
  writeFileSync(liveSettings, JSON.stringify({ verboseLog: true }), "utf8");
  assert(extLog.isVerboseEnabled() === true, "recreated settings enables verbose live");

  // P2: main must not bake PI_NOOK_VERBOSE_LOG=1 into spawned RPC env; only an
  // explicit process.env value is forwarded, while the extension reads settings live.
  const mainSource = readFileSync(new URL("../../electron/main.ts", import.meta.url), "utf8");
  assert(!/PI_NOOK_VERBOSE_LOG:\s*"1"/.test(mainSource), "main does not bake PI_NOOK_VERBOSE_LOG=1 into child env");
  assert(!/isVerboseLogEnabled\(agentDir\)[\s\S]{0,40}PI_NOOK_VERBOSE_LOG/.test(mainSource), "main does not derive child verbose env from runtime settings");
  assert(/process\.env\.PI_NOOK_VERBOSE_LOG/.test(mainSource) && /PI_NOOK_VERBOSE_LOG:\s*String\(explicitVerbose\)/.test(mainSource), "main forwards explicit PI_NOOK_VERBOSE_LOG only");

  process.env.PI_NOOK_VERBOSE_LOG = "1";
  process.env.PI_NOOK_AGENT_DIR = originalAgentDir;
  console.log("VERBOSE_LOG_OK");
} finally {
  rmSync(temp, { recursive: true, force: true });
}

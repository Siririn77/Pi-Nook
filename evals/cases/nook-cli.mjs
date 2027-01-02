/**
 * nook-cli — Pi Nook `nook` CLI contract for v0.5.0 step 25:
 * help/version, connection resolution (env override, PI_NOOK_CONFIG_DIR,
 * XDG_CONFIG_HOME, ~/.config fallback, corrupt/missing friendly error),
 * status/sessions/inbox/focus/routines/router preview/usage commands, --json,
 * exit codes 0/1/2, 10s request timeout behavior, `nook mcp` delegation and
 * token never printed in help/output/errors.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

let checks = 0;
const ok = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
  checks += 1;
};
const stable = (value) => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stable(value[key]);
    return out;
  }
  return value;
};
const eq = (actual, expected, msg) => {
  const a = JSON.stringify(stable(actual));
  const b = JSON.stringify(stable(expected));
  if (a !== b) throw new Error(`ASSERT: ${msg}\n  actual:   ${a}\n  expected: ${b}`);
  checks += 1;
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const BIN = path.join(ROOT, "bin", "nook.mjs");
const PKG_VERSION = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-cli-"));
const bundleFile = path.join(tmp, "local-api.mjs");
const configRoot = path.join(tmp, "config", "pi-nook");
const homeDir = path.join(tmp, "home");
mkdirSync(homeDir, { recursive: true });

function makeMockServices() {
  const calls = [];
  const sampleItems = [
    {
      id: "ibx_test1",
      kind: "task",
      text: "Buy milk",
      title: "Groceries",
      source: "manual",
      tags: ["home"],
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
      done: false,
      archived: false,
    },
    {
      id: "ibx_test2",
      kind: "note",
      text: "Second item",
      source: "manual",
      tags: [],
      createdAt: "2027-01-01T00:00:01.000Z",
      updatedAt: "2027-01-01T00:00:01.000Z",
      done: true,
      archived: false,
    },
  ];
  const counts = { total: 2, active: 2, open: 1, archived: 0, done: 1, byKind: { note: 1, task: 1, link: 0, idea: 0, snippet: 0 } };
  const focusStats = {
    now: 1_800_000_000_000,
    todaySessions: 1,
    todayMinutes: 25,
    weekSessions: 3,
    weekMinutes: 75,
    totalSessions: 3,
    totalMinutes: 75,
    streakDays: 2,
    abandoned: 0,
    abandonedToday: 0,
  };
  const active = {
    id: "foc_1",
    label: "Deep work",
    plannedMinutes: 25,
    phase: "focus",
    remainingMs: 600000,
    elapsedMs: 900000,
    totalMs: 1500000,
    paused: false,
    expired: false,
  };
  const routines = [
    {
      id: "rtn_1",
      name: "Morning prompt",
      enabled: true,
      trigger: { type: "daily", time: "09:00" },
      action: { type: "prompt_session", prompt: "SECRET ROUTINE PROMPT" },
      workspace: "/tmp/ws",
    },
    {
      id: "rtn_2",
      name: "Inbox note",
      enabled: false,
      trigger: { type: "interval", intervalMinutes: 30 },
      action: { type: "inbox_note", kind: "task", text: "SECRET ROUTINE TEXT" },
    },
    {
      id: "rtn_3",
      name: "Notify me",
      enabled: false,
      trigger: { type: "weekly", days: ["mon", "fri"], time: "18:30" },
      action: { type: "notify", title: "SECRET TITLE", body: "SECRET BODY" },
    },
  ];
  return {
    calls,
    services: {
      inbox: {
        list(filter) {
          calls.push({ method: "inbox.list", filter });
          return { items: sampleItems.map((item) => ({ ...item })), counts };
        },
        add(input) {
          calls.push({ method: "inbox.add", input });
          return {
            id: "ibx_new1",
            kind: input.kind || "note",
            text: input.text,
            ...(input.title !== undefined ? { title: input.title } : {}),
            source: input.source,
            tags: input.tags || [],
            done: false,
            archived: false,
          };
        },
        setDone(id, done) {
          calls.push({ method: "inbox.setDone", id, done });
          return { id, done, text: "Buy milk", kind: "task", source: "manual", tags: [], archived: false, createdAt: "", updatedAt: "" };
        },
        setArchived(id, archived) {
          calls.push({ method: "inbox.setArchived", id, archived });
          return { id, archived, text: "Buy milk", kind: "task", source: "manual", tags: [], done: false, createdAt: "", updatedAt: "" };
        },
        remove(id) {
          calls.push({ method: "inbox.remove", id });
          return { removed: id === "ibx_test1", id };
        },
      },
      focus: {
        snapshot() {
          calls.push({ method: "focus.snapshot" });
          return { now: focusStats.now, active, history: [], stats: focusStats };
        },
        start(input) {
          calls.push({ method: "focus.start", input });
          return { now: focusStats.now, active: { ...active, id: "foc_2", plannedMinutes: input.plannedMinutes || 25, label: input.label }, history: [], stats: focusStats };
        },
        pause() {
          calls.push({ method: "focus.pause" });
          return { now: focusStats.now, active: { ...active, paused: true }, history: [], stats: focusStats };
        },
        resume() {
          calls.push({ method: "focus.resume" });
          return { now: focusStats.now, active: { ...active, paused: false }, history: [], stats: focusStats };
        },
        finish(input) {
          calls.push({ method: "focus.finish", input });
          return { now: focusStats.now, active: null, history: [], stats: focusStats, finalized: { id: "foc_2", completed: input.completed !== false, actualMinutes: 10 } };
        },
        stop() {
          calls.push({ method: "focus.stop" });
          return { now: focusStats.now, active: null, history: [], stats: focusStats, finalized: { id: "foc_2", completed: false, actualMinutes: 5 } };
        },
      },
      routines: {
        list() {
          calls.push({ method: "routines.list" });
          return { routines, maxRoutines: 50, schedulerRunning: true, tickIntervalMs: 30000 };
        },
        async run(id) {
          calls.push({ method: "routines.run", id });
          if (id === "missing") throw Object.assign(new Error("Routine not found"), { code: "ENOENT" });
          if (id === "rtn_slow") await new Promise((resolve) => setTimeout(resolve, 300));
          const failed = id === "rtn_err";
          return {
            ok: !failed,
            routineId: id,
            routineName: "Morning prompt",
            status: failed ? "error" : "ok",
            startedAt: "2027-01-01T00:00:00.000Z",
            finishedAt: "2027-01-01T00:00:01.000Z",
            durationMs: 1000,
            ...(failed ? { errorCode: "ERUNNER", error: "Runner failed [redacted]" } : {}),
            entry: { id: "rhe_1", routineId: id, routineName: "Morning prompt", startedAt: "2027-01-01T00:00:00.000Z", finishedAt: "2027-01-01T00:00:01.000Z", status: failed ? "error" : "ok", meta: { actionType: "prompt_session", chars: 20 } },
            routine: routines[0],
          };
        },
      },
      router: {
        preview(input) {
          calls.push({ method: "router.preview", input });
          return {
            decision: "allow",
            target: { provider: "mock", modelId: "m1" },
            routedTarget: { provider: "mock", modelId: "m1", thinking: "high" },
            reasonCode: "rule_match",
            reason: `Matched rule for: ${input.prompt}`,
            matchedRuleId: "r1",
            task: "coding",
            fallbackUsed: false,
            candidates: [],
            guard: { status: "ok" },
            estimatedCostUsd: 0.0012,
            promptChars: input.prompt.length,
            evaluatedAt: 123,
          };
        },
        usage(input) {
          calls.push({ method: "router.usage", input });
          return {
            generatedAt: focusStats.now,
            today: { requests: 2, inputTokens: 60, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 100, costUsd: 0.5 },
            month: { requests: 10, inputTokens: 600, outputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 1000, costUsd: 2.25 },
            session: { requests: 1, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 20, costUsd: 0.1 },
            byProvider: {},
            byModel: {},
            guard: { status: "ok" },
          };
        },
      },
      sessions: {
        list() {
          calls.push({ method: "sessions.list" });
          return [
            { id: "ses_1", title: "Fix bug", workspace: "/home/user/proj", busy: true, updatedAt: "2027-01-01T00:00:00.000Z", preview: "SECRET MESSAGE BODY", path: "/secret/ses_1.jsonl" },
            { id: "ses_2", title: "", workspace: "/tmp", busy: false, updatedAt: "2027-01-01T00:00:01.000Z" },
          ];
        },
      },
    },
  };
}

const mock = makeMockServices();
const baseEnv = { ...process.env };
for (const key of [
  "PI_NOOK_API_URL",
  "PI_NOOK_API_TOKEN",
  "PI_NOOK_CONFIG_DIR",
  "PI_NOOK_AGENT_DIR",
  "XDG_CONFIG_HOME",
  "ELECTRON_RUN_AS_NODE",
  "PI_NOOK_ONBOARDING",
  "PI_NOOK_WHATS_NEW",
]) {
  delete baseEnv[key];
}
baseEnv.HOME = homeDir;
baseEnv.PI_NOOK_CONFIG_DIR = configRoot;

const allOutputs = [];

function runCli(args, envOverride = {}, options = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...baseEnv, ...envOverride };
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete env[key];
    }
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: ROOT,
      env,
      stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, options.timeoutMs || 15000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      allOutputs.push(stdout, stderr);
      resolve({ code, stdout, stderr, timedOut });
    });
    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin);
      child.stdin.end();
    }
  });
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`ASSERT: ${label} is not valid JSON: ${text.slice(0, 200)}`);
  }
}

let server = null;

try {
  await build({ entryPoints: ["electron/local-api.ts"], bundle: true, format: "esm", outfile: bundleFile, platform: "node" });
  const { LocalApiServer } = await import(pathToFileURL(bundleFile).href);
  server = new LocalApiServer({
    services: mock.services,
    version: "0.4.0-test",
    configRoot,
    now: () => 1_800_000_000_000,
    rateLimit: { max: 1000 },
  });
  const info = await server.start();
  const infoFile = path.join(configRoot, "local-api.json");

  // 1. Help and version (no token, no app needed).
  const help = await runCli(["--help"]);
  ok(help.code === 0 && help.stderr === "", "--help exits 0 with empty stderr");
  ok(help.stdout.includes("Usage:") && help.stdout.includes("nook [--json] <command>"), "help prints usage");
  for (const needle of ["status", "sessions", "inbox", "focus", "routines", "router preview", "usage", "mcp", "PI_NOOK_API_URL", "local-api.json", "127.0.0.1", "--json", "--timeout-ms", "--idempotency-key"]) {
    ok(help.stdout.includes(needle), `help mentions ${needle}`);
  }
  ok(!help.stdout.includes(info.token), "help never prints the token");
  const noArgs = await runCli([]);
  ok(noArgs.code === 0 && noArgs.stdout.includes("Usage:"), "no arguments prints help and exits 0");
  const version = await runCli(["--version"]);
  ok(version.code === 0 && version.stdout.trim() === PKG_VERSION, "--version prints package version");
  ok(!version.stdout.includes(info.token), "--version never prints the token");

  // 2. Connection resolution: PI_NOOK_CONFIG_DIR (base), env override, XDG, HOME fallback.
  const statusJson = await runCli(["status", "--json"]);
  ok(statusJson.code === 0 && statusJson.stderr === "", "status --json succeeds via connection file");
  const statusData = parseJson(statusJson.stdout, "status --json");
  ok(statusData.ok === true && statusData.version === "0.4.0-test", "status JSON carries server version");
  eq(statusData.sessions, { count: 2, busy: 1 }, "status JSON sessions summary");
  eq(statusData.inbox, { total: 2, active: 2, open: 1, archived: 0, done: 1 }, "status JSON inbox counts");
  ok(statusData.routines.count === 3 && statusData.routines.enabled === 1, "status JSON routines summary");
  ok(statusData.router.guardStatus === "ok" && statusData.router.todayCostUsd === 0.5, "status JSON router summary");
  const statusHuman = await runCli(["status"]);
  ok(statusHuman.code === 0 && statusHuman.stdout.includes("Pi Nook 0.4.0-test") && statusHuman.stdout.includes("Sessions: 2 (1 busy)"), "status human output is readable");
  ok(statusHuman.stdout.includes("Inbox: 1 open") && statusHuman.stdout.includes("Routines: 3") && statusHuman.stdout.includes("Router:"), "status human output includes all sections");

  const envOverride = await runCli(["status", "--json"], {
    PI_NOOK_CONFIG_DIR: path.join(tmp, "empty-config"),
    PI_NOOK_API_URL: `http://127.0.0.1:${info.port}`,
    PI_NOOK_API_TOKEN: info.token,
  });
  ok(envOverride.code === 0 && parseJson(envOverride.stdout, "env json").ok === true, "env URL+token override works without connection file");
  const localhostOverride = await runCli(["status", "--json"], {
    PI_NOOK_CONFIG_DIR: path.join(tmp, "empty-config"),
    PI_NOOK_API_URL: `http://localhost:${info.port}`,
    PI_NOOK_API_TOKEN: info.token,
  });
  ok(localhostOverride.code === 0 && parseJson(localhostOverride.stdout, "localhost json").ok === true, "localhost env override works");

  const xdg = path.join(tmp, "xdg");
  mkdirSync(path.join(xdg, "pi-nook"), { recursive: true });
  copyFileSync(infoFile, path.join(xdg, "pi-nook", "local-api.json"));
  const xdgStatus = await runCli(["status", "--json"], { PI_NOOK_CONFIG_DIR: undefined, XDG_CONFIG_HOME: xdg });
  ok(xdgStatus.code === 0 && parseJson(xdgStatus.stdout, "xdg json").ok === true, "XDG_CONFIG_HOME/pi-nook connection file resolved");
  const agentDirXdg = await runCli(["status", "--json"], {
    PI_NOOK_CONFIG_DIR: undefined,
    XDG_CONFIG_HOME: xdg,
    PI_NOOK_AGENT_DIR: path.join(tmp, "custom-agent"),
  });
  ok(agentDirXdg.code === 0 && parseJson(agentDirXdg.stdout, "agent dir ignored xdg json").ok === true, "PI_NOOK_AGENT_DIR does not change CLI config root (XDG)");
  const agentDirExplicit = await runCli(["status", "--json"], { PI_NOOK_AGENT_DIR: path.join(tmp, "custom-agent") });
  ok(agentDirExplicit.code === 0 && parseJson(agentDirExplicit.stdout, "agent dir ignored explicit json").ok === true, "PI_NOOK_CONFIG_DIR takes precedence over PI_NOOK_AGENT_DIR in CLI");

  const home2 = path.join(tmp, "home2");
  mkdirSync(path.join(home2, ".config", "pi-nook"), { recursive: true });
  copyFileSync(infoFile, path.join(home2, ".config", "pi-nook", "local-api.json"));
  const homeStatus = await runCli(["status", "--json"], {
    PI_NOOK_CONFIG_DIR: undefined,
    XDG_CONFIG_HOME: undefined,
    HOME: home2,
  });
  ok(homeStatus.code === 0 && parseJson(homeStatus.stdout, "home json").ok === true, "~/.config/pi-nook fallback resolved");

  // 3. Missing/corrupt app and bad env -> friendly error, exit 1, token never printed.
  const emptyDir = path.join(tmp, "missing-config");
  mkdirSync(emptyDir, { recursive: true });
  const missing = await runCli(["status"], { PI_NOOK_CONFIG_DIR: emptyDir });
  ok(missing.code === 1 && missing.stdout === "", "missing app exits 1 with empty stdout");
  ok(missing.stderr.includes("Pi Nook is not running / local API unavailable"), "missing app prints friendly error");
  const missingJson = await runCli(["status", "--json"], { PI_NOOK_CONFIG_DIR: emptyDir });
  ok(missingJson.code === 1 && missingJson.stdout === "", "missing app with --json exits 1 and keeps stdout empty");
  const missingJsonErr = parseJson(missingJson.stderr, "missing app json error");
  ok(missingJsonErr.ok === false && missingJsonErr.error.code === "UNAVAILABLE" && missingJsonErr.error.message.includes("Pi Nook is not running"), "missing app structured error on stderr");
  ok(!missingJsonErr.error.message.includes(info.token), "friendly error never includes token");

  const corruptDir = path.join(tmp, "corrupt-config");
  mkdirSync(corruptDir, { recursive: true });
  writeFileSync(path.join(corruptDir, "local-api.json"), "{not json", "utf8");
  const corrupt = await runCli(["status"], { PI_NOOK_CONFIG_DIR: corruptDir });
  ok(corrupt.code === 1 && corrupt.stderr.includes("Pi Nook is not running / local API unavailable"), "corrupt connection file gives friendly error");

  const onlyUrl = await runCli(["status"], {
    PI_NOOK_CONFIG_DIR: emptyDir,
    PI_NOOK_API_URL: `http://127.0.0.1:${info.port}`,
    PI_NOOK_API_TOKEN: undefined,
  });
  ok(onlyUrl.code === 1 && onlyUrl.stderr.includes("Pi Nook is not running / local API unavailable"), "URL env without token is unavailable");
  const nonLoopback = await runCli(["status"], {
    PI_NOOK_CONFIG_DIR: emptyDir,
    PI_NOOK_API_URL: "http://192.168.1.50:12345",
    PI_NOOK_API_TOKEN: info.token,
  });
  ok(nonLoopback.code === 1 && nonLoopback.stderr.includes("Pi Nook is not running / local API unavailable"), "non-loopback env URL rejected");
  const wrongTokenValue = "WRONGTOKENVALUE1234567890";
  const wrongToken = await runCli(["status"], {
    PI_NOOK_CONFIG_DIR: emptyDir,
    PI_NOOK_API_URL: `http://127.0.0.1:${info.port}`,
    PI_NOOK_API_TOKEN: wrongTokenValue,
  });
  ok(wrongToken.code === 1 && wrongToken.stderr.includes("Unauthorized"), "stale/wrong token reports Unauthorized");
  ok(!wrongToken.stderr.includes(wrongTokenValue) && !wrongToken.stderr.includes(info.token), "auth error never echoes tokens");

  // 4. Sessions command (safe fields only, no preview/path).
  const sessionsJson = await runCli(["sessions", "--json"]);
  ok(sessionsJson.code === 0, "sessions --json succeeds");
  const sessionsData = parseJson(sessionsJson.stdout, "sessions json");
  ok(sessionsData.sessions.length === 2 && sessionsData.sessions[0].id === "ses_1" && sessionsData.sessions[0].busy === true, "sessions JSON lists safe metadata");
  ok(!sessionsJson.stdout.includes("SECRET MESSAGE BODY") && !sessionsJson.stdout.includes("/secret/"), "sessions never prints message bodies or internal paths");
  const sessionsHuman = await runCli(["sessions"]);
  ok(sessionsHuman.code === 0 && sessionsHuman.stdout.includes("ses_1") && sessionsHuman.stdout.includes("Fix bug") && sessionsHuman.stdout.includes("busy"), "sessions human output includes id/title/busy");
  ok(sessionsHuman.stdout.includes("/home/user/proj"), "sessions human output includes workspace");

  // 5. Inbox commands.
  mock.calls.length = 0;
  const inboxHuman = await runCli(["inbox"]);
  ok(inboxHuman.code === 0 && inboxHuman.stdout.includes("ibx_test1") && inboxHuman.stdout.includes("Buy milk") && inboxHuman.stdout.includes("Inbox: 1 open"), "inbox defaults to list");
  const inboxJson = await runCli(["inbox", "list", "--json", "--kind", "task", "--archived", "all", "--limit", "1", "--query", "milk"]);
  ok(inboxJson.code === 0, "inbox list --json succeeds");
  const inboxData = parseJson(inboxJson.stdout, "inbox json");
  ok(inboxData.items.length === 1 && inboxData.items[0].id === "ibx_test1", "inbox list applies limit");
  eq(mock.calls.at(-1), { method: "inbox.list", filter: { kind: "task", archived: "all", limit: 1, query: "milk" } }, "inbox CLI maps list flags to API filter");
  ok((await runCli(["inbox", "list", "--archived", "maybe"])).code === 2, "invalid --archived is a usage error");
  ok((await runCli(["inbox", "list", "--limit", "0"])).code === 2, "invalid --limit is a usage error");

  const inboxAddJson = await runCli(["inbox", "add", "Buy milk", "--title", "Groceries", "--kind", "task", "--tags", "home,errand", "--json"]);
  ok(inboxAddJson.code === 0, "inbox add --json succeeds");
  const addedItem = parseJson(inboxAddJson.stdout, "inbox add json").item;
  ok(addedItem.id === "ibx_new1" && addedItem.source === "cli" && addedItem.text === "Buy milk" && addedItem.title === "Groceries", "inbox add sends source=cli and fields");
  eq(mock.calls.at(-1), { method: "inbox.add", input: { text: "Buy milk", source: "cli", title: "Groceries", kind: "task", tags: ["home", "errand"] } }, "inbox add maps title/kind/tags");
  const inboxAddHuman = await runCli(["inbox", "add", "Plain note"]);
  ok(inboxAddHuman.code === 0 && inboxAddHuman.stdout.includes("Added ibx_new1") && inboxAddHuman.stdout.includes("Plain note"), "inbox add human output");
  const addedPlain = mock.calls.at(-1);
  eq(addedPlain.input, { text: "Plain note", source: "cli" }, "inbox add defaults kind/tags");
  ok((await runCli(["inbox", "add"])).code === 2, "inbox add without text is a usage error");

  const inboxDone = await runCli(["inbox", "done", "ibx_test1", "--json"]);
  ok(inboxDone.code === 0 && parseJson(inboxDone.stdout, "done json").item.done === true, "inbox done marks item done");
  eq(mock.calls.at(-1), { method: "inbox.setDone", id: "ibx_test1", done: true }, "inbox done calls API with id");
  const inboxArchive = await runCli(["inbox", "archive", "ibx_test1"]);
  ok(inboxArchive.code === 0 && inboxArchive.stdout.includes("Archived ibx_test1."), "inbox archive human output");
  eq(mock.calls.at(-1), { method: "inbox.setArchived", id: "ibx_test1", archived: true }, "inbox archive calls API with id");
  const inboxDelete = await runCli(["inbox", "delete", "ibx_test1", "--json"]);
  ok(inboxDelete.code === 0 && parseJson(inboxDelete.stdout, "delete json").removed === true, "inbox delete returns removed=true");
  const inboxDeleteMissing = await runCli(["inbox", "delete", "ibx_test2"]);
  ok(inboxDeleteMissing.code === 0 && inboxDeleteMissing.stdout.includes("No inbox item matched ibx_test2."), "inbox delete missing item is reported");
  ok((await runCli(["inbox", "done"])).code === 2, "inbox done without id is a usage error");
  ok((await runCli(["inbox", "wat"])).code === 2, "unknown inbox subcommand is a usage error");

  // 6. Focus commands.
  mock.calls.length = 0;
  const focusJson = await runCli(["focus", "--json"]);
  ok(focusJson.code === 0 && parseJson(focusJson.stdout, "focus json").active.id === "foc_1", "focus defaults to status");
  const focusHuman = await runCli(["focus", "status"]);
  ok(focusHuman.code === 0 && focusHuman.stdout.includes("Focus active") && focusHuman.stdout.includes("Deep work") && focusHuman.stdout.includes("Today: 1 sessions, 25 min"), "focus human output shows active session and stats");
  const focusStart = await runCli(["focus", "start", "30", "--label", "Deep work", "--json"]);
  ok(focusStart.code === 0 && parseJson(focusStart.stdout, "focus start json").active.plannedMinutes === 30, "focus start sets planned minutes");
  eq(mock.calls.at(-1), { method: "focus.start", input: { plannedMinutes: 30, label: "Deep work" } }, "focus start maps minutes/label");
  const focusStartAlt = await runCli(["focus", "start", "--minutes", "45"]);
  eq(mock.calls.at(-1), { method: "focus.start", input: { plannedMinutes: 45 } }, "focus start accepts --minutes");
  ok(focusStartAlt.stdout.includes("Focus active"), "focus start human output shows active state");
  ok((await runCli(["focus", "start", "4"])).code === 2, "focus start below 5 minutes is a usage error");
  ok((await runCli(["focus", "start", "abc"])).code === 2, "focus start non-numeric minutes is a usage error");
  const focusPause = await runCli(["focus", "pause", "--json"]);
  ok(focusPause.code === 0 && parseJson(focusPause.stdout, "pause json").active.paused === true, "focus pause returns paused state");
  eq(mock.calls.at(-1), { method: "focus.pause" }, "focus pause calls service");
  const focusResume = await runCli(["focus", "resume"]);
  ok(focusResume.code === 0 && mock.calls.at(-1).method === "focus.resume", "focus resume calls service");
  const focusFinish = await runCli(["focus", "finish", "--json"]);
  ok(focusFinish.code === 0 && parseJson(focusFinish.stdout, "finish json").finalized.completed === true, "focus finish completes session");
  eq(mock.calls.at(-1), { method: "focus.finish", input: {} }, "focus finish calls service");
  const focusStop = await runCli(["focus", "stop", "--json"]);
  ok(focusStop.code === 0 && parseJson(focusStop.stdout, "stop json").finalized.completed === false, "focus stop abandons session");
  eq(mock.calls.at(-1), { method: "focus.stop" }, "focus stop calls service");
  ok((await runCli(["focus", "bogus"])).code === 2, "unknown focus subcommand is a usage error");

  // 7. Routines commands.
  mock.calls.length = 0;
  const routinesJson = await runCli(["routines", "--json"]);
  ok(routinesJson.code === 0, "routines defaults to list");
  const routinesData = parseJson(routinesJson.stdout, "routines json");
  ok(routinesData.routines.length === 3 && routinesData.routines[0].id === "rtn_1" && routinesData.schedulerRunning === true, "routines JSON returns sanitized list");
  ok(!routinesJson.stdout.includes("SECRET ROUTINE PROMPT") && !routinesJson.stdout.includes("SECRET ROUTINE TEXT") && !routinesJson.stdout.includes("SECRET TITLE"), "routines output never leaks action content");
  const routinesHuman = await runCli(["routines", "list"]);
  ok(routinesHuman.code === 0 && routinesHuman.stdout.includes("rtn_1") && routinesHuman.stdout.includes("[enabled]") && routinesHuman.stdout.includes("Morning prompt") && routinesHuman.stdout.includes("daily 09:00") && routinesHuman.stdout.includes("scheduler running"), "routines human output summarizes triggers/status");
  const routineRun = await runCli(["routines", "run", "rtn_1", "--json"]);
  ok(routineRun.code === 0 && parseJson(routineRun.stdout, "routine run json").result.status === "ok", "routines run returns sanitized result");
  eq(mock.calls.at(-1), { method: "routines.run", id: "rtn_1" }, "routines run passes id");
  ok(!routineRun.stdout.includes("SECRET ROUTINE PROMPT"), "routines run output never leaks prompt");
  const routineRunErr = await runCli(["routines", "run", "rtn_err"]);
  ok(routineRunErr.code === 0 && routineRunErr.stdout.includes("Routine rtn_err: error") && routineRunErr.stdout.includes("Error: ERUNNER"), "routines run error status rendered");
  const routineRunMissing = await runCli(["routines", "run", "missing"]);
  ok(routineRunMissing.code === 1 && routineRunMissing.stderr.includes("Routine not found"), "missing routine exits 1 with API error");
  const routineRunMissingJson = await runCli(["routines", "run", "missing", "--json"]);
  ok(routineRunMissingJson.code === 1 && routineRunMissingJson.stdout === "", "API error with --json keeps stdout empty and exits 1");
  const runMissingErr = parseJson(routineRunMissingJson.stderr, "routine run missing json error");
  ok(runMissingErr.ok === false && runMissingErr.error.code === "ENOENT", "API error with --json is structured on stderr");
  ok((await runCli(["routines", "run"])).code === 2, "routines run without id is a usage error");
  const routineRunSlowTimeout = await runCli(["routines", "run", "rtn_slow", "--timeout-ms", "50"]);
  ok(routineRunSlowTimeout.code === 1 && /timed out/i.test(routineRunSlowTimeout.stderr), "routines run respects --timeout-ms and reports timeout error");
  ok(!routineRunSlowTimeout.stdout.includes("SECRET ROUTINE PROMPT") && !routineRunSlowTimeout.stderr.includes(info.token), "routine timeout output safe");
  const routineRunSlowLong = await runCli(["routines", "run", "rtn_slow", "--json"], { PI_NOOK_TIMEOUT_MS: "50", PI_NOOK_ROUTINE_TIMEOUT_MS: "2000" });
  ok(routineRunSlowLong.code === 0 && parseJson(routineRunSlowLong.stdout, "routine slow json").result.status === "ok", "routines run uses longer routine timeout instead of general default timeout");
  const routineRunIdem = await runCli(["routines", "run", "rtn_1", "--idempotency-key", "cli-key-1", "--json"]);
  ok(routineRunIdem.code === 0 && parseJson(routineRunIdem.stdout, "routine idem json").result.status === "ok", "routines run accepts --idempotency-key");
  ok((await runCli(["routines", "run", "rtn_1", "--timeout-ms", "10"])).code === 2, "routines run rejects --timeout-ms below 50");
  ok((await runCli(["routines", "run", "rtn_1", "--timeout-ms", "9999999"])).code === 2, "routines run rejects --timeout-ms above max");
  ok((await runCli(["routines", "run", "rtn_1", "--idempotency-key", "bad key"])).code === 2, "routines run rejects invalid --idempotency-key");

  // 8. Router preview and usage.
  mock.calls.length = 0;
  const prompt = "Refactor this function to avoid duplicate work";
  const previewJson = await runCli([
    "router",
    "preview",
    prompt,
    "--provider",
    "anthropic",
    "--model",
    "claude-x",
    "--thinking",
    "high",
    "--session",
    "ses_1",
    "--context-tokens",
    "1234",
    "--has-images",
    "--json",
  ]);
  ok(previewJson.code === 0, "router preview --json succeeds");
  const previewData = parseJson(previewJson.stdout, "preview json");
  ok(previewData.decision === "allow" && previewData.reasonCode === "rule_match" && previewData.task === "coding", "router preview returns decision data");
  ok(!previewJson.stdout.includes(prompt), "router preview never echoes the prompt");
  eq(
    mock.calls.at(-1),
    {
      method: "router.preview",
      input: { prompt, provider: "anthropic", modelId: "claude-x", thinking: "high", sessionId: "ses_1", contextTokens: 1234, hasImages: true },
    },
    "router preview maps flags to API body",
  );
  const previewHuman = await runCli(["router", "preview", "Hello model router, classify this request"]);
  ok(previewHuman.code === 0 && previewHuman.stdout.includes("Decision: allow (rule_match)") && previewHuman.stdout.includes("Task: coding") && previewHuman.stdout.includes("Target: mock/m1 (high)") && previewHuman.stdout.includes("Guard: ok"), "router preview human output");
  ok(!previewHuman.stdout.includes("Hello model router, classify this request"), "router preview human output never echoes prompt");
  ok((await runCli(["router", "preview"])).code === 2, "router preview without prompt is a usage error");
  ok((await runCli(["router", "nope"])).code === 2, "unknown router subcommand is a usage error");
  ok((await runCli(["router"])).code === 2, "missing router subcommand is a usage error");

  const usageJson = await runCli(["usage", "--json"]);
  ok(usageJson.code === 0, "usage --json succeeds");
  const usageData = parseJson(usageJson.stdout, "usage json");
  ok(usageData.today.costUsd === 0.5 && usageData.today.requests === 2 && usageData.guard.status === "ok", "usage returns rollups and guard");
  eq(mock.calls.at(-1), { method: "router.usage", input: {} }, "usage calls router usage without session");
  const usageHuman = await runCli(["usage", "--session", "ses_1"]);
  ok(usageHuman.code === 0 && usageHuman.stdout.includes("Today: $0.5000") && usageHuman.stdout.includes("Month: $2.2500") && usageHuman.stdout.includes("Guard: ok"), "usage human output renders rollups");
  eq(mock.calls.at(-1), { method: "router.usage", input: { sessionId: "ses_1" } }, "usage --session maps sessionId");
  const routerUsage = await runCli(["router", "usage", "--json", "--session", "ses_1"]);
  ok(routerUsage.code === 0 && parseJson(routerUsage.stdout, "router usage json").today.requests === 2, "router usage alias works");

  // 9. Usage errors: unknown command/option, exit 2, no token.
  const unknownCmd = await runCli(["frobnicate"]);
  ok(unknownCmd.code === 2 && unknownCmd.stderr.includes("Unknown command") && unknownCmd.stdout === "", "unknown command exits 2");
  const unknownOpt = await runCli(["sessions", "--bogus"]);
  ok(unknownOpt.code === 2 && unknownOpt.stderr.includes("Usage error"), "unknown option exits 2");

  // 10. `nook mcp` delegates to the MCP stdio bridge (protocol only on stdout, no response to notifications).
  const mcpInput = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    "",
  ].join("\n");
  const mcpRun = await runCli(["mcp"], {}, { stdin: mcpInput });
  ok(mcpRun.code === 0 && mcpRun.stderr === "", "nook mcp exits 0 on EOF");
  const mcpLines = mcpRun.stdout.split("\n").filter((line) => line.trim());
  ok(mcpLines.length === 2, "nook mcp emits responses only for requests (notifications silent)");
  const mcpInit = parseJson(mcpLines[0], "mcp init");
  const mcpList = parseJson(mcpLines[1], "mcp tools/list");
  ok(mcpInit.id === 1 && mcpInit.result.serverInfo.name === "pi-nook", "nook mcp initialize returns serverInfo");
  ok(mcpList.id === 2 && mcpList.result.tools.length === 11, "nook mcp tools/list returns 11 tools");

  // 11. Token never printed anywhere across all runs.
  const joined = allOutputs.join("\n");
  ok(!joined.includes(info.token), "token never appears in any CLI stdout/stderr");
  ok(!joined.includes("Bearer "), "no Authorization header material is printed");
  ok(!joined.includes(wrongTokenValue), "wrong token is never echoed");

  console.log(`NOOK_CLI_OK ${checks} checks`);
} finally {
  if (server) {
    try {
      await server.stop();
    } catch {
      // ignore
    }
  }
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

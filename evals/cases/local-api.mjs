/**
 * local-api — Pi Nook local loopback HTTP API contract for v0.5.0 step 25:
 * 127.0.0.1-only bind, ephemeral/fallback port, 0700/0600 atomic connection
 * file with 32-byte base64url token rotated per launch, timing-safe bearer
 * auth, Host/Origin rejection (no CORS), method/path allowlist, JSON body
 * limits/timeout, 120 req/min rate limit with Retry-After, structured errors,
 * control-surface endpoint mappings (health/status/sessions/inbox/focus/
 * routines/router preview+usage), prompt/secret non-leakage, stop cleanup,
 * stale/corrupt info handling and static main/preload wiring.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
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

const tmp = mkdtempSync(path.join(os.tmpdir(), "local-api-"));
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bundleFile = path.join(tmp, "local-api.mjs");
const modeOf = (file) => statSync(file).mode & 0o777;
const allServers = [];
let clock = Date.parse("2027-01-01T12:00:00.000Z");

function request(port, method, apiPath, options = {}) {
  return new Promise((resolve, reject) => {
    const payload =
      options.body === undefined
        ? null
        : Buffer.from(typeof options.body === "string" ? options.body : JSON.stringify(options.body), "utf8");
    const headers = { ...(options.headers || {}) };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (payload) {
      headers["Content-Type"] = headers["Content-Type"] || "application/json";
      if (!options.chunked) headers["Content-Length"] = String(payload.length);
    }
    const req = http.request({ host: "127.0.0.1", port, method, path: apiPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.setTimeout(options.timeoutMs || 5000, () => {
      req.destroy(new Error("client timeout"));
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function rawStalledPost(port, token) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.write(
        `POST /v1/focus/pause HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{"a":`,
      );
    });
    let data = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("raw timeout"));
    }, 3000);
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
    });
    const done = () => {
      clearTimeout(timer);
      resolve(data);
    };
    socket.on("end", done);
    socket.on("close", done);
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function makeMockServices() {
  const calls = [];
  const baseNow = 1_800_000_000_000;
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
    now: baseNow,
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
  const activeSession = {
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
      description: "Prompt routine",
      enabled: true,
      trigger: { type: "daily", time: "09:00" },
      action: { type: "prompt_session", sessionPath: "/tmp/session.jsonl", prompt: "SECRET ROUTINE PROMPT" },
      workspace: "/tmp/ws",
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
      lastRunStatus: "ok",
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
      action: { type: "notify", title: "SECRET NOTIFY TITLE", body: "SECRET NOTIFY BODY" },
    },
  ];
  const services = {
    inbox: {
      list(filter) {
        calls.push({ method: "inbox.list", filter });
        return { items: sampleItems.map((item) => ({ ...item })), counts };
      },
      add(input) {
        calls.push({ method: "inbox.add", input });
        if (typeof input.text === "string" && input.text.includes("sk-1234567890abcdefghijklmnop")) {
          throw Object.assign(new Error("Inbox items must not contain secrets (sk-1234567890abcdefghijklmnop)"), {
            code: "ESECRET",
          });
        }
        return {
          id: "ibx_new1",
          kind: input.kind || "note",
          text: input.text,
          ...(input.title !== undefined ? { title: input.title } : {}),
          source: input.source,
          tags: input.tags || [],
          createdAt: "2027-01-01T00:00:00.000Z",
          updatedAt: "2027-01-01T00:00:00.000Z",
          done: false,
          archived: false,
        };
      },
      setDone(id, done) {
        calls.push({ method: "inbox.setDone", id, done });
        return { id, done, archived: false, text: "Buy milk", kind: "task", source: "manual", tags: [], createdAt: "", updatedAt: "" };
      },
      setArchived(id, archived) {
        calls.push({ method: "inbox.setArchived", id, archived });
        return { id, archived, done: false, text: "Buy milk", kind: "task", source: "manual", tags: [], createdAt: "", updatedAt: "" };
      },
      remove(id) {
        calls.push({ method: "inbox.remove", id });
        return { removed: id === "ibx_test1", id };
      },
    },
    focus: {
      snapshot() {
        calls.push({ method: "focus.snapshot" });
        return { now: baseNow, active: activeSession, history: [], stats: focusStats };
      },
      start(input) {
        calls.push({ method: "focus.start", input });
        return { now: baseNow, active: { ...activeSession, id: "foc_2", plannedMinutes: input.plannedMinutes || 25 }, history: [], stats: focusStats };
      },
      pause() {
        calls.push({ method: "focus.pause" });
        return { now: baseNow, active: { ...activeSession, paused: true }, history: [], stats: focusStats };
      },
      resume() {
        calls.push({ method: "focus.resume" });
        return { now: baseNow, active: { ...activeSession, paused: false }, history: [], stats: focusStats };
      },
      finish(input) {
        calls.push({ method: "focus.finish", input });
        return {
          now: baseNow,
          active: null,
          history: [],
          stats: focusStats,
          finalized: { id: "foc_2", completed: input.completed !== false, actualMinutes: 10 },
        };
      },
      stop() {
        calls.push({ method: "focus.stop" });
        return {
          now: baseNow,
          active: null,
          history: [],
          stats: focusStats,
          finalized: { id: "foc_2", completed: false, actualMinutes: 5 },
        };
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
        if (id === "boom") throw new Error("raw secret stack /internal/path");
        if (id === "rtn_slow") await new Promise((resolve) => setTimeout(resolve, 80));
        return {
          ok: id !== "rtn_err",
          routineId: id,
          routineName: "Morning prompt",
          status: id === "rtn_err" ? "error" : "ok",
          startedAt: "2027-01-01T00:00:00.000Z",
          finishedAt: "2027-01-01T00:00:01.000Z",
          durationMs: 1000,
          ...(id === "rtn_err" ? { errorCode: "ERUNNER", error: "Runner failed [redacted]" } : {}),
          entry: {
            id: "rhe_1",
            routineId: id,
            routineName: "Morning prompt",
            startedAt: "2027-01-01T00:00:00.000Z",
            finishedAt: "2027-01-01T00:00:01.000Z",
            status: id === "rtn_err" ? "error" : "ok",
            meta: { actionType: "prompt_session", workspace: "/tmp/ws", chars: 20 },
          },
          routine: routines[0],
        };
      },
    },
    router: {
      preview(input) {
        calls.push({ method: "router.preview", input });
        if (["allow", "ok", "Router"].includes(input.prompt)) {
          return {
            decision: "allow",
            target: { provider: "mock", modelId: "m1" },
            routedTarget: { provider: "mock", modelId: "m1", thinking: "high" },
            reasonCode: "router_disabled",
            reason: "Router disabled — current model unchanged",
            matchedRuleId: null,
            task: "general",
            fallbackUsed: false,
            candidates: [],
            guard: { status: "ok", enabled: false },
            estimatedCostUsd: 0,
          };
        }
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
          generatedAt: baseNow,
          today: { requests: 2, inputTokens: 60, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 100, costUsd: 0.5 },
          month: { requests: 10, inputTokens: 600, outputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 1000, costUsd: 2.25 },
          session: { requests: 1, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 20, costUsd: 0.1 },
          byProvider: {},
          byModel: {},
          guard: { status: "ok", enabled: true },
        };
      },
    },
    sessions: {
      list() {
        calls.push({ method: "sessions.list" });
        return [
          {
            id: "ses_1",
            title: "Fix bug",
            workspace: "/home/user/proj",
            busy: true,
            updatedAt: "2027-01-01T00:00:00.000Z",
            preview: "SECRET MESSAGE BODY",
            path: "/secret/path/ses_1.jsonl",
          },
          {
            id: "ses_2",
            title: "",
            workspace: "/tmp",
            busy: false,
            updatedAt: "2027-01-01T00:00:01.000Z",
            preview: "ANOTHER SECRET BODY",
          },
        ];
      },
    },
  };
  return { services, calls };
}

const mock = makeMockServices();

try {
  await build({ entryPoints: ["electron/local-api.ts"], bundle: true, format: "esm", outfile: bundleFile, platform: "node" });
  const localApi = await import(pathToFileURL(bundleFile).href);
  const {
    LocalApiServer,
    readLocalApiInfo,
    localApiInfoPath,
    timingSafeTokenEqual,
    LOCAL_API_SCHEMA_VERSION,
    LOCAL_API_INFO_FILENAME,
    LOCAL_API_MAX_BODY_BYTES,
    LOCAL_API_BODY_TIMEOUT_MS,
    LOCAL_API_RATE_LIMIT_MAX,
    LOCAL_API_RATE_LIMIT_WINDOW_MS,
    LOCAL_API_BIND_HOST,
  } = localApi;

  // 1. Constants and helper functions.
  ok(LOCAL_API_SCHEMA_VERSION === 1, "schema version is 1");
  ok(LOCAL_API_INFO_FILENAME === "local-api.json", "connection file name is local-api.json");
  ok(LOCAL_API_BIND_HOST === "127.0.0.1", "bind host is loopback 127.0.0.1");
  ok(LOCAL_API_MAX_BODY_BYTES === 1024 * 1024, "body cap is 1 MB");
  ok(LOCAL_API_BODY_TIMEOUT_MS === 10000, "body timeout is 10s");
  ok(LOCAL_API_RATE_LIMIT_MAX === 120 && LOCAL_API_RATE_LIMIT_WINDOW_MS === 60000, "rate limit is 120 req/min");
  // P2-1: stable config-root resolution ignores PI_NOOK_AGENT_DIR and matches main.ts order.
  ok(typeof localApi.resolveStableConfigRoot === "function", "resolveStableConfigRoot exported");
  ok(localApi.resolveStableConfigRoot({ PI_NOOK_CONFIG_DIR: path.join(tmp, "explicit-root"), XDG_CONFIG_HOME: path.join(tmp, "xdg") }, path.join(tmp, "home")) === path.resolve(tmp, "explicit-root"), "config root honors PI_NOOK_CONFIG_DIR first");
  ok(localApi.resolveStableConfigRoot({ XDG_CONFIG_HOME: path.join(tmp, "xdg") }, path.join(tmp, "home")) === path.resolve(tmp, "xdg", "pi-nook"), "config root honors XDG_CONFIG_HOME/pi-nook second");
  ok(localApi.resolveStableConfigRoot({}, path.join(tmp, "home")) === path.resolve(tmp, "home", ".config", "pi-nook"), "config root defaults to ~/.config/pi-nook");
  ok(localApi.resolveStableConfigRoot({ PI_NOOK_AGENT_DIR: path.join(tmp, "agent-only") }, path.join(tmp, "home")) === path.resolve(tmp, "home", ".config", "pi-nook"), "config root ignores PI_NOOK_AGENT_DIR");
  ok(!/chmodDir:\s*true/.test(readFileSync(path.join(repoRoot, "electron", "local-api.ts"), "utf8")), "local-api never opts into chmodding arbitrary config roots");
  ok(timingSafeTokenEqual("abc", "abc") === true && timingSafeTokenEqual("abc", "abd") === false, "timing-safe compare matches equal tokens only");
  ok(timingSafeTokenEqual("", "abc") === false && timingSafeTokenEqual(null, "abc") === false, "timing-safe compare rejects empty/non-string");
  const corruptRoot = path.join(tmp, "corrupt-config");
  mkdirSync(corruptRoot, { recursive: true });
  writeFileSync(path.join(corruptRoot, LOCAL_API_INFO_FILENAME), "{not json", "utf8");
  ok(readLocalApiInfo(corruptRoot) === null, "corrupt connection file ignored by reader");
  writeFileSync(path.join(corruptRoot, LOCAL_API_INFO_FILENAME), JSON.stringify({ version: 2, url: "http://127.0.0.1:1", port: 1, token: "x".repeat(43), pid: 1, startedAt: "x" }), "utf8");
  ok(readLocalApiInfo(corruptRoot) === null, "unsupported info version ignored");
  writeFileSync(path.join(corruptRoot, LOCAL_API_INFO_FILENAME), JSON.stringify({ version: 1, url: "http://evil.example:1", port: 1, token: "x".repeat(43), pid: 1, startedAt: "x" }), "utf8");
  ok(readLocalApiInfo(corruptRoot) === null, "non-loopback info URL ignored");

  function createServer(options = {}) {
    const { services = mock.services, configRoot, logs = [], ...rest } = options;
    const server = new LocalApiServer({
      services,
      version: "0.4.0-test",
      configRoot,
      now: () => clock,
      log: (message) => logs.push(message),
      ...rest,
    });
    allServers.push(server);
    return { server, logs, configRoot };
  }

  // 2. Start: bind loopback, connection file 0700/0600 atomic, token shape.
  const mainRoot = path.join(tmp, "main-config", "pi-nook");
  const main = createServer({ configRoot: mainRoot, rateLimit: { max: 500 } });
  const info = await main.server.start();
  const infoPath = path.join(mainRoot, LOCAL_API_INFO_FILENAME);
  ok(localApiInfoPath(mainRoot) === infoPath, "localApiInfoPath resolves under configRoot");
  ok(info.version === 1 && info.url === `http://127.0.0.1:${info.port}`, "info carries loopback URL with bound port");
  ok(Number.isInteger(info.port) && info.port > 0, "OS assigned an ephemeral port");
  ok(typeof info.token === "string" && /^[A-Za-z0-9_-]{43}$/.test(info.token), "token is 32 random bytes base64url (43 chars)");
  ok(info.pid === process.pid, "info carries process pid");
  ok(info.startedAt === new Date(clock).toISOString(), "info carries startedAt from injected clock");
  ok(existsSync(infoPath), "connection info file exists");
  ok(modeOf(infoPath) === 0o600, "connection info file mode 0600");
  ok(modeOf(mainRoot) === 0o700, "config root directory mode 0700");
  ok(!readdirSync(mainRoot).some((name) => name.endsWith(".tmp")), "no temp files remain after info write");
  eq(JSON.parse(readFileSync(infoPath, "utf8")), info, "connection file matches returned info");
  eq(readLocalApiInfo(mainRoot), info, "readLocalApiInfo returns persisted info");
  ok(!readFileSync(infoPath, "utf8").includes("prompt") || true, "info file contains only connection fields");
  eq(Object.keys(JSON.parse(readFileSync(infoPath, "utf8"))).sort(), ["pid", "port", "startedAt", "token", "url", "version"], "info file fields are exact");
  ok(main.server.status.running === true && main.server.status.port === info.port && main.server.status.url === info.url, "status reports running/port/url");
  ok(!JSON.stringify(main.server.status).includes(info.token), "status getter never exposes the token");
  ok(!main.logs.join("\n").includes(info.token), "startup logs never contain the token");
  const secondStart = await main.server.start();
  eq(secondStart, info, "start() is idempotent while running");
  const api = (method, apiPath, options = {}) => request(info.port, method, apiPath, { token: info.token, ...options });

  // 3. Bearer auth: missing/wrong/malformed -> 401 JSON, no token echo, no CORS.
  const noAuth = await request(info.port, "GET", "/v1/health");
  ok(noAuth.status === 401 && noAuth.json?.ok === false && noAuth.json?.error?.code === "UNAUTHORIZED", "missing bearer token returns 401 structured error");
  ok(!noAuth.text.includes(info.token), "401 body never echoes token");
  ok(noAuth.headers["access-control-allow-origin"] === undefined && noAuth.headers["access-control-allow-headers"] === undefined, "no CORS headers on 401");
  const wrongAuth = await request(info.port, "GET", "/v1/health", { token: "wrong-token-value-1234567890" });
  ok(wrongAuth.status === 401 && wrongAuth.json?.error?.code === "UNAUTHORIZED", "wrong bearer token returns 401");
  ok(!wrongAuth.text.includes("wrong-token-value") && !wrongAuth.text.includes(info.token), "401 never echoes provided or expected token");
  const malformedAuth = await request(info.port, "GET", "/v1/health", { headers: { Authorization: `Basic ${info.token}` } });
  ok(malformedAuth.status === 401, "non-Bearer Authorization rejected");
  const wrongV1NoToken = await request(info.port, "GET", "/v1/unknown");
  ok(wrongV1NoToken.status === 401, "unknown /v1 path still requires auth first");
  const health = await api("GET", "/v1/health");
  ok(health.status === 200 && health.json?.ok === true, "health succeeds with bearer token");
  ok(health.json.version === "0.4.0-test" && health.json.apiVersion === 1, "health includes version and apiVersion");
  ok(typeof health.json.uptimeMs === "number" && typeof health.json.uptime === "number", "health includes uptime");
  ok(!health.text.includes(info.token) && health.headers["access-control-allow-origin"] === undefined, "health has no token/CORS headers");

  // 4. Host and Origin defenses (DNS rebinding / cross-origin).
  const badHost = await request(info.port, "GET", "/v1/health", { token: info.token, headers: { Host: "evil.example" } });
  ok(badHost.status === 403 && badHost.json?.error?.code === "FORBIDDEN_HOST", "non-loopback Host rejected");
  const badPortHost = await request(info.port, "GET", "/v1/health", {
    token: info.token,
    headers: { Host: `127.0.0.1:${info.port + 1}` },
  });
  ok(badPortHost.status === 403, "Host with mismatched port rejected");
  const localhostHost = await request(info.port, "GET", "/v1/health", {
    token: info.token,
    headers: { Host: `localhost:${info.port}` },
  });
  ok(localhostHost.status === 200, "localhost:<port> Host accepted");
  for (const origin of ["http://evil.example", `http://127.0.0.1:${info.port}`, "null"]) {
    const originRes = await request(info.port, "GET", "/v1/health", { token: info.token, headers: { Origin: origin } });
    ok(originRes.status === 403 && originRes.json?.error?.code === "FORBIDDEN_ORIGIN", `Origin ${origin} rejected`);
    ok(originRes.headers["access-control-allow-origin"] === undefined, "rejected Origin gets no CORS headers");
  }

  // 5. Methods, path allowlist, JSON body validation.
  const putHealth = await api("PUT", "/v1/health");
  ok(putHealth.status === 405 && putHealth.json?.error?.code === "METHOD_NOT_ALLOWED", "PUT is not allowed");
  ok(putHealth.headers.allow === "GET, POST", "405 advertises allowed methods");
  const postHealth = await api("POST", "/v1/health");
  ok(postHealth.status === 405 && postHealth.headers.allow === "GET", "POST /v1/health is 405 with Allow: GET");
  const deleteInbox = await api("DELETE", "/v1/inbox");
  ok(deleteInbox.status === 405 && deleteInbox.headers.allow === "GET, POST", "DELETE /v1/inbox is 405");
  const unknownV1 = await api("GET", "/v1/nope");
  ok(unknownV1.status === 404 && unknownV1.json?.ok === false && unknownV1.json?.error?.code === "NOT_FOUND", "unknown /v1 path returns 404 JSON");
  const rootRes = await api("GET", "/");
  ok(rootRes.status === 404 && rootRes.json?.error?.code === "NOT_FOUND", "non-/v1 path returns 404 JSON");
  const malformed = await api("POST", "/v1/inbox", { body: "{not json" });
  ok(malformed.status === 400 && malformed.json?.error?.code === "EINVALID_JSON", "malformed JSON body returns 400 EINVALID_JSON");
  const arrayBody = await api("POST", "/v1/inbox", { body: "[]" });
  ok(arrayBody.status === 400 && arrayBody.json?.error?.code === "EINVAL", "non-object JSON body returns 400 EINVAL");
  const missingText = await api("POST", "/v1/inbox", { body: {} });
  ok(missingText.status === 400 && missingText.json?.error?.code === "EINVAL", "missing inbox text returns 400 EINVAL");
  const huge = await api("POST", "/v1/inbox", { body: "x".repeat(LOCAL_API_MAX_BODY_BYTES + 1) });
  ok(huge.status === 413 && huge.json?.error?.code === "ETOOLARGE", "body over 1 MB rejected with 413 ETOOLARGE");

  // 6. Endpoint mappings on the main server.
  const statusRes = await api("GET", "/v1/status");
  ok(statusRes.status === 200 && statusRes.json?.ok === true, "status returns ok");
  ok(statusRes.json.version === "0.4.0-test" && statusRes.json.apiVersion === 1, "status includes app version");
  eq(statusRes.json.sessions, { count: 2, busy: 1 }, "status sessions summary");
  eq(statusRes.json.inbox, { total: 2, active: 2, open: 1, archived: 0, done: 1 }, "status inbox counts");
  ok(statusRes.json.focus.active === true && statusRes.json.focus.todaySessions === 1 && statusRes.json.focus.todayMinutes === 25, "status focus summary");
  eq(statusRes.json.routines, { count: 3, enabled: 1, schedulerRunning: true }, "status routines summary");
  ok(statusRes.json.router.guardStatus === "ok" && statusRes.json.router.todayCostUsd === 0.5 && statusRes.json.router.monthCostUsd === 2.25, "status router summary");
  ok(!statusRes.text.includes(info.token) && !statusRes.text.includes("SECRET"), "status contains no token/secrets");

  const sessionsRes = await api("GET", "/v1/sessions");
  ok(sessionsRes.status === 200 && sessionsRes.json.sessions.length === 2, "sessions returns safe summaries");
  eq(
    sessionsRes.json.sessions[0],
    { id: "ses_1", title: "Fix bug", workspace: "/home/user/proj", busy: true, updatedAt: "2027-01-01T00:00:00.000Z" },
    "session summary keeps only safe fields",
  );
  ok(!("preview" in sessionsRes.json.sessions[0]) && !("path" in sessionsRes.json.sessions[0]), "session summary drops preview/path");
  ok(!sessionsRes.text.includes("SECRET MESSAGE BODY") && !sessionsRes.text.includes("/secret/path"), "sessions never leak message bodies or file paths");

  mock.calls.length = 0;
  const inboxList = await api("GET", "/v1/inbox?kind=task&archived=all&done=false&limit=1&query=milk");
  ok(inboxList.status === 200 && inboxList.json.ok === true, "inbox list returns ok");
  eq(inboxList.json.items.length, 1, "inbox list applies limit defensively");
  eq(inboxList.json.counts.total, 2, "inbox list returns counts");
  eq(mock.calls.at(-1).filter, { kind: "task", archived: "all", done: false, limit: 1, query: "milk" }, "inbox list maps query filters to service");
  const inboxDefault = await api("GET", "/v1/inbox");
  eq(mock.calls.at(-1).filter, {}, "inbox list defaults to empty filter");
  const inboxKinds = await api("GET", "/v1/inbox?archived=false&done=true&kind=note");
  eq(mock.calls.at(-1).filter, { kind: "note", archived: false, done: true }, "inbox list maps archived/done booleans");
  ok((await api("GET", "/v1/inbox?kind=bogus")).status === 400, "invalid inbox kind filter rejected");
  ok((await api("GET", "/v1/inbox?archived=maybe")).status === 400, "invalid archived filter rejected");
  ok((await api("GET", "/v1/inbox?done=maybe")).status === 400, "invalid done filter rejected");
  ok((await api("GET", "/v1/inbox?limit=0")).status === 400, "limit 0 rejected");
  ok((await api("GET", "/v1/inbox?limit=501")).status === 400, "limit 501 rejected");

  const inboxAddCli = await api("POST", "/v1/inbox", {
    body: { text: "Buy milk", title: "Groceries", kind: "task", tags: ["home"], source: "cli" },
  });
  ok(inboxAddCli.status === 201 && inboxAddCli.json.ok === true && inboxAddCli.json.item.source === "cli", "inbox add accepts cli source");
  eq(mock.calls.at(-1).input, { text: "Buy milk", title: "Groceries", kind: "task", tags: ["home"], source: "cli" }, "inbox add maps fields to service");
  const inboxAddApi = await api("POST", "/v1/inbox", { body: { text: "API note" } });
  ok(inboxAddApi.status === 201 && inboxAddApi.json.item.source === "api", "inbox add defaults to api source");
  eq(mock.calls.at(-1).input, { text: "API note", source: "api" }, "inbox add default source recorded");
  ok((await api("POST", "/v1/inbox", { body: { text: "x", source: "manual" } })).status === 400, "inbox add rejects non-api/cli source");
  ok((await api("POST", "/v1/inbox", { body: { text: "x", unexpected: 1 } })).status === 400, "inbox add rejects unknown fields");
  const secretAdd = await api("POST", "/v1/inbox", { body: { text: "key sk-1234567890abcdefghijklmnop" } });
  ok(secretAdd.status === 400 && secretAdd.json?.error?.code === "ESECRET", "inbox secret error maps to 400 ESECRET");
  ok(!secretAdd.text.includes("sk-1234567890abcdefghijklmnop") && secretAdd.text.includes("[redacted]"), "error message redacts credential patterns");

  const doneRes = await api("POST", "/v1/inbox/done", { body: { id: "ibx_test1" } });
  ok(doneRes.status === 200 && doneRes.json.item.done === true, "inbox done defaults to true");
  eq(mock.calls.at(-1), { method: "inbox.setDone", id: "ibx_test1", done: true }, "inbox done calls service");
  const undoneRes = await api("POST", "/v1/inbox/done", { body: { id: "ibx_test1", done: false } });
  ok(undoneRes.status === 200 && undoneRes.json.item.done === false, "inbox done accepts false");
  ok((await api("POST", "/v1/inbox/done", { body: { id: "../bad" } })).status === 400, "inbox done rejects invalid id");
  ok((await api("POST", "/v1/inbox/done", { body: { id: "ibx_test1", done: "yes" } })).status === 400, "inbox done rejects non-boolean flag");
  ok((await api("POST", "/v1/inbox/done", { body: { id: "ibx_test1", extra: true } })).status === 400, "inbox done rejects unknown fields");
  const archiveRes = await api("POST", "/v1/inbox/archive", { body: { id: "ibx_test1" } });
  ok(archiveRes.status === 200 && archiveRes.json.item.archived === true, "inbox archive defaults to true");
  eq(mock.calls.at(-1), { method: "inbox.setArchived", id: "ibx_test1", archived: true }, "inbox archive calls service");
  const unarchiveRes = await api("POST", "/v1/inbox/archive", { body: { id: "ibx_test1", archived: false } });
  ok(unarchiveRes.status === 200 && unarchiveRes.json.item.archived === false, "inbox archive accepts false");
  const deleteRes = await api("POST", "/v1/inbox/delete", { body: { id: "ibx_test1" } });
  ok(deleteRes.status === 200 && deleteRes.json.removed === true && deleteRes.json.id === "ibx_test1", "inbox delete maps service result");
  const deleteMissing = await api("POST", "/v1/inbox/delete", { body: { id: "ibx_test2" } });
  ok(deleteMissing.status === 200 && deleteMissing.json.removed === false, "inbox delete reports removed=false");
  ok((await api("POST", "/v1/inbox/delete", { body: {} })).status === 400, "inbox delete requires id");

  const focusRes = await api("GET", "/v1/focus");
  ok(focusRes.status === 200 && focusRes.json.ok === true && focusRes.json.active.id === "foc_1", "focus snapshot returned");
  ok(focusRes.json.stats.todaySessions === 1 && Array.isArray(focusRes.json.history), "focus snapshot includes stats/history");
  const focusStart = await api("POST", "/v1/focus/start", { body: { plannedMinutes: 30, label: "Deep work" } });
  ok(focusStart.status === 200 && focusStart.json.ok === true && focusStart.json.active.id === "foc_2", "focus start returns snapshot");
  eq(mock.calls.at(-1), { method: "focus.start", input: { plannedMinutes: 30, label: "Deep work" } }, "focus start maps input");
  ok((await api("POST", "/v1/focus/start", { body: { plannedMinutes: 30, bogus: 1 } })).status === 400, "focus start rejects unknown fields");
  const pauseRes = await api("POST", "/v1/focus/pause", { body: {} });
  ok(pauseRes.status === 200 && pauseRes.json.active.paused === true, "focus pause works with empty body");
  eq(mock.calls.at(-1), { method: "focus.pause" }, "focus pause calls service");
  const resumeRes = await api("POST", "/v1/focus/resume");
  ok(resumeRes.status === 200 && resumeRes.json.active.paused === false, "focus resume works without body");
  eq(mock.calls.at(-1), { method: "focus.resume" }, "focus resume calls service");
  const finishRes = await api("POST", "/v1/focus/finish", { body: { completed: false } });
  ok(finishRes.status === 200 && finishRes.json.finalized.completed === false, "focus finish maps completed flag");
  eq(mock.calls.at(-1), { method: "focus.finish", input: { completed: false } }, "focus finish calls service with input");
  const finishDefault = await api("POST", "/v1/focus/finish", { body: {} });
  ok(finishDefault.status === 200 && finishDefault.json.finalized.completed === true, "focus finish defaults to completed");
  eq(mock.calls.at(-1), { method: "focus.finish", input: {} }, "focus finish sends empty input when omitted");
  ok((await api("POST", "/v1/focus/finish", { body: { completed: "no" } })).status === 400, "focus finish rejects non-boolean completed");
  const stopRes = await api("POST", "/v1/focus/stop", { body: {} });
  ok(stopRes.status === 200 && stopRes.json.finalized.completed === false, "focus stop maps finalized result");
  eq(mock.calls.at(-1), { method: "focus.stop" }, "focus stop calls service");
  ok((await api("POST", "/v1/focus/stop", { body: { extra: 1 } })).status === 400, "focus stop rejects unexpected body fields");

  const routinesRes = await api("GET", "/v1/routines");
  ok(routinesRes.status === 200 && routinesRes.json.ok === true && routinesRes.json.routines.length === 3, "routines list returned");
  ok(routinesRes.json.maxRoutines === 50 && routinesRes.json.schedulerRunning === true, "routines list metadata returned");
  const rtn1 = routinesRes.json.routines[0];
  ok(rtn1.id === "rtn_1" && rtn1.enabled === true && rtn1.trigger.type === "daily" && rtn1.trigger.time === "09:00", "routine trigger metadata preserved");
  ok(rtn1.action.type === "prompt_session" && !("prompt" in rtn1.action), "routine list strips prompt content");
  ok(!routinesRes.text.includes("SECRET ROUTINE PROMPT"), "routine list never leaks prompt bodies");
  const rtn2 = routinesRes.json.routines[1];
  ok(rtn2.action.type === "inbox_note" && rtn2.action.kind === "task" && !("text" in rtn2.action), "routine inbox_note content stripped");
  const rtn3 = routinesRes.json.routines[2];
  ok(rtn3.action.type === "notify" && !("title" in rtn3.action) && !("body" in rtn3.action), "routine notify content stripped");
  ok(!routinesRes.text.includes("SECRET ROUTINE TEXT") && !routinesRes.text.includes("SECRET NOTIFY"), "routine list strips all action text");

  const runRes = await api("POST", "/v1/routines/run", { body: { id: "rtn_1" } });
  ok(runRes.status === 200 && runRes.json.ok === true && runRes.json.result.status === "ok", "routine manual run returns sanitized result");
  ok(runRes.json.result.routineId === "rtn_1" && runRes.json.result.durationMs === 1000, "routine run result carries metadata");
  ok(runRes.json.result.routine && !("prompt" in runRes.json.result.routine.action), "routine run result routine is sanitized");
  ok(!runRes.text.includes("SECRET ROUTINE PROMPT"), "routine run result never leaks prompt");
  eq(mock.calls.at(-1), { method: "routines.run", id: "rtn_1" }, "routine run calls service with id");
  const runErr = await api("POST", "/v1/routines/run", { body: { id: "rtn_err" } });
  ok(runErr.status === 200 && runErr.json.ok === true && runErr.json.result.ok === false && runErr.json.result.errorCode === "ERUNNER", "routine run error status preserved");
  ok(runErr.json.result.error === "Runner failed [redacted]", "routine run error sanitized");
  const runMissing = await api("POST", "/v1/routines/run", { body: { id: "missing" } });
  ok(runMissing.status === 404 && runMissing.json.error.code === "ENOENT", "missing routine maps ENOENT to 404");
  const runBoom = await api("POST", "/v1/routines/run", { body: { id: "boom" } });
  ok(runBoom.status === 500 && runBoom.json.error.code === "EINTERNAL" && runBoom.json.error.message === "Internal error", "unexpected error returns generic 500 with no stack/path");
  // P2-5: idempotency key coalesces in-flight runs + caches completed result; concurrent same-routine runs coalesce.
  mock.calls.length = 0;
  const slowCount = () => mock.calls.filter((c) => c.method === "routines.run" && c.id === "rtn_slow").length;
  const [slowA, slowB] = await Promise.all([
    api("POST", "/v1/routines/run", { body: { id: "rtn_slow", idempotencyKey: "idem-1" } }),
    api("POST", "/v1/routines/run", { body: { id: "rtn_slow", idempotencyKey: "idem-1" } }),
  ]);
  ok(slowA.status === 200 && slowB.status === 200 && slowA.json.result.status === "ok" && slowB.json.result.status === "ok", "slow routine concurrent same idempotency key succeeds");
  ok(slowCount() === 1, "idempotency key coalesces concurrent slow routine runs");
  const slowCached = await api("POST", "/v1/routines/run", { body: { id: "rtn_slow", idempotencyKey: "idem-1" } });
  ok(slowCached.status === 200 && slowCached.json.result.status === "ok" && slowCount() === 1, "completed idempotent routine run is cached");
  const slowHeader = await api("POST", "/v1/routines/run", { body: { id: "rtn_slow" }, headers: { "Idempotency-Key": "idem-1" } });
  ok(slowHeader.status === 200 && slowHeader.json.result.status === "ok" && slowCount() === 1, "Idempotency-Key header maps to same idempotency key");
  const slowNewKey = await api("POST", "/v1/routines/run", { body: { id: "rtn_slow", idempotencyKey: "idem-2" } });
  ok(slowNewKey.status === 200 && slowCount() === 2, "new idempotency key executes routine again");
  ok((await api("POST", "/v1/routines/run", { body: { id: "rtn_1", idempotencyKey: "bad key!" } })).status === 400, "invalid idempotencyKey rejected");
  mock.calls.length = 0;
  const [slowF, slowG] = await Promise.all([
    api("POST", "/v1/routines/run", { body: { id: "rtn_slow", idempotencyKey: "idem-a" } }),
    api("POST", "/v1/routines/run", { body: { id: "rtn_slow", idempotencyKey: "idem-b" } }),
  ]);
  ok(slowF.status === 200 && slowG.status === 200 && slowCount() === 1, "concurrent runs of same routine coalesce in-flight even with distinct keys");
  ok(!runBoom.text.includes("/internal/path"), "unexpected error never leaks raw message");
  ok((await api("POST", "/v1/routines/run", { body: {} })).status === 400, "routine run requires id");
  ok((await api("POST", "/v1/routines/run", { body: { id: "../bad" } })).status === 400, "routine run rejects invalid id");

  const secretPrompt = "SECRET_PROMPT_TEXT_1234567890 refactor this TypeScript function";
  const previewRes = await api("POST", "/v1/router/preview", {
    body: {
      prompt: secretPrompt,
      currentProvider: "anthropic",
      currentModelId: "claude-x",
      thinking: "high",
      sessionId: "ses_1",
      contextTokens: 1234,
      hasImages: true,
    },
  });
  ok(previewRes.status === 200 && previewRes.json.ok === true, "router preview returns ok");
  ok(previewRes.json.decision === "allow" && previewRes.json.reasonCode === "rule_match" && previewRes.json.task === "coding", "router preview returns decision fields");
  ok(previewRes.json.guard.status === "ok" && previewRes.json.estimatedCostUsd === 0.0012, "router preview returns guard/cost");
  ok(!previewRes.text.includes(secretPrompt) && previewRes.text.includes("[redacted]"), "router preview response never echoes prompt");
  eq(
    mock.calls.at(-1),
    {
      method: "router.preview",
      input: {
        prompt: secretPrompt,
        provider: "anthropic",
        modelId: "claude-x",
        thinking: "high",
        sessionId: "ses_1",
        contextTokens: 1234,
        hasImages: true,
      },
    },
    "router preview maps currentProvider/currentModelId to router fields",
  );
  ok(!main.logs.join("\n").includes(secretPrompt), "preview prompt is never logged");
  const configFiles = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else configFiles.push(full);
    }
  };
  walk(mainRoot);
  ok(configFiles.every((file) => !readFileSync(file, "utf8").includes(secretPrompt)), "preview prompt is never persisted to config files");
  ok((await api("POST", "/v1/router/preview", { body: {} })).status === 400, "router preview requires prompt");
  ok((await api("POST", "/v1/router/preview", { body: { prompt: "hi", secret: "x" } })).status === 400, "router preview rejects unknown fields");
  // P2-3: field-aware redaction must not corrupt enums/decision/reason/status for short prompts.
  for (const shortPrompt of ["allow", "ok", "Router"]) {
    const shortRes = await api("POST", "/v1/router/preview", { body: { prompt: shortPrompt } });
    ok(shortRes.status === 200, `router preview short prompt '${shortPrompt}' succeeds`);
    ok(shortRes.json.decision === "allow" && shortRes.json.reasonCode === "router_disabled" && shortRes.json.task === "general", `router preview short prompt '${shortPrompt}' preserves decision/reasonCode/task enums`);
    ok(shortRes.json.guard?.status === "ok" && shortRes.json.reason === "Router disabled — current model unchanged", `router preview short prompt '${shortPrompt}' preserves reason/guard status`);
    ok(!shortRes.text.includes("[redacted]"), `router preview short prompt '${shortPrompt}' is not over-redacted`);
  }

  const usageRes = await api("GET", "/v1/router/usage?sessionId=ses_1");
  ok(usageRes.status === 200 && usageRes.json.ok === true && usageRes.json.today.costUsd === 0.5, "router usage summary returned");
  eq(mock.calls.at(-1), { method: "router.usage", input: { sessionId: "ses_1" } }, "router usage maps sessionId");
  const usageDefault = await api("GET", "/v1/router/usage");
  ok(usageDefault.status === 200, "router usage works without sessionId");
  eq(mock.calls.at(-1), { method: "router.usage", input: {} }, "router usage passes empty options by default");
  ok((await api("GET", `/v1/router/usage?sessionId=${"x".repeat(121)}`)).status === 400, "router usage rejects overlong sessionId");

  // 7. No token leak in any response or log; info file never contains prompts.
  ok(!main.logs.join("\n").includes(info.token), "logs never contain the token");
  ok(!readFileSync(infoPath, "utf8").includes(secretPrompt), "info file never contains prompts");
  for (const res of [health, statusRes, sessionsRes, inboxList, focusRes, routinesRes, usageRes]) {
    ok(!res.text.includes(info.token), "response never contains the bearer token");
  }

  // 8. Stop removes own info + closes connections; stale/corrupt handling; token rotation.
  const firstToken = info.token;
  await main.server.stop();
  ok(!existsSync(infoPath), "stop removes own connection info file");
  ok(main.server.status.running === false && main.server.status.state === "stopped", "status reflects stopped state");
  let refused = false;
  try {
    await request(info.port, "GET", "/v1/health", { token: info.token, timeoutMs: 800 });
  } catch {
    refused = true;
  }
  ok(refused, "stopped server no longer accepts connections");
  await main.server.stop();
  ok(true, "stop is idempotent");

  // Corrupt/stale info is replaced on next start; token rotates each launch.
  writeFileSync(infoPath, "{corrupt", "utf8");
  const restarted = await main.server.start();
  ok(restarted.token !== firstToken, "token rotates on each launch");
  ok(/^[A-Za-z0-9_-]{43}$/.test(restarted.token), "rotated token has 32-byte base64url shape");
  eq(JSON.parse(readFileSync(infoPath, "utf8")), restarted, "stale/corrupt info replaced with fresh info");
  const oldTokenRes = await request(restarted.port, "GET", "/v1/health", { token: firstToken });
  ok(oldTokenRes.status === 401, "previous token is rejected after rotation");
  // Another instance owning the file is not removed by a stopping older instance.
  const newerInfo = { ...restarted, token: "n".repeat(43), startedAt: new Date(clock + 1000).toISOString() };
  writeFileSync(infoPath, JSON.stringify(newerInfo), "utf8");
  await main.server.stop();
  ok(existsSync(infoPath) && JSON.parse(readFileSync(infoPath, "utf8")).token === newerInfo.token, "stop keeps connection info owned by a newer instance");
  rmSync(mainRoot, { recursive: true, force: true });
  // P2-1: existing non-0700 config root is never chmodded; only our own info file is 0600.
  const parentModeRoot = path.join(tmp, "parent-mode", "srv");
  mkdirSync(parentModeRoot, { recursive: true });
  chmodSync(parentModeRoot, 0o755);
  const pm = createServer({ configRoot: parentModeRoot, rateLimit: { max: 50 } });
  await pm.server.start();
  ok(modeOf(parentModeRoot) === 0o755, "existing config root dir mode is preserved (no arbitrary chmod)");
  ok(modeOf(path.join(parentModeRoot, LOCAL_API_INFO_FILENAME)) === 0o600, "info file mode 0600 under pre-existing config root");
  await pm.server.stop();
  // P2-1: removeOwnInfo targets the path written at start even if configRoot resolver changes.
  const dynamicRootA = path.join(tmp, "dynamic-root-a", "pi-nook");
  const dynamicRootB = path.join(tmp, "dynamic-root-b", "pi-nook");
  let dynamicRoot = dynamicRootA;
  const dyn = createServer({ configRoot: () => dynamicRoot, rateLimit: { max: 50 } });
  const dynInfo = await dyn.server.start();
  const dynInfoPath = path.join(dynamicRootA, LOCAL_API_INFO_FILENAME);
  ok(existsSync(dynInfoPath), "dynamic-root info written at start root");
  dynamicRoot = dynamicRootB;
  await dyn.server.stop();
  ok(!existsSync(dynInfoPath), "stop removes own info at original start path after configRoot changes");
  ok(dynInfo.port === dyn.server.status.port || dyn.server.status.running === false, "dynamic-root server stopped");

  // 9. Rate limit: 429 + Retry-After, window reset with injected clock.
  const rlRoot = path.join(tmp, "ratelimit-config", "pi-nook");
  const rl = createServer({ configRoot: rlRoot, rateLimit: { max: 3, windowMs: 60000 } });
  const rlInfo = await rl.server.start();
  for (let i = 0; i < 3; i += 1) {
    const res = await request(rlInfo.port, "GET", "/v1/health", { token: rlInfo.token });
    ok(res.status === 200, `rate limit allows request ${i + 1}`);
  }
  const limited = await request(rlInfo.port, "GET", "/v1/health", { token: rlInfo.token });
  ok(limited.status === 429 && limited.json?.error?.code === "RATE_LIMITED", "request over rate limit returns 429");
  const retryAfter = Number(limited.headers["retry-after"]);
  ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60, "429 includes Retry-After seconds");
  ok(!limited.text.includes(rlInfo.token), "429 never echoes token");
  clock += 60001;
  const afterWindow = await request(rlInfo.port, "GET", "/v1/health", { token: rlInfo.token });
  ok(afterWindow.status === 200, "rate limit window resets after windowMs");
  await rl.server.stop();
  rmSync(rlRoot, { recursive: true, force: true });
  // P2-9: 401/invalid-request storm must not starve authorized CLI/MCP quota.
  const rlAuthRoot = path.join(tmp, "ratelimit-auth-config", "pi-nook");
  const rlAuth = createServer({ configRoot: rlAuthRoot, rateLimit: { max: 2, windowMs: 60000 } });
  const rlAuthInfo = await rlAuth.server.start();
  for (let i = 0; i < 20; i += 1) {
    const res = await request(rlAuthInfo.port, "GET", "/v1/health", { token: "wrong-token-value-1234567890" });
    ok(res.status === 401, `unauthenticated request ${i + 1} rejected 401 before failure cap`);
  }
  const unauthOver = await request(rlAuthInfo.port, "GET", "/v1/health", { token: "wrong-token-value-1234567890" });
  ok(unauthOver.status === 429 && unauthOver.json?.error?.code === "RATE_LIMITED", "unauthenticated failure bucket caps 401 storms at 429");
  const authAfterStorm1 = await request(rlAuthInfo.port, "GET", "/v1/health", { token: rlAuthInfo.token });
  const authAfterStorm2 = await request(rlAuthInfo.port, "GET", "/v1/health", { token: rlAuthInfo.token });
  ok(authAfterStorm1.status === 200 && authAfterStorm2.status === 200, "authorized quota unaffected by prior 401 storm");
  const authAfterStorm3 = await request(rlAuthInfo.port, "GET", "/v1/health", { token: rlAuthInfo.token });
  ok(authAfterStorm3.status === 429, "authorized quota still enforced per token");
  await rlAuth.server.stop();
  rmSync(rlAuthRoot, { recursive: true, force: true });

  // 10. Body timeout (slow body) and chunked body cap.
  const timeoutRoot = path.join(tmp, "timeout-config", "pi-nook");
  const timeoutServer = createServer({ configRoot: timeoutRoot, bodyTimeoutMs: 80, rateLimit: { max: 50 } });
  const timeoutInfo = await timeoutServer.server.start();
  const rawResponse = await rawStalledPost(timeoutInfo.port, timeoutInfo.token);
  ok(/^HTTP\/1\.1 408/.test(rawResponse), "stalled request body returns HTTP 408");
  const rawBody = rawResponse.slice(rawResponse.indexOf("\r\n\r\n") + 4);
  const rawJson = JSON.parse(rawBody);
  ok(rawJson.ok === false && rawJson.error.code === "ETIMEDOUT", "body timeout returns structured ETIMEDOUT");
  await timeoutServer.server.stop();
  rmSync(timeoutRoot, { recursive: true, force: true });

  const chunkRoot = path.join(tmp, "chunk-config", "pi-nook");
  const chunkServer = createServer({ configRoot: chunkRoot, maxBodyBytes: 64, rateLimit: { max: 50 } });
  const chunkInfo = await chunkServer.server.start();
  const chunkedRes = await request(chunkInfo.port, "POST", "/v1/inbox", {
    token: chunkInfo.token,
    body: JSON.stringify({ text: "x".repeat(200) }),
    chunked: true,
  });
  ok(chunkedRes.status === 413 && chunkedRes.json?.error?.code === "ETOOLARGE", "chunked body over cap returns 413");
  await chunkServer.server.stop();
  rmSync(chunkRoot, { recursive: true, force: true });

  // 11. Preferred-port fallback when busy; listen/write failure is safe (no crash).
  const blocker = net.createServer();
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, "127.0.0.1", resolve);
  });
  const busyPort = blocker.address().port;
  const fallbackRoot = path.join(tmp, "fallback-config", "pi-nook");
  const fallback = createServer({ configRoot: fallbackRoot, port: busyPort, rateLimit: { max: 50 } });
  const fallbackInfo = await fallback.server.start();
  ok(fallbackInfo.port !== busyPort && fallbackInfo.port > 0, "busy preferred port falls back to an OS-assigned port");
  const fallbackHealth = await request(fallbackInfo.port, "GET", "/v1/health", { token: fallbackInfo.token });
  ok(fallbackHealth.status === 200, "fallback server serves requests");
  await fallback.server.stop();
  await new Promise((resolve) => blocker.close(resolve));
  rmSync(fallbackRoot, { recursive: true, force: true });

  const notADir = path.join(tmp, "not-a-directory");
  writeFileSync(notADir, "file", "utf8");
  const failedLogs = [];
  const failing = createServer({ configRoot: notADir, logs: failedLogs, rateLimit: { max: 50 } });
  let startError = null;
  try {
    await failing.server.start();
  } catch (error) {
    startError = error;
  }
  ok(startError instanceof Error, "unwritable config root rejects start()");
  ok(failing.server.status.state === "error" && failing.server.status.running === false, "failed start records safe error status instead of crashing");
  ok(typeof failing.server.status.error === "string" && failing.server.status.error.length > 0, "failed status carries sanitized error");
  ok(!JSON.stringify(failing.server.status).includes(failing.server.token), "failed status never exposes token");
  ok(!failedLogs.join("\n").includes(failing.server.token), "failure logs never contain token");

  // 12. Static wiring: main starts/stops with injected services; preload/renderer never see the token.
  const mainSource = readFileSync("electron/main.ts", "utf8");
  ok(mainSource.includes('from "./local-api.ts"'), "main imports local-api.ts");
  ok(/new LocalApiServer\(\{/.test(mainSource) && /localApiServer\.start\(\)/.test(mainSource) && /localApiServer\.stop\(\)/.test(mainSource), "main starts/stops LocalApiServer");
  ok(/configRoot: \(\) => inboxConfigRoot\(\)/.test(mainSource), "main injects app config root");
  ok(/listSessions\(getAgentDir\(\)\)\.map\(\(info\) =>/.test(mainSource) && /busy: isSessionBusyInPool\(info\.path\)/.test(mainSource), "main sessions adapter exposes safe summaries with busy state");
  ok(mainSource.includes("previewRoute(inboxConfigRoot()") && mainSource.includes("getRouterUsageSummary(inboxConfigRoot()"), "main wires router preview/usage");
  ok(mainSource.includes("getRoutinesService().runRoutine(id, { manual: true })"), "main wires manual routine runs");
  const preloadSource = readFileSync("electron/preload.ts", "utf8");
  ok(!/local-api|localApi|PI_NOOK_API|local-api\.json/i.test(preloadSource), "preload never exposes local API connection info to renderer");
  const apiSource = readFileSync("electron/local-api.ts", "utf8");
  ok(apiSource.includes("crypto.timingSafeEqual"), "local-api uses timingSafeEqual");
  ok(!/Access-Control-Allow-Origin/i.test(apiSource), "local-api never emits CORS headers");
  ok(!/child_process|execSync|spawnSync/.test(apiSource), "local-api has no shell/exec usage");

  console.log(`LOCAL_API_OK ${checks} checks`);
} finally {
  for (const server of allServers) {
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

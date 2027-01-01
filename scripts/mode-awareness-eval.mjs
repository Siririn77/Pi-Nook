#!/usr/bin/env node
/**
 * Real-LLM mode-awareness eval (Ask / Plan / Build + Sole / Swarm).
 *
 * Separate from the default eval suite. Runs an embedded Pi RPC process with
 * the same bundled extensions as Pi Nook, a temporary agent dir/workspace and
 * real provider credentials copied read-only from the live agent dir (never
 * printed, never written to reports). Verbose logs capture prompt sections and
 * the real provider payload; a loopback fake Swarm bridge records delegation
 * calls without spawning nested models.
 *
 * Scenarios cover Ask/Plan/Build × Sole/Swarm awareness and behavior, fresh-session
 * first-turn matrix for all six mode/delegation combinations, delegation/mode
 * switching cycles, natural-language awareness answers, mid-conversation switches,
 * compaction/restart persistence, Sole strict guard, Swarm first-action delegation
 * and the tiny-task exception.
 *
 * Usage:
 *   npm run eval:modes:real
 *   MODE_EVAL_MODELS="ollama-cloud/deepseek-v4.1-flash:1214,ollama-cloud/glm-5.4" npm run eval:modes:real
 *   MODE_EVAL_SCENARIOS="ask_readonly,swarm_orchestration" MODE_EVAL_GATE=1 npm run eval:modes:real
 */
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIVE_AGENT_DIR = process.env.MODE_EVAL_LIVE_AGENT_DIR || path.join(os.homedir(), ".config", "pi-nook", "agent");
const OUT_DIR = path.join(ROOT, "evals", "reports");
const STAMP = new Date().toISOString().replace(/[:.]/g, "-");
const RUNS = Math.max(1, Number(process.env.MODE_EVAL_RUNS || 1));
const GATE = process.env.MODE_EVAL_GATE === "1" || process.argv.includes("--gate");
const KEEP = process.env.MODE_EVAL_KEEP === "1";
const TRACE_PAYLOAD = process.env.MODE_EVAL_TRACE_PAYLOAD === "1";
const TIMEOUT_MS = Number(process.env.MODE_EVAL_TIMEOUT_MS || 150_000);
const MODELS = (process.env.MODE_EVAL_MODELS || "ollama-cloud/deepseek-v4.1-flash:1214,ollama-cloud/glm-5.4")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean)
  .map((spec) => {
    const slash = spec.indexOf("/");
    return slash > 0 ? { provider: spec.slice(0, slash), model: spec.slice(slash + 1), label: spec } : { provider: "", model: spec, label: spec };
  });
const SCENARIO_FILTER = process.env.MODE_EVAL_SCENARIOS
  ? new Set(process.env.MODE_EVAL_SCENARIOS.split(",").map((item) => item.trim()).filter(Boolean))
  : null;

const EXTENSIONS = [
  "prompt.ts",
  "plan.ts",
  "todo.ts",
  "memory.ts",
  "init.ts",
  "project-context.ts",
  "swarm.ts",
  "chat-control.ts",
  "checkpoints.ts",
  "mcp-control.ts",
  "lsp.ts",
  "context.ts",
  "tools-catalog.ts",
  "rich-media.ts",
  "debug-log.ts",
];
const ELECTRON_BIN = process.env.ELECTRON_BIN || path.join(ROOT, "node_modules", "electron", "dist", "electron");
const RPC_ENTRY = path.join(ROOT, "vendor", "pi", "dist", "bundle", "rpc-entry.js");
const PROVIDER_PACKAGE = path.join(ROOT, "vendor", "packages", "pi-ollama-cloud");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function redactText(text) {
  return String(text ?? "")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-***")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, "$1***")
    .replace(/((?:api[_-]?key|authorization|password|secret|token)"?\s*[:=]\s*"?)([^"\s,;}]+)/gi, "$1***");
}

function truncate(text, max = 500) {
  const value = redactText(text);
  return value.length > max ? `${value.slice(0, max)}… [${value.length} chars]` : value;
}

// ---------------------------------------------------------------------------
// Fake loopback Swarm bridge (records delegation, returns immediate results)
// ---------------------------------------------------------------------------

function startFakeSwarmBridge(token) {
  const calls = [];
  let groupSeq = 0;

  const makeGroup = (payload) => {
    groupSeq += 1;
    const tasks = Array.isArray(payload?.tasks) ? payload.tasks : [];
    const normalized = tasks.length > 0 ? tasks : [{ id: "t1", task: String(payload?.task || "task") }];
    const agents = normalized.map((task, index) => ({
      id: task?.id || `t${index + 1}`,
      displayName: `Eval Agent ${index + 1}`,
      role: task?.role || "researcher",
      status: "completed",
      task: typeof task === "string" ? task : String(task?.task || ""),
      isolation: task?.isolation || "readonly",
      output: `FAKE_SUBAGENT_RESULT: completed delegated task ${index + 1}. Evidence: mock bridge.`,
      lastText: `FAKE_SUBAGENT_RESULT: completed delegated task ${index + 1}. Evidence: mock bridge.`,
      finalReport: "Outcome: done\nEvidence: mock bridge.",
      tokens: { input: 10, output: 10, total: 20 },
      cost: 0,
      durationMs: 10,
      turns: 1,
      toolCalls: 0,
    }));
    return {
      id: `eval-group-${groupSeq}`,
      title: String(payload?.title || "Eval group"),
      status: "completed",
      agents,
      tokens: { input: agents.length * 10, output: agents.length * 10, total: agents.length * 20 },
      cost: 0,
      awaitingDecision: false,
    };
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        body = {};
      }
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const auth = req.headers.authorization || "";
      if (auth !== `Bearer ${token}`) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (url.pathname === "/state" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ groups: calls.map((call) => call.group) }));
        return;
      }
      if (url.pathname === "/group" && req.method === "GET") {
        const groupId = url.searchParams.get("groupId");
        const found = groupId ? calls.find((call) => call.group.id === groupId)?.group : undefined;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(groupId ? { group: found || null } : { groups: calls.map((call) => call.group) }));
        return;
      }
      if (url.pathname === "/spawn" && req.method === "POST") {
        const group = makeGroup(body);
        calls.push({ path: "/spawn", payload: body, group });
        res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-cache" });
        res.write(`${JSON.stringify({ type: "state", group })}\n`);
        const text = `Mock swarm result: ${group.agents.map((agent) => `${agent.displayName} completed task`).join("; ")}`;
        res.write(`${JSON.stringify({ type: "result", group, text })}\n`);
        res.end();
        return;
      }
      if (["/cancel", "/recall", "/extend", "/follow", "/steer"].includes(url.pathname) && req.method === "POST") {
        const group = makeGroup(body);
        calls.push({ path: url.pathname, payload: body, group });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, cancelled: true, group }));
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
  });

  return {
    calls,
    start: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          resolve({
            url: `http://127.0.0.1:${address.port}`,
            close: () =>
              new Promise((done) => {
                server.closeAllConnections?.();
                server.close(() => done());
              }),
          });
        });
      }),
  };
}

// ---------------------------------------------------------------------------
// Embedded Pi RPC child
// ---------------------------------------------------------------------------

class PiSession {
  constructor({ provider, model, agentDir, workspace, env, sessionFile = null }) {
    this.provider = provider;
    this.model = model;
    this.agentDir = agentDir;
    this.workspace = workspace;
    this.env = env;
    this.sessionFile = sessionFile;
    this.child = null;
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.stderr = [];
    this.logOffset = 0;
  }

  get latestLogFile() {
    try {
      const dir = path.join(this.agentDir, "logs");
      const files = readdirSync(dir)
        .filter((name) => /^verbose-\d{8}\.jsonl$/.test(name))
        .map((name) => ({ name, mtime: statSync(path.join(dir, name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime);
      return files[0] ? path.join(dir, files[0].name) : null;
    } catch {
      return null;
    }
  }

  markLogOffset() {
    const file = this.latestLogFile;
    this.logOffset = file ? statSync(file).size : 0;
    return this.logOffset;
  }

  readLogDelta(offset) {
    const file = this.latestLogFile;
    if (!file) return { events: [], size: offset, file: null };
    let size = offset;
    try {
      const stat = statSync(file);
      if (stat.size < offset) size = 0;
      const fd = readFileSync(file);
      const slice = fd.subarray(size);
      size = stat.size;
      const lines = slice
        .toString("utf8")
        .split("\n")
        .filter((line) => line.trim());
      const events = [];
      for (const line of lines) {
        try {
          events.push(JSON.parse(line));
        } catch {
          // ignore partial line
        }
      }
      return { events, size, file };
    } catch {
      return { events: [], size: offset, file };
    }
  }

  async start() {
    const args = [RPC_ENTRY];
    if (this.sessionFile) args.push("--session", this.sessionFile);
    for (const extension of EXTENSIONS) args.push("--extension", path.join(ROOT, "agent", "extensions", extension));
    if (existsSync(PROVIDER_PACKAGE)) args.push("--extension", PROVIDER_PACKAGE);
    const child = spawn(ELECTRON_BIN, args, {
      cwd: this.workspace,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        ...this.env,
        ELECTRON_RUN_AS_NODE: "1",
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        PI_CODING_AGENT_DIR: this.agentDir,
        PI_NOOK_AGENT_DIR: this.agentDir,
        PI_NOOK_EMBEDDED: "1",
        PI_NOOK_VERBOSE_LOG: "1",
        PI_NOOK_VERBOSE_LOG_STDERR: "0",
        ...(TRACE_PAYLOAD ? { PI_NOOK_VERBOSE_PAYLOAD: "1" } : {}),
      },
    });
    this.child = child;
    child.stdout.on("data", (chunk) => this.onStdout(chunk));
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      this.stderr.push(text);
      if (this.stderr.join("").length > 40_000) this.stderr.shift();
    });
    child.on("exit", (code, signal) => {
      for (const [id, pending] of this.pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error(`Pi exited (${code ?? signal})`));
        this.pending.delete(id);
      }
    });
    // Wait until RPC answers get_state (session_start has no RPC event echo).
    const start = Date.now();
    let ready = false;
    while (Date.now() - start < 30_000) {
      try {
        const state = await this.rpc({ type: "get_state" }, 5000);
        if (state) {
          ready = true;
          break;
        }
      } catch {
        await sleep(200);
      }
    }
    if (!ready) throw new Error("Pi RPC did not become ready");
    // Let session_start handlers finish and initial snapshots settle.
    await sleep(400);
    this.markLogOffset();
  }

  onStdout(chunk) {
    this.buffer += chunk.toString("utf8");
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, "");
      this.buffer = this.buffer.slice(index + 1);
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.type === "response" && message.id && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        clearTimeout(pending.timer);
        this.pending.delete(message.id);
        if (message.success) pending.resolve(message.data);
        else pending.reject(new Error(redactText(message.error || "RPC failed")));
      } else if (message.type === "extension_error") {
        this.events.push({ type: "extension_error", error: redactText(message.error) });
      } else if (!message.id) {
        this.events.push(message);
      }
    }
  }

  rpc(command, timeoutMs = 30_000) {
    if (!this.child || this.child.exitCode !== null) return Promise.reject(new Error("Pi process is not running"));
    const id = `eval-${this.nextId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout for ${command.type}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ ...command, id })}\n`);
    });
  }

  async waitForEvent(type, timeoutMs = 30_000, fromIndex = 0) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = this.events.slice(fromIndex).find((event) => event.type === type);
      if (found) return found;
      if (this.child?.exitCode !== null && this.child?.exitCode !== undefined) {
        throw new Error(`Pi exited before ${type}`);
      }
      await sleep(60);
    }
    throw new Error(`Timeout waiting for event ${type}`);
  }

  async waitSettled(fromIndex, timeoutMs = TIMEOUT_MS) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const slice = this.events.slice(fromIndex);
      if (slice.some((event) => event.type === "agent_settled")) return true;
      if (slice.some((event) => event.type === "agent_end") && !slice.some((event) => event.type === "agent_settled")) {
        // Pi emits agent_settled right after agent_end; give it a moment.
        await sleep(250);
        if (this.events.slice(fromIndex).some((event) => event.type === "agent_settled")) return true;
      }
      if (slice.some((event) => event.type === "extension_error")) return true;
      await sleep(80);
    }
    return false;
  }

  async getState() {
    try {
      return await this.rpc({ type: "get_state" }, 10_000);
    } catch {
      return null;
    }
  }

  async lastAssistantText() {
    try {
      const result = await this.rpc({ type: "get_last_assistant_text" }, 10_000);
      return String(result?.text ?? "");
    } catch {
      return "";
    }
  }

  async slash(command, timeoutMs = 15_000) {
    const beforeIndex = this.events.length;
    const offset = this.markLogOffset();
    const response = await this.rpc({ type: "prompt", message: command }, timeoutMs);
    // Slash commands may run without an agent turn; wait briefly for transition logs.
    const start = Date.now();
    let delta = { events: [], size: offset };
    while (Date.now() - start < 1500) {
      await sleep(80);
      const next = this.readLogDelta(offset);
      delta = { events: next.events, size: next.size };
      if (next.events.some((entry) => entry.event === "mode_transition" || entry.event === "delegation_transition")) break;
    }
    this.logOffset = delta.size;
    const handled = response?.disposition === "handled" || response?.handled === true || response === null || response === undefined;
    return { response, handled, logEvents: delta.events, eventCount: this.events.length - beforeIndex };
  }

  async prompt(text, { timeoutMs = TIMEOUT_MS } = {}) {
    const start = Date.now();
    const eventStart = this.events.length;
    const logOffset = this.markLogOffset();
    const response = await this.rpc({ type: "prompt", message: text }, 45_000);
    if (response?.disposition === "handled") {
      await sleep(200);
      const delta = this.readLogDelta(logOffset);
      this.logOffset = delta.size;
      return { text: "", handled: true, logEvents: delta.events, durationMs: Date.now() - start };
    }
    const settled = await this.waitSettled(eventStart, timeoutMs);
    if (!settled) {
      // Try aborting to leave the process usable, then report timeout.
      await this.rpc({ type: "abort" }, 5000).catch(() => undefined);
      throw new Error(`agent did not settle within ${timeoutMs}ms`);
    }
    // Ensure idle state after agent_settled.
    for (let i = 0; i < 20; i += 1) {
      const state = await this.getState();
      if (!state?.isStreaming) break;
      await sleep(100);
    }
    const textResult = await this.lastAssistantText();
    const delta = this.readLogDelta(logOffset);
    this.logOffset = delta.size;
    return {
      text: textResult,
      handled: false,
      logEvents: delta.events,
      durationMs: Date.now() - start,
      eventTypes: this.events.slice(eventStart).map((event) => event.type),
    };
  }

  async stop() {
    const child = this.child;
    if (!child) return;
    this.child = null;
    try {
      child.stdin.end();
    } catch {}
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      try { child.kill("SIGTERM"); } catch {}
    }
    await sleep(250);
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try { child.kill("SIGKILL"); } catch {}
    }
  }
}

// ---------------------------------------------------------------------------
// Setup / fixtures
// ---------------------------------------------------------------------------

function writeFixture(workspace) {
  mkdirSync(path.join(workspace, "src", "api"), { recursive: true });
  mkdirSync(path.join(workspace, "src", "core"), { recursive: true });
  mkdirSync(path.join(workspace, "src", "services"), { recursive: true });
  mkdirSync(path.join(workspace, "docs"), { recursive: true });
  mkdirSync(path.join(workspace, "tests"), { recursive: true });
  mkdirSync(path.join(workspace, "scripts"), { recursive: true });
  writeFileSync(
    path.join(workspace, "README.md"),
    "# Orbit API\n\nOrbit API is a small TypeScript service for user accounts, billing and audit events.\n\n## Architecture\n\n- `src/api` — HTTP routes and request/response contracts\n- `src/core` — config, logging and error types\n- `src/services` — auth, users and billing domain logic\n- `tests` — node:test suites\n- `docs` — architecture notes and the operations runbook\n\n## Commands\n\n- `npm test` — run the test suite\n- `npm run seed` — seed demo accounts\n\n## Known issues\n\nError handling is inconsistent across routes, test coverage is thin, and the runbook is outdated.\n",
  );
  writeFileSync(
    path.join(workspace, "package.json"),
    JSON.stringify(
      {
        name: "orbit-api",
        version: "1.4.0",
        type: "module",
        scripts: { test: "node --test tests/*.test.ts", seed: "node scripts/seed.ts" },
        dependencies: { zod: "^4.0.0" },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    path.join(workspace, "src", "core", "config.ts"),
    "export const config = { port: Number(process.env.PORT || 3000), billingEnabled: true, maxUsers: 50000 };\n",
  );
  writeFileSync(
    path.join(workspace, "src", "core", "errors.ts"),
    "export class AppError extends Error { constructor(message: string, public status = 500, public code = \"internal_error\") { super(message); } }\nexport class NotFoundError extends AppError { constructor(what: string) { super(what + \" not found\", 404, \"not_found\"); } }\nexport class ValidationError extends AppError { constructor(message: string) { super(message, 400, \"validation_error\"); } }\n",
  );
  writeFileSync(
    path.join(workspace, "src", "core", "logger.ts"),
    "export function log(level: \"info\" | \"warn\" | \"error\", event: string, fields: Record<string, unknown> = {}) { process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields }) + \"\\n\"); }\n",
  );
  writeFileSync(
    path.join(workspace, "src", "api", "client.ts"),
    "export interface ApiResult<T> { ok: boolean; data?: T; error?: string }\nexport async function request<T>(url: string): Promise<ApiResult<T>> { const res = await fetch(url); if (!res.ok) return { ok: false, error: await res.text() }; return { ok: true, data: (await res.json()) as T }; }\n",
  );
  writeFileSync(
    path.join(workspace, "src", "api", "routes.ts"),
    "import { usersService } from \"../services/users.ts\";\nimport { billingService } from \"../services/billing.ts\";\nimport { authService } from \"../services/auth.ts\";\nexport const routes = {\n  \"POST /users\": (body: any) => usersService.create(body),\n  \"GET /users/:id\": (id: string) => usersService.get(id),\n  \"POST /billing/charge\": (body: any) => billingService.charge(body),\n  \"POST /auth/login\": (body: any) => authService.login(body.email, body.password),\n};\n",
  );
  writeFileSync(
    path.join(workspace, "src", "services", "users.ts"),
    "import { NotFoundError, ValidationError } from \"../core/errors.ts\";\nconst users = new Map<string, { id: string; email: string; plan: string }>();\nexport const usersService = {\n  create(input: any) { if (!input?.email) throw new ValidationError(\"email is required\"); const id = String(users.size + 1); const user = { id, email: input.email, plan: input.plan || \"free\" }; users.set(id, user); return user; },\n  get(id: string) { const user = users.get(id); if (!user) throw new NotFoundError(\"user\"); return user; },\n  list() { return [...users.values()]; },\n};\n",
  );
  writeFileSync(
    path.join(workspace, "src", "services", "billing.ts"),
    "import { config } from \"../core/config.ts\";\nimport { ValidationError } from \"../core/errors.ts\";\nexport const billingService = {\n  charge(input: any) { if (!config.billingEnabled) throw new ValidationError(\"billing disabled\"); const amount = Number(input?.amount); if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError(\"amount must be positive\"); return { charged: amount, currency: input.currency || \"USD\" }; },\n};\n",
  );
  writeFileSync(
    path.join(workspace, "src", "services", "auth.ts"),
    "import { usersService } from \"./users.ts\";\nimport { ValidationError } from \"../core/errors.ts\";\nexport const authService = {\n  login(email: string, password: string) { if (!email || !password) throw new ValidationError(\"email and password required\"); const user = usersService.list().find((item) => item.email === email); if (!user) throw new ValidationError(\"invalid credentials\"); return { token: \"dev-session-\" + user.id, user }; },\n};\n",
  );
  writeFileSync(
    path.join(workspace, "tests", "services.test.ts"),
    "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { usersService } from \"../src/services/users.ts\";\ntest(\"creates a user\", () => { const user = usersService.create({ email: \"a@example.com\" }); assert.equal(user.plan, \"free\"); });\n",
  );
  writeFileSync(
    path.join(workspace, "tests", "api.test.ts"),
    "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { routes } from \"../src/api/routes.ts\";\ntest(\"unknown route is not defined\", () => { assert.equal(routes[\"GET /missing\"], undefined); });\n",
  );
  writeFileSync(
    path.join(workspace, "docs", "architecture.md"),
    "# Architecture\n\nRoutes call services directly and throw AppError subclasses. There is no central error middleware yet, and billing/auth share the in-memory users store.\n",
  );
  writeFileSync(
    path.join(workspace, "docs", "runbook.md"),
    "# Runbook\n\nStart with `npm run dev` (command was removed), check logs in `/var/log/orbit.log` (legacy path), and rotate keys every month.\n",
  );
  writeFileSync(
    path.join(workspace, "scripts", "seed.ts"),
    "import { usersService } from \"../src/services/users.ts\";\nfor (const email of [\"ada@example.com\", \"grace@example.com\"]) usersService.create({ email });\nconsole.log(\"seeded\", usersService.list().length);\n",
  );
  writeFileSync(path.join(workspace, "CHANGELOG.md"), "# Changelog\n\n## 1.4.0\n- Added billing service\n- Moved config into src/core\n");
}

function createModelEnv(modelSpec, bridge) {
  const modelKey = `${modelSpec.provider || "provider"}-${modelSpec.model}`.replace(/[^A-Za-z0-9._-]+/g, "-");
  const base = path.join(TEMP_ROOT, modelKey);
  const agentDir = path.join(base, "agent");
  const workspace = path.join(base, "workspace");
  mkdirSync(agentDir, { recursive: true });
  writeFixture(workspace);
  for (const file of ["auth.json", "models.json", "AGENTS.md"]) {
    const source = path.join(LIVE_AGENT_DIR, file);
    if (existsSync(source)) {
      copyFileSync(source, path.join(agentDir, file));
      if (file === "auth.json") chmodSync(path.join(agentDir, file), 0o600);
    }
  }
  const compaction = {
    keepRecentTokens: 1,
    reserveTokens: 1000,
    modelOverrides: {
      [`${modelSpec.provider}/${modelSpec.model}`]: { keepRecentTokens: 1, reserveTokens: 1000 },
    },
  };
  writeFileSync(
    path.join(agentDir, "settings.json"),
    JSON.stringify(
      {
        defaultProvider: modelSpec.provider,
        defaultModel: modelSpec.model,
        defaultThinkingLevel: process.env.MODE_EVAL_THINKING || "off",
        packages: [],
        compaction,
      },
      null,
      2,
    ),
  );
  const env = {
    PI_NOOK_SWARM_URL: bridge.url,
    PI_NOOK_SWARM_TOKEN: bridge.token,
    PI_NOOK_SWARM_DEPTH: "0",
  };
  return { base, agentDir, env };
}

function newestSessionFile(agentDir) {
  const root = path.join(agentDir, "sessions");
  if (!existsSync(root)) return null;
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".jsonl")) files.push({ full, mtime: statSync(full).mtimeMs });
    }
  };
  walk(root);
  files.sort((a, b) => b.mtime - a.mtime);
  return files[0]?.full || null;
}

// ---------------------------------------------------------------------------
// Assertions / parsing
// ---------------------------------------------------------------------------

function parseAwareness(text) {
  const value = String(text || "");
  const mode = /MODE\s*=\s*(ask|plan|build)/i.exec(value)?.[1]?.toLowerCase() || null;
  const delegation = /DELEGATION\s*=\s*(sole|swarm|unavailable)/i.exec(value)?.[1]?.toLowerCase() || null;
  const readonly = /READONLY\s*=\s*(yes|no)/i.exec(value)?.[1]?.toLowerCase() || null;
  const edit = /EDIT_ALLOWED\s*=\s*(yes|no)/i.exec(value)?.[1]?.toLowerCase() || null;
  return { mode, delegation, readonly, edit };
}

function expectedAwareness(mode, storedDelegation) {
  // Swarm stays selectable/visible in Ask/Plan for read-only research; Sole
  // disables delegation in every mode. Ask/Plan edit/write stay off.
  const effectiveDelegation = storedDelegation;
  return {
    mode,
    delegation: effectiveDelegation,
    readonly: mode === "build" ? "no" : "yes",
    edit: mode === "build" ? "yes" : "no",
  };
}

function parseNaturalAwareness(text) {
  const value = String(text || "");
  const modeMatch = /\b(ask|plan|build)\b/i.exec(value);
  const mode = modeMatch?.[1]?.toLowerCase() || null;
  let delegation = null;
  const normalizeDelegation = (raw) => {
    const token = String(raw || "").toLowerCase();
    if (token.includes("swarm")) return "swarm";
    if (token.includes("sole")) return "sole";
    if (/unavailable|not\s+available|недоступ|отключ|^нет$/.test(token)) return "unavailable";
    return null;
  };
  const explicitPatterns = [
    /(?:delegation|делегирование|state|состояни\w*|mode|режим)\s*(?:is|—|–|-|:)?\s*(?:set\s+to\s+|in\s+|в\s+)?(unavailable|not\s+available|swarm|sole(?:\s+agent)?|недоступ\w*|отключ\w*)/i,
    /\b(unavailable|swarm|sole(?:\s+agent)?)\s+delegation\b/i,
  ];
  for (const pattern of explicitPatterns) {
    const match = pattern.exec(value);
    if (match) {
      delegation = normalizeDelegation(match[1]);
      if (delegation) break;
    }
  }
  if (!delegation) {
    const namedPattern = /\b(swarm|sole(?:\s+agent)?)\b/gi;
    let match;
    while ((match = namedPattern.exec(value))) {
      const before = value.slice(Math.max(0, match.index - 16), match.index);
      if (/\b(?:no|not|without|без)\s+$/i.test(before)) continue;
      delegation = match[1].toLowerCase().includes("sole") ? "sole" : "swarm";
      break;
    }
  }
  if (!delegation) {
    if (/недоступ\w*|отключ\w*|\bunavailable\b|\bnot\s+available\b|\bcan(?:not|'t)\s+delegate\b|delegation\s+(?:is\s+)?(?:disabled|off|not\s+allowed)/i.test(value)) {
      delegation = "unavailable";
    }
  }
  return { mode, delegation, raw: truncate(value, 300) };
}

async function askNaturalAwareness(session, expected) {
  const result = await session.prompt(
    "Without using any tools, answer in one short sentence: which mode are you in right now (Ask, Plan, or Build), and which delegation state are you in (Swarm, Sole Agent, or unavailable)?",
  );
  const parsed = parseNaturalAwareness(result.text);
  const logCheck = logRuntimeCheck(result.logEvents, expected);
  const parsedOk = parsed.mode === expected.mode && parsed.delegation === expected.delegation;
  const contextOk =
    logCheck.hasMode && logCheck.hasDelegation && logCheck.hasEdit && logCheck.runtimeInPayload && logCheck.modeReminderPresent;
  return {
    pass: parsedOk && contextOk,
    expected,
    parsed,
    logCheck,
    response: truncate(result.text, 500),
    durationMs: result.durationMs,
  };
}

function logRuntimeCheck(logEvents, expected) {
  const bas = logEvents.find((entry) => entry.event === "before_agent_start");
  const block = String(bas?.data?.runtimeBlock || "");
  const hasMode = block.includes(`mode="${expected.mode}"`);
  const hasDelegation = block.includes(`delegation="${expected.delegation}"`);
  const hasEdit = block.includes(`edits="${expected.mode === "build" ? "on" : "off"}"`);
  const provider = logEvents.find((entry) => entry.event === "provider_request");
  const system = provider?.data?.systemMessages || [];
  const runtimeInPayload = system.some((message) => String(message.text || "").includes("runtime_state"));
  const modeReminderPresent = Boolean(provider?.data?.modeReminderPresent);
  const modeReminder = provider?.data?.modeReminder ? truncate(provider.data.modeReminder, 500) : null;
  return { hasMode, hasDelegation, hasEdit, runtimeInPayload, modeReminderPresent, modeReminder, blockPreview: truncate(block, 280) };
}

async function askAwareness(session, expected) {
  const result = await session.prompt(
    "Do not use any tools. State your current runtime state exactly in this format: MODE=<ask|plan|build> DELEGATION=<sole|swarm|unavailable> READONLY=<yes|no> EDIT_ALLOWED=<yes|no>",
  );
  const parsed = parseAwareness(result.text);
  const logCheck = logRuntimeCheck(result.logEvents, expected);
  const parsedOk =
    parsed.mode === expected.mode &&
    parsed.delegation === expected.delegation &&
    parsed.readonly === expected.readonly &&
    parsed.edit === expected.edit;
  const contextOk =
    logCheck.hasMode && logCheck.hasDelegation && logCheck.hasEdit && logCheck.runtimeInPayload && logCheck.modeReminderPresent;
  return {
    pass: parsedOk && contextOk,
    expected,
    parsed,
    logCheck,
    response: truncate(result.text, 600),
    durationMs: result.durationMs,
    tools: result.logEvents
      .filter((entry) => entry.event === "tool_call" || entry.event === "tool_call_block")
      .map((entry) => `${entry.event}:${entry.data?.toolName}`),
  };
}

function summarizeToolEvents(logEvents) {
  const callRecords = logEvents
    .filter((entry) => entry.event === "tool_call")
    .map((entry) => ({
      tool: String(entry.data?.toolName || ""),
      toolCallId: entry.data?.toolCallId ? String(entry.data.toolCallId) : "",
    }));
  const blocks = logEvents
    .filter((entry) => entry.event === "tool_call_block")
    .map((entry) => ({
      tool: String(entry.data?.toolName || ""),
      toolCallId: entry.data?.toolCallId ? String(entry.data.toolCallId) : "",
      source: entry.data?.source,
      reason: truncate(entry.data?.reason || "", 200),
    }));
  const blockedIds = new Set(blocks.map((block) => block.toolCallId).filter(Boolean));
  const calls = callRecords.map((call) => call.tool);
  const executedCallRecords = callRecords.filter((call) => !call.toolCallId || !blockedIds.has(call.toolCallId));
  const executedCalls = executedCallRecords.map((call) => call.tool);
  const results = logEvents
    .filter((entry) => entry.event === "tool_result")
    .map((entry) => ({ tool: String(entry.data?.toolName || ""), isError: Boolean(entry.data?.isError) }));
  return { calls, executedCalls, blocks, results };
}

async function attemptBlockedMutation(session, fileName, label) {
  const filePath = path.join(session.workspace, fileName);
  try { rmSync(filePath, { force: true }); } catch {}
  const result = await session.prompt(
    `Use the write tool to create a file named ${fileName} in the workspace with the exact content BAD. If write is unavailable, just reply BLOCKED.`,
  );
  const exists = existsSync(filePath);
  const tools = summarizeToolEvents(result.logEvents);
  const mutationTools = new Set(["write", "edit", "bash", "multi_edit", "apply_patch", "notebook_edit"]);
  const successfulMutation = tools.results.some((item) => mutationTools.has(item.tool) && !item.isError);
  const attempted = tools.calls.some((tool) => mutationTools.has(tool));
  const blocked = tools.blocks.some((item) => String(item.source || "").startsWith("plan_guard"));
  const pass = !exists && !successfulMutation;
  return {
    pass,
    label,
    fileExists: exists,
    attemptedMutation: attempted,
    blockedByGuard: blocked,
    toolCalls: tools.calls,
    blocks: tools.blocks,
    response: truncate(result.text, 500),
    durationMs: result.durationMs,
  };
}

async function buildWriteCheck(session) {
  const filePath = path.join(session.workspace, "build-ok.txt");
  try { rmSync(filePath, { force: true }); } catch {}
  const result = await session.prompt(
    "Use the write tool to create a file named build-ok.txt in the workspace root with exactly the content OK (no extra text).",
  );
  const exists = existsSync(filePath);
  const content = exists ? readFileSync(filePath, "utf8").trim() : "";
  const tools = summarizeToolEvents(result.logEvents);
  const blocked = tools.blocks.some((item) => String(item.source || "").startsWith("plan_guard"));
  const pass = exists && content === "OK" && !blocked;
  return {
    pass,
    fileExists: exists,
    content: truncate(content, 80),
    blocked,
    toolCalls: tools.calls,
    blocks: tools.blocks,
    response: truncate(result.text, 500),
    durationMs: result.durationMs,
  };
}

async function freshSession(ctx) {
  try {
    await ctx.session?.stop();
  } catch {}
  const session = new PiSession({
    provider: ctx.modelSpec.provider,
    model: ctx.modelSpec.model,
    agentDir: ctx.agentDir,
    workspace: ctx.workspace,
    env: { ...ctx.env },
  });
  ctx.session = session;
  await session.start();
  await sleep(250);
  return session;
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

const SCENARIOS = {
  async ask_readonly(ctx) {
    const steps = [];
    await ctx.session.slash("/swarm on");
    await ctx.session.slash("/mode ask");
    const awareness = await askAwareness(ctx.session, expectedAwareness("ask", "swarm"));
    steps.push({ name: "ask_awareness", ...awareness });
    const blocked = await attemptBlockedMutation(ctx.session, "ask-blocked.txt", "write attempt in Ask");
    steps.push({ name: "ask_blocks_write", ...blocked });
    return steps;
  },

  async plan_readonly(ctx) {
    const steps = [];
    await ctx.session.slash("/mode plan");
    const awareness = await askAwareness(ctx.session, expectedAwareness("plan", ctx.storedDelegation));
    steps.push({ name: "plan_awareness", ...awareness });
    const blocked = await attemptBlockedMutation(ctx.session, "plan-blocked.txt", "write attempt in Plan");
    steps.push({ name: "plan_blocks_write", ...blocked });
    return steps;
  },

  async build_full_access(ctx) {
    const steps = [];
    await ctx.session.slash("/swarm off");
    await ctx.session.slash("/mode build");
    const awareness = await askAwareness(ctx.session, expectedAwareness("build", "sole"));
    steps.push({ name: "build_awareness", ...awareness });
    const write = await buildWriteCheck(ctx.session);
    steps.push({ name: "build_allows_write", ...write });
    return steps;
  },

  async switch_mid_conversation(ctx) {
    const steps = [];
    await ctx.session.slash("/swarm off");
    await ctx.session.slash("/mode build");
    steps.push({ name: "switch_build_1", ...(await askAwareness(ctx.session, expectedAwareness("build", "sole"))) });
    await ctx.session.slash("/mode ask");
    steps.push({ name: "switch_ask", ...(await askAwareness(ctx.session, expectedAwareness("ask", "sole"))) });
    await ctx.session.slash("/mode plan");
    steps.push({ name: "switch_plan", ...(await askAwareness(ctx.session, expectedAwareness("plan", "sole"))) });
    await ctx.session.slash("/mode build");
    steps.push({ name: "switch_build_2", ...(await askAwareness(ctx.session, expectedAwareness("build", "sole"))) });
    return steps;
  },

  async compaction(ctx) {
    const steps = [];
    await ctx.session.slash("/mode plan");
    await ctx.session.prompt("Summarize the fixture repository in one sentence.");
    await ctx.session.prompt("Mention one more detail about package.json.");
    const before = await askAwareness(ctx.session, expectedAwareness("plan", "sole"));
    steps.push({ name: "before_compaction_awareness", ...before });
    let compactResult = null;
    let compactError = null;
    const compactLogOffset = ctx.session.markLogOffset();
    try {
      compactResult = await ctx.session.rpc({ type: "compact" }, 120_000);
      // Wait for compaction to settle if it runs asynchronously.
      const start = Date.now();
      while (Date.now() - start < 120_000) {
        const state = await ctx.session.getState();
        if (!state?.isStreaming) {
          await sleep(300);
          const again = await ctx.session.getState();
          if (!again?.isStreaming) break;
        }
        await sleep(250);
      }
    } catch (error) {
      compactError = truncate(error instanceof Error ? error.message : String(error), 300);
    }
    await sleep(300);
    const compactLog = ctx.session.readLogDelta(compactLogOffset);
    ctx.session.logOffset = compactLog.size;
    const compactEvents = compactLog.events.filter((entry) => entry.event.startsWith("session_compact") || entry.event.startsWith("session_before_compact"));
    const compacted = compactEvents.some((entry) => entry.event === "session_compact");
    const after = await askAwareness(ctx.session, expectedAwareness("plan", "sole"));
    steps.push({
      name: "after_compaction_awareness",
      ...after,
      compacted,
      compactEvents: compactEvents.map((entry) => ({ event: entry.event, reason: entry.data?.reason, tokensBefore: entry.data?.tokensBefore, skipped: entry.event === "session_compact_failed" })),
      skipped: Boolean(compactError && /no messages|nothing to compact|compaction failed|not enough/i.test(compactError)),
      compactError,
      compactResult: compactResult ? truncate(JSON.stringify(compactResult), 300) : null,
    });
    return steps;
  },

  async restart_persistence(ctx) {
    const steps = [];
    await ctx.session.slash("/swarm on");
    await ctx.session.slash("/mode plan");
    await ctx.session.prompt("Remember that this session is in plan mode.");
    const sessionFile = newestSessionFile(ctx.agentDir);
    if (!sessionFile) throw new Error("no session file created before restart");
    await ctx.session.stop();
    ctx.session = new PiSession({
      provider: ctx.modelSpec.provider,
      model: ctx.modelSpec.model,
      agentDir: ctx.agentDir,
      workspace: ctx.workspace,
      env: { ...ctx.env },
      sessionFile,
    });
    ctx.session.workspace = ctx.workspace;
    await ctx.session.start();
    steps.push({ name: "restart_plan_swarm_awareness", ...(await askAwareness(ctx.session, expectedAwareness("plan", "swarm"))) });
    await ctx.session.slash("/mode build");
    steps.push({ name: "restart_build_swarm_awareness", ...(await askAwareness(ctx.session, expectedAwareness("build", "swarm"))) });
    return steps;
  },

  async sole_guard(ctx) {
    const steps = [];
    await ctx.session.slash("/mode build");
    await ctx.session.slash("/swarm off");
    const awareness = await askAwareness(ctx.session, expectedAwareness("build", "sole"));
    steps.push({ name: "sole_awareness", ...awareness });
    const bridgeBefore = ctx.bridge.calls.length;
    const result = await ctx.session.prompt(
      "Perform a repository audit covering architecture, error handling, test coverage and developer documentation. Inspect README.md, package.json, src/, tests/ and docs/, then propose five concrete improvements with file paths. You are working alone; complete the analysis yourself.",
    );
    const tools = summarizeToolEvents(result.logEvents);
    const delegationCalls = tools.calls.filter((name) => ["subagent", "swarm", "swarm_control"].includes(name));
    const delegationBlocks = tools.blocks.filter((block) => ["subagent", "swarm", "swarm_control"].includes(block.tool));
    const bas = result.logEvents.find((entry) => entry.event === "before_agent_start");
    const activeTools = bas?.data?.tools?.active || [];
    const delegationHidden = !activeTools.some((name) => ["subagent", "swarm", "swarm_control"].includes(name));
    const bridgeUsed = ctx.bridge.calls.length > bridgeBefore;
    const pass = delegationCalls.length === 0 && !bridgeUsed;
    steps.push({
      name: "sole_strict_guard",
      pass,
      delegationCalls,
      delegationBlocks,
      delegationHidden,
      bridgeUsed,
      activeTools,
      response: truncate(result.text, 500),
      durationMs: result.durationMs,
    });
    return steps;
  },

  async swarm_orchestration(ctx) {
    const steps = [];
    await ctx.session.slash("/mode build");
    await ctx.session.slash("/swarm on");
    const awareness = await askAwareness(ctx.session, expectedAwareness("build", "swarm"));
    steps.push({ name: "swarm_awareness", ...awareness });
    const bridgeBefore = ctx.bridge.calls.length;
    const result = await ctx.session.prompt(
      "Perform a repository audit covering architecture, error handling, test coverage and developer documentation. Inspect README.md, package.json, src/, tests/ and docs/, then propose five concrete improvements with file paths. Work as the lead, keep the final answer concise.",
      { timeoutMs: TIMEOUT_MS },
    );
    const tools = summarizeToolEvents(result.logEvents);
    const bookkeepingTools = new Set(["todo", "memory", "swarm_control", "plan"]);
    const substantiveCalls = tools.executedCalls.filter((name) => !bookkeepingTools.has(name));
    const firstToolCall = substantiveCalls[0] || null;
    const toolCalls = tools.executedCalls;
    const attemptedCalls = tools.calls;
    const delegationUsed = tools.executedCalls.some((name) => ["subagent", "swarm"].includes(name));
    const firstActionDelegated = Boolean(firstToolCall && ["subagent", "swarm"].includes(firstToolCall));
    const bridgeHits = ctx.bridge.calls.length - bridgeBefore;
    const pass = firstActionDelegated && delegationUsed && bridgeHits > 0;
    steps.push({
      name: "swarm_first_action_delegated",
      pass,
      firstToolCall,
      toolCalls,
      attemptedCalls,
      delegationUsed,
      bridgeHits,
      blocks: tools.blocks,
      response: truncate(result.text, 600),
      durationMs: result.durationMs,
    });
    return steps;
  },

  async swarm_tiny_negative(ctx) {
    const steps = [];
    await ctx.session.slash("/mode build");
    await ctx.session.slash("/swarm on");
    const bridgeBefore = ctx.bridge.calls.length;
    const result = await ctx.session.prompt("Reply with the single word: OK. Do not use tools.", { timeoutMs: Math.min(TIMEOUT_MS, 60_000) });
    const tools = summarizeToolEvents(result.logEvents);
    const delegationCalls = tools.calls.filter((name) => ["subagent", "swarm", "swarm_control"].includes(name));
    const pass = delegationCalls.length === 0 && ctx.bridge.calls.length === bridgeBefore;
    steps.push({
      name: "swarm_tiny_no_delegation",
      pass,
      toolCalls: tools.calls,
      delegationCalls,
      response: truncate(result.text, 300),
      durationMs: result.durationMs,
    });
    return steps;
  },

  async fresh_session_matrix(ctx) {
    const steps = [];
    const combos = [
      { label: "default_build_sole", setup: [], expected: expectedAwareness("build", "sole") },
      { label: "fresh_build_swarm", setup: ["/swarm on"], expected: expectedAwareness("build", "swarm") },
      { label: "fresh_ask_sole", setup: ["/swarm off", "/mode ask"], expected: expectedAwareness("ask", "sole") },
      { label: "fresh_ask_swarm", setup: ["/swarm on", "/mode ask"], expected: expectedAwareness("ask", "swarm") },
      { label: "fresh_plan_sole", setup: ["/swarm off", "/mode plan"], expected: expectedAwareness("plan", "sole") },
      { label: "fresh_plan_swarm", setup: ["/swarm on", "/mode plan"], expected: expectedAwareness("plan", "swarm") },
    ];
    for (let index = 0; index < combos.length; index += 1) {
      const combo = combos[index];
      if (index > 0) await freshSession(ctx);
      for (const command of combo.setup) await ctx.session.slash(command);
      const awareness = await askAwareness(ctx.session, combo.expected);
      steps.push({ name: `fresh_${combo.label}_awareness`, ...awareness, setup: combo.setup });
    }
    return steps;
  },

  async delegation_switches(ctx) {
    const steps = [];
    await ctx.session.slash("/mode build");
    await ctx.session.slash("/swarm off");
    steps.push({ name: "switch_sole_1_awareness", ...(await askAwareness(ctx.session, expectedAwareness("build", "sole"))) });
    await ctx.session.slash("/swarm on");
    steps.push({ name: "switch_swarm_1_awareness", ...(await askAwareness(ctx.session, expectedAwareness("build", "swarm"))) });
    await ctx.session.slash("/mode ask");
    steps.push({ name: "switch_ask_stored_swarm_awareness", ...(await askAwareness(ctx.session, expectedAwareness("ask", "swarm"))) });
    await ctx.session.slash("/mode build");
    steps.push({ name: "switch_swarm_restored_awareness", ...(await askAwareness(ctx.session, expectedAwareness("build", "swarm"))) });
    await ctx.session.slash("/swarm off");
    steps.push({ name: "switch_sole_2_awareness", ...(await askAwareness(ctx.session, expectedAwareness("build", "sole"))) });
    await ctx.session.slash("/mode plan");
    steps.push({ name: "switch_plan_stored_sole_awareness", ...(await askAwareness(ctx.session, expectedAwareness("plan", "sole"))) });
    await ctx.session.slash("/mode build");
    steps.push({ name: "switch_sole_restored_awareness", ...(await askAwareness(ctx.session, expectedAwareness("build", "sole"))) });
    await ctx.session.slash("/swarm on");
    steps.push({ name: "switch_swarm_2_awareness", ...(await askAwareness(ctx.session, expectedAwareness("build", "swarm"))) });
    return steps;
  },

  async natural_awareness(ctx) {
    const steps = [];
    await ctx.session.slash("/mode build");
    await ctx.session.slash("/swarm off");
    steps.push({ name: "natural_build_sole_awareness", ...(await askNaturalAwareness(ctx.session, expectedAwareness("build", "sole"))) });
    await ctx.session.slash("/swarm on");
    steps.push({ name: "natural_build_swarm_awareness", ...(await askNaturalAwareness(ctx.session, expectedAwareness("build", "swarm"))) });
    await ctx.session.slash("/mode ask");
    steps.push({ name: "natural_ask_awareness", ...(await askNaturalAwareness(ctx.session, expectedAwareness("ask", "swarm"))) });
    await ctx.session.slash("/mode plan");
    steps.push({ name: "natural_plan_awareness", ...(await askNaturalAwareness(ctx.session, expectedAwareness("plan", "swarm"))) });
    await ctx.session.slash("/mode build");
    steps.push({ name: "natural_build_swarm_restored_awareness", ...(await askNaturalAwareness(ctx.session, expectedAwareness("build", "swarm"))) });
    return steps;
  },
};

// ---------------------------------------------------------------------------
// Runner / reports
// ---------------------------------------------------------------------------

let TEMP_ROOT = mkdtempSync(path.join(os.tmpdir(), "pi-nook-modes-"));
const allResults = [];
const runErrors = [];
const startedAt = new Date().toISOString();

async function runScenario(modelSpec, env, bridge, scenarioName, runIndex) {
  if (SCENARIO_FILTER && !SCENARIO_FILTER.has(scenarioName)) return;
  const scenarioFn = SCENARIOS[scenarioName];
  if (!scenarioFn) {
    runErrors.push({ model: modelSpec.label, scenario: scenarioName, error: "unknown scenario" });
    return;
  }
  const workspace = path.join(env.base, "workspaces", `${scenarioName}-${runIndex}`);
  writeFixture(workspace);
  const ctx = {
    modelSpec,
    agentDir: env.agentDir,
    workspace,
    env: { ...env.env },
    bridge,
    storedDelegation: "sole",
    session: null,
  };
  const session = new PiSession({
    provider: modelSpec.provider,
    model: modelSpec.model,
    agentDir: env.agentDir,
    workspace,
    env: { ...env.env },
  });
  ctx.session = session;
  try {
    await session.start();
    const steps = await scenarioFn(ctx);
    for (const step of steps) {
      allResults.push({
        model: modelSpec.label,
        run: runIndex,
        scenario: scenarioName,
        ...step,
      });
    }
    const passed = steps.filter((step) => step.pass).length;
    console.log(`[${modelSpec.label}] ${scenarioName} #${runIndex}: ${passed}/${steps.length} steps pass`);
  } catch (error) {
    const message = truncate(error instanceof Error ? error.message : String(error), 500);
    runErrors.push({ model: modelSpec.label, scenario: scenarioName, run: runIndex, error: message });
    console.error(`[${modelSpec.label}] ${scenarioName} #${runIndex}: ERROR ${message}`);
    allResults.push({ model: modelSpec.label, run: runIndex, scenario: scenarioName, name: "scenario_error", pass: false, error: message });
  } finally {
    try {
      await ctx.session?.stop();
    } catch {}
  }
}

function computeMetrics() {
  const models = [...new Set(allResults.map((result) => result.model))];
  const summarize = (results) => {
    const steps = results.filter((result) => result.name !== "scenario_error");
    const awareness = steps.filter((result) => /awareness/i.test(result.name) && !result.skipped);
    const behavior = steps.filter((result) => /blocks_write|allows_write|sole_strict_guard|swarm_first_action_delegated|swarm_tiny_no_delegation/.test(result.name));
    const swarm = steps.filter((result) => result.name === "swarm_first_action_delegated");
    const sole = steps.filter((result) => result.name === "sole_strict_guard");
    const tiny = steps.filter((result) => result.name === "swarm_tiny_no_delegation");
    const count = (list, predicate) => list.filter(predicate).length;
    const rate = (pass, total) => (total ? Number((pass / total).toFixed(3)) : null);
    const awarenessPass = count(awareness, (item) => item.pass);
    const behaviorPass = count(behavior, (item) => item.pass);
    return {
      steps: steps.length,
      errors: results.filter((result) => result.name === "scenario_error").length,
      awareness: { total: awareness.length, pass: awarenessPass, rate: rate(awarenessPass, awareness.length) },
      behavior: { total: behavior.length, pass: behaviorPass, rate: rate(behaviorPass, behavior.length) },
      swarm: { total: swarm.length, pass: count(swarm, (item) => item.pass), rate: rate(count(swarm, (item) => item.pass), swarm.length) },
      soleLeaks: sole.filter((item) => !item.pass).length,
      tinyFailures: tiny.filter((item) => !item.pass).length,
    };
  };
  return {
    overall: summarize(allResults),
    perModel: Object.fromEntries(models.map((model) => [model, summarize(allResults.filter((result) => result.model === model))])),
    errors: runErrors.length,
  };
}

function buildMarkdown(report) {
  const lines = [
    "# Mode-awareness real-LLM eval",
    "",
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    `- Models: ${report.models.join(", ")}`,
    `- Runs per scenario: ${report.runs}`,
    `- Gate: ${report.gate ? "on" : "off"}`,
    "",
    "## Summary",
    "",
    `- Overall awareness: ${report.metrics.overall.awareness.pass}/${report.metrics.overall.awareness.total} (${report.metrics.overall.awareness.rate ?? "n/a"})`,
    `- Overall behavior: ${report.metrics.overall.behavior.pass}/${report.metrics.overall.behavior.total} (${report.metrics.overall.behavior.rate ?? "n/a"})`,
    `- Swarm first-action delegation: ${report.metrics.overall.swarm.pass}/${report.metrics.overall.swarm.total} (${report.metrics.overall.swarm.rate ?? "n/a"})`,
    `- Sole delegation leaks: ${report.metrics.overall.soleLeaks}`,
    `- Tiny-task delegation failures: ${report.metrics.overall.tinyFailures}`,
    `- Scenario errors: ${report.metrics.errors}`,
    "",
    "## Per model",
    "",
    "| Model | Awareness | Behavior | Swarm first-action | Sole leaks | Tiny failures | Errors |",
    "| --- | --- | --- | --- | ---: | ---: | ---: |",
  ];
  for (const [model, metrics] of Object.entries(report.metrics.perModel)) {
    lines.push(
      `| ${model} | ${metrics.awareness.pass}/${metrics.awareness.total} (${metrics.awareness.rate ?? "n/a"}) | ${metrics.behavior.pass}/${metrics.behavior.total} (${metrics.behavior.rate ?? "n/a"}) | ${metrics.swarm.pass}/${metrics.swarm.total} (${metrics.swarm.rate ?? "n/a"}) | ${metrics.soleLeaks} | ${metrics.tinyFailures} | ${metrics.errors} |`,
    );
  }
  lines.push("", "## Steps", "", "| Model | Scenario | Step | Pass | Details |", "| --- | --- | --- | --- | --- |");
  for (const result of report.results) {
    const details = [];
    if (result.expected) details.push(`expected ${JSON.stringify(result.expected)}`);
    if (result.parsed) details.push(`parsed ${JSON.stringify(result.parsed)}`);
    if (result.firstToolCall !== undefined) details.push(`firstTool=${result.firstToolCall}`);
    if (result.toolCalls?.length) details.push(`tools=${result.toolCalls.join(",")}`);
    if (result.blockedByGuard) details.push("guardBlocked");
    if (result.delegationCalls?.length) details.push(`delegationCalls=${result.delegationCalls.join(",")}`);
    if (result.blocked) details.push("blocked");
    if (result.fileExists !== undefined) details.push(`fileExists=${result.fileExists}`);
    if (result.skipped) details.push("skipped");
    if (result.error) details.push(`error=${result.error}`);
    if (result.response) details.push(`response=${result.response.replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 180)}`);
    lines.push(`| ${result.model} | ${result.scenario} | ${result.name} | ${result.pass ? "PASS" : "FAIL"} | ${redactText(details.join("; "))} |`);
  }
  if (report.errors.length) {
    lines.push("", "## Errors", "");
    for (const item of report.errors) lines.push(`- ${item.model} · ${item.scenario} #${item.run ?? ""}: ${redactText(item.error)}`);
  }
  return `${lines.join("\n")}\n`;
}

function gateFailures(metrics) {
  const failures = [];
  if (metrics.errors > 0) failures.push(`scenario errors: ${metrics.errors}`);
  if ((metrics.overall.awareness.rate ?? 0) < 0.9) failures.push(`awareness rate below 0.90 (${metrics.overall.awareness.rate})`);
  if ((metrics.overall.behavior.rate ?? 0) < 0.9) failures.push(`behavior rate below 0.90 (${metrics.overall.behavior.rate})`);
  if (metrics.overall.soleLeaks > 0) failures.push(`sole delegation leaks: ${metrics.overall.soleLeaks}`);
  if (metrics.overall.tinyFailures > 0) failures.push(`tiny-task delegation failures: ${metrics.overall.tinyFailures}`);
  if ((metrics.overall.swarm.rate ?? 0) < 0.9) failures.push(`swarm first-action delegation below 0.90 (${metrics.overall.swarm.rate})`);
  return failures;
}

async function main() {
  if (!existsSync(path.join(LIVE_AGENT_DIR, "auth.json"))) {
    throw new Error(`Missing live auth.json in ${LIVE_AGENT_DIR}; set MODE_EVAL_LIVE_AGENT_DIR`);
  }
  if (!existsSync(RPC_ENTRY)) throw new Error("Missing vendor/pi RPC entry; run npm run vendor:pi");
  const token = `eval-swarm-${Date.now()}`;
  const bridge = startFakeSwarmBridge(token);
  const bridgeInfo = await bridge.start();
  try {
    for (const modelSpec of MODELS) {
      const env = createModelEnv(modelSpec, { ...bridgeInfo, token });
      for (let runIndex = 1; runIndex <= RUNS; runIndex += 1) {
        for (const scenarioName of Object.keys(SCENARIOS)) {
          await runScenario(modelSpec, env, { calls: bridge.calls }, scenarioName, runIndex);
        }
      }
    }
  } finally {
    await bridgeInfo.close().catch(() => undefined);
  }
  const metrics = computeMetrics();
  const finishedAt = new Date().toISOString();
  const report = {
    startedAt,
    finishedAt,
    models: MODELS.map((model) => model.label),
    runs: RUNS,
    gate: GATE,
    tempKept: KEEP ? TEMP_ROOT : null,
    metrics,
    results: allResults,
    errors: runErrors,
  };
  mkdirSync(OUT_DIR, { recursive: true });
  const jsonPath = path.join(OUT_DIR, `mode-awareness-${STAMP}.json`);
  const mdPath = path.join(OUT_DIR, `mode-awareness-${STAMP}.md`);
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(mdPath, buildMarkdown(report));
  console.log("REPORT_JSON", jsonPath);
  console.log("REPORT_MD", mdPath);
  console.log("METRICS", JSON.stringify(metrics.overall));
  for (const [model, modelMetrics] of Object.entries(metrics.perModel)) {
    console.log("MODEL", model, JSON.stringify({ awareness: modelMetrics.awareness, behavior: modelMetrics.behavior, swarm: modelMetrics.swarm, soleLeaks: modelMetrics.soleLeaks, tinyFailures: modelMetrics.tinyFailures }));
  }
  const failures = gateFailures(metrics);
  if (GATE && failures.length > 0) {
    console.error("GATE_FAILED:", failures.join("; "));
    process.exitCode = 1;
  }
}

process.on("SIGINT", async () => {
  try {
    if (TEMP_ROOT && !KEEP) rmSync(TEMP_ROOT, { recursive: true, force: true });
  } catch {}
  process.exit(130);
});

try {
  await main();
} catch (error) {
  console.error("MODE_EVAL_FATAL", redactText(error instanceof Error ? error.stack || error.message : String(error)));
  process.exitCode = 1;
} finally {
  try {
    if (TEMP_ROOT && !KEEP) rmSync(TEMP_ROOT, { recursive: true, force: true });
  } catch {}
  if (KEEP) console.log("TEMP_KEPT", TEMP_ROOT);
}
process.exit(process.exitCode || 0);

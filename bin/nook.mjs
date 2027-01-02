#!/usr/bin/env node
/**
 * nook — Pi Nook local CLI.
 *
 * Talks only to the Pi Nook desktop app's loopback API (127.0.0.1 + bearer
 * token). Connection comes from PI_NOOK_API_URL/PI_NOOK_API_TOKEN or the
 * 0600 connection file under the Pi Nook config root. The token is never
 * printed in help, output or errors.
 *
 * Exit codes: 0 success, 1 request/connection error, 2 usage error.
 */
import { createNookClient, readPackageVersion, resolveRoutineTimeoutMs, NookClientError } from "./lib/nook-client.mjs";

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

const HELP_TEXT = `nook — Pi Nook local CLI

Usage:
  nook [--json] <command> [options]
  nook mcp

Commands:
  status                         Show Pi Nook status summary
  sessions                       List sessions (safe metadata only)
  inbox [list]                   List inbox items
  inbox add <text>               Add an inbox item
  inbox done <id>                Mark an inbox item done
  inbox archive <id>             Archive an inbox item
  inbox delete <id>              Delete an inbox item
  focus [status]                 Show focus session state and stats
  focus start [minutes]          Start a focus session
  focus pause|resume|finish|stop Control the active focus session
  routines [list]                List routines (sanitized)
  routines run <id>              Manually run a routine (long timeout; dedupes in-flight runs)
  router preview <prompt>        Preview the router decision (in-memory only)
  usage                          Show router usage/cost summary
  mcp                            Run the MCP stdio bridge (JSON-RPC over stdio)

Global options:
  --json, -j      Print raw JSON
  --help, -h      Show this help
  --version, -v   Print the version

List options:
  inbox list:      --kind <note|task|link|idea|snippet> --archived <true|false|all>
                   --done <true|false|all> --limit <n> --query <text>
  inbox add:       --title <title> --kind <kind> --tags <a,b>
  focus start:     --minutes <n> --label <label>
  routines run:    --timeout-ms <n> --idempotency-key <key>
  router preview:  --provider <id> --model <id> --thinking <level>
                   --session <id> --context-tokens <n> --has-images
  usage:           --session <id>

Connection:
  PI_NOOK_API_URL + PI_NOOK_API_TOKEN override the connection file.
  Otherwise the CLI reads <configRoot>/local-api.json (mode 0600), where
  configRoot is PI_NOOK_CONFIG_DIR, $XDG_CONFIG_HOME/pi-nook, or
  ~/.config/pi-nook. The local API listens on 127.0.0.1 only and the token
  is never printed.

Exit codes: 0 success, 1 connection/request error, 2 usage error.
`;

function isObj(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const text = (value, fallback = "") => (typeof value === "string" ? value : fallback);
const number = (value, fallback = 0) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const money = (value) => `$${number(value).toFixed(4)}`;
const oneLine = (value, max = 120) => text(value).replace(/\s+/g, " ").trim().slice(0, max);

function extractGlobalFlags(argv) {
  const out = { json: false, help: false, version: false, args: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--") {
      out.args.push(...argv.slice(i + 1));
      break;
    }
    if (token === "--json" || token === "-j") {
      out.json = true;
      continue;
    }
    if (token === "--help" || token === "-h") {
      out.help = true;
      continue;
    }
    if (token === "--version" || token === "-v") {
      out.version = true;
      continue;
    }
    out.args.push(token);
  }
  return out;
}

function parseOptions(tokens, spec = {}) {
  const valueOpts = spec.value || new Set();
  const boolOpts = spec.bool || new Set();
  const out = { _: [] };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === "--") {
      out._.push(...tokens.slice(i + 1));
      break;
    }
    if (typeof token === "string" && token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      const inline = eq >= 0 ? token.slice(eq + 1) : undefined;
      if (boolOpts.has(name)) {
        if (inline !== undefined) throw new UsageError(`Option --${name} does not take a value`);
        out[name] = true;
        continue;
      }
      if (valueOpts.has(name)) {
        const value = inline !== undefined ? inline : tokens[++i];
        if (value === undefined) throw new UsageError(`Option --${name} requires a value`);
        out[name] = value;
        continue;
      }
      throw new UsageError(`Unknown option: --${name}`);
    }
    if (typeof token === "string" && token.startsWith("-") && token.length > 1) {
      throw new UsageError(`Unknown option: ${token}`);
    }
    out._.push(token);
  }
  return out;
}

function parseOptionalInt(raw, label) {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(String(raw))) throw new UsageError(`${label} must be a non-negative integer`);
  return Number(raw);
}

function parseBooleanFilter(raw, label) {
  if (raw === "true" || raw === "1") return "true";
  if (raw === "false" || raw === "0") return "false";
  if (raw === "all") return "all";
  throw new UsageError(`${label} must be true, false or all`);
}

function describeTrigger(trigger) {
  const t = isObj(trigger) ? trigger : {};
  if (t.type === "interval") return `every ${number(t.intervalMinutes)}m`;
  if (t.type === "daily") return `daily ${text(t.time, "?")}`;
  if (t.type === "weekly") return `weekly ${Array.isArray(t.days) ? t.days.join(",") : ""} ${text(t.time, "?")}`.trim();
  return text(t.type, "unknown");
}

function renderStatus(data, out) {
  const sessions = isObj(data.sessions) ? data.sessions : {};
  const inbox = isObj(data.inbox) ? data.inbox : {};
  const focus = isObj(data.focus) ? data.focus : {};
  const routines = isObj(data.routines) ? data.routines : {};
  const router = isObj(data.router) ? data.router : {};
  out(`Pi Nook ${text(data.version, "?")} — local API ok (uptime ${number(data.uptime)}s)`);
  out(`Sessions: ${number(sessions.count)} (${number(sessions.busy)} busy)`);
  out(`Inbox: ${number(inbox.open)} open · ${number(inbox.active)} active · ${number(inbox.total)} total`);
  out(`Focus: ${focus.active ? "active" : "idle"} · today ${number(focus.todaySessions)} sessions, ${number(focus.todayMinutes)} min`);
  out(`Routines: ${number(routines.count)} (${number(routines.enabled)} enabled, scheduler ${routines.schedulerRunning ? "running" : "stopped"})`);
  out(`Router: guard ${text(router.guardStatus, "unknown")} · today ${money(router.todayCostUsd)} (${number(router.todayRequests)} requests) · month ${money(router.monthCostUsd)}`);
}

function renderSessions(data, out) {
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  if (!sessions.length) {
    out("No sessions.");
    return;
  }
  for (const session of sessions) {
    const s = isObj(session) ? session : {};
    out(`${text(s.id)}  ${s.busy ? "busy" : "idle"}  ${text(s.updatedAt)}  ${oneLine(s.title, 80) || "(untitled)"}  ${oneLine(s.workspace, 120)}`);
  }
}

function renderInboxList(data, out) {
  const items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) out("Inbox is empty.");
  for (const raw of items) {
    const item = isObj(raw) ? raw : {};
    const flags = `${text(item.kind, "note")}${item.done ? ", done" : ""}${item.archived ? ", archived" : ""}`;
    const title = item.title ? `${oneLine(item.title, 80)} — ` : "";
    out(`${text(item.id)}  [${flags}]  ${title}${oneLine(item.text, 140)}`);
  }
  const counts = isObj(data.counts) ? data.counts : {};
  out(`Inbox: ${number(counts.open)} open · ${number(counts.active)} active · ${number(counts.total, items.length)} total`);
}

function renderFocus(data, out) {
  const active = isObj(data.active) ? data.active : null;
  if (active) {
    const remainingMinutes = Math.max(0, Math.ceil(number(active.remainingMs) / 60000));
    const paused = active.paused ? " (paused)" : "";
    out(`Focus active: ${oneLine(active.label || "Focus", 80)} — ${text(active.phase, "focus")}, ${remainingMinutes}m remaining${paused} [${text(active.id)}]`);
  } else {
    out("Focus idle.");
  }
  const stats = isObj(data.stats) ? data.stats : {};
  out(`Today: ${number(stats.todaySessions)} sessions, ${number(stats.todayMinutes)} min · Week: ${number(stats.weekSessions)} sessions, ${number(stats.weekMinutes)} min · Streak: ${number(stats.streakDays)} days`);
  if (isObj(data.finalized)) {
    out(`Session ${text(data.finalized.id)} ${data.finalized.completed ? "completed" : "stopped"} (${number(data.finalized.actualMinutes)} min).`);
  }
}

function renderRoutines(data, out) {
  const routines = Array.isArray(data.routines) ? data.routines : [];
  if (!routines.length) out("No routines configured.");
  for (const raw of routines) {
    const r = isObj(raw) ? raw : {};
    const trigger = describeTrigger(r.trigger);
    const action = isObj(r.action) ? text(r.action.type, "?") : "?";
    out(`${text(r.id)}  [${r.enabled ? "enabled" : "disabled"}]  ${oneLine(r.name, 60)} — ${trigger} → ${action}`);
  }
  out(`Routines: ${routines.length} (max ${number(data.maxRoutines)}) · scheduler ${data.schedulerRunning ? "running" : "stopped"}`);
}

function renderRoutineRun(data, out) {
  const result = isObj(data.result) ? data.result : {};
  out(`Routine ${text(result.routineId)}: ${text(result.status, "unknown")} (${number(result.durationMs)}ms)`);
  if (result.errorCode || result.error) {
    out(`Error: ${text(result.errorCode, "ERUNNER")}${result.error ? ` — ${oneLine(result.error, 200)}` : ""}`);
  }
}

function renderRouterPreview(data, out) {
  out(`Decision: ${text(data.decision, "unknown")} (${text(data.reasonCode, "unknown")})`);
  if (data.reason) out(`Reason: ${oneLine(data.reason, 200)}`);
  out(`Task: ${text(data.task, "unknown")}`);
  const target = isObj(data.routedTarget) ? data.routedTarget : isObj(data.target) ? data.target : null;
  if (target) {
    out(`Target: ${text(target.provider)}/${text(target.modelId)}${target.thinking ? ` (${text(target.thinking)})` : ""}`);
  } else {
    out("Target: none");
  }
  const guard = isObj(data.guard) ? data.guard : {};
  out(`Guard: ${text(guard.status, "unknown")}`);
  if (data.estimatedCostUsd !== null && data.estimatedCostUsd !== undefined) {
    out(`Estimated cost: ${money(data.estimatedCostUsd)}`);
  }
}

function renderUsage(data, out) {
  const today = isObj(data.today) ? data.today : {};
  const month = isObj(data.month) ? data.month : {};
  const session = isObj(data.session) ? data.session : {};
  const guard = isObj(data.guard) ? data.guard : {};
  out(`Today: ${money(today.costUsd)} · ${number(today.requests)} requests · ${number(today.totalTokens)} tokens`);
  out(`Month: ${money(month.costUsd)} · ${number(month.requests)} requests · ${number(month.totalTokens)} tokens`);
  out(`Session: ${money(session.costUsd)} · ${number(session.requests)} requests · ${number(session.totalTokens)} tokens`);
  out(`Guard: ${text(guard.status, "unknown")}`);
}

async function runCommand(args, client, streams, json) {
  const out = (line) => streams.stdout.write(`${line}\n`);
  const printJson = (payload) => streams.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  const success = (data, render) => {
    if (json) printJson(data);
    else render(data, out);
    return 0;
  };

  const command = args[0];

  if (command === "status") {
    if (args.length > 1) throw new UsageError("status takes no arguments");
    const data = await client.get("/v1/status");
    return success(data, renderStatus);
  }

  if (command === "sessions") {
    if (args.length > 1) throw new UsageError("sessions takes no arguments");
    const data = await client.get("/v1/sessions");
    return success(data, renderSessions);
  }

  if (command === "inbox") {
    const sub = args[1] || "list";
    if (sub === "list") {
      const opts = parseOptions(args.slice(2), {
        value: new Set(["kind", "archived", "done", "limit", "query"]),
      });
      if (opts._.length > 0) throw new UsageError("inbox list takes no positional arguments");
      const params = new URLSearchParams();
      if (opts.kind !== undefined) params.set("kind", String(opts.kind));
      if (opts.archived !== undefined) params.set("archived", parseBooleanFilter(String(opts.archived), "--archived"));
      if (opts.done !== undefined) params.set("done", parseBooleanFilter(String(opts.done), "--done"));
      if (opts.limit !== undefined) {
        const limit = parseOptionalInt(opts.limit, "--limit");
        if (limit < 1 || limit > 500) throw new UsageError("--limit must be between 1 and 500");
        params.set("limit", String(limit));
      }
      if (opts.query !== undefined) params.set("query", String(opts.query));
      const qs = params.toString();
      const data = await client.get(`/v1/inbox${qs ? `?${qs}` : ""}`);
      return success(data, renderInboxList);
    }
    if (sub === "add") {
      const opts = parseOptions(args.slice(2), { value: new Set(["title", "kind", "tags"]) });
      const bodyText = opts._.join(" ").trim();
      if (!bodyText) throw new UsageError("inbox add requires text");
      const body = { text: bodyText, source: "cli" };
      if (opts.title !== undefined) body.title = String(opts.title);
      if (opts.kind !== undefined) body.kind = String(opts.kind);
      if (opts.tags !== undefined) {
        body.tags = String(opts.tags)
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean);
      }
      const data = await client.post("/v1/inbox", body);
      return success(data, (d, o) => {
        const item = isObj(d.item) ? d.item : {};
        o(`Added ${text(item.id, "item")} (${text(item.kind, "note")}): ${oneLine(item.text, 140)}`);
      });
    }
    if (sub === "done" || sub === "archive" || sub === "delete") {
      const opts = parseOptions(args.slice(2));
      if (opts._.length !== 1) throw new UsageError(`inbox ${sub} requires exactly one id`);
      const id = opts._[0];
      if (!id) throw new UsageError(`inbox ${sub} requires an id`);
      if (sub === "delete") {
        const data = await client.post("/v1/inbox/delete", { id });
        return success(data, (d, o) => {
          o(d.removed ? `Deleted ${id}.` : `No inbox item matched ${id}.`);
        });
      }
      const data = await client.post(`/v1/inbox/${sub}`, { id });
      return success(data, (d, o) => {
        o(sub === "done" ? `Marked ${id} done.` : `Archived ${id}.`);
      });
    }
    throw new UsageError(`Unknown inbox subcommand: ${sub}`);
  }

  if (command === "focus") {
    const sub = args[1] || "status";
    if (sub === "status") {
      if (args.length > 2) throw new UsageError("focus status takes no arguments");
      const data = await client.get("/v1/focus");
      return success(data, renderFocus);
    }
    if (sub === "start") {
      const opts = parseOptions(args.slice(2), { value: new Set(["minutes", "label"]) });
      if (opts._.length > 1) throw new UsageError("focus start accepts at most one minutes argument");
      const minutesRaw = opts.minutes !== undefined ? opts.minutes : opts._[0];
      const body = {};
      if (minutesRaw !== undefined) {
        const minutes = parseOptionalInt(minutesRaw, "minutes");
        if (minutes < 5 || minutes > 180) throw new UsageError("minutes must be between 5 and 180");
        body.plannedMinutes = minutes;
      }
      if (opts.label !== undefined) body.label = String(opts.label);
      const data = await client.post("/v1/focus/start", body);
      return success(data, renderFocus);
    }
    if (sub === "pause" || sub === "resume" || sub === "finish" || sub === "stop") {
      const opts = parseOptions(args.slice(2));
      if (opts._.length > 0) throw new UsageError(`focus ${sub} takes no positional arguments`);
      const data = await client.post(`/v1/focus/${sub}`, {});
      return success(data, renderFocus);
    }
    throw new UsageError(`Unknown focus subcommand: ${sub}`);
  }

  if (command === "routines") {
    const sub = args[1] || "list";
    if (sub === "list") {
      const opts = parseOptions(args.slice(2));
      if (opts._.length > 0) throw new UsageError("routines list takes no positional arguments");
      const data = await client.get("/v1/routines");
      return success(data, renderRoutines);
    }
    if (sub === "run") {
      const opts = parseOptions(args.slice(2), { value: new Set(["timeout-ms", "idempotency-key"]) });
      if (opts._.length !== 1) throw new UsageError("routines run requires exactly one id");
      const body = { id: opts._[0] };
      if (opts["idempotency-key"] !== undefined) {
        const key = String(opts["idempotency-key"]).trim();
        if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) throw new UsageError("--idempotency-key must be 1-128 chars of [A-Za-z0-9_.:-]");
        body.idempotencyKey = key;
      }
      let timeoutMs = resolveRoutineTimeoutMs(streams.env || process.env);
      if (opts["timeout-ms"] !== undefined) {
        const parsed = parseOptionalInt(opts["timeout-ms"], "--timeout-ms");
        if (parsed < 50 || parsed > 600000) throw new UsageError("--timeout-ms must be between 50 and 600000");
        timeoutMs = parsed;
      }
      const data = await client.post("/v1/routines/run", body, { timeoutMs });
      return success(data, renderRoutineRun);
    }
    throw new UsageError(`Unknown routines subcommand: ${sub}`);
  }

  if (command === "router") {
    const sub = args[1];
    if (sub === "preview") {
      const opts = parseOptions(args.slice(2), {
        value: new Set(["provider", "model", "thinking", "session", "context-tokens"]),
        bool: new Set(["has-images"]),
      });
      const prompt = opts._.join(" ").trim();
      if (!prompt) throw new UsageError("router preview requires a prompt");
      const body = { prompt };
      if (opts.provider !== undefined) body.currentProvider = String(opts.provider);
      if (opts.model !== undefined) body.currentModelId = String(opts.model);
      if (opts.thinking !== undefined) body.thinking = String(opts.thinking);
      if (opts.session !== undefined) body.sessionId = String(opts.session);
      if (opts["context-tokens"] !== undefined) {
        body.contextTokens = parseOptionalInt(opts["context-tokens"], "--context-tokens");
      }
      if (opts["has-images"]) body.hasImages = true;
      const data = await client.post("/v1/router/preview", body);
      return success(data, renderRouterPreview);
    }
    if (sub === "usage") {
      const opts = parseOptions(args.slice(2), { value: new Set(["session"]) });
      if (opts._.length > 0) throw new UsageError("router usage takes no positional arguments");
      const qs = opts.session !== undefined ? `?sessionId=${encodeURIComponent(String(opts.session))}` : "";
      const data = await client.get(`/v1/router/usage${qs}`);
      return success(data, renderUsage);
    }
    throw new UsageError("Usage: nook router preview <prompt> | nook router usage");
  }

  if (command === "usage") {
    const opts = parseOptions(args.slice(1), { value: new Set(["session"]) });
    if (opts._.length > 0) throw new UsageError("usage takes no positional arguments");
    const qs = opts.session !== undefined ? `?sessionId=${encodeURIComponent(String(opts.session))}` : "";
    const data = await client.get(`/v1/router/usage${qs}`);
    return success(data, renderUsage);
  }

  throw new UsageError(`Unknown command: ${command}`);
}

async function main(argv, streams) {
  const flags = extractGlobalFlags(argv);
  if (flags.help) {
    streams.stdout.write(HELP_TEXT);
    return 0;
  }
  if (flags.version) {
    streams.stdout.write(`${readPackageVersion()}\n`);
    return 0;
  }
  if (flags.args.length === 0) {
    streams.stdout.write(HELP_TEXT);
    return 0;
  }

  const args = flags.args;
  if (args[0] === "mcp") {
    const { runMcpBridge } = await import("./lib/mcp-bridge.mjs");
    await runMcpBridge({
      input: streams.stdin || process.stdin,
      output: streams.stdout || process.stdout,
      env: streams.env || process.env,
      version: readPackageVersion(),
    });
    return 0;
  }

  try {
    const client = createNookClient({ env: streams.env || process.env });
    return await runCommand(args, client, streams, flags.json);
  } catch (error) {
    if (error instanceof UsageError) {
      streams.stderr.write(`Usage error: ${error.message}\nRun "nook --help" for usage.\n`);
      return 2;
    }
    const code = error && typeof error.code === "string" && error.code ? error.code : error instanceof NookClientError ? error.code : "EAPI";
    const message = error && typeof error.message === "string" && error.message ? error.message : "Unexpected error";
    if (flags.json) {
      streams.stderr.write(`${JSON.stringify({ ok: false, error: { code, message } }, null, 2)}\n`);
    } else {
      streams.stderr.write(`${message}\n`);
    }
    return 1;
  }
}

const exitCode = await main(process.argv.slice(2), {
  stdout: process.stdout,
  stderr: process.stderr,
  stdin: process.stdin,
  env: process.env,
});
process.exitCode = exitCode;

/**
 * Pi Nook MCP stdio bridge.
 *
 * Newline-delimited JSON-RPC 2.0 over stdin/stdout. stdout carries protocol
 * responses ONLY; diagnostics go to stderr. Tools are thin, validated wrappers
 * around the local loopback API (127.0.0.1 + bearer token) — there are no
 * shell, exec, raw RPC or filesystem tools here. The bridge works even before
 * Pi Nook is running (initialize/tools/list succeed; tools return an isError
 * result when the app is unavailable).
 */
import { createNookClient, readPackageVersion, resolveRoutineTimeoutMs } from "./nook-client.mjs";

const INBOX_KINDS = ["note", "task", "link", "idea", "snippet"];
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** Protocol versions this bridge actually implements; never echo arbitrary client versions. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05"];
const DEFAULT_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RpcError";
    this.code = code;
  }
}

function noArgsSchema() {
  return { type: "object", properties: {}, additionalProperties: false };
}

const TOOL_DEFINITIONS = [
  {
    name: "nook_status",
    description:
      "Get a safe Pi Nook status summary: app version, uptime, session/inbox/focus/routines/router counts. Read-only control surface; never exposes tokens, secrets or message bodies.",
    inputSchema: noArgsSchema(),
    handler: async (_args, client) => client.get("/v1/status"),
  },
  {
    name: "nook_list_sessions",
    description:
      "List Pi Nook sessions with safe metadata only (id, title, workspace, busy, updatedAt). No message bodies or file paths beyond the workspace.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Maximum number of sessions to return." },
      },
      additionalProperties: false,
    },
    handler: async (args, client) => {
      const result = await client.get("/v1/sessions");
      if (args.limit && Array.isArray(result.sessions) && result.sessions.length > args.limit) {
        return { ...result, sessions: result.sessions.slice(0, args.limit) };
      }
      return result;
    },
  },
  {
    name: "nook_inbox_list",
    description:
      "List Inbox items with optional kind/archive/done filters and a result limit. Returns item ids, text, kinds, tags and counts.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: INBOX_KINDS, description: "Filter by inbox item kind." },
        archived: { type: "boolean", description: "true returns archived items; false (default) returns active items." },
        done: { type: "boolean", description: "Filter by done flag." },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Maximum number of items to return." },
        query: { type: "string", maxLength: 200, description: "Optional text search query." },
      },
      additionalProperties: false,
    },
    handler: async (args, client) => {
      const params = new URLSearchParams();
      if (args.kind !== undefined) params.set("kind", args.kind);
      if (args.archived !== undefined) params.set("archived", args.archived ? "true" : "false");
      if (args.done !== undefined) params.set("done", args.done ? "true" : "false");
      if (args.limit !== undefined) params.set("limit", String(args.limit));
      if (args.query !== undefined) params.set("query", args.query);
      const qs = params.toString();
      return client.get(`/v1/inbox${qs ? `?${qs}` : ""}`);
    },
  },
  {
    name: "nook_inbox_add",
    description:
      "Add a new Inbox item (note/task/link/idea/snippet) to Pi Nook. High-confidence secrets are rejected by the backend. Source is recorded as 'api'.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", minLength: 1, maxLength: 10000, description: "Item body text." },
        title: { type: "string", maxLength: 200, description: "Optional short title." },
        kind: { type: "string", enum: INBOX_KINDS, description: "Item kind (default note)." },
        tags: {
          type: "array",
          maxItems: 12,
          items: { type: "string", minLength: 1, maxLength: 32 },
          description: "Optional tags.",
        },
      },
      required: ["text"],
      additionalProperties: false,
    },
    handler: async (args, client) => {
      const body = { text: args.text, source: "api" };
      if (args.title !== undefined) body.title = args.title;
      if (args.kind !== undefined) body.kind = args.kind;
      if (args.tags !== undefined) body.tags = args.tags;
      return client.post("/v1/inbox", body);
    },
  },
  {
    name: "nook_focus_status",
    description: "Get the current Focus session state, today/week stats and recent history.",
    inputSchema: noArgsSchema(),
    handler: async (_args, client) => client.get("/v1/focus"),
  },
  {
    name: "nook_focus_start",
    description: "Start a Focus session with an optional planned duration (5–180 minutes) and label.",
    inputSchema: {
      type: "object",
      properties: {
        plannedMinutes: {
          type: "integer",
          minimum: 5,
          maximum: 180,
          description: "Planned focus duration in minutes (default 25).",
        },
        label: { type: "string", maxLength: 120, description: "Optional session label." },
      },
      additionalProperties: false,
    },
    handler: async (args, client) => {
      const body = {};
      if (args.plannedMinutes !== undefined) body.plannedMinutes = args.plannedMinutes;
      if (args.label !== undefined) body.label = args.label;
      return client.post("/v1/focus/start", body);
    },
  },
  {
    name: "nook_focus_stop",
    description: "Stop (abandon) the active Focus session. Recorded as not completed; no-op when idle.",
    inputSchema: noArgsSchema(),
    handler: async (_args, client) => client.post("/v1/focus/stop", {}),
  },
  {
    name: "nook_routines_list",
    description:
      "List Pi Nook routines with their triggers, sanitized action metadata and last-run status. Routine prompt/body text is never returned.",
    inputSchema: noArgsSchema(),
    handler: async (_args, client) => client.get("/v1/routines"),
  },
  {
    name: "nook_routine_run",
    description:
      "Manually run a configured routine by id. Same local service rules apply (permissions/sandbox preserved); result is sanitized. Uses a long timeout and server-side in-flight/idempotency dedupe.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          pattern: "^[A-Za-z0-9_-]{1,80}$",
          description: "Routine id.",
        },
        idempotencyKey: {
          type: "string",
          pattern: "^[A-Za-z0-9_.:-]{1,128}$",
          description: "Optional idempotency key; repeated runs with the same key return the cached result for 60s.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    handler: async (args, client, context = {}) => {
      const body = { id: args.id };
      if (args.idempotencyKey !== undefined) body.idempotencyKey = args.idempotencyKey;
      const timeoutMs = Number.isFinite(context.routineTimeoutMs) ? context.routineTimeoutMs : resolveRoutineTimeoutMs();
      return client.post("/v1/routines/run", body, { timeoutMs });
    },
  },
  {
    name: "nook_router_preview",
    description:
      "Preview the Model Router decision for a prompt without persisting the prompt. Returns decision, target, reason, task classification and guard status.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", minLength: 1, maxLength: 200000, description: "Prompt text to classify (in-memory only)." },
        currentProvider: { type: "string", maxLength: 200, description: "Current provider id." },
        currentModelId: { type: "string", maxLength: 200, description: "Current model id." },
        thinking: { type: "string", enum: THINKING_LEVELS, description: "Current thinking level." },
        sessionId: { type: "string", maxLength: 120, description: "Optional session id for session budget context." },
        contextTokens: { type: "integer", minimum: 0, maximum: 10000000, description: "Estimated context tokens." },
        hasImages: { type: "boolean", description: "Whether the request includes images." },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
    handler: async (args, client) => client.post("/v1/router/preview", { ...args }),
  },
  {
    name: "nook_usage_summary",
    description: "Get the local Model Router usage summary (today/month/session token and cost rollups plus guard status).",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string", maxLength: 120, description: "Optional session id for session rollup." },
      },
      additionalProperties: false,
    },
    handler: async (args, client) => {
      const qs = args.sessionId ? `?sessionId=${encodeURIComponent(args.sessionId)}` : "";
      return client.get(`/v1/router/usage${qs}`);
    },
  },
];

const TOOL_MAP = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

/** Public tool catalog (schemas + descriptions only). */
export const TOOLS = TOOL_DEFINITIONS.map((tool) => ({
  name: tool.name,
  description: tool.description,
  inputSchema: tool.inputSchema,
}));

export const TOOL_NAMES = TOOLS.map((tool) => tool.name);

function validateSchema(schema, value, at = "arguments") {
  const errors = [];
  if (!schema || typeof schema !== "object") return errors;
  const type = schema.type;
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      errors.push(`${at} must be an object`);
      return errors;
    }
    const props = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) errors.push(`${at}.${key} is required`);
      }
    }
    for (const [key, item] of Object.entries(value)) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) {
        if (schema.additionalProperties === false) errors.push(`${at}.${key} is not allowed`);
        continue;
      }
      errors.push(...validateSchema(props[key], item, `${at}.${key}`));
    }
    return errors;
  }
  if (type === "string") {
    if (typeof value !== "string") {
      errors.push(`${at} must be a string`);
      return errors;
    }
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push(`${at} must be at least ${schema.minLength} characters`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push(`${at} must be at most ${schema.maxLength} characters`);
    }
    if (typeof schema.pattern === "string") {
      let re = null;
      try {
        re = new RegExp(schema.pattern);
      } catch {
        re = null;
      }
      if (re && !re.test(value)) errors.push(`${at} has an invalid format`);
    }
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
      errors.push(`${at} must be one of: ${schema.enum.join(", ")}`);
    }
    return errors;
  }
  if (type === "integer" || type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value) || (type === "integer" && !Number.isInteger(value))) {
      errors.push(`${at} must be ${type === "integer" ? "an integer" : "a number"}`);
      return errors;
    }
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${at} must be >= ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${at} must be <= ${schema.maximum}`);
    return errors;
  }
  if (type === "boolean") {
    if (typeof value !== "boolean") errors.push(`${at} must be a boolean`);
    return errors;
  }
  if (type === "array") {
    if (!Array.isArray(value)) {
      errors.push(`${at} must be an array`);
      return errors;
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push(`${at} must have at most ${schema.maxItems} items`);
    }
    if (schema.items && typeof schema.items === "object") {
      value.forEach((item, index) => {
        errors.push(...validateSchema(schema.items, item, `${at}[${index}]`));
      });
    }
    return errors;
  }
  return errors;
}

async function dispatchMethod(method, params, context) {
  if (params !== undefined && params !== null && (typeof params !== "object" || Array.isArray(params))) {
    throw new RpcError(-32602, "Invalid params");
  }
  const safeParams = params && typeof params === "object" ? params : {};
  if (method === "initialize") {
    const requested =
      typeof safeParams.protocolVersion === "string" && safeParams.protocolVersion.trim()
        ? safeParams.protocolVersion.trim().slice(0, 64)
        : DEFAULT_PROTOCOL_VERSION;
    // Respond only with a version we actually implement (protocol negotiation).
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
    return {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "pi-nook", version: context.version },
    };
  }
  if (method === "notifications/initialized") return {};
  if (method === "ping") return {};
  if (method === "tools/list") {
    return {
      tools: TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: JSON.parse(JSON.stringify(tool.inputSchema)),
      })),
    };
  }
  if (method === "tools/call") {
    const name = safeParams.name;
    if (typeof name !== "string" || !name.trim()) throw new RpcError(-32602, "Invalid params: tool name is required");
    const rawArgs = safeParams.arguments === undefined ? {} : safeParams.arguments;
    if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
      throw new RpcError(-32602, "Invalid params: arguments must be an object");
    }
    const tool = TOOL_MAP.get(name);
    if (!tool) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ ok: false, error: { code: "UNKNOWN_TOOL", message: `Unknown tool: ${name}` } }),
          },
        ],
        isError: true,
      };
    }
    const errors = validateSchema(tool.inputSchema, rawArgs);
    if (errors.length) throw new RpcError(-32602, `Invalid params: ${errors[0]}`);
    const args = { ...rawArgs };
    try {
      const payload = await tool.handler(args, context.client, context);
      return { content: [{ type: "text", text: JSON.stringify(payload) }], isError: false };
    } catch (error) {
      const code = error && typeof error.code === "string" && error.code ? error.code : "EAPI";
      const message = error && typeof error.message === "string" && error.message ? error.message : "Pi Nook request failed";
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: false, error: { code, message } }) }],
        isError: true,
      };
    }
  }
  throw new RpcError(-32601, "Method not found");
}

/** Handle one parsed JSON-RPC message. Returns the response object or null for notifications. */
export async function handleJsonRpcMessage(message, context = {}) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
  }
  const hasId = Object.prototype.hasOwnProperty.call(message, "id");
  const id = hasId ? message.id : null;
  const isNotification = !hasId;
  if (hasId && id !== null && typeof id !== "string" && typeof id !== "number") {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
  }
  const method = message.method;
  if (typeof method !== "string" || !method) {
    if (isNotification) return null;
    return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request" } };
  }
  if (message.jsonrpc !== undefined && message.jsonrpc !== "2.0") {
    if (isNotification) return null;
    return { jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request" } };
  }
  const version = typeof context.version === "string" && context.version ? context.version : readPackageVersion();
  const client = context.client || createNookClient({ env: context.env || process.env });
  const routineTimeoutMs = Number.isFinite(context.routineTimeoutMs)
    ? context.routineTimeoutMs
    : resolveRoutineTimeoutMs(context.env || process.env);
  try {
    const result = await dispatchMethod(method, message.params, { client, version, routineTimeoutMs });
    if (isNotification) return null;
    return { jsonrpc: "2.0", id, result };
  } catch (error) {
    if (isNotification) return null;
    if (error instanceof RpcError) {
      return { jsonrpc: "2.0", id, error: { code: error.code, message: error.message } };
    }
    return { jsonrpc: "2.0", id, error: { code: -32603, message: "Internal error" } };
  }
}

/**
 * Run the newline-delimited JSON-RPC loop until the input stream ends.
 * Only protocol responses are written to `output`; nothing is logged to stdout.
 */
export function runMcpBridge(options = {}) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const version = typeof options.version === "string" && options.version ? options.version : readPackageVersion();
  const client =
    options.client ||
    createNookClient({
      env: options.env || process.env,
      configRoot: options.configRoot,
      timeoutMs: options.timeoutMs,
    });
  const routineTimeoutMs = Number.isFinite(options.routineTimeoutMs)
    ? options.routineTimeoutMs
    : resolveRoutineTimeoutMs(options.env || process.env);

  let buffer = "";
  let resolved = false;
  let resolveFn = null;
  const inFlight = new Set();

  const writeLine = (payload) => {
    if (!output || typeof output.write !== "function") return;
    try {
      output.write(JSON.stringify(payload) + "\n");
    } catch {
      // never crash the bridge on a closed stdout
    }
  };

  const processLine = async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeLine({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    let response = null;
    try {
      response = await handleJsonRpcMessage(parsed, { client, version, routineTimeoutMs });
    } catch {
      const hasId = parsed && typeof parsed === "object" && Object.prototype.hasOwnProperty.call(parsed, "id");
      response = { jsonrpc: "2.0", id: hasId ? parsed.id : null, error: { code: -32603, message: "Internal error" } };
    }
    if (response !== null && response !== undefined) writeLine(response);
  };

  // Handle independent JSON-RPC messages concurrently so a slow tools/call
  // (e.g. a routine run) does not block ping/other unrelated requests.
  const runLine = (line) => {
    const task = processLine(line)
      .catch(() => {})
      .finally(() => {
        inFlight.delete(task);
      });
    inFlight.add(task);
    return task;
  };

  const done = () => {
    if (resolved) return;
    resolved = true;
    if (buffer.trim()) {
      const line = buffer;
      buffer = "";
      runLine(line);
    }
    const waitAll = async () => {
      while (inFlight.size > 0) {
        await Promise.allSettled([...inFlight]);
      }
      resolveFn?.();
    };
    void waitAll();
  };

  return new Promise((resolve) => {
    resolveFn = resolve;
    input.on("data", (chunk) => {
      buffer += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        runLine(line);
      }
    });
    input.on("end", done);
    input.on("close", done);
    input.on("error", done);
    input.resume?.();
  });
}

/**
 * Shared connection resolution and loopback HTTP client for the `nook` CLI
 * and the optional MCP stdio bridge.
 *
 * Connection sources (in order):
 *   1. PI_NOOK_API_URL + PI_NOOK_API_TOKEN (both required together)
 *   2. <configRoot>/local-api.json, where configRoot is the stable Pi Nook
 *      config root: PI_NOOK_CONFIG_DIR || $XDG_CONFIG_HOME/pi-nook ||
 *      ~/.config/pi-nook. It intentionally does NOT follow PI_NOOK_AGENT_DIR
 *      or prefs.agentDir (agent data can live elsewhere).
 *
 * The token is never printed, logged or included in error messages.
 */
import { readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export const UNAVAILABLE_MESSAGE = "Pi Nook is not running / local API unavailable";
export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_ROUTINE_TIMEOUT_MS = 120_000;
export const MAX_ROUTINE_TIMEOUT_MS = 600_000;
export const CONNECTION_FILENAME = "local-api.json";

export class NookClientError extends Error {
  constructor(message, code = "EAPI", status = 0, details = undefined) {
    super(message);
    this.name = "NookClientError";
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

function envValue(env, name) {
  const value = env && typeof env === "object" ? env[name] : undefined;
  return typeof value === "string" ? value.trim() : "";
}

export function resolveConfigRoot(env = process.env, home = os.homedir()) {
  const explicit = envValue(env, "PI_NOOK_CONFIG_DIR");
  if (explicit) return path.resolve(explicit);
  const xdg = envValue(env, "XDG_CONFIG_HOME");
  if (xdg) return path.resolve(xdg, "pi-nook");
  return path.resolve(home || os.homedir(), ".config", "pi-nook");
}

function positiveInt(raw, min, max) {
  if (typeof raw !== "string" || !/^\d+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

/** Default request timeout (PI_NOOK_TIMEOUT_MS override for slow hosts/tests). */
export function resolveDefaultTimeoutMs(env = process.env) {
  return positiveInt(envValue(env, "PI_NOOK_TIMEOUT_MS"), 50, MAX_ROUTINE_TIMEOUT_MS) ?? DEFAULT_TIMEOUT_MS;
}

/** Manual routine runs can legitimately wait for a cold Pi RPC start. */
export function resolveRoutineTimeoutMs(env = process.env) {
  return positiveInt(envValue(env, "PI_NOOK_ROUTINE_TIMEOUT_MS"), 50, MAX_ROUTINE_TIMEOUT_MS) ?? DEFAULT_ROUTINE_TIMEOUT_MS;
}

function isLoopbackHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

/** Validate and normalize a loopback http URL (always connects via 127.0.0.1). */
export function normalizeLocalApiUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  if (!isLoopbackHost(url.hostname)) return null;
  if (!url.port) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  if (url.search || url.hash) return null;
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `http://127.0.0.1:${port}`;
}

export function parseConnectionInfo(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.version !== 1) return null;
  const url = normalizeLocalApiUrl(raw.url);
  if (!url) return null;
  const port = Number(raw.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (Number(new URL(url).port) !== port) return null;
  if (typeof raw.token !== "string" || !/^[A-Za-z0-9_-]{16,512}$/.test(raw.token)) return null;
  return { url, token: raw.token, port };
}

export function resolveConnection(options = {}) {
  const env = options.env || process.env;
  const envUrl = envValue(env, "PI_NOOK_API_URL");
  const envToken = envValue(env, "PI_NOOK_API_TOKEN");
  if (envUrl || envToken) {
    if (!envUrl || !envToken) {
      throw new NookClientError(
        `${UNAVAILABLE_MESSAGE}: set both PI_NOOK_API_URL and PI_NOOK_API_TOKEN`,
        "UNAVAILABLE",
      );
    }
    const url = normalizeLocalApiUrl(envUrl);
    if (!url) {
      throw new NookClientError(
        `${UNAVAILABLE_MESSAGE}: PI_NOOK_API_URL must be a loopback http URL`,
        "UNAVAILABLE",
      );
    }
    if (!/^[A-Za-z0-9_-]{16,512}$/.test(envToken)) {
      throw new NookClientError(`${UNAVAILABLE_MESSAGE}: PI_NOOK_API_TOKEN is invalid`, "UNAVAILABLE");
    }
    return { url, token: envToken, port: Number(new URL(url).port), source: "env" };
  }
  const configRoot = options.configRoot ? path.resolve(options.configRoot) : resolveConfigRoot(env);
  const file = path.join(configRoot, CONNECTION_FILENAME);
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    throw new NookClientError(UNAVAILABLE_MESSAGE, "UNAVAILABLE");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new NookClientError(UNAVAILABLE_MESSAGE, "UNAVAILABLE");
  }
  const info = parseConnectionInfo(parsed);
  if (!info) throw new NookClientError(UNAVAILABLE_MESSAGE, "UNAVAILABLE");
  return { ...info, source: "file", file };
}

/**
 * Perform a single loopback API request. Rejects with NookClientError on
 * connection failures, timeouts and non-2xx structured API errors.
 */
export function requestLocalApi(connection, method, apiPath, options = {}) {
  const timeoutMs =
    Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const apiUrl = new URL(apiPath, `${connection.url}/`);
  if (`${apiUrl.protocol}//${apiUrl.host}` !== connection.url) {
    return Promise.reject(new NookClientError("Invalid local API path", "EINVAL"));
  }
  const body = options.body === undefined ? null : Buffer.from(JSON.stringify(options.body), "utf8");

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };

    const headers = { Accept: "application/json", Connection: "close" };
    if (connection.token) headers.Authorization = `Bearer ${connection.token}`;
    if (body) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(body.length);
    }

    let req;
    try {
      req = http.request(
        {
          protocol: apiUrl.protocol,
          hostname: apiUrl.hostname,
          port: apiUrl.port,
          path: `${apiUrl.pathname}${apiUrl.search}`,
          method,
          headers,
        },
        (res) => {
          const chunks = [];
          let size = 0;
          res.on("data", (chunk) => {
            size += chunk.length;
            if (size > 8 * 1024 * 1024) {
              try {
                res.destroy();
              } catch {
                // ignore
              }
              finish(reject, new NookClientError("Response from Pi Nook was too large", "EAPI", res.statusCode));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8").trim();
            let parsed = null;
            if (text) {
              try {
                parsed = JSON.parse(text);
              } catch {
                finish(reject, new NookClientError("Invalid response from Pi Nook local API", "EAPI", res.statusCode));
                return;
              }
            }
            const status = res.statusCode || 0;
            if (status >= 400) {
              const err =
                parsed && typeof parsed === "object" && parsed.error && typeof parsed.error === "object"
                  ? parsed.error
                  : {};
              const code = typeof err.code === "string" && err.code ? err.code : status === 401 ? "UNAUTHORIZED" : "EAPI";
              let message =
                typeof err.message === "string" && err.message
                  ? err.message
                  : `Pi Nook local API request failed (HTTP ${status})`;
              if (status === 401) {
                message = "Unauthorized: local API token is missing or stale (restart Pi Nook)";
              }
              finish(reject, new NookClientError(message, code, status, parsed || undefined));
              return;
            }
            if (!parsed || typeof parsed !== "object") {
              finish(reject, new NookClientError("Empty response from Pi Nook local API", "EAPI", status));
              return;
            }
            finish(resolve, parsed);
          });
          res.on("error", () => finish(reject, new NookClientError(UNAVAILABLE_MESSAGE, "UNAVAILABLE")));
          res.on("aborted", () => finish(reject, new NookClientError(UNAVAILABLE_MESSAGE, "UNAVAILABLE")));
        },
      );
    } catch {
      finish(reject, new NookClientError("Pi Nook local API request failed", "EAPI"));
      return;
    }

    timer = setTimeout(() => {
      try {
        req.destroy();
      } catch {
        // ignore
      }
      finish(reject, new NookClientError("Pi Nook local API request timed out", "ETIMEDOUT"));
    }, timeoutMs);
    timer.unref?.();

    req.on("error", (error) => {
      const code = error && typeof error.code === "string" ? error.code : "";
      if (["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENOENT", "ENOTFOUND", "EPIPE"].includes(code)) {
        finish(reject, new NookClientError(UNAVAILABLE_MESSAGE, "UNAVAILABLE"));
      } else {
        finish(reject, new NookClientError("Pi Nook local API request failed", "EAPI"));
      }
    });
    if (body) req.write(body);
    req.end();
  });
}

/** Create a lazily-connecting client (re-reads env/file on each call so token rotation works). */
export function createNookClient(options = {}) {
  const env = options.env || process.env;
  const configured = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : null;
  const timeoutMs = configured ?? resolveDefaultTimeoutMs(env);
  const configRoot = options.configRoot;
  const resolve = () => resolveConnection({ env, configRoot });
  const request = (method, apiPath, callOptions = {}) => {
    const connection = resolve();
    return requestLocalApi(connection, method, apiPath, { timeoutMs, ...callOptions });
  };
  return {
    resolveConnection: resolve,
    get: (apiPath, callOptions = {}) => request("GET", apiPath, callOptions),
    post: (apiPath, body = {}, callOptions = {}) => request("POST", apiPath, { ...callOptions, body }),
    request,
  };
}

/** Package version (used by CLI --version and MCP serverInfo). */
export function readPackageVersion() {
  try {
    const pkgUrl = new URL("../../package.json", import.meta.url);
    const parsed = JSON.parse(readFileSync(pkgUrl, "utf8"));
    return typeof parsed?.version === "string" && parsed.version.trim() ? parsed.version.trim() : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

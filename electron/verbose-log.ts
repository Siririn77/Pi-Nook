import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

const MAX_LOG_BYTES = 8 * 1024 * 1024;
const MAX_LOG_FILES = 3;
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const SENSITIVE_KEY_RE = /^(?:.*(?:authorization|password|passwd|secret|credential|api[_-]?key|private[_-]?key)|.*token)$/i;
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-***"],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, "$1***"],
  [/((?:api[_-]?key|authorization|password|passwd|secret|token|access[_-]?token|refresh[_-]?token|client[_-]?secret)"?\s*[:=]\s*"?)([^"\s,;}]+)/gi, "$1***"],
  [/\b(x-api-key\s*[:=]\s*)\S+/gi, "$1***"],
];

export function truthyFlag(value: unknown): boolean {
  const text = String(value ?? "").trim().toLowerCase();
  return text === "1" || text === "true" || text === "yes" || text === "on";
}

export function resolveVerboseAgentDir(agentDir?: string): string {
  if (agentDir && agentDir.trim()) return agentDir;
  if (process.env.PI_NOOK_AGENT_DIR) return process.env.PI_NOOK_AGENT_DIR;
  if (process.env.PI_CODING_AGENT_DIR) return process.env.PI_CODING_AGENT_DIR;
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(xdg, "pi-nook", "agent");
}

export function isVerboseLogEnabled(agentDir?: string): boolean {
  const env = process.env.PI_NOOK_VERBOSE_LOG;
  if (env !== undefined && String(env).trim() !== "") {
    return truthyFlag(env);
  }
  try {
    const settingsFile = path.join(resolveVerboseAgentDir(agentDir), "settings.json");
    if (!existsSync(settingsFile)) return false;
    const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
    return settings?.verboseLog === true || settings?.verbose?.enabled === true;
  } catch {
    return false;
  }
}

export function verboseLogsDir(agentDir?: string): string {
  return path.join(resolveVerboseAgentDir(agentDir), "logs");
}

function dateStamp(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

export function verboseLogFile(agentDir?: string, date = new Date()): string {
  return path.join(verboseLogsDir(agentDir), `verbose-${dateStamp(date)}.jsonl`);
}

function rotateIfNeeded(dir: string, file: string): void {
  try {
    if (!existsSync(file)) return;
    const stat = statSync(file);
    if (stat.size < MAX_LOG_BYTES) return;
    for (let i = MAX_LOG_FILES; i >= 1; i -= 1) {
      const from = i === 1 ? file : `${file}.${i - 1}`;
      const to = `${file}.${i}`;
      if (existsSync(from)) {
        if (i === MAX_LOG_FILES && existsSync(to)) unlinkSync(to);
        renameSync(from, to);
      }
    }
  } catch {
    // best effort
  }
}

function pruneOldLogs(dir: string): void {
  try {
    const cutoff = Date.now() - RETENTION_MS;
    for (const name of readdirSync(dir)) {
      if (!/^verbose-\d{8}\.jsonl(?:\.\d+)?$/.test(name)) continue;
      const file = path.join(dir, name);
      try {
        if (statSync(file).mtimeMs < cutoff) unlinkSync(file);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

let lastPruneDay = "";

export function redactValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value == null) return value;
  if (depth > 6) return "[depth-limit]";
  if (typeof value === "string") {
    let text = value;
    for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement);
    return text;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return String(value);
  if (typeof value === "function") return "[function]";
  if (typeof value === "undefined") return undefined;
  if (typeof value !== "object") return String(value);
  if (seen.has(value as object)) return "[circular]";
  seen.add(value as object);
  if (Array.isArray(value)) {
    return value.slice(0, 80).map((item) => redactValue(item, depth + 1, seen));
  }
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (count >= 160) {
      out.__truncatedKeys = true;
      break;
    }
    count += 1;
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = item == null || item === "" ? item : "[redacted]";
    } else if (/^headers$/i.test(key) && item && typeof item === "object" && !Array.isArray(item)) {
      const headers: Record<string, unknown> = {};
      for (const [hk, hv] of Object.entries(item as Record<string, unknown>)) {
        headers[hk] = SENSITIVE_KEY_RE.test(hk) ? "[redacted]" : redactValue(hv, depth + 1, seen);
      }
      out[key] = headers;
    } else {
      out[key] = redactValue(item, depth + 1, seen);
    }
  }
  return out;
}

export function shortHash(value: unknown): string {
  const text = typeof value === "string" ? value : safeJson(value);
  return createHash("sha1").update(text).digest("hex").slice(0, 12);
}

export function summarizeText(value: unknown, previewChars = 160): { chars: number; sha1: string; preview: string } {
  const text = typeof value === "string" ? value : safeJson(value);
  return { chars: text.length, sha1: shortHash(text), preview: text.slice(0, previewChars) };
}

export function clipText(value: unknown, maxChars = 1200): string {
  const text = typeof value === "string" ? value : safeJson(value);
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}… [${text.length} chars, sha1:${shortHash(text)}]`;
}

export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, (_key, item) => {
      if (typeof item === "bigint") return String(item);
      if (typeof item === "undefined") return undefined;
      if (typeof item === "function") return "[function]";
      return item;
    });
  } catch {
    return String(value);
  }
}

export function appendVerboseLog(
  agentDir: string | undefined,
  event: string,
  data: Record<string, unknown> = {},
  source = "main",
): void {
  try {
    const dir = verboseLogsDir(agentDir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = verboseLogFile(agentDir);
    rotateIfNeeded(dir, file);
    const day = dateStamp(new Date());
    if (lastPruneDay !== day) {
      lastPruneDay = day;
      pruneOldLogs(dir);
    }
    const record = {
      ts: new Date().toISOString(),
      pid: process.pid,
      source,
      event,
      data: redactValue(data),
    };
    appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      // best effort
    }
    const stderrEnabled = process.env.PI_NOOK_VERBOSE_LOG_STDERR !== "0";
    if (stderrEnabled) {
      const line = `[verbose] ${event} ${clipText(record.data, 600)}\n`;
      try {
        process.stderr.write(line);
      } catch {
        // ignore
      }
    }
  } catch {
    // verbose logging must never break the app
  }
}

export function vlog(event: string, data: Record<string, unknown> = {}, agentDir?: string): void {
  if (!isVerboseLogEnabled(agentDir)) return;
  appendVerboseLog(agentDir ?? resolveVerboseAgentDir(agentDir), event, data, "main");
}

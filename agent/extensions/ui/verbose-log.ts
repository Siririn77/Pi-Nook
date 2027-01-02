/**
 * Opt-in verbose JSONL logger for Pi extensions (PI_NOOK_VERBOSE_LOG=1 or
 * settings.json { verboseLog: true }). Writes to <agentDir>/logs/verbose-YYYYMMDD.jsonl
 * with 0600 permissions, daily/size rotation, secret redaction and stderr mirror.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { isSensitiveKey, redactSecretText } from "./secret-redaction.ts";

const MAX_LOG_BYTES = 8 * 1024 * 1024;
const MAX_LOG_FILES = 3;
const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

function truthyFlag(value: unknown): boolean {
	const text = String(value ?? "").trim().toLowerCase();
	return text === "1" || text === "true" || text === "yes" || text === "on";
}

export function verboseAgentDir(): string {
	if (process.env.PI_NOOK_AGENT_DIR) return process.env.PI_NOOK_AGENT_DIR;
	if (process.env.PI_CODING_AGENT_DIR) return process.env.PI_CODING_AGENT_DIR;
	const explicitConfig = process.env.PI_NOOK_CONFIG_DIR;
	if (explicitConfig && explicitConfig.trim()) return path.join(path.resolve(explicitConfig.trim()), "agent");
	const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
	return path.join(xdg, "pi-nook", "agent");
}

interface VerboseSettingsCacheEntry {
	enabled: boolean;
	exists: boolean;
	isFile: boolean;
	stamp: string;
}

const verboseSettingsCache = new Map<string, VerboseSettingsCacheEntry>();

function verboseSettingsStamp(stat: { mtimeMs: number; ctimeMs: number; size: number; ino: number }): string {
	return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
}

export function isVerboseEnabled(): boolean {
	const env = process.env.PI_NOOK_VERBOSE_LOG;
	if (env !== undefined && String(env).trim() !== "") return truthyFlag(env);
	const settingsFile = path.join(verboseAgentDir(), "settings.json");
	const cached = verboseSettingsCache.get(settingsFile);
	try {
		const stat = statSync(settingsFile);
		const isFile = stat.isFile();
		const stamp = verboseSettingsStamp(stat);
		if (cached && cached.exists && cached.isFile === isFile && cached.stamp === stamp) {
			return cached.enabled;
		}
		let enabled = false;
		if (isFile) {
			try {
				const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
				enabled = settings?.verboseLog === true || settings?.verbose?.enabled === true;
			} catch {
				enabled = false;
			}
		}
		verboseSettingsCache.set(settingsFile, { enabled, exists: true, isFile, stamp });
		return enabled;
	} catch {
		if (!cached || cached.exists) {
			verboseSettingsCache.set(settingsFile, { enabled: false, exists: false, isFile: false, stamp: "" });
		}
		return false;
	}
}

function dateStamp(date: Date): string {
	return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
}

export function verboseLogFile(date = new Date(), agentDir = verboseAgentDir()): string {
	return path.join(agentDir, "logs", `verbose-${dateStamp(date)}.jsonl`);
}

export function verbosePayloadFile(date = new Date(), agentDir = verboseAgentDir()): string {
	return path.join(agentDir, "logs", `verbose-payload-${dateStamp(date)}.jsonl`);
}

export function redactValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
	if (value == null) return value;
	if (depth > 6) return "[depth-limit]";
	if (typeof value === "string") {
		return redactSecretText(value, "***");
	}
	if (typeof value === "number" || typeof value === "boolean") return value;
	if (typeof value === "bigint") return String(value);
	if (typeof value === "function") return "[function]";
	if (typeof value === "undefined") return undefined;
	if (typeof value !== "object") return String(value);
	if (seen.has(value as object)) return "[circular]";
	seen.add(value as object);
	if (Array.isArray(value)) return value.slice(0, 80).map((item) => redactValue(item, depth + 1, seen));
	const out: Record<string, unknown> = {};
	let count = 0;
	for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
		if (count >= 160) {
			out.__truncatedKeys = true;
			break;
		}
		count += 1;
		if (isSensitiveKey(key)) {
			out[key] = item == null || item === "" ? item : "[redacted]";
		} else if (/^headers$/i.test(key) && item && typeof item === "object" && !Array.isArray(item)) {
			const headers: Record<string, unknown> = {};
			for (const [hk, hv] of Object.entries(item as Record<string, unknown>)) {
				headers[hk] = isSensitiveKey(hk) ? "[redacted]" : redactValue(hv, depth + 1, seen);
			}
			out[key] = headers;
		} else {
			out[key] = redactValue(item, depth + 1, seen);
		}
	}
	return out;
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

export function shortHash(value: unknown): string {
	const text = typeof value === "string" ? value : safeJson(value);
	return createHash("sha1").update(text).digest("hex").slice(0, 12);
}

export function summarizeText(value: unknown, previewChars = 160): { chars: number; sha1: string; preview: string } {
	const text = typeof value === "string" ? value : safeJson(value);
	return { chars: text.length, sha1: shortHash(text), preview: redactSecretText(text, "***").slice(0, previewChars) };
}

export function clipText(value: unknown, maxChars = 1200): string {
	const raw = typeof value === "string" ? value : safeJson(value);
	const text = redactSecretText(raw, "***");
	if (text.length <= maxChars) return text;
	return `${text.slice(0, maxChars)}… [${text.length} chars, sha1:${shortHash(raw)}]`;
}

let lastPruneDay = "";

function rotateIfNeeded(dir: string, file: string): void {
	try {
		if (!existsSync(file)) return;
		if (statSync(file).size < MAX_LOG_BYTES) return;
		for (let i = MAX_LOG_FILES; i >= 1; i -= 1) {
			const from = i === 1 ? file : `${file}.${i - 1}`;
			const to = `${file}.${i}`;
			if (!existsSync(from)) continue;
			if (i === MAX_LOG_FILES && existsSync(to)) unlinkSync(to);
			renameSync(from, to);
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

export function vlog(event: string, data: Record<string, unknown> = {}, opts: { source?: string; stderr?: boolean } = {}): void {
	if (!isVerboseEnabled()) return;
	try {
		const agentDir = verboseAgentDir();
		const dir = path.join(agentDir, "logs");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const file = verboseLogFile(new Date(), agentDir);
		rotateIfNeeded(dir, file);
		const day = dateStamp(new Date());
		if (lastPruneDay !== day) {
			lastPruneDay = day;
			pruneOldLogs(dir);
		}
		const record = {
			ts: new Date().toISOString(),
			pid: process.pid,
			source: opts.source || "pi-extension",
			event,
			data: redactValue(data),
		};
		appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
		try {
			chmodSync(file, 0o600);
		} catch {
			// best effort
		}
		if (opts.stderr !== false && process.env.PI_NOOK_VERBOSE_LOG_STDERR !== "0") {
			try {
				process.stderr.write(`[verbose] ${event} ${clipText(record.data, 600)}\n`);
			} catch {
				// ignore
			}
		}
	} catch {
		// verbose logging must never break the agent
	}
}

/** Write the full redacted provider payload (opt-in with PI_NOOK_VERBOSE_PAYLOAD=1). */
export function vlogPayload(event: string, data: Record<string, unknown> = {}): void {
	if (!isVerboseEnabled()) return;
	try {
		const agentDir = verboseAgentDir();
		const dir = path.join(agentDir, "logs");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const file = verbosePayloadFile(new Date(), agentDir);
		rotateIfNeeded(dir, file);
		const payload = redactValue(data);
		const text = safeJson(payload);
		const record = {
			ts: new Date().toISOString(),
			pid: process.pid,
			source: "pi-extension",
			event,
			data: text.length > 200_000 ? { clipped: clipText(text, 200_000) } : payload,
		};
		appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
		try {
			chmodSync(file, 0o600);
		} catch {
			// best effort
		}
	} catch {
		// verbose logging must never break the agent
	}
}

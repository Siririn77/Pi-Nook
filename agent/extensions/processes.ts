/**
 * background_process — start, inspect, wait on and stop long-running workspace
 * processes (dev servers, watchers, long builds/tests) during a session.
 *
 * Strictly Build-only: hidden by filterToolsForMode and blocked by plan.ts in
 * Ask/Plan, with a defense-in-depth mode check inside the tool itself.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	buildSandboxChildEnv,
	DEFAULT_PERMISSIONS,
	derivePiNookConfigRoot,
	normalizePermissionsConfig,
	scrubAgentChildEnv,
	type PermissionsConfig,
	type SandboxStatus,
} from "./ui/permission-policy.ts";
import { getRuntimeState } from "./ui/runtime-state.ts";
import { verboseAgentDir, vlog } from "./ui/verbose-log.ts";

const MAX_ACTIVE = 16;
const MAX_FINISHED = 40;
const MAX_BUFFER_CHARS = 120_000;
const MAX_WAIT_MS = 120_000;
const DEFAULT_WAIT_MS = 15_000;
const STOP_GRACE_MS = 2000;
const TOOL_NAME = "background_process";

type ProcessStatus = "running" | "exited" | "failed" | "stopped";

class RingBuffer {
	private text = "";
	totalChars = 0;
	droppedChars = 0;

	append(chunk: string): void {
		if (!chunk) return;
		this.totalChars += chunk.length;
		this.text += chunk;
		if (this.text.length > MAX_BUFFER_CHARS) {
			const drop = this.text.length - MAX_BUFFER_CHARS;
			this.text = this.text.slice(drop);
			this.droppedChars += drop;
		}
	}

	tail(maxChars = 8000): string {
		if (maxChars <= 0) return "";
		return this.text.length > maxChars ? this.text.slice(-maxChars) : this.text;
	}

	get chars(): number {
		return this.text.length;
	}

	get lines(): number {
		if (!this.text) return 0;
		let count = 0;
		for (let i = 0; i < this.text.length; i += 1) if (this.text.charCodeAt(i) === 10) count += 1;
		return count;
	}
}

interface ManagedProcess {
	id: string;
	name: string;
	command: string;
	cwd: string;
	group: string;
	pid: number | null;
	child: ChildProcess | null;
	status: ProcessStatus;
	exitCode: number | null;
	signal: string | null;
	error: string | null;
	startedAt: number;
	endedAt: number | null;
	stdout: RingBuffer;
	stderr: RingBuffer;
	waiters: Array<(done: boolean) => void>;
	stopRequested: boolean;
}

const processes = new Map<string, ManagedProcess>();
let sequence = 0;
let shuttingDown = false;

function clip(value: string, max = 500): string {
	const text = String(value ?? "");
	return text.length > max ? `${text.slice(0, max)}… [${text.length} chars]` : text;
}

function relativeCwd(root: string, cwd: string): string {
	const rel = path.relative(root, cwd);
	return rel ? rel : ".";
}

function validateCwd(root: string, requested: unknown): { cwd?: string; error?: string } {
	let workspace = path.resolve(root || process.cwd());
	let requestedPath = workspace;
	if (typeof requested === "string" && requested.trim()) {
		requestedPath = path.resolve(workspace, requested.trim());
	}
	try {
		workspace = realpathSync(workspace);
		requestedPath = realpathSync(requestedPath);
	} catch {
		// Fall back to lexical checks below; missing paths are reported separately.
	}
	const rel = path.relative(workspace, requestedPath);
	if (rel.startsWith("..") || path.isAbsolute(rel)) {
		return { error: `cwd must stay inside the workspace (${workspace}); got ${requestedPath}` };
	}
	if (!existsSync(requestedPath)) return { error: `cwd does not exist: ${requestedPath}` };
	try {
		if (!statSync(requestedPath).isDirectory()) return { error: `cwd is not a directory: ${requestedPath}` };
	} catch {
		return { error: `cwd is not accessible: ${requestedPath}` };
	}
	return { cwd: requestedPath };
}

function killTree(entry: ManagedProcess, signal: NodeJS.Signals): void {
	const child = entry.child;
	const pid = entry.pid;
	if (!child && !pid) return;
	if (process.platform === "win32") {
		if (pid) {
			try {
				spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
			} catch {
				// ignore
			}
		}
		return;
	}
	if (pid) {
		try {
			process.kill(-pid, signal);
			return;
		} catch {
			// fall back to direct child signal
		}
	}
	try {
		child?.kill(signal);
	} catch {
		// already gone
	}
}

function summary(entry: ManagedProcess): Record<string, unknown> {
	return {
		id: entry.id,
		name: entry.name,
		group: entry.group,
		command: clip(entry.command, 240),
		cwd: entry.cwd,
		pid: entry.pid,
		status: entry.status,
		exitCode: entry.exitCode,
		signal: entry.signal,
		startedAt: new Date(entry.startedAt).toISOString(),
		endedAt: entry.endedAt ? new Date(entry.endedAt).toISOString() : null,
		durationMs: Math.max(0, (entry.endedAt || Date.now()) - entry.startedAt),
		stdoutChars: entry.stdout.totalChars,
		stderrChars: entry.stderr.totalChars,
		stdoutLines: entry.stdout.lines,
		stderrLines: entry.stderr.lines,
		error: entry.error,
	};
}

function result(text: string, details: Record<string, unknown>, isError = false) {
	return {
		content: [{ type: "text" as const, text }],
		details: { tool: TOOL_NAME, isError, ...details },
	};
}

function errorResult(message: string, extra: Record<string, unknown> = {}) {
	return result(message, { action: extra.action ?? "error", ...extra }, true);
}

function resolveRoot(ctx: ExtensionContext): string {
	return path.resolve(typeof (ctx as any)?.cwd === "string" && (ctx as any).cwd ? (ctx as any).cwd : process.cwd());
}

function formatLogs(entry: ManagedProcess, options: { stream?: string; lines?: number; maxChars?: number } = {}): string {
	const stream = String(options.stream || "both").toLowerCase();
	const maxChars = Math.max(200, Math.min(60_000, Number(options.maxChars) || 12_000));
	const lineLimit = Math.max(1, Math.min(2000, Number(options.lines) || 120));
	const tailByLines = (text: string) => {
		const lines = text.split("\n");
		const sliced = lines.slice(-lineLimit);
		return sliced.join("\n").slice(-maxChars);
	};
	const parts: string[] = [];
	if (stream === "stdout" || stream === "both") {
		const out = tailByLines(entry.stdout.tail(maxChars * 2));
		parts.push(`--- stdout ---\n${out || "(empty)"}`);
	}
	if (stream === "stderr" || stream === "both") {
		const err = tailByLines(entry.stderr.tail(maxChars * 2));
		parts.push(`--- stderr ---\n${err || "(empty)"}`);
	}
	return parts.join("\n");
}

function finishEntry(entry: ManagedProcess, status: ProcessStatus, exitCode: number | null, signal: string | null, error?: string): void {
	if (entry.status !== "running") return;
	entry.status = status;
	entry.exitCode = exitCode;
	entry.signal = signal;
	entry.error = error || null;
	entry.endedAt = Date.now();
	entry.child = null;
	const waiters = entry.waiters.splice(0);
	for (const waiter of waiters) waiter(true);
	if (shuttingDown) return;
	processes.delete(entry.id);
	processes.set(entry.id, entry);
	vlog("background_process_finish", {
		id: entry.id,
		name: entry.name,
		status: entry.status,
		exitCode: entry.exitCode,
		signal: entry.signal,
		durationMs: entry.endedAt - entry.startedAt,
		stdoutChars: entry.stdout.totalChars,
		stderrChars: entry.stderr.totalChars,
	});
	evictFinished();
}

function evictFinished(): void {
	const finished = [...processes.values()].filter((entry) => entry.status !== "running");
	while (finished.length > MAX_FINISHED) {
		const oldest = finished.shift();
		if (oldest) {
			processes.delete(oldest.id);
			oldest.stdout = new RingBuffer();
			oldest.stderr = new RingBuffer();
		}
	}
}

/* ------------------------------------------------------------------ */
/* Sandbox wrapping (permissions.json sandbox mode)                    */
/* ------------------------------------------------------------------ */

type SandboxBackend = "bwrap" | "sandbox-exec" | "none";

interface SandboxArgvSpec {
	argv: string[];
	env?: Record<string, string>;
	degraded?: boolean;
	reason?: string;
}

interface SandboxArgvInput {
	backend: SandboxBackend;
	mode: "read-only" | "workspace-write";
	network: "off" | "on";
	cwd: string;
	extraWritablePaths: string[];
	command: string;
	agentDir?: string;
	configRoot?: string;
	homeDir?: string;
}

function isExecutableFile(candidate: string): boolean {
	try {
		accessSync(candidate, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function findExecutableOnPath(name: string): string | null {
	const dirs = String(process.env.PATH || "").split(path.delimiter);
	for (const dir of dirs) {
		if (!dir) continue;
		const candidate = path.join(dir, name);
		if (isExecutableFile(candidate)) return candidate;
	}
	return null;
}

export function detectLocalSandboxStatus(): SandboxStatus {
	const platform = process.platform;
	if (platform === "win32") {
		return { platform, backend: "none", available: false, detail: "Windows has no supported sandbox backend" };
	}
	if (platform === "darwin") {
		const candidate = "/usr/bin/sandbox-exec";
		if (isExecutableFile(candidate) || existsSync(candidate)) {
			return { platform, backend: "sandbox-exec", available: true, detail: "macOS sandbox-exec available" };
		}
		return { platform, backend: "none", available: false, detail: "sandbox-exec not found at /usr/bin/sandbox-exec" };
	}
	if (platform === "linux") {
		const found = findExecutableOnPath("bwrap");
		if (found) return { platform, backend: "bwrap", available: true, detail: `bwrap found at ${found}` };
		return { platform, backend: "none", available: false, detail: "bwrap not found in PATH" };
	}
	return { platform, backend: "none", available: false, detail: `Unsupported platform: ${platform}` };
}

function sandboxHomeDir(homeDir?: string): string {
	const raw = homeDir || process.env.HOME || "";
	if (raw) return raw;
	try {
		return os.homedir() || process.env.USERPROFILE || "";
	} catch {
		return process.env.USERPROFILE || "";
	}
}

function expandHomePath(input: string, home: string): string {
	const value = String(input || "").trim();
	if (!value) return "";
	if (value === "~") return home || "~";
	if (value.startsWith("~/")) return home ? path.join(home, value.slice(2)) : value;
	return value;
}

function resolveSandboxWritable(input: string, cwd: string, home: string): string {
	const expanded = expandHomePath(input, home);
	if (!expanded) return "";
	if (path.isAbsolute(expanded)) return path.normalize(expanded);
	return path.resolve(cwd, expanded);
}

const WORKSPACE_SKIP_DIRS = new Set(["node_modules", ".git", "dist", "dist-electron", "build", "vendor", ".next", "out", "target", ".cache"]);
const WORKSPACE_SENSITIVE_DIRS = new Set([".ssh", ".gnupg", ".aws", ".kube"]);
const WORKSPACE_SENSITIVE_BASENAMES = new Set([".netrc", ".git-credentials", ".npmrc", ".pypirc", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"]);
const CONFIG_ROOT_CHILDREN = ["agent", "profiles", "vault", "remote", "local-api.json", "prefs.json", "permissions.json", "profiles.json", "auth.json", "models.json", "models-store.json", "settings.json", "themes.json", "web-search.json", "plugins", "routines", "inbox"];

function isWorkspaceSecretName(name: string): boolean {
	const base = name.toLowerCase();
	if (base === ".env") return true;
	if (base.startsWith(".env.") && !/^\.env\.(?:example|sample|template|dist)$/.test(base)) return true;
	if (WORKSPACE_SENSITIVE_BASENAMES.has(base)) return true;
	return /\.(?:pem|p12|pfx)$/.test(base);
}

function isInsideOrEqual(parent: string, child: string): boolean {
	const p = path.resolve(parent);
	const c = path.resolve(child);
	return c === p || c.startsWith(`${p}${path.sep}`);
}

function collectWorkspaceSensitivePaths(cwd: string, masks: { dirs: string[]; files: string[] }): void {
	let visited = 0;
	const maxEntries = 2000;
	const maxDepth = 4;
	const addDir = (candidate: string) => {
		const normalized = path.normalize(candidate);
		if (!masks.dirs.includes(normalized)) masks.dirs.push(normalized);
	};
	const addFile = (candidate: string) => {
		const normalized = path.normalize(candidate);
		if (!masks.files.includes(normalized)) masks.files.push(normalized);
	};
	const walk = (dir: string, depth: number) => {
		if (depth > maxDepth || visited >= maxEntries) return;
		let entries: any[];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (visited >= maxEntries) break;
			visited += 1;
			const full = path.join(dir, entry.name);
			if (entry.isSymbolicLink()) continue;
			if (entry.isDirectory()) {
				if (WORKSPACE_SKIP_DIRS.has(entry.name)) continue;
				if (WORKSPACE_SENSITIVE_DIRS.has(String(entry.name).toLowerCase())) {
					addDir(full);
					continue;
				}
				walk(full, depth + 1);
				continue;
			}
			if (isWorkspaceSecretName(entry.name)) addFile(full);
		}
	};
	try {
		if (lstatSync(path.resolve(cwd || ".")).isDirectory()) walk(path.resolve(cwd || "."), 0);
	} catch {
		// ignore missing workspace
	}
}

function collectSandboxSensitivePaths(opts: SandboxArgvInput, home: string): { dirs: string[]; files: string[] } {
	const dirs: string[] = [];
	const files: string[] = [];
	const addDir = (candidate: string) => {
		if (!candidate) return;
		const normalized = path.normalize(candidate);
		if (!dirs.includes(normalized) && existsSync(normalized)) dirs.push(normalized);
	};
	const addDirAlways = (candidate: string) => {
		if (!candidate) return;
		const normalized = path.normalize(candidate);
		if (normalized && normalized !== path.parse(normalized).root && !dirs.includes(normalized)) dirs.push(normalized);
	};
	const addFile = (candidate: string) => {
		if (!candidate) return;
		const normalized = path.normalize(candidate);
		if (!files.includes(normalized) && existsSync(normalized)) files.push(normalized);
	};
	if (opts.agentDir) {
		const agent = path.resolve(opts.agentDir);
		if (agent && agent !== path.parse(agent).root && !dirs.includes(agent)) dirs.push(agent);
	}
	const configRoot = opts.configRoot ? path.resolve(opts.configRoot) : derivePiNookConfigRoot(opts.agentDir);
	if (configRoot && configRoot !== path.parse(configRoot).root) {
		const cwd = path.resolve(opts.cwd || ".");
		if (!isInsideOrEqual(configRoot, cwd)) {
			addDirAlways(configRoot);
		} else {
			for (const child of CONFIG_ROOT_CHILDREN) {
				const candidate = path.join(configRoot, child);
				if (isInsideOrEqual(candidate, cwd)) continue;
				if (!existsSync(candidate)) continue;
				try {
					if (lstatSync(candidate).isDirectory()) addDir(candidate);
					else addFile(candidate);
				} catch {
					// ignore
				}
			}
		}
	}
	if (opts.cwd && String(opts.cwd).trim()) collectWorkspaceSensitivePaths(opts.cwd, { dirs, files });
	if (home) {
		addDir(path.join(home, ".ssh"));
		addDir(path.join(home, ".gnupg"));
		addDir(path.join(home, ".aws"));
		addDir(path.join(home, ".kube"));
		addDir(path.join(home, ".config", "gh"));
		addFile(path.join(home, ".netrc"));
		addFile(path.join(home, ".git-credentials"));
		addFile(path.join(home, ".npmrc"));
		addFile(path.join(home, ".pypirc"));
		addFile(path.join(home, ".docker", "config.json"));
	}
	return { dirs, files };
}

function sandboxPathEnvValue(): string {
	const value = String(process.env.PATH || "").trim();
	return value || "/usr/local/bin:/usr/bin:/bin";
}

function escapeSandboxProfileString(value: string): string {
	return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Local fallback mirroring electron/sandbox.ts when the module is absent (packaged runtime). */
export function buildLocalSandboxArgv(opts: SandboxArgvInput): SandboxArgvSpec {
	const backend = opts?.backend || "none";
	if (backend === "none") {
		return {
			argv: [],
			degraded: true,
			reason: `Sandbox backend unavailable: cannot enforce ${opts?.mode || "workspace-write"} sandbox on this platform`,
		};
	}
	const cwd = path.resolve(opts.cwd || ".");
	const home = sandboxHomeDir(opts.homeDir);
	const masks = collectSandboxSensitivePaths(opts, home);
	const env: Record<string, string> = {
		PI_NOOK_SANDBOX: "1",
		PI_NOOK_SANDBOX_MODE: opts.mode,
		PI_NOOK_SANDBOX_NETWORK: opts.network,
	};
	if (home) env.HOME = home;
	if (backend === "bwrap") {
		const argv: string[] = ["bwrap", "--die-with-parent", "--ro-bind", "/", "/"];
		if (opts.mode === "workspace-write") {
			argv.push("--bind", cwd, cwd);
			for (const extra of opts.extraWritablePaths || []) {
				const resolved = resolveSandboxWritable(extra, cwd, home);
				if (resolved) argv.push("--bind", resolved, resolved);
			}
		}
		argv.push("--tmpfs", "/tmp", "--dev", "/dev", "--proc", "/proc");
		for (const dir of masks.dirs) argv.push("--tmpfs", dir);
		for (const file of masks.files) argv.push("--ro-bind", "/dev/null", file);
		argv.push("--clearenv", "--setenv", "PATH", sandboxPathEnvValue());
		if (home) argv.push("--setenv", "HOME", home);
		if (process.env.TERM) argv.push("--setenv", "TERM", String(process.env.TERM));
		argv.push(opts.network === "off" ? "--unshare-net" : "--share-net");
		argv.push("--", "/bin/bash", "-lc", opts.command);
		return { argv, env, degraded: false, reason: `bwrap sandbox (${opts.mode}, network ${opts.network})` };
	}
	if (backend === "sandbox-exec") {
		const lines: string[] = [
			"(version 1)",
			"(deny default)",
			"(allow process*)",
			"(allow signal (target self))",
			"(allow sysctl-read)",
			"(allow file-read*)",
			'(allow file-write* (literal "/dev/null") (subpath "/tmp") (subpath "/private/tmp"))',
		];
		if (opts.mode === "workspace-write") {
			const writable = [cwd];
			for (const extra of opts.extraWritablePaths || []) {
				const resolved = resolveSandboxWritable(extra, cwd, home);
				if (resolved) writable.push(resolved);
			}
			const subpaths = writable.map((entry) => `(subpath "${escapeSandboxProfileString(entry)}")`).join(" ");
			lines.push(`(allow file-write* ${subpaths})`);
		}
		lines.push(opts.network === "off" ? "(deny network*)" : "(allow network*)");
		for (const dir of masks.dirs) lines.push(`(deny file-read* file-write* (subpath "${escapeSandboxProfileString(dir)}"))`);
		for (const file of masks.files) lines.push(`(deny file-read* file-write* (literal "${escapeSandboxProfileString(file)}"))`);
		const profile = lines.join("\n");
		const envArgv = ["/usr/bin/env", "-i", `PATH=${sandboxPathEnvValue()}`];
		if (home) envArgv.push(`HOME=${home}`);
		return {
			argv: ["sandbox-exec", "-p", profile, ...envArgv, "/bin/bash", "-lc", opts.command],
			env,
			degraded: false,
			reason: `sandbox-exec sandbox (${opts.mode}, network ${opts.network})`,
		};
	}
	return { argv: [], degraded: true, reason: `Unknown sandbox backend: ${String(backend)}` };
}

let sandboxModulePromise: Promise<any | null> | null = null;

function loadSandboxModule(): Promise<any | null> {
	if (!sandboxModulePromise) {
		sandboxModulePromise = (async () => {
			try {
				const href = new URL("../../electron/sandbox.ts", import.meta.url).href;
				const mod: any = await import(href);
				if (mod && typeof mod.detectSandboxStatus === "function" && typeof mod.buildSandboxArgv === "function") return mod;
				return null;
			} catch {
				return null;
			}
		})();
	}
	return sandboxModulePromise;
}

export async function detectSandboxCompat(): Promise<{ status: SandboxStatus; canonical: boolean }> {
	const mod = await loadSandboxModule();
	if (mod) {
		try {
			return { status: mod.detectSandboxStatus(), canonical: true };
		} catch {
			// fall through to local detection
		}
	}
	return { status: detectLocalSandboxStatus(), canonical: false };
}

export async function buildSandboxArgvCompat(opts: SandboxArgvInput): Promise<SandboxArgvSpec> {
	const mod = await loadSandboxModule();
	if (mod) {
		try {
			return mod.buildSandboxArgv(opts) as SandboxArgvSpec;
		} catch {
			// fall through to local builder
		}
	}
	return buildLocalSandboxArgv(opts);
}

function loadProcessPermissionsConfig(): { config: PermissionsConfig; agentDir: string } {
	const agentDir = verboseAgentDir();
	try {
		const file = path.join(agentDir, "permissions.json");
		if (existsSync(file)) {
			const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
			if (raw.trim()) return { config: normalizePermissionsConfig(JSON.parse(raw)), agentDir };
		}
	} catch {
		// Invalid permissions.json falls back to defaults (sandbox off).
	}
	return { config: normalizePermissionsConfig(DEFAULT_PERMISSIONS), agentDir };
}

interface ProcessSandbox {
	argv: string[];
	env?: Record<string, string>;
	mode: string;
}

async function resolveProcessSandbox(command: string, cwd: string): Promise<ProcessSandbox | { error: string } | null> {
	const { config, agentDir } = loadProcessPermissionsConfig();
	const mode = config.sandbox?.mode || "off";
	if (mode === "off") return null;
	const { status } = await detectSandboxCompat();
	if (!status.available) {
		const detail = status.detail ? ` (${status.detail})` : "";
		const message = `Sandbox backend unavailable on ${status.platform}${detail}`;
		if (config.sandbox.failClosed) {
			return { error: `${message}; background process blocked because failClosed is enabled.` };
		}
		vlog("background_process_sandbox", { degraded: true, mode, reason: message });
		return null;
	}
	const result = await buildSandboxArgvCompat({
		backend: status.backend,
		mode,
		network: config.sandbox.network,
		cwd,
		extraWritablePaths: config.sandbox.extraWritablePaths || [],
		command,
		agentDir,
		configRoot: derivePiNookConfigRoot(agentDir),
	});
	if (!result || result.degraded || !Array.isArray(result.argv) || result.argv.length === 0) {
		const message = result?.reason || "Sandbox argv could not be built";
		if (config.sandbox.failClosed) {
			return { error: `${message}; background process blocked because failClosed is enabled.` };
		}
		vlog("background_process_sandbox", { degraded: true, mode, reason: message });
		return null;
	}
	return { argv: result.argv, env: result.env, mode };
}

async function startProcess(command: string, cwd: string, name: string, group: string): Promise<ManagedProcess | { error: string }> {
	const active = [...processes.values()].filter((entry) => entry.status === "running").length;
	if (active >= MAX_ACTIVE) {
		return { error: `Too many active background processes (${active}/${MAX_ACTIVE}); stop one before starting another.` };
	}
	const sandbox = await resolveProcessSandbox(command, cwd);
	if (sandbox && "error" in sandbox) return { error: sandbox.error };
	const shell = process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : process.env.SHELL || "/bin/bash";
	let executable = shell;
	let args = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-lc", command];
	let env: NodeJS.ProcessEnv = scrubAgentChildEnv({
		...process.env,
		TERM: process.env.TERM || "xterm-256color",
		NO_COLOR: "1",
	});
	if (sandbox) {
		executable = sandbox.argv[0]!;
		args = sandbox.argv.slice(1);
		env = buildSandboxChildEnv(process.env, sandbox.env);
	}
	const id = `bg-${Date.now().toString(36)}-${++sequence}`;
	let child: ChildProcess;
	try {
		child = spawn(executable, args, {
			cwd,
			detached: process.platform !== "win32",
			shell: false,
			stdio: ["ignore", "pipe", "pipe"],
			env,
		});
	} catch (error) {
		return { error: `Failed to start process: ${error instanceof Error ? error.message : String(error)}` };
	}
	const entry: ManagedProcess = {
		id,
		name: name || clip(command, 60),
		command,
		cwd,
		group: group || "default",
		pid: child.pid ?? null,
		child,
		status: "running",
		exitCode: null,
		signal: null,
		error: null,
		startedAt: Date.now(),
		endedAt: null,
		stdout: new RingBuffer(),
		stderr: new RingBuffer(),
		waiters: [],
		stopRequested: false,
	};
	processes.set(id, entry);
	child.stdout?.on("data", (chunk: Buffer | string) => {
		entry.stdout.append(String(chunk));
	});
	child.stderr?.on("data", (chunk: Buffer | string) => {
		entry.stderr.append(String(chunk));
	});
	child.once("error", (error: Error) => {
		entry.stderr.append(`\n[error] ${error.message}\n`);
		finishEntry(entry, "failed", entry.exitCode, entry.signal, error.message);
	});
	child.once("exit", (code, signal) => {
		const status: ProcessStatus = entry.stopRequested ? "stopped" : code === 0 ? "exited" : "failed";
		finishEntry(entry, status, code, signal);
	});
	vlog("background_process_start", {
		id: entry.id,
		name: entry.name,
		group: entry.group,
		command: clip(command, 300),
		cwd,
		pid: entry.pid,
		sandboxed: Boolean(sandbox),
		...(sandbox ? { sandboxMode: sandbox.mode } : {}),
	});
	return entry;
}

function getEntry(id: unknown): ManagedProcess | undefined {
	const key = String(id ?? "").trim();
	if (!key) return undefined;
	return processes.get(key);
}

function stopEntries(entries: ManagedProcess[]): Promise<boolean[]> {
	return Promise.all(
		entries.map((entry) => {
			if (entry.status !== "running") return Promise.resolve(true);
			entry.stopRequested = true;
			killTree(entry, "SIGTERM");
			return new Promise<boolean>((resolve) => {
				if (entry.status !== "running") return resolve(true);
				let done = false;
				const finish = (ok: boolean) => {
					if (done) return;
					done = true;
					resolve(ok);
				};
				entry.waiters.push((exited) => finish(exited));
				const timer = setTimeout(() => {
					if (entry.status === "running") {
						killTree(entry, "SIGKILL");
						setTimeout(() => {
							if (entry.status === "running") finishEntry(entry, "stopped", entry.exitCode, "SIGKILL");
							finish(true);
						}, 400);
					} else {
						finish(true);
					}
				}, STOP_GRACE_MS);
				timer.unref?.();
			});
		}),
	);
}

function allEntriesSorted(): ManagedProcess[] {
	return [...processes.values()].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
}

function stopAllNow(): void {
	for (const entry of processes.values()) {
		if (entry.status === "running") {
			entry.stopRequested = true;
			killTree(entry, "SIGKILL");
		}
	}
}

export default function processesExtension(pi: ExtensionAPI): void {
	pi.on("session_start", async () => {
		shuttingDown = false;
	});
	pi.on("session_shutdown", async () => {
		shuttingDown = true;
		stopAllNow();
		processes.clear();
	});

	pi.registerTool({
		name: TOOL_NAME,
		label: "Background process",
		description: [
			"Run and control long-lived workspace processes (dev servers, watchers, long builds/tests) without blocking the agent.",
			"Actions: start (command, optional cwd inside workspace, name, group) → returns id + pid; list (optional group filter) → active + recent finished; status (id); logs (id, stream stdout|stderr|both, lines, maxChars) → ring-buffer tail; wait (id, timeoutMs soft deadline up to 120000) → returns on exit or running/timedOut without killing; stop (id or group) → SIGTERM then SIGKILL after a short grace period, reports status and tail.",
			"Use bash for quick commands; use background_process for servers, watch modes and work that outlives a single turn. Processes are cleaned up on session shutdown; finished history keeps the last 40 entries. Cwd must stay inside the workspace; Ask/Plan modes block this tool (Build only).",
		].join(" "),
		promptSnippet: "Start/inspect/wait/stop long-running background processes (Build only)",
		promptGuidelines: [
			"Use background_process for dev servers, watchers, long builds/tests and anything that should keep running while you continue. Start returns an id; poll logs/status instead of blocking on sleep, use wait with a soft timeout, and stop processes you no longer need.",
			"background_process is Build-only: edit/write/bash/delegation semantics still apply. cwd must stay inside the workspace; logs return tailed ring buffers (large output is truncated with counts).",
		],
		parameters: Type.Object({
			action: Type.Union(
				[Type.Literal("start"), Type.Literal("list"), Type.Literal("status"), Type.Literal("logs"), Type.Literal("wait"), Type.Literal("stop")],
				{ description: "start | list | status | logs | wait | stop" },
			),
			command: Type.Optional(Type.String({ description: "Shell command to start (required for start)" })),
			cwd: Type.Optional(Type.String({ description: "Working directory relative to the workspace (must stay inside it)" })),
			name: Type.Optional(Type.String({ description: "Human-friendly name for the process" })),
			group: Type.Optional(Type.String({ description: "Process group label (default: default); list filters by group, stop stops the whole group" })),
			id: Type.Optional(Type.String({ description: "Process id returned by start (required for status/logs/wait, or stop without group)" })),
			stream: Type.Optional(Type.String({ description: "logs stream: both (default) | stdout | stderr" })),
			lines: Type.Optional(Type.Number({ description: "logs: tail this many lines per stream (default 120, max 2000)" })),
			maxChars: Type.Optional(Type.Number({ description: "logs: cap returned chars per stream (default 12000, max 60000)" })),
			timeoutMs: Type.Optional(Type.Number({ description: "wait: soft timeout in ms (default 15000, max 120000); timeout does not kill the process" })),
		}),
		async execute(_toolCallId: string, params: any, signal: AbortSignal | undefined, _onUpdate: any, ctx: ExtensionContext) {
			const action = String(params?.action || "").trim().toLowerCase();
			if (getRuntimeState().mode !== "build") {
				return errorResult(`background_process is unavailable in ${getRuntimeState().mode} mode — Ask/Plan are strictly read-only. Switch to Build mode to run background processes.`, { action });
			}
			const root = resolveRoot(ctx);
			if (action === "start") {
				const command = String(params?.command ?? "").trim();
				if (!command) return errorResult("start requires a non-empty command.", { action });
				const cwdCheck = validateCwd(root, params?.cwd);
				if (cwdCheck.error) return errorResult(cwdCheck.error, { action });
				const started = await startProcess(command, cwdCheck.cwd || root, String(params?.name || "").trim(), String(params?.group || "default").trim() || "default");
				if (!("stdout" in started)) {
					return errorResult((started as { error: string }).error || "Failed to start background process.", { action });
				}
				return result(
					`Started ${started.id} (pid ${started.pid ?? "?"}) in ${relativeCwd(root, started.cwd)} · group ${started.group}\nCommand: ${started.command}`,
					{ action, process: summary(started) },
				);
			}
			if (action === "list") {
				const groupFilter = typeof params?.group === "string" && params.group.trim() ? params.group.trim() : null;
				const entries = allEntriesSorted().filter((entry) => !groupFilter || entry.group === groupFilter);
				const active = entries.filter((entry) => entry.status === "running").length;
				if (!entries.length) {
					return result(groupFilter ? `No background processes in group "${groupFilter}".` : "No background processes yet.", { action, active: 0, processes: [] });
				}
				const lines = entries.map((entry) => {
					const state = entry.status === "running" ? "running" : `${entry.status}${entry.exitCode != null ? ` (exit ${entry.exitCode})` : ""}${entry.signal ? ` (${entry.signal})` : ""}`;
					const dur = Math.round(((entry.endedAt || Date.now()) - entry.startedAt) / 100) / 10;
					return `- ${entry.id} · ${entry.name} · ${state} · pid ${entry.pid ?? "?"} · ${dur}s · group ${entry.group} · cwd ${relativeCwd(root, entry.cwd)} · out ${entry.stdout.totalChars}ch err ${entry.stderr.totalChars}ch`;
				});
				return result(`Background processes (${active} running, ${entries.length} total):\n${lines.join("\n")}`, {
					action,
					active,
					processes: entries.map(summary),
				});
			}
			if (action === "status") {
				const entry = getEntry(params?.id);
				if (!entry) return errorResult(`Unknown background process id: ${String(params?.id ?? "")}`, { action });
				return result(
					`${entry.id} · ${entry.name} · ${entry.status}${entry.exitCode != null ? ` · exit ${entry.exitCode}` : ""}${entry.signal ? ` · signal ${entry.signal}` : ""}${entry.error ? ` · error: ${entry.error}` : ""}\npid ${entry.pid ?? "?"} · group ${entry.group} · cwd ${relativeCwd(root, entry.cwd)}\nStarted ${new Date(entry.startedAt).toISOString()} · duration ${Math.max(0, (entry.endedAt || Date.now()) - entry.startedAt)}ms\nstdout ${entry.stdout.totalChars} chars / ${entry.stdout.lines} lines · stderr ${entry.stderr.totalChars} chars / ${entry.stderr.lines} lines`,
					{ action, process: summary(entry) },
				);
			}
			if (action === "logs") {
				const entry = getEntry(params?.id);
				if (!entry) return errorResult(`Unknown background process id: ${String(params?.id ?? "")}`, { action });
				const stream = String(params?.stream || "both").toLowerCase();
				if (!["both", "stdout", "stderr"].includes(stream)) return errorResult("stream must be both, stdout or stderr.", { action });
				const text = formatLogs(entry, { stream, lines: params?.lines, maxChars: params?.maxChars });
				const header = `${entry.id} · ${entry.name} · ${entry.status}${entry.exitCode != null ? ` · exit ${entry.exitCode}` : ""}${entry.signal ? ` · ${entry.signal}` : ""} · stdout ${entry.stdout.totalChars}ch/${entry.stdout.lines}L · stderr ${entry.stderr.totalChars}ch/${entry.stderr.lines}L`;
				const truncatedNote = entry.stdout.droppedChars || entry.stderr.droppedChars ? `\n[ring buffer dropped ${entry.stdout.droppedChars + entry.stderr.droppedChars} older chars]` : "";
				return result(`${header}\n${text}${truncatedNote}`, {
					action,
					stream,
					process: summary(entry),
					droppedChars: entry.stdout.droppedChars + entry.stderr.droppedChars,
				});
			}
			if (action === "wait") {
				const entry = getEntry(params?.id);
				if (!entry) return errorResult(`Unknown background process id: ${String(params?.id ?? "")}`, { action });
				const timeoutMs = Math.max(100, Math.min(MAX_WAIT_MS, Number(params?.timeoutMs) || DEFAULT_WAIT_MS));
				let timedOut = false;
				if (entry.status === "running") {
					timedOut = await new Promise<boolean>((resolve) => {
						let settled = false;
						const done = (exited: boolean) => {
							if (settled) return;
							settled = true;
							clearTimeout(timer);
							resolve(!exited);
						};
						entry.waiters.push(done);
						const timer = setTimeout(() => done(false), timeoutMs);
						signal?.addEventListener("abort", () => done(false), { once: true });
					});
				}
				const tail = formatLogs(entry, { stream: "both", lines: 30, maxChars: 4000 });
				const state = entry.status === "running" ? `still running after ${timeoutMs}ms (soft wait; process kept alive)` : `${entry.status}${entry.exitCode != null ? ` · exit ${entry.exitCode}` : ""}${entry.signal ? ` · ${entry.signal}` : ""}`;
				return result(`${entry.id} · ${entry.name} · ${state}${timedOut ? " · timedOut" : ""}\n${tail}`, {
					action,
					timedOut,
					process: summary(entry),
				});
			}
			if (action === "stop") {
				const id = typeof params?.id === "string" ? params.id.trim() : "";
				const group = typeof params?.group === "string" ? params.group.trim() : "";
				let targets: ManagedProcess[] = [];
				if (id) {
					const entry = getEntry(id);
					if (!entry) return errorResult(`Unknown background process id: ${id}`, { action });
					targets = [entry];
				} else if (group) {
					targets = allEntriesSorted().filter((entry) => entry.group === group && entry.status === "running");
					if (!targets.length) return result(`No running background processes in group "${group}".`, { action, stopped: [] });
				} else {
					return errorResult("stop requires id or group.", { action });
				}
				const running = targets.filter((entry) => entry.status === "running");
				await stopEntries(running);
				const lines = targets.map((entry) => `${entry.id} · ${entry.name} · ${entry.status}${entry.exitCode != null ? ` (exit ${entry.exitCode})` : ""}${entry.signal ? ` (${entry.signal})` : ""}`);
				return result(`Stop complete:\n${lines.join("\n")}`, { action, stopped: targets.map(summary) });
			}
			return errorResult(`Unknown background_process action: ${action || "(empty)"}. Use start|list|status|logs|wait|stop.`, { action });
		},
	});
}

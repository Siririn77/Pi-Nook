/**
 * Workspace sensitive-path mask collection shared by electron/sandbox.ts and
 * the processes extension fallback.
 *
 * Handles symlinks (resolving targets safely and masking both the link path
 * and the resolved target), always scans root-level entries even in huge
 * workspaces, and reports when the bounded nested walk was truncated.
 */
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { derivePiNookConfigRoot, isProtectedConfigRootChild } from "./permission-policy.ts";

export const WORKSPACE_SKIP_DIRS = new Set<string>([
	"node_modules",
	".git",
	"dist",
	"dist-electron",
	"build",
	"vendor",
	".next",
	"out",
	"target",
	".cache",
]);

export const WORKSPACE_SENSITIVE_DIRS = new Set<string>([".ssh", ".gnupg", ".aws", ".kube"]);

export const WORKSPACE_SENSITIVE_BASENAMES = new Set<string>([
	".netrc",
	".git-credentials",
	".npmrc",
	".pypirc",
	"id_rsa",
	"id_dsa",
	"id_ecdsa",
	"id_ed25519",
]);

export interface WorkspaceMaskCollector {
	dirs: string[];
	files: string[];
	truncated?: boolean;
}

export function isWorkspaceSecretName(name: string): boolean {
	const base = String(name || "").toLowerCase();
	if (!base) return false;
	if (base === ".env") return true;
	if (base.startsWith(".env.") && !/^\.env\.(?:example|sample|template|dist)$/.test(base)) return true;
	if (WORKSPACE_SENSITIVE_BASENAMES.has(base)) return true;
	if (/\.(?:pem|p12|pfx)$/.test(base)) return true;
	return false;
}

export function isInsideOrEqual(parent: string, child: string): boolean {
	const p = path.resolve(parent);
	const c = path.resolve(child);
	return c === p || c.startsWith(`${p}${path.sep}`);
}

function pathSegments(input: string): string[] {
	return String(input || "")
		.replace(/\\/g, "/")
		.split("/")
		.filter(Boolean)
		.map((part) => part.toLowerCase());
}

function isSensitiveResolvedTarget(target: string): boolean {
	if (!target) return false;
	const segments = pathSegments(target);
	for (const segment of segments) {
		if (WORKSPACE_SENSITIVE_DIRS.has(segment)) return true;
	}
	return isWorkspaceSecretName(path.basename(target));
}

function safeRealpath(candidate: string): string {
	try {
		return realpathSync(candidate);
	} catch {
		return "";
	}
}

/**
 * Collect workspace `.env`/credential dirs and files into `masks`. Mutates the
 * arrays; returns true when the bounded nested walk stopped early.
 */
export function collectWorkspaceSensitivePaths(cwd: string, masks: WorkspaceMaskCollector): boolean {
	const root = path.resolve(cwd || ".");
	const maxEntries = 2000;
	const maxDepth = 4;
	let visited = 0;
	let truncated = false;
	const realVisited = new Set<string>();

	const addDir = (candidate: string) => {
		if (!candidate) return;
		const normalized = path.normalize(candidate);
		if (!masks.dirs.includes(normalized)) masks.dirs.push(normalized);
	};
	const addFile = (candidate: string) => {
		if (!candidate) return;
		const normalized = path.normalize(candidate);
		if (!masks.files.includes(normalized)) masks.files.push(normalized);
	};
	const maskResolved = (linkPath: string, target: string, targetIsDir: boolean) => {
		if (targetIsDir) {
			addDir(linkPath);
			addDir(target);
		} else {
			addFile(linkPath);
			addFile(target);
		}
	};

	const walk = (dir: string, depth: number, isRoot: boolean): void => {
		if (depth > maxDepth) {
			truncated = true;
			return;
		}
		if (!isRoot && visited >= maxEntries) {
			truncated = true;
			return;
		}
		let entries: Array<{ name: string; isDirectory: () => boolean; isSymbolicLink: () => boolean }>;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		const realDir = safeRealpath(dir);
		if (realDir) realVisited.add(realDir);

		for (const entry of entries) {
			if (!isRoot) {
				if (visited >= maxEntries) {
					truncated = true;
					break;
				}
				visited += 1;
			}
			const full = path.join(dir, entry.name);
			const nameLower = String(entry.name || "").toLowerCase();
			const isSensitiveDirName = WORKSPACE_SENSITIVE_DIRS.has(nameLower);
			const isSecretName = isWorkspaceSecretName(entry.name);

			if (entry.isSymbolicLink()) {
				const targetReal = safeRealpath(full);
				let targetIsDir = false;
				let targetStatOk = false;
				if (targetReal) {
					try {
						const info = statSync(targetReal);
						targetIsDir = info.isDirectory();
						targetStatOk = true;
					} catch {
						targetStatOk = false;
					}
				}
				if (isSensitiveDirName || isSecretName) {
					if (!targetReal || !targetStatOk) {
						// Dangling/unreadable sensitive symlink: still mask the link path itself.
						if (isSensitiveDirName) addDir(full);
						else addFile(full);
					} else {
						maskResolved(full, targetReal, targetIsDir);
					}
					continue;
				}
				if (targetReal && targetStatOk && isSensitiveResolvedTarget(targetReal)) {
					maskResolved(full, targetReal, targetIsDir);
					continue;
				}
				// Follow ordinary directory symlinks lazily so secrets reachable only
				// through the link are still masked (guarded against loops/caps).
				if (targetReal && targetStatOk && targetIsDir && !realVisited.has(targetReal)) {
					walk(targetReal, depth + 1, false);
				}
				continue;
			}

			if (entry.isDirectory()) {
				if (WORKSPACE_SKIP_DIRS.has(nameLower)) continue;
				if (isSensitiveDirName) {
					addDir(full);
					continue;
				}
				walk(full, depth + 1, false);
				continue;
			}
			if (isSecretName) addFile(full);
		}
	};

	try {
		const rootStat = lstatSync(root);
		if (rootStat.isDirectory()) {
			walk(root, 0, true);
		} else {
			const realRoot = safeRealpath(root);
			if (realRoot && statSync(realRoot).isDirectory()) walk(realRoot, 0, true);
		}
	} catch {
		// Workspace missing in synthetic tests.
	}
	masks.truncated = truncated;
	return truncated;
}

/**
 * Collect every path that must be hidden from a sandboxed command: agentDir,
 * the Pi Nook config root, workspace secrets and home credential locations.
 *
 * When `cwd` lies inside `agentDir` (swarm worktrees live under
 * `<agentDir>/swarm/worktrees/<group>/<agent>`) or inside a protected
 * config-root child, do not mask the ancestor wholesale: mask the sibling
 * entries along the path chain instead, exposing only the chain up to and
 * including `cwd` (the workspace). This keeps secrets, sibling profiles and
 * sibling worktrees masked while the workspace stays usable.
 */
export function collectSandboxMaskPaths(
	opts: { cwd?: string; agentDir?: string; configRoot?: string },
	home: string,
): WorkspaceMaskCollector {
	const dirs: string[] = [];
	const files: string[] = [];
	let truncated = false;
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
	const maskEntry = (candidate: string) => {
		try {
			const info = lstatSync(candidate);
			if (info.isDirectory() && !info.isSymbolicLink()) addDir(candidate);
			else addFile(candidate);
		} catch {
			// Ignore disappearing/unreadable entries.
		}
	};
	const maskSiblings = (dir: string, keepName: string | null) => {
		let entries: string[] = [];
		try {
			entries = readdirSync(dir);
		} catch {
			return;
		}
		for (const name of entries) {
			if (keepName !== null && name === keepName) continue;
			maskEntry(path.join(dir, name));
		}
	};
	const maskChainSiblings = (root: string, target: string) => {
		let current = path.resolve(root);
		const goal = path.resolve(target);
		while (current !== goal && isInsideOrEqual(current, goal)) {
			const rel = path.relative(current, goal);
			const nextName = rel.split(path.sep).filter(Boolean)[0];
			if (!nextName) break;
			maskSiblings(current, nextName);
			const next = path.join(current, nextName);
			if (!isInsideOrEqual(next, goal)) break;
			current = next;
		}
	};

	const cwd = opts.cwd && String(opts.cwd).trim() ? path.resolve(opts.cwd) : "";
	const agentDirRaw = String(opts.agentDir || "").trim();
	const agentDir = agentDirRaw ? path.resolve(agentDirRaw) : "";
	const configRootRaw = String(opts.configRoot || "").trim();
	const configRoot = configRootRaw
		? path.resolve(configRootRaw)
		: agentDirRaw
			? (() => {
					const derived = derivePiNookConfigRoot(agentDirRaw);
					return derived ? path.resolve(derived) : "";
				})()
			: "";

	if (agentDir && agentDir !== path.parse(agentDir).root) {
		if (!cwd || !isInsideOrEqual(agentDir, cwd)) {
			addDirAlways(agentDir);
		} else if (cwd === agentDir) {
			maskSiblings(agentDir, null);
		} else {
			maskChainSiblings(agentDir, cwd);
		}
	}

	if (configRoot && configRoot !== path.parse(configRoot).root) {
		if (!cwd || !isInsideOrEqual(configRoot, cwd)) {
			addDirAlways(configRoot);
		} else if (cwd === configRoot) {
			// Workspace equals the config root: fail closed for every direct child.
			maskSiblings(configRoot, null);
		} else {
			const rel = path.relative(configRoot, cwd);
			const first = rel.split(path.sep).filter(Boolean)[0] || "";
			if (first) {
				// Mask every sibling config-root entry (including unknown entries), keeping
				// only the component that leads to the workspace.
				maskSiblings(configRoot, first);
				const workspaceInAgentDir = Boolean(agentDir && isInsideOrEqual(agentDir, cwd));
				if (!workspaceInAgentDir && isProtectedConfigRootChild(first)) {
					const protectedChild = path.join(configRoot, first);
					if (cwd === protectedChild) maskSiblings(protectedChild, null);
					else maskChainSiblings(protectedChild, cwd);
				}
			}
		}
	}

	if (cwd && String(opts.cwd || "").trim()) {
		if (collectWorkspaceSensitivePaths(opts.cwd || ".", { dirs, files })) truncated = true;
	}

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
	return { dirs, files, ...(truncated ? { truncated: true } : {}) };
}

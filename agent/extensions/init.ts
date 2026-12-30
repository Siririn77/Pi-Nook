/**
 * init — initialize project context files for Pi / Pi Nook.
 *
 * Registers `/init`:
 *   /init         — deterministically regenerate PROJECT-MAP.md; if AGENTS.md is missing,
 *                   ask the agent to write AGENTS.md from the map and repository sources.
 *   /init force   — regenerate PROJECT-MAP.md and ask the agent to rewrite AGENTS.md.
 *
 * PROJECT-MAP.md is produced by the deterministic scanner (no model or network).
 * AGENTS.md is always authored by the agent, never by a fixed template.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { scanRepository, type RepoFacts } from "./init/scan.ts";
import { renderProjectMap } from "./init/render.ts";

const PLAN_FLAG = Symbol.for("pi.planMode.active");

function writeAtomic(file: string, content: string): void {
	const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
	writeFileSync(tmp, content, "utf8");
	renameSync(tmp, file);
}

function readIfFile(file: string): string | null {
	try {
		if (!existsSync(file)) return null;
		if (!statSync(file).isFile()) return null;
		return readFileSync(file, "utf8");
	} catch {
		return null;
	}
}

function isPlanModeActive(): boolean {
	try {
		return Boolean((globalThis as any)[PLAN_FLAG]);
	} catch {
		return false;
	}
}

function writeIfChanged(file: string, content: string): boolean {
	const existing = readIfFile(file);
	if (existing === content) return false;
	writeAtomic(file, content);
	return true;
}

function writeFullFacts(cwd: string, facts: RepoFacts): string | null {
	try {
		const agentDir =
			process.env.PI_CODING_AGENT_DIR ||
			process.env.PI_NOOK_AGENT_DIR ||
			path.join(os.homedir(), ".pi", "agent");
		const dir = path.join(agentDir, "project-maps");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const hash = createHash("sha1").update(path.resolve(cwd)).digest("hex").slice(0, 12);
		const safeName = path.basename(path.resolve(cwd)).replace(/[^a-zA-Z0-9._-]+/g, "-") || "workspace";
		const file = path.join(dir, `${safeName}-${hash}.json`);
		writeAtomic(file, JSON.stringify(facts, null, 2));
		try {
			chmodSync(file, 0o600);
		} catch {
			// best effort
		}
		return file;
	} catch {
		return null;
	}
}

function buildAgentsPrompt(facts: RepoFacts, mapPath: string, agentsPath: string, overwrite: boolean): string {
	const action = overwrite
		? "`AGENTS.md` already exists — rewrite it completely for the current repository."
		: "`AGENTS.md` does not exist yet — create it.";
	return [
		`Generate \`AGENTS.md\` in the repository root \`${facts.name}\` (${agentsPath}).`,
		action,
		`The deterministic scanner just regenerated \`PROJECT-MAP.md\` (${mapPath}): ${facts.stats.totalFiles} files, ${facts.stats.dependencies} dependencies, ${facts.stats.links} links, ${facts.stats.elements} symbols. Read \`PROJECT-MAP.md\` first, then verify key source files, manifests, configs, entry points, commands and tests before writing.`,
		"`AGENTS.md` is a concise working guide for future agents in this repository — NOT a copy of the map and NOT a changelog. Write it in English only. Target 8–12 KB, never exceed 16 KB.",
		"Use exactly these sections: `# <project> — Agent Instructions`, `## Project`, `## Commands`, `## Architecture Boundaries`, `## Working Rules`, `## Verification`, `## Pitfalls`, `## References`.",
		"Include only verified facts: purpose and stack; real commands (build/test/typecheck/lint/dev/run) confirmed in the repository; key directories, module boundaries and data flows; coding conventions; invariants and pitfalls; a concrete verification checklist. Link to `PROJECT-MAP.md` and other docs for details instead of duplicating them.",
		"Hard rules: English only; no history or changelog; no full symbol/CSS/DOM inventories; no secret values or credentials; no absolute paths or usernames; no invented commands, paths or dependencies; do not duplicate the full project map. If a detail is long-lived reference material, put it in `docs/` and link to it.",
		"Create or rewrite `AGENTS.md` with the write/edit tool, then read it back and verify it fits the budget and sections. In the final reply, briefly list what went into the file.",
	].join("\n\n");
}

export default function initExtension(pi: ExtensionAPI) {
	pi.registerCommand("init", {
		description: "Initialize project context: deterministic PROJECT-MAP.md + agent-written AGENTS.md (/init force rewrites AGENTS.md)",
		getArgumentCompletions: (prefix: string) => {
			const value = "force";
			return value.startsWith(String(prefix ?? "").toLowerCase())
				? [{ value, label: "force — regenerate PROJECT-MAP.md and ask the agent to rewrite AGENTS.md" }]
				: null;
		},
		handler: async (args: string, ctx: any) => {
			const rawArgs = String(args ?? "").trim();
			const force = /^(force|--force|-f)$/i.test(rawArgs) || /\bforce\b/i.test(rawArgs);
			const cwd = path.resolve(String(ctx?.cwd || process.cwd()));
			try {
				const facts = scanRepository(cwd);
				const mapPath = path.join(cwd, "PROJECT-MAP.md");
				const agentsPath = path.join(cwd, "AGENTS.md");

				const changed = writeIfChanged(mapPath, renderProjectMap(facts));
				const sidecar = writeFullFacts(cwd, facts);

				const hadAgents = readIfFile(agentsPath) !== null;
				const needAgents = !hadAgents || force;
				const trunc = facts.warnings.length > 0 ? ` · ${facts.warnings.length} warning(s)` : "";
				const mapSummary =
					`PROJECT-MAP.md ${changed ? "updated" : "unchanged"} · ${facts.stats.totalFiles} files · ${facts.stats.dependencies} deps · ` +
					`${facts.stats.links} links · ${facts.stats.elements} elements${trunc}${sidecar ? " · facts cached" : ""}`;

				if (!needAgents) {
					ctx?.ui?.notify?.(
						`init · ${mapSummary} · AGENTS.md kept (run /init force to regenerate it with the agent)`,
						"info",
					);
					return;
				}

				if (isPlanModeActive()) {
					ctx?.ui?.notify?.(
						`init · ${mapSummary} · AGENTS.md must be generated by the agent; exit plan mode first (F3 / /plan off) and rerun /init`,
						"warning",
					);
					return;
				}

				const overwrite = force && hadAgents;
				const prompt = buildAgentsPrompt(facts, mapPath, agentsPath, overwrite);
				const idle = typeof ctx?.isIdle === "function" ? Boolean(ctx.isIdle()) : true;
				try {
					pi.sendMessage(
						{
							customType: "init",
							content: prompt,
							display: false,
							details: { mapPath, agentsPath, force },
						},
						{ triggerTurn: true, deliverAs: idle ? undefined : "followUp" },
					);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx?.ui?.notify?.(`init · ${mapSummary} · failed to start AGENTS.md generation: ${message}`, "error");
					return;
				}
				ctx?.ui?.notify?.(
					`init · ${mapSummary} · asked the agent to ${overwrite ? "rewrite" : "create"} AGENTS.md`,
					"info",
				);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				ctx?.ui?.notify?.(`init · failed: ${message}`, "error");
			}
		},
	});
}

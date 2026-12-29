/**
 * plan — изящный режим плана для pi.
 *
 * Состояние плана: агент только исследует (read/grep/find/ls, безопасный bash,
 * веб-инструменты, уточняющие вопросы), не может редактировать файлы и менять
 * состояние. Готовый план публикуется инструментом `plan` (markdown) и
 * открывается командой /plan view в виде оверлея-меню в стиле exhibit.
 *
 * Команды:
 *   /plan              — войти в режим плана (если уже активен — открыть план)
 *   /plan <задача>     — войти в режим плана и сразу отправить задачу агенту
 *   /plan view         — открыть меню плана (F4)
 *   /plan off          — выйти из режима плана (F3 / Ctrl+Alt+O)
 *   /plan status       — краткий статус
 *   /plan clear        — очистить план
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	Key,
	Markdown,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	type Component,
	type MarkdownTheme,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { HitMap, chip, inlineText, pill, pluralEn } from "./ui/kit.ts";
import { refreshCockpit, updateBridge } from "./ui/bridge.ts";
import {
	PlanMenu as CockpitPlanMenu,
	type PlanMenuResult,
} from "./ui/plan-menu.ts";

// ---------------------------------------------------------------------------
// Состояние
// ---------------------------------------------------------------------------

const STATE_TYPE = "plan-mode";
const PLAN_TOOL_NAME = "plan";
const PLAN_FLAG = Symbol.for("pi.planMode.active");

let planActive = false;
let plan = "";
let title = "";
let updatedAt: number | null = null;
/** Набор инструментов до входа в режим плана; храним как последний известный «обычный» набор. */
let toolsBefore: string[] | null = null;

interface PlanStateEntry {
	active: boolean;
	plan: string;
	title: string;
	updatedAt: number | null;
	toolsBefore: string[] | null;
}

interface PlanSnapshot {
	plan: string;
	title: string;
	updatedAt: number | null;
	active: boolean;
}

// ---------------------------------------------------------------------------
// Мелкие помощники
// ---------------------------------------------------------------------------

function setPlanFlag(active: boolean): void {
	try {
		(globalThis as any)[PLAN_FLAG] = active;
	} catch {
		// ignore
	}
}

function plural(n: number, one: string, few: string, many: string): string {
	const mod10 = n % 10;
	const mod100 = n % 100;
	if (mod10 === 1 && mod100 !== 11) return one;
	if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
	return many;
}

function formatTime(ts: number): string {
	const d = new Date(ts);
	const hh = String(d.getHours()).padStart(2, "0");
	const mm = String(d.getMinutes()).padStart(2, "0");
	return `${hh}:${mm}`;
}

function formatDuration(ms: number | undefined): string {
	if (ms == null) return "";
	if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

function plainTitle(s: string): string {
	return s.replace(/[*_`~]/g, "").replace(/\s+/g, " ").trim();
}

function titleFromMarkdown(text: string): string {
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const m = /^#\s+(.+?)\s*#*\s*$/.exec(trimmed);
		return m ? plainTitle(m[1]!) : "";
	}
	return "";
}

function stripTitleHeading(text: string, knownTitle: string): string {
	const lines = text.split("\n");
	let i = 0;
	while (i < lines.length && !lines[i]!.trim()) i++;
	if (i < lines.length) {
		const m = /^#\s+(.+?)\s*#*\s*$/.exec(lines[i]!.trim());
		if (m && (!knownTitle || plainTitle(m[1]!) === plainTitle(knownTitle))) {
			lines.splice(i, 1);
			return lines.join("\n").trim();
		}
	}
	return text.trim();
}

function countSteps(text: string): number {
	if (!text.trim()) return 0;
	let numbered = 0;
	let checkboxes = 0;
	for (const line of text.split("\n")) {
		if (/^\s*\d+[.)]\s+\S/.test(line)) numbered++;
		else if (/^\s*[-*+]\s+\[[ xX]\]\s+\S/.test(line)) checkboxes++;
	}
	return numbered || checkboxes;
}

// ---------------------------------------------------------------------------
// Разрешённые инструменты и проверка bash
// ---------------------------------------------------------------------------

const SAFE_TOOL_NAMES = new Set([
	"read",
	"grep",
	"find",
	"ls",
	"web_search",
	"fetch_content",
	"source_check",
	"get_search_content",
	"ollama_web_search",
	"ollama_web_fetch",
	"ask_user_question",
	"questionnaire",
	"question",
	"memory",
	"todo",
]);

const SAFE_COMMANDS = new Set([
	"ls",
	"cat",
	"head",
	"tail",
	"wc",
	"grep",
	"egrep",
	"fgrep",
	"rg",
	"fd",
	"find",
	"tree",
	"pwd",
	"echo",
	"printf",
	"file",
	"stat",
	"du",
	"df",
	"uname",
	"whoami",
	"id",
	"date",
	"cal",
	"uptime",
	"ps",
	"free",
	"which",
	"whereis",
	"type",
	"basename",
	"dirname",
	"realpath",
	"readlink",
	"nl",
	"tac",
	"sort",
	"uniq",
	"cut",
	"tr",
	"diff",
	"cmp",
	"comm",
	"join",
	"paste",
	"fold",
	"column",
	"rev",
	"jq",
	"yq",
	"bat",
	"eza",
	"xxd",
	"hexdump",
	"od",
	"md5sum",
	"sha1sum",
	"sha256sum",
	"sha512sum",
	"cksum",
	"printenv",
]);

const VERSION_ONLY = new Set(["node", "python", "python3", "deno", "bun", "go", "cargo", "rustc", "java", "javac", "ruby", "php"]);

const GIT_READ_SUBCOMMANDS = new Set([
	"status",
	"log",
	"diff",
	"show",
	"blame",
	"shortlog",
	"describe",
	"grep",
	"show-ref",
	"for-each-ref",
	"rev-parse",
	"ls-files",
	"ls-tree",
	"cat-file",
	"rev-list",
	"name-rev",
	"diff-tree",
	"whatchanged",
	"range-diff",
	"version",
	"help",
]);

function checkGitBranch(rest: string[]): string | null {
	const okFlag = /^(-a|-r|-v|-vv|--all|--remotes|--verbose|--list|-l|--show-current|--no-color|--color)$/;
	const okValueFlag = /^--(sort|format|contains|no-contains|merged|no-merged|points-at)=.*$/;
	for (const a of rest) {
		if (okFlag.test(a) || okValueFlag.test(a)) continue;
		return `git branch: "${a}" is not allowed — only branch listing is permitted`;
	}
	return null;
}

function checkGitTag(rest: string[]): string | null {
	if (rest.length === 0) return null;
	const ok = /^(--list|-l|-n\d*|--no-color|--color|--sort=.*|--format=.*|--contains=.*|--no-contains=.*|--merged=.*|--no-merged=.*|--points-at=.*|--column=.*)$/;
	for (const a of rest) {
		if (!ok.test(a)) return `git tag: "${a}" is not allowed — only tag listing is permitted`;
	}
	return null;
}

function checkGitConfig(rest: string[]): string | null {
	const readFlag = rest.some(
		(a) =>
			["--get", "--get-all", "--get-regexp", "--get-urlmatch", "--list", "-l"].includes(a) || a.startsWith("--get="),
	);
	if (!readFlag) return "git config: only --get / -l (read) are allowed";
	for (const a of rest) {
		if (!a.startsWith("-")) continue;
		if (
			[
				"--get",
				"--get-all",
				"--get-regexp",
				"--get-urlmatch",
				"--list",
				"-l",
				"--show-origin",
				"--show-scope",
				"--includes",
				"--no-includes",
				"--global",
				"--system",
				"--local",
				"--worktree",
				"--null",
				"-z",
				"--name-only",
			].includes(a)
		) {
			continue;
		}
		if (a.startsWith("--type=") || a.startsWith("--default=") || a.startsWith("--get=")) continue;
		return `git config: flag "${a}" is not allowed`;
	}
	return null;
}

function checkGitRemote(rest: string[]): string | null {
	if (rest.length === 0) return null;
	if (rest.length === 1 && (rest[0] === "-v" || rest[0] === "--verbose")) return null;
	if (rest[0] === "show" || rest[0] === "get-url") {
		const tail = rest.slice(1);
		if (tail.length <= 2 && tail.every((a) => !a.startsWith("-") || a === "-n" || a === "--all")) return null;
	}
	return "git remote: only read-only inspection is allowed (no args, -v, show, get-url)";
}

function checkGit(args: string[]): string | null {
	if (args.length === 0) return null;

	for (const a of args) {
		if (a === "--output" || a.startsWith("--output=")) return "git: --output writes a file";
		if (a === "--ext-diff" || a === "--textconv") return `git: ${a} runs an external program`;
		if (a === "--open-files-in-pager" || a.startsWith("--open-files-in-pager=")) {
			return "git: --open-files-in-pager runs a program";
		}
		if (a.startsWith("-O")) return "git: -O runs an external program";
	}

	let i = 0;
	while (i < args.length && args[i]!.startsWith("-")) {
		const flag = args[i]!;
		if (
			["--no-pager", "-P", "--bare", "--no-optional-locks", "--literal-pathspecs", "--no-replace-objects"].includes(flag)
		) {
			i++;
			continue;
		}
		if (flag === "-C" || flag === "--git-dir" || flag === "--work-tree" || flag === "--namespace") {
			i += 2;
			continue;
		}
		if (flag.startsWith("--git-dir=") || flag.startsWith("--work-tree=") || flag.startsWith("--namespace=")) {
			i++;
			continue;
		}
		if (["--version", "-v", "--help", "-h"].includes(flag)) return null;
		return `git: global flag "${flag}" is not allowed`;
	}

	const sub = args[i];
	if (!sub) return null;
	const rest = args.slice(i + 1);

	if (GIT_READ_SUBCOMMANDS.has(sub)) return null;
	if (sub === "branch") return checkGitBranch(rest);
	if (sub === "tag") return checkGitTag(rest);
	if (sub === "config") return checkGitConfig(rest);
	if (sub === "remote") return checkGitRemote(rest);
	if (sub === "stash") {
		return rest.length > 0 && (rest[0] === "list" || rest[0] === "show")
			? null
			: "git stash: only list and show are allowed";
	}
	if (sub === "worktree") {
		return rest.length === 0 || rest[0] === "list" ? null : "git worktree: only list is allowed";
	}
	if (sub === "notes") {
		return rest.length > 0 && (rest[0] === "list" || rest[0] === "show")
			? null
			: "git notes: only list and show are allowed";
	}
	if (sub === "reflog") {
		return rest.length === 0 || rest[0] === "show" || rest[0] === "list"
			? null
			: "git reflog: only show/list are allowed";
	}
	if (sub === "submodule") {
		return rest.length > 0 && (rest[0] === "status" || rest[0] === "summary")
			? null
			: "git submodule: only status and summary are allowed";
	}
	return `git ${sub}: command modifies the repository or is not on the research allowlist`;
}

function checkNpm(args: string[]): string | null {
	if (args.length === 0) return null;
	const first = args[0]!;
	const rest = args.slice(1);
	if (first === "--version" || first === "-v") {
		return rest.length === 0 ? null : "npm: extra arguments for --version";
	}
	if (["list", "ls", "view", "info", "search", "outdated", "why", "explain", "help"].includes(first)) return null;
	if (first === "audit") {
		return rest.some((a) => a === "fix" || a === "--fix" || a.startsWith("--fix="))
			? "npm audit fix modifies dependencies"
			: null;
	}
	if (first === "config") {
		if (rest.length === 0) return null;
		if (["list", "ls", "get"].includes(rest[0]!)) return null;
		return "npm config: only list/get are allowed";
	}
	if (first === "version" && rest.length === 0) return null;
	return `npm ${first}: command is not on the research allowlist`;
}

function checkDate(args: string[]): string | null {
	let skipNext = false;
	for (const a of args) {
		if (skipNext) {
			skipNext = false;
			continue;
		}
		if (a === "-s" || a.startsWith("--set")) return "date -s changes system time";
		if (["-d", "--date", "-r", "--reference"].includes(a)) {
			skipNext = true;
			continue;
		}
		if (!a.startsWith("-") && !a.startsWith("+")) return "date: positional argument may change time";
	}
	return null;
}

function checkTokens(tokens: string[]): string | null {
	if (tokens.length === 0) return "empty command";
	const cmd = tokens[0]!;
	const args = tokens.slice(1);

	if (cmd === "git") return checkGit(args);
	if (cmd === "npm") return checkNpm(args);
	if (VERSION_ONLY.has(cmd)) {
		return args.length === 1 && ["--version", "-v", "-V", "version"].includes(args[0]!)
			? null
			: `${cmd}: plan mode only allows version output (--version)`;
	}
	if (!SAFE_COMMANDS.has(cmd)) return `command "${cmd}" is not on the safe research allowlist`;

	if (cmd === "date") return checkDate(args);

	if (cmd === "find") {
		const dangerous = ["-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"];
		for (const a of args) if (dangerous.includes(a)) return `find ${a} is not allowed in plan mode`;
	}
	if (cmd === "fd") {
		for (const a of args) {
			if (a === "-x" || a === "-X" || a === "--exec" || a === "--exec-batch" || a.startsWith("--exec=")) {
				return "fd command execution is not allowed in plan mode";
			}
		}
	}
	if (cmd === "tree") {
		if (args.some((a) => a.startsWith("-o"))) return "tree -o writes a file";
	}
	if (cmd === "sort") {
		if (
			args.some(
				(a) =>
					a === "-o" ||
					a === "--output" ||
					a.startsWith("--output=") ||
					a.startsWith("-o") ||
					a === "--compress-program" ||
					a.startsWith("--compress-program="),
			)
		) {
			return "sort: writing files or running external programs is not allowed";
		}
	}
	if (cmd === "uniq") {
		let positional = 0;
		for (let i = 0; i < args.length; i++) {
			const a = args[i]!;
			if (["-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars"].includes(a)) {
				i++;
				continue;
			}
			if (a.startsWith("-")) continue;
			positional++;
		}
		if (positional > 1) return "uniq with an output file is not allowed";
	}
	if (cmd === "rg") {
		for (const a of args) {
			if (a === "--pre" || a.startsWith("--pre=") || a === "--pre-glob" || a.startsWith("--pre-glob=")) {
				return "rg --pre runs an external command";
			}
		}
	}
	if (cmd === "yq") {
		if (args.some((a) => a === "-i" || a === "--in-place" || a.startsWith("--in-place="))) {
			return "yq -i modifies a file";
		}
	}
	if (cmd === "bat") {
		if (args.some((a) => a === "--pager" || a.startsWith("--pager="))) {
			return "bat --pager runs an external program";
		}
	}
	return null;
}

function splitShell(command: string): { ok: true; segments: string[][] } | { ok: false; reason: string } {
	if (command.includes("\n") || command.includes("\r")) return { ok: false, reason: "blocked: newline" };

	const segments: string[][] = [];
	let tokens: string[] = [];
	let current = "";
	let hasToken = false;
	let quote: "'" | '"' | null = null;

	const pushToken = () => {
		if (!hasToken) return;
		tokens.push(current);
		current = "";
		hasToken = false;
	};

	for (let i = 0; i < command.length; i++) {
		const ch = command[i]!;

		if (quote === "'") {
			if (ch === "'") quote = null;
			else {
				current += ch;
				hasToken = true;
			}
			continue;
		}

		if (quote === '"') {
			if (ch === '"') {
				quote = null;
				continue;
			}
			if (ch === "\\") {
				const next = command[i + 1];
				if (next !== undefined) {
					current += next;
					hasToken = true;
					i++;
				}
				continue;
			}
			if (ch === "`" || (ch === "$" && command[i + 1] === "(")) {
				return { ok: false, reason: "blocked: command substitution" };
			}
			current += ch;
			hasToken = true;
			continue;
		}

		if (ch === "'" || ch === '"') {
			quote = ch;
			hasToken = true;
			continue;
		}
		if (ch === "\\") {
			const next = command[i + 1];
			if (next !== undefined) {
				current += next;
				hasToken = true;
				i++;
			}
			continue;
		}
		if (ch === "`" || (ch === "$" && command[i + 1] === "(")) {
			return { ok: false, reason: "blocked: command substitution" };
		}
		if (ch === ";") return { ok: false, reason: "blocked: command chaining (;)" };
		if (ch === "&") return { ok: false, reason: "blocked: background or chaining (&)" };
		if (ch === ">" || ch === "<") return { ok: false, reason: "blocked: input/output redirection" };
		if (ch === "(" || ch === ")") return { ok: false, reason: "blocked: grouping or command substitution" };
		if (ch === "|") {
			if (command[i + 1] === "|" || command[i + 1] === "&") {
				return { ok: false, reason: "blocked: command chaining (|| or |&)" };
			}
			pushToken();
			if (tokens.length === 0) return { ok: false, reason: "blocked: empty pipeline segment" };
			segments.push(tokens);
			tokens = [];
			continue;
		}
		if (/\s/.test(ch)) {
			pushToken();
			continue;
		}
		current += ch;
		hasToken = true;
	}

	if (quote) return { ok: false, reason: "blocked: unterminated quote" };
	pushToken();
	if (tokens.length === 0) return { ok: false, reason: "blocked: empty pipeline segment" };
	segments.push(tokens);
	return { ok: true, segments };
}

function checkBashCommand(raw: string): { ok: true } | { ok: false; reason: string } {
	const command = raw.trim();
	if (!command) return { ok: false, reason: "empty command" };

	const split = splitShell(command);
	if (!split.ok) return split;
	for (const tokens of split.segments) {
		const reason = checkTokens(tokens);
		if (reason) return { ok: false, reason };
	}
	return { ok: true };
}

const PLAN_PROMPT_SECTION = [
	"You are in PLAN MODE — a read-only research state.",
	"Allowed: inspect files, search the repository, read documentation, research the web, and ask the user clarifying questions.",
	"Forbidden: editing or writing files, applying patches, installing packages, running mutating shell commands (redirects, git commit, npm install, etc.), or changing any state. The edit/write tools are disabled and bash is limited to read-only commands.",
	"When the user asks for a task, research first, then publish a single complete plan by calling the `plan` tool with markdown content. Include: goal, assumptions/open questions, numbered implementation steps with exact file paths, verification/testing, and risks.",
	"After publishing the plan, also create a detailed visible todo list with the `todo` tool (action set): one item per plan step, with title and details (scope, exact files, approach, verification). Do not start implementing in plan mode.",
	"The user can inspect the plan with F4 or /plan view, and toggle/exit plan mode with F3, Ctrl+Alt+O or /plan off. Do not write plan files to disk.",
	"Stop after publishing the plan and todos with a short summary; do not start implementing.",
].join("\n");

// ---------------------------------------------------------------------------
// Строка для рендера инструмента plan
// ---------------------------------------------------------------------------

class PlanLine implements Component {
	private line = "";
	private cachedWidth: number | undefined;
	private cachedLines: string[] | undefined;

	set(line: string): void {
		if (line === this.line) return;
		this.line = line;
		this.invalidate();
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	render(width: number): string[] {
		if (this.cachedLines !== undefined && this.cachedWidth === width) return this.cachedLines;
		this.cachedWidth = width;
		this.cachedLines = this.line
			.split("\n")
			.map((line) => truncateToWidth(line, Math.max(1, width)));
		return this.cachedLines;
	}
}

function planLine(context: any, line: string): Component {
	const existing = context?.lastComponent;
	if (existing instanceof PlanLine) {
		existing.set(line);
		return existing;
	}
	const component = new PlanLine();
	component.set(line);
	return component;
}

// ---------------------------------------------------------------------------
// Расширение
// ---------------------------------------------------------------------------

export default function planExtension(pi: ExtensionAPI) {
	const PlanParams = Type.Object({
		title: Type.Optional(
			Type.String({
				description: "Optional short plan title; defaults to the first Markdown H1.",
			}),
		),
		plan: Type.String({
			description:
				"Complete markdown plan: goal, assumptions, numbered steps with file paths, verification, risks.",
		}),
	});

	let planWidget: PlanToggle | null = null;
	let planWidgetTui: any = null;
	let planWidgetCtx: ExtensionContext | null = null;

	function syncPlanUi(ctx?: ExtensionContext): void {
		setPlanFlag(planActive);
		if (ctx) updateStatus(ctx);
		refreshCockpit();
	}

	function togglePlanMode(ctx: ExtensionContext): void {
		if (planActive) disablePlanMode(ctx);
		else enablePlanMode(ctx);
	}

	// --- Состояние / сессия ---

	function reconstruct(ctx: ExtensionContext): void {
		let state: PlanStateEntry | null = null;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "custom" && entry.customType === STATE_TYPE) {
				state = entry.data as PlanStateEntry;
			}
		}
		planActive = false;
		plan = "";
		title = "";
		updatedAt = null;
		toolsBefore = null;
		if (state && typeof state === "object") {
			planActive = Boolean(state.active);
			plan = typeof state.plan === "string" ? state.plan : "";
			title = typeof state.title === "string" ? state.title : "";
			updatedAt = typeof state.updatedAt === "number" ? state.updatedAt : null;
			toolsBefore = Array.isArray(state.toolsBefore)
				? state.toolsBefore.filter((name): name is string => typeof name === "string")
				: null;
		}
	}

	function persist(): void {
		const entry: PlanStateEntry = {
			active: planActive,
			plan,
			title,
			updatedAt,
			toolsBefore,
		};
		pi.appendEntry(STATE_TYPE, entry);
	}

	function isReadOnlyTool(name: string): boolean {
		if (name === PLAN_TOOL_NAME && planActive) return true;
		if (SAFE_TOOL_NAMES.has(name)) return true;
		const info = pi.getAllTools().find((tool) => tool.name === name);
		return info?.annotations?.readOnlyHint === true;
	}

	function buildPlanToolNames(baseline: string[]): string[] {
		const all = pi.getAllTools();
		const byName = new Map(all.map((tool) => [tool.name, tool]));
		const chosen = new Set<string>();
		const add = (name: string) => {
			if (byName.has(name)) chosen.add(name);
		};

		add(PLAN_TOOL_NAME);
		for (const name of ["read", "grep", "find", "ls", "bash", ...SAFE_TOOL_NAMES]) add(name);

		for (const name of baseline) {
			if (name === PLAN_TOOL_NAME) continue;
			if (SAFE_TOOL_NAMES.has(name) || name === "bash" || byName.get(name)?.annotations?.readOnlyHint === true) {
				add(name);
			}
		}
		return [...chosen];
	}

	function applyPlanTools(): void {
		if (!toolsBefore) toolsBefore = pi.getActiveTools().filter((name) => name !== PLAN_TOOL_NAME);
		pi.setActiveTools(buildPlanToolNames(toolsBefore));
	}

	function restoreNormalTools(): void {
		if (toolsBefore) {
			pi.setActiveTools(toolsBefore.filter((name) => name !== PLAN_TOOL_NAME));
			return;
		}
		const active = pi.getActiveTools().filter((name) => name !== PLAN_TOOL_NAME);
		pi.setActiveTools([...new Set([...active, "read", "bash", "edit", "write"])]);
	}

	function updateStatus(ctx: ExtensionContext): void {
		if (!ctx.hasUI) return;
		if (!planActive) {
			ctx.ui.setStatus("plan", undefined);
			return;
		}
		const steps = countSteps(plan);
		// RPC hosts have no theme object; use a plain status text there.
		if (ctx.mode !== "tui" || !ctx.ui.theme) {
			ctx.ui.setStatus("plan", steps > 0 ? `● PLAN · ${pluralEn(steps, "step")}` : "● PLAN");
			return;
		}
		const theme = ctx.ui.theme;
		const chip = theme.bg("selectedBg", theme.fg("text", " ● PLAN "));
		const text =
			steps > 0
				? `${chip} ${theme.fg("muted", pluralEn(steps, "step"))}`
				: chip;
		ctx.ui.setStatus("plan", text);
	}

	function enablePlanMode(ctx: ExtensionContext, quiet = false): void {
		planActive = true;
		toolsBefore = pi.getActiveTools().filter((name) => name !== PLAN_TOOL_NAME);
		applyPlanTools();
		persist();
		syncPlanUi(ctx);
		if (!quiet) {
			ctx.ui.notify(
				"plan · plan mode on — research only, no edits. F4 — view plan, F3 / Ctrl+Alt+O — exit.",
				"info",
			);
		}
	}

	function disablePlanMode(ctx: ExtensionContext): void {
		planActive = false;
		restoreNormalTools();
		persist();
		syncPlanUi(ctx);
		ctx.ui.notify("plan · plan mode off — edits are available again.", "info");
	}

	async function openPlanMenu(ctx: ExtensionContext): Promise<void> {
		if (ctx.mode !== "tui") {
			ctx.ui.notify(plan.trim() ? plan.slice(0, 500) : "Plan is empty.", "info");
			return;
		}
		const snapshot: PlanSnapshot = { plan, title, updatedAt, active: planActive };
		const result = await ctx.ui.custom<PlanMenuResult | undefined>(
			(tui, _theme, _keybindings, done) =>
				new CockpitPlanMenu(
					tui,
					() => ctx.ui.theme,
					snapshot,
					(res) => done(res),
				),
			{
				overlay: true,
				overlayOptions: {
					anchor: "center",
					width: "82%",
					minWidth: 48,
					maxHeight: "86%",
					margin: 1,
				},
				blocked: { kind: "question", message: "Plan" },
			},
		);
		if (result?.action === "toggle") {
			togglePlanMode(ctx);
		} else if (result?.action === "clear") {
			const ok = await ctx.ui.confirm("Clear plan", "Remove the saved plan and its title? The todo list is kept.");
			if (ok) {
				plan = "";
				title = "";
				updatedAt = null;
				persist();
				syncPlanUi(ctx);
				ctx.ui.notify("plan · plan cleared", "info");
			}
		}
	}

	updateBridge({
		plan: {
			info: () => ({
				active: planActive,
				steps: countSteps(plan),
				title,
				updatedAt,
				hasPlan: Boolean(plan.trim()),
			}),
			toggle: (ctx: any) => togglePlanMode(ctx as ExtensionContext),
			openMenu: (ctx: any) => openPlanMenu(ctx as ExtensionContext),
			clear: (ctx: any) => {
				plan = "";
				title = "";
				updatedAt = null;
				persist();
				syncPlanUi(ctx as ExtensionContext);
				ctx.ui.notify("plan · plan cleared", "info");
			},
		},
	});

	// --- Инструмент plan ---

	pi.registerTool({
		name: PLAN_TOOL_NAME,
		label: "Plan",
		description:
			"Publish or update the research plan shown in the user's /plan menu. Use this in plan mode instead of editing files.",
		promptSnippet: "Publish the implementation plan in markdown for the user to review",
		promptGuidelines: [
			"In plan mode, publish the finished plan by calling the `plan` tool once with the complete markdown plan; do not write plan files to disk.",
			"After publishing the plan, call the `todo` tool action set with one detailed item per plan step (title + details: files, approach, verification) before finishing.",
		],
		parameters: PlanParams,
		defaultActive: false,
		executionMode: "sequential",
		renderShell: "self",

		async execute(_toolCallId: string, params: any, _signal: any, _onUpdate: any, ctx: any) {
			if (!planActive) {
				throw new Error("Plan tool is only available in plan mode. Run /plan to enter plan mode.");
			}
			const nextPlan = String(params?.plan ?? "").trim();
			if (!nextPlan) throw new Error("Plan text is empty.");

			plan = nextPlan;
			title = String(params?.title ?? "").trim() || titleFromMarkdown(nextPlan);
			updatedAt = Date.now();
			persist();
			syncPlanUi(ctx as ExtensionContext);

			const steps = countSteps(plan);
			const parts = [title ? `“${title}”` : "", steps ? pluralEn(steps, "step") : ""].filter(Boolean);
			return {
				content: [
					{
						type: "text",
						text: `Plan saved (${parts.join(" · ") || "draft"}). The user can open it with F4 or /plan view (toggle/exit plan mode: F3, Ctrl+Alt+O or /plan off). Now call the todo tool action set with one detailed item per plan step (title + details: scope, files, approach, verification) before finishing.`,
					},
				],
				details: { title, plan, updatedAt },
			};
		},

		renderCall(args: any, theme: any, context: any): Component {
			const indent = " ".repeat(Math.max(1, context?.outputPad ?? 2));
			const titleText = args?.title ? ` ${theme.fg("text", String(args.title))}` : ` ${theme.fg("dim", "drafting plan…")}`;
			const line = `${indent}${theme.fg("dim", "·")} ${theme.fg("muted", "plan".padEnd(5))}${titleText}`;
			return planLine(context, line);
		},

		renderResult(result: any, options: any, theme: any, context: any): Component {
			const indent = " ".repeat(Math.max(1, context?.outputPad ?? 2));
			if (options?.isPartial) {
				return planLine(context, `${indent}${theme.fg("accent", "◦")} ${theme.fg("dim", "…")}`);
			}
			const ok = !context?.isError;
			const steps = countSteps(String(result?.details?.plan ?? ""));
			const parts = [
				theme.fg("muted", steps ? pluralEn(steps, "step") : "plan"),
			];
			const time = formatDuration(context?.durationMs);
			if (time) parts.push(theme.fg("dim", time));
			parts.push(theme.fg("dim", "F4 view"));
			const line = `${indent}${ok ? theme.fg("success", "✓") : theme.fg("error", "✗")} ${parts.join(theme.fg("dim", " · "))}`;
			return planLine(context, line);
		},
	});

	// --- События ---

	pi.on("session_start", async (_event, ctx) => {
		reconstruct(ctx);
		if (planActive) {
			applyPlanTools();
		} else {
			const active = pi.getActiveTools();
			if (active.includes(PLAN_TOOL_NAME)) {
				pi.setActiveTools(active.filter((name) => name !== PLAN_TOOL_NAME));
			}
		}
		syncPlanUi(ctx);
	});

	pi.on("session_tree", async (_event, ctx) => {
		const wasActive = planActive;
		reconstruct(ctx);
		if (planActive) {
			applyPlanTools();
		} else if (wasActive) {
			restoreNormalTools();
		}
		syncPlanUi(ctx);
	});

	pi.on("session_shutdown", async () => {
		setPlanFlag(false);
	});

	pi.on("before_agent_start", async (event) => {
		event.systemPromptOptions.sections = event.systemPromptOptions.sections ?? {};
		if (planActive) {
			event.systemPromptOptions.sections["plan_mode"] = PLAN_PROMPT_SECTION;
		} else {
			delete event.systemPromptOptions.sections["plan_mode"];
		}
	});

	pi.on("tool_call", async (event) => {
		if (!planActive) {
			if (event.toolName === PLAN_TOOL_NAME) {
				return { block: true, reason: "Plan tool is available only in plan mode. Run /plan first." };
			}
			return;
		}

		if (event.toolName === "bash") {
			const command =
				typeof (event.input as any)?.command === "string" ? String((event.input as any).command) : "";
			const verdict = checkBashCommand(command);
			if (!verdict.ok) {
				return {
					block: true,
					reason: `Plan mode is read-only: bash command blocked (${verdict.reason}). Only research is allowed. Use read/grep/find/ls or web tools; exit plan mode with F3, Ctrl+Alt+O or /plan off before changing anything.\nCommand: ${command.slice(0, 240)}`,
				};
			}
			return;
		}

		if (isReadOnlyTool(event.toolName)) return;

		return {
			block: true,
			reason: `Plan mode is read-only: tool "${event.toolName}" is disabled. Do not edit files or change state while planning. Research with read, grep, find, ls, read-only bash, web tools, or ask clarifying questions, then publish the plan with the \`plan\` tool. The user can inspect it with F4; toggle/exit plan mode with F3, Ctrl+Alt+O or /plan off.`,
		};
	});

	// --- Команда /plan ---

	pi.registerShortcut(Key.ctrlAlt("p"), {
		description: "Toggle plan mode",
		handler: async (ctx: any) => togglePlanMode(ctx),
	});

	pi.registerShortcut(Key.ctrlAlt("o"), {
		description: "Exit plan mode",
		handler: async (ctx: any) => {
			if (!planActive) {
				ctx.ui.notify("plan · plan mode is already off", "info");
				return;
			}
			disablePlanMode(ctx);
		},
	});

	pi.registerShortcut(Key.f3, {
		description: "Toggle plan mode",
		handler: async (ctx: any) => togglePlanMode(ctx),
	});

	pi.registerShortcut(Key.f4, {
		description: "View plan",
		handler: async (ctx: any) => openPlanMenu(ctx),
	});

	pi.registerCommand("plan", {
		description: "Plan mode: research only; F3 — toggle; F4 — plan menu; Ctrl+Alt+O — exit",
		getArgumentCompletions: (prefix: string) => {
			const items = ["view", "on", "off", "status", "clear"]
				.filter((value) => value.startsWith(prefix.toLowerCase()))
				.map((value) => ({ value, label: value }));
			return items.length > 0 ? items : null;
		},
		handler: async (args: string, ctx: any) => {
			const raw = String(args ?? "").trim();
			const lower = raw.toLowerCase();

			if (!raw) {
				if (planActive) {
					await openPlanMenu(ctx);
				} else {
					enablePlanMode(ctx);
				}
				return;
			}

			if (lower === "off" || lower === "exit" || lower === "stop") {
				if (!planActive) {
					ctx.ui.notify("plan · plan mode is already off", "info");
					return;
				}
				disablePlanMode(ctx);
				return;
			}

			if (lower === "on" || lower === "enable" || lower === "start") {
				if (!planActive) enablePlanMode(ctx);
				return;
			}

			if (lower === "view" || lower === "show" || lower === "open") {
				await openPlanMenu(ctx);
				return;
			}

			if (lower === "status") {
				const steps = countSteps(plan);
				const state = planActive ? "plan mode on" : "plan mode off";
				const planInfo = plan.trim()
					? `plan: ${title || "untitled"}${steps ? ` · ${pluralEn(steps, "step")}` : ""}`
					: "no plan yet";
				ctx.ui.notify(`plan · ${state} · ${planInfo}`, "info");
				return;
			}

			if (lower === "clear") {
				plan = "";
				title = "";
				updatedAt = null;
				persist();
				syncPlanUi(ctx);
				ctx.ui.notify("plan · plan cleared", "info");
				return;
			}

			// /plan <задача> — войти в режим плана и отправить задачу агенту.
			if (!planActive) enablePlanMode(ctx, true);
			const message = raw;
			if (typeof ctx.isIdle === "function" ? ctx.isIdle() : true) {
				pi.sendUserMessage(message);
			} else {
				pi.sendUserMessage(message, { deliverAs: "followUp" });
			}
		},
	});
}

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export interface ManifestFacts {
	path: string;
	ecosystem: string;
	name?: string;
	version?: string;
	scripts?: Record<string, string>;
	workspaces?: string[];
}

export interface DependencyFacts {
	manifest: string;
	name: string;
	version: string;
	scope: string;
	ecosystem: string;
}

export interface CommandFacts {
	name: string;
	command: string;
	detail?: string;
	source: string;
}

export interface EntryPointFacts {
	path: string;
	kind: string;
	detail?: string;
}

export interface LinkFacts {
	raw: string;
	to: string;
	kind: string;
	external: boolean;
	resolved: boolean;
}

export interface IncomingLinkFacts {
	from: string;
	kind: string;
}

export interface FileFacts {
	path: string;
	language: string;
	role: string;
	bytes: number;
	lines: number | null;
	elements: string[];
	outgoing: LinkFacts[];
	incoming: IncomingLinkFacts[];
}

export interface RepoFacts {
	schemaVersion: number;
	root: string;
	name: string;
	generatedAt: string;
	languages: Array<{ name: string; files: number; lines: number }>;
	frameworks: string[];
	kinds: string[];
	packageManagers: string[];
	manifests: ManifestFacts[];
	dependencies: DependencyFacts[];
	commands: CommandFacts[];
	entryPoints: EntryPointFacts[];
	files: FileFacts[];
	ignored: Array<{ path: string; reason: string }>;
	envVars: string[];
	configFiles: string[];
	testFiles: string[];
	ipcChannels: Array<{ channel: string; direction: string; file: string }>;
	endpoints: Array<{ method: string; path: string; file: string }>;
	fileRoutes: Array<{ route: string; file: string }>;
	aliasMap: Array<{ pattern: string; targets: string[] }>;
	warnings: string[];
	stats: {
		totalFiles: number;
		scannedFiles: number;
		sourceFiles: number;
		lines: number;
		links: number;
		elements: number;
		dependencies: number;
	};
}

export interface ScanOptions {
	maxFiles?: number;
	maxFileBytes?: number;
	maxSymbolsPerFile?: number;
}

const DEFAULT_OPTIONS: Required<ScanOptions> = {
	maxFiles: 4000,
	maxFileBytes: 256 * 1024,
	maxSymbolsPerFile: 120,
};

const HARD_IGNORE_DIRS = new Set([".git", "node_modules", ".hg", ".svn"]);
const SENSITIVE_FILE_RE = /(^|\/)(\.env(\..*)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|auth\.json|credentials(\.json)?|secrets?\.(json|ya?ml|toml)|id_rsa|id_ed25519|.*\.pem|.*\.key)$/i;
const IGNORE_DIR_DEFAULTS = new Set([
	"__pycache__",
	".venv",
	".pi-nook",
	"graphify-out",
	"venv",
	".next",
	".nuxt",
	".svelte-kit",
	".turbo",
	".cache",
	".parcel-cache",
	".pytest_cache",
	".mypy_cache",
	".ruff_cache",
	"coverage",
	".nyc_output",
]);

const LANGUAGE_BY_EXT: Record<string, string> = {
	".ts": "TypeScript",
	".tsx": "TypeScript",
	".mts": "TypeScript",
	".cts": "TypeScript",
	".js": "JavaScript",
	".jsx": "JavaScript",
	".mjs": "JavaScript",
	".cjs": "JavaScript",
	".py": "Python",
	".rs": "Rust",
	".go": "Go",
	".c": "C",
	".h": "C",
	".cc": "C++",
	".cpp": "C++",
	".cxx": "C++",
	".hpp": "C++",
	".hh": "C++",
	".java": "Java",
	".kt": "Kotlin",
	".kts": "Kotlin",
	".cs": "C#",
	".rb": "Ruby",
	".php": "PHP",
	".swift": "Swift",
	".dart": "Dart",
	".vue": "Vue",
	".svelte": "Svelte",
	".astro": "Astro",
	".css": "CSS",
	".scss": "SCSS",
	".sass": "Sass",
	".less": "Less",
	".html": "HTML",
	".htm": "HTML",
	".xml": "XML",
	".md": "Markdown",
	".mdx": "MDX",
	".json": "JSON",
	".jsonc": "JSON",
	".yml": "YAML",
	".yaml": "YAML",
	".toml": "TOML",
	".ini": "INI",
	".cfg": "Config",
	".sh": "Shell",
	".bash": "Shell",
	".zsh": "Shell",
	".fish": "Shell",
	".ps1": "PowerShell",
	".sql": "SQL",
	".graphql": "GraphQL",
	".gql": "GraphQL",
	".proto": "Protobuf",
	".env": "Env",
};

const TEXT_EXTS = new Set(Object.keys(LANGUAGE_BY_EXT));
const BINARY_EXTS = new Set([
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".ico",
	".svgz",
	".bmp",
	".tiff",
	".mp3",
	".mp4",
	".wav",
	".ogg",
	".webm",
	".woff",
	".woff2",
	".ttf",
	".otf",
	".eot",
	".zip",
	".gz",
	".tar",
	".7z",
	".rar",
	".pdf",
	".wasm",
	".node",
	".so",
	".dll",
	".dylib",
	".exe",
	".bin",
	".class",
	".jar",
	".pyc",
	".o",
	".a",
]);

const SOURCE_LANGUAGES = new Set([
	"TypeScript",
	"JavaScript",
	"Python",
	"Rust",
	"Go",
	"C",
	"C++",
	"Java",
	"Kotlin",
	"C#",
	"Ruby",
	"PHP",
	"Swift",
	"Dart",
	"Vue",
	"Svelte",
	"Astro",
	"Shell",
]);

const LOCKFILES: Record<string, string> = {
	"package-lock.json": "npm",
	"pnpm-lock.yaml": "pnpm",
	"yarn.lock": "yarn",
	"bun.lockb": "bun",
	"bun.lock": "bun",
	"Cargo.lock": "cargo",
	"go.sum": "go",
	"Gemfile.lock": "bundler",
	"composer.lock": "composer",
	"pubspec.lock": "pub",
	"poetry.lock": "poetry",
	"uv.lock": "uv",
	"Pipfile.lock": "pipenv",
};

const FRAMEWORK_RULES: Array<{ name: string; deps?: string[]; files?: RegExp[] }> = [
	{ name: "Electron", deps: ["electron", "electron-builder"], files: [/electron-builder\.(ya?ml|json)$/, /(^|\/)electron\/main\.(ts|js|mjs|cjs)$/] },
	{ name: "Next.js", deps: ["next"], files: [/next\.config\./] },
	{ name: "Nuxt", deps: ["nuxt"] },
	{ name: "Remix", deps: ["@remix-run/react", "@remix-run/node"] },
	{ name: "React", deps: ["react"] },
	{ name: "Vue", deps: ["vue"] },
	{ name: "Svelte", deps: ["svelte"] },
	{ name: "SvelteKit", deps: ["@sveltejs/kit"] },
	{ name: "Angular", deps: ["@angular/core"] },
	{ name: "Astro", deps: ["astro"] },
	{ name: "Vite", deps: ["vite"], files: [/vite\.config\./] },
	{ name: "Webpack", deps: ["webpack"], files: [/webpack\.config\./] },
	{ name: "Tailwind CSS", deps: ["tailwindcss"], files: [/tailwind\.config\./] },
	{ name: "Zustand", deps: ["zustand"] },
	{ name: "Redux", deps: ["redux", "@reduxjs/toolkit"] },
	{ name: "React Router", deps: ["react-router", "react-router-dom"] },
	{ name: "Express", deps: ["express"] },
	{ name: "Fastify", deps: ["fastify"] },
	{ name: "Koa", deps: ["koa"] },
	{ name: "NestJS", deps: ["@nestjs/core"] },
	{ name: "Tauri", deps: ["@tauri-apps/api"], files: [/tauri\.conf\./] },
	{ name: "React Native", deps: ["react-native"] },
	{ name: "Expo", deps: ["expo"] },
	{ name: "Django", deps: ["django"], files: [/manage\.py$/] },
	{ name: "Flask", deps: ["flask"] },
	{ name: "FastAPI", deps: ["fastapi"] },
	{ name: "Rails", deps: ["rails"], files: [/Gemfile$/] },
	{ name: "Laravel", deps: ["laravel/framework"] },
	{ name: "Spring", deps: ["org.springframework.boot:spring-boot-starter"] },
	{ name: "Flutter", deps: ["flutter"], files: [/pubspec\.yaml$/] },
	{ name: "Axum", deps: ["axum"] },
	{ name: "Actix Web", deps: ["actix-web"] },
	{ name: "Tokio", deps: ["tokio"] },
	{ name: "Gin", deps: ["github.com/gin-gonic/gin"] },
	{ name: "Echo", deps: ["github.com/labstack/echo"] },
	{ name: "Cobra", deps: ["github.com/spf13/cobra"] },
	{ name: "Vitest", deps: ["vitest"], files: [/vitest\.config\./] },
	{ name: "Jest", deps: ["jest"], files: [/jest\.config\./] },
	{ name: "Playwright", deps: ["@playwright/test", "playwright"], files: [/playwright\.config\./] },
	{ name: "Cypress", deps: ["cypress"], files: [/cypress\.config\./] },
	{ name: "Pytest", deps: ["pytest"], files: [/pytest\.ini$/, /pyproject\.toml$/] },
];

interface IgnoreRule {
	pattern: string;
	negate: boolean;
	dirOnly: boolean;
	regex: RegExp;
}

interface GitignoreRuleSet {
	rules: IgnoreRule[];
}

interface VisitedFile {
	rel: string;
	abs: string;
	size: number;
}

function readJsonLoose(text: string): any | null {
	const stripped = text
		.replace(/^\uFEFF/, "")
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:"'\\])\/\/.*$/gm, "$1")
		.replace(/,\s*([}\]])/g, "$1");
	try {
		return JSON.parse(stripped);
	} catch {
		try {
			return JSON.parse(text);
		} catch {
			return null;
		}
	}
}

function escapeRegExp(value: string): string {
	return value.replace(/[.+^${}()|\\[\]]/g, "\\$&");
}

function compileIgnorePattern(raw: string): IgnoreRule | null {
	let line = raw.trim();
	if (!line || line.startsWith("#")) return null;
	let negate = false;
	if (line.startsWith("!")) {
		negate = true;
		line = line.slice(1);
	}
	if (!line) return null;
	const dirOnly = line.endsWith("/");
	if (dirOnly) line = line.slice(0, -1);
	if (!line) return null;
	const anchored = line.startsWith("/");
	if (anchored) line = line.slice(1);
	const hasSlash = line.includes("/");
	let re = "";
	for (let i = 0; i < line.length; i++) {
		const ch = line[i]!;
		if (ch === "*") {
			if (line[i + 1] === "*") {
				i++;
				if (line[i + 1] === "/") {
					i++;
					re += "(?:.*/)?";
				} else {
					re += ".*";
				}
			} else {
				re += "[^/]*";
			}
		} else if (ch === "?") {
			re += "[^/]";
		} else {
			re += escapeRegExp(ch);
		}
	}
	const prefix = anchored || hasSlash ? "^" : "(?:^|.*/)";
	return {
		pattern: raw.trim(),
		negate,
		dirOnly,
		regex: new RegExp(`${prefix}${re}(?:$|/)`),
	};
}

function loadGitignore(root: string): GitignoreRuleSet {
	const rules: IgnoreRule[] = [];
	try {
		const gitignore = path.join(root, ".gitignore");
		if (existsSync(gitignore) && statSync(gitignore).isFile()) {
			for (const line of readFileSync(gitignore, "utf8").split(/\r?\n/)) {
				const rule = compileIgnorePattern(line);
				if (rule) rules.push(rule);
			}
		}
	} catch {
		// ignore malformed .gitignore
	}
	return { rules };
}

function matchIgnore(rel: string, isDir: boolean, set: GitignoreRuleSet): boolean {
	let ignored = false;
	const withSlash = isDir ? `${rel}/` : rel;
	for (const rule of set.rules) {
		if (rule.dirOnly && !isDir) continue;
		if (rule.regex.test(withSlash) || rule.regex.test(rel)) {
			ignored = !rule.negate;
		}
	}
	return ignored;
}

function detectLanguage(rel: string): string {
	const base = path.basename(rel);
	const lower = base.toLowerCase();
	if (lower === "dockerfile" || lower.startsWith("dockerfile.")) return "Dockerfile";
	if (lower === "makefile" || lower === "gnumakefile") return "Makefile";
	if (lower === "cmakelists.txt") return "CMake";
	if (lower === "gemfile" || lower === "rakefile") return "Ruby";
	if (lower === "justfile") return "Just";
	if (lower === "tsconfig.json" || lower === "jsconfig.json") return "JSON";
	const ext = path.extname(lower);
	if (LANGUAGE_BY_EXT[ext]) return LANGUAGE_BY_EXT[ext]!;
	if (ext && BINARY_EXTS.has(ext)) return "Binary";
	if (ext) return ext.slice(1).toUpperCase();
	return "Other";
}

function detectRole(rel: string): string {
	const lower = rel.toLowerCase();
	const base = path.basename(lower);
	if (lower.startsWith(".github/workflows/") || lower.includes("ci.yml") || lower.includes("ci.yaml")) return "ci";
	if (base === "dockerfile" || base.startsWith("docker-compose") || base.startsWith("compose.")) return "infra";
	if (/(^|\/)(tests?|__tests__|spec)\//.test(lower) || /\.(test|spec|e2e)\.[a-z0-9]+$/.test(base) || /^test_.+\.py$/.test(base)) return "test";
	if (/(^|\/)(docs?|documentation)\//.test(lower) || /\.(md|mdx)$/.test(base) || base.startsWith("license") || base.startsWith("changelog")) return "docs";
	if (/(^|\/)(config|configs|settings|\.config)\//.test(lower) || /(^|\/)\.[^/]*rc(\.|$)/.test(lower) || /\.config\.[a-z0-9]+$/.test(base) || base.includes("tsconfig") || base === ".gitignore" || base === ".editorconfig" || base === "dockerfile" || base === "makefile" || base === "package.json" && false) return "config";
	if (/\.(css|scss|sass|less)$/.test(base)) return "style";
	if (/\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|otf|mp3|mp4|wav|ogg|webm)$/.test(base)) return "asset";
	if (/\.(json|ya?ml|toml|ini|cfg|env)$/.test(base) || base.startsWith(".env")) return "config";
	if (/\.(html?|md|mdx|txt)$/.test(base)) return "docs";
	if (/(^|\/)(migrations?|schema|prisma)\//.test(lower)) return "data";
	if (/(^|\/)(src|app|lib|packages?)\//.test(lower) || SOURCE_LANGUAGES.has(detectLanguage(rel))) return "source";
	return "other";
}

function isTestFile(rel: string): boolean {
	const lower = rel.toLowerCase();
	const base = path.basename(lower);
	return (
		/(^|\/)(tests?|__tests__|spec|e2e)\//.test(lower) ||
		/\.(test|spec|e2e)\.[a-z0-9]+$/.test(base) ||
		/^test_.+\.py$/.test(base) ||
		/_test\.(go|rs|py)$/.test(base)
	);
}

function isConfigFile(rel: string): boolean {
	const lower = rel.toLowerCase();
	const base = path.basename(lower);
	if (base === "package.json" || base === "pyproject.toml" || base === "cargo.toml" || base === "go.mod" || base === "gemfile" || base === "composer.json" || base === "pubspec.yaml" || base === "pom.xml" || base.startsWith("build.gradle") || base.endsWith(".csproj") || base === "makefile") return false;
	if (base.startsWith(".env")) return true;
	if (base.startsWith("tsconfig") || base.startsWith("jsconfig")) return true;
	if (base === "dockerfile" || base.startsWith("docker-compose") || base.startsWith("compose.")) return true;
	if (base === ".gitignore" || base === ".editorconfig" || base === ".npmrc" || base === ".prettierrc" || base === ".eslintrc" || base === ".eslintrc.json" || base === ".eslintrc.js" || base === ".eslintrc.cjs") return true;
	if (/(^|\/)\.[^/]*rc(\.|$)/.test(lower)) return true;
	if (/\.config\.(ts|js|mjs|cjs|json|ya?ml)$/.test(base)) return true;
	if (/(^|\/)(config|configs|settings)\//.test(lower)) return true;
	if (/(^|\/)\.github\/workflows\//.test(lower)) return true;
	if (/\.(ya?ml|toml|ini|cfg|xml)$/.test(base) && !base.includes("lock")) return true;
	return false;
}

function cleanTag(value: string): string {
	return value.replace(/^["'`]|["'`]$/g, "").trim();
}

function packageName(specifier: string): string {
	if (specifier.startsWith("@")) {
		const parts = specifier.split("/");
		return parts.slice(0, 2).join("/");
	}
	return specifier.split("/")[0] || specifier;
}

interface ParseState {
	facts: RepoFacts;
	options: Required<ScanOptions>;
	fileSet: Set<string>;
	textCache: Map<string, string>;
	warnings: Set<string>;
}

function warn(state: ParseState, message: string): void {
	if (state.warnings.size >= 60) return;
	state.warnings.add(message);
}

function resolveCandidate(state: ParseState, base: string, candidate: string): string | null {
	const normalized = path.posix.normalize(candidate.replace(/\\/g, "/")).replace(/^\.\//, "");
	if (!normalized || normalized.startsWith("..")) return null;
	if (state.fileSet.has(normalized)) return normalized;
	const exts = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".vue", ".svelte", ".astro", ".css", ".scss", ".md", ".py", ".rs", ".go"];
	for (const ext of exts) {
		if (state.fileSet.has(`${normalized}${ext}`)) return `${normalized}${ext}`;
	}
	for (const ext of exts) {
		const idx = path.posix.join(normalized, `index${ext}`);
		if (state.fileSet.has(idx)) return idx;
	}
	if (state.fileSet.has(`${normalized}/__init__.py`)) return `${normalized}/__init__.py`;
	return null;
}

function resolveSpecifier(state: ParseState, fromFile: string, specifier: string): { to: string; external: boolean; resolved: boolean } {
	const clean = specifier.split("?")[0]!.split("#")[0]!.trim();
	if (!clean) return { to: specifier, external: false, resolved: false };
	const fromDir = path.posix.dirname(fromFile);
	if (clean.startsWith(".")) {
		const target = path.posix.normalize(path.posix.join(fromDir, clean));
		const resolved = resolveCandidate(state, fromDir, target);
		return resolved
			? { to: resolved, external: false, resolved: true }
			: { to: target, external: false, resolved: false };
	}
	for (const alias of state.facts.aliasMap) {
		const star = alias.pattern.indexOf("*");
		if (star >= 0) {
			const prefix = alias.pattern.slice(0, star);
			const suffix = alias.pattern.slice(star + 1);
			if (clean.startsWith(prefix) && clean.endsWith(suffix)) {
				const middle = clean.slice(prefix.length, clean.length - suffix.length);
				for (const targetPattern of alias.targets) {
					const target = targetPattern.replace("*", middle);
					const resolved = resolveCandidate(state, fromDir, target);
					if (resolved) return { to: resolved, external: false, resolved: true };
				}
			}
		} else if (clean === alias.pattern) {
			for (const targetPattern of alias.targets) {
				const resolved = resolveCandidate(state, fromDir, targetPattern);
				if (resolved) return { to: resolved, external: false, resolved: true };
			}
		}
	}
	if (clean.startsWith("node:") || clean.startsWith("bun:") || clean.startsWith("deno:")) {
		return { to: clean, external: true, resolved: false };
	}
	if (clean.startsWith("/")) {
		const rel = clean.slice(1);
		const resolved = resolveCandidate(state, fromDir, rel);
		return resolved ? { to: resolved, external: false, resolved: true } : { to: rel, external: false, resolved: false };
	}
	return { to: packageName(clean), external: true, resolved: false };
}

function pushLink(state: ParseState, file: FileFacts, raw: string, to: string, kind: string, external: boolean, resolved: boolean): void {
	const cleanTo = to.trim();
	if (!cleanTo) return;
	const existing = file.outgoing.find((l) => l.to === cleanTo && l.kind === kind);
	if (existing) return;
	file.outgoing.push({ raw, to: cleanTo, kind, external, resolved });
}

function scanJsLinks(text: string, state: ParseState, file: FileFacts): void {
	const patterns: Array<{ re: RegExp; kind: string }> = [
		{ re: /\b(?:import|export)\b[^;\n]*?\bfrom\s*["']([^"']+)["']/g, kind: "import" },
		{ re: /\bimport\s*["']([^"']+)["']/g, kind: "side-effect import" },
		{ re: /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g, kind: "require" },
		{ re: /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g, kind: "dynamic import" },
	];
	const seen = new Set<string>();
	for (const { re, kind } of patterns) {
		re.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = re.exec(text))) {
			const raw = match[1]!;
			if (seen.has(`${kind}:${raw}`)) continue;
			seen.add(`${kind}:${raw}`);
			const resolved = resolveSpecifier(state, file.path, raw);
			pushLink(state, file, raw, resolved.to, kind, resolved.external, resolved.resolved);
		}
	}
	// CommonJS module.exports = require(...) already covered by require().
}

function scanPythonLinks(text: string, state: ParseState, file: FileFacts): void {
	const re = /^(?:from\s+([.\w]+)\s+import|import\s+([\w.,\s]+))/gm;
	let match: RegExpExecArray | null;
	const seen = new Set<string>();
	while ((match = re.exec(text))) {
		const rawGroup = (match[1] || match[2] || "").trim();
		if (!rawGroup) continue;
		const modules = match[1] ? [match[1]] : rawGroup.split(",").map((m) => m.trim().split(/\s+as\s+/)[0]!).filter(Boolean);
		for (const raw of modules) {
			if (seen.has(raw)) continue;
			seen.add(raw);
			const dots = raw.match(/^\.+/)?.[0]?.length || 0;
			const name = raw.replace(/^\.+/, "");
			let resolved: { to: string; external: boolean; resolved: boolean };
			if (dots > 0) {
				const fromDir = path.posix.dirname(file.path);
				const baseDir = Array.from({ length: Math.max(0, dots - 1) }).reduce<string>((acc) => path.posix.dirname(acc), fromDir);
				const target = path.posix.join(baseDir, name.replace(/\./g, "/"));
				const found = resolveCandidate(state, file.path, target);
				resolved = found ? { to: found, external: false, resolved: true } : { to: target, external: false, resolved: false };
			} else {
				const target = name.replace(/\./g, "/");
				const found =
					resolveCandidate(state, file.path, path.posix.join(path.posix.dirname(file.path), target)) ||
					resolveCandidate(state, file.path, target) ||
					resolveCandidate(state, file.path, `src/${target}`);
				resolved = found ? { to: found, external: false, resolved: true } : { to: name, external: true, resolved: false };
			}
			pushLink(state, file, raw, resolved.to, "python import", resolved.external, resolved.resolved);
		}
	}
}

function scanRustLinks(text: string, state: ParseState, file: FileFacts): void {
	const modRe = /\bmod\s+([A-Za-z_][\w]*)\s*;/g;
	let match: RegExpExecArray | null;
	const dir = path.posix.dirname(file.path);
	while ((match = modRe.exec(text))) {
		const name = match[1]!;
		const candidates = [`${dir}/${name}.rs`, `${dir}/${name}/mod.rs`].map((p) => path.posix.normalize(p).replace(/^\.\//, ""));
		const found = candidates.find((c) => state.fileSet.has(c));
		if (found) pushLink(state, file, name, found, "mod", false, true);
		else pushLink(state, file, name, candidates[0]!, "mod", false, false);
	}
	const useRe = /^\s*use\s+((?:crate|super|self)::[\w:]+)/gm;
	while ((match = useRe.exec(text))) {
		const raw = match[1]!;
		const segs = raw.split("::");
		const root = segs.shift()!;
		const name = segs[0] || raw;
		let baseDir = dir;
		if (root === "crate") baseDir = "src";
		else if (root === "super") baseDir = path.posix.dirname(dir);
		const target = path.posix.join(baseDir, ...segs);
		const found = resolveCandidate(state, file.path, target) || resolveCandidate(state, file.path, `${target}/mod`) || resolveCandidate(state, file.path, path.posix.join(baseDir, "lib"));
		if (found) pushLink(state, file, raw, found, "use", false, true);
		else pushLink(state, file, raw, root === "crate" ? raw : raw, "use", root !== "crate" && root !== "self" && root !== "super", false);
	}
}

function scanGoLinks(text: string, state: ParseState, file: FileFacts, moduleName?: string): void {
	const re = /\bimport\s+(?:\(([\s\S]*?)\)|(?:"([^"]+)"|`([^`]+)`))/g;
	let match: RegExpExecArray | null;
	while ((match = re.exec(text))) {
		const block = match[1] || match[2] || match[3] || "";
		const specs = match[1]
			? block
					.split(/\n/)
					.map((line) => line.replace(/\/\/.*$/, "").trim())
					.filter(Boolean)
					.map((line) => line.split(/\s+/).pop() || "")
			: [block];
		for (const raw of specs) {
			const clean = cleanTag(raw);
			if (!clean) continue;
			if (moduleName && (clean === moduleName || clean.startsWith(`${moduleName}/`))) {
				const rel = clean === moduleName ? "." : clean.slice(moduleName.length + 1);
				const target = path.posix.join(rel, rel ? "" : "");
				const found = resolveCandidate(state, file.path, target) || resolveCandidate(state, file.path, path.posix.join(target, "main"));
				pushLink(state, file, clean, found || rel, "go import", false, Boolean(found));
			} else {
				pushLink(state, file, clean, clean, "go import", true, false);
			}
		}
	}
}

function scanCLinks(text: string, state: ParseState, file: FileFacts): void {
	const re = /#include\s+["<]([^">]+)[">]/g;
	let match: RegExpExecArray | null;
	while ((match = re.exec(text))) {
		const raw = match[1]!;
		const target = path.posix.join(path.posix.dirname(file.path), raw);
		const found = resolveCandidate(state, file.path, target);
		if (found) pushLink(state, file, raw, found, "include", false, true);
		else pushLink(state, file, raw, raw, "include", !raw.includes("/"), false);
	}
}

function scanMarkupLinks(text: string, state: ParseState, file: FileFacts): void {
	const attrs = /<(?:script|link|img|source|iframe|a|video|audio)\b[^>]*?\b(?:src|href|poster)=["']([^"']+)["']/gi;
	let match: RegExpExecArray | null;
	while ((match = attrs.exec(text))) {
		const raw = match[1]!.trim();
		if (!raw || /^(?:https?:|mailto:|tel:|data:|javascript:|#|\/\/|\{\{|\{%)/i.test(raw)) continue;
		const clean = raw.split("#")[0]!.split("?")[0]!;
		if (!clean) continue;
		let target = clean;
		if (clean.startsWith("/")) target = clean.slice(1);
		else target = path.posix.join(path.posix.dirname(file.path), clean);
		const found = resolveCandidate(state, file.path, target);
		pushLink(state, file, raw, found || path.posix.normalize(target).replace(/^\.\//, ""), "asset/ref", false, Boolean(found));
	}
}

function scanStyleLinks(text: string, state: ParseState, file: FileFacts): void {
	const importRe = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g;
	const urlRe = /url\(\s*["']?([^"')]+)["']?\s*\)/g;
	const seen = new Set<string>();
	for (const re of [importRe, urlRe]) {
		let match: RegExpExecArray | null;
		while ((match = re.exec(text))) {
			const raw = match[1]!.trim();
			if (!raw || /^(?:data:|https?:|\/\/|#)/i.test(raw) || seen.has(raw)) continue;
			seen.add(raw);
			const clean = raw.split("#")[0]!.split("?")[0]!;
			const target = clean.startsWith("/") ? clean.slice(1) : path.posix.join(path.posix.dirname(file.path), clean);
			const found = resolveCandidate(state, file.path, target);
			pushLink(state, file, raw, found || path.posix.normalize(target).replace(/^\.\//, ""), re === importRe ? "@import" : "url()", false, Boolean(found));
		}
	}
}

function scanMarkdownLinks(text: string, state: ParseState, file: FileFacts): void {
	const re = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
	let match: RegExpExecArray | null;
	while ((match = re.exec(text))) {
		const raw = match[1]!.trim();
		if (!raw || /^(?:https?:|mailto:|tel:|data:|javascript:|#)/i.test(raw)) continue;
		const clean = raw.split("#")[0]!.split("?")[0]!;
		if (!clean) continue;
		const target = clean.startsWith("/") ? clean.slice(1) : path.posix.join(path.posix.dirname(file.path), clean);
		const found = resolveCandidate(state, file.path, target);
		pushLink(state, file, raw, found || path.posix.normalize(target).replace(/^\.\//, ""), "markdown link", false, Boolean(found));
	}
}

function extractSymbols(language: string, text: string, max: number): string[] {
	const names: string[] = [];
	const push = (value: string) => {
		const clean = value.trim().replace(/\s+/g, " ");
		if (!clean) return;
		if (names.includes(clean)) return;
		if (names.length < max) names.push(clean);
	};
	const linePatterns: Array<{ re: RegExp; make: (m: RegExpExecArray) => string }> = [];
	if (["TypeScript", "JavaScript", "Vue", "Svelte", "Astro"].includes(language)) {
		linePatterns.push(
			{ re: /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm, make: (m) => `function ${m[1]}` },
			{ re: /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm, make: (m) => `class ${m[1]}` },
			{ re: /^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/gm, make: (m) => `interface ${m[1]}` },
			{ re: /^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)/gm, make: (m) => `type ${m[1]}` },
			{ re: /^(?:export\s+)?enum\s+([A-Za-z_$][\w$]*)/gm, make: (m) => `enum ${m[1]}` },
			{ re: /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm, make: (m) => `const ${m[1]}` },
			{ re: /^(?:exports|module\.exports)\.([A-Za-z_$][\w$]*)/gm, make: (m) => `export ${m[1]}` },
		);
	} else if (language === "Python") {
		linePatterns.push(
			{ re: /^(?:async\s+)?def\s+([A-Za-z_]\w*)/gm, make: (m) => `def ${m[1]}` },
			{ re: /^class\s+([A-Za-z_]\w*)/gm, make: (m) => `class ${m[1]}` },
		);
	} else if (language === "Rust") {
		linePatterns.push(
			{ re: /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/gm, make: (m) => `fn ${m[1]}` },
			{ re: /^(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/gm, make: (m) => `struct ${m[1]}` },
			{ re: /^(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/gm, make: (m) => `enum ${m[1]}` },
			{ re: /^(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_]\w*)/gm, make: (m) => `trait ${m[1]}` },
			{ re: /^(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)/gm, make: (m) => `type ${m[1]}` },
			{ re: /^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)/gm, make: (m) => `mod ${m[1]}` },
		);
	} else if (language === "Go") {
		linePatterns.push(
			{ re: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm, make: (m) => `func ${m[1]}` },
			{ re: /^type\s+([A-Za-z_]\w*)/gm, make: (m) => `type ${m[1]}` },
		);
	} else if (language === "Java" || language === "Kotlin" || language === "C#") {
		linePatterns.push({
			re: /^(?:(?:public|private|protected|internal|abstract|final|static|sealed|open|data)\s+)*(?:class|interface|enum|record|object)\s+([A-Za-z_]\w*)/gm,
			make: (m) => `type ${m[1]}`,
		});
	} else if (language === "Ruby") {
		linePatterns.push(
			{ re: /^def\s+([A-Za-z_]\w*[?!]?)/gm, make: (m) => `def ${m[1]}` },
			{ re: /^(?:class|module)\s+([A-Za-z_][\w:]*)/gm, make: (m) => `type ${m[1]}` },
		);
	} else if (language === "PHP") {
		linePatterns.push({
			re: /^(?:(?:public|private|protected|static|abstract|final)\s+)*(?:function|class|interface|trait|enum)\s+([A-Za-z_]\w*)/gm,
			make: (m) => `def ${m[1]}`,
		});
	} else if (language === "Shell") {
		linePatterns.push({ re: /^(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\)\s*\{/gm, make: (m) => `fn ${m[1]}` });
	}
	for (const { re, make } of linePatterns) {
		let match: RegExpExecArray | null;
		while ((match = re.exec(text))) push(make(match));
	}
	if (["TypeScript", "JavaScript", "Vue", "Svelte", "Astro"].includes(language)) {
		const exportListRe = /^export\s*\{([^}]+)\}/gm;
		let match: RegExpExecArray | null;
		while ((match = exportListRe.exec(text))) {
			for (const raw of match[1]!.split(",")) {
				const name = raw.trim().split(/\s+as\s+/).pop()!.trim();
				if (name) push(`export ${name}`);
			}
		}
	}
	if (names.length >= max) {
		const total = names.length;
		return [...names.slice(0, max), `… (+${Math.max(1, total - max)} more)`];
	}
	return names;
}

function extractEnvVars(text: string, into: Set<string>): void {
	const patterns = [
		/\bprocess\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
		/\bprocess\.env\[["']([A-Za-z_][A-Za-z0-9_]*)["']\]/g,
		/\bimport\.meta\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
		/\bos\.environ(?:\.get)?[\[(]\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g,
		/\bos\.getenv\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g,
		/\bDeno\.env\.get\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g,
	];
	for (const re of patterns) {
		let match: RegExpExecArray | null;
		while ((match = re.exec(text))) {
			const name = match[1]!;
			if (name.length >= 2 && name === name.toUpperCase()) into.add(name);
		}
	}
}

function extractIpc(text: string, file: string, into: RepoFacts["ipcChannels"]): void {
	const patterns: Array<{ re: RegExp; direction: string }> = [
		{ re: /\bipcMain\.(?:handle|handleOnce|on|once)\(\s*["']([^"']+)["']/g, direction: "main" },
		{ re: /\bipcRenderer\.(?:invoke|send|sendSync|on|once)\(\s*["']([^"']+)["']/g, direction: "renderer" },
		{ re: /\bwebContents\.send\(\s*["']([^"']+)["']/g, direction: "main" },
	];
	for (const { re, direction } of patterns) {
		let match: RegExpExecArray | null;
		while ((match = re.exec(text))) {
			const channel = match[1]!;
			if (!into.some((item) => item.channel === channel && item.direction === direction && item.file === file)) {
				into.push({ channel, direction, file });
			}
		}
	}
}

function extractEndpoints(text: string, file: string, into: RepoFacts["endpoints"]): void {
	const patterns: Array<{ re: RegExp; py?: boolean }> = [
		{ re: /\b(?:app|router|server|api)\.(get|post|put|patch|delete|all|use)\(\s*["']([^"']+)["']/g },
		{ re: /@\w+\.(get|post|put|patch|delete|route)\(\s*["']([^"']+)["']/g, py: true },
	];
	for (const { re } of patterns) {
		let match: RegExpExecArray | null;
		while ((match = re.exec(text))) {
			const method = match[1]!.toUpperCase();
			const route = match[2]!;
			if (!route.startsWith("/")) continue;
			if (!into.some((e) => e.file === file && e.method === method && e.path === route)) {
				into.push({ method, path: route, file });
			}
		}
	}
}

function fileRouteFromPath(rel: string): string | null {
	const clean = rel.replace(/\\/g, "/");
	const match = clean.match(/(?:^|\/)(?:src\/)?(pages|app|routes)\/(.+)$/);
	if (!match) return null;
	let sub = match[2]!;
	if (!/\.(tsx?|jsx?|vue|svelte|astro|mdx?)$/.test(sub)) return null;
	sub = sub.replace(/\.(tsx?|jsx?|vue|svelte|astro|mdx?)$/, "");
	sub = sub.replace(/(?:^|\/)(?:_app|_document|_error|not-found|loading|error)$/, "");
	sub = sub.replace(/(?:^|\/)page$/, "");
	sub = sub.replace(/\/index$/, "");
	sub = sub.replace(/^index$/, "");
	sub = sub
		.split("/")
		.filter((seg) => !/^\(.+\)$/.test(seg))
		.map((seg) => seg.replace(/^\(([^)]+)\)$/, "$1"))
		.join("/");
	return `/${sub}`.replace(/\/+/g, "/") || "/";
}

function parsePackageJson(rel: string, text: string, state: ParseState, commands: CommandFacts[], entryPoints: EntryPointFacts[]): ManifestFacts | null {
	const data = readJsonLoose(text);
	if (!data || typeof data !== "object") return null;
	const manifest: ManifestFacts = {
		path: rel,
		ecosystem: "npm",
		name: typeof data.name === "string" ? data.name : undefined,
		version: typeof data.version === "string" ? data.version : undefined,
		scripts: data.scripts && typeof data.scripts === "object" ? data.scripts : undefined,
		workspaces: Array.isArray(data.workspaces)
			? data.workspaces.filter((x: unknown): x is string => typeof x === "string")
			: data.workspaces && Array.isArray(data.workspaces.packages)
				? data.workspaces.packages.filter((x: unknown): x is string => typeof x === "string")
				: undefined,
	};
	const scopeNames: Array<[string, string]> = [
		["dependencies", "runtime"],
		["devDependencies", "dev"],
		["peerDependencies", "peer"],
		["optionalDependencies", "optional"],
	];
	for (const [key, scope] of scopeNames) {
		const block = data[key];
		if (!block || typeof block !== "object") continue;
		for (const [name, version] of Object.entries(block)) {
			state.facts.dependencies.push({
				manifest: rel,
				name,
				version: String(version),
				scope,
				ecosystem: "npm",
			});
		}
	}
	if (manifest.scripts) {
		for (const [name, script] of Object.entries(manifest.scripts)) {
			commands.push({ name, command: `npm run ${name}`, detail: String(script), source: rel });
		}
	}
	return manifest;
}

function parsePyproject(rel: string, text: string, state: ParseState, commands: CommandFacts[]): ManifestFacts {
	const manifest: ManifestFacts = { path: rel, ecosystem: "python" };
	const nameMatch = text.match(/^\s*name\s*=\s*["']([^"']+)["']/m);
	const versionMatch = text.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
	if (nameMatch) manifest.name = nameMatch[1];
	if (versionMatch) manifest.version = versionMatch[1];
	const depBlock = text.match(/\[project\][\s\S]*?\bdependencies\s*=\s*\[([\s\S]*?)\]/);
	const depText = depBlock?.[1] || "";
	for (const raw of depText.split(/[\n,]/)) {
		const clean = cleanTag(raw.trim());
		if (!clean) continue;
		const m = clean.match(/^([A-Za-z0-9_.-]+)\s*(?:\[[^\]]+\])?\s*([<>=!~].*)?$/);
		if (!m) continue;
		state.facts.dependencies.push({
			manifest: rel,
			name: m[1]!,
			version: (m[2] || "*").trim(),
			scope: "runtime",
			ecosystem: "python",
		});
	}
	const optionalBlock = text.match(/\[project\.optional-dependencies\][\s\S]*?(?=\n\[|\s*$)/);
	if (optionalBlock) {
		const re = /^\s*([A-Za-z0-9_.-]+)\s*=\s*\[/gm;
		let m: RegExpExecArray | null;
		while ((m = re.exec(optionalBlock[0]))) {
			commands.push({ name: `extra:${m[1]}`, command: "", detail: "optional dependency group", source: rel });
		}
	}
	const scriptsSection = text.match(/\[project\.scripts\]([\s\S]*?)(?=\n\[|\s*$)/);
	if (scriptsSection) {
		const re = /^\s*([A-Za-z0-9_.-]+)\s*=\s*["']([^"']+)["']/gm;
		let m: RegExpExecArray | null;
		while ((m = re.exec(scriptsSection[1]!))) {
			commands.push({ name: m[1]!, command: m[1]!, detail: m[2]!, source: rel });
		}
	}
	return manifest;
}

function parseRequirements(rel: string, text: string, state: ParseState): ManifestFacts {
	for (const line of text.split(/\r?\n/)) {
		const clean = line.replace(/#.*$/, "").trim();
		if (!clean || clean.startsWith("-")) continue;
		const m = clean.match(/^([A-Za-z0-9_.-]+)(?:\[[^\]]+\])?\s*([<>=!~][^;]*)?/);
		if (!m) continue;
		state.facts.dependencies.push({
			manifest: rel,
			name: m[1]!,
			version: (m[2] || "*").trim(),
			scope: /dev|test/i.test(path.basename(rel)) ? "dev" : "runtime",
			ecosystem: "python",
		});
	}
	return { path: rel, ecosystem: "python" };
}

function parseCargo(rel: string, text: string, state: ParseState): ManifestFacts {
	const manifest: ManifestFacts = { path: rel, ecosystem: "cargo" };
	const name = text.match(/^\s*name\s*=\s*["']([^"']+)["']/m);
	const version = text.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
	if (name) manifest.name = name[1];
	if (version) manifest.version = version[1];
	const sections: Array<[string, string]> = [
		["dependencies", "runtime"],
		["dev-dependencies", "dev"],
		["build-dependencies", "build"],
	];
	for (const [section, scope] of sections) {
		const re = new RegExp(`\\[${section.replace(/[-]/g, "\\-")}\\]([\\s\\S]*?)(?=\\n\\[|\\s*$)`);
		const block = text.match(re)?.[1];
		if (!block) continue;
		for (const line of block.split(/\r?\n/)) {
			const m = line.match(/^\s*([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
			if (!m) continue;
			const value = m[2]!.trim();
			const versionMatch = value.match(/version\s*=\s*["']([^"']+)["']/);
			state.facts.dependencies.push({
				manifest: rel,
				name: m[1]!,
				version: versionMatch?.[1] || cleanTag(value),
				scope,
				ecosystem: "cargo",
			});
		}
	}
	return manifest;
}

function parseGoMod(rel: string, text: string, state: ParseState): ManifestFacts {
	const manifest: ManifestFacts = { path: rel, ecosystem: "go" };
	const mod = text.match(/^module\s+(\S+)/m);
	if (mod) manifest.name = mod[1];
	const requireBlock = text.match(/require\s*\(([\s\S]*?)\)/);
	const lines: string[] = [];
	if (requireBlock) lines.push(...requireBlock[1]!.split(/\r?\n/));
	for (const line of text.split(/\r?\n/)) {
		if (/^require\s+[^\s(]/.test(line)) lines.push(line.replace(/^require\s+/, ""));
	}
	for (const line of lines) {
		const clean = line.replace(/\/\/.*$/, "").trim();
		const m = clean.match(/^(\S+)\s+(\S+)/);
		if (!m) continue;
		state.facts.dependencies.push({
			manifest: rel,
			name: m[1]!,
			version: m[2]!,
			scope: "runtime",
			ecosystem: "go",
		});
	}
	return manifest;
}

function parseGemfile(rel: string, text: string, state: ParseState): ManifestFacts {
	const manifest: ManifestFacts = { path: rel, ecosystem: "ruby" };
	const re = /^\s*gem\s+["']([^"']+)["'](?:\s*,\s*["']([^"']+)["'])?/gm;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		state.facts.dependencies.push({
			manifest: rel,
			name: m[1]!,
			version: m[2] || "*",
			scope: "runtime",
			ecosystem: "ruby",
		});
	}
	const rails = manifest.path && state.facts.dependencies.find((d) => d.manifest === rel && d.name === "rails");
	if (rails && !manifest.name) manifest.name = "rails";
	return manifest;
}

function parseComposer(rel: string, text: string, state: ParseState): ManifestFacts {
	const data = readJsonLoose(text);
	const manifest: ManifestFacts = { path: rel, ecosystem: "composer" };
	if (!data || typeof data !== "object") return manifest;
	if (typeof data.name === "string") manifest.name = data.name;
	if (typeof data.version === "string") manifest.version = data.version;
	for (const [key, scope] of [
		["require", "runtime"],
		["require-dev", "dev"],
	] as const) {
		const block = data[key];
		if (!block || typeof block !== "object") continue;
		for (const [name, version] of Object.entries(block)) {
			state.facts.dependencies.push({ manifest: rel, name, version: String(version), scope, ecosystem: "composer" });
		}
	}
	return manifest;
}

function parsePubspec(rel: string, text: string, state: ParseState): ManifestFacts {
	const manifest: ManifestFacts = { path: rel, ecosystem: "dart" };
	const name = text.match(/^name:\s*(\S+)/m);
	const version = text.match(/^version:\s*(\S+)/m);
	if (name) manifest.name = name[1];
	if (version) manifest.version = version[1];
	let scope = "";
	for (const line of text.split(/\r?\n/)) {
		if (/^dependencies:/.test(line)) scope = "runtime";
		else if (/^dev_dependencies:/.test(line)) scope = "dev";
		else if (/^\S/.test(line)) scope = "";
		else if (scope) {
			const m = line.match(/^  ([A-Za-z0-9_]+):\s*(.*)$/);
			if (m) state.facts.dependencies.push({ manifest: rel, name: m[1]!, version: cleanTag(m[2]!) || "*", scope, ecosystem: "dart" });
		}
	}
	return manifest;
}

function parsePom(rel: string, text: string, state: ParseState): ManifestFacts {
	const manifest: ManifestFacts = { path: rel, ecosystem: "maven" };
	const artifact = text.match(/<artifactId>([^<]+)<\/artifactId>/);
	if (artifact) manifest.name = artifact[1];
	const re = /<dependency>([\s\S]*?)<\/dependency>/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		const block = m[1]!;
		const group = block.match(/<groupId>([^<]+)<\/groupId>/)?.[1] || "";
		const aid = block.match(/<artifactId>([^<]+)<\/artifactId>/)?.[1] || "";
		const version = block.match(/<version>([^<]+)<\/version>/)?.[1] || "*";
		const scope = block.match(/<scope>([^<]+)<\/scope>/)?.[1] || "runtime";
		if (aid) state.facts.dependencies.push({ manifest: rel, name: `${group}:${aid}`.replace(/^:/, ""), version, scope, ecosystem: "maven" });
	}
	return manifest;
}

function parseGradle(rel: string, text: string, state: ParseState): ManifestFacts {
	const manifest: ManifestFacts = { path: rel, ecosystem: "gradle" };
	const re = /\b(?:implementation|api|compileOnly|runtimeOnly|testImplementation|classpath)\s*\(?\s*["']([^"']+)["']/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		const parts = m[1]!.split(":");
		if (parts.length >= 2) {
			state.facts.dependencies.push({
				manifest: rel,
				name: `${parts[0]}:${parts[1]}`,
				version: parts[2] || "*",
				scope: /test/i.test(m[0]) ? "dev" : "runtime",
				ecosystem: "gradle",
			});
		}
	}
	return manifest;
}

function parseCsproj(rel: string, text: string, state: ParseState): ManifestFacts {
	const manifest: ManifestFacts = { path: rel, ecosystem: "nuget" };
	const re = /<PackageReference\s+Include=["']([^"']+)["'](?:\s+Version=["']([^"']+)["'])?/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		state.facts.dependencies.push({ manifest: rel, name: m[1]!, version: m[2] || "*", scope: "runtime", ecosystem: "nuget" });
	}
	return manifest;
}

function parseMakefile(rel: string, text: string, commands: CommandFacts[]): ManifestFacts {
	const re = /^([A-Za-z0-9][A-Za-z0-9_.-]*)\s*:(?!=)/gm;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		const name = m[1]!;
		if (name === ".PHONY") continue;
		if (commands.some((c) => c.source === rel && c.name === name)) continue;
		commands.push({ name, command: `make ${name}`, detail: "Makefile target", source: rel });
	}
	return { path: rel, ecosystem: "make" };
}

function scanTextFile(state: ParseState, file: FileFacts, text: string): void {
	const lang = file.language;
	const base = path.basename(file.path).toLowerCase();
	const inSet = new Set<string>();
	extractEnvVars(text, inSet);
	for (const name of inSet) {
		if (!state.facts.envVars.includes(name)) state.facts.envVars.push(name);
	}
	extractIpc(text, file.path, state.facts.ipcChannels);
	if (["TypeScript", "JavaScript", "Python"].includes(lang)) extractEndpoints(text, file.path, state.facts.endpoints);

	if (["TypeScript", "JavaScript", "Vue", "Svelte", "Astro"].includes(lang)) scanJsLinks(text, state, file);
	if (lang === "Python") scanPythonLinks(text, state, file);
	if (lang === "Rust") scanRustLinks(text, state, file);
	if (lang === "Go") {
		const goMod = state.facts.manifests.find((m) => m.ecosystem === "go");
		scanGoLinks(text, state, file, goMod?.name);
	}
	if (["C", "C++"].includes(lang)) scanCLinks(text, state, file);
	if (["HTML", "Vue", "Svelte", "Astro"].includes(lang)) scanMarkupLinks(text, state, file);
	if (["CSS", "SCSS", "Sass", "Less"].includes(lang)) scanStyleLinks(text, state, file);
	if (["Markdown", "MDX"].includes(lang)) scanMarkdownLinks(text, state, file);
	if (["TypeScript", "JavaScript", "Vue", "Svelte", "Astro"].includes(lang)) {
		// Markup files may also contain inline JS imports.
		if (["Vue", "Svelte", "Astro"].includes(lang) && text.includes("<script")) scanJsLinks(text, state, file);
	}

	if (SOURCE_LANGUAGES.has(lang)) {
		file.elements = extractSymbols(lang, text, state.options.maxSymbolsPerFile);
	}

	// Manifest parsing.
	if (base === "package.json") {
		const manifest = parsePackageJson(file.path, text, state, state.facts.commands, state.facts.entryPoints);
		if (manifest) {
			state.facts.manifests.push(manifest);
			const data = readJsonLoose(text);
			if (data && typeof data === "object") {
				const entries: Array<[string, any]> = [
					["main", data.main],
					["module", data.module],
					["browser", data.browser],
				];
				for (const [kind, value] of entries) {
					if (typeof value === "string" && value) {
						const target = path.posix.normalize(path.posix.join(path.posix.dirname(file.path), value)).replace(/^\.\//, "");
						state.facts.entryPoints.push({ path: target, kind, detail: `package.json ${kind}` });
					}
				}
				if (typeof data.bin === "string") {
					state.facts.entryPoints.push({ path: data.bin.replace(/^\.\//, ""), kind: "bin", detail: "package.json bin" });
				} else if (data.bin && typeof data.bin === "object") {
					for (const [binName, binPath] of Object.entries(data.bin)) {
						if (typeof binPath === "string") {
							state.facts.entryPoints.push({ path: binPath.replace(/^\.\//, ""), kind: `bin:${binName}`, detail: "package.json bin" });
						}
					}
				}
				const walkExports = (value: any, depth: number) => {
					if (typeof value === "string" && /\.(?:[cm]?[jt]sx?|json)$/.test(value)) {
						state.facts.entryPoints.push({
							path: value.replace(/^\.\//, ""),
							kind: "exports",
							detail: "package.json exports",
						});
					} else if (value && typeof value === "object" && depth < 4) {
						for (const nested of Object.values(value)) walkExports(nested, depth + 1);
					}
				};
				if (data.exports) walkExports(data.exports, 0);
				const pkgManager = state.facts.packageManagers[0];
				if (pkgManager === "pnpm" || pkgManager === "yarn" || pkgManager === "bun") {
					for (const cmd of state.facts.commands.filter((c) => c.source === file.path)) {
						cmd.command = `${pkgManager} run ${cmd.name}`;
					}
				}
			}
		}
		return;
	}
	if (base === "tsconfig.json" || base === "jsconfig.json") {
		const data = readJsonLoose(text);
		const paths = data?.compilerOptions?.paths;
		if (paths && typeof paths === "object") {
			for (const [pattern, targets] of Object.entries(paths)) {
				if (!Array.isArray(targets)) continue;
				const targetList = targets.filter((t): t is string => typeof t === "string");
				if (targetList.length > 0) {
					const baseUrl = typeof data?.compilerOptions?.baseUrl === "string" ? data.compilerOptions.baseUrl : ".";
					state.facts.aliasMap.push({
						pattern,
						targets: targetList.map((t) => path.posix.normalize(path.posix.join(path.posix.dirname(file.path), baseUrl, t)).replace(/^\.\//, "")),
					});
				}
			}
		}
		return;
	}
	if (base === "pyproject.toml") {
		state.facts.manifests.push(parsePyproject(file.path, text, state, state.facts.commands));
		return;
	}
	if (/^requirements.*\.txt$/.test(base)) {
		state.facts.manifests.push(parseRequirements(file.path, text, state));
		return;
	}
	if (base === "cargo.toml") {
		state.facts.manifests.push(parseCargo(file.path, text, state));
		return;
	}
	if (base === "go.mod") {
		state.facts.manifests.push(parseGoMod(file.path, text, state));
		return;
	}
	if (base === "gemfile") {
		state.facts.manifests.push(parseGemfile(file.path, text, state));
		return;
	}
	if (base === "composer.json") {
		state.facts.manifests.push(parseComposer(file.path, text, state));
		return;
	}
	if (base === "pubspec.yaml") {
		state.facts.manifests.push(parsePubspec(file.path, text, state));
		return;
	}
	if (base === "pom.xml") {
		state.facts.manifests.push(parsePom(file.path, text, state));
		return;
	}
	if (base === "build.gradle" || base === "build.gradle.kts") {
		state.facts.manifests.push(parseGradle(file.path, text, state));
		return;
	}
	if (base.endsWith(".csproj")) {
		state.facts.manifests.push(parseCsproj(file.path, text, state));
		return;
	}
	if (base === "makefile" || base === "gnumakefile") {
		state.facts.manifests.push(parseMakefile(file.path, text, state.facts.commands));
	}
}

function detectFrameworksAndKinds(state: ParseState, files: FileFacts[]): void {
	const depNames = new Set(state.facts.dependencies.map((d) => d.name.toLowerCase()));
	const paths = files.map((f) => f.path);
	const frameworks: string[] = [];
	for (const rule of FRAMEWORK_RULES) {
		const byDep = rule.deps?.some((dep) => depNames.has(dep.toLowerCase()));
		const byFile = rule.files?.some((re) => paths.some((p) => re.test(p)));
		if (byDep || byFile) frameworks.push(rule.name);
		// Nested dep names with group prefixes.
		if (!byDep && rule.deps) {
			const nested = rule.deps.some((dep) => state.facts.dependencies.some((d) => d.name.toLowerCase().includes(dep.toLowerCase())));
			if (nested && !frameworks.includes(rule.name)) frameworks.push(rule.name);
		}
	}
	state.facts.frameworks = Array.from(new Set(frameworks));

	const kinds: string[] = [];
	if (state.facts.frameworks.includes("Electron") || paths.some((p) => /(^|\/)electron\/(main|preload)\.(ts|js|mjs|cjs)$/.test(p))) kinds.push("electron-desktop");
	if (
		["React", "Next.js", "Nuxt", "Vue", "Svelte", "SvelteKit", "Angular", "Astro", "Vite", "Remix", "SvelteKit"].some((f) =>
			state.facts.frameworks.includes(f),
		) ||
		paths.includes("index.html") ||
		paths.some((p) => /\.(vue|svelte|astro)$/.test(p))
	) {
		kinds.push("web-frontend");
	}
	if (
		["Express", "Fastify", "Koa", "NestJS", "Django", "Flask", "FastAPI", "Rails", "Laravel", "Spring", "Axum", "Actix Web", "Gin", "Echo"].some(
			(f) => state.facts.frameworks.includes(f),
		)
	) {
		kinds.push("backend-api");
	}
	if (state.facts.entryPoints.some((e) => e.kind.startsWith("bin")) || state.facts.dependencies.some((d) => d.name.toLowerCase() === "commander" || d.name.toLowerCase() === "yargs")) {
		kinds.push("cli");
	}
	if (state.facts.manifests.some((m) => (m.workspaces && m.workspaces.length > 0) || m.path.includes("/"))) {
		if (state.facts.manifests.filter((m) => m.ecosystem === "npm" || m.ecosystem === "cargo" || m.ecosystem === "python").length > 1) {
			kinds.push("monorepo");
		}
	}
	if (!kinds.includes("electron-desktop") && !kinds.includes("web-frontend") && !kinds.includes("backend-api") && state.facts.manifests.some((m) => m.ecosystem === "npm" || m.ecosystem === "python" || m.ecosystem === "cargo" || m.ecosystem === "go")) {
		kinds.push("library-or-tool");
	}
	state.facts.kinds = Array.from(new Set(kinds));
}

function addCommonEntryPoints(state: ParseState, files: FileFacts[], textByPath: Map<string, string>): void {
	const existing = new Set(state.facts.entryPoints.map((e) => e.path));
	const add = (rel: string, kind: string, detail: string) => {
		if (existing.has(rel) || !state.fileSet.has(rel)) return;
		existing.add(rel);
		state.facts.entryPoints.push({ path: rel, kind, detail });
	};
	const candidates: Array<[string, string, string]> = [
		["index.html", "web entry", "HTML entry point"],
		["src/main.tsx", "frontend entry", "React/Vite renderer entry"],
		["src/main.ts", "frontend entry", "application entry"],
		["src/main.jsx", "frontend entry", "React entry"],
		["src/main.js", "frontend entry", "application entry"],
		["src/index.ts", "library/entry", "module entry"],
		["src/index.tsx", "library/entry", "React entry"],
		["src/App.tsx", "app root", "React root component"],
		["src/App.ts", "app root", "application root"],
		["electron/main.ts", "electron main", "Electron main process"],
		["electron/preload.ts", "electron preload", "Electron preload bridge"],
		["src-tauri/src/main.rs", "tauri entry", "Rust backend entry"],
		["src/main.rs", "rust binary entry", "Rust main"],
		["main.go", "go entry", "Go main package"],
		["manage.py", "django entry", "Django management script"],
		["app.py", "python entry", "Python application entry"],
		["main.py", "python entry", "Python entry"],
		["server.js", "server entry", "Node server"],
		["server.ts", "server entry", "Node server"],
		["cli.js", "cli entry", "CLI script"],
	];
	for (const [rel, kind, detail] of candidates) add(rel, kind, detail);
	for (const file of files) {
		const text = textByPath.get(file.path) || "";
		if (file.language === "Go" && /^\s*package\s+main\b/m.test(text)) add(file.path, "go entry", "package main");
		if (text.startsWith("#!") && SOURCE_LANGUAGES.has(file.language) && !existing.has(file.path)) {
			const first = text.split(/\r?\n/)[0] || "";
			if (/(env\s+)?(node|python|bash|sh|ruby|php)/.test(first)) {
				existing.add(file.path);
				state.facts.entryPoints.push({ path: file.path, kind: "script", detail: first.slice(2).trim().slice(0, 80) });
			}
		}
	}
	// Filter entry points that clearly point to non-existent paths (except package metadata for libs).
	state.facts.entryPoints = state.facts.entryPoints.filter((e) => state.fileSet.has(e.path) || e.kind === "bin" || e.kind.startsWith("bin:"));
}

export function scanRepository(root: string, options: ScanOptions = {}): RepoFacts {
	const opts: Required<ScanOptions> = { ...DEFAULT_OPTIONS, ...options };
	const resolvedRoot = path.resolve(root);
	const facts: RepoFacts = {
		schemaVersion: 2,
		root: resolvedRoot,
		name: path.basename(resolvedRoot),
		generatedAt: new Date().toISOString(),
		languages: [],
		frameworks: [],
		kinds: [],
		packageManagers: [],
		manifests: [],
		dependencies: [],
		commands: [],
		entryPoints: [],
		files: [],
		ignored: [],
		envVars: [],
		configFiles: [],
		testFiles: [],
		ipcChannels: [],
		endpoints: [],
		fileRoutes: [],
		aliasMap: [],
		warnings: [],
		stats: { totalFiles: 0, scannedFiles: 0, sourceFiles: 0, lines: 0, links: 0, elements: 0, dependencies: 0 },
	};
	const ignoreRules = loadGitignore(resolvedRoot);
	const visited: VisitedFile[] = [];
	const ignoredSeen = new Set<string>();
	const skipRootEntries = new Set<string>();

	const recordIgnored = (rel: string, reason: string) => {
		const key = `${rel}|${reason}`;
		if (ignoredSeen.has(key)) return;
		ignoredSeen.add(key);
		if (facts.ignored.length < 80) facts.ignored.push({ path: rel, reason });
	};

	let hitLimit = false;
	const walk = (relDir: string) => {
		if (hitLimit) return;
		const absDir = relDir ? path.join(resolvedRoot, relDir) : resolvedRoot;
		let entries: ReturnType<typeof readdirSync>;
		try {
			entries = readdirSync(absDir, { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			if (hitLimit) break;
			const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
			if (entry.isSymbolicLink()) {
				if (!relDir) recordIgnored(rel, "symlink skipped");
				continue;
			}
			if (entry.isDirectory()) {
				if (HARD_IGNORE_DIRS.has(entry.name) || IGNORE_DIR_DEFAULTS.has(entry.name)) {
					recordIgnored(`${rel}/`, entry.name === "node_modules" ? "dependencies directory" : "hard-ignored directory");
					if (!relDir) skipRootEntries.add(rel);
					continue;
				}
				if (matchIgnore(rel, true, ignoreRules)) {
					recordIgnored(`${rel}/`, "ignored by .gitignore");
					if (!relDir) skipRootEntries.add(rel);
					continue;
				}
				walk(rel);
				continue;
			}
			if (!entry.isFile()) continue;
			if (rel === "PROJECT-MAP.md") continue;
			if (SENSITIVE_FILE_RE.test(rel)) {
				if (!relDir) recordIgnored(rel, "sensitive file skipped");
				continue;
			}
			if (matchIgnore(rel, false, ignoreRules)) {
				if (!relDir) recordIgnored(rel, "ignored by .gitignore");
				continue;
			}
			let size = 0;
			try {
				size = statSync(path.join(resolvedRoot, rel)).size;
			} catch {
				continue;
			}
			if (visited.length >= opts.maxFiles) {
				hitLimit = true;
				addFactWarning(facts, `File limit (${opts.maxFiles}) reached: part of the repository was not scanned.`);
				break;
			}
			visited.push({ rel, abs: path.join(resolvedRoot, rel), size });
		}
	};
	walk("");
	if (hitLimit) {
		addFactWarning(facts, `File limit (${opts.maxFiles}) reached: part of the repository was not scanned.`);
	}

	// Package managers from lockfiles.
	for (const file of visited) {
		const base = path.basename(file.rel);
		if (LOCKFILES[base] && !facts.packageManagers.includes(LOCKFILES[base]!)) {
			facts.packageManagers.push(LOCKFILES[base]!);
		}
	}
	if (existsSync(path.join(resolvedRoot, "gradlew"))) facts.packageManagers.push("gradle");
	if (facts.packageManagers.length === 0 && visited.some((f) => f.rel === "package.json")) facts.packageManagers.push("npm");

	const fileFactsByPath = new Map<string, FileFacts>();
	const textByPath = new Map<string, string>();
	const state: ParseState = {
		facts,
		options: opts,
		fileSet: new Set(visited.map((f) => f.rel)),
		textCache: textByPath,
		warnings: new Set(),
	};

	// First build basic file facts and parse manifests/links/symbols.
	for (const item of visited) {
		const language = detectLanguage(item.rel);
		const role = detectRole(item.rel);
		const ext = path.extname(item.rel).toLowerCase();
		const base = path.basename(item.rel).toLowerCase();
		const isTextCandidate =
			TEXT_EXTS.has(ext) ||
			!ext ||
			["dockerfile", "makefile", "gemfile", "rakefile", "dockerfile", "cmakelists.txt", "justfile", "justfile"].includes(base) ||
			base.startsWith("dockerfile") ||
			base === "package.json" ||
			base === "tsconfig.json";
		const file: FileFacts = {
			path: item.rel,
			language,
			role,
			bytes: item.size,
			lines: null,
			elements: [],
			outgoing: [],
			incoming: [],
		};
		if (isConfigFile(item.rel)) facts.configFiles.push(item.rel);
		if (isTestFile(item.rel)) facts.testFiles.push(item.rel);
		const route = fileRouteFromPath(item.rel);
		if (route) facts.fileRoutes.push({ route, file: item.rel });

		if (isTextCandidate && !BINARY_EXTS.has(ext)) {
			const isLockfile = Boolean(LOCKFILES[base]);
			if (item.size <= opts.maxFileBytes || isLockfile) {
				try {
					if (isLockfile && item.size > opts.maxFileBytes) {
						file.lines = null;
					} else {
						const text = readFileSync(item.abs, "utf8");
						textByPath.set(item.rel, text);
						file.lines = text.length === 0 ? 0 : text.split(/\r?\n/).length - (text.endsWith("\n") ? 1 : 0);
						scanTextFile(state, file, text);
					}
				} catch {
					warn(state, `Could not read ${item.rel}`);
				}
			} else {
				warn(state, `${item.rel} is larger than ${Math.round(opts.maxFileBytes / 1024)} KB — content skipped (metadata only).`);
			}
		}
		facts.files.push(file);
		fileFactsByPath.set(item.rel, file);
	}

	// Resolve reverse links and clean unresolved internal links.
	for (const file of facts.files) {
		for (const link of file.outgoing) {
			if (link.external) continue;
			const target = fileFactsByPath.get(link.to);
			if (!target) {
				link.resolved = false;
				continue;
			}
			link.resolved = true;
			if (!target.incoming.some((inc) => inc.from === file.path && inc.kind === link.kind)) {
				target.incoming.push({ from: file.path, kind: link.kind });
			}
		}
	}

	addCommonEntryPoints(state, facts.files, textByPath);
	detectFrameworksAndKinds(state, facts.files);

	// Aggregate language statistics.
	const langMap = new Map<string, { files: number; lines: number }>();
	for (const file of facts.files) {
		const stat = langMap.get(file.language) || { files: 0, lines: 0 };
		stat.files++;
		stat.lines += file.lines || 0;
		langMap.set(file.language, stat);
	}
	facts.languages = Array.from(langMap.entries())
		.map(([name, stat]) => ({ name, ...stat }))
		.sort((a, b) => b.lines - a.lines || b.files - a.files || a.name.localeCompare(b.name));
	facts.envVars.sort();
	facts.testFiles.sort();
	facts.configFiles.sort();
	facts.commands.sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
	facts.entryPoints.sort((a, b) => a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind));
	facts.ipcChannels.sort((a, b) => a.channel.localeCompare(b.channel) || a.file.localeCompare(b.file));
	facts.endpoints.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
	facts.fileRoutes.sort((a, b) => a.route.localeCompare(b.route));
	facts.dependencies.sort((a, b) => a.manifest.localeCompare(b.manifest) || a.scope.localeCompare(b.scope) || a.name.localeCompare(b.name));
	facts.manifests.sort((a, b) => a.path.localeCompare(b.path));
	facts.files.sort((a, b) => a.path.localeCompare(b.path));
	facts.warnings = Array.from(state.warnings);

	let totalLinks = 0;
	let totalElements = 0;
	let sourceFiles = 0;
	let totalLines = 0;
	for (const file of facts.files) {
		totalLinks += file.outgoing.length;
		const realElements = file.elements.filter((e) => !e.startsWith("…")).length;
		totalElements += realElements;
		totalLines += file.lines || 0;
		if (SOURCE_LANGUAGES.has(file.language)) sourceFiles++;
	}
	facts.stats = {
		totalFiles: facts.files.length,
		scannedFiles: textByPath.size,
		sourceFiles,
		lines: totalLines,
		links: totalLinks,
		elements: totalElements,
		dependencies: facts.dependencies.length,
	};
	return facts;
}

function addFactWarning(facts: RepoFacts, message: string): void {
	if (facts.warnings.length >= 60 || facts.warnings.includes(message)) return;
	facts.warnings.push(message);
}

import path from "node:path";
import type { FileFacts, RepoFacts } from "./scan.ts";

const SOURCE_LANGUAGES = new Set([
	"TypeScript",
	"JavaScript",
	"Python",
	"C",
	"C++",
	"Rust",
	"Go",
	"Java",
	"Kotlin",
	"C#",
	"Ruby",
	"PHP",
	"Swift",
	"Dart",
]);

export interface CompactModule {
	path: string;
	language: string;
	role: string;
	lines: number | null;
	symbols: string[];
	incoming: number;
	outgoing: number;
	external: number;
	score: number;
}

export interface CompactCommand {
	command: string;
	detail: string;
	source: string;
}

export interface CompactIntegrationGroup {
	namespace: string;
	count: number;
	files: number;
	examples: string[];
}

export interface CompactProjectMap {
	generatedAt: string;
	schemaVersion: number;
	name: string;
	stack: {
		languages: Array<{ name: string; files: number; lines: number }>;
		frameworks: string[];
		kinds: string[];
		packageManagers: string[];
		stats: RepoFacts["stats"];
	};
	manifests: Array<{
		path: string;
		ecosystem: string;
		name?: string;
		version?: string;
		workspaces: string[];
		dependencyCount: number;
	}>;
	commands: CompactCommand[];
	entryPoints: RepoFacts["entryPoints"];
	layout: {
		dirs: Array<{ path: string; depth: number; files: number; lines: number; sourceFiles: number }>;
		rootFiles: string[];
	};
	keyModules: CompactModule[];
	integrations: {
		ipcTotal: number;
		ipcGroups: CompactIntegrationGroup[];
		endpoints: RepoFacts["endpoints"];
		fileRoutes: RepoFacts["fileRoutes"];
		aliases: RepoFacts["aliasMap"];
	};
	environment: {
		envVars: string[];
		configFiles: string[];
		infraFiles: string[];
	};
	tests: {
		frameworks: string[];
		count: number;
		files: string[];
	};
	ignoredCount: number;
	ignoredDirs: string[];
	warnings: string[];
	omitted: {
		keyModules: number;
		commands: number;
		entryPoints: number;
		manifests: number;
		ipcGroups: number;
		endpoints: number;
		fileRoutes: number;
		aliases: number;
		envVars: number;
		configFiles: number;
		tests: number;
		infraFiles: number;
		dependencies: number;
	};
	caps: {
		keyModules: number;
		commands: number;
		entryPoints: number;
		manifests: number;
		ipcGroups: number;
		endpoints: number;
		fileRoutes: number;
		aliases: number;
		envVars: number;
		configFiles: number;
		tests: number;
		infraFiles: number;
	};
}

const CAPS = {
	keyModules: 25,
	commands: 50,
	entryPoints: 20,
	manifests: 15,
	ipcGroups: 20,
	endpoints: 30,
	fileRoutes: 20,
	aliases: 15,
	envVars: 80,
	configFiles: 40,
	tests: 12,
	infraFiles: 15,
};

function uniqueSorted(values: string[]): string[] {
	return Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b));
}

function isSource(file: FileFacts): boolean {
	return SOURCE_LANGUAGES.has(file.language);
}

function normalizeSymbol(symbol: string): string {
	return symbol.replace(/^…\s*/, "").trim();
}

function scoreFile(file: FileFacts, entryPaths: Set<string>, wiringPaths: Set<string>): number {
	const internal = file.outgoing.filter((link) => !link.external).length;
	const external = file.outgoing.filter((link) => link.external).length;
	const elements = file.elements.filter((e) => !e.startsWith("…")).length;
	const lines = Math.min(file.lines || 0, 4000);
	let score = file.incoming.length * 4 + internal * 1.5 + external * 0.25 + elements * 0.15 + (lines / 4000) * 3;
	if (entryPaths.has(file.path)) score += 25;
	if (wiringPaths.has(file.path)) score += 15;
	if (isSource(file)) score += 4;
	if (file.role === "test") score -= 6;
	return score;
}

function buildLayout(files: FileFacts[], entryPoints: RepoFacts["entryPoints"]): CompactProjectMap["layout"] {
	const dirs = new Map<string, { files: number; lines: number; sourceFiles: number; depth: number }>();
	for (const file of files) {
		const dir = path.posix.dirname(file.path);
		const parts = dir === "." ? [] : dir.split("/");
		const depths = new Set<number>();
		if (parts.length === 0) depths.add(0);
		else {
			depths.add(1);
			if (parts.length >= 2) depths.add(2);
		}
		for (const depth of depths) {
			const key = parts.slice(0, depth).join("/") || ".";
			const stat = dirs.get(key) || { files: 0, lines: 0, sourceFiles: 0, depth };
			stat.files += 1;
			stat.lines += file.lines || 0;
			if (isSource(file)) stat.sourceFiles += 1;
			dirs.set(key, stat);
		}
	}
	const dirList = Array.from(dirs.entries())
		.filter(([key]) => key !== ".")
		.map(([key, stat]) => ({ path: key, ...stat }))
		.sort((a, b) => a.depth - b.depth || a.path.localeCompare(b.path));
	const rootFiles = uniqueSorted([
		...files.filter((file) => !file.path.includes("/")).map((file) => file.path),
		...entryPoints.map((entry) => entry.path).filter((file) => !file.includes("/")),
	]).slice(0, 14);
	return { dirs: dirList, rootFiles };
}

function groupIpc(ipc: RepoFacts["ipcChannels"]): CompactIntegrationGroup[] {
	const groups = new Map<string, { count: number; files: Set<string>; examples: string[] }>();
	for (const item of ipc) {
		const namespace = item.channel.match(/^([a-zA-Z0-9_-]+?)[:-]/)?.[1] || item.channel;
		const group = groups.get(namespace) || { count: 0, files: new Set<string>(), examples: [] };
		group.count += 1;
		group.files.add(item.file);
		if (group.examples.length < 3) group.examples.push(item.channel);
		groups.set(namespace, group);
	}
	return Array.from(groups.entries())
		.map(([namespace, group]) => ({
			namespace,
			count: group.count,
			files: group.files.size,
			examples: group.examples.sort((a, b) => a.localeCompare(b)),
		}))
		.sort((a, b) => b.count - a.count || a.namespace.localeCompare(b.namespace));
}

export function analyzeProject(facts: RepoFacts): CompactProjectMap {
	const entryPaths = new Set(facts.entryPoints.map((entry) => entry.path));
	const wiringPaths = new Set<string>([
		...facts.ipcChannels.map((item) => item.file),
		...facts.endpoints.map((item) => item.file),
		...facts.fileRoutes.map((item) => item.file),
	]);
	const depCounts = new Map<string, number>();
	for (const dep of facts.dependencies) depCounts.set(dep.manifest, (depCounts.get(dep.manifest) || 0) + 1);

	const manifests = facts.manifests.slice(0, CAPS.manifests).map((manifest) => ({
		path: manifest.path,
		ecosystem: manifest.ecosystem,
		name: manifest.name,
		version: manifest.version,
		workspaces: manifest.workspaces || [],
		dependencyCount: depCounts.get(manifest.path) || 0,
	}));

	const commands = facts.commands.slice(0, CAPS.commands).map((cmd) => ({
		command: cmd.command || cmd.name,
		detail: cmd.detail || cmd.name,
		source: cmd.source,
	}));

	const modules = facts.files
		.filter((file) => isSource(file) || file.elements.length > 0 || file.outgoing.length > 0 || file.incoming.length > 0)
		.map((file) => {
			const internal = file.outgoing.filter((link) => !link.external).length;
			const external = file.outgoing.filter((link) => link.external).length;
			const symbols = file.elements
				.map(normalizeSymbol)
				.filter(Boolean)
				.slice(0, 5);
			return {
				path: file.path,
				language: file.language,
				role: file.role,
				lines: file.lines,
				symbols,
				incoming: file.incoming.length,
				outgoing: internal,
				external,
				score: scoreFile(file, entryPaths, wiringPaths),
			};
		})
		.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
	const keyModules = modules.slice(0, CAPS.keyModules);

	const ipcGroupsAll = groupIpc(facts.ipcChannels);
	const endpoints = [...facts.endpoints]
		.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
		.slice(0, CAPS.endpoints);
	const fileRoutes = facts.fileRoutes.slice(0, CAPS.fileRoutes);
	const aliases = facts.aliasMap
		.slice()
		.sort((a, b) => a.pattern.localeCompare(b.pattern))
		.slice(0, CAPS.aliases);
	const envVars = facts.envVars.slice(0, CAPS.envVars);
	const configFiles = facts.configFiles.slice(0, CAPS.configFiles);
	const testFiles = facts.testFiles.slice(0, CAPS.tests);
	const allInfraFiles = facts.files
		.map((file) => file.path)
		.filter((file) => /(^|\/)(\.github\/workflows|dockerfile|docker-compose|compose\.|ci\.ya?ml|\.gitlab-ci|jenkinsfile|terraform|k8s|helm|deploy)/i.test(file));
	const infraFiles = allInfraFiles.slice(0, CAPS.infraFiles);
	const testFrameworks = facts.frameworks.filter((framework) => ["Vitest", "Jest", "Playwright", "Cypress", "Pytest"].includes(framework));

	return {
		generatedAt: facts.generatedAt,
		schemaVersion: facts.schemaVersion || 2,
		name: facts.name,
		stack: {
			languages: facts.languages.filter((language) => language.files > 0).slice(0, 10),
			frameworks: facts.frameworks.slice(0, 20),
			kinds: facts.kinds.slice(0, 10),
			packageManagers: facts.packageManagers.slice(0, 8),
			stats: facts.stats,
		},
		manifests,
		commands,
		entryPoints: facts.entryPoints.slice(0, CAPS.entryPoints),
		layout: buildLayout(facts.files, facts.entryPoints),
		keyModules,
		integrations: {
			ipcTotal: facts.ipcChannels.length,
			ipcGroups: ipcGroupsAll.slice(0, CAPS.ipcGroups),
			endpoints,
			fileRoutes,
			aliases,
		},
		environment: {
			envVars,
			configFiles,
			infraFiles,
		},
		tests: {
			frameworks: testFrameworks,
			count: facts.testFiles.length,
			files: testFiles,
		},
		ignoredCount: facts.ignored.length,
		ignoredDirs: facts.ignored
			.filter((item) => item.path.endsWith("/"))
			.map((item) => item.path)
			.slice(0, 12),
		warnings: facts.warnings.slice(0, 15),
		omitted: {
			keyModules: Math.max(0, modules.length - keyModules.length),
			commands: Math.max(0, facts.commands.length - commands.length),
			entryPoints: Math.max(0, facts.entryPoints.length - CAPS.entryPoints),
			manifests: Math.max(0, facts.manifests.length - CAPS.manifests),
			ipcGroups: Math.max(0, ipcGroupsAll.length - CAPS.ipcGroups),
			endpoints: Math.max(0, facts.endpoints.length - CAPS.endpoints),
			fileRoutes: Math.max(0, facts.fileRoutes.length - CAPS.fileRoutes),
			aliases: Math.max(0, facts.aliasMap.length - CAPS.aliases),
			envVars: Math.max(0, facts.envVars.length - CAPS.envVars),
			configFiles: Math.max(0, facts.configFiles.length - CAPS.configFiles),
			tests: Math.max(0, facts.testFiles.length - CAPS.tests),
			infraFiles: Math.max(0, allInfraFiles.length - infraFiles.length),
			dependencies: facts.dependencies.length,
		},
		caps: { ...CAPS },
	};
}

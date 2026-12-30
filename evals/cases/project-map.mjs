/**
 * project-map — deterministic compact PROJECT-MAP v2 generator.
 *
 * Verifies facts extraction, compact English rendering, budget, secret/path
 * hygiene, byte-identical determinism, JSON sidecar caching and /init behavior.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const assert = (cond, message) => {
	if (!cond) throw new Error("ASSERT: " + message);
};
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const scanMod = await jiti.import(new URL("../../agent/extensions/init/scan.ts", import.meta.url).pathname);
const analyzeMod = await jiti.import(new URL("../../agent/extensions/init/analyze.ts", import.meta.url).pathname);
const renderMod = await jiti.import(new URL("../../agent/extensions/init/render.ts", import.meta.url).pathname);
const initMod = await jiti.import(new URL("../../agent/extensions/init.ts", import.meta.url).pathname, { default: true });
const { scanRepository } = scanMod;
const { analyzeProject } = analyzeMod;
const { renderProjectMap, PROJECT_MAP_MAX_CHARS } = renderMod;
const initExtension = initMod.default ?? initMod;

const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-project-map-"));
const repo = path.join(tmp, "repo");
mkdirSync(path.join(repo, "src", "components"), { recursive: true });
mkdirSync(path.join(repo, "electron"), { recursive: true });
mkdirSync(path.join(repo, ".github", "workflows"), { recursive: true });
const SECRET_VALUE = "sk-live-SECRET-VALUE-123456";
writeFileSync(path.join(repo, ".env"), `OPENAI_API_KEY=${SECRET_VALUE}\nANOTHER_SECRET=${SECRET_VALUE}\n`);
writeFileSync(path.join(repo, ".env.local"), `TOKEN=${SECRET_VALUE}\n`);
writeFileSync(
	path.join(repo, "package.json"),
	JSON.stringify(
		{
			name: "fixture-app",
			version: "1.2.3",
			scripts: { build: "vite build", test: "vitest run", typecheck: "tsc --noEmit" },
			dependencies: { react: "^19.0.0" },
			devDependencies: { vite: "^8.0.0" },
		},
		null,
		2,
	),
);
writeFileSync(path.join(repo, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }));
writeFileSync(path.join(repo, "vite.config.ts"), `export default {};\n`);
writeFileSync(path.join(repo, "index.html"), `<html><body><div id="root"></div></body></html>\n`);
writeFileSync(path.join(repo, "src", "main.ts"), `import { App } from "./App";\nexport function boot() { return App(); }\n`);
writeFileSync(
	path.join(repo, "src", "App.tsx"),
	`import { Button } from "./components/Button";\nexport function App() { return Button(); }\n`,
);
writeFileSync(path.join(repo, "src", "components", "Button.tsx"), `export function Button() { return null; }\n`);
writeFileSync(path.join(repo, "electron", "main.ts"), `import { ipcMain } from "electron";\nipcMain.handle("app:info", () => process.env.MY_APP_ENV);\nexport function main() { return null; }\n`);
writeFileSync(path.join(repo, ".github", "workflows", "ci.yml"), "name: ci\n");

const facts = scanRepository(repo);
assert(facts.schemaVersion === 2, "facts schema version 2");
assert(!facts.files.some((file) => file.path.includes(".env")), ".env files are never scanned");
assert(!JSON.stringify(facts).includes(SECRET_VALUE), "secret values never appear in facts");
assert(facts.dependencies.length === 2, "dependencies extracted");
assert(facts.commands.some((cmd) => cmd.command === "npm run build"), "commands extracted");
assert(facts.ipcChannels.some((ipc) => ipc.channel === "app:info"), "IPC channels extracted");
assert(facts.envVars.includes("MY_APP_ENV"), "env var names extracted");
assert(!JSON.stringify(facts).includes(SECRET_VALUE), "secret value omitted from env extraction");

const map1 = renderProjectMap(facts);
const map2 = renderProjectMap(scanRepository(repo));
assert(map1 === map2, "project map is byte-identical across runs");
assert(map1.length <= PROJECT_MAP_MAX_CHARS, `map fits budget (${map1.length})`);
assert(/^# Project Map\n/.test(map1), "English map title");
assert(!/[А-Яа-яЁё]/.test(map1), "project map is English-only");
assert(!map1.includes(SECRET_VALUE), "secret values never appear in map");
assert(!map1.includes(repo), "absolute repo path is not embedded in map");
assert(!map1.includes("Generated") || !/\d{4}-\d\d-\d\dT/.test(map1), "no ISO timestamp in generated map");
assert(map1.includes("## Stack") && map1.includes("## Commands") && map1.includes("## Layout"), "compact sections present");
assert(map1.includes("## Key Modules") && map1.includes("## Integrations") && map1.includes("## Limits & Omitted"), "compact sections present (2)");
assert(!map1.includes("OPENAI_API_KEY"), "sensitive env names are not leaked from skipped files");

const analyzed = analyzeProject(facts);
assert(analyzed.keyModules.length > 0 && analyzed.keyModules.length <= analyzed.caps.keyModules, "key modules are capped");
assert(analyzed.omitted.dependencies === facts.dependencies.length, "omitted dependencies counted");

// /init writes compact map + cached full facts, leaves AGENTS untouched and does not rewrite unchanged map.
const agentDir = path.join(tmp, "agent");
process.env.PI_CODING_AGENT_DIR = agentDir;
mkdirSync(agentDir, { recursive: true });
writeFileSync(path.join(repo, "AGENTS.md"), "# Fixture — Agent Instructions\n\nKeep this file.\n");
const hooks = {};
const commands = {};
const sent = [];
const notices = [];
const pi = {
	on(event, handler) {
		(hooks[event] ||= []).push(handler);
	},
	registerCommand(name, def) {
		commands[name] = def;
	},
	sendMessage(message) {
		sent.push(message);
	},
};
initExtension(pi);
assert(typeof commands.init?.handler === "function", "registers /init command");
const ctx = { cwd: repo, isIdle: () => true, ui: { notify(text, kind) { notices.push({ text, kind }); } } };
await commands.init.handler("", ctx);
const mapPath = path.join(repo, "PROJECT-MAP.md");
assert(existsSync(mapPath), "/init writes PROJECT-MAP.md");
const first = readFileSync(mapPath, "utf8");
assert(first.length <= PROJECT_MAP_MAX_CHARS, "/init output fits budget");
assert(first === renderProjectMap(scanRepository(repo)), "/init uses compact renderer");
assert(sent.length === 0, "/init keeps existing AGENTS.md and does not ask the agent");
const mtime1 = statSync(mapPath).mtimeMs;
await commands.init.handler("", ctx);
assert(readFileSync(mapPath, "utf8") === first && statSync(mapPath).mtimeMs === mtime1, "/init does not rewrite an unchanged map");
const sidecarDir = path.join(agentDir, "project-maps");
assert(existsSync(sidecarDir), "full facts sidecar dir created");
const sidecarFiles = (await import("node:fs")).readdirSync(sidecarDir);
assert(sidecarFiles.length === 1 && sidecarFiles[0].endsWith(".json"), "one full facts sidecar written");
const sidecar = JSON.parse(readFileSync(path.join(sidecarDir, sidecarFiles[0]), "utf8"));
assert(sidecar.schemaVersion === 2 && sidecar.files.some((file) => file.path === "src/App.tsx") && sidecar.stats.totalFiles === sidecar.files.length, "sidecar carries full facts");

// /init force asks the agent in English to rewrite AGENTS within budget.
await commands.init.handler("force", ctx);
assert(sent.length === 1, "/init force sends agent prompt");
const prompt = sent[0].content || "";
assert(/English only/i.test(prompt) && /16 KB/i.test(prompt) && /PROJECT-MAP\.md/.test(prompt), "/init force prompt is English and budgeted");
assert(!/[А-Яа-яЁё]/.test(prompt), "/init force prompt is English-only");

// Empty / non-code repo still renders cleanly within budget.
const emptyRepo = path.join(tmp, "empty");
mkdirSync(emptyRepo, { recursive: true });
const emptyMap = renderProjectMap(scanRepository(emptyRepo));
assert(emptyMap.length <= PROJECT_MAP_MAX_CHARS && /^# Project Map\n/.test(emptyMap), "empty repo renders compact map");
assert(!/[А-Яа-яЁё]/.test(emptyMap), "empty repo map is English-only");

console.log("PROJECT_MAP_OK", JSON.stringify({ mapChars: map1.length, keyModules: analyzed.keyModules.length, sidecar: sidecarFiles[0] }));

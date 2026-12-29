import path from "node:path";
import type { FileFacts, RepoFacts } from "./scan.ts";

const CODE_LANGUAGES = new Set([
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

const AUTO_NOTE =
	"Этот файл автоматически читается и инжектится в системный промпт Pi Nook (расширение project-context) на каждом запуске агента — вручную подключать его не нужно.";

function cell(value: string): string {
	return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function bullets(items: string[], emptyText: string): string {
	if (items.length === 0) return `- ${emptyText}`;
	return items.map((item) => `- ${item}`).join("\n");
}

function renderTree(facts: RepoFacts): string {
	interface Node {
		name: string;
		children: Map<string, Node>;
		file?: FileFacts;
		dir?: boolean;
	}
	const root: Node = { name: facts.name, children: new Map(), dir: true };
	for (const file of facts.files) {
		const parts = file.path.split("/");
		let node = root;
		parts.forEach((part, index) => {
			const isFile = index === parts.length - 1;
			let child = node.children.get(part);
			if (!child) {
				child = { name: part, children: new Map(), dir: !isFile, ...(isFile ? { file } : {}) };
				node.children.set(part, child);
			}
			node = child;
		});
	}
	const lines: string[] = [];
	const walk = (node: Node, prefix: string) => {
		const entries = Array.from(node.children.values()).sort((a, b) => {
			if (a.dir !== b.dir) return a.dir ? -1 : 1;
			return a.name.localeCompare(b.name);
		});
		entries.forEach((entry, index) => {
			const last = index === entries.length - 1;
			const branch = `${prefix}${last ? "└── " : "├── "}`;
			if (entry.dir) {
				lines.push(`${branch}${entry.name}/`);
				walk(entry, `${prefix}${last ? "    " : "│   "}`);
			} else {
				const file = entry.file!;
				const meta: string[] = [file.language];
				if (file.lines !== null) meta.push(`${file.lines} LOC`);
				if (file.role && file.role !== "source") meta.push(file.role);
				lines.push(`${branch}${entry.name} — ${meta.join(" · ")}`);
			}
		});
	};
	lines.push(`${facts.name}/`);
	walk(root, "");
	return lines.join("\n");
}

function renderManifests(facts: RepoFacts): string {
	if (facts.manifests.length === 0) {
		const configs = facts.configFiles.filter((c) => /package\.json|pyproject|requirements|cargo\.toml|go\.mod|gemfile|composer|pubspec|pom\.xml|build\.gradle|\.csproj|makefile/i.test(c));
		return configs.length
			? `Манифесты не распознаны. Кандидаты: ${configs.map((c) => `\`${c}\``).join(", ")}.`
			: "Манифесты зависимостей не найдены.";
	}
	const rows: string[] = [];
	for (const manifest of facts.manifests) {
		const name = manifest.name ? ` · ${manifest.name}${manifest.version ? `@${manifest.version}` : ""}` : "";
		rows.push(`- **\`${manifest.path}\`** — ${manifest.ecosystem}${name}`);
		if (manifest.workspaces && manifest.workspaces.length) rows.push(`  - workspaces: ${manifest.workspaces.map((w) => `\`${w}\``).join(", ")}`);
	}
	return rows.join("\n");
}

function renderDependencies(facts: RepoFacts): string {
	if (facts.dependencies.length === 0) return "Внешние зависимости не обнаружены (или манифесты не содержат разобранных секций).";
	const byManifest = new Map<string, typeof facts.dependencies>();
	for (const dep of facts.dependencies) {
		const list = byManifest.get(dep.manifest) || [];
		list.push(dep);
		byManifest.set(dep.manifest, list);
	}
	const out: string[] = [];
	for (const [manifest, deps] of byManifest) {
		out.push(`### \`${manifest}\``);
		out.push("");
		out.push("| Scope | Пакет | Версия | Экосистема |");
		out.push("| --- | --- | --- | --- |");
		for (const dep of deps) {
			out.push(`| ${cell(dep.scope)} | \`${cell(dep.name)}\` | \`${cell(dep.version)}\` | ${cell(dep.ecosystem)} |`);
		}
		out.push("");
	}
	return out.join("\n").trimEnd();
}

function renderCommands(facts: RepoFacts): string {
	if (facts.commands.length === 0) return "Готовые команды не обнаружены — см. манифесты и конфиги выше.";
	const lines = ["| Команда | Скрипт / цель | Источник |", "| --- | --- | --- |"];
	for (const cmd of facts.commands) {
		lines.push(`| \`${cell(cmd.command || cmd.name)}\` | ${cell(cmd.detail || cmd.name)} | \`${cell(cmd.source)}\` |`);
	}
	return lines.join("\n");
}

function renderEntryPoints(facts: RepoFacts): string {
	if (facts.entryPoints.length === 0) return "Явные точки входа не обнаружены.";
	return facts.entryPoints
		.map((entry) => `- \`${entry.path}\` — ${entry.kind}${entry.detail ? ` (${entry.detail})` : ""}`)
		.join("\n");
}

function renderModules(facts: RepoFacts): string {
	const files = facts.files.filter(
		(file) =>
			CODE_LANGUAGES.has(file.language) ||
			file.elements.length > 0 ||
			file.outgoing.length > 0 ||
			file.incoming.length > 0,
	);
	if (files.length === 0) return "Исходные файлы не обнаружены.";
	const byDir = new Map<string, FileFacts[]>();
	for (const file of files) {
		const dir = path.posix.dirname(file.path) || ".";
		const list = byDir.get(dir) || [];
		list.push(file);
		byDir.set(dir, list);
	}
	const out: string[] = [];
	for (const [dir, list] of Array.from(byDir.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
		out.push(`### \`${dir}/\``);
		out.push("");
		for (const file of list.sort((a, b) => a.path.localeCompare(b.path))) {
			out.push(`#### \`${file.path}\``);
			const meta = [file.language];
			if (file.lines !== null) meta.push(`${file.lines} LOC`);
			if (file.role) meta.push(file.role);
			if (file.elements.length) meta.push(`${file.elements.filter((e) => !e.startsWith("…")).length} элементов`);
			out.push(`_${meta.join(" · ")}_`);
			out.push("");
			if (file.elements.length) {
				out.push(`- **Элементы:** ${file.elements.map((e) => `\`${e}\``).join(", ")}`);
			}
			if (file.outgoing.length) {
				const internal = file.outgoing.filter((l) => !l.external);
				const external = file.outgoing.filter((l) => l.external);
				if (internal.length) {
					out.push(
						`- **Исходящие связи:** ${internal
							.map((l) => `→ \`${l.to}\` (${l.kind}${l.resolved ? "" : ", не найден"})`)
							.join(", ")}`,
					);
				}
				if (external.length) {
					const seen = new Set<string>();
					const names: string[] = [];
					for (const l of external) {
						if (seen.has(l.to)) continue;
						seen.add(l.to);
						names.push(`\`${l.to}\``);
					}
					out.push(`- **Внешние импорты:** ${names.join(", ")}`);
				}
			}
			if (file.incoming.length) {
				out.push(`- **Входящие ссылки:** ${file.incoming.map((inc) => `← \`${inc.from}\` (${inc.kind})`).join(", ")}`);
			}
			if (!file.elements.length && !file.outgoing.length && !file.incoming.length) {
				out.push("- Элементы/связи не обнаружены автоматически.");
			}
			out.push("");
		}
	}
	return out.join("\n").trimEnd();
}

function renderLinks(facts: RepoFacts): string {
	const allLinks = facts.files.flatMap((file) => file.outgoing.map((link) => ({ file: file.path, link })));
	const internal = allLinks.filter((x) => !x.link.external && x.link.resolved);
	const unresolved = allLinks.filter((x) => !x.link.external && !x.link.resolved);
	const externalPackages = new Set(allLinks.filter((x) => x.link.external).map((x) => x.link.to));
	const out: string[] = [];
	out.push(
		`Всего связей: **${allLinks.length}** · внутренних разрешённых: **${internal.length}** · внешних пакетов: **${externalPackages.size}** · неразрешённых: **${unresolved.length}**.`,
	);
	out.push("");
	if (facts.aliasMap.length) {
		out.push("### Алиасы путей");
		out.push("");
		for (const alias of facts.aliasMap) {
			out.push(`- \`${alias.pattern}\` → ${alias.targets.map((t) => `\`${t}\``).join(", ")}`);
		}
		out.push("");
	}
	if (unresolved.length) {
		out.push("### Неразрешённые внутренние ссылки");
		out.push("");
		for (const item of unresolved.slice(0, 80)) {
			out.push(`- \`${item.file}\` → \`${item.link.to}\` (${item.link.kind})`);
		}
		if (unresolved.length > 80) out.push(`- … ещё ${unresolved.length - 80}`);
		out.push("");
	}
	if (facts.ipcChannels.length) {
		out.push("### IPC-каналы Electron");
		out.push("");
		out.push("| Канал | Сторона | Файл |");
		out.push("| --- | --- | --- |");
		for (const ipc of facts.ipcChannels) {
			out.push(`| \`${cell(ipc.channel)}\` | ${cell(ipc.direction)} | \`${cell(ipc.file)}\` |`);
		}
		out.push("");
	}
	if (facts.endpoints.length) {
		out.push("### HTTP / API endpoints");
		out.push("");
		out.push("| Метод | Путь | Файл |");
		out.push("| --- | --- | --- |");
		for (const endpoint of facts.endpoints) {
			out.push(`| ${endpoint.method} | \`${cell(endpoint.path)}\` | \`${cell(endpoint.file)}\` |`);
		}
		out.push("");
	}
	if (facts.fileRoutes.length) {
		out.push("### Файловые маршруты");
		out.push("");
		out.push("| Маршрут | Файл |");
		out.push("| --- | --- |");
		for (const route of facts.fileRoutes) {
			out.push(`| \`${cell(route.route)}\` | \`${cell(route.file)}\` |`);
		}
		out.push("");
	}
	if (!facts.aliasMap.length && !unresolved.length && !facts.ipcChannels.length && !facts.endpoints.length && !facts.fileRoutes.length) {
		out.push("Явные IPC-каналы, endpoints, файловые маршруты и алиасы не обнаружены.");
	}
	return out.join("\n").trimEnd();
}

function renderStackSpecific(facts: RepoFacts): string {
	const sections: string[] = [];
	const files = facts.files.map((f) => f.path);
	if (facts.kinds.includes("electron-desktop") || facts.frameworks.includes("Electron")) {
		const main = files.filter((p) => /electron\/(main|index)\.(ts|js|mjs|cjs)$/.test(p) || /main\.(ts|js|mjs|cjs)$/.test(p) && p.startsWith("electron/"));
		const preload = files.filter((p) => /preload\.(ts|js|mjs|cjs)$/.test(p));
		const renderer = files.filter((p) => /^src\/(main|App)\.(tsx?|jsx?)$/.test(p) || p === "index.html");
		const lines = [
			"### Electron / desktop",
			"",
			`- Main process: ${main.length ? main.map((p) => `\`${p}\``).join(", ") : "не найден"}`,
			`- Preload: ${preload.length ? preload.map((p) => `\`${p}\``).join(", ") : "не найден"}`,
			`- Renderer entry: ${renderer.length ? renderer.map((p) => `\`${p}\``).join(", ") : "не найден"}`,
			`- IPC-каналов: ${facts.ipcChannels.length}`,
			facts.packageManagers.some((pm) => pm === "npm") && files.includes("electron-builder.yml")
				? "- Упаковка: `electron-builder.yml`"
				: "",
		].filter(Boolean);
		sections.push(lines.join("\n"));
	}
	if (facts.kinds.includes("web-frontend") || facts.frameworks.some((f) => ["React", "Next.js", "Nuxt", "Vue", "Svelte", "SvelteKit", "Angular", "Astro", "Vite"].includes(f))) {
		const components = files.filter((p) => /\.(tsx|jsx|vue|svelte|astro)$/.test(p));
		const styles = files.filter((p) => /\.(css|scss|sass|less)$/.test(p));
		const stores = files.filter((p) => /(^|\/)(store|stores|state|redux|zustand)(\/|\.)/i.test(p) || /store\.(ts|tsx|js)$/.test(p));
		sections.push(
			[
				"### Web frontend",
				"",
				`- Компонентных файлов: ${components.length}${components.length ? ` (${components.slice(0, 20).map((p) => `\`${p}\``).join(", ")}${components.length > 20 ? ", …" : ""})` : ""}`,
				`- Стили: ${styles.length ? styles.slice(0, 20).map((p) => `\`${p}\``).join(", ") : "не найдены"}`,
				`- State/store: ${stores.length ? stores.slice(0, 20).map((p) => `\`${p}\``).join(", ") : "не найдены"}`,
				`- Файловые маршруты: ${facts.fileRoutes.length}`,
			].join("\n"),
		);
	}
	if (facts.kinds.includes("backend-api")) {
		const handlers = files.filter((p) => /(^|\/)(routes?|controllers?|handlers?|api|views)(\/|\.)/i.test(p));
		const schemas = files.filter((p) => /(^|\/)(schema|schemas|migrations?|models?)(\/|\.)/i.test(p) || /\.sql$/.test(p));
		sections.push(
			[
				"### Backend / API",
				"",
				`- Endpoints: ${facts.endpoints.length}`,
				`- Обработчики/роуты: ${handlers.length ? handlers.slice(0, 20).map((p) => `\`${p}\``).join(", ") : "не выделены"}`,
				`- Модели/схемы/миграции: ${schemas.length ? schemas.slice(0, 20).map((p) => `\`${p}\``).join(", ") : "не выделены"}`,
			].join("\n"),
		);
	}
	if (facts.kinds.includes("cli")) {
		const bins = facts.entryPoints.filter((e) => e.kind.startsWith("bin"));
		sections.push(
			[
				"### CLI",
				"",
				`- Bin-точки входа: ${bins.length ? bins.map((b) => `\`${b.path}\``).join(", ") : "не найдены"}`,
			].join("\n"),
		);
	}
	if (facts.kinds.includes("monorepo")) {
		const workspaceManifests = facts.manifests.filter((m) => m.path.includes("/") || m.workspaces?.length);
		sections.push(
			[
				"### Monorepo / workspaces",
				"",
				workspaceManifests.length
					? workspaceManifests.map((m) => `- \`${m.path}\` — ${m.ecosystem}${m.name ? ` · ${m.name}` : ""}${m.workspaces?.length ? ` · workspaces: ${m.workspaces.join(", ")}` : ""}`).join("\n")
					: "- Вложенные манифесты не обнаружены.",
			].join("\n"),
		);
	}
	const testFrameworks = facts.frameworks.filter((f) => ["Vitest", "Jest", "Playwright", "Cypress", "Pytest"].includes(f));
	sections.push(
		[
			"### Тесты",
			"",
			`- Фреймворки: ${testFrameworks.length ? testFrameworks.join(", ") : "не обнаружены явно"}`,
			`- Тестовых файлов: ${facts.testFiles.length}`,
			facts.testFiles.length
				? `- Файлы: ${facts.testFiles.slice(0, 30).map((p) => `\`${p}\``).join(", ")}${facts.testFiles.length > 30 ? `, … ещё ${facts.testFiles.length - 30}` : ""}`
				: "",
		]
			.filter(Boolean)
			.join("\n"),
	);
	return sections.join("\n\n");
}

function renderInfra(facts: RepoFacts): string {
	const infra = facts.files
		.map((f) => f.path)
		.filter((p) => /(^|\/)(\.github\/workflows|dockerfile|docker-compose|compose\.|ci\.ya?ml|\.gitlab-ci|jenkinsfile|terraform|k8s|helm|deploy)/i.test(p));
	if (infra.length === 0) return "CI/инфраструктурные файлы не обнаружены.";
	return bullets(infra.map((p) => `\`${p}\``), "CI/инфраструктурные файлы не обнаружены.");
}

export function renderProjectMap(facts: RepoFacts): string {
	const langs = facts.languages.filter((l) => l.files > 0).slice(0, 20);
	const stackLines = [
		`- Языки: ${langs.length ? langs.slice(0, 8).map((l) => `${l.name} (${l.files} файлов, ${l.lines} строк)`).join(", ") : "не определены"}`,
		`- Фреймворки/инструменты: ${facts.frameworks.length ? facts.frameworks.join(", ") : "явно не обнаружены"}`,
		`- Тип проекта: ${facts.kinds.length ? facts.kinds.join(", ") : "универсальный"}`,
		`- Пакетные менеджеры/тулчейн: ${facts.packageManagers.length ? facts.packageManagers.join(", ") : "не обнаружены"}`,
	];
	const out: string[] = [];
	out.push(`# PROJECT-MAP.md — ${facts.name}`);
	out.push("");
	out.push(`> Сгенерировано командой \`/init\` в ${facts.generatedAt}.`);
	out.push(">");
	out.push(`> ${AUTO_NOTE}`);
	out.push(`> Карта описывает репозиторий \`${facts.root}\`: стек, зависимости, раскладку, модули, элементы и перелинковки.`);
	out.push(`> Для обновления выполните \`/init\` (перегенерирует карту; если \`AGENTS.md\` отсутствует, агент создаст его) или \`/init force\` (перегенерирует карту и попросит агента переписать \`AGENTS.md\`).`);
	out.push("");
	out.push("## 1. Обзор");
	out.push("");
	out.push(stackLines.join("\n"));
	out.push("");
	out.push("## 2. Стек и инструменты");
	out.push("");
	out.push("### Языки");
	out.push("");
	if (facts.languages.length) {
		out.push("| Язык | Файлов | Строк |");
		out.push("| --- | --- | --- |");
		for (const lang of facts.languages) out.push(`| ${cell(lang.name)} | ${lang.files} | ${lang.lines} |`);
	} else {
		out.push("Файлы не просканированы.");
	}
	out.push("");
	out.push("### Манифесты");
	out.push("");
	out.push(renderManifests(facts));
	out.push("");
	out.push("## 3. Команды и точки входа");
	out.push("");
	out.push("### Команды");
	out.push("");
	out.push(renderCommands(facts));
	out.push("");
	out.push("### Точки входа");
	out.push("");
	out.push(renderEntryPoints(facts));
	out.push("");
	out.push("## 4. Внешние зависимости");
	out.push("");
	out.push(renderDependencies(facts));
	out.push("");
	out.push("## 5. Раскладка репозитория");
	out.push("");
	out.push(`Файлов: **${facts.stats.totalFiles}** · прочитано текстовых: **${facts.stats.scannedFiles}** · исходных: **${facts.stats.sourceFiles}** · строк: **${facts.stats.lines}** · элементов: **${facts.stats.elements}**.`);
	out.push("");
	out.push("```text");
	out.push(renderTree(facts));
	out.push("```");
	if (facts.ignored.length) {
		out.push("");
		out.push("Игнорируемые/пропущенные пути:");
		out.push("");
		out.push(bullets(facts.ignored.map((item) => `\`${item.path}\` — ${item.reason}`), "нет"));
	}
	out.push("");
	out.push("## 6. Модули и элементы");
	out.push("");
	out.push(renderModules(facts));
	out.push("");
	out.push("## 7. Внутренние связи, IPC и маршруты");
	out.push("");
	out.push(renderLinks(facts));
	out.push("");
	out.push("## 8. Платформа, фреймворки и окружение");
	out.push("");
	out.push(renderStackSpecific(facts));
	out.push("");
	out.push("## 9. Конфиги, env-переменные и инфраструктура");
	out.push("");
	out.push("### Конфиги");
	out.push("");
	out.push(bullets(facts.configFiles.slice(0, 150).map((p) => `\`${p}\``), "конфиги не обнаружены"));
	out.push("");
	out.push("### Env-переменные (только имена)");
	out.push("");
	out.push(facts.envVars.length ? facts.envVars.map((name) => `\`${name}\``).join(", ") : "не обнаружены");
	out.push("");
	out.push("### CI / инфраструктура");
	out.push("");
	out.push(renderInfra(facts));
	out.push("");
	out.push("## 10. Инварианты и подводные камни");
	out.push("");
	out.push("- При изменении архитектуры, зависимостей или публичных связей обновляйте эту карту (`/init`) и `AGENTS.md`.");
	out.push("- Данные карты получены автоматическим сканированием; неразрешённые ссылки и динамические импорты проверяйте по исходникам.");
	if (facts.warnings.length) {
		out.push("");
		out.push("Предупреждения сканера:");
		out.push("");
		out.push(bullets(facts.warnings, "нет"));
	}
	out.push("");
	out.push("## 11. Обслуживание карты");
	out.push("");
	out.push(`- Команда: \`/init\` пересканирует репозиторий и перезапишет \`PROJECT-MAP.md\`; если \`AGENTS.md\` отсутствует, агент сгенерирует его по карте и исходникам. \`/init force\` просит агента перегенерировать \`AGENTS.md\`.`);
	out.push(`- Сканер и шаблон карты: \`agent/extensions/init/scan.ts\`, \`agent/extensions/init/template.ts\`; \`AGENTS.md\` генерирует агент (не фиксированный шаблон).`);
	out.push(`- Лимиты сканирования: до 4000 файлов, текстовые файлы до 256 KB, до 120 элементов на файл. Усечения перечислены в предупреждениях выше.`);
	out.push("- В карту не попадают значения секретов: только имена env-переменных и версии зависимостей.");
	out.push("");
	return `${out.join("\n")}`;
}


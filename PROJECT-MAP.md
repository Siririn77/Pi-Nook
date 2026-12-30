# PROJECT-MAP.md — pi-nook

> Сгенерировано командой `/init` в 2026-12-30T19:53:58.344Z.
>
> Этот файл автоматически читается и инжектится в системный промпт Pi Nook (расширение project-context) на каждом запуске агента — вручную подключать его не нужно.
> Карта описывает репозиторий `/home/siririn/projects/pi-nook`: стек, зависимости, раскладку, модули, элементы и перелинковки.
> Для обновления выполните `/init` (перегенерирует карту; если `AGENTS.md` отсутствует, агент создаст его) или `/init force` (перегенерирует карту и попросит агента переписать `AGENTS.md`).

## 1. Обзор

- Языки: TypeScript (123 файлов, 53824 строк), CSS (4 файлов, 18393 строк), JavaScript (71 файлов, 16900 строк), Markdown (7 файлов, 3340 строк), HTML (1 файлов, 329 строк), JSON (3 файлов, 84 строк), YAML (2 файлов, 73 строк), Shell (1 файлов, 43 строк)
- Фреймворки/инструменты: Electron, React, Vite, Zustand
- Тип проекта: electron-desktop, web-frontend
- Пакетные менеджеры/тулчейн: npm

## 2. Стек и инструменты

### Языки

| Язык | Файлов | Строк |
| --- | --- | --- |
| TypeScript | 123 | 53824 |
| CSS | 4 | 18393 |
| JavaScript | 71 | 16900 |
| Markdown | 7 | 3340 |
| HTML | 1 | 329 |
| JSON | 3 | 84 |
| YAML | 2 | 73 |
| Shell | 1 | 43 |
| Other | 2 | 38 |
| Binary | 4 | 0 |
| SVG | 2 | 0 |

### Манифесты

- **`package.json`** — npm · pi-nook@0.2.20

## 3. Команды и точки входа

### Команды

| Команда | Скрипт / цель | Источник |
| --- | --- | --- |
| `npm run build` | npm run build:renderer && npm run build:electron | `package.json` |
| `npm run build:electron` | node scripts/build-electron.mjs | `package.json` |
| `npm run build:renderer` | vite build | `package.json` |
| `npm run dev` | node scripts/dev.mjs | `package.json` |
| `npm run dist` | npm run build && electron-builder --linux AppImage | `package.json` |
| `npm run eval` | node evals/run.mjs | `package.json` |
| `npm run eval:delegation` | node scripts/delegation-eval.mjs | `package.json` |
| `npm run eval:report` | node evals/run.mjs --report | `package.json` |
| `npm run eval:runtime` | node evals/run.mjs --suite runtime | `package.json` |
| `npm run eval:ui` | node evals/run.mjs --suite ui | `package.json` |
| `npm run eval:unit` | node evals/run.mjs --suite unit | `package.json` |
| `npm run perf:smoke` | node scripts/perf-smoke.mjs | `package.json` |
| `npm run prebuild` | npm run vendor:pi | `package.json` |
| `npm run predev` | npm run vendor:pi | `package.json` |
| `npm run presmoke:rpc` | npm run vendor:pi | `package.json` |
| `npm run smoke:rpc` | node scripts/rpc-smoke.mjs | `package.json` |
| `npm run smoke:terminal` | node scripts/terminal-smoke.mjs | `package.json` |
| `npm run start` | electron . --no-sandbox | `package.json` |
| `npm run typecheck` | tsc --noEmit | `package.json` |
| `npm run vendor:pi` | node scripts/vendor-pi.mjs | `package.json` |

### Точки входа

- `electron/main.ts` — electron main (Electron main process)
- `electron/preload.ts` — electron preload (Electron preload bridge)
- `evals/run.mjs` — script (/usr/bin/env node)
- `index.html` — web entry (HTML entry point)
- `scripts/delegation-eval.mjs` — script (/usr/bin/env node)
- `scripts/install-linux.sh` — script (/bin/sh)
- `scripts/perf-smoke.mjs` — script (/usr/bin/env node)
- `scripts/terminal-smoke.mjs` — script (/usr/bin/env node)
- `src/App.tsx` — app root (React root component)
- `src/main.tsx` — frontend entry (React/Vite renderer entry)

## 4. Внешние зависимости

### `package.json`

| Scope | Пакет | Версия | Экосистема |
| --- | --- | --- | --- |
| dev | `@earendil-works/pi-coding-agent` | `1.12.0` | npm |
| dev | `@types/node` | `^26.6.12` | npm |
| dev | `@types/react` | `^19.3.4` | npm |
| dev | `@types/react-dom` | `^19.3.0` | npm |
| dev | `@vitejs/plugin-react` | `^6.4.0` | npm |
| dev | `electron` | `^45.8.2` | npm |
| dev | `electron-builder` | `^26.18.0` | npm |
| dev | `esbuild` | `^0.28.2` | npm |
| dev | `pi-ollama-cloud` | `0.13.1` | npm |
| dev | `typescript` | `^7.1.2` | npm |
| dev | `vite` | `^8.4.6` | npm |
| runtime | `@lydell/node-pty` | `^1.2.0-beta.19` | npm |
| runtime | `@mozilla/readability` | `^0.6.0` | npm |
| runtime | `@tabler/icons-react` | `^3.64.0` | npm |
| runtime | `@xterm/addon-fit` | `^0.11.0` | npm |
| runtime | `@xterm/addon-web-links` | `^0.12.0` | npm |
| runtime | `@xterm/xterm` | `^6.0.0` | npm |
| runtime | `diff` | `^10.0.1` | npm |
| runtime | `highlight.js` | `^11.13.0` | npm |
| runtime | `linkedom` | `^0.18.15` | npm |
| runtime | `mermaid` | `^13.0.0` | npm |
| runtime | `react` | `^19.3.1` | npm |
| runtime | `react-dom` | `^19.3.1` | npm |
| runtime | `react-markdown` | `^10.1.0` | npm |
| runtime | `remark-gfm` | `^4.0.1` | npm |
| runtime | `turndown` | `^7.2.5` | npm |
| runtime | `zustand` | `^5.1.1` | npm |

## 5. Раскладка репозитория

Файлов: **220** · прочитано текстовых: **213** · исходных: **195** · строк: **93024** · элементов: **2802**.

```text
pi-nook/
├── .github/
│   └── workflows/
│       └── evals.yml — YAML · 36 LOC · ci
├── agent/
│   └── extensions/
│       ├── init/
│       │   ├── scan.ts — TypeScript · 1622 LOC
│       │   └── template.ts — TypeScript · 471 LOC
│       ├── ui/
│       │   ├── activity.ts — TypeScript · 313 LOC
│       │   ├── bridge.ts — TypeScript · 133 LOC
│       │   ├── kit.ts — TypeScript · 452 LOC
│       │   ├── memory-menu.ts — TypeScript · 439 LOC
│       │   ├── overlays.ts — TypeScript · 1683 LOC
│       │   ├── plan-menu.ts — TypeScript · 314 LOC
│       │   ├── runtime-state.ts — TypeScript · 167 LOC
│       │   └── widgets.ts — TypeScript · 745 LOC
│       ├── browser.ts — TypeScript · 490 LOC
│       ├── chat-control.ts — TypeScript · 107 LOC
│       ├── checkpoints.ts — TypeScript · 95 LOC
│       ├── context.ts — TypeScript · 34 LOC
│       ├── init.ts — TypeScript · 132 LOC
│       ├── lsp.ts — TypeScript · 241 LOC
│       ├── mcp-control.ts — TypeScript · 111 LOC
│       ├── memory-db.ts — TypeScript · 823 LOC
│       ├── memory.ts — TypeScript · 742 LOC
│       ├── plan.ts — TypeScript · 775 LOC
│       ├── project-context.ts — TypeScript · 136 LOC
│       ├── rich-media.ts — TypeScript · 50 LOC
│       ├── swarm.ts — TypeScript · 1190 LOC
│       ├── todo.ts — TypeScript · 1110 LOC
│       └── tools-catalog.ts — TypeScript · 82 LOC
├── build/
│   ├── icon.png — Binary · asset
│   └── icon.svg — SVG · asset
├── docs/
│   ├── screenshots/
│   │   ├── chat.png — Binary · docs
│   │   ├── hero.png — Binary · docs
│   │   └── plan.png — Binary · docs
│   ├── logo.svg — SVG · docs
│   └── nook-constitution.md — Markdown · 127 LOC · docs
├── electron/
│   ├── browser-bridge.ts — TypeScript · 379 LOC
│   ├── browser.ts — TypeScript · 1613 LOC
│   ├── checkpoints.ts — TypeScript · 878 LOC
│   ├── compaction.ts — TypeScript · 263 LOC
│   ├── files.ts — TypeScript · 364 LOC
│   ├── flight-recorder.ts — TypeScript · 868 LOC
│   ├── git.ts — TypeScript · 591 LOC
│   ├── lsp.ts — TypeScript · 1403 LOC
│   ├── main.ts — TypeScript · 1133 LOC
│   ├── mcp.ts — TypeScript · 600 LOC
│   ├── media.ts — TypeScript · 188 LOC
│   ├── memory.ts — TypeScript · 99 LOC
│   ├── migration.ts — TypeScript · 264 LOC
│   ├── pi-binary.ts — TypeScript · 64 LOC
│   ├── pi-rpc.ts — TypeScript · 241 LOC
│   ├── pi-runtime.ts — TypeScript · 130 LOC
│   ├── prefs.ts — TypeScript · 79 LOC
│   ├── preload.ts — TypeScript · 264 LOC
│   ├── project-trust.ts — TypeScript · 78 LOC
│   ├── recall-indexer.ts — TypeScript · 1007 LOC
│   ├── recall-worker.ts — TypeScript · 81 LOC
│   ├── recall.ts — TypeScript · 312 LOC
│   ├── scrape.ts — TypeScript · 555 LOC
│   ├── search.ts — TypeScript · 703 LOC
│   ├── sessions.ts — TypeScript · 404 LOC
│   ├── skills.ts — TypeScript · 856 LOC
│   ├── swarm-apply.ts — TypeScript · 300 LOC
│   ├── swarm-names.ts — TypeScript · 332 LOC
│   ├── swarm-transcript.ts — TypeScript · 301 LOC
│   ├── swarm.ts — TypeScript · 2726 LOC
│   └── terminal.ts — TypeScript · 286 LOC
├── evals/
│   ├── cases/
│   │   ├── attachments-lib.mjs — JavaScript · 37 LOC
│   │   ├── attachments.mjs — JavaScript · 298 LOC
│   │   ├── browser-extension.mjs — JavaScript · 159 LOC
│   │   ├── browser.mjs — JavaScript · 350 LOC
│   │   ├── chat-control.mjs — JavaScript · 98 LOC
│   │   ├── checkpoints.mjs — JavaScript · 246 LOC
│   │   ├── command-deck-lib.mjs — JavaScript · 76 LOC
│   │   ├── command-deck.mjs — JavaScript · 217 LOC
│   │   ├── compaction-lib.mjs — JavaScript · 48 LOC
│   │   ├── compaction-settings.mjs — JavaScript · 378 LOC
│   │   ├── compaction.mjs — JavaScript · 320 LOC
│   │   ├── composer-ui.mjs — JavaScript · 305 LOC
│   │   ├── files.mjs — JavaScript · 43 LOC
│   │   ├── flight-recorder-ui.mjs — JavaScript · 251 LOC
│   │   ├── flight-recorder.mjs — JavaScript · 262 LOC
│   │   ├── frame-lib.mjs — JavaScript · 61 LOC
│   │   ├── frame-ui.mjs — JavaScript · 223 LOC
│   │   ├── integrations-ui.mjs — JavaScript · 435 LOC
│   │   ├── lsp.mjs — JavaScript · 377 LOC
│   │   ├── mcp.mjs — JavaScript · 279 LOC
│   │   ├── memory-db.mjs — JavaScript · 146 LOC
│   │   ├── memory-ui.mjs — JavaScript · 263 LOC
│   │   ├── message-edit.mjs — JavaScript · 276 LOC
│   │   ├── mission-control-ui.mjs — JavaScript · 323 LOC
│   │   ├── mode-dropdowns.mjs — JavaScript · 430 LOC
│   │   ├── modes-extension.mjs — JavaScript · 136 LOC
│   │   ├── nook-lib.mjs — JavaScript · 44 LOC
│   │   ├── nook-ui.mjs — JavaScript · 253 LOC
│   │   ├── plan-extension.mjs — JavaScript · 102 LOC
│   │   ├── recall-indexer.mjs — JavaScript · 220 LOC
│   │   ├── recall.mjs — JavaScript · 431 LOC
│   │   ├── rewind.mjs — JavaScript · 312 LOC
│   │   ├── rich-media-lib.mjs — JavaScript · 216 LOC
│   │   ├── rich-media.mjs — JavaScript · 380 LOC
│   │   ├── runtime-state.mjs — JavaScript · 132 LOC
│   │   ├── scrape.mjs — JavaScript · 73 LOC
│   │   ├── search.mjs — JavaScript · 91 LOC
│   │   ├── sidebar-working.mjs — JavaScript · 144 LOC
│   │   ├── skills.mjs — JavaScript · 229 LOC
│   │   ├── speed-context.mjs — JavaScript · 132 LOC
│   │   ├── stream-lib.mjs — JavaScript · 151 LOC
│   │   ├── streaming-ui.mjs — JavaScript · 517 LOC
│   │   ├── swarm-apply.mjs — JavaScript · 166 LOC
│   │   ├── swarm-contract.mjs — JavaScript · 283 LOC
│   │   ├── swarm-delegation.mjs — JavaScript · 590 LOC
│   │   ├── swarm-events.mjs — JavaScript · 239 LOC
│   │   ├── swarm-extension.mjs — JavaScript · 309 LOC
│   │   ├── swarm-names.mjs — JavaScript · 75 LOC
│   │   ├── swarm-runtime.mjs — JavaScript · 621 LOC
│   │   ├── swarm-ui.mjs — JavaScript · 574 LOC
│   │   ├── todo-strip.mjs — JavaScript · 338 LOC
│   │   ├── tools-catalog.mjs — JavaScript · 82 LOC
│   │   └── workbench-ui.mjs — JavaScript · 295 LOC
│   ├── lib/
│   │   ├── assert.mjs — JavaScript · 26 LOC
│   │   ├── electron.mjs — JavaScript · 179 LOC
│   │   ├── fixture-server.mjs — JavaScript · 176 LOC
│   │   ├── fixtures.mjs — JavaScript · 133 LOC
│   │   ├── index.mjs — JavaScript · 8 LOC
│   │   ├── jiti.mjs — JavaScript · 44 LOC
│   │   ├── mock-provider.mjs — JavaScript · 144 LOC
│   │   ├── paths.mjs — JavaScript · 7 LOC
│   │   └── temp.mjs — JavaScript · 57 LOC
│   ├── manifest.mjs — JavaScript · 62 LOC
│   ├── README.md — Markdown · 51 LOC · docs
│   └── run.mjs — JavaScript · 255 LOC
├── scripts/
│   ├── build-electron.mjs — JavaScript · 64 LOC
│   ├── delegation-eval.mjs — JavaScript · 527 LOC
│   ├── dev.mjs — JavaScript · 49 LOC
│   ├── install-linux.sh — Shell · 43 LOC
│   ├── perf-smoke.mjs — JavaScript · 1098 LOC
│   ├── rpc-smoke.mjs — JavaScript · 175 LOC
│   ├── terminal-smoke.mjs — JavaScript · 805 LOC
│   └── vendor-pi.mjs — JavaScript · 55 LOC
├── src/
│   ├── components/
│   │   ├── chat/
│   │   │   ├── chat-scroll-context.ts — TypeScript · 16 LOC
│   │   │   ├── EmptyState.tsx — TypeScript · 70 LOC
│   │   │   ├── Markdown.tsx — TypeScript · 220 LOC
│   │   │   ├── MessageItem.tsx — TypeScript · 462 LOC
│   │   │   ├── MessageList.tsx — TypeScript · 390 LOC
│   │   │   ├── PacedMarkdown.tsx — TypeScript · 23 LOC
│   │   │   ├── ThinkingBlock.tsx — TypeScript · 111 LOC
│   │   │   ├── ToolCard.tsx — TypeScript · 788 LOC
│   │   │   └── useBlockReveal.ts — TypeScript · 98 LOC
│   │   ├── BrowserPanel.tsx — TypeScript · 847 LOC
│   │   ├── BrowserSettingsSection.tsx — TypeScript · 376 LOC
│   │   ├── ChipSelect.tsx — TypeScript · 167 LOC
│   │   ├── CommandDeck.tsx — TypeScript · 504 LOC
│   │   ├── Composer.tsx — TypeScript · 1004 LOC
│   │   ├── ComposerContextMenu.tsx — TypeScript · 244 LOC
│   │   ├── ConfirmDialog.tsx — TypeScript · 38 LOC
│   │   ├── ContextRing.tsx — TypeScript · 70 LOC
│   │   ├── DiagnosticsPanel.tsx — TypeScript · 266 LOC
│   │   ├── ExtensionDialogHost.tsx — TypeScript · 150 LOC
│   │   ├── FlightRecorderModal.tsx — TypeScript · 588 LOC
│   │   ├── GitPanel.tsx — TypeScript · 849 LOC
│   │   ├── LogoMark.tsx — TypeScript · 185 LOC
│   │   ├── MarkdownImage.tsx — TypeScript · 216 LOC
│   │   ├── McpPanel.tsx — TypeScript · 287 LOC
│   │   ├── MediaLightbox.tsx — TypeScript · 54 LOC
│   │   ├── MermaidBlock.tsx — TypeScript · 286 LOC
│   │   ├── ModalHost.tsx — TypeScript · 710 LOC
│   │   ├── ModalShell.tsx — TypeScript · 100 LOC
│   │   ├── MoreMenu.tsx — TypeScript · 351 LOC
│   │   ├── NookCompanion.tsx — TypeScript · 141 LOC
│   │   ├── NookFigure.tsx — TypeScript · 466 LOC
│   │   ├── NookOffice.tsx — TypeScript · 697 LOC
│   │   ├── Panels.tsx — TypeScript · 1052 LOC
│   │   ├── RecallModal.tsx — TypeScript · 789 LOC
│   │   ├── RewindModal.tsx — TypeScript · 701 LOC
│   │   ├── Sidebar.tsx — TypeScript · 420 LOC
│   │   ├── SkillsPanel.tsx — TypeScript · 305 LOC
│   │   ├── Spinner.tsx — TypeScript · 28 LOC
│   │   ├── SwarmBoard.tsx — TypeScript · 148 LOC
│   │   ├── SwarmPanel.tsx — TypeScript · 1399 LOC
│   │   ├── TerminalPanel.tsx — TypeScript · 285 LOC
│   │   ├── TerminalSession.tsx — TypeScript · 372 LOC
│   │   ├── TitleBar.tsx — TypeScript · 106 LOC
│   │   ├── Toasts.tsx — TypeScript · 29 LOC
│   │   ├── TodoStrip.tsx — TypeScript · 184 LOC
│   │   ├── TopBar.tsx — TypeScript · 167 LOC
│   │   └── Workbench.tsx — TypeScript · 543 LOC
│   ├── lib/
│   │   ├── attachments.ts — TypeScript · 426 LOC
│   │   ├── commands.ts — TypeScript · 191 LOC
│   │   ├── context.ts — TypeScript · 113 LOC
│   │   ├── format.ts — TypeScript · 72 LOC
│   │   ├── keymap.ts — TypeScript · 104 LOC
│   │   ├── messages.ts — TypeScript · 134 LOC
│   │   ├── nook.ts — TypeScript · 131 LOC
│   │   ├── office.ts — TypeScript · 244 LOC
│   │   ├── rich-media.ts — TypeScript · 196 LOC
│   │   ├── stream-block.ts — TypeScript · 7 LOC
│   │   ├── stream-markdown.ts — TypeScript · 312 LOC
│   │   ├── swarm-events.ts — TypeScript · 124 LOC
│   │   ├── swarm-graph.ts — TypeScript · 155 LOC
│   │   └── swarm-review.ts — TypeScript · 116 LOC
│   ├── state/
│   │   └── store.ts — TypeScript · 2727 LOC
│   ├── styles/
│   │   ├── app.css — CSS · 5855 LOC · style
│   │   ├── base.css — CSS · 157 LOC · style
│   │   ├── signature.css — CSS · 12303 LOC · style
│   │   └── tokens.css — CSS · 78 LOC · style
│   ├── App.tsx — TypeScript · 210 LOC
│   ├── main.tsx — TypeScript · 46 LOC
│   ├── types.ts — TypeScript · 1377 LOC
│   └── vite-env.d.ts — TypeScript · 1 LOC
├── .gitignore — Other · 17 LOC · config
├── AGENTS.md — Markdown · 211 LOC · docs
├── electron-builder.yml — YAML · 37 LOC · config
├── index.html — HTML · 329 LOC · docs
├── LICENSE — Other · 21 LOC · docs
├── package-lock.json — JSON · config
├── package.json — JSON · 64 LOC · config
├── PROJECT-MAP.md — Markdown · 2120 LOC · docs
├── README.md — Markdown · 237 LOC · docs
├── ROADMAP.md — Markdown · 498 LOC · docs
├── THIRD_PARTY_NOTICES.md — Markdown · 96 LOC · docs
├── tsconfig.json — JSON · 20 LOC · config
└── vite.config.ts — TypeScript · 17 LOC · config
```

Игнорируемые/пропущенные пути:

- `.git/` — hard-ignored directory
- `dist/` — ignored by .gitignore
- `dist-electron/` — ignored by .gitignore
- `evals/reports/` — ignored by .gitignore
- `node_modules/` — dependencies directory
- `release/` — ignored by .gitignore
- `vendor/` — ignored by .gitignore

## 6. Модули и элементы

### `./`

#### `AGENTS.md`
_Markdown · 211 LOC · docs_

- **Исходящие связи:** → `relative/path.png` (markdown link, не найден), → `src` (markdown link, не найден)
- **Входящие ссылки:** ← `ROADMAP.md` (markdown link)

#### `index.html`
_HTML · 329 LOC · docs_

- **Исходящие связи:** → `src/main.tsx` (asset/ref)

#### `LICENSE`
_Other · 21 LOC · docs_

- **Входящие ссылки:** ← `README.md` (markdown link)

#### `PROJECT-MAP.md`
_Markdown · 2120 LOC · docs_

- **Входящие ссылки:** ← `ROADMAP.md` (markdown link)

#### `README.md`
_Markdown · 237 LOC · docs_

- **Исходящие связи:** → `src` (markdown link, не найден), → `THIRD_PARTY_NOTICES.md` (markdown link), → `docs/screenshots/chat.png` (markdown link), → `docs/screenshots/plan.png` (markdown link), → `evals/README.md` (markdown link), → `docs/nook-constitution.md` (markdown link), → `LICENSE` (markdown link)
- **Входящие ссылки:** ← `ROADMAP.md` (markdown link)

#### `ROADMAP.md`
_Markdown · 498 LOC · docs_

- **Исходящие связи:** → `AGENTS.md` (markdown link), → `PROJECT-MAP.md` (markdown link), → `README.md` (markdown link), → `THIRD_PARTY_NOTICES.md` (markdown link)

#### `THIRD_PARTY_NOTICES.md`
_Markdown · 96 LOC · docs_

- **Входящие ссылки:** ← `README.md` (markdown link), ← `ROADMAP.md` (markdown link)

#### `vite.config.ts`
_TypeScript · 17 LOC · config_

- **Внешние импорты:** `vite`, `@vitejs/plugin-react`

### `agent/extensions/`

#### `agent/extensions/browser.ts`
_TypeScript · 490 LOC · source · 10 элементов_

- **Элементы:** `function bridgeRequest`, `function compactText`, `function formatSnapshot`, `function formatTab`, `function textResult`, `function browserExtension`, `interface BridgeRequestOptions`, `const BRIDGE_URL`, `const BRIDGE_TOKEN`, `const BRIDGE_AVAILABLE`
- **Внешние импорты:** `@earendil-works/pi-coding-agent`, `typebox`

#### `agent/extensions/chat-control.ts`
_TypeScript · 107 LOC · source · 7 элементов_

- **Элементы:** `function messageRole`, `function parseArgs`, `function friendlyNavigateError`, `function chatControlExtension`, `type Action`, `const STATE_TYPE`, `const ACTIONS`
- **Внешние импорты:** `@earendil-works/pi-coding-agent`

#### `agent/extensions/checkpoints.ts`
_TypeScript · 95 LOC · source · 9 элементов_

- **Элементы:** `function compact`, `function labelForTool`, `function postCheckpoint`, `function checkpointsExtension`, `const BRIDGE_URL`, `const BRIDGE_TOKEN`, `const BRIDGE_AVAILABLE`, `const MUTATING_TOOLS`, `const DANGEROUS_BASH_RE`
- **Внешние импорты:** `@earendil-works/pi-coding-agent`

#### `agent/extensions/context.ts`
_TypeScript · 34 LOC · source · 2 элементов_

- **Элементы:** `function contextExtension`, `const RELOAD_COMMAND`
- **Внешние импорты:** `@earendil-works/pi-coding-agent`

#### `agent/extensions/init.ts`
_TypeScript · 132 LOC · source · 6 элементов_

- **Элементы:** `function writeAtomic`, `function readIfFile`, `function isPlanModeActive`, `function buildAgentsPrompt`, `function initExtension`, `const PLAN_FLAG`
- **Исходящие связи:** → `agent/extensions/init/scan.ts` (import), → `agent/extensions/init/template.ts` (import)
- **Внешние импорты:** `node:fs`, `node:path`, `@earendil-works/pi-coding-agent`

#### `agent/extensions/lsp.ts`
_TypeScript · 241 LOC · source · 16 элементов_

- **Элементы:** `function bridgeRequest`, `function textResult`, `function severityLabel`, `function formatDiagnostics`, `function formatLocation`, `function formatHover`, `function formatLocations`, `function formatSymbols`, `function lspExtension`, `interface BridgeResult`, `type LspAction`, `const BRIDGE_URL`, `const BRIDGE_TOKEN`, `const BRIDGE_AVAILABLE`, `const ACTIONS`, `const ROUTES`
- **Внешние импорты:** `@earendil-works/pi-coding-agent`, `typebox`

#### `agent/extensions/mcp-control.ts`
_TypeScript · 111 LOC · source · 7 элементов_

- **Элементы:** `function agentDir`, `function canonicalPath`, `function isProjectTrusted`, `function isRecord`, `function readGlobalServerNames`, `function readProjectServers`, `function mcpControlExtension`
- **Внешние импорты:** `node:fs`, `node:path`, `@earendil-works/pi-coding-agent`

#### `agent/extensions/memory-db.ts`
_TypeScript · 823 LOC · source · 68 элементов_

- **Элементы:** `function memoryDir`, `function memoryDbPath`, `function memoryArchiveRoot`, `function root`, `function ensureMemoryDir`, `function isProtectedDoc`, `function docTarget`, `function ensureSchema`, `function openMemoryDb`, `function closeMemoryDb`, `function getMeta`, `function setMeta`, `function slugTag`, `function normalizeTags`, `function tagsToStorage`, `function tagsFromStorage`, `function normalizeTitle`, `function normalizeBody`, `function rowToFact`, `function rowToSummary`, `function cleanInline`, `function makeLegacyTitle`, `function tagFromFileName`, `function tagFromHeading`, `function parseLegacyMemoryFile`, `function legacyMemoryFiles`, `function nextFactId`, `function insertFactRow`, `function migrateLegacyFiles`, `function initializeMemory`, `function withDb`, `function listFacts`, `function getFact`, `function ftsQuery`, `function searchFacts`, `function addFact`, `function updateFact`, `function deleteFact`, `function listDocs`, `function readDoc`, `function writeDoc`, `function groupFactsByTag`, `function buildFactIndexText`, `function getMemoryIndexInfo`, `function exportAllFacts`, `interface MemoryFact`, `interface MemoryFactSummary`, `interface MemorySearchResult`, `interface MemoryDocInfo`, `interface MemoryIndexInfo`, `interface AddFactInput`, `interface UpdateFactPatch`, `interface MigrationResult`, `interface LegacyEntry`, `type ProtectedDocName`, `type MemoryDocKind`, `const SCHEMA_VERSION`, `const PROTECTED_DOCS`, `const MAX_TITLE_CHARS`, `const MAX_BODY_BYTES`, `const MAX_DOC_BYTES`, `const MAX_TAGS`, `const MAX_TAG_CHARS`, `const MAX_INDEX_BYTES`, `const MAX_INDEX_FACTS`, `const LEGACY_EXT_RE`, `const dbCache`, `const initCache`
- **Внешние импорты:** `node:sqlite`, `node:path`

#### `agent/extensions/memory.ts`
_TypeScript · 742 LOC · source · 24 элементов_

- **Элементы:** `function ensureInit`, `function formatBytes`, `function formatTime`, `function formatDuration`, `function textStats`, `function docContent`, `function buildMemorySection`, `function memoryStats`, `function markMemoryChanged`, `function memoryLine`, `function textOfResult`, `function formatFactDetail`, `function formatFactList`, `function memoryExtension`, `class MemoryLine`, `interface MemoryToolDetails`, `const AGENT_DIR`, `const MEMORY_DIR`, `const AGENTS_PATH`, `const SOUL_FILE`, `const USER_FILE`, `const initError`, `const initialized`, `const statsCache`
- **Исходящие связи:** → `agent/extensions/ui/bridge.ts` (import), → `agent/extensions/ui/kit.ts` (import)
- **Внешние импорты:** `node:path`, `@earendil-works/pi-coding-agent`, `typebox`, `node:os`

#### `agent/extensions/plan.ts`
_TypeScript · 775 LOC · source · 31 элементов_

- **Элементы:** `function normalizeAgentMode`, `function setPlanFlag`, `function plural`, `function formatTime`, `function formatDuration`, `function plainTitle`, `function titleFromMarkdown`, `function stripTitleHeading`, `function countSteps`, `function checkPlanSafety`, `function planLine`, `function planExtension`, `class PlanLine`, `interface PlanStateEntry`, `interface PlanSnapshot`, `interface SafetyRule`, `type AgentMode`, `const STATE_TYPE`, `const PLAN_TOOL_NAME`, `const PLAN_BLOCKED_TOOLS`, `const PLAN_FLAG`, `const agentMode`, `const planActive`, `const plan`, `const title`, `const updatedAt`, `const toolsBefore`, `const DESTRUCTIVE_RULES`, `const BUILD_MODE_SECTION`, `const ASK_MODE_SECTION`, `const PLAN_MODE_SECTION`
- **Исходящие связи:** → `agent/extensions/ui/kit.ts` (import), → `agent/extensions/ui/bridge.ts` (import)
- **Внешние импорты:** `@earendil-works/pi-coding-agent`, `typebox`

#### `agent/extensions/project-context.ts`
_TypeScript · 136 LOC · source · 8 элементов_

- **Элементы:** `function isRegularFile`, `function canonical`, `function readDoc`, `function findLocalAgents`, `function buildProjectDocsSection`, `function projectContextExtension`, `interface LocalDoc`, `const MAX_INJECT_CHARS`
- **Внешние импорты:** `node:fs`, `node:path`, `@earendil-works/pi-coding-agent`

#### `agent/extensions/rich-media.ts`
_TypeScript · 50 LOC · source · 3 элементов_

- **Элементы:** `function buildRichMediaGuide`, `function richMediaExtension`, `const SECTION_NAME`
- **Внешние импорты:** `@earendil-works/pi-coding-agent`

#### `agent/extensions/swarm.ts`
_TypeScript · 1190 LOC · source · 41 элементов_

- **Элементы:** `function reconstructMode`, `function updateStatus`, `function swarmModeSection`, `function soleAgentSection`, `function syncRuntimeDelegation`, `function agentLabel`, `function groupProgressText`, `function compactAgents`, `function truncateText`, `function reportWarningLine`, `function summarizeGroupForModel`, `function bridgeJson`, `function streamSwarmRequest`, `function spawnSwarm`, `function formatGroupStatusText`, `function controlDetails`, `function controlToolResult`, `function spawnResultToControl`, `function awaitingDecisionDetails`, `function awaitingDecisionText`, `function commonRequestFields`, `function failedResult`, `function cancelledResult`, `function swarmExtension`, `interface SwarmUsage`, `interface SwarmFinalReport`, `interface SwarmAgentSnapshot`, `interface SwarmGroupSnapshot`, `interface SpawnResult`, `type ProgressCallback`, `const BRIDGE_URL`, `const BRIDGE_TOKEN`, `const BRIDGE_DEPTH`, `const BRIDGE_AVAILABLE`, `const STATE_TYPE`, `const DEFAULT_CONCURRENCY`, `const MAX_CONCURRENCY`, `const DEFAULT_MAX_DEPTH`, `const MAX_OUTPUT_CHARS`, `const ROLE_DESCRIPTIONS`, `const swarmModeActive`
- **Внешние импорты:** `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `typebox`

#### `agent/extensions/todo.ts`
_TypeScript · 1110 LOC · source · 20 элементов_

- **Элементы:** `function emptyState`, `function cloneItems`, `function cloneState`, `function reconstruct`, `function computeStats`, `function findItem`, `function requireText`, `function summarizeList`, `function snapshotDetails`, `function formatTime`, `function openTodoMenu`, `function todoExtension`, `class TodoMenu`, `interface TodoState`, `interface TodoMenuResult`, `type TodoStatus`, `type TodoFilter`, `const TODO_TOOL_NAME`, `const state`, `const TODO_PROMPT_SECTION`
- **Внешние импорты:** `@earendil-works/pi-coding-agent`, `typebox`

#### `agent/extensions/tools-catalog.ts`
_TypeScript · 82 LOC · source · 4 элементов_

- **Элементы:** `function safeSchema`, `function buildCatalog`, `function toolsCatalogExtension`, `const SECTION_NAME`
- **Внешние импорты:** `@earendil-works/pi-coding-agent`

### `agent/extensions/init/`

#### `agent/extensions/init/scan.ts`
_TypeScript · 1622 LOC · source · 67 элементов_

- **Элементы:** `function readJsonLoose`, `function escapeRegExp`, `function compileIgnorePattern`, `function loadGitignore`, `function matchIgnore`, `function detectLanguage`, `function detectRole`, `function isTestFile`, `function isConfigFile`, `function cleanTag`, `function packageName`, `function warn`, `function resolveCandidate`, `function resolveSpecifier`, `function pushLink`, `function scanJsLinks`, `function scanPythonLinks`, `function scanRustLinks`, `function scanGoLinks`, `function scanCLinks`, `function scanMarkupLinks`, `function scanStyleLinks`, `function scanMarkdownLinks`, `function extractSymbols`, `function extractEnvVars`, `function extractIpc`, `function extractEndpoints`, `function fileRouteFromPath`, `function parsePackageJson`, `function parsePyproject`, `function parseRequirements`, `function parseCargo`, `function parseGoMod`, `function parseGemfile`, `function parseComposer`, `function parsePubspec`, `function parsePom`, `function parseGradle`, `function parseCsproj`, `function parseMakefile`, `function scanTextFile`, `function detectFrameworksAndKinds`, `function addCommonEntryPoints`, `function scanRepository`, `function addFactWarning`, `interface ManifestFacts`, `interface DependencyFacts`, `interface CommandFacts`, `interface EntryPointFacts`, `interface LinkFacts`, `interface IncomingLinkFacts`, `interface FileFacts`, `interface RepoFacts`, `interface ScanOptions`, `interface IgnoreRule`, `interface GitignoreRuleSet`, `interface VisitedFile`, `interface ParseState`, `const DEFAULT_OPTIONS`, `const HARD_IGNORE_DIRS`, `const IGNORE_DIR_DEFAULTS`, `const LANGUAGE_BY_EXT`, `const TEXT_EXTS`, `const BINARY_EXTS`, `const SOURCE_LANGUAGES`, `const LOCKFILES`, `const FRAMEWORK_RULES`
- **Внешние импорты:** `node:fs`, `node:path`, `},
		{ re:`, `},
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
	}`, `, resolved.external, resolved.resolved);
		}
	}
}

function scanRustLinks(text: string, state: ParseState, file: FileFacts): void {
	const modRe =`, `, false, Boolean(found));
			} else {
				pushLink(state, file, clean, clean,`, `, true, false);
			}
		}
	}
}

function scanCLinks(text: string, state: ParseState, file: FileFacts): void {
	const re =`, `:`
- **Входящие ссылки:** ← `agent/extensions/init/template.ts` (import), ← `agent/extensions/init.ts` (import)

#### `agent/extensions/init/template.ts`
_TypeScript · 471 LOC · source · 14 элементов_

- **Элементы:** `function cell`, `function bullets`, `function renderTree`, `function renderManifests`, `function renderDependencies`, `function renderCommands`, `function renderEntryPoints`, `function renderModules`, `function renderLinks`, `function renderStackSpecific`, `function renderInfra`, `function renderProjectMap`, `const CODE_LANGUAGES`, `const AUTO_NOTE`
- **Исходящие связи:** → `agent/extensions/init/scan.ts` (import)
- **Внешние импорты:** `node:path`
- **Входящие ссылки:** ← `agent/extensions/init.ts` (import)

### `agent/extensions/ui/`

#### `agent/extensions/ui/activity.ts`
_TypeScript · 313 LOC · source · 6 элементов_

- **Элементы:** `function argSummary`, `class ActivityStore`, `interface ActiveTool`, `interface ActivityCore`, `type ActivityPhase`, `const PHASE_META`
- **Исходящие связи:** → `agent/extensions/ui/kit.ts` (import)
- **Внешние импорты:** `@earendil-works/pi-coding-agent`
- **Входящие ссылки:** ← `agent/extensions/ui/widgets.ts` (import)

#### `agent/extensions/ui/bridge.ts`
_TypeScript · 133 LOC · source · 17 элементов_

- **Элементы:** `function root`, `function getBridge`, `function updateBridge`, `function refreshCockpit`, `function emptyTodoStats`, `function emptyPlanInfo`, `function emptyMemoryStats`, `interface PlanInfo`, `interface TodoItemView`, `interface TodoReportView`, `interface TodoStats`, `interface MemoryStats`, `interface PlanBridge`, `interface MemoryBridge`, `interface TodoBridge`, `interface CockpitBridge`, `const BRIDGE_KEY`
- **Входящие ссылки:** ← `agent/extensions/memory.ts` (import), ← `agent/extensions/plan.ts` (import), ← `agent/extensions/ui/overlays.ts` (import), ← `agent/extensions/ui/plan-menu.ts` (import), ← `agent/extensions/ui/widgets.ts` (import)

#### `agent/extensions/ui/kit.ts`
_TypeScript · 452 LOC · source · 42 элементов_

- **Элементы:** `function pluralEn`, `function formatDuration`, `function formatBytes`, `function formatClock`, `function formatElapsed`, `function wrapPlain`, `function inlineText`, `function firstLine`, `function textOfResult`, `function padStyled`, `function fitWidth`, `function fitField`, `function justify`, `function modalMetrics`, `function fitRows`, `function centerInLine`, `function themeKey`, `function bgAnsiFor`, `function paintPanelLine`, `function panelRow`, `function paintPanelLines`, `function progressBar`, `function buttonStyle`, `function bracketStyle`, `function pill`, `function chip`, `function markdownTheme`, `function frameTop`, `function frameBottom`, `function frameHeader`, `function frameRule`, `function frameBody`, `function frameFooter`, `function hint`, `function scrollbarChars`, `function placeLine`, `class HitMap`, `class LineComponent`, `interface HitRegion`, `interface ModalMetrics`, `type ThemeLike`, `const fitBoth`
- **Внешние импорты:** `@earendil-works/pi-tui`
- **Входящие ссылки:** ← `agent/extensions/memory.ts` (import), ← `agent/extensions/plan.ts` (import), ← `agent/extensions/ui/activity.ts` (import)

#### `agent/extensions/ui/memory-menu.ts`
_TypeScript · 439 LOC · source · 5 элементов_

- **Элементы:** `function formatTime`, `class MemoryMenu`, `interface MemoryDoc`, `interface MemoryMenuData`, `interface MemoryMenuResult`

#### `agent/extensions/ui/overlays.ts`
_TypeScript · 1683 LOC · source · 19 элементов_

- **Элементы:** `function footerButtons`, `function compactNumber`, `function formatClock`, `function selectableLine`, `function openControlCenter`, `function openModelPicker`, `function openThinkingPicker`, `function openToolsPanel`, `function openHelpOverlay`, `class ControlCenterMenu`, `class ModelPickerMenu`, `class ThinkingPickerMenu`, `class ToolsPanelMenu`, `class HelpMenu`, `interface DashboardData`, `interface CenterAction`, `interface CenterDeps`, `interface FooterButtonSpec`, `const THINKING_LEVELS`
- **Исходящие связи:** → `agent/extensions/ui/bridge.ts` (import)
- **Внешние импорты:** `@earendil-works/pi-coding-agent`

#### `agent/extensions/ui/plan-menu.ts`
_TypeScript · 314 LOC · source · 6 элементов_

- **Элементы:** `function formatTime`, `function stripTitleHeading`, `function wrapCentered`, `class PlanMenu`, `interface PlanSnapshot`, `type PlanMenuResult`
- **Исходящие связи:** → `agent/extensions/ui/bridge.ts` (import)

#### `agent/extensions/ui/runtime-state.ts`
_TypeScript · 167 LOC · source · 20 элементов_

- **Элементы:** `function root`, `function store`, `function getRuntimeState`, `function setRuntimeAgentMode`, `function setRuntimeDelegation`, `function modeSummary`, `function delegationSummary`, `function renderRuntimeStateBlock`, `function applyRuntimeStateToPromptOptions`, `function getRegisteredDelegationTools`, `function filterToolsForMode`, `function applyDelegationToolVisibility`, `interface RuntimeState`, `type RuntimeAgentMode`, `type RuntimeDelegation`, `const STATE_KEY`, `const BLOCK_START`, `const BLOCK_END`, `const BLOCK_RE`, `const DELEGATION_TOOL_NAMES`

#### `agent/extensions/ui/widgets.ts`
_TypeScript · 745 LOC · source · 20 элементов_

- **Элементы:** `function statusColorToken`, `function padTo`, `function statusIcon`, `function formatElapsedShort`, `function modelShort`, `function dockControls`, `function dockGrid`, `function dockGlyph`, `function pickLabel`, `function renderDockButton`, `class ActivityPanel`, `class TodoPanel`, `class ActionDock`, `interface ActivityView`, `interface CockpitWidgetDeps`, `interface DockControl`, `interface DockGrid`, `interface PickedLabel`, `const ACTIVITY_STATUS_W`, `const ACTIVITY_CENTER_LABEL`
- **Исходящие связи:** → `agent/extensions/ui/activity.ts` (import), → `agent/extensions/ui/bridge.ts` (import)
- **Внешние импорты:** `@earendil-works/pi-tui`

### `docs/`

#### `docs/nook-constitution.md`
_Markdown · 127 LOC · docs_

- **Исходящие связи:** → `docs/nook-character-sheet.png` (markdown link, не найден), → `docs/nook-states.mp4` (markdown link, не найден)
- **Входящие ссылки:** ← `README.md` (markdown link)

### `docs/screenshots/`

#### `docs/screenshots/chat.png`
_Binary · docs_

- **Входящие ссылки:** ← `README.md` (markdown link)

#### `docs/screenshots/plan.png`
_Binary · docs_

- **Входящие ссылки:** ← `README.md` (markdown link)

### `electron/`

#### `electron/browser-bridge.ts`
_TypeScript · 379 LOC · source · 9 элементов_

- **Элементы:** `function sendJson`, `function errorMessage`, `function timingSafeEqualText`, `class BrowserBridge`, `interface BrowserBridgeBrowser`, `interface BrowserBridgeSearch`, `interface BrowserBridgeOptions`, `const MAX_BODY_BYTES`, `const defaultSleep`
- **Внешние импорты:** `node:crypto`, `node:http`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/browser.ts`
_TypeScript · 1613 LOC · source · 35 элементов_

- **Элементы:** `function clamp`, `function sanitizeProfile`, `function partitionForProfile`, `function defaultStealthUserAgent`, `function browserSettingsPath`, `function loadBrowserSettings`, `function saveBrowserSettings`, `function normalizeBrowserUrl`, `function looksLikeBrowserUrl`, `function formatHost`, `function ftsQueryForHistory`, `class BrowserManager`, `interface BrowserSettings`, `interface BrowserTabInfo`, `interface BrowserBounds`, `interface BrowserState`, `interface BrowserHistoryEntry`, `interface BrowserConsoleEntry`, `interface BrowserNetworkEntry`, `interface BrowserSnapshotElement`, `interface BrowserSnapshot`, `interface BrowserClickResult`, `interface BrowserTypeResult`, `interface BrowserWaitResult`, `interface BrowserScreenshotResult`, `interface BrowserExtractResult`, `interface BrowserManagerOptions`, `interface TabRecord`, `const MAX_BROWSER_TABS`, `const BROWSER_UA_VERSION`, `const DEFAULT_BROWSER_SETTINGS`, `const tabCounter`, `const entryCounter`, `const sleep`, `const STEALTH_SCRIPT`
- **Исходящие связи:** → `electron/scrape.ts` (import)
- **Внешние импорты:** `electron`, `node:sqlite`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/checkpoints.ts`
_TypeScript · 878 LOC · source · 33 элементов_

- **Элементы:** `function gitEnv`, `function runGitCheckpoint`, `function gitOk`, `function resolveGitRepoRoot`, `function sanitizeSessionId`, `function repoKey`, `function resolveInsideRoot`, `function parseNumstatZ`, `function parseNameStatusZ`, `function diffTreeFiles`, `function buildLabel`, `function summarizeFileList`, `function sendJson`, `function timingSafeEqualText`, `class CheckpointService`, `class CheckpointBridge`, `interface CheckpointFileStat`, `interface CheckpointInfo`, `interface CreateCheckpointInput`, `interface CheckpointDiff`, `interface CheckpointPairDiff`, `interface RestoreCheckpointResult`, `interface CheckpointServiceOptions`, `interface SidecarState`, `interface GitResult`, `interface CheckpointBridgeOptions`, `const GIT_TIMEOUT_MS`, `const MAX_DIFF_CHARS`, `const MAX_DIFF_UNTRACKED_FILES`, `const DEFAULT_MAX_CHECKPOINTS`, `const DEDUPE_WINDOW_MS`, `const EMPTY_TREE`, `const MAX_BRIDGE_BODY`
- **Исходящие связи:** → `electron/pi-binary.ts` (import)
- **Внешние импорты:** `node:child_process`, `node:crypto`, `node:fs`, `node:http`, `node:path`
- **Входящие ссылки:** ← `electron/flight-recorder.ts` (import), ← `electron/main.ts` (import), ← `electron/swarm-apply.ts` (import), ← `electron/swarm.ts` (import)

#### `electron/compaction.ts`
_TypeScript · 263 LOC · source · 16 элементов_

- **Элементы:** `function isPlainObject`, `function isNonNegativeSafeInteger`, `function assertNonNegativeInteger`, `function settingsFile`, `function readSettingsObject`, `function writeSettingsObject`, `function readCompaction`, `function resolveSettings`, `function getCompactionSettings`, `function applyCompactionSettings`, `interface CompactionModelOverride`, `interface CompactionSettingsInput`, `interface CompactionSettingsResult`, `interface CompactionUpdateInput`, `interface ParsedCompactionSettings`, `const COMPACTION_DEFAULTS`
- **Внешние импорты:** `node:fs`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/files.ts`
_TypeScript · 364 LOC · source · 30 элементов_

- **Элементы:** `function mimeForName`, `function isImageExtension`, `function isTextExtension`, `function isBinaryExtension`, `function assertDirectory`, `function resolveInsideWorkspace`, `function hasBinaryPrefix`, `function readTextHead`, `function listWorkspaceFiles`, `function readWorkspaceFile`, `function readFileSafe`, `function cleanupStaged`, `function stageAttachment`, `interface WorkspaceFileList`, `interface WorkspaceFileReadResult`, `interface StagedAttachment`, `const MAX_TEXT_CHARS`, `const MAX_TEXT_BYTES`, `const MAX_IMAGE_BYTES`, `const MAX_STAGE_BYTES`, `const MAX_LIST_FILES`, `const MAX_LIST_DEPTH`, `const LIST_CACHE_MS`, `const STAGE_MAX_AGE_MS`, `const IGNORE_DIRS`, `const TEXT_EXTENSIONS`, `const BINARY_EXTENSIONS`, `const IMAGE_MIME`, `const MIME_BY_EXT`, `const listCache`
- **Внешние импорты:** `node:fs`, `node:crypto`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/flight-recorder.ts`
_TypeScript · 868 LOC · source · 41 элементов_

- **Элементы:** `function resetFlightCache`, `function resolveFlightSessionPath`, `function compactText`, `function truncateChars`, `function truncateBytes`, `function cleanTitle`, `function toMs`, `function isoFromMs`, `function textFromContent`, `function safeJson`, `function argsSummary`, `function toolTitle`, `function parseLinesIntoCache`, `function ingestEntry`, `function loadSessionCache`, `function getBranchEntries`, `function eventGroup`, `function makeEvent`, `function capEvent`, `function matchesFilter`, `function parseCursor`, `function normalizeFilter`, `function summarizeFlightEvent`, `class FlightRecorder`, `interface FlightEventSummary`, `interface FlightEventDetailData`, `interface FlightEventDetailResult`, `interface FlightTimelineOptions`, `interface FlightTimelineResult`, `interface FlightRecorderOptions`, `interface SessionCache`, `interface BuiltEvent`, `type FlightEventKind`, `type FlightEventGroup`, `const MAX_EVENT_BYTES`, `const MAX_TIMELINE_LIMIT`, `const MAX_SUMMARY_BYTES`, `const MAX_DETAIL_CHARS`, `const MAX_ARGS_CHARS`, `const CHUNK_SIZE`, `const sessionCache`
- **Исходящие связи:** → `electron/checkpoints.ts` (import)
- **Внешние импорты:** `node:fs`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/git.ts`
_TypeScript · 591 LOC · source · 31 элементов_

- **Элементы:** `function runGit`, `function emptyInfo`, `function checkWorkspace`, `function resolveRepoRoot`, `function parseNumstatZ`, `function parseStatusZ`, `function parseCommits`, `function parseRemotes`, `function parseBranches`, `function parseStashes`, `function parseAheadBehind`, `function getGitInfo`, `function getGitQuick`, `function capDiff`, `function isBinaryDiff`, `function resolveInsideRoot`, `function getGitFileDiff`, `function getGitCommit`, `interface GitFileChange`, `interface GitCommit`, `interface GitRemote`, `interface GitBranch`, `interface GitStash`, `interface GitInfo`, `interface GitQuickInfo`, `interface GitFileDiff`, `interface GitCommitDiff`, `interface GitResult`, `const MAX_OUTPUT`, `const MAX_DIFF_CHARS`, `const GIT_TIMEOUT_MS`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/lsp.ts`
_TypeScript · 1403 LOC · source · 52 элементов_

- **Элементы:** `function stripBom`, `function isRecord`, `function expandHome`, `function lspConfigPath`, `function projectLspConfigPath`, `function isExecutableFile`, `function resolveCommandOnPath`, `function readLspConfigFile`, `function chooseAutoCommand`, `function loadLspConfig`, `function serverInfo`, `function normalizeRange`, `function normalizeDiagnostic`, `function countDiagnostics`, `function resolveWorkspacePath`, `function extOf`, `function languageIdFor`, `function fileUri`, `function uriToPath`, `function timingSafeEqualText`, `class LspSession`, `class LspService`, `class LspBridge`, `interface LspServerInfo`, `interface LspDiagnosticRange`, `interface LspDiagnostic`, `interface LspFileDiagnostics`, `interface LspDiagnosticsSummary`, `interface LspFileCheckResult`, `interface LspPositionInput`, `interface LspConfigServer`, `interface LoadedLspConfig`, `interface AutoCandidate`, `interface PendingRequest`, `interface DiagnosticsWaiter`, `interface LspServiceOptions`, `interface LspBridgeOptions`, `const AUTO_CANDIDATES`, `const ROOT_URI_SCHEME`, `const INITIALIZE_TIMEOUT_MS`, `const REQUEST_TIMEOUT_MS`, `const DIAGNOSTICS_TIMEOUT_MS`, `const SHUTDOWN_TIMEOUT_MS`, `const MAX_DIAGNOSTICS_PER_FILE`, `const MAX_DIAGNOSTICS_MESSAGE_CHARS`, `const MAX_DOCUMENT_BYTES`, `const MAX_SESSIONS`, `const MAX_BRIDGE_BODY_BYTES`, `const READ_ONLY_REQUESTS`, `const CLIENT_NOTIFICATIONS`, `const LANGUAGE_BY_EXT`, `export READ_ONLY_REQUESTS`
- **Исходящие связи:** → `electron/project-trust.ts` (import)
- **Внешние импорты:** `node:child_process`, `node:crypto`, `node:fs`, `node:http`, `node:path`, `node:url`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/main.ts`
_TypeScript · 1133 LOC · source · 36 элементов_

- **Элементы:** `function getFlightRecorder`, `function getAgentDir`, `function getPiRuntime`, `function sendToRenderer`, `function rpcKeyFor`, `function workingSessionPaths`, `function notifyWorkingChanged`, `function evictIdleRpc`, `function createWindow`, `function registerIpc`, `const __filename`, `const __dirname`, `const projectRoot`, `const mainWindow`, `const rpc`, `const activeRpcKey`, `const rpcPool`, `const MAX_RPC_PROCESSES`, `const lastWorkingSig`, `const stopWatching`, `const saveBoundsTimer`, `const quitting`, `const recall`, `const browserManager`, `const searchService`, `const browserBridge`, `const checkpointBridge`, `const mcpService`, `const lspService`, `const lspBridge`, `const skillsService`, `const mediaService`, `const checkpoints`, `const swarm`, `const terminal`, `const gotSingleInstanceLock`
- **Исходящие связи:** → `electron/pi-rpc.ts` (import), → `electron/pi-binary.ts` (import), → `electron/pi-runtime.ts` (import), → `electron/sessions.ts` (import), → `electron/prefs.ts` (import), → `electron/migration.ts` (import), → `electron/git.ts` (import), → `electron/swarm.ts` (import), → `electron/terminal.ts` (import), → `electron/files.ts` (import), → `electron/compaction.ts` (import), → `electron/recall.ts` (import), → `electron/browser.ts` (import), → `electron/search.ts` (import), → `electron/browser-bridge.ts` (import), → `electron/scrape.ts` (import), → `electron/media.ts` (import), → `electron/checkpoints.ts` (import), → `electron/flight-recorder.ts` (import), → `electron/mcp.ts` (import), → `electron/lsp.ts` (import), → `electron/skills.ts` (import), → `electron/project-trust.ts` (import)
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`, `node:url`

#### `electron/mcp.ts`
_TypeScript · 600 LOC · source · 35 элементов_

- **Элементы:** `function stripBom`, `function isRecord`, `function expandHome`, `function mcpConfigPath`, `function projectMcpConfigPath`, `function readConfigFile`, `function loadMcpConfig`, `function resolveTemplate`, `function resolveConfigMap`, `function collectSecrets`, `function redactText`, `function maskUrl`, `function sanitizeArg`, `function resolveCwd`, `function readMcpLogTail`, `function probeServer`, `function mapLimit`, `class McpService`, `interface McpServerPublic`, `interface McpState`, `interface McpLoadedEntry`, `interface LoadedMcpConfig`, `interface ProbeResult`, `type McpScope`, `type McpTransportKind`, `type McpServerStatus`, `const MAX_LOG_READ_BYTES`, `const MAX_LOG_LINES`, `const PROBE_TIMEOUT_MS`, `const PROBE_CONNECT_TIMEOUT_MS`, `const STATE_CACHE_MS`, `const PROBE_CONCURRENCY`, `const ENV_EXPR_RE`, `const SECRET_TOKEN_RE`, `const SECRET_ARG_RE`
- **Исходящие связи:** → `electron/project-trust.ts` (import)
- **Внешние импорты:** `node:fs`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/media.ts`
_TypeScript · 188 LOC · source · 12 элементов_

- **Элементы:** `function normalizeImageMime`, `function sniffImageMime`, `function fetchRemoteImage`, `class RemoteImageService`, `interface RemoteImageOptions`, `interface RemoteImageResult`, `const MEDIA_TIMEOUT_MS`, `const MEDIA_MAX_BYTES`, `const MEDIA_MAX_REDIRECTS`, `const MEDIA_CACHE_LIMIT`, `const MEDIA_CACHE_MAX_BYTES`, `const REMOTE_IMAGE_MIME_TYPES`
- **Исходящие связи:** → `electron/scrape.ts` (import)
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/memory.ts`
_TypeScript · 99 LOC · source · 13 элементов_

- **Элементы:** `function memoryRoot`, `function memoryDatabasePath`, `function initializeMemoryStore`, `function listMemory`, `function readMemory`, `function writeMemory`, `function listMemoryFacts`, `function getMemoryFact`, `function searchMemoryFacts`, `function addMemoryFact`, `function updateMemoryFact`, `function deleteMemoryFact`, `function memoryIndexInfo`

#### `electron/migration.ts`
_TypeScript · 264 LOC · source · 15 элементов_

- **Элементы:** `function legacyPiAgentDir`, `function legacyPiSessionRoot`, `function isFile`, `function isDir`, `function copyFileIfMissing`, `function copyDirIfMissing`, `function sanitizeLegacySettings`, `function writeDefaultSettings`, `function countSessionFiles`, `function ensurePiNookAgentDir`, `function migrationInfo`, `function importSessionsFromPi`, `interface MigrationResult`, `interface MigrationInfo`, `const DEFAULT_SETTINGS`
- **Исходящие связи:** → `electron/pi-binary.ts` (import)
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/pi-binary.ts`
_TypeScript · 64 LOC · source · 7 элементов_

- **Элементы:** `function piNookConfigDir`, `function defaultPiNookAgentDir`, `function resolveAgentDir`, `function resolveSessionRoot`, `function isExecutable`, `function resolvePiBinary`, `interface PathPrefs`
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`
- **Входящие ссылки:** ← `electron/checkpoints.ts` (import), ← `electron/main.ts` (import), ← `electron/migration.ts` (import), ← `electron/pi-runtime.ts` (import), ← `electron/sessions.ts` (import)

#### `electron/pi-rpc.ts`
_TypeScript · 241 LOC · source · 4 элементов_

- **Элементы:** `class PiRpc`, `interface RpcStartOptions`, `interface PendingCommand`, `const DEFAULT_TIMEOUTS`
- **Внешние импорты:** `node:child_process`, `node:events`, `node:string_decoder`
- **Входящие ссылки:** ← `electron/main.ts` (import), ← `electron/swarm.ts` (import)

#### `electron/pi-runtime.ts`
_TypeScript · 130 LOC · source · 6 элементов_

- **Элементы:** `function readJsonVersion`, `function hasUserExtension`, `function userHasOllamaProvider`, `function resolvePiRuntime`, `interface ResolvedPiRuntime`, `interface ResolveOptions`
- **Исходящие связи:** → `electron/pi-binary.ts` (import)
- **Внешние импорты:** `node:fs`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import), ← `electron/swarm.ts` (import)

#### `electron/prefs.ts`
_TypeScript · 79 LOC · source · 6 элементов_

- **Элементы:** `function prefsFile`, `function loadPrefs`, `function savePrefs`, `function updatePrefs`, `interface WindowBounds`, `interface Prefs`
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/preload.ts`
_TypeScript · 264 LOC · source · 1 элементов_

- **Элементы:** `const api`
- **Внешние импорты:** `electron`

#### `electron/project-trust.ts`
_TypeScript · 78 LOC · source · 7 элементов_

- **Элементы:** `function canonicalProjectPath`, `function projectTrustFile`, `function readProjectTrust`, `function lookupProjectTrust`, `function isCwdTrusted`, `function setProjectTrust`, `const PROJECT_TRUST_FILE`
- **Внешние импорты:** `node:fs`, `node:path`
- **Входящие ссылки:** ← `electron/lsp.ts` (import), ← `electron/main.ts` (import), ← `electron/mcp.ts` (import), ← `electron/skills.ts` (import)

#### `electron/recall-indexer.ts`
_TypeScript · 1007 LOC · source · 42 элементов_

- **Элементы:** `function cleanInline`, `function truncateText`, `function toIsoTimestamp`, `function textFromContent`, `function baseRow`, `function toolCallRows`, `function extractRecallRows`, `function recallDbPath`, `function ensureRecallSchema`, `function openRecallDb`, `function closeRecallDb`, `function walkSessionFiles`, `function insertRows`, `function deleteSession`, `function processEntryMetadata`, `function indexSessionFile`, `function pruneMissingSessions`, `function recallStats`, `function scanRecall`, `function buildRecallFtsQuery`, `function parseRecallCursor`, `function kindForRole`, `function resultFromRow`, `function searchRecallPage`, `function searchRecall`, `function redactSensitiveText`, `function redactRecallResult`, `function recallExportRoleLabel`, `function buildRecallExport`, `function clearRecallIndex`, `interface RecallMessageRow`, `interface RecallSearchResult`, `interface RecallSearchOptions`, `interface RecallSearchPage`, `interface RecallStats`, `interface RecallProgress`, `interface SessionStateRow`, `const RECALL_SCHEMA_VERSION`, `const MAX_RECALL_ENTRY_CHARS`, `const MAX_RECALL_ARGS_CHARS`, `const RECALL_HIGHLIGHT_OPEN`, `const RECALL_HIGHLIGHT_CLOSE`
- **Внешние импорты:** `node:sqlite`, `node:path`
- **Входящие ссылки:** ← `electron/recall-worker.ts` (import)

#### `electron/recall-worker.ts`
_TypeScript · 81 LOC · source · 11 элементов_

- **Элементы:** `function post`, `function ensureDb`, `function runScan`, `const config`, `const agentDir`, `const sessionRoot`, `const dbPath`, `const db`, `const scanning`, `const queued`, `const stopping`
- **Исходящие связи:** → `electron/recall-indexer.ts` (import)
- **Внешние импорты:** `node:worker_threads`

#### `electron/recall.ts`
_TypeScript · 312 LOC · source · 3 элементов_

- **Элементы:** `function watchSessionRoot`, `class RecallService`, `interface RecallServiceOptions`
- **Внешние импорты:** `node:worker_threads`, `node:fs`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/scrape.ts`
_TypeScript · 555 LOC · source · 23 элементов_

- **Элементы:** `function parseIPv4`, `function isPrivateIPv4`, `function parseIPv6Bytes`, `function isPrivateIPv6`, `function isPrivateAddress`, `function normalizeHostname`, `function validateScrapeUrl`, `function requestPinned`, `function fetchScrape`, `function cleanText`, `function extractReadable`, `function fetchHostedScrape`, `function scrapePage`, `interface ScrapeOptions`, `interface ScrapeLink`, `interface ScrapeResult`, `interface ValidatedScrapeUrl`, `interface RawFetchResult`, `const SCRAPE_TIMEOUT_MS`, `const SCRAPE_MAX_BYTES`, `const SCRAPE_MAX_REDIRECTS`, `const SCRAPE_MAX_CHARS`, `const BROWSER_UA`
- **Внешние импорты:** `node:dns/promises`, `node:http`, `node:https`, `node:net`, `@mozilla/readability`, `linkedom`, `turndown`
- **Входящие ссылки:** ← `electron/browser.ts` (import), ← `electron/main.ts` (import), ← `electron/media.ts` (import)

#### `electron/search.ts`
_TypeScript · 703 LOC · source · 38 элементов_

- **Элементы:** `function webSearchConfigPath`, `function readConfigFile`, `function writeConfigFile`, `function normalizeProviderId`, `function normalizeBaseUrl`, `function envValue`, `function resolveProviderRuntime`, `function maskKey`, `function getPublicSearchConfig`, `function updateSearchConfig`, `function decodeHtmlEntities`, `function cleanSnippet`, `function hostnameOf`, `function normalizeResult`, `function dedupeResults`, `function fetchWithTimeout`, `function fetchJson`, `function runProvider`, `function providerReady`, `function errorMessage`, `function scrapeOptionsFromSearchConfig`, `class SearchService`, `interface SearchProviderConfig`, `interface SearchConfigFile`, `interface SearchResultItem`, `interface SearchAttempt`, `interface SearchQueryResult`, `interface PublicProviderInfo`, `interface PublicSearchConfig`, `interface SearchConfigPatch`, `interface ProviderTestResult`, `type SearchProviderId`, `const SEARCH_PROVIDER_IDS`, `const DEFAULT_SEARCH_ORDER`, `const PROVIDER_LABELS`, `const ENV_KEYS`, `const DEFAULT_BASES`, `const BROWSER_UA`
- **Внешние импорты:** `node:fs`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/sessions.ts`
_TypeScript · 404 LOC · source · 18 элементов_

- **Элементы:** `function cleanText`, `function contentToText`, `function createState`, `function applyLine`, `function finalizeInfo`, `function readRange`, `function parseFull`, `function parseIncremental`, `function getSessionRoot`, `function listSessions`, `function getSessionBranchState`, `function deleteSession`, `function watchSessions`, `interface SessionInfo`, `interface SessionBranchState`, `interface ParseState`, `interface CacheEntry`, `const cache`
- **Исходящие связи:** → `electron/pi-binary.ts` (import)
- **Внешние импорты:** `node:fs`, `node:path`, `electron`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/skills.ts`
_TypeScript · 856 LOC · source · 36 элементов_

- **Элементы:** `function stripBom`, `function isRecord`, `function expandHome`, `function isInside`, `function unquote`, `function parseFrontmatter`, `function validateSkillName`, `function parseSkillContent`, `function normalizePackageName`, `function globToRegExp`, `function collectFilesRecursive`, `function resolvePackageSkillRoots`, `function readSettings`, `function writeSettingsObject`, `function excludedPatterns`, `function patternMatchesSkill`, `function isSkillExcluded`, `class SkillsService`, `interface SkillEntry`, `interface SkillSourceInfo`, `interface SkillsState`, `interface SkillFileResult`, `interface SkillSetEnabledResult`, `interface ParsedSkillInfo`, `interface SkillRoot`, `interface ParsedSkillFile`, `interface CachedParse`, `type SkillSourceKind`, `const SCAN_MAX_FILES`, `const SCAN_MAX_DEPTH`, `const SKILL_MAX_BYTES`, `const SKILL_READ_MAX_CHARS`, `const FRONTMATTER_MAX_CHARS`, `const MAX_NAME_CHARS`, `const MAX_DESCRIPTION_CHARS`, `const MAX_PACKAGE_SKILL_ROOTS`
- **Исходящие связи:** → `electron/project-trust.ts` (import)
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/swarm-apply.ts`
_TypeScript · 300 LOC · source · 14 элементов_

- **Элементы:** `function resolveInside`, `function listWorktreeStatus`, `function getWorktreeDiff`, `function sameFileContent`, `function fileExists`, `function pruneEmptyParents`, `function findWorktreeConflicts`, `function applyWorktreeChanges`, `interface WorktreeStatusEntry`, `interface WorktreeDiffResult`, `interface ApplyWorktreeOptions`, `interface ApplyWorktreeResult`, `const MAX_AGENT_DIFF_CHARS`, `const MAX_UNTRACKED_FILES`
- **Исходящие связи:** → `electron/checkpoints.ts` (import)
- **Внешние импорты:** `node:fs`, `node:path`
- **Входящие ссылки:** ← `electron/swarm.ts` (import)

#### `electron/swarm-names.ts`
_TypeScript · 332 LOC · source · 11 элементов_

- **Элементы:** `function roll`, `function pickIndex`, `function combinationAt`, `function randomCombination`, `function generateSwarmName`, `function generateSwarmNames`, `function stableSwarmName`, `type SwarmRng`, `const SWARM_ADJECTIVES`, `const SWARM_NAMES`, `const SWARM_NAME_POOL_SIZE`
- **Входящие ссылки:** ← `electron/swarm.ts` (import)

#### `electron/swarm-transcript.ts`
_TypeScript · 301 LOC · source · 17 элементов_

- **Элементы:** `function resetSwarmTranscriptCache`, `function swarmSessionRoot`, `function resolveSwarmTranscriptPath`, `function capText`, `function contentText`, `function timestampOf`, `function normalizeUsage`, `function entriesToEvents`, `function readSwarmTranscript`, `interface SwarmTranscriptEvent`, `interface SwarmTranscriptResult`, `interface TranscriptCacheEntry`, `const MAX_TEXT_CHARS`, `const MAX_ARGS_CHARS`, `const MAX_OUTPUT_CHARS`, `const MAX_TRANSCRIPT_EVENTS`, `const transcriptCache`
- **Внешние импорты:** `node:fs`, `node:path`
- **Входящие ссылки:** ← `electron/swarm.ts` (import)

#### `electron/swarm.ts`
_TypeScript · 2726 LOC · source · 68 элементов_

- **Элементы:** `function emptyUsage`, `function num`, `function clamp`, `function normalizeRole`, `function normalizeIsolation`, `function resolveTools`, `function extractText`, `function countToolCalls`, `function parseModelSpec`, `function analyzeBrief`, `function reportFieldFor`, `function extractFinalReport`, `function validateFinalReport`, `function roleSystemPrompt`, `function buildTaskPrompt`, `function executeGit`, `function listChangedFiles`, `function createWorktree`, `function removeWorktree`, `function cloneUsage`, `function serializeAgent`, `function serializeGroup`, `function groupHasAwaitingDecision`, `function previewEventArgs`, `function capEventString`, `function ndjsonHeaders`, `function buildSummaryText`, `function sendJson`, `function readJsonBody`, `class SwarmRuntime`, `interface SwarmUsage`, `interface SwarmAgentRequest`, `interface SwarmRunRequest`, `interface SwarmInterimSummary`, `interface SwarmFinalReport`, `interface SwarmTimelineEvent`, `interface SwarmAgentState`, `interface SwarmApplyGroupResult`, `interface SwarmGroupState`, `interface InternalAgent`, `interface InternalGroup`, `interface RunningHandle`, `interface SwarmRuntimeOptions`, `interface RolePolicy`, `type SwarmIsolation`, `type SwarmAgentStatus`, `type SwarmGroupStatus`, `type ReportField`, `const MAX_TASKS`, `const MAX_CONCURRENCY`, `const DEFAULT_CONCURRENCY`, `const DEFAULT_MAX_DEPTH`, `const DEFAULT_TASK_TIMEOUT_MS`, `const MAX_TASK_TIMEOUT_MS`, `const MAX_OUTPUT_CHARS`, `const SNAPSHOT_OUTPUT_CHARS`, `const STATE_OUTPUT_PREVIEW_CHARS`, `const MAX_GROUP_EVENTS`, `const MAX_EVENT_ARGS_CHARS`, `const MAX_EVENT_TEXT_CHARS`, `const MAX_GROUPS`, `const MAX_BODY_BYTES`, `const READONLY_TOOLS`, `const WRITE_TOOLS`, `const VALID_TOOLS`, `const THINKING_LEVELS`, `const ROLE_POLICIES`, `const ROLE_ALIASES`
- **Исходящие связи:** → `electron/pi-rpc.ts` (import), → `electron/pi-runtime.ts` (import), → `electron/checkpoints.ts` (import), → `electron/swarm-apply.ts` (import), → `electron/swarm-names.ts` (import), → `electron/swarm-transcript.ts` (import)
- **Внешние импорты:** `node:child_process`, `node:crypto`, `node:fs`, `node:http`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

#### `electron/terminal.ts`
_TypeScript · 286 LOC · source · 22 элементов_

- **Элементы:** `function clampInt`, `function isDirectory`, `function resolveTerminalCwd`, `function resolveTerminalShell`, `function terminalEnv`, `class TerminalManager`, `interface TerminalCreateRequest`, `interface TerminalSessionInfo`, `interface TerminalDataEvent`, `interface TerminalExitEvent`, `interface TerminalManagerOptions`, `interface PtyProcess`, `interface PtyModule`, `interface SessionEntry`, `const DEFAULT_COLS`, `const DEFAULT_ROWS`, `const MAX_TERMINALS`, `const MAX_INPUT_CHARS`, `const MIN_COLS`, `const MAX_COLS`, `const MIN_ROWS`, `const MAX_ROWS`
- **Внешние импорты:** `node:crypto`, `node:fs`, `node:module`, `node:os`, `node:path`
- **Входящие ссылки:** ← `electron/main.ts` (import)

### `evals/`

#### `evals/manifest.mjs`
_JavaScript · 62 LOC · source · 2 элементов_

- **Элементы:** `const cases`, `const suites`
- **Входящие ссылки:** ← `evals/run.mjs` (import)

#### `evals/README.md`
_Markdown · 51 LOC · docs_

- **Входящие ссылки:** ← `README.md` (markdown link)

#### `evals/run.mjs`
_JavaScript · 255 LOC · source · 11 элементов_

- **Элементы:** `function latestReport`, `function printReport`, `function markdownReport`, `function findFreePort`, `function runCase`, `function main`, `const args`, `const flag`, `const value`, `const repeated`, `const reportsDir`
- **Исходящие связи:** → `evals/manifest.mjs` (import), → `evals/lib/paths.mjs` (import)
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:net`, `node:path`

### `evals/cases/`

#### `evals/cases/attachments-lib.mjs`
_JavaScript · 37 LOC · source · 12 элементов_

- **Элементы:** `const mod`, `const fail`, `const ok`, `const long`, `const formatted`, `const parsed`, `const tokens`, `const ctx1`, `const files`, `const f1`, `const f2`, `const budget`
- **Исходящие связи:** → `node_modules/esbuild/lib/main.js` (import, не найден)
- **Внешние импорты:** `node:fs`, `node:url`

#### `evals/cases/attachments.mjs`
_JavaScript · 298 LOC · source · 29 элементов_

- **Элементы:** `function chunk`, `function connect`, `function shot`, `function key`, `function waitFor`, `const root`, `const cdpPort`, `const sleep`, `const tmp`, `const xdg`, `const profile`, `const workspace`, `const agentDir`, `const mockRequests`, `const mock`, `const mockPort`, `const sessionId`, `const workspaceSlug`, `const sessionDir`, `const sessionPath`, `const lines`, `const env`, `const logs`, `const child`, `const ws`, `const consoleEvents`, `const metrics`, `const fail`, `const ok`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:http`, `node:os`, `node:path`

#### `evals/cases/browser-extension.mjs`
_JavaScript · 159 LOC · source · 5 элементов_

- **Элементы:** `const assert`, `const extensionPath`, `const jiti`, `const savedUrl`, `const savedToken`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден), → `evals/lib/jiti.mjs` (import)
- **Внешние импорты:** `node:http`

#### `evals/cases/browser.mjs`
_JavaScript · 350 LOC · source · 8 элементов_

- **Элементы:** `function bridge`, `function setInput`, `function browserState`, `const temp`, `const logs`, `const mock`, `const app`, `const server`
- **Внешние импорты:** `node:fs`, `node:path`

#### `evals/cases/chat-control.mjs`
_JavaScript · 98 LOC · source · 17 элементов_

- **Элементы:** `const jiti`, `const mod`, `const extension`, `const commands`, `const appends`, `const pi`, `const assert`, `const makeEntry`, `const branch`, `const navigations`, `const leaf`, `const idle`, `const ctx`, `const cmd`, `const err`, `const busyCtx`, `const cancelCtx`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)

#### `evals/cases/checkpoints.mjs`
_JavaScript · 246 LOC · source · 9 элементов_

- **Элементы:** `const assert`, `const git`, `const tmp`, `const repo`, `const repoEmpty`, `const nonRepo`, `const bridge`, `const savedUrl`, `const savedToken`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден), → `evals/lib/jiti.mjs` (import)
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:os`, `node:path`

#### `evals/cases/command-deck-lib.mjs`
_JavaScript · 76 LOC · source · 14 элементов_

- **Элементы:** `const mod`, `const fail`, `const ok`, `const ctx`, `const ctxOn`, `const gitMatches`, `const officeMatches`, `const hideMatches`, `const planMatches`, `const capped`, `const store`, `const storage`, `const recorded`, `const corrupt`
- **Исходящие связи:** → `node_modules/esbuild/lib/main.js` (import, не найден)
- **Внешние импорты:** `node:url`

#### `evals/cases/command-deck.mjs`
_JavaScript · 217 LOC · source · 7 элементов_

- **Элементы:** `const temp`, `const logs`, `const mock`, `const app`, `const openDeck`, `const setDeckValue`, `const pressEnter`
- **Внешние импорты:** `node:fs`, `node:path`

#### `evals/cases/compaction-lib.mjs`
_JavaScript · 48 LOC · source · 12 элементов_

- **Элементы:** `const mod`, `const agent`, `const file`, `const fail`, `const ok`, `const expectThrow`, `const res`, `const limit`, `const keep`, `const disk`, `const disk2`, `const disk3`
- **Исходящие связи:** → `node_modules/esbuild/lib/main.js` (import, не найден)
- **Внешние импорты:** `node:fs`, `node:path`, `node:url`

#### `evals/cases/compaction-settings.mjs`
_JavaScript · 378 LOC · source · 36 элементов_

- **Элементы:** `function chunk`, `function contentText`, `function connect`, `function key`, `function waitFor`, `const root`, `const cdpPort`, `const sleep`, `const tmp`, `const xdg`, `const profile`, `const workspace`, `const agentDir`, `const releaseCompaction`, `const compactionInFlight`, `const compactionRequests`, `const mockRequests`, `const mock`, `const mockPort`, `const settingsPath`, `const sessionId`, `const workspaceSlug`, `const sessionDir`, `const sessionPath`, `const cost`, `const lines`, `const env`, `const logs`, `const child`, `const ws`, `const consoleEvents`, `const readDisk`, `const sessionLines`, `const customEntries`, `const fail`, `const ok`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:http`, `node:os`, `node:path`

#### `evals/cases/compaction.mjs`
_JavaScript · 320 LOC · source · 31 элементов_

- **Элементы:** `function chunk`, `function connect`, `function shot`, `function key`, `function waitFor`, `const root`, `const cdpPort`, `const sleep`, `const tmp`, `const xdg`, `const profile`, `const workspace`, `const agentDir`, `const mockRequests`, `const mock`, `const mockPort`, `const settingsPath`, `const sessionId`, `const workspaceSlug`, `const sessionDir`, `const sessionPath`, `const lines`, `const env`, `const logs`, `const child`, `const ws`, `const consoleEvents`, `const metrics`, `const readDisk`, `const fail`, `const ok`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:http`, `node:os`, `node:path`

#### `evals/cases/composer-ui.mjs`
_JavaScript · 305 LOC · source · 30 элементов_

- **Элементы:** `function chunk`, `function connect`, `function shot`, `function key`, `function waitFor`, `function layoutAt`, `const root`, `const cdpPort`, `const sleep`, `const tmp`, `const xdg`, `const profile`, `const workspace`, `const agentDir`, `const mockRequests`, `const mock`, `const mockPort`, `const sessionId`, `const workspaceSlug`, `const sessionDir`, `const sessionPath`, `const lines`, `const env`, `const logs`, `const child`, `const ws`, `const consoleEvents`, `const metrics`, `const fail`, `const ok`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:http`, `node:os`, `node:path`

#### `evals/cases/files.mjs`
_JavaScript · 43 LOC · source · 13 элементов_

- **Элементы:** `const mod`, `const root`, `const agent`, `const fail`, `const ok`, `const list`, `const text`, `const bin`, `const img`, `const blocked`, `const absBlocked`, `const missing`, `const staged`
- **Исходящие связи:** → `node_modules/esbuild/lib/main.js` (import, не найден)
- **Внешние импорты:** `node:fs`, `node:path`, `node:url`

#### `evals/cases/flight-recorder-ui.mjs`
_JavaScript · 251 LOC · source · 5 элементов_

- **Элементы:** `function waitForFile`, `const temp`, `const logs`, `const mock`, `const app`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:path`

#### `evals/cases/flight-recorder.mjs`
_JavaScript · 262 LOC · source · 4 элементов_

- **Элементы:** `const assert`, `const root`, `const sessionRoot`, `const workspace`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`

#### `evals/cases/frame-lib.mjs`
_JavaScript · 61 LOC · source · 4 элементов_

- **Элементы:** `const fail`, `const ok`, `const event`, `const row`
- **Исходящие связи:** → `node_modules/esbuild/lib/main.js` (import, не найден)
- **Внешние импорты:** `node:url`

#### `evals/cases/frame-ui.mjs`
_JavaScript · 223 LOC · source · 4 элементов_

- **Элементы:** `const temp`, `const logs`, `const mock`, `const app`

#### `evals/cases/integrations-ui.mjs`
_JavaScript · 435 LOC · source · 9 элементов_

- **Элементы:** `function send`, `function handle`, `function publish`, `const temp`, `const logs`, `const mock`, `const app`, `const buf`, `const buffer`
- **Внешние импорты:** `node:fs`, `node:path`

#### `evals/cases/lsp.mjs`
_JavaScript · 377 LOC · source · 16 элементов_

- **Элементы:** `function log`, `function send`, `function handle`, `const assert`, `const tmp`, `const agentDir`, `const project`, `const logFile`, `const mockScript`, `const fs`, `const noDiagnostics`, `const buffer`, `const bridge`, `const service`, `const savedUrl`, `const savedToken`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден), → `evals/lib/jiti.mjs` (import)
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`

#### `evals/cases/mcp.mjs`
_JavaScript · 279 LOC · source · 16 элементов_

- **Элементы:** `function log`, `function send`, `function handle`, `const assert`, `const tmp`, `const agentDir`, `const project`, `const stdioScript`, `const httpLog`, `const fs`, `const buf`, `const logFile`, `const httpServer`, `const httpPort`, `const httpRequests`, `const bridge`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден), → `evals/lib/jiti.mjs` (import)
- **Внешние импорты:** `node:fs`, `node:http`, `node:os`, `node:path`

#### `evals/cases/memory-db.mjs`
_JavaScript · 146 LOC · source · 43 элементов_

- **Элементы:** `const assert`, `const tmp`, `const agentDir`, `const memDir`, `const jiti`, `const db`, `const r1`, `const archived`, `const facts1`, `const r2`, `const repoFact`, `const allBody`, `const repoFull`, `const s1`, `const s2`, `const s3`, `const s4`, `const added`, `const updated`, `const soulEmpty`, `const badDoc`, `const docs`, `const info`, `const extDir`, `const extMem`, `const extMod`, `const ext`, `const hooks`, `const pi`, `const notices`, `const ctx`, `const ev`, `const memSection`, `const listRes`, `const getRes`, `const searchRes`, `const addRes`, `const addId`, `const updRes`, `const readDocRes`, `const writeDocRes`, `const delRes`, `const ev2`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`

#### `evals/cases/memory-ui.mjs`
_JavaScript · 263 LOC · source · 29 элементов_

- **Элементы:** `function chunk`, `function connect`, `function shot`, `function key`, `function waitFor`, `function setValue`, `const root`, `const cdpPort`, `const sleep`, `const tmp`, `const xdg`, `const profile`, `const workspace`, `const agentDir`, `const memDir`, `const mockRequests`, `const mock`, `const mockPort`, `const sessionId`, `const workspaceSlug`, `const sessionDir`, `const sessionPath`, `const env`, `const logs`, `const child`, `const ws`, `const consoleEvents`, `const fail`, `const ok`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:http`, `node:os`, `node:path`

#### `evals/cases/message-edit.mjs`
_JavaScript · 276 LOC · source · 39 элементов_

- **Элементы:** `function chunk`, `function startStream`, `function sendText`, `function connect`, `function shot`, `function key`, `function waitFor`, `function waitReady`, `function sendPrompt`, `const root`, `const cdpPort`, `const sleep`, `const tmp`, `const xdg`, `const profile`, `const workspace`, `const agentDir`, `const mockRequests`, `const replyCounter`, `const mock`, `const mockPort`, `const sessionId`, `const workspaceSlug`, `const sessionDir`, `const sessionPath`, `const lines`, `const env`, `const logs`, `const child`, `const ws`, `const consoleEvents`, `const fail`, `const ok`, `const userTexts`, `const assistantTexts`, `const threadText`, `const composerValue`, `const editBanner`, `const clickAction`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:http`, `node:os`, `node:path`

#### `evals/cases/mission-control-ui.mjs`
_JavaScript · 323 LOC · source · 8 элементов_

- **Элементы:** `const temp`, `const logs`, `const mock`, `const app`, `const FAST_BRIEF`, `const FAST_BRIEF_D`, `const PARTIAL_BRIEF`, `const FAST_REPORT`

#### `evals/cases/mode-dropdowns.mjs`
_JavaScript · 430 LOC · source · 38 элементов_

- **Элементы:** `function chunk`, `function startStream`, `function sendText`, `function sendToolCall`, `function connect`, `function shot`, `function key`, `function waitFor`, `function waitReady`, `function sendPrompt`, `const root`, `const cdpPort`, `const sleep`, `const tmp`, `const xdg`, `const profile`, `const workspace`, `const agentDir`, `const mockRequests`, `const mock`, `const mockPort`, `const sessionId`, `const workspaceSlug`, `const sessionDir`, `const sessionPath`, `const lines`, `const env`, `const logs`, `const child`, `const ws`, `const consoleEvents`, `const metrics`, `const fail`, `const ok`, `const modeEntry`, `const swarmEntry`, `const modeLabel`, `const agentLabel`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:http`, `node:os`, `node:path`

#### `evals/cases/modes-extension.mjs`
_JavaScript · 136 LOC · source · 22 элементов_

- **Элементы:** `const jiti`, `const planMod`, `const planExtension`, `const hooks`, `const activeTools`, `const allTools`, `const entries`, `const sent`, `const pi`, `const ctx`, `const emit`, `const assert`, `const promptSection`, `const section`, `const swarmMod`, `const swarmExtension`, `const sh`, `const se`, `const spi`, `const sctx`, `const semit`, `const sev`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)

#### `evals/cases/nook-lib.mjs`
_JavaScript · 44 LOC · source · 4 элементов_

- **Элементы:** `const mod`, `const run`, `const cases`, `const fail`
- **Исходящие связи:** → `node_modules/esbuild/lib/main.js` (import, не найден)
- **Внешние импорты:** `node:url`

#### `evals/cases/nook-ui.mjs`
_JavaScript · 253 LOC · source · 10 элементов_

- **Элементы:** `function holdThink`, `function nookInfo`, `function waitState`, `function shotNook`, `function submit`, `const temp`, `const logs`, `const app`, `const mock`, `const thinkRelease`
- **Внешние импорты:** `node:fs`, `node:path`

#### `evals/cases/plan-extension.mjs`
_JavaScript · 102 LOC · source · 21 элементов_

- **Элементы:** `const jiti`, `const mod`, `const planExtension`, `const hooks`, `const commands`, `const shortcuts`, `const tools`, `const activeTools`, `const allTools`, `const entries`, `const notices`, `const statuses`, `const pi`, `const ctx`, `const emit`, `const assert`, `const results`, `const ev`, `const blocked`, `const tempRm`, `const normalEdit`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)

#### `evals/cases/recall-indexer.mjs`
_JavaScript · 220 LOC · source · 2 элементов_

- **Элементы:** `const assert`, `const root`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`, `node:sqlite`

#### `evals/cases/recall.mjs`
_JavaScript · 431 LOC · source · 5 элементов_

- **Элементы:** `function typeRecallQuery`, `const temp`, `const logs`, `const mock`, `const app`
- **Внешние импорты:** `node:fs`, `node:path`

#### `evals/cases/rewind.mjs`
_JavaScript · 312 LOC · source · 5 элементов_

- **Элементы:** `function waitForFile`, `const temp`, `const logs`, `const mock`, `const app`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:path`

#### `evals/cases/rich-media-lib.mjs`
_JavaScript · 216 LOC · source · 15 элементов_

- **Элементы:** `const lib`, `const fail`, `const ok`, `const rejectsSync`, `const local`, `const remote`, `const data`, `const cfg`, `const custom`, `const lru`, `const PNG`, `const requests`, `const server`, `const port`, `const base`
- **Исходящие связи:** → `node_modules/esbuild/lib/main.js` (import, не найден), → `node_modules/jiti/lib/jiti.mjs` (import, не найден)
- **Внешние импорты:** `node:http`, `node:url`

#### `evals/cases/rich-media.mjs`
_JavaScript · 380 LOC · source · 13 элементов_

- **Элементы:** `function buildRichMarkdown`, `function buildStreamMarkdown`, `const PNG_B64`, `const PNG`, `const requests`, `const streamRelease`, `const server`, `const port`, `const base`, `const temp`, `const logs`, `const app`, `const mock`
- **Внешние импорты:** `node:http`, `node:fs`, `node:path`

#### `evals/cases/runtime-state.mjs`
_JavaScript · 132 LOC · source · 21 элементов_

- **Элементы:** `function harness`, `function promptText`, `const jiti`, `const planMod`, `const planExtension`, `const swarmMod`, `const swarmExtension`, `const sp`, `const plan`, `const swarm`, `const assert`, `const buildSwarm`, `const planSole`, `const askSole`, `const buildSole`, `const ev`, `const swarmSection`, `const subGuid`, `const swGuid`, `const built`, `const keys`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)

#### `evals/cases/scrape.mjs`
_JavaScript · 73 LOC · source · 4 элементов_

- **Элементы:** `const assert`, `const rejects`, `const root`, `const server`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден), → `evals/lib/fixture-server.mjs` (import)
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`

#### `evals/cases/search.mjs`
_JavaScript · 91 LOC · source · 4 элементов_

- **Элементы:** `const assert`, `const root`, `const agentDir`, `const server`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден), → `evals/lib/fixture-server.mjs` (import)
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`

#### `evals/cases/sidebar-working.mjs`
_JavaScript · 144 LOC · source · 4 элементов_

- **Элементы:** `const temp`, `const logs`, `const mock`, `const app`

#### `evals/cases/skills.mjs`
_JavaScript · 229 LOC · source · 7 элементов_

- **Элементы:** `const assert`, `const tmp`, `const agentDir`, `const project`, `const home`, `const savedHome`, `const writeSkill`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`

#### `evals/cases/speed-context.mjs`
_JavaScript · 132 LOC · source · 4 элементов_

- **Элементы:** `const temp`, `const logs`, `const mock`, `const app`

#### `evals/cases/stream-lib.mjs`
_JavaScript · 151 LOC · source · 2 элементов_

- **Элементы:** `const fail`, `const ok`
- **Исходящие связи:** → `node_modules/esbuild/lib/main.js` (import, не найден)
- **Внешние импорты:** `node:url`

#### `evals/cases/streaming-ui.mjs`
_JavaScript · 517 LOC · source · 12 элементов_

- **Элементы:** `const temp`, `const logs`, `const mock`, `const app`, `const ANSWER_PIECES`, `const ANSWER_FINAL`, `const ANSWER_FULL`, `const ANSWER_FULL_LENGTH`, `const FIRST_BLOCK_MIN`, `const THINK_PIECES`, `const THINK_FULL`, `const FINAL_THINK_TEXT`

#### `evals/cases/swarm-apply.mjs`
_JavaScript · 166 LOC · source · 6 элементов_

- **Элементы:** `const assert`, `const git`, `const tmp`, `const repo`, `const agentDir`, `const runtime`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:os`, `node:path`

#### `evals/cases/swarm-contract.mjs`
_JavaScript · 283 LOC · source · 28 элементов_

- **Элементы:** `const jiti`, `const load`, `const planExtension`, `const swarmExtension`, `const toolsCatalogExtension`, `const assert`, `const baselineTools`, `const registered`, `const activeTools`, `const hooks`, `const commands`, `const entries`, `const notices`, `const statuses`, `const pi`, `const ctx`, `const emit`, `const setCombo`, `const promptFor`, `const blockOf`, `const combos`, `const expectedByCombo`, `const order`, `const finalPrompt`, `const solePrompt`, `const finalBlock`, `const planEntries`, `const lastPlanEntry`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)

#### `evals/cases/swarm-delegation.mjs`
_JavaScript · 590 LOC · source · 21 элементов_

- **Элементы:** `function childReply`, `function childStreamingReply`, `function isChildRequest`, `function parentRequestsFor`, `function childRequestsFor`, `function submit`, `function selectAgent`, `function selectMode`, `function nookState`, `function openMissionControl`, `function closeModal`, `function swarmGroups`, `function toolResultFor`, `function expandToolCard`, `const temp`, `const logs`, `const app`, `const mock`, `const activeChildren`, `const maxActiveChildren`, `const forbiddenChildSeen`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:path`

#### `evals/cases/swarm-events.mjs`
_JavaScript · 239 LOC · source · 4 элементов_

- **Элементы:** `const root`, `const assert`, `const tmp`, `const bundleDir`
- **Исходящие связи:** → `node_modules/esbuild/lib/main.js` (import, не найден)
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`, `node:url`

#### `evals/cases/swarm-extension.mjs`
_JavaScript · 309 LOC · source · 25 элементов_

- **Элементы:** `const WITH`, `const server`, `const bridgeUrl`, `const bridgeToken`, `const spawnBodies`, `const cancelBodies`, `const extendBodies`, `const steerBodies`, `const recallBodies`, `const hangRes`, `const jiti`, `const mod`, `const ext`, `const hooks`, `const commands`, `const tools`, `const entries`, `const notices`, `const statuses`, `const activeTools`, `const pi`, `const ctx`, `const emit`, `const assert`, `const results`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (dynamic import, не найден)
- **Внешние импорты:** `node:http`

#### `evals/cases/swarm-names.mjs`
_JavaScript · 75 LOC · source · 18 элементов_

- **Элементы:** `const assert`, `const jiti`, `const mod`, `const adjectives`, `const names`, `const poolSize`, `const makeRng`, `const single`, `const batchA`, `const batchB`, `const avoid`, `const batchC`, `const fullPool`, `const resetSingle`, `const resetBatch`, `const stableA`, `const stableB`, `const stableC`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)

#### `evals/cases/swarm-runtime.mjs`
_JavaScript · 621 LOC · source · 24 элементов_

- **Элементы:** `function chunk`, `function sendText`, `function sendToolCall`, `function sendPartialSlow`, `const root`, `const sleep`, `const tmp`, `const agentDir`, `const workspace`, `const bundleDir`, `const requests`, `const active`, `const maxActive`, `const toolMode`, `const server`, `const mockPort`, `const stateEvents`, `const recordEvents`, `const runtime`, `const base`, `const briefA`, `const briefB`, `const results`, `const runtime2`
- **Исходящие связи:** → `node_modules/esbuild/lib/main.js` (import, не найден)
- **Внешние импорты:** `node:http`, `node:child_process`, `node:fs`, `node:os`, `node:path`, `node:url`

#### `evals/cases/swarm-ui.mjs`
_JavaScript · 574 LOC · source · 34 элементов_

- **Элементы:** `function chunk`, `function startStream`, `function sendText`, `function sendToolCall`, `function connect`, `function screenshot`, `const root`, `const cdpPort`, `const sleep`, `const tmp`, `const xdg`, `const profile`, `const workspace`, `const agentDir`, `const mockRequests`, `const mock`, `const mockPort`, `const sessionId`, `const workspaceSlug`, `const sessionDir`, `const sessionPath`, `const lines`, `const env`, `const logs`, `const child`, `const ws`, `const send`, `const evaluate`, `const consoleEvents`, `const assert`, `const setComposer`, `const sendComposer`, `const waitReady`, `const waitFor`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:http`, `node:os`, `node:path`

#### `evals/cases/todo-strip.mjs`
_JavaScript · 338 LOC · source · 37 элементов_

- **Элементы:** `function chunk`, `function startStream`, `function sendText`, `function sendToolCall`, `function connect`, `function shot`, `function key`, `function waitFor`, `const root`, `const cdpPort`, `const sleep`, `const tmp`, `const xdg`, `const profile`, `const workspace`, `const agentDir`, `const mockRequests`, `const liveTodoStep`, `const mock`, `const mockPort`, `const todoItems`, `const sessionId`, `const workspaceSlug`, `const sessionDir`, `const sessionPath`, `const now`, `const usage`, `const lines`, `const env`, `const logs`, `const child`, `const ws`, `const consoleEvents`, `const metrics`, `const fail`, `const ok`, `const stripInfo`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:http`, `node:os`, `node:path`

#### `evals/cases/tools-catalog.mjs`
_JavaScript · 82 LOC · source · 12 элементов_

- **Элементы:** `const assert`, `const jiti`, `const mod`, `const allTools`, `const activeTools`, `const hooks`, `const pi`, `const options`, `const catalog`, `const nextOptions`, `const fallbackHooks`, `const fallbackOptions`
- **Исходящие связи:** → `node_modules/jiti/lib/jiti.mjs` (import, не найден)

#### `evals/cases/workbench-ui.mjs`
_JavaScript · 295 LOC · source · 9 элементов_

- **Элементы:** `const temp`, `const logs`, `const mock`, `const app`, `const git`, `const clickTab`, `const openDeck`, `const setDeckValue`, `const setInputValue`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:path`

### `evals/lib/`

#### `evals/lib/assert.mjs`
_JavaScript · 26 LOC · source · 2 элементов_

- **Элементы:** `function createReporter`, `function assert`
- **Входящие ссылки:** ← `evals/lib/index.mjs` (import)

#### `evals/lib/electron.mjs`
_JavaScript · 179 LOC · source · 9 элементов_

- **Элементы:** `function waitFor`, `function killProcessGroup`, `function connectCdp`, `function launchElectron`, `function typeIntoComposer`, `function waitReady`, `function sendPrompt`, `function artifactPath`, `const sleep`
- **Исходящие связи:** → `evals/lib/paths.mjs` (import)
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:path`
- **Входящие ссылки:** ← `evals/lib/index.mjs` (import)

#### `evals/lib/fixture-server.mjs`
_JavaScript · 176 LOC · source · 2 элементов_

- **Элементы:** `function htmlPage`, `function startFixtureServer`
- **Внешние импорты:** `node:http`
- **Входящие ссылки:** ← `evals/cases/scrape.mjs` (import), ← `evals/cases/search.mjs` (import), ← `evals/lib/index.mjs` (import)

#### `evals/lib/fixtures.mjs`
_JavaScript · 133 LOC · source · 6 элементов_

- **Элементы:** `function workspaceSlug`, `function writeMockModelFiles`, `function assistantMessage`, `function userMessage`, `function writeSessionFixture`, `function writePrefs`
- **Внешние импорты:** `node:fs`, `node:path`
- **Входящие ссылки:** ← `evals/lib/index.mjs` (import)

#### `evals/lib/index.mjs`
_JavaScript · 8 LOC · source_

- **Исходящие связи:** → `evals/lib/paths.mjs` (import), → `evals/lib/temp.mjs` (import), → `evals/lib/assert.mjs` (import), → `evals/lib/mock-provider.mjs` (import), → `evals/lib/fixtures.mjs` (import), → `evals/lib/jiti.mjs` (import), → `evals/lib/electron.mjs` (import), → `evals/lib/fixture-server.mjs` (import)

#### `evals/lib/jiti.mjs`
_JavaScript · 44 LOC · source · 3 элементов_

- **Элементы:** `function createRepoJiti`, `function loadRepoModule`, `function makeExtensionRecorder`
- **Исходящие связи:** → `evals/lib/paths.mjs` (import)
- **Внешние импорты:** `jiti`
- **Входящие ссылки:** ← `evals/cases/browser-extension.mjs` (import), ← `evals/cases/checkpoints.mjs` (import), ← `evals/cases/lsp.mjs` (import), ← `evals/cases/mcp.mjs` (import), ← `evals/lib/index.mjs` (import)

#### `evals/lib/mock-provider.mjs`
_JavaScript · 144 LOC · source · 7 элементов_

- **Элементы:** `function chunk`, `function startStream`, `function sendText`, `function sendToolCall`, `function sendSlowStream`, `function parseMessages`, `function startMockProvider`
- **Внешние импорты:** `node:http`
- **Входящие ссылки:** ← `evals/lib/index.mjs` (import)

#### `evals/lib/paths.mjs`
_JavaScript · 7 LOC · source · 4 элементов_

- **Элементы:** `const ROOT`, `const ELECTRON_BIN`, `const EVAL_CDP_PORT`, `const ARTIFACTS_DIR`
- **Внешние импорты:** `node:path`, `node:url`
- **Входящие ссылки:** ← `evals/lib/electron.mjs` (import), ← `evals/lib/index.mjs` (import), ← `evals/lib/jiti.mjs` (import), ← `evals/run.mjs` (import)

#### `evals/lib/temp.mjs`
_JavaScript · 57 LOC · source · 2 элементов_

- **Элементы:** `function sanitizedEnv`, `function makeTempEnv`
- **Внешние импорты:** `node:fs`, `node:os`, `node:path`
- **Входящие ссылки:** ← `evals/lib/index.mjs` (import)

### `scripts/`

#### `scripts/build-electron.mjs`
_JavaScript · 64 LOC · source · 6 элементов_

- **Элементы:** `const root`, `const watch`, `const esmRequireBanner`, `const mainOptions`, `const workerOptions`, `const preloadOptions`
- **Внешние импорты:** `esbuild`, `node:url`, `node:path`, `node:module`

#### `scripts/delegation-eval.mjs`
_JavaScript · 527 LOC · source · 50 элементов_

- **Элементы:** `function readJson`, `function findFreePort`, `function writeIsolatedWorkspace`, `function prepareAgentDir`, `function selectAgent`, `function extractAssistantData`, `function runOnce`, `const args`, `const flag`, `const value`, `const RUNS`, `const LABEL`, `const ONLY_SCENARIO`, `const TIMEOUT_MS`, `const POSITIVE_THRESHOLD`, `const KEEP`, `const LIVE_AGENT_DIR`, `const sleepMs`, `const log`, `const liveAuth`, `const liveModels`, `const liveModelsStore`, `const liveSettings`, `const PROVIDER`, `const MODEL`, `const THINKING`, `const WORKSPACE_FILES`, `const SCENARIOS`, `const scenarios`, `const startedAt`, `const results`, `const positives`, `const negatives`, `const positiveDelegated`, `const negativeDelegated`, `const positiveAttempted`, `const negativeAttempted`, `const positiveRate`, `const negativeRate`, `const outcomesOk`, `const failures`, `const outcomeFailures`, `const passed`, `const summary`, `const reportsDir`, `const stamp`, `const base`, `const jsonPath`, `const mdPath`, `const md`
- **Внешние импорты:** `node:fs`, `node:net`, `node:os`, `node:path`, `node:url`

#### `scripts/dev.mjs`
_JavaScript · 49 LOC · source · 5 элементов_

- **Элементы:** `const root`, `const server`, `const url`, `const electronBin`, `const child`
- **Внешние импорты:** `vite`, `node:child_process`, `node:url`, `node:path`, `esbuild`

#### `scripts/install-linux.sh`
_Shell · 43 LOC · source_

- Элементы/связи не обнаружены автоматически.

#### `scripts/perf-smoke.mjs`
_JavaScript · 1098 LOC · source · 26 элементов_

- **Элементы:** `function log`, `function readTextIfExists`, `function makeFixtureSession`, `function writeIsolatedConfig`, `function startMockProvider`, `function connectCdp`, `function childEnv`, `function listProcesses`, `function measureIdleCpu`, `function frameStats`, `function readSystemCpuSnapshot`, `function collectSystemDiagnostics`, `function main`, `const root`, `const electronBin`, `const cdpPort`, `const sleep`, `const keepTemp`, `const tmpRoot`, `const xdg`, `const profile`, `const workspace`, `const legacyDir`, `const sessionId`, `const thresholds`, `const scriptPath`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:http`, `node:os`, `node:path`, `node:url`

#### `scripts/rpc-smoke.mjs`
_JavaScript · 175 LOC · source · 19 элементов_

- **Элементы:** `function handleLine`, `function command`, `function assert`, `function main`, `const root`, `const entry`, `const electron`, `const cwd`, `const args`, `const cleanSmoke`, `const child`, `const decoder`, `const buffer`, `const nextId`, `const pending`, `const events`, `const extensionUi`, `const stderr`, `const parseFailures`
- **Внешние импорты:** `node:child_process`, `node:string_decoder`, `node:fs`, `node:path`, `node:url`

#### `scripts/terminal-smoke.mjs`
_JavaScript · 805 LOC · source · 28 элементов_

- **Элементы:** `function log`, `function assert`, `function approx`, `function makeFixtureSession`, `function writeFixture`, `function childEnv`, `function connectCdp`, `function waitFor`, `function pressKey`, `function typeTerminalCommand`, `function terminalRowsText`, `function findTerminalProcesses`, `function main`, `const root`, `const electronBin`, `const cdpPort`, `const keepTemp`, `const screenshotPath`, `const sleep`, `const tmpRoot`, `const xdg`, `const profile`, `const workspaceA`, `const workspaceB`, `const legacyDir`, `const agentDir`, `const sessionIdA`, `const sessionIdB`
- **Внешние импорты:** `node:child_process`, `node:fs`, `node:os`, `node:path`, `node:url`

#### `scripts/vendor-pi.mjs`
_JavaScript · 55 LOC · source · 8 элементов_

- **Элементы:** `const root`, `const piSrc`, `const providerSrc`, `const jitiSrc`, `const vendor`, `const piOut`, `const providerOut`, `const rpcEntry`
- **Внешние импорты:** `node:fs/promises`, `node:fs`, `node:path`, `node:url`

### `src/`

#### `src/App.tsx`
_TypeScript · 210 LOC · source · 4 элементов_

- **Элементы:** `function App`, `const TerminalPanel`, `const BrowserPanel`, `const PANEL_KEYS`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/keymap.ts` (import), → `src/components/TitleBar.tsx` (import), → `src/components/Sidebar.tsx` (import), → `src/components/TopBar.tsx` (import), → `src/components/chat/MessageList.tsx` (import), → `src/components/TodoStrip.tsx` (import), → `src/components/Composer.tsx` (import), → `src/components/ModalHost.tsx` (import), → `src/components/ExtensionDialogHost.tsx` (import), → `src/components/Toasts.tsx` (import), → `src/components/TerminalPanel.tsx` (dynamic import), → `src/components/BrowserPanel.tsx` (dynamic import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/main.tsx` (import)

#### `src/main.tsx`
_TypeScript · 46 LOC · source · 2 элементов_

- **Элементы:** `const sessionsRefreshTimer`, `const scheduleSessionsRefresh`
- **Исходящие связи:** → `src/App.tsx` (import), → `src/state/store.ts` (import), → `src/styles/tokens.css` (side-effect import), → `src/styles/base.css` (side-effect import), → `src/styles/app.css` (side-effect import), → `src/styles/signature.css` (side-effect import)
- **Внешние импорты:** `react`, `react-dom`
- **Входящие ссылки:** ← `index.html` (asset/ref)

#### `src/types.ts`
_TypeScript · 1377 LOC · source · 113 элементов_

- **Элементы:** `interface WorkbenchTarget`, `interface WorkbenchState`, `interface ModalPayloadMap`, `interface AppInfo`, `interface MigrationResult`, `interface MigrationInfo`, `interface SessionInfo`, `interface GitFileChange`, `interface GitCommit`, `interface GitRemote`, `interface GitBranch`, `interface GitStash`, `interface GitInfo`, `interface GitQuickInfo`, `interface GitFileDiff`, `interface GitCommitDiff`, `interface SwarmUsage`, `interface SwarmInterimSummary`, `interface SwarmFinalReport`, `interface SwarmTimelineEvent`, `interface SwarmTranscriptEvent`, `interface SwarmTranscriptResult`, `interface SwarmAgentState`, `interface SwarmGroupState`, `interface CheckpointFileStat`, `interface CheckpointInfo`, `interface CheckpointDiff`, `interface CheckpointPairDiff`, `interface RestoreCheckpointResult`, `interface WorktreeDiffResult`, `interface SwarmApplyResult`, `interface SwarmApplyGroupResult`, `interface SwarmRecord`, `interface MemoryFileInfo`, `interface MemoryFactSummary`, `interface MemoryFact`, `interface MemorySearchResult`, `interface MemoryIndexInfo`, `interface Prefs`, `interface ToolExecution`, `interface UIMessage`, `interface TodoItem`, `interface PlanState`, `interface ExtensionDialog`, `interface ToastItem`, `interface StatusItem`, `interface ModelInfo`, `interface RpcCommandItem`, `interface QueueState`, `interface SessionStats`, `interface RpcRecord`, `interface TerminalSessionInfo`, `interface TerminalDataEvent`, `interface TerminalExitEvent`, `interface RemoteImageFetchResult`, `interface WorkspaceFileList`, `interface WorkspaceFileReadResult`, `interface StagedAttachment`, `interface PromptAttachment`, `interface PromptImageAttachment`, `interface PendingEdit`, `interface RecallSearchResult`, `interface RecallSearchPayload`, `interface RecallSearchPage`, `interface RecallExportResult`, `interface FlightEventSummary`, `interface FlightEventDetailData`, `interface FlightEventDetailResult`, `interface FlightTimelineResult`, `interface RecallStats`, `interface RecallProgress`, `interface RecallJumpTarget`, `interface RecallJump`, `interface BrowserSettings`, `interface BrowserTabInfo`, `interface BrowserBounds`, `interface BrowserState`, `interface BrowserHistoryEntry`, `interface BrowserFindResult`, `interface SearchResultItem`, `interface SearchAttempt`, `interface SearchQueryResult`, `interface PublicProviderInfo`, `interface PublicSearchConfig`, `interface ProviderTestResult`, `interface BrowserBridgeInfo`, `interface ScrapePageResult`, `interface CompactionSettingsResult`, `interface McpServerInfo`, `interface McpState`, `interface McpSetEnabledResult`, `interface LspServerInfo`, `interface LspDiagnosticRange`, `interface LspDiagnostic`, `interface LspFileDiagnostics`, `interface LspDiagnosticsSummary`, `interface LspFileCheckResult`, `interface SkillEntry`, `interface SkillSourceInfo`, `interface SkillsState`, `interface SkillFileResult`, `interface SkillSetEnabledResult`, `type WorkbenchTab`, `type Loose`, `type SwarmIsolation`, `type SwarmAgentStatus`, `type SwarmGroupStatus`, `type AgentMode`, `type FlightEventKind`, `type FlightEventGroup`, `type McpScope`, `type McpTransportKind`, `type McpServerStatus`
- **Входящие ссылки:** ← `src/components/BrowserSettingsSection.tsx` (import), ← `src/components/chat/MessageItem.tsx` (import), ← `src/components/chat/MessageList.tsx` (import), ← `src/components/chat/ToolCard.tsx` (import), ← `src/components/CommandDeck.tsx` (import), ← `src/components/Composer.tsx` (import), ← `src/components/ExtensionDialogHost.tsx` (import), ← `src/components/GitPanel.tsx` (import), ← `src/components/NookOffice.tsx` (import), ← `src/components/RecallModal.tsx` (import), ← `src/components/RewindModal.tsx` (import), ← `src/components/Sidebar.tsx` (import), ← `src/components/SkillsPanel.tsx` (import), ← `src/components/SwarmBoard.tsx` (import), ← `src/components/SwarmPanel.tsx` (import), ← `src/components/TerminalSession.tsx` (import), ← `src/components/TodoStrip.tsx` (import), ← `src/components/Workbench.tsx` (import), ← `src/lib/attachments.ts` (import), ← `src/lib/context.ts` (import), ← `src/lib/messages.ts` (import), ← `src/lib/nook.ts` (import), ← `src/lib/office.ts` (import), ← `src/lib/swarm-events.ts` (import), ← `src/lib/swarm-graph.ts` (import)

#### `src/vite-env.d.ts`
_TypeScript · 1 LOC · source_

- Элементы/связи не обнаружены автоматически.

### `src/components/`

#### `src/components/BrowserPanel.tsx`
_TypeScript · 847 LOC · source · 9 элементов_

- **Элементы:** `function loadBrowserWidth`, `function clampWidth`, `function looksLikeBrowserUrl`, `function domainOf`, `function providerLabel`, `function BrowserPanel`, `const WIDTH_KEY`, `const MIN_WIDTH`, `const MAX_WIDTH`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/App.tsx` (dynamic import)

#### `src/components/BrowserSettingsSection.tsx`
_TypeScript · 376 LOC · source · 2 элементов_

- **Элементы:** `function maskStatus`, `function BrowserSettingsSection`
- **Исходящие связи:** → `src/types.ts` (import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import)

#### `src/components/ChipSelect.tsx`
_TypeScript · 167 LOC · source · 3 элементов_

- **Элементы:** `function ChipSelect`, `interface ChipSelectOption`, `interface ChipSelectProps`
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/components/Composer.tsx` (import)

#### `src/components/CommandDeck.tsx`
_TypeScript · 504 LOC · source · 4 элементов_

- **Элементы:** `function CommandDeck`, `type DeckRow`, `const ACTION_ICONS`, `const SECTION_LABELS`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/components/ModalShell.tsx` (import), → `src/lib/format.ts` (import), → `src/lib/commands.ts` (import), → `src/types.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import)

#### `src/components/Composer.tsx`
_TypeScript · 1004 LOC · source · 12 элементов_

- **Элементы:** `function clampTextBudget`, `function mergeAttachments`, `function queuedLabel`, `function attachmentMatchesMention`, `function insertMentionToken`, `function Composer`, `type ComposerAttachment`, `type AgentChoice`, `const MODE_META`, `const MODE_ICONS`, `const MODE_OPTIONS`, `const AGENT_OPTIONS`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/types.ts` (import), → `src/lib/format.ts` (import), → `src/components/ContextRing.tsx` (import), → `src/components/ChipSelect.tsx` (import), → `src/components/ComposerContextMenu.tsx` (import), → `src/components/MoreMenu.tsx` (import), → `src/components/NookCompanion.tsx` (import), → `src/components/Spinner.tsx` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/App.tsx` (import)

#### `src/components/ComposerContextMenu.tsx`
_TypeScript · 244 LOC · source · 3 элементов_

- **Элементы:** `function ComposerContextMenu`, `interface ComposerContextMenuProps`, `interface ContextMenuItem`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import), → `src/lib/context.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/Composer.tsx` (import)

#### `src/components/ConfirmDialog.tsx`
_TypeScript · 38 LOC · source · 2 элементов_

- **Элементы:** `function ConfirmDialog`, `interface ConfirmDialogProps`
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/Sidebar.tsx` (import)

#### `src/components/ContextRing.tsx`
_TypeScript · 70 LOC · source · 1 элементов_

- **Элементы:** `function ContextRing`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import), → `src/lib/context.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/Composer.tsx` (import), ← `src/components/TopBar.tsx` (import)

#### `src/components/DiagnosticsPanel.tsx`
_TypeScript · 266 LOC · source · 4 элементов_

- **Элементы:** `function severityLabel`, `function severityClass`, `function formatClock`, `function DiagnosticsPanel`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import), → `src/components/Spinner.tsx` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import), ← `src/components/Workbench.tsx` (import)

#### `src/components/ExtensionDialogHost.tsx`
_TypeScript · 150 LOC · source · 1 элементов_

- **Элементы:** `function ExtensionDialogHost`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/types.ts` (import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/App.tsx` (import)

#### `src/components/FlightRecorderModal.tsx`
_TypeScript · 588 LOC · source · 4 элементов_

- **Элементы:** `function eventIcon`, `function formatFullDate`, `function FlightRecorderModal`, `const FILTERS`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import)

#### `src/components/GitPanel.tsx`
_TypeScript · 849 LOC · source · 13 элементов_

- **Элементы:** `function splitPath`, `function relativeDate`, `function parseDiffRows`, `function DiffViewer`, `function statusBadge`, `function CopyButton`, `function ChangedFileRow`, `function EmptyState`, `function GitPanel`, `interface DiffRow`, `type GitTab`, `type DiffSide`, `type FileGroup`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/components/Spinner.tsx` (import), → `src/lib/format.ts` (import), → `src/types.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import), ← `src/components/RewindModal.tsx` (import), ← `src/components/SwarmPanel.tsx` (import), ← `src/components/Workbench.tsx` (import)

#### `src/components/LogoMark.tsx`
_TypeScript · 185 LOC · source · 17 элементов_

- **Элементы:** `function addWaveTicker`, `function removeWaveTicker`, `function sample`, `function prefersReducedMotion`, `interface LogoMarkProps`, `interface CubeDef`, `type WaveTicker`, `const FILLS`, `const CUBES`, `const WAVE_MS`, `const waveTickers`, `const waveTimer`, `const OPACITY_POINTS`, `const SCALE_POINTS`, `const LIFT_POINTS`, `const GLOW_POINTS`, `const LogoMark`
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/chat/EmptyState.tsx` (import), ← `src/components/chat/MessageItem.tsx` (import), ← `src/components/ModalHost.tsx` (import), ← `src/components/Sidebar.tsx` (import), ← `src/components/TitleBar.tsx` (import)

#### `src/components/MarkdownImage.tsx`
_TypeScript · 216 LOC · source · 6 элементов_

- **Элементы:** `function errorMessage`, `function MarkdownImage`, `interface CachedImage`, `type LoadState`, `const imageCache`, `const pendingImages`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/rich-media.ts` (import), → `src/components/MediaLightbox.tsx` (import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/components/chat/Markdown.tsx` (import), ← `src/components/chat/MessageItem.tsx` (import)

#### `src/components/McpPanel.tsx`
_TypeScript · 287 LOC · source · 2 элементов_

- **Элементы:** `function statusLabel`, `function McpPanel`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import), → `src/components/Spinner.tsx` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import)

#### `src/components/MediaLightbox.tsx`
_TypeScript · 54 LOC · source · 1 элементов_

- **Элементы:** `function MediaLightbox`
- **Внешние импорты:** `react`, `react-dom`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/components/MarkdownImage.tsx` (import), ← `src/components/MermaidBlock.tsx` (import)

#### `src/components/MermaidBlock.tsx`
_TypeScript · 286 LOC · source · 13 элементов_

- **Элементы:** `function cssToken`, `function readPalette`, `function loadMermaid`, `function cacheKey`, `function enqueueMermaidRender`, `function cleanMermaidError`, `function MermaidBlock`, `type MermaidState`, `const svgCache`, `const mermaidPromise`, `const mermaidInitialized`, `const renderChain`, `const renderSeq`
- **Исходящие связи:** → `src/lib/rich-media.ts` (import), → `src/components/MediaLightbox.tsx` (import)
- **Внешние импорты:** `react`, `mermaid`
- **Входящие ссылки:** ← `src/components/chat/Markdown.tsx` (import)

#### `src/components/ModalHost.tsx`
_TypeScript · 710 LOC · source · 15 элементов_

- **Элементы:** `function ModelPicker`, `function ThinkingPicker`, `function RenameModal`, `function ForkPicker`, `function SettingsModal`, `function ShortcutsModal`, `function AboutModal`, `function PanelModal`, `function SwarmModal`, `function GitModal`, `function McpModal`, `function DiagnosticsModal`, `function SkillsModal`, `function ModalHost`, `const THINKING_HINTS`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/components/ModalShell.tsx` (import), → `src/components/LogoMark.tsx` (import), → `src/lib/format.ts` (import), → `src/components/Panels.tsx` (import), → `src/components/GitPanel.tsx` (import), → `src/components/SwarmPanel.tsx` (import), → `src/components/RecallModal.tsx` (import), → `src/components/BrowserSettingsSection.tsx` (import), → `src/components/RewindModal.tsx` (import), → `src/components/FlightRecorderModal.tsx` (import), → `src/components/McpPanel.tsx` (import), → `src/components/DiagnosticsPanel.tsx` (import), → `src/components/SkillsPanel.tsx` (import), → `src/lib/keymap.ts` (import), → `src/components/CommandDeck.tsx` (import), → `src/components/Workbench.tsx` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/App.tsx` (import)

#### `src/components/ModalShell.tsx`
_TypeScript · 100 LOC · source · 1 элементов_

- **Элементы:** `function ModalShell`
- **Исходящие связи:** → `src/state/store.ts` (import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/components/CommandDeck.tsx` (import), ← `src/components/ModalHost.tsx` (import), ← `src/components/Workbench.tsx` (import)

#### `src/components/MoreMenu.tsx`
_TypeScript · 351 LOC · source · 2 элементов_

- **Элементы:** `function MoreMenu`, `interface MoreMenuProps`
- **Исходящие связи:** → `src/state/store.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/Composer.tsx` (import), ← `src/components/TopBar.tsx` (import)

#### `src/components/NookCompanion.tsx`
_TypeScript · 141 LOC · source · 2 элементов_

- **Элементы:** `function prefersReducedMotion`, `function NookCompanion`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/nook.ts` (import), → `src/components/NookFigure.tsx` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/Composer.tsx` (import)

#### `src/components/NookFigure.tsx`
_TypeScript · 466 LOC · source · 23 элементов_

- **Элементы:** `function u`, `function Box`, `function Body`, `function EyesOpen`, `function EyesClosed`, `function Person`, `function Hand`, `function MiniMark`, `function Laptop`, `function OpenBook`, `function Notebook`, `function Pencil`, `function TerminalCard`, `function BrowserWindow`, `function SwarmGrid`, `function OrbitCells`, `function Sparkles`, `function SleepDots`, `function Crack`, `function Pose`, `function buildPoses`, `function NookFigure`, `interface NookFigureProps`
- **Исходящие связи:** → `src/lib/nook.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/NookCompanion.tsx` (import), ← `src/components/NookOffice.tsx` (import)

#### `src/components/NookOffice.tsx`
_TypeScript · 697 LOC · source · 8 элементов_

- **Элементы:** `function prefersReducedMotion`, `function formatClock`, `function statusLabel`, `function transcriptKindLabel`, `function TranscriptEntry`, `function NookOffice`, `interface NookOfficeProps`, `type DrawerTab`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/office.ts` (import), → `src/lib/swarm-events.ts` (import), → `src/types.ts` (import), → `src/components/NookFigure.tsx` (import), → `src/components/Spinner.tsx` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/SwarmPanel.tsx` (import)

#### `src/components/Panels.tsx`
_TypeScript · 1052 LOC · source · 6 элементов_

- **Элементы:** `function PlanPanel`, `function TodoStatusIcon`, `function TodoPanel`, `function MemoryPanel`, `function CompactionSection`, `function ContextPanel`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import), → `src/lib/context.ts` (import), → `src/components/chat/Markdown.tsx` (import), → `src/components/Spinner.tsx` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import), ← `src/components/Workbench.tsx` (import)

#### `src/components/RecallModal.tsx`
_TypeScript · 789 LOC · source · 13 элементов_

- **Элементы:** `function HighlightedText`, `function roleIcon`, `function roleLabel`, `function normalizeTime`, `function loadStoredRecallState`, `function saveStoredRecallState`, `function RecallModal`, `interface ChatGroup`, `interface StoredRecallState`, `type Tab`, `const HIGHLIGHT_OPEN`, `const HIGHLIGHT_CLOSE`, `const RECALL_STORAGE_KEY`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/types.ts` (import), → `src/lib/format.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import)

#### `src/components/RewindModal.tsx`
_TypeScript · 701 LOC · source · 5 элементов_

- **Элементы:** `function toolIcon`, `function formatClock`, `function fullDate`, `function statusLabel`, `function RewindModal`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/types.ts` (import), → `src/lib/format.ts` (import), → `src/components/GitPanel.tsx` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import)

#### `src/components/Sidebar.tsx`
_TypeScript · 420 LOC · source · 3 элементов_

- **Элементы:** `function loadPinned`, `function Sidebar`, `const PINNED_KEY`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import), → `src/types.ts` (import), → `src/components/LogoMark.tsx` (import), → `src/components/ConfirmDialog.tsx` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/App.tsx` (import)

#### `src/components/SkillsPanel.tsx`
_TypeScript · 305 LOC · source · 3 элементов_

- **Элементы:** `function sourceIcon`, `function scopeLabel`, `function SkillsPanel`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import), → `src/components/Spinner.tsx` (import), → `src/types.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import)

#### `src/components/Spinner.tsx`
_TypeScript · 28 LOC · source · 1 элементов_

- **Элементы:** `function Spinner`
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/chat/ToolCard.tsx` (import), ← `src/components/Composer.tsx` (import), ← `src/components/DiagnosticsPanel.tsx` (import), ← `src/components/GitPanel.tsx` (import), ← `src/components/McpPanel.tsx` (import), ← `src/components/NookOffice.tsx` (import), ← `src/components/Panels.tsx` (import), ← `src/components/SkillsPanel.tsx` (import), ← `src/components/SwarmPanel.tsx` (import), ← `src/components/Workbench.tsx` (import)

#### `src/components/SwarmBoard.tsx`
_TypeScript · 148 LOC · source · 3 элементов_

- **Элементы:** `function SwarmBoard`, `interface SwarmBoardProps`, `const STATUS_LABEL`
- **Исходящие связи:** → `src/lib/swarm-graph.ts` (import), → `src/types.ts` (import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/components/SwarmPanel.tsx` (import)

#### `src/components/SwarmPanel.tsx`
_TypeScript · 1399 LOC · source · 13 элементов_

- **Элементы:** `function roleIcon`, `function StatusGlyph`, `function modelShort`, `function isAgentActive`, `function SwarmAgentRow`, `function SwarmGroupCard`, `function SwarmPanel`, `interface SwarmPanelProps`, `type SwarmFilter`, `type SwarmView`, `const STATUS_LABEL`, `const ISOLATION_LABEL`, `const ROLE_GUIDE`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import), → `src/types.ts` (import), → `src/components/Spinner.tsx` (import), → `src/components/GitPanel.tsx` (import), → `src/components/NookOffice.tsx` (import), → `src/components/SwarmBoard.tsx` (import), → `src/lib/swarm-review.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import)

#### `src/components/TerminalPanel.tsx`
_TypeScript · 285 LOC · source · 7 элементов_

- **Элементы:** `function makeInitialMeta`, `function TerminalPanel`, `interface TerminalTab`, `const DEFAULT_HEIGHT`, `const MIN_HEIGHT`, `const MAX_VIEWPORT_FRACTION`, `const MAX_TABS`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import), → `src/components/TerminalSession.tsx` (import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/App.tsx` (dynamic import)

#### `src/components/TerminalSession.tsx`
_TypeScript · 372 LOC · source · 8 элементов_

- **Элементы:** `function cssToken`, `function withAlpha`, `function buildTerminalTheme`, `interface TerminalMeta`, `interface TerminalSessionHandle`, `interface TerminalSessionProps`, `type TerminalStatus`, `const TerminalSession`
- **Исходящие связи:** → `src/types.ts` (import)
- **Внешние импорты:** `react`, `@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-web-links`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/components/TerminalPanel.tsx` (import)

#### `src/components/TitleBar.tsx`
_TypeScript · 106 LOC · source · 2 элементов_

- **Элементы:** `function formatElapsed`, `function TitleBar`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/components/LogoMark.tsx` (import), → `src/lib/format.ts` (import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/App.tsx` (import)

#### `src/components/Toasts.tsx`
_TypeScript · 29 LOC · source · 1 элементов_

- **Элементы:** `function Toasts`
- **Исходящие связи:** → `src/state/store.ts` (import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/App.tsx` (import)

#### `src/components/TodoStrip.tsx`
_TypeScript · 184 LOC · source · 2 элементов_

- **Элементы:** `function TodoStrip`, `const STATUS_META`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/types.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/App.tsx` (import)

#### `src/components/TopBar.tsx`
_TypeScript · 167 LOC · source · 1 элементов_

- **Элементы:** `function TopBar`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import), → `src/components/ContextRing.tsx` (import), → `src/components/MoreMenu.tsx` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/App.tsx` (import)

#### `src/components/Workbench.tsx`
_TypeScript · 543 LOC · source · 8 элементов_

- **Элементы:** `function targetSummary`, `function WorkbenchOverview`, `function WorkbenchFiles`, `function WorkbenchHistory`, `function WorkbenchBody`, `function WorkbenchModal`, `const TABS`, `const TAB_SUBTITLES`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/components/ModalShell.tsx` (import), → `src/components/GitPanel.tsx` (import), → `src/components/DiagnosticsPanel.tsx` (import), → `src/components/Panels.tsx` (import), → `src/components/Spinner.tsx` (import), → `src/lib/format.ts` (import), → `src/lib/commands.ts` (import), → `src/types.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/ModalHost.tsx` (import)

### `src/components/chat/`

#### `src/components/chat/chat-scroll-context.ts`
_TypeScript · 16 LOC · source · 3 элементов_

- **Элементы:** `function useChatScrollPin`, `interface ChatScrollController`, `const ChatScrollContext`
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/chat/MessageList.tsx` (import), ← `src/components/chat/PacedMarkdown.tsx` (import), ← `src/components/chat/ThinkingBlock.tsx` (import)

#### `src/components/chat/EmptyState.tsx`
_TypeScript · 70 LOC · source · 2 элементов_

- **Элементы:** `function EmptyState`, `const SUGGESTIONS`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/lib/format.ts` (import), → `src/components/LogoMark.tsx` (import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/components/chat/MessageList.tsx` (import)

#### `src/components/chat/Markdown.tsx`
_TypeScript · 220 LOC · source · 14 элементов_

- **Элементы:** `function escapeHtml`, `function highlightCode`, `function codeText`, `function markdownUrlTransform`, `function MarkdownImageRenderer`, `function AnimatedMarkdownChunk`, `const highlightCache`, `const HIGHLIGHT_CACHE_LIMIT`, `const CodeBlock`, `const MarkdownStreamingContext`, `const remarkPlugins`, `const markdownComponents`, `const MarkdownChunk`, `const Markdown`
- **Исходящие связи:** → `src/lib/rich-media.ts` (import), → `src/components/MarkdownImage.tsx` (import), → `src/components/MermaidBlock.tsx` (import)
- **Внешние импорты:** `react`, `react-markdown`, `remark-gfm`, `highlight.js`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/components/chat/MessageItem.tsx` (import), ← `src/components/chat/PacedMarkdown.tsx` (import), ← `src/components/chat/ToolCard.tsx` (import), ← `src/components/Panels.tsx` (import)

#### `src/components/chat/MessageItem.tsx`
_TypeScript · 462 LOC · source · 9 элементов_

- **Элементы:** `function CopyButton`, `function renderUserText`, `function UserMessage`, `function AssistantMessage`, `function NoticeMessage`, `function MessageItemInner`, `function sameMessageItemProps`, `interface MessageItemProps`, `const MessageItem`
- **Исходящие связи:** → `src/types.ts` (import), → `src/lib/messages.ts` (import), → `src/lib/attachments.ts` (import), → `src/components/LogoMark.tsx` (import), → `src/components/MarkdownImage.tsx` (import), → `src/components/chat/Markdown.tsx` (import), → `src/components/chat/PacedMarkdown.tsx` (import), → `src/components/chat/ThinkingBlock.tsx` (import), → `src/components/chat/ToolCard.tsx` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/chat/MessageList.tsx` (import)

#### `src/components/chat/MessageList.tsx`
_TypeScript · 390 LOC · source · 5 элементов_

- **Элементы:** `function normalizeMatch`, `function messageSearchText`, `function findRecallTarget`, `function MessageList`, `const PAGE_SIZE`
- **Исходящие связи:** → `src/state/store.ts` (import), → `src/components/chat/MessageItem.tsx` (import), → `src/components/chat/EmptyState.tsx` (import), → `src/lib/messages.ts` (import), → `src/components/chat/chat-scroll-context.ts` (import), → `src/types.ts` (import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/App.tsx` (import)

#### `src/components/chat/PacedMarkdown.tsx`
_TypeScript · 23 LOC · source · 1 элементов_

- **Элементы:** `function PacedMarkdown`
- **Исходящие связи:** → `src/components/chat/Markdown.tsx` (import), → `src/components/chat/chat-scroll-context.ts` (import), → `src/components/chat/useBlockReveal.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/chat/MessageItem.tsx` (import)

#### `src/components/chat/ThinkingBlock.tsx`
_TypeScript · 111 LOC · source · 2 элементов_

- **Элементы:** `const FadingThinkingText`, `const ThinkingBlock`
- **Исходящие связи:** → `src/components/chat/chat-scroll-context.ts` (import), → `src/components/chat/useBlockReveal.ts` (import)
- **Внешние импорты:** `react`, `@tabler/icons-react`
- **Входящие ссылки:** ← `src/components/chat/MessageItem.tsx` (import)

#### `src/components/chat/ToolCard.tsx`
_TypeScript · 788 LOC · source · 16 элементов_

- **Элементы:** `function ToolIcon`, `function toolStatus`, `function SwarmAgentGlyph`, `function summarizeTodoGroup`, `function TodoGroupCardInner`, `function sameTodoGroupProps`, `function ToolCardInner`, `function sameToolCardProps`, `interface ToolCardProps`, `interface TodoGroupCardProps`, `const DiffView`, `const TODO_STATUS_LABEL`, `const TodoInline`, `const SWARM_AGENT_STATUS_LABEL`, `const TodoGroupCard`, `const ToolCard`
- **Исходящие связи:** → `src/lib/format.ts` (import), → `src/lib/messages.ts` (import), → `src/types.ts` (import), → `src/components/chat/Markdown.tsx` (import), → `src/components/Spinner.tsx` (import), → `src/state/store.ts` (import)
- **Внешние импорты:** `react`, `diff`
- **Входящие ссылки:** ← `src/components/chat/MessageItem.tsx` (import)

#### `src/components/chat/useBlockReveal.ts`
_TypeScript · 98 LOC · source · 2 элементов_

- **Элементы:** `function useBlockReveal`, `interface BlockRevealState`
- **Исходящие связи:** → `src/lib/stream-block.ts` (import)
- **Внешние импорты:** `react`
- **Входящие ссылки:** ← `src/components/chat/PacedMarkdown.tsx` (import), ← `src/components/chat/ThinkingBlock.tsx` (import)

### `src/lib/`

#### `src/lib/attachments.ts`
_TypeScript · 426 LOC · source · 38 элементов_

- **Элементы:** `function nextAttachmentId`, `function extensionOf`, `function mimeTypeForFile`, `function isImageFile`, `function isImagePath`, `function isTextExtension`, `function isBinaryExtension`, `function bytesToBase64`, `function fileToDataUrl`, `function hasNullPrefix`, `function readBrowserFileAsAttachment`, `function attachmentFromWorkspaceRead`, `function escapeAttr`, `function unescapeAttr`, `function formatPromptWithAttachments`, `function parsePromptAttachments`, `function formatMentionText`, `function extractMentionTokens`, `function findMentionContext`, `function isSubsequence`, `function filterWorkspaceFiles`, `interface FileAttachmentResult`, `interface ParsedAttachmentMeta`, `interface ParsedPrompt`, `interface MentionContext`, `const MAX_ATTACHMENTS`, `const MAX_TEXT_FILE_CHARS`, `const MAX_TEXT_FILE_BYTES`, `const MAX_TEXT_TOTAL_CHARS`, `const MAX_IMAGE_BYTES`, `const MAX_BINARY_BYTES`, `const ATTACHMENT_START`, `const ATTACHMENT_END`, `const IMAGE_EXTENSIONS`, `const TEXT_EXTENSIONS`, `const BINARY_EXTENSIONS`, `const MIME_BY_EXT`, `const attachCounter`
- **Исходящие связи:** → `src/types.ts` (import)
- **Входящие ссылки:** ← `src/components/chat/MessageItem.tsx` (import), ← `src/state/store.ts` (import)

#### `src/lib/commands.ts`
_TypeScript · 191 LOC · source · 21 элементов_

- **Элементы:** `function isSubsequence`, `function matchesCommandQuery`, `function parseDeckQuery`, `function commandLabel`, `function commandMatchScore`, `function filterCommandSpecs`, `function rememberRecentCommand`, `function defaultRecentStorage`, `function loadRecentCommands`, `function saveRecentCommands`, `function recordRecentCommand`, `interface CommandDefinition`, `interface CommandContext`, `interface CommandSpec`, `interface DeckQuery`, `type DeckMode`, `type RecentStorage`, `const RECENT_COMMANDS_KEY`, `const RECENT_COMMANDS_LIMIT`, `const COMMAND_SPECS`, `const COMMAND_BY_ID`
- **Внешние импорты:** `,`
- **Входящие ссылки:** ← `src/components/CommandDeck.tsx` (import), ← `src/components/Workbench.tsx` (import)

#### `src/lib/context.ts`
_TypeScript · 113 LOC · source · 7 элементов_

- **Элементы:** `function estimateContentChars`, `function estimateMessageTokens`, `function effectiveContextBudget`, `function computeContextMeter`, `interface ContextMeter`, `interface ContextBudget`, `const ESTIMATED_IMAGE_CHARS`
- **Исходящие связи:** → `src/types.ts` (import)
- **Входящие ссылки:** ← `src/components/ComposerContextMenu.tsx` (import), ← `src/components/ContextRing.tsx` (import), ← `src/components/Panels.tsx` (import), ← `src/state/store.ts` (import)

#### `src/lib/format.ts`
_TypeScript · 72 LOC · source · 9 элементов_

- **Элементы:** `function formatTime`, `function dayGroup`, `function basenameOf`, `function homeShorten`, `function formatBytes`, `function formatDuration`, `function formatNumber`, `function formatCost`, `function cleanLabel`
- **Входящие ссылки:** ← `src/components/BrowserPanel.tsx` (import), ← `src/components/chat/EmptyState.tsx` (import), ← `src/components/chat/ToolCard.tsx` (import), ← `src/components/CommandDeck.tsx` (import), ← `src/components/Composer.tsx` (import), ← `src/components/ComposerContextMenu.tsx` (import), ← `src/components/ContextRing.tsx` (import), ← `src/components/DiagnosticsPanel.tsx` (import), ← `src/components/FlightRecorderModal.tsx` (import), ← `src/components/GitPanel.tsx` (import), ← `src/components/McpPanel.tsx` (import), ← `src/components/ModalHost.tsx` (import), ← `src/components/Panels.tsx` (import), ← `src/components/RecallModal.tsx` (import), ← `src/components/RewindModal.tsx` (import), ← `src/components/Sidebar.tsx` (import), ← `src/components/SkillsPanel.tsx` (import), ← `src/components/SwarmPanel.tsx` (import), ← `src/components/TerminalPanel.tsx` (import), ← `src/components/TitleBar.tsx` (import), ← `src/components/TopBar.tsx` (import), ← `src/components/Workbench.tsx` (import)

#### `src/lib/keymap.ts`
_TypeScript · 104 LOC · source · 12 элементов_

- **Элементы:** `function withMod`, `function plainKey`, `function panel`, `function matchShortcut`, `interface KeyEventLike`, `interface ShortcutDef`, `type ShortcutId`, `const mod`, `const plain`, `const key`, `const KEYMAP`, `const SHORTCUT_ROWS`
- **Входящие ссылки:** ← `src/App.tsx` (import), ← `src/components/ModalHost.tsx` (import)

#### `src/lib/messages.ts`
_TypeScript · 134 LOC · source · 9 элементов_

- **Элементы:** `function nextKey`, `function contentToText`, `function contentTextBlocks`, `function contentImages`, `function normalizeAssistantContent`, `function uiMessageFromRaw`, `function queueToTexts`, `function toolSummary`, `const keyCounter`
- **Исходящие связи:** → `src/types.ts` (import)
- **Входящие ссылки:** ← `src/components/chat/MessageItem.tsx` (import), ← `src/components/chat/MessageList.tsx` (import), ← `src/components/chat/ToolCard.tsx` (import)

#### `src/lib/nook.ts`
_TypeScript · 131 LOC · source · 12 элементов_

- **Элементы:** `function stateForTool`, `function nookStateFromSession`, `interface NookSessionSnapshot`, `type NookState`, `type NookLastOutcome`, `const NOOK_LABELS`, `const NOOK_STATES`, `const WORK_TYPE_TOOLS`, `const WORK_STUDY_TOOLS`, `const WORK_PLAN_TOOLS`, `const SWARM_TOOLS`, `const ASK_TOOLS`
- **Исходящие связи:** → `src/types.ts` (import)
- **Входящие ссылки:** ← `src/components/NookCompanion.tsx` (import), ← `src/components/NookFigure.tsx` (import), ← `src/lib/office.ts` (import)

#### `src/lib/office.ts`
_TypeScript · 244 LOC · source · 9 элементов_

- **Элементы:** `function activityTool`, `function officePlacementForAgent`, `function buildOfficeScene`, `interface OfficeAgentPlacement`, `interface OfficeScene`, `interface ZoneSlot`, `type OfficeZone`, `const ZONE_SLOTS`, `const OFFICE_ZONE_LABELS`
- **Исходящие связи:** → `src/lib/nook.ts` (import), → `src/types.ts` (import)
- **Входящие ссылки:** ← `src/components/NookOffice.tsx` (import)

#### `src/lib/rich-media.ts`
_TypeScript · 196 LOC · source · 11 элементов_

- **Элементы:** `function normalizeDataMime`, `function classifyImageSrc`, `function isMermaidLanguage`, `function buildMermaidConfig`, `class LruCache`, `interface ClassifiedImageSrc`, `interface MermaidPalette`, `type ImageSrcKind`, `const RASTER_DATA_RE`, `const NOCTURNE_MERMAID_PALETTE`, `const MERMAID_CACHE_LIMIT`
- **Входящие ссылки:** ← `src/components/chat/Markdown.tsx` (import), ← `src/components/MarkdownImage.tsx` (import), ← `src/components/MermaidBlock.tsx` (import)

#### `src/lib/stream-block.ts`
_TypeScript · 7 LOC · source · 2 элементов_

- **Элементы:** `const STREAM_BLOCK_INTERVAL_MS`, `const STREAM_BLOCK_FADE_MS`
- **Входящие ссылки:** ← `src/components/chat/useBlockReveal.ts` (import)

#### `src/lib/stream-markdown.ts`
_TypeScript · 312 LOC · source · 21 элементов_

- **Элементы:** `function sliceLines`, `function openFence`, `function closesFence`, `function splitMarkdownBlocks`, `function createStreamWordTracker`, `function resetStreamWordTracker`, `function commitStreamWordTracker`, `function countHastText`, `function transformStreamWords`, `function segmentStreamText`, `function createStreamWordPlugin`, `interface MarkdownSplit`, `interface LineSlice`, `interface StreamWordTracker`, `interface HastNode`, `interface StreamTextSegment`, `const LIST_ITEM_RE`, `const INDENTED_RE`, `const FENCE_OPEN_RE`, `const STREAM_WORD_FADE_MS`, `const STREAM_WORD_SKIP_TAGS`

#### `src/lib/swarm-events.ts`
_TypeScript · 124 LOC · source · 9 элементов_

- **Элементы:** `function truncationMarked`, `function pickText`, `function mergeSwarmGroup`, `function mergeSwarmGroups`, `function swarmEventKey`, `function mergeSwarmEvents`, `function swarmEventsForAgent`, `function activeSwarmAgents`, `function swarmEventSummary`
- **Исходящие связи:** → `src/types.ts` (import)
- **Входящие ссылки:** ← `src/components/NookOffice.tsx` (import), ← `src/state/store.ts` (import)

#### `src/lib/swarm-graph.ts`
_TypeScript · 155 LOC · source · 14 элементов_

- **Элементы:** `function isFailureStatus`, `function isDoneStatus`, `function buildSwarmGraph`, `interface SwarmGraphNode`, `interface SwarmGraphEdge`, `interface SwarmGraph`, `const COL_WIDTH`, `const ROW_HEIGHT`, `const NODE_PAD_X`, `const NODE_PAD_Y`, `const NODE_WIDTH`, `const NODE_HEIGHT`, `const SWARM_GRAPH_NODE_WIDTH`, `const SWARM_GRAPH_NODE_HEIGHT`
- **Исходящие связи:** → `src/types.ts` (import)
- **Входящие ссылки:** ← `src/components/SwarmBoard.tsx` (import)

#### `src/lib/swarm-review.ts`
_TypeScript · 116 LOC · source · 4 элементов_

- **Элементы:** `function cleanDiffPath`, `function parseFileDiffs`, `function parseFileDiffsByPath`, `interface ParsedFileDiff`
- **Входящие ссылки:** ← `src/components/SwarmPanel.tsx` (import)

### `src/state/`

#### `src/state/store.ts`
_TypeScript · 2727 LOC · source · 62 элементов_

- **Элементы:** `function workbenchForModal`, `function clampTerminalHeight`, `function loadTerminalHeight`, `function loadLocalSettings`, `function saveLocalSettings`, `function rpcCommand`, `function stripAnsi`, `function attachContextFallback`, `function normalizePlanState`, `function normalizeTodoItems`, `function extractToolResultState`, `function compactionErrorText`, `function compactionBlocked`, `function thinkingLevelsForModel`, `function beginCompactionSettingsSnapshot`, `function resetCompactionSettingsDeferrals`, `function noteDeferredAgentSetting`, `function applyModelSwitch`, `function scheduleStreamFlush`, `function clearPendingStream`, `function applyAssistantUpdates`, `function flushPendingStream`, `function upsertToolResult`, `function hydrateFromRpc`, `function syncSessionAfterAgent`, `function syncSessionAfterBranchCommand`, `function selectStatusItems`, `interface AppSettings`, `interface QueuedPrompt`, `interface AppState`, `interface CompactionSettingsSnapshot`, `interface PendingAssistantUpdate`, `type ModalKind`, `type ModalState`, `type DeferredAgentSetting`, `const EMPTY_PLAN`, `const SETTINGS_KEY`, `const TERMINAL_HEIGHT_KEY`, `const DEFAULT_TERMINAL_HEIGHT`, `const MIN_TERMINAL_HEIGHT`, `const MAX_TERMINAL_HEIGHT`, `const rpcEpoch`, `const toastCounter`, `const gitEpoch`, `const gitQuickEpoch`, `const gitRefreshTimer`, `const statsFetchSeq`, `const sessionsRefreshInFlight`, `const sessionsRefreshAgain`, `const compactionSettingsSnapshot`, `const deferredAgentSettingFlags`, `const deferredAgentFlush`, `const deferredAgentNoticeShown`, `const compactionRunSeq`, `const recallJumpSeq`, `const pendingContextReload`, `const useApp`, `const STREAM_FLUSH_MS`, `const pendingAssistantUpdates`, `const pendingToolExecUpdates`, `const streamFlushTimer`, `const EMPTY_PLAN_STATE`
- **Исходящие связи:** → `src/lib/context.ts` (import), → `src/lib/attachments.ts` (import), → `src/lib/swarm-events.ts` (import)
- **Внешние импорты:** `zustand`
- **Входящие ссылки:** ← `src/App.tsx` (import), ← `src/components/BrowserPanel.tsx` (import), ← `src/components/chat/EmptyState.tsx` (import), ← `src/components/chat/MessageList.tsx` (import), ← `src/components/chat/ToolCard.tsx` (import), ← `src/components/CommandDeck.tsx` (import), ← `src/components/Composer.tsx` (import), ← `src/components/ComposerContextMenu.tsx` (import), ← `src/components/ContextRing.tsx` (import), ← `src/components/DiagnosticsPanel.tsx` (import), ← `src/components/ExtensionDialogHost.tsx` (import), ← `src/components/FlightRecorderModal.tsx` (import), ← `src/components/GitPanel.tsx` (import), ← `src/components/MarkdownImage.tsx` (import), ← `src/components/McpPanel.tsx` (import), ← `src/components/ModalHost.tsx` (import), ← `src/components/ModalShell.tsx` (import), ← `src/components/MoreMenu.tsx` (import), ← `src/components/NookCompanion.tsx` (import), ← `src/components/NookOffice.tsx` (import), ← `src/components/Panels.tsx` (import), ← `src/components/RecallModal.tsx` (import), ← `src/components/RewindModal.tsx` (import), ← `src/components/Sidebar.tsx` (import), ← `src/components/SkillsPanel.tsx` (import), ← `src/components/SwarmPanel.tsx` (import), ← `src/components/TerminalPanel.tsx` (import), ← `src/components/TitleBar.tsx` (import), ← `src/components/Toasts.tsx` (import), ← `src/components/TodoStrip.tsx` (import), ← `src/components/TopBar.tsx` (import), ← `src/components/Workbench.tsx` (import), ← `src/main.tsx` (import)

### `src/styles/`

#### `src/styles/app.css`
_CSS · 5855 LOC · style_

- **Входящие ссылки:** ← `src/main.tsx` (side-effect import)

#### `src/styles/base.css`
_CSS · 157 LOC · style_

- **Входящие ссылки:** ← `src/main.tsx` (side-effect import)

#### `src/styles/signature.css`
_CSS · 12303 LOC · style_

- **Входящие ссылки:** ← `src/main.tsx` (side-effect import)

#### `src/styles/tokens.css`
_CSS · 78 LOC · style_

- **Входящие ссылки:** ← `src/main.tsx` (side-effect import)

## 7. Внутренние связи, IPC и маршруты

Всего связей: **697** · внутренних разрешённых: **270** · внешних пакетов: **46** · неразрешённых: **35**.

### Неразрешённые внутренние ссылки

- `AGENTS.md` → `relative/path.png` (markdown link)
- `AGENTS.md` → `src` (markdown link)
- `docs/nook-constitution.md` → `docs/nook-character-sheet.png` (markdown link)
- `docs/nook-constitution.md` → `docs/nook-states.mp4` (markdown link)
- `evals/cases/attachments-lib.mjs` → `node_modules/esbuild/lib/main.js` (import)
- `evals/cases/browser-extension.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/chat-control.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/checkpoints.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/command-deck-lib.mjs` → `node_modules/esbuild/lib/main.js` (import)
- `evals/cases/compaction-lib.mjs` → `node_modules/esbuild/lib/main.js` (import)
- `evals/cases/files.mjs` → `node_modules/esbuild/lib/main.js` (import)
- `evals/cases/flight-recorder.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/frame-lib.mjs` → `node_modules/esbuild/lib/main.js` (import)
- `evals/cases/lsp.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/mcp.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/memory-db.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/modes-extension.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/nook-lib.mjs` → `node_modules/esbuild/lib/main.js` (import)
- `evals/cases/plan-extension.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/recall-indexer.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/rich-media-lib.mjs` → `node_modules/esbuild/lib/main.js` (import)
- `evals/cases/rich-media-lib.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/runtime-state.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/scrape.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/search.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/skills.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/stream-lib.mjs` → `node_modules/esbuild/lib/main.js` (import)
- `evals/cases/swarm-apply.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/swarm-contract.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/swarm-events.mjs` → `node_modules/esbuild/lib/main.js` (import)
- `evals/cases/swarm-extension.mjs` → `node_modules/jiti/lib/jiti.mjs` (dynamic import)
- `evals/cases/swarm-names.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `evals/cases/swarm-runtime.mjs` → `node_modules/esbuild/lib/main.js` (import)
- `evals/cases/tools-catalog.mjs` → `node_modules/jiti/lib/jiti.mjs` (import)
- `README.md` → `src` (markdown link)

### IPC-каналы Electron

| Канал | Сторона | Файл |
| --- | --- | --- |
| `app:info` | main | `electron/main.ts` |
| `app:info` | renderer | `electron/preload.ts` |
| `app:notify` | main | `electron/main.ts` |
| `app:notify` | renderer | `electron/preload.ts` |
| `app:open-external` | main | `electron/main.ts` |
| `app:open-external` | renderer | `electron/preload.ts` |
| `app:open-path` | main | `electron/main.ts` |
| `app:open-path` | renderer | `electron/preload.ts` |
| `app:relaunch` | main | `electron/main.ts` |
| `app:relaunch` | renderer | `electron/preload.ts` |
| `browser:activate-tab` | main | `electron/main.ts` |
| `browser:activate-tab` | renderer | `electron/preload.ts` |
| `browser:bridge-info` | main | `electron/main.ts` |
| `browser:bridge-info` | renderer | `electron/preload.ts` |
| `browser:clear-history` | main | `electron/main.ts` |
| `browser:clear-history` | renderer | `electron/preload.ts` |
| `browser:close-tab` | main | `electron/main.ts` |
| `browser:close-tab` | renderer | `electron/preload.ts` |
| `browser:create-tab` | main | `electron/main.ts` |
| `browser:create-tab` | renderer | `electron/preload.ts` |
| `browser:find` | main | `electron/main.ts` |
| `browser:find` | renderer | `electron/preload.ts` |
| `browser:go-back` | main | `electron/main.ts` |
| `browser:go-back` | renderer | `electron/preload.ts` |
| `browser:go-forward` | main | `electron/main.ts` |
| `browser:go-forward` | renderer | `electron/preload.ts` |
| `browser:history` | main | `electron/main.ts` |
| `browser:history` | renderer | `electron/preload.ts` |
| `browser:navigate` | main | `electron/main.ts` |
| `browser:navigate` | renderer | `electron/preload.ts` |
| `browser:open-requested` | renderer | `electron/preload.ts` |
| `browser:open-url` | main | `electron/main.ts` |
| `browser:open-url` | renderer | `electron/preload.ts` |
| `browser:reload` | main | `electron/main.ts` |
| `browser:reload` | renderer | `electron/preload.ts` |
| `browser:set-bounds` | main | `electron/main.ts` |
| `browser:set-bounds` | renderer | `electron/preload.ts` |
| `browser:settings:get` | main | `electron/main.ts` |
| `browser:settings:get` | renderer | `electron/preload.ts` |
| `browser:settings:set` | main | `electron/main.ts` |
| `browser:settings:set` | renderer | `electron/preload.ts` |
| `browser:state` | main | `electron/main.ts` |
| `browser:state` | renderer | `electron/preload.ts` |
| `browser:stop` | main | `electron/main.ts` |
| `browser:stop` | renderer | `electron/preload.ts` |
| `browser:stop-find` | main | `electron/main.ts` |
| `browser:stop-find` | renderer | `electron/preload.ts` |
| `browser:zoom` | main | `electron/main.ts` |
| `browser:zoom` | renderer | `electron/preload.ts` |
| `checkpoints:changed` | renderer | `electron/preload.ts` |
| `checkpoints:delete` | main | `electron/main.ts` |
| `checkpoints:delete` | renderer | `electron/preload.ts` |
| `checkpoints:diff` | main | `electron/main.ts` |
| `checkpoints:diff` | renderer | `electron/preload.ts` |
| `checkpoints:diff-pair` | main | `electron/main.ts` |
| `checkpoints:diff-pair` | renderer | `electron/preload.ts` |
| `checkpoints:list` | main | `electron/main.ts` |
| `checkpoints:list` | renderer | `electron/preload.ts` |
| `checkpoints:restore` | main | `electron/main.ts` |
| `checkpoints:restore` | renderer | `electron/preload.ts` |
| `dialog:choose-directory` | main | `electron/main.ts` |
| `dialog:choose-directory` | renderer | `electron/preload.ts` |
| `files:list` | main | `electron/main.ts` |
| `files:list` | renderer | `electron/preload.ts` |
| `files:read` | main | `electron/main.ts` |
| `files:read` | renderer | `electron/preload.ts` |
| `files:stage` | main | `electron/main.ts` |
| `files:stage` | renderer | `electron/preload.ts` |
| `flight:event` | main | `electron/main.ts` |
| `flight:event` | renderer | `electron/preload.ts` |
| `flight:timeline` | main | `electron/main.ts` |
| `flight:timeline` | renderer | `electron/preload.ts` |
| `git:commit` | main | `electron/main.ts` |
| `git:commit` | renderer | `electron/preload.ts` |
| `git:diff` | main | `electron/main.ts` |
| `git:diff` | renderer | `electron/preload.ts` |
| `git:info` | main | `electron/main.ts` |
| `git:info` | renderer | `electron/preload.ts` |
| `git:quick` | main | `electron/main.ts` |
| `git:quick` | renderer | `electron/preload.ts` |
| `lsp:changed` | renderer | `electron/preload.ts` |
| `lsp:diagnostics` | main | `electron/main.ts` |
| `lsp:diagnostics` | renderer | `electron/preload.ts` |
| `lsp:state` | main | `electron/main.ts` |
| `lsp:state` | renderer | `electron/preload.ts` |
| `mcp:open-config` | main | `electron/main.ts` |
| `mcp:open-config` | renderer | `electron/preload.ts` |
| `mcp:reload` | main | `electron/main.ts` |
| `mcp:reload` | renderer | `electron/preload.ts` |
| `mcp:set-enabled` | main | `electron/main.ts` |
| `mcp:set-enabled` | renderer | `electron/preload.ts` |
| `mcp:state` | main | `electron/main.ts` |
| `mcp:state` | renderer | `electron/preload.ts` |
| `media:fetch-image` | main | `electron/main.ts` |
| `media:fetch-image` | renderer | `electron/preload.ts` |
| `memory:facts:add` | main | `electron/main.ts` |
| `memory:facts:add` | renderer | `electron/preload.ts` |
| `memory:facts:delete` | main | `electron/main.ts` |
| `memory:facts:delete` | renderer | `electron/preload.ts` |
| `memory:facts:get` | main | `electron/main.ts` |
| `memory:facts:get` | renderer | `electron/preload.ts` |
| `memory:facts:list` | main | `electron/main.ts` |
| `memory:facts:list` | renderer | `electron/preload.ts` |
| `memory:facts:search` | main | `electron/main.ts` |
| `memory:facts:search` | renderer | `electron/preload.ts` |
| `memory:facts:update` | main | `electron/main.ts` |
| `memory:facts:update` | renderer | `electron/preload.ts` |
| `memory:index` | main | `electron/main.ts` |
| `memory:index` | renderer | `electron/preload.ts` |
| `memory:list` | main | `electron/main.ts` |
| `memory:list` | renderer | `electron/preload.ts` |
| `memory:read` | main | `electron/main.ts` |
| `memory:read` | renderer | `electron/preload.ts` |
| `memory:write` | main | `electron/main.ts` |
| `memory:write` | renderer | `electron/preload.ts` |
| `migration:import-sessions` | main | `electron/main.ts` |
| `migration:import-sessions` | renderer | `electron/preload.ts` |
| `migration:info` | main | `electron/main.ts` |
| `migration:info` | renderer | `electron/preload.ts` |
| `prefs:get` | main | `electron/main.ts` |
| `prefs:get` | renderer | `electron/preload.ts` |
| `prefs:update` | main | `electron/main.ts` |
| `prefs:update` | renderer | `electron/preload.ts` |
| `project:set-trust` | main | `electron/main.ts` |
| `project:set-trust` | renderer | `electron/preload.ts` |
| `recall:export` | main | `electron/main.ts` |
| `recall:export` | renderer | `electron/preload.ts` |
| `recall:index-progress` | renderer | `electron/preload.ts` |
| `recall:reindex` | main | `electron/main.ts` |
| `recall:reindex` | renderer | `electron/preload.ts` |
| `recall:search` | main | `electron/main.ts` |
| `recall:search` | renderer | `electron/preload.ts` |
| `recall:search-page` | main | `electron/main.ts` |
| `recall:search-page` | renderer | `electron/preload.ts` |
| `recall:stats` | main | `electron/main.ts` |
| `recall:stats` | renderer | `electron/preload.ts` |
| `rpc:command` | main | `electron/main.ts` |
| `rpc:command` | renderer | `electron/preload.ts` |
| `rpc:exit` | renderer | `electron/preload.ts` |
| `rpc:extension-response` | main | `electron/main.ts` |
| `rpc:extension-response` | renderer | `electron/preload.ts` |
| `rpc:record` | renderer | `electron/preload.ts` |
| `rpc:rekey` | main | `electron/main.ts` |
| `rpc:rekey` | renderer | `electron/preload.ts` |
| `rpc:start` | main | `electron/main.ts` |
| `rpc:start` | renderer | `electron/preload.ts` |
| `rpc:stop` | main | `electron/main.ts` |
| `rpc:stop` | renderer | `electron/preload.ts` |
| `scrape:page` | main | `electron/main.ts` |
| `scrape:page` | renderer | `electron/preload.ts` |
| `search:clear-cache` | main | `electron/main.ts` |
| `search:clear-cache` | renderer | `electron/preload.ts` |
| `search:config:get` | main | `electron/main.ts` |
| `search:config:get` | renderer | `electron/preload.ts` |
| `search:config:set` | main | `electron/main.ts` |
| `search:config:set` | renderer | `electron/preload.ts` |
| `search:query` | main | `electron/main.ts` |
| `search:query` | renderer | `electron/preload.ts` |
| `search:test-provider` | main | `electron/main.ts` |
| `search:test-provider` | renderer | `electron/preload.ts` |
| `sessions:branch-state` | main | `electron/main.ts` |
| `sessions:branch-state` | renderer | `electron/preload.ts` |
| `sessions:busy` | main | `electron/main.ts` |
| `sessions:busy` | renderer | `electron/preload.ts` |
| `sessions:busy-changed` | renderer | `electron/preload.ts` |
| `sessions:changed` | renderer | `electron/preload.ts` |
| `sessions:delete` | main | `electron/main.ts` |
| `sessions:delete` | renderer | `electron/preload.ts` |
| `sessions:list` | main | `electron/main.ts` |
| `sessions:list` | renderer | `electron/preload.ts` |
| `settings:compaction:get` | main | `electron/main.ts` |
| `settings:compaction:get` | renderer | `electron/preload.ts` |
| `settings:compaction:set` | main | `electron/main.ts` |
| `settings:compaction:set` | renderer | `electron/preload.ts` |
| `skills:list` | main | `electron/main.ts` |
| `skills:list` | renderer | `electron/preload.ts` |
| `skills:read` | main | `electron/main.ts` |
| `skills:read` | renderer | `electron/preload.ts` |
| `skills:set-enabled` | main | `electron/main.ts` |
| `skills:set-enabled` | renderer | `electron/preload.ts` |
| `swarm:agent-diff` | main | `electron/main.ts` |
| `swarm:agent-diff` | renderer | `electron/preload.ts` |
| `swarm:agent-transcript` | main | `electron/main.ts` |
| `swarm:agent-transcript` | renderer | `electron/preload.ts` |
| `swarm:apply` | main | `electron/main.ts` |
| `swarm:apply` | renderer | `electron/preload.ts` |
| `swarm:apply-group` | main | `electron/main.ts` |
| `swarm:apply-group` | renderer | `electron/preload.ts` |
| `swarm:cancel` | main | `electron/main.ts` |
| `swarm:cancel` | renderer | `electron/preload.ts` |
| `swarm:discard` | main | `electron/main.ts` |
| `swarm:discard` | renderer | `electron/preload.ts` |
| `swarm:events` | main | `electron/main.ts` |
| `swarm:events` | renderer | `electron/preload.ts` |
| `swarm:extend` | main | `electron/main.ts` |
| `swarm:extend` | renderer | `electron/preload.ts` |
| `swarm:get-group` | main | `electron/main.ts` |
| `swarm:get-group` | renderer | `electron/preload.ts` |
| `swarm:list` | main | `electron/main.ts` |
| `swarm:list` | renderer | `electron/preload.ts` |
| `swarm:recall` | main | `electron/main.ts` |
| `swarm:recall` | renderer | `electron/preload.ts` |
| `swarm:record` | renderer | `electron/preload.ts` |
| `swarm:state` | renderer | `electron/preload.ts` |
| `swarm:steer` | main | `electron/main.ts` |
| `swarm:steer` | renderer | `electron/preload.ts` |
| `terminal:create` | main | `electron/main.ts` |
| `terminal:create` | renderer | `electron/preload.ts` |
| `terminal:data` | renderer | `electron/preload.ts` |
| `terminal:exit` | renderer | `electron/preload.ts` |
| `terminal:kill` | main | `electron/main.ts` |
| `terminal:kill` | renderer | `electron/preload.ts` |
| `terminal:resize` | main | `electron/main.ts` |
| `terminal:resize` | renderer | `electron/preload.ts` |
| `terminal:write` | main | `electron/main.ts` |
| `terminal:write` | renderer | `electron/preload.ts` |
| `window:close` | main | `electron/main.ts` |
| `window:close` | renderer | `electron/preload.ts` |
| `window:maximize` | main | `electron/main.ts` |
| `window:maximize` | renderer | `electron/preload.ts` |
| `window:minimize` | main | `electron/main.ts` |
| `window:minimize` | renderer | `electron/preload.ts` |

## 8. Платформа, фреймворки и окружение

### Electron / desktop
- Main process: `electron/main.ts`
- Preload: `electron/preload.ts`
- Renderer entry: `index.html`, `src/App.tsx`, `src/main.tsx`
- IPC-каналов: 222
- Упаковка: `electron-builder.yml`

### Web frontend

- Компонентных файлов: 47 (`src/App.tsx`, `src/components/BrowserPanel.tsx`, `src/components/BrowserSettingsSection.tsx`, `src/components/chat/EmptyState.tsx`, `src/components/chat/Markdown.tsx`, `src/components/chat/MessageItem.tsx`, `src/components/chat/MessageList.tsx`, `src/components/chat/PacedMarkdown.tsx`, `src/components/chat/ThinkingBlock.tsx`, `src/components/chat/ToolCard.tsx`, `src/components/ChipSelect.tsx`, `src/components/CommandDeck.tsx`, `src/components/Composer.tsx`, `src/components/ComposerContextMenu.tsx`, `src/components/ConfirmDialog.tsx`, `src/components/ContextRing.tsx`, `src/components/DiagnosticsPanel.tsx`, `src/components/ExtensionDialogHost.tsx`, `src/components/FlightRecorderModal.tsx`, `src/components/GitPanel.tsx`, …)
- Стили: `src/styles/app.css`, `src/styles/base.css`, `src/styles/signature.css`, `src/styles/tokens.css`
- State/store: `src/state/store.ts`
- Файловые маршруты: 0

### Тесты
- Фреймворки: не обнаружены явно
- Тестовых файлов: 0

## 9. Конфиги, env-переменные и инфраструктура

### Конфиги

- `.github/workflows/evals.yml`
- `.gitignore`
- `electron-builder.yml`
- `tsconfig.json`
- `vite.config.ts`

### Env-переменные (только имена)

`CDP_PORT`, `DELEGATION_EVAL_AGENT_DIR`, `DELEGATION_EVAL_KEEP`, `DELEGATION_EVAL_MODEL`, `DELEGATION_EVAL_POSITIVE_THRESHOLD`, `DELEGATION_EVAL_PROVIDER`, `DELEGATION_EVAL_RUNS`, `DELEGATION_EVAL_THINKING`, `DELEGATION_EVAL_TIMEOUT_MS`, `ELECTRON_RUN_AS_NODE`, `HOME`, `MOCK_LSP_NO_DIAGNOSTICS`, `MOCK_MCP_LOG`, `PATH`, `PERF_ATTEMPTS`, `PERF_CDP_PORT`, `PERF_KEEP`, `PERF_SMOKE_CHILD`, `PERF_SMOKE_REPORT`, `PI_CODING_AGENT_DIR`, `PI_DESKTOP_DEVTOOLS`, `PI_DESKTOP_NO_SANDBOX`, `PI_DESKTOP_OZONE`, `PI_DESKTOP_PI_BINARY`, `PI_NOOK_AGENT_DIR`, `PI_NOOK_BROWSER_TOKEN`, `PI_NOOK_BROWSER_URL`, `PI_NOOK_CHECKPOINT_TOKEN`, `PI_NOOK_CHECKPOINT_URL`, `PI_NOOK_EMBEDDED`, `PI_NOOK_EVAL_ARTIFACTS`, `PI_NOOK_EVAL_CDP_PORT`, `PI_NOOK_EVAL_ROOT`, `PI_NOOK_EVAL_SAVE_DIR`, `PI_NOOK_EXPOSE_BROWSER_BRIDGE`, `PI_NOOK_EXTERNAL_PI`, `PI_NOOK_LEGACY_AGENT_DIR`, `PI_NOOK_LSP_TOKEN`, `PI_NOOK_LSP_URL`, `PI_NOOK_MCP_CONTROL`, `PI_NOOK_MEDIA_ALLOW_PRIVATE`, `PI_NOOK_SESSION_DIR`, `PI_NOOK_SMOKE_CLEAN`, `PI_NOOK_SWARM_DEPTH`, `PI_NOOK_SWARM_TOKEN`, `PI_NOOK_SWARM_URL`, `PI_NOOK_TERMINAL_SHELL`, `SHELL`, `TERM`, `TERMINAL_CDP_PORT`, `TERMINAL_SMOKE_KEEP`, `TERMINAL_SMOKE_SCREENSHOT`, `VITE_DEV_SERVER_URL`, `WITH_BRIDGE`, `XDG_CONFIG_HOME`

### CI / инфраструктура

- `.github/workflows/evals.yml`

## 10. Инварианты и подводные камни

- При изменении архитектуры, зависимостей или публичных связей обновляйте эту карту (`/init`) и `AGENTS.md`.
- Данные карты получены автоматическим сканированием; неразрешённые ссылки и динамические импорты проверяйте по исходникам.

## 11. Обслуживание карты

- Команда: `/init` пересканирует репозиторий и перезапишет `PROJECT-MAP.md`; если `AGENTS.md` отсутствует, агент сгенерирует его по карте и исходникам. `/init force` просит агента перегенерировать `AGENTS.md`.
- Сканер и шаблон карты: `agent/extensions/init/scan.ts`, `agent/extensions/init/template.ts`; `AGENTS.md` генерирует агент (не фиксированный шаблон).
- Лимиты сканирования: до 4000 файлов, текстовые файлы до 256 KB, до 120 элементов на файл. Усечения перечислены в предупреждениях выше.
- В карту не попадают значения секретов: только имена env-переменных и версии зависимостей.

# ROADMAP.md — Pi Nook: планы и backlog

> Рабочая карта развития Pi Nook. Здесь собрано всё, что уже сделано, что запланировано следующим этапом и что лежит в backlog «на потом».
> Актуальный baseline репозитория: последние завершённые этапы — терминал Bash, бренд (версия в titlebar), фикс More-меню, Nook companion, вложения/@-меншны, контроль компактификации, режимы Ask/Plan/Build и дропдауны Mode/Agent (Sole Agent/Swarm), компактный Composer в духе Claude Desktop/Codex, @-выбор изображений со ссылкой в тексте, смена настроек агента во время компактификации без влияния на неё, Todo-лента над чатом, гибридный `<runtime_state/>` в начале системного промпта с recommended-not-forced конвенциями делегирования Swarm, индексная память SQLite/FTS5, откат/редактирование сообщений, evals-инфраструктура с perf-гейтом и Total Recall, встроенный браузер + Nocturne Search + Vision QA (v0.2.6) и полный каталог инструментов в системном промпте (v0.2.7); ветка `main`, remote `git@github.com:Siririn77/Pi-Nook.git`.
>
> Связанные документы: [AGENTS.md](AGENTS.md) (правила и инварианты), [PROJECT-MAP.md](PROJECT-MAP.md) (автокарта репозитория, обновляется `/init`), [README.md](README.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Легенда

- ✅ — готово и проверено
- 🚧 — следующий активный этап
- ⏳ — запланировано
- 💡 — backlog / идея (детали проработать при старте)

---

## 1. Уже сделано (база, от которой продолжаем)

### 1.1. Харнесс и рабочий процесс
- ✅ `/init`: детерминированный сканер `PROJECT-MAP.md` (`agent/extensions/init.ts`, `init/scan.ts`, `init/template.ts`) + `AGENTS.md` пишет сам агент (не шаблон); `project-context.ts` инжектит локальные `AGENTS.md`/`PROJECT-MAP.md` в секцию `project_docs` на каждом старте.
- ✅ Отдельное хранилище Pi Nook (`$XDG_CONFIG_HOME/pi-nook/agent`, `PI_NOOK_AGENT_DIR`, session root) с одноразовым seed из `~/.pi/agent`; сессии старого Pi копируются только явной миграцией (`Settings → Migration from Pi` / `migration:import-sessions`).
- ✅ Встроенные расширения `plan`, `todo`, `memory`, `init`, `project-context`, `swarm`, `context` + провайдер `pi-ollama-cloud`; копии расширений синхронизируются в `~/.pi/agent/extensions` для TUI.
- ✅ Пул RPC-процессов `rpcPool` (активный run продолжается в фоне, LRU выселяет только idle, busy/compacting не трогает).
- ✅ Фоновые сессии в сайдбаре: `sessions:busy` / `sessions:busy-changed`, класс `.is-working`, бейдж `Working`, анимированные кубики `LogoMark active`.
- ✅ Plan mode / View plan разведены; теперь режимы Ask/Plan/Build через Mode dropdown и `/mode`: Plan — planning-first, **`edit` и `write` off the table** (удаляются из activeTools и блокируются в `tool_call`), Ask — вопросы/инспекция (edit/write/plan off), Build — полный доступ; обычный bash/read/memory/todo остаются, лёгкий `DESTRUCTIVE_RULES` guard; в системный промпт всегда инжектится один дедуплицированный pseudo-XML блок `<runtime_state mode="..." edits="..." plan_tool="..." delegation="..."/>` + `<runtime_note>` в начале (`appendSystemPrompt` → `<addendum>` сразу после docs; общий `agent/extensions/ui/runtime-state.ts`) и сжатый блок `agent_mode` (`ASK MODE` / `PLAN MODE` / `BUILD MODE`) с явным «игнорируй старые упоминания режима/делегирования».
- ✅ `togglePlanMode()` не вызывает `get_entries` (на длинной сессии 25+ MB / 5+ с) — оптимистичный toggle 8–12 мс.
- ✅ Контекстное окно: `get_session_stats` + fallback-оценка `≈` (`attachContextFallback`, chars/4) после компактификации, источник и amber ≥85%, `ContextRing` в TopBar и Composer.
- ✅ Компактификация: тосты только из RPC-событий, без дублей и пульсаций, композер не блокируется — сообщения уходят в `queuedPrompts` и отправляются после `compaction_end`; `ContextPanel` — бар 0..window с fill/hatch/range-маркером, поля Context limit/Keep recent, валидация, Apply/Reset, per-model `compaction.modelOverrides`, toggle Auto-compaction через RPC и live-reload `/nook-context-reload`; `ContextRing` считает % от эффективного лимита (limit = window − reserve) и показывает и бюджет, и окно модели. Настройки агента (Mode/Agent/Model/Reasoning) и compaction limits можно менять во время компактификации: UI меняется сразу, RPC/entries и reload откладываются до `compaction_end` и применяются до отправки queued-сообщений, поэтому текущий compaction использует исходный snapshot.
- ✅ Инкрементальный индекс сессий (`electron/sessions.ts`: offset/tail, `readSync` только новых байт) и локальный `sessions:branch-state` (plan/todo/swarm-mode) вместо `get_entries` в горячих путях.
- ✅ Git-инспектор read-only (`electron/git.ts`): ветка/HEAD/upstream, staged/unstaged/untracked/conflicted, numstat, unified diff (Staged/Working tree, rename через `-M`, untracked через `--no-index`), коммиты с патчем, remotes/branches/tags/stashes; модалка `Git` (`Ctrl/Cmd+5`, чипы TopBar/Composer, More, Command Palette); лёгкий `git:quick` для фоновых обновлений.
- ✅ Splash до полной загрузки (`#boot-splash` inline в `index.html`, спокойный Nocturne, min 720 мс, fade, `prefers-reduced-motion`).
- ✅ Nocturne signature look: сцена/аврора/пыль, glass-сайдбар и топбар, 6 кубиков `LogoMark`, timeline-тулзы, типографика Markdown, компактный Composer (attachment tray, одна нижняя toolbar-строка, Context/Session menu, icon-only вторичные действия, градиентная Send), Pinned-сессии, empty state с орбитой, Command Palette, pin-меню, hotkeys `F1`–`F6`, `Ctrl/Cmd+1…5`, `Ctrl/Cmd+N/B/K/,`, `F5`.
- ✅ Тема одна — тёмная Nocturne (`src/styles/tokens.css` + `signature.css`); контраст текста ≥ 7:1, `rose` только у ошибок, иконки Tabler, UI на английском.

### 1.2. Perf Part A (готово)
- ✅ Композитинг вместо SVG/filter: `LogoMark` — HTML/CSS-кубики с общим 25fps JS-тикером; `Spinner.tsx` — CSS-border; сняты `drop-shadow`/`backdrop-filter`/`filter: blur` с горячих элементов.
- ✅ Streaming-пайплайн: коалесцинг дельт `message_update`/`tool_execution_update` (`STREAM_FLUSH_MS = 50`), однократный `JSON.parse` аргументов tool call в `toolcall_end`.
- ✅ React: `React.memo` + `same*Props` в `Markdown`/`ThinkingBlock`/`ToolCard`/`MessageItem`, стабильные `toolResults`, LRU highlight.js без `highlightAuto` на streaming, один rAF-планировщик скролла.
- ✅ DOM/фон: `.message-row` с `content-visibility: auto` + `contain-intrinsic-size`; follow-mode через `ResizeObserver` на `.thread` + `scrollTo({behavior:"instant"})`; снятие follow только при скролле вверх; `sessions:changed` троттлится 600 мс и `refreshSessions` дедуплицируется; фоновый Git через `getGitQuick`.
- ✅ Perf-харнесс `scripts/perf-smoke.mjs` + `npm run perf:smoke`: изолированный temp XDG/user-data, mock OpenAI SSE (400 дельт), idle CPU через `/proc`, stream frames/long tasks, автопрокрутка, typing, scroll, console errors; пороги и JSON-отчёт.
- ✅ Последний замер: `ok: true`; idle renderer/GPU 0.6%, stream max 18.2 мс (p95 6.2 мс), 0 long tasks, autoscroll gap 0, typing max 6.2 мс, scroll max 6.2 мс, console errors 0.

### 1.3. Swarm (готово)
- ✅ `electron/swarm.ts` — `SwarmRuntime`: loopback HTTP bridge (`127.0.0.1:0` + bearer token; env `PI_NOOK_SWARM_URL`/`PI_NOOK_SWARM_TOKEN`), NDJSON-поток прогресса, DAG-планировщик (`dependsOn`), concurrency 4/max 8, depth limit, timeout, token/cost бюджеты, каскадная отмена, роли:
  - `researcher` / `reviewer` — readonly, tools `read`/`grep`/`find`/`ls`;
  - `tester` — `read`/`bash`/`grep`/`find`/`ls`, worktree, без edit/write;
  - `coder` — `read`/`bash`/`edit`/`write`/`grep`/`find`/`ls`, worktree.
  - Изоляция `readonly` / `worktree` / `shared`; worktree через `git worktree add --detach` и автоочистку; nested spawn отключён; дочерние сессии в `<agentDir>/sessions/swarm`.
- ✅ `agent/extensions/swarm.ts` — инструменты `subagent` и `swarm` (TypeBox-схемы, прогресс через `onUpdate`, abort → cancel), команда `/swarm [status|on|off|roles|stop [groupId]|help]`, персист `swarm-mode`, секция `swarm_mode` в системном промпте; делегирование **recommended, not forced** с чёткими when/when-not и orchestrator-worker конвенциями (self-contained brief, роли/изоляция, DAG 2–4, evidence/верификация; ориентир — Anthropic multi-agent research/context engineering, Claude Code subagents, Cognition shared-context caution); без bridge (TUI) тулы не регистрируются.
- ✅ UI Mission Control (`src/components/SwarmPanel.tsx`, `SwarmModal`): F6, тихий topbar-чип при running, More-меню (`Swarm Mission Control`, `Swarm mode On/Off`), Command Palette; live-группы/агенты, роли, isolation, activity, длительность, токены/стоимость, changed files, разворачиваемый вывод/ошибки, Steer/Stop/Stop all, Open session, empty state с роль-гайдом; `subagent`/`swarm` tool-card в чате с превью и Open Mission Control. В Composer Agent dropdown переключает Sole Agent / Swarm.
- ✅ `sessions:branch-state` возвращает `swarmActive`; swarm-сессии скрыты из `listSessions`/watcher и не перезаписывают `prefs.lastSessionPath`; при открытии subagent-сессии из Mission Control путь не сохраняется как последний чат.
- ✅ Проверено: `PI_NOOK_SMOKE_CLEAN=1 node scripts/rpc-smoke.mjs`, `/tmp/test-swarm-runtime.mjs`, `/tmp/test-swarm-extension.mjs`, `/tmp/test-swarm-ui.mjs` (полный Electron E2E, `UI_E2E_OK`), `node scripts/perf-smoke.mjs`.

### 1.4. Встроенный терминал Bash (готово)
- ✅ Нижний док `.terminal-panel` — прямой ребёнок `.main-pane` после `<Composer />`: `width: 100%` от правого края сайдбара до правого края окна (при скрытом сайдбаре — от левого края окна), высота `clamp(160px, terminalHeight, 70vh)`, drag-ручка сверху, double-click сброс на 280px, высота в localStorage `pi-nook-terminal-height-v1`.
- ✅ Реальный PTY через `@lydell/node-pty` (N-API пребилд, MIT) + xterm.js (`@xterm/xterm`, addon-fit, addon-web-links, MIT); `electron/terminal.ts` — `TerminalManager`: `/bin/bash -l` (fallback `$SHELL`/`/bin/sh`), `TERM=xterm-256color`, `COLORTERM=truecolor`, валидация cwd/cols/rows, очистка internal env, до 8 параллельных сессий, `killAll()` на закрытии окна/before-quit; native-пакет в `resources/terminal/node_modules/@lydell` через `extraResources`.
- ✅ Мультитерминал: вкладки `Terminal N` с `+`/close, у каждой свой xterm+PTY и буфер; фоновые вкладки продолжают работать; `Clear`/`Restart`/`Hide` для активной; статусы `bash` / `exited` / `error` текстом и иконкой; закрытие вкладки убивает только её PTY; закрытие последней скрывает док.
- ✅ Скрытие/показ дока (`Ctrl/Cmd + \``, кнопка `Terminal` в TopBar, Command Palette, Keyboard shortcuts, `×`) сохраняет все процессы и буферы; новая вкладка открывается в текущем workspace, существующие вкладки при смене workspace не перезапускаются; ссылки из терминала — только http/https/mailto через `openExternal`.
- ✅ Тема xterm из CSS-токенов Nocturne; ошибка загрузки PTY показывается текстом с Retry; ленивый чанк `TerminalPanel` не влияет на старт/`perf:smoke`.
- ✅ Проверено: `npm run smoke:terminal` (`scripts/terminal-smoke.mjs`) — геометрия full-width, ввод/вывод, drag/clamp/reset, Restart/Clear/exit, 2 параллельных PTY + закрытие вкладки, workspace switch, graceful close, 0 leftover процессов, console errors 0; packaged-сборка `release/linux-unpacked/pi-nook` печатает `PACKAGED_TERMINAL_OK`; скриншоты `/tmp/pinook-terminal.png`, `/tmp/pinook-terminal-multi.png`.

### 1.5. Возможные мелкие доработки Swarm (не блокируют Part B)
- [ ] Просмотр diff/worktree-изменений прямо в карточке агента + явный Apply/Promote (связано с Nocturne Stage).
- [ ] Мини-граф DAG в Mission Control (визуальные стрелки `dependsOn`) и фильтр «This chat only».
- [ ] История завершённых групп после рестарта (сейчас runtime живёт в памяти main-процесса).
- [ ] Публикация прогресса субагентов в системный статус/нотификации без тостов на каждый шаг.

### 1.6. Nook companion, вложения и @-меншны, контроль компактификации (готово)
- ✅ **Nook companion** (`src/components/NookCompanion.tsx`, `src/lib/nook.ts`, `src/assets/nook/*.svg`, `docs/nook-constitution.md`): 6 прозрачных SVG-состояний (Rest/Think/Work · Type/Work · Study/Work · Plan/Swarm) из `nook-states-src` с удалённым `tile-bg`; позиция в левом зазоре между сайдбаром и composer (`position:absolute` в `.composer-wrap`, `top: calc(50% - 14px)`, `left: calc((100% - var(--content-max))/4)`, width `clamp(80px, gap-8px, 180px)`, hidden `@container (max-width:951px)` с учётом padding content-box). Состояние только из реальных событий (`busy`/`compacting`/`toolExec`/`swarmGroups`), без таймеров; 6 слоёв с graceful crossfade (opacity 460ms/transform 560ms) + float только в non-rest состояниях (rest статичен ради idle perf); `pointer-events:none`, `prefers-reduced-motion`/`data-reduced-motion` отключают анимации.
- ✅ **Вложения любых файлов и @-меншны** (`electron/files.ts`, `src/lib/attachments.ts`, `Composer.tsx`, `store.ts`, `MessageItem.tsx`): `files:list` (workspace, ignore node_modules/.git/dist/vendor/release/…, ≤5000, depth 8, кэш), `files:read` (path-guard через realpath, image≤12MB / text≤200k chars·512KB / binary), `files:stage` (`<agentDir>/attachments/`, ≤25MB, санитизация, очистка >7 дней); изображения нативно в `images`, текст inline в `<pi_nook_attachments>` блоке (≤400k total, truncated), бинарники staged path; маркеры скрыты из user bubble (file chips), очередь хранит `files`; `@`-поповер с fuzzy-фильтром, ↑/↓/Enter/Tab/Esc/клик, `@"path with spaces"`, Enter не отправляет; резолв на отправке, ошибки — toast.
- ✅ **Контроль компактификации** (`electron/compaction.ts`, `agent/extensions/context.ts`, `store.ts`, `src/lib/context.ts`, `ContextRing.tsx`, `Panels.tsx`): чтение/атомарная запись `<agentDir>/settings.json` (BOM-safe, temp+rename, сохранять все поля), резолв per-field override→global→default, валидация `limit ≤ window−1024` и `keepRecent < limit−1024`, `reserveTokens = window−limit`, `reset` удаляет только override активной модели; IPC `settings:compaction:get/set`; ContextPanel — Auto-compaction toggle (`set_auto_compaction`), бар 0..window (fill usage, hatch после лимита, draggable range step 1), поля Context limit/Keep recent, Apply/Reset, статус `Saved for this model`/`Uses global defaults`, warning при off; live-reload `/nook-context-reload` (`ctx.reload()` в idle, defer до `agent_settled`/`compaction_end`); ContextRing/Context usage показывают % от эффективного лимита, amber ≥85%, tooltip с лимитом/окном/reserve; `models.json`/`contextWindow` не изменяются.
- ✅ Проверено: unit-тесты (nook state 10/10, `electron/files.ts`, `src/lib/attachments.ts`, `electron/compaction.ts`, jiti `/nook-context-reload`); CDP E2E на изолированном mock-провайдере: Nook геометрия/прозрачность/6 слоёв/crossfade, @-поповер/резолв, text+binary+image вложения и маркеры, compaction UI/validation/Apply/Reset/live-reload/auto toggle, high-usage amber ring, console errors 0; `PI_NOOK_SMOKE_CLEAN=1 node scripts/rpc-smoke.mjs` ok, `npm run smoke:terminal` ok, `npm run perf:smoke` ok:true (idle renderer 0% / GPU 0.6% / 0 running animations, stream max 30.4 мс, 0 long tasks, console errors 0); скриншоты `/tmp/pinook-nook-transparent.png`, `/tmp/pinook-mentions.png`, `/tmp/pinook-attachments.png`, `/tmp/pinook-compaction-ui.png`, `/tmp/pinook-compaction-error.png`, `/tmp/pinook-compaction-high.png`.

### 1.7. Режимы Ask / Plan / Build и Agent dropdown Sole Agent / Swarm (готово)
- ✅ **Mode dropdown Ask / Plan / Build** (`src/components/ChipSelect.tsx`, `Composer.tsx`, `TopBar.tsx`, `store.ts`, `src/types.ts`, `electron/sessions.ts`, `agent/extensions/plan.ts`): доступный dropdown chip в control bar (role=menu/menuitemradio, aria-checked, описания, ✓, открытие вверх, клавиатура ↑/↓/Home/End/Enter/Esc, outside click); `PlanState.mode` (`ask|plan|build`, `active === (mode === "plan")`) восстанавливается из `sessions:branch-state` и `entry_appended`; `setAgentMode()` оптимистично меняет mode и шлёт `/mode <mode>` (откат при ошибке); `togglePlanMode()`/F3 переключает Plan↔Build; `/plan on|off` совместимо маппится в Plan/Build. В Ask: вопросы/инспекция, `edit`/`write`/plan tool отключены activeTools и `tool_call`; в Plan: planning-first, `edit`/`write` отключены, plan tool доступен; в Build: полный доступ. Системный промпт всегда содержит top-level `<runtime_state mode="..." edits="..." plan_tool="..." delegation="..."/>` + `<runtime_note>` в начале (`<addendum>` после docs; общий `ui/runtime-state.ts`, дедуплицируется между plan/swarm, пользовательский append сохраняется) и сжатый `agent_mode` (`CURRENT MODE: ASK MODE…` / `PLAN MODE…` / `BUILD MODE — full access`) с override-правилом против старых упоминаний режима; статус `○ ASK` / `● PLAN`; бейдж в composer и тихий статус в TopBar только для Ask/Plan.
- ✅ **Agent dropdown Sole Agent / Swarm** (`ChipSelect` в Composer, `agent/extensions/swarm.ts`): выбор синхронизирован с `swarmModeActive`/`setSwarmMode` (`/swarm on|off`); `swarm_mode` секция всегда инжектится при bridge (`SWARM MODE — ON (subagents enabled)` vs `CURRENT MODE: SOLE AGENT — no delegation`); в Swarm делегирование recommended, not forced, с when/when-not и конвенциями (brief, роли/изоляция, DAG 2–4, evidence/verification), в Sole Agent `tool_call` блокирует `subagent`/`swarm` с понятной причиной; UI-описания Agent dropdown отражают рекомендацию. Mission Control/More/Command Palette продолжают работать с тем же состоянием. Копии `plan.ts`, `swarm.ts`, `ui/runtime-state.ts` синхронизированы в `~/.pi/agent/extensions/`.
- ✅ Проверено: `npm run typecheck`, `npm run build`; jiti `/tmp/test-modes-extension.mjs` (`MODES_PLAN_EXTENSION_OK`, `MODES_SWARM_EXTENSION_OK`: Ask/Plan/Build tools, prompt sections, `/mode`, `/plan on|off`, Sole Agent guard + Swarm section); CDP E2E `/tmp/test-mode-dropdowns.mjs` (`MODE_DROPDOWNS_UI_OK`): меню/ARIA/описания/upward, Escape/outside/keyboard selection, Ask/Plan/Build реальные active tools и system prompt в mock-провайдере, TopBar/badge, Agent dropdown Swarm→Sole Agent, blocked subagent tool result с причиной и 0 групп swarm, F3 toggle, console errors 0; регрессии `rpc-smoke` clean ok, `perf:smoke` ok:true (idle 0%/GPU 0.6%/0 animations, stream max 30.2 мс), `smoke:terminal` ok, `test-attachments-ui` ok, `test-swarm-ui` `UI_E2E_OK`; скриншоты `/tmp/pinook-mode-dropdown.png`, `/tmp/pinook-agent-dropdown.png`, `/tmp/pinook-mode-dropdown-final.png`.

### 1.7b. Гибридный runtime_state и конвенции делегирования Swarm (готово)
- ✅ **`agent/extensions/ui/runtime-state.ts`**: общее live-состояние на `globalThis[Symbol.for("pi.nook.runtime-state")]` (`mode`, `delegation`), `renderRuntimeStateBlock()` и `applyRuntimeStateToPromptOptions()`; блок `<runtime_state mode="ask|plan|build" edits="on|off" plan_tool="on|off" delegation="swarm|sole|unavailable"/>` + `<runtime_note>` вставляется в `appendSystemPrompt` (`<addendum>` сразу после docs) один раз даже при вызове из обоих расширений, пользовательский append сохраняется, маркеры начала/конца дедуплицируют блок.
- ✅ **`plan.ts` / `swarm.ts` / Composer**: `setRuntimeAgentMode`/`setRuntimeDelegation` синхронизируют состояние из реальных команд/сессий; Swarm-секция и tool `promptGuidelines` переписаны на «делегирование recommended, not mandatory» с when/when-not, lead-ответственностью, self-contained brief, ролями/изоляцией, DAG 2–4, evidence и проверкой результатов (ориентиры: Anthropic multi-agent research, Anthropic context engineering, Claude Code subagents, Cognition «Don't Build Multi-Agents»); UI Agent dropdown описывает Swarm как рекомендацию; в Sole Agent делегирование off.
- ✅ **Единый стиль упоминаний (v0.2.2)**: в `<runtime_note>` добавлены явные строки `CURRENT MODE: BUILD/ASK/PLAN ...` и `CURRENT DELEGATION: SWARM MODE ... / SOLE AGENT — no delegation`; заголовок `swarm_mode` — `**CURRENT MODE: SWARM MODE — ON (subagents enabled) — delegation recommended, not mandatory**`, Sole — `**CURRENT MODE: SOLE AGENT — no delegation**` (как у Ask/Plan/Build); подстрока `SWARM MODE — ON (subagents enabled)` сохранена для совместимости.
- ✅ Проверено: `/tmp/test-runtime-state.mjs` (`RUNTIME_STATE_OK`: один блок при любом порядке handlers, все комбинации mode×delegation, сохранение пользовательского append, addendum сразу после docs, рекомендации/конвенции в секции и guidelines, нет forced-формулировок); `/tmp/test-modes-extension.mjs` (`MODES_PLAN_EXTENSION_OK`, `MODES_SWARM_EXTENSION_OK`); CDP `/tmp/test-mode-dropdowns.mjs` (`MODE_DROPDOWNS_UI_OK`: реальный mock-provider system prompt содержит runtime_state для Ask/Plan/Build и Swarm/Sole, recommended-not-forced и конвенции, console errors 0); `npm run typecheck`, `npm run build`, `PI_NOOK_SMOKE_CLEAN=1 node scripts/rpc-smoke.mjs` ok.

### 1.8. Composer UX (Claude Desktop / Codex) и @-прикрепление изображений (готово)
- ✅ **Компактный Composer**: `src/components/Composer.tsx`, новый `src/components/ComposerContextMenu.tsx`, финальный слой в `src/styles/signature.css`. Карточка: attachment tray сверху (48px thumbnails + компактные file-пилюли), textarea `Ask anything…`, одна нижняя toolbar-строка `.composer-chips` (flex-nowrap, space-between). Слева: paperclip, Session menu (Folder + workspace → dropdown вверх: Workspace / Git / Context / Todo / Memory с meta, role=menu/menuitem, клавиатура/Esc/outside), Mode dropdown Ask/Plan/Build, badge `Edits off` вне Build, Agent dropdown Sole Agent/Swarm, icon-only View plan. Справа: ContextRing, Model, Reasoning, icon-only Compact (статичная подсветка `.is-compacting`), icon-only MoreMenu (вверх), при busy — queue toggle + icon-only Stop, компактная градиентная icon-only Send/Steer/Queue. Постоянная строка key-hints удалена; все 11 видимых контролов + 4 пункта Session menu сохраняют прежние действия; высота карточки ~96px, одна строка на 1440×920 / 1280×800 / 1024×600, overflow 0; адаптив сворачивает label Agent и укорачивает workspace/model.
- ✅ **@-изображения и ссылки в тексте**: `src/lib/attachments.ts` — `isImagePath`, `findMentionContext(value, caret, {allowSpaces})` (quoted `@"path with spaces"`, пробелы при уже открытом поповере), `formatMentionText`, `extractMentionTokens`; `PromptImageAttachment` хранит `path`/`relativePath`, `stripResolvedMentions` удалён. В `Composer`: `@`-поповер при пустом запросе показывает workspace-картинки первыми (`IconPhoto` + тег `image`), затем файлы, и всегда строку `Choose image…` (скрытый `input accept=image/*` → `readBrowserFileAsAttachment`, можно выбрать любую картинку с диска); выбор workspace-файла (`chooseMention`) или картинки с диска (`chooseImagesFromDisk`) вставляет в textarea @-ссылку (`@path` / `@"path with spaces"`) и сразу добавляет thumbnail-чип/файл-чип (dedupe, ≤8, toast при ошибке), не отправляя сообщение; `suppressMentionRef` подавляет повторное открытие поповера после программной вставки. Send-time fallback для ручных `@path` резолвит файлы/картинки нативно без дубликатов и сохраняет ссылки в тексте промпта; в user bubble @-токены рендерятся inline link-чипами `.user-mention-link` (для картинок иконка фото + lavender). CSS: `.mention-choose-image`, `.user-mention-link`. `queuedLabel` учитывает images.
- ✅ Проверено: `npm run typecheck`, `npm run build`; `/tmp/test-mention-images.mjs` (`MENTION_IMAGES_OK`: plain `@` показывает 3 workspace-картинки первыми и `Choose image…`; `@my shot` находит `my shot.png` и по Enter вставляет `@"my shot.png" ` + thumbnail без отправки; `Choose image…` с диска (`disk shot.png`) даёт ссылку + thumbnail; ручной `Describe @other.png please` → bubble с inline link-чипом `@other.png` и 3 native `image_url`, prompt сохраняет ссылку, console []); `/tmp/test-attachments-ui.mjs` (`ATTACHMENTS_UI_OK`: bubble `@README.md compare attached files` + link + 3 file chips + image); `/tmp/test-composer-ux.mjs` (`COMPOSER_UX_OK`: высота 95.6px, 11 кнопок, rowSpread 0, overflow 0 на 1440/1280/1024, Session menu открывает Git/Context/Todo/Memory, View plan/Model/Reasoning/Context/More работают, send disabled/enabled, скриншоты `/tmp/pinook-composer-ux.png`, `/tmp/pinook-composer-context-menu.png`, `/tmp/pinook-composer-small.png`, `/tmp/pinook-composer-1024.png`, `/tmp/pinook-mention-images.png`, `/tmp/pinook-mention-bubble.png`); `/tmp/test-mode-dropdowns.mjs` (`MODE_DROPDOWNS_UI_OK`), `/tmp/test-compaction-ui.mjs` (`COMPACTION_UI_OK`), `/tmp/test-swarm-ui.mjs` (`UI_E2E_OK`); регрессии `PI_NOOK_SMOKE_CLEAN=1 node scripts/rpc-smoke.mjs` ok, `npm run perf:smoke` ok:true (idle 0%/GPU 0%/0 animations, stream p95 6.1ms max 30.3ms, console 0), `npm run smoke:terminal` ok.

### 1.8b. Индексная память SQLite + FTS5 (готово, v0.2.1)
- ✅ **`agent/extensions/memory-db.ts`**: общий слой для расширения (jiti) и Electron main (esbuild) — `DatabaseSync` (`node:sqlite`), WAL/busy_timeout, таблицы `meta`/`facts`, внешний FTS5 (`unicode61`) с триггерами, стабильные ID `mem-001…`, нормализованные теги, лимиты title ≤120 / body ≤200 КБ / docs ≤1 МБ, CRUD + поиск с prefix-токеном и сниппетами, защита документов (`soul.md` нельзя удалить/опустить), атомарная запись docs.
- ✅ **Миграция**: `02-preferences.md`, `03-workspace.md`, `04-lessons.md` и другие `*.md/*.txt` (кроме `soul.md`/`01-user.md`/`AGENTS.md`) разбираются по заголовкам/буллитам в атомарные факты (с продолжениями строк и тегами файл+секция), копируются в `memory/archive/legacy-<timestamp>/`, затем оригиналы перемещаются; идемпотентно по `meta.schema_version`. Живая память Pi Nook мигрирована (161 факт), заголовки откурированы до ≤90 символов, индекс 21.7 КБ вместо ~97 КБ, предупреждение снято.
- ✅ **`agent/extensions/memory.ts`**: `before_agent_start` кладёт в `<memory>` полные `soul.md` и `01-user.md`, компактный `## Memory index` (группировка по тегу, только `ID — Title`) и инструкции; инструмент `memory` — `list/get/search/add/update/delete` для фактов + `read/write` только для `soul.md`/`01-user.md`/`AGENTS.md`; `/memory` (`list/search/review/path/agents/read/edit` + меню); предупреждение при индексе >24 КБ или >250 фактах.
- ✅ **UI/IPC**: `electron/memory.ts` + `electron/main.ts` (`memory:index`, `memory:facts:*`), `preload.ts`, `types.ts`; `MemoryPanel` в `Panels.tsx` переписан на вкладки **Facts** (поиск, список ID+title+tags, редактор title/body/tags, New/Save/Delete, index size/warning) и **Docs** (защищённые документы, save, предупреждения); CSS в `signature.css` на токенах Nocturne, без новых анимаций.
- ✅ **Проверено**: `/tmp/test-memory-db.mjs` (`MEMORY_DB_FACTS_OK`, `MEMORY_EXTENSION_OK`: CRUD/FTS/prefix/сниппеты/лимиты/soul guard/миграция+архив/идемпотентность/prompt содержит docs и index, но не body, tool actions); `/tmp/test-memory-ui.mjs` (`MEMORY_UI_OK`, порт 9431): Memory modal Facts/Docs, migrate+archive, add/update/delete факт, поиск с подсветкой, save protected doc, реальный mock-provider system prompt содержит `## Memory index` и полные docs без тел, console errors 0; скриншот `/tmp/pinook-memory-ui.png`; `npm run typecheck`, `npm run build` ok. Живая память заархивирована (`memory/archive/legacy-*`, `agents-md-before-index-*`), `AGENTS.md` агента обновлён под индексную память.

### 1.9. Настройки агента во время компактификации (готово)
- ✅ **Store deferral**: `src/state/store.ts` снимает snapshot (`model`, `thinkingLevel`, `availableThinking`, `planState`, `swarmModeActive`) на `compactSession`/`compaction_start`. Пока `compacting`, `setModel`/`setThinkingLevel`/`setAgentMode`/`togglePlanMode`/`setSwarmMode` оптимистично обновляют UI, показывают тост «Agent settings will apply after compaction finishes» и только ставят deferred-флаги — RPC и session entries не трогаются; `thinkingLevelsForModel` сразу даёт корректные уровни reasoning для выбранной модели; тултипы контролов добавляют «applies after compaction». На `compaction_end` (и fallback-таймере) `flushDeferredAgentSettings()` применяет mode → swarm → model → thinking с откатом при ошибке, затем `flushContextReload()`, `refreshMessages/Stats` и только потом `flushQueuedPrompts()`; `flushQueuedPrompts` также ждёт deferred flush. При возврате к исходной модели baseline восстанавливается; pending очищается на openSession/rpc exit.
- ✅ **Compaction settings во время compaction**: поля/range/Apply/Reset и Auto-compaction в Context modal остаются доступными; `settings.json` обновляется сразу, `flushContextReload` уходит в pending до конца компактификации, поэтому running compaction не меняется; добавлена note «Compaction is running — changes here will apply after it finishes and won’t affect this run», тосты сохранения с пометкой, тултипы контролов.
- ✅ Проверено: `/tmp/test-compaction-settings.mjs` (`COMPACTION_SETTINGS_OK`, порт 9419): при замороженном summary-запросе смена Mode→Ask, Agent→Swarm, Model→mock-pro, Reasoning→high и compaction limit 900000/keep 60000 не меняет compaction request (model mock-model) и не пишет entries; после release компактификация завершается, session entries plan-mode ask / swarm-mode true / model_change mock-pro / thinking high появляются, queued AFTER_COMPACTION уходит на mock-pro с reasoning_effort high, Ask tools без edit/write/plan, системный промпт содержит ASK MODE и SWARM MODE — ON, Context modal показывает сохранённый override mock/mock-pro, ошибок и console errors 0.

### 1.10. Todo-лента над чатом (готово)
- ✅ **TodoInline compact**: `src/components/chat/ToolCard.tsx` (одиночный `ToolCard`, preview и раскрытое тело, а также `TodoGroupCard`) рендерит todo-строки только как статус (иконка + подпись Done/In progress/Blocked/Pending) + `#id` + название в одну строку с ellipsis; details/reports в чате не показываются и остаются в Todo modal. CSS `.todo-inline*` в `app.css`/`signature.css` обновлён (старые `.todo-inline-details/.todo-inline-report/.todo-report-*` удалены).
- ✅ **TodoStrip**: `src/components/TodoStrip.tsx` рендерится в `App.tsx` перед `MessageList` (после TopBar/error-banner), при пустом списке возвращает null. Компактная glass-лента с gradient hairline: шапка `Tasks` + `done/total` + `Details`; grid auto-fit `minmax(min(100%, 132px), 1fr)` (5 задач помещаются в одну строку на 1024×600), каждая задача — кнопка только с названием и статусом (иконка + подпись Done/In progress/Pending/Blocked; teal/cobalt/rose/muted, активная мягко подсвечена). Details/reports остаются в Todo modal (клик по задаче/Details или F2), в ленте не показываются. Ширина выровнена по `--content-max` (колонка composer), responsive padding 30/18/12px; `.todo-strip-wrap + .chat-area .chat-scroll` уменьшает верхний отступ. `MessageList` ResizeObserver следит и за `.chat-scroll`, чтобы follow-mode не откреплялся при появлении/изменении ленты; новых анимаций/blur нет.
- ✅ Проверено: `/tmp/test-todo-strip.mjs` (`TODO_STRIP_OK`, порт 9421, изолированный mock): 5 задач со статусами Done/In progress/Blocked/Pending/Done, 2/5, только title+status (SECRET details/reports отсутствуют в ленте), полоса над `.chat-area` и ниже TopBar, выровнена по composer (840px), overflow 0 на 1440×920 / 1280×800 / 1024×600 (на 1024 высота 99.9px, chat 292px), клик по задаче и Details открывают Todo modal с details/report, live-обновление после todo tool call (2 Pending, 0/2), пустой новый чат скрывает ленту, console errors 0; скриншоты `/tmp/pinook-todo-strip.png`, `/tmp/pinook-todo-strip-1024.png`, `/tmp/pinook-todo-strip-live.png`. Проверено также: todo-карточка в чате (collapsed preview 2 строки + `+3 more…`, expanded 5 строк) содержит только `#id`, название и статус, `SECRET_` details/reports отсутствуют; скриншоты `/tmp/pinook-todo-card-compact.png`, `/tmp/pinook-todo-card-expanded.png`. Регрессии: typecheck, build, `/tmp/test-composer-ux.mjs` (`COMPOSER_UX_OK`), `/tmp/test-mode-dropdowns.mjs` (`MODE_DROPDOWNS_UI_OK`), `/tmp/test-attachments-ui.mjs` (`ATTACHMENTS_UI_OK`), `/tmp/test-mention-images.mjs` (`MENTION_IMAGES_OK`), `/tmp/test-compaction-settings.mjs` (`COMPACTION_SETTINGS_OK`), `/tmp/test-compaction-ui.mjs` (`COMPACTION_UI_OK`), `/tmp/test-swarm-ui.mjs` (`UI_E2E_OK`), `PI_NOOK_SMOKE_CLEAN=1 node scripts/rpc-smoke.mjs` ok, `npm run smoke:terminal` ok.


### 1.11. Откат и редактирование сообщений (готово, v0.2.3)
- ✅ **`agent/extensions/chat-control.ts`**: команда `/nook-message edit-user|rollback-user|rollback-assistant <n>` (n — индекс с конца среди сообщений роли на активной ветке, устойчиво к компактификации); `ctx.navigateTree(entry.id, { summarize: false })` (для assistant rollback — к user-entry текущего turn, чтобы удалить весь turn), затем `pi.appendEntry("nook-branch-point", { action, role, ordinal, from, entryId, targetId, at })` — новый leaf сохраняется в JSONL сразу, старые ветки остаются append-only; ошибки — понятным текстом (busy/compaction/out-of-range); копия синхронизируется в `~/.pi/agent/extensions/chat-control.ts`.
- ✅ **Store (`src/state/store.ts`, `src/types.ts`)**: `pendingEdit: { role, ordinalFromEnd, text, images? }`; `editMessage(message, ordinal)` (busy/compacting → toast «Stop the current run to edit messages»), `rollbackMessage(message, ordinal)`, `retryMessage(message)` (находит предыдущий user, откатывает turn, refreshMessages, resend с raw-вложениями и images), `clearPendingEdit()`; после `navigateTree` — `refreshMessages()` + `refreshBranchState()`; `openSession` сбрасывает edit-режим; защита от ложного успеха по счётчику активной ветки.
- ✅ **UI**: `src/components/chat/MessageItem.tsx` + `MessageList.tsx` — hover/focus actions: user `Edit` / `Rollback` / `Copy`, assistant `Retry` / `Rollback` / `Copy` (Tabler, aria-label, disabled с тултипом во время streaming/compaction); ordinal-маппинг с конца среди user/assistant считается по видимой ветке; `Composer.tsx` — баннер `Editing message` + `Cancel`, Esc отменяет и очищает composer, текст подставляется через `composerPatch`, исходные изображения восстанавливаются чипами; `signature.css` — стили `.composer-edit-banner`, focus-within actions, disabled; после rollback thread прокручивается вниз.
- ✅ **Проверено**: `/tmp/test-chat-control.mjs` (`CHAT_CONTROL_EXTENSION_OK`: ordinal, targets, branch point, out-of-range, usage, busy/cancel/error); CDP `/tmp/test-message-edit-ui.mjs` (`MESSAGE_EDIT_UI_OK`, порт 9433): Edit → composer + очистка ветки, old branch в JSONL, nook-branch-point, send replacement «Привет» → только он + новый ответ; Rollback assistant удаляет turn; disabled-кнопки при streaming; Retry перегенерирует без дубля user; Edit+Esc очищает composer; Rollback user удаляет turn; console errors 0; скриншот `/tmp/pinook-message-edit.png`; `npm run typecheck`, `npm run build`, `PI_NOOK_SMOKE_CLEAN=1 node scripts/rpc-smoke.mjs` ok.

### 1.12. Evals в репозитории + стабильный perf-гейт (готово, v0.2.4)
- ✅ **`evals/lib/`**: общие helpers — `paths.mjs` (ROOT, порт, artifacts), `temp.mjs` (изолированные XDG/profile/workspace/agentDir + sanitized env), `mock-provider.mjs` (SSE text/tool/slow streams, парсинг запросов), `fixtures.mjs` (mock models + JSONL-сессии с `usage.cost`, prefs), `electron.mjs` (detached Electron launch с process-group cleanup, CDP client, keyboard/composer helpers, screenshots), `jiti.mjs` (загрузка расширений + recorder), `assert.mjs`.
- ✅ **`evals/cases/` + `manifest.mjs`**: перенесены проверенные unit/runtime/UI-тесты — memory-db, chat-control, modes-extension, plan-extension, runtime-state, swarm-extension (`WITH_BRIDGE=1`), attachments-lib, files, compaction-lib, nook-lib, swarm-runtime (с реальными assertions: bridge auth, DAG/роли/worktree-изоляция, budget/cancel/timeout, события), memory-ui, message-edit, swarm-ui, composer-ui, attachments, compaction, compaction-settings, todo-strip, mode-dropdowns; в v0.2.5 добавлены `recall-indexer` (unit) и `recall` (ui); в v0.2.6 — `scrape`, `search`, `browser-extension` (unit) и `browser` (ui); в v0.2.7 — `tools-catalog` (unit); добавлены новые `speed-context` (splash, sessions.list, context ring/modal, переключение сессий, live ring) и `sidebar-working` (Working badge/кубики, фоновый run после переключения, очистка, возврат к ответу).
- ✅ **`evals/run.mjs`**: последовательный раннер (без гонок vendor/build/Electron lock), `--suite unit|runtime|ui|all`, `--case`, `--list`, `--report [--json]`, уникальный свободный CDP-порт на кейс, таймауты, свежий temp XDG/profile на кейс, отчёты `evals/reports/<timestamp>.json` + `.md` (+ `latest.*`), artifacts в `evals/reports/artifacts/<run-id>/`, exit 1 при падении; npm-скрипты `eval`, `eval:unit`, `eval:runtime`, `eval:ui`, `eval:report`.
- ✅ **`scripts/perf-smoke.mjs`**: пороги не менялись; добавлена диагностика внешней нагрузки (loadavg, cores, free mem, top CPU processes из `/proc`) при падении, запись `externalLoad` в отчёт и повтор на свежем изолированном профиле (`PERF_ATTEMPTS`, по умолчанию 2); `PERF_KEEP`/`PERF_SMOKE_REPORT` сохранены.
- ✅ **CI + docs**: `.github/workflows/evals.yml` (`typecheck`, `build`, `eval:unit`, `rpc-smoke`, `perf:smoke` под `xvfb-run`, artifact отчётов), `evals/README.md`, `AGENTS.md`/`README.md`/`PROJECT-MAP.md`; `evals/reports/` в `.gitignore`.
- ✅ **Проверено**: `npm run eval:unit` — 10/10 (после обновления устаревших ожиданий `plan-extension` под BUILD MODE); `node evals/run.mjs --case swarm-runtime` — `SWARM_RUNTIME_OK` (реальные assertions, 6 групп); `npm run eval:ui` — 11/11 (`memory-ui`, `message-edit`, `swarm-ui`, `composer-ui`, `attachments`, `compaction`, `compaction-settings`, `todo-strip`, `mode-dropdowns`, `speed-context`, `sidebar-working`), 91.4 s, console errors 0; `npm run perf:smoke` — `ok:true` (idle 0%/1.1%/0 animations, stream p95 16.6ms/max 36.4ms, 0 long tasks, typing max 6.2ms, scroll max 12.1ms, console 0); `npm run typecheck`, `npm run build`.

### 1.13. Total Recall — поиск по всей истории и памяти (готово, v0.2.5)
- ✅ **Индекс**: `electron/recall-indexer.ts` + `electron/recall-worker.ts` — SQLite WAL + FTS5 `unicode61` в `<agentDir>/recall.db` (`sessions`, `messages`, триггеры, дедуп `(session_path, entry_id)`, индексы session/role/cwd); инкрементальный парсинг JSONL по byte offset/tail (как в `sessions.ts`), читаются все ветки (включая заброшенные/rolled-back), `user`/`assistant`/`toolCall`/`toolResult`/`bashExecution`/compaction+branch summaries, исключены `system` и thinking-шум; текст записи обрезается до 12 КБ. Worker thread строит индекс в фоне (25 МБ файл не блокирует main), `electron/recall.ts` владеет worker'ом, watcher'ом session root (debounce 650 мс + polling новых workspace-папок) и IPC `recall:search` (`{query, workspace?, role?, limit?}`), `recall:stats`, `recall:reindex`, событие `recall:index-progress`; безопасный FTS-запрос (экранирование спецсимволов, prefix для последнего токена, limit 50), сниппеты с `⟦…⟧`-маркерами, группировка по чатам, фильтры workspace/role.
- ✅ **UI**: `src/components/RecallModal.tsx` — поиск с debounce 150 мс, tabs `All / Chats / Facts` (Facts через `memory.facts.search`), результаты группами (название чата, workspace, время, роль/инструмент, сниппет), ↑/↓/Enter/Esc, тихий статус индексации и Reindex; открывается из TopBar (quiet history icon), More-меню, Command Palette, Sidebar «Search chats» по Enter (с запросом) и `Ctrl/Cmd+Shift+F`. Клик/Enter открывает сессию через `store.jumpToRecallResult` + `store.recallJump`; `MessageList` находит сообщение по тексту/роли/toolCallId/timestamp (fallback после компактификации с info-тостом), разворачивает ранние страницы, скроллит к центру и подсвечивает `.message-row.is-recall-highlight`; клик по факту открывает Memory modal. Без `get_entries` — открытие сессии остаётся быстрым.
- ✅ **Проверено**: `evals/cases/recall-indexer.mjs` (`RECALL_INDEXER_OK`: all-branch/tool/abandoned, prefix/role/workspace, FTS-escape, incremental append, full reindex, prune, 24.3 МБ файл за 1.5 с с обрезкой); `evals/cases/recall.mjs` (`RECALL_UI_OK`: worker index 2 сессий, watcher/reindex, grouped search с сниппетами и ↑↓, abandoned branch, переход с scroll/highlight, Facts-вкладка → Memory modal, Sidebar Enter, hotkey, Esc, no-results, console errors 0); `npm run typecheck`, `npm run build` (main 177.1 КБ + preload 6.1 КБ + recall-worker 19.5 КБ); регрессии `eval:unit` 11/11, `eval:ui` 12/12 (speed-context, sidebar-working, message-edit, composer-ui, swarm-ui и все остальные; 96.5 с), `PI_NOOK_SMOKE_CLEAN=1 node scripts/rpc-smoke.mjs` ok, `npm run perf:smoke` ok:true на retry попытки 2 (попытка 1 — внешняя GPU-нагрузка, autoscrollPinned; пороги не менялись); скриншот `evals/reports/artifacts/.../recall.png`.

### 1.14. Мощный браузер + Nocturne Search + Vision QA (готово, v0.2.6)
- ✅ **BrowserManager + BrowserBridge** (`electron/browser.ts`, `electron/browser-bridge.ts`): правая resizable-панель `sidebar | chat | browser` (≤1180px overlay), до 8 вкладок `WebContentsView` (ленивое создание, `about:blank`-прогрев перед debugger-доменами), партиции `persist:pinook-browser[-<profile>]`, sandbox/contextIsolation/noNodeIntegration/webSecurity, permissions deny, downloads opt-in, reject invalid certificates, http/https-only навигация, `_blank` → новая вкладка; омнибокс (URL/поиск + история), find-in-page, zoom, меню, история в `<agentDir>/browser.db` (SQLite WAL + FTS5); профили/прокси/locale/timezone/stealth (Chrome UA, anti-fingerprint-скрипт, WebRTC non-proxied UDP off); loopback HTTP bridge `127.0.0.1:0` + bearer (timing-safe, body ≤1 МБ) и env `PI_NOOK_BROWSER_URL/TOKEN` для RPC-сессий.
- ✅ **Nocturne Search + scrape** (`electron/search.ts`, `electron/scrape.ts`): цепочка провайдеров `searxng → exa → brave → tavily → ollama → firecrawl → jina → duckduckgo` (keyless fallback), TTL/LRU-кэш, `search:test-provider`, конфиг `<agentDir>/web-search.json` `0600` с маскированием ключей; SSRF-guard с DNS resolve, pinned lookup и ревалидацией редиректов, лимиты 10 с / 8 МБ / 5 редиректов, content-type whitelist, `@mozilla/readability` + `linkedom` + `turndown` → markdown/links, hosted Jina/Firecrawl только по явному `hostedOptIn`.
- ✅ **UI**: `BrowserPanel.tsx` — вкладки, омнибокс с подсказками истории и индикатором провайдера, find bar, меню (Settings/History/Clear/zoom/Home/Close), встроенный экран результатов Nocturne Search (карточки с доменом/сниппетом, `Open` / `Open in tab` / `Ask agent`), скрытие native view под модалками/поиском/пустой вкладкой, bounds через `ResizeObserver` → `browser:set-bounds`; кнопка Browser в TopBar, More-меню, Command Palette, hotkey `Ctrl/Cmd+Shift+B`; настройки Settings → Search & Browser (провайдеры, маскированные ключи, тест, default engine, hosted opt-in, homepage/profile/proxy/locale/timezone/stealth/downloads); lazy-чанк.
- ✅ **Агентский слой**: `agent/extensions/browser.ts` (только при bridge env) — 16 инструментов `browser_open/search/snapshot/click/type/press/scroll/wait/screenshot/extract/console/network/tabs/back/forward/reload`, реальные CDP input-события, snapshot с `ref` и лимитами, PNG-скриншоты как ImageContent, console/network кольцевые буферы 500/200, **без произвольного evaluate**; копия синхронизирована в `~/.pi/agent/extensions/browser.ts`.
- ✅ **Проверено**: `evals/cases/scrape.mjs` (`SCRAPE_OK`: private/loopback/metadata/file/credentials blocked, readable/redirect/binary/hosted opt-in), `evals/cases/search.mjs` (`SEARCH_OK`: searxng, cache, exa fallback, ddg keyless, test, 0600, masking, reset), `evals/cases/browser-extension.mjs` (`BROWSER_EXTENSION_OK`: env-gating, 16 tools, snapshot/search/screenshot/extract/console/network/tabs), `evals/cases/browser.mjs` (`BROWSER_UI_OK`: RPC tool list, panel/omnibox, modal hides view, bridge 401/200, open/snapshot/click/type/wait/press/scroll, back/forward, extract, PNG screenshot, console/network, stealth probe, tabs, search screen + Ask agent, history FTS/dropdown, settings round-trip, hotkey, More menu, console errors 0); `npm run typecheck`, `npm run build`, `eval:unit` 14/14, `eval:ui` 13/13, `rpc-smoke`, `perf:smoke` (`ok:true` на retry попытки 2 из-за внешней GPU-нагрузки; пороги не менялись); `THIRD_PARTY_NOTICES.md` дополнен Readability/linkedom/turndown; `PROJECT-MAP.md` обновлён.

### 1.15. Полный каталог инструментов в системном промпте (готово, v0.2.7)
- ✅ **`agent/extensions/tools-catalog.ts`**: на каждом `before_agent_start` формирует `sections.tools_catalog` — авторитетный список всех реально активных инструментов (`pi.getActiveTools()` + `pi.getAllTools()`): имя, label, полное описание и полный JSON Schema параметров (и `outputSchema`, если задан). Неактивные и скрытые (`hiddenTools`) инструменты исключаются; каталог отражает Ask/Plan/Build, доступность browser bridge, Swarm/Sole, MCP/LSP/Skills и меняется динамически; `promptSnippet` больше не единственный источник видимости инструмента в промпте. Добавлен в бандл-расширения `electron/pi-runtime.ts` и зеркало `~/.pi/agent/extensions/tools-catalog.ts`.
- ✅ **Проверено**: `evals/cases/tools-catalog.mjs` (`TOOLS_CATALOG_OK`: активные/скрытые, browser-схемы, динамическое обновление, fallback на `selectedTools`); live RPC в `evals/cases/browser.mjs` проверяет, что системный промпт содержит `<tools_catalog>` со всеми 16 browser-инструментами, их полными описаниями и JSON Schema; `typecheck`, `build`.

---

## 2. Part B — следующий активный этап: MCP + LSP + Skills + Evals

Порядок работ: сначала инфраструктура и evals, затем MCP, LSP, Skills. После каждого блока — обязательные evals/проверки и отчёт.

### 7. MCP-серверы: поддержка и UI ⏳

**Цель.** Полноценно поддержать MCP в Pi Nook: встроенный MCP-слой Pi, конфиги, статусы серверов, доверие к project-конфигу и удобный UI.

**Опора на встроенные возможности Pi.**
- Pi 1.12.0 уже содержит built-in extension `mcp` и поддержку MCP: конфиг `<agentDir>/mcp.json` и project-конфиг `.pi/mcp.json`, команда `/mcp`, exposures, OAuth, инструменты с именами `mcp__<server>__<tool>` (см. `vendor/pi/docs/mcp.md`, `vendor/pi/examples/sdk/14-codemode-mcp.ts`).
- Не патчить `node_modules`/`vendor/pi`; обёртка/управление — в `electron/mcp.ts` и/или `agent/extensions/mcp-control.ts`.

**Планируемая реализация.**
- `electron/mcp.ts` (или аналог): чтение/валидация конфигов MCP, статусы серверов и tools, безопасное переключение enabled/disabled, reload, путь к логам; не отдавать секреты (env/headers/tokens) в renderer (маскировать, только имена/статусы).
- Project `.pi/mcp.json` подключать **только после явного trust** (диалог/подтверждение пользователя), с понятным предупреждением о запуске сторонних серверов.
- `agent/extensions/mcp-control.ts` — fallback/команда статуса, если встроенного `/mcp` недостаточно; интеграция с bridge/UI.
- UI: `McpPanel.tsx` + `McpModal` в `ModalHost` (Command Palette / More / hotkey опционально): список серверов (stdio/http, scope user/project, статус connected/connecting/error, число tools, ошибка), вкл/выкл, reload, открыть конфиг, заметка о доверии project-конфигу.
- В Settings — аккуратный раздел MCP (без показа секретов).

**Безопасность и лимиты.**
- Секреты только в main/agent dir; файл конфига при необходимости `0600`; в логах и renderer не печатать значения токенов/заголовков.
- Лимиты на размер/таймауты запуска/подключения; ошибки серверов показывать текстом (не только цветом).
- Не запускать project MCP-серверы без trust.

**Критерии приёмки.**
- [ ] MCP-сервер (mock stdio и/или локальный HTTP) подключается, его tools появляются у агента как `mcp__server__tool`.
- [ ] UI показывает серверы/статусы/tools, умеет toggle/reload, не раскрывает секреты.
- [ ] Project `.pi/mcp.json` требует trust; после отказа не запускается.
- [ ] Evals покрывают подключение, ошибки, маскирование секретов и trust-сценарий.
- [ ] `typecheck`, `build`, `rpc-smoke`, `perf-smoke` зелёные; документация обновлена.

### 8. LSP-слой и интерфейс диагностик ⏳

**Цель.** Дать агенту и пользователю быстрые language-server возможности (диагностики, hover, definition, references, symbols) без права менять код через LSP.

**Планируемая реализация.**
- `electron/lsp.ts`: собственный JSON-RPC клиент (Content-Length framing, stdio), менеджер процессов/сессий, timeouts, перезапуск при падении, лимиты вывода.
- Конфиги: `<agentDir>/lsp.json` + project `.pi/lsp.json` (только после trust, по аналогии с MCP); авто-детект серверов для TS (`typescript-language-server`), Python (`pyright`/`basedpyright` или `python-lsp-server`), Go (`gopls`), Rust (`rust-analyzer`), C/C++ (`clangd`) — только если бинарь найден, иначе понятная подсказка «not installed».
- **v1 только read-only методы**: `diagnostics` (pull/publishDiagnostics), `hover`, `definition`, `references`, `documentSymbol`, `workspaceSymbol`. **Без** rename/format-применения и любых write-методов.
- Мост к агенту: loopback env `PI_NOOK_LSP_URL`/`PI_NOOK_LSP_TOKEN` → `agent/extensions/lsp.ts`: tool `lsp` (action + path/line/char) и хук после `edit`/`write` для запроса свежих диагностик.
- UI: `DiagnosticsPanel.tsx` + `DiagnosticsModal` (или вкладка/панель в Mission Control/Status): список диагностик по файлам (error/warning/info, строка/колонка), переход к файлу/строке, статус серверов, кнопка refresh; в TopBar/Composer — тихий индикатор числа ошибок для активного workspace.
- Кэш диагностик по файлу/версии, debounce, отмена устаревших запросов; не блокировать renderer.

**Критерии приёмки.**
- [ ] Для тестового TS/Python-репо LSP стартует, отдаёт diagnostics/hover/definition/references/symbols.
- [ ] Write-методы LSP недоступны (только whitelist read-only v1).
- [ ] Project-конфиг не активируется без trust; отсутствие бинаря не роняет приложение.
- [ ] Tool `lsp` и хук после edit/write работают в Pi Nook; вне моста TUI-расширение не регистрирует tool.
- [ ] Evals на temp-репо (mock LSP-сервер + реальный сервер при наличии), UI-проверка diagnostics modal, `perf-smoke` без регрессий.

### 9. Skills: менеджмент и UI ⏳

**Цель.** Сделать skills (agentskills.io-формат, `SKILL.md`) видимыми и управляемыми в Pi Nook, не ломая встроенный loader Pi.

**Планируемая реализация.**
- `electron/skills.ts`: сканирование `<agentDir>/skills`, `.pi/skills`, `.agents/skills` и установленных packages; парсинг frontmatter (`name`, `description`, `disable-model-invocation`), валидация путей, лимиты размера/глубины, защита от выхода за разрешённые директории; кеш с инвалидацией по mtime.
- UI: `SkillsPanel.tsx` + `SkillsModal` (Command Palette / More): список skills по источникам (user/project/package), описание, путь, статус (enabled/disabled, model-invocation on/off), диагностика ошибок парсинга; просмотр `SKILL.md`, enable/disable (если Pi это поддерживает конфигом/настройками — иначе только чтение/инспекция), reload.
- Учитывать встроенный Pi skills-слой (`vendor/pi/docs/skills.md`, `loadSkillsFromDir`, `skills.d.ts`); не дублировать реализацию загрузки, а дополнять UI/управление.
- Project skills — с пометкой источника и trust-предупреждением, если это требуется политикой Pi.

**Критерии приёмки.**
- [ ] Сканер находит skills в user/project/package директориях, показывает frontmatter/описание/диагностику.
- [ ] Path-guard не позволяет читать/показывать файлы вне разрешённых roots.
- [ ] UI показывает источники и статусы; reload подхватывает изменения.
- [ ] Evals с temp-директориями (валидный/битый SKILL.md, symlink/escape, лимиты), `typecheck`/`build`/`rpc-smoke`/`perf-smoke`.

### 10. Evals и финальная приёмка ⏳

**Цель.** Детерминированная регрессионная защита для всех новых функций: без платных API-вызовов, на mock-провайдере и temp-репозиториях.

**Планируемая реализация.**
- Каталог `evals/`: фикстуры, mock-провайдер (OpenAI SSE), temp git-репозитории, helpers запуска Electron/Pi Nook и расширений.
- `scripts/eval-swarm.mjs` + npm-скрипты `eval:swarm`, `eval:all` (и отдельные `eval:mcp`, `eval:lsp`, `eval:skills` по мере готовности).
- Портировать из `/tmp` в репозиторий проверенные тесты:
  - `/tmp/test-swarm-runtime.mjs` (bridge auth, DAG, worktree, budgets, cancel, timeout);
  - `/tmp/test-swarm-extension.mjs` (tools/mode/model/abort/isError);
  - `/tmp/test-swarm-ui.mjs` (F6, Mission Control, live/steer/complete/cancel, tool-card, branch state);
  - полезные проверки из `/tmp/test-plan-extension.mjs`, `/tmp/test-sidebar-working.mjs` и др.
- Формат отчёта: `evals/reports/<timestamp>.json` + markdown pass/fail; ненулевой exit code при падении; краткий вывод в консоль.
- Evals обязательны после реализации каждого блока (MCP/LSP/Skills) и перед финальным «готово».

**Финальная приёмка Part B.**
1. `npm run typecheck`.
2. `npm run build` (отдельным шагом — не параллелить с тестами).
3. `PI_NOOK_SMOKE_CLEAN=1 node scripts/rpc-smoke.mjs`.
4. `npm run perf:smoke` — без регрессий (idle ≤3%, stream max ≤40 мс / advisory ≤25 мс, 0 long tasks, autoscroll gap ≤2, console errors 0).
5. `npm run eval:all` (или актуальные `eval:*`) — все зелёные.
6. CDP-регрессия UI: streaming, tool cards, plan/todo live, memory, Git, Swarm Mission Control, новые MCP/LSP/Skills модалки, восстановление сессии.
7. TUI-проверка расширений (jiti + PTY-эмулятор, геометрии `80×24`…`184×30`, SGR-клики, контраст WCAG) для изменённых `agent/extensions`.
8. Документация: `AGENTS.md`, `README.md`, `ROADMAP.md`, перегенерировать `PROJECT-MAP.md` (`/init` или jiti-скрипт сканера); обновить память; проверить `THIRD_PARTY_NOTICES.md` при переиспользовании MIT-кода.

---

## 3. Backlog: Nocturne Stage — флагманская «вау»-фича ⏳

**Идея.** Единый цикл «репетиция → хроника → дубли → премьера» вокруг реального workspace. Local-first; реальный workspace не меняется до явного **Promote**. Должно быть изящно и понятно, без превращения в отдельную IDE.

### 11. Stage — репетиция в изолированном worktree
- Агент работает в отдельном git worktree, основной workspace остаётся нетронутым до Promote.
- Показ diff относительно базового коммита/чекпоинта, список файлов, возможность Promote (применить изменения в основной workspace) или Discard.
- Worktree-каталог: `app.getPath("userData")/stage/<repoHash>/<takeId>`; создание `git worktree add --detach`; аккуратная очистка.

### 12. Chronicle / Rewind — хроника и откат
- Визуальная лента-дерево ходов сессии: сообщения, tool calls, длительности, токены, ошибки, файловые снапшоты.
- Скраббинг по времени (как таймлайн), diff на выбранный момент, переход к сообщению/инструменту.
- Откат к точке с обязательным страховочным снапшотом (сначала сохранить текущее состояние, потом восстанавливать), ветвление от выбранной точки.
- **Shadow-снапшоты**: alternate `GIT_INDEX_FILE` + `git add -A` + `git write-tree`/`commit-tree`; скрытые refs `refs/pi-nook/checkpoints/<sessionId>/<seq>`; sidecar JSON в `$XDG_CONFIG_HOME/pi-nook/checkpoints/`; не трогать ignored-файлы; не засорять обычные ветки/статус.

### 13. Takes / Multiverse — параллельные дубли
- 2–3 параллельных дубля из чекпоинта с разными моделями / thinking / промптами (и, при необходимости, разными worktree).
- Сравнение: diff'ы, расход токенов/стоимость, активность/длительность, результаты.
- Действия: Promote (выбрать победителя и применить), Discard, сохранить как ветку/ветвление.

**Планируемые модули (уточнить при старте):** `electron/stage.ts`, `electron/checkpoints.ts`, UI `StagePanel`/`ChronicleTimeline`/`TakesCompare` (возможно, отдельный модальный/панельный слой в Nocturne-стиле), интеграция с `rpcPool` и `sessions:branch-state`.

**Инварианты:** все git-операции с таймаутами и `GIT_TERMINAL_PROMPT=0`; ошибки обратимы; перед restore — safety-снапшот; тяжёлые diff/снапшоты не блокируют renderer; права/пути проверяются path-guard.

---

## 4. Встроенный браузер, поиск и скрапинг — ✅ реализовано в v0.2.6

- ✅ **Browser Panel**: Chromium `WebContentsView` (lazy, до 8 вкладок), раскладка `sidebar | chat | browser`, resizable-панель (на узких окнах overlay), партиции профилей, sandbox/contextIsolation/noNodeIntegration/webSecurity, permissions deny, downloads opt-in, reject invalid certs, только http/https, `_blank` → новая вкладка, view скрывается под модалками/поиском; история в `browser.db` (FTS5); find/zoom/stop/back/forward/reload; stealth-слой (Chrome UA, минимальные anti-fingerprint-патчи, WebRTC non-proxied UDP off) — честная privacy-гигиена, без обещаний обхода CAPTCHA.
- ✅ **Loopback bridge + агентские инструменты**: `127.0.0.1:0` + bearer в env `PI_NOOK_BROWSER_URL/TOKEN`; `agent/extensions/browser.ts` — 16 высокоуровневых инструментов, snapshot с `ref` (~200 элементов), реальные CDP input events, PNG-скриншоты (ImageContent), console/network буферы, readable extract; **без произвольного evaluate**.
- ✅ **Nocturne Search**: встроенный React-экран результатов, карточки с доменом/сниппетом, `Open` / `Open in tab` / `Ask agent`; `electron/search.ts` — цепочка SearXNG → Exa → Brave → Tavily → Ollama → Firecrawl → Jina → DuckDuckGo (keyless fallback), TTL/LRU-кэш, `web-search.json` `0600`, ключи только в main и маскируются в Settings, тест-кнопка провайдера; CSP renderer остаётся строгой.
- ✅ **Scraping / extraction**: `electron/scrape.ts` — SSRF-guard (DNS resolve, запрет private/loopback/link-local/multicast/metadata/CGNAT, pinned lookup, ревалидация каждого редиректа), лимиты 10 с / 8 МБ / 5 редиректов, content-type whitelist; `@mozilla/readability` + `linkedom` + `turndown`; hosted Jina/Firecrawl только по явному `scrape.hostedOptIn`.
- ✅ **Провайдеры v1**: Electron Chromium + перечисленная цепочка поиска; AGPL SearXNG используется только как внешний HTTP-сервис, MIT-зависимости — с нотисами в `THIRD_PARTY_NOTICES.md`.
- ⏳ **Backlog v1.5+**: Local Chrome/Chromium via CDP, remote CDP, облачные пресеты (Browserbase/Steel.dev/Browserless), дополнительные провайдеры (Exa MCP keyless, Crawl4AI, Bright Data только явно), opt-in canvas/WebGL-шум для anti-fingerprint, автоматическое визуальное сравнение состояний (Vision QA diff) поверх готовых скриншотов + console/network.

## 5. Дальние идеи / backlog 💡

- **Vision QA** — базовый слой готов в v0.2.6 (`browser_screenshot` PNG + `browser_console`/`browser_network`); дальнейшее — автоматическое сравнение состояний/визуальные замечания модели как отдельный инструмент/панель.
- **Flight Recorder** — запись и воспроизведение сессий/действий агента для отладки и разбора инцидентов.
- ~~**Total Recall**~~ — ✅ реализовано в v0.2.5 (см. 1.13): локальный SQLite/FTS5-индекс, поиск по чатам/веткам/tool-вызовам/фактам, переход к сообщению.
- Детали и UX этих идей проработать при старте; не смешивать с текущими этапами.

---

## 6. Инварианты и ограничения (обязательны для всех этапов)

- **UI только на английском**; ответы ассистента, документация и память — на русском (если в репозитории нет другого сложившегося языка).
- **Тема одна** — тёмная Nocturne; новые элементы только на токенах/производных `tokens.css`/`signature.css`, без новых хардкод-цветов; `rose` только для ошибок; контраст text/muted/accent/success/error/warning на panel/selected ≥ 7:1; dim/faint — только для декоративных подсказок ≥ 4.5:1.
- **Иконки Tabler** (`@tabler/icons-react` / tabler SVG), не lucide.
- **Хранилище Pi Nook отделено от Pi** (`~/.pi/agent` не изменять; сессии — только явный импорт).
- **Не патчить** `node_modules` и `vendor/pi`; общие изменения Pi-харнесса — в `agent/extensions/` и `electron/`.
- **Composer UX**: карточка с attachment tray, textarea и одной toolbar-строкой; Workspace/Git/Context/Todo/Memory — в `ComposerContextMenu` (Session menu вверх), Mode/Agent — dropdowns, View plan/Compact/More/Attach/Send — компактные ghost/icon-кнопки; badge `Edits off` только вне Build; постоянной строки key-hints нет; все действия доступны с клавиатуры/tooltip, ContextRing остаётся видимым в TopBar и Composer; никаких новых бесконечных анимаций/blur (perf:smoke).
- **@-меншны**: `@`-поповер по workspace-файлам (картинки первыми при пустом запросе, image-иконка/тег) + `Choose image…` из файловой системы; выбор файла сразу прикрепляет его (картинка → thumbnail, текст/бинарник → чип) и вставляет @-ссылку в текст (не удаляет); имена с пробелами поддерживаются (quoted и allowSpaces при открытом поповере); ручные `@path` резолвятся на send без дубликатов и остаются в тексте/промпте, в bubble @-токены — inline link-чипы; unresolved остаются с toast.
- **Режимы Ask/Plan/Build**: Mode dropdown заменяет Plan mode toggle в Composer, View plan остаётся отдельной кнопкой; `PlanState.mode` (ask|plan|build), `active===plan`; Ask/Plan блокируют edit/write, plan tool только в Plan, Build — полный доступ; лёгкий destructive guard в Ask/Plan; `agent_mode` в системном промпте (ASK/PLAN/BUILD), `/mode [ask|plan|build|status]`, F3 тогглит Plan↔Build. `ChipSelect.tsx` — общий доступный dropdown (menu/menuitemradio/aria-checked/клавиатура/upward). Верхний `<runtime_state>` pseudo-XML блок (общий `ui/runtime-state.ts`) всегда идёт в `<addendum>` после docs и перекрывает старые упоминания режима/делегирования.
- **Todo-лента над чатом**: `TodoStrip` показывает только названия и статусы задач, скрывается без todo, клик/Details открывают Todo modal; выровнена по composer, одна строка до 1024×600, без новых анимаций/blur; follow-mode не открепляется при изменении высоты чата.
- **Память**: `memory-db.ts` — единственная точка SQLite/FTS5/миграции; в промпт идут только `soul.md`, `01-user.md` целиком и `ID — Title` индекс фактов (тела — через `memory get/search`); legacy-файлы не удалять (архив в `memory/archive/legacy-*`); `soul.md` нельзя удалить/опустить; лимиты title ≤120/body ≤200 КБ/индекс ≤24 КБ или ≤250 фактов; каждый коммит поднимает patch-версию харнесса.
- **Настройки во время компактификации**: snapshot модели/режима/агента/thinking на старте; при `compacting` UI меняется оптимистично, RPC/entries/reload откладываются до `compaction_end`; порядок применения mode → swarm → model → thinking → context reload → refresh → queued prompts; running compaction не меняет свой snapshot; compaction settings пишутся сразу, reload откладывается.
- **Секреты**: только main/agent dir; не показывать в renderer, не логировать, маскировать в Settings; файлы с ключами `0600`; renderer не ходит во внешнюю сеть, CSP строгая.
- **Git-инспектор read-only** (`GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`, timeout 10 с, path-guard); новые git-операции Stage/checkpoint — обратимые, с safety-снапшотом и таймаутами.
- **Swarm**: Agent dropdown в Composer переключает Sole Agent / Swarm; в Sole Agent `subagent`/`swarm` блокируются в `tool_call` и промпт получает `CURRENT MODE: SOLE AGENT — no delegation`, в Swarm — `SWARM MODE — ON (subagents enabled)` с **recommended, not forced** делегированием и конвенциями when/when-not, self-contained brief, ролей/изоляции, DAG 2–4, evidence/verification; readonly-роли не получают edit/write; tester/coder по умолчанию в worktree; лимиты concurrency/depth/timeout/бюджеты; nested spawn off; дочерние сессии не светятся в сайдбаре.
- **MCP**: project `.pi/mcp.json` только после trust; секреты не в renderer.
- **LSP v1**: только read-only методы, без rename/format-применения.
- **Тесты и evals**: детерминированные, на mock-провайдере/temp-репозиториях, без платных API-вызовов; запуск после каждого блока и до отчёта «готово».
- **Скорость**: не ломать Part A (композитинг, батчинг стрима, memoization, `content-visibility`, follow-mode, лёгкий `git:quick`, инкрементальные сессии); `perf-smoke` — регрессионная защита; не вызывать `get_entries` в горячих путях.
- **Коммиты/пуш**: только в GitHub `origin` (`git@github.com:Siririn77/Pi-Nook.git`), ветка `main`; после значимых этапов — обновлять `AGENTS.md`, `README.md`, `ROADMAP.md`, `PROJECT-MAP.md`, память.

---

## 7. Быстрые команды

```bash
npm run typecheck
npm run build          # отдельным шагом, не параллелить с тестами (prebuild гоняет vendor:pi)
npm run smoke:rpc      # или PI_NOOK_SMOKE_CLEAN=1 node scripts/rpc-smoke.mjs
npm run smoke:terminal # после build
npm run perf:smoke     # после build
npm start              # electron . --no-sandbox
npm run dev
npm run dist
./scripts/install-linux.sh
```

Планируемые команды после Part B:
```bash
npm run eval:swarm
npm run eval:all
# по мере готовности: eval:mcp, eval:lsp, eval:skills
```

---

## 8. Как продолжать работу

1. Взять следующий незакрытый пункт из раздела 2 (или backlog по согласованию с пользователем).
2. Создать/дополнить `todo` с конкретными шагами, файлами и проверкой.
3. Сначала прочитать актуальные исходники и `AGENTS.md`/`PROJECT-MAP.md`; не полагаться только на этот roadmap.
4. Реализовать слой, затем evals/проверки, затем отчёт и коммит/пуш.
5. Обновить этот файл: отметить выполненное ✅ и перенести/уточнить оставшееся.

# AGENTS.md — Pi Nook

Desktop-клиент Pi (Electron 45 + Vite + React 19 + TS + Zustand + Tabler). Общается с встроенным Pi Agent 1.12.0 по JSONL RPC через stdio. UI на английском, ответы ассистента — на русском. Тема одна: тёмная Nocturne.

## Планы

- `ROADMAP.md` — актуальный план развития и backlog (MCP, LSP, Skills, evals, Nocturne Stage, браузер/поиск/скрапинг, провайдеры, инварианты). Сверяться с ним при выборе следующей задачи и обновлять статусы по мере выполнения.

## Команды

```bash
npm install
npm run build       # prebuild: vendor:pi → vite build (renderer) + esbuild (electron)
npm run dev         # vite dev server + Electron (сам запускает vendor:pi), --no-sandbox
npm run typecheck   # tsc --noEmit
npm run smoke:rpc   # smoke-тест embedded RPC (Electron как Node); PI_NOOK_SMOKE_CLEAN=1 — без ~/.pi конфига
npm run smoke:terminal # E2E терминала (после build): full-width, ввод/вывод, resize, мультивкладки, workspace, cleanup
npm run perf:smoke  # perf-регрессия (после build): idle CPU, стрим, typing/scroll, autoscroll, console на изолированном mock-провайдере
npm start           # запуск собранного приложения (electron . --no-sandbox)
npm run dist        # build → electron-builder AppImage в release/
./scripts/install-linux.sh  # launcher, desktop entry, иконки hicolor
```

- `vendor/` генерируется (`scripts/vendor-pi.mjs`) и в git не входит: не редактировать руками, после обновлений зависимостей — `npm run vendor:pi`.
- Порядок правок: сначала `npm run build`, и только отдельным шагом запускать приложение/тесты — иначе подхватится старый `dist`/`dist-electron`.
- Electron на Ubuntu требует `--no-sandbox` в argv (уже в `npm start`, `dev.mjs`, лаунчере). При тестах Electron/CDP запускать detached и убивать группу процессов, иначе остаётся single-instance lock.

## Архитектура

```
electron/           main process (esbuild → dist-electron/main.mjs ESM, preload.cjs CJS)
  main.ts           BrowserWindow, IPC, allowlist RPC-команд, security policy, single-instance
  pi-runtime.ts     выбор embedded/external runtime, бандл-расширения и провайдер
  pi-rpc.ts         супервизор JSONL RPC (LF-фрейминг, id/timeout, stop epoch, stderr tail)
  sessions.ts       инкрементальный индекс JSONL-сессий, локальный branch state (plan/todo), watcher, удаление в корзину
  memory.ts         чтение/запись memory с валидацией (soul.md/AGENTS.md защищены)
  prefs.ts          ~/.config/pi-nook/prefs.json (атомарная запись)
  migration.ts      bootstrap отдельного agent dir Pi Nook + импорт сессий из Pi (~/.pi/agent)
  git.ts            read-only git-инспектор: статус/ветка/файлы/диффы/коммиты/remotes (execFile, timeout, path-guard)
  swarm.ts          SwarmRuntime: loopback HTTP bridge, DAG-субагенты, worktree-изоляция, роли, бюджеты
  terminal.ts       TerminalManager: PTY-сессии Bash (@lydell/node-pty), до 8 параллельных, валидация cwd/cols/rows, очистка env, killAll
  files.ts          workspace files: list (ignore/лимиты/кэш), read (path-guard, image/text/binary), stage в <agentDir>/attachments
  compaction.ts     <agentDir>/settings.json: атомарное чтение/запись compaction/modelOverrides, валидация limit/keepRecent
  pi-binary.ts      resolveAgentDir / resolveSessionRoot / resolvePiBinary
src/                renderer (React)
  state/store.ts    zustand-стор: RPC-редьюсер, действия, восстановление plan/todo из branch, compaction-settings + live-reload
  components/       TitleBar, Sidebar, TopBar, chat/, Composer, NookCompanion, Panels (модалки Plan/Todo/Memory/Context + Compaction), GitPanel (модалка Git), SwarmPanel (Mission Control), TerminalPanel/TerminalSession (нижний док с вкладками), ModalHost, ExtensionDialogHost…
  lib/messages.ts   нормализация сообщений Pi → UIMessage
  lib/context.ts    оценка токенов контекста (chars/4) fallback + effectiveContextBudget (лимит компактификации)
  lib/attachments.ts вложения: классификация/image/text/binary, pi_nook_attachments маркеры, @-меншны, фильтр файлов
  lib/nook.ts       NookState + nookStateFromSession (состояние только из реальных busy/compacting/toolExec/swarmGroups)
  assets/nook/      прозрачные SVG состояний Нука (rest/think/work-type/work-study/work-plan/swarm) из nook-states-src, tile-bg удалён
  styles/           tokens.css (Nocturne), base.css, app.css, signature.css (scene, glass, cubes, nook, compaction, polish)
agent/extensions/   встроенные plan.ts, todo.ts, memory.ts, init.ts, project-context.ts, swarm.ts, context.ts + ui/*, init/* (также работают в Pi TUI)
docs/nook-constitution.md  конституция персонажа Нука (5 частей, палитра, состояния из событий)
scripts/            vendor-pi.mjs, build-electron.mjs, dev.mjs, rpc-smoke.mjs, terminal-smoke.mjs, perf-smoke.mjs, install-linux.sh
```

### Embedded Pi

- Dev: `vendor/pi/dist/bundle/rpc-entry.js`; packaged: `resources/pi` (+ `resources/pi-packages`, `resources/pi-extensions` из `electron-builder.yml`).
- Запуск: `ELECTRON_RUN_AS_NODE=1 process.execPath <rpc-entry> --extension … [--session <path>]`, `NODE_PATH=<pi>/jiti-runtime` (TS-расширения грузятся через jiti), `PI_CODING_AGENT_DIR` = agent dir Pi Nook (передаётся child-процессу; main его не наследует).
- Бандл-расширения (`plan/todo/memory/init/project-context/swarm/context`) подключаются, только если у пользователя нет одноимённого файла в `<agentDir>/extensions/` или `<cwd>/.pi/extensions/`; провайдер `pi-ollama-cloud` — если нет в `settings.json packages` или `<agentDir>/npm/node_modules`.
- `context.ts` регистрирует `/nook-context-reload`: в idle делает `ctx.reload()` (Pi перечитывает `settings.json` с compaction override), в busy откладывает и шлёт команду из `agent_settled`; копия синхронизируется в `~/.pi/agent/extensions/context.ts`.
- `/init` детерминированно сканирует репозиторий и пишет `PROJECT-MAP.md`; `AGENTS.md` генерирует сам агент по карте и исходникам (при отсутствии файла или по `/init force`, без force существующий не трогается). `project-context.ts` на каждом `before_agent_start` свежими читает локальные `AGENTS.md` и `PROJECT-MAP.md` и добавляет их в секцию `project_docs`, фильтруя дубль из штатного `project_context`.
- Процессы Pi в main живут в пуле (`rpcPool`): переключение чатов не убивает процесс, активный run продолжается в фоне и восстанавливается при возврате; LRU-вытесняются только idle-процессы, на quit останавливаются все.
- Fallback: `PI_NOOK_EXTERNAL_PI=1` или `prefs.piBinary` → внешний `pi --mode rpc`.
- Хранилище Pi Nook полностью отделено от Pi: при первом запуске `ensurePiNookAgentDir` создаёт agent dir и одноразово seed-ит из legacy `~/.pi/agent` auth/models/models-store/settings (без TUI-полей)/AGENTS.md/memory/npm; сессии не копируются, для них явный импорт `migration:import-sessions` (кнопка Settings → Migration from Pi и пустой sidebar).

### RPC и IPC

- Транспорт: JSONL stdout, строгий фрейминг по `\n` (снимать `\r`), команды с `id` → `response`; события Pi идут в `rpc:record`, падение процесса — в `rpc:exit`.
- Renderer не имеет Node: только `window.piDesktop` из `electron/preload.ts` (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`); строгий CSP в `index.html`, внешние ссылки открываются только через `shell.openExternal` для http/https/mailto.
- Новая RPC-команда должна быть добавлена в `ALLOWED_COMMANDS` в `electron/main.ts`, иначе `rpc:command` её отклонит.
- Extension UI: `extension_ui_request` (`select/confirm/input/editor`) → `ExtensionDialogHost` → `rpc:extension-response`.
- Сессии IPC: `sessions:list`, `sessions:busy`, `sessions:branch-state` (локальный разбор plan/todo/swarm-mode из JSONL активной сессии), `sessions:delete`, `sessions:changed`, `sessions:busy-changed`.
- Swarm IPC: `swarm:list`, `swarm:cancel` (`{groupId?, agentId?}`), `swarm:steer` (`{agentId, message}`), события `swarm:state` и `swarm:record`. Loopback-мост runtime (`127.0.0.1:0` + bearer token) передаётся RPC-сессиям через env `PI_NOOK_SWARM_URL` / `PI_NOOK_SWARM_TOKEN`; в preload — `window.piDesktop.swarm.*`.
- Git IPC (только чтение, `electron/git.ts`): `git:info` (ветка/HEAD/upstream/ahead/behind, staged/unstaged/untracked/conflicted файлы с +/- numstat, коммиты, remotes, branches, tags, stashes), `git:diff` (unified diff файла: staged/worktree/untracked + rename origPath), `git:commit` (patch коммита). Аргументы валидируются (путь не выходит за repo root, hash — hex), `GIT_TERMINAL_PROMPT=0`, timeout 10s; в preload — `window.piDesktop.git.*`.
- Terminal IPC: `terminal:create` (`{cwd, cols, rows}` → `TerminalSessionInfo`), `terminal:write` (`{id, data}`), `terminal:resize` (`{id, cols, rows}`), `terminal:kill` (`id`), события `terminal:data` (`{id, data}`) и `terminal:exit` (`{id, exitCode, signal?}`); в preload — `window.piDesktop.terminal.*` (onData/onExit возвращают отписку). `electron/terminal.ts` динамически грузит `@lydell/node-pty` через `createRequire` (dev — корень проекта, packaged — `resources/terminal/index.cjs`); shell `/bin/bash -l` fallback `$SHELL`/`/bin/sh`, `TERM=xterm-256color`, `COLORTERM=truecolor`, удаляются internal env (`ELECTRON_RUN_AS_NODE`, `PI_NOOK_SWARM_*`, `PI_NOOK_EMBEDDED`), лимит 8 PTY, при закрытии окна/before-quit — `killAll()`. Native-пакет копируется в `resources/terminal/node_modules/@lydell` через `extraResources` в `electron-builder.yml`.
- Files IPC (`electron/files.ts`): `files:list` (`{cwd}` → `{files, truncated}`; ignore `node_modules/.git/dist/dist-electron/vendor/release/.next/coverage/.venv/target/...`, ≤5000 файлов, глубина 8, кэш 2.5с), `files:read` (`{cwd, path}` → `WorkspaceFileReadResult`: relative path-only, realpath-guard внутри cwd, kind image/text/binary, текст ≤200k chars/512KB с truncated, image ≤12MB cdata+preview), `files:stage` (`{name, mimeType, dataBase64}` → `StagedAttachment` в `<agentDir>/attachments/`, имя санитизируется, ≤25MB, старые >7 дней чистятся); в preload — `window.piDesktop.files.*`.
- Compaction IPC (`electron/compaction.ts`): `settings:compaction:get` (`{provider, modelId, contextWindow}` → `CompactionSettingsResult`: modelKey, enabled, effective reserveTokens/keepRecentTokens/limit, override, globals, defaults), `settings:compaction:set` (те же поля + `limit`/`keepRecentTokens` или `reset:true`; валидация `limit > 1024 && limit <= window-1024`, `0 <= keepRecent < limit-1024`, `reserveTokens = window - limit`); в preload — `window.piDesktop.settings.compaction.*`.

### Пути и конфиг

- Agent dir: `PI_NOOK_AGENT_DIR` → `prefs.agentDir` → `$XDG_CONFIG_HOME/pi-nook/agent` (~/.config/pi-nook/agent). `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR` из окружения старого Pi не используются.
- Session root: `PI_NOOK_SESSION_DIR` → `settings.sessionDir` → `<agentDir>/sessions`.
- Legacy Pi dir: `PI_NOOK_LEGACY_AGENT_DIR` или `~/.pi/agent` — только источник bootstrap/миграции сессий.
- Prefs приложения: `$XDG_CONFIG_HOME/pi-nook/prefs.json` (`windowBounds`, `lastSessionPath`, `lastWorkspace`, `recentWorkspaces`, `piBinary`, `agentDir`).
- UI-настройки (notifications, reducedMotion, fontScale) — в `localStorage` под ключом `pi-nook-settings-v1`, применяются через `html[data-*]`.
- Вложения: бинарники/PDF/архивы и т.п. stage-ятся в `<agentDir>/attachments/` (0600, автоочистка >7 дней), временные вложения НЕ попадают в git; в `settings.json` Pi Nook хранит compaction override в `compaction.modelOverrides["provider/modelId"]` (глобальные `compaction.enabled/reserveTokens/keepRecentTokens` сохраняются; запись только атомарная temp+rename, BOM-safe, mode сохраняется).

### Состояние

- Plan/todo состояние живёт в tool-result `details`; при открытии сессии оно восстанавливается локально в main из JSONL (`getSessionBranchState`, IPC `sessions:branch-state`) и уточняется по `get_messages` (`extractToolResultState`), без тяжёлого `get_entries`; `refreshBranchState` использует тот же IPC. Список сессий `listSessions` парсит файлы инкрементально (append читает только новые байты), чтобы watcher-обновления во время стриминга не перечитывали десятки мегабайт.
- Контекстное окно: `stats.contextUsage` обновляется после `message_end` (assistant/user/toolResult), `tool_execution_end`, смены модели и компактификации (epoch/seq guard). `attachContextFallback` в сторе подменяет Pi-шные `tokens: null` (сразу после компактификации/до первого ответа) на явно помеченную оценку `≈` из `estimateMessageTokens`; `ContextRing` показывает токены/лимит/остаток/источник, `effectiveContextBudget` считает % от эффективного лимита компактификации, amber при ≥85%, tooltip содержит и бюджет, и окно модели; `ContextPanel` — note с источником.
- Compaction control: `store` держит `autoCompactionEnabled`, `compactionSettings`, `compactionLoading/Saving`; `loadCompactionSettings()` через IPC, `setAutoCompaction()` через RPC `set_auto_compaction` + перечитывание, `updateCompactionSettings({limit, keepRecentTokens}|{reset})` через IPC + live-reload `flushContextReload()` (RPC prompt `/nook-context-reload`; при busy/compacting — pending до `agent_settled`/`compaction_end`). В `ContextPanel` секция Compaction: toggle Auto-compaction (warning при off), бар 0..window с fill usage, заштрихованной зоной после лимита и range-маркером (step 1), поля Context limit/Keep recent, inline-валидация, Apply/Reset, статус `Saved for this model` / `Uses global defaults`. Модель `contextWindow` в `models.json` не менять — только нативные `compaction.*` настройки Pi.
- Nook companion: `NookCompanion.tsx` живёт в `.composer-wrap` (рядом с composer, в левом зазоре между сайдбаром и composer), позиция absolute (`top: calc(50% - 14px)`, `left: calc((100% - var(--content-max))/4)`, width `clamp(80px, gap-8px, 180px)`), `pointer-events:none`, скрывается `@container (max-width: 951px)` (учитывать content-box padding composer-wrap). 6 прозрачных SVG-слоёв (без tile-bg) с crossfade opacity 460ms/transform 560ms/blur + float; `prefers-reduced-motion`/`data-reduced-motion` отключают анимации. Состояние только из реальных данных: `nookStateFromSession` → swarm (running swarm/group) / think (compacting/busy без тулзы) / work-plan (plan/todo/memory) / work-type (edit/write/bash) / work-study (read/grep/find/ls/web) / rest (idle); никаких таймеров и фейкового busy.
- Вложения и @-меншны: Composer принимает любые файлы (paperclip, drag&drop, paste; `accept` не ограничен; ≤8 вложений); изображения → нативные `images` (≤12MB), текст/код → inline в `message` блоком `<pi_nook_attachments><attachment ...>text</attachment></pi_nook_attachments>` (≤200k chars/512KB на файл, ≤400k суммарно, truncated), бинарники → `files:stage` + путь в блоке (≤25MB); `formatPromptWithAttachments`/`parsePromptAttachments` прячут маркеры из user bubble (`.user-files` чипы), `QueuedPrompt` хранит `files`. `@` в textarea открывает `.mention-popover` (workspace files через `files:list`, fuzzy `filterWorkspaceFiles`, ↑/↓/Enter/Tab/Esc/клик; вставка `@path` или `@"path with spaces"`; при открытом popover Enter не отправляет); при отправке `extractMentionTokens` резолвит `@` через `files:read` без дублей, ошибки — toast, отправка не прерывается. Path-guard только внутри cwd, symlink-escape блокируется.
- Фоновые запуски: `rpcPool` в main хранит `busy`/`compacting` по каждой сессии и через IPC `sessions:busy` + событие `sessions:busy-changed` передаёт пути работающих сессий; store держит `workingSessions`, Sidebar показывает для работающей сессии (в т.ч. фоновой после ухода из чата) класс `.is-working`, бейдж `Working`, анимированные кубики `LogoMark active` и cobalt-подсветку; после `agent_settled`/`compaction_end` подсветка снимается.
- Загрузочный splash: inline `#boot-splash` в `index.html` (аврора, звёздная пыль, орбиты, 6 кубиков змейкой, shimmer, `prefers-reduced-motion`), виден до полной загрузки и плавно скрывается в `App.tsx` после `appReady` (store выставляет в `boot` finally; минимум 720 мс).
- Composer содержит встроенный control bar (`.composer-chips`) из 4 смысловых групп: контекст (Workspace, Git, Context, Todo, Memory), режим (Plan mode, View plan), модель (Model, Reasoning), сессия (Compact context, More). Метаданные/селекторы — ghost-чипы без коробок, действия — кнопки; primary `Send/Steer/Queue` — залитая градиентом кнопка с лейблом. Общие `ContextRing.tsx` и `MoreMenu.tsx` используются и в `TopBar`; меню More из композера открывается вверх (`.more-menu-wrap.is-up`). Пока идёт компактификация (`compacting` из `compaction_start`/`compaction_end`), Compact context статично ярко подсвечен (без пульсаций), а отправленные сообщения не блокируются: они копятся в `queuedPrompts` (Queued в queue-bar) и уходят в `flushQueuedPrompts()` по `compaction_end`; тосты компактификации идут только из RPC-событий.
- Git-состояние в сторе: `gitInfo` / `gitLoading` / `gitError`, `refreshGit(silent?)` с epoch/cwd-guard; обновляется при открытии сессии, `agent_settled`, debounce 700ms после edit/write/bash tool и раз в 5s при открытой модалке Git. `GitPanel.tsx` — вкладки Changes (группы Conflicts/Staged/Changes/Untracked, diff с переключателем Staged/Working tree), Commits (последние 20 + patch) и Repository (root/HEAD/upstream/remotes/branches/tags/stashes); пустое состояние для не-git workspace. Модалка `xlarge` (`.modal-xlarge`), открывается из Git-чипов TopBar/Composer, More-меню, Command Palette и `Ctrl/Cmd+5`.
- Plan mode и View plan — две независимые кнопки в Composer (разные иконки/лейблы: `Plan mode` с `IconMap` и `View plan` с `IconEye`); в разгруженном TopBar остаётся только тихий статус `Plan mode`, когда режим активен. `togglePlanMode()` только переключает режим и не открывает модалку плана, просмотр — отдельный `setModal({kind:"plan"})`; View plan виден и в активном plan mode.
- Swarm Mission Control: `SwarmPanel.tsx` (модалка `swarm` из TopBar-чипа при активных группах, More-меню, Command Palette и `F6`) показывает live-группы, DAG-агентов, роли, isolation-чипы, activity, длительность, токены/стоимость, changed files, разворачиваемый вывод, Steer/Stop/Open session и переключатель Swarm mode; tool-card `subagent`/`swarm` рендерит агентов с превью и кнопкой Open Mission Control. `swarmModeActive` восстанавливается из `sessions:branch-state` (`swarmActive`) и обновляется по `entry_appended` (`swarm-mode`). Дочерние сессии лежат в `<sessionRoot>/swarm`, скрыты из `listSessions`/watcher и не записываются в `prefs.lastSessionPath`; `/swarm on|off|status|roles|stop` — команда расширения.
- Swarm runtime: `SwarmRuntime` (`electron/swarm.ts`) запускает дочерние Pi RPC-процессы с `--session-dir <agentDir>/sessions/swarm`, ролями researcher/reviewer (readonly: read/grep/find/ls), tester (read+bash, worktree), coder (read/bash/edit/write, worktree); изоляция `readonly`/`worktree`/`shared` (git worktree `--detach`, автоочистка), DAG `dependsOn`, concurrency ≤8, depth limit, timeout, token/cost бюджеты, каскадная отмена; nested spawn отключён. Вне Pi Nook (TUI без env моста) расширение не регистрирует `subagent`/`swarm`.
- Скорость UI (Part A): `LogoMark` — HTML/CSS-кубики с общим 25fps JS-тикером, `Spinner.tsx` CSS-border, без SVG/filter-анимаций; `store.ts` коалесцит стриминговые дельты (`STREAM_FLUSH_MS = 50`), `React.memo` + `same*Props` в Markdown/ThinkingBlock/ToolCard/MessageItem, LRU highlight.js и без `highlightAuto` на streaming; `.message-row` с `content-visibility:auto` + `contain-intrinsic-size`, `ResizeObserver` на `.thread` и `scrollTo({behavior:"instant"})` держат follow-mode; `sessions:changed` троттлится 600мс и дедуплицируется в `refreshSessions`; фоновый Git обновляется через лёгкий `getGitQuick`/IPC `git:quick` (`refreshGitQuick` мержит поля, ранний return при отсутствии изменений; debounce 1500мс); `scripts/perf-smoke.mjs` + `npm run perf:smoke` — изолированный perf-харнесс (idle CPU, streaming frames, long tasks, autoscroll, typing, scroll, console).
- Fork возвращает `{text}` и создаёт ленивую сессию без файла (файл появляется после первого сообщения); clone создаёт файл сразу.
- Встроенный терминал Bash: нижний док `.terminal-panel` — прямой child `.main-pane` после `<Composer />`, `width: 100%`, без `max-width`/боковых отступов (от края сайдбара до края окна, без сайдбара — от левого края); высота `clamp(160px, terminalHeight, 70vh)`, drag за `.terminal-resize-handle`, double-click = 280px, высота в localStorage `pi-nook-terminal-height-v1`. `TerminalPanel.tsx` держит вкладки (`Terminal N`, `+`, close, максимум 8) и активную вкладку; `TerminalSession.tsx` — отдельный xterm.js+FitAddon+WebLinksAddon и собственный PTY на вкладку, буферизация ранних onData/onExit по id, fit только когда вкладка активна и док видим, Clear/Restart/focus через ref. Закрытие вкладки убивает только её PTY; закрытие последней скрывает док; скрытие дока (`Ctrl/Cmd+\``/toggle/X) сохраняет все процессы и буферы; новая вкладка открывается в текущем workspace, существующие при смене workspace не перезапускаются. Открытие: quiet-кнопка `Terminal` в TopBar, `Ctrl/Cmd+\``, Command Palette, Keyboard shortcuts. Тема xterm из CSS-токенов Nocturne; ссылки — только http/https/mailto через `openExternal`. Тест: `scripts/terminal-smoke.mjs` (`npm run smoke:terminal`).

## Встроенные расширения (`agent/extensions/`)

- Работают одновременно в Pi TUI и в Pi Nook (RPC). TUI-виджеты в RPC игнорируются, диалоги идут через extension UI sub-protocol.
- `ui/bridge.ts` — общий мост через `globalThis[Symbol.for("pi.cockpit.bridge")]`, ленивые геттеры; `ui/kit.ts` — примитивы фиксированной раскладки (`modalMetrics`, `fitField`, `fitBoth`, `HitMap`, рамки).
- Fullscreen-инвариант: число строк и слоты зависят только от `(cols, rows)`, не от данных. Activity и Todo — по 1 строке, Dock — 2 ряда (1 при rows<18); модалки ровно `6 + bodyRows` строк, контент скроллится/паддится внутри.
- Не инвалидировать `HitMap` на press/release — клики придут с пустой картой.
- Изменение расширения влияет и на TUI-агента пользователя: проверять, что не ломаются RPC-режим и компактные геометрии.
- Форматирование расширений: табы, двойные кавычки; импорты `./ui/*.ts` с расширением.

## Соглашения кода

- `electron/`, `src/`, `scripts/`: 2 пробела, двойные кавычки, точки с запятой; импорты в `electron/` — с `.ts`-расширением (`allowImportingTsExtensions`, бандлит esbuild).
- Nook: только прозрачные SVG из `src/assets/nook/` (tile-bg удалён; источник — `nook-states-src`), без фона/плитки, не перекрывает чат и не крадёт фокус; состояние и переходы только по реальным событиям и CSS crossfade; `prefers-reduced-motion` обязателен.
- Вложения/@: не показывать `<pi_nook_attachments>` в UI; изображения отправлять только нативно (`images`), не как текст; текст вкладывать в message; бинарники — только staged path; при ошибке резолва @ — toast и продолжить отправку; @-поповер только по workspace-файлам (ignore node_modules/.git/dist/vendor/release и т.п.).
- Compaction: не трогать `models.json`/`contextWindow`; резолв per-field override → global → default; live-apply только через `/nook-context-reload` (`ctx.reload()`), при busy — отложить до `agent_settled`/`compaction_end`; при отсутствии команды — сообщить о рестарте, не слать как обычный prompt. `formatNumber` компактный (1.0M) — в тестах учитывать.
- TypeScript `strict: false`, `noImplicitAny: false`; `typecheck` всё равно обязателен после правок.
- UI: только английский текст; иконки Tabler; цвета из `tokens.css`, не хардкодить палитру; `rose` — только ошибки; контраст text/muted/accent/success/error/warning на panel/selected ≥ 7:1.
- Правая панель убрана в пользу модалок: Plan/Todo/Memory/Context открываются через `ModalHost` (`PanelModal` + `Panels.tsx`), Git — через `GitModal` + `GitPanel.tsx`, Swarm — через `SwarmModal` + `SwarmPanel.tsx`; хоткеи `F1`–`F4`, `F6` (Swarm Mission Control) и `Ctrl/Cmd+1…5`; `ModalShell` закрывает по Esc.
- Signature Nocturne (`src/styles/signature.css`): звёздная пыль/аврора на сцене, glass+градиентные hairline, анимированные 6 кубиков `LogoMark active` (тайтлбар/статус/стриминг/активная сессия), timeline-тулзы, ghost-чипы композера, empty state с орбитой, pin-чаты в сайдбаре (localStorage `pi-nook-pinned-sessions-v1`), подсветка работающей сессии (`Working` + кубики) и `Working` с таймером; compaction остаётся статичным без пульсаций.
- Перезагрузка приложения: кнопка в TitleBar, пункт More-меню/Command Palette, хоткеи F5 и `Ctrl/Cmd+Shift+R` → `reloadApp()` → IPC `app:relaunch` (`app.relaunch(); app.quit()`); при busy спрашивает подтверждение.
- Markdown/GFM + highlight.js для сообщений; ThinkingBlock раскрыт во время стриминга и сам сворачивается в тонкую строку после; ToolCard рендерит bash/edit/write/read/grep/find/ls, todo/plan/memory, subagent/swarm, web-инструменты, ask_user_question и изображения в timeline-стиле; Todo показывает прогресс и отчёт без вложенных коробок, swarm-card — агентов и Open Mission Control.
- Plan mode — planning-first, но `edit`/`write` выключены: `PLAN_BLOCKED_TOOLS = {edit, write}` удаляются из активных инструментов в plan mode (возвращаются при выходе) и дополнительно блокируются в `tool_call`; чтение, поиск, обычный bash (цепочки, тесты, сборки, git), memory/todo/plan доступны. `agent/extensions/plan.ts` держит лёгкий DESTRUCTIVE_RULES guard (sudo, rm -rf //~, force push, hard reset, npm publish, pipe в shell) и на каждом `before_agent_start` инжектит жирный блок `agent_mode` (**CURRENT MODE: NORMAL MODE — full access** / **PLAN MODE — plan first, edit/write are off the table**) с You can / You can't; legacy `plan_mode` удаляется. Копия синхронизируется в `~/.pi/agent/extensions/plan.ts`.
- Не патчить `node_modules` и `vendor/pi`; общие изменения Pi-харнесса — в `agent/extensions/` и `electron/`.
- Секреты/ключи не коммитить: `auth.json` живёт в agent dir, `release/`, `dist/`, `dist-electron/`, `vendor/` — в `.gitignore`.

## Проверка изменений

1. `npm run typecheck`.
2. `npm run build` (отдельным шагом) и `npm run smoke:rpc` (+ `PI_NOOK_SMOKE_CLEAN=1` при изменении бандл-расширений/провайдера).
3. `npm run perf:smoke` (после build) — регрессия idle CPU/стрима/typing/scroll/autoscroll/console на изолированном mock-провайдере.
4. Ручной/автоматический прогон UI: запуск `npm start` (или CDP-харнесс на `--remote-debugging-port=9222`), проверка streaming, tool cards, todo/plan live, memory editor, fork/clone/delete, stop/queue, extension dialogs, swarm Mission Control (F6, live-прогресс, steer/cancel, tool-card), восстановление сессии после рестарта.
5. Для расширений TUI — jiti + PTY-эмулятор с SGR-кликами и набором геометрий (`80×24`…`184×30`), мутации данных для проверки инвариантов и контраст WCAG-скриптом.
6. Для терминала: `npm run smoke:terminal` (после build; full-width геометрия, ввод/вывод, resize, мультивкладки с параллельными PTY, workspace, cleanup процессов, console errors); при изменении native-упаковки дополнительно `npm run dist` и запуск `release/linux-unpacked/pi-nook` с проверкой загрузки `@lydell/node-pty` из `resources/terminal`.
7. Для Nook/вложений/compaction: CDP-прогон на изолированном mock-провайдере — Nook прозрачный, в зазоре у composer, 6 слоёв crossfade, состояния из store; @-поповер и резолв на отправке, любые файлы (text/image/binary) с маркерами и staging; Context modal compaction bar/validation/Apply/Reset, settings.json override + live-reload, ring amber ≥85% и tooltip с лимитом и окном. Unit-тесты: `nookStateFromSession`, `electron/files.ts`, `src/lib/attachments.ts`, `electron/compaction.ts`, `/nook-context-reload` (jiti).

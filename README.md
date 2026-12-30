<p align="center">
  <img src="docs/logo.svg" width="116" alt="Pi Nook logo" />
</p>

<h1 align="center">Pi Nook</h1>

<p align="center">
  <strong>A quiet, Nocturne-themed standalone desktop harness built on Pi.</strong><br />
  Plan, code, and verify with an embedded coding agent in one calm instrument — no external <code>pi</code> binary required.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-8FB4FF?style=flat-square" alt="MIT License" /></a>
  <a href="https://pi.dev"><img src="https://img.shields.io/badge/built%20on-Pi-C4A7FF?style=flat-square" alt="Built on Pi" /></a>
  <img src="https://img.shields.io/badge/version-0.3.1-6FD3D0?style=flat-square" alt="Version 0.3.1" />
  <img src="https://img.shields.io/badge/Electron-45-8FB4FF?style=flat-square" alt="Electron 45" />
  <img src="https://img.shields.io/badge/React-19-C4A7FF?style=flat-square" alt="React 19" />
  <img src="https://img.shields.io/badge/platform-Linux-FF96A9?style=flat-square" alt="Linux" />
</p>

<p align="center">
  <a href="#highlights">Highlights</a> ·
  <a href="ROADMAP.md">Roadmap</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#built-on-pi">Built on Pi</a> ·
  <a href="#install">Install</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a>
</p>

---

## Highlights

- **Standalone harness** — Pi Agent (`@earendil-works/pi-coding-agent` 1.12.0) is embedded inside the app. Pi Nook starts the official RPC entry through Electron's Node runtime; no `pi` CLI or global Node installation is needed at runtime.
- **Native desktop shell** — frameless Wayland-friendly window with a custom titlebar, soft glass surfaces, subtle aurora/star dust and the Nocturne palette: deep stage `#08152E`, cobalt `#8FB4FF`, lavender `#C4A7FF`, teal `#6FD3D0`, rose only for errors. A calm Nocturne splash (drifting aurora, orbital rings, six chasing logo cubes, `Waking the stage…`) covers startup until the session is ready; six logo cubes animate in a snake wave while the agent works, alongside a live `Working 0:00` timer.
- **Separate storage** — Pi Nook keeps its own agent directory (`$XDG_CONFIG_HOME/pi-nook/agent`, `PI_NOOK_AGENT_DIR` override) with its own sessions, memory, settings and credentials, independent from the Pi CLI (`~/.pi/agent`). On first launch the runtime config is seeded from Pi if present; old Pi sessions are never shared and can be copied with **Settings → Migration from Pi → Import sessions** (or the “Import sessions from Pi” button in an empty sidebar).
- **Bundled harness features** — `plan`, `todo`, `memory` (indexed SQLite/FTS5 facts), `init`, `project-context` and `rich-media` extensions plus the `pi-ollama-cloud` provider ship with the app and are enabled automatically when your agent directory doesn't already provide them.
- **Project context on autopilot** — `/init` deterministically scans the repository and writes a detailed adaptive `PROJECT-MAP.md` (dependencies, modules, elements, cross-links, IPC, routes); the agent itself then writes `AGENTS.md` from the map and real sources when the file is missing (or on `/init force`). Local `AGENTS.md` and `PROJECT-MAP.md` are injected into the system prompt on every run with clear labels; no extra tool call needed.
- **Conversation-first** — markdown/GFM, syntax highlighting, quiet inline thinking lines that expand on click, compact timeline tool rows with details on click, todo progress bars, streaming responses, queued steering/follow-ups and a calm observatory-style empty state. The transcript is a dense, quiet Claude Code–style flow: no repeated assistant header/avatar/model line, messages and thinking/tool rows are flat lines without heavy cards, hover actions (Edit/Rollback/Copy, Retry/Rollback/Copy, Restore files) appear as an overlay and never reserve vertical space, and the reading column (`--thread-max: 780px`) aligns with the composer and Session Strip. The composer is one compact card in the spirit of Claude Desktop / Codex: attachment tray on top, a clean input, and a single action row (attach, Session menu, Mode, Agent, View plan · context ring, Model, Reasoning, Compact, More, Send). Ghost controls stay quiet until hovered; send is a compact gradient icon button. Metadata lives in the Session menu and the quiet top bar instead of a wall of chips.
- **Cohesion & calm UI (v0.3.0)** — a focused visual overhaul on the Nocturne stage: workspace-first **Sidebar** with collapsible workspace groups and an **All chats** workspace filter; **TitleBar** owns the session title while **TopBar** shows only workspace/mode plus quiet Git/Browser/Recall/Terminal/Context actions; **More** is grouped into Session / Inspect / Tools / Swarm / App and trimmed to 11 items; **Session Strip** is a compact aligned rail; **Swarm Mission Control** uses a one-line hero, compact stats, single-row filters/views and flat agent/group rows (tasks, briefs, reports and output stay in expansion or the Office drawer); **Nook Office** keeps its cozy scene with a quieter drawer; modals share one compact shell. Decorative gradients/glows/backdrop blur are removed from hot surfaces while Nocturne's palette and stage remain. Contrast ≥7:1 for primary/secondary text and semantic accents, 1024×600 without overflow, zero idle animations.
- **Command Deck & Workbench** — one command entry (`Ctrl/Cmd+K` or `F1`) and one context inspector. The **Command Deck** is built from a single command registry with sectioned Recents / Actions / Chats / Files / Facts, scope prefixes (`>` actions, `@` workspace files, `#` memory facts), live dynamic labels, ranked fuzzy matching, debounced lookups and persisted recents in localStorage. The **Workbench** opens with six lazy tabs — Overview, Files, Changes, Diagnostics, Memory, History — and deep-links from chat tool cards (`read`/`write`/`edit` → Files), Recall facts (→ Memory) and Flight Recorder history (→ Rewind); it embeds the existing Git, Diagnostics, Memory and Flight panels instead of duplicating them. Recall persists query, filters and workspace scope, and sidebar search Enter opens Recall scoped to the current workspace.
- **Graceful block streaming** — assistant answers and reasoning appear in calm, accumulated blocks roughly every 0.1s, each whole block fading slowly (500ms) from transparent to the text colour with no per-word typing effect. New blocks join still-fading ones without restarting them, older blocks settle once their fade finishes, code blocks stay stable, the final buffered remainder flushes at stream end and keeps its fade before the DOM settles to plain Markdown/text with zero animation wrappers. A subtle breathing caret marks the active stream, follow-mode scroll stays pinned each block, and reduced-motion skips the fade.
- **Ask / Plan / Build and Sole Agent / Swarm** — two dropdown chips in the composer control bar make the agent's operating mode explicit. **Ask** answers questions and inspects files while `edit`, `write` and the `plan` tool stay off the table; **Plan** is planning-first and can publish a plan with the `plan` tool while edits stay disabled; **Build** has full access. The system prompt always opens with one short pseudo-XML `runtime_state` block right after docs (inside `<addendum>`): `<runtime_state mode="..." edits="..." plan_tool="..." delegation="..."/>` plus an authoritative `runtime_note` that overrides stale mode/delegation mentions in memory, docs, compaction summaries and old messages — followed by a compact `CURRENT MODE` block (ASK / PLAN / BUILD). The note carries explicit `CURRENT MODE: BUILD/ASK/PLAN ...` and `CURRENT DELEGATION: SWARM MODE ... / SOLE AGENT — no delegation` lines, matching the `CURRENT MODE` style of the compact sections. `plan.ts` and `swarm.ts` share `agent/extensions/ui/runtime-state.ts`, so the block is emitted once and user `appendSystemPrompt` is preserved; every change updates active tools live. The agent dropdown switches between **Sole Agent** — one agent handles everything, and `subagent`/`swarm` calls are blocked with a clear reason — and **Swarm**, where delegation is **recommended, not forced**: the prompt explains when to delegate (2+ independent parallelizable workstreams, context-heavy side investigations, fresh-context review) and when not to, with orchestrator-worker conventions for self-contained briefs, roles/isolation, small DAGs, evidence and verification — solo work remains a valid choice. Both dropdowns support mouse and keyboard (↑/↓/Home/End/Enter/Esc), descriptions and checked state; `F3` still toggles Plan / Build and `/mode ask|plan|build` works from slash commands or TUI.
- **Edit, rollback and retry messages** — hover any message for actions: user messages get `Edit`, `Rollback` and `Copy`; assistant messages get `Retry`, `Rollback` and `Copy`. Editing restores the prompt into the composer with an `Editing message` banner (and keeps image attachments as chips); `Esc` or `Cancel` clears it. Rollback uses Pi's native session tree (`navigateTree` + a persisted `nook-branch-point` entry), so old branches stay append-only in the session JSONL while the active leaf is saved immediately; `Retry` rolls back the preceding turn and resends the prompt (with attachments). Actions are disabled with a tooltip while a run is streaming or context is compacting. Bundled extension: `agent/extensions/chat-control.ts`.
- **Total Recall** — search every chat you have ever had, across every branch (including rolled-back turns), tool outputs, compaction summaries and long-term memory facts. The local SQLite/FTS5 index lives in `<agentDir>/recall.db`, is built and updated in a background worker thread (incremental byte-offset reads, no session payloads over RPC) and watches the session folder for new or changed JSONL files. Open **Recall** from the quiet history icon in the top bar, More menu, Command Palette, by pressing `Enter` in the sidebar chat filter, or with `Ctrl/Cmd + Shift + F`; type a query (150 ms debounce) and browse results grouped by chat with highlighted snippets, role/tool badges, workspace and time. `All / Chats / Facts` tabs switch between chat history, chat-only results and memory facts. `↑/↓/Enter/Esc` navigate; opening a result switches to that session, scrolls the message into view and flashes a quiet highlight, with a timestamp/position fallback when compaction changed the branch. Rebuild the index manually from the modal if needed; the status line stays quiet while indexing. **Recall 2** adds structured filters (role, kind, tool, date range, this chat, this workspace), cursor pagination with **Load more**, checkpoint/custom-entry badges, tool-argument previews and **Export trail** as redacted Markdown or JSON.
- **Embedded browser + Nocturne Search** — a real Chromium workspace panel (`WebContentsView`, lazy-loaded, resizable `sidebar | chat | browser`, up to 8 tabs, omnibox, find-in-page, zoom, history/bookmarks-style suggestions in SQLite/FTS5) with profiles, proxy/locale/timezone and a privacy/stealth layer (realistic Chrome UA, minimal automation-signal patches, WebRTC non-proxied UDP disabled, downloads off by default). Nocturne Search keeps results inside the app: a provider chain (SearXNG, Exa, Brave, Tavily, Ollama, Firecrawl, Jina, DuckDuckGo keyless fallback) with TTL/LRU cache, masked keys in Settings and `0600` config in the main process; Open / Open in tab / Ask agent. The agent gets high-level browser tools over an authenticated loopback bridge (`browser_open/search/snapshot/click/type/press/scroll/wait/screenshot/extract/console/network/tabs/back/forward/reload`) with no arbitrary `evaluate`, real CDP input events, console/network ring buffers and PNG screenshots for Vision QA. Scraping uses DNS-resolved SSRF protection with pinned lookups and redirect revalidation; hosted extraction is explicit opt-in. This is privacy hygiene, not a promise to bypass anti-bot systems or CAPTCHAs. Toggle with `Ctrl/Cmd + Shift + B`.
- **Complete tool catalog in every prompt** — before each run, the agent receives an authoritative `<tools_catalog>` section rebuilt from the real active toolset: every active tool's name, full description and complete parameter JSON Schema (browser tools, plan/todo/memory, Swarm/Sole, MCP/LSP/Skills — everything currently enabled). Inactive or hidden tools are excluded, and the catalog updates automatically when Ask/Plan/Build, bridge availability or delegation settings change.
- **Tools that read well** — streaming bash terminals, edit diffs, write previews, read/grep/find/ls output, image attachments and lightboxes, compact todo rows and plan cards. Todo tool cards and grouped todo cards show only the task number, title and status (Done / In progress / Blocked / Pending) in one line — descriptions and completion reports stay in the Todo modal.
- **Nook companion v2** — a quiet, mute companion living in the open gutter between the sidebar and the composer (centered on the control panel, `pointer-events: none`). One layered translucent CSS/DOM character with 13 poses — Rest, Sleep, Think, Work · Type, Work · Study, Work · Plan, Terminal, Browser, Swarm, Compact, Wait, Error, Done — redrawn from scratch with crisp eyes, floating hands and geometric props in the Nocturne palette. Poses crossfade and animate part-by-part (thought cells, typing hands, page turn, pencil, terminal cursor, swarm cells, nod, crack, breathing) from real session activity; rest is still with a slow JS-timed blink and zero idle CSS animations, reduced-motion disables everything, and the companion hides when the gutter is too narrow.
- **Rich media: images & Mermaid** — assistant replies can show images and diagrams inline. Standard Markdown `![alt](src)` supports workspace-relative files (resolved through the `files:read` path guard), remote raster images (PNG / JPEG / GIF / WebP / AVIF / BMP, up to 10 MB, fetched in the main process with DNS-resolved SSRF protection, redirect revalidation, pinned lookups, magic-byte checks and an LRU cache — SVG, private hosts, credentials and `file://` are rejected), and raster `data:image/...;base64` URLs. Native assistant `image` content blocks render the same way. Images show loading/error/Retry states, a caption, click-to-expand lightbox (Esc/backdrop closes) and are deduplicated; unsafe sources report why they were blocked. Fenced ```` ```mermaid ```` blocks render with a lazily loaded Mermaid 13 (strict security level, Nocturne theme built from CSS tokens) only after the response finishes streaming, through a serialized render queue and LRU cache, with Copy source, Expand lightbox, and a clear error + code fallback + Retry for invalid syntax. The bundled `agent/extensions/rich-media.ts` adds a concise authoring guide to the system prompt only inside Pi Nook. Mermaid is MIT-licensed and listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Attachments & @-mentions** — attach any file with the paperclip, drag & drop, or paste (up to 8). Images go to the model natively (≤12 MB); text and code are inlined into a hidden `<pi_nook_attachments>` block (≤200k chars / 512 KB per file, 400k total, marked `truncated`); binary files are staged under `<agentDir>/attachments/` (≤25 MB) with their path passed to the model. User bubbles show prompt text with inline `@mention` links (styled as link chips) plus file chips. Type `@` in the composer to open the picker: workspace images come first with a photo icon and `image` tag, followed by other files (ignores `node_modules`, `.git`, build dirs), and a permanent **Choose image…** row lets you pick any image from your computer. Paths with spaces work (`@my shot.png` or `@"my shot.png"`). Picking an image or file inserts an `@path` link into the message text and immediately attaches it as a thumbnail/file pill (deduplicated, max 8) without sending; manually typed `@path` mentions resolve on send and stay in the text and bubble, with errors shown as a toast without blocking the prompt.
- **Context budget & compaction controls** — the Context modal has a Compaction section: auto-compaction toggle (native Pi `set_auto_compaction`), a 0…context-window bar with live usage fill, a hatched zone after the effective limit, a draggable limit marker, Context limit / Keep recent fields with inline validation, Apply / Reset, and `Saved for this model` / `Uses global defaults` status. Settings are written atomically to Pi Nook's own `settings.json` as per-model `compaction.modelOverrides` (the model catalog and window are untouched) and applied live through the bundled `/nook-context-reload` command; while a run is busy or a compaction is in flight the reload is deferred until it settles. **Agent settings stay editable during compaction without affecting it**: Mode, Agent, Model and Reasoning update in the UI immediately but are queued and applied only after `compaction_end`, before any queued messages are sent; compaction limits saved during compaction are written right away and reloaded afterwards, so the running compaction keeps its original snapshot. The context ring and panel compute percentages against the effective limit (limit = window − reserve), turn amber at ≥85%, and show both the budget and the model window in the tooltip.
- **Integrated Bash terminal** — a full-bleed bottom dock with real PTY shells (`xterm.js` + `@lydell/node-pty`) and multiple parallel tabs. Open it with the quiet `Terminal` top-bar button, `Ctrl/Cmd + \``, or Command Palette; `+` adds a tab, each tab owns its shell and scrollback and keeps running in the background, closing a tab stops only that shell. Drag the top edge to resize (double-click resets to 280px, height persists), use Clear / Restart / Hide, and switch tabs freely — existing tabs keep their own workspace and cwd while new tabs open in the current workspace. The dock spans 100% of the main pane from the sidebar edge to the right window edge. Links open only through the external-link allowlist; PTYs are killed when the app quits.
- **Session Strip above the chat** — a slim glass rail between the top bar and the conversation shows the live work of the session in one quiet line: the active plan chip (title + step count, opens Plan), task progress (`2/5`), the current in-progress step, and attention chips (`Needs decision` → Mission Control, `Blocked` → Todo), plus `Details`. Tasks keep their minimal language (status icon/label + title; Done / In progress / Pending / Blocked without error-red), while descriptions and completion reports stay in the Todo modal. Click any task, the plan chip, `Details`, or a chat todo card to inspect; the strip updates live as the agent works and appears whenever there is a plan or a todo list. It aligns with the composer column, fits five tasks in one row down to 1024×600, and never steals focus.
- **Plan · Todo · Memory · Context** — focused modals that follow the agent live: saved plans, task progress with completion reports, indexed memory (Facts tab: search/list/editor/new/delete over SQLite/FTS5 facts with `ID — Title` prompt index only; Docs tab: protected `soul.md`, `01-user.md`, `AGENTS.md` full documents), live context meter, compaction controls and changed files. The context ring updates after each assistant message and tool result with tokens used / effective limit / tokens left / estimated cost; after compaction (when provider usage is pending) it shows a clearly marked `≈` estimate instead of a dash. Plan mode is planning-first with edits off the table: `edit` and `write` are disabled, while reading, search, normal shell chains (tests, builds, git) and memory/todo stay available; a light guard blocks only destructive operations. The composer Mode dropdown replaces the old Plan mode toggle, while View plan stays a separate button with its own icon and shortcut; the top bar shows a quiet `Ask mode` / `Plan mode` status only when one is active.
- **Swarm Mission Control** — delegate work to isolated subagents with the bundled `subagent` and `swarm` tools. Roles keep policies honest: `researcher` / `reviewer` are read-only (`read`, `grep`, `find`, `ls`), `tester` runs `bash` in an isolated worktree without edit/write, `coder` edits in its own git worktree that is auto-cleaned when empty and retained for Review / Apply / Discard when it changed files. Swarms support `dependsOn` DAGs, bounded concurrency (default 4, max 8), token/cost budgets, cascading cancellation and shared/readonly/worktree isolation. Deadlines are **soft**: the default is 15 minutes (max 60), subagents write `Preliminary result:` updates after each milestone, and on expiry nothing is killed — the tool returns `awaiting_decision` with provisional results while agents keep running; use `swarm_control` (`status` / `extend` / `steer` / `recall` / `cancel`) to query partial results, grant more time, redirect, recall with the best partial output retained (not a failure) or cancel. Mission Control shows a **Needs decision** bar with Extend +5 min, Recall partial and Steer buttons plus the provisional output. Open Mission Control with `F6`, the quiet top-bar chip while a swarm runs, the Session Strip Office peek, More menu, or Command Palette to watch live agents in **List**, **Board** (layered DAG with dependency edges and awaiting-decision nodes) or **Office** view, steer or stop them, inspect changed files, review worktree diffs per file, compare two agents side by side, apply one agent or the whole group (conflict pre-check, mandatory safety checkpoint) or discard the worktree, and open child sessions; `subagent`/`swarm` tool cards stay live from `swarm:record`/`swarm:state` with `Needs decision`, Extend/Steer/Cancel/Recall and direct `Open Office` links. Pick **Swarm** in the composer agent dropdown (or `/swarm on`, or More → Swarm mode) and delegation is the **default** for most substantive work with a concrete **Delegation check**: the lead acts as an orchestrator instead of doing heavy lifting, and anything beyond a tiny single-step/single-file/direct task or one blocking context lookup starts with a `subagent`/`swarm` call before solo reading/editing. Every task must carry a detailed self-contained **brief** — Goal, Why / Context, Scope & exact paths, Constraints & non-goals, Deliverable & output format, Verification / definition of done, Evidence required, Risks / pitfalls (plus role-specific details); the runtime surfaces non-blocking `briefWarnings` when sections are missing. Subagents post `Preliminary result:` updates after milestones and finish with a structured **report** — Outcome, Changes, Verification, Evidence, Risks / blockers, Recommended next steps — which the runtime parses into `finalReport` with non-blocking `reportWarnings`; the first orchestrator pass inspects warnings and verifies evidence itself. Each subagent also gets a random fun display name (`Adjective Name`, 100 adjectives × 100 western names, e.g. `Zippy Archibald`) shown in tool results, Mission Control, tool cards and history; actions still address the stable `agentId`. **Sole Agent** removes `subagent`/`swarm`/`swarm_control` from the active tool list (and keeps the hook guard), and the active-tool baseline survives all Ask/Plan/Build × Sole/Swarm switches; `swarm` also accepts `tasks: string[]` as shorthand for `[{ task }]`. `/swarm status|roles|stop` inspects and controls runs. Child sessions stay out of the sidebar.
- **Nook Office & subagent transcript** — Mission Control’s **Office** view turns subagents into a cozy Nocturne studio: every running agent sits at a desk with a glowing monitor, an `awaiting_decision` agent stands on the decision-board rug in the ask pose, queued agents rest in the lounge, recalled/cancelled agents sit on the sofa, and completed/discarded agents sleep tucked under the bedroom blanket. The room is layered CSS/DOM (arched night window with moon and skyline, bookshelf, wall art, clock, decision board with sticky notes, six desks with lamps, coffee bar, sofa, bed, plant and floor lamp) reusing the same 13-pose `NookFigure`; completed Nooks keep sleeping until you open their details. Click any Nook to open a side drawer with **Brief · Chat · Report · Events** tabs: the full brief and warnings, the complete child JSONL transcript loaded incrementally from `<agentDir>/sessions/swarm` plus a live event tail, the structured final report with Load full output, and the group timeline — with Extend +5 min, Recall partial, Steer and Cancel actions right there. The Office is live only while agents are active (`is-live`); idle, paused (`visibilitychange`) and reduced-motion states run zero animations. The Session Strip shows a compact Office peek with status dots while agents are active, and `swarm:agent-transcript` / `swarm:events` / `swarm:get-group` back the view without touching RPC or `get_entries`.
- **File Rewind & safe Swarm promote** — every mutating file tool call (`edit`, `write`, and dangerous `bash` such as `rm`, `mv`, `git checkout/reset/restore`, in-place `sed`, installs or shell redirections) captures a shadow Git snapshot before execution through the bundled `agent/extensions/checkpoints.ts` and the authenticated loopback checkpoint bridge. Snapshots use an alternate `GIT_INDEX_FILE` + `git add -A` + `write-tree`/`commit-tree`, live under hidden `refs/pi-nook/checkpoints/<session>/<seq>` refs and never touch your index, branches or ignored files. Open **Rewind** (`Ctrl/Cmd + 6`, More menu, Command Palette, or the `Restore files` action on an assistant message with a mutating tool call) to browse the timeline, preview the diff between any checkpoint and the current workspace, and restore files. Restores always capture a mandatory safety snapshot first, remove files added after the point and leave ignored files untouched. **Rewind 2** adds Prev/Next step-through, **Compare A↔B** between any two checkpoints in the same repository, and **per-file restore** (pick files, restore only those, with the safety snapshot recording `restoredFromId` / `restoredFiles`). Swarm worktree agents keep their worktree when they changed files; Mission Control now offers **Review diff**, **Apply** (per-file selection, conflict detection, mandatory safety checkpoint, safety-first copy into the workspace) and **Discard** (remove the worktree), and completed group history survives restarts (`swarm-history.json`, last 30 groups).
- **Flight Recorder** — a read-only unified timeline of the active session branch in main (`electron/flight-recorder.ts`, incremental JSONL cache — never `get_entries`): messages, tool calls/results with joined checkpoints, plan/todo snapshots, mode/swarm custom entries, compaction summaries, model/thinking changes. Summaries are capped at 2 KB and details load lazily; open it with `Ctrl/Cmd + 7`, More → Flight Recorder, or the Command Palette. Filter by All / Messages / Tools / Files / State, step through with `↑/↓`, Jump to message, or open a linked checkpoint directly in Rewind.
- **MCP, LSP diagnostics and Skills** — first-class integrations with honest trust boundaries. **MCP**: the bundled MCP inspector shows servers from `<agentDir>/mcp.json` and the project `.pi/mcp.json` with transport, scope, connection status, discovered `mcp__<server>__<tool>` tools, enable/disable toggles, reload, config paths and a masked `mcp.log` tail — env values, headers, args and URL credentials never reach the renderer. Project MCP servers are gated behind explicit **project trust** stored separately from Pi (`<agentDir>/project-trust.json`) and are registered into the embedded Pi session by `mcp-control.ts` only after you trust the workspace. **LSP**: a read-only language-server layer with auto-detected TypeScript, Python, Go, Rust and C/C++ servers (or custom `<agentDir>/lsp.json` / `.pi/lsp.json` configs), a Diagnostics modal listing errors/warnings per file with server status and a quiet top-bar error counter, and an `lsp` agent tool plus post-edit diagnostics summaries. Only read-only methods are allowed (hover, definition, references, document/workspace symbols); rename, formatting, code actions and `workspace/applyEdit` are blocked, including server-to-client requests. **Skills**: a Skills modal listing user, project, package and `~/.agents/skills` skills with frontmatter metadata, validation diagnostics, `SKILL.md` preview and enable/disable persisted as patterns in `settings.json`; path-guarded reads, symlink-escape rejection, size/scan limits and read-only package skills. Open them from More, the Command Palette, Settings → Integrations or the quiet diagnostics chip in the top bar.
- **Fast UI** — lightweight HTML/CSS logo cubes and CSS spinners (compositor-only), coalesced streaming deltas, memoized message/tool rendering, `content-visibility` for offscreen transcript rows, lightweight background git refresh, throttled session indexing and a `npm run perf:smoke` regression harness. The Nocturne look stays the same.
- **Live chat activity in the sidebar** — runs keep going when you switch chats. The sidebar tracks background RPC processes and highlights any chat that is still working with a cobalt glow, a `Working` badge and the animated cube mark; the highlight clears when the run settles. New: context usage and splash screen included above.
- **Fast session loading** — the JSONL session index is parsed incrementally (append-only reads), and opening a chat hydrates from `get_messages` + local branch state (`sessions:branch-state`) instead of transferring multi-megabyte `get_entries` payloads over RPC.
- **Git repository inspector** — a full Git modal for the active workspace: branch, HEAD, upstream, ahead/behind, staged / unstaged / untracked / conflicted files with per-file +/- stats, inline unified diff preview (with Staged / Working tree switch), recent commits with full patch view, and a repository tab with root, remotes, branches, tags and stashes. Live refresh while open, branch + dirty count in the top bar, Session menu and More menu, plus a graceful “Not a git repository” state. Read-only — Pi Nook never runs mutating git commands.
- **Keyboard + mouse** — one keymap (`src/lib/keymap.ts`) drives global shortcuts, the Shortcuts modal and the Session menu; command palette, slash commands, model and reasoning pickers, plan-mode toggle, extension dialogs, native notifications. Modals trap/restore focus, expose `aria-labelledby`, support Esc and a Back stack for Settings → MCP / Diagnostics / Skills. The Session menu (left of the composer) offers Workspace / Plan / Git / Context / Todo / Memory / Recall / Rewind / Swarm with live metadata and keyboard navigation. TitleBar shows only the session title; workspace lives in the TopBar and composer.

## Screenshots

<p align="center">
  <img src="docs/screenshots/hero.png" width="900" alt="Pi Nook — empty state" />
</p>

| Chat & tools | Plan & todo |
| --- | --- |
| ![Chat with tool cards and todo rail](docs/screenshots/chat.png) | ![Saved plan panel](docs/screenshots/plan.png) |

## Built on Pi

Pi Nook is an independent desktop harness built on **[Pi](https://pi.dev)** — a minimal, extensible coding-agent harness created by Mario Zechner and contributors.

- Embedded runtime: `@earendil-works/pi-coding-agent` **1.12.0** (MIT)
- Source: <https://github.com/earendil-works/pi>
- Bundled provider package: `pi-ollama-cloud` 0.13.1 (MIT, <https://github.com/fgrehm/pi-ollama-cloud>)
- Full license texts: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

Pi Nook talks to the embedded Pi Agent over the official JSONL RPC protocol. The desktop shell, bundled extensions, Nocturne interface and Pi Nook-specific additions are maintained separately in this repository.

## Install

Requirements: Linux, Node.js 22.19+ and npm **only for building from source**. Pi Nook embeds the agent runtime, so a separate `pi` installation is not required.

```bash
git clone git@github.com:Siririn77/Pi-Nook.git
cd Pi-Nook
npm install
npm run build
npm start
```

Install the launcher, icon and desktop entry:

```bash
./scripts/install-linux.sh
pi-nook
```

`scripts/install-linux.sh` writes `~/.local/bin/pi-nook`, `~/.local/share/applications/pi-nook.desktop` and the `pi-nook` icons into your hicolor theme.

### AppImage

```bash
npm run dist
# release/Pi-Nook-0.3.1-x86_64.AppImage
```

Run it with `--no-sandbox` on systems where the Electron SUID sandbox helper is not configured. AppImages need `libfuse2`; if FUSE is unavailable, extract and run it:

```bash
./Pi-Nook-0.3.1-x86_64.AppImage --appimage-extract
./squashfs-root/AppRun --no-sandbox
```

> **Note:** `npm start` and the launcher pass `--no-sandbox` for setups like Ubuntu with restricted unprivileged user namespaces. The renderer still runs with `contextIsolation`, no Node integration and a strict CSP.

### Credentials and agent directory

Pi Nook has its own agent directory, fully separate from Pi:

1. `PI_NOOK_AGENT_DIR` environment variable
2. `agentDir` in `~/.config/pi-nook/prefs.json`
3. `$XDG_CONFIG_HOME/pi-nook/agent` by default (`~/.config/pi-nook/agent`)

On first launch the new directory is created and seeded once from the legacy Pi directory (`~/.pi/agent`): `auth.json`, `models.json`, `models-store.json`, settings (TUI-only keys stripped), `AGENTS.md`, `memory/` and npm packages are copied so Pi Nook works standalone. Nothing is shared afterwards, and Pi files are never modified. Sessions are not copied automatically — use **Settings → Migration from Pi → Import sessions** to copy all `*.jsonl` sessions from `~/.pi/agent/sessions` into Pi Nook's own `sessions/` directory (existing Pi Nook sessions are kept).

## Evals

`npm run build && npm run eval` runs the isolated regression suite: unit checks for the embedded extensions and libs (`eval:unit`), SwarmRuntime subagent execution (`eval:runtime`), and Electron/CDP UI tests on a local mock provider (`eval:ui`), including Swarm display names (`swarm-names`: 100×100, uniqueness, seed, avoid/reset, stable fallback), Swarm Mission Control 2.0 (`swarm-events` unit: merge regression, event timeline, DAG graph, Office mapping, per-file diff parser, transcript caps/path guards/incremental append; `mission-control-ui` UI: Board/Office/attention/drawer transcripts/actions/1024×600), Total Recall (`recall-indexer`, `recall`), Flight Recorder (`flight-recorder`, `flight-recorder-ui`), rich media (`rich-media-lib`, `rich-media`), embedded browser/search/bridge (`browser`, `browser-extension`, `search`, `scrape`), the complete tool catalog (`tools-catalog`), file checkpoints/Rewind (`checkpoints`, `rewind`), Swarm contract/soft-timeout and real parent→child delegation (`swarm-contract`, `swarm-delegation`) and Swarm worktree review/apply (`swarm-apply`, extended `swarm-ui`), plus Frame foundation (`frame-lib`: keymap parity + fuzzy commands; `frame-ui`: Session Strip, focus trap/restore, modal back-stack, compact layout) and Command Deck + Workbench (`command-deck-lib`: registry, prefixes, dynamic labels, ranked fuzzy match, recents; `command-deck`: Ctrl+K deck, `>action`, `@file`, `#fact`, Recall fallback, recents persistence, focus restore, 1024×600; `workbench-ui`: chat tool-card deep link, lazy Overview/Files/Changes/Diagnostics/Memory/History tabs, file search/preview, embedded Git/Memory, history timeline, focus trap, 1024×600). **Live delegation eval**: `npm run eval:delegation` runs the real provider/model (not part of `npm run eval`) in an isolated Electron window with temp XDG/profile/workspace across 5 scenarios — parallel research, independent review, parallel implementation, trivial negative and Sole control — × 2–3 runs each, reporting delegation rate, tool sequence, child count, tokens/cost and outcome checks to JSON/Markdown in `evals/reports/`; positives require ≥60% delegation and negatives 0% (exit 1 otherwise). Every isolated regression case gets a fresh temp XDG config, profile, workspace and CDP port, runs sequentially and writes JSON/Markdown reports to `evals/reports/` (`eval:report` prints the latest summary); failures exit non-zero. `scripts/perf-smoke.mjs` stays the strict performance gate, with a diagnostic retry on external system load without changing thresholds. Full `npm run eval` is **53/53 passed** at v0.3.1, plus `perf:smoke`, `smoke:rpc` and `smoke:terminal` green. See [evals/README.md](evals/README.md) and `.github/workflows/evals.yml`.

## Development

```bash
npm run vendor:pi  # stage embedded Pi runtime into vendor/pi
npm run dev        # Vite dev server + Electron (runs vendor:pi first)
npm run build      # renderer + Electron bundles (runs vendor:pi first)
npm run typecheck  # TypeScript check
npm run smoke:rpc  # embedded runtime smoke test (Electron-as-Node)
npm run smoke:terminal # terminal dock E2E regression (after build)
npm run perf:smoke # UI performance regression harness (after build)
```

Useful environment switches:

- `PI_NOOK_AGENT_DIR` — alternative Pi Nook agent directory (default `$XDG_CONFIG_HOME/pi-nook/agent`)
- `PI_NOOK_SESSION_DIR` — alternative Pi Nook session directory
- `PI_NOOK_LEGACY_AGENT_DIR` — migration source directory (default `~/.pi/agent`)
- `PI_NOOK_EXTERNAL_PI=1` — opt out of the embedded runtime and use an external `pi` binary (debug/fallback only)
- `PI_NOOK_SMOKE_CLEAN=1` — smoke-test bundled extensions/provider without an installed agent config

## Architecture

```
electron/
  main.ts          BrowserWindow, IPC, security policy, desktop entry binding
  pi-runtime.ts    embedded vs external Pi runtime resolution + bundled extensions
  pi-rpc.ts        JSONL RPC supervisor (strict LF framing, timeouts, shutdown)
  sessions.ts      incremental JSONL session index, local branch state, watcher, trash delete
  memory.ts        indexed memory IPC layer (protected docs + SQLite facts via agent/extensions/memory-db.ts)
  prefs.ts         ~/.config/pi-nook/prefs.json
  migration.ts     Pi Nook agent bootstrap + Pi → Pi Nook session import
  git.ts           read-only git inspector (status, branches, diffs, commits, remotes)
  swarm.ts         Swarm runtime: loopback bridge, DAG subagents, worktrees, roles, budgets, timeline events, group apply
  swarm-transcript.ts incremental read-only child JSONL transcript reader (path-guard, byte-offset cache)
  swarm-names.ts   100×100 fun display names (seeded, stable fallback)
  terminal.ts      PTY manager for Bash tabs (@lydell/node-pty, up to 8 parallel shells)
  files.ts         workspace file listing/reading (path-guard, text/image/binary) + attachment staging
  compaction.ts    atomic compaction settings (modelOverrides, validation) in Pi Nook settings.json
  pi-binary.ts     agent/session path resolution (Pi Nook dir, external fallback)
scripts/
  vendor-pi.mjs    stages Pi Agent + export assets + bundled provider into vendor/
  rpc-smoke.mjs    embedded RPC smoke test (Electron-as-Node)
  terminal-smoke.mjs isolated terminal dock E2E (geometry, input, tabs, cleanup)
  perf-smoke.mjs   isolated UI performance harness (idle, streaming, typing, scroll)
agent/extensions/  bundled plan, todo, memory, memory-db, init, project-context, swarm, chat-control, context + UI modules
src/
  state/store.ts   session state, RPC reducer, actions, compaction settings + live reload
  lib/context.ts   chars/4 context estimate fallback + effective compaction limit
  lib/attachments.ts arbitrary-file attachments, pi_nook_attachments markers, @-mention matching
  lib/nook.ts      Nook state derivation from real session events (no timers)
  lib/keymap.ts    single source of truth for global shortcuts (App, Shortcuts modal, parity tests)
  lib/commands.ts  Command Deck registry: actions, dynamic labels, ranked fuzzy matching, scope prefixes, recents
  lib/swarm-graph.ts  layered DAG layout for Swarm Board (nodes, edges, cycles)
  lib/swarm-events.ts group merge, event dedupe/order, agent event helpers
  lib/swarm-review.ts per-file unified diff parser for Swarm review/compare
  lib/office.ts    pure status/tool → Nook Office zone + pose mapping
  components/      TitleBar, Sidebar, TopBar, Chat, TodoStrip (Session Strip), Composer, ComposerContextMenu, ChipSelect, NookCompanion, NookFigure, NookOffice, SwarmBoard, SwarmPanel, Panels (modals), GitPanel, TerminalPanel/TerminalSession, ModalShell, CommandDeck, Workbench, modals
  styles/          Nocturne tokens, core layout and signature scene/polish
```

In packaged builds, the embedded runtime lives under `resources/pi` and is started with:

```
ELECTRON_RUN_AS_NODE=1 <electron> resources/pi/dist/bundle/rpc-entry.js --session <path> [--extension ...]
```

pi extensions (`plan`, `todo`, `memory`, `init`, `project-context`, `swarm`, `chat-control`, `rich-media`, `context`, `ask_user_question`) are loaded by the embedded Pi process. Swarm subagent sessions live under `<agentDir>/sessions/swarm` and are hidden from the sidebar; worktrees are created under `<agentDir>/swarm/worktrees` and removed after each run. Attachment staging lives under `<agentDir>/attachments/`. `context` registers `/nook-context-reload` so compaction settings written by Pi Nook take effect immediately via `ctx.reload()` (deferred to `agent_settled` while a run is busy). The Nook character follows [docs/nook-constitution.md](docs/nook-constitution.md); v2 is a layered HTML/CSS component (`src/components/NookFigure.tsx` shared by `NookCompanion.tsx` and `NookOffice.tsx`; only the error crack is static inline SVG). TUI-only widgets are ignored in RPC mode; dialogs use the extension UI sub-protocol (`select`, `confirm`, `input`, `editor`). The plan/swarm extensions share `ui/runtime-state.ts` and inject one deduplicated pseudo-XML `<runtime_state .../>` block at the top of the system prompt (inside `<addendum>`, right after docs), with delegation framed as recommended rather than mandatory. Long-term memory keeps protected documents (`soul.md`, `01-user.md`, `AGENTS.md`) as full files and stores everything else as atomic facts in `<agentDir>/memory/memory.db` (SQLite + FTS5, `agent/extensions/memory-db.ts`); only a compact `ID — Title` index is injected into the prompt and bodies are loaded through the `memory` tool (`list/get/search/add/update/delete`, plus `read/write` for protected docs). Legacy memory files migrate once into `memory/archive/legacy-<timestamp>/`. The terminal dock talks to `electron/terminal.ts` over `terminal:create/write/resize/kill` + `terminal:data/exit`; in packaged builds the native `@lydell/node-pty` module is shipped in `resources/terminal/node_modules/@lydell`. The Command Deck (`Ctrl/Cmd+K` / `F1`) replaces the static palette: one registry in `src/lib/commands.ts`, sectioned Recents/Actions/Chats/Files/Facts, scope prefixes `>` actions, `@` workspace files and `#` memory facts, dynamic labels from live state, ranked fuzzy matching, debounced file/fact lookup and persisted recents. The Workbench is the single context inspector with lazy Overview/Files/Changes/Diagnostics/Memory/History tabs; chat tool cards deep-link files into Workbench Files, Recall facts open embedded Memory, and diagnostics/history reuse the existing Git/LSP/Flight panels. Total Recall persists its query/filters and workspace scope in localStorage; Sidebar Enter opens it scoped to the current workspace.

### Project context

Run `/init` inside Pi Nook (or the TUI): the deterministic scanner regenerates `PROJECT-MAP.md` (no model needed) and, if `AGENTS.md` is missing, asks the agent to author `AGENTS.md` from the map and repository sources. `/init force` asks the agent to rewrite an existing `AGENTS.md`; `/init` alone keeps it. The scanner detects languages/frameworks, parses manifests, resolves internal links and symbols, and adds stack-specific sections (Electron, web frontend, backend, CLI, monorepo, tests). `project-context` reads the local files freshly on every agent start and injects them into a labelled `project_docs` system prompt section; the global Pi Nook `AGENTS.md` stays in `project_context`.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + N` | New chat |
| `Ctrl/Cmd + B` | Toggle sidebar |
| `Ctrl/Cmd + K` | Command Deck |
| `F1` | Command Deck |
| `F2` | Open todo (modal) |
| `F3` | Toggle Plan / Build mode (does not open the plan modal) |
| `F4` | View plan (opens the plan modal) |
| `Ctrl/Cmd + Shift + F` | Search all chats and memory (Total Recall) |
| `Ctrl/Cmd + Shift + B` | Toggle embedded browser panel |
| `Ctrl/Cmd + 6` | Open File Rewind (checkpoints) |
| `Ctrl/Cmd + 7` | Open Flight Recorder |
| `F5` / `Ctrl/Cmd + Shift + R` | Reload Pi Nook |
| `F6` | Open Swarm Mission Control |
| `Ctrl/Cmd + \`` | Toggle terminal dock (tabs stay alive while hidden) |
| `Ctrl/Cmd + ,` | Settings |
| `Ctrl/Cmd + 1…7` | Plan / Todo / Memory / Context / Git / Rewind / Flight Recorder modals |
| `Enter` | Send message (selects the highlighted @-mention while the mention popover is open) |
| `@` | Mention a workspace file or choose an image from disk — inserts an `@link` into the message and attaches the file/image (fuzzy find, images first, spaces supported, ↑/↓/Enter/Tab/Esc or click) |
| `Shift + Enter` | New line in composer |
| `Esc` | Close popover/modal, then stop the active run outside inputs and modals |

## License

Pi Nook is MIT-licensed — see [LICENSE](LICENSE). Embedded Pi Agent, `pi-ollama-cloud`, `xterm.js` and `@lydell/node-pty` are MIT-licensed; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

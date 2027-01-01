# Modes and delegation

Pi Nook has two independent axes: **Mode** (Ask / Plan / Build) and **Agent** (Sole / Swarm).

## Mode (capability boundary)

| Mode | Tools | Edits | Plan tool | Delegation |
| --- | --- | --- | --- | --- |
| Ask | read-only tools | off | off | unavailable |
| Plan | read-only + `plan` | off | on | unavailable |
| Build | all active tools | on | off | Sole or Swarm |

Ask and Plan are strictly read-only: `edit`, `write`, `bash`, `multi_edit`, `apply_patch`, `notebook_edit`, `background_process`, `propose_edit`, `plugins`, `theme`, `routines`, `subagent`, `swarm`, `swarm_control` are hidden from active tools and blocked in `tool_call` with a CURRENT MODE reason. Read-only web research tools (`web_search`, `web_fetch`, `fetch_content`, `source_check`, `get_search_content`, `ollama_web_search`, `ollama_web_fetch` and read-only `browser_search`/`browser_snapshot`/`browser_extract`/`browser_screenshot`/`browser_console`/`browser_network`) stay available in Ask and Plan; mutating browser automation remains blocked. The live `<runtime_state mode="..."/>` block at the top of the system prompt (`<addendum>`) is authoritative. In addition, `prompt.ts` persists a compact turn-start `nook/runtime_state` snapshot as a user-role custom message (`nook-context` with a `nook-context-marker` key+hash, re-injected after compaction/branch summaries and whenever the latest snapshot differs — including cycling back to a previously seen mode, so the newest snapshot never contradicts the live state). The snapshot is added once in `before_agent_start` after the user prompt, never mutates prior messages or the newest user message, and stays byte-stable across tool-loop rounds — so the conversation prefix remains prompt-cache friendly. Mode/delegation switches take effect on the next turn start (the extension API rebuilds the system prompt and injects a new snapshot per run); old history/compaction summaries cannot override the live state.

v0.4.0 tool boundaries in non-build modes: `plugins` (Extensions) and `theme` (Appearance) are hidden outside Build and excluded from subagents; `propose_edit` (Agentic IDE Mode) is hidden in non-Build, blocked in Ask/Plan, and excluded from subagents along with `PI_NOOK_IDE_*` env vars. None of these tools can mutate files, launch processes or bypass Pi permissions in Ask/Plan. In Build they are still permission-gated (catalogued write/default ask; `propose_edit` never writes until the user accepts the proposal in the IDE UI).

v0.5.0 tool boundaries: `routines` (Automation/write/ask) is blocked in Ask/Plan, hidden outside Build and excluded from subagents (`--exclude-tools routines`, `PI_NOOK_ROUTINES_URL/TOKEN` zeroed); enabling a routine always requires explicit confirmation (`confirm: true` / UI confirm dialog) and routine actions are restricted to local `prompt_session` (existing pooled RPC with normal Pi permissions/sandbox), `inbox_note` and `notify`. The `nook` CLI and loopback Local API/MCP bridge are a control surface only — no raw RPC/shell/exec/FS-write endpoints, and they never bypass Pi permissions/sandbox or the Ask/Plan guards. Local-only STT and visual capture are explicit user-gesture flows and do not alter mode/delegation rules.

Switch with the Mode dropdown in the composer, `/mode [ask|plan|build|status]`, or `F3`.

## Delegation (orchestration policy)

- **Sole**: delegation tools are hidden and blocked; the prompt states `CURRENT DELEGATION: SOLE AGENT — no delegation`. The agent `theme`, `plugins` and `propose_edit` tools are not available to subagents (`swarm.ts` zeroes plugin/IDE env and excludes their tools; theme tool is not passed down).
- **Swarm** (Build only): delegation is **MANDATORY**. The prompt states `CURRENT DELEGATION: SWARM MODE — ON. YOU MUST USE THE SWARM TOOLS (subagent / swarm) TO COMPLETE TASKS.` and the MANDATORY FIRST ACTION RULE: call `subagent` or `swarm` before any substantive tool call with a self-contained brief; only `todo` and `memory` may run first (plus `plan`/`ask_user_question` bookkeeping). The one tiny exception is Sole only for pure chat / tiny no-tool answers (or a single blocking context lookup needed to write a brief), which keeps tiny-task evals green. `swarm.ts` adds a one-time `tool_call` nudge (`swarm_nudge`) if the model tries to work before delegating, while preserving the hard first-action block and the allowed bookkeeping tools (`todo`, `memory`, `plan`, `ask_user_question`).
- Subagents return structured reports with evidence; soft deadlines (`timeoutMs`) produce `awaiting_decision` with provisional output and `swarm_control` actions (`status`, `extend`, `steer`, `recall`, `cancel`) — timeouts never kill silently.
- Subagents survive transient provider failures: Pi's child-session auto-retry runs first inside the child (`auto_retry` timeline events, activity shows `retrying n/m`), and `SwarmRuntime` adds an outer fresh-child retry loop (up to 3 retries, 2s→10s backoff) when Pi's retries are exhausted or disabled, the error is not classified as retryable, or the child exits unexpectedly. The retry reuses the same worktree/workspace and soft deadline, tells the fresh child to inspect partial changes, and surfaces `agent_retry` in Mission Control. Deterministic failures (auth, quota/billing, context overflow, model not found, bad/invalid request) fail fast; cancel, budget, recall and soft-deadline paths are not retried.
- Worktree subagents keep changes for Review/Apply/Discard; Apply requires a conflict pre-check and mandatory safety checkpoint.
- Switch with the Agent dropdown, `/swarm on|off`, or `F6` opens Mission Control.

Real LLM verification: `npm run eval:modes:real` (2 models by default, 12 scenarios: Ask/Plan/Build × Sole/Swarm fresh-session first-turn matrix, delegation/mode switch cycles, natural-language awareness, behavior guards, compaction/restart, Swarm first-action and tiny exception; gate checks awareness, behavior, Swarm first-action and zero Sole leaks).

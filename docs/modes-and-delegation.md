# Modes and delegation

Pi Nook has two independent axes: **Mode** (Ask / Plan / Build) and **Agent** (Sole / Swarm).

## Mode (capability boundary)

| Mode | Tools | Edits | Plan tool | Delegation |
| --- | --- | --- | --- | --- |
| Ask | read-only tools | off | off | unavailable |
| Plan | read-only + `plan` | off | on | unavailable |
| Build | all active tools | on | off | Sole or Swarm |

Ask and Plan are strictly read-only: `edit`, `write`, `bash`, `multi_edit`, `apply_patch`, `notebook_edit`, `background_process`, `subagent`, `swarm`, `swarm_control` are hidden from active tools and blocked in `tool_call` with a CURRENT MODE reason. The model receives `<runtime_state mode="..."/>` plus a request-time reminder near the newest user message every LLM call; old history/compaction summaries cannot override the live mode.

Switch with the Mode dropdown in the composer, `/mode [ask|plan|build|status]`, or `F3`.

## Delegation (orchestration policy)

- **Sole**: delegation tools are hidden and blocked; the prompt states `CURRENT DELEGATION: SOLE AGENT — no delegation`.
- **Swarm** (Build only): delegation is the default for substantive multi-area work. The prompt states the FIRST ACTION RULE: before any substantive tool call, delegate via `subagent`/`swarm` with a self-contained brief; only `todo`/`memory` may run first. `swarm.ts` adds a one-time `tool_call` nudge if the model tries to work before delegating; tiny/direct tasks can proceed.
- Subagents return structured reports with evidence; soft deadlines (`timeoutMs`) produce `awaiting_decision` with provisional output and `swarm_control` actions (`status`, `extend`, `steer`, `recall`, `cancel`) — timeouts never kill silently.
- Worktree subagents keep changes for Review/Apply/Discard; Apply requires a conflict pre-check and mandatory safety checkpoint.
- Switch with the Agent dropdown, `/swarm on|off`, or `F6` opens Mission Control.

Real LLM verification: `npm run eval:modes:real` (2 models by default, gate checks awareness, behavior, Swarm first-action and zero Sole leaks).

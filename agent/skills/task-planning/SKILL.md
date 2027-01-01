---
name: task-planning
description: Plan multi-step engineering tasks, keep a visible todo list, decompose work and verify completion. Use for non-trivial implementation, audits, migrations or any task with several dependent steps, especially when delegation is available.
license: MIT
---

# Task planning and execution

## Before work

1. Restate the goal and concrete acceptance criteria from the live user request.
2. Inspect enough real code/state to avoid planning from assumptions (see `codebase-exploration`).
3. Identify hard constraints: files not to touch, dirty worktree, shared environment, no new deps, no commits/pushes unless asked.
4. Break the work into 3–8 outcome-sized todos. Each item should be verifiable on its own. Use the `todo` tool when available and keep exactly one item in progress.

## Plan mode vs build mode

- In Plan mode (read-only), research and write a concrete plan with file-level steps, risks and verification commands; stop for approval. Do not attempt edits.
- In Build mode, execute end-to-end. Do not stop at a plan unless the user asked only for a plan.
- In Swarm delegation, make `subagent`/`swarm` the first substantive action when the runtime says delegation is mandatory; write self-contained briefs with scope, constraints, files, acceptance and reporting contract.

## While working

- Do the smallest reversible change that satisfies the requirement; preserve unrelated user work.
- After each step, verify locally (typecheck, targeted test, command output, diff review) and post a short progress update.
- If a finding invalidates the plan, update todos and say what changed; don't silently drift.
- Prefer targeted reads and commands over broad ones; parallelize independent read-only calls.
- Keep secrets out of todos, plans, files and messages.

## Completion

- Re-run the relevant checks after the final edit (not just before it).
- Inspect the final diff (`git diff`, `git status --short`) to confirm scope and that forbidden files stayed untouched.
- Report: outcome, changed files (path — what changed), verification commands with pass/fail, evidence, risks/blockers and next steps.
- State clearly what you could not verify; never claim unverified work as done.

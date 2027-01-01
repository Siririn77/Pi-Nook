---
name: code-review
description: Review code changes for correctness, regressions, security, performance, maintainability and test coverage. Use when the user asks for a review, before merging or committing, or when auditing another agent's patch.
license: MIT
---

# Code review

Review the change as a reviewer, not the author: focus on what could break, not style nits unless they hide bugs.

## Procedure

1. Establish scope: `git diff`, `git diff --stat`, `git status --short`, and compare against the base branch/commit the user named. Read the affected files around each hunk for context.
2. For each change, ask:
   - **Correctness:** Does it satisfy the requirement? Edge cases (empty/null, unicode, paths, concurrency, error paths)? Off-by-one, ordering, async races?
   - **Boundaries:** Does it violate architecture rules (renderer no Node/network, main-process validation, RPC allowlist, path guards, sandbox/trust)?
   - **Security/privacy:** secrets in logs/files/messages, missing auth on bridges, path traversal/symlink escapes, overly broad permissions, untrusted input rendered as HTML.
   - **Side effects:** Does it mutate shared state, delete files, overwrite user config, break unrelated data, or leave temp files? Is it atomic/0600 where needed?
   - **Compatibility:** API/type/format changes, serialized schema versions, migrations, external Pi behavior.
   - **Tests:** do they cover the bug/behavior and negatives? Are they deterministic and isolated?
   - **Performance:** N+1 I/O, repeated scans/parsing, unbounded loops/memory, sync work in hot paths.
3. Run or inspect verification evidence: typecheck/tests for the touched area if feasible; check the diff includes the test changes claimed.
4. Classify findings by severity with file:line references and concrete failure scenarios. Distinguish blockers from suggestions; don't inflate style preferences.

## Output format

- Verdict: approve / approve with comments / request changes.
- Findings: `path:line — problem — why it matters — suggested fix` ordered by severity.
- Tests/verification: commands run and result, or what is missing.
- Summary of what looks good (brief).

## Rules

- Do not edit code during a pure review unless the user asked for fixes; if asked to fix, apply changes and verify with `task-planning`.
- Be specific and grounded in actual code; if unsure, read more instead of guessing.
- Never expose secrets found in diffs or logs; redact and report their location.

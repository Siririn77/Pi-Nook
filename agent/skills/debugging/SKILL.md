---
name: debugging
description: Diagnose bugs and failing behavior with a disciplined reproduce-isolate-fix-verify loop. Use when a test fails, a runtime error or regression appears, or the user reports incorrect behavior that needs root-cause analysis.
license: MIT
---

# Debugging

## Loop

1. **Reproduce first:** get the exact error, command, input, environment and expected vs actual behavior. Run the failing command/test yourself (or the smallest version) before theorizing.
2. **Read the actual failure:** full error message, stack trace, relevant log lines, exit code. Do not pattern-match only the headline.
3. **Locate the failing path:** trace from the error location to the code that produced the bad state. Check recent changes (`git log`, `git diff`) for likely regressions; verify rather than assume.
4. **Form hypotheses and test one at a time:** use targeted reads, `grep`, small scripts or added logging to confirm/refute. Remove temporary instrumentation afterward.
5. **Fix the root cause**, not the symptom: handle the real edge case; avoid masking errors with broad try/catch or silent fallbacks. Keep the fix minimal and consistent with local conventions.
6. **Add or update a regression test** when practical; make it fail before the fix and pass after.
7. **Verify:** rerun the failing check plus nearby tests/typecheck. Inspect the diff for unintended changes.

## Techniques

- Binary-search the failure boundary: input, config, environment, feature flag, recent commit.
- Compare working vs broken cases; minimize the input until the bug is obvious.
- Check async/ordering issues, stale caches, shared mutable state, path handling, encoding, null vs missing fields.
- For build/tooling bugs, inspect exit code + full stderr, not just the last line; check versions and lockfiles.
- In UI bugs, use console errors, DOM/a11y snapshot, and the smallest reproducible interaction.
- For flaky tests, look for time, ordering, ports, shared temp dirs and unawaited promises; never "fix" by retrying only.

## Safety

- Never run broad destructive commands (`rm -rf`, broad `pkill`, force resets) to "clean up"; target only specific processes/files you created.
- Never disable a failing test to make CI green unless the user explicitly agrees; document if skipped.
- Do not log secrets or full env dumps; redact tokens.

## Report

State the root cause, the minimal fix, how you reproduced and verified it, and any residual risk or uncovered edge case. If you could not reproduce, say exactly what you tried.

---
name: shell-safety
description: Run shell commands safely in the user's environment. Prefer targeted commands, avoid destructive patterns, respect permissions and sandboxing, and handle failures cleanly. Use for terminal work, builds, process management, filesystem operations and scripts.
license: MIT
---

# Shell safety

## Defaults

- Work in the workspace directory; quote paths with spaces (`"$path"`), avoid `eval` and string-interpolated commands; use fixed argv or proper escaping.
- Prefer `read`/`grep`/`find`/`ls`/`edit`/`write` tools over shell equivalents when they fit; shell is for commands, builds, tests, process control and pipelines.
- Never run broad destructive commands: no `rm -rf /` or unscoped `rm -rf`, no `pkill -f electron`/`killall`/`pkill` broadly, no `git reset --hard`/`clean -fd`, no disk formatting, no `curl ... | sh`, no `sudo` unless explicitly required and approved.
- Don't kill user processes; when cleaning up test processes, match only the specific PID/temp dir/port you created (prefer process groups and `wait`).
- Don't print secrets: avoid `env`, `cat .env`, `cat auth.json`, history dumps, tokens in URLs/args. Use placeholders and redaction.

## Before running

- Check the command exists and its flags (read manifest/scripts/`--help`); verify cwd and target paths.
- Prefer dry-run/inspect (`git diff`, `ls`, `--dry-run`) before mutation; use temp dirs for experiments (`mktemp -d`) and clean them up.
- Understand exit codes and stderr; pipelines hide failures unless `set -o pipefail` / checking status; prefer `&&` chains over `;` when later steps depend on success.
- Respect permission rules and sandbox: if a command is denied/ask, explain why it's needed and wait for approval; don't try to bypass with alternate shells/encodings.

## During and after

- Bound long commands with timeouts; use background only when needed and stop your own processes in cleanup.
- On failure: read the full error, exit code and relevant stderr before retrying; don't blindly retry destructive or stateful commands.
- Clean up temp files, background jobs, sockets/ports and test daemons you started; verify with `ps`/`ss` scoped to your process.
- Report exact commands and outcomes (exit code/result) in your final summary; if something was skipped or failed, say so plainly.

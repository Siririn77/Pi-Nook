---
name: git-workflow
description: Work safely with git repositories. Inspect state, branch, commit, diff, stage, resolve conflicts and avoid destructive operations. Use when the user asks about git status, commits, branches, history, diffs, stashes, rebases or undoing changes.
license: MIT
---

# Git workflow

## Always start by inspecting

```
git status --short
git branch --show-current
git log --oneline -n 10
```

Check for dirty/untracked files and unrelated user work. Never discard, amend, rebase or force-push someone else's changes.

## Common tasks

- **Review changes:** `git diff` (unstaged), `git diff --staged`, `git diff --stat`; per-file `git diff -- path`; history `git log -p -- path`.
- **Stage precisely:** `git add -- path1 path2` (avoid `git add -A` unless the user asked to stage everything; never stage secrets, `.env`, keys or build artifacts).
- **Commit:** only when the user explicitly asks to commit (or standing repo instructions say so). Write a concise subject in imperative mood; include a short body explaining why + verification. Use `git commit -- path` or staged-only; avoid `--no-verify` unless the user insists and understands hooks.
- **Branch:** `git switch -c <name>` for new work; never force-push shared branches.
- **Undo safely:** prefer `git revert <commit>` for published history, `git restore --staged` (unstage), `git stash push -u -m "..."` (save work) or a targeted patch. Do **not** run `git reset --hard`, `git clean -fd`, `git checkout -- .` or `git push --force` without explicit confirmation and a stated rollback plan.
- **Conflicts:** read both sides (`git diff`, `git status`), preserve the intent of each branch, run tests, mark resolved with `git add`, and never commit conflict markers.
- **Stash/pop:** verify the stash list first; pop only your own stash or one the user named.
- **Worktrees:** keep edits in the assigned worktree/branch; don't commit another branch's files.

## Safety rules

- Never run `git config --global` or alter user identity/credentials; never print credential URLs or tokens embedded in remotes.
- Don't rewrite history (`rebase -i`, `commit --amend` on pushed commits, `push --force`) unless explicitly requested.
- Before any destructive action, identify exactly what will be lost and confirm with the user; preserve a backup branch/stash when possible.
- Don't kill processes or lock files (`index.lock`) blindly; check for stale lock with a clear reason first.

## Report

Show commands run and key output (`git status --short`, commit hash/subject, branch, diffstat). State clearly when something was not committed/pushed (for example when the task forbids commits).

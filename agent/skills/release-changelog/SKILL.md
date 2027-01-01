---
name: release-changelog
description: Prepare releases, version bumps and changelog entries. Use when the user asks to release, tag, bump versions, draft release notes, summarize changes since the last release, or check release readiness.
license: MIT
---

# Release and changelog

## Before releasing

- Check repo instructions first: some tasks explicitly forbid commits/tags/pushes/releases; obey the live request and never tag/push without explicit permission.
- Inspect state: `git status --short`, current branch, last tag (`git describe --tags --abbrev=0`), commits since last release (`git log --oneline <tag>..HEAD`), changed docs/manifests/lockfiles.
- Verify version references are consistent (package manifests, docs, generated metadata) and tests/typecheck/build pass on the release commit. Run the project's release gate if defined; report failures honestly.

## Changelog / release notes

1. Group by user impact, not raw file list: Added, Changed, Fixed, Security, Deprecated/Removed, Docs/Internal (only if useful).
2. Write user-facing language: what changed and why; include migration/breaking-change notes with exact steps. Link PRs/issues only when known.
3. Include upgrade/rollback notes for config, data formats, permissions or provider changes.
4. Credit external contributors if the project does it; keep formatting consistent with existing CHANGELOG/README/ROADMAP conventions.
5. Don't include internal noise (refactors without impact), secrets, or unverified claims.

## Versioning

- Follow the project's versioning scheme (semver or existing custom); update version in the single source of truth and any required generated files; don't hand-edit lockfiles inconsistently.
- If tags/releases are allowed: prefer annotated tags and match existing style; never force-push or rewrite published tags.
- Verify packaged artifacts/notes if the repo has a release script; if builds can't run in this environment, say which checks are missing.

## Report

List commits/changes summarized, files updated, verification commands/results, and any release steps left for the user (tag, publish, upload). Never claim a release was published unless it actually was.

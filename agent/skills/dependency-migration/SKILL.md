---
name: dependency-migration
description: Add, upgrade, replace or remove dependencies and perform version/schema migrations safely. Use when the user asks to update packages, migrate frameworks/APIs/schemas, resolve breaking changes, or clean up unused dependencies.
license: MIT
---

# Dependency and migration work

## Assess first

- Read the manifest/lockfile (`package.json`/`package-lock.json`, `pyproject.toml`/`uv.lock`, `go.mod`, `Cargo.toml`) and current versions; check repo rules (for example "no new npm deps" means do not add any).
- Identify the exact breaking changes from official changelogs/migration guides (use `web_fetch`/`web_search` when needed) rather than guessing.
- Map affected usages with `grep` (imports, config, CLI flags, types) and check whether an alternative already exists in the repo.
- Decide scope: minimal compatible bump vs full migration; plan incremental steps with a rollback point (`git status`, branch/stash if appropriate; don't commit unless asked).

## Add or upgrade

1. Prefer existing dependencies/tooling over new ones; if adding, justify why and check license/maintenance/size/security.
2. Use the project's package manager and lockfile policy; never hand-edit lockfiles. Run install with scripts disabled if untrusted packages are involved.
3. Update code for new APIs/types; keep behavior identical unless the migration intentionally changes it.
4. Update configs, docs, env defaults and generated schemas together.
5. Handle transitive/peer conflicts explicitly; don't use `--force`/`--legacy-peer-deps` unless the user agrees and it's documented.

## Migrations (schemas/data/config/API)

- Version the format; support reading old data and writing new (or provide a migration step). Preserve unknown fields where possible.
- Make migrations idempotent and atomic (temp + rename, 0600 for sensitive files); back up or keep old data until verified.
- Provide rollback behavior for partially applied migrations; never destroy user data silently.
- Test both legacy and fresh inputs; include a unit test for old->new and new->new round-trip.

## Verify

- Run install/lockfile check, typecheck, unit tests and a build/smoke if available.
- Review `git diff --stat` and lockfile diff for unexpected packages; ensure no secrets or machine-specific paths committed.
- Report version changes, breaking changes handled, verification results and any remaining deprecations/risks.

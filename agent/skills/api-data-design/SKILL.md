---
name: api-data-design
description: Design and implement APIs, IPC/RPC contracts, data schemas, stores and request/response validation. Use when adding or changing endpoints, bridges, messages, storage formats or types, or when reviewing contract design.
license: MIT
---

# API and data design

## Contract first

1. Define the operation, actors, inputs, outputs, errors and side effects before code.
2. Validate at the trust boundary (main process / server): strict schemas, whitelisted fields, reject unknown keys and prototype pollution (`__proto__`, `constructor`, `prototype`), size/count limits, enums and path/URL guards. Never trust renderer, HTTP body/header, file or agent input.
3. Version serialized formats (`schema`/`version` field) and keep backward-compatible readers where feasible. Preserve unknown fields on write-through stores when safe.
4. Make error codes stable and meaningful (for example `EINVAL`, `ENOENT`, `ECONFLICT`, `EFORBIDDEN`, `ETOOLARGE`, `..._CONFIRMATION_REQUIRED`); return structured `{ ok, code?, error?, ... }` on bridges and map codes to HTTP status consistently (400/401/403/404/409/413).

## Shape guidelines

- **Transport-neutral core:** validated service/store functions without Electron/DOM imports where possible; thin IPC/bridge/tool adapters around them. This keeps pure unit tests cheap.
- **Secrets:** write-only inputs; never return or log values; mask status only. Separate secret stores from metadata.
- **Atomicity:** temp file + fsync/rename, lock or single-writer where needed, explicit modes (`0600` files, `0700` dirs); clean up temp files on failure.
- **Idempotency & concurrency:** consider double-click/retry; reject or no-op deterministically; avoid overlapping runs (busy flag/lock); bound queues/history.
- **Pagination/limits:** cap lists, history, body size, file size; provide truncation flags/counts rather than silently dropping.
- **Naming:** consistent camelCase JSON between main/renderer, snake_case only where established; clear field names; avoid ambiguous optionality (use `null` vs omitted consistently and document).
- **Compatibility:** additive changes preferred; migrating callers in the same change; keep stable IPC channel/tool names and class hooks used by tests unless explicitly migrating.

## Tests to include

- Happy path + persisted side effects/modes.
- Validation failures leave state untouched (no partial writes).
- Auth/profile/trust guards on bridge/IPC surfaces.
- Path traversal/symlink escapes, oversized bodies, unknown fields, prototype keys.
- Concurrency/idempotency where relevant; cleanup of temp files/sockets.

## Report

Document the contract (fields, errors, side effects, limits), changed files, and verification (unit/integration commands). Call out compatibility or migration notes.

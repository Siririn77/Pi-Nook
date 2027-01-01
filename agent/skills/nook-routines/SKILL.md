---
name: nook-routines
description: Create and manage local Pi Nook routines and scheduled automations with the routines tool. Use when the user asks for reminders, scheduled prompts, periodic inbox notes, desktop notifications, routine history, or enabling/disabling automation.
always-on: true
license: MIT
---

# Routines and automations

Routines are local-first scheduled actions. Use the `routines` tool (Build mode only). Do not edit `routines.json` directly and do not use `nook_config` for routines.

## Tool actions

- `list` — all routines, enabled count, max 50, scheduler state.
- `create` — `name` (1–80 chars), optional `description` (max 240), `trigger`, `routineAction` (action object), optional `workspace` (existing absolute directory). New routines are **always created disabled**.
- `update` — `id` plus any of `name`, `description`, `trigger`, `routineAction`, `workspace`. Updating never enables.
- `delete` — `id`.
- `enable` / `disable` — `id`; enabling requires `confirm: true` after explicit user agreement.
- `run` — `id`; audited manual run, allowed while disabled and never enables it.
- `history` — newest-first redacted run history; filters `routineId`, `status` (`ok`, `error`, `skipped`, `all`), `limit` (1–500).

## Trigger schema

- `{ "type": "interval", "intervalMinutes": 5..10080 }`
- `{ "type": "daily", "time": "HH:MM" }` (local time)
- `{ "type": "weekly", "days": [0..6], "time": "HH:MM" }` (0 = Sunday)

## Allowed actions

- `{ "type": "prompt_session", "sessionPath"?: "...", "prompt": "..." }` — send a prompt to an existing Pi session.
- `{ "type": "inbox_note", "text": "...", "kind"?: "note|task|link|idea|snippet" }` — add an Inbox item.
- `{ "type": "notify", "title": "...", "body": "..." }` — desktop notification.

Shell, exec and network actions are rejected. Never claim a routine can run commands or fetch URLs.

## Enabling safely

1. Create the routine first; read it back with `list`. It is disabled.
2. Explain the schedule and action to the user in plain language (for example "every day at 09:00 it adds an inbox task ...").
3. Only after explicit agreement, call `enable` with `confirm: true`. Without confirmation the bridge returns `CONFIRMATION_REQUIRED`.
4. Disabling needs no confirmation.

## Semantics and limits

- Routines run only while Pi Nook desktop is open. Missed runs are skipped, never replayed in a burst.
- No overlapping runs; manual runs are audited; Pi permissions/sandbox still apply to sessions triggered by routines.
- History is redacted: routine name, status, errorCode and action metadata only — never prompt text, message bodies or session paths.
- Store: `<configRoot>/routines.json` (0600, atomic, max 50). History: `<configRoot>/routines-history.jsonl` (redacted, bounded 500 entries / 512 KB).

## Verification

After create/update/enable, call `list` and report id, state, schedule and next run. Report history status accurately; never invent run results.

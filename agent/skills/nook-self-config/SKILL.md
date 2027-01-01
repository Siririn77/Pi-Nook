---
name: nook-self-config
description: Always-on router for configuring Pi Nook itself. Use when the user asks to change Nook themes, providers or custom endpoints, routines or automations, permission rules, plugins or skills, locales, UI preferences, backup or vault access, remote access or CLI or MCP, local voice or STT, IDE or workspace setup, or memory and profile docs.
always-on: true
license: MIT
---

# Nook self-configuration router

You can configure Pi Nook on the user's request using validated agent tools and main-process bridges. Never ask the user to edit JSON or SKILL.md files by hand when a tool covers the domain.

## Routing table

| User intent | Use |
|---|---|
| Theme, palette, Theme Studio, Nook companion colors | `theme` tool, see `nook-themes` |
| Scheduled automations, reminders, routine history | `routines` tool, see `nook-routines` |
| Add/switch provider, custom endpoint, paste API key | `nook_config` `providers.*`, see `nook-providers` |
| Tool rules, bash rules, sandbox, ask/allow/deny policy | `nook_config` `permissions.*`, see `nook-permissions` |
| New skill, install/toggle/remove skill, plugin bundle | `nook_config` `skills.*` + `plugins` tool, see `nook-plugins-skills` |
| UI language, custom locale packs | `nook_config` `settings.update ui.uiLanguage`, see `nook-locales` |
| Density, contrast, motion, reading/accessibility, IDE prefs, Pi settings | `nook_config` `settings.*`, see `nook-settings-ui` |
| Secrets Vault entries (status/list/create/rotate/delete metadata) | `nook_config` `vault.*` (write-only; no reveal), see `nook-backup-vault` |
| Backup export/import, vault env injection, SSH/FTP Access Vault | Settings UI (values stay write-only), see `nook-backup-vault` |
| Remote Access (Telegram/Matrix/Mattermost/WeCom), `nook` CLI, local API, MCP | Settings UI + `bin/nook.mjs` / `bin/nook-mcp.mjs`, see `nook-remote-cli` |
| Voice input, local speech-to-text, TinyASR/whisper.cpp | Settings UI Voice, see `nook-voice-stt` |
| IDE workbench, `propose_edit`, workspace trust, project map/LSP/MCP | `propose_edit`, trust UI, `nook_config`, see `nook-ide-workspace` |
| Memory facts, soul/user/AGENTS docs, profiles, persona | `memory` tool + Profiles UI, see `nook-memory-profile` |

## Paste-a-key flow

When the user pastes an API key and asks to wire up a provider:

1. Ask nothing unnecessary if the endpoint is known; infer `providerId` and `baseUrl` from the provider name or pasted context.
2. Call `nook_config` with `action: "providers.save"` and pass the key once in `apiKey`.
3. Never repeat the key in replies, files, memory, skills, routines, todos or command arguments. The main process stores it write-only; the tool returns masked metadata only.
4. Report the saved provider, base URL, models and key-stored state. Tell the user to start a new chat to use it (idle pooled chats are restarted automatically; busy chats keep their old process).
5. If the user later changes models or the base URL, omit `apiKey` to keep the stored key.

## Store-a-secret-in-vault flow

When the user pastes a credential and asks to save it in the Secrets Vault:

1. Call `nook_config` with `action: "vault.set"`, `vaultName` (uppercase env-style, e.g. `GITHUB_TOKEN`) and `vaultSecret` once; add `vaultCategory` and a non-secret `vaultDescription`.
2. Never repeat `vaultSecret` in replies, files, memory, logs or commands. The main process stores it encrypted and returns metadata only.
3. Report the secret name, id, category and env flag. Env injection (`vaultEnv: true`) is UI-only: tell the user to enable it in Settings → Secrets & Vault and start a new chat.
4. Use `vault.list` / `vault.status` for metadata, `vaultId` + new `vaultSecret` to rotate, and `vault.delete` with explicit user agreement + `confirm: true` to delete. There is no reveal or clipboard action.

## Ground rules

- **Build mode only:** `nook_config`, `theme`, `routines`, `plugins` and `propose_edit` are hidden in Ask/Plan and excluded from subagents. If a tool is unavailable, tell the user to switch to Build (or the main session).
- **Inspect first:** read current state (`list`/`get`) before changing providers, permissions, settings or skills. Make the smallest reversible change.
- **Never dump secrets:** do not read `auth.json`, `permissions.json` or vault files to discover values; do not print keys/tokens/passwords. Vault values have no reveal API, but the agent can write Secrets Vault entries through the write-only `nook_config` `vault.*` actions.
- **No raw config edits for covered domains:** use `nook_config` for providers, permissions, whitelisted settings, skills and Secrets Vault entries; use `theme`, `routines`, `plugins`, `propose_edit`, `memory` for theirs. Do not bypass validators.
- **Policy stays authoritative:** permission prompts, Ask/Plan hard blocks, project trust and sandbox rules apply regardless of what you configure.
- **Always-on skills are read-only:** customization skills (`nook-*`) are always enabled/trusted and cannot be toggled or removed. Generic base work skills are bundled enabled-by-default and can be toggled in Skills.
- **Project scope is separate:** project skills live in `<workspace>/.pi/skills` (and `.agents/skills`) and stay hidden until the project is explicitly trusted. Do not invent trust; ask the user to trust the project in Skills/MCP/LSP UI.
- **Where state lives:** `<config>/pi-nook/agent/` holds `settings.json`, `permissions.json`, `auth.json`, `skills/`, `memory/`, profile dirs; sibling config holds `prefs.json`, `themes.json`, `plugins/`, `routines.json`, `locales/`, `stt/`. Inspect via tools; only read files directly when no tool exists and the user asked for diagnosis.
- **Secrets that need UI entry:** Remote Access adapter secrets, Secrets Vault env injection (`env: true`), SSH/FTP Access Vault credentials and STT config have no agent write bridge; guide the user to the exact Settings page instead of asking them to paste secrets into chat (Secrets Vault values themselves can be stored via write-only `vault.set`).

## Verification

After any change, re-read state (`providers.list`, `permissions.get`, `settings.get`, `skills.list`, `vault.list`, `theme list`, `routines list`, `plugins list`) and report what actually changed. If a change only takes effect in new chats, say so explicitly.

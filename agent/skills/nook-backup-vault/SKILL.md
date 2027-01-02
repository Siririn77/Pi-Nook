---
name: nook-backup-vault
description: Guide Pi Nook backup export/import, Secrets Vault and SSH/FTP Access Vault tasks. Use when the user asks to back up or restore Nook settings, store API tokens securely, inject vault env vars into the agent, or save SSH/SFTP/FTP connections without exposing credentials.
always-on: true
license: MIT
---

# Backup, Secrets Vault and SSH/FTP Access Vault

Backup, Secrets Vault env opt-in and SSH/FTP Access Vault values are UI/IPC-only. Secrets Vault entries can also be created, rotated and deleted by the agent through the write-only `nook_config` `vault.*` actions in Build mode; there is no secret-reveal, resolve or clipboard action. The agent must never read or print vault files or credentials. Guide the user through the exact Settings UI for env injection, Access Vault and backups, and help with safe choices, verification and recovery planning.

## Backup and restore

Settings → Backup (IPC `backup:export`, `backup:preview`, `backup:import`, `backup:pick-path`):
- Format `pi-nook-backup` v1, passphrase-encrypted (AES via scrypt, passphrase min 8 chars, max 50 MB file, 20 MB uncompressed).
- Sections: `preferences`, `themes`, `locales`, `inbox`, `routines`, `router`, `focus`, `ide-comments`, `plugins` (non-secret by default) plus optional secret sections `vault` and `access-vault` when the user explicitly enables secrets (`includeSecrets`).
- Export writes to a user-chosen path; preview validates a backup and shows sections/counts before import; import is selective and requires overwrite confirmation for secret sections when conflicts exist.
- Never ask the user to paste their backup passphrase into chat. If they do, don't store it; advise choosing a new passphrase.
- Verify by stating the returned export path/sections/counts from the UI; do not claim a restore happened unless the UI import result says so.

## Secrets Vault

Settings → Secrets & Vault (IPC `vault:status`, `vault:list`, `vault:set`, `vault:delete`):
- Up to 200 encrypted secrets; names like `API_KEY` (`^[A-Z][A-Z0-9_]{0,63}$`); categories `api_key`, `token`, `env`, `other`; values encrypted with Electron `safeStorage` (fails closed if unavailable; no plaintext fallback).
- Secrets are strictly write-only: list/status show masked metadata only; there is no copy, reveal, get or resolve API for the UI or the agent. Values stay in the main process and are used only internally (opt-in env injection and passphrase-encrypted backups).
- Optional `env: true` flag merges a secret into the embedded Pi spawn env (reserved runtime keys always win; external Pi binary does not receive vault env). This is the right way to provide keys to tools that read env vars without writing them to files.
- Vault backup exports encrypted entries only through a passphrase backup; treat backups as sensitive.

### Agent write path (Build mode only)

Use `nook_config` with `vault.status`, `vault.list`, `vault.set` or `vault.delete`. All calls go through the main-process bridge; only non-secret metadata and status are returned.
- `vault.set` create: `vaultName`, `vaultSecret` (write-only), optional `vaultDescription`, `vaultCategory`. Pass `vaultSecret` once and never repeat it in replies, files, memory, skills, routines, commands or logs.
- `vault.set` update/rotate: pass `vaultId` plus metadata fields and/or a new `vaultSecret`; omit `vaultSecret` to keep the existing ciphertext, pass it to rotate.
- `vaultEnv: true` is rejected by the agent because env injection needs the UI warning and confirmation. Use `vaultEnv: false` to disable injection, or ask the user to enable it in Settings → Secrets & Vault.
- `vault.delete` permanently deletes a secret; explain the deletion, get explicit user agreement, then pass `vaultId` and `confirm: true`.
- Never ask the user to paste a secret merely to reveal it; when they paste a credential to store, save it via `vault.set` and report only the name, id, category and env flag.
- There is no agent get/reveal/resolve/copy action. If the user asks to print or copy a value, refuse and explain that the vault is strictly write-only and cannot be copied back; suggest rotating/replacing the secret or enabling env injection in Settings if a tool needs it.

## SSH/FTP Access Vault

Settings → Access Vault / Connections (IPC `access-vault:status`, `access-vault:list`, `access-vault:save`, `access-vault:delete`):
- Protocols `ssh`, `sftp`, `ftp`, `ftps`; auth methods `password`, `privateKey`, `agent`; secret fields `password`, `privateKey`, `passphrase` are encrypted individually, metadata stores non-secret host/port/user/notes only.
- Up to 200 connections; default ports are ssh/sftp 22 and ftp/ftps 21.
- No reveal, get, resolve or copy API; stored credentials are strictly write-only and never returned to the UI, clipboard or logs. Access Vault credentials remain UI-only for now (no agent write bridge): never ask the user to paste passwords/private keys into chat; point them to the Access Vault form.

## Agent rules

- Do not create files containing secrets (including skills, routines, memory facts, AGENTS.md or scripts).
- Do not attempt to read `<configRoot>/vault/`, `<configRoot>/access-vault/` or `auth.json`.
- If the user asks to "print my key" or "copy my key", refuse: explain that Pi Nook keeps it strictly write-only with no copy or reveal control; suggest rotating/replacing it or using env injection in Settings.
- Suggest enabling vault env injection when a CLI/tool needs a token; explain that it must be enabled in Settings → Secrets & Vault (the agent cannot enable `env:true`) and that a new chat is required for new env vars to reach Pi.

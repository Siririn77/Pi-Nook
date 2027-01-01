---
name: nook-backup-vault
description: Guide Pi Nook backup export/import, Secrets Vault and SSH/FTP Access Vault tasks. Use when the user asks to back up or restore Nook settings, store API tokens securely, inject vault env vars into the agent, or save SSH/SFTP/FTP connections without exposing credentials.
always-on: true
license: MIT
---

# Backup, Secrets Vault and SSH/FTP Access Vault

These flows are deliberately UI/IPC-only for values. The agent has no secret-reveal tool and must never read or print vault files or credentials. Guide the user through the exact Settings UI, and help with safe choices, verification and recovery planning.

## Backup and restore

Settings → Backup (IPC `backup:export`, `backup:preview`, `backup:import`, `backup:pick-path`):
- Format `pi-nook-backup` v1, passphrase-encrypted (AES via scrypt, passphrase min 8 chars, max 50 MB file, 20 MB uncompressed).
- Sections: `preferences`, `themes`, `locales`, `inbox`, `routines`, `router`, `focus`, `ide-comments`, `plugins` (non-secret by default) plus optional secret sections `vault` and `access-vault` when the user explicitly enables secrets (`includeSecrets`).
- Export writes to a user-chosen path; preview validates a backup and shows sections/counts before import; import is selective and requires overwrite confirmation for secret sections when conflicts exist.
- Never ask the user to paste their backup passphrase into chat. If they do, don't store it; advise choosing a new passphrase.
- Verify by stating the returned export path/sections/counts from the UI; do not claim a restore happened unless the UI import result says so.

## Secrets Vault

Settings → Secrets Vault (IPC `vault:status`, `vault:list`, `vault:set`, `vault:delete`, `vault:copy`):
- Up to 200 encrypted secrets; names like `API_KEY` (`^[A-Z][A-Z0-9_]{0,63}$`); categories `api_key`, `token`, `env`, `other`; values encrypted with Electron `safeStorage` (fails closed if unavailable; no plaintext fallback).
- Secrets are write-only: list/status show masked metadata only; copy is main-only clipboard. There is no get/reveal API for the agent.
- Optional `env: true` flag merges a secret into the embedded Pi spawn env (reserved runtime keys always win; external Pi binary does not receive vault env). This is the right way to provide keys to tools that read env vars without writing them to files.
- Vault backup exports encrypted entries only through a passphrase backup; treat backups as sensitive.

## SSH/FTP Access Vault

Settings → Access Vault / Connections (IPC `access-vault:status|list|save|delete|copy`):
- Protocols `ssh`, `sftp`, `ftp`, `ftps`; auth methods `password`, `privateKey`, `agent`; secret fields `password`, `privateKey`, `passphrase` are encrypted individually, metadata stores non-secret host/port/user/notes only.
- Up to 200 connections; default ports are ssh/sftp 22 and ftp/ftps 21.
- No reveal API; clipboard copy is main-only and user-initiated. Never ask the user to paste passwords/private keys into chat; point them to the Access Vault form.

## Agent rules

- Do not create files containing secrets (including skills, routines, memory facts, AGENTS.md or scripts).
- Do not attempt to read `<configRoot>/vault/`, `<configRoot>/access-vault/` or `auth.json`.
- If the user asks to "print my key", refuse: explain that Pi Nook keeps it write-only and they can copy it from the vault UI.
- Suggest enabling vault env injection when a CLI/tool needs a token; mention that a new chat is required for new env vars to reach Pi.

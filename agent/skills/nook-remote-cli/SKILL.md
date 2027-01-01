---
name: nook-remote-cli
description: Configure Pi Nook Remote Access adapters and use the local nook CLI, local API and nook MCP bridge. Use when the user asks to control Nook from Telegram, Matrix, Mattermost or WeCom, pair a device, run nook CLI commands, call the loopback API, or connect Nook MCP tools to another client.
always-on: true
license: MIT
---

# Remote Access, local CLI/API and MCP

## Remote Access

Settings → Remote Access (IPC `remote:*`):
- Platforms/adapters: `telegram`, `matrix`, `mattermost`, `wecom`.
- Non-secret per-platform options live in `<configRoot>/remote/config.json`; adapter secrets are stored in the remote vault as write-only entries (`adapter:<platform>:<key>`) — set/clear via the UI (or `remote:adapters:set-secret`/`clear-secret` IPC), never echoed back.
- Pairing flow: create a pairing code in the UI (`remote:pairing:create`), send it from the remote platform, then list/revoke paired devices (`remote:devices:list` / `remote:devices:revoke`). Audit history is available in the UI (`remote:audit:list`).
- Adapters start/stop per platform and test connectivity from the UI; remote prompts run in pooled Pi sessions with the same permissions bridge, sandbox and profile isolation. Remote access should only be enabled while the desktop app is running.
- Agent has no bridge to edit remote config/secrets directly. Guide the user in Settings; do not ask for bot tokens in chat — have them paste into the adapter secret field.

## nook CLI

`bin/nook.mjs` (`nook` bin) talks only to the desktop app's loopback API on `127.0.0.1` using a bearer token from `PI_NOOK_API_URL` + `PI_NOOK_API_TOKEN` or the 0600 connection file `<configRoot>/local-api.json`. The token is never printed.

Commands:
- `nook status`
- `nook sessions`
- `nook inbox [list]`, `nook inbox add <text> [--title] [--kind] [--tags]`, `nook inbox done|archive|delete <id>`
- `nook focus [status|start|pause|resume|finish|stop]`
- `nook routines [list]`, `nook routines run <id>`
- `nook router preview <prompt> [--provider --model --thinking --session --context-tokens --has-images]`
- `nook usage [--session <id>]`
- `nook mcp` (stdio MCP bridge)
- Global flags `--json/-j`, `--help/-h`, `--version/-v`; exit codes 0 ok, 1 request/connection error, 2 usage error.

Use the CLI when the user asks about CLI usage or wants scripted local control; ensure Pi Nook is running for commands that hit the local API.

## Local API and MCP bridge

- The local API listens on 127.0.0.1 only and is intended for the CLI/MCP bridge; do not expose it to the network or print its token.
- `bin/nook-mcp.mjs` (`nook-mcp` bin) is an optional newline-delimited JSON-RPC 2.0 MCP stdio bridge over the same local API. It is not auto-enabled; configure it in the user's MCP client.
- Inside Nook, MCP client management (servers, env masking, trust) is in Settings → Integrations/MCP (IPC `mcp:*`); agent-side MCP tools are named `mcp__<server>__<tool>` and can be policy-controlled with `nook_config permissions.update` (`tools: { "mcp__server__*": "ask" }`).
- LSP servers are configured in Settings → Integrations/LSP; project MCP/LSP configs require project trust.

## Verification

For remote: report what the user's UI shows (status, adapter connected, device listed/revoked). For CLI: show the exact command and expected output fields; never claim a command succeeded unless it ran. Never print API tokens or adapter secrets.

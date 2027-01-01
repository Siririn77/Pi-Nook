---
name: nook-permissions
description: Inspect and update Pi Nook permission rules, tool decisions, bash presets and custom rules, and sandbox settings with nook_config permissions actions. Use when the user asks to allow or deny a tool, reduce approval prompts, configure bash allowlists, or change sandbox behavior.
always-on: true
license: MIT
---

# Permission rules and tool policy

Policies live in `<agentDir>/permissions.json` and hot-reload to running chats. Always use `nook_config` `permissions.get` / `permissions.update`; never edit the JSON directly.

## Inspect

```
nook_config { action: "permissions.get" }
```

Returns current `config` (`mode`, `tools`, `bash`, `sandbox`), sandbox availability and the tool catalog (names, groups, risk, default decision).

## Update

```
nook_config {
  action: "permissions.update",
  permissionMode: "smart",
  tools: { "bash": "ask", "mcp__*": "deny", "todo": "allow" },
  bash: {
    activePresetIds: ["dangerous-deny", "safe-readonly"],
    addCustomRules: [{ match: "^npm\\s+run\\s+test(?:\\s|$)", decision: "allow", note: "project tests" }],
    removeCustomRuleIds: ["custom-rule-old"]
  },
  sandbox: { mode: "workspace-write", network: "off", failClosed: true, extraWritablePaths: ["/abs/path"] }
}
```

Fields:
- `permissionMode` — `always-ask`, `smart` (default), `never-ask`.
- `tools` — map of exact tool name or glob (`*`, `?`, e.g. `mcp__*`) to `allow`, `ask`, `deny`, or `null` to delete a rule. Limit 128 entries.
- `bash.activePresetIds` — subset of existing preset ids (built-in presets include `dangerous-deny`, `safe-readonly`, `dev-toolchain`). Unknown ids are rejected.
- `bash.addCustomRules` — up to 64 total rules. Each: `match` (regex, max 400 chars), `decision` (`allow|ask|deny`), optional `id`, optional `note` (max 240). `allow` rules are validated against dangerous commands, wildcard-only and bare-executable patterns — broad allow rules are rejected. Use `ask` or `deny` for broad patterns.
- `bash.removeCustomRuleIds` — ids to delete; unknown id returns `ENOENT`.
- `sandbox` — `mode` (`off|read-only|workspace-write`), `network` (`off|on`), `failClosed` boolean, `extraWritablePaths` (absolute, normalized, max 32, no `..`).
- `reset: true` — restore defaults (cannot be combined with other fields).

## Safety rules

- Read first; propose the smallest change that satisfies the request. Prefer specific tool/command rules over global mode changes.
- Never switch to `never-ask`, remove `deny` rules, enable sandbox network, or widen writable paths unless the user explicitly asks and understands the consequence. Explain the impact before applying.
- Ask/Plan read-only hard blocks, delegation guards, sandbox read-only write blocks and project trust are enforced outside this config; tool rules cannot override them.
- `nook_config` itself is catalogued as `Configuration / write / ask`; in `smart` mode it requires approval. Keep that unless the user explicitly asks otherwise.
- Session approvals ("Allow for session" / "Always allow tool") are separate from saved rules; don't promise they persist unless saved as rules.

## Verification

Call `permissions.get` after updating, confirm the specific rule/mode/sandbox values, and state that changes apply live (`permissions:changed` broadcast). For a quick sanity check, ask for the intended command/tool and inspect the returned mode/rules; do not disable safeguards to "test".

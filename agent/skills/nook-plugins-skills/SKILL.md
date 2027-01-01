---
name: nook-plugins-skills
description: Create, install, toggle and remove Pi Nook skills and manage local plugins with nook_config skills actions and the plugins tool. Use when the user wants a new reusable skill, a skill for this project, a plugin bundle with skills or prompt commands, or to enable/disable existing skills.
always-on: true
license: MIT
---

# Plugins and skills

Two mechanisms:
- **Skills** are instructions in a `SKILL.md` (YAML frontmatter `name`/`description` + markdown body). Pi advertises name/description/location and loads the body when the task matches (or via `/skill:<name>`).
- **Plugins** are global validated bundles of data-only skills + prompt-template commands, optionally with a local-code extension entry. Use the `plugins` tool.

## Built-in Nook skills

Bundled skills live in the app (`agent/skills` in dev, `resources/pi-skills` packaged). Customization skills (`nook-*`) are **always on**: always discovered, enabled and trusted, cannot be toggled or removed. Base general work skills (exploration, debugging, testing, review, etc.) are bundled and enabled by default; they can be toggled in Skills or via `nook_config skills.toggle`. Built-in skills are passed to every embedded Pi run via `--skill`; disabling a base built-in skill stops Pi from receiving it.

## Skills with `nook_config`

- `skills.list` — returns workspace, `projectTrusted`, sources and entries (`name`, `description`, `path`, `source`, `scope`, `enabled`, `alwaysOn`, status, warnings).
- `skills.create` — fields: `skillScope` (`user` default or `project`), `skillName`, `skillDescription`, `skillBody`, optional `skillOverwrite`.
  - `user` scope writes `<agentDir>/skills/<name>/SKILL.md` (global for the active profile).
  - `project` scope writes `<workspace>/.pi/skills/<name>/SKILL.md`; the project must be trusted first (`Project is not trusted` otherwise) and stays project-scoped.
  - Name rules: lowercase letters, digits and single hyphens, max 64 chars. Always-on built-in names are reserved. Description max 1024 chars (whitespace collapsed to one line). Body max 256 KB.
  - Creating/toggling shows the change in Skills UI; start a **new chat** so Pi spawns with the updated `--skill` list.
- `skills.toggle` — `skillPath` from `skills.list`, `enabled: true|false`. Always-on skills are rejected; package skills are read-only; base built-ins and user/project skills can be toggled (saved as `-path` patterns in `<agentDir>/settings.json`).
- `skills.remove` — `skillPath`, `confirm: true`. Deletes only managed user (`<agentDir>/skills`) or project (`.pi/skills`) entries; refuses built-in, package, settings, `~/.agents` and `.agents` sources, symlink escapes and always-on skills. Explain the deletion and get explicit user agreement before passing `confirm: true`.

### Writing a good skill

1. Frontmatter: `name` matches the slug; `description` says both what it does and when to use it (routing matters — avoid "Helps with X").
2. Body: concrete steps, exact commands/tools, constraints and verification. Keep it concise and actionable; point to references using paths relative to the skill directory (resolve against the parent of `SKILL.md`).
3. For skills that need bundled scripts/references/assets, create the directory with `skills.create` first, then add files with `write`/`edit` inside that skill directory only. Never place secrets in skills.
4. Customization skills are always-on and cannot be created with `always-on` via the tool; `nook_config` writes portable plain skills. If the user needs a project convention, prefer project scope and explain trust.

## Plugins with the `plugins` tool

Actions: `list`, `get`, `templates`, `create`, `update`, `delete`, `enable`, `disable`, `import`, `export`.

- Templates: `empty`, `skill-pack`, `slash-commands`, `extension-tool`.
- Manifest: `id`, `name`, `version`, `description`, `author`, `tags`, `skills` (relative `.md` paths), `commands` ([{ name, description?, prompt }]), optional `entry` (relative `.ts`/`.mjs`/`.js`), `files` map of relative paths to UTF-8 text.
- Plugins are disabled by default; create/update/import never enable them. Mutations report `restartRequired: true` because running chats keep their startup flags.
- Skills and prompt commands are data-only. A plugin with `entry` runs local code in the Pi runtime and is **not OS-sandboxed**; before enabling it (or adding an entry to an enabled plugin) show the user the warning and pass `confirmExtension: true` only after explicit agreement.
- Import accepts an exported bundle JSON string, `{ plugins: [...] }`, an array or a single plugin object; `overwrite` defaults to false. Export returns a JSON bundle.
- Never write plugin files directly; the bridge validates ids, paths, sizes and file references.

## Verification

After creating a skill, call `skills.list` and confirm the entry is `status: "ok"` and `enabled: true`; report its exact path and scope. After plugins changes, call `plugins list`/`get` and state restart requirements honestly.

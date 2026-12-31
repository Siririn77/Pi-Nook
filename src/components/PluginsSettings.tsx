import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  IconAlertTriangle,
  IconDownload,
  IconEdit,
  IconPlus,
  IconPuzzle,
  IconRefresh,
  IconShieldExclamation,
  IconTrash,
  IconUpload,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import type {
  PluginGetResult,
  PluginRecord,
  PluginSaveInput,
  PluginTemplate,
} from "../types";
import { PLUGIN_WARNING_TEXT } from "../lib/plugin-spec";

interface SkillDraft {
  path: string;
  content: string;
}

interface CommandDraft {
  name: string;
  description: string;
  prompt: string;
}

interface PluginDraft {
  id?: string;
  templateId?: string;
  name: string;
  version: string;
  description: string;
  author: string;
  tags: string;
  skills: SkillDraft[];
  commands: CommandDraft[];
  entryPath: string;
  entryContent: string;
}

interface ImportSummary {
  imported: { id: string; name: string }[];
  skipped: { id?: string; name?: string; reason: string }[];
  error?: string;
}

const MAX_IMPORT_BYTES = 1024 * 1024;

function blankDraft(): PluginDraft {
  return {
    name: "My plugin",
    version: "1.0.0",
    description: "",
    author: "",
    tags: "",
    skills: [],
    commands: [],
    entryPath: "",
    entryContent: "",
  };
}

function draftFromTemplate(template: PluginTemplate): PluginDraft {
  const manifest = template.manifest;
  const skills = (manifest.skills || []).map((path) => ({
    path,
    content: template.files[path] ?? "",
  }));
  const commands = (manifest.commands || []).map((command) => ({
    name: command.name,
    description: command.description || "",
    prompt: command.prompt || "",
  }));
  const entryPath = manifest.entry || "";
  return {
    templateId: template.id,
    name: manifest.name || template.name,
    version: manifest.version || "1.0.0",
    description: manifest.description || "",
    author: manifest.author || "",
    tags: (manifest.tags || []).join(", "),
    skills,
    commands,
    entryPath,
    entryContent: entryPath ? template.files[entryPath] ?? "" : "",
  };
}

function draftFromRecord(record: PluginRecord, files: Record<string, string>): PluginDraft {
  const skills = (record.skills || []).map((path) => ({
    path,
    content: files[path] ?? "",
  }));
  const commands = (record.commands || []).map((command) => ({
    name: command.name,
    description: command.description || "",
    prompt: command.prompt || "",
  }));
  const entryPath = record.entry || "";
  return {
    id: record.id,
    name: record.name,
    version: record.version || "1.0.0",
    description: record.description || "",
    author: record.author || "",
    tags: (record.tags || []).join(", "),
    skills,
    commands,
    entryPath,
    entryContent: entryPath ? files[entryPath] ?? "" : "",
  };
}

function parseTags(value: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value.split(",")) {
    const tag = item.trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

function buildFileMap(draft: PluginDraft, skills: SkillDraft[], entryPath: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const skill of skills) {
    const path = skill.path.trim();
    if (path) files[path] = skill.content;
  }
  if (entryPath) files[entryPath] = draft.entryContent;
  return files;
}

function downloadJson(filename: string, json: string): void {
  try {
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 500);
  } catch {
    // Download is best-effort (headless evals may not support blob downloads).
  }
}

export function PluginsSettings() {
  const plugins = useApp((s) => s.plugins);
  const enabledPlugins = useApp((s) => s.enabledPlugins);
  const pluginTemplates = useApp((s) => s.pluginTemplates);
  const refreshPlugins = useApp((s) => s.refreshPlugins);
  const getPlugin = useApp((s) => s.getPlugin);
  const savePlugin = useApp((s) => s.savePlugin);
  const deletePlugin = useApp((s) => s.deletePlugin);
  const setPluginEnabled = useApp((s) => s.setPluginEnabled);
  const importPlugins = useApp((s) => s.importPlugins);
  const exportPlugins = useApp((s) => s.exportPlugins);
  const loadPluginTemplates = useApp((s) => s.loadPluginTemplates);
  const pushToast = useApp((s) => s.pushToast);
  const reloadApp = useApp((s) => s.reloadApp);

  const [draft, setDraft] = useState<PluginDraft | null>(null);
  const [editorError, setEditorError] = useState("");
  const [sectionError, setSectionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [restartNotice, setRestartNotice] = useState(false);
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null);
  const [confirmPlugin, setConfirmPlugin] = useState<PluginRecord | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const confirmReturnRef = useRef<HTMLElement | null>(null);

  const templates = useMemo(() => pluginTemplates || [], [pluginTemplates]);

  useEffect(() => {
    void refreshPlugins();
    if (templates.length === 0) void loadPluginTemplates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!confirmPlugin) return;
    const timer = window.setTimeout(() => cancelRef.current?.focus(), 0);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setConfirmPlugin(null);
      const target = confirmReturnRef.current;
      if (target && target.isConnected) target.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [confirmPlugin]);

  const enabledCount = useMemo(
    () => plugins.filter((plugin) => plugin.enabled || enabledPlugins.includes(plugin.id)).length,
    [plugins, enabledPlugins],
  );

  const startNewWithTemplate = (template?: PluginTemplate | null) => {
    setEditorError("");
    setSectionError("");
    setImportSummary(null);
    setDraft(template ? draftFromTemplate(template) : templates.length > 0 ? draftFromTemplate(templates[0]) : blankDraft());
  };

  const startNew = () => {
    const empty = templates.find((template) => template.id === "empty") || templates[0] || null;
    startNewWithTemplate(empty);
  };

  const closeEditor = () => {
    if (busy) return;
    setDraft(null);
    setEditorError("");
  };

  const startEdit = async (plugin: PluginRecord) => {
    if (busy) return;
    setSectionError("");
    setEditorError("");
    setImportSummary(null);
    const result: PluginGetResult | null = await getPlugin(plugin.id);
    if (!result) {
      setSectionError(useApp.getState().pluginError || `Could not load plugin "${plugin.name}".`);
      return;
    }
    setDraft(draftFromRecord(result.plugin, result.files));
  };

  const patchDraft = (patch: Partial<PluginDraft>) => {
    setDraft((previous) => (previous ? { ...previous, ...patch } : previous));
  };

  const updateSkill = (index: number, patch: Partial<SkillDraft>) => {
    setDraft((previous) => {
      if (!previous) return previous;
      const skills = previous.skills.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item));
      return { ...previous, skills };
    });
  };

  const addSkill = () => {
    setDraft((previous) => {
      if (!previous) return previous;
      const nextIndex = previous.skills.length + 1;
      let path = `skills/skill-${nextIndex}.md`;
      const used = new Set(previous.skills.map((item) => item.path.trim()));
      let suffix = nextIndex;
      while (used.has(path)) {
        suffix += 1;
        path = `skills/skill-${suffix}.md`;
      }
      return { ...previous, skills: [...previous.skills, { path, content: "" }] };
    });
  };

  const removeSkill = (index: number) => {
    setDraft((previous) => {
      if (!previous) return previous;
      return { ...previous, skills: previous.skills.filter((_, itemIndex) => itemIndex !== index) };
    });
  };

  const updateCommand = (index: number, patch: Partial<CommandDraft>) => {
    setDraft((previous) => {
      if (!previous) return previous;
      const commands = previous.commands.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item));
      return { ...previous, commands };
    });
  };

  const addCommand = () => {
    setDraft((previous) => {
      if (!previous) return previous;
      const nextIndex = previous.commands.length + 1;
      let name = `command-${nextIndex}`;
      const used = new Set(previous.commands.map((item) => item.name.trim()));
      let suffix = nextIndex;
      while (used.has(name)) {
        suffix += 1;
        name = `command-${suffix}`;
      }
      return { ...previous, commands: [...previous.commands, { name, description: "", prompt: "" }] };
    });
  };

  const removeCommand = (index: number) => {
    setDraft((previous) => {
      if (!previous) return previous;
      return { ...previous, commands: previous.commands.filter((_, itemIndex) => itemIndex !== index) };
    });
  };

  const addEntry = () => {
    setDraft((previous) =>
      previous ? { ...previous, entryPath: previous.entryPath.trim() || "index.ts" } : previous,
    );
  };

  const removeEntry = () => {
    setDraft((previous) => (previous ? { ...previous, entryPath: "", entryContent: "" } : previous));
  };

  const saveEditor = async () => {
    if (!draft || busy) return;
    if (!draft.name.trim()) {
      setEditorError("Plugin name is required.");
      return;
    }
    setBusy(true);
    setEditorError("");
    const skills = draft.skills.filter((skill) => skill.path.trim() || skill.content.trim());
    const skillPaths = skills.map((skill) => skill.path.trim()).filter(Boolean);
    const commands = draft.commands
      .filter((command) => command.name.trim() || command.description.trim() || command.prompt.trim())
      .map((command) => ({
        name: command.name.trim(),
        description: command.description.trim(),
        prompt: command.prompt,
      }));
    const entryPath = draft.entryPath.trim();
    const tags = parseTags(draft.tags);
    const files = buildFileMap(draft, skills, entryPath);
    const payload: PluginSaveInput = {
      schema: 1,
      ...(draft.id ? { id: draft.id } : {}),
      name: draft.name.trim(),
      version: draft.version.trim() || "1.0.0",
      description: draft.description.trim(),
      ...(draft.author.trim() ? { author: draft.author.trim() } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      ...(skillPaths.length > 0 ? { skills: skillPaths } : {}),
      ...(commands.length > 0 ? { commands } : {}),
      ...(entryPath ? { entry: entryPath } : {}),
      files,
    };
    const result = await savePlugin(payload);
    setBusy(false);
    if (!result) {
      setEditorError(useApp.getState().pluginError || "Could not save plugin.");
      return;
    }
    setDraft(draftFromRecord(result.plugin, files));
    if (result.restartRequired) setRestartNotice(true);
    pushToast(
      `Plugin "${result.plugin.name}" ${result.created ? "created" : "saved"} — changes load on the next Pi session or after Reload app`,
      "info",
    );
  };

  const togglePlugin = async (plugin: PluginRecord) => {
    if (busy) return;
    setSectionError("");
    const enabled = Boolean(plugin.enabled) || enabledPlugins.includes(plugin.id);
    if (enabled) {
      setBusy(true);
      const result = await setPluginEnabled(plugin.id, false);
      setBusy(false);
      if (!result) {
        setSectionError(useApp.getState().pluginError || `Could not disable plugin "${plugin.name}".`);
        return;
      }
      if (result.restartRequired) setRestartNotice(true);
      pushToast(`Plugin "${plugin.name}" disabled — changes load on the next Pi session or after Reload app`, "info");
      return;
    }
    if (plugin.runsCode || plugin.hasEntry) {
      confirmReturnRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setConfirmPlugin(plugin);
      return;
    }
    setBusy(true);
    const result = await setPluginEnabled(plugin.id, true);
    setBusy(false);
    if (!result) {
      setSectionError(useApp.getState().pluginError || `Could not enable plugin "${plugin.name}".`);
      return;
    }
    if (result.restartRequired) setRestartNotice(true);
    pushToast(`Plugin "${plugin.name}" enabled — changes load on the next Pi session or after Reload app`, "info");
  };

  const cancelConfirm = () => {
    setConfirmPlugin(null);
    const target = confirmReturnRef.current;
    if (target && target.isConnected) target.focus();
  };

  const confirmEnableCode = async () => {
    if (!confirmPlugin || busy) return;
    const plugin = confirmPlugin;
    setBusy(true);
    setSectionError("");
    const result = await setPluginEnabled(plugin.id, true, true);
    setBusy(false);
    setConfirmPlugin(null);
    const target = confirmReturnRef.current;
    if (target && target.isConnected) target.focus();
    if (!result) {
      setSectionError(useApp.getState().pluginError || `Could not enable plugin "${plugin.name}".`);
      return;
    }
    if (result.restartRequired) setRestartNotice(true);
    pushToast(`Code plugin "${plugin.name}" enabled — changes load on the next Pi session or after Reload app`, "info");
  };

  const onConfirmKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const nodes = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.getClientRects().length > 0);
    if (nodes.length === 0) {
      event.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  const removePlugin = async (plugin: PluginRecord) => {
    if (busy) return;
    const confirmed =
      typeof window.confirm === "function"
        ? window.confirm(
            `Delete plugin "${plugin.name}"? This removes its plugin.json, skill files and extension entry from disk. This cannot be undone.`,
          )
        : true;
    if (!confirmed) return;
    setSectionError("");
    setBusy(true);
    const result = await deletePlugin(plugin.id);
    setBusy(false);
    if (!result) {
      setSectionError(useApp.getState().pluginError || `Could not delete plugin "${plugin.name}".`);
      return;
    }
    if (result.deleted) {
      if (result.restartRequired) setRestartNotice(true);
      pushToast(`Plugin "${plugin.name}" deleted — restart Pi Nook or start a new session to unload it`, "info");
    }
    if (draft?.id === plugin.id) {
      setDraft(null);
      setEditorError("");
    }
  };

  const exportSelection = async (ids?: string[]) => {
    if (busy) return;
    setSectionError("");
    const result = await exportPlugins(ids && ids.length > 0 ? { ids } : undefined);
    if (!result) {
      setSectionError(useApp.getState().pluginError || "Could not export plugins.");
      return;
    }
    const filename = ids && ids.length === 1 ? `pi-nook-plugin-${ids[0]}.json` : "pi-nook-plugins.json";
    downloadJson(filename, result.json);
    pushToast(`Exported ${result.count} plugin${result.count === 1 ? "" : "s"}`, "info");
  };

  const importFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setSectionError("");
    setEditorError("");
    if (file.size > MAX_IMPORT_BYTES) {
      const message = "Import file is too large (max 1 MB).";
      setImportSummary({ imported: [], skipped: [], error: message });
      pushToast(message, "error");
      return;
    }
    let text = "";
    try {
      text = await file.text();
    } catch {
      pushToast("Could not read the selected file", "error");
      return;
    }
    setBusy(true);
    const result = await importPlugins({ json: text, overwrite: false });
    setBusy(false);
    if (!result) {
      setSectionError(useApp.getState().pluginError || "Could not import plugins.");
      return;
    }
    setImportSummary({
      imported: result.imported.map((plugin) => ({ id: plugin.id, name: plugin.name })),
      skipped: result.skipped.map((item) => ({ id: item.id, name: item.name, reason: item.reason })),
    });
    if (result.imported.length === 0) {
      pushToast(`No plugins imported${result.skipped.length > 0 ? ` · ${result.skipped.length} skipped` : ""}`, "warning");
      return;
    }
    if (result.restartRequired) setRestartNotice(true);
    pushToast(
      `Imported ${result.imported.length} plugin${result.imported.length === 1 ? "" : "s"}${
        result.skipped.length > 0 ? ` · ${result.skipped.length} skipped` : ""
      } — disabled by default; restart Pi Nook or start a new session to load changes`,
      result.skipped.length > 0 ? "warning" : "info",
    );
  };

  const renderEditor = () => {
    if (!draft) return null;
    const hasEntry = Boolean(draft.entryPath.trim());
    return (
      <div className="plugin-editor" data-testid="plugin-editor" data-plugin-editor-id={draft.id || ""}>
        <div className="plugin-editor-head">
          <div>
            <div className="plugin-editor-title">{draft.id ? "Edit plugin" : "New plugin"}</div>
            <div className="plugin-editor-sub">
              {draft.id
                ? `ID: ${draft.id} · Plugins stay disabled until you enable them.`
                : "Choose a template, adjust the manifest and save. New plugins are disabled by default."}
            </div>
          </div>
          <div className="plugin-editor-head-actions">
            <button
              type="button"
              className="btn btn-ghost btn-small plugin-editor-cancel"
              onClick={closeEditor}
              disabled={busy}
            >
              Close
            </button>
            <button
              type="button"
              className="btn btn-primary btn-small plugin-editor-save"
              onClick={() => void saveEditor()}
              disabled={busy || !draft.name.trim()}
            >
              {busy ? "Saving…" : draft.id ? "Save changes" : "Create plugin"}
            </button>
          </div>
        </div>

        {editorError ? (
          <div className="plugin-editor-error" role="alert">
            {editorError}
          </div>
        ) : null}

        {!draft.id ? (
          <div className="plugin-template-picker">
            <div className="plugin-subhead">Template</div>
            {templates.length > 0 ? (
              <div className="plugin-template-grid" role="group" aria-label="Plugin templates">
                {templates.map((template) => {
                  const selected = draft.templateId === template.id;
                  return (
                    <button
                      key={template.id}
                      type="button"
                      className={`plugin-template-card ${selected ? "is-selected" : ""}`}
                      data-template-id={template.id}
                      aria-pressed={selected}
                      onClick={() => {
                        setEditorError("");
                        setDraft(draftFromTemplate(template));
                      }}
                    >
                      <span className="plugin-template-top">
                        <span className="plugin-template-name">{template.name}</span>
                        {template.runsCode ? <span className="plugin-pill plugin-pill-code">Runs code</span> : null}
                      </span>
                      <span className="plugin-template-desc">{template.description}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="plugin-empty-small">Templates are loading…</div>
            )}
          </div>
        ) : null}

        <div className="plugin-form-grid">
          <label className="plugin-field">
            <span>Name</span>
            <input
              className="text-input plugin-field-name"
              value={draft.name}
              aria-label="Plugin name"
              maxLength={60}
              onChange={(event) => patchDraft({ name: event.target.value })}
            />
          </label>
          <label className="plugin-field">
            <span>Version</span>
            <input
              className="text-input plugin-field-version"
              value={draft.version}
              aria-label="Plugin version"
              maxLength={20}
              onChange={(event) => patchDraft({ version: event.target.value })}
            />
          </label>
          <label className="plugin-field plugin-field-wide">
            <span>Description</span>
            <input
              className="text-input plugin-field-description"
              value={draft.description}
              aria-label="Plugin description"
              maxLength={400}
              placeholder="What does this plugin add?"
              onChange={(event) => patchDraft({ description: event.target.value })}
            />
          </label>
          <label className="plugin-field">
            <span>Author</span>
            <input
              className="text-input plugin-field-author"
              value={draft.author}
              aria-label="Plugin author"
              maxLength={80}
              placeholder="Optional"
              onChange={(event) => patchDraft({ author: event.target.value })}
            />
          </label>
          <label className="plugin-field">
            <span>Tags</span>
            <input
              className="text-input plugin-field-tags"
              value={draft.tags}
              aria-label="Plugin tags"
              placeholder="comma, separated"
              onChange={(event) => patchDraft({ tags: event.target.value })}
            />
          </label>
        </div>

        <div className="plugin-editor-block">
          <div className="plugin-editor-block-head">
            <div>
              <div className="plugin-subhead">Skills</div>
              <div className="plugin-hint">Data-only Markdown files (relative .md paths).</div>
            </div>
            <button type="button" className="btn btn-ghost btn-small plugin-add-skill" onClick={addSkill}>
              <IconPlus size={13} /> Add skill
            </button>
          </div>
          {draft.skills.length === 0 ? (
            <div className="plugin-empty-small">No skills yet.</div>
          ) : (
            draft.skills.map((skill, index) => (
              <div className="plugin-skill-row" key={index}>
                <div className="plugin-row-top">
                  <input
                    className="text-input plugin-skill-path"
                    aria-label={`Skill path ${index + 1}`}
                    placeholder="skills/example.md"
                    value={skill.path}
                    onChange={(event) => updateSkill(index, { path: event.target.value })}
                  />
                  <button
                    type="button"
                    className="icon-btn plugin-remove-row"
                    aria-label={`Remove skill ${index + 1}`}
                    title="Remove skill"
                    onClick={() => removeSkill(index)}
                  >
                    <IconTrash size={14} />
                  </button>
                </div>
                <textarea
                  className="text-area plugin-skill-content"
                  aria-label={`Skill content ${index + 1}`}
                  rows={4}
                  placeholder="# Skill markdown"
                  value={skill.content}
                  onChange={(event) => updateSkill(index, { content: event.target.value })}
                />
              </div>
            ))
          )}
        </div>

        <div className="plugin-editor-block">
          <div className="plugin-editor-block-head">
            <div>
              <div className="plugin-subhead">Slash commands</div>
              <div className="plugin-hint">Prompt templates exposed as /plugin__command in Pi.</div>
            </div>
            <button type="button" className="btn btn-ghost btn-small plugin-add-command" onClick={addCommand}>
              <IconPlus size={13} /> Add command
            </button>
          </div>
          {draft.commands.length === 0 ? (
            <div className="plugin-empty-small">No commands yet.</div>
          ) : (
            draft.commands.map((command, index) => (
              <div className="plugin-command-row" key={index}>
                <div className="plugin-row-top">
                  <input
                    className="text-input plugin-command-name"
                    aria-label={`Command name ${index + 1}`}
                    placeholder="hello"
                    value={command.name}
                    onChange={(event) => updateCommand(index, { name: event.target.value })}
                  />
                  <button
                    type="button"
                    className="icon-btn plugin-remove-row"
                    aria-label={`Remove command ${index + 1}`}
                    title="Remove command"
                    onClick={() => removeCommand(index)}
                  >
                    <IconTrash size={14} />
                  </button>
                </div>
                <input
                  className="text-input plugin-command-description"
                  aria-label={`Command description ${index + 1}`}
                  placeholder="Description (optional)"
                  value={command.description}
                  onChange={(event) => updateCommand(index, { description: event.target.value })}
                />
                <textarea
                  className="text-area plugin-command-prompt"
                  aria-label={`Command prompt ${index + 1}`}
                  rows={3}
                  placeholder="Prompt template sent by the command"
                  value={command.prompt}
                  onChange={(event) => updateCommand(index, { prompt: event.target.value })}
                />
              </div>
            ))
          )}
        </div>

        <div className="plugin-editor-block">
          <div className="plugin-editor-block-head">
            <div>
              <div className="plugin-subhead">Extension entry (optional)</div>
              <div className="plugin-hint">Relative .ts/.mjs/.js path. Extension code runs inside the Pi runtime.</div>
            </div>
            {hasEntry || draft.entryContent ? (
              <button type="button" className="btn btn-ghost btn-small plugin-remove-entry" onClick={removeEntry}>
                Remove entry
              </button>
            ) : (
              <button type="button" className="btn btn-ghost btn-small plugin-add-entry" onClick={addEntry}>
                <IconPlus size={13} /> Add entry
              </button>
            )}
          </div>
          {hasEntry || draft.entryContent ? (
            <>
              <input
                className="text-input plugin-entry-path"
                aria-label="Extension entry path"
                placeholder="index.ts"
                value={draft.entryPath}
                onChange={(event) => patchDraft({ entryPath: event.target.value })}
              />
              <textarea
                className="text-area plugin-entry-content"
                aria-label="Extension entry content"
                rows={6}
                placeholder="// Extension entry code"
                value={draft.entryContent}
                onChange={(event) => patchDraft({ entryContent: event.target.value })}
              />
              {hasEntry ? (
                <div className="plugin-code-warning" role="note">
                  <IconAlertTriangle size={15} />
                  <div>
                    <strong>Runs local code</strong>
                    <span>{PLUGIN_WARNING_TEXT}</span>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <div className="plugin-empty-small">
              No extension entry. This plugin is data-only (skills and prompt commands).
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <section
      className="settings-section plugins-section"
      data-testid="plugins-settings"
      data-settings-section="plugins"
      aria-labelledby="plugins-section-title"
      tabIndex={-1}
    >
      <div className="plugins-head">
        <div className="plugins-head-main">
          <div className="settings-section-title plugins-title" id="plugins-section-title">
            Plugins
          </div>
          <div className="plugins-subtitle">
            Local add-ons stored globally under your Pi Nook config: data-only skills and slash commands, or trusted
            extension code. Plugins stay disabled until you enable them.
          </div>
        </div>
        <span className="plugin-pill plugin-count" data-plugins-count title="Enabled plugins / total plugins">
          {enabledCount}/{plugins.length}
        </span>
      </div>

      <div className="plugins-actions">
        <button type="button" className="btn btn-ghost btn-small plugins-new-btn" onClick={startNew}>
          <IconPlus size={14} /> New plugin
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-small plugins-import-btn"
          onClick={() => fileRef.current?.click()}
          disabled={busy}
        >
          <IconUpload size={14} /> Import
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          className="plugins-file-input"
          onChange={importFile}
          aria-label="Import plugins JSON"
        />
        <button
          type="button"
          className="btn btn-ghost btn-small plugins-export-btn"
          onClick={() => void exportSelection()}
          disabled={plugins.length === 0 || busy}
        >
          <IconDownload size={14} /> Export
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-small plugins-reload-btn"
          onClick={() => {
            setSectionError("");
            void refreshPlugins();
          }}
        >
          <IconRefresh size={14} /> Reload
        </button>
      </div>

      {restartNotice ? (
        <div className="plugins-restart-notice" role="status">
          <span>Changes apply on the next Pi session. Reload app to load them now.</span>
          <button type="button" className="btn btn-ghost btn-small plugins-reload-app-btn" onClick={() => void reloadApp()}>
            <IconRefresh size={13} /> Reload app
          </button>
        </div>
      ) : null}

      {sectionError ? (
        <div className="plugins-error" role="alert">
          {sectionError}
        </div>
      ) : null}

      {importSummary ? (
        <div className="plugins-import-summary" role="status">
          {importSummary.error ? (
            <span>{importSummary.error}</span>
          ) : (
            <>
              <strong>
                Imported {importSummary.imported.length} · Skipped {importSummary.skipped.length}
              </strong>
              {importSummary.imported.length > 0 ? (
                <span>
                  {" "}
                  · {importSummary.imported.map((plugin) => plugin.name || plugin.id).join(", ")} (disabled by default)
                </span>
              ) : null}
              {importSummary.skipped.length > 0 ? (
                <span>
                  {" "}
                  · {importSummary.skipped
                    .map((item) => `${item.name || item.id || "plugin"}: ${item.reason}`)
                    .join("; ")}
                </span>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {renderEditor()}

      {plugins.length === 0 ? (
        !draft ? (
          <div className="plugins-empty">
            <div className="plugins-empty-icon">
              <IconPuzzle size={22} />
            </div>
            <div className="plugins-empty-title">No local plugins yet</div>
            <div className="plugins-empty-desc">
              Start from a template or import a JSON bundle. Plugins are stored globally and stay disabled until you
              enable them.
            </div>
            <div className="plugins-empty-actions">
              <button type="button" className="btn btn-primary btn-small plugins-empty-new" onClick={startNew}>
                <IconPlus size={14} /> New plugin
              </button>
              {templates.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  className="plugin-template-chip"
                  data-template-id={template.id}
                  onClick={() => startNewWithTemplate(template)}
                >
                  {template.name}
                  {template.runsCode ? " · runs code" : ""}
                </button>
              ))}
            </div>
          </div>
        ) : null
      ) : (
        <div className="plugins-list" role="list" aria-label="Installed plugins">
          {plugins.map((plugin) => {
            const enabled = Boolean(plugin.enabled) || enabledPlugins.includes(plugin.id);
            const skillCount = plugin.skills?.length || 0;
            const commandCount = plugin.commands?.length || 0;
            return (
              <article
                key={plugin.id}
                className={`plugin-card ${enabled ? "is-enabled" : "is-disabled"} ${plugin.runsCode ? "is-code" : ""}`}
                data-plugin-id={plugin.id}
                data-plugin-enabled={enabled ? "true" : "false"}
                role="listitem"
              >
                <div className="plugin-card-main">
                  <div className="plugin-card-top">
                    <div className="plugin-card-title-wrap">
                      <span className="plugin-card-name">{plugin.name}</span>
                      <span className="plugin-card-version">v{plugin.version}</span>
                    </div>
                    <div className="plugin-card-pills">
                      <span className={`plugin-pill ${enabled ? "plugin-pill-enabled" : "plugin-pill-disabled"}`}>
                        {enabled ? "Enabled" : "Disabled"}
                      </span>
                      {plugin.runsCode ? (
                        <span className="plugin-pill plugin-pill-code" title={plugin.warning || PLUGIN_WARNING_TEXT}>
                          <IconAlertTriangle size={11} /> Runs code
                        </span>
                      ) : null}
                    </div>
                  </div>
                  {plugin.description ? <p className="plugin-card-desc">{plugin.description}</p> : null}
                  <div className="plugin-card-meta">
                    <span className="plugin-meta-item plugin-meta-id">{plugin.id}</span>
                    {plugin.author ? <span className="plugin-meta-item">by {plugin.author}</span> : null}
                    <span className="plugin-meta-item">
                      {skillCount} skill{skillCount === 1 ? "" : "s"}
                    </span>
                    <span className="plugin-meta-item">
                      {commandCount} command{commandCount === 1 ? "" : "s"}
                    </span>
                    {plugin.entry ? <span className="plugin-meta-item plugin-meta-entry">{plugin.entry}</span> : null}
                  </div>
                  {plugin.tags && plugin.tags.length > 0 ? (
                    <div className="plugin-card-tags">
                      {plugin.tags.map((tag) => (
                        <span className="plugin-tag" key={tag}>
                          {tag}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="plugin-card-actions">
                  <button
                    type="button"
                    className={`btn btn-small ${enabled ? "btn-ghost" : "btn-primary"} plugin-toggle-btn`}
                    onClick={() => void togglePlugin(plugin)}
                    disabled={busy}
                    aria-label={`${enabled ? "Disable" : "Enable"} plugin ${plugin.name}`}
                  >
                    {enabled ? "Disable" : "Enable"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small plugin-edit-btn"
                    onClick={() => void startEdit(plugin)}
                    disabled={busy}
                    aria-label={`Edit plugin ${plugin.name}`}
                  >
                    <IconEdit size={13} /> Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small plugin-export-item-btn"
                    onClick={() => void exportSelection([plugin.id])}
                    disabled={busy}
                    aria-label={`Export plugin ${plugin.name}`}
                  >
                    <IconDownload size={13} /> Export
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small plugin-delete-btn"
                    onClick={() => void removePlugin(plugin)}
                    disabled={busy}
                    aria-label={`Delete plugin ${plugin.name}`}
                  >
                    <IconTrash size={13} /> Delete
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {confirmPlugin
        ? createPortal(
            <div
              className="plugin-confirm-overlay"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) cancelConfirm();
              }}
            >
              <div
                ref={dialogRef}
                className="plugin-confirm-dialog"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="plugin-confirm-title"
                aria-describedby="plugin-confirm-desc"
                onKeyDown={onConfirmKeyDown}
              >
                <div className="plugin-confirm-head">
                  <IconShieldExclamation size={20} />
                  <div className="plugin-confirm-title" id="plugin-confirm-title">
                    Enable code plugin “{confirmPlugin.name}”?
                  </div>
                </div>
                <p className="plugin-confirm-warning" id="plugin-confirm-desc">
                  {confirmPlugin.warning || PLUGIN_WARNING_TEXT}
                </p>
                <p className="plugin-confirm-note">
                  The plugin stays disabled unless you explicitly confirm. Changes load on the next Pi session or after
                  Reload app.
                </p>
                <div className="plugin-confirm-actions">
                  <button
                    ref={cancelRef}
                    type="button"
                    className="btn btn-ghost plugin-confirm-cancel"
                    onClick={cancelConfirm}
                    disabled={busy}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger plugin-confirm-enable"
                    onClick={() => void confirmEnableCode()}
                    disabled={busy}
                  >
                    Enable local code plugin
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}

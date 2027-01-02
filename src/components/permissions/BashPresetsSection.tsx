import React, { useEffect, useMemo, useState } from "react";
import { IconCopy, IconFlask, IconPlus, IconTrash } from "@tabler/icons-react";
import { useApp } from "../../state/store";
import type {
  PermissionBashPreset,
  PermissionBashRule,
  PermissionTestResult,
  PermissionsConfig,
  ToolDecision,
} from "../../types";
import type { ConfigUpdater } from "../PermissionsSettings";
import { TOOL_DECISIONS, newId, normalizeConfig, validateConfig } from "./model";
import { HarnessSelect } from "../HarnessSelect";
import { isComposingEvent } from "../../lib/keyboard";

function uniquePresetName(base: string, existing: PermissionBashPreset[]): string {
  const names = new Set(existing.map((preset) => preset.name.trim().toLowerCase()));
  const stem = base.trim() || "Preset";
  if (!names.has(stem.toLowerCase())) return stem;
  let index = 2;
  while (names.has(`${stem} ${index}`.toLowerCase())) index += 1;
  return `${stem} ${index}`;
}

function RuleRow({
  rule,
  error,
  onChange,
  onRemove,
}: {
  rule: PermissionBashRule;
  error?: string;
  onChange: (patch: Partial<PermissionBashRule>) => void;
  onRemove: () => void;
}) {
  return (
    <div className={`perm-rule-row ${error ? "is-invalid" : ""}`} data-rule={rule.id}>
      <input
        className="text-input perm-rule-match"
        value={rule.match}
        placeholder="match (e.g. git status*)"
        aria-label="Rule match"
        spellCheck={false}
        onChange={(event) => onChange({ match: event.target.value })}
      />
      <HarnessSelect
        className="text-input perm-rule-decision"
        value={rule.decision}
        ariaLabel="Rule decision"
        onChange={(next) => onChange({ decision: next as ToolDecision })}
        options={TOOL_DECISIONS.map((decision) => ({ value: decision, label: decision }))}
      />
      <input
        className="text-input perm-rule-note"
        value={rule.note || ""}
        placeholder="Note (optional)"
        aria-label="Rule note"
        onChange={(event) => onChange({ note: event.target.value })}
      />
      <button
        type="button"
        className="icon-btn perm-rule-remove"
        aria-label="Remove rule"
        title="Remove rule"
        onClick={onRemove}
      >
        <IconTrash size={14} />
      </button>
      {error && (
        <div className="perm-error perm-rule-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

export function BashPresetsSection({ config, update }: { config: PermissionsConfig; update: ConfigUpdater }) {
  const testPermissionCommand = useApp((s) => s.testPermissionCommand);
  const [selectedId, setSelectedId] = useState<string>(() => config.bash.presets[0]?.id || "");
  const [newName, setNewName] = useState("");
  const [newError, setNewError] = useState("");
  const [testCommand, setTestCommand] = useState("");
  const [testResult, setTestResult] = useState<PermissionTestResult | null>(null);
  const [testError, setTestError] = useState("");
  const [testing, setTesting] = useState(false);

  const validation = useMemo(() => validateConfig(config), [config]);
  const presets = config.bash.presets;
  const selected = presets.find((preset) => preset.id === selectedId) || presets[0] || null;
  const customRules = config.bash.customRules || [];

  useEffect(() => {
    if (presets.length === 0) {
      if (selectedId) setSelectedId("");
      return;
    }
    if (!presets.some((preset) => preset.id === selectedId)) setSelectedId(presets[0].id);
  }, [presets, selectedId]);

  const toggleActive = (id: string) => {
    update((current) => {
      const active = current.bash.activePresetIds.includes(id)
        ? current.bash.activePresetIds.filter((item) => item !== id)
        : [...current.bash.activePresetIds, id];
      return { ...current, bash: { ...current.bash, activePresetIds: active } };
    });
  };

  const patchPreset = (id: string, patch: Partial<PermissionBashPreset>) => {
    update((current) => ({
      ...current,
      bash: {
        ...current.bash,
        presets: current.bash.presets.map((preset) => (preset.id === id ? { ...preset, ...patch } : preset)),
      },
    }));
  };

  const createPreset = () => {
    const name = newName.trim();
    if (!name) {
      setNewError("Enter a preset name.");
      return;
    }
    if (presets.some((preset) => preset.name.trim().toLowerCase() === name.toLowerCase())) {
      setNewError(`A preset named "${name}" already exists.`);
      return;
    }
    const id = newId("preset");
    update((current) => ({
      ...current,
      bash: {
        ...current.bash,
        activePresetIds: [...current.bash.activePresetIds, id],
        presets: [...current.bash.presets, { id, name, builtin: false, rules: [] }],
      },
    }));
    setSelectedId(id);
    setNewName("");
    setNewError("");
  };

  const duplicatePreset = (preset: PermissionBashPreset) => {
    const id = newId("preset");
    const name = uniquePresetName(`${preset.name} copy`, presets);
    const rules = preset.rules.map((rule) => ({ ...rule, id: newId("rule") }));
    update((current) => {
      const index = current.bash.presets.findIndex((item) => item.id === preset.id);
      const next = { id, name, builtin: false, rules };
      const list = [...current.bash.presets];
      list.splice(index >= 0 ? index + 1 : list.length, 0, next);
      return { ...current, bash: { ...current.bash, presets: list } };
    });
    setSelectedId(id);
  };

  const deletePreset = (preset: PermissionBashPreset) => {
    update((current) => ({
      ...current,
      bash: {
        ...current.bash,
        activePresetIds: current.bash.activePresetIds.filter((item) => item !== preset.id),
        presets: current.bash.presets.filter((item) => item.id !== preset.id),
      },
    }));
  };

  const patchRule = (presetId: string, ruleId: string, patch: Partial<PermissionBashRule>) => {
    update((current) => ({
      ...current,
      bash: {
        ...current.bash,
        presets: current.bash.presets.map((preset) =>
          preset.id === presetId
            ? { ...preset, rules: preset.rules.map((rule) => (rule.id === ruleId ? { ...rule, ...patch } : rule)) }
            : preset,
        ),
      },
    }));
  };

  const addRule = (presetId: string) => {
    update((current) => ({
      ...current,
      bash: {
        ...current.bash,
        presets: current.bash.presets.map((preset) =>
          preset.id === presetId
            ? { ...preset, rules: [...preset.rules, { id: newId("rule"), match: "", decision: "ask", note: "" }] }
            : preset,
        ),
      },
    }));
  };

  const removeRule = (presetId: string, ruleId: string) => {
    update((current) => ({
      ...current,
      bash: {
        ...current.bash,
        presets: current.bash.presets.map((preset) =>
          preset.id === presetId ? { ...preset, rules: preset.rules.filter((rule) => rule.id !== ruleId) } : preset,
        ),
      },
    }));
  };

  const patchCustomRule = (ruleId: string, patch: Partial<PermissionBashRule>) => {
    update((current) => ({
      ...current,
      bash: {
        ...current.bash,
        customRules: (current.bash.customRules || []).map((rule) => (rule.id === ruleId ? { ...rule, ...patch } : rule)),
      },
    }));
  };

  const addCustomRule = () => {
    update((current) => ({
      ...current,
      bash: {
        ...current.bash,
        customRules: [...(current.bash.customRules || []), { id: newId("custom"), match: "", decision: "ask", note: "" }],
      },
    }));
  };

  const removeCustomRule = (ruleId: string) => {
    update((current) => ({
      ...current,
      bash: {
        ...current.bash,
        customRules: (current.bash.customRules || []).filter((rule) => rule.id !== ruleId),
      },
    }));
  };

  const runTest = async () => {
    const command = testCommand.trim();
    if (!command) {
      setTestError("Enter a command to test.");
      setTestResult(null);
      return;
    }
    setTesting(true);
    setTestError("");
    try {
      const result = await testPermissionCommand(command, normalizeConfig(config));
      if (result) {
        setTestResult(result);
      } else {
        setTestResult(null);
        setTestError("Test failed — permissions backend is unavailable.");
      }
    } finally {
      setTesting(false);
    }
  };

  const presetNameFor = (presetId: string) => presets.find((preset) => preset.id === presetId)?.name || presetId;

  return (
    <section className="perm-section" data-perm-section="bash" data-settings-section="bash-presets" tabIndex={-1}>
      <div className="perm-section-head">
        <div>
          <div className="settings-section-title">Bash presets & rules</div>
          <div className="perm-section-desc">
            Active presets and custom rules classify shell commands before execution. Built-in presets can be edited or
            cloned.
          </div>
        </div>
      </div>

      <div className="perm-bash-grid">
        <div className="perm-preset-list">
          <div className="perm-subhead">
            Presets <span className="perm-count">{presets.length}</span>
          </div>
          <div className="perm-preset-rows">
            {presets.map((preset) => {
              const active = config.bash.activePresetIds.includes(preset.id);
              const isSelected = selected?.id === preset.id;
              return (
                <div
                  key={preset.id}
                  className={`perm-preset-row ${isSelected ? "is-selected" : ""}`}
                  data-preset={preset.id}
                  data-active={active ? "true" : "false"}
                >
                  <button
                    type="button"
                    className={`perm-preset-toggle ${active ? "is-on" : ""}`}
                    aria-pressed={active}
                    aria-label={`${active ? "Deactivate" : "Activate"} preset ${preset.name || "unnamed"}`}
                    title={active ? "Active preset" : "Inactive preset"}
                    onClick={() => toggleActive(preset.id)}
                  >
                    <span />
                  </button>
                  <button
                    type="button"
                    className="perm-preset-select"
                    aria-current={isSelected}
                    onClick={() => setSelectedId(preset.id)}
                  >
                    <span className="perm-preset-name">{preset.name || "(unnamed)"}</span>
                    <span className="perm-preset-meta">
                      {preset.builtin ? "builtin · " : ""}
                      {preset.rules.length} rule{preset.rules.length === 1 ? "" : "s"}
                    </span>
                  </button>
                </div>
              );
            })}
            {presets.length === 0 && <div className="perm-empty-small">No presets yet. Create one below.</div>}
          </div>
          <div className="perm-new-preset">
            <input
              className="text-input perm-new-preset-input"
              value={newName}
              placeholder="New preset name"
              aria-label="New preset name"
              onChange={(event) => {
                setNewName(event.target.value);
                setNewError("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isComposingEvent(event)) {
                  event.preventDefault();
                  createPreset();
                }
              }}
            />
            <button type="button" className="btn btn-ghost btn-small perm-new-preset-btn" onClick={createPreset}>
              <IconPlus size={13} /> Create
            </button>
          </div>
          {newError && (
            <div className="perm-error" role="alert">
              {newError}
            </div>
          )}
        </div>

        <div className="perm-preset-editor">
          {selected ? (
            <>
              <div className="perm-preset-editor-head">
                <div className="perm-preset-title-row">
                  <input
                    className="text-input perm-preset-name-input"
                    value={selected.name}
                    aria-label="Preset name"
                    onChange={(event) => patchPreset(selected.id, { name: event.target.value })}
                  />
                  {selected.builtin && <span className="badge">builtin</span>}
                </div>
                <div className="perm-preset-actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small perm-preset-duplicate"
                    onClick={() => duplicatePreset(selected)}
                  >
                    <IconCopy size={13} /> Duplicate
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small perm-preset-delete"
                    title="Delete preset (Reset defaults restores built-ins)"
                    onClick={() => deletePreset(selected)}
                  >
                    <IconTrash size={13} /> Delete
                  </button>
                </div>
              </div>
              {validation.presetNames[selected.id] && (
                <div className="perm-error" role="alert">
                  {validation.presetNames[selected.id]}
                </div>
              )}
              {selected.builtin && (
                <div className="perm-hint">
                  Built-in preset — edits are applied to your config; reset defaults restores the original rules.
                </div>
              )}
              <div className="perm-rules">
                {selected.rules.map((rule) => (
                  <RuleRow
                    key={rule.id}
                    rule={rule}
                    error={validation.ruleErrors[`${selected.id}:${rule.id}`]}
                    onChange={(patch) => patchRule(selected.id, rule.id, patch)}
                    onRemove={() => removeRule(selected.id, rule.id)}
                  />
                ))}
                {selected.rules.length === 0 && <div className="perm-empty-small">No rules in this preset yet.</div>}
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-small perm-add-rule-btn"
                onClick={() => addRule(selected.id)}
              >
                <IconPlus size={13} /> Add rule
              </button>
            </>
          ) : (
            <div className="perm-empty-small">Select or create a preset to edit its rules.</div>
          )}
        </div>
      </div>

      <div className="perm-custom-rules">
        <div className="perm-subhead">
          Custom rules <span className="perm-count">{customRules.length}</span>
        </div>
        <div className="perm-rules">
          {customRules.map((rule) => (
            <RuleRow
              key={rule.id}
              rule={rule}
              error={validation.customRuleErrors[rule.id]}
              onChange={(patch) => patchCustomRule(rule.id, patch)}
              onRemove={() => removeCustomRule(rule.id)}
            />
          ))}
          {customRules.length === 0 && <div className="perm-empty-small">No custom rules. Presets apply on their own.</div>}
        </div>
        <button type="button" className="btn btn-ghost btn-small perm-add-custom-rule-btn" onClick={addCustomRule}>
          <IconPlus size={13} /> Add custom rule
        </button>
      </div>

      <div className="perm-test-box" data-perm-section="test">
        <div className="perm-subhead">Test a command</div>
        <div className="perm-test-form">
          <input
            className="text-input perm-test-input"
            value={testCommand}
            placeholder="e.g. git status && rm -rf build"
            aria-label="Test command"
            spellCheck={false}
            onChange={(event) => {
              setTestCommand(event.target.value);
              setTestError("");
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !isComposingEvent(event)) {
                event.preventDefault();
                void runTest();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-ghost btn-small perm-test-btn"
            disabled={testing}
            onClick={() => void runTest()}
          >
            <IconFlask size={13} /> {testing ? "Testing…" : "Test"}
          </button>
        </div>
        {testError && (
          <div className="perm-error" role="alert">
            {testError}
          </div>
        )}
        {testResult && (
          <div className="perm-test-result" data-decision={testResult.decision}>
            <div className="perm-test-head">
              <span className={`perm-decision-badge decision-${testResult.decision}`}>
                Final: {testResult.decision}
              </span>
              <span className="perm-test-reason">{testResult.reason || "No reason returned."}</span>
            </div>
            {testResult.matchedPresetIds?.length > 0 && (
              <div className="perm-test-presets">
                <span>Matched presets:</span>
                {testResult.matchedPresetIds.map((presetId) => (
                  <span className="perm-badge" key={presetId}>
                    {presetNameFor(presetId)}
                  </span>
                ))}
              </div>
            )}
            {testResult.segments?.length > 0 ? (
              <div className="perm-test-segments">
                {testResult.segments.map((segment, index) => (
                  <div
                    className="perm-test-segment"
                    key={`${index}-${segment.command}`}
                    data-decision={segment.decision}
                  >
                    <div className="perm-test-segment-main">
                      <code>{segment.command}</code>
                      <span className={`perm-decision-badge decision-${segment.decision}`}>{segment.decision}</span>
                    </div>
                    {(segment.rule || segment.note) && (
                      <div className="perm-test-segment-meta">
                        {segment.rule && (
                          <span>
                            rule: <code>{segment.rule}</code>
                          </span>
                        )}
                        {segment.note && <span>{segment.note}</span>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="perm-empty-small">No command segments returned.</div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

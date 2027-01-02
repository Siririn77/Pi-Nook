import React, { useMemo, useState } from "react";
import { IconPlus, IconSearch, IconTrash } from "@tabler/icons-react";
import type { PermissionsConfig, ToolCatalogEntry, ToolDecision } from "../../types";
import type { ConfigUpdater } from "../PermissionsSettings";
import { TOOL_DECISIONS } from "./model";
import { HarnessSelect } from "../HarnessSelect";
import { isComposingEvent } from "../../lib/keyboard";

type DecisionValue = "inherit" | ToolDecision;

const DECISION_OPTIONS: Array<{ value: DecisionValue; label: string }> = [
  { value: "inherit", label: "Inherit" },
  { value: "allow", label: "Allow" },
  { value: "ask", label: "Ask" },
  { value: "deny", label: "Deny" },
];

function DecisionControl({
  value,
  label,
  onChange,
}: {
  value: DecisionValue;
  label: string;
  onChange: (next: DecisionValue) => void;
}) {
  return (
    <div className="perm-seg perm-tool-decision" role="group" aria-label={label}>
      {DECISION_OPTIONS.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            className={`perm-seg-btn perm-seg-${option.value} ${active ? "is-active" : ""}`}
            aria-pressed={active}
            data-decision={option.value}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function ToolRuleRow({
  tool,
  value,
  onChange,
}: {
  tool: ToolCatalogEntry;
  value: DecisionValue;
  onChange: (next: DecisionValue) => void;
}) {
  return (
    <div className="perm-tool-row" data-tool={tool.name} data-decision={value}>
      <div className="perm-tool-main">
        <div className="perm-tool-title">
          <code className="perm-tool-name">{tool.name}</code>
          <span className={`perm-badge perm-risk risk-${tool.risk}`}>{tool.risk}</span>
          <span className="perm-tool-default">default: {tool.defaultDecision}</span>
        </div>
        <div className="perm-tool-desc">{tool.description}</div>
      </div>
      <DecisionControl value={value} label={`Decision for ${tool.name}`} onChange={onChange} />
    </div>
  );
}

export function ToolRulesSection({
  config,
  catalog,
  update,
}: {
  config: PermissionsConfig;
  catalog: ToolCatalogEntry[];
  update: ConfigUpdater;
}) {
  const [query, setQuery] = useState("");
  const [customName, setCustomName] = useState("");
  const [customDecision, setCustomDecision] = useState<ToolDecision>("ask");
  const [customError, setCustomError] = useState("");

  const catalogNames = useMemo(() => new Set(catalog.map((tool) => tool.name)), [catalog]);
  const normalizedQuery = query.trim().toLowerCase();

  const groups = useMemo(() => {
    const map = new Map<string, ToolCatalogEntry[]>();
    for (const tool of catalog) {
      if (
        normalizedQuery &&
        !`${tool.name} ${tool.group} ${tool.description} ${tool.risk} ${tool.defaultDecision}`
          .toLowerCase()
          .includes(normalizedQuery)
      ) {
        continue;
      }
      const group = tool.group || "Other";
      if (!map.has(group)) map.set(group, []);
      map.get(group)!.push(tool);
    }
    return Array.from(map.entries());
  }, [catalog, normalizedQuery]);

  const customEntries = useMemo(
    () =>
      Object.entries(config.tools).filter(
        ([name]) => !catalogNames.has(name) && (!normalizedQuery || name.toLowerCase().includes(normalizedQuery)),
      ),
    [config.tools, catalogNames, normalizedQuery],
  );

  const setDecision = (name: string, value: DecisionValue) => {
    update((current) => {
      const tools = { ...current.tools };
      if (value === "inherit") delete tools[name];
      else tools[name] = value;
      return { ...current, tools };
    });
  };

  const addCustom = () => {
    const name = customName.trim();
    if (!name) {
      setCustomError("Enter a tool name or glob pattern.");
      return;
    }
    if (/\s/.test(name)) {
      setCustomError("Tool names cannot contain spaces.");
      return;
    }
    setDecision(name, customDecision);
    setCustomName("");
    setCustomError("");
  };

  const totalTools = catalog.length + customEntries.length;

  return (
    <section className="perm-section" data-perm-section="tools" data-settings-section="tool-rules" tabIndex={-1}>
      <div className="perm-section-head">
        <div>
          <div className="settings-section-title">Tool rules</div>
          <div className="perm-section-desc">
            Override individual tools. Inherit uses the mode and default decision ({totalTools} tools).
          </div>
        </div>
      </div>

      <div className="modal-search perm-tool-search">
        <IconSearch size={15} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search tools, groups, risk…"
          aria-label="Search tools"
          spellCheck={false}
        />
      </div>

      <div className="perm-tool-list">
        {groups.map(([group, entries]) => (
          <div className="perm-tool-group" key={group} data-group={group}>
            <div className="perm-tool-group-title">
              <span>{group}</span>
              <span className="perm-tool-group-count">{entries.length}</span>
            </div>
            {entries.map((tool) => (
              <ToolRuleRow
                key={tool.name}
                tool={tool}
                value={config.tools[tool.name] || "inherit"}
                onChange={(next) => setDecision(tool.name, next)}
              />
            ))}
          </div>
        ))}
        {groups.length === 0 && <div className="perm-empty-small">No tools match your search.</div>}
      </div>

      {customEntries.length > 0 && (
        <div className="perm-custom-tools" data-custom-tools="true">
          <div className="perm-subhead">Custom tool rules</div>
          {customEntries.map(([name, decision]) => (
            <div className="perm-tool-row perm-custom-tool-row" key={name} data-custom-tool={name} data-decision={decision}>
              <div className="perm-tool-main">
                <div className="perm-tool-title">
                  <code className="perm-tool-name">{name}</code>
                  <span className="perm-badge perm-risk risk-unknown">custom</span>
                </div>
              </div>
              <DecisionControl
                value={decision}
                label={`Decision for ${name}`}
                onChange={(next) => setDecision(name, next)}
              />
              <button
                type="button"
                className="icon-btn perm-custom-tool-remove"
                aria-label={`Remove custom rule ${name}`}
                title="Remove custom rule"
                onClick={() => setDecision(name, "inherit")}
              >
                <IconTrash size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="perm-custom-form">
        <input
          className="text-input perm-add-tool-input"
          value={customName}
          onChange={(event) => {
            setCustomName(event.target.value);
            setCustomError("");
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isComposingEvent(event)) {
              event.preventDefault();
              addCustom();
            }
          }}
          placeholder="Custom tool or glob (e.g. mcp_*)"
          aria-label="Custom tool or glob"
          spellCheck={false}
        />
        <HarnessSelect
          className="text-input perm-add-tool-decision"
          value={customDecision}
          ariaLabel="Custom tool decision"
          onChange={(next) => setCustomDecision(next as ToolDecision)}
          options={TOOL_DECISIONS.map((decision) => ({ value: decision, label: decision }))}
        />
        <button type="button" className="btn btn-ghost btn-small perm-add-tool-btn" onClick={addCustom}>
          <IconPlus size={13} /> Add
        </button>
      </div>
      {customError && (
        <div className="perm-error" role="alert">
          {customError}
        </div>
      )}
    </section>
  );
}

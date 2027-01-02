import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const mod = await jiti.import(new URL("../../agent/extensions/tools-catalog.ts", import.meta.url).pathname);

const allTools = [
  { name: "read", label: "Read", description: "Read file contents from disk.", parameters: { type: "object", properties: { path: { type: "string", description: "File path" } }, required: ["path"] } },
  { name: "bash", label: "Bash", description: "Run a shell command.", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
  {
    name: "browser_open",
    label: "Open URL",
    description: "Open a URL in Pi Nook's embedded browser and return a compact snapshot.",
    parameters: { type: "object", properties: { url: { type: "string" }, newTab: { type: "boolean" } }, required: ["url"] },
  },
  {
    name: "browser_click",
    label: "Click element",
    description: "Click an interactive element by snapshot ref using real mouse events.",
    parameters: { type: "object", properties: { ref: { type: "string" }, tabId: { type: "string" } }, required: ["ref"] },
  },
  { name: "plan", label: "Plan", description: "Create or update the plan.", parameters: { type: "object", properties: { action: { type: "string" } } } },
];

let activeTools = ["read", "browser_open", "hidden_tool", "ghost"];
const hooks = {};
const pi = {
  on(event, handler) {
    (hooks[event] ||= []).push(handler);
  },
  getActiveTools() {
    return activeTools;
  },
  getAllTools() {
    return allTools;
  },
};
mod.default(pi);
assert(Array.isArray(hooks.before_agent_start) && hooks.before_agent_start.length === 1, "registers before_agent_start hook");

const options = {
  selectedTools: ["read", "bash", "plan", "browser_click", "hidden_tool"],
  hiddenTools: ["hidden_tool"],
  sections: { existing: "keep me" },
};
await hooks.before_agent_start[0]({ systemPromptOptions: options });
const catalog = options.sections.tools_catalog;
assert(typeof catalog === "string" && catalog.length > 100, "writes tools_catalog section");
assert(options.sections.existing === "keep me", "preserves existing sections");
assert(catalog.includes("## read — Read") && catalog.includes("Read file contents from disk."), "includes name, label and full description");
assert(catalog.includes("Parameters: path (required)"), "summarizes required parameter names");
assert(!catalog.includes('"properties"') && !catalog.includes("Parameters (JSON Schema):"), "omits duplicated full JSON schemas");
assert(catalog.includes("## browser_open — Open URL") && catalog.includes("Parameters: url (required), newTab"), "includes browser tool parameters without bloating schemas");
assert(catalog.includes("## ghost\n(definition unavailable)"), "reports missing metadata without failing");
assert(!catalog.includes("## browser_click") && !catalog.includes("## plan") && !catalog.includes("## hidden_tool") && !catalog.includes("## bash"), "lists only active non-hidden tools");
assert(catalog.includes("Active tool count: 3."), "active count matches listed tools");
assert(catalog.includes("Full JSON Schemas and declarations are sent in the tool definitions"), "catalog points to tool declarations for schemas");

// Deterministic bytes on repeated runs with the same active tool loadout (prompt-cache safe).
const repeatOptions = { ...options, sections: {} };
await hooks.before_agent_start[0]({ systemPromptOptions: repeatOptions });
assert(repeatOptions.sections.tools_catalog === catalog, "catalog bytes are deterministic across turns");

// The catalog follows runtime tool changes (Ask/Plan/Build, bridge availability, MCP/LSP/Skills).
activeTools = ["read", "browser_click"];
const nextOptions = { selectedTools: ["read", "browser_open"], hiddenTools: [], sections: {} };
await hooks.before_agent_start[0]({ systemPromptOptions: nextOptions });
assert(nextOptions.sections.tools_catalog.includes("## browser_click") && nextOptions.sections.tools_catalog.includes("Parameters: ref (required), tabId"), "catalog updates when active tools change");
assert(!nextOptions.sections.tools_catalog.includes("## browser_open"), "catalog drops removed active tools");

// hiddenTools invalidates the cached catalog for active tools.
const hiddenActiveOptions = { selectedTools: [], hiddenTools: ["read"], sections: {} };
await hooks.before_agent_start[0]({ systemPromptOptions: hiddenActiveOptions });
assert(!hiddenActiveOptions.sections.tools_catalog.includes("## read") && hiddenActiveOptions.sections.tools_catalog.includes("## browser_click"), "catalog excludes active tool listed in hiddenTools");
assert(hiddenActiveOptions.sections.tools_catalog.includes("Active tool count: 1."), "hidden active tool lowers active count");

// Tool metadata/schema changes invalidate the cached catalog bytes.
const changedOptions = { selectedTools: [], hiddenTools: [], sections: {} };
const originalDescription = allTools[0].description;
const originalParameters = allTools[0].parameters;
try {
  allTools[0].description = "Read file contents CHANGED_MARKER.";
  await hooks.before_agent_start[0]({ systemPromptOptions: changedOptions });
  assert(changedOptions.sections.tools_catalog.includes("CHANGED_MARKER"), "catalog rebuilds when tool description changes");
  const schemaOptions = { selectedTools: [], hiddenTools: [], sections: {} };
  allTools[0].parameters = { type: "object", properties: { file: { type: "string" } }, required: ["file"] };
  await hooks.before_agent_start[0]({ systemPromptOptions: schemaOptions });
  assert(schemaOptions.sections.tools_catalog.includes("Parameters: file (required)"), "catalog rebuilds when tool parameters change");
} finally {
  allTools[0].description = originalDescription;
  allTools[0].parameters = originalParameters;
}

// Falls back to selectedTools when getActiveTools is unavailable.
const fallbackHooks = {};
mod.default({
  on(event, handler) {
    (fallbackHooks[event] ||= []).push(handler);
  },
  getAllTools() {
    return allTools;
  },
});
const fallbackOptions = { selectedTools: ["bash", "plan"], sections: {} };
await fallbackHooks.before_agent_start[0]({ systemPromptOptions: fallbackOptions });
assert(fallbackOptions.sections.tools_catalog.includes("## bash") && fallbackOptions.sections.tools_catalog.includes("## plan"), "falls back to selectedTools");
assert(!fallbackOptions.sections.tools_catalog.includes("## browser_open"), "fallback excludes inactive tools");

// No systemPromptOptions (defensive): no throw.
await hooks.before_agent_start[0]({});
console.log("TOOLS_CATALOG_OK");

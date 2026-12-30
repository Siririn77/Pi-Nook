/**
 * Eval case manifest. Each case is a standalone Node script that exits non-zero
 * on failure. Suites: unit (fast, no Electron UI), runtime (embedded Pi
 * processes), ui (isolated Electron + CDP on a mock provider).
 */
export const cases = [
  { name: "memory-db", file: "cases/memory-db.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "chat-control", file: "cases/chat-control.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "modes-extension", file: "cases/modes-extension.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "plan-extension", file: "cases/plan-extension.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "runtime-state", file: "cases/runtime-state.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "swarm-extension", file: "cases/swarm-extension.mjs", suite: "unit", timeoutMs: 60_000, env: { WITH_BRIDGE: "1" } },
  { name: "attachments-lib", file: "cases/attachments-lib.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "rich-media-lib", file: "cases/rich-media-lib.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "files", file: "cases/files.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "compaction-lib", file: "cases/compaction-lib.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "nook-lib", file: "cases/nook-lib.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "recall-indexer", file: "cases/recall-indexer.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "scrape", file: "cases/scrape.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "search", file: "cases/search.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "browser-extension", file: "cases/browser-extension.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "tools-catalog", file: "cases/tools-catalog.mjs", suite: "unit", timeoutMs: 60_000 },
  { name: "checkpoints", file: "cases/checkpoints.mjs", suite: "unit", timeoutMs: 90_000 },
  { name: "swarm-apply", file: "cases/swarm-apply.mjs", suite: "unit", timeoutMs: 90_000 },
  { name: "mcp", file: "cases/mcp.mjs", suite: "unit", timeoutMs: 120_000 },
  { name: "lsp", file: "cases/lsp.mjs", suite: "unit", timeoutMs: 120_000 },
  { name: "skills", file: "cases/skills.mjs", suite: "unit", timeoutMs: 90_000 },
  { name: "swarm-runtime", file: "cases/swarm-runtime.mjs", suite: "runtime", timeoutMs: 180_000 },
  { name: "memory-ui", file: "cases/memory-ui.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "message-edit", file: "cases/message-edit.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "swarm-ui", file: "cases/swarm-ui.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "composer-ui", file: "cases/composer-ui.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "attachments", file: "cases/attachments.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "nook-ui", file: "cases/nook-ui.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "rich-media", file: "cases/rich-media.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "compaction", file: "cases/compaction.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "compaction-settings", file: "cases/compaction-settings.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "todo-strip", file: "cases/todo-strip.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "mode-dropdowns", file: "cases/mode-dropdowns.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "speed-context", file: "cases/speed-context.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "sidebar-working", file: "cases/sidebar-working.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "recall", file: "cases/recall.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "rewind", file: "cases/rewind.mjs", suite: "ui", timeoutMs: 180_000 },
  { name: "browser", file: "cases/browser.mjs", suite: "ui", timeoutMs: 240_000 },
  { name: "integrations-ui", file: "cases/integrations-ui.mjs", suite: "ui", timeoutMs: 180_000 },
];

export const suites = ["unit", "runtime", "ui"];

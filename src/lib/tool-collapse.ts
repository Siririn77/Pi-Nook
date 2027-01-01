/**
 * Tool-card auto-collapse rules.
 *
 * While an agent turn is running/streaming, tool cards stay open so live
 * output remains visible. Once the turn settles (busy false / agent_settled),
 * every tool card auto-collapses to a compact row. A user toggle records an
 * explicit override that wins over the automatic state and survives unrelated
 * re-renders and new turns (kept in session UI memory, reset on app reload).
 */

export type ToolCollapseOverride = boolean | null;

export interface ToolCollapseInput {
  /** The assistant turn that owns this tool is still live (busy/streaming). */
  liveTurn?: boolean;
  /** The tool execution itself is still running (live partial output). */
  running?: boolean;
  /** Explicit user toggle: true = expanded, false = collapsed, null = auto. */
  override?: ToolCollapseOverride;
}

export interface ToolCollapseState {
  /** Whether the tool body is expanded. */
  open: boolean;
  /** Whether the card is in the compact collapsed state. */
  collapsed: boolean;
  /** True when the state is automatic (no manual override). */
  auto: boolean;
}

export function resolveToolCollapse(input: ToolCollapseInput = {}): ToolCollapseState {
  const override: ToolCollapseOverride =
    typeof input.override === "boolean" ? input.override : null;
  const auto = override === null;
  const open = auto ? Boolean(input.liveTurn || input.running) : override;
  return { open, collapsed: !open, auto };
}

/** Clicking the toggle always flips the currently rendered state into an explicit user override. */
export function nextToolCollapseOverride(currentOpen: boolean): boolean {
  return !currentOpen;
}

/**
 * Keys of visible messages that belong to the currently running turn.
 *
 * A turn starts at the last user message; everything after it is part of the
 * live run while the store is busy. When busy is false the turn is settled and
 * no message is live, so past turns (and reopened sessions) start collapsed.
 */
export function liveTurnMessageKeys(
  messages: ReadonlyArray<{ key?: string; role?: string }>,
  busy: boolean,
): Set<string> {
  const live = new Set<string>();
  if (!busy || messages.length === 0) return live;
  let start = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") {
      start = i;
      break;
    }
  }
  if (start < 0) start = 0;
  for (let i = start; i < messages.length; i++) {
    const key = messages[i]?.key;
    if (typeof key === "string" && key) live.add(key);
  }
  return live;
}

const MAX_OVERRIDES = 500;
const overrides = new Map<string, boolean>();

export function getToolCollapseOverride(key: string): ToolCollapseOverride {
  if (!key) return null;
  return overrides.has(key) ? overrides.get(key)! : null;
}

export function setToolCollapseOverride(key: string, open: ToolCollapseOverride): void {
  if (!key) return;
  if (open === null) {
    overrides.delete(key);
    return;
  }
  if (!overrides.has(key) && overrides.size >= MAX_OVERRIDES) {
    const oldest = overrides.keys().next().value;
    if (oldest !== undefined) overrides.delete(oldest);
  }
  overrides.set(key, open);
}

export function clearToolCollapseOverrides(): void {
  overrides.clear();
}

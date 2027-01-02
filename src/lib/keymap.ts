export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export type ShortcutId =
  | "commandPalette"
  | "commandPaletteF1"
  | "quickCapture"
  | "visualCapture"
  | "openTodoF2"
  | "togglePlanModeF3"
  | "openPlanF4"
  | "reloadF5"
  | "openSwarmF6"
  | "toggleTerminal"
  | "recall"
  | "toggleBrowser"
  | "openReader"
  | "openHelp"
  | "reloadShift"
  | "newChat"
  | "toggleSidebar"
  | "settings"
  | "panel1"
  | "panel2"
  | "panel3"
  | "panel4"
  | "panel5"
  | "panel6"
  | "panel7"
  | "send"
  | "newline"
  | "escape";

export interface ShortcutDef {
  id: ShortcutId;
  keys: string;
  label: string;
  match?: (event: KeyEventLike) => boolean;
}

const mod = (event: KeyEventLike) => event.ctrlKey || event.metaKey;
const plain = (event: KeyEventLike) => !mod(event) && !event.altKey;
const key = (event: KeyEventLike) => event.key.toLowerCase();

function withMod(event: KeyEventLike, expectedKey: string, shift = false): boolean {
  return mod(event) && !event.altKey && key(event) === expectedKey && event.shiftKey === shift;
}

function plainKey(event: KeyEventLike, expectedKey: string): boolean {
  return plain(event) && event.key === expectedKey;
}

function panel(index: number): (event: KeyEventLike) => boolean {
  const expected = String(index);
  return (event) => mod(event) && !event.altKey && !event.shiftKey && key(event) === expected;
}

/**
 * Single source of truth for in-app shortcuts. App.tsx matches events through
 * `matchShortcut`, ShortcutsModal renders `SHORTCUT_ROWS`, and the upcoming
 * Command Deck reuses the same metadata.
 */
export const KEYMAP: ShortcutDef[] = [
  { id: "newChat", keys: "Ctrl/Cmd + N", label: "New chat", match: (event) => withMod(event, "n") },
  { id: "toggleSidebar", keys: "Ctrl/Cmd + B", label: "Toggle sidebar", match: (event) => withMod(event, "b") },
  { id: "commandPalette", keys: "Ctrl/Cmd + K", label: "Spotlight", match: (event) => withMod(event, "k") },
  { id: "commandPaletteF1", keys: "F1", label: "Command palette", match: (event) => plainKey(event, "F1") },
  {
    id: "quickCapture",
    keys: "Ctrl/Cmd + Shift + Space",
    label: "Quick Capture",
    match: (event) =>
      mod(event) &&
      !event.altKey &&
      event.shiftKey &&
      (event.code === "Space" || event.key === " " || event.key === "Spacebar"),
  },
  {
    id: "visualCapture",
    keys: "Ctrl/Cmd + Shift + 4",
    label: "Capture visual context",
    match: (event) =>
      mod(event) &&
      !event.altKey &&
      event.shiftKey &&
      (event.code === "Digit4" || event.key === "4" || event.key === "$"),
  },
  { id: "openTodoF2", keys: "F2", label: "Open todo", match: (event) => plainKey(event, "F2") },
  { id: "togglePlanModeF3", keys: "F3", label: "Toggle Plan / Build mode", match: (event) => plainKey(event, "F3") },
  { id: "openPlanF4", keys: "F4", label: "Open plan", match: (event) => plainKey(event, "F4") },
  { id: "reloadF5", keys: "F5", label: "Reload Pi Nook", match: (event) => plainKey(event, "F5") },
  { id: "openSwarmF6", keys: "F6", label: "Open Swarm Mission Control", match: (event) => plainKey(event, "F6") },
  {
    id: "toggleTerminal",
    keys: "Ctrl/Cmd + `",
    label: "Toggle terminal",
    match: (event) => mod(event) && !event.altKey && !event.shiftKey && event.code === "Backquote",
  },
  { id: "recall", keys: "Ctrl/Cmd + Shift + F", label: "Search all chats (Recall)", match: (event) => withMod(event, "f", true) },
  { id: "toggleBrowser", keys: "Ctrl/Cmd + Shift + B", label: "Toggle browser", match: (event) => withMod(event, "b", true) },
  { id: "openReader", keys: "Ctrl/Cmd + Shift + M", label: "Open Reader", match: (event) => withMod(event, "m", true) },
  { id: "openHelp", keys: "Ctrl/Cmd + Shift + H", label: "Open Help Center", match: (event) => withMod(event, "h", true) },
  { id: "reloadShift", keys: "Ctrl/Cmd + Shift + R", label: "Reload Pi Nook", match: (event) => withMod(event, "r", true) },
  { id: "settings", keys: "Ctrl/Cmd + ,", label: "Settings", match: (event) => withMod(event, ",") },
  { id: "panel1", keys: "Ctrl/Cmd + 1", label: "Open plan", match: panel(1) },
  { id: "panel2", keys: "Ctrl/Cmd + 2", label: "Open todo", match: panel(2) },
  { id: "panel3", keys: "Ctrl/Cmd + 3", label: "Open memory", match: panel(3) },
  { id: "panel4", keys: "Ctrl/Cmd + 4", label: "Open context", match: panel(4) },
  { id: "panel5", keys: "Ctrl/Cmd + 5", label: "Open git", match: panel(5) },
  { id: "panel6", keys: "Ctrl/Cmd + 6", label: "Open file checkpoints (Rewind)", match: panel(6) },
  { id: "panel7", keys: "Ctrl/Cmd + 7", label: "Open Flight Recorder", match: panel(7) },
  { id: "send", keys: "Enter", label: "Send message" },
  { id: "newline", keys: "Shift + Enter", label: "New line in composer" },
  { id: "escape", keys: "Esc", label: "Stop run / close dialog" },
];

export const SHORTCUT_ROWS: Array<[string, string]> = KEYMAP.map(({ keys, label }) => [keys, label]);

export function matchShortcut(event: KeyEventLike): ShortcutId | null {
  for (const entry of KEYMAP) {
    if (entry.match?.(event)) return entry.id;
  }
  return null;
}

import { build } from "../../node_modules/esbuild/lib/main.js";
import { pathToFileURL } from "node:url";

await build({ entryPoints: ["src/lib/keymap.ts"], bundle: true, format: "esm", outfile: "/tmp/frame-keymap-mod.mjs", platform: "node" });
await build({ entryPoints: ["src/lib/commands.ts"], bundle: true, format: "esm", outfile: "/tmp/frame-commands-mod.mjs", platform: "node" });
const { KEYMAP, SHORTCUT_ROWS, matchShortcut } = await import(pathToFileURL("/tmp/frame-keymap-mod.mjs").href);
const { matchesCommandQuery } = await import(pathToFileURL("/tmp/frame-commands-mod.mjs").href);

let fail = 0;
const ok = (condition, message) => {
  if (!condition) {
    fail += 1;
    console.log("FAIL", message);
  }
};
const event = (key, patch = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...patch,
});
const row = (keys) => SHORTCUT_ROWS.find(([k]) => k === keys)?.[1];

ok(Array.isArray(KEYMAP) && KEYMAP.length >= 20, "keymap is populated");
ok(row("Ctrl/Cmd + 6") === "Open file checkpoints (Rewind)", "shortcuts table exposes Ctrl+6 Rewind");
ok(row("Ctrl/Cmd + Shift + F") === "Search all chats (Recall)", "shortcuts table exposes Recall");
ok(row("Ctrl/Cmd + Shift + B") === "Toggle browser", "shortcuts table exposes browser toggle");
ok(row("Ctrl/Cmd + `") === "Toggle terminal", "shortcuts table exposes terminal toggle");
ok(row("F1") === "Command palette" && row("F6") === "Open Swarm Mission Control", "shortcuts table exposes function keys");
ok(SHORTCUT_ROWS.length === new Set(SHORTCUT_ROWS.map(([keys]) => keys)).size, "shortcut key labels are unique");

ok(matchShortcut(event("F1")) === "commandPaletteF1", "F1 palette");
ok(matchShortcut(event("F2")) === "openTodoF2", "F2 todo");
ok(matchShortcut(event("F3")) === "togglePlanModeF3", "F3 plan toggle");
ok(matchShortcut(event("F4")) === "openPlanF4", "F4 plan view");
ok(matchShortcut(event("F5")) === "reloadF5", "F5 reload");
ok(matchShortcut(event("F6")) === "openSwarmF6", "F6 swarm");
ok(matchShortcut(event("k", { ctrlKey: true })) === "commandPalette", "Ctrl+K palette");
ok(matchShortcut(event("k", { metaKey: true })) === "commandPalette", "Cmd+K palette");
ok(matchShortcut(event("f", { ctrlKey: true, shiftKey: true })) === "recall", "Ctrl+Shift+F recall");
ok(matchShortcut(event("b", { ctrlKey: true, shiftKey: true })) === "toggleBrowser", "Ctrl+Shift+B browser");
ok(matchShortcut(event("b", { ctrlKey: true })) === "toggleSidebar", "Ctrl+B sidebar not confused with browser");
ok(matchShortcut(event("r", { ctrlKey: true, shiftKey: true })) === "reloadShift", "Ctrl+Shift+R reload");
ok(matchShortcut(event("n", { ctrlKey: true })) === "newChat", "Ctrl+N new chat");
ok(matchShortcut(event(",", { ctrlKey: true })) === "settings", "Ctrl+, settings");
ok(matchShortcut(event("`", { ctrlKey: true, code: "Backquote" })) === "toggleTerminal", "Ctrl+` terminal");
ok(matchShortcut(event("1", { ctrlKey: true })) === "panel1", "Ctrl+1 panel");
ok(matchShortcut(event("6", { ctrlKey: true })) === "panel6", "Ctrl+6 panel");
ok(matchShortcut(event("x", { ctrlKey: true })) === null, "unknown shortcut returns null");
ok(matchShortcut(event("6", { ctrlKey: true, shiftKey: true })) === null, "shifted digit is not a panel shortcut");
ok(matchShortcut(event("6", { ctrlKey: true, altKey: true })) === null, "alt+digit is not a panel shortcut");

ok(matchesCommandQuery("", ["Open git repository"]), "empty command query matches");
ok(matchesCommandQuery("git", ["Open git repository", "git"]), "command substring match");
ok(matchesCommandQuery("opn gtr", ["Open git repository", "git"]), "command fuzzy tokens");
ok(!matchesCommandQuery("browser", ["Open git repository", "git"]), "command mismatch");

console.log(fail ? `FAILED ${fail}` : "FRAME_LIB_OK");
process.exit(fail ? 1 : 0);

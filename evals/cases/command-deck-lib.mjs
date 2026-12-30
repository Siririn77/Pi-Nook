import { build } from "../../node_modules/esbuild/lib/main.js";
import { pathToFileURL } from "node:url";

await build({ entryPoints: ["src/lib/commands.ts"], bundle: true, format: "esm", outfile: "/tmp/deck-commands-mod.mjs", platform: "node" });
const mod = await import(pathToFileURL("/tmp/deck-commands-mod.mjs").href);
const {
  COMMAND_SPECS,
  COMMAND_BY_ID,
  commandLabel,
  filterCommandSpecs,
  loadRecentCommands,
  parseDeckQuery,
  recordRecentCommand,
  rememberRecentCommand,
  saveRecentCommands,
  RECENT_COMMANDS_KEY,
  RECENT_COMMANDS_LIMIT,
} = mod;

let fail = 0;
const ok = (condition, message) => {
  if (!condition) {
    fail += 1;
    console.log("FAIL", message);
  }
};

const ctx = { browserOpen: false, terminalOpen: false, planActive: false, swarmModeActive: false };
const ctxOn = { browserOpen: true, terminalOpen: true, planActive: true, swarmModeActive: true };

ok(COMMAND_SPECS.length >= 35, `command registry is populated (${COMMAND_SPECS.length})`);
ok(new Set(COMMAND_SPECS.map((spec) => spec.id)).size === COMMAND_SPECS.length, "command ids are unique");
ok(COMMAND_SPECS.every((spec) => spec.label && spec.group && Array.isArray(spec.keywords) && spec.keywords.length > 0), "every command has label/group/keywords");
ok(Boolean(COMMAND_BY_ID.workbench && COMMAND_BY_ID["workbench-files"] && COMMAND_BY_ID["swarm-office"]), "workbench and office commands registered");

ok(parseDeckQuery("").mode === "all" && parseDeckQuery("").query === "", "empty query is all mode");
ok(parseDeckQuery("> git").mode === "actions" && parseDeckQuery("> git").query === "git", "> prefixes actions");
ok(parseDeckQuery("@src/app").mode === "files" && parseDeckQuery("@src/app").query === "src/app", "@ prefixes files");
ok(parseDeckQuery("#zephyr").mode === "facts" && parseDeckQuery("#zephyr").query === "zephyr", "# prefixes facts");
ok(parseDeckQuery("plain text").mode === "all" && parseDeckQuery("plain text").query === "plain text", "plain text stays global");
ok(parseDeckQuery("  >  plan  ").query === "plan", "prefix parsing trims query");

ok(commandLabel(COMMAND_BY_ID.browser, ctx) === "Open browser", "browser label closed");
ok(commandLabel(COMMAND_BY_ID.browser, ctxOn) === "Hide browser", "browser label open");
ok(commandLabel(COMMAND_BY_ID.terminal, ctxOn) === "Hide terminal", "terminal label open");
ok(commandLabel(COMMAND_BY_ID.plan, ctx) === "Enter plan mode" && commandLabel(COMMAND_BY_ID.plan, ctxOn) === "Exit plan mode", "plan label dynamic");
ok(commandLabel(COMMAND_BY_ID["swarm-mode"], ctx).includes("Turn on") && commandLabel(COMMAND_BY_ID["swarm-mode"], ctxOn).includes("Turn off"), "swarm label dynamic");

const gitMatches = filterCommandSpecs("git", ctx).map((spec) => spec.id);
ok(gitMatches.includes("git") && gitMatches.includes("workbench-changes"), "filter finds git command and workbench changes");
const officeMatches = filterCommandSpecs("nok ofis", ctx).map((spec) => spec.id);
ok(officeMatches.includes("swarm-office"), "fuzzy query finds Nook Office");
const hideMatches = filterCommandSpecs("hide browser", ctxOn).map((spec) => spec.id);
ok(hideMatches.includes("browser"), "filter matches dynamic label");
const planMatches = filterCommandSpecs("exit plan", ctxOn).map((spec) => spec.id);
ok(planMatches.includes("plan"), "filter matches dynamic plan label");

ok(RECENT_COMMANDS_KEY === "pi-nook-command-recents-v1" && RECENT_COMMANDS_LIMIT === 12, "recents constants");
ok(rememberRecentCommand([], "git")[0] === "git", "remember recent adds id");
ok(rememberRecentCommand(["a", "b"], "a")[0] === "a" && rememberRecentCommand(["a", "b"], "a").length === 2, "remember moves existing to front without duplicates");
const capped = rememberRecentCommand(Array.from({ length: 20 }, (_, i) => `c${i}`), "new");
ok(capped.length === RECENT_COMMANDS_LIMIT && capped[0] === "new", "recents capped");
const store = new Map();
const storage = {
  getItem: (key) => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, String(value)),
};
saveRecentCommands(storage, ["git", "recall", 3, "git"]);
ok(loadRecentCommands(storage).join(",") === "git,recall", "recents persist sanitized ids");
const recorded = recordRecentCommand("workbench", storage);
ok(recorded[0] === "workbench" && loadRecentCommands(storage)[0] === "workbench", "recordRecentCommand persists");
const corrupt = { getItem: () => "not json", setItem: () => {} };
ok(loadRecentCommands(corrupt).length === 0, "corrupt recents storage falls back to empty");

console.log(fail ? `FAILED ${fail}` : "COMMAND_DECK_LIB_OK");
process.exit(fail ? 1 : 0);

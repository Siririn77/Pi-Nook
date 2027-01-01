/**
 * plugins-backend — local plugin schema/validation, storage (0600/0700,
 * atomic, symlink/traversal guards, corrupt dirs, max 32), enabled registry
 * with code confirmation gate, import/export, templates, runtime loadout +
 * prompt-template materialization, Pi runtime wiring and source wiring checks.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let checks = 0;
const ok = (cond, msg) => {
  assert(cond, msg);
  checks += 1;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const root = process.env.PI_NOOK_EVAL_ROOT || new URL("../..", import.meta.url).pathname;
const tmp = mkdtempSync(path.join(os.tmpdir(), "plugins-backend-unit-"));
const oldXdg = process.env.XDG_CONFIG_HOME;
const oldHome = process.env.HOME;
const fakeHome = path.join(tmp, "home");
mkdirSync(fakeHome, { recursive: true });
process.env.XDG_CONFIG_HOME = path.join(tmp, "xdg");
process.env.HOME = fakeHome;

const makeBase = (name) => {
  const dir = path.join(tmp, name, "pi-nook", "agent");
  mkdirSync(dir, { recursive: true });
  return dir;
};

const modeOf = (file) => statSync(file).mode & 0o777;
const noTempArtifacts = (dir) => {
  if (!existsSync(dir)) return true;
  return !readdirSync(dir).some((name) => /\.tmp-|\.old-|\.lock$/.test(name));
};

const basePack = (over = {}) => ({
  id: "sample-plugin",
  name: "Sample Plugin",
  version: "1.2.3",
  description: "A sample plugin",
  author: "Nook",
  tags: ["alpha", "beta"],
  ...over,
});

try {
  await build({ entryPoints: ["electron/plugins.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "plugins.mjs"), platform: "node" });
  await build({ entryPoints: ["src/lib/plugin-spec.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "plugin-spec.mjs"), platform: "node" });
  await build({ entryPoints: ["electron/pi-runtime.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "pi-runtime.mjs"), platform: "node" });
  const plugins = await import(pathToFileURL(path.join(tmp, "plugins.mjs")).href);
  const spec = await import(pathToFileURL(path.join(tmp, "plugin-spec.mjs")).href);
  const piRuntime = await import(pathToFileURL(path.join(tmp, "pi-runtime.mjs")).href);

  // 1. Spec constants and pure helpers.
  ok(spec.PLUGIN_SCHEMA_VERSION === 1 && spec.MAX_PLUGINS === 32, "spec constants match contract");
  ok(spec.MAX_PLUGIN_MANIFEST_BYTES === 64 * 1024 && spec.MAX_PLUGIN_SKILL_BYTES === 128 * 1024, "manifest/skill size limits");
  ok(spec.MAX_PLUGIN_ENTRY_BYTES === 256 * 1024 && spec.MAX_PLUGIN_TOTAL_BYTES === 1024 * 1024, "entry/total size limits");
  ok(spec.isValidPluginId("my-plugin") && spec.isValidPluginId("a") && spec.isValidPluginId("a".repeat(40)), "valid plugin ids accepted");
  ok(!spec.isValidPluginId("") && !spec.isValidPluginId("-bad") && !spec.isValidPluginId("Bad") && !spec.isValidPluginId("a".repeat(41)) && !spec.isValidPluginId("a_b"), "invalid plugin ids rejected");
  ok(spec.pluginIdFromName("My Cool Plugin") === "my-cool-plugin", "id slug from name");
  ok(spec.pluginIdFromName("Café Plugin") === "cafe-plugin", "diacritics stripped in id");
  ok(spec.pluginIdFromName("!!!") === "plugin", "empty slug fallback");
  const existingIds = ["my-cool-plugin", "my-cool-plugin-2"];
  const collision = spec.pluginIdFromName("My Cool Plugin", existingIds);
  ok(collision === "my-cool-plugin-3", "deterministic collision suffix: " + collision);
  ok(spec.pluginIdFromName("My Cool Plugin", existingIds) === collision, "collision generation deterministic");
  const longId = spec.pluginIdFromName("x".repeat(80), []);
  ok(longId.length === 40 && spec.isValidPluginId(longId), "generated id capped at 40 chars");
  const longCollision = spec.pluginIdFromName("x".repeat(80), [longId]);
  ok(longCollision.length <= 40 && longCollision.endsWith("-2") && spec.isValidPluginId(longCollision), "long collision suffix stays <=40");

  const minimal = spec.normalizePluginManifest({ schema: 1, id: "min-plugin", name: "  Minimal  " });
  ok(minimal && minimal.schema === 1 && minimal.id === "min-plugin" && minimal.name === "Minimal" && minimal.version === "1.0.0" && minimal.description === "", "manifest defaults normalized");
  ok(!("author" in minimal) && !("tags" in minimal) && !("skills" in minimal) && !("commands" in minimal) && !("entry" in minimal), "empty optionals omitted");
  const fullRaw = {
    schema: 1,
    id: "full-plugin",
    name: "Full Plugin",
    version: "2.0.0",
    description: "  Description  ",
    author: "  Author  ",
    tags: ["One", "one", "Two"],
    skills: ["skills/a.md", "skills/b.md"],
    commands: [{ name: "run-it", description: " Run ", prompt: "  Do $ARGUMENTS  " }],
    entry: "src/ext.ts",
  };
  const full = spec.normalizePluginManifest(fullRaw);
  ok(full && full.description === "Description" && full.author === "Author" && same(full.tags, ["One", "Two"]), "manifest fields trimmed/deduped tags");
  ok(same(full.skills, ["skills/a.md", "skills/b.md"]) && full.entry === "src/ext.ts", "skills/entry kept");
  ok(full.commands.length === 1 && full.commands[0].name === "run-it" && full.commands[0].description === "Run" && full.commands[0].prompt === "Do $ARGUMENTS", "command normalized");
  ok(spec.normalizePluginManifest({ name: "No Id", id: undefined }, { allowMissingId: true })?.id === "", "allowMissingId permits absent id");
  ok(spec.normalizePluginManifest({ name: "No Id" }) === null, "missing id rejected without allowMissingId");
  ok(spec.normalizePluginManifest({ ...fullRaw, extra: true }) === null, "unknown manifest key rejected");
  ok(spec.normalizePluginManifest({ ...fullRaw, schema: 2 }) === null, "wrong schema rejected");
  ok(spec.normalizePluginManifest({ ...fullRaw, id: "Bad Id" }) === null, "uppercase id rejected");
  ok(spec.normalizePluginManifest({ ...fullRaw, name: "" }) === null && spec.normalizePluginManifest({ ...fullRaw, name: "x".repeat(61) }) === null, "name bounds enforced");
  ok(spec.normalizePluginManifest({ ...fullRaw, version: "" }) === null && spec.normalizePluginManifest({ ...fullRaw, version: "x".repeat(21) }) === null, "version bounds enforced");
  ok(spec.normalizePluginManifest({ ...fullRaw, description: "x".repeat(401) }) === null, "description bound enforced");
  ok(spec.normalizePluginManifest({ ...fullRaw, author: "x".repeat(81) }) === null, "author bound enforced");
  ok(spec.normalizePluginManifest({ ...fullRaw, tags: Array.from({ length: 13 }, (_, i) => `t${i}`) }) === null, "tags count limit");
  ok(spec.normalizePluginManifest({ ...fullRaw, tags: ["x".repeat(25)] }) === null, "tag length limit");
  ok(spec.normalizePluginManifest({ ...fullRaw, skills: Array.from({ length: 25 }, (_, i) => `s${i}.md`) }) === null, "skills count limit");
  for (const badSkill of ["/abs.md", "../evil.md", "a\\b.md", "skill.txt", "a/../b.md", "skills//x.md", "skills/.md", "skills/x.MD", "x".repeat(159) + ".md", " skills/a.md"]) {
    ok(spec.normalizePluginManifest({ ...fullRaw, skills: [badSkill], entry: undefined }) === null, "bad skill path rejected: " + badSkill);
  }
  for (const badEntry of ["/abs.ts", "../evil.js", "a\\b.mjs", "entry.txt", "a/../b.ts", "a.ts/", "x".repeat(159) + ".ts"]) {
    ok(spec.normalizePluginManifest({ ...fullRaw, entry: badEntry }) === null, "bad entry path rejected: " + badEntry);
  }
  const tooManyCommands = Array.from({ length: 33 }, (_, i) => ({ name: `cmd-${i}`, prompt: "hi" }));
  ok(spec.normalizePluginManifest({ ...fullRaw, commands: tooManyCommands }) === null, "commands count limit");
  ok(spec.normalizePluginManifest({ ...fullRaw, commands: [{ name: "dup", prompt: "a" }, { name: "dup", prompt: "b" }] }) === null, "duplicate command names rejected");
  for (const badName of ["Upper", "1cmd", "-cmd", "a_b", "x".repeat(32), ""]) {
    ok(spec.normalizePluginManifest({ ...fullRaw, commands: [{ name: badName, prompt: "a" }] }) === null, "bad command name rejected: " + badName);
  }
  ok(spec.normalizePluginManifest({ ...fullRaw, commands: [{ name: "ok", description: "x".repeat(161), prompt: "a" }] }) === null, "command description limit");
  ok(spec.normalizePluginManifest({ ...fullRaw, commands: [{ name: "ok", prompt: "x".repeat(4001) }] }) === null, "command prompt limit");
  ok(spec.normalizePluginManifest({ ...fullRaw, commands: [{ name: "ok", prompt: "" }] }) === null, "empty command prompt rejected");
  ok(spec.normalizePluginManifest({ ...fullRaw, commands: [{ name: "ok", prompt: "a", extra: 1 }] }) === null, "unknown command key rejected");
  const hugeManifestCommands = Array.from({ length: 32 }, (_, i) => ({ name: `c${i}`, prompt: "x".repeat(4000) }));
  const hugeManifest = spec.normalizePluginManifest({ id: "huge", name: "Huge", commands: hugeManifestCommands });
  ok(hugeManifest === null, "manifest >64KB rejected");

  ok(spec.parsePluginJson(JSON.stringify(fullRaw))?.id === "full-plugin", "parsePluginJson parses valid manifest");
  ok(spec.parsePluginJson("{broken") === null && spec.parsePluginJson(42) === null, "parsePluginJson rejects corrupt/non-string");
  ok(spec.parsePluginJson(JSON.stringify({ ...fullRaw, extra: 1 })) === null, "parsePluginJson enforces strict keys");
  ok(spec.parsePluginJson(JSON.stringify({ name: "x", id: "x", description: "y".repeat(70 * 1024) })) === null, "parsePluginJson rejects oversized JSON");
  ok(spec.parsePluginJson(JSON.stringify({ id: "ok-id", name: "Ok" }), { allowMissingId: true })?.id === "ok-id", "parsePluginJson accepts options");

  ok(spec.pluginHasCode({ name: "x" }) === false && spec.pluginHasCode({ name: "x", entry: "index.ts" }) === true, "pluginHasCode detects entry");
  ok(spec.pluginWarning({ name: "x" }) === "", "data-only plugin has no warning");
  const warning = spec.pluginWarning({ name: "x", entry: "index.ts" });
  ok(/local code/i.test(warning) && /not os-sandboxed/i.test(warning) && /trust/i.test(warning), "code plugin warning explicit English");

  const args = spec.pluginRuntimeArgs({
    skills: ["/s/a.md"],
    promptTemplates: [{ name: "n", description: "", prompt: "", path: "/p/t.md" }],
    extensions: ["/e/x.ts"],
  });
  ok(same(args, ["--skill", "/s/a.md", "--prompt-template", "/p/t.md", "--extension", "/e/x.ts"]), "pluginRuntimeArgs deterministic flags: " + JSON.stringify(args));
  ok(same(spec.pluginRuntimeArgs({}), []), "pluginRuntimeArgs empty loadout");

  // Templates.
  const templates = spec.PLUGIN_TEMPLATES;
  ok(templates.length >= 4 && same(templates.map((t) => t.id), ["empty", "skill-pack", "slash-commands", "extension-tool"]), "template ids include required templates");
  for (const def of templates) {
    const built = def.create();
    ok(built && built.manifest && built.files && typeof built.files === "object", `template ${def.id} returns manifest+files`);
    ok(spec.normalizePluginManifest(built.manifest) !== null, `template ${def.id} manifest valid`);
    ok(spec.normalizePluginFiles(built.manifest, built.files) !== null, `template ${def.id} files valid`);
    ok(def.id === "extension-tool" ? spec.pluginHasCode(built.manifest) && built.manifest.entry && built.files[built.manifest.entry] : !spec.pluginHasCode(built.manifest), `template ${def.id} code/data shape`);
    ok(def.id === "extension-tool" ? typeof def.warning === "string" && /not OS-sandboxed/i.test(def.warning) : !def.warning, `template ${def.id} warning shape`);
  }
  const skillTemplate = spec.buildPluginTemplate("skill-pack", { name: "My Skills", id: "my-skills" });
  ok(skillTemplate.manifest.id === "my-skills" && skillTemplate.manifest.skills.length === 1 && skillTemplate.files[skillTemplate.manifest.skills[0]].includes("description:"), "skill template builds named skill file");
  ok(spec.buildPluginTemplate("missing-template") === null, "unknown template returns null");

  // 2. Storage: save, files, modes, meta, list/get.
  const baseMain = makeBase("main");
  ok(plugins.configRoot(baseMain) === path.join(tmp, "main", "pi-nook"), "configRoot is dirname(agentDir)");
  ok(plugins.pluginsDir(baseMain) === path.join(tmp, "main", "pi-nook", "plugins"), "pluginsDir under config root");
  ok(plugins.pluginsRegistryFile(baseMain) === path.join(tmp, "main", "pi-nook", "plugins.json"), "registry at config root");
  ok(plugins.pluginManifestFile(baseMain, "demo") === path.join(tmp, "main", "pi-nook", "plugins", "demo", "plugin.json"), "manifest path");
  const empty = plugins.listPlugins(baseMain);
  ok(empty.plugins.length === 0 && empty.enabled.length === 0 && empty.maxPlugins === 32, "initial list empty");
  ok(plugins.getPlugin(baseMain, "missing") === null, "get missing returns null");
  let threw = null;
  try { plugins.getPlugin(baseMain, "Bad Id"); } catch (e) { threw = e; }
  ok(threw && /invalid plugin id/i.test(threw.message), "get invalid id throws");

  const created = plugins.savePlugin(baseMain, {
    id: "demo-plugin",
    name: "Demo Plugin",
    description: "Demo",
    skills: ["skills/guide.md"],
    commands: [{ name: "hello", description: "Say hello", prompt: "Hello $ARGUMENTS" }],
    files: { "skills/guide.md": "---\nname: demo-guide\ndescription: Guide\n---\n# Guide\n" },
  });
  ok(created.created === true && created.restartRequired === true && created.plugin.id === "demo-plugin", "save creates plugin disabled + restartRequired");
  ok(created.plugin.enabled === false && created.plugin.runsCode === false && created.plugin.hasEntry === false && !("warning" in created.plugin), "data plugin record fields");
  ok(typeof created.plugin.createdAt === "number" && typeof created.plugin.updatedAt === "number", "record timestamps stored");
  ok(created.plugins.length === 1 && created.enabled.length === 0, "list returned with save result");
  ok(!existingOrFalse(path.join(baseMain, "plugins")), "plugin library is global config root, not inside agent dir");
  const demoDir = plugins.pluginDir(baseMain, "demo-plugin");
  const demoManifestPath = plugins.pluginManifestFile(baseMain, "demo-plugin");
  ok(existsSync(demoManifestPath) && modeOf(demoManifestPath) === 0o600, "plugin.json written 0600");
  ok(modeOf(demoDir) === 0o700 && modeOf(plugins.pluginsDir(baseMain)) === 0o700, "plugin dir and plugins root 0700");
  const demoSkillPath = path.join(demoDir, "skills", "guide.md");
  ok(existsSync(demoSkillPath) && modeOf(demoSkillPath) === 0o600 && modeOf(path.join(demoDir, "skills")) === 0o700, "skill file 0600 / dir 0700");
  ok(noTempArtifacts(plugins.pluginsDir(baseMain)) && noTempArtifacts(plugins.configRoot(baseMain)), "atomic write leaves no temp/lock artifacts");
  const storedManifest = JSON.parse(readFileSync(demoManifestPath, "utf8"));
  ok(storedManifest.id === "demo-plugin" && storedManifest.schema === 1 && !("files" in storedManifest) && !("enabled" in storedManifest), "stored manifest is clean format");
  ok(existsSync(plugins.pluginMetaFile(baseMain, "demo-plugin")), "meta sidecar written");
  const got = plugins.getPlugin(baseMain, "demo-plugin");
  ok(got && got.plugin.id === "demo-plugin" && same(got.files, { "skills/guide.md": "---\nname: demo-guide\ndescription: Guide\n---\n# Guide\n" }), "getPlugin returns manifest + files");

  // Generated id when omitted.
  const generated = plugins.savePlugin(baseMain, { name: "Generated Name", description: "auto id" });
  ok(generated.plugin.id === "generated-name" && generated.created === true, "missing id generated from name");
  const generated2 = plugins.savePlugin(baseMain, { name: "Generated Name" });
  ok(generated2.plugin.id === "generated-name-2", "generated id collision uses -2 suffix");
  const firstCreatedAt = created.plugin.createdAt;
  await sleep(5);
  const updated = plugins.savePlugin(baseMain, {
    id: "demo-plugin",
    name: "Demo Plugin Renamed",
    description: "Updated",
    skills: ["skills/other.md"],
    files: { "skills/other.md": "# Other\n" },
  });
  ok(updated.created === false && updated.plugin.name === "Demo Plugin Renamed" && updated.plugin.createdAt === firstCreatedAt && updated.plugin.updatedAt >= firstCreatedAt, "overwrite preserves id/createdAt");
  ok(!existsSync(demoSkillPath) && existsSync(path.join(demoDir, "skills", "other.md")), "overwrite replaces plugin dir and removes stale files");
  ok(updated.plugin.commands === undefined && !("warning" in updated.plugin), "overwrite replaces manifest fields");

  // Invalid saves write nothing.
  const baseInvalid = makeBase("invalid");
  const expectThrow = (fn, re, label) => {
    let err = null;
    try { fn(); } catch (e) { err = e; }
    ok(err instanceof Error && (!re || re.test(String(err.message))), "throws: " + label + " (" + (err ? err.message : "no error") + ")");
  };
  for (const bad of [null, undefined, "plugin", 42, [], [basePack()]]) {
    expectThrow(() => plugins.savePlugin(baseInvalid, bad), /object/i, "non-object save payload " + JSON.stringify(bad));
  }
  expectThrow(() => plugins.savePlugin(baseInvalid, { ...basePack(), extra: true }), /unsupported field "extra"/i, "unknown save field");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "x", name: "" }), /name/i, "blank name");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "x", name: "x".repeat(61) }), /name/i, "long name");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "Bad", name: "Bad" }), /invalid id/i, "invalid explicit id");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "", name: "Empty Id" }), /id/i, "empty explicit id");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "x", name: "X", skills: ["skills/a.md"] }), /missing file content/i, "missing referenced skill file");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "x", name: "X", files: { "skills/unused.md": "hi" } }), /unsupported plugin file/i, "unreferenced file rejected");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "x", name: "X", entry: "index.ts" }), /missing file content/i, "missing entry file");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "x", name: "X", skills: ["../evil.md"], files: { "../evil.md": "x" } }), /invalid skill path|unsupported plugin file/i, "traversal skill rejected");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "x", name: "X", skills: ["skills/a.md"], files: { "skills/a.md": "a\0b" } }), /UTF-8 text/i, "binary/NUL file rejected");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "x", name: "X", skills: ["skills/big.md"], files: { "skills/big.md": "x".repeat(spec.MAX_PLUGIN_SKILL_BYTES + 1) } }), /too large/i, "oversize skill rejected");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "x", name: "X", entry: "index.ts", files: { "index.ts": "x".repeat(spec.MAX_PLUGIN_ENTRY_BYTES + 1) } }), /too large/i, "oversize entry rejected");
  const manySkills = Array.from({ length: 9 }, (_, i) => `skills/s${i}.md`);
  const manyFiles = Object.fromEntries(manySkills.map((rel) => [rel, "x".repeat(120 * 1024)]));
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "totals", name: "Totals", skills: manySkills, files: manyFiles }), /too large|total/i, "total files >1MB rejected");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "huge", name: "Huge", commands: hugeManifestCommands }), /manifest is too large/i, "manifest >64KB rejected on save");
  expectThrow(() => plugins.savePlugin(baseInvalid, { id: "x", name: "X", confirmExtension: "yes" }), /confirmExtension/i, "non-boolean confirmExtension rejected");
  ok(plugins.listPlugins(baseInvalid).plugins.length === 0 && !existsSync(plugins.pluginsDir(baseInvalid)), "rejected saves wrote nothing");

  // Limit of 32 plugins.
  const baseMax = makeBase("max");
  for (let i = 0; i < 32; i += 1) {
    plugins.savePlugin(baseMax, { id: `max-${i}`, name: `Max ${i}` });
  }
  ok(plugins.listPlugins(baseMax).plugins.length === 32, "32 plugins saved");
  expectThrow(() => plugins.savePlugin(baseMax, { id: "max-over", name: "Over" }), /limit/i, "33rd plugin rejected");
  expectThrow(() => plugins.savePlugin(baseMax, { name: "Generated Over" }), /limit/i, "generated id over limit rejected");
  const overwriteAtMax = plugins.savePlugin(baseMax, { id: "max-0", name: "Max Zero Updated" });
  ok(overwriteAtMax.plugin.name === "Max Zero Updated" && overwriteAtMax.plugins.length === 32, "overwrite existing allowed at limit");

  // 3. Symlinks, corruption and stray entries.
  const baseSecure = makeBase("secure");
  const outside = path.join(tmp, "outside");
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, "secret.txt"), "secret");
  const securePluginsDir = plugins.pluginsDir(baseSecure);
  mkdirSync(securePluginsDir, { recursive: true, mode: 0o700 });
  symlinkSync(outside, path.join(securePluginsDir, "evil-symlink"));
  expectThrow(() => plugins.savePlugin(baseSecure, { id: "evil-symlink", name: "Evil" }), /symbolic link/i, "save rejects symlinked plugin dir");
  expectThrow(() => plugins.deletePlugin(baseSecure, "evil-symlink"), /symbolic link/i, "delete refuses symlinked plugin dir");
  ok(existsSync(path.join(outside, "secret.txt")), "symlink target untouched by save/delete");
  ok(plugins.listPlugins(baseSecure).plugins.length === 0, "symlinked plugin dir ignored by list");

  // Symlinked manifest inside a real plugin dir.
  const symlinkDir = path.join(securePluginsDir, "manifest-link");
  mkdirSync(symlinkDir, { mode: 0o700 });
  writeFileSync(path.join(outside, "plugin.json"), JSON.stringify({ schema: 1, id: "manifest-link", name: "Linked" }), { mode: 0o600 });
  symlinkSync(path.join(outside, "plugin.json"), path.join(symlinkDir, "plugin.json"));
  ok(plugins.listPlugins(baseSecure).plugins.length === 0, "symlinked plugin.json ignored");

  // Symlinked skill file.
  const skillLinkDir = path.join(securePluginsDir, "skill-link");
  mkdirSync(path.join(skillLinkDir, "skills"), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(skillLinkDir, "plugin.json"), JSON.stringify({ schema: 1, id: "skill-link", name: "Skill Link", skills: ["skills/a.md"] }), { mode: 0o600 });
  writeFileSync(path.join(outside, "skill.md"), "---\ndescription: outside\n---\nhi");
  symlinkSync(path.join(outside, "skill.md"), path.join(skillLinkDir, "skills", "a.md"));
  ok(plugins.listPlugins(baseSecure).plugins.length === 0, "symlinked skill file ignored");

  // Corrupt/invalid dirs ignored.
  const corruptDir = path.join(securePluginsDir, "corrupt-json");
  mkdirSync(corruptDir, { mode: 0o700 });
  writeFileSync(path.join(corruptDir, "plugin.json"), "{broken");
  const mismatchDir = path.join(securePluginsDir, "mismatch");
  mkdirSync(mismatchDir, { mode: 0o700 });
  writeFileSync(path.join(mismatchDir, "plugin.json"), JSON.stringify({ schema: 1, id: "other-id", name: "Mismatch" }));
  const extraKeyDir = path.join(securePluginsDir, "extra-key");
  mkdirSync(extraKeyDir, { mode: 0o700 });
  writeFileSync(path.join(extraKeyDir, "plugin.json"), JSON.stringify({ schema: 1, id: "extra-key", name: "Extra", unknown: true }));
  mkdirSync(path.join(securePluginsDir, "BadName"));
  writeFileSync(path.join(securePluginsDir, "stray.txt"), "stray");
  ok(plugins.listPlugins(baseSecure).plugins.length === 0, "corrupt/mismatched/invalid dirs ignored");
  const goodSecure = plugins.savePlugin(baseSecure, { id: "good-secure", name: "Good Secure" });
  ok(goodSecure.plugins.length === 1 && goodSecure.plugin.id === "good-secure", "valid plugin listed beside corrupt dirs");

  // Delete behavior.
  const baseDelete = makeBase("delete");
  plugins.savePlugin(baseDelete, { id: "delete-me", name: "Delete Me" });
  plugins.setPluginEnabled(baseDelete, { id: "delete-me", enabled: true });
  const deleted = plugins.deletePlugin(baseDelete, "delete-me");
  ok(deleted.deleted === true && deleted.restartRequired === true && deleted.plugins.length === 0 && deleted.enabled.length === 0, "delete removes plugin and drops enabled");
  ok(!existsSync(plugins.pluginDir(baseDelete, "delete-me")), "delete removes plugin directory");
  const deleteMissing = plugins.deletePlugin(baseDelete, "delete-me");
  ok(deleteMissing.deleted === false && deleteMissing.restartRequired === false, "deleting missing plugin returns deleted false");
  expectThrow(() => plugins.deletePlugin(baseDelete, ""), /id is required/i, "delete empty id");
  expectThrow(() => plugins.deletePlugin(baseDelete, "Bad Id"), /invalid plugin id/i, "delete invalid id");

  // 4. Enabled registry + confirmation gate.
  const baseEnabled = makeBase("enabled");
  plugins.savePlugin(baseEnabled, { id: "data-one", name: "Data One", commands: [{ name: "hi", prompt: "hi" }] });
  plugins.savePlugin(baseEnabled, { id: "code-one", name: "Code One", entry: "index.ts", files: { "index.ts": "export default function(pi){}\n" } });
  ok(!existsSync(plugins.pluginsRegistryFile(baseEnabled)), "no registry before enabling");
  const enabledData = plugins.setPluginEnabled(baseEnabled, { id: "data-one", enabled: true });
  ok(enabledData.plugin.enabled === true && enabledData.enabled[0] === "data-one" && enabledData.restartRequired === true && !enabledData.warning, "enable data-only plugin without confirmation");
  const registryPath = plugins.pluginsRegistryFile(baseEnabled);
  ok(modeOf(registryPath) === 0o600 && noTempArtifacts(plugins.configRoot(baseEnabled)), "plugins.json atomic 0600");
  const registryRaw = JSON.parse(readFileSync(registryPath, "utf8"));
  ok(registryRaw.version === 1 && same(registryRaw.enabled, ["data-one"]) && typeof registryRaw.updatedAt === "number", "registry format {version:1,enabled,updatedAt}");
  const confirmErr = (() => { try { plugins.setPluginEnabled(baseEnabled, { id: "code-one", enabled: true }); return null; } catch (e) { return e; } })();
  ok(confirmErr && /confirmExtension/i.test(confirmErr.message) && /not OS-sandboxed/i.test(confirmErr.message) && /local extension code/i.test(confirmErr.message), "enabling code plugin requires confirmExtension + warning");
  ok(confirmErr.code === "PLUGIN_CONFIRMATION_REQUIRED" && /not OS-sandboxed/i.test(confirmErr.warning || ""), "confirmation error has code + warning");
  ok(same(JSON.parse(readFileSync(registryPath, "utf8")).enabled, ["data-one"]), "unconfirmed enable leaves registry unchanged");
  const enabledCode = plugins.setPluginEnabled(baseEnabled, { id: "code-one", enabled: true, confirmExtension: true });
  ok(enabledCode.plugin.enabled === true && enabledCode.restartRequired === true && /not OS-sandboxed/i.test(enabledCode.warning || ""), "confirmed code enable succeeds with warning");
  ok(same(JSON.parse(readFileSync(registryPath, "utf8")).enabled, ["code-one", "data-one"]), "registry sorted enabled list");
  const disabled = plugins.setPluginEnabled(baseEnabled, { id: "code-one", enabled: false });
  ok(disabled.plugin.enabled === false && disabled.restartRequired === true && !disabled.enabled.includes("code-one"), "disable code plugin without confirmation");
  const positional = plugins.setPluginEnabled(baseEnabled, "code-one", true, { confirmExtension: true });
  ok(positional.plugin.enabled === true, "positional setPluginEnabled + options confirm works");
  expectThrow(() => plugins.setPluginEnabled(baseEnabled, { id: "missing", enabled: true }), /unknown plugin/i, "enable unknown plugin throws");
  expectThrow(() => plugins.setPluginEnabled(baseEnabled, { id: "data-one", enabled: "yes" }), /boolean/i, "enabled non-boolean rejected");
  expectThrow(() => plugins.setPluginEnabled(baseEnabled, { id: "data-one", enabled: true, extra: 1 }), /unsupported field/i, "enable payload unknown field rejected");

  // Updating an enabled data-only plugin to add code requires confirmation.
  plugins.savePlugin(baseEnabled, { id: "data-code", name: "Data Code" });
  plugins.setPluginEnabled(baseEnabled, { id: "data-code", enabled: true });
  expectThrow(
    () => plugins.savePlugin(baseEnabled, { id: "data-code", name: "Data Code", entry: "index.ts", files: { "index.ts": "x" } }),
    /confirmExtension/i,
    "enabled data-only update adding entry requires confirmation",
  );
  const upgraded = plugins.savePlugin(baseEnabled, { id: "data-code", name: "Data Code", entry: "index.ts", files: { "index.ts": "x" }, confirmExtension: true });
  ok(upgraded.plugin.runsCode === true && upgraded.plugin.enabled === true, "confirmed update adding entry succeeds");

  // Malformed registry ignored and repaired.
  const baseRegistry = makeBase("registry");
  plugins.savePlugin(baseRegistry, { id: "reg-one", name: "Reg One" });
  writeFileSync(plugins.pluginsRegistryFile(baseRegistry), "{not json", { mode: 0o600 });
  ok(plugins.listPlugins(baseRegistry).enabled.length === 0 && plugins.listPlugins(baseRegistry).plugins[0].enabled === false, "malformed plugins.json ignored");
  writeFileSync(plugins.pluginsRegistryFile(baseRegistry), JSON.stringify({ version: 1, enabled: ["Bad Id", "reg-one", "reg-one", "../evil"] }), { mode: 0o600 });
  const filtered = plugins.listPlugins(baseRegistry);
  ok(same(filtered.enabled, ["reg-one"]) && filtered.plugins[0].enabled === true, "registry valid ids filtered and deduped");
  plugins.setPluginEnabled(baseRegistry, { id: "reg-one", enabled: false });
  const repaired = JSON.parse(readFileSync(plugins.pluginsRegistryFile(baseRegistry), "utf8"));
  ok(same(repaired.enabled, []), "registry mutation writes clean enabled list");

  // P2-10: unknown top-level registry keys survive rewrites; future versions refuse downgrade.
  const regPath = plugins.pluginsRegistryFile(baseRegistry);
  const regWithExtra = JSON.parse(readFileSync(regPath, "utf8"));
  regWithExtra.futureTop = { keep: true };
  writeFileSync(regPath, JSON.stringify(regWithExtra, null, 2) + "\n", { mode: 0o600 });
  plugins.setPluginEnabled(baseRegistry, { id: "reg-one", enabled: true });
  const regAfterExtra = JSON.parse(readFileSync(regPath, "utf8"));
  ok(regAfterExtra.futureTop?.keep === true && regAfterExtra.version === 1 && same(regAfterExtra.enabled, ["reg-one"]), "plugins.json unknown top-level key preserved on rewrite");
  const futureRegistry = JSON.stringify({ version: 2, futureTop: "keep", enabled: ["reg-one"] }, null, 2) + "\n";
  writeFileSync(regPath, futureRegistry, { mode: 0o600 });
  ok(plugins.listPlugins(baseRegistry).enabled.length === 0, "future plugins registry version ignored for reads");
  let futureRegistryErr = null;
  try { plugins.setPluginEnabled(baseRegistry, { id: "reg-one", enabled: true }); } catch (error) { futureRegistryErr = error; }
  ok(futureRegistryErr && /schema version 2/i.test(futureRegistryErr.message), "future plugins registry version refuses overwrite: " + (futureRegistryErr && futureRegistryErr.message));
  ok(readFileSync(regPath, "utf8") === futureRegistry, "future plugins registry bytes preserved");

  // 5. Export / import.
  const baseExport = makeBase("export");
  plugins.savePlugin(baseExport, {
    id: "export-data",
    name: "Export Data",
    description: "Data pack",
    tags: ["one"],
    skills: ["skills/export.md"],
    commands: [{ name: "export-cmd", description: "Export command", prompt: "Export prompt" }],
    files: { "skills/export.md": "---\nname: export-skill\ndescription: Export skill\n---\n# Export\n" },
  });
  plugins.savePlugin(baseExport, {
    id: "export-code",
    name: "Export Code",
    entry: "index.ts",
    files: { "index.ts": "export default function plugin(pi) {}\n" },
  });
  plugins.setPluginEnabled(baseExport, { id: "export-data", enabled: true });
  const exported = plugins.exportPlugins(baseExport);
  ok(exported.count === 2, "export all count 2");
  const bundle = JSON.parse(exported.json);
  ok(bundle.schema === 1 && typeof bundle.exportedAt === "number" && Array.isArray(bundle.plugins) && bundle.plugins.length === 2, "export bundle shape");
  const exportedData = bundle.plugins.find((p) => p.id === "export-data");
  ok(exportedData && exportedData.files["skills/export.md"].includes("Export skill") && !("enabled" in exportedData) && !("createdAt" in exportedData), "exported pack includes manifest+files only");
  ok(!JSON.stringify(bundle).includes("enabled"), "export does not carry enabled state");
  const subset = plugins.exportPlugins(baseExport, { ids: ["export-code", "export-code"] });
  ok(subset.count === 1 && JSON.parse(subset.json).plugins[0].id === "export-code", "export subset dedupes ids");
  const emptyExport = plugins.exportPlugins(makeBase("export-empty"));
  ok(emptyExport.count === 0 && JSON.parse(emptyExport.json).plugins.length === 0, "export empty store");
  expectThrow(() => plugins.exportPlugins(baseExport, { ids: ["missing"] }), /unknown plugin/i, "export unknown id throws");
  expectThrow(() => plugins.exportPlugins(baseExport, null), /object/i, "export non-object payload throws");
  expectThrow(() => plugins.exportPlugins(baseExport, { ids: "export-code" }), /ids/i, "export ids non-array throws");
  expectThrow(() => plugins.exportPlugins(baseExport, { ids: [1] }), /ids/i, "export ids non-string throws");
  expectThrow(() => plugins.exportPlugins(baseExport, { extra: true }), /unsupported field/i, "export unknown field throws");

  const baseImport = makeBase("import");
  const imported = plugins.importPlugins(baseImport, exported.json);
  ok(imported.imported.length === 2 && imported.skipped.length === 0 && imported.restartRequired === true, "import exported JSON string");
  ok(imported.enabled.length === 0 && imported.plugins.every((p) => p.enabled === false), "import never auto-enables");
  ok(!existsSync(plugins.pluginsRegistryFile(baseImport)), "import does not write plugins.json");
  const importedData = imported.imported.find((p) => p.id === "export-data");
  ok(importedData && importedData.name === "Export Data" && importedData.runsCode === false, "imported data plugin metadata preserved");
  const importedGot = plugins.getPlugin(baseImport, "export-data");
  ok(importedGot && importedGot.files["skills/export.md"].includes("Export skill"), "imported files preserved");
  ok(modeOf(plugins.pluginManifestFile(baseImport, "export-data")) === 0o600 && modeOf(plugins.pluginDir(baseImport, "export-data")) === 0o700, "imported plugin files 0600/dirs 0700");

  const dup = plugins.importPlugins(baseImport, { json: exported.json, overwrite: false });
  ok(dup.imported.length === 0 && dup.skipped.length === 2 && dup.skipped.every((s) => /already exists/i.test(s.reason)), "duplicate import skipped without overwrite");
  const firstImportCreatedAt = plugins.getPlugin(baseImport, "export-data").plugin.createdAt;
  await sleep(5);
  const overwriteBundle = { schema: 1, plugins: [{ ...exportedData, name: "Export Data Updated" }] };
  const overwritten = plugins.importPlugins(baseImport, { json: JSON.stringify(overwriteBundle), overwrite: true });
  ok(overwritten.imported.length === 1 && overwritten.imported[0].name === "Export Data Updated", "overwrite import replaces plugin");
  ok(overwritten.imported[0].createdAt === firstImportCreatedAt && overwritten.plugins.length === 2, "overwrite import preserves createdAt");
  ok(!existsSync(plugins.pluginsRegistryFile(baseImport)), "overwrite import still does not enable");

  const mixed = plugins.importPlugins(baseImport, {
    data: [
      { id: "array-data", name: "Array Data", description: "ok" },
      { name: "Generated Import" },
      { id: "bad-extra", name: "Bad Extra", extra: 1 },
      { id: "bad-files", name: "Bad Files", skills: ["skills/a.md"], files: {} },
      { id: "Bad Id", name: "Bad Id" },
      "not-an-object",
      { id: "export-data", name: "Duplicate Skip" },
      { schema: 2, id: "wrong-schema", name: "Wrong Schema" },
    ],
  });
  ok(mixed.imported.length === 2 && mixed.imported.some((p) => p.id === "array-data") && mixed.imported.some((p) => p.id === "generated-import"), "array/single import with generated id");
  ok(mixed.skipped.length === 6, "mixed import skipped invalid entries: " + mixed.skipped.length);
  ok(mixed.skipped.some((s) => s.id === "bad-extra" && /unsupported field/i.test(s.reason)), "skip unknown field with reason");
  ok(mixed.skipped.some((s) => s.id === "bad-files" && /missing file content/i.test(s.reason)), "skip missing files with reason");
  ok(mixed.skipped.some((s) => s.id === "Bad Id" && /invalid id/i.test(s.reason)), "skip invalid id with reason");
  ok(mixed.skipped.some((s) => /Invalid plugin entry/i.test(s.reason) && !("id" in s)), "skip non-object entry with reason");
  ok(mixed.skipped.some((s) => s.id === "export-data" && /already exists/i.test(s.reason)), "skip existing with overwrite false");
  ok(mixed.skipped.some((s) => s.id === "wrong-schema" && /schema/i.test(s.reason)), "skip wrong schema with reason");

  const viaData = plugins.importPlugins(baseImport, { data: { id: "single-data", name: "Single Data", description: "x" } });
  ok(viaData.imported.length === 1 && viaData.imported[0].id === "single-data", "data wrapper single import");
  const viaRaw = plugins.importPlugins(baseImport, { id: "single-raw", name: "Single Raw" });
  ok(viaRaw.imported.length === 1 && viaRaw.imported[0].id === "single-raw", "raw single pack import");
  const viaString = plugins.importPlugins(baseImport, JSON.stringify({ plugins: [{ id: "string-bundle", name: "String Bundle" }] }));
  ok(viaString.imported.length === 1 && viaString.imported[0].id === "string-bundle", "raw JSON string bundle import");

  expectThrow(() => plugins.importPlugins(baseImport, { json: "{broken" }), /invalid plugin import json/i, "invalid import JSON");
  expectThrow(() => plugins.importPlugins(baseImport, { json: 42 }), /json/i, "non-string import json");
  expectThrow(() => plugins.importPlugins(baseImport, { json: "x".repeat(plugins.MAX_PLUGIN_IMPORT_BYTES + 1) }), /large/i, "oversize import json");
  expectThrow(() => plugins.importPlugins(baseImport, "x".repeat(plugins.MAX_PLUGIN_IMPORT_BYTES + 1)), /large/i, "oversize raw import string");
  expectThrow(() => plugins.importPlugins(baseImport, { json: JSON.stringify({ schema: 1, plugins: [] }) }), /no plugins/i, "empty bundle rejected");
  expectThrow(() => plugins.importPlugins(baseImport, []), /no plugins/i, "empty array rejected");
  expectThrow(() => plugins.importPlugins(baseImport, { schema: 99, plugins: [] }), /schema/i, "unsupported bundle schema rejected");
  expectThrow(() => plugins.importPlugins(baseImport, { schema: 99 }), /schema/i, "unsupported single schema rejected");
  expectThrow(() => plugins.importPlugins(baseImport, { data: 42 }), /must contain plugin data/i, "invalid data payload");
  expectThrow(() => plugins.importPlugins(baseImport, { overwrite: true }), /must contain plugin data/i, "wrapper without data");
  expectThrow(() => plugins.importPlugins(baseImport, { json: JSON.stringify(Array.from({ length: 33 }, (_, i) => ({ id: `bulk-${i}`, name: `Bulk ${i}` }))) }), /exceeds the limit/i, "33-entry import rejected");
  expectThrow(() => plugins.importPlugins(baseImport, { json: JSON.stringify({ schema: 1, plugins: [] }), extra: true }), /unsupported field/i, "import wrapper unknown field rejected");

  // Import behavior at limit.
  const baseLimit = makeBase("limit-import");
  const fillBundle = { schema: 1, plugins: Array.from({ length: 32 }, (_, i) => ({ id: `fill-${i}`, name: `Fill ${i}` })) };
  const filled = plugins.importPlugins(baseLimit, fillBundle);
  ok(filled.imported.length === 32 && filled.plugins.length === 32, "import fills the 32 plugin limit");
  const overLimit = plugins.importPlugins(baseLimit, { id: "over-limit", name: "Over Limit" });
  ok(overLimit.imported.length === 0 && overLimit.skipped.length === 1 && /limit/i.test(overLimit.skipped[0].reason), "import at limit skips new plugin");
  const replaceAtLimit = plugins.importPlugins(baseLimit, { data: { id: "fill-0", name: "Fill Zero Updated" }, overwrite: true });
  ok(replaceAtLimit.imported.length === 1 && replaceAtLimit.plugins.length === 32, "overwrite import allowed at limit");

  // 6. Runtime loadout + prompt-template materialization.
  const baseLoadout = makeBase("loadout");
  const loadoutSkillPath = path.join(plugins.configRoot(baseLoadout), "does-not-exist");
  ok(!existsSync(loadoutSkillPath), "sanity config root exists");
  plugins.savePlugin(baseLoadout, {
    id: "alpha-plugin",
    name: "Alpha Plugin",
    skills: ["skills/guide.md"],
    commands: [
      { name: "hello", description: 'Say "hi": now', prompt: "Hello $ARGUMENTS" },
      { name: "second", description: "Second command", prompt: "Second prompt" },
    ],
    files: { "skills/guide.md": "---\nname: alpha-guide\ndescription: Alpha guide\n---\n# Alpha\n" },
  });
  plugins.savePlugin(baseLoadout, {
    id: "beta-plugin",
    name: "Beta Plugin",
    commands: [{ name: "go", description: "Beta go", prompt: "Beta prompt" }],
    entry: "index.ts",
    files: { "index.ts": "export default function plugin(pi) {}\n" },
  });
  plugins.savePlugin(baseLoadout, {
    id: "gamma-plugin",
    name: "Gamma Plugin",
    skills: ["skills/gamma.md"],
    commands: [{ name: "gamma", description: "Gamma", prompt: "Gamma prompt" }],
    files: { "skills/gamma.md": "---\nname: gamma-skill\ndescription: Gamma\n---\n"},
  });
  plugins.setPluginEnabled(baseLoadout, { id: "alpha-plugin", enabled: true });
  plugins.setPluginEnabled(baseLoadout, { id: "beta-plugin", enabled: true, confirmExtension: true });
  const loadout = plugins.resolvePluginRuntimeLoadout(baseLoadout);
  ok(same(loadout.pluginIds, ["alpha-plugin", "beta-plugin"]), "loadout includes enabled plugins only: " + JSON.stringify(loadout.pluginIds));
  ok(loadout.skills.length === 1 && loadout.skills[0] === path.join(plugins.pluginDir(baseLoadout, "alpha-plugin"), "skills", "guide.md"), "loadout skill is absolute plugin path");
  ok(existsSync(loadout.skills[0]), "loadout skill exists");
  ok(loadout.extensions.length === 1 && loadout.extensions[0] === path.join(plugins.pluginDir(baseLoadout, "beta-plugin"), "index.ts"), "loadout extension is absolute plugin entry path");
  ok(loadout.promptTemplates.length === 3 && same(loadout.promptTemplates.map((t) => t.name), ["alpha-plugin__hello", "alpha-plugin__second", "beta-plugin__go"]), "loadout prompt templates namespaced");
  ok(loadout.promptTemplates[0].description === 'Say "hi": now' && loadout.promptTemplates[0].prompt === "Hello $ARGUMENTS", "loadout template metadata preserved");
  const templatesDir = plugins.pluginPromptTemplatesDir(baseLoadout);
  const runtimeRoot = plugins.pluginRuntimeRoot(baseLoadout);
  ok(modeOf(runtimeRoot) === 0o700 && modeOf(templatesDir) === 0o700, "plugin runtime dirs 0700");
  const expectedTemplatePath = path.join(templatesDir, "alpha-plugin__hello.md");
  ok(loadout.promptTemplates[0].path === expectedTemplatePath && existsSync(expectedTemplatePath), "loadout template path materialized");
  ok(modeOf(expectedTemplatePath) === 0o600 && noTempArtifacts(templatesDir), "template file 0600, no temp files");
  const rendered = readFileSync(expectedTemplatePath, "utf8");
  ok(rendered.startsWith("---\ndescription: \"Say \\\"hi\\\": now\"\n---\nHello $ARGUMENTS\n"), "template frontmatter + prompt body rendered safely: " + JSON.stringify(rendered));
  ok(loadout.warnings.some((item) => item.includes("beta-plugin") && /not OS-sandboxed/i.test(item)), "loadout warns about enabled code plugin");
  ok(!loadout.warnings.some((item) => item.includes("gamma-plugin")), "disabled plugin not mentioned in loadout");
  const runtimeArgs = plugins.pluginRuntimeArgs(loadout);
  ok(same(runtimeArgs, [
    "--skill",
    loadout.skills[0],
    "--prompt-template",
    loadout.promptTemplates[0].path,
    "--prompt-template",
    loadout.promptTemplates[1].path,
    "--prompt-template",
    loadout.promptTemplates[2].path,
    "--extension",
    loadout.extensions[0],
  ]), "runtime args include expected flags in deterministic order");
  ok(!runtimeArgs.includes("gamma-plugin__gamma.md") && !runtimeArgs.some((arg) => arg.includes("gamma-plugin")), "disabled plugin excluded from runtime args");

  // Stale prompt templates removed on update/disable/delete.
  plugins.savePlugin(baseLoadout, {
    id: "alpha-plugin",
    name: "Alpha Plugin",
    skills: ["skills/guide.md"],
    commands: [{ name: "hello", description: 'Say "hi": now', prompt: "Hello $ARGUMENTS" }],
    files: { "skills/guide.md": "---\nname: alpha-guide\ndescription: Alpha guide\n---\n# Alpha\n" },
  });
  const narrowed = plugins.resolvePluginRuntimeLoadout(baseLoadout);
  ok(narrowed.promptTemplates.length === 2 && !existsSync(path.join(templatesDir, "alpha-plugin__second.md")), "stale prompt template removed when command is removed");
  writeFileSync(path.join(templatesDir, "stale-orphan.md"), "stale");
  writeFileSync(path.join(templatesDir, ".tmp-orphan"), "tmp");
  plugins.resolvePluginRuntimeLoadout(baseLoadout);
  ok(!existsSync(path.join(templatesDir, "stale-orphan.md")) && !existsSync(path.join(templatesDir, ".tmp-orphan")), "stale orphan/temp prompt templates removed");
  plugins.setPluginEnabled(baseLoadout, { id: "beta-plugin", enabled: false });
  const withoutBeta = plugins.resolvePluginRuntimeLoadout(baseLoadout);
  ok(same(withoutBeta.pluginIds, ["alpha-plugin"]) && withoutBeta.extensions.length === 0 && !existsSync(path.join(templatesDir, "beta-plugin__go.md")), "disabled plugin removed from loadout and templates");
  ok(plugins.pluginRuntimeArgs(withoutBeta).every((arg) => !arg.includes("beta-plugin")), "disabled plugin excluded from args");
  plugins.deletePlugin(baseLoadout, "alpha-plugin");
  const afterDelete = plugins.resolvePluginRuntimeLoadout(baseLoadout);
  ok(afterDelete.pluginIds.length === 0 && afterDelete.skills.length === 0 && afterDelete.promptTemplates.length === 0, "deleted plugin removed from loadout");
  ok(!existsSync(path.join(templatesDir, "alpha-plugin__hello.md")), "deleted plugin prompt template pruned");
  const noTemplatesDirBase = makeBase("no-templates");
  const emptyLoadout = plugins.resolvePluginRuntimeLoadout(noTemplatesDirBase);
  ok(emptyLoadout.pluginIds.length === 0 && !existsSync(plugins.pluginPromptTemplatesDir(noTemplatesDirBase)), "empty loadout avoids creating runtime dirs");

  // Tampered symlink skill excluded from loadout without following it.
  const baseTamper = makeBase("tamper");
  plugins.savePlugin(baseTamper, {
    id: "tamper-plugin",
    name: "Tamper Plugin",
    skills: ["skills/a.md"],
    files: { "skills/a.md": "---\nname: tamper-skill\ndescription: Tamper\n---\n" },
  });
  plugins.setPluginEnabled(baseTamper, { id: "tamper-plugin", enabled: true });
  const tamperSkill = path.join(plugins.pluginDir(baseTamper, "tamper-plugin"), "skills", "a.md");
  rmSync(tamperSkill);
  symlinkSync(path.join(outside, "skill.md"), tamperSkill);
  ok(plugins.listPlugins(baseTamper).plugins.length === 0, "plugin with tampered symlink skill skipped");
  const tamperLoadout = plugins.resolvePluginRuntimeLoadout(baseTamper);
  ok(tamperLoadout.pluginIds.length === 0 && tamperLoadout.skills.length === 0 && tamperLoadout.warnings.some((w) => /missing or invalid/i.test(w)), "tampered symlink plugin excluded with warning");
  ok(existsSync(path.join(outside, "skill.md")), "tampered symlink target untouched");

  // 7. Pi runtime wiring (functional embedded + external + source).
  const baseRuntime = makeBase("runtime");
  plugins.savePlugin(baseRuntime, {
    id: "runtime-plugin",
    name: "Runtime Plugin",
    skills: ["skills/runtime.md"],
    commands: [{ name: "runtime", description: "Runtime command", prompt: "Runtime prompt" }],
    entry: "index.ts",
    files: {
      "skills/runtime.md": "---\nname: runtime-skill\ndescription: Runtime skill\n---\n# Runtime\n",
      "index.ts": "export default function plugin(pi) {}\n",
    },
  });
  plugins.setPluginEnabled(baseRuntime, { id: "runtime-plugin", enabled: true, confirmExtension: true });
  plugins.savePlugin(baseRuntime, { id: "disabled-runtime", name: "Disabled Runtime", skills: ["skills/off.md"], files: { "skills/off.md": "---\nname: off\ndescription: Off\n---\n" } });
  const runtime = piRuntime.resolvePiRuntime({
    projectRoot: root,
    packaged: false,
    resourcesPath: "",
    prefs: {},
    agentDir: baseRuntime,
    baseAgentDir: baseRuntime,
    cwd: tmp,
  });
  ok(runtime.kind === "embedded", "resolvePiRuntime uses embedded runtime");
  const bundledPluginsExt = path.join(root, "agent", "extensions", "plugins.ts");
  ok(runtime.extensions.includes(bundledPluginsExt), "bundled plugins.ts extension included in runtime extensions");
  const extFlag = (flag, value) => runtime.baseArgs.some((arg, index) => arg === flag && runtime.baseArgs[index + 1] === value);
  ok(extFlag("--extension", bundledPluginsExt), "baseArgs includes bundled plugins extension");
  ok(extFlag("--skill", path.join(plugins.pluginDir(baseRuntime, "runtime-plugin"), "skills", "runtime.md")), "baseArgs includes enabled plugin --skill");
  ok(extFlag("--prompt-template", plugins.pluginPromptTemplateFile(baseRuntime, "runtime-plugin", "runtime")), "baseArgs includes enabled plugin --prompt-template");
  ok(extFlag("--extension", path.join(plugins.pluginDir(baseRuntime, "runtime-plugin"), "index.ts")), "baseArgs includes enabled plugin --extension");
  ok(!runtime.baseArgs.some((arg) => arg.includes("disabled-runtime")), "disabled plugin absent from baseArgs");
  ok(!existsSync(path.join(baseRuntime, "plugins")) && !existsSync(path.join(baseRuntime, "plugin-runtime")), "runtime loading does not write inside agent dir");
  ok(!existsSync(path.join(fakeHome, ".pi")), "plugin runtime loading does not touch ~/.pi/agent");
  const savedExternal = process.env.PI_NOOK_EXTERNAL_PI;
  const savedUnsafeExternal = process.env.PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI;
  process.env.PI_NOOK_EXTERNAL_PI = "1";
  try {
    delete process.env.PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI;
    let externalRejected = false;
    try {
      piRuntime.resolvePiRuntime({
        projectRoot: root,
        packaged: false,
        resourcesPath: "",
        prefs: {},
        agentDir: baseRuntime,
        baseAgentDir: baseRuntime,
        cwd: tmp,
      });
    } catch (error) {
      externalRejected = /PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI=1/.test(String(error?.message || error));
    }
    ok(externalRejected, "external Pi binary fails closed without explicit unsafe opt-in");
    process.env.PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI = "1";
    const external = piRuntime.resolvePiRuntime({
      projectRoot: root,
      packaged: false,
      resourcesPath: "",
      prefs: {},
      agentDir: baseRuntime,
      baseAgentDir: baseRuntime,
      cwd: tmp,
    });
    ok(external.kind === "external" && same(external.baseArgs, ["--mode", "rpc"]) && external.extensions.length === 0 && external.unsafeExternal === true, "external Pi binary gets no plugin loadout flags and is marked unsafe");
  } finally {
    if (savedExternal === undefined) delete process.env.PI_NOOK_EXTERNAL_PI;
    else process.env.PI_NOOK_EXTERNAL_PI = savedExternal;
    if (savedUnsafeExternal === undefined) delete process.env.PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI;
    else process.env.PI_NOOK_ALLOW_UNSAFE_EXTERNAL_PI = savedUnsafeExternal;
  }

  // Source wiring checks.
  const src = (rel) => readFileSync(path.join(root, rel), "utf8");
  const runtimeSrc = src("electron/pi-runtime.ts");
  ok(runtimeSrc.includes("resolvePluginRuntimeLoadout") && runtimeSrc.includes("pluginRuntimeArgs") && runtimeSrc.includes('"plugins.ts"'), "pi-runtime.ts wires plugin loadout + bundled plugins.ts");
  const mainSrc = src("electron/main.ts");
  for (const channel of ["plugins:list", "plugins:get", "plugins:save", "plugins:delete", "plugins:set-enabled", "plugins:import", "plugins:export", "plugins:templates"]) {
    ok(mainSrc.includes(`ipcMain.handle("${channel}"`), "main IPC registered: " + channel);
  }
  ok(mainSrc.includes('broadcastToWindows("plugins:changed"') && mainSrc.includes("PI_NOOK_PLUGINS_URL") && mainSrc.includes("new PluginsBridge"), "main bridges plugins env/broadcast");
  const preloadSrc = src("electron/preload.ts");
  ok(preloadSrc.includes("plugins: {") && preloadSrc.includes('"plugins:changed"') && preloadSrc.includes("setEnabled") && preloadSrc.includes('invoke("plugins:get"'), "preload exposes plugins API + get + onChanged");
  const typesSrc = src("src/types.ts");
  ok(typesSrc.includes("plugins?: {") && typesSrc.includes("PluginListResult") && typesSrc.includes("get: (id: string) => Promise<PluginGetResult | null>"), "types expose plugins API + get");
  const storeSrc = src("src/state/store.ts");
  for (const action of ["refreshPlugins", "getPlugin", "savePlugin", "deletePlugin", "setPluginEnabled", "importPlugins", "exportPlugins", "loadPluginTemplates"]) {
    ok(storeSrc.includes(`${action}: async`) || storeSrc.includes(`${action}: (`), "store action present: " + action);
  }
  ok(src("src/main.tsx").includes("plugins?.onChanged"), "renderer listens to plugins:changed");
  const swarmSrc = src("electron/swarm.ts");
  ok(swarmSrc.includes('PI_NOOK_PLUGINS_URL: ""') && swarmSrc.includes('PI_NOOK_PLUGINS_TOKEN: ""') && swarmSrc.includes("--exclude-tools"), "subagent env zeroes plugins bridge + excludes plugins tool");

  console.log("PLUGINS_BACKEND_OK " + JSON.stringify({ checks }));
} finally {
  if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = oldXdg;
  if (oldHome === undefined) delete process.env.HOME;
  else process.env.HOME = oldHome;
  rmSync(tmp, { recursive: true, force: true });
}

function existingOrFalse(file) {
  try {
    return lstatSync(file).isDirectory();
  } catch {
    return false;
  }
}

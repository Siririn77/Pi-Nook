/**
 * profiles — Agent Profiles v2: isolated dirs, canonical memory/soul.md +
 * memory/01-user.md + AGENTS.md with legacy root fallback, runtime preparation
 * (auth symlink, config copy, no secret duplication), WAL-safe memory clone,
 * session counts, active switching, export/import without secrets, delete
 * guards and path validation.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

await build({ entryPoints: ["electron/profiles.ts"], bundle: true, format: "esm", outfile: "/tmp/profiles-mod.mjs", platform: "node" });
const mod = await import(pathToFileURL("/tmp/profiles-mod.mjs").href);
const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-profiles-"));
const configRoot = path.join(tmp, "pi-nook");
const base = path.join(configRoot, "agent");
mkdirSync(path.join(base, "memory"), { recursive: true });
// Legacy root docs (v1) must stay readable and migrate into memory/ canonically.
writeFileSync(path.join(base, "soul.md"), "# Soul\nCore values\n");
writeFileSync(path.join(base, "01-user.md"), "# User\nPrefers concise replies\n");
writeFileSync(path.join(base, "AGENTS.md"), "# Agent Notes\n");
writeFileSync(path.join(base, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "sk-secret-profile-key-123456" } }), { mode: 0o600 });
writeFileSync(path.join(base, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: "http://127.0.0.1:1/v1" } } }));
writeFileSync(path.join(base, "settings.json"), JSON.stringify({ defaultModel: "m" }));
writeFileSync(path.join(base, "permissions.json"), JSON.stringify({ mode: "smart" }));

// Real SQLite DB with a committed row that only lives in the WAL (no checkpoint).
const baseDbPath = path.join(base, "memory", "memory.db");
const db = new DatabaseSync(baseDbPath);
db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
db.exec("CREATE TABLE facts (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL);");
db.exec("INSERT INTO facts (id, title, body) VALUES ('f1', 'wal fact', 'uncheckpointed wal row');");
const walPath = `${baseDbPath}-wal`;
const walSize = existsSync(walPath) ? statSync(walPath).size : 0;

try {
  assert(walSize > 0, "base DB has an uncheckpointed WAL file before clone");

  let list = mod.listProfiles(base);
  assert(list.activeId === "default" && list.profiles.length === 1 && list.profiles[0].isDefault && list.profiles[0].active, "default profile listed active");
  assert(list.profiles[0].docs.soul && list.profiles[0].docs.user && list.profiles[0].docs.agents, "default docs detected via legacy root fallback");
  assert(list.profiles[0].hasMemory && list.profiles[0].sessionCount === 0, "default memory + sessionCount");
  assert(mod.resolveActiveAgentDir(base) === path.resolve(base), "resolve default dir");
  assert(mod.checkpointsDirForProfile(base, "default") === path.join(configRoot, "checkpoints"), "default checkpoints dir");

  // prepareProfileRuntime for default migrates legacy root docs to memory/ without deleting originals.
  const preparedDefault = mod.prepareProfileRuntime(base, "default");
  assert(preparedDefault === path.resolve(base), "prepareProfileRuntime returns default dir");
  assert(existsSync(path.join(base, "memory", "soul.md")) && existsSync(path.join(base, "memory", "01-user.md")), "canonical docs created in memory/");
  assert(readFileSync(path.join(base, "memory", "soul.md"), "utf8").includes("Core values"), "canonical soul.md migrated from legacy root");
  assert(readFileSync(path.join(base, "memory", "01-user.md"), "utf8").includes("Prefers concise replies"), "canonical 01-user.md migrated from legacy root");
  assert(existsSync(path.join(base, "soul.md")) && existsSync(path.join(base, "01-user.md")), "legacy root docs preserved after migration");
  assert(existsSync(path.join(base, "AGENTS.md")), "AGENTS.md stays at profile root");
  assert(existsSync(path.join(base, "sessions")), "prepareProfileRuntime ensures session root");

  // create with clone from default (copies docs + WAL-safe memory DB, never config/secrets).
  const created = mod.createProfile(base, { name: "Research Analyst", description: "Deep research persona", cloneFrom: "default" });
  assert(created.id === "research-analyst" && !created.isDefault && !created.active, "profile created with slug id");
  const dir = created.agentDir;
  assert(existsSync(path.join(dir, "memory", "soul.md")) && readFileSync(path.join(dir, "memory", "soul.md"), "utf8").includes("Core values"), "clone copied canonical soul.md");
  assert(existsSync(path.join(dir, "memory", "01-user.md")) && readFileSync(path.join(dir, "memory", "01-user.md"), "utf8").includes("Prefers concise replies"), "clone copied canonical user doc");
  assert(existsSync(path.join(dir, "AGENTS.md")) && readFileSync(path.join(dir, "AGENTS.md"), "utf8").includes("Agent Notes"), "clone copied AGENTS.md");
  assert(created.docs.soul && created.docs.user && created.docs.agents && created.hasMemory, "cloned profile reports docs + memory");
  assert(!existsSync(path.join(dir, "auth.json")) && !existsSync(path.join(dir, "models.json")) && !existsSync(path.join(dir, "settings.json")) && !existsSync(path.join(dir, "permissions.json")), "clone never copies secrets/config");
  // WAL clone: the row that existed only in the source WAL must be readable in the clone.
  const clonedDb = new DatabaseSync(path.join(dir, "memory", "memory.db"));
  const clonedRow = clonedDb.prepare("SELECT body FROM facts WHERE id = 'f1'").get();
  clonedDb.close();
  assert(clonedRow && clonedRow.body === "uncheckpointed wal row", "WAL row cloned into profile memory DB: " + JSON.stringify(clonedRow));

  // sessionCount walks session JSONL files and ignores swarm/node_modules dirs.
  mkdirSync(path.join(dir, "sessions", "nested"), { recursive: true });
  mkdirSync(path.join(dir, "sessions", "swarm"), { recursive: true });
  writeFileSync(path.join(dir, "sessions", "a.jsonl"), "{}\n");
  writeFileSync(path.join(dir, "sessions", "nested", "b.jsonl"), "{}\n");
  writeFileSync(path.join(dir, "sessions", "swarm", "x.jsonl"), "{}\n");
  mkdirSync(path.join(base, "sessions"), { recursive: true });
  writeFileSync(path.join(base, "sessions", "default-a.jsonl"), "{}\n");
  const counted = mod.listProfiles(base);
  assert(counted.profiles.find((p) => p.id === "research-analyst").sessionCount === 2, "profile sessionCount counts session JSONL (2): " + counted.profiles.find((p) => p.id === "research-analyst").sessionCount);
  assert(counted.profiles.find((p) => p.id === "default").sessionCount === 1, "default sessionCount sees base sessions");

  // resolveProfile by id and by name; unknown throws.
  const byId = mod.resolveProfile(base, "research-analyst");
  assert(byId.id === "research-analyst" && byId.name === "Research Analyst" && byId.agentDir === path.resolve(dir), "resolveProfile by id");
  const byName = mod.resolveProfile(base, "Research Analyst");
  assert(byName.id === "research-analyst", "resolveProfile by name");
  const byIdCase = mod.resolveProfile(base, "RESEARCH-ANALYST");
  assert(byIdCase.id === "research-analyst", "resolveProfile id is case-insensitive");
  let unknown = false;
  try { mod.resolveProfile(base, "no-such-profile"); } catch (error) { unknown = /Unknown profile/.test(String(error?.message || error)); }
  assert(unknown, "resolveProfile rejects unknown profile with clear error");

  // prepareProfileRuntime inherits missing config: auth via symlink (no secret copy), models/settings/permissions copied.
  const prepared = mod.prepareProfileRuntime(base, "research-analyst");
  assert(prepared === path.resolve(dir), "prepareProfileRuntime returns profile dir");
  const authPath = path.join(dir, "auth.json");
  assert(existsSync(authPath) && lstatSync(authPath).isSymbolicLink(), "auth.json inherited as symlink");
  assert(path.resolve(dir, readlinkSync(authPath)) === path.resolve(base, "auth.json"), "auth symlink targets base auth.json");
  assert(readFileSync(path.join(dir, "models.json"), "utf8") === readFileSync(path.join(base, "models.json"), "utf8"), "models.json inherited by copy");
  assert(readFileSync(path.join(dir, "settings.json"), "utf8") === readFileSync(path.join(base, "settings.json"), "utf8"), "settings.json inherited by copy");
  assert(readFileSync(path.join(dir, "permissions.json"), "utf8") === readFileSync(path.join(base, "permissions.json"), "utf8"), "permissions.json inherited by copy");
  // Re-running prepare keeps existing docs/config untouched.
  writeFileSync(path.join(dir, "memory", "soul.md"), "# Soul\nCustomized profile soul\n");
  mod.prepareProfileRuntime(base, "research-analyst");
  assert(readFileSync(path.join(dir, "memory", "soul.md"), "utf8").includes("Customized profile soul"), "prepareProfileRuntime does not overwrite existing profile docs");
  assert(lstatSync(authPath).isSymbolicLink(), "auth symlink remains after repeated prepare");

  // create with explicit id + templates
  const blank = mod.createProfile(base, { id: "ops-bot", name: "Ops Bot" });
  assert(blank.id === "ops-bot" && blank.docs.soul && existsSync(path.join(blank.agentDir, "memory", "soul.md")), "blank profile has canonical default docs");
  let threw = false;
  try { mod.createProfile(base, { id: "ops-bot", name: "Duplicate" }); } catch { threw = true; }
  assert(threw, "duplicate id rejected");
  threw = false;
  try { mod.createProfile(base, { id: "../escape", name: "Evil" }); } catch { threw = true; }
  assert(threw, "traversal id rejected");
  threw = false;
  try { mod.createProfile(base, { id: "default", name: "Reserved" }); } catch { threw = true; }
  assert(threw, "default id reserved");

  // switch active
  const switched = mod.setActiveProfile(base, "research-analyst");
  assert(switched.ok && switched.activeId === "research-analyst", "set active");
  assert(mod.resolveActiveAgentDir(base) === path.resolve(dir), "active dir resolves to profile dir");
  assert(mod.checkpointsDirForProfile(base, "research-analyst") === path.join(dir, "checkpoints"), "profile checkpoints dir");
  let badCheckpointId = false;
  try { mod.checkpointsDirForProfile(base, "../bad"); } catch { badCheckpointId = true; }
  assert(badCheckpointId, "checkpointsDirForProfile validates id");
  list = mod.listProfiles(base);
  assert(list.profiles.find((p) => p.id === "research-analyst").active && !list.profiles.find((p) => p.id === "default").active, "list marks active");
  threw = false;
  try { mod.setActiveProfile(base, "missing-profile"); } catch { threw = true; }
  assert(threw, "unknown active profile rejected");

  // Nook theme: default profile has no custom palette; set/normalize writes 0600 profile.json.
  list = mod.listProfiles(base);
  const defaultProfile = list.profiles.find((p) => p.id === "default");
  assert(defaultProfile.nookCustom === false && !("nook" in defaultProfile), "default profile exposes nookCustom:false and no nook");
  const nookInput = { primary: "#ABCDEF", secondary: "#FF9D76", accent: "#ff7f9e", eyes: "#1A1020" };
  const normalizedNook = { primary: "#abcdef", secondary: "#ff9d76", accent: "#ff7f9e", eyes: "#1a1020" };
  const themedDefault = mod.setProfileNookTheme(base, "default", nookInput);
  assert(themedDefault.nookCustom === true && JSON.stringify(themedDefault.nook) === JSON.stringify(normalizedNook), "setProfileNookTheme returns normalized lowercase theme + nookCustom:true: " + JSON.stringify(themedDefault.nook));
  const defaultMetaPath = path.join(base, "profile.json");
  assert(existsSync(defaultMetaPath), "profile.json written for default profile");
  assert((statSync(defaultMetaPath).mode & 0o777) === 0o600, "profile.json written with 0600 mode: " + (statSync(defaultMetaPath).mode & 0o777).toString(8));
  const defaultMeta = JSON.parse(readFileSync(defaultMetaPath, "utf8"));
  assert(JSON.stringify(defaultMeta.nook) === JSON.stringify(normalizedNook), "profile.json contains normalized nook: " + JSON.stringify(defaultMeta.nook));

  // Invalid themes throw clear errors and leave the stored palette intact.
  for (const [label, bad] of [
    ["missing field", { primary: "#abcdef", secondary: "#ff9d76", accent: "#ff7f9e" }],
    ["bad hex", { primary: "#zzzzzz", secondary: "#ff9d76", accent: "#ff7f9e", eyes: "#1a1020" }],
    ["non-object", 42],
  ]) {
    let badError = null;
    try { mod.setProfileNookTheme(base, "default", bad); } catch (error) { badError = error; }
    assert(badError && /Invalid Nook theme/.test(String(badError?.message || badError)), "invalid Nook theme (" + label + ") throws clear error: " + String(badError?.message || badError));
  }
  assert(JSON.stringify(JSON.parse(readFileSync(defaultMetaPath, "utf8")).nook) === JSON.stringify(normalizedNook), "invalid Nook updates leave stored theme intact");

  // Missing/undefined theme must reject and preserve palette; only explicit null resets.
  for (const [label, invoke] of [
    ["omitted", () => mod.setProfileNookTheme(base, "default")],
    ["undefined", () => mod.setProfileNookTheme(base, "default", undefined)],
  ]) {
    let missingError = null;
    try { invoke(); } catch (error) { missingError = error; }
    assert(missingError && /required/i.test(String(missingError?.message || missingError)), "missing Nook theme rejected (" + label + "): " + String(missingError?.message || missingError));
  }
  assert(JSON.stringify(JSON.parse(readFileSync(defaultMetaPath, "utf8")).nook) === JSON.stringify(normalizedNook), "missing Nook theme leaves stored palette intact");

  // Clone from a themed profile copies nook into the new profile.
  const themedClone = mod.createProfile(base, { id: "themed-copy", name: "Themed Copy", cloneFrom: "default" });
  assert(themedClone.nookCustom === true && JSON.stringify(themedClone.nook) === JSON.stringify(normalizedNook), "clone from themed profile copies nook: " + JSON.stringify(themedClone.nook));
  const clonedProfileMetaPath = path.join(themedClone.agentDir, "profile.json");
  assert(JSON.stringify(JSON.parse(readFileSync(clonedProfileMetaPath, "utf8")).nook) === JSON.stringify(normalizedNook), "cloned profile.json stores copied nook");
  assert((statSync(clonedProfileMetaPath).mode & 0o777) === 0o600, "cloned profile.json written with 0600 mode");

  // export excludes secrets / settings / memory db
  const exported = mod.exportProfile(base, "default");
  const json = mod.exportProfileJson(base, "default");
  assert(exported.schema === 1 && exported.docs["SOUL.md"].includes("Core values") && exported.docs["USER.md"].includes("Prefers concise"), "export includes canonical docs");
  assert(!json.includes("sk-secret-profile-key") && !json.includes("auth.json") && !json.includes("uncheckpointed wal row") && !json.includes("defaultModel"), "export excludes secrets/memory/settings");
  assert(!("auth" in exported) && !("models" in exported), "export shape has no auth/models");
  assert(JSON.stringify(exported.nook) === JSON.stringify(normalizedNook), "export includes normalized nook: " + JSON.stringify(exported.nook));
  const exportedProfile = mod.exportProfile(base, "research-analyst");
  assert(exportedProfile.docs["SOUL.md"].includes("Customized profile soul"), "export reads canonical profile doc");

  // import creates new id, writes canonical docs, no secrets
  const imported = mod.importProfile(base, json);
  assert(imported.id === "default-2" && imported.name === "Default", "import resolves id collision: " + imported.id);
  assert(existsSync(path.join(imported.agentDir, "memory", "soul.md")) && readFileSync(path.join(imported.agentDir, "memory", "soul.md"), "utf8").includes("Core values"), "import wrote canonical docs");
  assert(existsSync(path.join(imported.agentDir, "memory", "01-user.md")), "import wrote canonical user doc");
  assert(!existsSync(path.join(imported.agentDir, "auth.json")), "import carries no auth");
  assert(imported.nookCustom === true && JSON.stringify(imported.nook) === JSON.stringify(normalizedNook), "import applies nook from export: " + JSON.stringify(imported.nook));
  assert(JSON.stringify(JSON.parse(readFileSync(path.join(imported.agentDir, "profile.json"), "utf8")).nook) === JSON.stringify(normalizedNook), "imported profile.json contains nook");
  let badNookImport = null;
  try {
    mod.importProfile(base, {
      schema: 1,
      profile: { id: "bad-nook-persona", name: "Bad Nook" },
      docs: { "SOUL.md": "# Soul\nBad nook\n" },
      nook: { primary: "#abcdef", secondary: "#ff9d76", accent: "#ff7f9e", eyes: "not-a-color" },
    });
  } catch (error) { badNookImport = error; }
  assert(badNookImport && /Invalid Nook theme/.test(String(badNookImport?.message || badNookImport)), "import rejects invalid nook: " + String(badNookImport?.message || badNookImport));
  // Import validates the palette after creating the profile directory; clean up the rejected partial dir.
  rmSync(path.join(configRoot, "profiles", "bad-nook-persona"), { recursive: true, force: true });
  const imported2 = mod.importProfile(base, { schema: 1, profile: { id: "custom-persona", name: "Imported Persona", description: "From export" }, docs: { "SOUL.md": "# Soul\nImported\n" } });
  assert(imported2.id === "custom-persona" && imported2.description === "From export" && imported2.docs.agents, "import with explicit id fills defaults");
  let badImport = false;
  try { mod.importProfile(base, "{not json"); } catch { badImport = true; }
  assert(badImport, "invalid import JSON rejected");

  // delete guards + active reset; deleting profile keeps base data intact
  let delDefault = false;
  try { mod.deleteProfile(base, "default"); } catch { delDefault = true; }
  assert(delDefault, "default profile cannot be deleted");
  const removed = mod.deleteProfile(base, "research-analyst");
  assert(removed.ok && removed.activeId === "default" && !existsSync(dir), "deleting active profile resets active to default + removes dir");
  assert(mod.resolveActiveAgentDir(base) === path.resolve(base), "active dir back to default");
  assert(existsSync(path.join(base, "auth.json")) && readFileSync(path.join(base, "auth.json"), "utf8").includes("sk-secret-profile-key"), "base auth untouched after deleting profile with auth symlink");
  assert(existsSync(baseDbPath) && existsSync(path.join(base, "memory", "soul.md")), "base memory/docs untouched by profile delete");

  // Reset Nook theme with null removes custom palette; deleting a themed profile still works.
  const resetDefault = mod.setProfileNookTheme(base, "default", null);
  assert(resetDefault.nookCustom === false && !("nook" in resetDefault), "setProfileNookTheme(null) removes custom theme (nookCustom:false, no nook)");
  const resetMeta = JSON.parse(readFileSync(defaultMetaPath, "utf8"));
  assert(!("nook" in resetMeta), "profile.json has no nook key after reset: " + JSON.stringify(resetMeta));
  assert((statSync(defaultMetaPath).mode & 0o777) === 0o600, "profile.json remains 0600 after reset");
  const removedThemed = mod.deleteProfile(base, "themed-copy");
  assert(removedThemed.ok && !existsSync(themedClone.agentDir), "deleting a themed profile removes its directory");

  // Reserved Windows device names are rejected before create/import.
  for (const badId of ["con", "prn", "aux", "nul", "com1", "com9", "lpt1", "lpt9"]) {
    let createError = null;
    try { mod.createProfile(base, { id: badId, name: "Reserved" }); } catch (error) { createError = error; }
    assert(createError, "reserved id rejected on create: " + badId);
    let importError = null;
    try { mod.importProfile(base, { schema: 1, profile: { id: badId, name: "Reserved" }, docs: { "SOUL.md": "# Soul\n" } }); } catch (error) { importError = error; }
    assert(importError, "reserved id rejected on import: " + badId);
  }

  // Symlinked profile directories are never listed or usable.
  const linkPath = path.join(configRoot, "profiles", "link");
  symlinkSync(path.join("..", "agent"), linkPath);
  assert(!mod.listProfiles(base).profiles.some((profile) => profile.id === "link"), "symlinked profile dir hidden from listProfiles");
  for (const [label, invoke] of [
    ["set-active", () => mod.setActiveProfile(base, "link")],
    ["export", () => mod.exportProfile(base, "link")],
    ["delete", () => mod.deleteProfile(base, "link")],
    ["prepare", () => mod.prepareProfileRuntime(base, "link")],
  ]) {
    let symlinkError = null;
    try { invoke(); } catch (error) { symlinkError = error; }
    assert(symlinkError, "symlinked profile rejected by " + label);
  }
  rmSync(linkPath);

  // inheritFile uses lstat and never follows dangling/outside symlinks.
  const danglingProfile = mod.createProfile(base, { id: "dangling-auth", name: "Dangling Auth" });
  const outsideTarget = path.join(tmp, "outside-auth-target.json");
  const danglingAuth = path.join(danglingProfile.agentDir, "auth.json");
  symlinkSync(outsideTarget, danglingAuth);
  mod.prepareProfileRuntime(base, "dangling-auth");
  assert(!existsSync(outsideTarget), "dangling auth symlink does not write outside profile");
  assert(lstatSync(danglingAuth).isSymbolicLink(), "dangling auth symlink left untouched by inheritance");
  writeFileSync(outsideTarget, "outside-secret-unchanged", "utf8");
  const linkedProfile = mod.createProfile(base, { id: "linked-auth", name: "Linked Auth" });
  const linkedAuth = path.join(linkedProfile.agentDir, "auth.json");
  symlinkSync(outsideTarget, linkedAuth);
  mod.prepareProfileRuntime(base, "linked-auth");
  assert(readFileSync(outsideTarget, "utf8") === "outside-secret-unchanged", "existing outside auth symlink target unchanged by inheritance");

  // Inherited settings strip absolute sessionDir and anchor relative resource paths.
  writeFileSync(path.join(base, "settings.json"), JSON.stringify({
    defaultProvider: "base-provider",
    defaultModel: "base-model",
    sessionDir: path.join(tmp, "shared-sessions"),
    packages: ["./my-package", "npm:pi-demo"],
    skills: ["./my-skills", "builtin:mcp"],
    prompts: ["prompts/custom.md"],
    themes: ["!./themes/skip"],
    extensions: ["./my-ext.ts"],
  }, null, 2));
  const normProfile = mod.createProfile(base, { id: "inherit-norm", name: "Inherit Norm" });
  mod.prepareProfileRuntime(base, "inherit-norm");
  const normSettings = JSON.parse(readFileSync(path.join(normProfile.agentDir, "settings.json"), "utf8"));
  assert(normSettings.defaultProvider === "base-provider" && normSettings.defaultModel === "base-model", "named profile inherits base settings");
  assert(!("sessionDir" in normSettings), "inherited settings strip absolute sessionDir");
  assert(normSettings.packages[0] === path.resolve(base, "my-package") && normSettings.packages[1] === "npm:pi-demo", "relative package path anchored to base dir, npm spec preserved");
  assert(normSettings.skills[0] === path.resolve(base, "my-skills") && normSettings.skills[1] === "builtin:mcp", "relative skill path anchored, builtin spec preserved");
  assert(normSettings.prompts[0] === path.resolve(base, "prompts/custom.md"), "relative prompt path anchored");
  assert(normSettings.themes[0] === "!" + path.resolve(base, "themes/skip"), "exclusion relative theme path anchored");
  assert(normSettings.extensions[0] === path.resolve(base, "my-ext.ts"), "relative extension path anchored");
  assert(existsSync(path.join(normProfile.agentDir, "sessions")) && !existsSync(path.join(tmp, "shared-sessions")), "inherited profile sessions stay isolated under profile dir");

  // profiles.json preserves unknown top-level keys and future version markers.
  const stateFile = path.join(configRoot, "profiles.json");
  writeFileSync(stateFile, JSON.stringify({ version: 2, activeId: "default", futureTop: { keep: true } }, null, 2));
  mod.setActiveProfile(base, "inherit-norm");
  let stateRaw = JSON.parse(readFileSync(stateFile, "utf8"));
  assert(stateRaw.version === 2 && stateRaw.futureTop?.keep === true && stateRaw.activeId === "inherit-norm", "setActive preserves unknown profiles.json keys and version");
  mod.deleteProfile(base, "inherit-norm");
  stateRaw = JSON.parse(readFileSync(stateFile, "utf8"));
  assert(stateRaw.version === 2 && stateRaw.futureTop?.keep === true && stateRaw.activeId === "default", "delete preserves unknown profiles.json keys and version");

  // 31/32-char id collision imports complete within a bounded timeout and allocate distinct valid ids.
  const collisionScript = `
    import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
    import os from "node:os";
    import path from "node:path";
    import { pathToFileURL } from "node:url";
    const mod = await import(pathToFileURL(${JSON.stringify("/tmp/profiles-mod.mjs")}).href);
    const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
    const tmp = mkdtempSync(path.join(os.tmpdir(), "profiles-collision-"));
    try {
      const base = path.join(tmp, "pi-nook", "agent");
      mkdirSync(base, { recursive: true });
      const id32 = "a".repeat(32);
      mod.createProfile(base, { id: id32, name: "Long Id 32" });
      const exp32 = mod.exportProfileJson(base, id32);
      const i1 = mod.importProfile(base, exp32);
      const i2 = mod.importProfile(base, exp32);
      for (const id of [i1.id, i2.id]) assert(id !== id32 && id.length <= 32 && /^[a-z0-9][a-z0-9-]{0,31}$/.test(id), "valid distinct 32-char collision id: " + id);
      assert(i1.id !== i2.id, "32-char id imports allocate distinct ids");
      const id31 = "b".repeat(31);
      mod.createProfile(base, { id: id31, name: "Long Id 31" });
      const exp31 = mod.exportProfileJson(base, id31);
      const j1 = mod.importProfile(base, exp31);
      const j2 = mod.importProfile(base, exp31);
      for (const id of [j1.id, j2.id]) assert(id !== id31 && id.length <= 32 && /^[a-z0-9][a-z0-9-]{0,31}$/.test(id), "valid distinct 31-char collision id: " + id);
      assert(j1.id !== j2.id, "31-char id imports allocate distinct ids");
      console.log("COLLISION_OK");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  `;
  const collisionRun = spawnSync(process.execPath, ["--input-type=module", "-e", collisionScript], {
    encoding: "utf8",
    timeout: 5000,
  });
  assert(collisionRun.status === 0 && String(collisionRun.stdout || "").includes("COLLISION_OK"), "31/32-char import collision completes within timeout: " + (collisionRun.error?.message || collisionRun.stderr || collisionRun.stdout));

  console.log("PROFILES_OK");
} finally {
  try { db.close(); } catch {}
  rmSync(tmp, { recursive: true, force: true });
}

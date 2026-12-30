/**
 * profiles — Agent Profiles: isolated dirs, canonical SOUL/USER/AGENTS docs +
 * legacy mirrors, clone docs/memory, active switching, export/import without
 * secrets, delete guards and path validation.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

await build({ entryPoints: ["electron/profiles.ts"], bundle: true, format: "esm", outfile: "/tmp/profiles-mod.mjs", platform: "node" });
const mod = await import(pathToFileURL("/tmp/profiles-mod.mjs").href);
const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-profiles-"));
const base = path.join(tmp, "agent");
mkdirSync(path.join(base, "memory"), { recursive: true });
writeFileSync(path.join(base, "soul.md"), "# Soul\nCore values\n");
writeFileSync(path.join(base, "01-user.md"), "# User\nPrefers concise replies\n");
writeFileSync(path.join(base, "AGENTS.md"), "# Agent Notes\n");
writeFileSync(path.join(base, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "sk-secret-profile-key-123456" } }), { mode: 0o600 });
writeFileSync(path.join(base, "settings.json"), JSON.stringify({ defaultModel: "m" }));
writeFileSync(path.join(base, "memory", "memory.db"), "SQLITE-FAKE-DATA");

try {
  let list = mod.listProfiles(base);
  assert(list.activeId === "default" && list.profiles.length === 1 && list.profiles[0].isDefault && list.profiles[0].active, "default profile listed active");
  assert(list.profiles[0].docs.soul && list.profiles[0].docs.user && list.profiles[0].docs.agents, "default docs detected via legacy names");
  assert(mod.resolveActiveAgentDir(base) === path.resolve(base), "resolve default dir");

  // create with clone from default
  const created = mod.createProfile(base, { name: "Research Analyst", description: "Deep research persona", cloneFrom: "default" });
  assert(created.id === "research-analyst" && !created.isDefault && !created.active, "profile created with slug id");
  const dir = created.agentDir;
  assert(existsSync(path.join(dir, "SOUL.md")) && existsSync(path.join(dir, "soul.md")), "canonical SOUL.md + legacy mirror");
  assert(readFileSync(path.join(dir, "SOUL.md"), "utf8").includes("Core values"), "clone copied default docs");
  assert(readFileSync(path.join(dir, "USER.md"), "utf8").includes("Prefers concise replies"), "clone copied user doc");
  assert(existsSync(path.join(dir, "memory", "memory.db")), "clone copied memory db");
  assert(!existsSync(path.join(dir, "auth.json")) && !existsSync(path.join(dir, "models.json")), "clone never copies secrets/config");

  // create with explicit id + templates
  const blank = mod.createProfile(base, { id: "ops-bot", name: "Ops Bot" });
  assert(blank.id === "ops-bot" && existsSync(path.join(blank.agentDir, "SOUL.md")), "blank profile has default docs");
  let threw = false;
  try { mod.createProfile(base, { id: "ops-bot", name: "Duplicate" }); } catch { threw = true; }
  assert(threw, "duplicate id rejected");
  threw = false;
  try { mod.createProfile(base, { id: "../escape", name: "Evil" }); } catch { threw = true; }
  assert(threw, "traversal id rejected");

  // switch active
  const switched = mod.setActiveProfile(base, "research-analyst");
  assert(switched.ok && switched.activeId === "research-analyst", "set active");
  assert(mod.resolveActiveAgentDir(base) === path.resolve(dir), "active dir resolves to profile dir");
  list = mod.listProfiles(base);
  assert(list.profiles.find((p) => p.id === "research-analyst").active && !list.profiles.find((p) => p.id === "default").active, "list marks active");
  threw = false;
  try { mod.setActiveProfile(base, "missing-profile"); } catch { threw = true; }
  assert(threw, "unknown active profile rejected");

  // export excludes secrets / settings / memory db
  const exported = mod.exportProfile(base, "default");
  const json = mod.exportProfileJson(base, "default");
  assert(exported.schema === 1 && exported.docs["SOUL.md"].includes("Core values") && exported.docs["USER.md"].includes("Prefers concise"), "export includes canonical docs");
  assert(!json.includes("sk-secret-profile-key") && !json.includes("auth.json") && !json.includes("SQLITE-FAKE-DATA") && !json.includes("defaultModel"), "export excludes secrets/memory/settings");
  assert(!("auth" in exported) && !("models" in exported), "export shape has no auth/models");

  // import creates new id, writes docs, no secrets
  const imported = mod.importProfile(base, json);
  assert(imported.id === "default-2" && imported.name === "Default", "import resolves id collision: " + imported.id);
  assert(readFileSync(path.join(imported.agentDir, "SOUL.md"), "utf8").includes("Core values"), "import wrote docs");
  assert(!existsSync(path.join(imported.agentDir, "auth.json")), "import carries no auth");
  const imported2 = mod.importProfile(base, { schema: 1, profile: { id: "custom-persona", name: "Imported Persona", description: "From export" }, docs: { "SOUL.md": "# Soul\nImported\n" } });
  assert(imported2.id === "custom-persona" && imported2.description === "From export" && imported2.docs.agents, "import with explicit id fills defaults");
  let badImport = false;
  try { mod.importProfile(base, "{not json"); } catch { badImport = true; }
  assert(badImport, "invalid import JSON rejected");

  // delete guards + active reset
  let delDefault = false;
  try { mod.deleteProfile(base, "default"); } catch { delDefault = true; }
  assert(delDefault, "default profile cannot be deleted");
  const removed = mod.deleteProfile(base, "research-analyst");
  assert(removed.ok && removed.activeId === "default" && !existsSync(dir), "deleting active profile resets active to default + removes dir");
  assert(mod.resolveActiveAgentDir(base) === path.resolve(base), "active dir back to default");

  console.log("PROFILES_OK");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";

const assert = (c, m) => { if (!c) throw new Error("ASSERT: " + m); };
const tmp = mkdtempSync(path.join(os.tmpdir(), "memory-db-test-"));
const agentDir = path.join(tmp, "agent");
const memDir = path.join(agentDir, "memory");
mkdirSync(memDir, { recursive: true });
writeFileSync(path.join(memDir, "soul.md"), "# Soul\nCore identity SOUL_BODY\n", "utf8");
writeFileSync(path.join(memDir, "01-user.md"), "# User\nUser prefers short replies USER_BODY\n", "utf8");
writeFileSync(path.join(agentDir, "AGENTS.md"), "# Instructions\nLearning protocol AGENTS_BODY\n", "utf8");
writeFileSync(path.join(memDir, "02-preferences.md"), "# Preferences\n\n## UI\n- Prefers dark theme PREF_BODY\n- Uses English UI UI_BODY\n\n## Work\n- Always verify changes VERIFY_BODY\n", "utf8");
writeFileSync(path.join(memDir, "03-workspace.md"), "# Workspace\n\n## Repo\n- Main repo lives in ~/projects/pi-nook\n  SECRET_FACT_BODY detail\n  - sub-bullet detail\n", "utf8");
writeFileSync(path.join(memDir, "04-lessons.md"), "# Lessons\n\n- Use WAL mode WAL_BODY\n- Never patch node_modules NM_BODY\n", "utf8");

process.env.PI_CODING_AGENT_DIR = agentDir;
const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const db = await jiti.import(new URL("../../agent/extensions/memory-db.ts", import.meta.url).pathname);

const r1 = db.initializeMemory(agentDir);
assert(r1.migrated >= 6, "migrated facts: " + r1.migrated);
assert(r1.archiveDir && existsSync(r1.archiveDir), "archive dir exists");
const archived = readdirSync(r1.archiveDir).sort();
assert(archived.includes("02-preferences.md") && archived.includes("03-workspace.md") && archived.includes("04-lessons.md"), "legacy files archived: " + archived.join(","));
assert(!existsSync(path.join(memDir, "02-preferences.md")), "legacy file moved");
assert(existsSync(path.join(memDir, "soul.md")) && existsSync(path.join(memDir, "01-user.md")), "protected docs kept");
assert(db.readDoc(agentDir, "AGENTS.md").content.includes("AGENTS_BODY"), "agents doc readable");

// Idempotent migration
const facts1 = db.listFacts(agentDir);
const limitedFacts = db.listFacts(agentDir, { limit: 2 });
assert(limitedFacts.length === 2 && limitedFacts.every((f, i) => f.id === facts1[i].id), "listFacts limit preserves id order");
const r2 = db.initializeMemory(agentDir);
assert(r2.migrated === 0 && db.listFacts(agentDir).length === facts1.length, "migration idempotent");
assert(facts1.length >= 6, "facts present");
for (const f of facts1) {
  assert(/^mem-\d{3,}$/.test(f.id), "stable id format " + f.id);
  assert(f.title.length > 0 && f.title.length <= 120, "title bounded");
  assert("bodyChars" in f && typeof f.bodyChars === "number", "summary bodyChars");
}
// Migration parsing keeps continuation lines and section tags
const repoFact = facts1.find((f) => f.title.includes("Main repo")) || facts1.find((f) => f.title.length > 0);
assert(repoFact, "repo fact exists");
const allBody = db.exportAllFacts(agentDir).map((f) => f.body).join("\n");
assert(allBody.includes("Main repo lives in ~/projects/pi-nook") && allBody.includes("SECRET_FACT_BODY detail"), "body contains fact");
assert(allBody.includes("sub-bullet detail"), "continuation line kept");
const repoFull = db.exportAllFacts(agentDir).find((f) => f.body.includes("SECRET_FACT_BODY"));
assert(repoFull.tags.includes("workspace"), "base tag workspace");
assert(repoFull.tags.some((t) => t.includes("repo")), "section tag repo: " + repoFull.tags.join(","));

// FTS search + prefix + special chars
const s1 = db.searchFacts(agentDir, "prefers");
assert(s1.length >= 1 && s1[0].id.startsWith("mem-"), "search finds prefers");
const s2 = db.searchFacts(agentDir, "SECRET_FACT");
assert(s2.length >= 1 && s2[0].snippet.includes("["), "search prefix + snippet highlight");
const s3 = db.searchFacts(agentDir, 'prefers "AND" OR * ()');
assert(Array.isArray(s3), "special chars sanitized");
const s4 = db.searchFacts(agentDir, "zzzznotfound");
assert(s4.length === 0, "no results for unknown");

// CRUD
const added = db.addFact(agentDir, { title: "New fact", body: "Some NEW_BODY detail", tags: "Test, #UI, ui" });
assert(added.id === "mem-007" || /^mem-\d+$/.test(added.id), "new id " + added.id);
assert(added.tags.length === 2 && added.tags.includes("test") && added.tags.includes("ui"), "tags normalized: " + added.tags.join(","));
assert(db.getFact(agentDir, added.id).body.includes("NEW_BODY"), "get fact");
assert(db.searchFacts(agentDir, "NEW_BODY").some((r) => r.id === added.id), "search new fact");
const updated = db.updateFact(agentDir, added.id, { title: "Renamed fact", tags: ["renamed"] });
assert(updated.title === "Renamed fact" && updated.tags[0] === "renamed", "update fact");
assert(db.searchFacts(agentDir, "Renamed").some((r) => r.id === added.id), "fts trigger update");
assert(db.listFacts(agentDir, { tag: "renamed" }).length === 1, "tag filter");
assert(db.deleteFact(agentDir, added.id) === true, "delete fact");
assert(db.getFact(agentDir, added.id) === null, "deleted fact gone");
assert(db.searchFacts(agentDir, "NEW_BODY").length === 0, "fts trigger delete");

// Validation + protected docs
for (const bad of [{ title: "", body: "x" }, { title: "x".repeat(121), body: "x" }, { title: "ok", body: "x".repeat(200 * 1024 + 1) }]) {
  let threw = false;
  try { db.addFact(agentDir, bad); } catch { threw = true; }
  assert(threw, "invalid fact rejected: " + JSON.stringify(bad).slice(0, 50));
}
let soulEmpty = false;
try { db.writeDoc(agentDir, "soul.md", "  \n"); } catch { soulEmpty = true; }
assert(soulEmpty, "soul cannot be emptied");
let badDoc = false;
try { db.readDoc(agentDir, "../escape.md"); } catch { badDoc = true; }
assert(badDoc, "unknown doc rejected");
const docs = db.listDocs(agentDir);
assert(docs.length === 3 && docs.find((d) => d.name === "soul.md").exists && docs.find((d) => d.name === "AGENTS.md").kind === "agents", "docs list");
db.writeDoc(agentDir, "01-user.md", "# User\nUPDATED_USER\n");
assert(db.readDoc(agentDir, "01-user.md").content.includes("UPDATED_USER"), "write doc atomic");
const info = db.getMemoryIndexInfo(agentDir);
assert(info.indexText.includes("mem-001 — ") && !info.indexText.includes("SECRET_FACT_BODY"), "index has titles not bodies");
assert(info.indexBytes > 0 && info.warning === null, "index info");
assert(db.buildFactIndexText([{ id: "mem-999", title: "A".repeat(10), tags: ["t1"], updatedAt: 1, bodyChars: 1 }]).includes("### t1"), "index grouping");
// P2 regression: default listFacts/index semantics must not silently truncate >500 facts.
{
  const bulkDir = path.join(tmp, "bulk-agent");
  mkdirSync(path.join(bulkDir, "memory"), { recursive: true });
  const bulkTotal = 520;
  for (let i = 1; i <= bulkTotal; i += 1) {
    db.addFact(bulkDir, { title: `Bulk fact ${i}`, body: `Bulk body ${i}`, tags: ["bulk"] });
  }
  const bulkAll = db.listFacts(bulkDir);
  assert(bulkAll.length === bulkTotal, "listFacts default returns all facts beyond 500: " + bulkAll.length);
  assert(bulkAll[bulkTotal - 1].title === `Bulk fact ${bulkTotal}`, "listFacts reaches last fact beyond 500");
  const bulkTagged = db.listFacts(bulkDir, { tag: "bulk" });
  assert(bulkTagged.length === bulkTotal, "tag-filtered listFacts returns all facts beyond 500: " + bulkTagged.length);
  const bulkInfo = db.getMemoryIndexInfo(bulkDir);
  assert(bulkInfo.factCount === bulkTotal && bulkInfo.indexText.includes(`mem-${String(bulkTotal).padStart(3, "0")}`), "memory index count/text accurate beyond 500: " + bulkInfo.factCount);
  assert(db.listFacts(bulkDir, { limit: 501 }).length === 501, "explicit listFacts limit still bounded");
  db.closeMemoryDb(bulkDir);
}
console.log("MEMORY_DB_FACTS_OK", JSON.stringify({ migrated: r1.migrated, facts: info.factCount, indexBytes: info.indexBytes }));

// Extension prompt + tool test with a fresh agent dir
const extDir = path.join(tmp, "ext-agent");
const extMem = path.join(extDir, "memory");
mkdirSync(extMem, { recursive: true });
writeFileSync(path.join(extMem, "soul.md"), "SOUL_FULL_TEXT\n", "utf8");
writeFileSync(path.join(extMem, "01-user.md"), "USER_FULL_TEXT\n", "utf8");
writeFileSync(path.join(extDir, "AGENTS.md"), "AGENTS_FULL_TEXT\n", "utf8");
writeFileSync(path.join(extMem, "02-preferences.md"), "# Prefs\n- Fact title one\n  BODY_UNIQUE_SECRET_ONE\n- Fact title two\n  BODY_UNIQUE_SECRET_TWO\n", "utf8");
process.env.PI_CODING_AGENT_DIR = extDir;
const extMod = await jiti.import(new URL("../../agent/extensions/memory.ts", import.meta.url).pathname, { default: true });
const ext = extMod.default ?? extMod;
const hooks = {}, tools = {};
const pi = {
  on(e, h) { (hooks[e] ||= []).push(h); },
  registerTool(def) { tools[def.name] = def; },
  registerCommand() {},
  registerShortcut() {},
};
const notices = [];
const ctx = { mode: "rpc", hasUI: true, ui: { notify(t, k) { notices.push({ t, k }); }, setStatus() {} }, sessionManager: { getBranch: () => [] } };
ext(pi);
const ev = { systemPromptOptions: { sections: {} } };
const snapshots = [];
for (const h of hooks.before_agent_start || []) { const r = await h(ev, ctx); if (r?.message) snapshots.push(r.message); }
assert(ev.systemPromptOptions.sections.memory === undefined, "memory is a change-only context snapshot, not a system section");
const memSection = snapshots.map((m) => m.content).join("\n");
assert(memSection.includes("SOUL_FULL_TEXT") && memSection.includes("USER_FULL_TEXT"), "docs full in prompt");
assert(memSection.includes("## Memory index") && memSection.includes("Fact title one") && memSection.includes("mem-001"), "index in prompt");
assert(!memSection.includes("BODY_UNIQUE_SECRET_ONE") && !memSection.includes("BODY_UNIQUE_SECRET_TWO"), "fact bodies not in prompt");
assert(memSection.includes("memory get"), "tool hint in prompt");
assert(tools.memory && tools.memory.promptGuidelines.some((g) => g.includes("memory add")), "memory tool registered with guidelines");
const listRes = await tools.memory.execute("c1", { action: "list" }, null, null, ctx);
assert(listRes.content[0].text.includes("mem-001"), "tool list");
const getRes = await tools.memory.execute("c2", { action: "get", id: "mem-001" }, null, null, ctx);
assert(getRes.content[0].text.includes("BODY_UNIQUE_SECRET_ONE"), "tool get body");
const searchRes = await tools.memory.execute("c3", { action: "search", query: "UNIQUE" }, null, null, ctx);
assert(searchRes.content[0].text.includes("mem-001") || searchRes.content[0].text.includes("mem-002"), "tool search");
const addRes = await tools.memory.execute("c4", { action: "add", title: "Added via tool", body: "TOOL_BODY", tags: ["tool"] }, null, null, ctx);
assert(addRes.content[0].text.includes("Added mem-"), "tool add");
const addId = addRes.details.id;
const updRes = await tools.memory.execute("c5", { action: "update", id: addId, title: "Updated via tool", body: "TOOL_BODY2" }, null, null, ctx);
assert(updRes.content[0].text.includes(addId), "tool update");
const readDocRes = await tools.memory.execute("c6", { action: "read", file: "soul.md" }, null, null, ctx);
assert(readDocRes.content[0].text.includes("SOUL_FULL_TEXT"), "tool read doc");
const writeDocRes = await tools.memory.execute("c7", { action: "write", file: "01-user.md", content: "UPDATED_USER_FULL\n" }, null, null, ctx);
assert(writeDocRes.content[0].text.includes("Saved 01-user.md"), "tool write doc");
const delRes = await tools.memory.execute("c8", { action: "delete", id: addId }, null, null, ctx);
assert(delRes.content[0].text.includes("Deleted"), "tool delete");
const ev2 = { systemPromptOptions: { sections: {} } };
const snapshots2 = [];
for (const h of hooks.before_agent_start || []) { const r = await h(ev2, ctx); if (r?.message) snapshots2.push(r.message); }
assert(snapshots2.map((m) => m.content).join("\n").includes("UPDATED_USER_FULL"), "updated doc in next prompt snapshot");
// Cache invalidation: external protected-doc edits are reflected on the next turn.
writeFileSync(path.join(extMem, "soul.md"), "SOUL_EXTERNAL_UPDATE\n", "utf8");
const ev3 = { systemPromptOptions: { sections: {} } };
const snapshots3 = [];
for (const h of hooks.before_agent_start || []) { const r = await h(ev3, ctx); if (r?.message) snapshots3.push(r.message); }
const section3 = snapshots3.map((m) => m.content).join("\n");
assert(section3.includes("SOUL_EXTERNAL_UPDATE") && !section3.includes("SOUL_FULL_TEXT"), "external doc change invalidates memory section cache");
// Cache invalidation: external facts written through the DB layer are reflected on the next turn.
db.addFact(extDir, { title: "Externally persisted fact", body: "EXTERNAL_FACT_BODY", tags: ["external"] });
const ev4 = { systemPromptOptions: { sections: {} } };
const snapshots4 = [];
for (const h of hooks.before_agent_start || []) { const r = await h(ev4, ctx); if (r?.message) snapshots4.push(r.message); }
const section4 = snapshots4.map((m) => m.content).join("\n");
assert(section4.includes("Externally persisted fact") && !section4.includes("EXTERNAL_FACT_BODY"), "external DB fact write invalidates memory section cache");
// Cached section remains byte-stable across unchanged turns.
const ev5 = { systemPromptOptions: { sections: {} } };
const snapshots5 = [];
for (const h of hooks.before_agent_start || []) { const r = await h(ev5, ctx); if (r?.message) snapshots5.push(r.message); }
assert(snapshots5.map((m) => m.content).join("\n") === section4, "unchanged memory cache hit is byte-stable");
  const futureDir = path.join(tmp, "future-schema-agent");
  mkdirSync(path.join(futureDir, "memory"), { recursive: true });
  db.addFact(futureDir, { title: "Future fact", body: "FUTURE_BODY", tags: ["future"] });
  db.closeMemoryDb(futureDir);
  const futureDbPath = path.join(futureDir, "memory", "memory.db");
  const rawFutureDb = new DatabaseSync(futureDbPath);
  rawFutureDb.prepare("UPDATE meta SET value = '2' WHERE key = 'schema_version'").run();
  rawFutureDb.close();
  const futureDbBytes = readFileSync(futureDbPath);
  let futureListErr = null;
  try { db.listFacts(futureDir); } catch (error) { futureListErr = error; }
  assert(futureListErr instanceof Error && /schema version 2/i.test(futureListErr.message), "future schema rejects reads clearly: " + (futureListErr && futureListErr.message));
  let futureInitErr = null;
  try { db.initializeMemory(futureDir); } catch (error) { futureInitErr = error; }
  assert(futureInitErr instanceof Error && /schema version 2/i.test(futureInitErr.message), "future schema rejects initialize clearly: " + (futureInitErr && futureInitErr.message));
  let futureAddErr = null;
  try { db.addFact(futureDir, { title: "Nope", body: "Nope", tags: [] }); } catch (error) { futureAddErr = error; }
  assert(futureAddErr instanceof Error && /schema version 2/i.test(futureAddErr.message), "future schema rejects writes clearly: " + (futureAddErr && futureAddErr.message));
  const verifyFutureDb = new DatabaseSync(futureDbPath);
  const futureVersion = verifyFutureDb.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  const futureFactCount = verifyFutureDb.prepare("SELECT COUNT(*) AS count FROM facts").get();
  verifyFutureDb.close();
  assert(String(futureVersion.value) === "2", "schema_version remains 2 after refused operations: " + futureVersion.value);
  assert(Number(futureFactCount.count) === 1, "future schema facts untouched");
  assert(readFileSync(futureDbPath).equals(futureDbBytes), "future schema database bytes unchanged");
  assert(!readdirSync(path.join(futureDir, "memory")).some((name) => name.includes(".corrupt-")), "unsupported future schema not quarantined as corruption");

  console.log("MEMORY_EXTENSION_OK");

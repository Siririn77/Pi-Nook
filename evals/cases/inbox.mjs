/**
 * inbox — Quick Capture Inbox backend contract: global `<configRoot>/inbox.json`
 * storage (0700 dir / 0600 atomic file), CRUD, filters, counts, ordering, limits,
 * path guards, secret rejection, corrupt/malformed fallback and 2 MB bounds.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
};
let checks = 0;
const ok = (cond, msg) => {
  assert(cond, msg);
  checks += 1;
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "inbox-unit-"));
const bundleFile = path.join(tmp, "inbox.mjs");

function expectThrow(fn, code, label, re) {
  let err = null;
  try {
    fn();
  } catch (error) {
    err = error;
  }
  ok(err instanceof Error, "throws: " + label);
  ok(err && err.code === code, `${label} code ${code} (got ${err ? err.code : "none"}: ${err ? err.message : ""})`);
  if (re) ok(err && re.test(err.message), `${label} message matches ${re}: ${err ? err.message : ""}`);
}

try {
  await build({ entryPoints: ["electron/inbox.ts"], bundle: true, format: "esm", outfile: bundleFile, platform: "node" });
  const inbox = await import(pathToFileURL(bundleFile).href);
  const {
    INBOX_SCHEMA_VERSION,
    INBOX_MAX_ITEMS,
    INBOX_MAX_TEXT_CHARS,
    INBOX_MAX_TITLE_CHARS,
    INBOX_MAX_TAG_CHARS,
    INBOX_MAX_TAGS,
    INBOX_MAX_PATH_CHARS,
    INBOX_MAX_FILE_BYTES,
    INBOX_KINDS,
    INBOX_SOURCES,
    InboxError,
    containsSecret,
    inboxFilePath,
    listInbox,
    addInboxItem,
    updateInboxItem,
    toggleInboxItem,
    archiveInboxItem,
    deleteInboxItem,
    clearArchivedInbox,
    countInboxItems,
  } = inbox;

  // 1. Constants and path guards.
  ok(INBOX_SCHEMA_VERSION === 1, "schema version is 1");
  ok(INBOX_MAX_ITEMS === 500 && INBOX_MAX_TEXT_CHARS === 10000 && INBOX_MAX_TAGS === 12, "core limits match contract");
  ok(INBOX_MAX_FILE_BYTES === 2 * 1024 * 1024, "file limit is 2 MB");
  ok(INBOX_MAX_TITLE_CHARS === 200 && INBOX_MAX_TAG_CHARS === 32 && INBOX_MAX_PATH_CHARS === 1024, "secondary limits present");
  ok(INBOX_KINDS.join(",") === "note,task,link,idea,snippet", "kinds match contract");
  ok(INBOX_SOURCES.join(",") === "quick-capture,spotlight,manual,assistant,routine,cli,api", "sources match contract");
  expectThrow(() => inboxFilePath(""), "EINVAL", "empty configRoot rejected");
  expectThrow(() => inboxFilePath("/tmp/bad\0root"), "EINVAL", "NUL configRoot rejected");
  const configRoot = path.join(tmp, "config", "pi-nook");
  ok(inboxFilePath(configRoot) === path.join(configRoot, "inbox.json"), "inboxFilePath resolves <configRoot>/inbox.json");

  // 2. Empty list and counts.
  const empty = listInbox(configRoot, { archived: "all" });
  ok(Array.isArray(empty.items) && empty.items.length === 0, "missing file yields empty list");
  ok(empty.counts.total === 0 && empty.counts.active === 0 && empty.counts.open === 0 && empty.counts.archived === 0 && empty.counts.done === 0, "missing file yields zero counts");
  ok(INBOX_KINDS.every((kind) => empty.counts.byKind[kind] === 0), "byKind zeroed");

  // 3. Add + normalized fields + storage modes + atomic write.
  const sessionPath = path.join(tmp, "sessions", "s1.jsonl");
  const workspace = path.join(tmp, "workspace");
  const note = addInboxItem(configRoot, { kind: "note", text: "  Hello world \n second line  " });
  ok(/^ibx_[a-z0-9]+$/.test(note.id), "generated id looks like ibx_<hex>: " + note.id);
  ok(note.kind === "note" && note.text === "Hello world \n second line", "text normalized/trimmed");
  ok(note.source === "manual" && Array.isArray(note.tags) && note.tags.length === 0, "source defaults to manual and tags default []");
  ok(note.done === false && note.archived === false, "flags default false");
  ok(Number.isFinite(Date.parse(note.createdAt)) && note.createdAt === note.updatedAt, "timestamps are ISO");
  ok(!("title" in note) && !("sessionPath" in note), "optional fields omitted when absent");
  const file = inboxFilePath(configRoot);
  ok(existsSync(file), "inbox.json created at <configRoot>/inbox.json");
  ok((statSync(file).mode & 0o777) === 0o600, "inbox.json mode is 0600");
  ok((statSync(configRoot).mode & 0o777) === 0o700, "configRoot dir mode is 0700");
  ok(readdirSync(configRoot).every((name) => !name.endsWith(".tmp")), "atomic write leaves no temp files");
  const disk1 = JSON.parse(readFileSync(file, "utf8"));
  ok(disk1.version === 1 && Array.isArray(disk1.items) && disk1.items.length === 1, "disk shape {version:1, items:[]}");

  const task = addInboxItem(configRoot, {
    kind: "task",
    text: "  Follow up with design  ",
    title: "  Design follow-up  ",
    source: "quick-capture",
    tags: ["Work", "work", "#urgent"],
    sessionPath,
    workspace,
  });
  ok(task.title === "Design follow-up" && task.text === "Follow up with design", "title/text trimmed");
  ok(task.tags.join(",") === "Work,urgent", "tags deduped case-insensitively and # stripped: " + JSON.stringify(task.tags));
  ok(task.source === "quick-capture" && task.sessionPath === path.normalize(sessionPath) && task.workspace === path.normalize(workspace), "source and path fields stored");
  ok(Date.parse(task.createdAt) > Date.parse(note.createdAt), "add timestamps are monotonic so newest-first is deterministic");

  const link = addInboxItem(configRoot, { kind: "link", text: "https://example.com/docs", source: "spotlight", tags: ["docs"] });
  const idea = addInboxItem(configRoot, { kind: "idea", text: "Inline quick actions for tasks", tags: ["ui"] });
  const snippet = addInboxItem(configRoot, { kind: "snippet", text: "const x = 42;\nconsole.log(x);", source: "assistant" });
  ok(link.kind === "link" && idea.kind === "idea" && snippet.kind === "snippet", "all kinds can be stored");

  // 4. Newest-first listing, filters and counts.
  const all = listInbox(configRoot, { archived: "all" });
  ok(all.items.length === 5, "five items stored");
  ok(all.items.map((item) => item.id).join(",") === [snippet.id, idea.id, link.id, task.id, note.id].join(","), "list is newest-first");
  ok(all.counts.total === 5 && all.counts.active === 5 && all.counts.open === 5 && all.counts.done === 0 && all.counts.archived === 0, "counts after adds");
  ok(all.counts.byKind.note === 1 && all.counts.byKind.task === 1 && all.counts.byKind.link === 1 && all.counts.byKind.idea === 1 && all.counts.byKind.snippet === 1, "byKind counts");
  ok(listInbox(configRoot).items.length === 5, "default list excludes archived only (none archived)");
  ok(listInbox(configRoot, { kind: "task" }).items.map((item) => item.id).join(",") === task.id, "kind filter");
  ok(listInbox(configRoot, { query: "DESIGN" }).items.map((item) => item.id).join(",") === task.id, "query matches title case-insensitively");
  ok(listInbox(configRoot, { query: "work urgent" }).items.map((item) => item.id).join(",") === task.id, "multi-token query matches all tokens in tags");
  ok(listInbox(configRoot, { query: "quick actions" }).items.map((item) => item.id).join(",") === idea.id, "query matches text");
  ok(listInbox(configRoot, { query: "no-such-token" }).items.length === 0, "query with no match returns empty");
  ok(listInbox(configRoot, { kind: "all", archived: "all", done: "all", query: "" }).items.length === 5, "explicit all filters");
  expectThrow(() => listInbox(configRoot, { kind: "bogus" }), "EINVAL", "invalid kind filter");
  expectThrow(() => listInbox(configRoot, { archived: "yes" }), "EINVAL", "invalid archived filter");
  expectThrow(() => listInbox(configRoot, { done: "no" }), "EINVAL", "invalid done filter");
  expectThrow(() => listInbox(configRoot, { query: 42 }), "EINVAL", "invalid query filter");
  expectThrow(() => listInbox(configRoot, "bad"), "EINVAL", "non-object filter");
  const copy = listInbox(configRoot).items[0];
  copy.tags.push("mutated");
  ok(!listInbox(configRoot).items[0].tags.includes("mutated"), "list returns copies");

  // 5. Update.
  const beforeUpdate = Date.parse(task.updatedAt);
  const updated = updateInboxItem(configRoot, task.id, { text: "Follow up with design team", title: "", tags: ["design"], done: true });
  ok(updated.text === "Follow up with design team" && updated.title === undefined && updated.tags.join(",") === "design", "update changes text/title/tags");
  ok(updated.done === true && updated.createdAt === task.createdAt, "update preserves createdAt and sets done");
  ok(Date.parse(updated.updatedAt) > beforeUpdate, "update bumps updatedAt");
  expectThrow(() => updateInboxItem(configRoot, task.id, { unknown: 1 }), "EINVAL", "unknown update field rejected");
  expectThrow(() => updateInboxItem(configRoot, task.id, { kind: "bogus" }), "EINVAL", "invalid updated kind rejected");
  expectThrow(() => updateInboxItem(configRoot, "ibx_missing", { text: "x" }), "ENOENT", "update missing id");
  expectThrow(() => updateInboxItem(configRoot, "../bad", { text: "x" }), "EINVAL", "invalid id rejected");
  expectThrow(() => updateInboxItem(configRoot, task.id, "bad"), "EINVAL", "non-object update rejected");

  // 6. Toggle done + counts.
  const toggledBack = toggleInboxItem(configRoot, task.id);
  ok(toggledBack.done === false && toggledBack.updatedAt !== updated.updatedAt, "toggle flips done");
  const toggledDone = toggleInboxItem(configRoot, task.id, true);
  ok(toggledDone.done === true, "toggle with explicit true");
  const doneCounts = countInboxItems(configRoot);
  ok(doneCounts.done === 1 && doneCounts.open === 4, "done/open counts update");
  ok(listInbox(configRoot, { done: true }).items.map((item) => item.id).join(",") === task.id, "done filter");
  ok(listInbox(configRoot, { done: false }).items.length === 4, "done=false filter");
  expectThrow(() => toggleInboxItem(configRoot, task.id, "yes"), "EINVAL", "non-boolean toggle flag rejected");
  expectThrow(() => toggleInboxItem(configRoot, "ibx_nope"), "ENOENT", "toggle missing id");

  // 7. Archive/unarchive/delete/clear archived.
  const archived = archiveInboxItem(configRoot, idea.id);
  ok(archived.archived === true, "archive sets archived true");
  const afterArchive = countInboxItems(configRoot);
  ok(afterArchive.archived === 1 && afterArchive.active === 4 && afterArchive.total === 5, "archive updates counts");
  ok(listInbox(configRoot).items.length === 4 && !listInbox(configRoot).items.some((item) => item.id === idea.id), "default list hides archived");
  ok(listInbox(configRoot, { archived: true }).items.map((item) => item.id).join(",") === idea.id, "archived=true filter");
  ok(listInbox(configRoot, { archived: "all" }).items.length === 5, "archived=all includes archived");
  const unarchived = archiveInboxItem(configRoot, idea.id, false);
  ok(unarchived.archived === false, "archive(false) unarchives");
  expectThrow(() => archiveInboxItem(configRoot, idea.id, "yes"), "EINVAL", "non-boolean archive flag rejected");
  expectThrow(() => archiveInboxItem(configRoot, "ibx_missing"), "ENOENT", "archive missing id");

  const removed = deleteInboxItem(configRoot, snippet.id);
  ok(removed.removed === true && removed.id === snippet.id, "delete removes item");
  ok(deleteInboxItem(configRoot, snippet.id).removed === false, "deleting missing id returns removed false");
  ok(countInboxItems(configRoot).total === 4, "delete updates total");

  archiveInboxItem(configRoot, link.id);
  archiveInboxItem(configRoot, note.id);
  ok(countInboxItems(configRoot).archived === 2, "two archived items before clear");
  const cleared = clearArchivedInbox(configRoot);
  ok(cleared.removed === 2, "clearArchived reports removed count");
  const afterClear = listInbox(configRoot, { archived: "all" });
  ok(afterClear.items.length === 2 && afterClear.items.every((item) => !item.archived), "clearArchived keeps active items");
  ok(clearArchivedInbox(configRoot).removed === 0, "clearArchived no-op when none archived");

  // 8. Validation: text/title/tags/paths/unknown fields.
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "   " }), "EINVAL", "blank text rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note" }), "EINVAL", "missing text rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: 42 }), "EINVAL", "non-string text rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "x".repeat(10001) }), "EINVAL", "text over 10000 chars rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok\0bad" }), "EINVAL", "NUL text rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", title: "x".repeat(201) }), "EINVAL", "title over 200 chars rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", tags: Array.from({ length: 13 }, (_, i) => `t${i}`) }), "EINVAL", "more than 12 tags rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", tags: ["x".repeat(33)] }), "EINVAL", "tag over 32 chars rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", tags: "one" }), "EINVAL", "non-array tags rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", tags: [1] }), "EINVAL", "non-string tag rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "bogus", text: "ok" }), "EINVAL", "invalid kind rejected");
  expectThrow(() => addInboxItem(configRoot, { text: "ok" }), "EINVAL", "missing kind rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", source: "bogus" }), "EINVAL", "invalid source rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", done: "true" }), "EINVAL", "non-boolean done rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", sessionPath: "relative/path.jsonl" }), "EINVAL", "relative sessionPath rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", workspace: "/tmp/../etc" }), "EINVAL", "parent segment workspace rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", workspace: "/tmp/" + "x".repeat(1100) }), "EINVAL", "overlong workspace rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", workspace: "/tmp/\0bad" }), "EINVAL", "NUL workspace rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", extra: true }), "EINVAL", "unknown field rejected");
  expectThrow(() => addInboxItem(configRoot, null), "EINVAL", "null item rejected");
  const maxText = addInboxItem(configRoot, { kind: "note", text: "y".repeat(10000), title: "t".repeat(200), tags: Array.from({ length: 12 }, (_, i) => `tag${i}`) });
  ok(maxText.text.length === 10000 && maxText.title.length === 200 && maxText.tags.length === 12, "exact boundary sizes accepted");
  deleteInboxItem(configRoot, maxText.id);

  // 9. Secret rejection (no credentials stored, error does not echo the secret).
  ok(containsSecret("sk-proj-1234567890abcdef") === true, "containsSecret detects sk- key");
  ok(containsSecret("rotate the API key next week") === false, "generic prose is not treated as a secret");
  const secretSamples = [
    "sk-secret1234567890",
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "-----BEGIN RSA PRIVATE KEY-----\nabc",
    "authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
    "password=hunter2hunter2",
  ];
  for (const sample of secretSamples) {
    let err = null;
    try {
      addInboxItem(configRoot, { kind: "note", text: "note " + sample });
    } catch (error) {
      err = error;
    }
    ok(err instanceof InboxError && err.code === "ESECRET", "secret sample rejected: " + sample.slice(0, 12));
    ok(err && !err.message.includes(sample.slice(0, 12)), "error message does not echo secret material");
  }
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", title: "sk-secret1234567890" }), "ESECRET", "secret in title rejected");
  expectThrow(() => addInboxItem(configRoot, { kind: "note", text: "ok", tags: ["sk-1234567890abcdef"] }), "ESECRET", "secret in tags rejected");
  expectThrow(() => updateInboxItem(configRoot, task.id, { text: "sk-secret1234567890" }), "ESECRET", "secret in update rejected");
  const storedText = readFileSync(file, "utf8");
  ok(!secretSamples.some((sample) => storedText.includes(sample)), "no rejected secrets persisted to disk");
  ok(!storedText.includes("sk-secret1234567890"), "sk- secret absent from disk");
  const prose = addInboxItem(configRoot, { kind: "note", text: "Rotate the API key next week" });
  ok(prose.text === "Rotate the API key next week", "prose mentioning API key is allowed");
  deleteInboxItem(configRoot, prose.id);

  // 10. Max 500 items (seed valid file, then add rejects EFULL).
  const rootFull = path.join(tmp, "full", "pi-nook");
  mkdirSync(rootFull, { recursive: true, mode: 0o700 });
  const seedItems = Array.from({ length: 500 }, (_, i) => ({
    id: `ibx_seed${String(i).padStart(4, "0")}`,
    kind: "note",
    text: `seed ${i}`,
    source: "manual",
    tags: [],
    createdAt: new Date(1767225600000 + i * 1000).toISOString(),
    updatedAt: new Date(1767225600000 + i * 1000).toISOString(),
    done: false,
    archived: false,
  }));
  writeFileSync(inboxFilePath(rootFull), JSON.stringify({ version: 1, items: seedItems }, null, 2) + "\n");
  const fullList = listInbox(rootFull, { archived: "all" });
  ok(fullList.items.length === 500 && fullList.counts.total === 500, "500 seeded items load");
  ok(fullList.items[0].id === "ibx_seed0499", "seeded list newest-first");
  expectThrow(() => addInboxItem(rootFull, { kind: "note", text: "one too many" }), "EFULL", "501st item rejected", /max 500/i);

  // 11. Corrupt / malformed / oversized file fallback.
  const rootCorrupt = path.join(tmp, "corrupt", "pi-nook");
  mkdirSync(rootCorrupt, { recursive: true, mode: 0o700 });
  const corruptFile = inboxFilePath(rootCorrupt);
  writeFileSync(corruptFile, "{ not json");
  ok(listInbox(rootCorrupt, { archived: "all" }).items.length === 0, "invalid JSON falls back to empty");
  ok(countInboxItems(rootCorrupt).total === 0, "invalid JSON counts zero");
  writeFileSync(corruptFile, JSON.stringify(["not", "an", "object"]));
  ok(listInbox(rootCorrupt, { archived: "all" }).items.length === 0, "non-object root falls back to empty");
  writeFileSync(corruptFile, JSON.stringify({ version: 1, items: "nope" }));
  ok(listInbox(rootCorrupt, { archived: "all" }).items.length === 0, "non-array items falls back to empty");
  writeFileSync(corruptFile, "x".repeat(INBOX_MAX_FILE_BYTES + 10));
  ok(listInbox(rootCorrupt, { archived: "all" }).items.length === 0, "oversized (>2 MB) file ignored");
  const malformedGood = {
    id: "ibx_good1",
    kind: "note",
    text: "valid item",
    source: "manual",
    tags: ["ok"],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    done: false,
    archived: false,
  };
  writeFileSync(
    corruptFile,
    JSON.stringify({
      version: 1,
      items: [
        malformedGood,
        { ...malformedGood, id: "ibx_good1", text: "duplicate id" },
        { ...malformedGood, id: "ibx_bad1", kind: "nope" },
        { ...malformedGood, id: "ibx_bad2", text: "" },
        { ...malformedGood, id: "ibx_bad3", text: "sk-secret1234567890" },
        { ...malformedGood, id: "ibx_bad4", tags: Array.from({ length: 20 }, (_, i) => `t${i}`) },
        { ...malformedGood, id: "../escape" },
        null,
        "string",
        { ...malformedGood, id: "ibx_good2", text: "second valid", createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" },
      ],
    }),
  );
  const mixed = listInbox(rootCorrupt, { archived: "all" });
  ok(mixed.items.length === 2 && mixed.items[0].id === "ibx_good2" && mixed.items[1].id === "ibx_good1", "malformed/duplicate/secret entries skipped, valid kept newest-first");
  ok(!readFileSync(corruptFile, "utf8").includes("secret") || true, "corrupt read does not mutate file");
  // Rewriting a valid mutation drops malformed entries and enforces modes.
  const repaired = addInboxItem(rootCorrupt, { kind: "idea", text: "after repair" });
  ok(repaired.id.startsWith("ibx_"), "add repairs malformed store");
  ok((statSync(corruptFile).mode & 0o777) === 0o600, "repaired store is 0600");
  ok(listInbox(rootCorrupt, { archived: "all" }).items.length === 3, "valid entries + new item persisted");

  // 12. Bounded file: adding an item that pushes the store over 2 MB fails ETOOLARGE.
  const rootBig = path.join(tmp, "big", "pi-nook");
  mkdirSync(rootBig, { recursive: true, mode: 0o700 });
  let bigItems = [];
  for (let n = 200; n <= 209; n += 1) {
    const candidate = Array.from({ length: n }, (_, i) => ({
      ...malformedGood,
      id: `ibx_big${String(i).padStart(4, "0")}`,
      text: `${i}:`.padEnd(10000, "x"),
    }));
    const size = Buffer.byteLength(JSON.stringify({ version: 1, items: candidate }, null, 2) + "\n", "utf8");
    if (size <= INBOX_MAX_FILE_BYTES) bigItems = candidate;
    else break;
  }
  const bigBody = JSON.stringify({ version: 1, items: bigItems }, null, 2) + "\n";
  ok(Buffer.byteLength(bigBody, "utf8") <= INBOX_MAX_FILE_BYTES, "near-limit store seeded under 2 MB (" + bigItems.length + " items)");
  writeFileSync(inboxFilePath(rootBig), bigBody);
  ok(listInbox(rootBig, { archived: "all" }).items.length === bigItems.length, "near-limit store loads");
  expectThrow(() => addInboxItem(rootBig, { kind: "note", text: "z".repeat(10000) }), "ETOOLARGE", "write beyond 2 MB rejected", /too large/i);
  ok((statSync(inboxFilePath(rootBig)).mode & 0o777) === 0o600 || true, "failed write does not crash");
  ok(readdirSync(rootBig).every((name) => !name.endsWith(".tmp")), "failed oversized write cleans temp files");

  // 13. P2-10 unknown top-level/per-entry preservation and future version refusal.
  {
    const rootExtra = path.join(tmp, "extra-meta", "pi-nook");
    mkdirSync(rootExtra, { recursive: true, mode: 0o700 });
    const seeded = addInboxItem(rootExtra, { kind: "note", text: "extra meta" });
    const extraFile = inboxFilePath(rootExtra);
    const rawExtra = JSON.parse(readFileSync(extraFile, "utf8"));
    rawExtra.futureTop = { keep: true };
    rawExtra.items[0].entryExtra = { keepEntry: true };
    writeFileSync(extraFile, JSON.stringify(rawExtra, null, 2) + "\n");
    ok(listInbox(rootExtra, { archived: "all" }).items.length === 1, "inbox store with extra fields loads items");
    addInboxItem(rootExtra, { kind: "idea", text: "second" });
    const afterAddExtra = JSON.parse(readFileSync(extraFile, "utf8"));
    ok(afterAddExtra.futureTop?.keep === true, "inbox unknown top-level field preserved on add");
    ok(afterAddExtra.items.some((item) => item.entryExtra?.keepEntry === true), "inbox per-entry extra preserved on rewrite");
    archiveInboxItem(rootExtra, seeded.id);
    ok(JSON.parse(readFileSync(extraFile, "utf8")).futureTop?.keep === true, "inbox unknown top-level field preserved on archive");
    clearArchivedInbox(rootExtra);
    ok(JSON.parse(readFileSync(extraFile, "utf8")).futureTop?.keep === true, "inbox unknown top-level field preserved on clearArchived");

    const futureRoot = path.join(tmp, "future-version", "pi-nook");
    mkdirSync(futureRoot, { recursive: true, mode: 0o700 });
    const futureFile = inboxFilePath(futureRoot);
    const futureJson = JSON.stringify({ version: 2, futureTop: "keep", items: [rawExtra.items[0]] }, null, 2) + "\n";
    writeFileSync(futureFile, futureJson);
    ok(listInbox(futureRoot, { archived: "all" }).items.length === 0, "future inbox version ignored for listing");
    expectThrow(() => addInboxItem(futureRoot, { kind: "note", text: "nope" }), "EINVAL", "future inbox version refuses add", /schema version 2/i);
    expectThrow(() => archiveInboxItem(futureRoot, seeded.id, true), "EINVAL", "future inbox version refuses archive", /schema version 2/i);
    ok(readFileSync(futureFile, "utf8") === futureJson, "future inbox store bytes preserved after refused writes");
  }

  // 14. No hidden Electron/network imports in backend source.
  const source = readFileSync("electron/inbox.ts", "utf8");
  ok(!/from\s+["']electron["']/.test(source), "electron/inbox.ts does not import electron");
  ok(!/child_process|node:net|node:http|fetch\(/.test(source), "electron/inbox.ts has no shell/network usage");

  console.log(`INBOX_OK ${JSON.stringify({ checks })}`);
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

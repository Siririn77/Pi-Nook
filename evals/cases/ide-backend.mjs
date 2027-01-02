/**
 * ide-backend — Agentic IDE backend contract: workspace realpath containment
 * (traversal/absolute/symlink escape rejected), tree/read caps and binary
 * detection, atomic save + stale-hash conflicts, comments store CRUD/limits/
 * 0600/0700 + workspace-relative guard, proposal lifecycle (create never
 * writes; accept writes only on accept; stale conflict leaves file unchanged;
 * reject untouched), loopback bridge auth/profile guard/routes, propose_edit
 * extension contract, permission/plan/runtime-state/swarm wiring.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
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
let checks = 0;
const ok = (cond, msg) => {
  assert(cond, msg);
  checks += 1;
};
const rejects = async (fn, pattern, msg) => {
  let error = null;
  try {
    await fn();
  } catch (caught) {
    error = caught;
  }
  assert(Boolean(error), msg);
  if (pattern) assert(pattern.test(String(error?.message || error)), `${msg} (got: ${error?.message || error})`);
  checks += 1;
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "ide-backend-unit-"));
const root = path.join(tmp, "workspace");
const outside = path.join(tmp, "outside");
const configRoot = path.join(tmp, "config");
mkdirSync(path.join(root, "src", "nested"), { recursive: true });
mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
mkdirSync(path.join(root, ".git"), { recursive: true });
mkdirSync(outside, { recursive: true });
writeFileSync(path.join(root, "src", "hello.ts"), "export const x = 42;\nexport const y = 7;\n");
writeFileSync(path.join(root, "README.md"), "# Hello\n\nWorld\n");
writeFileSync(path.join(root, "src", "binary.bin"), Buffer.from([0x01, 0x00, 0x02, 0x00, 255]));
writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "ignored");
writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/main");
writeFileSync(path.join(root, "big.txt"), "x".repeat(2 * 1024 * 1024 + 32));
writeFileSync(path.join(outside, "secret.txt"), "TOP_SECRET\n");
writeFileSync(path.join(outside, "target.ts"), "outside\n");
symlinkSync(path.join(outside, "secret.txt"), path.join(root, "escape-link.txt"));
symlinkSync(outside, path.join(root, "escape-dir"));

let ide;
let bridgeModule;
let service;
let bridge;
const savedEnv = {
  url: process.env.PI_NOOK_IDE_URL,
  token: process.env.PI_NOOK_IDE_TOKEN,
  profile: process.env.PI_NOOK_PROFILE_ID,
  workspace: process.env.PI_NOOK_IDE_WORKSPACE,
};
const restoreEnv = () => {
  for (const [key, value] of [
    ["PI_NOOK_IDE_URL", savedEnv.url],
    ["PI_NOOK_IDE_TOKEN", savedEnv.token],
    ["PI_NOOK_PROFILE_ID", savedEnv.profile],
    ["PI_NOOK_IDE_WORKSPACE", savedEnv.workspace],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
};

try {
  await build({
    entryPoints: ["electron/ide.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "ide.mjs"),
    platform: "node",
  });
  await build({
    entryPoints: ["electron/ide-bridge.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "ide-bridge.mjs"),
    platform: "node",
  });
  await build({
    entryPoints: ["src/lib/ide-syntax.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "ide-syntax.mjs"),
    platform: "node",
  });
  ide = await import(pathToFileURL(path.join(tmp, "ide.mjs")).href);
  bridgeModule = await import(pathToFileURL(path.join(tmp, "ide-bridge.mjs")).href);
  const syntax = await import(pathToFileURL(path.join(tmp, "ide-syntax.mjs")).href);

  // 1. Workspace tree: sorted, ignores .git/node_modules/binary/escaping symlinks, caps depth.
  mkdirSync(path.join(root, "a", "b", "c", "d", "e", "f", "g", "h", "i", "j"), { recursive: true });
  writeFileSync(path.join(root, "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "deep.txt"), "deep");
  const tree = ide.listWorkspaceTree(root);
  ok(tree.workspaceRoot === ide.resolveWorkspaceRoot(root), "tree resolves workspace realpath");
  ok(tree.entries.some((e) => e.path === "src/hello.ts" && e.type === "file"), "tree lists text files");
  ok(tree.entries.some((e) => e.path === "src" && e.type === "dir"), "tree lists directories");
  ok(!tree.entries.some((e) => e.path.startsWith(".git") || e.path.startsWith("node_modules")), "tree ignores .git and node_modules");
  ok(!tree.entries.some((e) => e.path === "src/binary.bin"), "tree skips NUL binary files");
  ok(!tree.entries.some((e) => e.path.includes("escape-link") || e.path.includes("escape-dir")), "tree skips symlinks");
  ok(!tree.entries.some((e) => e.path.includes("deep.txt")), "tree enforces max depth");
  ok(tree.entries.some((e) => e.path === "big.txt" && e.tooLarge === true), "tree marks oversized files");
  const dirsFirst = tree.entries.filter((e) => e.depth === 0).map((e) => e.name);
  ok(dirsFirst.join(",") === "a,src,big.txt,README.md", "tree entries sorted dirs first then name: " + dirsFirst.join(","));

  // 2. Read guards and metadata.
  const hello = ide.readWorkspaceText(root, "src/hello.ts");
  ok(hello.text.includes("export const x = 42") && hello.hash.length === 64 && hello.mtime && hello.size === Buffer.byteLength(readFileSync(path.join(root, "src", "hello.ts"))), "read returns text, sha256 hash, mtime and size");
  ok(hello.relativePath === "src/hello.ts" && hello.path === "src/hello.ts", "read returns relative path");
  await rejects(() => ide.readWorkspaceText(root, "../outside/secret.txt"), /traversal/i, "read rejects .. traversal");
  await rejects(() => ide.readWorkspaceText(root, "src/../../outside/secret.txt"), /traversal/i, "read rejects nested .. traversal");
  await rejects(() => ide.readWorkspaceText(root, path.join(outside, "secret.txt")), /relative/i, "read rejects absolute path");
  await rejects(() => ide.readWorkspaceText(root, "escape-link.txt"), /outside the workspace/i, "read rejects symlink file escape");
  await rejects(() => ide.readWorkspaceText(root, "escape-dir/secret.txt"), /outside the workspace/i, "read rejects symlink directory escape");
  await rejects(() => ide.readWorkspaceText(root, "src/binary.bin"), /Binary/i, "read rejects NUL binary");
  await rejects(() => ide.readWorkspaceText(root, "big.txt"), /too large/i, "read enforces 2MB size cap");
  await rejects(() => ide.readWorkspaceText(root, "missing.txt"), /not found/i, "read rejects missing file");
  await rejects(() => ide.readWorkspaceText(outside + "/nope", "x"), /not found/i, "read rejects nonexistent workspace");

  // 3. Atomic save, mode preservation, conflicts and escape guards.
  chmodSync(path.join(root, "src", "hello.ts"), 0o600);
  const saved = ide.saveWorkspaceText(root, "src/hello.ts", "export const x = 43;\nexport const y = 7;\n", { expectedHash: hello.hash });
  ok(saved.hash !== hello.hash && saved.size > 0 && saved.created === false, "save returns new hash and metadata");
  ok(readFileSync(path.join(root, "src", "hello.ts"), "utf8").startsWith("export const x = 43"), "save writes new content");
  ok((statSync(path.join(root, "src", "hello.ts")).mode & 0o777) === 0o600, "save preserves existing file mode");
  ok(!readdirSync(path.join(root, "src")).some((name) => name.endsWith(".tmp")), "atomic save leaves no temp files");
  await rejects(() => ide.saveWorkspaceText(root, "src/hello.ts", "stale", { expectedHash: hello.hash }), /changed on disk/i, "save rejects stale expectedHash");
  ok(readFileSync(path.join(root, "src", "hello.ts"), "utf8").startsWith("export const x = 43"), "stale save leaves file unchanged");
  const created = ide.saveWorkspaceText(root, "src/new.ts", "export const fresh = true;\n", { expectedHash: null });
  ok(created.created === true && readFileSync(path.join(root, "src", "new.ts"), "utf8").includes("fresh"), "save creates a new file with expectedHash null");
  await rejects(() => ide.saveWorkspaceText(root, "src/new.ts", "again", { expectedHash: null }), /already exists/i, "new-file save conflicts if file exists");
  await rejects(() => ide.saveWorkspaceText(root, "escape-dir/pwn.ts", "evil", {}), /outside the workspace/i, "save rejects symlink directory escape");
  ok(!existsSync(path.join(outside, "pwn.ts")), "rejected save wrote nothing outside workspace");
  await rejects(() => ide.saveWorkspaceText(root, "escape-link.txt", "evil", {}), /symlink/i, "save refuses to write through a symlink");
  ok(readFileSync(path.join(outside, "secret.txt"), "utf8") === "TOP_SECRET\n", "symlink target outside workspace untouched");
  await rejects(() => ide.saveWorkspaceText(root, "../outside/pwn.txt", "evil", {}), /traversal/i, "save rejects .. traversal");
  await rejects(() => ide.saveWorkspaceText(root, "src/hello.ts", "x".repeat(4 * 1024 * 1024 + 10), {}), /too large/i, "save enforces 4MB content cap");
  await rejects(() => ide.saveWorkspaceText(root, "src/hello.ts", "bad\0data", {}), /Binary/i, "save rejects NUL content");

  // 4. Comments store: CRUD, persistence, 0600/0700, guard, limits, corrupt fallback.
  const comment = ide.addIdeComment(configRoot, { workspaceRoot: root, filePath: "src/hello.ts", line: 2, text: "  Check y value  ", author: "user" });
  ok(comment.id.startsWith("comment-") && comment.text === "Check y value" && comment.line === 2 && comment.author === "user", "add comment normalizes and returns record");
  const agentComment = ide.addIdeComment(configRoot, { workspaceRoot: root, filePath: "src/hello.ts", line: 1, text: "Agent note", author: "agent", anchor: "export const x" });
  ok(agentComment.author === "agent" && agentComment.anchor === "export const x", "agent comment stores author and anchor");
  const commentsFile = path.join(configRoot, "ide", "comments.json");
  ok(existsSync(commentsFile), "comments persisted to configRoot/ide/comments.json");
  ok((statSync(commentsFile).mode & 0o777) === 0o600, "comments file is 0600");
  ok((statSync(path.join(configRoot, "ide")).mode & 0o777) === 0o700, "comments dir is 0700");
  const listed = ide.listIdeComments(configRoot, { workspaceRoot: root, filePath: "src/hello.ts" });
  ok(listed.length === 2, "list comments returns persisted comments");
  const updated = ide.updateIdeComment(configRoot, { id: comment.id, text: "Updated note", resolved: true });
  ok(updated.text === "Updated note" && updated.resolved === true && updated.updatedAt, "update comment edits text/resolved");
  await rejects(() => ide.addIdeComment(configRoot, { workspaceRoot: root, filePath: "../escape.txt", line: 1, text: "no" }), /traversal/i, "comment rejects workspace traversal path");
  await rejects(() => ide.addIdeComment(configRoot, { workspaceRoot: root, filePath: "src/hello.ts", line: 0, text: "no" }), /positive integer/i, "comment rejects invalid line");
  await rejects(() => ide.addIdeComment(configRoot, { workspaceRoot: root, filePath: "src/hello.ts", line: 1, text: "x".repeat(4001) }), /too long/i, "comment enforces max length");
  await rejects(() => ide.addIdeComment(configRoot, { workspaceRoot: root, filePath: "src/hello.ts", line: 1, text: "   " }), /required/i, "comment rejects empty text");
  const removed = ide.deleteIdeComment(configRoot, { id: agentComment.id });
  ok(removed.removed === true && ide.listIdeComments(configRoot, { workspaceRoot: root }).length === 1, "delete comment removes record");
  const otherRoot = path.join(tmp, "other-workspace");
  mkdirSync(otherRoot, { recursive: true });
  writeFileSync(path.join(otherRoot, "x.ts"), "x\n");
  ok(ide.listIdeComments(configRoot, { workspaceRoot: otherRoot }).length === 0, "comments scoped per workspace");
  writeFileSync(commentsFile, "{not-json");
  ok(ide.listIdeComments(configRoot, { workspaceRoot: root }).length === 0, "corrupt comments file falls back to empty");
  writeFileSync(commentsFile, JSON.stringify({ version: 1, comments: [{ id: "bad", workspaceRoot: root, filePath: "../escape", line: 1, text: "x", author: "user", createdAt: "t" }] }));
  ok(ide.listIdeComments(configRoot, { workspaceRoot: root }).length === 0, "malformed comments entries are skipped");

  // 5. Proposal lifecycle (service): never writes on create; accept/reject/conflict.
  const events = [];
  service = new ide.IdeService({
    configRoot,
    broadcast: (channel, payload) => events.push({ channel, payload }),
  });
  const beforeHello = readFileSync(path.join(root, "src", "hello.ts"), "utf8");
  const fresh = service.readFile(root, "src/hello.ts");
  const proposal = service.createProposal({
    workspaceRoot: root,
    filePath: "src/hello.ts",
    oldText: "export const x = 43;",
    newText: "export const x = 44;",
    baseHash: fresh.hash,
    title: "Bump x",
    source: "inline-ai",
  });
  ok(proposal.id && proposal.source === "inline-ai" && proposal.baseHash === fresh.hash && proposal.additions === 1 && proposal.deletions === 1, "createProposal returns summary");
  ok(readFileSync(path.join(root, "src", "hello.ts"), "utf8") === beforeHello, "createProposal NEVER writes to disk");
  ok(events.some((e) => e.channel === "ide:proposal" && e.payload?.proposal?.id === proposal.id), "createProposal broadcasts ide:proposal");
  ok(service.listProposals(root).length === 1 && service.getProposal(proposal.id).id === proposal.id, "list/get proposals");
  await rejects(
    () =>
      service.createProposal({
        workspaceRoot: root,
        filePath: "src/hello.ts",
        oldText: "nope",
        newText: "y",
        baseHash: fresh.hash,
      }),
    /oldText/i,
    "createProposal rejects oldText not found",
  );
  await rejects(
    () => service.createProposal({ workspaceRoot: root, filePath: "../outside/secret.txt", newText: "evil", oldText: "" }),
    /traversal/i,
    "createProposal rejects path traversal",
  );
  await rejects(
    () => service.createProposal({ workspaceRoot: root, filePath: "escape-dir/pwn.ts", newText: "evil", oldText: "" }),
    /outside the workspace/i,
    "createProposal rejects symlink directory escape",
  );
  await rejects(
    () =>
      service.createProposal({
        workspaceRoot: root,
        filePath: "src/hello.ts",
        newText: "x",
        oldText: "export const x = 43;",
        baseHash: "0".repeat(64),
      }),
    /Stale base hash/i,
    "createProposal rejects stale baseHash",
  );
  const accepted = service.acceptProposal(proposal.id);
  ok(accepted.ok === true && accepted.file.hash && accepted.proposal.id === proposal.id, "acceptProposal returns result");
  ok(readFileSync(path.join(root, "src", "hello.ts"), "utf8").startsWith("export const x = 44;"), "acceptProposal writes only on accept");
  ok(service.listProposals(root).length === 0, "accepted proposal removed from pending");
  await rejects(() => service.acceptProposal(proposal.id), /not found/i, "acceptProposal rejects already-resolved proposal");

  // Stale accept conflict leaves file untouched and proposal pending.
  const current = service.readFile(root, "src/hello.ts");
  const staleProposal = service.createProposal({
    workspaceRoot: root,
    filePath: "src/hello.ts",
    oldText: "export const y = 7;",
    newText: "export const y = 8;",
    baseHash: current.hash,
  });
  writeFileSync(path.join(root, "src", "hello.ts"), "export const x = 44;\nexport const y = 70;\n");
  const beforeConflict = readFileSync(path.join(root, "src", "hello.ts"), "utf8");
  await rejects(() => service.acceptProposal(staleProposal.id), /changed on disk/i, "acceptProposal rejects stale proposal");
  ok(readFileSync(path.join(root, "src", "hello.ts"), "utf8") === beforeConflict, "stale accept leaves file unchanged");
  ok(service.listProposals(root).some((p) => p.id === staleProposal.id), "stale proposal stays pending after conflict");
  const rejected = service.rejectProposal(staleProposal.id);
  ok(rejected.removed === true && service.listProposals(root).length === 0, "rejectProposal discards without writing");
  ok(readFileSync(path.join(root, "src", "hello.ts"), "utf8") === beforeConflict, "reject leaves file unchanged");
  ok(service.rejectProposal("missing").removed === false, "reject unknown proposal returns removed false");

  // New-file proposal creates only on accept.
  const newProposal = service.createProposal({ workspaceRoot: root, filePath: "src/created-by-proposal.ts", newText: "export const created = 1;\n", oldText: "" });
  ok(newProposal.isNewFile === true && newProposal.baseHash === null, "new file proposal flags isNewFile");
  ok(!existsSync(path.join(root, "src", "created-by-proposal.ts")), "new file proposal does not create the file");
  service.acceptProposal(newProposal.id);
  ok(readFileSync(path.join(root, "src", "created-by-proposal.ts"), "utf8").includes("created = 1"), "accepting new file proposal creates the file");
  const fullProposal = service.createProposal({ workspaceRoot: root, filePath: "README.md", newText: "# Replaced\n", oldText: "" });
  ok(readFileSync(path.join(root, "README.md"), "utf8") === "# Hello\n\nWorld\n", "full-replacement proposal leaves file unchanged before accept");
  service.acceptProposal(fullProposal.id);
  ok(readFileSync(path.join(root, "README.md"), "utf8") === "# Replaced\n", "full-replacement proposal applies on accept");

  // 6. Bridge: loopback auth, profile guard, propose/list/read/comments, no accept route.
  bridge = new bridgeModule.IdeBridge({
    service,
    getActiveProfileId: () => "default",
    token: "ide-test-token",
  });
  const info = await bridge.start();
  ok(bridge.available && /^http:\/\/127\.0\.0\.1:\d+$/.test(info.url) && info.token === "ide-test-token", "bridge listens on loopback with token");
  const request = async (route, { method = "POST", body, token = "ide-test-token", profile = "default" } = {}) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (profile !== null) headers["x-pi-nook-profile-id"] = profile;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(info.url + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const payload = await res.json().catch(() => null);
    return { status: res.status, payload };
  };
  ok((await request("/health", { method: "GET", token: null })).status === 401, "bridge rejects missing auth");
  ok((await request("/health", { method: "GET", token: "wrong" })).status === 401, "bridge rejects wrong token");
  const health = await request("/health", { method: "GET" });
  ok(health.status === 200 && health.payload.service === "pi-nook-ide" && health.payload.activeProfileId === "default", "bridge health works");
  const stale = await request("/propose-edit", { body: { workspaceRoot: root, filePath: "src/hello.ts", newText: "x" }, profile: "other" });
  ok(stale.status === 409 && stale.payload.code === "PROFILE_CHANGED", "bridge rejects stale profile header");
  const missingProfile = await request("/propose-edit", { body: { workspaceRoot: root, filePath: "src/hello.ts", newText: "x" }, profile: null });
  ok(missingProfile.status === 409 && /Missing active-profile header/.test(missingProfile.payload.error), "bridge requires profile header");
  const helloNow = service.readFile(root, "src/hello.ts");
  const beforeBridge = readFileSync(path.join(root, "src", "hello.ts"), "utf8");
  const createdViaBridge = await request("/propose-edit", {
    body: { workspaceRoot: root, filePath: "src/hello.ts", oldText: "export const x = 44;", newText: "export const x = 45;", baseHash: helloNow.hash, title: "Bridge edit" },
  });
  ok(createdViaBridge.status === 200 && createdViaBridge.payload.proposal?.id, "bridge creates proposal");
  ok(readFileSync(path.join(root, "src", "hello.ts"), "utf8") === beforeBridge, "bridge proposal does not write to disk");
  const listedBridge = await request(`/list-proposals?workspaceRoot=${encodeURIComponent(root)}`, { method: "GET" });
  ok(listedBridge.status === 200 && listedBridge.payload.proposals.some((p) => p.id === createdViaBridge.payload.proposal.id), "bridge lists pending proposals");
  const readBridge = await request("/read-file", { body: { workspaceRoot: root, path: "src/hello.ts" } });
  ok(readBridge.status === 200 && readBridge.payload.file.text.includes("export const x = 44;"), "bridge read-file returns workspace text");
  const escapeBridge = await request("/read-file", { body: { workspaceRoot: root, path: "../outside/secret.txt" } });
  ok(escapeBridge.status === 403 && escapeBridge.payload.code === "EESCAPE", "bridge read rejects workspace escape");
  const commentViaBridge = await request("/comments", { body: { workspaceRoot: root, filePath: "src/hello.ts", line: 1, text: "Bridge comment" } });
  ok(commentViaBridge.status === 200 && commentViaBridge.payload.comment.author === "agent", "bridge adds agent comment");
  const commentsBridge = await request(`/comments?workspaceRoot=${encodeURIComponent(root)}&filePath=src%2Fhello.ts`, { method: "GET" });
  ok(commentsBridge.status === 200 && commentsBridge.payload.comments.some((c) => c.text === "Bridge comment"), "bridge lists comments");
  const acceptViaBridge = await request("/accept", { body: { id: createdViaBridge.payload.proposal.id } });
  ok(acceptViaBridge.status === 404, "bridge does not expose accept (user-only action)");
  ok(service.listProposals(root).some((p) => p.id === createdViaBridge.payload.proposal.id), "bridge cannot accept proposals");

  // PLAT-12: bridge cap covers two 4 MB proposal fields (old 6 MB cap rejected this).
  const nearLimitPath = path.join(root, "near-limit.txt");
  const nearOld = "a".repeat(Math.floor(3.4 * 1024 * 1024));
  const nearNew = "b".repeat(Math.floor(3.4 * 1024 * 1024));
  writeFileSync(nearLimitPath, nearOld);
  const nearLimit = await request("/propose-edit", {
    body: { workspaceRoot: root, filePath: "near-limit.txt", oldText: nearOld, newText: nearNew, title: "Near limit" },
  });
  ok(nearLimit.status === 200 && nearLimit.payload?.proposal?.id, "bridge accepts valid oldText+newText proposal above old 6 MB cap");
  ok(nearLimit.payload.proposal.additions === 1 && nearLimit.payload.proposal.deletions === 1, "near-limit proposal summary computed");
  service.rejectProposal(nearLimit.payload.proposal.id);
  rmSync(nearLimitPath, { force: true });
  // Oversized body returns a clean 413 JSON response instead of a socket reset.
  let tooLargeResponse = null;
  let tooLargeError = null;
  try {
    const res = await fetch(info.url + "/propose-edit", {
      method: "POST",
      headers: {
        Authorization: "Bearer ide-test-token",
        "x-pi-nook-profile-id": "default",
        "content-type": "application/json",
      },
      body: JSON.stringify({ workspaceRoot: root, filePath: "src/hello.ts", newText: "x".repeat(13 * 1024 * 1024) }),
    });
    tooLargeResponse = { status: res.status, payload: await res.json().catch(() => null) };
  } catch (error) {
    tooLargeError = error;
  }
  ok(!tooLargeError, "oversized request receives a response instead of socket reset: " + (tooLargeError?.message || ""));
  ok(tooLargeResponse?.status === 413 && tooLargeResponse?.payload?.code === "ETOOLARGE", "oversized bridge body returns clean 413 ETOOLARGE JSON");

  // 7. propose_edit extension tool contract with live bridge.
  process.env.PI_NOOK_IDE_URL = info.url;
  process.env.PI_NOOK_IDE_TOKEN = info.token;
  process.env.PI_NOOK_PROFILE_ID = "default";
  process.env.PI_NOOK_IDE_WORKSPACE = root;
  const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
  const extMod = await jiti.import(new URL("../../agent/extensions/ide.ts", import.meta.url).pathname, { default: true });
  const ideExtension = extMod.default ?? extMod;
  const tools = {};
  ideExtension({ registerTool(def) { tools[def.name] = def; } });
  const tool = tools.propose_edit;
  ok(tool && typeof tool.execute === "function", "propose_edit tool registered");
  ok(tool.parameters?.properties?.filePath && tool.parameters?.properties?.newText && tool.parameters?.properties?.oldText, "propose_edit schema exposes filePath/newText/oldText");
  ok(/NEVER writes/i.test(tool.description) && /Accept/i.test(tool.description) && /Pi Nook desktop/.test(tool.description), "propose_edit description states no-write-until-accept and desktop-only");
  const toolBefore = readFileSync(path.join(root, "src", "hello.ts"), "utf8");
  const toolResult = await tool.execute("call-1", {
    filePath: "src/hello.ts",
    oldText: "export const x = 44;",
    newText: "export const x = 46;",
    title: "Tool edit",
  });
  const toolText = toolResult.content?.[0]?.text || "";
  const toolProposalId = toolResult.details?.proposal?.id;
  ok(toolProposalId && /pending/i.test(toolText) && /not been modified/i.test(toolText) && /Accept/i.test(toolText), "tool returns pending proposal and Accept instruction");
  ok(readFileSync(path.join(root, "src", "hello.ts"), "utf8") === toolBefore, "propose_edit tool NEVER writes to disk");
  await rejects(() => tool.execute("call-2", { filePath: "../outside/x.ts", newText: "x" }), /workspace/i, "tool rejects traversal filePath");
  await rejects(() => tool.execute("call-2", { filePath: "/etc/passwd", newText: "x" }), /relative/i, "tool rejects absolute filePath");
  await rejects(() => tool.execute("call-2", { filePath: "src/hello.ts" }), /newText/i, "tool requires newText");
  service.rejectProposal(toolProposalId);
  delete process.env.PI_NOOK_IDE_URL;
  delete process.env.PI_NOOK_IDE_TOKEN;
  delete process.env.PI_NOOK_PROFILE_ID;
  await rejects(() => tool.execute("call-3", { filePath: "src/hello.ts", newText: "x" }), /only available inside Pi Nook desktop/i, "tool errors standalone without bridge env");
  restoreEnv();
  bridge.stop();
  ok(!bridge.available, "bridge stop() clears availability");

  // 8. Permission catalog / plan / runtime-state / swarm / pi-runtime wiring.
  const modelSrc = readFileSync("src/components/permissions/model.ts", "utf8");
  ok(/name: "propose_edit", group: "Editor", description: "[^"]+", risk: "write", defaultDecision: "ask"/.test(modelSrc), "renderer FALLBACK_CATALOG includes propose_edit Editor/write/ask");
  const policyMod = await jiti.import(new URL("../../agent/extensions/ui/permission-policy.ts", import.meta.url).pathname, { default: true });
  const policy = policyMod.default ?? policyMod;
  const entry = (policy.TOOL_RISK_CATALOG || []).find((item) => item.name === "propose_edit");
  ok(entry && entry.group === "Editor" && entry.risk === "write" && entry.defaultDecision === "ask", "propose_edit catalogued Editor/write/ask");
  const runtimeMod = await jiti.import(new URL("../../agent/extensions/ui/runtime-state.ts", import.meta.url).pathname, { default: true });
  const runtimeState = runtimeMod.default ?? runtimeMod;
  ok(runtimeState.filterToolsForMode(["read", "edit", "write", "propose_edit", "plan"], "build", "sole").includes("propose_edit"), "propose_edit visible in Build");
  for (const mode of ["ask", "plan"]) {
    ok(!runtimeState.filterToolsForMode(["read", "edit", "write", "propose_edit"], mode, "sole").includes("propose_edit"), `propose_edit hidden in ${mode} mode`);
  }
  const planSrc = readFileSync("agent/extensions/plan.ts", "utf8");
  ok(/NON_BUILD_BLOCKED_TOOLS[\s\S]*?"propose_edit"/.test(planSrc), "plan.ts blocks propose_edit in Ask/Plan");
  const swarmSrc = readFileSync("electron/swarm.ts", "utf8");
  ok(swarmSrc.includes('PI_NOOK_IDE_URL: ""') && swarmSrc.includes('PI_NOOK_IDE_TOKEN: ""') && swarmSrc.includes('"--exclude-tools", "propose_edit"'), "swarm zeroes IDE bridge env and excludes propose_edit for subagents");
  const runtimeSrc = readFileSync("electron/pi-runtime.ts", "utf8");
  ok(runtimeSrc.includes('"ide.ts"'), "pi-runtime bundles ide extension");
  const mainSrc = readFileSync("electron/main.ts", "utf8");
  ok(mainSrc.includes("PI_NOOK_IDE_URL") && mainSrc.includes("ide:open-window") && mainSrc.includes("ide:proposals:accept"), "main wires IDE bridge env, IPC and detached window");
  const preloadSrc = readFileSync("electron/preload.ts", "utf8");
  ok(preloadSrc.includes('"ide:open-window"') && preloadSrc.includes('"ide:proposals:accept"') && preloadSrc.includes('"ide:comments:add"'), "preload exposes IDE API");

  // 9. Pure syntax helper: >=30 languages, mapping, highlighting, escaping, fallback and caps.
  const syntaxSrc = readFileSync("src/lib/ide-syntax.ts", "utf8");
  ok(/highlight\.js\/lib\/core/.test(syntaxSrc) && !/from "(?:node:|electron|react)/.test(syntaxSrc), "ide-syntax imports highlight.js core only (pure renderer helper)");
  const labels = syntax.supportedLanguageLabels();
  ok(labels.length >= 30, "ide-syntax supports >= 30 language labels (" + labels.length + "): " + labels.join(", "));
  const registered = new Set(syntax.registeredGrammarIds());
  ok(syntax.IDE_LANGUAGES.every((lang) => registered.has(lang.id)), "every mapped IDE language resolves to a registered highlight.js grammar");
  const labelCases = [
    ["src/app.tsx", "TypeScript"],
    ["src/app.jsx", "JavaScript"],
    ["data.json", "JSON"],
    ["index.html", "HTML"],
    ["icon.svg", "SVG"],
    ["App.vue", "Vue"],
    ["styles.css", "CSS"],
    ["styles.scss", "SCSS"],
    ["styles.less", "Less"],
    ["README.md", "Markdown"],
    ["docs/page.mdx", "Markdown"],
    ["deploy.sh", "Shell"],
    ["script.zsh", "Shell"],
    ["run.ps1", "PowerShell"],
    ["main.py", "Python"],
    ["lib.rs", "Rust"],
    ["main.go", "Go"],
    ["Main.java", "Java"],
    ["Main.kt", "Kotlin"],
    ["main.c", "C"],
    ["main.cpp", "C++"],
    ["Main.cs", "C#"],
    ["index.php", "PHP"],
    ["app.rb", "Ruby"],
    ["App.swift", "Swift"],
    ["init.lua", "Lua"],
    ["script.pl", "Perl"],
    ["analysis.r", "R"],
    ["query.sql", "SQL"],
    ["config.yaml", "YAML"],
    ["Cargo.toml", "TOML"],
    ["settings.ini", "INI"],
    ["Dockerfile", "Dockerfile"],
    ["Dockerfile.dev", "Dockerfile"],
    ["Makefile", "Makefile"],
    ["schema.graphql", "GraphQL"],
    ["main.dart", "Dart"],
  ];
  for (const [file, label] of labelCases) {
    ok(syntax.languageLabelFor(file) === label, `languageLabelFor(${file}) -> ${label} (got ${syntax.languageLabelFor(file)})`);
  }
  ok(new Set(labelCases.map(([, label]) => label)).size >= 30, "label mapping covers >= 30 distinct friendly language labels");
  const tsResult = syntax.highlight("export const x = 42; // hi", "src/hello.ts");
  ok(tsResult.language === "typescript" && tsResult.label === "TypeScript" && tsResult.highlighted === true, "TypeScript highlight returns language/label/highlighted");
  ok(/hljs-keyword/.test(tsResult.html) && /hljs-number/.test(tsResult.html) && /hljs-comment/.test(tsResult.html), "TypeScript HTML contains keyword/number/comment token spans");
  const pyResult = syntax.highlight('def hi(name):\n    return f"Hi {name}"', "script.py");
  ok(pyResult.language === "python" && /hljs-keyword/.test(pyResult.html) && /hljs-string/.test(pyResult.html) && /hljs-title/.test(pyResult.html), "Python HTML contains keyword/title/string token spans");
  const jsonResult = syntax.highlight('{"name": "nook", "count": 3}', "data.json");
  ok(jsonResult.language === "json" && /hljs-attr/.test(jsonResult.html) && /hljs-string/.test(jsonResult.html) && /hljs-number/.test(jsonResult.html), "JSON HTML contains attr/string/number token spans");
  const htmlResult = syntax.highlight('<div class="x">Hi</div>', "index.html");
  ok(htmlResult.language === "xml" && htmlResult.label === "HTML" && /hljs-tag/.test(htmlResult.html) && /hljs-name/.test(htmlResult.html) && /hljs-attr/.test(htmlResult.html), "HTML uses the xml grammar with tag/name/attr tokens");
  const tomlResult = syntax.highlight('[pkg]\nname = "nook"', "Cargo.toml");
  ok(tomlResult.language === "ini" && tomlResult.label === "TOML" && /hljs-section/.test(tomlResult.html) && /hljs-string/.test(tomlResult.html), "TOML uses the ini grammar and TOML label");
  const dockerResult = syntax.highlight("FROM node:20\nRUN echo hi", "Dockerfile");
  ok(dockerResult.language === "dockerfile" && /hljs-keyword/.test(dockerResult.html), "Dockerfile highlights instructions");
  const xss = syntax.highlight('<script>alert("x")</script>\nconst s = "a & b";\nconst close = "</code>";', "unsafe.ts");
  ok(!/<script/i.test(xss.html) && !/<\/code/i.test(xss.html), "highlight HTML never contains raw script/code tags");
  ok(xss.html.includes("&lt;script&gt;") && xss.html.includes("&amp;") && xss.html.includes("&lt;/code&gt;"), "highlight escapes <, >, & and </code>");
  const plainResult = syntax.highlight('plain <b>text</b> & stuff\n', "weird.zzz");
  ok(plainResult.language === null && plainResult.label === "ZZZ" && plainResult.highlighted === false && plainResult.html === "plain &lt;b&gt;text&lt;/b&gt; &amp; stuff\n", "unknown extension falls back to escaped plain text with uppercase label");
  ok(syntax.languageLabelFor("notes.txt") === "Plain text" && syntax.languageLabelFor("LICENSE") === "Plain text", "plain text filenames use the Plain text label");
  const bigBytes = syntax.highlight("const x = 1;\n".repeat(30000), "big.ts");
  ok(bigBytes.highlighted === false && bigBytes.label === "TypeScript" && bigBytes.html.startsWith("const x = 1;"), "files above the byte cap fall back to escaped plain text");
  const bigLines = syntax.highlight("const x = 1;\n".repeat(12001), "big-lines.ts");
  ok(bigLines.highlighted === false && bigLines.html.includes("const x = 1;"), "files above the line cap fall back to escaped plain text");
  const ideWorkbenchSrc = readFileSync("src/components/IdeWorkbench.tsx", "utf8");
  ok(ideWorkbenchSrc.includes('className={`ide-highlight') && ideWorkbenchSrc.includes('aria-hidden="true"') && ideWorkbenchSrc.includes("dangerouslySetInnerHTML") && ideWorkbenchSrc.includes("syncHighlight") && ideWorkbenchSrc.includes("languageLabelFor"), "IdeWorkbench renders the synchronized aria-hidden highlight overlay and language labels");
  ok(
    ideWorkbenchSrc.includes("HIGHLIGHT_DEBOUNCE_MS") &&
      ideWorkbenchSrc.includes("pendingEditRef") &&
      ideWorkbenchSrc.includes("const lineCount = useMemo") &&
      ideWorkbenchSrc.includes("interimHighlight"),
    "IdeWorkbench debounces syntax highlighting while typing and keeps escaped interim text",
  );
  ok(
    ideWorkbenchSrc.includes("GUTTER_OVERSCAN") &&
      ideWorkbenchSrc.includes("topSpacer") &&
      ideWorkbenchSrc.includes("bottomSpacer") &&
      ideWorkbenchSrc.includes("scrollKey"),
    "IdeWorkbench virtualizes gutter line numbers with fixed-height spacers",
  );
  const ideCss = readFileSync("src/styles/ide.css", "utf8");
  ok(ideCss.includes(".ide-highlight") && ideCss.includes(".hljs-keyword") && ideCss.includes(".hljs-string") && ideCss.includes(".hljs-number") && ideCss.includes(".hljs-comment") && ideCss.includes(".hljs-addition") && ideCss.includes(".hljs-deletion"), "ide.css defines syntax overlay and token styles");
  ok(/color-mix\(in srgb, var\(--/.test(ideCss.slice(ideCss.indexOf(".ide-highlight"), ideCss.indexOf(".ide-editor-empty"))), "IDE syntax tokens derive colors from theme variables");
  ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(ideCss.replace(/\/\*[\s\S]*?\*\//g, "")), "ide.css has no hardcoded numeric palette colors");
  ok(!/scrollbar-width\s*:|scrollbar-color\s*:/.test(ideCss), "ide.css has no native scrollbar overrides");
  const topbarSrc = readFileSync("src/components/TopBar.tsx", "utf8");
  ok(topbarSrc.includes("topbar-ide-open") && topbarSrc.includes("topbar-ide-window") && topbarSrc.includes("openIde()") && topbarSrc.includes("window.piDesktop?.ide?.openWindow") && topbarSrc.includes('t("ide.open")') && topbarSrc.includes('t("ide.detachedOpen")'), "TopBar exposes IDE open and detached-window buttons using existing store/IPC and i18n keys");
  ok(topbarSrc.includes("disabled={!cwd}") && topbarSrc.includes("!ideWindowAvailable"), "TopBar IDE buttons disable when no workspace or detached API is unavailable");
  console.log(`IDE_BACKEND_OK (${checks} checks)`);
} catch (error) {
  console.error("IDE_BACKEND_FAIL", error);
  process.exitCode = 1;
} finally {
  restoreEnv();
  try {
    bridge?.stop();
  } catch {}
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

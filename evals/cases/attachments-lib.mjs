import { build } from "../../node_modules/esbuild/lib/main.js";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
await build({ entryPoints: ["src/lib/attachments.ts"], bundle: true, format: "esm", outfile: "/tmp/attachments-mod.mjs", platform: "node" });
const mod = await import(pathToFileURL("/tmp/attachments-mod.mjs").href);
let fail = 0;
const ok = (c, m) => { if (!c) { fail++; console.log("FAIL", m); } };
const long = "x".repeat(250);
const formatted = mod.formatPromptWithAttachments("Look at @README.md and @\"src/a b.ts\" please", [
  { kind: "text", name: "README.md", mimeType: "text/markdown", size: 100, relativePath: "README.md", text: "# Hi", truncated: false },
  { kind: "binary", name: "doc.pdf", mimeType: "application/pdf", size: 2048, path: "/tmp/attachments/doc.pdf", relativePath: "doc.pdf" },
]);
const parsed = mod.parsePromptAttachments(formatted);
ok(parsed.text === "Look at @README.md and @\"src/a b.ts\" please", "strip block text");
ok(parsed.attachments.length === 2, "2 attachments");
ok(parsed.attachments[0].name === "README.md" && parsed.attachments[0].path === "README.md" && parsed.attachments[0].kind === "text", "text meta");
ok(parsed.attachments[1].name === "doc.pdf" && parsed.attachments[1].path === "doc.pdf" && parsed.attachments[1].kind === "binary", "binary meta");
ok(formatted.includes("<attachment name=\"README.md\"") && formatted.includes("# Hi"), "format includes text body");
ok(mod.parsePromptAttachments("plain").text === "plain" && mod.parsePromptAttachments("plain").attachments.length === 0, "plain passthrough");
const tokens = mod.extractMentionTokens("mail a@b.com, see @README.md and @\"src/a b.ts\" or @docs/x.md.");
ok(tokens.length === 3 && tokens[0] === "README.md" && tokens[1] === "src/a b.ts" && tokens[2] === "docs/x.md", "mentions " + JSON.stringify(tokens));
const ctx1 = mod.findMentionContext("hello @read", 11);
ok(ctx1 && ctx1.query === "read" && ctx1.start === 6 && ctx1.end === 11, "mention ctx");
ok(mod.findMentionContext("hello world", 11) === null, "no mention");
ok(mod.findMentionContext("a@b.com", 7) === null, "email not mention");
ok(mod.formatMentionText("src/a.ts") === "@src/a.ts", "mention plain");
ok(mod.formatMentionText("src/a b.ts") === "@\"src/a b.ts\"", "mention quoted");
const files = ["src/app.tsx", "README.md", "docs/readme-guide.md", "src/utils/helpers.ts", "other/read.ts"];
const f1 = mod.filterWorkspaceFiles(files, "read");
ok(f1[0] === "README.md" || f1[0] === "docs/readme-guide.md", "basename priority " + JSON.stringify(f1));
ok(f1.includes("other/read.ts") && f1.length <= 12, "includes matches");
const f2 = mod.filterWorkspaceFiles(files, "sap");
ok(f2.includes("src/app.tsx"), "fuzzy subsequence");
const budget = mod.parsePromptAttachments(mod.formatPromptWithAttachments("", [{ kind: "text", name: "long.txt", mimeType: "text/plain", size: 250, text: long }]));
ok(budget.attachments.length === 1 && budget.text === "", "empty prompt with attachment");

// Mention candidates: attached files lead, use name/relativePath tokens (never staged absolute paths).
const mentionAttachments = [
  { kind: "text", name: "README.md", relativePath: "README.md", mimeType: "text/markdown", size: 100 },
  { kind: "binary", name: "data.bin", path: "/tmp/agent/attachments/data.bin", mimeType: "application/octet-stream", size: 7 },
  { kind: "image", name: "dot.png", mimeType: "image/png", size: 68 },
  { kind: "text", name: "guide.md", relativePath: "docs/guide.md", mimeType: "text/markdown", size: 40 },
];
const attachedOnly = mod.buildMentionCandidates([], mentionAttachments, "");
ok(attachedOnly.length === 4 && attachedOnly.every((c) => c.attached === true), "attached candidates included with empty workspace and empty query");
ok(
  attachedOnly.map((c) => c.path).join(",") === "README.md,data.bin,dot.png,docs/guide.md",
  "attached candidates keep order and use relativePath/name " + JSON.stringify(attachedOnly.map((c) => c.path)),
);
ok(!attachedOnly.some((c) => String(c.path).startsWith("/")), "staged absolute paths never become mention tokens");
const binCandidate = attachedOnly.find((c) => c.name === "data.bin");
ok(binCandidate && binCandidate.path === "data.bin" && binCandidate.dir === "" && !binCandidate.isImage, "picker binary candidate uses name token");
const imgCandidate = attachedOnly.find((c) => c.name === "dot.png");
ok(imgCandidate && imgCandidate.isImage && imgCandidate.attached, "attached image flagged isImage");
const guideCandidate = attachedOnly.find((c) => c.name === "guide.md");
ok(guideCandidate && guideCandidate.path === "docs/guide.md" && guideCandidate.dir === "docs/", "attached nested path splits dir/name");

// Dedupe workspace duplicates against attached entries; workspace images still lead before workspace files.
const mixed = mod.buildMentionCandidates(
  ["src/app.tsx", "README.md", "docs/notes.md", "dot.png", "assets/pic.png"],
  [
    { kind: "text", name: "README.md", relativePath: "README.md" },
    { kind: "binary", name: "notes.md", path: "/tmp/agent/attachments/notes.md" },
  ],
  "",
);
ok(
  mixed.length === 5 && mixed[0].attached && mixed[1].attached,
  "attached entries lead and total includes remaining workspace files " + JSON.stringify(mixed.map((c) => `${c.attached ? "a" : "w"}:${c.path}`)),
);
ok(mixed[0].path === "README.md" && mixed[0].attached, "attached workspace file first");
ok(!mixed.some((c) => !c.attached && c.path === "README.md"), "workspace README not shown twice");
ok(!mixed.some((c) => !c.attached && c.path === "docs/notes.md"), "workspace duplicate of picker attachment hidden");
const wsOrder = mixed.filter((c) => !c.attached).map((c) => c.path);
ok(wsOrder.join(",") === "dot.png,assets/pic.png,src/app.tsx", "workspace images lead before workspace files " + JSON.stringify(wsOrder));

// Query filtering across attached and workspace candidates.
const dataQuery = mod.buildMentionCandidates(["src/app.tsx", "README.md"], mentionAttachments, "data");
ok(dataQuery.length === 1 && dataQuery[0].attached && dataQuery[0].path === "data.bin", "query filters to attached picker file");
const spaceQuery = mod.buildMentionCandidates([], [{ kind: "text", name: "a b.txt", relativePath: "src/a b.txt" }], "a b");
ok(spaceQuery.length === 1 && spaceQuery[0].path === "src/a b.txt", "quoted multi-token query matches attached relative path");
ok(mod.buildMentionCandidates([], mentionAttachments, "zzz-no-match").length === 0, "non-matching query returns no candidates");

// Limit caps total candidates with attached first.
const limitedAttached = mod.buildMentionCandidates(["a.png", "b.png", "c.ts", "d.ts"], mentionAttachments, "", 2);
ok(limitedAttached.length === 2 && limitedAttached.every((c) => c.attached), "limit keeps attached entries first");
const limitedWorkspace = mod.buildMentionCandidates(["a.png", "b.png", "c.ts", "d.ts"], [], "", 2);
ok(limitedWorkspace.length === 2 && limitedWorkspace.every((c) => c.isImage), "workspace limit still leads with images");

// attachmentMatchesMention normalization: quotes, separators, relative paths and basenames.
const readmeAtt = { kind: "text", name: "README.md", relativePath: "README.md", path: "/ws/README.md" };
ok(mod.attachmentMatchesMention(readmeAtt, "README.md") && mod.attachmentMatchesMention(readmeAtt, "@README.md"), "matches relativePath/name with optional @");
ok(mod.attachmentMatchesMention(readmeAtt, '@"README.md"'), "matches quoted mention token");
const spacedAtt = { kind: "text", name: "a b.txt", relativePath: "src/a b.txt" };
ok(mod.attachmentMatchesMention(spacedAtt, "src/a b.txt") && mod.attachmentMatchesMention(spacedAtt, '@"src/a b.txt"'), "matches relative path with spaces and quotes");
ok(mod.attachmentMatchesMention(spacedAtt, "src\\a b.txt"), "matches backslash path separators");
ok(mod.attachmentMatchesMention(spacedAtt, "a b.txt"), "non-image basename token matches name");
const stagedAtt = { kind: "binary", name: "doc.pdf", path: "/tmp/attachments/doc.pdf" };
ok(mod.attachmentMatchesMention(stagedAtt, "doc.pdf") && mod.attachmentMatchesMention(stagedAtt, '@"doc.pdf"'), "staged binary matches by name token");
ok(mod.attachmentMatchesMention({ kind: "image", name: "dot.png" }, "dot.png"), "image mention keeps name match");
ok(!mod.attachmentMatchesMention(spacedAtt, "other.txt"), "non-matching token rejected");
console.log(fail ? `FAILED ${fail}` : "ATTACHMENTS_LIB_OK");
process.exit(fail ? 1 : 0);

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
console.log(fail ? `FAILED ${fail}` : "ATTACHMENTS_LIB_OK");
process.exit(fail ? 1 : 0);

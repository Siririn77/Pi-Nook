/**
 * verbose-log — redaction, summaries, 0600 JSONL output and extension logger wiring.
 */
import { createJiti } from "../../node_modules/jiti/lib/jiti.mjs";
import { mkdtempSync, mkdirSync, readFileSync, statSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const assert = (cond, message) => {
  if (!cond) throw new Error("ASSERT: " + message);
};
const temp = mkdtempSync(path.join(os.tmpdir(), "nook-vlog-"));
process.env.PI_NOOK_AGENT_DIR = path.join(temp, "agent");
process.env.PI_NOOK_VERBOSE_LOG = "1";
process.env.PI_NOOK_VERBOSE_LOG_STDERR = "0";
mkdirSync(process.env.PI_NOOK_AGENT_DIR, { recursive: true });

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const mainLog = await jiti.import(new URL("../../electron/verbose-log.ts", import.meta.url).pathname);
const extLog = await jiti.import(new URL("../../agent/extensions/ui/verbose-log.ts", import.meta.url).pathname);

try {
  assert(mainLog.isVerboseLogEnabled(process.env.PI_NOOK_AGENT_DIR), "main logger follows env");
  assert(extLog.isVerboseEnabled(), "extension logger follows env");
  const secret = "sk-abcdefghijklmnop";
  const redacted = mainLog.redactValue({
    apiKey: secret,
    authorization: `Bearer ${secret}`,
    vaultSecret: "ghp_vaultSecretValue1234567890",
    vaultSecretJson: JSON.stringify({ vaultSecret: "ghp_vaultSecretValue1234567890" }),
    nested: { token: "tok-123456789", note: `key is ${secret}` },
    headers: { Authorization: "Bearer zzzzzzzz", "content-type": "application/json" },
  });
  assert(redacted.apiKey === "[redacted]", "key-based apiKey redaction");
  assert(redacted.authorization === "[redacted]", "key-based authorization redaction");
  assert(redacted.vaultSecret === "[redacted]", "key-based vaultSecret redaction");
  assert(!redacted.vaultSecretJson.includes("ghp_vaultSecretValue1234567890"), "JSON-quoted vaultSecret string redaction");
  assert(redacted.nested.note.includes("sk-***") && !redacted.nested.note.includes(secret), "inline sk- redaction");
  assert(redacted.headers.Authorization === "[redacted]", "authorization header redaction");
  assert(JSON.stringify(redacted).indexOf(secret) < 0, "secret absent from redacted payload");
  assert(!JSON.stringify(redacted).includes("ghp_vaultSecretValue1234567890"), "vault secret absent from redacted payload");
  const summary = mainLog.summarizeText("hello world");
  assert(summary.chars === 11 && summary.sha1.length === 12 && summary.preview === "hello world", "summarizeText shape");
  const clipped = mainLog.clipText("x".repeat(2000), 100);
  assert(clipped.includes("chars, sha1:"), "clipText appends size/hash");

  mainLog.appendVerboseLog(process.env.PI_NOOK_AGENT_DIR, "unit_event", { apiKey: secret, vaultSecret: "ghp_vaultSecretValue1234567890", value: 1 }, "main-test");
  extLog.vlog("unit_ext_event", { authorization: `Bearer ${secret}`, input: JSON.stringify({ vaultSecret: "ghp_vaultSecretValue1234567890" }), ok: true });
  const file = mainLog.verboseLogFile(process.env.PI_NOOK_AGENT_DIR);
  const raw = readFileSync(file, "utf8");
  const mode = statSync(file).mode & 0o777;
  const lines = raw.trim().split("\n").map((line) => JSON.parse(line));
  assert(mode === 0o600, `log file mode is 0600 (${mode.toString(8)})`);
  assert(lines.length === 2, `two log lines written (${lines.length})`);
  assert(lines.some((line) => line.event === "unit_event" && line.source === "main-test"), "main event written");
  assert(lines.some((line) => line.event === "unit_ext_event" && line.source === "pi-extension"), "extension event written");
  assert(!raw.includes(secret), "no secret leaks to verbose JSONL");
  assert(!raw.includes("ghp_vaultSecretValue1234567890"), "no vault secret leaks to verbose JSONL");
  console.log("VERBOSE_LOG_OK");
} finally {
  rmSync(temp, { recursive: true, force: true });
}

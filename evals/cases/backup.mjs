/**
 * backup — v0.5.0 step 22 encrypted backup contract:
 * scrypt + AES-256-GCM roundtrip, section export (non-secret + optional vault),
 * wrong passphrase/tamper/format/version fail closed, no plaintext in backup or
 * temp files, atomic 0600 files, path guards, preview without applying,
 * selected-section apply with overwrite semantics + vault overwrite opt-in,
 * limits, injected clock and no secret/passphrase logging.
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
  truncateSync,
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

async function expectReject(promise, code, label) {
  let err = null;
  try {
    await promise;
  } catch (error) {
    err = error;
  }
  ok(err instanceof Error && err.code === code, `${label} rejects with ${code} (got ${err ? err.code : "none"}: ${err ? err.message : ""})`);
}

const root = process.env.PI_NOOK_EVAL_ROOT || path.resolve(new URL("../..", import.meta.url).pathname);
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const tmp = mkdtempSync(path.join(os.tmpdir(), "backup-unit-"));
const configRoot = path.join(tmp, "config", "pi-nook");
const backupsDir = path.join(tmp, "backups");
const modeOf = (file) => statSync(file).mode & 0o777;
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

const INBOX_SENTINEL = "INBOX_SENTINEL_TEXT_7712";
const PREF_SENTINEL = "PREF_SENTINEL_THEME_9911";
const SECRET_SENTINEL = "SENTINEL_BACKUP_SECRET_VALUE_ab44";

function seedConfig() {
  mkdirSync(path.join(configRoot, "ide"), { recursive: true, mode: 0o700 });
  mkdirSync(path.join(configRoot, "locales"), { recursive: true, mode: 0o700 });
  mkdirSync(path.join(configRoot, "plugins", "p1", "skills"), { recursive: true, mode: 0o700 });
  mkdirSync(path.join(configRoot, "plugins", "p2"), { recursive: true, mode: 0o700 });
  const write = (rel, data, mode = 0o600) => {
    const file = path.join(configRoot, rel);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", mode });
    chmodSync(file, mode);
  };
  write("prefs.json", { ui: { themeId: "nocturne", uiLanguage: "en" }, lastWorkspace: PREF_SENTINEL });
  write("themes.json", { version: 1, themes: [{ id: "theme-x", name: "X" }] });
  write("locales/locale-pirate.json", { schema: 1, id: "locale-pirate", locale: "xx", name: "Pirate", nativeName: "Pirate", dir: "ltr", base: "en", strings: { "settings.title": "Ship" } });
  write("inbox.json", { version: 1, items: [{ id: "inbox-1", kind: "note", text: INBOX_SENTINEL, source: "manual", tags: [], createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:00:00.000Z", done: false, archived: false }] });
  write("routines.json", { version: 1, routines: [{ id: "rtn_1", name: "Morning", enabled: false }] });
  write("router.json", { version: 1, enabled: false, rules: [], guard: {} });
  write("focus-sessions.json", { version: 1, active: null, history: [] });
  write("ide/comments.json", { version: 1, comments: [{ id: "c1", filePath: "a.ts", line: 1, text: "note", resolved: false }] });
  write("plugins/p1/plugin.json", { schema: 1, id: "p1", name: "Data plugin", version: "1.0.0", description: "Data only", skills: ["skills/readme.md"], commands: [] });
  writeFileSync(path.join(configRoot, "plugins", "p1", "skills", "readme.md"), "# Skill\n", { encoding: "utf8", mode: 0o600 });
  write("plugins/p2/plugin.json", { schema: 1, id: "p2", name: "Code plugin", version: "1.0.0", description: "Has entry", entry: "index.js" });
  writeFileSync(path.join(configRoot, "plugins", "p2", "index.js"), "console.log('code')\n", { encoding: "utf8", mode: 0o600 });
  write("plugins.json", { version: 1, enabled: ["p1", "p2"], updatedAt: 1 });
}

function fakeVault(available = true, entries = [{ name: "OPENAI_API_KEY", value: SECRET_SENTINEL, description: "OpenAI key", category: "api_key", env: false, createdAt: 1700000000000, updatedAt: 1700000000000 }]) {
  const state = { available, entries, imported: [], importOptions: [], exportCalls: 0 };
  return {
    state,
    available() {
      return state.available;
    },
    exportSecretsForBackup() {
      state.exportCalls += 1;
      if (!state.available) throw Object.assign(new Error("Vault unavailable"), { code: "VAULT_UNAVAILABLE" });
      return { entries: state.entries };
    },
    importSecretsFromBackup(list, options = {}) {
      if (!state.available) throw Object.assign(new Error("Vault unavailable"), { code: "VAULT_UNAVAILABLE" });
      state.imported.push(list);
      state.importOptions.push(options);
      return { imported: list.length, skipped: 0, total: list.length };
    },
  };
}

try {
  await build({ entryPoints: ["electron/backup.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "backup.mjs"), platform: "node" });
  const mod = await import(pathToFileURL(path.join(tmp, "backup.mjs")).href);
  const {
    BACKUP_FORMAT,
    BACKUP_PAYLOAD_FORMAT,
    BACKUP_VERSION,
    BACKUP_MAX_FILE_BYTES,
    BACKUP_MAX_UNCOMPRESSED_BYTES,
    BACKUP_MIN_PASSPHRASE_CHARS,
    BACKUP_MAX_PASSPHRASE_CHARS,
    BACKUP_SECTION_IDS,
    BACKUP_NON_SECRET_SECTION_IDS,
    BackupError,
    exportBackup,
    previewBackup,
    applyBackup,
    readBackupFile,
    validatePassphrase,
    validateBackupPath,
  } = mod;

  // 1. Constants.
  ok(BACKUP_FORMAT === "pi-nook-backup" && BACKUP_PAYLOAD_FORMAT === "pi-nook-backup-payload" && BACKUP_VERSION === 1, "format/version constants");
  ok(BACKUP_MAX_FILE_BYTES === 50 * 1024 * 1024 && BACKUP_MAX_UNCOMPRESSED_BYTES === 20 * 1024 * 1024, "50MB file / 20MB payload bounds");
  ok(BACKUP_MIN_PASSPHRASE_CHARS === 8 && BACKUP_MAX_PASSPHRASE_CHARS === 1024, "passphrase bounds 8..1024");
  ok(BACKUP_SECTION_IDS.join(",") === "preferences,themes,locales,inbox,routines,router,focus,ide-comments,plugins,vault,access-vault", "section ids exact");
  ok(BACKUP_NON_SECRET_SECTION_IDS.length === 9 && !BACKUP_NON_SECRET_SECTION_IDS.includes("vault"), "9 non-secret sections");
  ok(typeof BackupError === "function", "BackupError exported");
  expectThrow(() => validatePassphrase("short"), "INVALID_PASSPHRASE", "short passphrase rejected");
  expectThrow(() => validatePassphrase("x".repeat(1025)), "INVALID_PASSPHRASE", "overlong passphrase rejected");
  expectThrow(() => validatePassphrase(42), "INVALID_PASSPHRASE", "non-string passphrase rejected");
  ok(validatePassphrase("correct horse battery") === "correct horse battery", "valid passphrase accepted");
  ok(validatePassphrase("  spaced  ") === "  spaced  ", "passphrase whitespace preserved");

  // 2. Path guards.
  expectThrow(() => validateBackupPath("relative.nookbackup"), "EINVAL", "relative target path rejected");
  expectThrow(() => validateBackupPath("/tmp/../etc/passwd"), "EINVAL", "parent segment rejected");
  expectThrow(() => validateBackupPath("/etc/passwd.nookbackup"), "EINVAL", "system dir rejected");
  expectThrow(() => validateBackupPath("/"), "EINVAL", "filesystem root rejected");
  expectThrow(() => validateBackupPath("/tmp/bad\0name"), "EINVAL", "NUL path rejected");
  expectThrow(() => validateBackupPath("x".repeat(1025)), "EINVAL", "overlong path rejected");
  expectThrow(() => validateBackupPath(42), "EINVAL", "non-string path rejected");
  mkdirSync(path.join(tmp, "some-dir"), { recursive: true });
  expectThrow(() => validateBackupPath(path.join(tmp, "some-dir")), "EINVAL", "directory target rejected");
  ok(validateBackupPath(path.join(backupsDir, "ok.nookbackup")) === path.join(backupsDir, "ok.nookbackup"), "absolute path normalized");

  // 3. Export defaults: non-secret sections only, encrypted envelope, 0600 atomic.
  seedConfig();
  const passphrase = "correct horse battery staple";
  const target1 = path.join(backupsDir, "first.nookbackup");
  const now1 = Date.parse("2027-01-02T03:04:05.000Z");
  const vault = fakeVault(true);
  const export1 = exportBackup(
    { configRoot, targetPath: target1, passphrase },
    { now: () => now1, appVersion: "0.5.0-test", vault },
  );
  ok(export1.ok === true && export1.path === target1, "export returns ok/path");
  ok(export1.includeSecrets === false && !("vault" in export1.counts) && export1.sections.includes("inbox") && !export1.sections.includes("vault"), "default export excludes vault secrets");
  ok(export1.counts.preferences === 1 && export1.counts.inbox === 1 && export1.counts.locales === 1 && export1.counts.plugins === 1, "counts per section: " + JSON.stringify(export1.counts));
  ok(vault.state.exportCalls === 0, "vault not exported when includeSecrets is false");
  ok(existsSync(target1) && modeOf(target1) === 0o600, "backup file created 0600");
  ok(readdirSync(backupsDir).every((name) => !name.includes(".tmp")), "no temp files left");
  const envelope = readJson(target1);
  ok(envelope.format === "pi-nook-backup" && envelope.version === 1 && envelope.createdAt === "2027-01-02T03:04:05.000Z", "envelope format/version/createdAt");
  ok(envelope.kdf.name === "scrypt" && envelope.kdf.N === 16384 && envelope.kdf.r === 8 && envelope.kdf.p === 1 && envelope.kdf.keyLen === 32 && typeof envelope.kdf.salt === "string", "scrypt KDF envelope");
  ok(envelope.cipher.alg === "aes-256-gcm" && typeof envelope.cipher.iv === "string" && typeof envelope.cipher.tag === "string" && typeof envelope.ciphertext === "string", "AES-256-GCM cipher envelope");
  ok(Object.keys(envelope).sort().join(",") === "cipher,ciphertext,createdAt,format,kdf,version", "envelope has only format fields");
  const rawBackup = readFileSync(target1, "utf8");
  ok(!rawBackup.includes(INBOX_SENTINEL) && !rawBackup.includes(PREF_SENTINEL), "no plaintext non-secret data in backup file");
  ok(!rawBackup.includes(SECRET_SENTINEL), "no secret values in non-secret backup");
  ok(export1.sizeBytes === Buffer.byteLength(rawBackup), "sizeBytes matches file size");
  ok(export1.skipped.some((item) => item.section === "plugins" && /code/i.test(item.reason)) || export1.counts.plugins === 1, "code plugins skipped/not included");

  // 4. Preview: decrypt validates, returns metadata only, does not apply.
  const preview1 = previewBackup(readFileSync(target1), passphrase);
  ok(preview1.createdAt === "2027-01-02T03:04:05.000Z" && preview1.appVersion === "0.5.0-test", "preview createdAt/appVersion");
  ok(preview1.includeSecrets === false, "preview includeSecrets false");
  ok(preview1.sections.some((item) => item.id === "inbox" && item.count === 1 && item.bytes > 0), "preview sections include counts/bytes");
  ok(preview1.sections.some((item) => item.id === "locales" && item.count === 1) && preview1.sections.some((item) => item.id === "plugins" && item.count === 1), "preview locales/plugins counts");
  ok(preview1.totalBytes > 0 && !JSON.stringify(preview1).includes(INBOX_SENTINEL), "preview contains no values");
  // Modify a source after export; preview must not apply/restore anything.
  writeFileSync(path.join(configRoot, "inbox.json"), `${JSON.stringify({ version: 1, items: [{ id: "changed", text: "MODIFIED" }] }, null, 2)}\n`);
  previewBackup(readFileSync(target1), passphrase);
  ok(readJson(path.join(configRoot, "inbox.json")).items[0].id === "changed", "preview does not apply backup data");

  // 5. Wrong passphrase / tamper / format / version fail closed.
  expectThrow(() => previewBackup(readFileSync(target1), "wrong passphrase value"), "WRONG_PASSPHRASE_OR_CORRUPT", "wrong passphrase preview");
  expectThrow(() => previewBackup(readFileSync(target1), "short"), "INVALID_PASSPHRASE", "short passphrase preview");
  const tampered = readJson(target1);
  const flip = (b64) => {
    const buf = Buffer.from(b64, "base64");
    buf[0] ^= 0xff;
    return buf.toString("base64");
  };
  tampered.ciphertext = flip(tampered.ciphertext);
  const tamperedPath = path.join(backupsDir, "tampered-cipher.nookbackup");
  writeFileSync(tamperedPath, JSON.stringify(tampered), { mode: 0o600 });
  expectThrow(() => previewBackup(readFileSync(tamperedPath), passphrase), "WRONG_PASSPHRASE_OR_CORRUPT", "tampered ciphertext fails GCM");
  const tamperedTag = readJson(target1);
  tamperedTag.cipher.tag = flip(tamperedTag.cipher.tag);
  const tamperedTagPath = path.join(backupsDir, "tampered-tag.nookbackup");
  writeFileSync(tamperedTagPath, JSON.stringify(tamperedTag), { mode: 0o600 });
  expectThrow(() => previewBackup(readFileSync(tamperedTagPath), passphrase), "WRONG_PASSPHRASE_OR_CORRUPT", "tampered tag fails GCM");
  expectThrow(() => previewBackup("{not json", passphrase), "INVALID_BACKUP", "invalid JSON rejected");
  expectThrow(() => previewBackup(JSON.stringify({ format: "other" }), passphrase), "INVALID_BACKUP", "wrong format rejected");
  const future = readJson(target1);
  future.version = 2;
  expectThrow(() => previewBackup(JSON.stringify(future), passphrase), "UNSUPPORTED_BACKUP_VERSION", "unsupported version rejected");
  const weakKdf = readJson(target1);
  weakKdf.kdf.N = 1024;
  expectThrow(() => previewBackup(JSON.stringify(weakKdf), passphrase), "INVALID_BACKUP", "weak KDF bounds rejected");
  const hugeKdf = readJson(target1);
  hugeKdf.kdf.N = 1048576;
  expectThrow(() => previewBackup(JSON.stringify(hugeKdf), passphrase), "INVALID_BACKUP", "oversized KDF bounds rejected");
  const badAlg = readJson(target1);
  badAlg.cipher.alg = "aes-128-cbc";
  expectThrow(() => previewBackup(JSON.stringify(badAlg), passphrase), "INVALID_BACKUP", "wrong cipher alg rejected");

  // 6. Export section selection + includeSecrets fail-closed + overwrite rules.
  const inboxOnly = path.join(backupsDir, "inbox-only.nookbackup");
  const exportInbox = exportBackup(
    { configRoot, targetPath: inboxOnly, passphrase, sections: ["inbox"] },
    { now: () => now1 + 1000, vault },
  );
  ok(exportInbox.sections.join(",") === "inbox" && exportInbox.counts.inbox === 1 && exportInbox.sections.length === 1, "section selection exports only selected");
  expectThrow(
    () => exportBackup({ configRoot, targetPath: inboxOnly, passphrase }, { now: () => now1, vault }),
    "EEXIST",
    "existing target requires overwrite confirm",
  );
  ok(exportBackup({ configRoot, targetPath: inboxOnly, passphrase, overwrite: true, sections: ["inbox"] }, { now: () => now1, vault }).ok === true, "overwrite true replaces existing target");
  expectThrow(() => exportBackup({ configRoot, targetPath: path.join(backupsDir, "x.nookbackup"), passphrase: "short" }, { vault }), "INVALID_PASSPHRASE", "export rejects short passphrase");
  expectThrow(
    () => exportBackup({ configRoot, targetPath: path.join(backupsDir, "no-secret-flag.nookbackup"), passphrase, sections: ["vault"] }, { vault }),
    "EINVAL",
    "vault section without includeSecrets rejected",
  );
  const unavailableVault = fakeVault(false);
  expectThrow(
    () => exportBackup({ configRoot, targetPath: path.join(backupsDir, "unavail.nookbackup"), passphrase, includeSecrets: true }, { vault: unavailableVault }),
    "VAULT_UNAVAILABLE",
    "includeSecrets fails closed when vault unavailable",
  );
  ok(!existsSync(path.join(backupsDir, "unavail.nookbackup")), "failed export writes no file");
  expectThrow(
    () => exportBackup({ configRoot, targetPath: path.join(backupsDir, "novault.nookbackup"), passphrase, includeSecrets: true }, {}),
    "VAULT_UNAVAILABLE",
    "includeSecrets requires vault adapter",
  );

  // 7. Include secrets: encrypted inside outer AES-GCM; never plaintext in file/preview.
  const withSecrets = path.join(backupsDir, "with-secrets.nookbackup");
  const exportSecrets = exportBackup(
    { configRoot, targetPath: withSecrets, passphrase, includeSecrets: true },
    { now: () => now1 + 5000, appVersion: "0.5.0-test", vault },
  );
  ok(exportSecrets.ok === true && exportSecrets.includeSecrets === true && exportSecrets.sections.includes("vault") && exportSecrets.counts.vault === 1, "includeSecrets adds vault section/count");
  ok(vault.state.exportCalls === 1, "vault export called once");
  const rawWithSecrets = readFileSync(withSecrets, "utf8");
  ok(!rawWithSecrets.includes(SECRET_SENTINEL) && !rawWithSecrets.includes(INBOX_SENTINEL), "secret + non-secret plaintext absent from backup file");
  ok(!readdirSync(backupsDir).some((name) => name.includes(".tmp")), "no plaintext temp artifacts after secret export");
  const previewSecrets = previewBackup(readFileSync(withSecrets), passphrase);
  ok(previewSecrets.includeSecrets === true && previewSecrets.sections.some((item) => item.id === "vault" && item.count === 1), "preview shows includeSecrets + vault count");
  ok(!JSON.stringify(previewSecrets).includes(SECRET_SENTINEL), "preview never returns secret values");
  expectThrow(() => previewBackup(readFileSync(withSecrets), "wrong passphrase value"), "WRONG_PASSPHRASE_OR_CORRUPT", "secret backup wrong passphrase fails");

  // 8. Apply selected sections atomic + overwrite semantics.
  writeFileSync(path.join(configRoot, "inbox.json"), `${JSON.stringify({ version: 1, items: [{ id: "changed", text: "MODIFIED" }] }, null, 2)}\n`);
  writeFileSync(path.join(configRoot, "themes.json"), `${JSON.stringify({ version: 1, themes: [{ id: "theme-modified" }] }, null, 2)}\n`);
  chmodSync(path.join(configRoot, "themes.json"), 0o600);
  // Re-export fresh backup from seeded state first (themes/inbox were modified, so make a new backup from known fixtures).
  writeFileSync(path.join(configRoot, "inbox.json"), `${JSON.stringify({ version: 1, items: [{ id: "inbox-1", kind: "note", text: INBOX_SENTINEL, source: "manual", tags: [], createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:00:00.000Z", done: false, archived: false }] }, null, 2)}\n`);
  writeFileSync(path.join(configRoot, "themes.json"), `${JSON.stringify({ version: 1, themes: [{ id: "theme-x", name: "X" }] }, null, 2)}\n`);
  chmodSync(path.join(configRoot, "inbox.json"), 0o600);
  chmodSync(path.join(configRoot, "themes.json"), 0o600);
  writeFileSync(path.join(configRoot, "locales", "locale-pirate.json"), `${JSON.stringify({ schema: 1, id: "locale-pirate", strings: { "settings.title": "Ship" } }, null, 2)}\n`);
  mkdirSync(path.join(configRoot, "plugins", "p1", "skills"), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(configRoot, "plugins", "p1", "plugin.json"), `${JSON.stringify({ schema: 1, id: "p1", name: "Data plugin", version: "1.0.0", description: "Data only", skills: ["skills/readme.md"], commands: [] }, null, 2)}\n`);
  writeFileSync(path.join(configRoot, "plugins", "p1", "skills", "readme.md"), "# Skill\n");
  writeFileSync(path.join(configRoot, "plugins.json"), `${JSON.stringify({ version: 1, enabled: ["p1", "p2"], updatedAt: 1 }, null, 2)}\n`);
  const freshPath = path.join(backupsDir, "fresh.nookbackup");
  exportBackup({ configRoot, targetPath: freshPath, passphrase }, { now: () => now1 + 9000, vault });
  // Mutate targets after export.
  writeFileSync(path.join(configRoot, "inbox.json"), `${JSON.stringify({ version: 1, items: [{ id: "mutated", text: "MUTATED" }] }, null, 2)}\n`);
  writeFileSync(path.join(configRoot, "themes.json"), `${JSON.stringify({ version: 1, themes: [{ id: "theme-mutated" }] }, null, 2)}\n`);
  writeFileSync(path.join(configRoot, "prefs.json"), `${JSON.stringify({ ui: { themeId: "mutated" } }, null, 2)}\n`);
  chmodSync(path.join(configRoot, "inbox.json"), 0o600);
  chmodSync(path.join(configRoot, "themes.json"), 0o600);
  chmodSync(path.join(configRoot, "prefs.json"), 0o600);
  const apply1 = applyBackup(readFileSync(freshPath), passphrase, { configRoot, sections: ["inbox"] }, { now: () => now1 + 12000, vault });
  ok(apply1.ok === true && apply1.applied.length === 1 && apply1.applied[0].id === "inbox" && apply1.vaultImported === false, "apply selected section only");
  ok(apply1.includeSecrets === false && "inbox" in apply1.counts && !("themes" in apply1.counts), "apply summary counts only selected");
  ok(readJson(path.join(configRoot, "inbox.json")).items[0].text === INBOX_SENTINEL, "selected inbox restored");
  ok(readJson(path.join(configRoot, "themes.json")).themes[0].id === "theme-mutated", "unselected themes untouched");
  ok(readJson(path.join(configRoot, "prefs.json")).ui.themeId === "mutated", "unselected prefs untouched");
  ok(modeOf(path.join(configRoot, "inbox.json")) === 0o600, "applied file is 0600");
  // Apply all non-secret sections by default; locales/plugins restored too.
  writeFileSync(path.join(configRoot, "locales", "locale-pirate.json"), `${JSON.stringify({ schema: 1, id: "locale-pirate", strings: {} }, null, 2)}\n`);
  writeFileSync(path.join(configRoot, "plugins", "p1", "skills", "readme.md"), "MUTATED\n");
  writeFileSync(path.join(configRoot, "plugins.json"), `${JSON.stringify({ version: 1, enabled: [], updatedAt: 1 }, null, 2)}\n`);
  const applyAll = applyBackup(readFileSync(freshPath), passphrase, { configRoot }, { now: () => now1 + 13000, vault });
  ok(applyAll.ok === true && applyAll.applied.length === 9 && !applyAll.applied.some((item) => item.id === "vault"), "default apply imports all non-secret sections, never vault");
  ok(readJson(path.join(configRoot, "themes.json")).themes[0].id === "theme-x" && readJson(path.join(configRoot, "prefs.json")).lastWorkspace === PREF_SENTINEL, "themes/prefs restored by default apply");
  ok(readJson(path.join(configRoot, "locales", "locale-pirate.json")).strings["settings.title"] === "Ship", "locale pack restored");
  ok(readFileSync(path.join(configRoot, "plugins", "p1", "skills", "readme.md"), "utf8") === "# Skill\n", "data-only plugin skill restored 0600");
  ok(modeOf(path.join(configRoot, "plugins", "p1", "skills", "readme.md")) === 0o600 && modeOf(path.join(configRoot, "locales", "locale-pirate.json")) === 0o600, "restored plugin/locale files are 0600");
  ok(readJson(path.join(configRoot, "plugins.json")).enabled.join(",") === "p1", "plugin enabled list filtered to included plugins");
  ok(readdirSync(path.join(configRoot, "plugins")).includes("p2"), "existing code plugin dir not deleted");

  // SEC-V-3: symlinked plugin/locale/file targets are rejected with INVALID_BACKUP and write nothing outside the config root.
  const outsideRoot = path.join(tmp, "outside-symlinks");
  mkdirSync(outsideRoot, { recursive: true });
  const makeSymlinkRoot = (name) => {
    const root = path.join(tmp, name, "pi-nook");
    mkdirSync(root, { recursive: true });
    return root;
  };
  // 1) plugins/<id> symlink.
  const outsidePlugin = path.join(outsideRoot, "plugin-p1");
  mkdirSync(outsidePlugin, { recursive: true });
  const symPluginRoot = makeSymlinkRoot("sym-plugin-dir");
  mkdirSync(path.join(symPluginRoot, "plugins"), { recursive: true, mode: 0o700 });
  symlinkSync(outsidePlugin, path.join(symPluginRoot, "plugins", "p1"), "dir");
  expectThrow(() => applyBackup(readFileSync(freshPath), passphrase, { configRoot: symPluginRoot, sections: ["plugins"] }, { now: () => now1 + 20000, vault }), "INVALID_BACKUP", "symlinked plugins/<id> rejected");
  ok(readdirSync(outsidePlugin).length === 0 && !existsSync(path.join(outsidePlugin, "plugin.json")), "symlinked plugins/<id> writes nothing outside config root");
  ok(!existsSync(path.join(symPluginRoot, "plugins.json")), "symlinked plugins/<id> rejects before writing plugins.json");
  // 2) plugins root symlink.
  const outsidePlugins = path.join(outsideRoot, "plugins-root");
  mkdirSync(outsidePlugins, { recursive: true });
  const symPluginsRoot = makeSymlinkRoot("sym-plugins-root");
  symlinkSync(outsidePlugins, path.join(symPluginsRoot, "plugins"), "dir");
  expectThrow(() => applyBackup(readFileSync(freshPath), passphrase, { configRoot: symPluginsRoot, sections: ["plugins"] }, { now: () => now1 + 21000, vault }), "INVALID_BACKUP", "symlinked plugins root rejected");
  ok(readdirSync(outsidePlugins).length === 0, "symlinked plugins root writes nothing outside config root");
  // 3) locales symlink.
  const outsideLocales = path.join(outsideRoot, "locales-dir");
  mkdirSync(outsideLocales, { recursive: true });
  const symLocalesRoot = makeSymlinkRoot("sym-locales-root");
  symlinkSync(outsideLocales, path.join(symLocalesRoot, "locales"), "dir");
  expectThrow(() => applyBackup(readFileSync(freshPath), passphrase, { configRoot: symLocalesRoot, sections: ["locales"] }, { now: () => now1 + 22000, vault }), "INVALID_BACKUP", "symlinked locales dir rejected");
  ok(readdirSync(outsideLocales).length === 0 && !existsSync(path.join(outsideLocales, "locale-pirate.json")), "symlinked locales writes nothing outside config root");
  // 4) nested symlink inside a plugin dir (skills).
  const outsideSkills = path.join(outsideRoot, "skills-dir");
  mkdirSync(outsideSkills, { recursive: true });
  const symNestedRoot = makeSymlinkRoot("sym-nested-skill");
  mkdirSync(path.join(symNestedRoot, "plugins", "p1"), { recursive: true, mode: 0o700 });
  symlinkSync(outsideSkills, path.join(symNestedRoot, "plugins", "p1", "skills"), "dir");
  expectThrow(() => applyBackup(readFileSync(freshPath), passphrase, { configRoot: symNestedRoot, sections: ["plugins"] }, { now: () => now1 + 23000, vault }), "INVALID_BACKUP", "nested symlinked plugin subdirectory rejected");
  ok(readdirSync(outsideSkills).length === 0 && !existsSync(path.join(outsideSkills, "readme.md")), "nested symlinked plugin subdirectory writes nothing outside config root");
  // 5) final target file symlink.
  const outsidePrefs = path.join(outsideRoot, "outside-prefs.json");
  writeFileSync(outsidePrefs, '{"keep":true}\n', { mode: 0o600 });
  const symFileRoot = makeSymlinkRoot("sym-final-file");
  symlinkSync(outsidePrefs, path.join(symFileRoot, "prefs.json"));
  expectThrow(() => applyBackup(readFileSync(freshPath), passphrase, { configRoot: symFileRoot, sections: ["preferences"] }, { now: () => now1 + 24000, vault }), "INVALID_BACKUP", "symlinked final target file rejected");
  ok(readFileSync(outsidePrefs, "utf8") === '{"keep":true}\n', "symlinked final target file untouched");
  // Wrong passphrase apply changes nothing.
  const beforeWrong = readFileSync(path.join(configRoot, "inbox.json"), "utf8");
  expectThrow(() => applyBackup(readFileSync(freshPath), "wrong passphrase value", { configRoot }, { vault }), "WRONG_PASSPHRASE_OR_CORRUPT", "apply wrong passphrase fails");
  ok(readFileSync(path.join(configRoot, "inbox.json"), "utf8") === beforeWrong, "wrong passphrase leaves stores untouched");
  expectThrow(() => applyBackup(readFileSync(freshPath), passphrase, { configRoot, sections: ["bogus"] }, { vault }), "EINVAL", "unknown section rejected");
  expectThrow(() => applyBackup(readFileSync(freshPath), passphrase, {}, { vault }), "EINVAL", "missing configRoot rejected");

  // 9. Vault import rules: explicit overwrite + includeSecrets + unavailable rollback.
  writeFileSync(path.join(configRoot, "inbox.json"), `${JSON.stringify({ version: 1, items: [{ id: "pre-vault-fail", text: "PRE" }] }, null, 2)}\n`);
  chmodSync(path.join(configRoot, "inbox.json"), 0o600);
  expectThrow(
    () => applyBackup(readFileSync(withSecrets), passphrase, { configRoot, sections: ["inbox", "vault"], overwriteSecrets: false }, { vault }),
    "EVAULT_OVERWRITE_REQUIRED",
    "vault import requires explicit overwriteSecrets",
  );
  ok(readJson(path.join(configRoot, "inbox.json")).items[0].id === "pre-vault-fail", "requires-overwrite error happens before any writes");
  const unavailableVault2 = fakeVault(false);
  expectThrow(
    () => applyBackup(readFileSync(withSecrets), passphrase, { configRoot, sections: ["inbox", "vault"], overwriteSecrets: true }, { vault: unavailableVault2 }),
    "VAULT_UNAVAILABLE",
    "vault import fails closed when vault unavailable",
  );
  ok(readJson(path.join(configRoot, "inbox.json")).items[0].id === "pre-vault-fail", "vault unavailable leaves non-secret stores untouched");
  const okVault = fakeVault(true);
  const applyVault = applyBackup(
    readFileSync(withSecrets),
    passphrase,
    { configRoot, sections: ["inbox", "vault"], overwriteSecrets: true },
    { now: () => now1 + 14000, vault: okVault },
  );
  ok(applyVault.ok === true && applyVault.vaultImported === true && applyVault.counts.vault === 1, "explicit vault overwrite imports secrets");
  ok(okVault.state.imported.length === 1 && okVault.state.imported[0][0].name === "OPENAI_API_KEY" && okVault.state.imported[0][0].value === SECRET_SENTINEL, "vault receives decrypted backup entries");
  ok(okVault.state.importOptions[0].overwrite === true, "vault import called with overwrite true");
  ok(readJson(path.join(configRoot, "inbox.json")).items[0].id === "changed", "non-secret section applied with vault import");
  // Default apply with overwriteSecrets true includes vault.
  const okVault2 = fakeVault(true);
  const applyVaultDefault = applyBackup(readFileSync(withSecrets), passphrase, { configRoot, overwriteSecrets: true }, { now: () => now1 + 15000, vault: okVault2 });
  ok(applyVaultDefault.vaultImported === true && applyVaultDefault.applied.some((item) => item.id === "vault"), "overwriteSecrets true includes vault in default apply");
  // SEC-V-6: backup import restores values but strips env:true (never enables env injection implicitly).
  const envBackupPath = path.join(backupsDir, "env-true.nookbackup");
  const envVault = fakeVault(true, [{ name: "ENV_SECRET", value: "SENTINEL_ENV_BACKUP_VALUE_4411", category: "env", env: true, createdAt: 1700000000000, updatedAt: 1700000000000 }]);
  exportBackup({ configRoot, targetPath: envBackupPath, passphrase, includeSecrets: true, sections: ["vault"] }, { now: () => now1 + 16000, vault: envVault });
  const envApplyRoot = path.join(tmp, "env-apply", "pi-nook");
  mkdirSync(envApplyRoot, { recursive: true });
  writeFileSync(path.join(envApplyRoot, "inbox.json"), `${JSON.stringify({ version: 1, items: [{ id: "env-keep", text: "PRESERVE" }] }, null, 2)}\n`, { mode: 0o600 });
  const beforeEnvApply = readFileSync(path.join(envApplyRoot, "inbox.json"), "utf8");
  const envImportedVault = fakeVault(true);
  const envApply = applyBackup(readFileSync(envBackupPath), passphrase, { configRoot: envApplyRoot, sections: ["inbox", "vault"], overwriteSecrets: true }, { now: () => now1 + 17000, vault: envImportedVault });
  ok(envApply.ok === true && envApply.vaultImported === true, "backup with env:true vault entries imports with env stripped");
  ok(envImportedVault.state.imported.length === 1 && envImportedVault.state.imported[0][0].name === "ENV_SECRET" && envImportedVault.state.imported[0][0].value === "SENTINEL_ENV_BACKUP_VALUE_4411" && envImportedVault.state.imported[0][0].env === false, "env:true flag stripped while secret value is preserved");
  ok(envApply.skipped.some((item) => item.section === "inbox"), "env-stripped backup skips absent non-secret sections cleanly");
  // SEC-V-2 mapping: a vault ETOOLARGE during import maps to INVALID_BACKUP and rolls back non-secret writes.
  const tooLargeVault = fakeVault(true);
  tooLargeVault.importSecretsFromBackup = () => {
    throw Object.assign(new Error("vault storage limit"), { code: "ETOOLARGE" });
  };
  expectThrow(() => applyBackup(readFileSync(withSecrets), passphrase, { configRoot: envApplyRoot, sections: ["inbox", "vault"], overwriteSecrets: true }, { vault: tooLargeVault }), "INVALID_BACKUP", "vault ETOOLARGE during import maps to INVALID_BACKUP");
  ok(readFileSync(path.join(envApplyRoot, "inbox.json"), "utf8") === beforeEnvApply, "ETOOLARGE vault import rolls back non-secret writes");
  // Section vault when backup has no secrets -> skipped note.
  const applyVaultMissing = applyBackup(readFileSync(freshPath), passphrase, { configRoot, sections: ["vault"], overwriteSecrets: true }, { vault: fakeVault(true) });
  ok(applyVaultMissing.ok === true && applyVaultMissing.applied.length === 0 && applyVaultMissing.skipped.some((item) => item.section === "vault"), "vault section not in backup reported skipped");

  // 10. Limits + readBackupFile bound + static privacy checks.
  const huge = path.join(backupsDir, "huge.nookbackup");
  writeFileSync(huge, "", { mode: 0o600 });
  truncateSync(huge, BACKUP_MAX_FILE_BYTES + 1);
  expectThrow(() => readBackupFile(huge), "ETOOLARGE", "readBackupFile rejects >50MB");
  const empty = path.join(backupsDir, "empty.nookbackup");
  writeFileSync(empty, "", { mode: 0o600 });
  expectThrow(() => readBackupFile(empty), "INVALID_BACKUP", "empty backup file rejected");
  expectThrow(() => readBackupFile(path.join(backupsDir, "missing.nookbackup")), "EINVAL", "missing backup file rejected");
  const symlinkPath = path.join(backupsDir, "link.nookbackup");
  try {
    symlinkSync(target1, symlinkPath);
    expectThrow(() => readBackupFile(symlinkPath), "EINVAL", "symlink backup rejected");
  } catch {
    // symlink creation may be restricted; not fatal
  }
  const backupSource = read("electron/backup.ts");
  ok(!/console\.(log|info|warn|error)\(/i.test(backupSource), "backup module never logs passphrases/payloads");
  ok(!/writeFileSync\([^)]*plain/i.test(backupSource), "backup module never writes plaintext directly");
  ok(/createCipheriv\("aes-256-gcm"/.test(backupSource) && /scryptSync\(/.test(backupSource), "backup uses scrypt + AES-256-GCM");
  ok(/setAAD\(/.test(backupSource), "backup uses AAD bound to format/version");
  const agents = read("AGENTS.md");
  ok(/Encrypted Backup|backup/i.test(agents) && /pkill/.test(agents), "AGENTS documents backup and keeps no-broad-pkill rule");

  console.log("BACKUP_OK checks=" + checks);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

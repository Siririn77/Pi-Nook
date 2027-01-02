/**
 * recovery — regression coverage for pre-release audit findings DATA-R-2..R-11:
 * backup import UI selection (access-vault), atomic/resumable legacy seeding
 * and session import, concurrent memory legacy migration, corrupt memory DB
 * quarantine/recovery, corrupt profile clone rejection + cleanup, session JSONL
 * incremental index invalidation, profile-switch rollback wiring, auth symlink
 * save semantics, checkpoint sidecar/prune ordering and trust quarantine.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

let checks = 0;
const ok = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
  checks += 1;
};
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const modeOf = (file) => statSync(file).mode & 0o777;

const root = process.env.PI_NOOK_EVAL_ROOT || path.resolve(new URL("../..", import.meta.url).pathname);
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const tmp = mkdtempSync(path.join(os.tmpdir(), "recovery-unit-"));

const savedEnv = {
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  PI_NOOK_AGENT_DIR: process.env.PI_NOOK_AGENT_DIR,
  PI_NOOK_SESSION_DIR: process.env.PI_NOOK_SESSION_DIR,
  PI_NOOK_LEGACY_AGENT_DIR: process.env.PI_NOOK_LEGACY_AGENT_DIR,
};

async function bundle(name, entry, extra = {}) {
  const out = path.join(tmp, `${name}.mjs`);
  await build({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    format: "esm",
    outfile: out,
    platform: "node",
    external: ["node:sqlite"],
    banner: {
      js: 'import { createRequire as __recoveryRequire } from "node:module"; const require = __recoveryRequire(import.meta.url);',
    },
    ...extra,
  });
  return import(pathToFileURL(out).href);
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

const fdCount = () => {
  if (!existsSync("/proc/self/fd")) return null;
  return readdirSync("/proc/self/fd").length;
};

function runChild(script, bundlePath, agentDir, startAt) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--no-warnings", script, bundlePath, agentDir, String(startAt)], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

try {
  const backupMod = await bundle("backup", "electron/backup.ts");
  const selectionMod = await bundle("backup-import", "src/lib/backup-import.ts");
  const migration = await bundle("migration", "electron/migration.ts");
  const memoryDb = await bundle("memory-db", "agent/extensions/memory-db.ts");
  const profiles = await bundle("profiles", "electron/profiles.ts");
  const providers = await bundle("providers", "electron/providers.ts");
  const prefs = await bundle("prefs", "electron/prefs.ts");
  const nookConfig = await bundle("nook-config", "electron/nook-config.ts");
  const nookConfigBridge = await bundle("nook-config-bridge", "electron/nook-config-bridge.ts");
  const permissionsBridge = await bundle("permissions-bridge", "electron/permissions-bridge.ts");
  const electronStub = path.join(tmp, "electron-stub.mjs");
  writeFileSync(electronStub, "export const shell = { openExternal: async () => {}, openPath: async () => '' };\n", "utf8");
  const sessions = await bundle("sessions", "electron/sessions.ts", {
    plugins: [
      {
        name: "stub-electron",
        setup(b) {
          b.onResolve({ filter: /^electron$/ }, () => ({ path: electronStub }));
        },
      },
    ],
  });

  // 1. DATA-R-2: backup import selection includes access-vault alongside vault
  // when overwrite is confirmed + preview has it; never forces it otherwise.
  {
    const previewBoth = {
      createdAt: "2027-01-01T00:00:00.000Z",
      includeSecrets: true,
      sections: [
        { id: "preferences", count: 1, bytes: 10 },
        { id: "vault", count: 2, bytes: 20 },
        { id: "access-vault", count: 1, bytes: 30 },
      ],
      totalBytes: 60,
    };
    const allSelected = {
      preferences: true, themes: false, locales: false, inbox: false, routines: false,
      router: false, focus: false, "ide-comments": false, plugins: false,
    };
    const both = selectionMod.selectBackupImportSections(allSelected, previewBoth, { overwriteSecrets: true, vaultAvailable: true });
    ok(both.sections.includes("preferences") && both.sections.includes("vault") && both.sections.includes("access-vault"), "selection includes vault + access-vault together");
    ok(both.overwriteSecrets === true, "selection keeps overwriteSecrets true");
    const noOverwrite = selectionMod.selectBackupImportSections(allSelected, previewBoth, { overwriteSecrets: false, vaultAvailable: true });
    ok(!noOverwrite.sections.includes("vault") && !noOverwrite.sections.includes("access-vault") && noOverwrite.overwriteSecrets === false, "selection omits secret sections when overwrite is false");
    const unavailable = selectionMod.selectBackupImportSections(allSelected, previewBoth, { overwriteSecrets: true, vaultAvailable: false });
    ok(!unavailable.sections.includes("vault") && !unavailable.sections.includes("access-vault"), "selection omits secret sections when vault unavailable");
    const previewVaultOnly = { ...previewBoth, sections: [{ id: "vault", count: 1, bytes: 10 }] };
    const vaultOnly = selectionMod.selectBackupImportSections(allSelected, previewVaultOnly, { overwriteSecrets: true, vaultAvailable: true });
    ok(vaultOnly.sections.includes("vault") && !vaultOnly.sections.includes("access-vault"), "preview without access-vault never forces access-vault");
    const previewAccessOnly = { ...previewBoth, sections: [{ id: "access-vault", count: 1, bytes: 10 }] };
    const accessOnly = selectionMod.selectBackupImportSections(allSelected, previewAccessOnly, { overwriteSecrets: true, vaultAvailable: true });
    ok(accessOnly.sections.includes("access-vault") && !accessOnly.sections.includes("vault"), "preview with access-vault only selects access-vault");
    const none = selectionMod.selectBackupImportSections(
      { ...allSelected, preferences: false },
      previewBoth,
      { overwriteSecrets: false, vaultAvailable: true },
    );
    ok(none.sections.length === 0, "no sections selected yields empty selection");

    // End-to-end: backup with vault + access-vault -> selected sections -> applyBackup returns both in applied.
    const configRoot = path.join(tmp, "r2-config", "pi-nook");
    mkdirSync(configRoot, { recursive: true });
    writeFileSync(path.join(configRoot, "prefs.json"), JSON.stringify({ ui: { uiLanguage: "en" } }), "utf8");
    const passphrase = "correct horse battery staple";
    const vaultEntry = { name: "OPENAI_API_KEY", value: "sk-r2-secret-1234567890", description: "key", category: "api_key", env: false, createdAt: 1700000000000, updatedAt: 1700000000000 };
    const accessEntry = { id: "conn-abcd1234", protocol: "sftp", label: "Test", host: "example.test", port: 22, username: "user", authMethod: "password", password: "access-password", createdAt: 1700000000000, updatedAt: 1700000000000 };
    const exportVault = { available: () => true, exportSecretsForBackup: () => ({ entries: [vaultEntry] }), importSecretsFromBackup: () => ({ imported: 0, skipped: 0, total: 0 }) };
    const exportAccess = { available: () => true, exportConnectionsForBackup: () => ({ entries: [accessEntry] }), importConnectionsFromBackup: () => ({ imported: 0, skipped: 0, total: 0 }) };
    const backupFile = path.join(tmp, "r2.nookbackup");
    backupMod.exportBackup(
      { configRoot, targetPath: backupFile, passphrase, includeSecrets: true, sections: ["preferences", "vault", "access-vault"] },
      { vault: exportVault, accessVault: exportAccess },
    );
    const preview = backupMod.previewBackup(readFileSync(backupFile), passphrase);
    const selection = selectionMod.selectBackupImportSections(allSelected, preview, { overwriteSecrets: true, vaultAvailable: true });
    ok(selection.sections.includes("access-vault") && selection.sections.includes("vault"), "preview -> selection includes both secret sections");
    ok(selection.overwriteSecrets === true, "UI IPC payload passes overwriteSecrets:true with access-vault");
    const dstRoot = path.join(tmp, "r2-dst", "pi-nook");
    mkdirSync(dstRoot, { recursive: true });
    const importedVault = [];
    const importedAccess = [];
    const result = backupMod.applyBackup(
      readFileSync(backupFile),
      passphrase,
      { configRoot: dstRoot, sections: selection.sections, overwriteSecrets: selection.overwriteSecrets },
      {
        vault: { available: () => true, importSecretsFromBackup: (list) => { importedVault.push(list); return { imported: list.length, skipped: 0, total: list.length }; } },
        accessVault: { available: () => true, importConnectionsFromBackup: (list) => { importedAccess.push(list); return { imported: list.length, skipped: 0, total: list.length }; } },
      },
    );
    ok(result.ok === true && result.accessVaultImported === true && result.vaultImported === true, "applyBackup imports both vault sections from UI selection");
    ok(importedAccess.length === 1 && importedAccess[0].length === 1 && importedVault.length === 1, "access-vault adapter called once with backup entry");
    ok(result.applied.some((item) => item.id === "access-vault") && result.applied.some((item) => item.id === "vault"), "import result lists access-vault + vault");
    const uiSource = read("src/components/SecretsVaultSettings.tsx");
    ok(/selectBackupImportSections/.test(uiSource), "SecretsVaultSettings uses the shared selection helper");
    ok(/result\.applied/.test(uiSource) && /backup\.section\.\$\{item\.id\}/.test(uiSource), "import result UI renders every applied section label");
    ok(/"backup\.section\.access-vault"/.test(read("src/locales/en.ts")), "en locale defines access-vault section label");
    ok(/accessVaultImported/.test(read("electron/main.ts")) && /broadcastToWindows\("access-vault:changed"/.test(read("electron/main.ts")), "main broadcasts access-vault change after import");
  }

  // 2. DATA-R-3: atomic, resumable legacy seeding + session import repair.
  {
    const xdg = path.join(tmp, "migration-xdg");
    const legacy = path.join(tmp, "migration-legacy");
    const agentDir = path.join(xdg, "pi-nook", "agent");
    process.env.XDG_CONFIG_HOME = xdg;
    process.env.PI_NOOK_LEGACY_AGENT_DIR = legacy;
    delete process.env.PI_NOOK_AGENT_DIR;
    delete process.env.PI_NOOK_SESSION_DIR;

    mkdirSync(path.join(legacy, "memory"), { recursive: true });
    mkdirSync(path.join(legacy, "npm", "node_modules", "legacy-pkg"), { recursive: true });
    mkdirSync(path.join(legacy, "sessions"), { recursive: true });
    const legacySettings = { defaultProvider: "legacy-provider", defaultModel: "legacy-model", theme: "dark", tuiMode: true, customKeep: { x: 1 }, sessionDir: path.join(legacy, "sessions") };
    writeFileSync(path.join(legacy, "settings.json"), JSON.stringify(legacySettings, null, 2));
    writeFileSync(path.join(legacy, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "legacy-secret-key-123456" } }), { mode: 0o600 });
    writeFileSync(path.join(legacy, "models.json"), JSON.stringify({ providers: { legacy: { baseUrl: "http://127.0.0.1:1/v1" } } }));
    writeFileSync(path.join(legacy, "models-store.json"), JSON.stringify({ store: { legacy: true } }));
    writeFileSync(path.join(legacy, "AGENTS.md"), "# Legacy Notes\nLEGACY_AGENT_NOTE\n");
    writeFileSync(path.join(legacy, "memory", "soul.md"), "# Soul\nLEGACY_SOUL\n");
    writeFileSync(path.join(legacy, "memory", "02-notes.md"), "# Notes\n- Legacy fact body\n");
    writeFileSync(path.join(legacy, "npm", "package.json"), JSON.stringify({ name: "legacy", version: "1.0.0" }));
    writeFileSync(path.join(legacy, "npm", "node_modules", "legacy-pkg", "package.json"), JSON.stringify({ name: "legacy-pkg", version: "1.0.0" }));
    writeFileSync(path.join(legacy, "npm", "node_modules", "legacy-pkg", "index.js"), "module.exports = 1;\n");
    const sessionText = `${JSON.stringify({ type: "session", id: "sess-1", cwd: "/tmp/legacy", timestamp: "2027-01-01T00:00:00.000Z" })}\n${JSON.stringify({ type: "message", message: { role: "user", content: "LEGACY_SESSION_MESSAGE" } })}\n`;
    writeFileSync(path.join(legacy, "sessions", "sess-1.jsonl"), sessionText);

    // Simulated interrupted first run: truncated auth, zero-byte models, default-only settings,
    // truncated AGENTS/memory, partial npm dir.
    mkdirSync(path.join(agentDir, "memory"), { recursive: true });
    mkdirSync(path.join(agentDir, "npm", "node_modules", "legacy-pkg"), { recursive: true });
    writeFileSync(path.join(agentDir, "auth.json"), '{"openai":{"type":"api_key","key":"trun');
    writeFileSync(path.join(agentDir, "models.json"), "");
    writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({
      defaultProvider: "ollama-cloud",
      defaultModel: "deepseek-v4.1-flash:1214",
      defaultThinkingLevel: "max",
      modelThinkingLevels: { "ollama-cloud/deepseek-v4.1-flash:1214": "max" },
    }, null, 2));
    writeFileSync(path.join(agentDir, "AGENTS.md"), "# Legacy No");
    writeFileSync(path.join(agentDir, "memory", "soul.md"), "");
    writeFileSync(path.join(agentDir, "memory", "02-notes.md"), "# Notes\n- Leg");
    writeFileSync(path.join(agentDir, "npm", "package.json"), JSON.stringify({ name: "legacy", version: "1.0.0" }));
    writeFileSync(path.join(agentDir, "npm", "node_modules", "legacy-pkg", "package.json"), JSON.stringify({ name: "legacy-pkg", version: "1.0.0" }));
    writeFileSync(path.join(agentDir, "npm", "node_modules", "legacy-pkg", "index.js"), "module");

    const seeded = migration.ensurePiNookAgentDir(agentDir);
    ok(seeded.created === false, "existing interrupted agent dir reports created:false");
    for (const label of ["settings.json", "auth.json", "models.json", "models-store.json", "AGENTS.md", "npm/"]) {
      ok(seeded.seeded.includes(label), `interrupted seed repairs ${label}: ${JSON.stringify(seeded.seeded)}`);
    }
    ok(seeded.seeded.some((item) => item.startsWith("memory/")), "interrupted seed repairs memory files");
    const seededSettings = readJson(path.join(agentDir, "settings.json"));
    ok(seededSettings.defaultProvider === "legacy-provider" && seededSettings.defaultModel === "legacy-model" && seededSettings.customKeep?.x === 1 && !("theme" in seededSettings) && !("tuiMode" in seededSettings), "default-only settings replaced with sanitized legacy settings");
    ok(!("sessionDir" in seededSettings), "legacy absolute sessionDir stripped from seeded settings");
    ok(migration.migrationInfo(agentDir).nookSessionRoot === path.join(agentDir, "sessions"), "Nook session root stays under its own agent dir after legacy seed");
    ok(existsSync(path.join(agentDir, "sessions")), "Nook session dir created under agent dir after legacy seed");
    ok(readJson(path.join(agentDir, "auth.json")).openai.key === "legacy-secret-key-123456", "truncated auth.json repaired as valid JSON");
    ok(modeOf(path.join(agentDir, "auth.json")) === 0o600, "repaired auth.json mode 0600");
    ok(readJson(path.join(agentDir, "models.json")).providers.legacy.baseUrl === "http://127.0.0.1:1/v1", "zero-byte models.json repaired");
    ok(readJson(path.join(agentDir, "models-store.json")).store.legacy === true, "missing models-store.json seeded");
    ok(readFileSync(path.join(agentDir, "AGENTS.md"), "utf8") === "# Legacy Notes\nLEGACY_AGENT_NOTE\n", "truncated AGENTS.md repaired");
    ok(readFileSync(path.join(agentDir, "memory", "soul.md"), "utf8") === "# Soul\nLEGACY_SOUL\n", "zero-byte memory/soul.md repaired");
    ok(readFileSync(path.join(agentDir, "memory", "02-notes.md"), "utf8") === "# Notes\n- Legacy fact body\n", "truncated memory file repaired");
    ok(readFileSync(path.join(agentDir, "npm", "node_modules", "legacy-pkg", "index.js"), "utf8") === "module.exports = 1;\n", "truncated npm dir repaired");
    ok(!walkFiles(agentDir).some((file) => file.endsWith(".tmp") || /\.tmp-/.test(path.basename(file))), "atomic seeding leaves no temp files");
    ok(!walkFiles(agentDir).some((file) => path.basename(file).endsWith(".old") || basenameIsTempDir(file)), "atomic npm copy leaves no old/temp dirs");

    const repeat = migration.ensurePiNookAgentDir(agentDir);
    ok(repeat.seeded.length === 0, "second ensurePiNookAgentDir run seeds nothing: " + JSON.stringify(repeat.seeded));
    const userEdited = { ...seededSettings, customKeep: { x: 2 } };
    writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify(userEdited, null, 2));
    migration.ensurePiNookAgentDir(agentDir);
    ok(readJson(path.join(agentDir, "settings.json")).customKeep?.x === 2, "valid user-edited settings are not overwritten by legacy seeding");

    // Session import repairs truncated destination; valid existing destination is skipped.
    mkdirSync(path.join(agentDir, "sessions"), { recursive: true });
    writeFileSync(path.join(agentDir, "sessions", "sess-1.jsonl"), sessionText.slice(0, 40));
    const imported = migration.importSessionsFromPi(agentDir);
    ok(imported.total === 1 && imported.copied === 1 && imported.skipped === 0, "truncated session destination repaired: " + JSON.stringify(imported));
    ok(readFileSync(path.join(agentDir, "sessions", "sess-1.jsonl"), "utf8") === sessionText, "session content matches legacy source after repair");
    const importedAgain = migration.importSessionsFromPi(agentDir);
    ok(importedAgain.total === 1 && importedAgain.copied === 0 && importedAgain.skipped === 1, "valid session import is idempotently skipped: " + JSON.stringify(importedAgain));
    ok(!walkFiles(path.join(agentDir, "sessions")).some((file) => /\.tmp/.test(path.basename(file))), "session import leaves no temp files");
    process.env.XDG_CONFIG_HOME = savedEnv.XDG_CONFIG_HOME;
    if (savedEnv.PI_NOOK_AGENT_DIR === undefined) delete process.env.PI_NOOK_AGENT_DIR;
    else process.env.PI_NOOK_AGENT_DIR = savedEnv.PI_NOOK_AGENT_DIR;
    if (savedEnv.PI_NOOK_SESSION_DIR === undefined) delete process.env.PI_NOOK_SESSION_DIR;
    else process.env.PI_NOOK_SESSION_DIR = savedEnv.PI_NOOK_SESSION_DIR;
    if (savedEnv.PI_NOOK_LEGACY_AGENT_DIR === undefined) delete process.env.PI_NOOK_LEGACY_AGENT_DIR;
    else process.env.PI_NOOK_LEGACY_AGENT_DIR = savedEnv.PI_NOOK_LEGACY_AGENT_DIR;
  }

  // 3. DATA-R-4: concurrent legacy memory migration yields exactly the expected
  // facts once, with a single idempotent archive and no unlink/archive errors.
  {
    const memBundle = path.join(tmp, "memory-db.mjs");
    const childScript = path.join(tmp, "memory-child.mjs");
    writeFileSync(
      childScript,
      `import { pathToFileURL } from "node:url";
const [bundlePath, agentDir, startAtRaw] = process.argv.slice(2);
const startAt = Number(startAtRaw);
while (Date.now() < startAt) await new Promise((r) => setTimeout(r, 1));
const mod = await import(pathToFileURL(bundlePath).href);
try {
  const init = mod.initializeMemory(agentDir);
  const facts = mod.listFacts(agentDir);
  console.log(JSON.stringify({ migrated: init.migrated, archiveDir: init.archiveDir, schemaVersion: init.schemaVersion, factCount: facts.length }));
  mod.closeMemoryDb(agentDir);
} catch (error) {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(2);
}
`,
      "utf8",
    );
    let totalFacts = 0;
    const concurrencyLines = ["# Concurrency", ""];
    for (let i = 1; i <= 400; i += 1) concurrencyLines.push(`- Fact number ${i} with body ${i}`);
    for (let round = 1; round <= 2; round += 1) {
      const agentDir = path.join(tmp, `race-agent-${round}`);
      const memDir = path.join(agentDir, "memory");
      mkdirSync(memDir, { recursive: true });
      writeFileSync(path.join(memDir, "02-concurrency.md"), `${concurrencyLines.join("\n")}\n`);
      const startAt = Date.now() + 350;
      const results = await Promise.all([
        runChild(childScript, memBundle, agentDir, startAt),
        runChild(childScript, memBundle, agentDir, startAt),
      ]);
      for (const result of results) {
        ok(result.code === 0, `concurrent child exit 0 (round ${round}): ${result.stderr}`);
        ok(result.stderr.trim() === "", `concurrent child has no errors (round ${round}): ${result.stderr}`);
      }
      const parsed = results.map((result) => JSON.parse(result.stdout.trim().split("\n").pop()));
      const migratedSum = parsed.reduce((sum, item) => sum + item.migrated, 0);
      ok(migratedSum === 400, `round ${round} migrated exactly 400 once (got ${migratedSum}: ${JSON.stringify(parsed)})`);
      ok(parsed.every((item) => item.factCount === 400), `round ${round} both processes see 400 facts: ${JSON.stringify(parsed)}`);
      const single = parsed.find((item) => item.migrated > 0);
      ok(Boolean(single && single.archiveDir && existsSync(single.archiveDir)), `round ${round} archive dir exists`);
      const archiveRoot = path.join(memDir, "archive");
      const archives = readdirSync(archiveRoot).filter((name) => name.startsWith("legacy-"));
      ok(archives.length === 1, `round ${round} exactly one archive dir: ${archives.join(",")}`);
      const archived = readdirSync(path.join(archiveRoot, archives[0]));
      ok(archived.includes("02-concurrency.md"), `round ${round} archive contains legacy file`);
      ok(!existsSync(path.join(memDir, "02-concurrency.md")), `round ${round} legacy file removed after commit`);
      ok(existsSync(path.join(memDir, "memory.db")), `round ${round} db exists`);
      totalFacts += parsed[0].factCount;
    }
    ok(totalFacts === 800, "two rounds yield 800 total facts");

    // Idempotent hash-based archive: pre-existing archive for the same legacy
    // content (crash after copy, before commit) is reused without duplicates.
    const idemDir = path.join(tmp, "race-agent-idem");
    const idemMem = path.join(idemDir, "memory");
    mkdirSync(idemMem, { recursive: true });
    const legacyContent = Buffer.from(`${concurrencyLines.join("\n")}\n`, "utf8");
    writeFileSync(path.join(idemMem, "02-concurrency.md"), legacyContent);
    const digest = createHash("sha256").update("02-concurrency.md").update("\0").update(legacyContent).update("\0").digest("hex");
    const expectedArchive = path.join(idemMem, "archive", `legacy-${digest.slice(0, 24)}`);
    mkdirSync(expectedArchive, { recursive: true });
    writeFileSync(path.join(expectedArchive, "stale-preexisting.txt"), "keep", "utf8");
    const idem = await runChild(childScript, memBundle, idemDir, Date.now());
    ok(idem.code === 0, `hash archive idempotency child exit 0: ${idem.stderr}`);
    const idemParsed = JSON.parse(idem.stdout.trim().split("\n").pop());
    ok(idemParsed.migrated === 400 && idemParsed.factCount === 400, "pre-existing hash archive still migrates facts once");
    ok(idemParsed.archiveDir === expectedArchive, "archive dir uses deterministic content hash");
    const idemArchives = readdirSync(path.join(idemMem, "archive")).filter((name) => name.startsWith("legacy-"));
    ok(idemArchives.length === 1 && idemArchives[0] === path.basename(expectedArchive), "crash-resumed archive reuses single hash directory");
    ok(readdirSync(expectedArchive).includes("02-concurrency.md") && readdirSync(expectedArchive).includes("stale-preexisting.txt"), "archive retains existing files and fills missing legacy copy");
  }

  // 4. DATA-R-5: corrupt memory DB is quarantined (DB + WAL/SHM) and recreated usable; no leaked handles.
  {
    const garbage = Buffer.from("not a sqlite database at all, 62-byte garbage sample __", "utf8");
    ok(garbage.length > 40, "garbage fixture sized");
    const dir = path.join(tmp, "mem-corrupt-garbage");
    const memDir = path.join(dir, "memory");
    mkdirSync(memDir, { recursive: true });
    const dbPath = path.join(memDir, "memory.db");
    writeFileSync(dbPath, garbage);
    const walBytes = Buffer.from("garbage-wal", "utf8");
    const shmBytes = Buffer.from("garbage-shm", "utf8");
    writeFileSync(`${dbPath}-wal`, walBytes);
    writeFileSync(`${dbPath}-shm`, shmBytes);
    const added = memoryDb.addFact(dir, { title: "Recovered fact", body: "Body after corruption", tags: ["recovery"] });
    ok(/^mem-\d+/.test(added.id), "fresh DB accepts writes after garbage recovery");
    const listed = memoryDb.listFacts(dir);
    ok(listed.length === 1 && listed[0].title === "Recovered fact", "fresh DB is usable after garbage recovery");
    const backupNames = readdirSync(memDir).filter((name) => name.startsWith("memory.db.corrupt-"));
    const mainBackup = backupNames.find((name) => !name.endsWith("-wal") && !name.endsWith("-shm"));
    const walBackup = backupNames.find((name) => name.endsWith("-wal"));
    const shmBackup = backupNames.find((name) => name.endsWith("-shm"));
    ok(Boolean(mainBackup) && readFileSync(path.join(memDir, mainBackup)).equals(garbage), "garbage DB quarantined with original bytes preserved");
    ok(Boolean(walBackup) && readFileSync(path.join(memDir, walBackup)).equals(walBytes), "garbage WAL quarantined with original bytes");
    ok(Boolean(shmBackup) && readFileSync(path.join(memDir, shmBackup)).equals(shmBytes), "garbage SHM quarantined with original bytes");
    ok(existsSync(dbPath) && !readFileSync(dbPath).equals(garbage), "fresh memory.db recreated at original path");
    memoryDb.closeMemoryDb(dir);

    // Truncated valid SQLite DB.
    const validDir = path.join(tmp, "mem-valid-source");
    mkdirSync(path.join(validDir, "memory"), { recursive: true });
    memoryDb.addFact(validDir, { title: "Valid fact", body: "Body", tags: [] });
    memoryDb.closeMemoryDb(validDir);
    const validDb = path.join(validDir, "memory", "memory.db");
    const validBytes = readFileSync(validDb);
    ok(validBytes.length > 512, "valid SQLite fixture has pages to truncate");
    const truncDir = path.join(tmp, "mem-corrupt-truncated");
    const truncMem = path.join(truncDir, "memory");
    mkdirSync(truncMem, { recursive: true });
    const truncPath = path.join(truncMem, "memory.db");
    const truncated = validBytes.subarray(0, 256);
    writeFileSync(truncPath, truncated);
    const truncFacts = memoryDb.listFacts(truncDir);
    ok(Array.isArray(truncFacts), "truncated DB recovers to usable empty DB");
    memoryDb.addFact(truncDir, { title: "After truncation", body: "Body", tags: [] });
    ok(memoryDb.listFacts(truncDir).length === 1, "truncated DB accepts new facts after quarantine");
    const truncBackups = readdirSync(truncMem).filter((name) => name.startsWith("memory.db.corrupt-"));
    ok(truncBackups.some((name) => readFileSync(path.join(truncMem, name)).equals(truncated)), "truncated DB preserved in quarantine");
    memoryDb.closeMemoryDb(truncDir);

    // PERSIST-11: future schema_version is never downgraded or quarantined as corruption.
    const futureDir = path.join(tmp, "mem-future-schema");
    const futureMem = path.join(futureDir, "memory");
    mkdirSync(futureMem, { recursive: true });
    memoryDb.addFact(futureDir, { title: "Future schema fact", body: "Body", tags: [] });
    memoryDb.closeMemoryDb(futureDir);
    const futureDbPath = path.join(futureMem, "memory.db");
    const rawFuture = new DatabaseSync(futureDbPath);
    rawFuture.prepare("UPDATE meta SET value = '2' WHERE key = 'schema_version'").run();
    rawFuture.close();
    const futureBytes = readFileSync(futureDbPath);
    let futureListErr = null;
    try { memoryDb.listFacts(futureDir); } catch (error) { futureListErr = error; }
    ok(futureListErr instanceof Error && /schema version 2/i.test(futureListErr.message), "future schema read rejects with clear error: " + (futureListErr && futureListErr.message));
    let futureInitErr = null;
    try { memoryDb.initializeMemory(futureDir); } catch (error) { futureInitErr = error; }
    ok(futureInitErr instanceof Error && /schema version 2/i.test(futureInitErr.message), "future schema migration rejects instead of downgrading");
    const verifyFuture = new DatabaseSync(futureDbPath);
    const futureVersionRow = verifyFuture.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
    const futureFactRow = verifyFuture.prepare("SELECT COUNT(*) AS count FROM facts").get();
    verifyFuture.close();
    ok(String(futureVersionRow.value) === "2", "future schema_version remains 2");
    ok(Number(futureFactRow.count) === 1 && readFileSync(futureDbPath).equals(futureBytes), "future schema facts and bytes preserved");
    ok(!readdirSync(futureMem).some((name) => name.includes(".corrupt-")), "future schema DB not quarantined");

    // Repeated corrupt/recover cycles must not leak open file descriptors.
    const fdDir = path.join(tmp, "mem-fd-leak");
    const fdMem = path.join(fdDir, "memory");
    mkdirSync(fdMem, { recursive: true });
    const fdDb = path.join(fdMem, "memory.db");
    const baseline = fdCount();
    for (let i = 0; i < 8; i += 1) {
      memoryDb.closeMemoryDb(fdDir);
      for (const suffix of ["", "-wal", "-shm"]) {
        try { rmSync(`${fdDb}${suffix}`, { force: true }); } catch {}
      }
      writeFileSync(fdDb, Buffer.from(`cycle-${i}-garbage-not-a-database-${"x".repeat(32)}`, "utf8"));
      memoryDb.listFacts(fdDir);
    }
    memoryDb.closeMemoryDb(fdDir);
    if (baseline !== null) {
      const finalCount = fdCount();
      ok(finalCount !== null && finalCount - baseline <= 2, `corrupt recovery does not leak fds (baseline ${baseline}, final ${finalCount})`);
    }
  }

  // 5. DATA-R-6: corrupt source DB clone fails clearly and cleans up the new profile dir.
  {
    const base = path.join(tmp, "profiles-base", "pi-nook", "agent");
    mkdirSync(path.join(base, "memory"), { recursive: true });
    writeFileSync(path.join(base, "memory", "soul.md"), "# Soul\nBase soul\n");
    const source = profiles.createProfile(base, { id: "corrupt-src", name: "Corrupt Source" });
    const corruptBytes = Buffer.from("corrupt-profile-memory-db-fixture", "utf8");
    writeFileSync(path.join(source.agentDir, "memory", "memory.db"), corruptBytes);
    let cloneError = null;
    try {
      profiles.createProfile(base, { id: "clone-corrupt", name: "Clone Corrupt", cloneFrom: "corrupt-src" });
    } catch (error) {
      cloneError = error;
    }
    ok(cloneError instanceof Error && /memory database|corrupt|integrity/i.test(cloneError.message), "corrupt source clone rejects with clear error: " + (cloneError && cloneError.message));
    const orphanDir = path.join(base, "..", "profiles", "clone-corrupt");
    ok(!existsSync(orphanDir), "failed corrupt clone cleans up newly created profile dir");
    ok(!profiles.listProfiles(base).profiles.some((profile) => profile.id === "clone-corrupt"), "failed corrupt clone is not listed as phantom profile");

    const valid = profiles.createProfile(base, { id: "valid-src", name: "Valid Source" });
    mkdirSync(path.join(valid.agentDir, "memory"), { recursive: true });
    memoryDb.addFact(valid.agentDir, { title: "Valid source fact", body: "Body", tags: [] });
    memoryDb.closeMemoryDb(valid.agentDir);
    const validClone = profiles.createProfile(base, { id: "valid-clone", name: "Valid Clone", cloneFrom: "valid-src" });
    ok(existsSync(path.join(validClone.agentDir, "memory", "memory.db")), "valid clone still copies memory DB");
  }

  // 6. DATA-R-7: session JSONL incremental index invalidation, byte-safe UTF-8
  // and trailing final line without newline.
  {
    const agentDir = path.join(tmp, "sessions-agent");
    const sessionRoot = path.join(agentDir, "sessions");
    mkdirSync(sessionRoot, { recursive: true });
    delete process.env.PI_NOOK_SESSION_DIR;
    const file = path.join(sessionRoot, "s1.jsonl");
    const line = (obj) => `${JSON.stringify(obj)}\n`;
    const header = { type: "session", id: "s1", cwd: "/tmp/ws", timestamp: "2027-01-01T00:00:00.000Z" };
    const user = (text) => ({ type: "message", message: { role: "user", content: text } });
    const base = `${line(header)}${line(user("ALPHA"))}`;
    writeFileSync(file, base);
    let list = sessions.listSessions(agentDir);
    ok(list.length === 1 && list[0].preview === "ALPHA" && list[0].messageCount === 1, "initial session parse");

    // Same-size rewrite with newer mtime.
    const rewritten = `${line(header)}${line(user("OMEGA"))}`;
    ok(Buffer.byteLength(rewritten) === Buffer.byteLength(base), "same-size rewrite fixture equal bytes");
    writeFileSync(file, rewritten);
    const future = new Date(Date.now() + 2000);
    utimesSync(file, future, future);
    list = sessions.listSessions(agentDir);
    ok(list[0].preview === "OMEGA" && list[0].messageCount === 1, `same-size rewrite detected: ${list[0].preview}`);

    // Truncate + regrow beyond old offset with new content.
    const small = `${line(header)}${line(user("ALPHA"))}`;
    writeFileSync(file, small);
    utimesSync(file, new Date(Date.now() + 4000), new Date(Date.now() + 4000));
    sessions.listSessions(agentDir);
    const regrownLines = [line(header), line(user("REWRITTEN-1")), line(user("REWRITTEN-2")), line(user("REWRITTEN-3"))];
    const regrown = regrownLines.join("");
    ok(Buffer.byteLength(regrown) > Buffer.byteLength(small), "regrown fixture larger than old offset");
    writeFileSync(file, regrown);
    utimesSync(file, new Date(Date.now() + 6000), new Date(Date.now() + 6000));
    list = sessions.listSessions(agentDir);
    ok(list[0].messageCount === 3 && list[0].preview === "REWRITTEN-1", `truncate+regrow reparsed: count=${list[0].messageCount} preview=${list[0].preview}`);

    // Final complete JSON line without trailing newline.
    const noNewlineFile = path.join(sessionRoot, "s2.jsonl");
    writeFileSync(noNewlineFile, JSON.stringify(header) + "\n" + JSON.stringify(user("NO-NEWLINE-LAST")));
    list = sessions.listSessions(agentDir);
    const s2 = list.find((item) => item.path === noNewlineFile);
    ok(Boolean(s2) && s2.messageCount === 1 && s2.preview === "NO-NEWLINE-LAST", "final complete JSON line without newline parsed");
    writeFileSync(noNewlineFile, JSON.stringify(header) + "\n" + JSON.stringify(user("NO-NEWLINE-LAST")) + "\n" + JSON.stringify(user("SECOND-NO-NL")));
    utimesSync(noNewlineFile, new Date(Date.now() + 8000), new Date(Date.now() + 8000));
    list = sessions.listSessions(agentDir);
    const s2b = list.find((item) => item.path === noNewlineFile);
    ok(s2b.messageCount === 2 && s2b.preview === "NO-NEWLINE-LAST", `appended line without trailing newline parsed: ${s2b.messageCount}`);

    // Split multibyte UTF-8 tail across incremental reads.
    const multiFile = path.join(sessionRoot, "s3.jsonl");
    const multiText = "Привет мир 🚀 — multibyte preview";
    const multiFull = Buffer.from(`${JSON.stringify(header)}\n${JSON.stringify(user(multiText))}`, "utf8");
    const splitAt = Buffer.byteLength(JSON.stringify(header), "utf8") + 1 + 12; // inside the multibyte user line
    writeFileSync(multiFile, multiFull.subarray(0, splitAt));
    utimesSync(multiFile, new Date(Date.now() + 10000), new Date(Date.now() + 10000));
    sessions.listSessions(agentDir);
    writeFileSync(multiFile, multiFull);
    utimesSync(multiFile, new Date(Date.now() + 12000), new Date(Date.now() + 12000));
    list = sessions.listSessions(agentDir);
    const s3 = list.find((item) => item.path === multiFile);
    ok(Boolean(s3) && s3.messageCount === 1 && s3.preview === multiText, `multibyte tail decoded correctly: ${s3 && s3.preview}`);

    // Corrupt line skipped and deleted file pruned.
    const corruptFile = path.join(sessionRoot, "s4.jsonl");
    writeFileSync(corruptFile, `${line(header)}{not json}\n${line(user("AFTER-CORRUPT"))}`);
    utimesSync(corruptFile, new Date(Date.now() + 14000), new Date(Date.now() + 14000));
    list = sessions.listSessions(agentDir);
    const s4 = list.find((item) => item.path === corruptFile);
    ok(Boolean(s4) && s4.messageCount === 1 && s4.preview === "AFTER-CORRUPT", "corrupt line skipped");
    rmSync(corruptFile);
    list = sessions.listSessions(agentDir);
    ok(!list.some((item) => item.path === corruptFile), "deleted session pruned from index");
  }

  // 7. DATA-R-8: static rollback/hydration wiring assertions (no Electron run).
  {
    const mainSource = read("electron/main.ts");
    const storeSource = read("src/state/store.ts");
    const handlerStart = mainSource.indexOf('ipcMain.handle("profiles:set-active"');
    const handlerEnd = mainSource.indexOf('ipcMain.handle("profiles:delete"', handlerStart);
    ok(handlerStart >= 0 && handlerEnd > handlerStart, "profiles:set-active handler located");
    const handler = mainSource.slice(handlerStart, handlerEnd);
    const prepareIndex = handler.indexOf("prepareProfileRuntime(base, targetId)");
    const setActiveIndex = handler.indexOf("setActiveProfile(base, targetId)");
    const rebindIndex = handler.indexOf("await rebindProfileServices(newAgentDir, newActiveId)");
    const stopOldIndex = handler.indexOf("await oldRpc.stop()");
    ok(setActiveIndex >= 0 && prepareIndex >= 0 && rebindIndex >= 0 && stopOldIndex >= 0, "set-active prepares, sets active, rebinds and stops old RPC");
    ok(prepareIndex < setActiveIndex, "prepareProfileRuntime runs before persisting active profile");
    ok(rebindIndex < stopOldIndex, "previous RPC is stopped only after new services rebind succeeds");
    ok(/setActiveProfile\(base, previousActiveId\)/.test(handler), "failure rollback restores previous active profile");
    ok(/rebindProfileServices\(restoredDir, previousActiveId\)/.test(handler), "failure rollback rebinds previous services");
    ok(/rpc = null;\s*activeRpcKey = null;\s*await stopPooledRpcsWithStaleBridges\(\)/.test(handler) && !/rpc = oldRpc/.test(handler), "failure rollback drops the old RPC and respawns lazily with restored bridge credentials");
    ok(/Profile service bind failed:/.test(mainSource), "service init errors propagate to profile rollback");
    ok(/broadcastToWindows\("profiles:changed"/.test(handler) && /sendToRenderer\("sessions:changed"\)/.test(handler), "rollback broadcasts restored profile state");
    const switchStart = storeSource.indexOf("switchProfile: async (id) =>");
    const switchEnd = storeSource.indexOf("deleteProfile: async (id) =>", switchStart);
    const switchBlock = storeSource.slice(switchStart, switchEnd);
    ok(/resetForProfile\(\)/.test(switchBlock) && /boot\(\)/.test(switchBlock), "renderer switchProfile rehydrates profile after success");
    const catchBlock = switchBlock.slice(switchBlock.indexOf("} catch (error) {"));
    ok(/resetForProfile\(\)/.test(catchBlock) && /boot\(\)/.test(catchBlock), "renderer switchProfile rehydrates on rollback failure path");
  }

  // 8. DATA-R-9: first provider save in an inherited-auth profile replaces the
  // inherited symlink with a profile-local 0600 snapshot; base auth stays untouched.
  {
    const base = path.join(tmp, "auth-base", "pi-nook", "agent");
    mkdirSync(path.join(base, "memory"), { recursive: true });
    writeFileSync(path.join(base, "memory", "soul.md"), "# Soul\nAuth test\n");
    writeFileSync(path.join(base, "auth.json"), JSON.stringify({
      openai: { type: "api_key", key: "base-openai-key-1111" },
      anthropic: { type: "api_key", key: "base-anthropic-key-9999" },
    }), { mode: 0o600 });
    writeFileSync(path.join(base, "models.json"), JSON.stringify({ providers: {} }));
    writeFileSync(path.join(base, "settings.json"), JSON.stringify({ defaultProvider: "openai" }));
    const profile = profiles.createProfile(base, { id: "auth-profile", name: "Auth Profile" });
    profiles.prepareProfileRuntime(base, "auth-profile");
    const profileAuth = path.join(profile.agentDir, "auth.json");
    const baseAuthPath = path.join(base, "auth.json");
    ok(lstatSync(profileAuth).isSymbolicLink(), "profile auth inherited as symlink");
    await providers.saveProviderConfig(
      { agentDir: profile.agentDir, env: {} },
      { providerId: "openai", mode: "api_key", apiKey: "profile-openai-key-2222" },
    );
    ok(!lstatSync(profileAuth).isSymbolicLink() && lstatSync(profileAuth).isFile(), "provider save replaces inherited auth symlink with regular file");
    ok(modeOf(profileAuth) === 0o600, "profile-local auth written with 0600 mode");
    ok(statSync(profileAuth).ino !== statSync(baseAuthPath).ino, "profile auth no longer shares base inode");
    const profileEntries = readdirSync(profile.agentDir);
    ok(!profileEntries.some((name) => /\.tmp/.test(name)), "no leaked auth temp file in profile dir");
    const baseAuth = readJson(baseAuthPath);
    ok(baseAuth.openai.key === "base-openai-key-1111" && baseAuth.anthropic.key === "base-anthropic-key-9999", "profile save never mutates shared default auth");
    ok(modeOf(baseAuthPath) === 0o600, "default auth keeps 0600 mode");
    const profileAuthData = readJson(profileAuth);
    ok(profileAuthData.openai.key === "profile-openai-key-2222" && profileAuthData.anthropic.key === "base-anthropic-key-9999", "profile auth snapshot keeps inherited keys plus new key");
    // Saving in the default profile must not alter the profile-local snapshot.
    const profileBytesBefore = readFileSync(profileAuth);
    await providers.saveProviderConfig(
      { agentDir: base, env: {} },
      { providerId: "openai", mode: "api_key", apiKey: "base-openai-key-3333" },
    );
    ok(readJson(baseAuthPath).openai.key === "base-openai-key-3333", "default provider save updates default auth");
    ok(readFileSync(profileAuth).equals(profileBytesBefore), "default provider save does not alter profile-local auth");
    // Removing a provider in the profile leaves the shared base auth intact.
    await providers.removeProvider({ agentDir: profile.agentDir, env: {} }, "anthropic");
    const profileAfterRemove = readJson(profileAuth);
    ok(!("anthropic" in profileAfterRemove) && profileAfterRemove.openai.key === "profile-openai-key-2222", "profile remove drops provider only from profile-local auth");
    const baseAfterRemove = readJson(baseAuthPath);
    ok(baseAfterRemove.anthropic?.key === "base-anthropic-key-9999" && baseAfterRemove.openai.key === "base-openai-key-3333", "profile provider remove leaves base auth untouched");
    // Environment-variable mode in another inherited profile also snapshots locally.
    const envProfile = profiles.createProfile(base, { id: "auth-env-profile", name: "Auth Env" });
    profiles.prepareProfileRuntime(base, "auth-env-profile");
    const envProfileAuth = path.join(envProfile.agentDir, "auth.json");
    ok(lstatSync(envProfileAuth).isSymbolicLink(), "second profile inherits auth symlink");
    await providers.saveProviderConfig(
      { agentDir: envProfile.agentDir, env: {} },
      { providerId: "openai", mode: "env", envVar: "OPENAI_API_KEY" },
    );
    ok(!lstatSync(envProfileAuth).isSymbolicLink() && modeOf(envProfileAuth) === 0o600, "env-mode save replaces inherited symlink with profile-local 0600 file");
    const envProfileAuthData = readJson(envProfileAuth);
    ok(!("openai" in envProfileAuthData) && envProfileAuthData.anthropic?.key === "base-anthropic-key-9999", "env-mode profile auth keeps other inherited keys without the provider key");
    ok(readJson(baseAuthPath).openai?.key === "base-openai-key-3333" && readJson(baseAuthPath).anthropic?.key === "base-anthropic-key-9999", "env-mode profile save leaves base auth untouched");
  }

  // 9. PERSIST-01/PERSIST-05: startup seeding quarantines damaged configs,
  // only repairs missing/zero/truncated copies, and never writes DEFAULT_SETTINGS
  // into named profile dirs before base inheritance.
  {
    const savedLegacy = process.env.PI_NOOK_LEGACY_AGENT_DIR;
    const savedXdg = process.env.XDG_CONFIG_HOME;
    const runEnsure = (name, setup) => {
      const xdg = path.join(tmp, `mig-${name}`);
      const agentDir = path.join(xdg, "pi-nook", "agent");
      mkdirSync(agentDir, { recursive: true });
      process.env.XDG_CONFIG_HOME = xdg;
      process.env.PI_NOOK_LEGACY_AGENT_DIR = path.join(tmp, `mig-${name}-no-legacy`);
      setup(agentDir);
      migration.ensurePiNookAgentDir(agentDir);
      return agentDir;
    };
    const corruptBytes = Buffer.from("{broken-settings", "utf8");
    const corruptDir = runEnsure("corrupt", (dir) => writeFileSync(path.join(dir, "settings.json"), corruptBytes));
    const corruptBackups = readdirSync(corruptDir).filter((name) => name.startsWith("settings.json.corrupt-"));
    ok(corruptBackups.length >= 1 && readFileSync(path.join(corruptDir, corruptBackups[0])).equals(corruptBytes), "corrupt non-empty settings quarantined with original bytes");
    ok(readFileSync(path.join(corruptDir, "settings.json")).equals(corruptBytes), "corrupt non-truncated settings left untouched after quarantine");

    const truncatedText = '{"defaultProvider":"anth';
    const truncatedDir = runEnsure("trunc", (dir) => writeFileSync(path.join(dir, "settings.json"), truncatedText, "utf8"));
    const truncBackups = readdirSync(truncatedDir).filter((name) => name.startsWith("settings.json.corrupt-"));
    ok(truncBackups.length >= 1 && readFileSync(path.join(truncatedDir, truncBackups[0]), "utf8") === truncatedText, "truncated settings quarantined before repair");
    ok(readJson(path.join(truncatedDir, "settings.json")).defaultProvider === "ollama-cloud", "truncated settings repaired with defaults");

    const nonObjectBytes = Buffer.from("[]", "utf8");
    const nonObjectDir = runEnsure("nonobj", (dir) => writeFileSync(path.join(dir, "settings.json"), nonObjectBytes));
    ok(readdirSync(nonObjectDir).some((name) => name.startsWith("settings.json.corrupt-")), "non-object settings quarantined");
    ok(readFileSync(path.join(nonObjectDir, "settings.json")).equals(nonObjectBytes), "non-object settings left untouched");

    const bomSettings = '\uFEFF{"defaultProvider":"bom-provider","defaultModel":"bom-model"}';
    const bomDir = runEnsure("bom", (dir) => writeFileSync(path.join(dir, "settings.json"), bomSettings, "utf8"));
    ok(readFileSync(path.join(bomDir, "settings.json"), "utf8") === bomSettings, "BOM valid settings preserved without overwrite");
    ok(!readdirSync(bomDir).some((name) => name.startsWith("settings.json.corrupt-")), "valid BOM settings not quarantined");

    const oversizedText = `{"a":1}${' '.repeat(16 * 1024 * 1024 + 32)}`;
    const oversizedDir = runEnsure("oversized", (dir) => writeFileSync(path.join(dir, "settings.json"), oversizedText, "utf8"));
    ok(readdirSync(oversizedDir).some((name) => name.startsWith("settings.json.oversized-")), "oversized settings quarantined as .oversized-*");
    ok(statSync(path.join(oversizedDir, "settings.json")).size === Buffer.byteLength(oversizedText, "utf8"), "oversized settings left untouched after quarantine");

    // Corrupt non-truncated auth is quarantined but not overwritten from legacy.
    const legacyAuthDir = path.join(tmp, "mig-auth-legacy");
    mkdirSync(legacyAuthDir, { recursive: true });
    writeFileSync(path.join(legacyAuthDir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "legacy-secret" } }));
    const authXdg = path.join(tmp, "mig-auth-xdg");
    const authAgent = path.join(authXdg, "pi-nook", "agent");
    mkdirSync(authAgent, { recursive: true });
    process.env.XDG_CONFIG_HOME = authXdg;
    process.env.PI_NOOK_LEGACY_AGENT_DIR = legacyAuthDir;
    const garbageAuth = "this-is-not-json-garbage";
    writeFileSync(path.join(authAgent, "auth.json"), garbageAuth, "utf8");
    migration.ensurePiNookAgentDir(authAgent);
    const authBackups = readdirSync(authAgent).filter((name) => name.startsWith("auth.json.corrupt-"));
    ok(authBackups.length >= 1 && readFileSync(path.join(authAgent, authBackups[0]), "utf8") === garbageAuth, "corrupt non-truncated auth quarantined");
    ok(readFileSync(path.join(authAgent, "auth.json"), "utf8") === garbageAuth, "corrupt non-truncated auth not silently overwritten from legacy");

    // Named profile dir gets no hardcoded defaults before inheritance; missing
    // settings inherit the base profile settings.
    const base = path.join(tmp, "startup-base", "pi-nook", "agent");
    mkdirSync(path.join(base, "memory"), { recursive: true });
    process.env.PI_NOOK_LEGACY_AGENT_DIR = path.join(tmp, "startup-no-legacy");
    writeFileSync(path.join(base, "settings.json"), JSON.stringify({ defaultProvider: "custom-base", defaultModel: "base-model" }, null, 2));
    const named = profiles.createProfile(base, { id: "named-startup", name: "Named Startup" });
    profiles.setActiveProfile(base, "named-startup");
    migration.ensurePiNookAgentDir(base);
    // Simulate main startup sequence: base seeded first, then active profile prepared.
    migration.ensurePiNookAgentDir(named.agentDir);
    ok(!existsSync(path.join(named.agentDir, "settings.json")), "ensurePiNookAgentDir does not write defaults into named profile dir");
    profiles.prepareProfileRuntime(base, "named-startup");
    const inherited = readJson(path.join(named.agentDir, "settings.json"));
    ok(inherited.defaultProvider === "custom-base" && inherited.defaultModel === "base-model", "named profile missing settings inherits base settings instead of hardcoded defaults");

    // Full P2-2 sequence: active named profile with missing settings, legacy Pi
    // dir provides base settings/auth; startup seeds base first, then profile inherits.
    const legacyStartup = path.join(tmp, "legacy-startup");
    mkdirSync(path.join(legacyStartup, "sessions"), { recursive: true });
    writeFileSync(path.join(legacyStartup, "settings.json"), JSON.stringify({
      defaultProvider: "legacy-startup-provider",
      defaultModel: "legacy-startup-model",
      sessionDir: path.join(legacyStartup, "sessions"),
    }, null, 2));
    writeFileSync(path.join(legacyStartup, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "legacy-startup-key" } }));
    const startupXdg = path.join(tmp, "startup-default-xdg");
    const startupBase = path.join(startupXdg, "pi-nook", "agent");
    process.env.XDG_CONFIG_HOME = startupXdg;
    process.env.PI_NOOK_LEGACY_AGENT_DIR = legacyStartup;
    const legacyNamed = profiles.createProfile(startupBase, { id: "named-legacy", name: "Named Legacy" });
    profiles.setActiveProfile(startupBase, "named-legacy");
    migration.ensurePiNookAgentDir(startupBase);
    profiles.prepareProfileRuntime(startupBase, "named-legacy");
    const startupBaseSettings = readJson(path.join(startupBase, "settings.json"));
    ok(startupBaseSettings.defaultProvider === "legacy-startup-provider" && !("sessionDir" in startupBaseSettings), "base/default dir seeded from legacy settings with sessionDir stripped");
    ok(readJson(path.join(startupBase, "auth.json")).openai.key === "legacy-startup-key", "base/default dir seeded auth from legacy");
    const legacyNamedSettings = readJson(path.join(legacyNamed.agentDir, "settings.json"));
    ok(legacyNamedSettings.defaultProvider === "legacy-startup-provider" && legacyNamedSettings.defaultModel === "legacy-startup-model", "active named profile inherits seeded base legacy settings");
    const legacyNamedAuth = path.join(legacyNamed.agentDir, "auth.json");
    ok(lstatSync(legacyNamedAuth).isSymbolicLink() && readJson(legacyNamedAuth).openai.key === "legacy-startup-key", "active named profile inherits base legacy auth symlink");
    process.env.XDG_CONFIG_HOME = savedXdg;
    if (savedLegacy === undefined) delete process.env.PI_NOOK_LEGACY_AGENT_DIR;
    else process.env.PI_NOOK_LEGACY_AGENT_DIR = savedLegacy;
  }

  // 10. P2-5/P2-8: per-profile prefs cleanup on delete/recreate and legacy
  // ui.themeId migration before the next prefs write.
  {
    const savedXdg = process.env.XDG_CONFIG_HOME;
    const xdg = path.join(tmp, "prefs-xdg");
    const dir = path.join(xdg, "pi-nook");
    mkdirSync(dir, { recursive: true });
    process.env.XDG_CONFIG_HOME = xdg;
    const prefsFile = path.join(dir, "prefs.json");
    writeFileSync(prefsFile, JSON.stringify({ ui: { themeId: "theme-ocean", uiLanguage: "en" }, profiles: {} }, null, 2), "utf8");
    const loaded = prefs.loadPrefs();
    ok(loaded.profiles?.default?.themeId === "theme-ocean", "legacy ui.themeId exposed as default profile theme on load");
    ok(prefs.loadUiPrefs("default").themeId === "theme-ocean", "loadUiPrefs default honors migrated legacy theme");
    prefs.updatePrefs({ lastWorkspace: "/tmp/ws" });
    const rawAfter = readJson(prefsFile);
    ok(rawAfter.profiles?.default?.themeId === "theme-ocean", "legacy theme survives prefs write in profiles.default.themeId");
    ok(!("themeId" in (rawAfter.ui || {})), "legacy global ui.themeId removed after migration");
    ok(rawAfter.ui?.uiLanguage === "en" && rawAfter.lastWorkspace === "/tmp/ws", "unrelated prefs preserved during legacy theme migration");
    prefs.updateProfilePrefs("p1", { lastWorkspace: "/tmp/p1", recentWorkspaces: ["/tmp/p1"] });
    ok(prefs.loadProfilePrefs("p1").lastWorkspace === "/tmp/p1", "named profile prefs saved");
    const removed = prefs.deleteProfilePrefs("p1");
    ok(removed === true && !readJson(prefsFile).profiles?.p1, "deleteProfilePrefs removes named profile entry");
    prefs.updateProfilePrefs("default", { lastWorkspace: "/tmp/def" });
    const beforeDefault = readFileSync(prefsFile);
    ok(prefs.deleteProfilePrefs("default") === false, "deleteProfilePrefs refuses default profile");
    ok(readFileSync(prefsFile).equals(beforeDefault), "default profile prefs untouched by deleteProfilePrefs");
    const base = path.join(tmp, "delete-recreate", "pi-nook", "agent");
    mkdirSync(path.join(base, "memory"), { recursive: true });
    profiles.createProfile(base, { id: "recreate-me", name: "Recreate" });
    prefs.updateProfilePrefs("recreate-me", { themeId: "theme-ocean", lastWorkspace: "/tmp/old", recentWorkspaces: ["/tmp/old"] });
    profiles.deleteProfile(base, "recreate-me");
    prefs.deleteProfilePrefs("recreate-me");
    profiles.createProfile(base, { id: "recreate-me", name: "Recreate" });
    const fresh = prefs.loadProfilePrefs("recreate-me");
    const recreatedRaw = readJson(prefsFile);
    ok(!recreatedRaw.profiles?.["recreate-me"], "deleted profile prefs entry remains absent after recreating same id");
    ok(fresh.lastWorkspace === undefined && fresh.ui?.themeId !== "theme-ocean", "recreated same-id profile starts with clean prefs");
    if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = savedXdg;
  }

  // 11. P2-7: async profile mutex/serial queue and NookConfigBridge TOCTOU guard
  // with a paused body read plus captured-target service binding.
  {
    const queue = profiles.createSerialQueue();
    const order = [];
    let releaseFirst;
    const first = queue(async () => {
      order.push("start1");
      await new Promise((resolve) => { releaseFirst = resolve; });
      order.push("end1");
      return 1;
    });
    const second = queue(async () => {
      order.push("start2");
      return 2;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    ok(order.join(",") === "start1", "profile serial queue blocks second task while first runs");
    releaseFirst();
    ok((await first) === 1 && (await second) === 2 && order.join(",") === "start1,end1,start2", "profile serial queue preserves order and results");
    let queueError = null;
    try { await queue(() => { throw new Error("boom"); }); } catch (error) { queueError = error; }
    ok(queueError && queueError.message === "boom", "profile serial queue propagates task errors");
    ok((await queue(() => "ok4")) === "ok4", "profile serial queue continues after rejection");

    const dirA = path.join(tmp, "bridge-a", "agent");
    const dirB = path.join(tmp, "bridge-b", "agent");
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    writeFileSync(path.join(dirA, "permissions.json"), JSON.stringify({ mode: "smart" }));
    writeFileSync(path.join(dirB, "permissions.json"), JSON.stringify({ mode: "smart" }));
    let activeProfile = "profile-a";
    let activeDir = dirA;
    const service = new nookConfig.NookConfigService({
      getAgentDir: () => activeDir,
      getActiveProfileId: () => activeProfile,
      broadcast: () => {},
    });
    const bridge = new nookConfigBridge.NookConfigBridge({
      service,
      getActiveProfileId: () => activeProfile,
      getAgentDir: () => activeDir,
      token: "bridge-test-token",
    });
    const info = await bridge.start();
    try {
      const bodyText = JSON.stringify({ mode: "never-ask" });
      const responsePromise = new Promise((resolve, reject) => {
        const req = httpRequest(
          info.url + "/permissions/update",
          {
            method: "POST",
            headers: {
              Authorization: "Bearer bridge-test-token",
              "x-pi-nook-profile-id": "profile-a",
              "content-type": "application/json",
              "content-length": Buffer.byteLength(bodyText),
            },
          },
          (res) => {
            let text = "";
            res.on("data", (chunk) => (text += chunk));
            res.on("end", () => resolve({ status: res.statusCode, payload: JSON.parse(text || "{}") }));
          },
        );
        req.on("error", reject);
        req.write(bodyText.slice(0, 8));
        setTimeout(() => {
          activeProfile = "profile-b";
          activeDir = dirB;
          req.end(bodyText.slice(8));
        }, 60);
        req.flushHeaders();
      });
      const response = await responsePromise;
      ok(response.status === 409 && response.payload.code === "PROFILE_CHANGED", "bridge rejects paused-body request after profile switch with 409 PROFILE_CHANGED: " + JSON.stringify(response));
      ok(readJson(path.join(dirA, "permissions.json")).mode === "smart" && readJson(path.join(dirB, "permissions.json")).mode === "smart", "stale bridge request does not mutate either profile permissions");

      // Direct service context binding: captured target wins over mutable active getters.
      activeProfile = "profile-a";
      activeDir = dirA;
      const scoped = service.withContext({ profileId: "profile-a", agentDir: dirA });
      activeProfile = "profile-b";
      activeDir = dirB;
      scoped.permissionsUpdate({ mode: "never-ask" });
      ok(readJson(path.join(dirA, "permissions.json")).mode === "never-ask", "captured service context writes to the original profile dir");
      ok(readJson(path.join(dirB, "permissions.json")).mode === "smart", "captured service context never writes to the new active profile dir");
    } finally {
      bridge.stop();
    }

    // Pending permission requests for a deleted profile resolve denied and stale responses fail closed.
    const permDir = path.join(tmp, "perm-delete", "profiles", "target");
    mkdirSync(permDir, { recursive: true });
    writeFileSync(path.join(permDir, "permissions.json"), JSON.stringify({ mode: "always-ask" }));
    const savedHeadless = process.env.PI_NOOK_EVAL_HEADLESS;
    delete process.env.PI_NOOK_EVAL_HEADLESS;
    let permActiveProfile = "target";
    const permBridge = new permissionsBridge.PermissionBridge({
      getAgentDir: () => permDir,
      getProfileId: () => permActiveProfile,
      getConfigRoot: () => permDir,
      hasRenderer: () => true,
      broadcast: () => {},
    });
    const pendingCheck = permBridge.check({ toolName: "write", input: { path: path.join(tmp, "unrelated-write.txt"), content: "x" }, timeoutMs: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    ok(permBridge.getPending().length === 1, "permission request becomes pending in target profile");
    const droppedPending = permBridge.denyPendingForScope({ profileId: "target", agentDir: permDir }, "Profile deleted");
    ok(droppedPending === 1 && permBridge.getPending().length === 0, "denyPendingForScope drops pending requests for deleted profile");
    const pendingResult = await pendingCheck;
    ok(pendingResult.decision === "deny" && /Profile deleted/.test(pendingResult.reason), "dropped pending request resolves denied");
    const staleCheck = permBridge.check({ toolName: "write", input: { path: path.join(tmp, "unrelated-write-2.txt"), content: "y" }, timeoutMs: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const staleId = permBridge.getPending()[0]?.id;
    rmSync(permDir, { recursive: true, force: true });
    const staleResponse = permBridge.respond({ id: staleId, action: "always-allow-tool", toolName: "write" });
    ok(staleResponse.ok === false && !existsSync(permDir), "stale always-allow response for deleted profile fails closed without recreating dir");
    permBridge.denyPendingForScope({ profileId: "target", agentDir: permDir }, "Profile deleted");
    await staleCheck;
    if (savedHeadless === undefined) delete process.env.PI_NOOK_EVAL_HEADLESS;
    else process.env.PI_NOOK_EVAL_HEADLESS = savedHeadless;
  }

  // 12. Static lifecycle wiring assertions for main.ts cleanup/broadcast ordering.
  {
    const mainSource = read("electron/main.ts");
    ok(/ensurePiNookAgentDir\(baseAgentDir\)/.test(mainSource), "startup seeds base agent dir, not active profile dir");
    ok(mainSource.includes("createSerialQueue") && mainSource.includes("profileMutations("), "main serializes profile mutations");
    ok(mainSource.includes("denyPendingForScope") && mainSource.includes("cancelForProfile") && mainSource.includes("deleteProfilePrefs"), "profile delete quiesces pending permissions, swarm groups and prefs");
    ok(mainSource.includes("oldRecall.stopAndWait()") && mainSource.includes("browserManager.stopManager()") && mainSource.includes("--session-dir"), "profile delete closes recall/browser before rm and pins Pi session dir");
    ok(mainSource.includes('broadcastToWindows("prefs:changed", { reason: "import" })') && mainSource.includes('broadcastToWindows("routines:changed", { reason: "import" })'), "backup import broadcasts restored section changes");

    // P2: destructive quit teardown runs only in will-quit after unload is accepted.
    const beforeQuitStart = mainSource.indexOf('app.on("before-quit"');
    const willQuitStart = mainSource.indexOf('app.on("will-quit"');
    ok(beforeQuitStart >= 0 && willQuitStart > beforeQuitStart, "main wires before-quit and will-quit lifecycle handlers");
    const beforeQuitBlock = mainSource.slice(beforeQuitStart, willQuitStart);
    ok(!/collectQuitCleanupTasks|boundedQuitCleanup/.test(beforeQuitBlock), "before-quit performs only non-destructive flags (no teardown)");
    ok(/quitting = true/.test(beforeQuitBlock) && /quittingForUpdate = true/.test(beforeQuitBlock) && /quitCleanupStarted && !quitCleanupDone\) event\.preventDefault\(\)/.test(beforeQuitBlock), "before-quit marks quit state and holds repeated quit while cleanup is pending");
    const willQuitBlock = mainSource.slice(willQuitStart, mainSource.indexOf('app.on("window-all-closed"', willQuitStart));
    ok(/collectQuitCleanupTasks\(tasks\)/.test(willQuitBlock) && /event\.preventDefault\(\)/.test(willQuitBlock) && /boundedQuitCleanup\(tasks, QUIT_CLEANUP_TIMEOUT_MS\)/.test(willQuitBlock), "will-quit owns bounded destructive teardown with preventDefault");
    ok(/quitCleanupStarted = true/.test(willQuitBlock) && /quitCleanupDone = true/.test(willQuitBlock) && /\.finally\(\(\) => \{[\s\S]*app\.quit\(\)/.test(willQuitBlock), "will-quit is re-entrancy guarded and retries quit after cleanup (incl. timeout/reject)");
    ok(/webContents\.on\("will-prevent-unload"/.test(mainSource) && /isQuittingForUpdate\(\)\) event\.preventDefault\(\)/.test(mainSource) && /else quitting = false/.test(mainSource), "unload guard keeps updater bypass and resets quitting when a dirty tab cancels quit");

    // P3: pi-rpc enforces the line cap before concatenating oversized chunks.
    const rpcSource = read("electron/pi-rpc.ts");
    ok(!/this\.buffer \+= text\.slice\(start\);\s*this\.checkBufferOverflow\(\)/.test(rpcSource), "pi-rpc checks line cap before buffer concatenation");
    ok(/this\.buffer\.length \+ chunkLength > MAX_RPC_LINE_CHARS/.test(rpcSource), "pi-rpc measures pending + chunk length before append");
  }

  console.log("RECOVERY_OK checks=" + checks);
} finally {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(tmp, { recursive: true, force: true });
}

function basenameIsTempDir(file) {
  return /\.tmp\.|\.tmp-|\.old/.test(path.basename(file));
}

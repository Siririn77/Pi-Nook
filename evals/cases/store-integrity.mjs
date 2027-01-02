/**
 * store-integrity — regression coverage for audit findings DATA-S-1..S-8:
 * corrupt/oversized store quarantine backups, strict provider/skills/mcp
 * readers, memory-db permissions/fsync, backup cross-vault atomicity, local-api
 * token bounds and unknown-field preservation.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let checks = 0;
const ok = (cond, msg) => {
  if (!cond) throw new Error("ASSERT: " + msg);
  checks += 1;
};
const modeOf = (file) => statSync(file).mode & 0o777;
const backups = (dir, prefix, kind) => readdirSync(dir).filter((name) => name.startsWith(`${prefix}.${kind}-`));
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

const tmp = mkdtempSync(path.join(os.tmpdir(), "store-integrity-"));
const bundle = async (name, entry) => {
  const out = path.join(tmp, `${name}.mjs`);
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    outfile: out,
    platform: "node",
    external: ["node:sqlite"],
    banner: { js: 'import { createRequire as __storeIntegrityRequire } from "node:module"; const require = __storeIntegrityRequire(import.meta.url);' },
  });
  return import(pathToFileURL(out).href);
};

const savedXdg = process.env.XDG_CONFIG_HOME;
try {
  const safe = await bundle("safe", "electron/safe-json-store.ts");
  const prefs = await bundle("prefs", "electron/prefs.ts");
  const providers = await bundle("providers", "electron/providers.ts");
  const skillsMod = await bundle("skills", "electron/skills.ts");
  const mcpMod = await bundle("mcp", "electron/mcp.ts");
  const backupMod = await bundle("backup", "electron/backup.ts");
  const localApi = await bundle("local-api", "electron/local-api.ts");
  const memoryDb = await bundle("memory-db", "agent/extensions/memory-db.ts");
  const inbox = await bundle("inbox", "electron/inbox.ts");
  const routines = await bundle("routines", "electron/routines.ts");
  const focus = await bundle("focus", "electron/focus.ts");
  const ide = await bundle("ide", "electron/ide.ts");
  const router = await bundle("router", "electron/router.ts");
  const trust = await bundle("trust", "electron/project-trust.ts");
  const themes = await bundle("themes", "electron/themes.ts");
  const profiles = await bundle("profiles", "electron/profiles.ts");
  const permissions = await bundle("permissions", "electron/permissions.ts");

  // 1. Shared helper: corrupt + oversized quarantine, atomic mode, lock cleanup.
  {
    const dir = path.join(tmp, "helper");
    mkdirSync(dir, { recursive: true });
    const corrupt = path.join(dir, "store.json");
    writeFileSync(corrupt, "{broken", "utf8");
    const r1 = safe.readJsonStore(corrupt, { maxBytes: 1024 });
    ok(r1.status === "corrupt" && r1.backupPath && readFileSync(r1.backupPath, "utf8") === "{broken", "safe-json-store quarantines corrupt JSON bytes");
    const oversized = path.join(dir, "big.json");
    writeFileSync(oversized, `{"a":1}${" ".repeat(2048)}`, "utf8");
    const r2 = safe.readJsonStore(oversized, { maxBytes: 1024 });
    ok(r2.status === "oversized" && r2.backupPath && statSync(r2.backupPath).size === 2055, "safe-json-store quarantines oversized bytes");
    const target = path.join(dir, "safe-write.json");
    safe.writeJsonAtomic(target, { future: true });
    ok(modeOf(target) === 0o600, "safe-json-store writes 0600");
    ok(!readdirSync(dir).some((name) => name.endsWith(".tmp")), "safe-json-store cleans temp files");
    const locked = safe.withFileLockSync(target, () => 42);
    ok(locked === 42 && !existsSync(`${target}.lock`), "safe-json-store lock cleanup");
    const staleTarget = path.join(dir, "stale-lock.json");
    const staleLockDir = `${staleTarget}.lock`;
    const deadChild = spawnSync(process.execPath, ["-e", ""]);
    const deadPid = Number(deadChild.pid) > 1 ? Number(deadChild.pid) : 2147483646;
    mkdirSync(staleLockDir);
    writeFileSync(path.join(staleLockDir, "owner"), `${deadPid}-dead\n`, { mode: 0o600 });
    const deadStarted = Date.now();
    const brokeDead = safe.withFileLockSync(staleTarget, () => 7, { timeoutMs: 900, retryMs: 20 });
    ok(
      brokeDead === 7 && Date.now() - deadStarted < 800 && !existsSync(staleLockDir),
      "safe-json-store breaks fresh lock when owner PID is dead",
    );
    mkdirSync(staleLockDir);
    writeFileSync(path.join(staleLockDir, "owner"), `${process.pid}-live\n`, { mode: 0o600 });
    let liveLockThrew = false;
    try {
      safe.withFileLockSync(staleTarget, () => 8, { timeoutMs: 150, retryMs: 20 });
    } catch (error) {
      liveLockThrew = /Timed out waiting for store lock/.test(String(error?.message || error));
    }
    ok(liveLockThrew && existsSync(staleLockDir), "safe-json-store does not steal a lock held by a live owner PID");
    rmSync(staleLockDir, { recursive: true, force: true });
    const ownerlessTarget = path.join(dir, "ownerless-lock.json");
    const ownerlessLockDir = `${ownerlessTarget}.lock`;
    mkdirSync(ownerlessLockDir);
    const oldTime = new Date(Date.now() - 5000);
    utimesSync(ownerlessLockDir, oldTime, oldTime);
    const brokeOwnerless = safe.withFileLockSync(ownerlessTarget, () => 9, { timeoutMs: 900, retryMs: 20 });
    ok(brokeOwnerless === 9 && !existsSync(ownerlessLockDir), "safe-json-store breaks an aged ownerless lock");
    mkdirSync(ownerlessLockDir);
    let freshOwnerlessThrew = false;
    try {
      safe.withFileLockSync(ownerlessTarget, () => 10, { timeoutMs: 150, retryMs: 20 });
    } catch (error) {
      freshOwnerlessThrew = /Timed out waiting for store lock/.test(String(error?.message || error));
    }
    ok(
      freshOwnerlessThrew && existsSync(ownerlessLockDir),
      "safe-json-store respects the ownerless grace window for fresh locks",
    );
    rmSync(ownerlessLockDir, { recursive: true, force: true });
  }

  // 2. Prefs: corrupt backup, unknown top-level preservation, write failure throws.
  {
    const xdg = path.join(tmp, "xdg-prefs");
    process.env.XDG_CONFIG_HOME = xdg;
    const dir = path.join(xdg, "pi-nook");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "prefs.json");
    writeFileSync(file, "{corrupt-prefs", "utf8");
    prefs.updateUiPrefs("default", { uiLanguage: "de" });
    ok(backups(dir, "prefs.json", "corrupt").some((name) => readFileSync(path.join(dir, name), "utf8") === "{corrupt-prefs"), "prefs corrupt file preserved before rewrite");
    ok(readJson(file).ui.uiLanguage === "de", "prefs valid after corrupt recovery");
    writeFileSync(file, JSON.stringify({ futureTop: { keep: 1 }, ui: { uiLanguage: "en" }, profiles: { p1: { futureProfile: "x" } } }), "utf8");
    prefs.updateProfilePrefs("default", { lastWorkspace: "/tmp/ws" });
    const raw = readJson(file);
    ok(raw.futureTop?.keep === 1 && raw.profiles?.p1?.futureProfile === "x", "prefs preserves unknown top-level/profile fields");

    const blockedXdg = path.join(tmp, "xdg-prefs-blocked");
    mkdirSync(blockedXdg, { recursive: true });
    writeFileSync(path.join(blockedXdg, "pi-nook"), "not a directory", "utf8");
    process.env.XDG_CONFIG_HOME = blockedXdg;
    let prefsThrew = false;
    try {
      prefs.savePrefs({ lastWorkspace: "/tmp/x" });
    } catch {
      prefsThrew = true;
    }
    ok(prefsThrew, "prefs write failures throw instead of being swallowed");
    process.env.XDG_CONFIG_HOME = savedXdg;
  }

  // 3. Providers: corrupt auth/models/settings fail closed with backup + strict settings route.
  {
    const agentDir = path.join(tmp, "providers-agent");
    mkdirSync(agentDir, { recursive: true });
    const authFile = path.join(agentDir, "auth.json");
    const modelsFile = path.join(agentDir, "models.json");
    const settingsFile = path.join(agentDir, "settings.json");
    writeFileSync(authFile, "{broken-auth", "utf8");
    let threw = false;
    try {
      await providers.saveProviderConfig({ agentDir, env: {} }, { providerId: "custom-test", mode: "api_key", apiKey: "sk-test-secret-1234567890", baseUrl: "https://api.example.test/v1", models: [{ id: "m" }] });
    } catch {
      threw = true;
    }
    ok(threw && readFileSync(authFile, "utf8") === "{broken-auth", "providers refuse corrupt auth.json without changing bytes");
    ok(backups(agentDir, "auth.json", "corrupt").some((name) => readFileSync(path.join(agentDir, name), "utf8") === "{broken-auth"), "providers quarantine corrupt auth.json");

    const agent2 = path.join(tmp, "providers-settings");
    mkdirSync(agent2, { recursive: true });
    writeFileSync(path.join(agent2, "settings.json"), "{broken-settings", "utf8");
    threw = false;
    try {
      await providers.saveProviderConfig({ agentDir: agent2, env: {} }, { providerId: "custom-test", mode: "api_key", apiKey: "sk-test-secret-1234567890", baseUrl: "https://api.example.test/v1", models: [{ id: "m" }], setDefault: true });
    } catch {
      threw = true;
    }
    ok(threw && readFileSync(path.join(agent2, "settings.json"), "utf8") === "{broken-settings", "providers refuse corrupt settings.json (strict pi-settings route)");
    ok(!existsSync(path.join(agent2, "auth.json")), "providers preflight corrupt settings before mutating auth.json");
    ok(backups(agent2, "settings.json", "corrupt").length >= 1, "providers quarantine corrupt settings.json");

    const agent3 = path.join(tmp, "providers-valid");
    mkdirSync(agent3, { recursive: true });
    writeFileSync(path.join(agent3, "settings.json"), JSON.stringify({ theme: "dark", packages: ["a"], customFuture: { keep: true } }), "utf8");
    await providers.saveProviderConfig({ agentDir: agent3, env: {} }, { providerId: "custom-test", mode: "api_key", apiKey: "sk-test-secret-1234567890", baseUrl: "https://api.example.test/v1", models: [{ id: "m" }], setDefault: true });
    const savedSettings = readJson(path.join(agent3, "settings.json"));
    ok(savedSettings.defaultProvider === "custom-test" && savedSettings.theme === "dark" && savedSettings.packages?.[0] === "a" && savedSettings.customFuture?.keep === true, "providers settings route preserves unrelated/unknown keys");
  }

  // 3b. Provider models.json shape validation (PROV-8): non-record providers fail closed + quarantine.
  {
    for (const [label, payload] of [["array", { providers: [] }], ["string", { providers: "bad" }], ["null", { providers: null }]]) {
      const agentDir = path.join(tmp, `providers-shape-${label}`);
      mkdirSync(agentDir, { recursive: true });
      const modelsFile = path.join(agentDir, "models.json");
      const authFile = path.join(agentDir, "auth.json");
      const original = JSON.stringify(payload);
      writeFileSync(modelsFile, original, "utf8");
      writeFileSync(authFile, JSON.stringify({ preserve: { type: "api_key", key: "sk-preserve-auth-1234567890" } }), "utf8");
      let threw = false;
      try {
        await providers.saveProviderConfig(
          { agentDir, env: {} },
          { providerId: "custom-shape", mode: "api_key", apiKey: "sk-shape-secret-1234567890", baseUrl: "https://api.shape.example/v1", models: [{ id: "m" }] },
        );
      } catch {
        threw = true;
      }
      ok(threw, `models.json providers ${label} fails closed on save`);
      ok(readFileSync(modelsFile, "utf8") === original, `models.json providers ${label} bytes unchanged after save`);
      ok(
        backups(agentDir, "models.json", "corrupt").some((name) => readFileSync(path.join(agentDir, name), "utf8") === original),
        `models.json providers ${label} quarantined with original bytes`,
      );
      const authText = readFileSync(authFile, "utf8");
      ok(authText.includes("sk-preserve-auth") && !authText.includes("sk-shape-secret"), `models.json providers ${label} preflight before auth mutation`);
      let listThrew = false;
      try {
        providers.listProviders({ agentDir, env: {} });
      } catch {
        listThrew = true;
      }
      ok(listThrew, `models.json providers ${label} fails closed on list`);
      let removeThrew = false;
      try {
        await providers.removeProvider({ agentDir, env: {} }, "custom-shape");
      } catch {
        removeThrew = true;
      }
      ok(removeThrew, `models.json providers ${label} fails closed on remove`);
      ok(readFileSync(modelsFile, "utf8") === original, `models.json providers ${label} bytes unchanged after remove`);
    }
  }

  // 4. Skills: corrupt settings fail closed; valid unrelated settings preserved.
  {
    const agentDir = path.join(tmp, "skills-agent");
    const workspace = path.join(tmp, "skills-workspace");
    const skillDir = path.join(agentDir, "skills", "audit-skill");
    mkdirSync(skillDir, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const skillFile = path.join(skillDir, "SKILL.md");
    writeFileSync(skillFile, "---\nname: audit-skill\ndescription: A regression test skill with enough description text\n---\nBody\n", "utf8");
    const settingsFile = path.join(agentDir, "settings.json");
    writeFileSync(settingsFile, "{broken-skills-settings", "utf8");
    const service = new skillsMod.SkillsService({ agentDir });
    const result = service.setEnabled(workspace, skillFile, false);
    ok(result.changed === false && /Failed to write settings\.json/.test(result.error || ""), "skills setEnabled refuses corrupt settings");
    ok(readFileSync(settingsFile, "utf8") === "{broken-skills-settings", "skills corrupt settings bytes untouched");
    ok(backups(agentDir, "settings.json", "corrupt").length >= 1, "skills corrupt settings quarantined");
    writeFileSync(settingsFile, JSON.stringify({ skills: [], packages: ["pkg"], theme: "dark", future: 1 }), "utf8");
    const enabled = service.setEnabled(workspace, skillFile, false);
    ok(enabled.changed === true, "skills toggle works on valid settings");
    const after = readJson(settingsFile);
    ok(after.packages?.[0] === "pkg" && after.theme === "dark" && after.future === 1 && Array.isArray(after.skills) && after.skills.length === 1, "skills preserves unrelated/unknown settings");
  }

  // 5. MCP: corrupt config fails closed on setEnabled.
  {
    const agentDir = path.join(tmp, "mcp-agent");
    const workspace = path.join(tmp, "mcp-workspace");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    const config = path.join(agentDir, "mcp.json");
    const corruptText = JSON.stringify({ mcpServers: { demo: { command: process.execPath, args: ["-e", "process.exit(0)"] } } }) + "{tail";
    writeFileSync(config, corruptText, "utf8");
    const service = new mcpMod.McpService({ agentDir });
    const res = await service.setEnabled(workspace, "demo", false);
    ok(res.changed === false && Boolean(res.error), "mcp setEnabled refuses corrupt config");
    ok(readFileSync(config, "utf8") === corruptText, "mcp corrupt config bytes untouched");
    ok(backups(agentDir, "mcp.json", "corrupt").length >= 1, "mcp corrupt config quarantined");
  }

  // 6. Representative store quarantine: inbox, routines oversized, focus, ide, router, trust, themes, profiles, permissions.
  {
    const cfg = path.join(tmp, "stores");
    mkdirSync(path.join(cfg, "themes"), { recursive: true });
    // inbox corrupt
    writeFileSync(inbox.inboxFilePath(cfg), "{bad-inbox", "utf8");
    inbox.addInboxItem(cfg, { kind: "note", text: "surviving note" });
    ok(backups(cfg, "inbox.json", "corrupt").length >= 1 && inbox.listInbox(cfg).items.length === 1, "inbox corrupt quarantined before add");
    // routines oversized (valid JSON padded over cap)
    const routinesFile = routines.routinesFilePath(cfg);
    writeFileSync(routinesFile, `${JSON.stringify({ version: 1, routines: [{ id: "rtn_keep", name: "Keep", enabled: false, trigger: { type: "interval", intervalMinutes: 15 }, action: { type: "notify", title: "Hi", body: "Body" }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] })}${" ".repeat(2 * 1024 * 1024 + 16)}`, "utf8");
    routines.createRoutine(cfg, { name: "New routine", trigger: { type: "interval", intervalMinutes: 15 }, action: { type: "notify", title: "Hello", body: "Body" } });
    ok(backups(cfg, "routines.json", "oversized").length >= 1, "routines oversized file quarantined");
    // focus corrupt
    writeFileSync(focus.focusFilePath(cfg), "{bad-focus", "utf8");
    focus.startFocus(cfg, { label: "Work", plannedMinutes: 25 });
    ok(backups(cfg, "focus-sessions.json", "corrupt").length >= 1, "focus corrupt quarantined");
    // ide comments corrupt
    const ws = path.join(tmp, "ide-ws");
    mkdirSync(ws, { recursive: true });
    writeFileSync(path.join(ws, "a.ts"), "const x = 1;\n", "utf8");
    const commentsFile = path.join(cfg, "ide", "comments.json");
    mkdirSync(path.dirname(commentsFile), { recursive: true });
    writeFileSync(commentsFile, "{bad-comments", "utf8");
    ide.addIdeComment(cfg, { workspaceRoot: ws, filePath: "a.ts", line: 1, text: "note" });
    ok(backups(path.dirname(commentsFile), "comments.json", "corrupt").length >= 1, "ide comments corrupt quarantined");
    // router usage corrupt
    writeFileSync(router.usageLedgerPath(cfg), "{bad-ledger", "utf8");
    router.recordUsage(cfg, { provider: "openai", modelId: "gpt-5", inputTokens: 10, outputTokens: 5 }, { now: Date.now() });
    ok(backups(cfg, path.basename(router.usageLedgerPath(cfg)), "corrupt").length >= 1, "router usage corrupt quarantined");
    // project trust corrupt
    writeFileSync(trust.projectTrustFile(cfg), "{bad-trust", "utf8");
    trust.setProjectTrust(cfg, ws, true);
    const trustBackups = backups(cfg, "project-trust.json", "corrupt");
    ok(trustBackups.length >= 1 && (trustBackups.some((name) => readFileSync(path.join(cfg, name), "utf8") === "{bad-trust")), "project trust corrupt quarantined with original bytes");
    ok(trust.isCwdTrusted(cfg, ws) && readJson(trust.projectTrustFile(cfg))[ws] === true, "project trust usable after corrupt recovery");
    // themes corrupt (read-only mutation detects + quarantines)
    const corruptThemesAgent = path.join(tmp, "themes-root", "pi-nook", "agent");
    mkdirSync(path.dirname(themes.themesFile(corruptThemesAgent)), { recursive: true });
    writeFileSync(themes.themesFile(corruptThemesAgent), "{bad-themes", "utf8");
    themes.deleteTheme(corruptThemesAgent, "theme-missing");
    ok(backups(path.dirname(themes.themesFile(corruptThemesAgent)), "themes.json", "corrupt").length >= 1, "themes corrupt quarantined");
    // profiles presets corrupt
    const profilesAgent = path.join(tmp, "profiles-root", "pi-nook", "agent");
    mkdirSync(profilesAgent, { recursive: true });
    const presetsFile = path.join(path.dirname(profilesAgent), "nook-presets.json");
    writeFileSync(presetsFile, "{bad-presets", "utf8");
    profiles.deleteNookPreset(profilesAgent, "nook-missing");
    ok(backups(path.dirname(presetsFile), "nook-presets.json", "corrupt").length >= 1, "profile presets corrupt quarantined");
    // permissions corrupt
    writeFileSync(permissions.permissionsFilePath(profilesAgent), "{bad-permissions", "utf8");
    permissions.savePermissionsConfig({ mode: "always-ask" }, profilesAgent);
    ok(backups(path.dirname(permissions.permissionsFilePath(profilesAgent)), "permissions.json", "corrupt").length >= 1 && modeOf(permissions.permissionsFilePath(profilesAgent)) === 0o600, "permissions corrupt quarantined + 0600");
  }

  // 7. Memory DB/doc permissions + fsync cleanup behavior.
  {
    const agentDir = path.join(tmp, "memory-agent");
    mkdirSync(agentDir, { recursive: true });
    memoryDb.writeDoc(agentDir, "soul.md", "# Soul\n");
    const memoryDir = memoryDb.memoryDir(agentDir);
    const soul = path.join(memoryDir, "soul.md");
    ok(modeOf(memoryDir) === 0o700, "memory dir created 0700");
    ok(modeOf(soul) === 0o600, "new memory doc defaults 0600");
    memoryDb.writeDoc(agentDir, "soul.md", "# Soul v2\n");
    ok(modeOf(soul) === 0o600, "existing 0600 memory doc not downgraded");
    memoryDb.addFact(agentDir, { title: "Fact", body: "Body", tags: [] });
    const dbFile = memoryDb.memoryDbPath(agentDir);
    ok(modeOf(dbFile) === 0o600, `memory.db is 0600 (${modeOf(dbFile).toString(8)})`);
    for (const suffix of ["-wal", "-shm"]) {
      const extra = `${dbFile}${suffix}`;
      if (existsSync(extra)) ok(modeOf(extra) === 0o600, `memory.db${suffix} is 0600`);
    }
    ok(!readdirSync(memoryDir).some((name) => name.includes(".tmp-")), "memory writeDoc leaves no temp files");
    memoryDb.closeMemoryDb(agentDir);
  }

  // 8. Backup cross-vault atomicity (access-vault EFULL => vault untouched; reverse => access snapshot restored).
  {
    const passphrase = "correct horse battery staple";
    const configRoot = path.join(tmp, "backup-cfg");
    mkdirSync(configRoot, { recursive: true });
    writeFileSync(path.join(configRoot, "prefs.json"), JSON.stringify({ ui: { uiLanguage: "en" } }), "utf8");
    writeFileSync(path.join(configRoot, "inbox.json"), JSON.stringify({ version: 1, items: [] }), "utf8");
    const vaultEntry = { name: "OPENAI_API_KEY", value: "sk-vault-secret-1234567890", description: "key", category: "api_key", env: false, createdAt: 1700000000000, updatedAt: 1700000000000 };
    const accessEntry = { id: "conn-abcd1234", protocol: "sftp", label: "Test", host: "example.test", port: 22, username: "user", authMethod: "password", password: "access-password", createdAt: 1700000000000, updatedAt: 1700000000000 };
    const fakeVault = { imported: [], available: () => true, exportSecretsForBackup: () => ({ entries: [vaultEntry] }), importSecretsFromBackup: (list) => { fakeVault.imported.push(list); return { imported: list.length, skipped: 0, total: list.length }; } };
    const fakeAccess = { imported: [], available: () => true, exportConnectionsForBackup: () => ({ entries: [accessEntry] }), importConnectionsFromBackup: (list) => { fakeAccess.imported.push(list); return { imported: list.length, skipped: 0, total: list.length }; } };
    const backupFile = path.join(tmp, "vault-both.nookbackup");
    backupMod.exportBackup({ configRoot, targetPath: backupFile, passphrase, includeSecrets: true, sections: ["preferences", "inbox", "vault", "access-vault"] }, { vault: fakeVault, accessVault: fakeAccess });
    const prefsBefore = readFileSync(path.join(configRoot, "prefs.json"));
    const inboxBefore = readFileSync(path.join(configRoot, "inbox.json"));
    // Apply payload with modified prefs/inbox values by exporting a fresh backup after changing seeds.
    writeFileSync(path.join(configRoot, "prefs.json"), JSON.stringify({ ui: { uiLanguage: "ru" } }), "utf8");
    writeFileSync(path.join(configRoot, "inbox.json"), JSON.stringify({ version: 1, items: [{ id: "i1", kind: "note", text: "backup item", source: "manual", tags: [], createdAt: "2027-01-01T00:00:00.000Z", updatedAt: "2027-01-01T00:00:00.000Z", done: false, archived: false }] }), "utf8");
    const fullBackup = path.join(tmp, "vault-full.nookbackup");
    backupMod.exportBackup({ configRoot, targetPath: fullBackup, passphrase, includeSecrets: true, sections: ["preferences", "inbox", "vault", "access-vault"] }, { vault: fakeVault, accessVault: fakeAccess });
    writeFileSync(path.join(configRoot, "prefs.json"), prefsBefore);
    writeFileSync(path.join(configRoot, "inbox.json"), inboxBefore);
    const vaultImported = [];
    const okVault = { available: () => true, exportSecretsForBackup: () => ({ entries: [vaultEntry] }), importSecretsFromBackup: (list) => { vaultImported.push(list); return { imported: list.length, skipped: 0, total: list.length }; } };
    const efullAccess = { available: () => true, exportConnectionsForBackup: () => ({ entries: [accessEntry] }), importConnectionsFromBackup: () => { throw Object.assign(new Error("access vault full"), { code: "EFULL" }); } };
    let accessErr = null;
    try {
      backupMod.applyBackup(readFileSync(fullBackup), passphrase, { configRoot, sections: ["preferences", "inbox", "vault", "access-vault"], overwriteSecrets: true }, { vault: okVault, accessVault: efullAccess });
    } catch (error) {
      accessErr = error;
    }
    ok(accessErr && accessErr.code === "INVALID_BACKUP", "access EFULL maps to INVALID_BACKUP");
    ok(vaultImported.length === 0, "access EFULL leaves secrets vault unimported");
    ok(readFileSync(path.join(configRoot, "prefs.json")).equals(prefsBefore), "access EFULL leaves prefs unchanged");
    ok(readFileSync(path.join(configRoot, "inbox.json")).equals(inboxBefore), "access EFULL leaves inbox unchanged");

    // Reverse failure: access import succeeds then vault fails => access snapshot restored.
    let accessState = "original";
    const snapshotAccess = {
      available: () => true,
      exportConnectionsForBackup: () => ({ entries: [accessEntry] }),
      createBackupRollbackSnapshot: () => ({ state: accessState }),
      restoreBackupRollbackSnapshot: (snap) => { accessState = snap.state; },
      importConnectionsFromBackup: (list) => { accessState = "imported"; return { imported: list.length, skipped: 0, total: list.length }; },
    };
    const failingVault = { available: () => true, exportSecretsForBackup: () => ({ entries: [vaultEntry] }), importSecretsFromBackup: () => { throw Object.assign(new Error("vault full"), { code: "ETOOLARGE" }); } };
    let reverseErr = null;
    try {
      backupMod.applyBackup(readFileSync(fullBackup), passphrase, { configRoot, sections: ["preferences", "inbox", "vault", "access-vault"], overwriteSecrets: true }, { vault: failingVault, accessVault: snapshotAccess });
    } catch (error) {
      reverseErr = error;
    }
    ok(reverseErr && reverseErr.code === "INVALID_BACKUP" && accessState === "original", "vault failure compensates access vault snapshot");
  }

  // 9. local-api token file bounds/symlink rejection.
  {
    const root = path.join(tmp, "local-api");
    mkdirSync(root, { recursive: true });
    const infoFile = localApi.localApiInfoPath(root);
    writeFileSync(infoFile, `{"version":1,"url":"http://127.0.0.1:1","port":1,"token":"${"x".repeat(43)}","pid":1,"startedAt":"x"}${" ".repeat(20000)}`, "utf8");
    ok(localApi.readLocalApiInfo(root) === null, "local-api rejects oversized token file");
    ok(backups(root, path.basename(infoFile), "oversized").length >= 1, "local-api quarantines oversized token file");
    const target = path.join(tmp, "local-api-target.json");
    writeFileSync(target, JSON.stringify({ version: 1, url: "http://127.0.0.1:1", port: 1, token: "y".repeat(43), pid: 1, startedAt: "x" }), "utf8");
    rmSync(infoFile, { force: true });
    symlinkSync(target, infoFile);
    ok(localApi.readLocalApiInfo(root) === null, "local-api rejects symlink token file");
  }

  // 10. P2-10: unknown top-level keys survive rewrites and future schema versions are not downgraded.
  {
    // Themes
    const themesRoot = path.join(tmp, "meta-themes", "pi-nook", "agent");
    mkdirSync(themesRoot, { recursive: true });
    const tokenSeed = themes.listThemes(themesRoot).themes[0].tokens;
    const tSaved = themes.saveTheme(themesRoot, { name: "Meta Theme", tokens: tokenSeed });
    const tFile = themes.themesFile(themesRoot);
    const tRaw = readJson(tFile);
    tRaw.futureTop = { keep: true };
    tRaw.themes[0].entryExtra = { keepEntry: true };
    writeFileSync(tFile, JSON.stringify(tRaw, null, 2) + "\n");
    themes.saveTheme(themesRoot, { id: tSaved.theme.id, name: "Meta Theme Updated", tokens: tokenSeed });
    const tAfter = readJson(tFile);
    ok(tAfter.futureTop?.keep === true && tAfter.themes[0].entryExtra?.keepEntry === true, "themes.json unknown top-level + per-entry extras preserved on save");
    themes.deleteTheme(themesRoot, tSaved.theme.id);
    ok(readJson(tFile).futureTop?.keep === true, "themes.json unknown top-level preserved on delete");
    const tFuture = JSON.stringify({ version: 2, futureTop: "keep", themes: [] }, null, 2) + "\n";
    writeFileSync(tFile, tFuture);
    ok(themes.listThemes(themesRoot).themes.length === 8, "future themes version ignored for reads");
    let tErr = null;
    try { themes.saveTheme(themesRoot, { name: "Nope", tokens: tokenSeed }); } catch (error) { tErr = error; }
    ok(tErr && /schema version 2/i.test(tErr.message) && readFileSync(tFile, "utf8") === tFuture, "future themes version refuses overwrite and preserves bytes");

    // Focus
    const focusRoot = path.join(tmp, "meta-focus");
    mkdirSync(focusRoot, { recursive: true });
    focus.startFocus(focusRoot, { label: "Meta", plannedMinutes: 5 }, 1000);
    const fFile = focus.focusFilePath(focusRoot);
    const fRaw = readJson(fFile);
    fRaw.futureTop = { keep: true };
    writeFileSync(fFile, JSON.stringify(fRaw, null, 2) + "\n");
    focus.finishFocus(focusRoot, { completed: false }, 1000 + 60_000);
    const fAfter = readJson(fFile);
    ok(fAfter.futureTop?.keep === true && fAfter.version === 1 && fAfter.history.length === 1, "focus-sessions.json unknown top-level preserved on rewrite");
    const fFuture = JSON.stringify({ version: 2, futureTop: "keep", history: [] }, null, 2) + "\n";
    writeFileSync(fFile, fFuture);
    ok(focus.getFocusSnapshot(focusRoot, 2000).history.length === 0, "future focus version ignored for reads");
    let fErr = null;
    try { focus.startFocus(focusRoot, { plannedMinutes: 5 }, 3000); } catch (error) { fErr = error; }
    ok(fErr && /schema version 2/i.test(fErr.message) && readFileSync(fFile, "utf8") === fFuture, "future focus version refuses overwrite and preserves bytes");

    // IDE comments
    const ideRoot = path.join(tmp, "meta-ide");
    const ws = path.join(tmp, "meta-ws");
    mkdirSync(ideRoot, { recursive: true });
    mkdirSync(ws, { recursive: true });
    writeFileSync(path.join(ws, "a.txt"), "hello\n");
    const c1 = ide.addIdeComment(ideRoot, { workspaceRoot: ws, filePath: "a.txt", line: 1, text: "Meta" });
    const cFile = path.join(ideRoot, "ide", "comments.json");
    const cRaw = readJson(cFile);
    cRaw.futureTop = { keep: true };
    writeFileSync(cFile, JSON.stringify(cRaw, null, 2) + "\n");
    ide.updateIdeComment(ideRoot, { id: c1.id, text: "Meta 2" });
    const cAfter = readJson(cFile);
    ok(cAfter.futureTop?.keep === true && cAfter.version === 1 && cAfter.comments.length === 1, "ide/comments.json unknown top-level preserved on rewrite");
    const cFuture = JSON.stringify({ version: 2, futureTop: "keep", comments: [] }, null, 2) + "\n";
    writeFileSync(cFile, cFuture);
    ok(ide.listIdeComments(ideRoot, { workspaceRoot: ws }).length === 0, "future comments version ignored for reads");
    let cErr = null;
    try { ide.addIdeComment(ideRoot, { workspaceRoot: ws, filePath: "a.txt", line: 1, text: "Nope" }); } catch (error) { cErr = error; }
    ok(cErr && /schema version 2/i.test(cErr.message) && readFileSync(cFile, "utf8") === cFuture, "future comments version refuses overwrite and preserves bytes");

    // Inbox
    const inboxRoot = path.join(tmp, "meta-inbox");
    mkdirSync(inboxRoot, { recursive: true });
    const i1 = inbox.addInboxItem(inboxRoot, { kind: "note", text: "Meta inbox" });
    const iFile = inbox.inboxFilePath(inboxRoot);
    const iRaw = readJson(iFile);
    iRaw.futureTop = { keep: true };
    iRaw.items[0].entryExtra = "kept";
    writeFileSync(iFile, JSON.stringify(iRaw, null, 2) + "\n");
    inbox.addInboxItem(inboxRoot, { kind: "idea", text: "Second" });
    const iAfter = readJson(iFile);
    ok(iAfter.futureTop?.keep === true && iAfter.items.some((item) => item.id === i1.id && item.entryExtra === "kept"), "inbox unknown top-level + per-entry extras preserved on add");
    inbox.archiveInboxItem(inboxRoot, i1.id);
    inbox.clearArchivedInbox(inboxRoot);
    ok(readJson(iFile).futureTop?.keep === true, "inbox unknown top-level preserved on archive/clear");
    const iFuture = JSON.stringify({ version: 2, futureTop: "keep", items: [] }, null, 2) + "\n";
    writeFileSync(iFile, iFuture);
    ok(inbox.listInbox(inboxRoot, { archived: "all" }).items.length === 0, "future inbox version ignored for reads");
    let iErr = null;
    try { inbox.addInboxItem(inboxRoot, { kind: "note", text: "Nope" }); } catch (error) { iErr = error; }
    ok(iErr && /schema version 2/i.test(iErr.message) && readFileSync(iFile, "utf8") === iFuture, "future inbox version refuses overwrite and preserves bytes");

    // Routines
    const routinesRoot = path.join(tmp, "meta-routines", "pi-nook");
    mkdirSync(routinesRoot, { recursive: true });
    const r1 = routines.createRoutine(routinesRoot, {
      name: "Meta routine",
      trigger: { type: "interval", intervalMinutes: 15 },
      action: { type: "notify", title: "Hi", body: "Body" },
    });
    const rFile = routines.routinesFilePath(routinesRoot);
    const rRaw = readJson(rFile);
    rRaw.futureTop = { keep: true };
    writeFileSync(rFile, JSON.stringify(rRaw, null, 2) + "\n");
    routines.setRoutineEnabled(routinesRoot, r1.id, false);
    ok(readJson(rFile).futureTop?.keep === true, "routines.json unknown top-level preserved on rewrite");
    const rFuture = JSON.stringify({ version: 2, futureTop: "keep", routines: [] }, null, 2) + "\n";
    writeFileSync(rFile, rFuture);
    ok(routines.listRoutines(routinesRoot).length === 0, "future routines version ignored for reads");
    let rErr = null;
    try { routines.createRoutine(routinesRoot, { name: "Nope", trigger: { type: "interval", intervalMinutes: 15 }, action: { type: "notify", title: "Hi", body: "Body" } }); } catch (error) { rErr = error; }
    ok(rErr && /schema version 2/i.test(rErr.message) && readFileSync(rFile, "utf8") === rFuture, "future routines version refuses overwrite and preserves bytes");
  }

  console.log(`STORE_INTEGRITY_OK ${checks} checks`);
} finally {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = savedXdg;
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    // ignore cleanup
  }
}

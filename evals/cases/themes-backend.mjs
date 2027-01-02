/**
 * themes-backend — theme library persistence, validation, import/export,
 * per-profile activation, preview broker and theme→CSS mapping/live apply.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks += 1; };
const tmp = mkdtempSync(path.join(os.tmpdir(), "themes-backend-unit-"));
const oldXdg = process.env.XDG_CONFIG_HOME;
process.env.XDG_CONFIG_HOME = tmp;

try {
  await build({ entryPoints: ["electron/themes.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "themes.mjs"), platform: "node" });
  await build({ entryPoints: ["src/lib/theme-spec.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "theme-spec.mjs"), platform: "node" });
  await build({ entryPoints: ["src/lib/theme-css.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "theme-css.mjs"), platform: "node" });
  const themes = await import(pathToFileURL(path.join(tmp, "themes.mjs")).href);
  const css = await import(pathToFileURL(path.join(tmp, "theme-css.mjs")).href);
  const specMod = await import(pathToFileURL(path.join(tmp, "theme-spec.mjs")).href);
  const baseDir = path.join(tmp, "pi-nook", "agent");
  mkdirSync(baseDir, { recursive: true });

  const oceanSpec = {
    schema: 1,
    seeds: {
      background: "#061724",
      surface: "#0d2638",
      accent: "#7fe3ff",
      accentAlt: "#c3b5ff",
      nook: { primary: "#c3b5ff", secondary: "#7fe3ff", accent: "#8ff0e0", eyes: "#04121c" },
    },
    style: { surfaceTone: "deep", accentIntensity: "balanced", glow: "subtle", radius: "rounded", backdrop: "glass" },
  };

  // 1. Built-ins and initial state.
  const initial = themes.listThemes(baseDir);
  ok(initial.themes.length === 8, "lists eight built-ins");
  ok(initial.themes.every((t) => t.source === "builtin"), "initial themes are builtin");
  ok(initial.activeThemeId === "nocturne" && initial.activeProfileId === "default", "initial active nocturne/default");
  ok(themes.listThemes(baseDir).themes[0].id === "nocturne", "Nocturne first");
  ok(initial.themes[0].tokens.bg === "#08152e", "Nocturne tokens exposed");
  ok(initial.themes[0].spec && initial.themes[0].spec.seeds.accent === "#8fb4ff", "Nocturne spec exposed");
  const resolved = themes.resolveActiveTheme(baseDir);
  ok(resolved.theme.id === "nocturne" && resolved.themeId === "nocturne", "resolveActiveTheme defaults");

  // 2. Save custom theme.
  const saved = themes.saveTheme(baseDir, { name: "Ocean Test", description: "  Deep test  ", spec: oceanSpec, source: "custom" });
  const ocean = saved.theme;
  ok(ocean.id === "theme-ocean-test", "slug id theme-ocean-test: " + ocean.id);
  ok(ocean.name === "Ocean Test" && ocean.description === "Deep test" && ocean.source === "custom", "metadata saved/trimmed");
  ok(themes.listThemes(baseDir).themes.length === 9, "custom theme listed");
  const themesPath = themes.themesFile(baseDir);
  ok(existsSync(themesPath), "themes.json written");
  ok((statSync(themesPath).mode & 0o777) === 0o600, "themes.json mode 0600");
  ok(ocean.tokens.meta.source === "custom" && ocean.spec && same(ocean.spec.seeds, { ...oceanSpec.seeds }), "derived tokens + normalized spec stored");
  ok(ocean.createdAt > 0 && ocean.updatedAt >= ocean.createdAt, "timestamps stored");
  ok(saved.activeThemeId === "nocturne", "saving does not change active theme");
  // overwrite by id keeps id + createdAt
  const before = ocean.createdAt;
  await new Promise((r) => setTimeout(r, 5));
  const updated = themes.saveTheme(baseDir, { id: ocean.id, name: "Ocean Renamed", description: "Updated", spec: oceanSpec });
  ok(updated.theme.id === ocean.id && updated.theme.createdAt === before && updated.theme.updatedAt >= before, "overwrite keeps id/createdAt");
  ok(updated.theme.name === "Ocean Renamed", "overwrite updates name");
  ok(themes.listThemes(baseDir).themes.length === 9, "overwrite does not duplicate");
  // overwrite by name (no id) finds existing
  const byName = themes.saveTheme(baseDir, { name: "ocean renamed", tokens: updated.theme.tokens });
  ok(byName.theme.id === ocean.id && byName.theme.createdAt === before, "same name overwrites existing id");
  ok(byName.theme.spec === undefined, "tokens-only overwrite clears spec");
  // tokens-only save with valid tokens works and preserves contrast
  const tokenOnly = themes.saveTheme(baseDir, { name: "Token Only", tokens: updated.theme.tokens });
  ok(tokenOnly.theme.id === "theme-token-only" && tokenOnly.theme.tokens.bg === updated.theme.tokens.bg, "tokens-only save");
  themes.deleteTheme(baseDir, tokenOnly.theme.id);

  // 3. Validation failures.
  const expectThrow = (fn, re, label) => {
    let err = null;
    try { fn(); } catch (e) { err = e; }
    ok(err && (!re || re.test(String(err.message))), "throws: " + label + " (" + (err ? err.message : "no error") + ")");
  };
  expectThrow(() => themes.saveTheme(baseDir, null), /object/i, "null payload");
  expectThrow(() => themes.saveTheme(baseDir, { name: "", spec: oceanSpec }), /name/i, "empty name");
  expectThrow(() => themes.saveTheme(baseDir, { name: "x".repeat(81), spec: oceanSpec }), /name/i, "long name");
  expectThrow(() => themes.saveTheme(baseDir, { name: "Bad Spec", spec: { seeds: {} } }), /spec/i, "invalid spec");
  expectThrow(() => themes.saveTheme(baseDir, { name: "Bad Tokens", tokens: { bg: "#000000" } }), /tokens/i, "invalid tokens");
  expectThrow(() => themes.saveTheme(baseDir, { name: "Extra", spec: oceanSpec, css: "body{}" }), /unsupported/i, "unknown field");
  expectThrow(() => themes.saveTheme(baseDir, { id: "nocturne", name: "Shadow", spec: oceanSpec }), /immutable/i, "builtin id immutable");
  expectThrow(() => themes.saveTheme(baseDir, { id: "bad id!", name: "X", spec: oceanSpec }), /id/i, "invalid id");
  expectThrow(() => themes.saveTheme(baseDir, { name: "No Payload" }), /spec or tokens/i, "missing spec/tokens");
  const unreadable = { ...updated.theme.tokens, text: "#101f3d", textDim: "#101f3d", accent: "#101f3d", accentContrast: "#101f3d" };
  expectThrow(() => themes.saveTheme(baseDir, { name: "Unreadable", tokens: unreadable }), /contrast/i, "unreadable theme blocked");

  // 4. Active theme per profile.
  const active = themes.setActiveTheme(baseDir, ocean.id);
  ok(active.activeThemeId === ocean.id, "setActiveTheme updates activeThemeId");
  ok(active.themes.some((t) => t.id === ocean.id), "setActiveTheme returns themes");
  ok(themes.resolveActiveTheme(baseDir).theme.id === ocean.id, "resolveActiveTheme follows profile");
  const rawPrefs = JSON.parse(readFileSync(path.join(tmp, "pi-nook", "prefs.json"), "utf8"));
  ok(rawPrefs.profiles.default.themeId === ocean.id, "themeId stored per profile in prefs.json");
  expectThrow(() => themes.setActiveTheme(baseDir, "missing-theme"), /unknown/i, "unknown active theme");
  const otherBefore = themes.listThemes(baseDir, "other");
  ok(otherBefore.activeThemeId === "nocturne", "other profile does not inherit theme");
  themes.setActiveTheme(baseDir, "neon-arcade", "other");
  ok(themes.listThemes(baseDir, "other").activeThemeId === "neon-arcade", "other profile activation isolated");
  ok(themes.listThemes(baseDir, "default").activeThemeId === ocean.id, "default profile stays on its theme");

  // 5. Delete behavior.
  expectThrow(() => themes.deleteTheme(baseDir, "nocturne"), /built-in|immutable/i, "cannot delete builtin");
  const deleted = themes.deleteTheme(baseDir, ocean.id);
  ok(deleted.deleted === true && !deleted.themes.some((t) => t.id === ocean.id), "custom theme deleted");
  ok(themes.listThemes(baseDir).activeThemeId === "nocturne", "deleting active theme resets to Nocturne");
  const missingDel = themes.deleteTheme(baseDir, ocean.id);
  ok(missingDel.deleted === false, "deleting missing returns deleted false");

  // 6. Export / import.
  const again = themes.saveTheme(baseDir, { name: "Export Me", description: "Bundle", spec: oceanSpec, source: "nook" }).theme;
  const exported = themes.exportThemes(baseDir);
  ok(exported.count === 1 && exported.json.includes("Export Me"), "default export includes custom/nook themes");
  const bundle = JSON.parse(exported.json);
  ok(bundle.schema === 1 && Array.isArray(bundle.themes) && bundle.themes.length === 1, "export bundle schema");
  const single = themes.exportThemes(baseDir, { ids: [again.id] });
  ok(single.count === 1 && JSON.parse(single.json).themes[0].id === again.id, "export selected ids");
  expectThrow(() => themes.exportThemes(baseDir, { ids: ["missing"] }), /unknown/i, "export unknown id");
  expectThrow(() => themes.exportThemes(baseDir, { ids: ["nocturne"] }), /built-in/i, "builtin theme export rejected");

  const baseDir2 = path.join(tmp, "case2", "pi-nook", "agent");
  mkdirSync(baseDir2, { recursive: true });
  const importJson = JSON.stringify({
    schema: 1,
    themes: [
      { id: "theme-imported", name: "Imported", description: "From JSON", spec: oceanSpec, source: "custom", createdAt: 1234 },
      { id: "nocturne", name: "Fake Nocturne", spec: oceanSpec, source: "builtin" },
      { name: "Bad Contrast", tokens: unreadable },
      { name: "Bad Spec", spec: { seeds: {} } },
      "not-an-object",
    ],
  });
  const imported = themes.importThemes(baseDir2, { json: importJson, overwrite: false });
  ok(imported.imported.length === 1 && imported.imported[0].id === "theme-imported", "imported valid theme: " + JSON.stringify(imported.imported.map((t) => t.id)));
  ok(imported.imported[0].createdAt === 1234 && imported.imported[0].name === "Imported", "import preserves createdAt/name");
  ok(imported.skipped.length === 4, "invalid/builtin entries skipped: " + JSON.stringify(imported.skipped));
  ok(imported.themes.some((t) => t.id === "theme-imported"), "imported listed");
  const dup = themes.importThemes(baseDir2, { json: importJson, overwrite: false });
  ok(dup.imported.length === 0 && dup.skipped.some((s) => /already exists/i.test(s.reason)), "duplicate import skipped without overwrite");
  const replaced = themes.importThemes(baseDir2, { json: JSON.stringify({ schema: 1, themes: [{ id: "theme-imported", name: "Replaced", tokens: updated.theme.tokens }] }), overwrite: true });
  ok(replaced.imported.length === 1 && replaced.imported[0].id === "theme-imported" && replaced.imported[0].name === "Replaced", "overwrite import keeps id");
  expectThrow(() => themes.importThemes(baseDir2, { json: "{not json" }), /invalid/i, "invalid import JSON");
  expectThrow(() => themes.importThemes(baseDir2, { json: JSON.stringify({ schema: 99, themes: [] }) }), /schema/i, "unsupported schema");
  expectThrow(() => themes.importThemes(baseDir2, { json: JSON.stringify({ schema: 1, themes: [] }) }), /no themes/i, "empty bundle");
  expectThrow(() => themes.importThemes(baseDir2, { json: "x".repeat(themes.MAX_THEME_IMPORT_BYTES + 1) }), /large/i, "oversize import rejected");
  const singleThemeImport = themes.importThemes(baseDir2, { data: { name: "Single Object", spec: oceanSpec } });
  ok(singleThemeImport.imported.length === 1 && singleThemeImport.imported[0].id === "theme-single-object", "single theme object import");
  expectThrow(() => themes.importThemes(baseDir2, { json: JSON.stringify({ themes: "nope" }) }), /no themes/i, "invalid themes array");

  // 7. Corrupt file ignored.
  const baseDir3 = path.join(tmp, "case3", "pi-nook", "agent");
  mkdirSync(baseDir3, { recursive: true });
  writeFileSync(themes.themesFile(baseDir3), "{broken json");
  ok(themes.listThemes(baseDir3).themes.length === 8, "corrupt themes.json ignored");
  const recovered = themes.saveTheme(baseDir3, { name: "Recovered", spec: oceanSpec });
  ok(recovered.themes.length === 9 && existsSync(themes.themesFile(baseDir3)), "save after corrupt file works");

  // 8. Max custom themes.
  const baseDir4 = path.join(tmp, "case4", "pi-nook", "agent");
  mkdirSync(baseDir4, { recursive: true });
  for (let i = 0; i < themes.MAX_CUSTOM_THEMES; i += 1) {
    themes.saveTheme(baseDir4, { name: "Limit Theme " + i, tokens: updated.theme.tokens });
  }
  ok(themes.listThemes(baseDir4).themes.length === 8 + themes.MAX_CUSTOM_THEMES, "max custom themes accepted");
  expectThrow(() => themes.saveTheme(baseDir4, { name: "Over Limit", tokens: updated.theme.tokens }), /limit/i, "49th custom theme rejected");

  // 9. Preview broker.
  const broker = new themes.ThemePreviewBroker();
  let broadcast = null;
  const pending = broker.request(again, (payload) => { broadcast = payload; }, 5000);
  ok(broadcast && broadcast.previewId && broadcast.theme.id === again.id && broadcast.timeoutMs === 5000, "preview broadcast payload");
  ok(broker.pendingCount === 1, "preview pending tracked");
  const response = broker.respond({ previewId: broadcast.previewId, action: "keep" });
  ok(response.ok === true && response.action === "keep", "preview respond accepted");
  ok((await pending) === "keep", "preview promise resolves keep");
  ok(broker.pendingCount === 0, "preview waiter removed");
  ok(broker.respond({ previewId: broadcast.previewId, action: "keep" }).ok === false, "second respond ignored");
  ok(broker.respond({ previewId: 42, action: "nope" }).ok === false, "invalid respond ignored");
  const pending2 = broker.request(again, () => {}, 1000);
  broker.cancelAll();
  ok((await pending2) === "discard" && broker.pendingCount === 0, "cancelAll resolves discard");
  // Profile binding: keep from a different active profile discards and resolves discard.
  let boundPayload = null;
  const pendingProfile = broker.request(again, (payload) => { boundPayload = payload; }, 5000, "default");
  ok(boundPayload && boundPayload.profileId === "default", "preview payload carries owner profileId");
  const mismatch = broker.respond({ previewId: boundPayload.previewId, action: "keep" }, "other");
  ok(mismatch.ok === false && mismatch.code === "PROFILE_CHANGED" && mismatch.action === "discard" && mismatch.activeProfileId === "other", "preview keep rejected after profile change");
  ok((await pendingProfile) === "discard" && broker.pendingCount === 0, "profile-changed preview resolves discard");
  let samePayload = null;
  const pendingSame = broker.request(again, (payload) => { samePayload = payload; }, 5000, "default");
  const sameProfile = broker.respond({ previewId: samePayload.previewId, action: "keep" }, "default");
  ok(sameProfile.ok === true && sameProfile.action === "keep" && (await pendingSame) === "keep", "preview keep accepted for same profile");

  // 10. Theme → CSS variables and live apply.
  const vars = css.themeToCssVars(updated.theme.tokens);
  for (const key of [
    "--bg", "--surface", "--text", "--accent", "--accent-alt", "--danger", "--warning", "--info",
    "--stage", "--panel", "--panel-soft", "--panel-raised", "--selected", "--hover", "--user-bubble",
    "--text", "--muted", "--text-muted", "--dim", "--faint", "--cobalt", "--accent-strong", "--lavender", "--teal", "--rose",
    "--amber", "--on-accent", "--on-danger", "--on-warning", "--on-success", "--on-info", "--hairline", "--hairline-strong", "--soft-tint", "--accent-tint",
    "--error-tint", "--teal-tint", "--success-tint", "--warning-tint", "--danger-tint", "--info-tint", "--stage-deep", "--glass", "--glass-strong", "--glass-soft",
    "--highlight-top", "--glow-cobalt", "--glow-lavender", "--primary-gradient", "--accent-gradient",
    "--border", "--accent-border", "--surface-rgb", "--accent-rgb", "--text-rgb", "--bg-rgb",
    "--shadow-ink", "--shadow", "--shadow-soft",
    "--nook-primary", "--nook-primary-rgb", "--radius", "--radius-sm",
  ]) {
    ok(typeof vars[key] === "string" && vars[key].length > 0, "css var present: " + key);
  }
  ok(vars["--stage"] === updated.theme.tokens.bg && vars["--panel"] === updated.theme.tokens.surface, "legacy surface vars map");
  ok(vars["--border"] === updated.theme.tokens.border, "border maps to semantic token");
  ok(vars["--text-muted"] === vars["--muted"], "text-muted aliases derived muted");
  ok(vars["--success-tint"] === vars["--teal-tint"] && vars["--danger-tint"] === vars["--error-tint"], "tint aliases match legacy tints");
  ok(/^rgba\(/.test(vars["--warning-tint"]) && /^rgba\(/.test(vars["--info-tint"]), "new tint vars format rgba");
  ok(/^#[0-9a-f]{6}$/.test(vars["--shadow-ink"]), "shadow-ink emitted as derived hex");
  ok(/^rgba\(/.test(vars["--accent-border"]) && /^rgba\(/.test(vars["--hairline"]), "alpha vars format rgba");
  ok(vars["--accent-rgb"] === "127, 227, 255", "Ocean accent-rgb triple matches #7fe3ff");
  const nocturneVars = css.themeToCssVars(specMod.NOCTURNE_TOKEN_DEFAULTS, specMod.NOCTURNE_THEME_SPEC.style);
  ok(nocturneVars["--accent-rgb"] === "143, 180, 255", "Nocturne accent-rgb triple matches #8fb4ff");
  ok(vars["--radius"] === "12px" && vars["--nook-primary"] === "#c3b5ff", "geometry/nook vars map");
  // Derived contrast inks keep CTA/danger/warning surfaces at >= 4.5:1 even for mixed light/dark seeds.
  const contrastSpec = {
    schema: 1,
    seeds: {
      background: "#000000",
      surface: "#000000",
      accent: "#4a6fe0",
      accentAlt: "#c4a7ff",
      nook: { primary: "#4a6fe0", secondary: "#c4a7ff", accent: "#4a6fe0", eyes: "#000000" },
    },
    style: { surfaceTone: "deep", accentIntensity: "balanced", glow: "subtle", radius: "rounded", backdrop: "glass" },
  };
  const contrastResult = themes.saveTheme(baseDir, { name: "Mixed contrast", spec: contrastSpec });
  const contrastTokens = contrastResult.theme.tokens;
  ok(Boolean(contrastTokens) && contrastResult.theme.id === "theme-mixed-contrast", "mixed seed theme passes base audit and saves");
  themes.deleteTheme(baseDir, contrastResult.theme.id);
  const contrastVars = css.themeToCssVars(contrastTokens);
  const rgbOf = (hex) => hex.replace("#", "").match(/.{2}/g).map((part) => parseInt(part, 16) / 255);
  const luminance = (hex) => {
    const channels = rgbOf(hex).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const ratio = (a, b) => {
    const l1 = luminance(a), l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const hexIn = (value) => (value.match(/#[0-9a-f]{6}/g) || []);
  ok(ratio(contrastVars["--on-danger"], contrastTokens.danger) >= 4.5, "derived on-danger meets 4.5:1");
  ok(ratio(contrastVars["--on-warning"], contrastTokens.warning) >= 4.5, "derived on-warning meets 4.5:1");
  ok(ratio(contrastVars["--on-success"], contrastTokens.success) >= 4.5, "derived on-success meets 4.5:1");
  ok(ratio(contrastVars["--on-info"], contrastTokens.info) >= 4.5, "derived on-info meets 4.5:1");
  ok(ratio(contrastVars["--on-accent-soft"], contrastTokens.accentSoft) >= 4.5, "derived on-accent-soft meets 4.5:1");
  const gradientStops = hexIn(contrastVars["--primary-gradient"]);
  ok(gradientStops.length === 3 && gradientStops.every((stop) => ratio(contrastVars["--on-primary-gradient"], stop) >= 4.5), "primary gradient stops meet 4.5:1 with derived ink");
  ok(gradientStops.some((stop) => stop !== contrastTokens.accent && stop !== contrastTokens.accentAlt), "primary gradient adjusts failing stops");
  const glowOff = css.themeToCssVars(contrastTokens, { glow: "off", backdrop: "solid" });
  const glowStrong = css.themeToCssVars(contrastTokens, { glow: "strong", backdrop: "glass" });
  ok(glowOff["--glow-cobalt"] === "0 0 0 transparent" && glowStrong["--glow-cobalt"] !== glowOff["--glow-cobalt"], "style.glow changes glow vars");
  ok(glowOff["--glass"] === contrastTokens.surface && glowStrong["--glass"] !== glowOff["--glass"], "style.backdrop changes glass vars");
  ok(same(css.themeDataAttrs(again), {
    theme: again.id, themeId: again.id, themeSource: "nook", themeGlow: "subtle", themeRadius: "rounded",
    themeBackdrop: "glass", themeSurfaceTone: "deep", themeAccentIntensity: "balanced",
  }), "themeDataAttrs derives data attrs");
  ok(css.isDefaultNocturne({ ...initial.themes[0] }) === true && css.isDefaultNocturne(again) === false, "isDefaultNocturne");

  // Mock document/window to verify live apply and clearing.
  const applied = new Map();
  let appAttrs = {};
  const root = {
    dataset: {},
    style: {
      setProperty(key, value) { applied.set(key, value); },
      removeProperty(key) { applied.delete(key); },
    },
  };
  const app = { dataset: {} };
  globalThis.document = { documentElement: root, querySelector: (selector) => (selector === ".app" ? app : null) };
  let dispatched = 0;
  globalThis.window = { dispatchEvent() { dispatched += 1; } };
  try {
    const epoch0 = css.themeRenderEpoch();
    css.applyThemeToDocument(again);
    ok(applied.size > 20 && applied.get("--stage") === again.tokens.bg, "applyThemeToDocument sets custom vars");
    ok(root.dataset.themeId === again.id && root.dataset.themeSource === "nook", "root data attrs set");
    ok(app.dataset.theme === again.id && app.dataset.themeGlow === "subtle" && app.dataset.themeBackdrop === "glass", "app data-theme* attrs set");
    ok(dispatched === 1 && css.themeRenderEpoch() === epoch0 + 1, "theme change event dispatched with epoch");
    css.applyThemeToDocument(initial.themes[0]);
    ok(applied.size === 0, "default Nocturne clears inline overrides");
    ok(app.dataset.theme === "nocturne" && app.dataset.themeSource === "builtin", "default Nocturne still labels app");
    ok(dispatched === 2 && css.themeRenderEpoch() === epoch0 + 2, "default theme dispatch increments epoch");
    css.applyThemePreview ? css.applyThemePreview(again) : css.applyThemeToDocument(again, { preview: true });
    ok(root.dataset.themePreview === "true" && applied.size > 20, "preview apply marks preview");
    css.clearThemeOverrides();
    ok(applied.size === 0 && !root.dataset.themeId && !app.dataset.theme, "clearThemeOverrides removes vars/data");
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }

  // 11. P2-8 legacy ui.themeId fallback and P2-10 unknown/version preservation.
  {
    const legacyBase = path.join(tmp, "legacy-prefs", "pi-nook", "agent");
    mkdirSync(legacyBase, { recursive: true });
    const prefsFile = path.join(tmp, "pi-nook", "prefs.json");
    const prefsBackup = existsSync(prefsFile) ? readFileSync(prefsFile, "utf8") : null;
    writeFileSync(prefsFile, JSON.stringify({ version: 1, ui: { themeId: "neon-arcade" }, profiles: { default: {} } }, null, 2));
    ok(themes.listThemes(legacyBase).activeThemeId === "neon-arcade", "legacy ui.themeId used when profile themeId missing: " + themes.listThemes(legacyBase).activeThemeId);
    const legacyResolved = themes.resolveActiveTheme(legacyBase);
    ok(legacyResolved.themeId === "neon-arcade" && legacyResolved.theme.id === "neon-arcade", "resolveActiveTheme honors legacy ui.themeId");
    writeFileSync(prefsFile, JSON.stringify({ version: 1, ui: { themeId: "neon-arcade" }, profiles: { default: { themeId: "ember-forge" } } }, null, 2));
    ok(themes.listThemes(legacyBase).activeThemeId === "ember-forge", "profile themeId overrides legacy ui.themeId");
    if (prefsBackup !== null) writeFileSync(prefsFile, prefsBackup);
    else rmSync(prefsFile, { force: true });

    const extraBase = path.join(tmp, "meta-themes", "pi-nook", "agent");
    mkdirSync(extraBase, { recursive: true });
    const extraSaved = themes.saveTheme(extraBase, { name: "Keep Extra", spec: oceanSpec });
    const extraFile = themes.themesFile(extraBase);
    const extraRaw = JSON.parse(readFileSync(extraFile, "utf8"));
    extraRaw.futureTop = { keep: true };
    extraRaw.themes[0].entryExtra = "kept";
    writeFileSync(extraFile, JSON.stringify(extraRaw, null, 2) + "\n");
    themes.saveTheme(extraBase, { id: extraSaved.theme.id, name: "Keep Extra 2", spec: oceanSpec });
    const extraAfterSave = JSON.parse(readFileSync(extraFile, "utf8"));
    ok(extraAfterSave.futureTop?.keep === true && extraAfterSave.themes[0].entryExtra === "kept", "themes.json unknown top-level + per-entry extras preserved on save");
    themes.deleteTheme(extraBase, extraSaved.theme.id);
    ok(JSON.parse(readFileSync(extraFile, "utf8")).futureTop?.keep === true, "themes.json unknown top-level preserved on delete");
    const futureJson = JSON.stringify({ version: 99, futureTop: "keep", themes: [{ id: "future-theme", name: "Future", tokens: extraSaved.theme.tokens }] }, null, 2) + "\n";
    writeFileSync(extraFile, futureJson);
    ok(themes.listThemes(extraBase).themes.length === 8, "future themes version ignored for listing");
    let futureErr = null;
    try { themes.saveTheme(extraBase, { name: "Nope", spec: oceanSpec }); } catch (error) { futureErr = error; }
    ok(futureErr && /schema version 99/i.test(futureErr.message), "future themes version refuses save: " + (futureErr && futureErr.message));
    let futureImportErr = null;
    try { themes.importThemes(extraBase, { json: JSON.stringify({ schema: 1, themes: [{ id: "theme-x", name: "X", spec: oceanSpec }] }) }); } catch (error) { futureImportErr = error; }
    ok(futureImportErr && /schema version 99/i.test(futureImportErr.message), "future themes version refuses import overwrite");
    ok(readFileSync(extraFile, "utf8") === futureJson, "future themes store bytes preserved");
  }

  console.log("THEMES_BACKEND_OK " + JSON.stringify({ checks, customMax: themes.MAX_CUSTOM_THEMES }));
} finally {
  if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = oldXdg;
  rmSync(tmp, { recursive: true, force: true });
}

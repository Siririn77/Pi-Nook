/**
 * nook-theme — per-profile Nook palette unit contract: renderer/backend
 * defaults in sync, preset validity/uniqueness, strict #rrggbb normalization,
 * resolve/active selection fallbacks, CSS custom-property generation with
 * derived mixes, tokens.css defaults and signature.css variable consumption
 * (no legacy hardcoded palette literals in the Nook color section).
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const tmp = mkdtempSync(path.join(os.tmpdir(), "nook-theme-unit-"));

try {
  await build({ entryPoints: ["src/lib/nook-theme.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "nook-theme-renderer.mjs"), platform: "node" });
  await build({ entryPoints: ["electron/profiles.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "nook-theme-backend.mjs"), platform: "node" });
  const renderer = await import(pathToFileURL(path.join(tmp, "nook-theme-renderer.mjs")).href);
  const backend = await import(pathToFileURL(path.join(tmp, "nook-theme-backend.mjs")).href);

  // 1. Renderer and backend defaults stay identical.
  assert(same(renderer.DEFAULT_NOOK_THEME, backend.DEFAULT_NOOK_THEME), "renderer DEFAULT_NOOK_THEME deep-equals backend: " + JSON.stringify(renderer.DEFAULT_NOOK_THEME) + " vs " + JSON.stringify(backend.DEFAULT_NOOK_THEME));
  assert(same(renderer.DEFAULT_NOOK_THEME, { primary: "#c4a7ff", secondary: "#8fb4ff", accent: "#6fd3d0", eyes: "#061123" }), "default Nocturne palette values");

  // 2. Presets: 5 curated palettes, unique ids/names, accepted by both normalizers.
  const presets = renderer.NOOK_THEME_PRESETS;
  assert(Array.isArray(presets) && presets.length === 5, "five Nook presets exported: " + presets?.length);
  assert(new Set(presets.map((p) => p.id)).size === presets.length, "preset ids unique");
  assert(new Set(presets.map((p) => p.name)).size === presets.length, "preset names unique");
  assert(same(presets.map((p) => p.name), ["Nocturne", "Ember", "Tide", "Moss", "Sakura"]), "preset names match expected order: " + JSON.stringify(presets.map((p) => p.name)));
  assert(same(presets[0].theme, renderer.DEFAULT_NOOK_THEME), "Nocturne preset equals DEFAULT_NOOK_THEME");
  for (const preset of presets) {
    assert(typeof preset.id === "string" && preset.id.length > 0, "preset id is non-empty string");
    assert(typeof preset.name === "string" && preset.name.length > 0, "preset name is non-empty string");
    const normalized = renderer.normalizeNookTheme(preset.theme);
    assert(normalized && same(normalized, preset.theme), "renderer normalizes preset " + preset.id + ": " + JSON.stringify(normalized));
    const backendNormalized = backend.normalizeNookTheme(preset.theme);
    assert(same(backendNormalized, preset.theme), "backend normalizes preset " + preset.id + ": " + JSON.stringify(backendNormalized));
  }

  // 3. Strict hex validation and normalization.
  assert(renderer.isHexColor("#abcdef") && renderer.isHexColor("#ABCDEF"), "isHexColor accepts #rrggbb in either case");
  for (const bad of ["abcdef", "#abc", "#abcd", "#abcde", "#abcdef0", "#aabbccdd", "#gggggg", "", 123, null, undefined, {}]) {
    assert(!renderer.isHexColor(bad), "isHexColor rejects " + JSON.stringify(bad));
  }
  const validTheme = { primary: "#ABCDEF", secondary: "#ff9d76", accent: "#6fd3d0", eyes: "#1A1020" };
  const lowerTheme = { primary: "#abcdef", secondary: "#ff9d76", accent: "#6fd3d0", eyes: "#1a1020" };
  assert(same(renderer.normalizeNookTheme(validTheme), lowerTheme), "renderer normalizeNookTheme lowercases uppercase input");
  assert(same(backend.normalizeNookTheme(validTheme), lowerTheme), "backend normalizeNookTheme lowercases uppercase input");
  const invalidInputs = [
    ["null", null],
    ["array", [lowerTheme]],
    ["number", 42],
    ["missing field", { primary: "#abcdef", secondary: "#ff9d76", accent: "#6fd3d0" }],
    ["empty field", { ...lowerTheme, eyes: "" }],
    ["bad hex", { ...lowerTheme, primary: "#zzzzzz" }],
    ["3-digit hex", { ...lowerTheme, primary: "#abc" }],
    ["alpha hex", { ...lowerTheme, primary: "#aabbccdd" }],
    ["no hash", { ...lowerTheme, primary: "abcdef" }],
    ["non-string", { ...lowerTheme, accent: 123456 }],
  ];
  for (const [label, input] of invalidInputs) {
    assert(renderer.normalizeNookTheme(input) === null, "renderer normalizeNookTheme rejects " + label);
    let threw = false;
    try { backend.normalizeNookTheme(input); } catch { threw = true; }
    assert(threw, "backend normalizeNookTheme rejects " + label);
  }

  // 4. sameNookTheme.
  assert(renderer.sameNookTheme(lowerTheme, { ...lowerTheme }), "sameNookTheme true for equal palettes");
  assert(renderer.sameNookTheme(lowerTheme, validTheme), "sameNookTheme compares case-insensitively");
  assert(!renderer.sameNookTheme(lowerTheme, { ...lowerTheme, accent: "#000000" }), "sameNookTheme false when a field differs");
  assert(!renderer.sameNookTheme(lowerTheme, null) && !renderer.sameNookTheme(null, lowerTheme), "sameNookTheme false when either side is missing");

  // 5. resolveProfileNookTheme falls back to defaults for missing/invalid profile nook.
  const defaultTheme = renderer.DEFAULT_NOOK_THEME;
  assert(same(renderer.resolveProfileNookTheme(null), defaultTheme), "resolveProfileNookTheme(null) -> default");
  assert(same(renderer.resolveProfileNookTheme({ id: "default" }), defaultTheme), "resolveProfileNookTheme missing nook -> default");
  assert(same(renderer.resolveProfileNookTheme({ id: "broken", nook: { primary: "#abcdef" } }), defaultTheme), "resolveProfileNookTheme invalid partial nook -> default");
  assert(same(renderer.resolveProfileNookTheme({ id: "broken", nook: { primary: "#abc", secondary: "#ff9d76", accent: "#ff7f9e", eyes: "#1a1020" } }), defaultTheme), "resolveProfileNookTheme 3-digit nook -> default");
  assert(same(renderer.resolveProfileNookTheme({ id: "ember", nook: { primary: "#FFD08A", secondary: "#FF9D76", accent: "#FF7F9E", eyes: "#1A1020" } }), { primary: "#ffd08a", secondary: "#ff9d76", accent: "#ff7f9e", eyes: "#1a1020" }), "resolveProfileNookTheme valid nook normalized");

  // 6. activeNookTheme: active id first, then profile.active fallback, custom boolean.
  const emberTheme = { primary: "#ffd08a", secondary: "#ff9d76", accent: "#ff7f9e", eyes: "#1a1020" };
  const profiles = [
    { id: "default", active: false },
    { id: "ember-persona", active: true, nook: emberTheme, nookCustom: true },
  ];
  const activeById = renderer.activeNookTheme(profiles, "default");
  assert(activeById.profileId === "default" && same(activeById.theme, defaultTheme) && activeById.custom === false, "activeNookTheme picks matching active id: " + JSON.stringify(activeById));
  const activeByFlag = renderer.activeNookTheme(profiles, "missing-id");
  assert(activeByFlag.profileId === "ember-persona" && same(activeByFlag.theme, emberTheme) && activeByFlag.custom === true, "activeNookTheme falls back to profile.active: " + JSON.stringify(activeByFlag));
  const customFlagOnly = renderer.activeNookTheme([{ id: "flag", active: true, nookCustom: true }], "flag");
  assert(customFlagOnly.custom === true && same(customFlagOnly.theme, defaultTheme), "activeNookTheme reports custom boolean even without nook payload");
  const noProfiles = renderer.activeNookTheme([], "");
  assert(noProfiles.profileId === "default" && same(noProfiles.theme, defaultTheme) && noProfiles.custom === false, "activeNookTheme empty list falls back to default");

  // 7. nookThemeCssVars: complete key set, lowercase #rrggbb hexes, r, g, b triplets.
  const expectedKeys = [
    "--nook-primary",
    "--nook-secondary",
    "--nook-accent",
    "--nook-eye",
    "--nook-primary-rgb",
    "--nook-secondary-rgb",
    "--nook-accent-rgb",
    "--nook-primary-soft",
    "--nook-secondary-soft",
    "--nook-secondary-strong",
    "--nook-accent-soft",
    "--nook-accent-deep",
    "--nook-secondary-deep",
    "--nook-secondary-darker",
  ];
  const vars = renderer.nookThemeCssVars(defaultTheme);
  assert(same(Object.keys(vars).sort(), [...expectedKeys].sort()), "nookThemeCssVars exposes all expected keys: " + JSON.stringify(Object.keys(vars)));
  const rgbKeys = ["--nook-primary-rgb", "--nook-secondary-rgb", "--nook-accent-rgb"];
  for (const key of expectedKeys) {
    const value = vars[key];
    assert(typeof value === "string" && value.length > 0, "css var " + key + " is a non-empty string");
    if (rgbKeys.includes(key)) {
      assert(/^\d{1,3}, \d{1,3}, \d{1,3}$/.test(value), "css var " + key + " is r, g, b triplet: " + value);
    } else {
      assert(/^#[0-9a-f]{6}$/.test(value), "css var " + key + " is lowercase #rrggbb: " + value);
    }
  }
  assert(vars["--nook-primary"] === "#c4a7ff" && vars["--nook-secondary"] === "#8fb4ff" && vars["--nook-accent"] === "#6fd3d0" && vars["--nook-eye"] === "#061123", "default primary/secondary/accent/eye vars");
  assert(vars["--nook-primary-rgb"] === "196, 167, 255" && vars["--nook-secondary-rgb"] === "143, 180, 255" && vars["--nook-accent-rgb"] === "111, 211, 208", "default rgb triplets");

  // 8. Derived vars differ appropriately for a custom palette (Ember).
  const parse = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  const luma = (hex) => { const [r, g, b] = parse(hex); return r + g + b; };
  const emberVars = renderer.nookThemeCssVars(emberTheme);
  assert(emberVars["--nook-primary"] === "#ffd08a" && emberVars["--nook-primary-rgb"] === "255, 208, 138", "Ember primary + rgb vars");
  assert(luma(emberVars["--nook-primary-soft"]) > luma(emberVars["--nook-primary"]), "Ember primary-soft lighter than primary: " + emberVars["--nook-primary-soft"] + " vs " + emberVars["--nook-primary"]);
  assert(luma(emberVars["--nook-secondary-deep"]) < luma(emberVars["--nook-secondary"]), "Ember secondary-deep darker than secondary: " + emberVars["--nook-secondary-deep"] + " vs " + emberVars["--nook-secondary"]);
  assert(luma(emberVars["--nook-secondary-darker"]) < luma(emberVars["--nook-secondary-deep"]), "Ember secondary-darker darker than secondary-deep");
  assert(luma(emberVars["--nook-accent-deep"]) < luma(emberVars["--nook-accent"]), "Ember accent-deep darker than accent");
  assert(emberVars["--nook-primary"] !== vars["--nook-primary"] && emberVars["--nook-primary-soft"] !== vars["--nook-primary-soft"] && emberVars["--nook-secondary-deep"] !== vars["--nook-secondary-deep"], "custom theme changes base and derived vars");
  // Invalid input to nookThemeCssVars degrades safely to the default palette.
  const invalidVars = renderer.nookThemeCssVars({ primary: "nope" });
  assert(same(invalidVars, vars), "nookThemeCssVars falls back to defaults for invalid themes");

  // 9. tokens.css defines the default Nook custom properties matching the renderer output.
  const tokensCss = readFileSync("src/styles/tokens.css", "utf8");
  for (const key of expectedKeys) {
    assert(new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*:\\s*" + vars[key].replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*;").test(tokensCss), "tokens.css defines " + key + ": " + vars[key]);
  }

  // 10. signature.css Nook color section consumes --nook-* vars and drops legacy literals.
  const signatureCss = readFileSync("src/styles/signature.css", "utf8");
  const nookStart = signatureCss.indexOf(".nook-aura");
  const nookEnd = signatureCss.indexOf(".nook-crack-path", nookStart);
  assert(nookStart >= 0 && nookEnd > nookStart, "signature.css Nook color section (.nook-aura .. .nook-crack-path) located");
  const nookCss = signatureCss.slice(nookStart, nookEnd);
  assert(/\.nook-body\s*\{[^}]*var\(--nook-primary\)/s.test(nookCss), ".nook-body background uses var(--nook-primary)");
  assert(/\.nook-eye\s*\{[^}]*var\(--nook-eye\)/s.test(nookCss), ".nook-eye background uses var(--nook-eye)");
  assert(/\.nook-aura\s*\{[^}]*var\(--nook-secondary-rgb\)/s.test(nookCss), ".nook-aura uses var(--nook-secondary-rgb)");
  assert(/\.nook-hand-lavender\s*\{[^}]*var\(--nook-primary\)/s.test(nookCss), ".nook-hand-lavender uses var(--nook-primary)");
  assert(/\.nook-hand-teal\s*\{[^}]*var\(--nook-accent\)/s.test(nookCss), ".nook-hand-teal uses var(--nook-accent)");
  assert(/\.nook-swarm-eye\s*\{[^}]*var\(--nook-eye\)/s.test(nookCss), ".nook-swarm-eye uses var(--nook-eye)");
  const oldLiterals = ["#c4a7ff", "#8fb4ff", "#6fd3d0", "#d8c5ff", "#a0e8e5", "#bcd2ff", "#7fa0e5", "#a0e2e0", "#58a8aa", "#445a86", "#21324f", "#ddbaff", "#9dc0ff", "rgba(196, 167, 255", "rgba(111, 211, 208"];
  const nookLower = nookCss.toLowerCase();
  for (const literal of oldLiterals) {
    assert(!nookLower.includes(literal.toLowerCase()), "legacy palette literal " + literal + " is gone from the Nook color section");
  }

  // 11. Custom Nook presets: global library, validation, slug ids, overwrite, limit, delete, robust read.
  const presetsEnv = path.join(tmp, "presets-env", "pi-nook");
  const presetsBase = path.join(presetsEnv, "agent");
  const presetsFile = path.join(presetsEnv, "nook-presets.json");
  mkdirSync(presetsBase, { recursive: true });
  assert(same(backend.listNookPresets(presetsBase), []), "listNookPresets is empty when no file exists");
  assert(!existsSync(presetsFile), "no nook-presets.json is created before first save");

  const sunsetUppercase = { primary: "#ABCDEF", secondary: "#FF9D76", accent: "#6FD3D0", eyes: "#1A1020" };
  const sunsetTheme = { primary: "#abcdef", secondary: "#ff9d76", accent: "#6fd3d0", eyes: "#1a1020" };
  const savedSunset = backend.saveNookPreset(presetsBase, { name: "  My Sunset  ", theme: sunsetUppercase });
  assert(savedSunset.preset.id === "nook-my-sunset", "preset id is generated slug nook-my-sunset: " + savedSunset.preset.id);
  assert(savedSunset.preset.name === "My Sunset", "preset name is trimmed: " + JSON.stringify(savedSunset.preset.name));
  assert(same(savedSunset.preset.theme, sunsetTheme), "preset theme is normalized lowercase #rrggbb: " + JSON.stringify(savedSunset.preset.theme));
  assert(typeof savedSunset.preset.createdAt === "string" && !Number.isNaN(Date.parse(savedSunset.preset.createdAt)), "preset createdAt is an ISO timestamp");
  assert(savedSunset.presets.length === 1, "saveNookPreset returns presets length 1");
  assert(same(backend.listNookPresets(presetsBase), savedSunset.presets), "listNookPresets returns the saved preset");
  assert(existsSync(presetsFile), "nook-presets.json is written in the config root");
  assert((statSync(presetsFile).mode & 0o777) === 0o600, "nook-presets.json is written with 0600 mode: " + (statSync(presetsFile).mode & 0o777).toString(8));
  const presetsDisk = JSON.parse(readFileSync(presetsFile, "utf8"));
  assert(presetsDisk.version === 1 && Array.isArray(presetsDisk.presets) && presetsDisk.presets.length === 1, "nook-presets.json stores { version: 1, presets: [...] }");
  assert(same(presetsDisk.presets[0], savedSunset.preset), "nook-presets.json stores the returned preset");
  assert(same(Object.keys(presetsDisk.presets[0]).sort(), ["createdAt", "id", "name", "theme"]), "preset stores only id/name/theme/createdAt");
  assert(!/secret|token|api[_-]?key|password/i.test(readFileSync(presetsFile, "utf8")), "nook-presets.json stores no secrets");

  // Overwrite same name case-insensitively keeps id/createdAt, updates name casing + theme.
  const sunsetNightTheme = { primary: "#112233", secondary: "#445566", accent: "#778899", eyes: "#000000" };
  const overwritten = backend.saveNookPreset(presetsBase, { name: "my sunset", theme: sunsetNightTheme });
  assert(overwritten.preset.id === "nook-my-sunset", "overwrite keeps the existing id");
  assert(overwritten.preset.createdAt === savedSunset.preset.createdAt, "overwrite preserves createdAt");
  assert(overwritten.preset.name === "my sunset" && same(overwritten.preset.theme, sunsetNightTheme), "overwrite updates name casing and theme");
  assert(overwritten.presets.length === 1, "overwrite does not add a duplicate preset");
  assert(same(JSON.parse(readFileSync(presetsFile, "utf8")).presets, overwritten.presets), "overwrite persists to disk");

  // Second and colliding slugs get unique ids.
  const nightTheme = { primary: "#010203", secondary: "#040506", accent: "#070809", eyes: "#0a0b0c" };
  const savedNight = backend.saveNookPreset(presetsBase, { name: "Night", theme: nightTheme });
  assert(savedNight.preset.id === "nook-night" && savedNight.presets.length === 2, "second preset gets slug id nook-night and length 2");
  const savedNight2 = backend.saveNookPreset(presetsBase, { name: "Night!", theme: { ...nightTheme, primary: "#111111" } });
  assert(savedNight2.preset.id === "nook-night-2" && savedNight2.presets.length === 3, "slug collision gets -2 suffix: " + savedNight2.preset.id);
  assert(new Set(savedNight2.presets.map((p) => p.id)).size === savedNight2.presets.length, "preset ids stay unique");

  // Validation errors are clear and never mutate the stored library.
  const beforeErrors = backend.listNookPresets(presetsBase);
  for (const [label, input, pattern] of [
    ["empty name", { name: "   ", theme: nightTheme }, /Preset name is required/],
    ["missing name", { theme: nightTheme }, /Preset name is required/],
    ["too long name", { name: "x".repeat(41), theme: nightTheme }, /Preset name is too long/],
    ["missing theme", { name: "No Theme" }, /Invalid Nook theme/],
    ["bad hex theme", { name: "Bad Theme", theme: { ...nightTheme, eyes: "#zzz" } }, /Invalid Nook theme/],
    ["non-object theme", { name: "Bad Theme", theme: 42 }, /Invalid Nook theme/],
  ]) {
    let error = null;
    try { backend.saveNookPreset(presetsBase, input); } catch (caught) { error = caught; }
    assert(error && pattern.test(String(error.message || error)), "saveNookPreset rejects " + label + ": " + String(error?.message || error));
  }
  assert(same(backend.listNookPresets(presetsBase), beforeErrors), "invalid preset saves leave stored presets unchanged");

  // Delete removes and persists; unknown/invalid ids are no-ops.
  const deleted = backend.deleteNookPreset(presetsBase, "nook-my-sunset");
  assert(deleted.presets.length === 2 && !deleted.presets.some((p) => p.id === "nook-my-sunset"), "deleteNookPreset removes the preset");
  assert(backend.listNookPresets(presetsBase).length === 2, "deleted preset persists on disk");
  assert(same(JSON.parse(readFileSync(presetsFile, "utf8")).presets, deleted.presets), "nook-presets.json updated after delete");
  const deleteUnknown = backend.deleteNookPreset(presetsBase, "nook-does-not-exist");
  assert(same(deleteUnknown.presets, deleted.presets), "deleting an unknown id is a no-op");
  const deleteTraversal = backend.deleteNookPreset(presetsBase, "../profiles.json");
  assert(same(deleteTraversal.presets, deleted.presets), "deleting an unsafe id is a no-op");
  const deleteEmpty = backend.deleteNookPreset(presetsBase, "");
  assert(same(deleteEmpty.presets, deleted.presets), "deleting an empty id is a no-op");
  const deletedNight = backend.deleteNookPreset(presetsBase, "nook-night");
  const deletedNight2 = backend.deleteNookPreset(presetsBase, "nook-night-2");
  assert(deletedNight.presets.length === 1 && deletedNight2.presets.length === 0, "deleting all presets empties the library");
  assert(same(JSON.parse(readFileSync(presetsFile, "utf8")).presets, []), "deleting the last preset persists an empty presets array");

  // Limit: 24 presets max, overwrite still allowed at the limit, delete frees a slot.
  const limitEnv = path.join(tmp, "presets-limit", "pi-nook");
  const limitBase = path.join(limitEnv, "agent");
  mkdirSync(limitBase, { recursive: true });
  for (let i = 1; i <= 24; i++) {
    const primary = `#${i.toString(16).padStart(2, "0")}0000`;
    backend.saveNookPreset(limitBase, { name: `Preset ${i}`, theme: { ...nightTheme, primary } });
  }
  assert(backend.listNookPresets(limitBase).length === 24, "24 presets can be saved");
  let limitError = null;
  try { backend.saveNookPreset(limitBase, { name: "Preset 25", theme: nightTheme }); } catch (caught) { limitError = caught; }
  assert(limitError && /Preset limit reached \(24\)/.test(String(limitError.message || limitError)), "25th preset throws Preset limit reached (24): " + String(limitError?.message || limitError));
  const overwriteAtLimit = backend.saveNookPreset(limitBase, { name: "preset 1", theme: { ...nightTheme, accent: "#abcdef" } });
  assert(overwriteAtLimit.preset.id === "nook-preset-1" && overwriteAtLimit.presets.length === 24, "overwrite by name still works at the preset limit");
  backend.deleteNookPreset(limitBase, "nook-preset-2");
  const afterFreeSlot = backend.saveNookPreset(limitBase, { name: "Preset 25", theme: nightTheme });
  assert(afterFreeSlot.presets.length === 24 && afterFreeSlot.preset.id === "nook-preset-25", "delete frees a slot for a new preset");
  assert((statSync(path.join(limitEnv, "nook-presets.json")).mode & 0o777) === 0o600, "limit fixture nook-presets.json keeps 0600 mode");

  // Corrupt/missing/invalid files read defensively as empty or filtered.
  const corruptEnv = path.join(tmp, "presets-corrupt", "pi-nook");
  const corruptBase = path.join(corruptEnv, "agent");
  const corruptFile = path.join(corruptEnv, "nook-presets.json");
  mkdirSync(corruptBase, { recursive: true });
  writeFileSync(corruptFile, "{not valid json", { mode: 0o600 });
  assert(same(backend.listNookPresets(corruptBase), []), "corrupt nook-presets.json reads as empty");
  writeFileSync(
    corruptFile,
    JSON.stringify({
      version: 1,
      presets: [
        { id: "nook-good", name: "Good", theme: sunsetUppercase, createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "nook-bad-theme", name: "Bad Theme", theme: { primary: "#abc" }, createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "nook-good", name: "Duplicate", theme: sunsetTheme, createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "../escape", name: "Escape", theme: sunsetTheme, createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "nook-long", name: "x".repeat(41), theme: sunsetTheme, createdAt: "2026-01-01T00:00:00.000Z" },
        null,
      ],
    }),
    { mode: 0o600 },
  );
  const filtered = backend.listNookPresets(corruptBase);
  assert(filtered.length === 1 && filtered[0].id === "nook-good" && same(filtered[0].theme, sunsetTheme), "invalid/duplicate stored preset entries are filtered and themes normalized: " + JSON.stringify(filtered));
  rmSync(corruptFile, { force: true });
  assert(same(backend.listNookPresets(corruptBase), []), "missing nook-presets.json reads as empty after removal");

  console.log("NOOK_THEME_OK");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

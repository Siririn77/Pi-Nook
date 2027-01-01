/**
 * locales-backend — custom locale pack persistence, validation, delete,
 * export/import, limits and corrupt-file handling.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let checks = 0;
const ok = (cond, msg) => { assert(cond, msg); checks += 1; };
const tmp = mkdtempSync(path.join(os.tmpdir(), "locales-backend-unit-"));
const oldXdg = process.env.XDG_CONFIG_HOME;
process.env.XDG_CONFIG_HOME = tmp;

const makeBase = (name) => {
  const dir = path.join(tmp, name, "pi-nook", "agent");
  mkdirSync(dir, { recursive: true });
  return dir;
};

const pack = (over = {}) => ({
  locale: "eo",
  name: "Sample Locale",
  nativeName: "Sample Native",
  dir: "ltr",
  base: "en",
  version: "1.0.0",
  strings: { "app.title": "Sample Locale", "app.ok": "OK" },
  ...over,
});

try {
  await build({ entryPoints: ["electron/locales.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "locales.mjs"), platform: "node" });
  await build({ entryPoints: ["src/lib/locale-spec.ts"], bundle: true, format: "esm", outfile: path.join(tmp, "locale-spec.mjs"), platform: "node" });
  const locales = await import(pathToFileURL(path.join(tmp, "locales.mjs")).href);
  const spec = await import(pathToFileURL(path.join(tmp, "locale-spec.mjs")).href);

  const expectThrow = (fn, re, label, prefix) => {
    let err = null;
    try { fn(); } catch (e) { err = e; }
    ok(err instanceof Error && (!re || re.test(String(err.message))), "throws: " + label + " (" + (err ? err.message : "no error") + ")");
    if (prefix) ok(err instanceof Error && String(err.message).startsWith(prefix), "error prefix: " + label + " (" + (err ? err.message : "no error") + ")");
  };

  // 1. Paths, spec constants and initial state.
  ok(spec.MAX_CUSTOM_LOCALES === 32 && spec.LOCALE_SCHEMA_VERSION === 1, "spec core constants match contract");
  ok(spec.MAX_LOCALE_PACK_BYTES === 256 * 1024 && spec.MAX_LOCALE_IMPORT_BYTES === 1024 * 1024, "spec byte limits match contract");
  ok(spec.MAX_LOCALE_KEYS === 5000 && spec.MAX_LOCALE_VALUE_LENGTH === 4000, "spec key/value limits match contract");
  const baseMain = makeBase("main");
  ok(locales.configRoot(baseMain) === path.join(tmp, "main", "pi-nook"), "configRoot is dirname(agentDir)");
  ok(locales.localesDir(baseMain) === path.join(tmp, "main", "pi-nook", "locales"), "localesDir under config root");
  ok(locales.localeFile(baseMain, "locale-demo") === path.join(tmp, "main", "pi-nook", "locales", "locale-demo.json"), "localeFile path");
  const initial = locales.listLocales(baseMain);
  ok(initial.builtins.length === 12, "initial list has 12 builtins: " + initial.builtins.length);
  ok(initial.custom.length === 0, "initial list has 0 custom packs");
  ok(initial.maxCustom === 32 && initial.maxCustom === spec.MAX_CUSTOM_LOCALES, "maxCustom is 32");
  ok(initial.builtins.some((b) => b.id === "ru" && b.nativeName === "Русский" && b.base === "en" && b.dir === "ltr"), "builtin metadata exposed");
  ok(same(initial.builtins, spec.BUILTIN_LOCALES), "builtins match BUILTIN_LOCALES order/content");
  initial.builtins[0].name = "MUTATED";
  ok(locales.listLocales(baseMain).builtins[0].name === "English", "builtins are returned as copies");

  // 2. Save with generated id, file storage permissions/format and atomic write.
  const saved = locales.saveLocalePack(baseMain, pack({ name: "Zulu Custom", locale: "zu" }));
  ok(saved.pack.id === "locale-zulu-custom", "generated slug id: " + saved.pack.id);
  ok(saved.pack.builtin === false, "saved pack has builtin false");
  ok(saved.pack.schema === 1 && saved.pack.name === "Zulu Custom" && saved.pack.locale === "zu", "pack fields normalized");
  ok(saved.custom.length === 1 && saved.custom[0].id === "locale-zulu-custom" && saved.custom[0].builtin === false, "custom pack listed with builtin false");
  ok(saved.builtins.length === 12 && saved.maxCustom === 32, "save result includes list metadata");
  const zuluFile = locales.localeFile(baseMain, "locale-zulu-custom");
  ok(existsSync(zuluFile), "pack stored at <config>/pi-nook/locales/<id>.json");
  ok((statSync(zuluFile).mode & 0o777) === 0o600, "pack file mode 0600");
  ok((statSync(locales.localesDir(baseMain)).mode & 0o777) === 0o700, "locales dir mode 0700");
  const zuluOnDisk = JSON.parse(readFileSync(zuluFile, "utf8"));
  ok(same(Object.keys(zuluOnDisk), ["schema", "id", "locale", "name", "nativeName", "dir", "base", "version", "strings"]), "stored keys exactly match format: " + JSON.stringify(Object.keys(zuluOnDisk)));
  ok(!("builtin" in zuluOnDisk) && zuluOnDisk.schema === 1 && zuluOnDisk.id === "locale-zulu-custom", "stored file has no builtin field");
  ok(same(zuluOnDisk.strings, pack().strings), "stored strings match input");
  ok(same(readdirSync(locales.localesDir(baseMain)), ["locale-zulu-custom.json"]), "atomic write leaves no tmp files");

  // Input builtin field is stripped before validation.
  const stripped = locales.saveLocalePack(baseMain, { ...pack({ id: "locale-strip-builtin", name: "Strip Builtin", locale: "ia" }), builtin: true });
  ok(stripped.pack.id === "locale-strip-builtin" && stripped.pack.builtin === false, "input builtin field stripped before validation");
  ok(!("builtin" in JSON.parse(readFileSync(locales.localeFile(baseMain, "locale-strip-builtin"), "utf8"))), "stripped pack file has no builtin field");

  // Explicit id save and overwrite.
  const explicit = locales.saveLocalePack(baseMain, pack({ id: "locale-explicit", name: "Explicit One", locale: "ia" }));
  ok(explicit.pack.id === "locale-explicit" && explicit.pack.name === "Explicit One", "explicit custom id accepted");
  const overwritten = locales.saveLocalePack(baseMain, pack({ id: "locale-explicit", name: "Explicit Two", locale: "ia", strings: { greet: "Saluton" } }));
  ok(overwritten.pack.id === "locale-explicit" && overwritten.pack.name === "Explicit Two", "explicit id overwritten");
  ok(overwritten.custom.filter((p) => p.id === "locale-explicit").length === 1 && overwritten.custom.length === 3, "overwrite does not duplicate: " + overwritten.custom.length);
  const explicitOnDisk = JSON.parse(readFileSync(locales.localeFile(baseMain, "locale-explicit"), "utf8"));
  ok(explicitOnDisk.name === "Explicit Two" && same(explicitOnDisk.strings, { greet: "Saluton" }), "overwrite rewrites file content atomically");

  // Base/dir validation and fallback chain via normalize/buildLocaleChain.
  const ruBase = locales.saveLocalePack(baseMain, { id: "locale-ru-base", locale: "ru-RU", name: "Russian Base Custom", base: "ru", strings: { hello: "Привет" } });
  ok(ruBase.pack.base === "ru" && ruBase.pack.dir === "ltr" && ruBase.pack.nativeName === "Russian Base Custom", "base ru accepted and nativeName defaults to name");
  const arPack = locales.saveLocalePack(baseMain, { id: "locale-ar-custom", locale: "ar-EG", name: "Arabic Custom", base: "ar", strings: { hello: "مرحبا" } });
  ok(arPack.pack.base === "ar" && arPack.pack.dir === "rtl", "dir inferred rtl for ar base");
  const ltrOverride = locales.saveLocalePack(baseMain, { id: "locale-ar-ltr", locale: "ar-EG", name: "Arabic LTR", base: "ar", dir: "ltr", strings: { hello: "hi" } });
  ok(ltrOverride.pack.dir === "ltr", "explicit dir overrides rtl inference");
  const defaultBase = locales.saveLocalePack(baseMain, { id: "locale-default-base", locale: "eo", name: "Default Base", strings: { hi: "saluton" } });
  ok(defaultBase.pack.base === "en" && defaultBase.pack.dir === "ltr" && defaultBase.pack.version === "1.0.0", "base/version defaults applied");
  const allPacks = locales.listLocales(baseMain);
  const chain = spec.buildLocaleChain("locale-ru-base", [...allPacks.custom, ...allPacks.builtins]);
  ok(same(chain, ["locale-ru-base", "ru", "en"]), "custom base chain: " + JSON.stringify(chain));
  const arChain = spec.buildLocaleChain("locale-ar-custom", allPacks.custom);
  ok(same(arChain, ["locale-ar-custom", "ar", "en"]), "custom base chain falls back to en: " + JSON.stringify(arChain));
  const unknownChain = spec.buildLocaleChain("locale-missing", allPacks.custom);
  ok(same(unknownChain, ["locale-missing", "en"]), "unknown custom id chain falls back to en: " + JSON.stringify(unknownChain));

  // 3. Validation failures (nothing written).
  const baseInvalid = makeBase("invalid");
  const fullPack = pack({ id: "locale-valid-extra", name: "Valid Extra" });
  expectThrow(() => locales.saveLocalePack(baseInvalid, null), /object/i, "null payload", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, undefined), /object/i, "undefined payload", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, "locale-pack"), /object/i, "string payload", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, 42), /object/i, "number payload", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, []), /object/i, "array payload", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, [fullPack]), /object/i, "pack array payload", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, { locale: "eo", strings: { a: "b" } }), /name/i, "missing name", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ name: "   " })), /name/i, "blank name", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ name: "x".repeat(81) })), /name/i, "name too long", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, { name: "No Locale", strings: { a: "b" } }), /locale/i, "missing locale tag", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ locale: "english!" })), /locale tag/i, "bad locale tag", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ id: "locale-Bad" })), /invalid id/i, "uppercase id rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ id: "bad-id" })), /invalid id/i, "id without locale- prefix rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ id: "locale-" })), /invalid id/i, "empty slug id rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ id: "" })), /id must be/i, "empty string id rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ id: null })), /id must be/i, "null id rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ id: "ru" })), /built-in/i, "builtin id ru rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ id: "en" })), /built-in/i, "builtin id en rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ id: "zh-CN" })), /built-in/i, "builtin id zh-CN rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ base: "xx" })), /base/i, "unknown base rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ base: "locale-x" })), /base/i, "custom base rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ dir: "diagonal" })), /dir/i, "bad dir rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, { ...pack(), dir: "up" }), /dir/i, "bad dir value rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ strings: undefined })), /strings/i, "missing strings", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ strings: "nope" })), /strings/i, "non-object strings", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ strings: [] })), /strings/i, "array strings", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ strings: {} })), /strings/i, "empty strings", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ strings: { "bad key": "x" } })), /key/i, "invalid strings key", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ strings: { "1bad": "x" } })), /key/i, "key starting with digit rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ strings: { ["a".repeat(129)]: "x" } })), /key/i, "key too long rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ strings: { title: 123 } })), /string/i, "non-string value rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ strings: { title: "x".repeat(4001) } })), /4000/, "value too long rejected", "Invalid locale pack: ");
  const tooManyKeys = Object.fromEntries(Array.from({ length: spec.MAX_LOCALE_KEYS + 1 }, (_, i) => ["k" + i, "v"]));
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ strings: tooManyKeys })), /5000|limit/i, "too many keys rejected", "Invalid locale pack: ");
  const tooLargeValues = Object.fromEntries(Array.from({ length: 70 }, (_, i) => ["k" + i, "x".repeat(4000)]));
  expectThrow(() => locales.saveLocalePack(baseInvalid, pack({ strings: tooLargeValues })), /too large/i, "oversize pack rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, { ...fullPack, html: "<script>" }), /unsupported field "html"/i, "unknown field rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseInvalid, { ...fullPack, schema: 2 }), /schema/i, "wrong schema rejected", "Invalid locale pack: ");
  ok(locales.listLocales(baseInvalid).custom.length === 0, "rejected saves wrote nothing");
  ok(!existsSync(locales.localesDir(baseInvalid)), "rejected saves did not create locales dir");

  // 4. Delete behavior.
  const baseDelete = makeBase("delete");
  locales.saveLocalePack(baseDelete, pack({ id: "locale-del-one", name: "Delete One", locale: "ia" }));
  locales.saveLocalePack(baseDelete, pack({ id: "locale-del-two", name: "Delete Two", locale: "io" }));
  expectThrow(() => locales.deleteLocalePack(baseDelete, "ru"), /built-in locale .*cannot be deleted/i, "delete builtin ru");
  expectThrow(() => locales.deleteLocalePack(baseDelete, "zh-CN"), /cannot be deleted/i, "delete builtin zh-CN");
  expectThrow(() => locales.deleteLocalePack(baseDelete, ""), /id is required/i, "delete empty id");
  expectThrow(() => locales.deleteLocalePack(baseDelete, "   "), /id is required/i, "delete blank id");
  expectThrow(() => locales.deleteLocalePack(baseDelete, null), /id is required/i, "delete null id");
  expectThrow(() => locales.deleteLocalePack(baseDelete, 7), /id is required/i, "delete number id");
  expectThrow(() => locales.deleteLocalePack(baseDelete, "Bad ID!"), /invalid locale id/i, "delete invalid id");
  const oneFile = locales.localeFile(baseDelete, "locale-del-one");
  const deleted = locales.deleteLocalePack(baseDelete, "locale-del-one");
  ok(deleted.deleted === true && !deleted.custom.some((p) => p.id === "locale-del-one"), "custom pack deleted from list");
  ok(!existsSync(oneFile), "custom pack file unlinked");
  ok(deleted.custom.length === 1 && deleted.custom[0].id === "locale-del-two", "other custom packs remain");
  ok(deleted.builtins.length === 12 && deleted.maxCustom === 32, "delete result includes list metadata");
  const missingDel = locales.deleteLocalePack(baseDelete, "locale-del-one");
  ok(missingDel.deleted === false && missingDel.custom.length === 1, "deleting missing custom returns deleted false");

  // 5. Export.
  const baseExport = makeBase("export");
  locales.saveLocalePack(baseExport, pack({ id: "locale-alpha", name: "Alpha", locale: "ia", strings: { hello: "Aloha" } }));
  locales.saveLocalePack(baseExport, pack({ id: "locale-beta", name: "Beta", locale: "io", strings: { bye: "Adio" } }));
  const exportedAll = locales.exportLocales(baseExport);
  ok(exportedAll.count === 2, "default export count 2");
  const exportBundle = JSON.parse(exportedAll.json);
  ok(exportBundle.schema === 1 && typeof exportBundle.exportedAt === "number" && exportBundle.exportedAt > 0, "export bundle schema/exportedAt");
  ok(Array.isArray(exportBundle.locales) && exportBundle.locales.length === 2, "export bundle locales array");
  ok(exportBundle.locales.every((p) => !("builtin" in p) && p.schema === 1 && typeof p.strings === "object"), "exported packs are stored packs without builtin");
  ok(same(exportBundle.locales.map((p) => p.id).sort(), ["locale-alpha", "locale-beta"]), "export includes all custom packs");
  const exportedSubset = locales.exportLocales(baseExport, { ids: ["locale-beta"] });
  ok(exportedSubset.count === 1 && JSON.parse(exportedSubset.json).locales[0].id === "locale-beta", "export selected ids");
  ok(same(JSON.parse(exportedSubset.json).locales[0].strings, { bye: "Adio" }), "export selected strings preserved");
  const exportedDup = locales.exportLocales(baseExport, { ids: ["locale-alpha", "locale-alpha"] });
  ok(exportedDup.count === 1, "export deduplicates ids");
  const exportedEmpty = locales.exportLocales(baseExport, { ids: [] });
  ok(exportedEmpty.count === 0 && JSON.parse(exportedEmpty.json).locales.length === 0, "export empty ids");
  expectThrow(() => locales.exportLocales(baseExport, { ids: ["locale-missing"] }), /unknown/i, "export unknown id");
  expectThrow(() => locales.exportLocales(baseExport, { ids: ["ru"] }), /unknown/i, "export builtin id unknown");
  expectThrow(() => locales.exportLocales(baseExport, null), /object/i, "export non-object payload");
  expectThrow(() => locales.exportLocales(baseExport, { ids: "locale-alpha" }), /ids/i, "export ids not array");
  expectThrow(() => locales.exportLocales(baseExport, { ids: [123] }), /ids/i, "export ids non-string");
  const emptyExport = locales.exportLocales(makeBase("export-empty"));
  ok(emptyExport.count === 0 && JSON.parse(emptyExport.json).locales.length === 0, "export on empty store");

  // 6. Import: bundle, overwrite, skipped entries, generated ids, raw forms.
  const baseImport = makeBase("import");
  const importBundle = {
    schema: 1,
    locales: [
      { id: "locale-imported", locale: "ja", name: "Japanese Custom", nativeName: "日本語", base: "en", strings: { ok: "OK" } },
      { locale: "ko", name: "Korean Custom", strings: { hello: "안녕" } },
      { id: "ru", locale: "ru", name: "Shadow", strings: { a: "b" } },
      { locale: "eo", strings: { a: "b" } },
      { id: "locale-bad-dir", locale: "eo", name: "Bad Dir", dir: "up", strings: { a: "b" } },
      { id: "locale-bad-strings", locale: "eo", name: "Bad Strings", strings: { a: 5 } },
      { id: "locale-html", locale: "eo", name: "HTML", html: "<b>", strings: { a: "b" } },
      "not-an-object",
      { id: "locale-builtin-field", locale: "eo", name: "Builtin Field", builtin: true, strings: { a: "A" } },
      { id: "locale-bad-base", locale: "eo", name: "Bad Base", base: "xx", strings: { a: "b" } },
    ],
  };
  const imported = locales.importLocales(baseImport, { json: JSON.stringify(importBundle), overwrite: false });
  ok(imported.imported.length === 3, "bundle imported 3 valid packs: " + JSON.stringify(imported.imported.map((p) => p.id)));
  ok(imported.skipped.length === 7, "bundle skipped 7 invalid entries: " + JSON.stringify(imported.skipped));
  ok(imported.imported.every((p) => p.builtin === false), "imported packs have builtin false");
  const importedIds = imported.imported.map((p) => p.id).sort();
  ok(same(importedIds, ["locale-builtin-field", "locale-imported", "locale-korean-custom"]), "explicit + generated ids imported: " + JSON.stringify(importedIds));
  ok(imported.custom.length === 3 && imported.builtins.length === 12 && imported.maxCustom === 32, "import result includes merged list");
  const skipBuiltin = imported.skipped.find((s) => s.id === "ru");
  ok(Boolean(skipBuiltin) && /built-in/i.test(skipBuiltin.reason) && skipBuiltin.name === "Shadow", "builtin id skipped with id/name/reason");
  const skipNoName = imported.skipped.find((s) => /name is required/i.test(s.reason));
  ok(Boolean(skipNoName) && !("id" in skipNoName), "missing name skipped without id");
  const skipBadDir = imported.skipped.find((s) => s.id === "locale-bad-dir");
  ok(Boolean(skipBadDir) && /dir/i.test(skipBadDir.reason) && skipBadDir.name === "Bad Dir", "bad dir skipped with id/name/reason");
  const skipBadStrings = imported.skipped.find((s) => s.id === "locale-bad-strings");
  ok(Boolean(skipBadStrings) && /string/i.test(skipBadStrings.reason), "bad strings value skipped");
  const skipHtml = imported.skipped.find((s) => s.id === "locale-html");
  ok(Boolean(skipHtml) && /unsupported field/i.test(skipHtml.reason), "unknown field entry skipped");
  const skipNonObject = imported.skipped.find((s) => /invalid locale entry/i.test(s.reason));
  ok(Boolean(skipNonObject) && !("id" in skipNonObject) && !("name" in skipNonObject), "non-object entry skipped");
  const skipBadBase = imported.skipped.find((s) => s.id === "locale-bad-base");
  ok(Boolean(skipBadBase) && /base/i.test(skipBadBase.reason), "bad base entry skipped");
  const koreanFile = locales.localeFile(baseImport, "locale-korean-custom");
  ok(existsSync(koreanFile) && (statSync(koreanFile).mode & 0o777) === 0o600, "generated-id import file written 0600");
  ok(!("builtin" in JSON.parse(readFileSync(koreanFile, "utf8"))), "imported file has no builtin field");

  const dupBundle = { schema: 1, locales: [{ id: "locale-imported", locale: "ja", name: "Should Not Replace", strings: { ok: "NO" } }] };
  const dup = locales.importLocales(baseImport, { json: JSON.stringify(dupBundle), overwrite: false });
  ok(dup.imported.length === 0 && dup.skipped.length === 1 && /already exists/i.test(dup.skipped[0].reason), "existing skipped without overwrite: " + JSON.stringify(dup.skipped));
  ok(dup.skipped[0].id === "locale-imported" && dup.skipped[0].name === "Should Not Replace", "existing skip keeps id/name");
  ok(JSON.parse(readFileSync(locales.localeFile(baseImport, "locale-imported"), "utf8")).name === "Japanese Custom", "existing pack unchanged on skip");

  const replaced = locales.importLocales(baseImport, { json: JSON.stringify(dupBundle), overwrite: true });
  ok(replaced.imported.length === 1 && replaced.imported[0].id === "locale-imported" && replaced.imported[0].name === "Should Not Replace", "overwrite import replaces existing pack");
  ok(replaced.custom.find((p) => p.id === "locale-imported").name === "Should Not Replace", "overwritten pack listed");
  ok(replaced.custom.length === 3, "overwrite import does not duplicate");

  const collision = locales.importLocales(baseImport, { data: { locale: "ko", name: "Korean Custom", strings: { hello: "again" } } });
  ok(collision.imported.length === 1 && collision.imported[0].id === "locale-korean-custom-2", "missing id collision generates suffix: " + JSON.stringify(collision.imported.map((p) => p.id)));

  const viaData = locales.importLocales(baseImport, { data: { id: "locale-data-pack", locale: "fr", name: "French Data", strings: { hi: "Salut" } } });
  ok(viaData.imported.length === 1 && viaData.imported[0].id === "locale-data-pack", "data wrapper single pack import");
  const viaArray = locales.importLocales(baseImport, [
    { id: "locale-array-one", locale: "de", name: "Array One", strings: { a: "A" } },
    { name: "Array Two", locale: "es", strings: { b: "B" } },
  ]);
  ok(viaArray.imported.length === 2 && viaArray.imported.some((p) => p.id === "locale-array-two"), "raw array import with generated id");
  const viaRaw = locales.importLocales(baseImport, { id: "locale-raw-single", locale: "it", name: "Raw Single", strings: { a: "A" } });
  ok(viaRaw.imported.length === 1 && viaRaw.imported[0].id === "locale-raw-single", "raw single pack import");
  const viaString = locales.importLocales(baseImport, JSON.stringify({ locales: [{ id: "locale-string-json", locale: "nl", name: "String JSON", strings: { a: "A" } }] }));
  ok(viaString.imported.length === 1 && viaString.imported[0].id === "locale-string-json", "raw JSON string bundle import without schema");
  const rawBuiltinField = locales.importLocales(baseImport, { id: "locale-raw-builtin", locale: "eo", name: "Raw Builtin", builtin: true, strings: { a: "A" } });
  ok(rawBuiltinField.imported.length === 1 && rawBuiltinField.imported[0].builtin === false, "raw single pack builtin field stripped");

  const schemaSkip = locales.importLocales(baseImport, { schema: 2, id: "locale-schema-2", locale: "eo", name: "Schema Two", strings: { a: "A" } });
  ok(schemaSkip.imported.length === 0 && schemaSkip.skipped.length === 1 && /schema/i.test(schemaSkip.skipped[0].reason), "single pack wrong schema skipped");

  expectThrow(() => locales.importLocales(baseImport, { json: "{not json" }), /invalid/i, "invalid import JSON");
  expectThrow(() => locales.importLocales(baseImport, { json: 42 }), /json/i, "non-string import json");
  expectThrow(() => locales.importLocales(baseImport, { json: "x".repeat(spec.MAX_LOCALE_IMPORT_BYTES + 1) }), /large/i, "oversize import json");
  expectThrow(() => locales.importLocales(baseImport, "x".repeat(spec.MAX_LOCALE_IMPORT_BYTES + 1)), /large/i, "oversize raw string import");
  expectThrow(() => locales.importLocales(baseImport, { json: JSON.stringify({ schema: 1, locales: [] }) }), /no locales/i, "empty bundle rejected");
  expectThrow(() => locales.importLocales(baseImport, []), /no locales/i, "empty array rejected");
  expectThrow(() => locales.importLocales(baseImport, { json: JSON.stringify({ schema: 1, locales: "nope" }) }), /no locales/i, "non-array locales rejected");
  expectThrow(() => locales.importLocales(baseImport, { json: JSON.stringify({ schema: 99, locales: [] }) }), /schema/i, "unsupported bundle schema rejected");
  expectThrow(() => locales.importLocales(baseImport, { schema: 99 }), /schema/i, "unsupported schema without data rejected");
  expectThrow(() => locales.importLocales(baseImport, { data: 42 }), /must contain locale data/i, "invalid data payload");
  expectThrow(() => locales.importLocales(baseImport, { overwrite: true }), /must contain locale data/i, "wrapper without data");
  expectThrow(() => locales.importLocales(baseImport, 42), /must contain locale data/i, "number payload");
  const tooManyEntries = Array.from({ length: spec.MAX_CUSTOM_LOCALES + 1 }, (_, i) => ({ id: `locale-bulk-${i}`, locale: "eo", name: `Bulk ${i}`, strings: { a: "A" } }));
  expectThrow(() => locales.importLocales(baseImport, tooManyEntries), /exceeds the limit/i, "33-entry import rejected");

  // 7. Import limit behavior on a fresh base dir.
  const baseLimit = makeBase("limit-import");
  const fillBundle = {
    schema: 1,
    locales: Array.from({ length: spec.MAX_CUSTOM_LOCALES }, (_, i) => ({ id: `locale-fill-${i}`, locale: "eo", name: `Fill ${i}`, strings: { a: "A" } })),
  };
  const filled = locales.importLocales(baseLimit, { json: JSON.stringify(fillBundle) });
  ok(filled.imported.length === spec.MAX_CUSTOM_LOCALES && filled.custom.length === spec.MAX_CUSTOM_LOCALES, "import fills the 32 pack limit");
  ok(readdirSync(locales.localesDir(baseLimit)).filter((f) => f.endsWith(".json")).length === spec.MAX_CUSTOM_LOCALES, "32 pack files written by import");
  const overLimit = locales.importLocales(baseLimit, { data: { id: "locale-over-limit", locale: "eo", name: "Over Limit", strings: { a: "A" } } });
  ok(overLimit.imported.length === 0 && overLimit.skipped.length === 1 && /limit/i.test(overLimit.skipped[0].reason), "import at limit skips new pack: " + JSON.stringify(overLimit.skipped));
  ok(!existsSync(locales.localeFile(baseLimit, "locale-over-limit")), "skipped over-limit pack not written");
  const overGenerated = locales.importLocales(baseLimit, { data: { locale: "eo", name: "Over Generated", strings: { a: "A" } } });
  ok(overGenerated.imported.length === 0 && overGenerated.skipped.length === 1 && /limit/i.test(overGenerated.skipped[0].reason), "generated id at limit skipped");
  const replaceAtLimit = locales.importLocales(baseLimit, { data: { id: "locale-fill-0", locale: "eo", name: "Replaced Fill", strings: { a: "B" } }, overwrite: true });
  ok(replaceAtLimit.imported.length === 1 && replaceAtLimit.custom.length === spec.MAX_CUSTOM_LOCALES, "overwrite import allowed at limit");
  ok(replaceAtLimit.custom.find((p) => p.id === "locale-fill-0").name === "Replaced Fill", "overwrite at limit updates pack");

  // 8. Corrupt and stray files ignored; delete unlinks corrupt custom files.
  const baseCorrupt = makeBase("corrupt");
  const corruptDir = locales.localesDir(baseCorrupt);
  mkdirSync(corruptDir, { recursive: true });
  writeFileSync(path.join(corruptDir, "locale-corrupt.json"), "{broken json");
  writeFileSync(path.join(corruptDir, "locale-invalid.json"), JSON.stringify({ id: "locale-invalid", name: "No Strings" }));
  writeFileSync(path.join(corruptDir, "locale-mismatch.json"), JSON.stringify(pack({ id: "locale-other" })));
  writeFileSync(path.join(corruptDir, "locale-with-builtin.json"), JSON.stringify({ ...pack({ id: "locale-with-builtin" }), builtin: false }));
  writeFileSync(path.join(corruptDir, "locale-uppercase-Bad.json"), JSON.stringify(pack({ id: "locale-uppercase-Bad" })));
  writeFileSync(path.join(corruptDir, "notes.txt"), "not a locale");
  mkdirSync(path.join(corruptDir, "locale-dir.json"), { recursive: true });
  ok(locales.listLocales(baseCorrupt).custom.length === 0, "corrupt/invalid/stray files ignored");
  locales.saveLocalePack(baseCorrupt, pack({ id: "locale-good", name: "Good Pack", locale: "eo" }));
  const afterGood = locales.listLocales(baseCorrupt);
  ok(afterGood.custom.length === 1 && afterGood.custom[0].id === "locale-good" && afterGood.custom[0].builtin === false, "valid pack listed beside corrupt files");
  const savedAfterCorrupt = locales.saveLocalePack(baseCorrupt, pack({ id: "locale-good-2", name: "Good Pack 2", locale: "eo" }));
  ok(savedAfterCorrupt.custom.length === 2, "save after corrupt files works");
  const deletedCorrupt = locales.deleteLocalePack(baseCorrupt, "locale-corrupt");
  ok(deletedCorrupt.deleted === true && !existsSync(path.join(corruptDir, "locale-corrupt.json")), "delete unlinks corrupt custom file");
  ok(deletedCorrupt.custom.length === 2, "corrupt deletion does not change valid custom list");

  // 9. Save limit behavior on a fresh base dir.
  const baseMax = makeBase("max");
  for (let i = 0; i < spec.MAX_CUSTOM_LOCALES; i += 1) {
    locales.saveLocalePack(baseMax, pack({ id: `locale-max-${i}`, name: `Max ${i}`, locale: "eo", strings: { k: "v" } }));
  }
  const maxList = locales.listLocales(baseMax);
  ok(maxList.custom.length === spec.MAX_CUSTOM_LOCALES, "32 custom packs saved");
  ok(readdirSync(locales.localesDir(baseMax)).filter((f) => f.endsWith(".json")).length === spec.MAX_CUSTOM_LOCALES, "32 pack files present");
  expectThrow(() => locales.saveLocalePack(baseMax, pack({ id: "locale-max-over", name: "Max Over", locale: "eo", strings: { k: "v" } })), /limit/i, "33rd explicit custom pack rejected", "Invalid locale pack: ");
  expectThrow(() => locales.saveLocalePack(baseMax, pack({ name: "Max Generated", locale: "eo", strings: { k: "v" } })), /limit/i, "generated id over limit rejected", "Invalid locale pack: ");
  const overwriteAtMax = locales.saveLocalePack(baseMax, pack({ id: "locale-max-0", name: "Max Zero Updated", locale: "eo", strings: { k: "v2" } }));
  ok(overwriteAtMax.pack.id === "locale-max-0" && overwriteAtMax.custom.length === spec.MAX_CUSTOM_LOCALES, "overwrite existing pack allowed at limit");
  ok(overwriteAtMax.custom.find((p) => p.id === "locale-max-0").name === "Max Zero Updated", "overwrite at limit updates name");
  ok(existsSync(locales.localeFile(baseMax, "locale-max-31")), "last limit pack present");

  // 10. Export -> import roundtrip via raw JSON string.
  const baseRoundtrip = makeBase("roundtrip");
  const roundtrip = locales.importLocales(baseRoundtrip, exportedAll.json);
  ok(roundtrip.imported.length === 2 && roundtrip.skipped.length === 0, "exported JSON string imports cleanly");
  ok(roundtrip.custom.some((p) => p.id === "locale-alpha" && p.strings.hello === "Aloha") && roundtrip.custom.some((p) => p.id === "locale-beta"), "roundtrip packs preserved");

  // 11. PERSIST-10: bounded/quarantine-aware reads, locked concurrent saves and atomic modes.
  {
    const baseSafe = makeBase("safe");
    const safeDir = locales.localesDir(baseSafe);
    mkdirSync(safeDir, { recursive: true });
    writeFileSync(
      path.join(safeDir, "locale-oversized.json"),
      JSON.stringify(pack({ id: "locale-oversized", strings: { "app.title": "x".repeat(spec.MAX_LOCALE_PACK_BYTES + 1024) } })),
    );
    writeFileSync(path.join(safeDir, "locale-broken.json"), "{not json");
    ok(locales.listLocales(baseSafe).custom.length === 0, "oversized and corrupt packs ignored");
    const safeBackups = readdirSync(safeDir).filter((name) => /\.(corrupt|oversized)-/.test(name));
    ok(safeBackups.some((name) => name.startsWith("locale-oversized.json.oversized-")), "oversized pack quarantined before parse");
    ok(safeBackups.some((name) => name.startsWith("locale-broken.json.corrupt-")), "corrupt pack quarantined before parse");
    locales.listLocales(baseSafe);
    ok(readdirSync(safeDir).filter((name) => /\.(corrupt|oversized)-/.test(name)).length === safeBackups.length, "repeated reads do not duplicate quarantine backups");

    const baseConc = makeBase("concurrent");
    const childScript = path.join(tmp, "save-child.mjs");
    writeFileSync(
      childScript,
      `import { saveLocalePack } from ${JSON.stringify(pathToFileURL(path.join(tmp, "locales.mjs")).href)};\n` +
        `const [base, index] = process.argv.slice(2);\n` +
        `try { saveLocalePack(base, { id: "locale-conc-" + index, locale: "eo", name: "Conc " + index, nativeName: "Conc " + index, dir: "ltr", base: "en", version: "1.0.0", strings: { k: "v" } }); } catch (error) { console.error(error && error.message); process.exit(2); }\n`,
    );
    const runChild = (index) =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [childScript, baseConc, String(index)], { stdio: ["ignore", "pipe", "pipe"] });
        let stderr = "";
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("error", reject);
        child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`child ${index} failed (${code}): ${stderr}`))));
      });
    await Promise.all(Array.from({ length: 10 }, (_, index) => runChild(index + 1)));
    const concDir = locales.localesDir(baseConc);
    const concFiles = readdirSync(concDir).filter((name) => name.endsWith(".json")).sort();
    ok(concFiles.length === 10, "concurrent locked saves preserve all packs: " + concFiles.length);
    ok(concFiles.every((name) => (statSync(path.join(concDir, name)).mode & 0o777) === 0o600), "concurrent pack files 0600");
    ok((statSync(concDir).mode & 0o777) === 0o700, "concurrent locales dir 0700");
    ok(readdirSync(concDir).every((name) => !name.endsWith(".tmp")), "concurrent saves leave no temp files");
    ok(readdirSync(path.dirname(concDir)).every((name) => !name.includes(".lock")), "concurrent saves clean lock artifacts");
    const concList = locales.listLocales(baseConc);
    ok(concList.custom.length === 10 && concList.custom.every((item) => item.strings.k === "v"), "all concurrent packs parse cleanly");
  }

  console.log("LOCALES_BACKEND_OK " + JSON.stringify({ checks, builtins: initial.builtins.length, maxCustom: initial.maxCustom }));
} finally {
  if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = oldXdg;
  rmSync(tmp, { recursive: true, force: true });
}

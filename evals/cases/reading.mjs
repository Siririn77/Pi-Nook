/**
 * reading — unit contract for v0.5.0 step 23 pure reading helpers:
 * defaults/validation/attrs, Unicode bionic segmentation (Latin/Cyrillic/
 * accents/URLs/numbers/punctuation/emoji/caps), inline code/links split,
 * markdown reader blocks + caps, timestamps, skip thinking/tool blocks and
 * no input mutation.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

let checks = 0;
const ok = (cond, msg) => {
  checks += 1;
  if (!cond) throw new Error("ASSERT: " + msg);
};
const eq = (actual, expected, msg) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  checks += 1;
  if (a !== b) throw new Error(`ASSERT: ${msg}\n  actual:   ${a}\n  expected: ${b}`);
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "reading-unit-"));
try {
  await build({
    entryPoints: ["src/lib/reading.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "reading.mjs"),
    platform: "node",
  });
  const reading = await import(pathToFileURL(path.join(tmp, "reading.mjs")).href);

  // 1. Defaults are all off / neutral so current UI is unchanged.
  eq(
    reading.DEFAULT_READING_PREFS,
    {
      dyslexiaFont: false,
      readingMode: false,
      readingWidth: "medium",
      readingLineHeight: "normal",
      readingLetterSpacing: "normal",
      bionicReading: false,
      readingRuler: false,
      readerFontSize: 18,
    },
    "DEFAULT_READING_PREFS exact defaults",
  );
  ok(reading.READER_FONT_SIZE_MIN === 14 && reading.READER_FONT_SIZE_MAX === 28, "reader font size bounds 14..28");
  ok(reading.READING_STORAGE_KEY === "pi-nook.reading.prefs", "localStorage key stable");

  // 2. Lenient normalization and strict validation (no mutation).
  eq(reading.normalizeReadingPrefs(null), reading.DEFAULT_READING_PREFS, "normalize null -> defaults");
  eq(reading.normalizeReadingPrefs([]), reading.DEFAULT_READING_PREFS, "normalize array -> defaults");
  eq(reading.normalizeReadingPrefs("x"), reading.DEFAULT_READING_PREFS, "normalize string -> defaults");
  const rawPrefs = {
    dyslexiaFont: true,
    readingMode: true,
    readingWidth: "narrow",
    readingLineHeight: "loose",
    readingLetterSpacing: "wide",
    bionicReading: true,
    readingRuler: true,
    readerFontSize: 24,
    unknown: "drop",
  };
  const rawPrefsCopy = JSON.stringify(rawPrefs);
  const normalized = reading.normalizeReadingPrefs(rawPrefs);
  eq(normalized, {
    dyslexiaFont: true,
    readingMode: true,
    readingWidth: "narrow",
    readingLineHeight: "loose",
    readingLetterSpacing: "wide",
    bionicReading: true,
    readingRuler: true,
    readerFontSize: 24,
  }, "normalize merges valid reading fields and drops unknown");
  ok(JSON.stringify(rawPrefs) === rawPrefsCopy, "normalizeReadingPrefs does not mutate input");
  eq(
    reading.normalizeReadingPrefs({
      dyslexiaFont: "yes",
      readingMode: 1,
      readingWidth: "giant",
      readingLineHeight: "huge",
      readingLetterSpacing: "tight",
      bionicReading: 0,
      readingRuler: null,
      readerFontSize: 30,
    }),
    reading.DEFAULT_READING_PREFS,
    "normalize drops invalid reading fields",
  );

  const valid = reading.validateReadingPrefs({
    dyslexiaFont: true,
    readingMode: true,
    readingWidth: "narrow",
    readingLineHeight: "loose",
    readingLetterSpacing: "wide",
    bionicReading: true,
    readingRuler: true,
    readerFontSize: 24,
  });
  ok(valid.ok === true && valid.prefs.readerFontSize === 24 && valid.prefs.readingWidth === "narrow", "strict validation accepts valid complete prefs");
  ok(valid.prefs !== rawPrefs, "strict validation returns a fresh object");
  ok(reading.validateReadingPrefs(rawPrefs).ok === false, "strict validation rejects unknown keys");
  const missing = reading.validateReadingPrefs({ dyslexiaFont: true });
  ok(missing.ok === false && missing.errors.some((e) => /missing key: readerFontSize/.test(e)), "strict validation reports missing keys");
  const bad = reading.validateReadingPrefs({ ...reading.DEFAULT_READING_PREFS, readerFontSize: 29, readingWidth: "giant", extra: true });
  ok(bad.ok === false && bad.errors.some((e) => /readerFontSize/.test(e)) && bad.errors.some((e) => /readingWidth/.test(e)) && bad.errors.some((e) => /unknown key: extra/.test(e)), "strict validation reports invalid/unknown keys");
  ok(reading.validateReadingPrefs(null).ok === false, "strict validation rejects non-objects");
  ok(reading.validateReadingPrefs({ ...reading.DEFAULT_READING_PREFS, readerFontSize: 14 }).ok, "strict validation accepts min font size");
  ok(reading.validateReadingPrefs({ ...reading.DEFAULT_READING_PREFS, readerFontSize: 28 }).ok, "strict validation accepts max font size");

  // 3. DOM data attributes mapping.
  eq(
    reading.readingCssAttrs(reading.DEFAULT_READING_PREFS),
    {
      "data-reading-mode": "false",
      "data-dyslexia-font": "false",
      "data-reading-width": "medium",
      "data-reading-line-height": "normal",
      "data-reading-letter-spacing": "normal",
      "data-bionic-reading": "false",
      "data-reading-ruler": "false",
    },
    "readingCssAttrs maps defaults",
  );
  eq(
    reading.readingCssAttrs({ ...rawPrefs, readingMode: true, bionicReading: true }),
    {
      "data-reading-mode": "true",
      "data-dyslexia-font": "true",
      "data-reading-width": "narrow",
      "data-reading-line-height": "loose",
      "data-reading-letter-spacing": "wide",
      "data-bionic-reading": "true",
      "data-reading-ruler": "true",
    },
    "readingCssAttrs maps enabled prefs",
  );
  ok(reading.readingCssAttrs(undefined)["data-reading-mode"] === "false", "readingCssAttrs(undefined) falls back to defaults");

  // 4. Bionic word splitting (Unicode-aware, deterministic, ratio, caps).
  const splitLatin = reading.splitBionicWord("Reading");
  ok(splitLatin && splitLatin.bold === "Rea" && splitLatin.lead + splitLatin.bold + splitLatin.tail === "Reading", "Latin word split ~45% and reconstructs");
  ok(splitLatin.bold.length / 7 >= 0.4 && splitLatin.bold.length / 7 <= 0.5, "Latin bold ratio 40-50%");
  const splitCyr = reading.splitBionicWord("Чтение");
  ok(splitCyr && splitCyr.bold === "Чте" && splitCyr.lead + splitCyr.bold + splitCyr.tail === "Чтение", "Cyrillic word split and reconstructs");
  const splitAccent = reading.splitBionicWord("café");
  ok(splitAccent && splitAccent.bold === "ca" && splitAccent.lead + splitAccent.bold + splitAccent.tail === "café", "accented Latin word split");
  const decomposed = "cafe\u0301";
  const splitDecomposed = reading.splitBionicWord(decomposed);
  ok(splitDecomposed && splitDecomposed.bold === "ca" && splitDecomposed.lead + splitDecomposed.bold + splitDecomposed.tail === decomposed, "combining accent treated as grapheme");
  ok(reading.splitBionicWord("go")?.bold === "g", "two-letter word bolds one grapheme");
  ok(reading.splitBionicWord("a") === null && reading.splitBionicWord("Я") === null, "single-letter words skipped");
  ok(reading.splitBionicWord("12345") === null, "pure numbers skipped");
  ok(reading.splitBionicWord("!!!") === null && reading.splitBionicWord("—") === null, "pure punctuation skipped");
  ok(reading.splitBionicWord("😀😀") === null && reading.splitBionicWord("🚀") === null, "emoji skipped");
  ok(reading.splitBionicWord("https://example.com/path") === null, "URL skipped");
  ok(reading.splitBionicWord("www.example.com") === null, "www URL skipped");
  ok(reading.splitBionicWord("(") === null, "lone punctuation skipped");
  const wrapped = reading.splitBionicWord("(Hello,)");
  ok(wrapped && wrapped.lead === "(" && wrapped.bold === "He" && wrapped.lead + wrapped.bold + wrapped.tail === "(Hello,)", "punctuation-wrapped word keeps lead/tail plain");
  const longWord = "a".repeat(reading.MAX_BIONIC_WORD_LENGTH + 1);
  ok(reading.splitBionicWord(longWord) === null, "overlong word capped/skipped");
  ok(reading.splitBionicWord("a".repeat(reading.MAX_BIONIC_WORD_LENGTH))?.bold.length > 0, "max-length word still splits");
  ok(JSON.stringify(reading.splitBionicWord("Reading")) === JSON.stringify(splitLatin), "splitBionicWord deterministic");

  // 5. bionicSegments: reconstruction, skip URLs/numbers/emoji, accents/cyrillic, deterministic.
  const samples = [
    "Reading is easy with Чтение and café.",
    "See https://example.com/docs?q=1 and www.example.com for details.",
    "Version v0.5.0 ships 12345 items — 😀🚀!",
    "don't stop; well-known co-op",
    "",
  ];
  for (const sample of samples) {
    const segments = reading.bionicSegments(sample);
    ok(segments.map((segment) => segment.text).join("") === sample, `bionicSegments reconstructs: ${JSON.stringify(sample)}`);
    ok(Array.isArray(segments), "segments is array");
    ok(JSON.stringify(reading.bionicSegments(sample)) === JSON.stringify(segments), "bionicSegments deterministic");
  }
  const urlSegments = reading.bionicSegments("Open https://example.com/a/b?c=1 now");
  ok(urlSegments.some((s) => s.text.includes("https://example.com/a/b?c=1") && s.bold === false), "URL token stays inside a plain segment");
  ok(!urlSegments.some((s) => s.bold && /example|https/.test(s.text)), "no bold inside URL");
  ok(urlSegments.filter((s) => s.bold).map((s) => s.text).join("") === "Opn", "words around URL are still bionic (Open + now)");
  const numSegments = reading.bionicSegments("12345 !!! 😀😀");
  ok(numSegments.every((s) => s.bold === false), "numbers/punctuation/emoji have no bold segments");
  const latinBold = reading.bionicSegments("Reading").filter((s) => s.bold).map((s) => s.text).join("");
  ok(latinBold === "Rea", "single Latin word bold prefix");
  const cyrBold = reading.bionicSegments("Чтение").filter((s) => s.bold).map((s) => s.text).join("");
  ok(cyrBold === "Чте", "single Cyrillic word bold prefix");
  const accentBold = reading.bionicSegments("café").filter((s) => s.bold).map((s) => s.text).join("");
  ok(accentBold === "ca", "accented word bold prefix");
  const emptySegs = reading.bionicSegments("");
  ok(emptySegs.length === 0, "empty text has no segments");

  // 6. Inline splitting for code and markdown links (links/code stay non-bionic).
  const inline = reading.splitBionicInline("Use `npm run build` then see [the docs](https://example.com/docs) now");
  eq(inline.map((p) => p.kind), ["text", "code", "text", "link", "text"], "inline parts classify code and link");
  ok(inline[1].text === "npm run build" && inline[3].text === "the docs" && inline[3].href === "https://example.com/docs", "inline code/link content preserved");
  ok(inline.filter((p) => p.kind === "text").map((p) => p.text).join("") === "Use  then see  now", "inline text parts reconstruct surrounding text");
  eq(reading.splitBionicInline("plain text"), [{ kind: "text", text: "plain text" }], "plain inline text stays text");
  eq(reading.splitBionicInline(""), [], "empty inline text returns []");

  // 7. parseReadingBlocks: headings, paragraph, fenced code, lists, quotes, divider, inline cleanup.
  const markdown = [
    "# Title One",
    "",
    "First **bold** paragraph line",
    "continues here.",
    "",
    "## Section Two",
    "",
    "```ts",
    "const x = 1 < 2;",
    "console.log(x);",
    "```",
    "",
    "- first item",
    "- second `item`",
    "",
    "1. ordered one",
    "2. ordered two",
    "",
    "> quoted line",
    "> second quoted line",
    "",
    "---",
    "",
    "Final paragraph.",
  ].join("\n");
  const blocks = reading.parseReadingBlocks(markdown);
  eq(blocks.map((b) => b.kind), ["heading", "paragraph", "heading", "code", "list", "list", "quote", "divider", "paragraph"], "markdown blocks parsed in order");
  ok(blocks[0].level === 1 && blocks[0].text === "Title One", "h1 heading parsed");
  ok(blocks[1].text === "First bold paragraph line continues here.", "paragraph merged + emphasis markers stripped");
  ok(blocks[2].level === 2 && blocks[2].text === "Section Two", "h2 heading parsed");
  ok(blocks[3].language === "ts" && blocks[3].text === "const x = 1 < 2;\nconsole.log(x);", "fenced code block preserves raw code");
  ok(blocks[4].ordered === false && blocks[4].items[0] === "first item" && blocks[4].items[1] === "second `item`", "unordered list items preserve inline code");
  ok(blocks[5].ordered === true && blocks[5].items.length === 2, "ordered list parsed");
  ok(blocks[6].text === "quoted line\nsecond quoted line", "blockquote merged");
  ok(blocks[7].kind === "divider", "divider parsed");
  ok(blocks[8].text === "Final paragraph.", "trailing paragraph parsed");
  const deepHeading = reading.parseReadingBlocks("### H3\n\n#### H4\n\n###### H6");
  ok(deepHeading.every((b) => b.kind === "heading" && b.level <= 3), "heading levels clamp to 3");
  const tilde = reading.parseReadingBlocks("~~~python\nprint('hi')\n~~~");
  ok(tilde.length === 1 && tilde[0].kind === "code" && tilde[0].language === "python" && tilde[0].text === "print('hi')", "tilde fences parsed");

  // 8. buildReadingDocument: roles, skipped blocks, timestamps, cap messages/chars, no mutation.
  const rawMessages = [
    {
      key: "u1",
      role: "user",
      timestamp: 1000,
      content: [{ type: "text", text: "Hello **Pi**" }, { type: "image", data: "..." }],
    },
    {
      key: "a1",
      role: "assistant",
      timestamp: 2000,
      content: [
        { type: "thinking", thinking: "secret internal reasoning" },
        { type: "toolCall", id: "t1", name: "bash", arguments: { command: "ls" } },
        { type: "text", text: "## Reply\n\nHere is code:\n\n```js\nconsole.log(1)\n```" },
      ],
    },
    { key: "t1", role: "toolResult", timestamp: 2500, content: [{ type: "text", text: "tool output" }] },
    { key: "empty", role: "assistant", timestamp: 2600, content: [{ type: "thinking", thinking: "only thinking" }] },
    { key: "u2", role: "user", timestamp: 3000, content: [{ type: "text", text: "Second prompt" }] },
    { key: "a2", role: "assistant", timestamp: 4000, content: [{ type: "text", text: "Second reply" }] },
  ];
  const rawCopy = JSON.stringify(rawMessages);
  const doc = reading.buildReadingDocument(rawMessages);
  ok(JSON.stringify(rawMessages) === rawCopy, "buildReadingDocument does not mutate messages");
  eq(doc.messages.map((m) => m.key), ["u1", "a1", "u2", "a2"], "only user/assistant text messages included in order");
  ok(doc.skippedMessages === 2, "toolResult and thinking-only messages counted as skipped");
  ok(doc.messages[0].role === "user" && doc.messages[0].timestamp === 1000 && doc.messages[0].markdown === "Hello **Pi**", "user message timestamp + markdown preserved");
  ok(doc.messages[0].blocks.some((b) => b.kind === "paragraph" && b.text === "Hello Pi"), "user blocks cleaned");
  ok(doc.messages[1].role === "assistant" && doc.messages[1].timestamp === 2000, "assistant role/timestamp preserved");
  ok(!JSON.stringify(doc).includes("secret internal reasoning") && !JSON.stringify(doc).includes("tool output") && !JSON.stringify(doc).includes("toolCall"), "thinking/tool blocks never leak into reader doc");
  ok(doc.messages[1].blocks.some((b) => b.kind === "heading" && b.text === "Reply") && doc.messages[1].blocks.some((b) => b.kind === "code" && b.text === "console.log(1)"), "assistant markdown blocks extracted");
  ok(doc.totalChars === doc.messages.reduce((sum, m) => sum + m.markdown.length, 0), "totalChars matches messages");
  ok(doc.truncated === false, "no truncation for small doc");

  const cappedMessages = reading.buildReadingDocument(rawMessages, { maxMessages: 2 });
  eq(cappedMessages.messages.map((m) => m.key), ["u2", "a2"], "maxMessages keeps latest messages");
  ok(cappedMessages.truncated === true && cappedMessages.skippedMessages === 2, "maxMessages marks truncated and keeps skipped count");

  const longMessages = [0, 1, 2, 3, 4, 5].map((index) => ({
    key: `m${index}`,
    role: "assistant",
    timestamp: index,
    content: [{ type: "text", text: `message-${index}-` + "x".repeat(120) }],
  }));
  const cappedChars = reading.buildReadingDocument(longMessages, { maxChars: 200 });
  ok(cappedChars.totalChars === 200, "maxChars caps total chars");
  ok(cappedChars.truncated === true, "maxChars marks truncated");
  ok(cappedChars.messages.length === 2 && cappedChars.messages[cappedChars.messages.length - 1].key === "m5", "char cap keeps latest messages first");

  const tinyChar = reading.buildReadingDocument(
    [{ key: "only", role: "assistant", timestamp: 1, content: [{ type: "text", text: "x".repeat(500) }] }],
    { maxChars: 200 },
  );
  ok(tinyChar.totalChars === 200 && tinyChar.messages[0].markdown.length === 200 && tinyChar.truncated === true, "long message truncated to char budget");

  const stringContent = reading.buildReadingDocument([{ key: "s", role: "user", content: "plain string" }]);
  ok(stringContent.messages.length === 1 && stringContent.messages[0].blocks[0].text === "plain string" && stringContent.messages[0].timestamp === null, "string content accepted, timestamp null when absent");

  const emptyDoc = reading.buildReadingDocument(null);
  eq(emptyDoc, { messages: [], totalChars: 0, skippedMessages: 0, truncated: false }, "null messages -> empty doc");
  const fallbackKey = reading.buildReadingDocument([{ role: "user", content: "no key" }]);
  ok(fallbackKey.messages[0].key === "reading-message-0", "missing key gets deterministic fallback");

  await reading; // keep reference alive
  console.log(`READING_OK ${JSON.stringify({ checks })}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

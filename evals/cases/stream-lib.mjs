import { build } from "../../node_modules/esbuild/lib/main.js";
import { pathToFileURL } from "node:url";
await build({ entryPoints: ["src/lib/stream-markdown.ts"], bundle: true, format: "esm", outfile: "/tmp/stream-markdown-mod.mjs", platform: "node" });
await build({ entryPoints: ["src/lib/stream-block.ts"], bundle: true, format: "esm", outfile: "/tmp/stream-block-mod.mjs", platform: "node" });
const {
  splitMarkdownBlocks,
  STREAM_WORD_FADE_MS,
  createStreamWordTracker,
  commitStreamWordTracker,
  resetStreamWordTracker,
  transformStreamWords,
  segmentStreamText,
  segmentStreamTextTail,
} = await import(pathToFileURL("/tmp/stream-markdown-mod.mjs").href);
const { STREAM_BLOCK_INTERVAL_MS, STREAM_BLOCK_FADE_MS } = await import(pathToFileURL("/tmp/stream-block-mod.mjs").href);

let fail = 0;
const ok = (condition, message) => {
  if (!condition) {
    fail += 1;
    console.log("FAIL", message);
  }
};

// --- Markdown block splitter ------------------------------------------------
ok(splitMarkdownBlocks("").blocks.length === 0 && splitMarkdownBlocks("").tail === "", "empty source");
{
  const r = splitMarkdownBlocks("Hello **wor");
  ok(r.blocks.length === 0 && r.tail === "Hello **wor", "partial paragraph stays in tail");
}
{
  const r = splitMarkdownBlocks("First paragraph.\n\nSecond par");
  ok(r.blocks.length === 1 && r.blocks[0] === "First paragraph." && r.tail === "Second par", "completed paragraph + partial tail " + JSON.stringify(r));
}
{
  const r = splitMarkdownBlocks("# Title\n\nPara one.\n\nTail");
  ok(r.blocks.length === 2 && r.blocks[0] === "# Title" && r.blocks[1] === "Para one." && r.tail === "Tail", "multiple stable blocks " + JSON.stringify(r));
}
{
  const r = splitMarkdownBlocks("Before\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter");
  ok(r.blocks.length === 2 && r.blocks[0] === "Before" && r.blocks[1] === "```js\nconst a = 1;\n\nconst b = 2;\n```" && r.tail === "After", "fenced code stays one block " + JSON.stringify(r));
}
{
  const r = splitMarkdownBlocks("Intro\n\n```js\nconst x = 1;");
  ok(r.blocks.length === 1 && r.blocks[0] === "Intro" && r.tail === "```js\nconst x = 1;", "unclosed fence stays in tail " + JSON.stringify(r));
}
{
  const r = splitMarkdownBlocks("Intro\n\n- a\n- b\n\n- c\n\nAfter");
  ok(r.blocks.length === 2 && r.blocks[0] === "Intro" && r.blocks[1] === "- a\n- b\n\n- c" && r.tail === "After", "loose list stays together " + JSON.stringify(r));
}
{
  const r = splitMarkdownBlocks("Intro\n\n- a\n\n");
  ok(r.blocks.length === 1 && r.blocks[0] === "Intro" && r.tail.startsWith("- a"), "trailing blank keeps list tail " + JSON.stringify(r));
}
{
  const r = splitMarkdownBlocks("Para\n\n    indented code");
  ok(r.blocks.length === 1 && r.blocks[0] === "Para" && r.tail === "    indented code", "indented block split after paragraph " + JSON.stringify(r));
}
{
  const a = splitMarkdownBlocks("A\n\nB\n\nC");
  const b = splitMarkdownBlocks("A\n\nB\n\nC more");
  ok(a.blocks.length === 2 && b.blocks.length === 2 && a.blocks[0] === b.blocks[0] && a.blocks[1] === b.blocks[1] && a.tail === "C" && b.tail === "C more", "append keeps stable blocks identical");
}
{
  const source = "See [docs][d].\n\n[d]: https://example.com";
  const r = splitMarkdownBlocks(source);
  ok(r.blocks.length === 0 && r.tail === source, "reference definition after paragraph keeps whole source in one parse unit " + JSON.stringify(r));
}
{
  const source = "[d]: https://example.com\n\nSee [docs][d].\n\nTail";
  const r = splitMarkdownBlocks(source);
  ok(r.blocks.length === 0 && r.tail === source, "reference definition before reference keeps whole source in one parse unit " + JSON.stringify(r));
}
{
  const source = "Intro\n\n  [d]: https://example.com\n\nSee [docs][d].";
  const r = splitMarkdownBlocks(source);
  ok(r.blocks.length === 0 && r.tail === source, "indented reference definition disables block splitting " + JSON.stringify(r));
}
{
  const source = "Intro\n\n```\n[d]: https://example.com\n```\n\nAfter";
  const r = splitMarkdownBlocks(source);
  ok(r.blocks.length === 2 && r.blocks[0] === "Intro" && r.blocks[1] === "```\n[d]: https://example.com\n```" && r.tail === "After", "reference-like text inside a fence keeps normal splitting " + JSON.stringify(r));
}
{
  const source = "See [docs](https://example.com).\n\nNext para";
  const r = splitMarkdownBlocks(source);
  ok(r.blocks.length === 1 && r.blocks[0] === "See [docs](https://example.com)." && r.tail === "Next para", "inline links still split normally " + JSON.stringify(r));
}

// --- Block fade timing + word spans ----------------------------------------
ok(STREAM_BLOCK_INTERVAL_MS === 100, "blocks accumulate for ~0.1s");
ok(STREAM_BLOCK_FADE_MS === 500 && STREAM_WORD_FADE_MS === 500, "block fade lasts a graceful 500ms");
{
  const tracker = createStreamWordTracker();
  const makeTree = (text) => ({
    type: "root",
    children: [{ type: "element", tagName: "p", children: [{ type: "text", value: text }] }],
  });
  const wordSpans = (tree) => tree.children[0].children.filter((node) => node.type === "element" && node.tagName === "span");
  const newSpans = (tree) => wordSpans(tree).filter((span) => (span.properties?.className || []).includes("is-new"));

  let tree = makeTree("Hello world");
  transformStreamWords(tree, tracker, 0, 500);
  ok(wordSpans(tree).length === 2, "new prose is wrapped in word spans");
  ok(newSpans(tree).length === 2, "all fresh words start with is-new");
  ok(wordSpans(tree).every((span) => !span.properties.style), "block words fade together without per-word stagger");
  ok(tracker.nextChars === 11, "visible offset tracks prose text: " + tracker.nextChars);
  commitStreamWordTracker(tracker);

  tree = makeTree("Hello world");
  transformStreamWords(tree, tracker, 100, 500);
  ok(newSpans(tree).length === 2, "in-flight fade keeps is-new on unchanged words");
  ok(wordSpans(tree).every((span) => !span.properties.style), "in-flight block keeps synchronized fade");
  commitStreamWordTracker(tracker);

  tree = makeTree("Hello world again");
  transformStreamWords(tree, tracker, 150, 500);
  ok(newSpans(tree).length === 3, "appended word fades while in-flight words finish");
  commitStreamWordTracker(tracker);

  tree = makeTree("Hello world again");
  transformStreamWords(tree, tracker, 1200, 500);
  ok(newSpans(tree).length === 0, "old words settle without is-new (no re-animation)");
  commitStreamWordTracker(tracker);

  tree = makeTree("Hello world again more");
  transformStreamWords(tree, tracker, 1300, 500);
  ok(newSpans(tree).length === 1, "only the newly appended word gets is-new: " + newSpans(tree).length);
  commitStreamWordTracker(tracker);

  resetStreamWordTracker(tracker);
  ok(tracker.committedChars === 0 && tracker.active.size === 0, "reset clears tracker baseline");
}
{
  const tracker = createStreamWordTracker();
  const tree = {
    type: "root",
    children: [
      { type: "element", tagName: "p", children: [{ type: "text", value: "Before code" }] },
      {
        type: "element",
        tagName: "pre",
        children: [{ type: "element", tagName: "code", children: [{ type: "text", value: "const x = 1;" }] }],
      },
      { type: "element", tagName: "p", children: [{ type: "text", value: "after" }] },
    ],
  };
  transformStreamWords(tree, tracker, 0, 500);
  const codeNode = tree.children[1];
  ok(codeNode.tagName === "pre" && !JSON.stringify(codeNode).includes("stream-word"), "fenced/inline code is never wrapped");
  ok(tree.children[0].children.some((node) => node.tagName === "span"), "prose before code wraps");
  ok(tree.children[2].children.some((node) => node.tagName === "span"), "prose after code wraps");
  ok(tracker.nextChars === "Before code".length + "const x = 1;".length + "after".length, "skipped code still advances visible offset");
  commitStreamWordTracker(tracker);
}

{
  // Plain-text segmenter for reasoning/thinking uses the same block fade.
  const tracker = createStreamWordTracker();
  let segments = segmentStreamText("Think step one", tracker, 0, 500);
  ok(segments.filter((seg) => seg.isWord).length === 3 && segments.filter((seg) => seg.isWord).every((seg) => seg.isNew), "plain thinking words all start fading with the block");
  ok(segments.every((seg) => !seg.isWord || !("style" in seg)), "plain thinking words share one fade without stagger");
  commitStreamWordTracker(tracker);
  segments = segmentStreamText("Think step one two", tracker, 300, 500);
  ok(segments.filter((seg) => seg.isWord && seg.isNew).length === 4, "in-flight thinking block stays marked while the next block joins");
  commitStreamWordTracker(tracker);
  segments = segmentStreamText("Think step one two", tracker, 1300, 500);
  ok(segments.filter((seg) => seg.isWord && seg.isNew).length === 0, "old thinking words settle without replaying the fade");
  commitStreamWordTracker(tracker);
  segments = segmentStreamText("Think step one two three", tracker, 1400, 500);
  const freshWords = segments.filter((seg) => seg.isWord && seg.isNew);
  ok(freshWords.length === 1 && freshWords[0].text === "three", "only newly revealed thinking words fade in: " + JSON.stringify(freshWords));
  commitStreamWordTracker(tracker);
}

{
  // Growing Markdown tail with wrapOld=false renders settled words as plain text.
  const tracker = createStreamWordTracker();
  const makeTree = (text) => ({
    type: "root",
    children: [{ type: "element", tagName: "p", children: [{ type: "text", value: text }] }],
  });
  const spans = (tree) => tree.children[0].children.filter((node) => node.type === "element" && node.tagName === "span");
  let tree = makeTree("Hello world");
  transformStreamWords(tree, tracker, 0, 500, false);
  ok(spans(tree).length === 2, "tail wraps fresh words in spans");
  commitStreamWordTracker(tracker);
  tree = makeTree("Hello world again");
  transformStreamWords(tree, tracker, 600, 500, false);
  ok(spans(tree).length === 1 && spans(tree)[0].children[0].value === "again", "tail re-wraps only the fading suffix");
  const oldText = tree.children[0].children.filter((node) => node.type === "text").map((node) => node.value).join("");
  ok(oldText === "Hello world ", "tail keeps the committed prefix as plain text: " + JSON.stringify(oldText));
  commitStreamWordTracker(tracker);
}

{
  // Plain-text tail segmenter returns a stable plain prefix and offsets the fading suffix.
  const tracker = createStreamWordTracker();
  let tail = segmentStreamTextTail("Think step one", tracker, 0, 500);
  ok(
    tail.prefix === "" && tail.segments.filter((seg) => seg.isWord && seg.isNew).length === 3,
    "reasoning tail starts with the full fading block",
  );
  commitStreamWordTracker(tracker);
  tail = segmentStreamTextTail("Think step one two", tracker, 300, 500);
  ok(
    tail.prefix === "" && tail.segments.filter((seg) => seg.isWord && seg.isNew).length === 4,
    "reasoning tail keeps in-flight words fading together",
  );
  commitStreamWordTracker(tracker);
  tail = segmentStreamTextTail("Think step one two three", tracker, 1400, 500);
  const fresh = tail.segments.filter((seg) => seg.isWord && seg.isNew);
  const expectedPrefix = "Think step one two";
  ok(
    tail.prefix === expectedPrefix &&
      fresh.length === 1 &&
      fresh[0].text === "three" &&
      fresh[0].start === expectedPrefix.length + 1,
    "reasoning tail emits plain committed prefix and offsets only the new suffix: " + JSON.stringify({ prefix: tail.prefix, fresh }),
  );
  commitStreamWordTracker(tracker);
}

console.log(fail ? `FAILED ${fail}` : "STREAM_LIB_OK");
process.exit(fail ? 1 : 0);

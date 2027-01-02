import http from "node:http";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  artifactPath,
  createReporter,
  findFreePort,
  launchElectron,
  makeTempEnv,
  sleep,
  startMockProvider,
  typeIntoComposer,
  waitFor,
  waitReady,
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

const { ok, finish, failures } = createReporter("rich-media");
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAAB4CAIAAABD1OhwAAAEqUlEQVR42u3dy07UUByA8X+N6BPoCwALQRFdKJp4YQMk6kJN0I3cFC9LFZ9C0KUCiqILlURYqAnDRkQj6MIgOrhgeAF9AsGkLjrtdJhBTntOaZ1+v8Q4LXOh08/jgZlprQ/PbFtsEbElz7byF/N/WXbhSyIitm0VLYrlu61z0V2zZlHEvSvLva3zp2SxcNvCGt+3oXSFwkbZImIpbWPh+4xqG90rWL47L9lq5Sch2m1UfxK8jYpiG4vy22AbZYsAFYSgQdAAQQMEDRA0CBogaICgAYIGCBoEDRA0QNAAQQMEDYIGCBogaMCsrZHe+/6W7TzFKHV3aTGie7ai+JBsY+s29hlU3Mktmv2QrOGg97ZWsZMQ1EAum8SgS2v+MvXbeRgOY8BhDPwbdb22rrTpBAXdUJzy/NQKx+UgaJVtvFFTVHb/cjb+43KsrTmzwv+hUJ9D+xf7qusT9FuOr5lVu/CPBwgwgb5ZU2/k3nRH6Ia2Kq9m9g00sxaRvurdsQXd0LaVPQHjbmk0beaVQoZn6Ot3B+l4Rug97vC8QM0w1fRyVnOQ5r0cqCgEDYL2zzcmmW/A7Kzju86sgxEajNAAQQMEDRA0CBogaICgAYIGCBppFOcbms9eaSpdOTY0G8VjdXUdK105MjpNAQRtwJkrB9f7UvvlQyIyNmws687uo+t9qafzuIg8JGumHFo1Xz244XXaew9FXbPnYudxOiDoCGt2nOs9rPlYHQo155vuaCYFphyBnVau2Wv6xfDHqGt2XOpofvDkbYgHOtW0Mz253PuxxAjt1XwgxK3CjdMd3UdC3OpS8HH6ZNOOVI1/13bVEnTFSlvN/0XTmxR0uOHZcT7gIH2h50jox+pVHqRPpLLm5DfNCI2KQtAgaICgAYJOrjdzv1K77Un+bTRBh/c6lU0n/LWVTQp64v7n0Ld9HvDFwqcj70M/1nDAFwvT1nTyXynkeLi6Xs39FEnLKSmYQ+sO0uHey/HkUZhBOtx7OZDeOfTE/U+bULPb9Aw1E3TkxpWb1qk5aNMPqZmgI23a1CdWRhWa5hMrlSSeHwrHBz/ZImfLfRBrbGjW7A8fo49mbJGucm+PHhmd5qRdBG3My8E5KXvizQg8fvyu7G8AwJQDIGiAoAGCBkEDBA0QNEDQAEGDoAGCBggaIGiAoEHQAEEDBA0QNEDQIGiAoAGCBuIO+tvkH+dCQ1sVTyIM6qve7Vy4vfydERqM0ABBF806Wpl1wNR8o15nvmFshN5L09CvuaY+5inHgjtIAwaFHp4NjNALk6sM0tB30x2e+zVqFrNHH3Wans+ssHsQIuWYfygsDNKZVf9iY+s2dhIU3aip8y/2L2c179DMCP01s+qfdTS25Jv+MvWbfYZS12vr1qwZyGW9c3/psD48s21ROh2Yu+ZfpwNjJo0QBnJZWf/UdUX5bXDqOtNH8Hcm0Mw6oOhObtE2etaGSE5JMT+14nyP+1ooG2XcXVo0MsHYpKA9+Tm06llWA51ENeazrHpr1ixW9plk13sSvI1S38aI8F4OVBSCBkEDBA0QNEDQIGiAoAGCBggaIGgQNEDQAEEDBA0QNAgaIGggAf4C3BJgiz7WDTUAAAAASUVORK5CYII=";
const PNG = Buffer.from(PNG_B64, "base64");

const requests = [];
let streamRelease = null;
const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  requests.push(url.pathname);
  if (url.pathname === "/cached.png") {
    res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
    res.end(PNG);
    return;
  }
  if (url.pathname === "/redirect.png") {
    res.writeHead(302, { location: "/redirected.png" });
    res.end();
    return;
  }
  if (url.pathname === "/redirected.png") {
    res.writeHead(200, { "content-type": "image/png" });
    res.end(PNG);
    return;
  }
  if (url.pathname === "/remote.svg") {
    res.writeHead(200, { "content-type": "image/svg+xml" });
    res.end("<svg xmlns='http://www.w3.org/2000/svg'><rect width='10' height='10'/></svg>");
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("missing");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

const temp = makeTempEnv("pi-nook-rich-");
const logs = [];
let app;
let mock;

function buildRichMarkdown() {
  return [
    "# Rich media check",
    "",
    `Remote cached: ![Remote banner](${base}/cached.png)`,
    "",
    `Again: ![Remote banner again](${base}/cached.png)`,
    "",
    `Redirected: ![Redirected image](${base}/redirect.png)`,
    "",
    "Local: ![Local banner](assets/local.png)",
    "",
    `Inline: ![Inline data](data:image/png;base64,${PNG_B64})`,
    "",
    "Blocked script: ![Blocked script](javascript:alert(1))",
    "",
    "Blocked escape: ![Blocked escape](../secret.png)",
    "",
    "Blocked file: ![Blocked file](file:///etc/passwd)",
    "",
    `Blocked svg: ![Blocked svg](${base}/remote.svg)`,
    "",
    "Missing local: ![Missing file](assets/missing.png)",
    "",
    "```mermaid",
    "flowchart LR",
    "  A[Ask] --> B[Plan]",
    "  B --> C[Build]",
    "```",
    "",
    "```mermaid",
    "sequenceDiagram",
    "  participant U as User",
    "  participant N as Nook",
    "  U->>N: Show diagram",
    "  N-->>U: Render SVG",
    "```",
    "",
    "```mermaid",
    "not valid mermaid ???",
    "```",
  ].join("\n");
}

function buildStreamMarkdown() {
  return ["Streaming check:", "", "```mermaid", "flowchart TD", "  S[Start] --> E[End]", "```"].join("\n");
}

function makeWavBuffer() {
  const sampleRate = 8000;
  const samples = 4000;
  const dataSize = samples;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate, 28);
  buffer.writeUInt16LE(1, 32);
  buffer.writeUInt16LE(8, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);
  for (let index = 0; index < samples; index++) buffer[44 + index] = 128;
  return buffer;
}

try {
  mkdirSync(path.join(temp.workspace, "assets"), { recursive: true });
  writeFileSync(path.join(temp.workspace, "assets", "local.png"), PNG);
  writeFileSync(path.join(temp.workspace, "README.md"), "# rich media\n");
  const reportBytes = Buffer.from("%PDF-1.4\n% Pi Nook attachment fixture\n");
  const wavBytes = makeWavBuffer();
  writeFileSync(path.join(temp.workspace, "report.pdf"), reportBytes);
  writeFileSync(path.join(temp.workspace, "tone.wav"), wavBytes);
  writeMockModelFiles(temp.agentDir, "http://127.0.0.1:9/v1");
  const session = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    turns: [{ text: "preload", replyText: "Preloaded turn" }],
  });
  // Append an assistant message with a native image content block to verify MessageItem rendering.
  const rawLines = readFileSync(session.file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const lastId = rawLines[rawLines.length - 1]?.id;
  const now = Date.now();
  const imageLine = {
    type: "message",
    id: "e90",
    parentId: lastId,
    timestamp: new Date(now).toISOString(),
    message: {
      role: "assistant",
      model: "mock-model",
      provider: "mock",
      api: "openai-completions",
      stopReason: "stop",
      timestamp: now,
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      content: [
        { type: "text", text: "Preloaded assistant image:" },
        { type: "image", data: PNG_B64, mimeType: "image/png" },
      ],
    },
  };
  appendFileSync(session.file, JSON.stringify(imageLine) + "\n");
  // Append settled attach_file tool calls + results to verify file cards and the inline audio player.
  const attachmentUsage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const attachAssistantLine = {
    type: "message",
    id: "e91",
    parentId: "e90",
    timestamp: new Date(now + 1).toISOString(),
    message: {
      role: "assistant",
      model: "mock-model",
      provider: "mock",
      api: "openai-completions",
      stopReason: "toolUse",
      timestamp: now + 1,
      usage: attachmentUsage,
      content: [
        { type: "text", text: "Preloaded attachments:" },
        { type: "toolCall", id: "call_attach_file", name: "attach_file", arguments: { path: "report.pdf", title: "Quarterly report" } },
        { type: "toolCall", id: "call_attach_audio", name: "attach_file", arguments: { path: "tone.wav" } },
      ],
    },
  };
  const attachFileResultLine = {
    type: "message",
    id: "e92",
    parentId: "e91",
    timestamp: new Date(now + 2).toISOString(),
    message: {
      role: "toolResult",
      toolCallId: "call_attach_file",
      toolName: "attach_file",
      isError: false,
      timestamp: now + 2,
      content: [{ type: "text", text: "Attached report.pdf (file) as a Pi Nook attachment." }],
      details: { attachment: { path: "report.pdf", name: "report.pdf", title: "Quarterly report", mimeType: "application/pdf", size: reportBytes.length, kind: "file" } },
    },
  };
  const attachAudioResultLine = {
    type: "message",
    id: "e93",
    parentId: "e92",
    timestamp: new Date(now + 3).toISOString(),
    message: {
      role: "toolResult",
      toolCallId: "call_attach_audio",
      toolName: "attach_file",
      isError: false,
      timestamp: now + 3,
      content: [{ type: "text", text: "Attached tone.wav (audio) as a Pi Nook attachment." }],
      details: { attachment: { path: "tone.wav", name: "tone.wav", title: "", mimeType: "audio/wav", size: wavBytes.length, kind: "audio" } },
    },
  };
  for (const line of [attachAssistantLine, attachFileResultLine, attachAudioResultLine]) appendFileSync(session.file, JSON.stringify(line) + "\n");
  writePrefs(temp.xdg, { sessionPath: session.file, workspace: temp.workspace });

  mock = await startMockProvider(({ res, payload, record, helpers }) => {
    if (String(record.lastUserText).includes("STREAM_MERMAID")) {
      helpers.startStream(res);
      res.write(helpers.chunk(payload, { role: "assistant", content: "" }));
      res.write(helpers.chunk(payload, { content: buildStreamMarkdown() }));
      let released = false;
      streamRelease = () => {
        if (released || res.writableEnded || res.destroyed) return;
        released = true;
        res.write(helpers.chunk(payload, {}, "stop", { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }));
        setTimeout(() => {
          if (!res.destroyed && !res.writableEnded) {
            res.write("data: [DONE]\n\n");
            res.end();
          }
        }, 20);
      };
      return;
    }
    helpers.sendText(res, payload, buildRichMarkdown(), { delayMs: 10 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);

  app = await launchElectron({
    env: { ...temp.env, PI_NOOK_MEDIA_ALLOW_PRIVATE: "1" },
    cdpPort: await findFreePort(),
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app);
  await sleep(500);

  // Preloaded native assistant image block.
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant .md-image[data-image-state="ready"] img[alt="Assistant image"]').length > 0`), 12000);
  const preloaded = await app.evaluate(`(async () => {
    const img = document.querySelector('.message-assistant .md-image[data-image-state="ready"] img[alt="Assistant image"]');
    if (img) { try { await img.decode(); } catch {} }
    return { exists: Boolean(img), w: img?.naturalWidth || 0, caption: img?.closest('.md-image')?.querySelector('figcaption')?.textContent || '' };
  })()`);
  ok(preloaded.exists && preloaded.w > 0, "assistant image block renders as a decoded image: " + JSON.stringify(preloaded));
  ok(preloaded.caption === "Assistant image", "assistant image has caption");

  // Preloaded attach_file tool calls render as FileAttachmentCards (+ inline audio player).
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const fileCard = document.querySelector('.message-assistant .md-file-card[data-file-kind="pdf"]');
        const audioCard = document.querySelector('.message-assistant .md-file-card[data-file-kind="audio"]');
        const audio = audioCard?.querySelector('audio.md-audio-player');
        return Boolean(fileCard) && fileCard.dataset.fileState === 'done' && Boolean(audioCard) && audioCard.dataset.fileState === 'done' && Boolean(audio) && (audio.getAttribute('src') || '').startsWith('blob:');
      })()`),
    15000,
    120,
  );
  await sleep(300);
  const attachments = await app.evaluate(`(() => {
    const cards = [...document.querySelectorAll('.message-assistant .md-file-card')].map((card) => {
      const audio = card.querySelector('audio.md-audio-player');
      return {
        kind: card.dataset.fileKind || '',
        state: card.dataset.fileState || '',
        path: card.dataset.filePath || '',
        name: card.dataset.fileName || '',
        nameText: card.querySelector('.md-file-name')?.textContent || '',
        meta: card.querySelector('.md-file-meta')?.textContent || '',
        caption: card.querySelector('.md-file-caption')?.textContent || '',
        openLabel: card.querySelector('.md-file-open')?.getAttribute('aria-label') || '',
        openTitle: card.querySelector('.md-file-open')?.getAttribute('title') || '',
        openDisabled: Boolean(card.querySelector('.md-file-open')?.disabled),
        audio: audio ? {
          controls: audio.controls,
          preload: audio.getAttribute('preload') || '',
          srcPrefix: (audio.getAttribute('src') || '').slice(0, 5),
          error: Boolean(card.querySelector('.md-audio-error')),
          loading: Boolean(card.querySelector('.md-audio-loading')),
        } : null,
      };
    });
    return { cards };
  })()`);
  console.log("ATTACH_INFO", JSON.stringify(attachments));
  const pdfCard = attachments.cards.find((card) => card.kind === "pdf");
  const audioCard = attachments.cards.find((card) => card.kind === "audio");
  ok(Boolean(pdfCard) && pdfCard.state === "done" && pdfCard.path === "report.pdf" && pdfCard.name === "report.pdf", "attach_file PDF renders a file card: " + JSON.stringify(pdfCard));
  ok(pdfCard?.nameText === "report.pdf" && /PDF/.test(pdfCard?.meta || "") && pdfCard?.caption === "Quarterly report", "PDF card shows name, kind meta and title caption");
  ok(pdfCard?.openLabel === "Open file: report.pdf" && pdfCard?.openTitle === "Open report.pdf" && pdfCard?.openDisabled === false, "PDF card has an accessible open button");
  ok(Boolean(audioCard) && audioCard.state === "done" && audioCard.path === "tone.wav" && audioCard.name === "tone.wav", "attach_file WAV renders an audio card: " + JSON.stringify(audioCard));
  ok(audioCard?.nameText === "tone.wav" && /AUDIO/.test(audioCard?.meta || ""), "audio card shows name and AUDIO meta");
  ok(audioCard?.audio?.controls === true && audioCard?.audio?.preload === "metadata" && audioCard?.audio?.srcPrefix === "blob:", "audio card renders native <audio controls> with blob URL");
  ok(audioCard?.audio?.error === false && audioCard?.audio?.loading === false, "audio loads without error or stuck loading state");
  ok(pdfCard?.audio === null, "non-audio card has no audio player");

  // Send the rich-markdown prompt.
  await typeIntoComposer(app, "show rich media");
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const rows = document.querySelectorAll('.message-assistant');
        const last = rows[rows.length - 1];
        if (!last) return false;
        const images = [...last.querySelectorAll('.md-image')].map((el) => el.dataset.imageState);
        const mermaids = [...last.querySelectorAll('.mermaid-block')].map((el) => el.dataset.mermaidState);
        return images.filter((s) => s === "ready").length >= 5 && images.filter((s) => s === "error").length >= 2 && images.filter((s) => s === "blocked").length >= 3 && mermaids.filter((s) => s === "ready").length === 2 && mermaids.filter((s) => s === "error").length === 1;
      })()`),
    30000,
    200,
  );
  await waitReady(app);
  await sleep(400);

  const info = await app.evaluate(`(async () => {
    const rows = document.querySelectorAll('.message-assistant');
    const last = rows[rows.length - 1];
    const images = [...last.querySelectorAll('.md-image')].map((el) => ({
      state: el.dataset.imageState,
      caption: el.querySelector('figcaption')?.textContent || el.querySelector('.md-image-error-title')?.textContent || '',
      reason: el.querySelector('.md-image-error-reason')?.textContent || '',
      src: el.querySelector('img')?.getAttribute('src')?.slice(0, 30) || '',
    }));
    const imgs = [...last.querySelectorAll('.md-image[data-image-state="ready"] img')];
    await Promise.all(imgs.map(async (img) => { try { await img.decode(); } catch {} }));
    return {
      images,
      widths: imgs.map((img) => img.naturalWidth),
      mermaids: [...last.querySelectorAll('.mermaid-block')].map((el) => ({
        state: el.dataset.mermaidState,
        svg: Boolean(el.querySelector('.mermaid-canvas svg')),
        text: (el.querySelector('.mermaid-canvas')?.textContent || '').replace(/\\s+/g, ' ').trim(),
        fallback: el.querySelector('.mermaid-fallback code')?.textContent || '',
        error: el.querySelector('.mermaid-error-text')?.textContent || '',
        expand: el.querySelector('[aria-label="Expand diagram"]')?.disabled,
      })),
      readySvgs: last.querySelectorAll('.mermaid-canvas svg').length,
    };
  })()`);
  console.log("RICH_INFO", JSON.stringify({ ...info, images: info.images.length, mermaids: info.mermaids.map((m) => m.state) }));
  ok(info.images.filter((i) => i.state === "ready").length === 5, "5 loaded images in the rich message");
  ok(info.widths.length === 5 && info.widths.every((w) => w > 0), "all loaded images decoded: " + JSON.stringify(info.widths));
  const captions = info.images.map((i) => i.caption);
  ok(captions.includes("Remote banner") && captions.includes("Local banner") && captions.includes("Inline data"), "image captions include remote/local/inline");
  const blocked = info.images.filter((i) => i.state === "blocked");
  ok(blocked.length >= 3, "unsafe image sources are blocked: " + JSON.stringify(blocked.map((b) => b.caption + ':' + b.reason)));
  ok(blocked.some((b) => /escape/i.test(b.caption) && /escapes/i.test(b.reason)), "path traversal blocked with reason");
  ok(blocked.some((b) => /file/i.test(b.caption) && /file URLs/i.test(b.reason)), "file URL blocked with reason");
  const errors = info.images.filter((i) => i.state === "error");
  ok(errors.length === 2, "remote SVG and missing local image show errors");
  ok(errors.some((e) => /Remote SVG|Blocked svg/i.test(e.caption) && /content type/i.test(e.reason)), "SVG remote image error includes content type reason");
  ok(errors.some((e) => /Missing file/i.test(e.caption) && /not found/i.test(e.reason)), "missing local image error includes file error");
  // Server request cache checks: duplicate URL fetched once; redirect resolved once.
  const countCached = requests.filter((p) => p === "/cached.png").length;
  const countRedirect = requests.filter((p) => p === "/redirect.png").length;
  const countRedirected = requests.filter((p) => p === "/redirected.png").length;
  ok(countCached === 1, "duplicate remote image served from LRU cache (requests=" + countCached + ")");
  ok(countRedirect === 1 && countRedirected === 1, "remote redirect fetched once");

  const readyMermaids = info.mermaids.filter((m) => m.state === "ready");
  ok(readyMermaids.length === 2 && info.readySvgs === 2, "two Mermaid diagrams render SVGs");
  ok(readyMermaids.every((m) => m.svg && m.expand === false), "Mermaid SVGs exist and Expand is enabled");
  ok(readyMermaids[0].text.includes("Ask") && readyMermaids[0].text.includes("Plan") && readyMermaids[0].text.includes("Build"), "flowchart labels rendered: " + readyMermaids[0].text.slice(0, 120));
  ok(readyMermaids[1].text.includes("User") && readyMermaids[1].text.includes("Nook"), "sequence diagram labels rendered: " + readyMermaids[1].text.slice(0, 120));
  const bad = info.mermaids.find((m) => m.state === "error");
  ok(Boolean(bad) && /not valid mermaid/.test(bad.fallback) && /Could not render|Parse error|No diagram type|Error/i.test(bad.error), "invalid Mermaid falls back to code + error");
  ok(bad && !bad.svg, "invalid Mermaid has no SVG");

  // Copy Mermaid source.
  await app.evaluate(`(() => {
    window.__nookClipboard = [];
    try {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { window.__nookClipboard.push(text); } }, configurable: true });
    } catch {}
  })()`);
  await app.evaluate(`(() => {
    const rows = document.querySelectorAll('.message-assistant');
    const last = rows[rows.length - 1];
    const block = last.querySelector('.mermaid-block[data-mermaid-state="ready"]');
    block?.querySelector('.mermaid-action')?.click();
  })()`);
  await waitFor(() => app.evaluate(`window.__nookClipboard?.length >= 1`), 3000);
  const copied = await app.evaluate(`({ clip: window.__nookClipboard[0] || '', text: [...document.querySelectorAll('.message-assistant')].pop()?.querySelector('.mermaid-block[data-mermaid-state="ready"] .mermaid-action')?.textContent || '' })`);
  ok(copied.clip.includes("flowchart LR") && copied.clip.includes("A[Ask]"), "copy Mermaid copies source");
  ok(/Copied/i.test(copied.text), "copy button shows Copied state");

  // Expand Mermaid into lightbox and close with Escape.
  await app.evaluate(`(() => {
    const rows = document.querySelectorAll('.message-assistant');
    const last = rows[rows.length - 1];
    last.querySelector('.mermaid-block[data-mermaid-state="ready"] [aria-label="Expand diagram"]')?.click();
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-media-lightbox] .mermaid-canvas-expanded svg'))`), 5000);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('[data-media-lightbox]')`), 3000);

  // Expand image into lightbox and close with Escape.
  await app.evaluate(`(() => {
    const rows = document.querySelectorAll('.message-assistant');
    const last = rows[rows.length - 1];
    const figure = [...last.querySelectorAll('.md-image[data-image-state="ready"]')].find((el) => (el.querySelector('figcaption')?.textContent || '') === 'Local banner');
    figure?.querySelector('.md-image-button')?.click();
  })()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-media-lightbox] .media-lightbox-image'))`), 5000);
  const lightbox = await app.evaluate(`(() => ({ src: document.querySelector('[data-media-lightbox] .media-lightbox-image')?.getAttribute('src')?.slice(0, 22) || '', title: document.querySelector('[data-media-lightbox] .media-lightbox-title')?.textContent || '' }))()`);
  ok(lightbox.src.startsWith("data:image/png;base64,") && lightbox.title === "Local banner", "image lightbox shows local image");
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('[data-media-lightbox]')`), 3000);

  // Streaming: Mermaid must remain pending until streaming finishes, then render.
  await typeIntoComposer(app, "STREAM_MERMAID");
  await app.key("Enter", "Enter", 13, "\r");
  const pending = await waitFor(
    () =>
      app.evaluate(`(() => {
        const last = [...document.querySelectorAll('.message-assistant')].pop();
        if (!last) return null;
        const block = last.querySelector('.mermaid-block');
        if (!block || block.dataset.mermaidState !== 'pending') return null;
        return { state: block.dataset.mermaidState, svg: last.querySelectorAll('.mermaid-canvas svg').length, code: block.querySelector('.mermaid-streaming-code')?.textContent || '' };
      })()`),
    12000,
    80,
  );
  ok(pending.state === "pending" && pending.svg === 0 && pending.code.includes("flowchart TD"), "Mermaid waits while response is streaming");
  await sleep(250);
  const stillPending = await app.evaluate(`(() => {
    const last = [...document.querySelectorAll('.message-assistant')].pop();
    const block = last?.querySelector('.mermaid-block');
    return { state: block?.dataset.mermaidState || '', svg: last?.querySelectorAll('.mermaid-canvas svg').length || 0 };
  })()`);
  ok(stillPending.state === "pending" && stillPending.svg === 0, "no Mermaid SVG appears before streaming completes");
  streamRelease?.();
  await waitReady(app);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const last = [...document.querySelectorAll('.message-assistant')].pop();
        const block = last?.querySelector('.mermaid-block');
        return block?.dataset.mermaidState === 'ready' && Boolean(block.querySelector('.mermaid-canvas svg'));
      })()`),
    15000,
    120,
  );
  const streamed = await app.evaluate(`(() => {
    const last = [...document.querySelectorAll('.message-assistant')].pop();
    const block = last?.querySelector('.mermaid-block');
    return { state: block?.dataset.mermaidState || '', text: (block?.querySelector('.mermaid-canvas')?.textContent || '').replace(/\\s+/g, ' ').trim(), svg: Boolean(block?.querySelector('.mermaid-canvas svg')) };
  })()`);
  ok(streamed.state === "ready" && streamed.svg && streamed.text.includes("Start") && streamed.text.includes("End"), "Mermaid renders after streaming completes: " + JSON.stringify(streamed));

  // Screenshot the rich message.
  await app.evaluate(`(() => {
    const rows = document.querySelectorAll('.message-assistant');
    const target = rows[rows.length - 2] || rows[rows.length - 1];
    target?.scrollIntoView({ block: 'start' });
  })()`);
  await sleep(350);
  const shot = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(artifactPath("rich-media.png"), Buffer.from(shot.data, "base64"));

  const consoleErrors = app.consoleEvents.filter((entry) => entry.type === "error" || entry.type === "exception" || entry.type === "log-error");
  console.log("CONSOLE", JSON.stringify(consoleErrors.slice(0, 5)));
  ok(consoleErrors.length === 0, "no renderer errors during rich media flow");
  console.log(failures.length === 0 ? "RICH_MEDIA_OK" : "RICH_MEDIA_FAILED=" + failures.length);
} catch (error) {
  console.log("TEST_ERROR", error?.stack || String(error));
  console.log("LOGS_TAIL", logs.join("").slice(-2500));
  ok(false, "unexpected error: " + (error?.message || String(error)));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    mock?.server?.closeAllConnections?.();
    await mock?.close();
  } catch {}
  try {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  } catch {}
  temp.cleanup();
  finish();
  process.exit(process.exitCode || 0);
}

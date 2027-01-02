/**
 * streaming-ui — block reveal for both answer text and reasoning: buffer
 * streamed words and flush accumulated blocks roughly every 0.1s, each fading
 * slowly (1000ms) as a single unit from transparent to the text colour, then
 * settle cleanly to plain DOM with zero animation wrappers.
 */
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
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

const { ok, finish, failures } = createReporter("streaming-ui");
const temp = makeTempEnv("pi-nook-streaming-");
const logs = [];
let mock;
let app;

const ANSWER_PIECES = [
  "# Block Stream\n\n",
  ...Array.from({ length: 22 }, (_, i) => `Piece ${i + 1} rides the slow block fade together with its neighbours. `),
];
// Add paragraph boundaries so the test also crosses Markdown blocks.
ANSWER_PIECES[8] += "\n\n- item one\n- item two\n\n";
const ANSWER_FINAL = "\n\n```js\nconst blockReveal = true;\n```\n\nFINAL_STREAM_MARKER";
const ANSWER_FULL = ANSWER_PIECES.join("") + ANSWER_FINAL;
const ANSWER_FULL_LENGTH = ANSWER_FULL.length;
const FIRST_BLOCK_MIN = ANSWER_PIECES[0].length + ANSWER_PIECES[1].length - 5;

const THINK_PIECES = [
  "Reasoning block one weighs the options carefully and calmly. ".repeat(1),
  ...Array.from({ length: 15 }, (_, i) => `Reasoning piece ${i + 2} joins the slow reasoning fade. `),
];
THINK_PIECES[7] += "THINK_3_MARKER ";
const THINK_FULL = THINK_PIECES.join("");
const FINAL_THINK_TEXT = "FINAL_THINK_TEXT after reasoning.";

try {
  mock = await startMockProvider(({ res, payload, record, helpers }) => {
    const last = String(record.lastUserText || "");
    if (last.includes("THINK_BLOCK_TEST")) {
      helpers.startStream(res);
      res.write(helpers.chunk(payload, { role: "assistant", content: "" }));
      let index = 0;
      const timer = setInterval(() => {
        if (res.destroyed || res.writableEnded) {
          clearInterval(timer);
          return;
        }
        if (index < THINK_PIECES.length) {
          res.write(helpers.chunk(payload, { reasoning_content: THINK_PIECES[index] }));
          index += 1;
          return;
        }
        clearInterval(timer);
        setTimeout(() => {
          if (res.destroyed || res.writableEnded) return;
          res.write(helpers.chunk(payload, { content: FINAL_THINK_TEXT }));
          res.write(helpers.chunk(payload, {}, "stop", { prompt_tokens: 200, completion_tokens: 150, total_tokens: 350 }));
          setTimeout(() => {
            if (!res.destroyed && !res.writableEnded) {
              res.write("data: [DONE]\n\n");
              res.end();
            }
          }, 30);
        }, 600);
      }, 45);
      res.on("close", () => clearInterval(timer));
      return;
    }
    if (last.includes("REF_LINK_TEST")) {
      helpers.startStream(res);
      res.write(helpers.chunk(payload, { role: "assistant", content: "" }));
      res.write(helpers.chunk(payload, { content: "See [docs][d].\n\n" }));
      setTimeout(() => {
        if (res.destroyed || res.writableEnded) return;
        res.write(helpers.chunk(payload, { content: "[d]: https://example.com\n\n" }));
        setTimeout(() => {
          if (res.destroyed || res.writableEnded) return;
          res.write(helpers.chunk(payload, { content: "Reference done." }));
          res.write(helpers.chunk(payload, {}, "stop", { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 }));
          setTimeout(() => {
            if (!res.destroyed && !res.writableEnded) {
              res.write("data: [DONE]\n\n");
              res.end();
            }
          }, 30);
        }, 1100);
      }, 400);
      return;
    }
    if (!last.includes("STREAM_BLOCK_TEST")) {
      const lastUserIndex = record.messages.map((m) => m.role).lastIndexOf("user");
      const hasToolResult = record.messages.slice(lastUserIndex + 1).some((m) => m.role === "tool");
      if (last.includes("TOOL_COLLAPSE_TEST")) {
        if (!hasToolResult) {
          helpers.sendToolCall(res, payload, "bash", {
            command: "echo COLLAPSE_LIVE_OUTPUT; sleep 1.5; echo COLLAPSE_DONE_OUTPUT",
          });
        } else {
          helpers.sendText(res, payload, "TOOL_TURN_DONE", { delayMs: 10, usage: { prompt_tokens: 60, completion_tokens: 10, total_tokens: 70 } });
        }
        return;
      }
      if (last.includes("TOOL_ERROR_TEST")) {
        if (!hasToolResult) {
          helpers.sendToolCall(res, payload, "read", { path: "missing-collapse-fixture.txt" });
        } else {
          helpers.sendText(res, payload, "ERROR_TURN_DONE", { delayMs: 10, usage: { prompt_tokens: 60, completion_tokens: 10, total_tokens: 70 } });
        }
        return;
      }
      helpers.sendText(res, payload, "READY_REPLY", { delayMs: 10, usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } });
      return;
    }
    helpers.startStream(res);
    res.write(helpers.chunk(payload, { role: "assistant", content: "" }));
    let index = 0;
    const timer = setInterval(() => {
      if (res.destroyed || res.writableEnded) {
        clearInterval(timer);
        return;
      }
      if (index < ANSWER_PIECES.length) {
        res.write(helpers.chunk(payload, { content: ANSWER_PIECES[index] }));
        index += 1;
        return;
      }
      clearInterval(timer);
      setTimeout(() => {
        if (res.destroyed || res.writableEnded) return;
        // Final remainder + stop arrive together so the final block is flushed
        // by settle rather than waiting for the next periodic window.
        res.write(helpers.chunk(payload, { content: ANSWER_FINAL }));
        res.write(helpers.chunk(payload, {}, "stop", { prompt_tokens: 420, completion_tokens: 380, total_tokens: 800 }));
        setTimeout(() => {
          if (!res.destroyed && !res.writableEnded) {
            res.write("data: [DONE]\n\n");
            res.end();
          }
        }, 30);
      }, 650);
    }, 40);
    res.on("close", () => clearInterval(timer));
  });

  writeMockModelFiles(temp.agentDir, mock.url);
  const session = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "8b8b8b8b-8b8b-4b8b-8b8b-8b8b8b8b8b8b",
    turns: [{ text: "fixture hello", replyText: "Fixture answer." }],
  });
  writePrefs(temp.xdg, { sessionPath: session.file, workspace: temp.workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);
  await sleep(400);

  await app.evaluate(`(() => {
    window.__streamProbe = {
      active: true,
      samples: [],
      baseline: document.querySelectorAll('.message-assistant').length,
      t0: performance.now(),
    };
    const tick = () => {
      const probe = window.__streamProbe;
      if (!probe || !probe.active) return;
      const rows = Array.from(document.querySelectorAll('.message-assistant'));
      const isNew = rows.length > probe.baseline;
      const last = rows[rows.length - 1];
      const md = last?.querySelector('.markdown');
      const sc = document.querySelector('.chat-scroll');
      probe.samples.push({
        t: Math.round(performance.now() - probe.t0),
        isNew,
        chars: md ? Number(md.getAttribute('data-stream-chars') || 0) : 0,
        streaming: Boolean(isNew && last?.classList.contains('is-streaming')),
        mdStreaming: Boolean(isNew && md?.classList.contains('is-streaming')),
        spanTotal: isNew && md ? md.querySelectorAll('.stream-word').length : 0,
        spanNew: isNew && md ? md.querySelectorAll('.stream-word.is-new').length : 0,
        gap: sc ? Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight) : null,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  })()`);

  await typeIntoComposer(app, "STREAM_BLOCK_TEST please");
  await app.key("Enter", "Enter", 13, "\r");

  // First block window (~0.1s): accumulated pieces appear together and fade.
  await waitFor(
    () => app.evaluate(`Number(document.querySelector('.message-assistant:last-child .markdown')?.getAttribute('data-stream-chars') || 0) > 50`),
    5000,
    12,
  );
  const firstReveal = await app.evaluate(`(() => {
    const md = document.querySelector('.message-assistant:last-child .markdown');
    if (!md) return null;
    const spans = Array.from(md.querySelectorAll('.stream-word'));
    const fresh = Array.from(md.querySelectorAll('.stream-word.is-new'));
    const cs = fresh[0] ? getComputedStyle(fresh[0]) : null;
    const target = md.lastElementChild || md;
    const caret = getComputedStyle(target, '::after');
    return {
      chars: Number(md.getAttribute('data-stream-chars') || 0),
      spanTotal: spans.length,
      spanNew: fresh.length,
      animations: Array.from(new Set(fresh.map((el) => getComputedStyle(el).animationName))),
      durations: Array.from(new Set(fresh.map((el) => getComputedStyle(el).animationDuration))),
      delays: Array.from(new Set(fresh.map((el) => getComputedStyle(el).animationDelay))),
      styled: fresh.filter((el) => el.hasAttribute('style')).length,
      fadeAnimation: cs?.animationName || '',
      fadeDuration: cs?.animationDuration || '',
      fadeDelay: cs?.animationDelay || '',
      caretContent: caret.content,
      caretAnimation: caret.animationName,
      rowStreaming: Boolean(document.querySelector('.message-row.is-streaming')),
    };
  })()`);
  ok(Boolean(firstReveal) && firstReveal.chars >= FIRST_BLOCK_MIN && firstReveal.chars < ANSWER_FULL_LENGTH, "first block contains several buffered pieces, not a single word (" + firstReveal?.chars + "/" + ANSWER_FULL_LENGTH + ")");
  ok(Boolean(firstReveal) && firstReveal.spanTotal > 8 && firstReveal.spanNew === firstReveal.spanTotal, "all words of the first block are wrapped for a single shared fade: " + JSON.stringify({ spans: firstReveal?.spanTotal, fresh: firstReveal?.spanNew }));
  ok(Boolean(firstReveal) && firstReveal.fadeAnimation.includes("stream-word-fade") && firstReveal.fadeDuration === "0.5s", "new block fades in smoothly over 500ms: " + JSON.stringify({ animation: firstReveal?.fadeAnimation, duration: firstReveal?.fadeDuration }));
  ok(Boolean(firstReveal) && firstReveal.animations.length === 1 && firstReveal.durations.length === 1 && firstReveal.delays.every((delay) => delay === "0s") && firstReveal.styled === 0, "whole block fades together with no per-word stagger: " + JSON.stringify({ animations: firstReveal?.animations, delays: firstReveal?.delays, styled: firstReveal?.styled }));
  ok(Boolean(firstReveal) && firstReveal.fadeDelay === "0s", "block fade has no stagger delay");
  ok(Boolean(firstReveal) && firstReveal.caretContent !== "none" && firstReveal.caretContent !== "normal" && firstReveal.caretAnimation.includes("stream-caret-breathe"), "streaming caret remains visible between blocks");
  ok(Boolean(firstReveal) && firstReveal.rowStreaming, "assistant row stays streaming between blocks");
  await app.screenshot(artifactPath("streaming-ui-first-block.png"));

  // Subsequent block windows: text keeps arriving in fading blocks while older
  // blocks overlap their slow fade without restarting.
  await waitFor(
    () => app.evaluate(`Number(document.querySelector('.message-assistant:last-child .markdown')?.getAttribute('data-stream-chars') || 0) > ${firstReveal.chars + 100}`),
    5000,
    12,
  );
  const secondReveal = await app.evaluate(`(() => {
    const md = document.querySelector('.message-assistant:last-child .markdown');
    if (!md) return null;
    const spans = Array.from(md.querySelectorAll('.stream-word'));
    const fresh = Array.from(md.querySelectorAll('.stream-word.is-new'));
    const newCs = fresh[0] ? getComputedStyle(fresh[0]) : null;
    return {
      chars: Number(md.getAttribute('data-stream-chars') || 0),
      spanTotal: spans.length,
      spanNew: fresh.length,
      newDurations: Array.from(new Set(fresh.map((el) => getComputedStyle(el).animationDuration))),
      newDelays: Array.from(new Set(fresh.map((el) => getComputedStyle(el).animationDelay))),
      fadeDuration: newCs?.animationDuration || '',
    };
  })()`);
  ok(Boolean(secondReveal) && secondReveal.chars > firstReveal.chars + 100 && secondReveal.chars < ANSWER_FULL_LENGTH, "next block arrives as a larger accumulated chunk (" + secondReveal?.chars + ")");
  ok(Boolean(secondReveal) && secondReveal.spanNew > firstReveal.spanTotal && secondReveal.spanNew === secondReveal.spanTotal, "next block joins the still-fading first block (" + secondReveal?.spanNew + " new)");
  ok(Boolean(secondReveal) && secondReveal.fadeDuration === "0.5s" && secondReveal.newDurations.length === 1 && secondReveal.newDelays.every((delay) => delay === "0s"), "next block fades as one 500ms unit without restarting the first");
  await app.screenshot(artifactPath("streaming-ui-second-block.png"));

  // Final remainder flushes at stream end and fades before flattening to plain Markdown.
  await waitFor(
    () => app.evaluate(`(() => {
      const md = document.querySelector('.message-assistant:last-child .markdown');
      return Boolean(md && Number(md.getAttribute('data-stream-chars') || 0) >= ${ANSWER_FULL_LENGTH - 2});
    })()`),
    10000,
    10,
  );
  const settleFade = await app.evaluate(`(() => {
    const md = document.querySelector('.message-assistant:last-child .markdown');
    if (!md) return null;
    const spans = Array.from(md.querySelectorAll('.stream-word'));
    const fresh = Array.from(md.querySelectorAll('.stream-word.is-new'));
    const old = spans.filter((el) => !el.classList.contains('is-new'));
    const newCs = fresh[0] ? getComputedStyle(fresh[0]) : null;
    const oldCs = old[old.length - 1] ? getComputedStyle(old[old.length - 1]) : null;
    return {
      chars: Number(md.getAttribute('data-stream-chars') || 0),
      spans: spans.length,
      fresh: fresh.length,
      oldSpans: old.length,
      fadeAnimation: newCs?.animationName || '',
      fadeDuration: newCs?.animationDuration || '',
      oldAnimation: oldCs?.animationName || '',
      oldOpacity: oldCs?.opacity || '',
      newDelays: Array.from(new Set(fresh.map((el) => getComputedStyle(el).animationDelay))),
      mdStreaming: md.classList.contains('is-streaming'),
      rowStreaming: Boolean(document.querySelector('.message-row.is-streaming')),
    };
  })()`);
  ok(Boolean(settleFade) && settleFade.chars >= ANSWER_FULL_LENGTH - 2 && settleFade.fresh > 0, "final buffered remainder flushes as a fading block: " + JSON.stringify(settleFade));
  ok(Boolean(settleFade) && settleFade.fadeAnimation.includes("stream-word-fade") && settleFade.fadeDuration === "0.5s", "final block keeps the 500ms fade");
  ok(Boolean(settleFade) && settleFade.oldSpans > 0 && settleFade.oldAnimation === "none" && settleFade.oldOpacity === "1", "older blocks settle fully while the final block fades: " + JSON.stringify({ old: settleFade?.oldSpans, animation: settleFade?.oldAnimation, opacity: settleFade?.oldOpacity }));
  ok(Boolean(settleFade) && settleFade.newDelays.every((delay) => delay === "0s"), "final block fades without per-word stagger");
  ok(Boolean(settleFade) && !settleFade.mdStreaming && !settleFade.rowStreaming, "caret and streaming row state stop with the model, while the final fade completes");

  await waitFor(
    () => app.evaluate(`(() => {
      const last = document.querySelector('.message-assistant:last-child');
      return Boolean(last && last.querySelectorAll('.stream-word').length === 0 && document.querySelectorAll('.markdown.is-streaming').length === 0 && document.querySelectorAll('.message-row.is-streaming').length === 0);
    })()`),
    10000,
    20,
  );
  await waitReady(app, 15000);
  await sleep(250);

  const probe = await app.evaluate(`(() => {
    const probe = window.__streamProbe;
    probe.active = false;
    return probe.samples;
  })()`);
  const newSamples = probe.filter((sample) => sample.isNew);
  const streamingSamples = newSamples.filter((sample) => sample.streaming);
  ok(streamingSamples.length >= 20, "captured multiple streaming frames (" + streamingSamples.length + ")");
  ok(newSamples.some((sample) => sample.mdStreaming), "markdown enters streaming state");
  let monotonic = true;
  let maxStep = 0;
  let previous = 0;
  const changeEvents = [];
  for (const sample of newSamples) {
    if (sample.chars < previous) monotonic = false;
    if (sample.chars > previous) {
      const delta = sample.chars - previous;
      maxStep = Math.max(maxStep, delta);
      changeEvents.push({ t: sample.t, chars: sample.chars, delta });
    }
    previous = sample.chars;
  }
  ok(monotonic, "revealed character count never goes backwards");
  ok(changeEvents.length >= 4 && changeEvents.length <= 28, "text arrives in accumulated blocks, not per word or frame (" + changeEvents.length + " updates, max step " + maxStep + ")");
  const eventGaps = [];
  for (let i = 1; i < changeEvents.length; i += 1) eventGaps.push(changeEvents[i].t - changeEvents[i - 1].t);
  const cadenceGaps = eventGaps.slice(0, -1);
  const cadenceInRange = cadenceGaps.filter((gap) => gap >= 50 && gap <= 250).length;
  const medianGap = [...cadenceGaps].sort((a, b) => a - b)[Math.floor(cadenceGaps.length / 2)] || 0;
  ok(cadenceInRange >= 3 && medianGap >= 60 && medianGap <= 200, "block cadence runs roughly every 0.1s (median " + medianGap + "ms, gaps " + JSON.stringify(cadenceGaps) + ")");
  ok(changeEvents[0].t >= 40 && changeEvents[0].t <= 1200, "first block waits for the 0.1s window (" + changeEvents[0].t + "ms)");
  ok(maxStep >= 40, "blocks contain many characters at once (max " + maxStep + ")");
  const lastChange = changeEvents[changeEvents.length - 1];
  ok(Boolean(lastChange) && lastChange.chars >= ANSWER_FULL_LENGTH - 2, "final update flushes the remaining buffered block (" + lastChange?.chars + "/" + ANSWER_FULL_LENGTH + ")");

  const streamGapSamples = streamingSamples
    .filter((sample) => sample.chars > 40)
    .map((sample) => ({ ...sample, absGap: Math.abs(sample.gap ?? 999) }));
  const streamGaps = streamGapSamples.map((sample) => sample.absGap);
  const maxGap = streamGaps.length ? Math.max(...streamGaps) : 999;
  const over4 = streamGaps.filter((gap) => gap > 4).length;
  const worstGaps = [...streamGapSamples].sort((a, b) => b.absGap - a.absGap).slice(0, 5).map((s) => ({ t: s.t, chars: s.chars, gap: s.gap }));
  ok(streamGaps.length > 0 && over4 <= 2 && maxGap <= 12, "scroll stays pinned while blocks appear (max gap " + maxGap + "px, over4=" + over4 + ") worst=" + JSON.stringify(worstGaps));

  const maxSpanTotal = Math.max(0, ...newSamples.map((sample) => sample.spanTotal || 0));
  const maxSpanNew = Math.max(0, ...newSamples.map((sample) => sample.spanNew || 0));
  const sawSettledSpan = newSamples.some((sample) => (sample.spanTotal || 0) > (sample.spanNew || 0) && (sample.spanNew || 0) > 0);
  const sawSettleFade = newSamples.some((sample) => sample.chars >= ANSWER_FULL_LENGTH - 2 && (sample.spanNew || 0) > 0 && !sample.mdStreaming);
  ok(maxSpanTotal >= 20 && maxSpanNew >= 5, "word spans cover the fading blocks (" + maxSpanTotal + " spans, " + maxSpanNew + " fading at peak)");
  ok(sawSettledSpan, "old block words settle while newer blocks fade");
  ok(sawSettleFade, "final flush fades after streaming row state ends");

  const settled = await app.evaluate(`(() => {
    const rows = document.querySelectorAll('.message-row.is-streaming').length;
    const mdStreaming = document.querySelectorAll('.markdown.is-streaming').length;
    const last = document.querySelector('.message-assistant:last-child');
    const md = last?.querySelector('.markdown');
    const target = md?.lastElementChild || md;
    const caretAfter = target ? getComputedStyle(target, '::after').content : 'none';
    const text = last?.innerText || '';
    return {
      rows,
      mdStreaming,
      caretAfter,
      chars: md ? Number(md.getAttribute('data-stream-chars') || 0) : 0,
      hasMarker: text.includes('FINAL_STREAM_MARKER'),
      hasHeading: text.includes('Block Stream'),
      listItems: last?.querySelectorAll('li').length || 0,
      codeBlocks: last?.querySelectorAll('.code-block').length || 0,
      textLength: text.length,
      wordSpans: document.querySelectorAll('.stream-word').length,
    };
  })()`);
  ok(settled.rows === 0 && settled.mdStreaming === 0, "streaming classes are removed after settle");
  ok(settled.caretAfter === "none" || settled.caretAfter === "normal", "caret is gone after settle (::after " + settled.caretAfter + ")");
  ok(settled.chars === ANSWER_FULL_LENGTH, "final full text revealed (" + settled.chars + "/" + ANSWER_FULL_LENGTH + ")");
  ok(settled.hasMarker && settled.hasHeading && settled.listItems >= 2 && settled.codeBlocks >= 1, "final Markdown blocks render correctly");
  ok(settled.wordSpans === 0, "settled Markdown flattens back to plain DOM with zero word spans");
  await app.screenshot(artifactPath("streaming-ui-settled.png"));

  // Reasoning streams with the same block cadence + slow fade, not word by word.
  await app.evaluate(`(() => {
    window.__thinkProbe = { active: true, samples: [], t0: performance.now() };
    const tick = () => {
      const probe = window.__thinkProbe;
      if (!probe || !probe.active) return;
      const body = document.querySelector('.message-assistant:last-child .thinking-body');
      if (body) {
        const text = body.textContent || "";
        const sc = document.querySelector('.chat-scroll');
        probe.samples.push({
          t: Math.round(performance.now() - probe.t0),
          chars: text === "…" ? 0 : text.length,
          spans: body.querySelectorAll('.stream-word').length,
          fresh: body.querySelectorAll('.stream-word.is-new').length,
          gap: sc ? Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight) : null,
        });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  })()`);
  await typeIntoComposer(app, "THINK_BLOCK_TEST please");
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(
    () => app.evaluate(`(() => {
      const body = document.querySelector('.message-assistant:last-child .thinking-body');
      return Boolean(body && (body.textContent || '').includes('THINK_3_MARKER'));
    })()`),
    8000,
    12,
  );
  const thinkReveal = await app.evaluate(`(() => {
    const block = document.querySelector('.message-assistant:last-child .thinking-block');
    const body = block?.querySelector('.thinking-body');
    if (!body) return null;
    const spans = Array.from(body.querySelectorAll('.stream-word'));
    const fresh = Array.from(body.querySelectorAll('.stream-word.is-new'));
    const cs = fresh[0] ? getComputedStyle(fresh[0]) : null;
    return {
      open: Boolean(block?.classList.contains('is-open')),
      chars: (body.textContent || '').length,
      spans: spans.length,
      fresh: fresh.length,
      animations: Array.from(new Set(fresh.map((el) => getComputedStyle(el).animationName))),
      durations: Array.from(new Set(fresh.map((el) => getComputedStyle(el).animationDuration))),
      delays: Array.from(new Set(fresh.map((el) => getComputedStyle(el).animationDelay))),
      styled: fresh.filter((el) => el.hasAttribute('style')).length,
      fadeAnimation: cs?.animationName || '',
      fadeDuration: cs?.animationDuration || '',
      answerChars: Number(document.querySelector('.message-assistant:last-child .markdown')?.getAttribute('data-stream-chars') || 0),
    };
  })()`);
  ok(Boolean(thinkReveal) && thinkReveal.open && thinkReveal.chars > 150, "reasoning block is open and buffered into blocks (" + thinkReveal?.chars + " chars)");
  ok(Boolean(thinkReveal) && thinkReveal.spans > 20 && thinkReveal.fresh === thinkReveal.spans, "reasoning words are wrapped for the shared block fade: " + JSON.stringify({ spans: thinkReveal?.spans, fresh: thinkReveal?.fresh }));
  ok(Boolean(thinkReveal) && thinkReveal.fadeAnimation.includes("stream-word-fade") && thinkReveal.fadeDuration === "0.5s", "reasoning fades smoothly over 500ms: " + JSON.stringify({ animation: thinkReveal?.fadeAnimation, duration: thinkReveal?.fadeDuration }));
  ok(Boolean(thinkReveal) && thinkReveal.animations.length === 1 && thinkReveal.durations.length === 1 && thinkReveal.delays.every((delay) => delay === "0s") && thinkReveal.styled === 0, "reasoning block fades as one unit without per-word stagger: " + JSON.stringify({ animations: thinkReveal?.animations, delays: thinkReveal?.delays, styled: thinkReveal?.styled }));
  ok(Boolean(thinkReveal) && thinkReveal.answerChars === 0, "answer stays buffered while reasoning is still streaming");
  await app.screenshot(artifactPath("streaming-ui-thinking-block.png"));

  await waitFor(
    () => app.evaluate(`(document.querySelector('.message-assistant:last-child')?.innerText || '').includes('FINAL_THINK_TEXT')`),
    12000,
  );
  await waitReady(app, 15000);
  await sleep(350);
  const thinkProbe = await app.evaluate(`(() => {
    const probe = window.__thinkProbe;
    probe.active = false;
    return probe.samples;
  })()`);
  let thinkPrevious = 0;
  let thinkMonotonic = true;
  const thinkEvents = [];
  for (const sample of thinkProbe) {
    if (sample.chars < thinkPrevious) thinkMonotonic = false;
    if (sample.chars > thinkPrevious) {
      thinkEvents.push({ t: sample.t, chars: sample.chars, delta: sample.chars - thinkPrevious, spans: sample.spans });
      thinkPrevious = sample.chars;
    }
  }
  ok(thinkMonotonic, "reasoning character count never goes backwards");
  ok(thinkEvents.length >= 3 && thinkEvents.length <= 24, "reasoning arrives in accumulated blocks, not per word (" + thinkEvents.length + " updates)");
  const thinkFirst = thinkEvents[0];
  const thinkGaps = [];
  for (let i = 1; i < thinkEvents.length; i += 1) thinkGaps.push(thinkEvents[i].t - thinkEvents[i - 1].t);
  const thinkCadenceGaps = thinkGaps.slice(0, -1);
  const thinkCadenceInRange = thinkCadenceGaps.filter((gap) => gap >= 50 && gap <= 250).length;
  const thinkMedianGap = [...thinkCadenceGaps].sort((a, b) => a - b)[Math.floor(thinkCadenceGaps.length / 2)] || 0;
  ok(Boolean(thinkFirst) && thinkFirst.t >= 40 && thinkFirst.t <= 1200, "reasoning first block waits for the 0.1s buffer window (" + thinkFirst?.t + "ms)");
  ok(thinkCadenceInRange >= 2 && thinkMedianGap >= 60 && thinkMedianGap <= 200, "reasoning block cadence runs roughly every 0.1s (median " + thinkMedianGap + "ms, gaps " + JSON.stringify(thinkCadenceGaps) + ")");

  const thinkFinal = await app.evaluate(`(() => {
    const block = document.querySelector('.message-assistant:last-child .thinking-block');
    const body = block?.querySelector('.thinking-body');
    return {
      collapsed: Boolean(block) && !block.classList.contains('is-open'),
      openSpansInDom: document.querySelectorAll('.thinking-body .stream-word').length,
      text: body?.textContent || '',
    };
  })()`);
  ok(thinkFinal.collapsed && thinkFinal.openSpansInDom === 0, "settled reasoning collapses and flattens to plain text: " + JSON.stringify(thinkFinal));
  await app.evaluate(`(() => { document.querySelector('.message-assistant:last-child .thinking-head')?.click(); return true; })()`);
  await sleep(120);
  const thinkExpanded = await app.evaluate(`(() => {
    const body = document.querySelector('.message-assistant:last-child .thinking-body');
    return {
      text: body?.textContent || '',
      spans: body ? body.querySelectorAll('.stream-word').length : 0,
    };
  })()`);
  ok(thinkExpanded.text.includes("THINK_3_MARKER") && thinkExpanded.text.includes("Reasoning block one") && thinkExpanded.spans === 0, "expanded reasoning keeps the full buffered text with zero word spans");
  await app.screenshot(artifactPath("streaming-ui-thinking-settled.png"));

  // Tools stay expanded while the turn runs, then auto-collapse to compact
  // rows once the agent settles. Clicking toggles a persistent manual override.
  const readToolCard = (name, summaryNeedle) => app.evaluate(`(() => {
    const cards = [...document.querySelectorAll('.tool-card')];
    const card = cards.find((el) => (el.querySelector('.tool-name')?.textContent || '').trim() === ${JSON.stringify(name)} && (el.querySelector('.tool-summary')?.textContent || '').includes(${JSON.stringify(summaryNeedle)}));
    if (!card) return null;
    const toggle = card.querySelector('.tool-card-toggle');
    const head = card.querySelector('.tool-card-head');
    const body = card.querySelector('.tool-card-body');
    const errorIcon = card.querySelector('.tool-error-icon');
    const checkIcon = card.querySelector('.tool-check-icon');
    const er = errorIcon?.getBoundingClientRect();
    return {
      isOpen: card.classList.contains('is-open'),
      isCollapsedClass: card.classList.contains('is-collapsed'),
      dataCollapsed: card.getAttribute('data-collapsed'),
      ariaExpanded: toggle?.getAttribute('aria-expanded'),
      toggleTag: toggle?.tagName || '',
      toggleType: toggle?.getAttribute('type') || '',
      body: Boolean(body),
      bodyText: (body?.innerText || '').slice(0, 500),
      status: card.getAttribute('data-tool-status') || '',
      statusClass: [...card.classList].find((c) => c.startsWith('status-')) || '',
      isError: card.classList.contains('is-error'),
      hasErrorIcon: Boolean(errorIcon && er && er.width > 0 && er.height > 0),
      errorColor: errorIcon ? getComputedStyle(errorIcon).color : '',
      hasCheckIcon: Boolean(checkIcon),
      name: card.querySelector('.tool-name')?.textContent?.trim() || '',
      summary: card.querySelector('.tool-summary')?.textContent || '',
      headHeight: head ? Math.round(head.getBoundingClientRect().height * 10) / 10 : null,
    };
  })()`);
  const clickToolToggle = (name, summaryNeedle) => app.evaluate(`(() => {
    const card = [...document.querySelectorAll('.tool-card')].find((el) => (el.querySelector('.tool-name')?.textContent || '').trim() === ${JSON.stringify(name)} && (el.querySelector('.tool-summary')?.textContent || '').includes(${JSON.stringify(summaryNeedle)}));
    card?.querySelector('.tool-card-toggle')?.click();
    return Boolean(card);
  })()`);
  const clickToolHead = (name, summaryNeedle) => app.evaluate(`(() => {
    const card = [...document.querySelectorAll('.tool-card')].find((el) => (el.querySelector('.tool-name')?.textContent || '').trim() === ${JSON.stringify(name)} && (el.querySelector('.tool-summary')?.textContent || '').includes(${JSON.stringify(summaryNeedle)}));
    card?.querySelector('.tool-card-head')?.click();
    return Boolean(card);
  })()`);

  await typeIntoComposer(app, "TOOL_COLLAPSE_TEST please");
  await app.key("Enter", "Enter", 13, "\r");
  const liveTool = await waitFor(async () => {
    const state = await readToolCard("Bash", "COLLAPSE_LIVE_OUTPUT");
    return state && state.statusClass === "status-running" ? state : null;
  }, 12000, 60);
  console.log("LIVE_TOOL_CARD", JSON.stringify(liveTool));
  ok(liveTool.isOpen && !liveTool.isCollapsedClass && liveTool.dataCollapsed === "false" && liveTool.ariaExpanded === "true", "running-turn tool card stays expanded with aria/data state");
  ok(liveTool.body, "live tool card renders output body while the agent works");
  await app.screenshot(artifactPath("streaming-ui-tool-live.png"));

  await waitFor(
    () => app.evaluate(`(document.querySelector('.message-assistant:last-child')?.innerText || '').includes('TOOL_TURN_DONE')`),
    15000,
    60,
  );
  await waitReady(app, 15000);
  await sleep(250);
  const settledTool = await readToolCard("Bash", "COLLAPSE_LIVE_OUTPUT");
  console.log("SETTLED_TOOL_CARD", JSON.stringify(settledTool));
  ok(settledTool && settledTool.statusClass === "status-done", "settled tool keeps done status");
  ok(settledTool && !settledTool.isOpen && settledTool.isCollapsedClass && settledTool.dataCollapsed === "true" && settledTool.ariaExpanded === "false", "settled turn auto-collapses tool card to a compact row");
  ok(settledTool && !settledTool.body && settledTool.name === "Bash" && settledTool.summary.includes("COLLAPSE_LIVE_OUTPUT"), "collapsed row keeps icon/name/summary and hides the verbose body");
  ok(settledTool && settledTool.hasCheckIcon && !settledTool.isError, "successful collapsed tool stays neutral with a check indicator");
  ok(settledTool && settledTool.toggleTag === "BUTTON" && settledTool.toggleType === "button", "collapsed row toggle is a keyboard-accessible button");
  ok(settledTool && settledTool.headHeight !== null && settledTool.headHeight <= 32, "collapsed row uses compact header height (" + settledTool?.headHeight + "px)");
  await app.screenshot(artifactPath("streaming-ui-tool-collapsed.png"));

  await clickToolHead("Bash", "COLLAPSE_LIVE_OUTPUT");
  await sleep(140);
  const manualOpen = await readToolCard("Bash", "COLLAPSE_LIVE_OUTPUT");
  console.log("MANUAL_OPEN_TOOL_CARD", JSON.stringify(manualOpen));
  ok(manualOpen && manualOpen.isOpen && !manualOpen.isCollapsedClass && manualOpen.dataCollapsed === "false" && manualOpen.ariaExpanded === "true" && manualOpen.body, "clicking the header row expands a settled tool card");
  ok(manualOpen && manualOpen.bodyText.includes("COLLAPSE_DONE_OUTPUT"), "expanded settled tool card shows its final output");
  await clickToolToggle("Bash", "COLLAPSE_LIVE_OUTPUT");
  await sleep(120);
  const manualClosed = await readToolCard("Bash", "COLLAPSE_LIVE_OUTPUT");
  ok(manualClosed && !manualClosed.isOpen && manualClosed.isCollapsedClass && manualClosed.dataCollapsed === "true" && !manualClosed.body && manualClosed.summary.includes("COLLAPSE_LIVE_OUTPUT"), "clicking the toggle again collapses the row and keeps its summary");
  // Leave this card manually expanded to verify the override persists through a new turn.
  await clickToolToggle("Bash", "COLLAPSE_LIVE_OUTPUT");
  await sleep(120);

  await typeIntoComposer(app, "TOOL_ERROR_TEST please");
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(
    () => app.evaluate(`(document.querySelector('.message-assistant:last-child')?.innerText || '').includes('ERROR_TURN_DONE')`),
    15000,
    60,
  );
  await waitReady(app, 15000);
  await sleep(250);
  const settledError = await readToolCard("Read", "missing-collapse-fixture.txt");
  console.log("SETTLED_ERROR_TOOL_CARD", JSON.stringify(settledError));
  ok(settledError && settledError.isError && settledError.statusClass === "status-error", "failed tool card keeps error status");
  ok(settledError && !settledError.isOpen && settledError.isCollapsedClass && settledError.dataCollapsed === "true" && settledError.ariaExpanded === "false", "failed tool card also auto-collapses after settle");
  ok(settledError && settledError.hasErrorIcon && settledError.errorColor === "rgb(255, 150, 169)", "failed collapsed row keeps the red error indicator (" + settledError?.errorColor + ")");
  ok(settledError && !settledError.hasCheckIcon && settledError.summary.includes("missing-collapse-fixture.txt"), "failed collapsed row keeps its argument summary instead of a success icon");
  await clickToolToggle("Read", "missing-collapse-fixture.txt");
  await sleep(140);
  const errorOpen = await readToolCard("Read", "missing-collapse-fixture.txt");
  ok(errorOpen && errorOpen.isOpen && errorOpen.body && errorOpen.bodyText.length > 0, "clicking a failed row expands its error body");
  await clickToolToggle("Read", "missing-collapse-fixture.txt");
  await sleep(120);
  const persistedTool = await readToolCard("Bash", "COLLAPSE_LIVE_OUTPUT");
  console.log("PERSISTED_TOOL_CARD", JSON.stringify(persistedTool));
  ok(persistedTool && persistedTool.isOpen && persistedTool.dataCollapsed === "false", "user-expanded tool stays expanded across a new settled turn");
  await app.screenshot(artifactPath("streaming-ui-tool-error-collapsed.png"));

  // Reference-style links stay resolved across blank-line blocks while streaming.
  await typeIntoComposer(app, "REF_LINK_TEST please");
  await app.key("Enter", "Enter", 13, "\r");
  const streamingRefLink = await waitFor(
    () =>
      app.evaluate(`(() => {
        const rows = document.querySelectorAll('.message-assistant');
        const last = rows[rows.length - 1];
        const md = last?.querySelector('.markdown');
        if (!md) return null;
        const link = md.querySelector('a[href="https://example.com"]');
        if (!link) return null;
        if (/\\[docs\\]\\[d\\]/.test(md.innerText || '')) return null;
        return {
          label: (link.textContent || '').trim(),
          streaming: md.classList.contains('is-streaming') || Boolean(last.classList.contains('is-streaming')),
        };
      })()`),
    8000,
    20,
  ).catch(() => null);
  ok(
    Boolean(streamingRefLink) && streamingRefLink.label === "docs" && streamingRefLink.streaming,
    "reference-style link resolves to an anchor while the reply is still streaming: " + JSON.stringify(streamingRefLink),
  );
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const rows = document.querySelectorAll('.message-assistant');
        const last = rows[rows.length - 1];
        const md = last?.querySelector('.markdown');
        return Boolean(
          md &&
            !md.classList.contains('is-streaming') &&
            (md.textContent || '').includes('Reference done.') &&
            md.querySelector('a[href="https://example.com"]') &&
            !md.querySelector('.stream-word') &&
            document.querySelectorAll('.message-row.is-streaming').length === 0,
        );
      })()`),
    10000,
    30,
  ).catch(() => null);
  const settledRefLink = await app.evaluate(`(() => {
    const rows = document.querySelectorAll('.message-assistant');
    const last = rows[rows.length - 1];
    const md = last?.querySelector('.markdown');
    const link = md?.querySelector('a[href="https://example.com"]');
    return {
      label: (link?.textContent || '').trim(),
      raw: /\\[docs\\]\\[d\\]/.test(md?.innerText || ''),
      spans: md?.querySelectorAll('.stream-word').length || 0,
      rowsStreaming: document.querySelectorAll('.message-row.is-streaming').length,
    };
  })()`);
  ok(
    settledRefLink.label === "docs" && !settledRefLink.raw && settledRefLink.spans === 0 && settledRefLink.rowsStreaming === 0,
    "reference link stays resolved after settle and flattens to plain DOM: " + JSON.stringify(settledRefLink),
  );

  const errors = app.consoleEvents.filter((entry) => entry.type === "error" || entry.type === "exception" || entry.type === "log-error");
  ok(errors.length === 0, "no renderer errors during streaming: " + JSON.stringify(errors.slice(0, 3)));
  console.log("STREAMING_SUMMARY", JSON.stringify({
    samples: newSamples.length,
    streamingSamples: streamingSamples.length,
    changeEvents,
    eventGaps,
    medianGap,
    maxGap,
    over4,
    firstReveal,
    secondReveal,
    settleFade,
    settled,
    thinkEvents,
    thinkGaps,
    thinkMedianGap,
    thinkReveal,
    thinkExpanded,
  }));
  console.log(failures.length === 0 ? "STREAMING_UI_OK" : "STREAMING_UI_FAILED=" + failures.length);
} catch (error) {
  console.log("TEST_ERROR", error?.stack || String(error));
  console.log("LOGS_TAIL", logs.join("").slice(-2500));
  ok(false, "unexpected error: " + (error?.message || String(error)));
} finally {
  try {
    await app?.stop();
  } catch {}
  await sleep(300);
  try {
    mock?.server?.closeAllConnections?.();
    await mock?.close();
  } catch {}
  temp.cleanup();
  finish();
  process.exit(process.exitCode || 0);
}

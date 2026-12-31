/**
 * context-breakdown-ui — Context modal renders the Kimi-style breakdown:
 * hero totals/source, stacked bar + legend, bucket cards with expandable
 * details, buffer/free cards, high-context hint, refresh, preserved
 * ring/modal/compaction controls, 1440×920 and 1024×600 fit, Forest Terminal
 * recoloring, zero console errors.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  EVAL_CDP_PORT,
  artifactPath,
  createReporter,
  launchElectron,
  makeTempEnv,
  sleep,
  startMockProvider,
  waitFor,
  waitReady,
  workspaceSlug,
  writeMockModelFiles,
  writePrefs,
} from "../lib/index.mjs";

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish } = createReporter("context-breakdown-ui");
const temp = makeTempEnv("pi-nook-context-breakdown-ui-");
const logs = [];
let mock;
let app;

function writeBreakdownFixture() {
  const dir = path.join(temp.agentDir, "sessions", workspaceSlug(temp.workspace));
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "2026-02-20T00-00-00-000Z_88888888-8888-4888-8888-888888888888.jsonl");
  const lines = [
    { type: "session", version: 3, id: "88888888-8888-4888-8888-888888888888", timestamp: "2026-02-20T00:00:00.000Z", cwd: temp.workspace },
    { type: "model_change", id: "e1", parentId: null, timestamp: "2026-02-20T00:00:00.001Z", provider: "mock", modelId: "mock-model" },
    { type: "thinking_level_change", id: "e2", parentId: "e1", timestamp: "2026-02-20T00:00:00.002Z", thinkingLevel: "off" },
    {
      type: "custom_message",
      id: "e3",
      parentId: "e2",
      timestamp: "2026-02-20T00:00:00.003Z",
      customType: "nook-context",
      display: false,
      details: { key: "nook/memory_context", hash: "mem-hash" },
      content: `<!-- pi-nook:context:nook/memory_context:start -->\nMemory snapshot ${"m".repeat(1200)}\n<!-- pi-nook:context:nook/memory_context:end -->`,
    },
    {
      type: "custom_message",
      id: "e4",
      parentId: "e3",
      timestamp: "2026-02-20T00:00:00.004Z",
      customType: "nook-context",
      display: false,
      details: { key: "nook/project_context", hash: "proj-hash" },
      content: `Project docs snapshot ${"p".repeat(2000)}`,
    },
    {
      type: "message",
      id: "e5",
      parentId: "e4",
      timestamp: "2026-02-20T00:00:00.005Z",
      message: {
        role: "user",
        timestamp: 1771545600005,
        content: [
          { type: "text", text: `Context breakdown fixture question ${"q".repeat(350)}` },
          { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
        ],
      },
    },
    {
      type: "message",
      id: "e6",
      parentId: "e5",
      timestamp: "2026-02-20T00:00:00.006Z",
      message: {
        role: "assistant",
        model: "mock-model",
        provider: "mock",
        stopReason: "toolUse",
        timestamp: 1771545600006,
        usage: { input: 6000, output: 1000, cacheRead: 0, cacheWrite: 0, totalTokens: 7000 },
        content: [
          { type: "thinking", thinking: `Reasoning about the context window ${"k".repeat(900)}` },
          { type: "text", text: `I will inspect the fixture ${"a".repeat(700)}` },
          { type: "toolCall", id: "call-read", name: "read", arguments: { path: "README.md" } },
          { type: "toolCall", id: "call-bash", name: "bash", arguments: { command: "ls -la" } },
        ],
      },
    },
    {
      type: "message",
      id: "e7",
      parentId: "e6",
      timestamp: "2026-02-20T00:00:00.007Z",
      message: {
        role: "toolResult",
        toolCallId: "call-read",
        toolName: "read",
        content: [{ type: "text", text: `README CONTENT ${"r".repeat(1600)}` }],
      },
    },
    {
      type: "message",
      id: "e8",
      parentId: "e7",
      timestamp: "2026-02-20T00:00:00.008Z",
      message: {
        role: "toolResult",
        toolCallId: "call-bash",
        toolName: "bash",
        content: [{ type: "text", text: `BASH OUTPUT ${"b".repeat(900)}` }],
      },
    },
    {
      type: "message",
      id: "e9",
      parentId: "e8",
      timestamp: "2026-02-20T00:00:00.009Z",
      message: {
        role: "assistant",
        model: "mock-model",
        provider: "mock",
        stopReason: "stop",
        timestamp: 1771545600009,
        usage: { input: 12000, output: 2000, cacheRead: 0, cacheWrite: 0, totalTokens: 14000 },
        content: [{ type: "text", text: `Final summary ${"f".repeat(600)}` }],
      },
    },
  ];
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  return { file };
}

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

const readHero = () =>
  app.evaluate(`(() => {
    const root = document.querySelector('.context-breakdown');
    if (!root) return null;
    return {
      source: root.dataset.source || '',
      generatedAt: root.dataset.generatedAt || '',
      percent: document.querySelector('.context-breakdown-percent')?.textContent?.trim() || '',
      tokens: document.querySelector('.context-breakdown-tokens')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      badge: document.querySelector('.context-breakdown-source')?.textContent?.trim() || '',
      loading: root.classList.contains('is-loading'),
      buckets: document.querySelectorAll('.context-breakdown-bucket').length,
      error: document.querySelector('.context-breakdown-error-text')?.textContent?.trim() || '',
    };
  })()`);

try {
  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_BREAKDOWN_REPLY", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url, {
    contextWindow: 16000,
    settings: { compaction: { enabled: true, reserveTokens: 2048, keepRecentTokens: 1000 } },
  });
  const fixture = writeBreakdownFixture();
  writePrefs(temp.xdg, { sessionPath: fixture.file, workspace: temp.workspace });

  app = await launchElectron({
    env: temp.env,
    cdpPort: EVAL_CDP_PORT,
    extraArgs: [`--user-data-dir=${temp.profile}`],
    logBuffer: logs,
  });
  await metrics(1440, 920);
  await app.send("Page.bringToFront");
  await waitReady(app, 30000);
  await waitFor(() => app.evaluate(`document.querySelectorAll('.message-assistant').length > 0`), 12000);
  await waitFor(() => app.evaluate(`!document.getElementById('boot-splash')`), 6000).catch(() => {});
  await sleep(250);

  // Preserve the existing context ring before opening the modal.
  const ring = await app.evaluate(`(() => {
    const el = document.querySelector('.context-ring');
    return { text: el?.innerText.trim() || '', hasBtn: Boolean(document.querySelector('.context-ring-btn')) };
  })()`);
  ok(ring.text.length > 0 && ring.hasBtn, `context ring still shows usage and opens Context (${ring.text})`);

  // Open Context modal from the ring.
  await app.evaluate(`document.querySelector('.context-ring-btn')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-card .context-breakdown'))`), 5000);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const root = document.querySelector('.context-breakdown');
        return Boolean(root) && root.dataset.generatedAt && document.querySelectorAll('.context-breakdown-bucket').length >= 6 && !document.querySelector('.context-breakdown-percent')?.textContent?.includes('—');
      })()`),
    10000,
  );
  await sleep(180);

  const hero = await readHero();
  ok(hero && hero.percent === "87.5%", `hero shows used percent relative to window (${hero?.percent})`);
  ok(
    hero && hero.tokens.includes("14,000") && hero.tokens.includes("16,000"),
    `hero shows used / context window tokens (${hero?.tokens})`,
  );
  ok(hero && hero.source === "mixed" && hero.badge === "Mixed", `hero shows Mixed source badge (${hero?.source}/${hero?.badge})`);
  ok(hero && hero.buckets >= 6, `core bucket cards render (${hero?.buckets})`);
  ok(!hero?.error, "no breakdown error banner on success");

  // Composition bar, segments and legend.
  const composition = await app.evaluate(`(() => {
    const bar = document.querySelector('.context-breakdown-bar');
    const barRect = bar?.getBoundingClientRect();
    const segments = [...document.querySelectorAll('.context-breakdown-seg')].map((el) => ({
      bucket: el.dataset.bucket,
      widthPct: parseFloat(el.style.width || '0'),
      color: getComputedStyle(el).backgroundColor,
      title: el.getAttribute('title') || '',
    }));
    const free = document.querySelector('.context-breakdown-bar-free');
    const buffer = document.querySelector('.context-breakdown-bar-buffer');
    const threshold = document.querySelector('.context-breakdown-bar-threshold');
    const legend = [...document.querySelectorAll('.context-breakdown-legend-item')].map((el) => ({
      bucket: el.dataset.bucket,
      text: el.textContent.replace(/\\s+/g, ' ').trim(),
      percent: el.querySelector('.context-breakdown-legend-percent')?.textContent?.trim() || '',
      dotColor: getComputedStyle(el.querySelector('.context-breakdown-legend-dot')).backgroundColor,
    }));
    const usedWrap = document.querySelector('.context-breakdown-bar-used')?.getBoundingClientRect();
    const startPct = (el) => parseFloat(el.style.insetInlineStart || el.style.left || '0');
    return {
      barWidth: barRect?.width || 0,
      barHeight: barRect?.height || 0,
      segments,
      free: free ? { left: startPct(free), width: parseFloat(free.style.width || '0'), rectWidth: free.getBoundingClientRect().width } : null,
      buffer: buffer ? { left: startPct(buffer), width: parseFloat(buffer.style.width || '0'), rectWidth: buffer.getBoundingClientRect().width, label: buffer.textContent.trim(), title: buffer.getAttribute('title') || '' } : null,
      threshold: threshold ? { left: startPct(threshold) } : null,
      usedWidth: usedWrap?.width || 0,
      legend,
      legendSum: legend.reduce((sum, item) => {
        const value = parseFloat(item.percent);
        return sum + (Number.isFinite(value) ? value : 0);
      }, 0),
    };
  })()`);
  ok(composition.barWidth > 100 && composition.barHeight >= 20, `stacked composition bar has visible size (${composition.barWidth}×${composition.barHeight})`);
  ok(composition.segments.length >= 6, `stacked bar has bucket segments (${composition.segments.length})`);
  const segmentSum = composition.segments.reduce((sum, seg) => sum + seg.widthPct, 0);
  ok(Math.abs(segmentSum - 87.5) < 0.6, `segment widths represent used share of the window (${segmentSum.toFixed(2)}%)`);
  ok(
    Math.abs(composition.usedWidth / composition.barWidth - 0.875) < 0.02,
    `rendered used bar width matches 87.5% (${(composition.usedWidth / composition.barWidth).toFixed(3)})`,
  );
  ok(
    composition.free && Math.abs(composition.free.width) < 0.01 && composition.free.rectWidth < 1,
    `free region is 0 when used tokens exceed the compaction limit (${composition.free?.width})`,
  );
  ok(
    composition.buffer &&
      composition.buffer.width > 12 &&
      composition.buffer.rectWidth > 0 &&
      /Auto-compact buffer/.test(composition.buffer.title) &&
      composition.buffer.label === "Buffer",
    `autocompact buffer region is distinct and labelled (${composition.buffer?.width}% / ${composition.buffer?.label})`,
  );
  ok(composition.buffer && Math.abs(composition.buffer.width - 12.8) < 0.2, `buffer width matches 2,048 / 16,000 (${composition.buffer?.width}%)`);
  ok(
    composition.threshold && Math.abs(composition.threshold.left - 87.2) < 0.2,
    `autocompact threshold marker sits at limit/window (${composition.threshold?.left}%)`,
  );
  ok(composition.legend.length >= 8, `legend lists buckets, free and buffer (${composition.legend.length} items)`);
  ok(
    composition.legend.some((item) => item.bucket === "system" && item.text.includes("System prompt")) &&
      composition.legend.some((item) => item.bucket === "tools" && item.text.includes("Tool definitions")) &&
      composition.legend.some((item) => item.bucket === "memory" && item.text.includes("Memory")) &&
      composition.legend.some((item) => item.bucket === "messages" && item.text.includes("Messages")) &&
      composition.legend.some((item) => item.bucket === "tool_outputs" && item.text.includes("Tool output")) &&
      composition.legend.some((item) => item.bucket === "attachments" && item.text.includes("Attachments")),
    "legend includes all positive buckets with labels",
  );
  ok(
    composition.legend.some((item) => item.bucket === "free" && item.text.includes("Free space") && item.text.includes("0.0%")) &&
      composition.legend.some((item) => item.bucket === "autocompact_buffer" && item.text.includes("Auto-compact buffer") && item.text.includes("2,048")),
    "legend includes free space and auto-compact buffer rows",
  );
  ok(Math.abs(composition.legendSum - 100) < 1.2, `legend percentages sum to ~100% including free + buffer (${composition.legendSum.toFixed(1)}%)`);
  ok(
    composition.segments.every((seg) => seg.color && seg.color !== "rgba(0, 0, 0, 0)") &&
      composition.legend.filter((item) => item.bucket !== "free" && item.bucket !== "autocompact_buffer").every((item) => item.dotColor && item.dotColor !== "rgba(0, 0, 0, 0)"),
    "segments and legend dots use visible theme colors",
  );

  // Bucket cards, estimated badges, expandable details.
  const buckets = await app.evaluate(`(() => {
    return [...document.querySelectorAll('.context-breakdown-bucket')].map((el) => ({
      id: el.dataset.bucket,
      label: el.querySelector('.context-breakdown-bucket-title span')?.textContent?.trim() || '',
      tokens: el.querySelector('.context-breakdown-bucket-tokens')?.textContent?.trim() || '',
      percent: el.querySelector('.context-breakdown-bucket-percent')?.textContent?.trim() || '',
      estimated: Boolean(el.querySelector('.context-breakdown-badge.is-estimated')),
      hasToggle: Boolean(el.querySelector('.context-breakdown-bucket-toggle')),
      toggleLabel: el.querySelector('.context-breakdown-bucket-toggle')?.textContent?.trim() || '',
      barWidth: el.querySelector('.context-breakdown-bucket-bar > span')?.style.width || '',
    }));
  })()`);
  ok(
    ["system", "tools", "memory", "messages", "tool_outputs", "attachments"].every((id) => buckets.some((bucket) => bucket.id === id)),
    "bucket cards render system/tools/memory/messages/tool_outputs/attachments",
  );
  ok(
    buckets.every((bucket) => bucket.label && bucket.tokens && /%$/.test(bucket.percent)),
    "each bucket card shows label, token count and percent",
  );
  ok(
    buckets.filter((bucket) => ["system", "tools", "memory", "messages", "tool_outputs", "attachments"].includes(bucket.id)).every((bucket) => bucket.estimated),
    "estimated badges are rendered on estimated buckets",
  );
  ok(
    buckets.some((bucket) => bucket.id === "messages" && bucket.hasToggle && /item/.test(bucket.toggleLabel)) &&
      buckets.some((bucket) => bucket.id === "memory" && bucket.hasToggle) &&
      buckets.some((bucket) => bucket.id === "tool_outputs" && bucket.hasToggle),
    "expandable buckets expose toggles with item counts",
  );

  const expandMessages = await app.evaluate(`(async () => {
    const toggle = document.querySelector('.context-breakdown-bucket[data-bucket="messages"] .context-breakdown-bucket-toggle');
    toggle?.click();
    await new Promise((r) => setTimeout(r, 80));
    const card = document.querySelector('.context-breakdown-bucket[data-bucket="messages"]');
    return {
      expanded: toggle?.getAttribute('aria-expanded'),
      items: [...(card?.querySelectorAll('.context-breakdown-items .context-breakdown-item') || [])].map((li) => li.textContent.replace(/\\s+/g, ' ').trim()),
      controls: toggle?.getAttribute('aria-controls'),
      panelExists: Boolean(document.getElementById(toggle?.getAttribute('aria-controls') || '')),
    };
  })()`);
  ok(expandMessages.expanded === "true" && expandMessages.controls && expandMessages.panelExists, "messages bucket toggle sets aria-expanded/aria-controls");
  ok(
    expandMessages.items.some((text) => text.includes("User messages")) &&
      expandMessages.items.some((text) => text.includes("Assistant messages")) &&
      expandMessages.items.some((text) => text.includes("Thinking")) &&
      expandMessages.items.some((text) => text.includes("Tool calls")),
    "messages details show user/assistant/thinking/tool-call sub-items: " + JSON.stringify(expandMessages.items),
  );

  // Expand memory and tool_outputs via keyboard to verify keyboard accessibility.
  await app.evaluate(`document.querySelector('.context-breakdown-bucket[data-bucket="memory"] .context-breakdown-bucket-toggle')?.focus()`);
  await app.key("Enter", "Enter", 13, "\r");
  await waitFor(
    () => app.evaluate(`document.querySelector('.context-breakdown-bucket[data-bucket="memory"] .context-breakdown-bucket-toggle')?.getAttribute('aria-expanded') === 'true'`),
    3000,
  );
  const detailItems = await app.evaluate(`(() => {
    const memory = document.querySelector('.context-breakdown-bucket[data-bucket="memory"]');
    const outputToggle = document.querySelector('.context-breakdown-bucket[data-bucket="tool_outputs"] .context-breakdown-bucket-toggle');
    outputToggle?.click();
    return {
      memoryItems: [...(memory?.querySelectorAll('.context-breakdown-items .context-breakdown-item') || [])].map((li) => li.textContent.replace(/\\s+/g, ' ').trim()),
      memoryExpanded: document.querySelector('.context-breakdown-bucket[data-bucket="memory"] .context-breakdown-bucket-toggle')?.getAttribute('aria-expanded'),
      messagesExpanded: document.querySelector('.context-breakdown-bucket[data-bucket="messages"] .context-breakdown-bucket-toggle')?.getAttribute('aria-expanded'),
    };
  })()`);
  ok(detailItems.memoryExpanded === "true" && detailItems.memoryItems.some((text) => text.includes("Memory snapshot")), "keyboard Enter expands memory bucket details");
  ok(detailItems.memoryItems.some((text) => text.includes("Project context snapshot")), "memory details include project context snapshot");
  await sleep(100);
  const outputItems = await app.evaluate(`(() => [...document.querySelectorAll('.context-breakdown-bucket[data-bucket="tool_outputs"] .context-breakdown-items .context-breakdown-item')].map((li) => li.textContent.replace(/\\s+/g, ' ').trim()))()`);
  ok(outputItems.some((text) => text.includes("read")) && outputItems.some((text) => text.includes("bash")), "tool output details list per-tool tokens: " + JSON.stringify(outputItems));

  // Collapse messages again and confirm aria-expanded false.
  const collapsed = await app.evaluate(`(async () => {
    const toggle = document.querySelector('.context-breakdown-bucket[data-bucket="messages"] .context-breakdown-bucket-toggle');
    toggle?.click();
    await new Promise((r) => setTimeout(r, 60));
    const card = document.querySelector('.context-breakdown-bucket[data-bucket="messages"]');
    return { expanded: toggle?.getAttribute('aria-expanded'), items: card?.querySelectorAll('.context-breakdown-items').length || 0 };
  })()`);
  ok(collapsed.expanded === "false" && collapsed.items === 0, "bucket toggle collapses details and updates aria-expanded");

  // Free/buffer cards + high-context hint + details cards.
  const extras = await app.evaluate(`(() => {
    const free = document.querySelector('.context-breakdown-free');
    const buffer = document.querySelector('.context-breakdown-buffer');
    const hint = document.querySelector('.context-breakdown-hint');
    const compactBtn = document.querySelector('.context-breakdown-compact');
    const newChatBtn = document.querySelector('.context-breakdown-new-chat');
    const topTools = [...document.querySelectorAll('.context-breakdown-top-tools .context-breakdown-detail-row')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim());
    const largest = [...document.querySelectorAll('.context-breakdown-largest .context-breakdown-detail-row')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim());
    const footnote = document.querySelector('.context-breakdown-footnote')?.textContent?.replace(/\\s+/g, ' ').trim() || '';
    return {
      freeText: free?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      bufferText: buffer?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      hintExists: Boolean(hint),
      hintThreshold: hint?.classList.contains('is-threshold') || false,
      hintText: hint?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      compactDisabled: compactBtn?.disabled ?? null,
      newChatExists: Boolean(newChatBtn),
      topTools,
      largest,
      footnote,
      warnings: document.querySelectorAll('.context-breakdown-warning').length,
    };
  })()`);
  ok(extras.freeText.includes("Free space") && extras.freeText.includes("0 tokens") && extras.freeText.includes("0.0% of window"), "free space card shows 0 tokens / 0.0% at threshold: " + extras.freeText);
  ok(extras.bufferText.includes("Auto-compact buffer") && extras.bufferText.includes("2,048 tokens") && extras.bufferText.includes("Reserved before compaction"), "buffer card shows reserved 2,048 tokens: " + extras.bufferText);
  ok(extras.bufferText.includes("13,952"), "buffer card explains the trigger limit (13,952 tokens)");
  ok(extras.hintExists && extras.hintThreshold && extras.hintText.includes("Auto-compact threshold reached"), "high-context hint appears at compaction threshold: " + extras.hintText);
  ok(extras.compactDisabled === false && extras.newChatExists, "hint exposes safe Compact now / New chat actions");
  ok(extras.topTools.some((row) => row.includes("read")) && extras.topTools.some((row) => row.includes("bash")), "top tools details render: " + JSON.stringify(extras.topTools));
  ok(extras.largest.length >= 1, `largest context items render (${extras.largest.length})`);
  ok(extras.footnote.includes("Percentages") && extras.footnote.includes("exact token ratios") && extras.footnote.includes("reconciled"), "footnote explains rounding, bar ratios and reconciliation");
  ok(extras.warnings === 0, "no warnings for a clean session");

  // Existing Context modal content and compaction controls remain.
  const preserved = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-card');
    const head = card?.querySelector('.context-usage-head')?.textContent?.trim() || '';
    const hasCompaction = Boolean(card?.querySelector('.compaction-bar, .compaction-section, input[type="range"]'));
    const hasSession = (card?.textContent || '').includes('Session');
    const title = card?.querySelector('.modal-title')?.textContent?.trim() || '';
    const modalClass = card?.className || '';
    const bodyClass = card?.querySelector('.panel-modal-context')?.className || '';
    return { head, hasCompaction, hasSession, title, modalClass, bodyClass };
  })()`);
  ok(preserved.title === "Context" && preserved.head.length > 0, "Context modal header/usage summary preserved");
  ok(preserved.hasCompaction && preserved.hasSession, "Context modal keeps compaction controls and session details");
  ok(/modal-card/.test(preserved.modalClass) && /panel-modal-context/.test(preserved.bodyClass), "Context modal keeps stable panel-modal-context class: " + preserved.bodyClass);

  // Refresh updates generatedAt and keeps numbers.
  const beforeRefresh = await readHero();
  await sleep(30);
  await app.evaluate(`document.querySelector('.context-breakdown-refresh')?.click()`);
  await waitFor(async () => {
    const state = await readHero();
    return state && !state.loading && state.generatedAt && state.generatedAt !== beforeRefresh.generatedAt;
  }, 5000);
  const afterRefresh = await readHero();
  ok(afterRefresh.percent === "87.5%" && afterRefresh.source === "mixed", "refresh keeps hero values consistent after reload");
  ok(afterRefresh.generatedAt !== beforeRefresh.generatedAt, "refresh button reloads breakdown snapshot (generatedAt changes)");

  // 1440×920 layout checks.
  await app.evaluate(`document.querySelector('.panel-modal-context')?.scrollTo(0, 0)`);
  await sleep(150);
  const layout1440 = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-card');
    const cr = card.getBoundingClientRect();
    const body = document.querySelector('.panel-modal-context');
    const root = document.querySelector('.context-breakdown');
    const bar = document.querySelector('.context-breakdown-bar');
    const refresh = document.querySelector('.context-breakdown-refresh').getBoundingClientRect();
    const percent = document.querySelector('.context-breakdown-percent').getBoundingClientRect();
    const cards = [...document.querySelectorAll('.context-breakdown-bucket')].map((el) => el.getBoundingClientRect());
    const lefts = new Set(cards.map((r) => Math.round(r.left)));
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      card: { left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom, width: cr.width, height: cr.height },
      bodyClientWidth: body.clientWidth,
      bodyScrollWidth: body.scrollWidth,
      rootClientWidth: root.clientWidth,
      rootScrollWidth: root.scrollWidth,
      barWidth: bar.getBoundingClientRect().width,
      refreshInCard: refresh.right <= cr.right + 1 && refresh.left >= cr.left - 1 && refresh.top >= cr.top - 1,
      percentInCard: percent.right <= cr.right + 1 && percent.left >= cr.left - 1,
      bucketColumns: lefts.size,
      hero: document.querySelector('.context-breakdown-hero')?.getBoundingClientRect().width || 0,
    };
  })()`);
  ok(
    layout1440.card.left >= -1 &&
      layout1440.card.top >= -1 &&
      layout1440.card.right <= layout1440.vw + 1 &&
      layout1440.card.bottom <= layout1440.vh + 1,
    `1440×920 modal fits viewport (${JSON.stringify(layout1440.card)})`,
  );
  ok(
    layout1440.bodyScrollWidth <= layout1440.bodyClientWidth + 1 &&
      layout1440.rootScrollWidth <= layout1440.rootClientWidth + 1,
    `1440×920 no horizontal overflow (body ${layout1440.bodyScrollWidth}/${layout1440.bodyClientWidth}, root ${layout1440.rootScrollWidth}/${layout1440.rootClientWidth})`,
  );
  ok(layout1440.refreshInCard && layout1440.percentInCard && layout1440.barWidth > 300, "1440×920 hero actions and bar are visible inside the modal");
  ok(layout1440.bucketColumns === 2, `1440×920 bucket cards use two columns (${layout1440.bucketColumns})`);
  await app.screenshot(artifactPath("context-breakdown-1440.png"));

  // Capture Nocturne surface colors before switching themes.
  const captureSurface = () =>
    app.evaluate(`(() => {
      const pick = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          color: cs.color,
          backgroundColor: cs.backgroundColor,
          backgroundImage: cs.backgroundImage,
          borderTopColor: cs.borderTopColor,
          borderLeftColor: cs.borderLeftColor,
        };
      };
      const root = getComputedStyle(document.documentElement);
      return {
        themeId: document.querySelector('.app')?.dataset.themeId || '',
        stage: root.getPropertyValue('--stage').trim(),
        panel: root.getPropertyValue('--panel').trim(),
        panelSoft: root.getPropertyValue('--panel-soft').trim(),
        accent: root.getPropertyValue('--accent').trim(),
        amber: root.getPropertyValue('--amber').trim(),
        hero: pick('.context-breakdown-hero'),
        bar: pick('.context-breakdown-bar-card'),
        barTrack: pick('.context-breakdown-bar'),
        bucket: pick('.context-breakdown-bucket'),
        buffer: pick('.context-breakdown-buffer'),
        free: pick('.context-breakdown-free'),
        source: pick('.context-breakdown-source'),
      };
    })()`);
  const nocturne = await captureSurface();
  ok(nocturne.themeId === "nocturne" && nocturne.stage.length > 0, `baseline theme is Nocturne (${nocturne.themeId}/${nocturne.stage})`);

  // 1024×600 layout checks.
  await metrics(1024, 600);
  await sleep(250);
  await app.evaluate(`document.querySelector('.panel-modal-context')?.scrollTo(0, 0)`);
  await sleep(120);
  const layout1024 = await app.evaluate(`(() => {
    const card = document.querySelector('.modal-card');
    const cr = card.getBoundingClientRect();
    const body = document.querySelector('.panel-modal-context');
    const root = document.querySelector('.context-breakdown');
    const bar = document.querySelector('.context-breakdown-bar');
    const refresh = document.querySelector('.context-breakdown-refresh').getBoundingClientRect();
    const hero = document.querySelector('.context-breakdown-hero').getBoundingClientRect();
    const percent = document.querySelector('.context-breakdown-percent').getBoundingClientRect();
    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      card: { left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom, width: cr.width, height: cr.height },
      bodyClientWidth: body.clientWidth,
      bodyScrollWidth: body.scrollWidth,
      bodyClientHeight: body.clientHeight,
      bodyScrollHeight: body.scrollHeight,
      rootClientWidth: root.clientWidth,
      rootScrollWidth: root.scrollWidth,
      barWidth: bar.getBoundingClientRect().width,
      refreshInCard: refresh.right <= cr.right + 1 && refresh.left >= cr.left - 1 && refresh.top >= cr.top - 1 && refresh.bottom <= cr.bottom + 1,
      heroInCard: hero.left >= cr.left - 1 && hero.right <= cr.right + 1,
      percentVisible: percent.width > 40 && percent.left >= cr.left - 1 && percent.right <= cr.right + 1,
    };
  })()`);
  ok(
    layout1024.card.left >= -1 &&
      layout1024.card.top >= -1 &&
      layout1024.card.right <= layout1024.vw + 1 &&
      layout1024.card.bottom <= layout1024.vh + 1,
    `1024×600 modal fits viewport (${JSON.stringify(layout1024.card)})`,
  );
  ok(
    layout1024.bodyScrollWidth <= layout1024.bodyClientWidth + 1 &&
      layout1024.rootScrollWidth <= layout1024.rootClientWidth + 1,
    `1024×600 no horizontal overflow (body ${layout1024.bodyScrollWidth}/${layout1024.bodyClientWidth}, root ${layout1024.rootScrollWidth}/${layout1024.rootClientWidth})`,
  );
  ok(layout1024.refreshInCard && layout1024.heroInCard && layout1024.percentVisible && layout1024.barWidth > 300, "1024×600 hero, percent, refresh and bar fit inside the modal");
  ok(layout1024.bodyScrollHeight > layout1024.bodyClientHeight, "1024×600 modal body scrolls vertically instead of clipping content");
  await app.screenshot(artifactPath("context-breakdown-1024.png"));

  // Restore 1440×920, switch to Forest Terminal, verify live recoloring.
  await metrics(1440, 920);
  await sleep(200);
  await app.evaluate(`window.piDesktop.themes.setActive('forest-terminal')`);
  await waitFor(() => app.evaluate(`document.querySelector('.app')?.dataset.themeId === 'forest-terminal'`), 5000);
  await sleep(300);
  await app.evaluate(`document.querySelector('.panel-modal-context')?.scrollTo(0, 0)`);
  await sleep(120);
  const forest = await captureSurface();
  ok(forest.themeId === "forest-terminal" && forest.stage !== nocturne.stage, `Forest Terminal theme applies (${forest.themeId}: ${nocturne.stage} → ${forest.stage})`);
  ok(
    forest.hero.backgroundImage !== nocturne.hero.backgroundImage &&
      forest.bucket.backgroundColor !== nocturne.bucket.backgroundColor &&
      forest.bucket.borderTopColor !== nocturne.bucket.borderTopColor,
    `breakdown hero/buckets recolor under Forest Terminal (${nocturne.bucket.backgroundColor}/${nocturne.bucket.borderTopColor} → ${forest.bucket.backgroundColor}/${forest.bucket.borderTopColor})`,
  );
  ok(
    forest.bar.backgroundColor !== nocturne.bar.backgroundColor &&
      forest.barTrack.backgroundColor !== nocturne.barTrack.backgroundColor &&
      forest.hero.backgroundImage !== nocturne.hero.backgroundImage,
    "bar card, bar track and hero backgrounds recolor under Forest Terminal",
  );
  ok(
    forest.buffer.borderLeftColor === nocturne.buffer.borderLeftColor &&
      forest.source.backgroundColor === nocturne.source.backgroundColor,
    "buffer and mixed badge keep the shared warning token while surfaces recolor",
  );
  ok(
    forest.accent !== nocturne.accent &&
      forest.stage !== nocturne.stage &&
      forest.panel !== nocturne.panel &&
      forest.panelSoft !== nocturne.panelSoft &&
      forest.amber.length > 0,
    `theme CSS variables changed before/after Forest Terminal (${nocturne.accent}/${nocturne.panel} → ${forest.accent}/${forest.panel})`,
  );
  await app.screenshot(artifactPath("context-breakdown-forest.png"));

  // Escape closes the modal (focus trap/handler preserved), ring remains usable.
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-card')`), 4000);
  ok(true, "Escape closes the Context modal");
  const ringAfter = await app.evaluate(`document.querySelector('.context-ring-btn')?.getBoundingClientRect().width > 0`);
  ok(ringAfter, "context ring remains after closing the modal");

  const errors = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(errors.length === 0, "console errors 0: " + JSON.stringify(errors.slice(0, 3)));
  console.log("CONTEXT_BREAKDOWN_UI_INFO", JSON.stringify({
    hero,
    segmentCount: composition.segments.length,
    legendCount: composition.legend.length,
    layout1440: { card: layout1440.card, body: [layout1440.bodyScrollWidth, layout1440.bodyClientWidth], columns: layout1440.bucketColumns },
    layout1024: { card: layout1024.card, bodyScroll: [layout1024.bodyScrollHeight, layout1024.bodyClientHeight], overflowX: [layout1024.bodyScrollWidth, layout1024.bodyClientWidth] },
    themes: { nocturne: nocturne.stage, forest: forest.stage },
    artifacts: {
      "1440": artifactPath("context-breakdown-1440.png"),
      "1024": artifactPath("context-breakdown-1024.png"),
      forest: artifactPath("context-breakdown-forest.png"),
    },
  }));
} catch (error) {
  ok(false, "unexpected error: " + (error?.stack || error));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    await mock?.close();
  } catch {}
  temp.cleanup();
}
if (finish("CONTEXT_BREAKDOWN_UI_OK")) process.exit(0);
process.exit(1);

/**
 * voice-settings-ui — v0.5.0 step 26: real Settings → Voice & Speech pane,
 * local-only provider cards (Telegram TinyASR + whisper.cpp), one-click
 * Download TinyASR install button (runtime + model, with busy/step/result
 * hooks), config persistence/permissions, composer mic capture HUD, local
 * transcription into the composer (auto-send OFF by default), track/
 * AudioContext/temp cleanup, 1440x920 + 1024x600 fit and zero console errors.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
  writeMockModelFiles,
  writePrefs,
  writeSessionFixture,
} from "../lib/index.mjs";

delete process.env.ELECTRON_RUN_AS_NODE;
const { ok, finish } = createReporter("voice-settings-ui");
const temp = makeTempEnv("pi-nook-voice-ui-");
const logs = [];
let mock;
let app;

const sttDir = path.join(temp.xdg, "pi-nook", "stt");
const configFile = path.join(sttDir, "config.json");
const fakeBin = path.join(temp.tmp, "fake-tinyasr");
const fakeModelsDir = path.join(temp.tmp, "fake-models");
const fakeArgsLog = path.join(temp.tmp, "fake-tinyasr-args.log");
const fakeWavCopy = path.join(temp.tmp, "captured-voice.wav");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

const shot = async (name) => {
  const file = artifactPath(name);
  await app.screenshot(file);
  console.log("ARTIFACT", file);
  return file;
};

const metrics = (width, height) =>
  app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

async function openSettings() {
  await app.evaluate(
    `window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', code: 'Comma', ctrlKey: true, bubbles: true, cancelable: true }))`,
  );
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.modal-settings'))`), 5000);
  await waitFor(() => app.evaluate(`(document.querySelector('.modal-title')?.textContent || '') === 'Settings'`), 4000);
  await sleep(180);
}

async function clickCategory(category) {
  await app.evaluate(`document.querySelector('.settings-tab[data-category="${category}"]')?.click()`);
  await waitFor(
    () =>
      app.evaluate(`(() => {
        const tab = document.querySelector('.settings-tab[data-category="${category}"]');
        const pane = document.querySelector('#settings-panel-${category}');
        return tab?.getAttribute('aria-selected') === 'true' && pane && !pane.hidden && pane.getClientRects().length > 0;
      })()`),
    5000,
  );
  await sleep(140);
}

async function setVoiceInput(field, value) {
  const done = await app.evaluate(`(() => {
    const el = document.querySelector('.voice-settings [data-voice-field="${field}"]');
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!done) throw new Error("Voice input not found: " + field);
  await sleep(80);
}

async function waitDisk(check, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return true;
    } catch {
      // file still being written
    }
    await sleep(60);
  }
  return false;
}

function parseWavHeader(file) {
  const bytes = readFileSync(file);
  const tag = (offset, len) => bytes.subarray(offset, offset + len).toString("ascii");
  return {
    size: bytes.length,
    riff: tag(0, 4),
    wave: tag(8, 4),
    fmt: tag(12, 4),
    format: bytes.readUInt16LE(20),
    channels: bytes.readUInt16LE(22),
    sampleRate: bytes.readUInt32LE(24),
    bitsPerSample: bytes.readUInt16LE(34),
    dataTag: tag(36, 4),
    dataSize: bytes.readUInt32LE(40),
  };
}

try {
  // Static PLAT-07: renderer path validation accepts Windows drive/UNC paths.
  const voiceSettingsSrc = readFileSync("src/components/VoiceSettings.tsx", "utf8");
  ok(
    voiceSettingsSrc.includes("isAbsoluteLocalPathForPlatform") &&
      voiceSettingsSrc.includes("export function pathError") &&
      voiceSettingsSrc.includes("isDrive") &&
      voiceSettingsSrc.includes("isUnc") &&
      !voiceSettingsSrc.includes('!raw.startsWith("/")'),
    "VoiceSettings accepts platform-absolute Windows drive/UNC paths instead of POSIX-only startsWith('/')",
  );

  // Fake local tinyasr binary: never touches the network, records its argv and
  // copies the WAV it receives so the test can prove format + temp cleanup.
  mkdirSync(fakeModelsDir, { recursive: true });
  writeFileSync(path.join(fakeModelsDir, "en-int4.tzf.gz"), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x01, 0x02, 0x03, 0x04]));
  writeFileSync(
    fakeBin,
    `#!/bin/sh
# Fake local TinyASR for UI eval — no network access.
printf '%s\\n' "$@" > "$FAKE_ARGS_LOG"
prev=""
input=""
for arg in "$@"; do
  if [ "$prev" = "--input" ]; then input="$arg"; fi
  prev="$arg"
done
if [ -n "$input" ] && [ -f "$input" ]; then cp "$input" "$FAKE_WAV_COPY"; fi
printf '{"text":"hello from local tinyasr","language":"en"}'
`,
  );
  chmodSync(fakeBin, 0o755);
  temp.env.FAKE_ARGS_LOG = fakeArgsLog;
  temp.env.FAKE_WAV_COPY = fakeWavCopy;

  mock = await startMockProvider(({ res, payload, helpers }) => {
    helpers.sendText(res, payload, "MOCK_PROVIDER_OK", { delayMs: 5 });
  });
  writeMockModelFiles(temp.agentDir, mock.url);
  chmodSync(path.join(temp.agentDir, "auth.json"), 0o600);
  const fixture = writeSessionFixture({
    agentDir: temp.agentDir,
    workspace: temp.workspace,
    sessionId: "77777777-7777-4777-8777-777777777777",
    prefix: "2026-02-11T00-00-00-000Z",
    turns: [{ text: "Voice fixture prompt", replyText: "Voice fixture reply" }],
  });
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
  await sleep(220);

  // 1. Settings → Voice & Speech at 1440x920: real local-only UI, no planned shells.
  await openSettings();
  await clickCategory("voice");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('#settings-panel-voice .voice-settings'))`), 6000);
  await sleep(320);

  const initial = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-voice');
    const settings = pane?.querySelector('.voice-settings');
    const trigger = (sel) => pane?.querySelector(sel);
    const rect = document.querySelector('.modal-settings')?.getBoundingClientRect();
    const hero = pane?.querySelector('.voice-hero')?.getBoundingClientRect();
    const grid = pane?.querySelector('.voice-provider-grid');
    const text = pane?.innerText || '';
    return {
      planned: pane?.querySelectorAll('.settings-planned').length || 0,
      categories: [...document.querySelectorAll('.settings-tab')].map((el) => el.dataset.category),
      selectedCategory: document.querySelector('.settings-tab[aria-selected="true"]')?.dataset?.category,
      sections: [...(pane?.querySelectorAll('[data-settings-section]') || [])].map((el) => el.dataset.settingsSection),
      ready: settings?.dataset.sttReady,
      autoSend: settings?.dataset.autoSend,
      heroText: pane?.querySelector('.voice-hero')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      noCloud: pane?.querySelector('[data-voice-no-cloud]')?.textContent?.trim() || '',
      privacy: pane?.querySelector('.voice-privacy-note')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      cards: [...(pane?.querySelectorAll('.voice-provider-card') || [])].map((el) => el.dataset.provider),
      providerOptionsCount: pane?.querySelectorAll('.voice-provider-card').length || 0,
      modelCard: Boolean(pane?.querySelector('.voice-model-card')),
      statusPills: [...(pane?.querySelectorAll('[data-stt-pill]') || [])].map((el) => ({ key: el.dataset.sttPill, cls: el.className, text: el.textContent.trim() })),
      nativeSelects: pane?.querySelectorAll('select').length || 0,
      languageTrigger: Boolean(trigger('.harness-select-trigger.voice-language-select')),
      providerTrigger: Boolean(trigger('.harness-select-trigger.voice-provider-select')),
      languageLabel: trigger('.harness-select-trigger.voice-language-select')?.textContent?.trim() || '',
      providerLabel: trigger('.harness-select-trigger.voice-provider-select')?.textContent?.trim() || '',
      autoSendToggle: trigger('[data-voice-toggle="auto-send"]')?.getAttribute('aria-checked'),
      fallbackToggle: trigger('[data-voice-toggle="fallback"]')?.getAttribute('aria-checked'),
      saveDisabled: Boolean(trigger('[data-voice-action="save"]')?.disabled),
      testDisabled: Boolean(trigger('[data-voice-action="test"]')?.disabled),
      downloadDisabled: Boolean(trigger('[data-voice-action="download"]')?.disabled),
      installBtnText: trigger('[data-voice-action="download"]')?.textContent?.replace(/\s+/g, ' ').trim() || '',
      installBtnProminent: Boolean(trigger('[data-voice-action="download"]')?.classList.contains('voice-install-btn')),
      installHint: pane?.querySelector('[data-voice-install-hint]')?.textContent?.trim() || '',
      installTarget: pane?.querySelector('[data-voice-install-target]')?.textContent?.trim() || '',
      modelOnlyBtn: Boolean(trigger('[data-voice-action="download-model"]')),
      hasApiKey: /api[_ ]?key/i.test([...pane?.querySelectorAll(".voice-field-label, .voice-input") || []].map((el) => (el.textContent || "") + " " + (el.getAttribute("placeholder") || "") + " " + (el.id || "")).join(" ")),
      hasOpenAi: /openai/i.test(text),
      hasRemoteUrl: [...(pane?.querySelectorAll("input") || [])].some((el) => /^https?:/i.test(el.value || "") || /^https?:/i.test(el.getAttribute("placeholder") || "")),
      modelDirText: pane?.querySelector('.voice-model-dir')?.textContent?.trim() || '',
      modal: rect ? { w: rect.width, h: rect.height, top: rect.top, left: rect.left } : null,
      heroInPane: Boolean(hero && rect && hero.left >= rect.left && hero.right <= rect.right + 1 && hero.width > 300),
      gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length : 0,
      paneScrollWidth: pane?.scrollWidth || 0,
      paneClientWidth: pane?.clientWidth || 0,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  })()`);

  ok(initial.selectedCategory === "voice" && initial.categories.includes("voice"), "Voice category selected in Settings 3.0 shell");
  ok(initial.planned === 0 && initial.heroText.length > 0, "Voice pane renders real VoiceSettings, not planned shells");
  ok(["dictation", "stt", "read-aloud"].every((id) => initial.sections.includes(id)), "Voice registry anchors preserved: " + initial.sections.join(","));
  ok(/On-device speech recognition — audio never leaves this PC/.test(initial.heroText), "Hero states on-device speech recognition and local audio");
  ok(/No cloud STT, no API keys and no remote endpoints/.test(initial.noCloud), "No-cloud note visible");
  ok(/Audio is processed locally; temporary files are deleted; audio and transcripts are never uploaded, logged or stored\./.test(initial.privacy), "Local-only privacy note visible");
  ok(initial.cards.length === 2 && initial.cards.includes("telegram-tinyasr") && initial.cards.includes("whisper-cpp"), "TinyASR primary + whisper.cpp fallback cards rendered");
  ok(initial.modelCard && initial.statusPills.length === 6, "6 provider status pills and TinyASR model card rendered");
  ok(initial.ready === "false" && initial.statusPills.filter((p) => p.cls.includes("is-missing")).length === 6, "Unconfigured environment reports all local providers missing");
  ok(initial.autoSend === "false" && initial.autoSendToggle === "false", "Auto-send defaults OFF in UI");
  ok(initial.fallbackToggle === "true", "Local whisper.cpp fallback enabled by default");
  ok(initial.nativeSelects === 0 && initial.languageTrigger && initial.providerTrigger, "Voice selects use app HarnessSelect, zero native selects");
  ok(/Auto detect/.test(initial.languageLabel), "Language defaults to Auto detect: " + initial.languageLabel);
  ok(/Auto \(Telegram TinyASR → local whisper\.cpp\)/.test(initial.providerLabel), "Provider defaults to local auto chain: " + initial.providerLabel);
  ok(initial.testDisabled && initial.saveDisabled === false, "Test disabled when unavailable; Save enabled with no path errors");
  ok(/Download TinyASR/.test(initial.installBtnText) && initial.installBtnProminent && initial.downloadDisabled === false, "One prominent Download TinyASR button is enabled by default: " + initial.installBtnText);
  ok(initial.modelOnlyBtn && initial.installTarget === "en-ru-uk.tzf.gz", "Default real official pack shown; separate model-only action kept");
  ok(/One click downloads the official TinyASR runtime and model pack/.test(initial.installHint) && !/https?:\/\//i.test(initial.installHint), "Install hint explains local one-click download without remote URLs");
  ok(!initial.hasApiKey && !initial.hasOpenAi && !initial.hasRemoteUrl, "Voice pane has no API key, OpenAI or remote endpoint fields");
  ok(initial.modal && initial.modal.w <= 1440 && initial.modal.h <= 920 && initial.heroInPane, "Voice modal fits 1440x920 and hero stays inside pane");
  ok(initial.gridColumns === 2 && initial.paneScrollWidth <= initial.paneClientWidth + 2 && initial.docOverflow <= 1, "Two-column provider grid fits with zero horizontal overflow");
  await shot("voice-settings-1440.png");

  // Provider HarnessSelect opens a custom menu with the three local options only.
  await app.evaluate(`document.querySelector('.harness-select-trigger.voice-provider-select')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.harness-select-menu'))`), 2500);
  const menu = await app.evaluate(`(() => {
    const menu = document.querySelector('.harness-select-menu');
    return {
      options: [...(menu?.querySelectorAll('.harness-select-option') || [])].map((el) => el.textContent.trim()),
      hasNativeSelect: Boolean(document.querySelector('.voice-settings select')),
    };
  })()`);
  ok(menu.options.length === 3 && menu.options.some((l) => /Telegram TinyASR/.test(l)) && menu.options.some((l) => /Local whisper\.cpp/.test(l)) && !menu.options.some((l) => /openai|cloud|remote/i.test(l)), "Provider menu lists only local TinyASR / whisper.cpp chain options: " + JSON.stringify(menu.options));
  await app.evaluate(`document.querySelector('.harness-select-trigger.voice-provider-select')?.focus()`);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.harness-select-menu') && Boolean(document.querySelector('.modal-settings'))`), 2500);
  ok(await app.evaluate(`document.querySelector('.harness-select-trigger.voice-provider-select')?.getAttribute('aria-expanded') === 'false' && document.activeElement === document.querySelector('.harness-select-trigger.voice-provider-select')`), "Escape closes provider menu, keeps Settings open and returns focus");

  // 2. Validation, model card, save and local status refresh.
  await setVoiceInput("tinyasr-model-pack", "../evil.tzf.gz");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-voice-error="tinyasr-model-pack"]'))`), 2500);
  const invalidPack = await app.evaluate(`({
    error: document.querySelector('[data-voice-error="tinyasr-model-pack"]')?.textContent?.trim() || '',
    downloadDisabled: Boolean(document.querySelector('[data-voice-action="download"]')?.disabled),
    saveDisabled: Boolean(document.querySelector('[data-voice-action="save"]')?.disabled),
  })`);
  ok(invalidPack.error.length > 0 && invalidPack.downloadDisabled && invalidPack.saveDisabled, "Invalid model pack name shows inline error and disables Download/Save");

  await setVoiceInput("tinyasr-bin", "https://example.com/tinyasr");
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-voice-error="tinyasr-bin"]'))`), 2500);
  ok(await app.evaluate(`Boolean(document.querySelector('[data-voice-action="save"]')?.disabled)`), "Remote URL in local binary path rejected with inline error");

  await setVoiceInput("tinyasr-model-pack", "en-int4.tzf.gz");
  await setVoiceInput("tinyasr-bin", fakeBin);
  await setVoiceInput("tinyasr-model-dir", fakeModelsDir);
  await waitFor(() => app.evaluate(`!document.querySelector('.voice-settings [data-voice-error]')`), 3000);
  const validForm = await app.evaluate(`({
    downloadDisabled: Boolean(document.querySelector('[data-voice-action="download"]')?.disabled),
    saveDisabled: Boolean(document.querySelector('[data-voice-action="save"]')?.disabled),
  })`);
  ok(!validForm.downloadDisabled && !validForm.saveDisabled, "Valid local paths and pack enable Download/Save");
  await app.evaluate(`document.querySelector('[data-voice-model-card="tinyasr"]')?.scrollIntoView({ block: 'center' })`);
  await sleep(180);
  await shot("voice-tinyasr-model-1440.png");

  await app.evaluate(`document.querySelector('[data-voice-action="save"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('[data-voice-save-status]')?.dataset?.voiceSaveStatus === 'ok'`), 5000);
  ok(await waitDisk(() => existsSync(configFile)), "Saving writes <config>/stt/config.json locally");
  const config = readJson(configFile);
  ok(config.provider === "auto" && config.fallbackEnabled === true && config.language === "auto" && config.autoSend === false, "Saved config defaults: auto chain, fallback on, language auto, autoSend false");
  ok(config.tinyasr?.binPath === fakeBin && config.tinyasr?.modelDir === fakeModelsDir && config.tinyasr?.modelPack === "en-int4.tzf.gz", "Saved config stores local TinyASR paths and pack");
  ok(!/apiKey|openai|baseUrl|endpoint|remoteUrl/i.test(readFileSync(configFile, "utf8")), "Saved STT config has no remote or secret fields");
  ok((statSync(sttDir).mode & 0o777) === 0o700, "STT config dir is 0700");
  ok((statSync(configFile).mode & 0o777) === 0o600, "STT config file is 0600");

  await waitFor(() => app.evaluate(`document.querySelector('.voice-settings')?.dataset?.sttReady === 'true'`), 5000);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-stt-pill="tinyasr-state"].is-ok'))`), 5000);
  const configured = await app.evaluate(`(() => {
    const pill = (key) => document.querySelector('[data-stt-pill="' + key + '"]');
    return {
      ready: document.querySelector('.voice-settings')?.dataset?.sttReady,
      tinyBinOk: pill('tinyasr-bin')?.classList.contains('is-ok'),
      tinyModelOk: pill('tinyasr-model')?.classList.contains('is-ok'),
      tinyStateText: pill('tinyasr-state')?.textContent?.trim() || '',
      whisperBinOk: pill('whisper-bin')?.classList.contains('is-ok'),
      whisperStateText: pill('whisper-state')?.textContent?.trim() || '',
      modelList: document.querySelector('[data-voice-models="installed"]')?.textContent?.trim() || '',
      testDisabled: Boolean(document.querySelector('[data-voice-action="test"]')?.disabled),
      autoSend: document.querySelector('.voice-settings')?.dataset?.autoSend,
    };
  })()`);
  ok(configured.ready === "true" && configured.tinyBinOk && configured.tinyModelOk && /Ready/.test(configured.tinyStateText), "TinyASR status flips to ready after saving local binary + model");
  ok(configured.whisperBinOk === false && /Not available/.test(configured.whisperStateText) && configured.testDisabled === false, "whisper.cpp stays unavailable (optional fallback); Test is enabled");
  ok(/Installed packs: en-int4\.tzf\.gz/.test(configured.modelList), "Installed local model pack listed: " + configured.modelList);
  ok(configured.autoSend === "false", "Auto-send still OFF after saving");

  await app.evaluate(`document.querySelector('[data-voice-action="test"]')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('[data-voice-test-status="ok"]'))`), 5000);
  const testText = await app.evaluate(`document.querySelector('[data-voice-test-status]')?.textContent?.trim() || ''`);
  ok(/Telegram TinyASR is ready/.test(testText), "Test local setup reports TinyASR ready: " + testText);

  // 3. Auto-send toggle persists true only after explicit save, then back OFF.
  await app.evaluate(`document.querySelector('[data-voice-toggle="auto-send"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.voice-settings')?.dataset?.autoSend === 'true'`), 2000);
  ok(readJson(configFile).autoSend === false, "Toggling auto-send does not persist until Save");
  await app.evaluate(`document.querySelector('[data-voice-action="save"]')?.click()`);
  ok(await waitDisk(() => readJson(configFile).autoSend === true), "Explicit Save persists autoSend=true");
  await waitFor(() => app.evaluate(`document.querySelector('[data-voice-toggle="auto-send"]')?.getAttribute('aria-checked') === 'true'`), 4000);
  await app.evaluate(`document.querySelector('[data-voice-toggle="auto-send"]')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.voice-settings')?.dataset?.autoSend === 'false'`), 2000);
  await app.evaluate(`document.querySelector('[data-voice-action="save"]')?.click()`);
  ok(await waitDisk(() => readJson(configFile).autoSend === false), "Save returns autoSend=false (default OFF restored)");

  // 4. 1024x600 fit with single-column provider cards.
  await metrics(1024, 600);
  await sleep(300);
  await app.evaluate(`(() => { const pane = document.querySelector('#settings-panel-voice'); if (pane) pane.scrollTop = 0; })()`);
  await sleep(150);
  const compact = await app.evaluate(`(() => {
    const pane = document.querySelector('#settings-panel-voice');
    const card = document.querySelector('.modal-settings')?.getBoundingClientRect();
    const grid = pane?.querySelector('.voice-provider-grid');
    const hero = pane?.querySelector('.voice-hero')?.getBoundingClientRect();
    const actions = pane?.querySelector('.voice-actions')?.getBoundingClientRect();
    return {
      modal: card ? { w: card.width, h: card.height, top: card.top, left: card.left } : null,
      columns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length : 0,
      paneOverflowX: (pane?.scrollWidth || 0) - (pane?.clientWidth || 0),
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      heroWithin: Boolean(hero && card && hero.left >= card.left && hero.right <= card.right + 1),
      actionsWithin: Boolean(actions && card && actions.right <= card.right + 1 && actions.left >= card.left),
      paneScrollable: (pane?.scrollHeight || 0) > (pane?.clientHeight || 0),
    };
  })()`);
  ok(compact.modal && compact.modal.w <= 1024 && compact.modal.h <= 600 && compact.modal.top >= 0 && compact.modal.left >= 0, "Settings modal fits 1024x600");
  ok(compact.columns === 1 && compact.paneOverflowX <= 2 && compact.docOverflow <= 1, "Provider cards collapse to one column with no horizontal overflow at 1024x600");
  ok(compact.heroWithin && compact.actionsWithin && compact.paneScrollable, "Voice content stays within the pane and scrolls vertically at 1024x600");
  await shot("voice-settings-1024.png");

  // 5. Back to 1440x920; close Settings; composer dictation with mocked mic.
  await metrics(1440, 920);
  await sleep(200);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.modal-settings')`), 4000);
  await sleep(160);

  await app.evaluate(`(() => {
    const ta = document.querySelector('.composer-input');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, 'Draft:');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    ta.setSelectionRange(6, 6);
  })()`);
  await sleep(120);

  const mockInstall = await app.evaluate(`(() => {
    window.__voiceMock = { tracks: [], contexts: [], processors: [], gumCalls: 0, denyNext: false, constraints: null };
    const mockGum = async (constraints) => {
      window.__voiceMock.gumCalls += 1;
      window.__voiceMock.constraints = constraints;
      if (window.__voiceMock.denyNext) {
        window.__voiceMock.denyNext = false;
        throw new DOMException('Permission denied', 'NotAllowedError');
      }
      const track = { kind: 'audio', stopped: false, stop() { this.stopped = true; }, addEventListener() {}, removeEventListener() {} };
      window.__voiceMock.tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
    };
    if (!navigator.mediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {} });
    }
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, writable: true, value: mockGum });
    class FakeAudioContext {
      constructor() {
        this.sampleRate = 48000;
        this.state = 'running';
        this.destination = { connect() {}, disconnect() {} };
        this.closed = false;
        window.__voiceMock.contexts.push(this);
      }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createScriptProcessor() {
        const node = { connect() {}, disconnect() {}, onaudioprocess: null };
        window.__voiceMock.processors.push(node);
        return node;
      }
      createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
      close() { this.state = 'closed'; this.closed = true; return Promise.resolve(); }
      resume() { this.state = 'running'; return Promise.resolve(); }
    }
    window.AudioContext = FakeAudioContext;
    window.webkitAudioContext = FakeAudioContext;
    return { hasMediaDevices: Boolean(navigator.mediaDevices), gum: typeof navigator.mediaDevices.getUserMedia };
  })()`);
  ok(mockInstall.hasMediaDevices && mockInstall.gum === "function", "Test installed mock audio devices (app permission gate untouched)");

  const beforeMessages = await app.evaluate(`document.querySelectorAll('.message-user').length`);
  ok(await app.evaluate(`Boolean(document.querySelector('.composer-voice-btn'))`), "Composer renders the voice dictation mic button");

  await app.evaluate(`document.querySelector('.composer-voice-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.composer-voice-hud')?.dataset?.voiceState === 'recording'`), 4000);
  const recording = await app.evaluate(`(() => {
    const btn = document.querySelector('.composer-voice-btn');
    const hud = document.querySelector('.composer-voice-hud');
    return {
      pressed: btn?.getAttribute('aria-pressed'),
      btnClass: btn?.className || '',
      label: hud?.querySelector('.composer-voice-label')?.textContent?.trim() || '',
      hasStop: Boolean(hud?.querySelector('.composer-voice-action.is-stop')),
      hasCancel: Boolean(hud?.querySelector('.composer-voice-action.composer-voice-cancel')),
      hasPulse: Boolean(hud?.querySelector('.composer-voice-pulse')),
      gumCalls: window.__voiceMock.gumCalls,
      constraints: window.__voiceMock.constraints,
      tracks: window.__voiceMock.tracks.length,
      contexts: window.__voiceMock.contexts.length,
    };
  })()`);
  ok(recording.pressed === "true" && /is-recording/.test(recording.btnClass), "Mic button reflects recording state");
  ok(/Recording locally/.test(recording.label) && recording.hasStop && recording.hasCancel && recording.hasPulse, "Recording HUD shows pulse, local label, Stop & Cancel");
  ok(recording.gumCalls === 1 && recording.constraints && recording.constraints.audio === true && !("video" in recording.constraints), "getUserMedia called once with audio-only constraints after click");
  ok(recording.tracks === 1 && recording.contexts === 1, "One audio track and one AudioContext created for the session");

  const fed = await app.evaluate(`(() => {
    const processor = window.__voiceMock.processors[0];
    if (!processor || typeof processor.onaudioprocess !== 'function') return { ok: false };
    for (let c = 0; c < 8; c++) {
      const data = new Float32Array(4096);
      for (let i = 0; i < data.length; i++) data[i] = Math.sin((i + c * 4096) * 2 * Math.PI * 440 / 48000) * 0.35;
      processor.onaudioprocess({ inputBuffer: { getChannelData: () => data } });
    }
    return { ok: true };
  })()`);
  ok(fed.ok, "Mock PCM frames fed through ScriptProcessor");
  await sleep(320);
  const timerText = await app.evaluate(`document.querySelector('[data-voice-timer]')?.textContent?.trim() || ''`);
  ok(/^\d+:\d{2}$/.test(timerText), "Recording timer renders mm:ss: " + timerText);
  await shot("voice-composer-1440.png");

  await app.evaluate(`document.querySelector('.composer-voice-action.is-stop')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.composer-voice-hud') && document.querySelector('.composer-input')?.value === 'Draft: hello from local tinyasr'`), 8000);
  const afterVoice = await app.evaluate(`(() => ({
    value: document.querySelector('.composer-input')?.value,
    users: document.querySelectorAll('.message-user').length,
    hud: Boolean(document.querySelector('.composer-voice-hud')),
    error: document.querySelector('.composer-voice-error')?.textContent?.trim() || '',
    pressed: document.querySelector('.composer-voice-btn')?.getAttribute('aria-pressed'),
    tracksStopped: window.__voiceMock.tracks.every((t) => t.stopped),
    trackCount: window.__voiceMock.tracks.length,
    contextsClosed: window.__voiceMock.contexts.every((c) => c.closed),
    contextCount: window.__voiceMock.contexts.length,
    processorDetached: window.__voiceMock.processors.every((p) => p.onaudioprocess === null),
  }))()`);
  ok(afterVoice.value === "Draft: hello from local tinyasr" && !afterVoice.hud && afterVoice.error === "", "Transcript inserted at the composer cursor without errors");
  ok(afterVoice.users === beforeMessages, "Auto-send OFF: transcript stays in the composer and is not sent (" + beforeMessages + " -> " + afterVoice.users + ")");
  ok(afterVoice.tracksStopped && afterVoice.trackCount === 1 && afterVoice.contextsClosed && afterVoice.contextCount === 1 && afterVoice.processorDetached, "Audio track stopped and AudioContext closed after stop");
  ok(afterVoice.pressed === "false" && readJson(configFile).autoSend === false, "Mic button back to idle and config autoSend remains false");

  const args = readFileSync(fakeArgsLog, "utf8").split("\n").filter(Boolean);
  const wavArg = args[5] || "";
  ok(
    JSON.stringify(args.slice(0, 4)) === JSON.stringify(["--model", path.join(fakeModelsDir, "en-int4.tzf.gz"), "--language", "auto"]) && args[4] === "--input" && args[6] === "--json" && args.length === 7,
    "Local TinyASR invoked with fixed argv (model path/language/input/json): " + JSON.stringify(args),
  );
  ok(wavArg.startsWith(path.join(sttDir, "tmp") + path.sep) && wavArg.endsWith(".wav") && existsSync(fakeWavCopy), "Temp WAV written under <config>/stt/tmp and handed to local binary: " + wavArg);
  const wavHeader = parseWavHeader(fakeWavCopy);
  ok(wavHeader.riff === "RIFF" && wavHeader.wave === "WAVE" && wavHeader.fmt === "fmt " && wavHeader.dataTag === "data", "Captured WAV has canonical RIFF/WAVE chunks");
  ok(wavHeader.format === 1 && wavHeader.channels === 1 && wavHeader.sampleRate === 16000 && wavHeader.bitsPerSample === 16, "Captured WAV is 16 kHz mono PCM16: " + JSON.stringify(wavHeader));
  const durationSec = wavHeader.dataSize / 2 / wavHeader.sampleRate;
  ok(durationSec > 0.55 && durationSec < 0.85, "Captured WAV duration matches ~0.68s of fed 48kHz PCM (" + durationSec.toFixed(2) + "s)");
  ok(!existsSync(wavArg), "Temporary recording WAV deleted after local transcription");
  await waitFor(() => {
    try {
      return readdirSync(path.join(sttDir, "tmp")).length === 0;
    } catch {
      return true;
    }
  }, 3000);
  ok(readdirSync(path.join(sttDir, "tmp")).length === 0, "STT temp directory is empty after transcription");

  // 6. Mic permission denied surfaces an inline error, no HUD.
  await app.evaluate(`window.__voiceMock.denyNext = true`);
  await app.evaluate(`document.querySelector('.composer-voice-btn')?.click()`);
  await waitFor(() => app.evaluate(`Boolean(document.querySelector('.composer-voice-error'))`), 4000);
  const denied = await app.evaluate(`(() => ({
    error: document.querySelector('.composer-voice-error')?.textContent?.trim() || '',
    hud: Boolean(document.querySelector('.composer-voice-hud')),
    tracks: window.__voiceMock.tracks.length,
  }))()`);
  ok(/Microphone permission was denied/.test(denied.error) && !denied.hud && denied.tracks === 1, "Denied mic permission shows inline error without creating tracks or HUD");
  await app.evaluate(`document.querySelector('.composer-voice-error-dismiss')?.click()`);
  await waitFor(() => app.evaluate(`!document.querySelector('.composer-voice-error')`), 2000);

  // 7. Escape cancels recording and cleans up tracks/context.
  await app.evaluate(`document.querySelector('.composer-voice-btn')?.click()`);
  await waitFor(() => app.evaluate(`document.querySelector('.composer-voice-hud')?.dataset?.voiceState === 'recording'`), 4000);
  await app.key("Escape", "Escape", 27);
  await waitFor(() => app.evaluate(`!document.querySelector('.composer-voice-hud')`), 3000);
  const cancelled = await app.evaluate(`(() => ({
    value: document.querySelector('.composer-input')?.value,
    error: Boolean(document.querySelector('.composer-voice-error')),
    tracks: window.__voiceMock.tracks.length,
    allStopped: window.__voiceMock.tracks.every((t) => t.stopped),
    contexts: window.__voiceMock.contexts.length,
    allClosed: window.__voiceMock.contexts.every((c) => c.closed),
  }))()`);
  ok(cancelled.value === "Draft: hello from local tinyasr" && !cancelled.error, "Escape cancel leaves composer text untouched with no error");
  ok(cancelled.tracks === 2 && cancelled.allStopped && cancelled.contexts === 2 && cancelled.allClosed, "Escape cancel releases tracks and closes AudioContext");
  ok(await app.evaluate(`document.querySelectorAll('.message-user').length`) === beforeMessages, "No message sent during denied/cancel flows");

  const badConsole = app.consoleEvents.filter((e) => e.type === "error" || e.type === "exception" || e.type === "log-error");
  ok(badConsole.length === 0, "zero console errors during voice flow: " + JSON.stringify(badConsole.slice(0, 3)));
} catch (error) {
  ok(false, error instanceof Error ? error.stack || error.message : String(error));
  console.error(logs.join("").slice(-1800));
} finally {
  try {
    await app?.stop();
  } catch {}
  try {
    mock?.server?.closeAllConnections?.();
    mock?.server?.close?.();
  } catch {}
  try {
    temp.cleanup();
  } catch {}
  const passed = finish();
  process.exit(passed ? 0 : 1);
}

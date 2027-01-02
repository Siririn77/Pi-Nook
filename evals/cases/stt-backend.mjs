/**
 * stt-backend — fully local speech-to-text backend contract (v0.5.0 step 26):
 * `<configRoot>/stt/config.json` (0700 dir, 0600 atomic, 256 KB, corrupt
 * fallback, strict local-only schema with no remote/secret fields), autoSend
 * default OFF, local binary/model detection (PATH/env/config) and setup error
 * codes, TinyASR primary mock success + argv/temp cleanup, whisper.cpp local
 * fallback mock, failure fallback, provider override and fallbackEnabled=false,
 * structured all-fail attempts, WAV validation, concurrency lock + cancel +
 * timeout, NO network during transcription and NO audio/transcript logging,
 * explicit model-pack download (allowlist/URL/redirect/gzip/size/atomic), and
 * IPC/preload/types/store/UI/CSS wiring.
 */
import { build } from "../../node_modules/esbuild/lib/main.js";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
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
const eq = (actual, expected, msg) => {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  checks += 1;
  if (a !== b) throw new Error(`ASSERT: ${msg}\n  actual:   ${a}\n  expected: ${b}`);
};
async function expectThrow(fn, code, label, re) {
  let err = null;
  try {
    await fn();
  } catch (error) {
    err = error;
  }
  ok(err instanceof Error, "throws: " + label);
  if (err) {
    ok(err.code === code, `${label} throws code ${code} (got ${err.code}: ${err.message})`);
    if (re) ok(re.test(err.message), `${label} message matches ${re}: ${err.message}`);
    ok(!/Error invoking remote/.test(err.message), `${label} error is sanitized`);
  }
  return err;
}

const tmp = mkdtempSync(path.join(os.tmpdir(), "stt-backend-"));
const wavBundle = path.join(tmp, "wav.mjs");
const sttBundle = path.join(tmp, "stt.mjs");
const modeOf = (file) => statSync(file).mode & 0o777;

const makeExecutable = (file, content = "#!/bin/sh\nexit 0\n") => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, { mode: 0o755 });
  chmodSync(file, 0o755);
  return file;
};

const makeWav = ({ sampleRate = 16000, channels = 1, frames = 16000, freq = 440, amplitude = 0.5 } = {}) => {
  const dataSize = frames * channels * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  for (let frame = 0; frame < frames; frame += 1) {
    for (let c = 0; c < channels; c += 1) {
      const value = amplitude * Math.sin((2 * Math.PI * freq * frame) / sampleRate);
      buf.writeInt16LE(Math.round(value * 32767), 44 + (frame * channels + c) * 2);
    }
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
};

const makeFloatWav = () => {
  const dataSize = 16000 * 4;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20); // IEEE float
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(16000 * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(32, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
};

const makeExec = (fn) => {
  const calls = [];
  const exec = (file, args, options) => {
    const call = { file, args: [...args], options, killed: false };
    calls.push(call);
    const out = fn ? fn(call, calls.length - 1) || {} : {};
    const handle = {
      promise: out.promise || Promise.resolve({ stdout: out.stdout ?? "" }),
      kill:
        out.kill ||
        (() => {
          call.killed = true;
        }),
    };
    call.handle = handle;
    return handle;
  };
  exec.calls = calls;
  return exec;
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

try {
  await build({ entryPoints: ["src/lib/wav.ts"], bundle: true, format: "esm", outfile: wavBundle, platform: "node" });
  await build({ entryPoints: ["electron/stt.ts"], bundle: true, format: "esm", outfile: sttBundle, platform: "node" });
  const wav = await import(pathToFileURL(wavBundle).href);
  const stt = await import(pathToFileURL(sttBundle).href);
  const {
    SttError,
    SttService,
    createSttService,
    loadSttConfig,
    saveSttConfig,
    normalizeSttConfig,
    defaultSttConfig,
    buildSttStatus,
    sttConfigPath,
    sttDir,
    sttTmpDir,
    sttModelsDir,
    sttBinDir,
    downloadTinyasrModel,
    installTinyasr,
    tinyasrModelUrl,
    tinyasrHelperUrl,
    isAllowedModelPack,
    isAllowedModelHost,
    isAllowedHelperPack,
    isAllowedBinaryHost,
    STT_PROVIDERS,
    STT_MAX_CONFIG_BYTES,
    STT_MAX_OUTPUT_BYTES,
    STT_MAX_MODEL_BYTES,
    STT_MAX_HELPER_BYTES,
    STT_MAX_BINARY_BYTES,
    STT_TRANSCRIBE_TIMEOUT_MS,
    STT_TINYASR_WASM_COMMIT,
    STT_TINYASR_WASM_URL,
    STT_TINYASR_MODEL_REVISION,
    STT_TINYASR_DEFAULT_PACK,
    STT_TINYASR_HELPER_PACKS,
    STT_TINYASR_BINARY_ALLOWED_HOSTS,
    STT_MODEL_ALLOWED_HOSTS,
    STT_TINYASR_RUNNER_FILENAME,
    STT_TINYASR_WASM_FILENAME,
    STT_TINYASR_RUNNER_SOURCE,
  } = stt;

  const envFor = (binDir, extra = {}) => ({ PATH: binDir, ...extra });
  const wavB64 = wav.bytesToBase64(makeWav());
  const noFetch = () => {
    throw new Error("NETWORK ACCESS DURING TRANSCRIPTION");
  };

  // -------------------------------------------------------------------------
  // 1. Defaults: local-only, autoSend OFF, no directories created on load.
  // -------------------------------------------------------------------------
  eq(
    defaultSttConfig(),
    {
      version: 1,
      provider: "auto",
      fallbackEnabled: true,
      language: "auto",
      autoSend: false,
      tinyasr: {},
      whisper: {},
    },
    "defaultSttConfig exact local-only defaults",
  );
  ok(defaultSttConfig().autoSend === false, "autoSend defaults to false");
  eq([...STT_PROVIDERS], ["auto", "telegram-tinyasr", "whisper-cpp"], "only local providers are allowed");
  ok(STT_TRANSCRIBE_TIMEOUT_MS === 60_000, "transcription timeout 60s");
  ok(STT_MAX_OUTPUT_BYTES === 2 * 1024 * 1024, "output cap 2 MB");
  ok(STT_MAX_MODEL_BYTES === 64 * 1024 * 1024, "model cap 64 MiB");
  ok(STT_MAX_CONFIG_BYTES === 256 * 1024, "config cap 256 KB");

  const emptyRoot = path.join(tmp, "empty", "pi-nook");
  eq(loadSttConfig(emptyRoot), defaultSttConfig(), "missing config loads defaults");
  ok(!existsSync(emptyRoot), "loading missing config does not create directories");
  ok(sttConfigPath(emptyRoot) === path.join(emptyRoot, "stt", "config.json"), "config path is <configRoot>/stt/config.json");
  ok(sttDir(emptyRoot) === path.join(emptyRoot, "stt"), "stt dir under config root");
  ok(sttTmpDir(emptyRoot) === path.join(emptyRoot, "stt", "tmp"), "tmp dir under stt");
  ok(sttModelsDir(emptyRoot) === path.join(emptyRoot, "stt", "models"), "models dir under stt");

  // -------------------------------------------------------------------------
  // 2. Config persistence: 0700 dir, 0600 atomic file, no temp artifacts.
  // -------------------------------------------------------------------------
  const root = path.join(tmp, "config", "pi-nook");
  const binDir = path.join(tmp, "bin-empty");
  mkdirSync(binDir, { recursive: true });
  const tinyBin = makeExecutable(path.join(tmp, "bin-tiny", "tinyasr"));
  const tinyModelDir = path.join(tmp, "tiny-models");
  mkdirSync(tinyModelDir, { recursive: true, mode: 0o700 });
  const tinyPack = path.join(tinyModelDir, "en-int4.tzf.gz");
  writeFileSync(tinyPack, Buffer.from([0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4]), { mode: 0o600 });
  const whisperBin = makeExecutable(path.join(tmp, "bin-whisper", "whisper-cli"));
  const whisperModel = path.join(tmp, "models", "ggml-base.en.bin");
  mkdirSync(path.dirname(whisperModel), { recursive: true });
  writeFileSync(whisperModel, Buffer.from("GGML-MODEL-BYTE-DATA"), { mode: 0o600 });

  const fullConfig = {
    version: 1,
    provider: "auto",
    fallbackEnabled: true,
    language: "auto",
    autoSend: false,
    tinyasr: { binPath: tinyBin, modelDir: tinyModelDir, modelPack: "en-int4.tzf.gz" },
    whisper: { binPath: whisperBin, modelPath: whisperModel },
  };
  const saved = saveSttConfig(root, fullConfig);
  eq(saved.tinyasr, fullConfig.tinyasr, "tinyasr paths preserved");
  eq(saved.whisper, fullConfig.whisper, "whisper paths preserved");
  eq(saved.autoSend, false, "saved autoSend false");
  ok(existsSync(sttConfigPath(root)), "config.json created");
  ok(modeOf(sttDir(root)) === 0o700, "stt dir mode 0700");
  ok(modeOf(sttConfigPath(root)) === 0o600, "config.json mode 0600");
  ok(readdirSync(sttDir(root)).every((name) => !name.endsWith(".tmp")), "no temp artifacts after config save");
  eq(loadSttConfig(root), saved, "loadSttConfig round-trips");
  const onDisk = readFileSync(sttConfigPath(root), "utf8");
  ok(!/openai|apiKey|api_key|baseUrl|base_url|endpoint|remoteUrl|token/i.test(onDisk), "config.json has no remote/secret provider fields: " + onDisk);
  ok(!/https?:\/\//i.test(onDisk), "config.json has no URLs");
  chmodSync(sttConfigPath(root), 0o644);
  saveSttConfig(root, { ...saved, autoSend: true });
  ok(modeOf(sttConfigPath(root)) === 0o600, "re-save restores 0600 permissions");
  ok(loadSttConfig(root).autoSend === true, "autoSend persists when explicitly enabled");
  saveSttConfig(root, fullConfig);

  // -------------------------------------------------------------------------
  // 3. Strict validation rejects unknown, remote, secret, malformed fields.
  // -------------------------------------------------------------------------
  const before = readFileSync(sttConfigPath(root), "utf8");
  await expectThrow(() => normalizeSttConfig(null), "EINVAL", "null config");
  await expectThrow(() => normalizeSttConfig([]), "EINVAL", "array config");
  await expectThrow(() => normalizeSttConfig("auto"), "EINVAL", "string config");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, version: 2 }), "EINVAL", "version 2");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, remoteProvider: "openai" }), "EINVAL", "unknown top-level remote field");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, apiKey: "sk-1234567890abcdefghijklmnop" }), "EINVAL", "unknown apiKey field");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, baseUrl: "https://api.example.com/v1" }), "EINVAL", "unknown baseUrl field");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, endpoint: "https://example.com" }), "EINVAL", "unknown endpoint field");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, provider: "openai" }), "EINVAL", "openai provider rejected");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, provider: "cloud" }), "EINVAL", "cloud provider rejected");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, provider: "remote" }), "EINVAL", "remote provider rejected");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, provider: "whisper-api" }), "EINVAL", "whisper API provider rejected");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, tinyasr: { ...fullConfig.tinyasr, apiKey: "sk-1234567890abcdefghijklmnop" } }), "EINVAL", "unknown tinyasr field");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, tinyasr: { ...fullConfig.tinyasr, endpoint: "https://example.com" } }), "EINVAL", "unknown tinyasr endpoint field");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, whisper: { ...fullConfig.whisper, model: "tiny" } }), "EINVAL", "unknown whisper field");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, tinyasr: { ...fullConfig.tinyasr, binPath: "relative/tinyasr" } }), "EINVAL", "relative binPath");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, tinyasr: { ...fullConfig.tinyasr, binPath: "https://example.com/tinyasr" } }), "EINVAL", "URL binPath rejected");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, tinyasr: { ...fullConfig.tinyasr, binPath: "/usr/../bin/tinyasr" } }), "EINVAL", "parent segments rejected");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, tinyasr: { ...fullConfig.tinyasr, binPath: `/tmp/api_key=${"a".repeat(16)}` } }), "ESECRET", "secret in path rejected");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, tinyasr: { ...fullConfig.tinyasr, binPath: "/" + "a".repeat(1100) } }), "EINVAL", "overlong path rejected");
  for (const pack of ["../evil.tzf.gz", "ENV.tzf.gz", "foo/bar.tzf.gz", "model.tzf.gz.exe", "model.tzf", "a".repeat(33) + ".tzf.gz", "a b.tzf.gz", "model.tzf.gz?x=1"]) {
    await expectThrow(() => saveSttConfig(root, { ...fullConfig, tinyasr: { ...fullConfig.tinyasr, modelPack: pack } }), "EINVAL", `bad modelPack ${pack}`);
  }
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, autoSend: "true" }), "EINVAL", "non-boolean autoSend");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, fallbackEnabled: 1 }), "EINVAL", "non-boolean fallbackEnabled");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, language: "English" }), "EINVAL", "invalid language");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, language: "en_US" }), "EINVAL", "underscore language rejected");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, tinyasr: "nope" }), "EINVAL", "non-object tinyasr");
  await expectThrow(() => saveSttConfig(root, { ...fullConfig, whisper: [] }), "EINVAL", "array whisper");
  ok(readFileSync(sttConfigPath(root), "utf8") === before, "failed config saves do not modify config.json");
  for (const lang of ["auto", "en", "ru", "zh", "pt-BR", "de"]) {
    const cfg = normalizeSttConfig({ ...fullConfig, language: lang });
    ok(cfg.language === lang, `language ${lang} accepted`);
  }
  eq(normalizeSttConfig({}).autoSend, false, "normalizeSttConfig empty object defaults autoSend false");
  eq(normalizeSttConfig({ provider: "auto" }).provider, "auto", "normalizeSttConfig provider default auto");

  // -------------------------------------------------------------------------
  // 4. Corrupt / oversized / remote-field config falls back to local defaults.
  // -------------------------------------------------------------------------
  const corruptRoot = path.join(tmp, "corrupt", "pi-nook");
  const corruptFile = sttConfigPath(corruptRoot);
  mkdirSync(path.dirname(corruptFile), { recursive: true, mode: 0o700 });
  writeFileSync(corruptFile, "{not json", { mode: 0o600 });
  eq(loadSttConfig(corruptRoot), defaultSttConfig(), "corrupt JSON falls back to defaults");
  writeFileSync(corruptFile, JSON.stringify({ ...fullConfig, provider: "openai" }), { mode: 0o600 });
  eq(loadSttConfig(corruptRoot), defaultSttConfig(), "remote provider in stored config falls back to defaults");
  writeFileSync(corruptFile, JSON.stringify({ ...fullConfig, apiKey: "sk-1234567890abcdefghijklmnop" }), { mode: 0o600 });
  eq(loadSttConfig(corruptRoot).autoSend, false, "unknown stored field falls back to defaults");
  writeFileSync(corruptFile, JSON.stringify({ ...fullConfig, autoSend: "yes" }), { mode: 0o600 });
  eq(loadSttConfig(corruptRoot).autoSend, false, "malformed stored autoSend falls back to false");
  writeFileSync(corruptFile, Buffer.alloc(STT_MAX_CONFIG_BYTES + 16, 0x20), { mode: 0o600 });
  eq(loadSttConfig(corruptRoot), defaultSttConfig(), "oversized config file falls back to defaults");
  writeFileSync(corruptFile, Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from(JSON.stringify(fullConfig))]), { mode: 0o600 });
  eq(loadSttConfig(corruptRoot).tinyasr.binPath, tinyBin, "BOM-prefixed config parsed");

  // -------------------------------------------------------------------------
  // 5. Status detection: PATH/env/config binaries and local models.
  // -------------------------------------------------------------------------
  const detectRoot = path.join(tmp, "detect", "pi-nook");
  const emptyBinDir = path.join(tmp, "bin-none");
  mkdirSync(emptyBinDir, { recursive: true });
  const emptyStatus = buildSttStatus(detectRoot, defaultSttConfig(), envFor(emptyBinDir));
  ok(emptyStatus.localOnly === true, "status is marked localOnly");
  ok(emptyStatus.autoSend === false, "status autoSend false by default");
  ok(emptyStatus.tinyasr.available === false && emptyStatus.tinyasr.errorCode === "TINYASR_UNAVAILABLE" && emptyStatus.tinyasr.binFound === false, "tinyasr unavailable without binary");
  ok(/github\.com\/dkaraush\/tinyasr/.test(emptyStatus.tinyasr.error || ""), "tinyasr setup error points to local build instructions");
  ok(emptyStatus.whisper.available === false && emptyStatus.whisper.errorCode === "WHISPER_UNAVAILABLE", "whisper unavailable without binary");
  eq(emptyStatus.chain, ["telegram-tinyasr", "whisper-cpp"], "default chain TinyASR -> whisper.cpp");
  eq(emptyStatus.activeChain, [], "no active providers when nothing is installed");
  ok(emptyStatus.modelsDir === sttModelsDir(detectRoot), "models dir default reported");

  // TinyASR found on PATH; model missing -> MODEL_MISSING.
  const pathBinDir = path.join(tmp, "bin-path");
  makeExecutable(path.join(pathBinDir, "tinyasr"));
  const pathStatus = buildSttStatus(detectRoot, defaultSttConfig(), envFor(pathBinDir));
  ok(pathStatus.tinyasr.binFound === true && pathStatus.tinyasr.binSource === "path", "tinyasr detected on PATH");
  ok(pathStatus.tinyasr.available === false && pathStatus.tinyasr.errorCode === "MODEL_MISSING", "binary found but model missing -> MODEL_MISSING");
  ok(pathStatus.tinyasr.binPath === path.join(pathBinDir, "tinyasr"), "PATH binary path reported");
  eq(pathStatus.tinyasr.installedModels, [], "no installed models reported");

  // Model pack installed under default models dir -> available.
  const detectModels = sttModelsDir(detectRoot);
  mkdirSync(detectModels, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(detectModels, "z-last.tzf.gz"), Buffer.from([0x1f, 0x8b, 1]), { mode: 0o600 });
  writeFileSync(path.join(detectModels, "a-first.tzf.gz"), Buffer.from([0x1f, 0x8b, 1]), { mode: 0o600 });
  writeFileSync(path.join(detectModels, "not-a-model.txt"), Buffer.from("nope"), { mode: 0o600 });
  const modelStatus = buildSttStatus(detectRoot, defaultSttConfig(), envFor(pathBinDir));
  ok(modelStatus.tinyasr.available === true, "tinyasr available with PATH binary and installed model pack");
  eq(modelStatus.tinyasr.installedModels, ["a-first.tzf.gz", "z-last.tzf.gz"], "installed packs sorted and filtered to .tzf.gz");
  ok(modelStatus.tinyasr.modelPack === "a-first.tzf.gz", "first installed pack auto-selected: " + modelStatus.tinyasr.modelPack);
  ok(modelStatus.tinyasr.modelPath === path.join(detectModels, "a-first.tzf.gz"), "model path resolved");
  eq(modelStatus.activeChain, ["telegram-tinyasr"], "active chain lists available tinyasr");

  // Env override wins over PATH; config wins over PATH when env unset.
  const envBin = makeExecutable(path.join(tmp, "bin-env", "my-tinyasr"));
  const envStatus = buildSttStatus(detectRoot, defaultSttConfig(), envFor(pathBinDir, { PI_NOOK_TINYASR_BIN: envBin }));
  ok(envStatus.tinyasr.binPath === envBin && envStatus.tinyasr.binSource === "env", "PI_NOOK_TINYASR_BIN overrides PATH");
  const cfgBin = makeExecutable(path.join(tmp, "bin-cfg", "cfg-tinyasr"));
  const cfgStatus = buildSttStatus(detectRoot, normalizeSttConfig({ tinyasr: { binPath: cfgBin } }), envFor(pathBinDir));
  ok(cfgStatus.tinyasr.binPath === cfgBin && cfgStatus.tinyasr.binSource === "config", "configured binPath overrides PATH");
  const badEnvStatus = buildSttStatus(detectRoot, defaultSttConfig(), envFor(pathBinDir, { PI_NOOK_TINYASR_BIN: path.join(tmp, "missing-bin") }));
  ok(badEnvStatus.tinyasr.binSource === "path" && badEnvStatus.tinyasr.available === true, "invalid env path falls back to PATH");

  // Configured modelPack missing -> MODEL_MISSING while listing installed packs.
  const missingPackStatus = buildSttStatus(
    detectRoot,
    normalizeSttConfig({ tinyasr: { binPath: pathBinDir + "/tinyasr", modelPack: "ru-int4.tzf.gz" } }),
    envFor(emptyBinDir),
  );
  ok(missingPackStatus.tinyasr.available === false && missingPackStatus.tinyasr.errorCode === "MODEL_MISSING", "configured pack missing -> MODEL_MISSING");
  ok(missingPackStatus.tinyasr.modelPack === "ru-int4.tzf.gz" && missingPackStatus.tinyasr.modelFound === false, "missing pack reported");
  eq(missingPackStatus.tinyasr.installedModels, ["a-first.tzf.gz", "z-last.tzf.gz"], "installed packs still listed");

  // Whisper detection: config binPath + modelPath; PATH candidate order whisper-cli > whisper > main.
  const whisperPathBin = path.join(tmp, "bin-whisper-path");
  makeExecutable(path.join(whisperPathBin, "main"));
  makeExecutable(path.join(whisperPathBin, "whisper-cli"));
  makeExecutable(path.join(whisperPathBin, "whisper"));
  const whisperNoModel = buildSttStatus(detectRoot, defaultSttConfig(), envFor(whisperPathBin));
  ok(whisperNoModel.whisper.binFound && whisperNoModel.whisper.binSource === "path", "whisper detected on PATH");
  ok(whisperNoModel.whisper.binPath === path.join(whisperPathBin, "whisper-cli"), "whisper-cli preferred on PATH");
  ok(whisperNoModel.whisper.errorCode === "MODEL_MISSING", "whisper binary without model -> MODEL_MISSING");
  const whisperOk = buildSttStatus(
    detectRoot,
    normalizeSttConfig({ whisper: { binPath: whisperBin, modelPath: whisperModel } }),
    envFor(emptyBinDir),
  );
  ok(whisperOk.whisper.available === true && whisperOk.whisper.binSource === "config" && whisperOk.whisper.modelFound, "whisper available via configured binary+model");
  ok(whisperOk.whisper.modelPath === whisperModel, "whisper model path reported");
  const whisperOnlyMain = buildSttStatus(detectRoot, defaultSttConfig(), envFor(path.join(tmp, "bin-main-only")));
  ok(whisperOnlyMain.whisper.binFound === false, "missing PATH candidates -> unavailable");

  // PLAT-07: Windows resolveOnPath uses case-insensitive Path/PATH and PATHEXT/.exe.
  {
    const candidates = [];
    const found = stt.resolveOnPath(
      "tinyasr",
      { Path: '"C:\\Program Files\\TinyASR";D:\\Tools', PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      "win32",
      (file) => {
        candidates.push(file);
        return file.toLowerCase() === "d:\\tools\\tinyasr.exe";
      },
    );
    eq(found, "D:\\Tools\\tinyasr.EXE", "win32 resolveOnPath finds .exe from PATHEXT via case-insensitive Path");
    ok(
      candidates.includes("C:\\Program Files\\TinyASR\\tinyasr.COM") && candidates.includes("C:\\Program Files\\TinyASR\\tinyasr.EXE"),
      "win32 PATHEXT candidates applied in each quoted PATH dir",
    );
    const explicit = stt.resolveOnPath("whisper-cli.EXE", { PATH: "C:\\bin", PATHEXT: ".EXE" }, "win32", (file) => file === "C:\\bin\\whisper-cli.EXE");
    ok(explicit === "C:\\bin\\whisper-cli.EXE", "win32 keeps explicit executable extension");
    const fallbackExe = stt.resolveOnPath("tinyasr", { PATH: "C:\\bin" }, "win32", (file) => file.toLowerCase() === "c:\\bin\\tinyasr.exe");
    ok(fallbackExe === "C:\\bin\\tinyasr.EXE", "win32 always tries .exe when PATHEXT is missing");
    ok(stt.resolveOnPath("tinyasr", { Path: "C:\\empty" }, "win32", () => false) === undefined, "win32 resolveOnPath returns undefined when nothing matches");
    ok(stt.resolveOnPath("tinyasr", { PATH: "" }, "linux", () => true) === undefined, "empty PATH resolves nothing");
  }

  // PLAT-15: installed TinyASR runner readiness requires ALL helper packs.
  {
    const helperRoot = path.join(tmp, "helpers", "pi-nook");
    const runnerBinDir = sttBinDir(helperRoot);
    const helperModelsDir = sttModelsDir(helperRoot);
    mkdirSync(runnerBinDir, { recursive: true, mode: 0o700 });
    mkdirSync(helperModelsDir, { recursive: true, mode: 0o700 });
    const runnerPath = path.join(runnerBinDir, STT_TINYASR_RUNNER_FILENAME);
    writeFileSync(runnerPath, "// runner\n", { mode: 0o700 });
    writeFileSync(path.join(runnerBinDir, STT_TINYASR_WASM_FILENAME), Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0, 0, 0]), { mode: 0o600 });
    writeFileSync(path.join(helperModelsDir, "en-ru-uk.tzf.gz"), Buffer.from([0x1f, 0x8b, 1]), { mode: 0o600 });
    writeFileSync(path.join(helperModelsDir, "silero_vad.onnx.gz"), Buffer.from([0x1f, 0x8b, 1]), { mode: 0o600 });
    const helperConfig = normalizeSttConfig({
      provider: "telegram-tinyasr",
      tinyasr: { binPath: runnerPath, modelDir: helperModelsDir, modelPack: "en-ru-uk.tzf.gz" },
    });
    const missingTinylid = buildSttStatus(helperRoot, helperConfig, envFor(emptyBinDir));
    ok(
      missingTinylid.tinyasr.available === false && missingTinylid.tinyasr.modelFound === false && missingTinylid.tinyasr.errorCode === "MODEL_MISSING",
      "installed runner missing tinylid.bin.gz reports not ready",
    );
    writeFileSync(path.join(helperModelsDir, "tinylid.bin.gz"), Buffer.from([0x1f, 0x8b, 1]), { mode: 0o600 });
    const allHelpers = buildSttStatus(helperRoot, helperConfig, envFor(emptyBinDir));
    ok(allHelpers.tinyasr.available === true && allHelpers.tinyasr.modelFound === true, "installed runner ready once all helper packs exist");
  }

  // PLAT-14: stale STT temp files are swept on service init and explicitly.
  {
    const sweepRoot = path.join(tmp, "sweep", "pi-nook");
    const sweepTmp = sttTmpDir(sweepRoot);
    mkdirSync(sweepTmp, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(sweepTmp, "stt-stale.wav"), Buffer.from("stale-wav"), { mode: 0o600 });
    mkdirSync(path.join(sweepTmp, "whisper-stale"), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(sweepTmp, "whisper-stale", "out.json"), "{}", { mode: 0o600 });
    const sweepService = createSttService({ configRoot: sweepRoot, env: envFor(emptyBinDir), exec: makeExec(() => ({ stdout: "" })), fetch: noFetch });
    eq(readdirSync(sweepTmp), [], "service init sweeps stale WAV and whisper temp leftovers");
    ok(sweepService.status().localOnly === true, "service remains functional after sweep");
    eq(stt.sweepStaleSttTmpFiles(path.join(tmp, "sweep-missing", "pi-nook")), 0, "sweep tolerates missing tmp dir");
    mkdirSync(sweepTmp, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(sweepTmp, "stt-late.wav"), Buffer.from("late"), { mode: 0o600 });
    eq(stt.sweepStaleSttTmpFiles(sweepRoot), 1, "explicit sweep removes late stale file");
    eq(readdirSync(sweepTmp), [], "tmp dir empty after explicit sweep");
  }

  // Chain selection by provider + fallbackEnabled.
  eq(buildSttStatus(detectRoot, normalizeSttConfig({ fallbackEnabled: false }), envFor(emptyBinDir)).chain, ["telegram-tinyasr"], "fallback disabled -> tinyasr only");
  eq(buildSttStatus(detectRoot, normalizeSttConfig({ provider: "whisper-cpp" }), envFor(emptyBinDir)).chain, ["whisper-cpp"], "whisper-cpp primary chain");
  eq(
    buildSttStatus(detectRoot, normalizeSttConfig({ provider: "telegram-tinyasr", fallbackEnabled: true }), envFor(emptyBinDir)).chain,
    ["telegram-tinyasr", "whisper-cpp"],
    "telegram-tinyasr with fallback chain",
  );
  const bothActive = buildSttStatus(
    detectRoot,
    normalizeSttConfig({ tinyasr: { binPath: pathBinDir + "/tinyasr" }, whisper: { binPath: whisperBin, modelPath: whisperModel } }),
    envFor(emptyBinDir),
  );
  eq(bothActive.activeChain, ["telegram-tinyasr", "whisper-cpp"], "active chain keeps local order when both available");

  // -------------------------------------------------------------------------
  // 6. TinyASR primary: mock success, argv contract, temp WAV 0600, cleanup.
  // -------------------------------------------------------------------------
  const tinyConfig = normalizeSttConfig({
    tinyasr: { binPath: tinyBin, modelDir: tinyModelDir, modelPack: "en-int4.tzf.gz" },
  });
  let tinySeenWav = null;
  let tinySeenMode = 0;
  const tinyExec = makeExec((call) => {
    const inputIndex = call.args.indexOf("--input");
    const wavPath = call.args[inputIndex + 1];
    tinySeenWav = wavPath;
    tinySeenMode = modeOf(wavPath);
    return { stdout: JSON.stringify({ text: "hello local world", language: "en", words: [{ word: "hello" }] }) };
  });
  let clock = 1000;
  const service = createSttService({
    configRoot: root,
    env: envFor(emptyBinDir),
    exec: tinyExec,
    fetch: noFetch,
    now: () => {
      clock += 25;
      return clock;
    },
  });
  // Only tinyasr is configured on this root (no whisper), so chain = tinyasr.
  const savedTiny = service.setConfig(tinyConfig);
  ok(savedTiny.autoSend === false, "saved tiny config keeps autoSend false");
  const tinyResult = await service.transcribe({ wavBase64: wavB64 });
  ok(tinyResult.ok === true, "tinyasr mock transcription succeeds: " + JSON.stringify(tinyResult));
  eq(tinyResult.text, "hello local world", "tinyasr transcript parsed from JSON");
  eq(tinyResult.provider, "telegram-tinyasr", "tinyasr primary provider used");
  eq(tinyResult.language, "en", "detected language returned");
  ok(Math.abs(tinyResult.durationMs - 1000) < 0.01, "durationMs is the audio duration");
  ok(tinyResult.elapsedMs === 25, "elapsedMs uses injected clock: " + tinyResult.elapsedMs);
  eq(tinyResult.attempts.length, 1, "single attempt recorded");
  ok(tinyResult.attempts[0].ok === true && tinyResult.attempts[0].provider === "telegram-tinyasr", "attempt is successful tinyasr");
  eq(tinyExec.calls.length, 1, "exec called once");
  eq(tinyExec.calls[0].file, tinyBin, "exec uses configured local binary");
  eq(tinyExec.calls[0].args.length, 7, "fixed argv length");
  eq(tinyExec.calls[0].args[0], "--model", "argv --model");
  eq(tinyExec.calls[0].args[1], path.join(tinyModelDir, "en-int4.tzf.gz"), "argv model path");
  eq(tinyExec.calls[0].args[2], "--language", "argv --language");
  eq(tinyExec.calls[0].args[3], "auto", "argv language auto default");
  eq(tinyExec.calls[0].args[4], "--input", "argv --input");
  eq(tinyExec.calls[0].args[6], "--json", "argv --json flag");
  ok(tinySeenWav && tinySeenWav.startsWith(sttTmpDir(root) + path.sep), "temp WAV lives under <config>/stt/tmp");
  ok(/\.wav$/.test(tinySeenWav), "temp WAV has .wav extension");
  ok(tinySeenMode === 0o600, `temp WAV mode 0600 (got ${tinySeenMode.toString(8)})`);
  ok(modeOf(sttTmpDir(root)) === 0o700, "tmp dir mode 0700");
  ok(!existsSync(tinySeenWav), "temp WAV deleted after transcription");
  eq(readdirSync(sttTmpDir(root)), [], "tmp dir empty after transcription");
  ok(tinyExec.calls[0].options.timeoutMs === 60_000 && tinyExec.calls[0].options.maxBuffer === 2 * 1024 * 1024, "exec timeout and output cap");
  ok(!existsSync(tinySeenWav) && !readdirSync(sttTmpDir(root)).some((name) => name.endsWith(".wav")), "no audio retained");

  // Language precedence and canonical resampling (48k stereo -> 16k mono).
  const stereo48 = wav.bytesToBase64(makeWav({ sampleRate: 48000, channels: 2, frames: 24000 }));
  let seenCanonical = null;
  const langExec = makeExec((call) => {
    const wavPath = call.args[call.args.indexOf("--input") + 1];
    seenCanonical = wav.parseWav(new Uint8Array(readFileSync(wavPath)));
    return { stdout: "  plain text output  " };
  });
  const langService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: langExec, fetch: noFetch });
  langService.setConfig(normalizeSttConfig({ ...tinyConfig, language: "de" }));
  const langResult = await langService.transcribe({ wavBase64: stereo48, language: "ru" });
  ok(langResult.ok && langResult.text === "plain text output", "plain text stdout parsed and trimmed");
  eq(langExec.calls[0].args[3], "ru", "request language overrides config language");
  eq(langResult.language, "ru", "explicit language returned");
  ok(Math.abs(langResult.durationMs - 500) < 0.01, "stereo 48k duration preserved (500ms)");
  ok(seenCanonical && seenCanonical.sampleRate === 16000 && seenCanonical.channels === 1, "engine receives 16 kHz mono WAV");
  ok(Math.abs(seenCanonical.frames - 8000) <= 2, "engine receives 0.5s at 16k");
  const langResult2 = await langService.transcribe({ wavBase64: wavB64 });
  eq(langExec.calls[1].args[3], "de", "config language used when request omits it");
  await langService.transcribe({ wavBase64: wavB64, language: "auto" });
  eq(langExec.calls[2].args[3], "de", "'auto' falls back to config language");

  // -------------------------------------------------------------------------
  // 7. Whisper.cpp local fallback when TinyASR is unavailable.
  // -------------------------------------------------------------------------
  const whisperConfig = normalizeSttConfig({ whisper: { binPath: whisperBin, modelPath: whisperModel } });
  let whisperOutDirs = [];
  let whisperSeenWav = null;
  const whisperExec = makeExec((call) => {
    const outIndex = call.args.indexOf("-of");
    const outBase = call.args[outIndex + 1];
    whisperOutDirs.push(path.dirname(outBase));
    whisperSeenWav = call.args[call.args.indexOf("-f") + 1];
    writeFileSync(`${outBase}.json`, JSON.stringify({ transcription: [{ text: " whisper local transcript " }, { text: "second line" }] }), { mode: 0o600 });
    return { stdout: "" };
  });
  const fallbackService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: whisperExec, fetch: noFetch });
  fallbackService.setConfig(whisperConfig);
  const fallbackResult = await fallbackService.transcribe({ wavBase64: wavB64, language: "en" });
  ok(fallbackResult.ok === true, "whisper fallback succeeds when tinyasr unavailable: " + JSON.stringify(fallbackResult));
  eq(fallbackResult.provider, "whisper-cpp", "fallback provider recorded");
  eq(fallbackResult.text, "whisper local transcript second line", "whisper JSON transcription joined");
  eq(fallbackResult.attempts.length, 2, "both chain attempts recorded");
  eq(fallbackResult.attempts[0], { provider: "telegram-tinyasr", ok: false, skipped: true, code: "TINYASR_UNAVAILABLE", error: fallbackResult.attempts[0].error, elapsedMs: 0 }, "tinyasr skipped attempt structured");
  ok(/TinyASR binary not found/.test(fallbackResult.attempts[0].error), "skipped attempt carries local setup error");
  ok(fallbackResult.attempts[1].ok === true && fallbackResult.attempts[1].provider === "whisper-cpp", "whisper attempt ok");
  eq(whisperExec.calls.length, 1, "whisper exec called once");
  eq(whisperExec.calls[0].file, whisperBin, "whisper local binary executed");
  eq(whisperExec.calls[0].args.slice(0, 8), ["-m", whisperModel, "-f", whisperSeenWav, "-nt", "-oj", "-of", whisperOutDirs[0] + "/out"], "whisper fixed argv contract");
  eq(whisperExec.calls[0].args.slice(8), ["-l", "en"], "whisper language flag appended");
  ok(whisperOutDirs[0].startsWith(sttTmpDir(root) + path.sep), "whisper output under stt/tmp");
  ok(!existsSync(whisperOutDirs[0]), "whisper temp output dir cleaned up");
  ok(!existsSync(whisperSeenWav), "whisper temp WAV cleaned up");
  eq(readdirSync(sttTmpDir(root)), [], "tmp dir empty after whisper fallback");

  // whisper .txt output fallback and auto language (no -l).
  const txtExec = makeExec((call) => {
    const outBase = call.args[call.args.indexOf("-of") + 1];
    writeFileSync(`${outBase}.txt`, "txt whisper output\n", { mode: 0o600 });
    return { stdout: "" };
  });
  const txtService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: txtExec, fetch: noFetch });
  txtService.setConfig(whisperConfig);
  const txtResult = await txtService.transcribe({ wavBase64: wavB64 });
  ok(txtResult.ok && txtResult.text === "txt whisper output", "whisper .txt output parsed");
  eq(txtExec.calls[0].args.length, 8, "auto language omits -l flag");
  ok(txtResult.language === undefined, "auto language not fabricated");
  eq(readdirSync(sttTmpDir(root)), [], "tmp dir clean after txt whisper");

  // -------------------------------------------------------------------------
  // 8. No local provider -> structured attempts, exec never called.
  // -------------------------------------------------------------------------
  const noneExec = makeExec(() => ({ stdout: JSON.stringify({ text: "should not run" }) }));
  const noneService = createSttService({ configRoot: path.join(tmp, "none", "pi-nook"), env: envFor(emptyBinDir), exec: noneExec, fetch: noFetch });
  const noneResult = await noneService.transcribe({ wavBase64: wavB64 });
  ok(noneResult.ok === false, "all unavailable returns structured failure");
  eq(noneResult.code, "TINYASR_UNAVAILABLE", "failure code carries setup error");
  eq(noneResult.attempts.length, 2, "both providers reported as skipped attempts");
  ok(noneResult.attempts.every((a) => a.ok === false && a.skipped === true), "attempts marked skipped");
  ok(/local speech-to-text|TinyASR binary not found/i.test(noneResult.error || ""), "failure error is sanitized setup guidance");
  eq(noneExec.calls.length, 0, "no subprocess spawned when nothing is configured");
  ok(!existsSync(sttTmpDir(path.join(tmp, "none", "pi-nook"))), "no temp dir created when nothing is configured");

  // -------------------------------------------------------------------------
  // 9. Failure fallback + providerOverride + fallbackEnabled=false.
  // -------------------------------------------------------------------------
  const bothConfig = normalizeSttConfig({
    tinyasr: { binPath: tinyBin, modelDir: tinyModelDir, modelPack: "en-int4.tzf.gz" },
    whisper: { binPath: whisperBin, modelPath: whisperModel },
  });
  const failTinyExec = makeExec((call) => {
    if (call.file === tinyBin) {
      return { promise: Promise.reject(Object.assign(new Error("tinyasr exploded with secret transcript text"), { code: 1 })) };
    }
    const outBase = call.args[call.args.indexOf("-of") + 1];
    writeFileSync(`${outBase}.json`, JSON.stringify({ transcription: [{ text: "fallback after failure" }] }), { mode: 0o600 });
    return { stdout: "" };
  });
  const failoverService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: failTinyExec, fetch: noFetch });
  failoverService.setConfig(bothConfig);
  const failover = await failoverService.transcribe({ wavBase64: wavB64 });
  ok(failover.ok === true && failover.provider === "whisper-cpp", "tinyasr failure falls back to whisper.cpp");
  eq(failover.text, "fallback after failure", "fallback transcript returned");
  eq(failover.attempts.length, 2, "failed + fallback attempts recorded");
  eq(failover.attempts[0].ok, false, "first attempt failed");
  eq(failover.attempts[0].code, "TINYASR_FAILED", "failure code mapped");
  ok(!/secret transcript text/.test(failover.attempts[0].error || ""), "provider failure message never leaks subprocess output");
  ok(!/exploded/.test(failover.attempts[0].error || ""), "provider failure message sanitized");
  ok(failover.attempts[1].ok === true && failover.attempts[1].provider === "whisper-cpp", "fallback attempt ok");
  eq(failoverService.getConfig().autoSend, false, "autoSend stays off after failure fallback");

  // providerOverride forces a single attempt (no fallback).
  failTinyExec.calls.length = 0;
  const overrideResult = await failoverService.transcribe({ wavBase64: wavB64, providerOverride: "whisper-cpp" });
  ok(overrideResult.ok === true && overrideResult.provider === "whisper-cpp", "providerOverride whisper-cpp runs whisper only");
  eq(overrideResult.attempts.length, 1, "override does not run tinyasr");
  eq(failTinyExec.calls.length, 1, "single exec call for override");
  ok(failTinyExec.calls[0].file === whisperBin, "override executed whisper binary");
  const overrideUnavailable = await noneService.transcribe({ wavBase64: wavB64, providerOverride: "whisper-cpp" });
  ok(overrideUnavailable.ok === false && overrideUnavailable.attempts.length === 1 && overrideUnavailable.code === "WHISPER_UNAVAILABLE", "override unavailable returns only that provider attempt");
  await expectThrow(() => failoverService.transcribe({ wavBase64: wavB64, providerOverride: "openai" }), "EINVAL", "remote providerOverride rejected");
  await expectThrow(() => failoverService.transcribe({ wavBase64: wavB64, providerOverride: "auto" }), "EINVAL", "auto providerOverride rejected");

  // fallbackEnabled=false -> only tinyasr; failure returned structured.
  failoverService.setConfig({ ...bothConfig, fallbackEnabled: false });
  failTinyExec.calls.length = 0;
  const noFallback = await failoverService.transcribe({ wavBase64: wavB64 });
  ok(noFallback.ok === false && noFallback.code === "TINYASR_FAILED", "fallback disabled returns tinyasr failure");
  eq(noFallback.attempts.length, 1, "fallback disabled runs a single attempt");
  eq(failTinyExec.calls.length, 1, "whisper not executed when fallback disabled");

  // Both fail -> structured attempts with both local failure codes.
  const bothFailExec = makeExec(() => ({ promise: Promise.reject(Object.assign(new Error("nope"), { code: 2 })) }));
  const bothFailService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: bothFailExec, fetch: noFetch });
  bothFailService.setConfig(bothConfig);
  const bothFail = await bothFailService.transcribe({ wavBase64: wavB64 });
  ok(bothFail.ok === false, "all providers failing returns structured failure");
  eq(bothFail.attempts.map((a) => [a.provider, a.code]), [["telegram-tinyasr", "TINYASR_FAILED"], ["whisper-cpp", "WHISPER_FAILED"]], "attempts list both providers and codes");
  ok(!("text" in bothFail), "failure result contains no transcript field");
  eq(readdirSync(sttTmpDir(root)), [], "tmp dir clean after all-fail");
  eq(bothFailService.getConfig().autoSend, false, "autoSend still off");

  // Empty text -> STT_EMPTY_TEXT; whitespace output -> failure.
  const emptyExec = makeExec(() => ({ stdout: "   \n" }));
  const emptyService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: emptyExec, fetch: noFetch });
  emptyService.setConfig(bothConfig);
  const emptyResult = await emptyService.transcribe({ wavBase64: wavB64 });
  ok(emptyResult.ok === false && emptyResult.attempts.every((a) => a.code === "STT_EMPTY_TEXT"), "empty provider output fails with STT_EMPTY_TEXT");
  const noTextJsonExec = makeExec(() => ({ stdout: JSON.stringify({ language: "en" }) }));
  const noTextService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: noTextJsonExec, fetch: noFetch });
  noTextService.setConfig(tinyConfig);
  const noTextResult = await noTextService.transcribe({ wavBase64: wavB64 });
  ok(noTextResult.ok === false && noTextResult.code === "STT_EMPTY_TEXT", "JSON without text field fails with STT_EMPTY_TEXT");
  // Oversize stdout -> ETOOLARGE.
  const bigExec = makeExec(() => ({ stdout: "x".repeat(STT_MAX_OUTPUT_BYTES + 16) }));
  const bigService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: bigExec, fetch: noFetch });
  bigService.setConfig(tinyConfig);
  const bigResult = await bigService.transcribe({ wavBase64: wavB64 });
  ok(bigResult.ok === false && bigResult.attempts[0].code === "ETOOLARGE", "stdout over 2 MB rejected");

  // -------------------------------------------------------------------------
  // 10. WAV validation + input strictness (before any provider runs).
  // -------------------------------------------------------------------------
  const validationService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: makeExec(() => ({ stdout: "{}" })), fetch: noFetch });
  validationService.setConfig(tinyConfig);
  await expectThrow(() => validationService.transcribe(null), "EINVAL", "null input");
  await expectThrow(() => validationService.transcribe({}), "EINVAL", "missing audio");
  await expectThrow(() => validationService.transcribe({ wavBase64: "" }), "EINVAL", "empty audio");
  await expectThrow(() => validationService.transcribe({ wavBase64: "not base64!" }), "EINVAL", "invalid base64");
  await expectThrow(() => validationService.transcribe({ wavBase64: "data:audio/wav;base64," + wavB64 }), "EINVAL", "data URL rejected");
  await expectThrow(() => validationService.transcribe({ wavBase64: wav.bytesToBase64(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])) }), "STT_INVALID_AUDIO", "malformed WAV rejected");
  await expectThrow(() => validationService.transcribe({ wavBase64: wav.bytesToBase64(makeFloatWav()) }), "STT_INVALID_AUDIO", "float WAV rejected");
  await expectThrow(() => validationService.transcribe({ wavBase64: wavB64, unknown: true }), "EINVAL", "unknown input field rejected");
  await expectThrow(() => validationService.transcribe({ wavBase64: wavB64, language: "English" }), "EINVAL", "invalid language rejected");
  const hugeBase64 = "A".repeat(Math.ceil((10 * 1024 * 1024) / 3) * 4 + 8);
  await expectThrow(() => validationService.transcribe({ wavBase64: hugeBase64 }), "ETOOLARGE", "oversized audio rejected");
  ok(!existsSync(sttTmpDir(root)) || readdirSync(sttTmpDir(root)).length === 0, "invalid inputs leave no temp audio");

  // -------------------------------------------------------------------------
  // 11. Concurrency lock STT_BUSY, cancel, timeout, ENOENT mapping.
  // -------------------------------------------------------------------------
  const gate = deferred();
  let firstCall = null;
  const slowExec = makeExec((call) => {
    firstCall = call;
    return {
      promise: gate.promise,
      kill: () => {
        call.killed = true;
        gate.reject(Object.assign(new Error("killed"), { killed: true, signal: "SIGKILL" }));
      },
    };
  });
  const busyService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: slowExec, fetch: noFetch });
  busyService.setConfig(tinyConfig);
  const pending = busyService.transcribe({ wavBase64: wavB64 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  ok(firstCall !== null, "slow exec started");
  await expectThrow(() => busyService.transcribe({ wavBase64: wavB64 }), "STT_BUSY", "concurrent transcribe rejected");
  const cancelInfo = busyService.cancel();
  ok(cancelInfo.cancelled === true, "cancel reports active transcription");
  const cancelled = await pending;
  ok(cancelled.ok === false && cancelled.code === "STT_CANCELLED", "cancelled transcription returns STT_CANCELLED: " + JSON.stringify(cancelled));
  ok(firstCall.killed === true, "cancel kills the local child process");
  ok(cancelled.attempts.some((a) => a.code === "STT_CANCELLED"), "cancelled attempt recorded");
  eq(readdirSync(sttTmpDir(root)), [], "temp audio removed on cancel");
  ok(busyService.cancel().cancelled === false, "cancel when idle is a no-op");
  // Lock released: next transcription works.
  const afterCancelExec = makeExec(() => ({ stdout: JSON.stringify({ text: "after cancel" }) }));
  const afterCancelService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: afterCancelExec, fetch: noFetch });
  afterCancelService.setConfig(tinyConfig);
  const afterCancel = await afterCancelService.transcribe({ wavBase64: wavB64 });
  ok(afterCancel.ok === true && afterCancel.text === "after cancel", "lock released after cancellation");

  const timeoutService = createSttService({
    configRoot: root,
    env: envFor(emptyBinDir),
    exec: makeExec(() => ({ promise: Promise.reject(Object.assign(new Error("timeout"), { killed: true, signal: "SIGKILL" })) })),
    fetch: noFetch,
  });
  timeoutService.setConfig(tinyConfig);
  const timedOut = await timeoutService.transcribe({ wavBase64: wavB64 });
  ok(timedOut.ok === false && timedOut.attempts[0].code === "STT_TIMEOUT" && /timed out after 60000 ms/.test(timedOut.attempts[0].error), "timeout mapped to STT_TIMEOUT");
  const enoentService = createSttService({
    configRoot: root,
    env: envFor(emptyBinDir),
    exec: makeExec(() => ({ promise: Promise.reject(Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" })) })),
    fetch: noFetch,
  });
  enoentService.setConfig(tinyConfig);
  const enoentResult = await enoentService.transcribe({ wavBase64: wavB64 });
  ok(enoentResult.ok === false && enoentResult.attempts[0].code === "TINYASR_UNAVAILABLE", "ENOENT mapped to TINYASR_UNAVAILABLE");

  // -------------------------------------------------------------------------
  // 12. NO network during transcribe; NO audio/transcript logging.
  // -------------------------------------------------------------------------
  const originalFetch = globalThis.fetch;
  let globalFetchCalls = 0;
  globalThis.fetch = async () => {
    globalFetchCalls += 1;
    throw new Error("GLOBAL NETWORK USED");
  };
  const logCalls = [];
  const originalConsole = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  for (const key of Object.keys(originalConsole)) {
    console[key] = (...args) => {
      logCalls.push({ key, text: args.map((a) => String(a)).join(" ") });
    };
  }
  try {
    const quietExec = makeExec(() => ({ stdout: JSON.stringify({ text: "TOP_SECRET_TRANSCRIPT_VALUE" }) }));
    const quietService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: quietExec, fetch: noFetch });
    quietService.setConfig(tinyConfig);
    const quietResult = await quietService.transcribe({ wavBase64: wavB64 });
    ok(quietResult.ok === true && quietResult.text === "TOP_SECRET_TRANSCRIPT_VALUE", "transcribe succeeds with fetch trapped");
    eq(globalFetchCalls, 0, "global fetch never called during transcribe");
    eq(logCalls.length, 0, "nothing logged during transcribe: " + JSON.stringify(logCalls));
    ok(!logCalls.some((entry) => /TOP_SECRET_TRANSCRIPT_VALUE|audio|wavBase64/.test(entry.text)), "no transcript/audio in logs");
    // A failing transcription also logs nothing and never echoes the transcript.
    const noisyFailExec = makeExec(() => ({ promise: Promise.reject(Object.assign(new Error("TOP_SECRET_TRANSCRIPT_VALUE"), { code: 1 })) }));
    const noisyService = createSttService({ configRoot: root, env: envFor(emptyBinDir), exec: noisyFailExec, fetch: noFetch });
    noisyService.setConfig(bothConfig);
    const noisyFail = await noisyService.transcribe({ wavBase64: wavB64 });
    ok(noisyFail.ok === false, "noisy failing provider returns failure");
    ok(!JSON.stringify(noisyFail).includes("TOP_SECRET_TRANSCRIPT_VALUE"), "transcript/error text never echoed in structured failure");
    eq(logCalls.length, 0, "nothing logged on failure");
    eq(globalFetchCalls, 0, "global fetch never called on failure");
  } finally {
    globalThis.fetch = originalFetch;
    Object.assign(console, originalConsole);
  }
  // Static: transcribe path never references fetch, no cloud/OpenAI provider code.
  const sttSource = readFileSync("electron/stt.ts", "utf8");
  const sttCode = sttSource.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const downloadStart = sttSource.indexOf("export async function downloadTinyasrModel");
  const serviceStart = sttSource.indexOf("export class SttService");
  ok(downloadStart > 0 && serviceStart > downloadStart, "download helper and service present");
  const beforeDownload = sttSource.slice(0, downloadStart);
  const between = sttSource.slice(downloadStart, serviceStart);
  const afterService = sttSource.slice(serviceStart);
  ok(!/fetchImpl\s*\(/.test(beforeDownload) && !/fetchImpl\s*\(/.test(afterService), "fetch is only used inside downloadTinyasrModel");
  ok(/fetchImpl\s*\(/.test(between), "downloadTinyasrModel is the only fetch caller");
  ok(!/\bopenai\b/i.test(sttCode), "no OpenAI-compatible code in stt.ts");
  ok(!/audio\/transcriptions/i.test(sttCode) && !/whisper-1/i.test(sttCode), "no remote transcription endpoint or model ids");
  ok(!/\bdeepgram\b|\bassemblyai\b|\bazure\b|\bgroq\b/i.test(sttCode), "no third-party cloud STT providers");
  ok(!/http:\/\//.test(sttCode), "no insecure http URLs in stt.ts");
  ok(!/console\.(log|info|warn|error|debug)/.test(sttCode), "stt.ts has no console logging");
  ok(!/shell\s*:\s*true/.test(sttCode), "stt.ts never enables shell execution");
  ok(sttSource.includes("execFile") && sttSource.includes("timeout: options.timeoutMs") && sttSource.includes("maxBuffer: options.maxBuffer"), "subprocess uses execFile with timeout + output cap");

  // -------------------------------------------------------------------------
  // 13. Model pack download: explicit, allowlisted URL, redirects, gzip, caps, atomic.
  // -------------------------------------------------------------------------
  const dlRoot = path.join(tmp, "download", "pi-nook");
  const dlModelsDir = sttModelsDir(dlRoot);
  const packName = "en-int4.tzf.gz";
  ok(/^[0-9a-f]{40}$/.test(STT_TINYASR_MODEL_REVISION), "TinyASR model revision is pinned to a commit SHA");
  ok(tinyasrModelUrl(packName) === `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${STT_TINYASR_MODEL_REVISION}/models/${packName}`, "official pinned Hugging Face model URL");
  ok(!tinyasrModelUrl(packName).includes("/resolve/main/"), "model URL avoids mutable main ref");
  ok(isAllowedModelPack(packName) && !isAllowedModelPack("../evil.tzf.gz") && !isAllowedModelPack("ENV.tzf.gz"), "model pack allowlist regex");
  ok(isAllowedModelHost("huggingface.co") && isAllowedModelHost("cdn-lfs-us-1.hf.co") && !isAllowedModelHost("evil.example"), "download host allowlist");
  for (const bad of ["../evil.tzf.gz", "ENV.tzf.gz", "foo/bar.tzf.gz", "a".repeat(33) + ".tzf.gz", "model.tzf", "", null, 42]) {
    await expectThrow(() => downloadTinyasrModel(dlRoot, { pack: bad }, { fetch: async () => ({ status: 200 }) }), "EINVAL", `bad pack rejected: ${bad}`);
  }
  await expectThrow(() => downloadTinyasrModel(dlRoot, { pack: packName, extra: true }, { fetch: async () => ({ status: 200 }) }), "EINVAL", "unknown download field rejected");
  await expectThrow(() => downloadTinyasrModel(dlRoot, "en-int4.tzf.gz", { fetch: async () => ({ status: 200 }) }), "EINVAL", "non-object download input rejected");

  const gzipBody = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef]);
  const fetchCalls = [];
  const fetchOk = async (url, init) => {
    fetchCalls.push({ url, init });
    return {
      status: 200,
      url,
      headers: new Headers({ "content-length": String(gzipBody.length) }),
      arrayBuffer: async () => gzipBody.buffer.slice(gzipBody.byteOffset, gzipBody.byteOffset + gzipBody.byteLength),
    };
  };
  ok(!existsSync(dlModelsDir), "no models dir before explicit download");
  const dlService = createSttService({ configRoot: dlRoot, env: envFor(emptyBinDir), exec: makeExec(() => ({ stdout: "" })), fetch: fetchOk });
  dlService.setConfig(defaultSttConfig());
  dlService.status();
  await dlService.transcribe({ wavBase64: wavB64 });
  eq(fetchCalls.length, 0, "status/transcribe never trigger model download");
  const downloaded = await dlService.downloadModel({ pack: packName });
  ok(downloaded.ok === true && downloaded.pack === packName && downloaded.bytes === gzipBody.length, "explicit model download succeeds");
  eq(downloaded.filePath, path.join(dlModelsDir, packName), "model written under <configRoot>/stt/models");
  ok(downloaded.modelDir === dlModelsDir, "model dir reported");
  ok(existsSync(downloaded.filePath), "model pack exists");
  ok(modeOf(downloaded.filePath) === 0o600, "model pack mode 0600");
  ok(modeOf(dlModelsDir) === 0o700, "models dir mode 0700");
  eq(readdirSync(dlModelsDir), [packName], "no temp artifacts after atomic download");
  eq(fetchCalls.length, 1, "single explicit download request");
  eq(fetchCalls[0].url, `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${STT_TINYASR_MODEL_REVISION}/models/${packName}`, "download uses official pinned URL");
  ok(fetchCalls[0].init?.redirect === "manual", "redirects handled manually for host validation");
  const afterDownloadStatus = dlService.status();
  ok(afterDownloadStatus.tinyasr.modelFound === true && afterDownloadStatus.tinyasr.modelPack === packName, "downloaded pack detected locally for status");

  // Hostile pack/URL/redirect scenarios.
  const noRedirectFetch = (response) => async (url) => ({ url, headers: new Headers(), ...response });
  await expectThrow(
    () => downloadTinyasrModel(dlRoot, { pack: "bad-magic.tzf.gz" }, { fetch: noRedirectFetch({ status: 200, arrayBuffer: async () => Buffer.from("PK\u0003\u0004not-gzip").buffer }) }),
    "STT_BAD_MAGIC",
    "non-gzip payload rejected",
  );
  ok(!existsSync(path.join(dlModelsDir, "bad-magic.tzf.gz")), "rejected payload not written");
  await expectThrow(
    () =>
      downloadTinyasrModel(
        dlRoot,
        { pack: "big-length.tzf.gz" },
        { fetch: noRedirectFetch({ status: 200, headers: new Headers({ "content-length": String(STT_MAX_MODEL_BYTES + 1) }), arrayBuffer: async () => gzipBody.buffer }) },
      ),
    "ETOOLARGE",
    "content-length over 64 MiB rejected",
  );
  await expectThrow(
    () =>
      downloadTinyasrModel(
        dlRoot,
        { pack: "big-body.tzf.gz" },
        { fetch: noRedirectFetch({ status: 200, arrayBuffer: async () => new Uint8Array(STT_MAX_MODEL_BYTES + 1).buffer }) },
      ),
    "ETOOLARGE",
    "actual payload over 64 MiB rejected",
  );
  // Streaming cap: chunked body without content-length must cancel as soon as the cap is exceeded.
  {
    const bigChunk = new Uint8Array(8 * 1024 * 1024);
    bigChunk[0] = 0x1f;
    bigChunk[1] = 0x8b;
    let pulls = 0;
    let cancelled = false;
    const fetchChunked = async (url) => ({
      status: 200,
      url,
      headers: new Headers(),
      body: new ReadableStream({
        pull(controller) {
          pulls += 1;
          if (pulls <= 12) controller.enqueue(bigChunk);
          else controller.close();
        },
        cancel() {
          cancelled = true;
        },
      }),
    });
    await expectThrow(
      () => downloadTinyasrModel(dlRoot, { pack: "chunked-too-big.tzf.gz" }, { fetch: fetchChunked }),
      "ETOOLARGE",
      "chunked stream over cap rejected",
    );
    ok(pulls <= 10, "chunked stream cancelled once cap exceeded without full buffering (pulls=" + pulls + ")");
    ok(cancelled, "chunked over-cap stream reader cancelled");
    ok(!existsSync(path.join(dlModelsDir, "chunked-too-big.tzf.gz")), "over-cap stream writes nothing");
  }
  // Timeouts: never-resolving fetch, stalled body and redirect hop all map to download failed.
  {
    const keepAlive = setInterval(() => {}, 1000);
    try {
      await expectThrow(
        () => downloadTinyasrModel(dlRoot, { pack: "timeout.tzf.gz" }, { fetch: () => new Promise(() => {}), timeoutMs: 50 }),
        "STT_MODEL_DOWNLOAD_FAILED",
        "never-resolving fetch times out",
        /timed out/i,
      );
      await expectThrow(
        () =>
          downloadTinyasrModel(
            dlRoot,
            { pack: "stalled-body.tzf.gz" },
            {
              fetch: async (url) => ({ status: 200, url, headers: new Headers(), body: new ReadableStream({ start() {} }) }),
              timeoutMs: 50,
            },
          ),
        "STT_MODEL_DOWNLOAD_FAILED",
        "stalled download body times out",
        /timed out/i,
      );
      const hopCalls = [];
      await expectThrow(
        () =>
          downloadTinyasrModel(dlRoot, { pack: "redirect-timeout.tzf.gz" }, {
            timeoutMs: 60,
            totalTimeoutMs: 5000,
            fetch: (url) => {
              hopCalls.push(url);
              if (hopCalls.length === 1) {
                return Promise.resolve({
                  status: 302,
                  url,
                  headers: new Headers({ location: "https://cdn-lfs-us-1.hf.co/redirect-timeout.tzf.gz" }),
                });
              }
              return new Promise(() => {});
            },
          }),
        "STT_MODEL_DOWNLOAD_FAILED",
        "redirect hop timeout mapped",
        /timed out/i,
      );
      eq(hopCalls.length, 2, "timeout covers redirect hops");
      const timeoutRoot = path.join(tmp, "install-timeout", "pi-nook");
      await expectThrow(
        () => installTinyasr(timeoutRoot, { installBinary: true }, { fetch: () => new Promise(() => {}), timeoutMs: 50 }),
        "STT_BINARY_DOWNLOAD_FAILED",
        "install never-resolving fetch times out",
        /timed out/i,
      );
      ok(!existsSync(sttBinDir(timeoutRoot)) && !existsSync(sttModelsDir(timeoutRoot)), "install timeout writes nothing");
    } finally {
      clearInterval(keepAlive);
    }
  }
  await expectThrow(() => downloadTinyasrModel(dlRoot, { pack: "not-found.tzf.gz" }, { fetch: noRedirectFetch({ status: 404, arrayBuffer: async () => gzipBody.buffer }) }), "STT_MODEL_DOWNLOAD_FAILED", "HTTP 404 rejected");
  await expectThrow(
    () =>
      downloadTinyasrModel(dlRoot, { pack: "net-fail.tzf.gz" }, {
        fetch: async () => {
          throw new Error("network down");
        },
      }),
    "STT_MODEL_DOWNLOAD_FAILED",
    "network failure sanitized",
  );
  await expectThrow(() => downloadTinyasrModel(dlRoot, { pack: "no-body.tzf.gz" }, { fetch: noRedirectFetch({ status: 200 }) }), "STT_MODEL_DOWNLOAD_FAILED", "missing response body rejected");
  const redirectCalls = [];
  const redirectFetch = async (url, init) => {
    redirectCalls.push(url);
    if (url.startsWith("https://huggingface.co/")) {
      return { status: 302, url, headers: new Headers({ location: "https://cdn-lfs-us-1.hf.co/pack?sig=x" }) };
    }
    return { status: 200, url, headers: new Headers(), arrayBuffer: async () => gzipBody.buffer.slice(gzipBody.byteOffset, gzipBody.byteOffset + gzipBody.byteLength) };
  };
  const redirected = await downloadTinyasrModel(dlRoot, { pack: "redirect-ok.tzf.gz" }, { fetch: redirectFetch });
  ok(redirected.ok && redirected.bytes === gzipBody.length, "allowlisted redirect followed");
  eq(redirectCalls.length, 2, "one redirect followed");
  ok(redirectCalls[0].startsWith("https://huggingface.co/") && redirectCalls[1].startsWith("https://cdn-lfs-us-1.hf.co/"), "redirect chain stays on allowed hosts");
  const evilRedirectCalls = [];
  await expectThrow(
    () =>
      downloadTinyasrModel(dlRoot, { pack: "redirect-evil.tzf.gz" }, {
        fetch: async (url) => {
          evilRedirectCalls.push(url);
          return { status: 302, url, headers: new Headers({ location: "https://evil.example/steal.tzf.gz" }) };
        },
      }),
    "EINVAL",
    "redirect to untrusted host rejected",
  );
  eq(evilRedirectCalls.length, 1, "untrusted redirect target never fetched");
  let loopCalls = 0;
  await expectThrow(
    () =>
      downloadTinyasrModel(dlRoot, { pack: "redirect-loop.tzf.gz" }, {
        fetch: async (url) => {
          loopCalls += 1;
          return { status: 302, url, headers: new Headers({ location: "https://huggingface.co/loop" }) };
        },
      }),
    "STT_MODEL_DOWNLOAD_FAILED",
    "redirect loop rejected",
  );
  eq(loopCalls, 4, "redirect loop capped (initial + 3 redirects)");
  await expectThrow(
    () =>
      downloadTinyasrModel(dlRoot, { pack: "redirect-js.tzf.gz" }, {
        fetch: async () => ({ status: 302, url: "https://huggingface.co/", headers: new Headers({ location: "javascript:alert(1)" }) }),
      }),
    "EINVAL",
    "non-https redirect rejected",
  );
  await expectThrow(
    () =>
      downloadTinyasrModel(dlRoot, { pack: "final-host.tzf.gz" }, {
        fetch: async (url) => ({
          status: 200,
          url: "https://evil.example/model.tzf.gz",
          headers: new Headers(),
          arrayBuffer: async () => gzipBody.buffer,
        }),
      }),
    "EINVAL",
    "final response url host validated",
  );
  await expectThrow(
    () =>
      downloadTinyasrModel(dlRoot, { pack: "http-url.tzf.gz" }, {
        fetch: async (url) => ({ status: 302, url, headers: new Headers({ location: "http://huggingface.co/model.tzf.gz" }) }),
      }),
    "EINVAL",
    "insecure redirect rejected",
  );
  await expectThrow(
    () =>
      downloadTinyasrModel(dlRoot, { pack: "evil-host.tzf.gz" }, {
        fetch: async () => ({ status: 200, url: "https://huggingface.co.evil.example/x.tzf.gz", headers: new Headers(), arrayBuffer: async () => gzipBody.buffer }),
      }),
    "EINVAL",
    "lookalike host rejected",
  );

  // Existing pack is preserved when a later download fails (atomic rename).
  const existing = readFileSync(downloaded.filePath);
  await expectThrow(
    () =>
      downloadTinyasrModel(dlRoot, { pack: packName }, {
        fetch: noRedirectFetch({ status: 200, arrayBuffer: async () => Buffer.from("corrupt").buffer }),
      }),
    "STT_BAD_MAGIC",
    "failed overwrite rejected",
  );
  eq(readFileSync(downloaded.filePath), existing, "existing model pack intact after failed download");
  eq(readdirSync(dlModelsDir).sort(), ["en-int4.tzf.gz", "redirect-ok.tzf.gz"], "no partial temp files after failures");

  // -------------------------------------------------------------------------
  // 14. One-click TinyASR install: official pinned WASM runtime + helpers + model.
  // -------------------------------------------------------------------------
  ok(STT_TINYASR_WASM_URL === `https://raw.githubusercontent.com/dkaraush/tinyasr/${STT_TINYASR_WASM_COMMIT}/web/tinyasr.wasm`, "official pinned TinyASR WASM URL");
  ok(STT_TINYASR_WASM_COMMIT === "caecfc07cc1ebc5cc13337642ae7641c56455a6d", "pinned official commit");
  ok(isAllowedBinaryHost("raw.githubusercontent.com") && isAllowedBinaryHost("objects.githubusercontent.com") && !isAllowedBinaryHost("evil.example"), "binary host allowlist");
  ok(STT_TINYASR_DEFAULT_PACK === "en-ru-uk.tzf.gz" && isAllowedModelPack(STT_TINYASR_DEFAULT_PACK), "default pack is a real official model pack");
  eq([...STT_TINYASR_HELPER_PACKS], ["silero_vad.onnx.gz", "tinylid.bin.gz"], "official helper model allowlist");
  ok(isAllowedHelperPack("silero_vad.onnx.gz") && isAllowedHelperPack("tinylid.bin.gz") && !isAllowedHelperPack("../evil.gz") && !isAllowedHelperPack("en-ru-uk.tzf.gz"), "helper pack allowlist is exact");
  ok(tinyasrHelperUrl("silero_vad.onnx.gz") === `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${STT_TINYASR_MODEL_REVISION}/models/silero_vad.onnx.gz`, "official pinned helper URL");
  ok(isAllowedModelHost("us.aws.cdn.hf.co") && STT_MODEL_ALLOWED_HOSTS.includes("us.aws.cdn.hf.co"), "verified official HF CDN host allowlisted");
  ok(STT_MAX_BINARY_BYTES === 4 * 1024 * 1024 && STT_MAX_HELPER_BYTES === 8 * 1024 * 1024, "binary/helper size caps");
  ok(sttBinDir(dlRoot) === path.join(dlRoot, "stt", "bin"), "bin dir helper under <config>/stt/bin");
  ok(STT_TINYASR_RUNNER_FILENAME === "tinyasr-runner.mjs" && STT_TINYASR_WASM_FILENAME === "tinyasr.wasm", "installed runtime filenames");
  ok(typeof STT_TINYASR_RUNNER_SOURCE === "string" && STT_TINYASR_RUNNER_SOURCE.length > 2000, "runner source bundled");
  for (const token of ["tinyasr.wasm", "tinyasr_load", "tinyasr_file_new", "tinyasr_file_next", "silero_vad.onnx.gz", "tinylid.bin.gz", "--input", "--json", "WebAssembly"]) {
    ok(STT_TINYASR_RUNNER_SOURCE.includes(token), `runner source contains ${token}`);
  }
  ok(!/fetch\s*\(|https?:\/\/|XMLHttpRequest|WebSocket|console\.(log|info|warn|error|debug)/.test(STT_TINYASR_RUNNER_SOURCE), "runner source makes no network calls and logs nothing");

  const wasmHeader = Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x02]);
  const gzVad = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x0a, 0x0b, 0x0c, 0x0d]);
  const gzLid = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x1a, 0x1b, 0x1c, 0x1d]);
  const gzModel = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x2a, 0x2b, 0x2c, 0x2d, 0x2e]);
  const bytesOf = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  const makeOk = (url, body) => ({
    status: 200,
    url,
    headers: new Headers({ "content-length": String(body.length) }),
    arrayBuffer: async () => bytesOf(body),
  });
  const makeInstallFetch = (calls, overrides = {}) => async (url, init) => {
    calls.push({ url, init });
    if (overrides[url]) return overrides[url](url, init);
    if (url === STT_TINYASR_WASM_URL) return makeOk(url, wasmHeader);
    if (url === tinyasrHelperUrl("silero_vad.onnx.gz")) {
      return { status: 302, url, headers: new Headers({ location: "https://us.aws.cdn.hf.co/xet-bridge-us/vad?" }) };
    }
    if (url.startsWith("https://us.aws.cdn.hf.co/xet-bridge-us/vad")) return makeOk(url, gzVad);
    if (url === tinyasrHelperUrl("tinylid.bin.gz")) return makeOk(url, gzLid);
    if (url === tinyasrModelUrl(STT_TINYASR_DEFAULT_PACK)) {
      return { status: 302, url, headers: new Headers({ location: "https://us.aws.cdn.hf.co/xet-bridge-us/model?" }) };
    }
    if (url.startsWith("https://us.aws.cdn.hf.co/xet-bridge-us/model")) return makeOk(url, gzModel);
    return { status: 404, url, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0) };
  };

  const installRoot = path.join(tmp, "install", "pi-nook");
  saveSttConfig(installRoot, normalizeSttConfig({ language: "de", whisper: { binPath: whisperBin, modelPath: whisperModel } }));
  const installCalls = [];
  const installSteps = [];
  const installed = await installTinyasr(
    installRoot,
    { installBinary: true },
    { fetch: makeInstallFetch(installCalls), onStep: (step) => installSteps.push(step) },
  );
  const installBinDir = sttBinDir(installRoot);
  const installModelsDir = sttModelsDir(installRoot);
  const installedRunner = path.join(installBinDir, "tinyasr-runner.mjs");
  const installedWasm = path.join(installBinDir, "tinyasr.wasm");
  const installedModel = path.join(installModelsDir, "en-ru-uk.tzf.gz");
  const installedVad = path.join(installModelsDir, "silero_vad.onnx.gz");
  const installedLid = path.join(installModelsDir, "tinylid.bin.gz");
  ok(installed.ok === true, "one-click install succeeds");
  eq(installed.pack, "en-ru-uk.tzf.gz", "default pack used when pack omitted");
  eq(installed.filePath, installedModel, "model path reported");
  eq(installed.modelDir, installModelsDir, "models dir reported");
  eq(installed.bytes, gzModel.length, "model bytes reported");
  eq(installed.binaryPath, installedRunner, "installed runner path reported");
  eq(installed.binDir, installBinDir, "bin dir reported");
  eq(installed.binaryBytes, wasmHeader.length, "binary bytes reported");
  eq(installed.helpers, ["silero_vad.onnx.gz", "tinylid.bin.gz"], "installed helpers reported");
  eq(installed.platform, `${process.platform}-${process.arch}`, "detected platform reported");
  eq(installSteps, ["binary", "helpers", "model", "configure", "done"], "install steps emitted in order");
  eq(installCalls.length, 6, "one explicit fetch per artifact/redirect");
  eq(installCalls[0].url, STT_TINYASR_WASM_URL, "first fetch is the pinned official WASM URL");
  ok(installCalls.every((call) => call.url.startsWith("https://") && call.init?.redirect === "manual"), "all install requests use HTTPS manual redirects");
  ok(installCalls.some((call) => call.url.startsWith("https://us.aws.cdn.hf.co/")), "official HF CDN redirect followed");
  ok(modeOf(installBinDir) === 0o700 && modeOf(installModelsDir) === 0o700 && modeOf(sttDir(installRoot)) === 0o700, "install dirs are 0700");
  ok(modeOf(installedRunner) === 0o700 && (modeOf(installedRunner) & 0o111) !== 0, "installed runner is executable 0700");
  ok(modeOf(installedWasm) === 0o600 && modeOf(installedModel) === 0o600 && modeOf(installedVad) === 0o600 && modeOf(installedLid) === 0o600, "installed runtime/model files are 0600");
  eq(readFileSync(installedRunner, "utf8"), STT_TINYASR_RUNNER_SOURCE, "runner script written verbatim");
  eq(readFileSync(installedWasm).toString("hex"), Buffer.from(wasmHeader).toString("hex"), "wasm payload written exactly");
  eq(readdirSync(installBinDir).sort(), ["tinyasr-runner.mjs", "tinyasr.wasm"], "no temp artifacts in bin dir");
  eq(readdirSync(installModelsDir).sort(), ["en-ru-uk.tzf.gz", "silero_vad.onnx.gz", "tinylid.bin.gz"], "no temp artifacts in models dir");
  const installedConfig = loadSttConfig(installRoot);
  ok(installedConfig.provider === "telegram-tinyasr", "install configures provider telegram-tinyasr");
  eq(installedConfig.tinyasr.binPath, installedRunner, "config binPath points at installed runner");
  eq(installedConfig.tinyasr.modelDir, installModelsDir, "config modelDir points at local models dir");
  eq(installedConfig.tinyasr.modelPack, "en-ru-uk.tzf.gz", "config modelPack set");
  ok(installedConfig.autoSend === false, "autoSend stays off after install");
  ok(installedConfig.language === "de" && installedConfig.whisper.binPath === whisperBin && installedConfig.whisper.modelPath === whisperModel, "install preserves manual language and whisper paths");
  ok(modeOf(sttConfigPath(installRoot)) === 0o600, "config stays 0600 after install");
  const installedStatus = buildSttStatus(installRoot, installedConfig, envFor(emptyBinDir));
  ok(installedStatus.tinyasr.binFound === true && installedStatus.tinyasr.binSource === "config" && installedStatus.tinyasr.binPath === installedRunner, "installed runner detected by status");
  ok(installedStatus.tinyasr.modelFound === true && installedStatus.tinyasr.modelPack === "en-ru-uk.tzf.gz" && installedStatus.tinyasr.modelPath === installedModel, "installed model detected by status");
  ok(installedStatus.tinyasr.available === true && installedStatus.activeChain.includes("telegram-tinyasr"), "status reports TinyASR ready after one-click install");
  eq(installedStatus.tinyasr.installedModels, ["en-ru-uk.tzf.gz"], "helper models not listed as speech packs");

  // Installed runner is invoked via Node/Electron in Node mode with the same fixed argv.
  let runnerWav = null;
  let runnerCall = null;
  const runnerExec = makeExec((call) => {
    runnerCall = call;
    runnerWav = call.args[call.args.indexOf("--input") + 1];
    return { stdout: JSON.stringify({ text: "installed tinyasr transcript", language: "de" }) };
  });
  const runnerService = createSttService({ configRoot: installRoot, env: envFor(emptyBinDir), exec: runnerExec, fetch: noFetch });
  const runnerResult = await runnerService.transcribe({ wavBase64: wavB64 });
  ok(runnerResult.ok === true && runnerResult.text === "installed tinyasr transcript", "installed runner transcription succeeds: " + JSON.stringify(runnerResult));
  eq(runnerExec.calls.length, 1, "installed runner exec called once");
  eq(runnerCall.file, process.execPath, "installed runner spawned via current Node/Electron binary");
  eq(runnerCall.args[0], installedRunner, "runner script is first argument");
  eq(runnerCall.args.slice(1), ["--model", installedModel, "--language", "de", "--input", runnerWav, "--json"], "installed runner keeps fixed TinyASR argv");
  ok(runnerCall.options.env && runnerCall.options.env.ELECTRON_RUN_AS_NODE === "1", "installed runner uses ELECTRON_RUN_AS_NODE=1");
  ok(runnerCall.options.timeoutMs === 60_000 && runnerCall.options.maxBuffer === 2 * 1024 * 1024, "installed runner keeps timeout/output caps");
  ok(runnerWav && !existsSync(runnerWav), "temp WAV cleaned after installed-runner transcription");
  eq(readdirSync(sttTmpDir(installRoot)), [], "tmp dir empty after installed-runner transcription");

  // Service dispatch through existing downloadModel channel + service.installTinyasr method.
  const svcInstallRoot = path.join(tmp, "install-svc", "pi-nook");
  const svcCalls = [];
  const svcService = createSttService({ configRoot: svcInstallRoot, env: envFor(emptyBinDir), exec: makeExec(() => ({ stdout: "" })), fetch: makeInstallFetch(svcCalls) });
  const svcInstalled = await svcService.downloadModel({ installBinary: true, pack: "en-ru-uk.tzf.gz" });
  ok(svcInstalled.ok === true && svcInstalled.binaryPath === path.join(sttBinDir(svcInstallRoot), "tinyasr-runner.mjs"), "downloadModel dispatch installs runtime + model");
  const svcSteps = [];
  const svcInstall2 = await svcService.installTinyasr({ pack: "en-ru-uk.tzf.gz" }, { onStep: (step) => svcSteps.push(step) });
  ok(svcInstall2.ok === true && svcInstall2.binaryPath === svcInstalled.binaryPath, "service.installTinyasr method works");
  eq(svcSteps, ["binary", "helpers", "model", "configure", "done"], "service.installTinyasr emits steps");

  // Failure cases: reject before writing any partial files.
  const installFailRoot = path.join(tmp, "install-fail", "pi-nook");
  const failCalls = [];
  const failFetch = (overrides) => makeInstallFetch(failCalls, overrides);
  const expectInstallFail = async (input, fetchImpl, code, label) => {
    const err = await expectThrow(() => installTinyasr(installFailRoot, input, { fetch: fetchImpl }), code, label);
    return err;
  };
  await expectThrow(() => installTinyasr(installFailRoot, null, { fetch: makeInstallFetch(failCalls) }), "EINVAL", "install non-object input");
  await expectThrow(() => installTinyasr(installFailRoot, { installBinary: "yes" }, { fetch: makeInstallFetch(failCalls) }), "EINVAL", "install non-boolean installBinary");
  await expectThrow(() => installTinyasr(installFailRoot, { installBinary: true, extra: 1 }, { fetch: makeInstallFetch(failCalls) }), "EINVAL", "install unknown field");
  await expectThrow(() => installTinyasr(installFailRoot, { installBinary: true, pack: "../evil.tzf.gz" }, { fetch: makeInstallFetch(failCalls) }), "EINVAL", "install bad pack");
  ok(!existsSync(installFailRoot), "invalid install inputs create nothing");

  const badCases = [
    [
      "wasm network failure",
      { [STT_TINYASR_WASM_URL]: async () => { throw new Error("network down"); } },
      "STT_BINARY_DOWNLOAD_FAILED",
    ],
    [
      "wasm HTTP 404",
      { [STT_TINYASR_WASM_URL]: async (url) => ({ status: 404, url, headers: new Headers() }) },
      "STT_BINARY_DOWNLOAD_FAILED",
    ],
    [
      "wasm wrong magic",
      { [STT_TINYASR_WASM_URL]: async (url) => makeOk(url, Buffer.from("PK\u0003\u0004not-wasm")) },
      "STT_BAD_MAGIC",
    ],
    [
      "wasm content-length over cap",
      { [STT_TINYASR_WASM_URL]: async (url) => ({ status: 200, url, headers: new Headers({ "content-length": String(STT_MAX_BINARY_BYTES + 1) }), arrayBuffer: async () => bytesOf(wasmHeader) }) },
      "ETOOLARGE",
    ],
    [
      "wasm body over cap",
      { [STT_TINYASR_WASM_URL]: async (url) => makeOk(url, new Uint8Array(STT_MAX_BINARY_BYTES + 1)) },
      "ETOOLARGE",
    ],
    [
      "wasm redirect to evil host",
      { [STT_TINYASR_WASM_URL]: async (url) => ({ status: 302, url, headers: new Headers({ location: "https://evil.example/tinyasr.wasm" }) }) },
      "EINVAL",
    ],
    [
      "wasm insecure redirect",
      { [STT_TINYASR_WASM_URL]: async (url) => ({ status: 302, url, headers: new Headers({ location: "http://raw.githubusercontent.com/tinyasr.wasm" }) }) },
      "EINVAL",
    ],
    [
      "wasm final url untrusted",
      { [STT_TINYASR_WASM_URL]: async (url) => ({ status: 200, url: "https://evil.example/tinyasr.wasm", headers: new Headers(), arrayBuffer: async () => bytesOf(wasmHeader) }) },
      "EINVAL",
    ],
    [
      "wasm redirect loop",
      { [STT_TINYASR_WASM_URL]: async (url) => ({ status: 302, url, headers: new Headers({ location: STT_TINYASR_WASM_URL }) }) },
      "STT_BINARY_DOWNLOAD_FAILED",
    ],
    [
      "vad helper wrong magic",
      {
        [tinyasrHelperUrl("silero_vad.onnx.gz")]: async (url) => makeOk(url, Buffer.from("not-gzip")),
      },
      "STT_BAD_MAGIC",
    ],
    [
      "vad helper over cap",
      {
        [tinyasrHelperUrl("silero_vad.onnx.gz")]: async (url) => ({ status: 200, url, headers: new Headers({ "content-length": String(STT_MAX_HELPER_BYTES + 1) }), arrayBuffer: async () => bytesOf(gzVad) }),
      },
      "ETOOLARGE",
    ],
    [
      "helper redirect to evil host",
      {
        [tinyasrHelperUrl("tinylid.bin.gz")]: async (url) => ({ status: 302, url, headers: new Headers({ location: "https://evil.example/lid.gz" }) }),
      },
      "EINVAL",
    ],
    [
      "model HTTP 404 after binary/helpers fetched",
      { [tinyasrModelUrl(STT_TINYASR_DEFAULT_PACK)]: async (url) => ({ status: 404, url, headers: new Headers() }) },
      "STT_MODEL_DOWNLOAD_FAILED",
    ],
    [
      "model bad magic after binary/helpers fetched",
      { [tinyasrModelUrl(STT_TINYASR_DEFAULT_PACK)]: async (url) => makeOk(url, Buffer.from("not-gzip-model")) },
      "STT_BAD_MAGIC",
    ],
    [
      "model redirect to evil host",
      { [tinyasrModelUrl(STT_TINYASR_DEFAULT_PACK)]: async (url) => ({ status: 302, url, headers: new Headers({ location: "https://evil.example/model.tzf.gz" }) }) },
      "EINVAL",
    ],
  ];
  for (const [label, overrides, code] of badCases) {
    failCalls.length = 0;
    await expectInstallFail({ installBinary: true }, failFetch(overrides), code, label);
    ok(!existsSync(installFailRoot), `${label} leaves no partial files/dirs`);
  }
  // Redirect to evil host must never be fetched.
  failCalls.length = 0;
  await expectInstallFail(
    { installBinary: true },
    async (url) => {
      failCalls.push(url);
      return { status: 302, url, headers: new Headers({ location: "https://evil.example/steal.wasm" }) };
    },
    "EINVAL",
    "wasm evil redirect never fetched",
  );
  eq(failCalls.length, 1, "only the initial official fetch happened before rejecting evil redirect");
  // Redirect loop capped at initial + 3 redirects.
  failCalls.length = 0;
  await expectInstallFail({ installBinary: true }, failFetch({ [STT_TINYASR_WASM_URL]: async (url) => ({ status: 302, url, headers: new Headers({ location: STT_TINYASR_WASM_URL }) }) }), "STT_BINARY_DOWNLOAD_FAILED", "wasm redirect loop capped");
  eq(failCalls.length, 4, "redirect loop capped at initial + 3 redirects");

  // Failed re-install preserves a working previous install and config.
  const existingRunner = readFileSync(installedRunner);
  const existingWasm = readFileSync(installedWasm);
  const existingModel = readFileSync(installedModel);
  const existingConfig = readFileSync(sttConfigPath(installRoot));
  await expectThrow(
    () => installTinyasr(installRoot, { installBinary: true, pack: "fr-de.tzf.gz" }, { fetch: failFetch({ [tinyasrModelUrl("fr-de.tzf.gz")]: async (url) => ({ status: 404, url, headers: new Headers() }) }) }),
    "STT_MODEL_DOWNLOAD_FAILED",
    "failed reinstall rejected",
  );
  eq(readFileSync(installedRunner), existingRunner, "existing runner preserved after failed reinstall");
  eq(readFileSync(installedWasm), existingWasm, "existing wasm preserved after failed reinstall");
  eq(readFileSync(installedModel), existingModel, "existing model preserved after failed reinstall");
  eq(readFileSync(sttConfigPath(installRoot)), existingConfig, "existing config preserved after failed reinstall");
  ok(!existsSync(path.join(installModelsDir, "fr-de.tzf.gz")), "failed reinstall writes no new model");
  eq(readdirSync(installModelsDir).sort(), ["en-ru-uk.tzf.gz", "silero_vad.onnx.gz", "tinylid.bin.gz"], "no partial files after failed reinstall");
  eq(readdirSync(installBinDir).sort(), ["tinyasr-runner.mjs", "tinyasr.wasm"], "bin dir clean after failed reinstall");

  // Missing VAD helper makes an installed-runner provider unavailable (MODEL_MISSING).
  const missingHelperRoot = path.join(tmp, "install-missing-helper", "pi-nook");
  await installTinyasr(missingHelperRoot, { installBinary: true }, { fetch: makeInstallFetch([]) });
  rmSync(path.join(sttModelsDir(missingHelperRoot), "silero_vad.onnx.gz"));
  const missingHelperStatus = buildSttStatus(missingHelperRoot, loadSttConfig(missingHelperRoot), envFor(emptyBinDir));
  ok(missingHelperStatus.tinyasr.modelFound === false && missingHelperStatus.tinyasr.errorCode === "MODEL_MISSING" && missingHelperStatus.tinyasr.available === false, "installed runtime without VAD helper reports MODEL_MISSING");

  // -------------------------------------------------------------------------
  // 15. Static wiring: IPC, preload, types, store, Settings UI, CSS, composer, mic permission.
  // -------------------------------------------------------------------------
  const mainSource = readFileSync("electron/main.ts", "utf8");
  for (const channel of ["stt:status", "stt:config:get", "stt:config:set", "stt:transcribe", "stt:models:download", "stt:cancel"]) {
    ok(mainSource.includes(`ipcMain.handle("${channel}"`), `main registers IPC ${channel}`);
  }
  ok(mainSource.includes('from "./stt.ts"') && mainSource.includes("createSttService("), "main wires the local STT service");
  ok(mainSource.includes('broadcastToWindows("stt:changed"'), "main broadcasts stt:changed");
  ok(mainSource.includes("reason: \"install\"") && mainSource.includes("onStep") && mainSource.includes("installBinary"), "main forwards one-click install steps over stt:changed");
  ok(mainSource.includes("setPermissionRequestHandler") && mainSource.includes("mediaTypes") && /audio/.test(mainSource), "main gates microphone permission to audioCapture");
  ok(!/ipcMain\.handle\("stt:[^"]+",[^)]*fetch/i.test(mainSource), "no network in stt IPC handlers");

  const preload = readFileSync("electron/preload.ts", "utf8");
  ok(/stt:\s*\{/.test(preload), "preload exposes window.piDesktop.stt");
  for (const call of ['ipcRenderer.invoke("stt:status")', 'ipcRenderer.invoke("stt:config:get")', 'ipcRenderer.invoke("stt:config:set"', 'ipcRenderer.invoke("stt:transcribe"', 'ipcRenderer.invoke("stt:models:download"', 'ipcRenderer.invoke("stt:cancel")']) {
    ok(preload.includes(call), `preload wires ${call}`);
  }
  ok(preload.includes('ipcRenderer.on("stt:changed"'), "preload subscribes to stt:changed");

  const types = readFileSync("src/types.ts", "utf8");
  ok(types.includes("SttConfig") && types.includes("SttStatus") && types.includes("SttTranscribeResult") && types.includes("SttTranscribeInput") && types.includes("SttDownloadResult") && types.includes("SttAttempt") && types.includes("SttProviderStatus"), "types declares STT types");
  ok(types.includes("installBinary?: boolean") && types.includes("binaryPath?: string") && types.includes("helpers?: string[]") && types.includes("step?: string"), "types declare one-click install fields/steps");
  ok(/stt\?:\s*\{/.test(types) || /stt:\s*\{/.test(types), "piDesktop type declares stt bridge");
  ok(types.includes("status: () => Promise<SttStatus>") && types.includes("transcribe: (input: SttTranscribeInput)"), "stt bridge signatures declared");
  ok(!/SttConfig[^}]*apiKey|SttConfig[^}]*baseUrl|SttConfig[^}]*remoteUrl/i.test(types), "SttConfig type has no remote/secret fields");

  const store = readFileSync("src/state/store.ts", "utf8");
  for (const token of ["sttStatus:", "sttConfig:", "loadSttStatus:", "loadSttConfig:", "saveSttConfig:", "downloadSttModel:", "installSttTinyasr:", "sttInstallStep:", "setSttInstallStep:"]) {
    ok(store.includes(token), `store declares ${token}`);
  }
  ok(store.includes("window.piDesktop.stt") && store.includes("api.transcribe"), "store calls preload stt bridge");
  ok(store.includes("installBinary: true"), "store one-click action requests binary install through downloadModel");
  ok(store.includes("sttStatus:") && store.includes("sttConfig:") && store.includes("sttError"), "store exposes STT state fields");
  const mainTsx = readFileSync("src/main.tsx", "utf8");
  ok(mainTsx.includes("piDesktop?.stt?.onChanged"), "renderer subscribes to stt:changed");
  ok(mainTsx.includes("setSttInstallStep"), "renderer tracks live install steps from stt:changed");
  const voiceCssIdx = mainTsx.indexOf('import "./styles/voice.css";');
  const coverageIdx = mainTsx.indexOf('import "./styles/theme-coverage.css";');
  ok(voiceCssIdx > 0 && coverageIdx > voiceCssIdx, "voice.css imported before theme-coverage.css");
  ok(mainTsx.indexOf('import "./styles/help.css";') < voiceCssIdx, "voice.css imported after help.css");

  const settingsModal = readFileSync("src/components/SettingsModal.tsx", "utf8");
  ok(settingsModal.includes("<VoiceSettings />") && settingsModal.includes('from "./VoiceSettings"'), "SettingsModal mounts real VoiceSettings");
  ok(!/section=\{sectionDef\("voice"/.test(settingsModal), "SettingsModal no longer renders planned Voice shells");
  const voiceSettings = readFileSync("src/components/VoiceSettings.tsx", "utf8");
  for (const selector of [".voice-settings", ".voice-hero", ".voice-provider-card", ".voice-status-pill", ".voice-model-card", ".voice-privacy-note", ".voice-install-row", ".voice-install-btn", ".voice-install-status"]) {
    ok(voiceSettings.includes(selector.slice(1)), `VoiceSettings uses stable class ${selector}`);
  }
  ok(voiceSettings.includes('data-voice-action="download"') && voiceSettings.includes('data-voice-install-btn="true"'), "VoiceSettings exposes one prominent install button");
  ok(voiceSettings.includes('data-voice-action="download-model"'), "VoiceSettings keeps the separate model-only download action");
  ok(voiceSettings.includes("Download TinyASR") && voiceSettings.includes("Скачать TinyASR"), "one-click button copy present in English and Russian");
  ok(voiceSettings.includes("data-voice-install-status") && voiceSettings.includes("data-voice-install-hint"), "VoiceSettings renders install step status and local-only hint");
  ok(voiceSettings.includes("installSttTinyasr") && voiceSettings.includes("sttInstallStep"), "VoiceSettings calls the one-click install action and reads live steps");
  ok(!/<select\b/.test(voiceSettings) && !/<option\b/.test(voiceSettings), "VoiceSettings uses no native select");
  ok(!/api[_ -]?key|openai|baseUrl|endpoint|https:\/\/api\./i.test(voiceSettings), "VoiceSettings has no API key / remote URL fields");
  const enLocale = readFileSync("src/locales/en.ts", "utf8");
  ok(/Audio is processed locally; temporary files are deleted; audio and transcripts are never uploaded, logged or stored\./.test(enLocale), "English locale pins the local-only privacy copy");
  ok(/On-device speech recognition — audio never leaves this PC/.test(enLocale), "English locale pins the on-device hero copy");
  ok(voiceSettings.includes('t("voice.privacy.note")') && voiceSettings.includes('t("voice.heroTitle")'), "VoiceSettings renders the local-only hero and privacy copy from en.ts");
  ok(voiceSettings.includes("TinyASR") && voiceSettings.includes("whisper.cpp"), "VoiceSettings surfaces TinyASR primary and whisper.cpp local fallback");
  ok(voiceSettings.includes("dkaraush/tinyasr") && voiceSettings.includes("TelegramMessenger/TinyASR"), "VoiceSettings links TinyASR source and model repo");
  ok(
    voiceSettings.includes("isAbsoluteLocalPathForPlatform") &&
      voiceSettings.includes("/^[A-Za-z]:[\\\\/]/") &&
      voiceSettings.includes("isUnc") &&
      !voiceSettings.includes('!raw.startsWith("/")'),
    "VoiceSettings accepts Windows drive and UNC absolute paths",
  );
  const voiceCss = readFileSync("src/styles/voice.css", "utf8");
  for (const selector of [".voice-settings", ".voice-hero", ".voice-provider-card", ".voice-status-pill", ".voice-model-card", ".voice-privacy-note", ".voice-install-row", ".voice-install-btn", ".voice-install-status", ".voice-install-hint"]) {
    ok(voiceCss.includes(selector), `voice.css covers ${selector}`);
  }
  ok(/color-mix\(in srgb, var\(--/.test(voiceCss), "voice.css derives tints with color-mix() over theme vars");
  ok(!/scrollbar-width\s*:\s*thin|scrollbar-color\s*:/i.test(voiceCss), "voice.css has no native thin scrollbar overrides");
  ok(/padding-inline|margin-inline|inset-inline|border-inline/.test(voiceCss), "voice.css uses logical properties for RTL");
  ok(/var\(--panel\)/.test(voiceCss) && /var\(--accent\)/.test(voiceCss) && /var\(--text\)/.test(voiceCss), "voice.css derives surfaces from theme tokens");
  ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(voiceCss.replace(/\/\*[\s\S]*?\*\//g, "")), "voice.css uses no color literals");
  ok(/data-reduced-motion|prefers-reduced-motion/.test(voiceCss), "voice.css respects reduced motion");

  const registry = readFileSync("src/lib/settings-registry.ts", "utf8");
  const voiceBlock = registry.slice(registry.indexOf('id: "voice"'), registry.indexOf('id: "accessibility"'));
  const dictationBlock = voiceBlock.slice(voiceBlock.indexOf('id: "dictation"'), voiceBlock.indexOf('id: "stt"'));
  const sttBlock = voiceBlock.slice(voiceBlock.indexOf('id: "stt"'), voiceBlock.indexOf('id: "read-aloud"'));
  ok(dictationBlock.length > 0 && sttBlock.length > 0, "voice registry keeps dictation and stt sections");
  ok(!/shell: true/.test(dictationBlock) && !/shell: true/.test(sttBlock), "voice dictation/stt registry sections are no longer planned shells");
  const composer = readFileSync("src/components/Composer.tsx", "utf8");
  const capture = readFileSync("src/lib/voice-capture.ts", "utf8");
  ok(composer.includes("composer-voice-btn"), "Composer renders .composer-voice-btn mic button");
  ok(composer.includes("transcribeStt") && composer.includes("startMicrophoneCapture") && composer.includes("bytesToBase64"), "Composer wires mic capture to local stt.transcribe");
  ok(capture.includes("getUserMedia") && capture.includes("AudioContext") && capture.includes("onLimit"), "voice-capture captures mic PCM via Web Audio");
  ok((capture.includes("getTracks") && capture.includes(".stop()")) || capture.includes("stopAllTracks"), "voice-capture releases media tracks on stop/cancel/unmount");
  ok(composer.includes("composer-voice-hud"), "Composer renders compact voice recording HUD");
  ok(composer.includes("autoSend"), "Composer respects autoSend setting (off by default)");

  console.log(`STT_BACKEND_OK ${JSON.stringify({ checks })}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

/**
 * Source for the local `tinyasr-runner.mjs` script installed by the one-click
 * "Download TinyASR" flow. It runs the official cross-platform TinyASR
 * WebAssembly build (dkaraush/tinyasr, pinned commit) together with the
 * unpacked official model packs and helper models. The script makes no
 * network calls and keeps all audio in memory.
 *
 * Kept as a string so esbuild bundles it into the Electron main bundle and the
 * installer can atomically write it into `<config>/stt/bin/`.
 */
export const STT_TINYASR_RUNNER_SOURCE = String.raw`#!/usr/bin/env node
// Pi Nook local TinyASR runner (official TinyASR WebAssembly build).
// No network access: audio, model packs and transcripts stay on this machine.
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const MAX_MODEL_FILE_BYTES = 128 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
const MAX_WAV_BYTES = 16 * 1024 * 1024;
const BEAM = 1;
const SAMPLE_RATE = 16000;
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function fail(message, code = 1) {
  process.stderr.write("tinyasr: " + String(message || "failed").replace(/[\r\n]+/g, " ") + "\n");
  process.exit(code);
}

function parseArgs(argv) {
  const out = { model: "", language: "auto", input: "", json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") { out.json = true; continue; }
    if (arg === "--model" || arg === "--language" || arg === "--input") {
      const value = argv[i + 1];
      if (typeof value !== "string" || !value) fail("missing value for " + arg, 2);
      out[arg.slice(2)] = value;
      i += 1;
      continue;
    }
    fail("unknown argument", 2);
  }
  if (!out.model || !out.input) fail("usage: tinyasr --model <pack> --language <code|auto> --input <wav> --json", 2);
  if (out.language.length > 64) fail("invalid language", 2);
  return out;
}

function readWavPcm(file) {
  let info;
  try { info = statSync(file); } catch { fail("cannot read input audio"); }
  if (!info.isFile() || info.size <= 0 || info.size > MAX_WAV_BYTES) fail("invalid input audio");
  let buf;
  try { buf = readFileSync(file); } catch { fail("cannot read input audio"); }
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") fail("unsupported audio format");
  let fmt = null;
  let data = null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (size > buf.length - start) fail("unsupported audio format");
    if (id === "fmt ") {
      if (size < 16) fail("unsupported audio format");
      fmt = {
        format: buf.readUInt16LE(start),
        channels: buf.readUInt16LE(start + 2),
        sampleRate: buf.readUInt32LE(start + 4),
        bits: buf.readUInt16LE(start + 14),
      };
    } else if (id === "data") {
      data = buf.subarray(start, start + size);
    }
    offset = start + size + (size % 2);
  }
  if (!fmt || !data) fail("unsupported audio format");
  if (fmt.format !== 1 || fmt.channels !== 1 || fmt.bits !== 16 || fmt.sampleRate !== SAMPLE_RATE) fail("expected 16 kHz mono PCM16 WAV");
  if (data.length < 2 || data.length % 2 !== 0) fail("empty or malformed audio");
  const samples = new Float32Array(data.length / 2);
  for (let i = 0; i < samples.length; i += 1) samples[i] = data.readInt16LE(i * 2) / 32768;
  return samples;
}

function readModelBytes(file, label) {
  let info;
  try { info = statSync(file); } catch { fail(label + " not found"); }
  if (!info.isFile() || info.size <= 0 || info.size > MAX_MODEL_FILE_BYTES) fail(label + " is invalid");
  let raw;
  try { raw = readFileSync(file); } catch { fail("cannot read " + label); }
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    try {
      return new Uint8Array(gunzipSync(raw, { maxOutputLength: MAX_UNPACKED_BYTES }));
    } catch {
      fail(label + " is not valid gzip");
    }
  }
  return new Uint8Array(raw);
}

function createRuntime(wasmBytes) {
  const module = new WebAssembly.Module(wasmBytes);
  const instance = new WebAssembly.Instance(module, { env: { now: () => performance.now() / 1000 } });
  const ex = instance.exports;
  const bytes = () => new Uint8Array(ex.memory.buffer);
  function readString(ptr) {
    if (!ptr) return "";
    const mem = bytes();
    let end = ptr;
    while (end < mem.length && mem[end] !== 0) end += 1;
    return decoder.decode(mem.subarray(ptr, end));
  }
  function allocText(text) {
    const raw = encoder.encode(text + "\0");
    const ptr = ex.tinyasr_alloc(raw.length);
    bytes().set(raw, ptr);
    return [ptr, raw.length];
  }
  function putBytes(data) {
    const ptr = ex.tinyasr_alloc(data.length);
    if (data.length) bytes().set(data, ptr);
    return [ptr, data.length];
  }
  function putFloats(samples) {
    const ptr = ex.tinyasr_alloc(samples.length * 4);
    if (samples.length) new Float32Array(ex.memory.buffer, ptr, samples.length).set(samples);
    return [ptr, samples.length];
  }
  return { ex, readString, allocText, putBytes, putFloats, bytes };
}

function loadModels(rt, modelBytes, vadBytes) {
  const [ap, al] = rt.putBytes(modelBytes);
  const [vp, vl] = rt.putBytes(vadBytes);
  const err = rt.ex.tinyasr_alloc(512);
  rt.bytes()[err] = 0;
  let m = 0;
  try { m = rt.ex.tinyasr_load(ap, al, vp, vl, err, 512); } catch { m = 0; }
  const message = rt.readString(err);
  rt.ex.tinyasr_dealloc(ap, al);
  rt.ex.tinyasr_dealloc(vp, vl);
  rt.ex.tinyasr_dealloc(err, 512);
  if (!m) fail(message || "could not load TinyASR model");
  return m;
}

function pickLanguage(rt, m, language, pcm, tinylidBytes, vadBytes) {
  const count = rt.ex.tinyasr_lang_count(m);
  const langs = [];
  for (let i = 0; i < count; i += 1) langs.push(rt.readString(rt.ex.tinyasr_lang(m, i)));
  const wanted = String(language || "auto").trim();
  if (wanted && wanted.toLowerCase() !== "auto") return wanted;
  if (tinylidBytes && tinylidBytes.length > 0 && langs.length > 0) {
    let lid = 0;
    try {
      const [lp, ll] = rt.putBytes(tinylidBytes);
      lid = rt.ex.tinylid_load(lp, ll);
      rt.ex.tinyasr_dealloc(lp, ll);
      if (lid) {
        const [vp, vl] = rt.putBytes(vadBytes);
        rt.ex.tinylid_set_vad(lid, vp, vl);
        rt.ex.tinyasr_dealloc(vp, vl);
        const [ap, an] = rt.putFloats(pcm);
        const out = rt.ex.tinyasr_alloc(32);
        const prob = rt.ex.tinyasr_alloc(4);
        const memZero = rt.bytes();
        for (let i = 0; i < 32; i += 1) memZero[out + i] = 0;
        const [cp, cl] = rt.allocText(langs.join(","));
        let rc = 0;
        try { rc = rt.ex.tinylid_detect(lid, ap, an, cp, out, 32, prob); } catch { rc = 0; }
        const detected = rt.readString(out);
        rt.ex.tinyasr_dealloc(cp, cl);
        rt.ex.tinyasr_dealloc(out, 32);
        rt.ex.tinyasr_dealloc(prob, 4);
        rt.ex.tinyasr_dealloc(ap, an * 4);
        if (rc === 1 && detected && langs.some((code) => code.toLowerCase() === detected.toLowerCase())) return detected;
      }
    } catch {
      // Language detection is optional; fall back to the model default below.
    } finally {
      if (lid) { try { rt.ex.tinylid_free(lid); } catch { /* ignore */ } }
    }
  }
  return langs[0] || "en";
}

function transcribeWithModel(rt, m, lang, pcm) {
  const [lp, ll] = rt.allocText(lang);
  const err = rt.ex.tinyasr_alloc(512);
  rt.bytes()[err] = 0;
  let f = 0;
  try { f = rt.ex.tinyasr_file_new(m, lp, BEAM, err, 512); } catch { f = 0; }
  const message = rt.readString(err);
  rt.ex.tinyasr_dealloc(lp, ll);
  rt.ex.tinyasr_dealloc(err, 512);
  if (!f) fail(message || "could not start recognition");
  const pieces = [];
  const drain = () => {
    for (;;) {
      const ptr = rt.ex.tinyasr_file_next(f);
      if (!ptr) break;
      let parsed = null;
      try { parsed = JSON.parse(rt.readString(ptr)); } catch { parsed = null; }
      if (Array.isArray(parsed)) pieces.push(...parsed);
    }
  };
  try {
    const chunk = 80000;
    for (let offset = 0; offset < pcm.length; offset += chunk) {
      const slice = pcm.subarray(offset, Math.min(offset + chunk, pcm.length));
      const [pp, pn] = rt.putFloats(slice);
      rt.ex.tinyasr_file_push(f, pp, pn);
      rt.ex.tinyasr_dealloc(pp, pn * 4);
      drain();
    }
    rt.ex.tinyasr_file_finish(f);
    drain();
    const detected = rt.readString(rt.ex.tinyasr_file_lang(f));
    const text = pieces.map((piece) => (piece && typeof piece.text === "string" ? piece.text : "")).filter(Boolean).join(" ").trim();
    return { text, language: detected || lang };
  } finally {
    try { rt.ex.tinyasr_file_free(f); } catch { /* ignore */ }
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const pcm = readWavPcm(args.input);
  const here = path.dirname(fileURLToPath(import.meta.url));
  let wasmBytes;
  try { wasmBytes = new Uint8Array(readFileSync(path.join(here, "tinyasr.wasm"))); } catch { fail("TinyASR runtime (tinyasr.wasm) is missing"); }
  if (wasmBytes.length < 8 || wasmBytes[0] !== 0x00 || wasmBytes[1] !== 0x61 || wasmBytes[2] !== 0x73 || wasmBytes[3] !== 0x6d) fail("TinyASR runtime is invalid");
  const modelBytes = readModelBytes(args.model, "TinyASR model pack");
  const modelsDir = path.dirname(path.resolve(args.model));
  let vadFile = "";
  for (const candidate of [path.join(modelsDir, "silero_vad.onnx.gz"), path.join(modelsDir, "silero_vad.onnx")]) {
    try { if (statSync(candidate).isFile()) { vadFile = candidate; break; } } catch { /* try next */ }
  }
  if (!vadFile) fail("TinyASR helper model silero_vad.onnx.gz is missing");
  const vadBytes = readModelBytes(vadFile, "TinyASR VAD helper");
  let tinylidBytes = null;
  for (const candidate of [path.join(modelsDir, "tinylid.bin.gz"), path.join(modelsDir, "tinylid.bin")]) {
    try { if (statSync(candidate).isFile()) { tinylidBytes = readModelBytes(candidate, "TinyASR language helper"); break; } } catch { /* try next */ }
  }
  let rt;
  try { rt = createRuntime(wasmBytes); } catch { fail("TinyASR runtime could not be loaded"); }
  const m = loadModels(rt, modelBytes, vadBytes);
  try {
    const lang = pickLanguage(rt, m, args.language, pcm, tinylidBytes, vadBytes);
    const result = transcribeWithModel(rt, m, lang, pcm);
    if (args.json) process.stdout.write(JSON.stringify(result) + "\n");
    else process.stdout.write(result.text + "\n");
  } finally {
    try { rt.ex.tinyasr_free(m); } catch { /* ignore */ }
  }
}

try { main(); } catch (error) { fail(error && error.message ? error.message : "failed"); }
`;

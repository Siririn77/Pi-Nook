/**
 * Pure PCM/WAV helpers for Pi Nook local speech-to-text (v0.5.0 step 26).
 *
 * This module has no DOM/Node/React/Electron/network dependencies so it can be
 * bundled into the renderer (Web Audio capture), the Electron main process
 * (local STT adapters) and unit-tested in Node.
 *
 * Contract:
 *  - `encodeWavPcm16` writes a canonical 44-byte RIFF/WAVE PCM16 header plus
 *    interleaved little-endian 16-bit samples (channels 1..2, 8-96 kHz, <= 60s);
 *  - `parseWav` is strict: only uncompressed PCM16 RIFF/WAVE is accepted. Float
 *    (format 3), compressed codecs (2/6/7/0x55...), truncated/oversized/malformed
 *    chunks, zero-frame data and > 60s or > 10 MB inputs are rejected;
 *  - `mixToMono`, `downsample`, `resampleLinear` and `resampleTo16k` convert
 *    captured audio into the 16 kHz mono PCM16 form local STT engines expect;
 *  - base64 helpers are strict (no data URLs, whitespace or malformed padding)
 *    and environment-independent (pure JS, no Buffer/btoa dependency).
 */

export const WAV_HEADER_BYTES = 44;
export const WAV_TARGET_SAMPLE_RATE = 16000;
export const WAV_MIN_SAMPLE_RATE = 8000;
export const WAV_MAX_SAMPLE_RATE = 96000;
export const WAV_MAX_CHANNELS = 2;
export const WAV_MAX_SECONDS = 60;
export const WAV_MAX_BYTES = 10 * 1024 * 1024;
export const WAV_MAX_FRAMES = WAV_MAX_BYTES / 2;

export type WavErrorCode = "EINVAL" | "EFORMAT" | "ETOOLARGE";

export class WavError extends Error {
  code: WavErrorCode;
  constructor(message: string, code: WavErrorCode = "EINVAL") {
    super(message);
    this.name = "WavError";
    this.code = code;
  }
}

export interface ParsedWav {
  /** Interleaved samples in [-1, 1] (frames * channels). */
  samples: Float32Array;
  sampleRate: number;
  channels: number;
  frames: number;
  durationMs: number;
}

export interface SttWavConversion {
  /** Canonical 16 kHz mono PCM16 WAV bytes ready for a local STT engine. */
  wav: Uint8Array;
  /** Audio duration in milliseconds (independent of resampling). */
  durationMs: number;
  sourceSampleRate: number;
  sourceChannels: number;
  sourceBytes: number;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) table[BASE64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function assertSampleRate(value: unknown, label: string): number {
  if (!isInteger(value) || value < WAV_MIN_SAMPLE_RATE || value > WAV_MAX_SAMPLE_RATE) {
    throw new WavError(`${label} must be an integer between ${WAV_MIN_SAMPLE_RATE} and ${WAV_MAX_SAMPLE_RATE} Hz`, "EINVAL");
  }
  return value;
}

function assertChannels(value: unknown): number {
  if (!isInteger(value) || value < 1 || value > WAV_MAX_CHANNELS) {
    throw new WavError(`WAV channels must be 1 or ${WAV_MAX_CHANNELS}`, "EINVAL");
  }
  return value;
}

function toSamples(value: unknown): Float32Array {
  if (!(value instanceof Float32Array)) throw new WavError("Samples must be a Float32Array", "EINVAL");
  return value;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i) & 0x7f);
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(bytes[offset + i]);
  return out;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value > 1) return 1;
  if (value < -1) return -1;
  return value;
}

/**
 * Encode interleaved float samples (length = frames * channels) into a canonical
 * PCM16 RIFF/WAVE buffer. Float values are clamped to [-1, 1] and quantized.
 */
export function encodeWavPcm16(samples: Float32Array, sampleRate: number, channels = 1): Uint8Array {
  const input = toSamples(samples);
  const rate = assertSampleRate(sampleRate, "Sample rate");
  const ch = assertChannels(channels);
  if (input.length === 0) throw new WavError("WAV cannot be empty", "EINVAL");
  if (input.length % ch !== 0) throw new WavError("Sample count must be divisible by channels", "EINVAL");
  const frames = input.length / ch;
  if (frames > rate * WAV_MAX_SECONDS) throw new WavError(`WAV cannot exceed ${WAV_MAX_SECONDS} seconds`, "ETOOLARGE");
  const dataSize = frames * ch * 2;
  const totalBytes = WAV_HEADER_BYTES + dataSize;
  if (totalBytes > WAV_MAX_BYTES) throw new WavError(`WAV cannot exceed ${WAV_MAX_BYTES} bytes`, "ETOOLARGE");

  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, totalBytes - 8, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, ch, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * ch * 2, true); // byte rate
  view.setUint16(32, ch * 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = WAV_HEADER_BYTES;
  for (let i = 0; i < input.length; i += 1) {
    const value = clampUnit(input[i]);
    const scaled = Math.round(value * 32767);
    const pcm = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
    view.setInt16(offset, pcm, true);
    offset += 2;
  }
  return bytes;
}

/** Parse and strictly validate an uncompressed PCM16 RIFF/WAVE buffer. */
export function parseWav(bytes: Uint8Array): ParsedWav {
  if (!(bytes instanceof Uint8Array)) throw new WavError("WAV input must be a Uint8Array", "EINVAL");
  if (bytes.length < WAV_HEADER_BYTES) throw new WavError("WAV file is too short", "EFORMAT");
  if (bytes.length > WAV_MAX_BYTES) throw new WavError(`WAV cannot exceed ${WAV_MAX_BYTES} bytes`, "ETOOLARGE");

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WAVE") {
    throw new WavError("Not a RIFF/WAVE file", "EFORMAT");
  }
  const riffSize = view.getUint32(4, true);
  if (riffSize + 8 !== bytes.length) throw new WavError("RIFF size does not match file length", "EFORMAT");

  let offset = 12;
  let fmtSeen = false;
  let dataSeen = false;
  let channels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let dataOffset = 0;
  let dataSize = 0;

  while (offset + 8 <= bytes.length) {
    const id = readAscii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (body + size > bytes.length) throw new WavError(`WAV chunk ${id.trim() || "?"} is truncated`, "EFORMAT");

    if (id === "fmt ") {
      if (fmtSeen) throw new WavError("Duplicate fmt chunk", "EFORMAT");
      if (size < 16) throw new WavError("fmt chunk is too short", "EFORMAT");
      const format = view.getUint16(body, true);
      if (format !== 1) throw new WavError("Only uncompressed PCM16 WAV is supported", "EFORMAT");
      const ch = view.getUint16(body + 2, true);
      const rate = view.getUint32(body + 4, true);
      const byteRate = view.getUint32(body + 8, true);
      const align = view.getUint16(body + 12, true);
      const bits = view.getUint16(body + 14, true);
      if (ch < 1 || ch > WAV_MAX_CHANNELS) throw new WavError(`WAV channels must be 1 or ${WAV_MAX_CHANNELS}`, "EFORMAT");
      if (!isInteger(rate) || rate < WAV_MIN_SAMPLE_RATE || rate > WAV_MAX_SAMPLE_RATE) {
        throw new WavError(`WAV sample rate must be ${WAV_MIN_SAMPLE_RATE}-${WAV_MAX_SAMPLE_RATE} Hz`, "EFORMAT");
      }
      if (bits !== 16) throw new WavError("Only 16-bit PCM WAV is supported", "EFORMAT");
      if (align !== ch * 2 || byteRate !== rate * ch * 2) throw new WavError("WAV fmt header is inconsistent", "EFORMAT");
      fmtSeen = true;
      channels = ch;
      sampleRate = rate;
      blockAlign = align;
    } else if (id === "data") {
      if (!fmtSeen) throw new WavError("data chunk must follow fmt", "EFORMAT");
      if (dataSeen) throw new WavError("Duplicate data chunk", "EFORMAT");
      if (size === 0 || size % blockAlign !== 0) throw new WavError("WAV data chunk is empty or misaligned", "EFORMAT");
      dataSeen = true;
      dataOffset = body;
      dataSize = size;
    }
    offset = body + size + (size % 2);
  }
  if (offset !== bytes.length) throw new WavError("WAV file has trailing or malformed chunk data", "EFORMAT");
  if (!fmtSeen || !dataSeen) throw new WavError("WAV file is missing fmt or data", "EFORMAT");

  const frames = dataSize / blockAlign;
  const durationMs = (frames / sampleRate) * 1000;
  if (durationMs > WAV_MAX_SECONDS * 1000) {
    throw new WavError(`WAV cannot exceed ${WAV_MAX_SECONDS} seconds`, "ETOOLARGE");
  }
  if (frames > WAV_MAX_FRAMES) throw new WavError(`WAV cannot exceed ${WAV_MAX_BYTES} bytes`, "ETOOLARGE");

  const samples = new Float32Array(frames * channels);
  const dv = new DataView(bytes.buffer, bytes.byteOffset + dataOffset, dataSize);
  for (let i = 0; i < samples.length; i += 1) {
    const pcm = dv.getInt16(i * 2, true);
    samples[i] = pcm / 32767;
  }
  return { samples, sampleRate, channels, frames, durationMs };
}

/** Average interleaved channels down to a single mono channel. */
export function mixToMono(samples: Float32Array, channels: number): Float32Array {
  const input = toSamples(samples);
  const ch = assertChannels(channels);
  if (input.length % ch !== 0) throw new WavError("Sample count must be divisible by channels", "EINVAL");
  if (ch === 1) return new Float32Array(input);
  const frames = input.length / ch;
  const out = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0;
    for (let c = 0; c < ch; c += 1) sum += input[frame * ch + c];
    out[frame] = sum / ch;
  }
  return out;
}

/** Linear-interpolation resampler for mono float samples (any direction). */
export function resampleLinear(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  const input = toSamples(samples);
  const from = assertSampleRate(fromRate, "Source sample rate");
  const to = assertSampleRate(toRate, "Target sample rate");
  if (input.length === 0) return new Float32Array(0);
  if (from === to) return new Float32Array(input);
  const outLength = Math.max(1, Math.round((input.length * to) / from));
  const out = new Float32Array(outLength);
  const ratio = from / to;
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const low = Math.floor(pos);
    const high = Math.min(input.length - 1, low + 1);
    const frac = pos - low;
    if (low >= input.length) {
      out[i] = input[input.length - 1];
    } else {
      out[i] = input[low] * (1 - frac) + input[high] * frac;
    }
  }
  return out;
}

/**
 * Box-average downsample (anti-aliasing) for mono float samples. Requires
 * `toRate <= fromRate`; use `resampleLinear` to upsample.
 */
export function downsample(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  const input = toSamples(samples);
  const from = assertSampleRate(fromRate, "Source sample rate");
  const to = assertSampleRate(toRate, "Target sample rate");
  if (to > from) throw new WavError("downsample requires target rate <= source rate", "EINVAL");
  if (input.length === 0) return new Float32Array(0);
  if (from === to) return new Float32Array(input);
  const outLength = Math.max(1, Math.round((input.length * to) / from));
  const out = new Float32Array(outLength);
  const ratio = from / to;
  for (let i = 0; i < outLength; i += 1) {
    const start = i * ratio;
    const end = Math.min(input.length, (i + 1) * ratio);
    const first = Math.floor(start);
    const last = Math.max(first + 1, Math.ceil(end));
    let sum = 0;
    let count = 0;
    for (let j = first; j < last && j < input.length; j += 1) {
      sum += input[j];
      count += 1;
    }
    out[i] = count > 0 ? sum / count : 0;
  }
  return out;
}

/** Convert mono float samples from any supported rate to 16 kHz. */
export function resampleTo16k(samples: Float32Array, sampleRate: number): Float32Array {
  const rate = assertSampleRate(sampleRate, "Sample rate");
  const input = toSamples(samples);
  if (rate === WAV_TARGET_SAMPLE_RATE) return new Float32Array(input);
  if (rate > WAV_TARGET_SAMPLE_RATE) return downsample(input, rate, WAV_TARGET_SAMPLE_RATE);
  return resampleLinear(input, rate, WAV_TARGET_SAMPLE_RATE);
}

/**
 * Validate arbitrary PCM16 WAV input and convert it to canonical 16 kHz mono
 * PCM16 WAV bytes (what the local STT adapters receive on disk).
 */
export function convertToSttWav(bytes: Uint8Array): SttWavConversion {
  const parsed = parseWav(bytes);
  const mono = mixToMono(parsed.samples, parsed.channels);
  const resampled = resampleTo16k(mono, parsed.sampleRate);
  const wav = encodeWavPcm16(resampled, WAV_TARGET_SAMPLE_RATE, 1);
  return {
    wav,
    durationMs: parsed.durationMs,
    sourceSampleRate: parsed.sampleRate,
    sourceChannels: parsed.channels,
    sourceBytes: bytes.length,
  };
}

/** Encode bytes to standard base64 (pure JS, no padding surprises). */
export function bytesToBase64(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) throw new WavError("bytesToBase64 expects a Uint8Array", "EINVAL");
  let out = "";
  const length = bytes.length;
  for (let i = 0; i < length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < length ? bytes[i + 1] : 0;
    const b2 = i + 2 < length ? bytes[i + 2] : 0;
    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += i + 1 < length ? BASE64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < length ? BASE64_ALPHABET[b2 & 0x3f] : "=";
  }
  return out;
}

/** True when `input` is a strict, canonical (padded) base64 string. */
export function isStrictBase64(input: unknown): input is string {
  if (typeof input !== "string" || input.length === 0 || input.length % 4 !== 0) return false;
  if (input.length > Math.ceil(WAV_MAX_BYTES / 3) * 4 + 4) return false;
  const padIndex = input.indexOf("=");
  const dataEnd = padIndex >= 0 ? padIndex : input.length;
  if (padIndex >= 0) {
    const pad = input.slice(padIndex);
    if (pad !== "=" && pad !== "==") return false;
  }
  for (let i = 0; i < dataEnd; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 128 || BASE64_LOOKUP[code] < 0) return false;
  }
  return true;
}

/** Strictly decode base64 into bytes; rejects data URLs, whitespace and bad padding. */
export function base64ToBytes(input: string): Uint8Array {
  if (typeof input !== "string" || input.length === 0) throw new WavError("Audio data is required", "EINVAL");
  if (!isStrictBase64(input)) throw new WavError("Audio data must be valid base64", "EINVAL");
  let padding = 0;
  if (input.endsWith("==")) padding = 2;
  else if (input.endsWith("=")) padding = 1;
  const outLength = (input.length / 4) * 3 - padding;
  if (outLength <= 0) throw new WavError("Audio data is empty", "EINVAL");
  if (outLength > WAV_MAX_BYTES) throw new WavError(`WAV cannot exceed ${WAV_MAX_BYTES} bytes`, "ETOOLARGE");
  const out = new Uint8Array(outLength);
  let outPos = 0;
  for (let i = 0; i < input.length; i += 4) {
    const c0 = BASE64_LOOKUP[input.charCodeAt(i)];
    const c1 = BASE64_LOOKUP[input.charCodeAt(i + 1)];
    const c2 = input.charCodeAt(i + 2) === 61 ? 0 : BASE64_LOOKUP[input.charCodeAt(i + 2)];
    const c3 = input.charCodeAt(i + 3) === 61 ? 0 : BASE64_LOOKUP[input.charCodeAt(i + 3)];
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outPos < outLength) out[outPos++] = (triple >> 16) & 0xff;
    if (outPos < outLength) out[outPos++] = (triple >> 8) & 0xff;
    if (outPos < outLength) out[outPos++] = triple & 0xff;
  }
  return out;
}

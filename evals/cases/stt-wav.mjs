/**
 * stt-wav — pure WAV/PCM contract for local speech-to-text (v0.5.0 step 26):
 * encode/decode roundtrips for mono/stereo, header validation, strict parsing
 * that rejects malformed/float/compressed/oversized/misaligned inputs, channel
 * mixing, downsample/resample to 16 kHz mono, 16 kHz WAV conversion and strict
 * base64 helpers.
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
const near = (actual, expected, tolerance, msg) => {
  checks += 1;
  if (!(Math.abs(actual - expected) <= tolerance)) {
    throw new Error(`ASSERT: ${msg} (actual ${actual}, expected ${expected} ± ${tolerance})`);
  }
};
const throwsWith = (fn, code, msg) => {
  let caught = null;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  checks += 1;
  if (!caught) throw new Error("ASSERT: " + msg + " (did not throw)");
  if (code && caught.code !== code) throw new Error(`ASSERT: ${msg} (code ${caught.code}, expected ${code}: ${caught.message})`);
  return caught;
};

const makeSine = (seconds, sampleRate, freq = 440, amplitude = 0.6) => {
  const frames = Math.round(seconds * sampleRate);
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i += 1) out[i] = amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return out;
};

/** Build a raw WAV header + payload so malformed headers can be exercised. */
const buildWav = ({ format = 1, channels = 1, sampleRate = 16000, bits = 16, byteRate, blockAlign, data, extra = "", padRiff = 0 }) => {
  const dataBytes = data ?? new Uint8Array(sampleRate * channels * (bits / 8));
  const align = blockAlign ?? channels * (bits / 8);
  const rate = byteRate ?? sampleRate * align;
  const extraBytes = Buffer.from(extra, "binary");
  const extraChunk = extraBytes.length > 0 ? 8 + extraBytes.length + (extraBytes.length % 2) : 0;
  const total = 44 + extraChunk + dataBytes.length;
  const buf = Buffer.alloc(total);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(total - 8 - padRiff, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(format, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(rate, 28);
  buf.writeUInt16LE(align, 32);
  buf.writeUInt16LE(bits, 34);
  let offset = 36;
  if (extraBytes.length > 0) {
    buf.write("LIST", offset, "ascii");
    buf.writeUInt32LE(extraBytes.length, offset + 4);
    extraBytes.copy(buf, offset + 8);
    offset += extraChunk;
  }
  buf.write("data", offset, "ascii");
  buf.writeUInt32LE(dataBytes.length, offset + 4);
  Buffer.from(dataBytes.buffer, dataBytes.byteOffset, dataBytes.byteLength).copy(buf, offset + 8);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
};

const tmp = mkdtempSync(path.join(os.tmpdir(), "stt-wav-unit-"));
try {
  await build({
    entryPoints: ["src/lib/wav.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "wav.mjs"),
    platform: "node",
  });
  await build({
    entryPoints: ["src/lib/voice-capture.ts"],
    bundle: true,
    format: "esm",
    outfile: path.join(tmp, "voice-capture.mjs"),
    platform: "node",
  });
  const wav = await import(pathToFileURL(path.join(tmp, "wav.mjs")).href);
  const voiceCapture = await import(pathToFileURL(path.join(tmp, "voice-capture.mjs")).href);

  // 1. Constants.
  ok(wav.WAV_TARGET_SAMPLE_RATE === 16000, "target sample rate is 16 kHz");
  ok(wav.WAV_MIN_SAMPLE_RATE === 8000 && wav.WAV_MAX_SAMPLE_RATE === 96000, "sample rate bounds 8k-96k");
  ok(wav.WAV_MAX_CHANNELS === 2, "max channels 2");
  ok(wav.WAV_MAX_SECONDS === 60, "max 60 seconds");
  ok(wav.WAV_MAX_BYTES === 10 * 1024 * 1024, "max 10 MB");
  ok(wav.WAV_HEADER_BYTES === 44, "canonical 44-byte header");

  // 2. Mono encode/parse roundtrip.
  const monoSource = makeSine(1, 16000);
  const monoWav = wav.encodeWavPcm16(monoSource, 16000, 1);
  ok(monoWav instanceof Uint8Array, "encode returns Uint8Array");
  eq(monoWav.length, 44 + 16000 * 2, "mono 1s 16 kHz byte length");
  eq(String.fromCharCode(...monoWav.slice(0, 4)), "RIFF", "RIFF magic");
  eq(String.fromCharCode(...monoWav.slice(8, 12)), "WAVE", "WAVE magic");
  eq(String.fromCharCode(...monoWav.slice(12, 16)), "fmt ", "fmt chunk id");
  eq(String.fromCharCode(...monoWav.slice(36, 40)), "data", "data chunk id");
  const monoView = new DataView(monoWav.buffer, monoWav.byteOffset, monoWav.byteLength);
  eq(monoView.getUint16(20, true), 1, "PCM format tag");
  eq(monoView.getUint16(22, true), 1, "mono channel count");
  eq(monoView.getUint32(24, true), 16000, "sample rate in header");
  eq(monoView.getUint32(28, true), 32000, "byte rate in header");
  eq(monoView.getUint16(32, true), 2, "block align mono");
  eq(monoView.getUint16(34, true), 16, "bits per sample 16");
  eq(monoView.getUint32(40, true), 32000, "data size in header");
  const monoParsed = wav.parseWav(monoWav);
  eq(monoParsed.sampleRate, 16000, "parsed sample rate");
  eq(monoParsed.channels, 1, "parsed channels");
  eq(monoParsed.frames, 16000, "parsed frames");
  near(monoParsed.durationMs, 1000, 0.01, "parsed duration ~1000 ms");
  eq(monoParsed.samples.length, 16000, "parsed sample count");
  let maxErr = 0;
  for (let i = 0; i < monoSource.length; i += 1) {
    maxErr = Math.max(maxErr, Math.abs(monoParsed.samples[i] - monoSource[i]));
  }
  ok(maxErr <= 2 / 32767, `mono roundtrip sample error <= 2 LSB (got ${maxErr})`);
  near(Math.max(...monoParsed.samples), 0.6, 0.01, "amplitude preserved");

  // 3. Clamping, stereo encode/parse roundtrip and interleaving.
  const clipped = wav.encodeWavPcm16(new Float32Array([2, -2, 0.5, -0.5]), 8000, 1);
  const clippedParsed = wav.parseWav(clipped);
  near(clippedParsed.samples[0], 1, 0.001, "samples clamp to +1");
  near(clippedParsed.samples[1], -1, 0.001, "samples clamp to -1");
  near(clippedParsed.samples[2], 0.5, 0.001, "mid sample preserved");
  const stereoFrames = 8000;
  const stereoSource = new Float32Array(stereoFrames * 2);
  for (let i = 0; i < stereoFrames; i += 1) {
    stereoSource[i * 2] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / 44100);
    stereoSource[i * 2 + 1] = 0.25 * Math.sin((2 * Math.PI * 330 * i) / 44100);
  }
  const stereoWav = wav.encodeWavPcm16(stereoSource, 44100, 2);
  eq(stereoWav.length, 44 + stereoFrames * 4, "stereo byte length");
  const stereoParsed = wav.parseWav(stereoWav);
  eq(stereoParsed.channels, 2, "parsed stereo channels");
  eq(stereoParsed.sampleRate, 44100, "parsed stereo sample rate");
  eq(stereoParsed.frames, stereoFrames, "parsed stereo frames");
  eq(stereoParsed.samples.length, stereoFrames * 2, "parsed interleaved sample count");
  near(stereoParsed.samples[0], stereoSource[0], 2 / 32767, "left channel sample");
  near(stereoParsed.samples[1], stereoSource[1], 2 / 32767, "right channel sample");
  eq(wav.encodeWavPcm16(new Float32Array([NaN, Infinity, -Infinity]), 8000, 1).length, 44 + 6, "non-finite samples become silence-ish without NaN");
  const finiteParsed = wav.parseWav(wav.encodeWavPcm16(new Float32Array([NaN, Infinity, -Infinity]), 8000, 1));
  ok(finiteParsed.samples.every((v) => Number.isFinite(v)), "non-finite encoded samples decode finite");

  // 4. Encode validation.
  throwsWith(() => wav.encodeWavPcm16(new Float32Array(0), 16000), "EINVAL", "empty samples rejected");
  throwsWith(() => wav.encodeWavPcm16([0.1], 16000), "EINVAL", "non-Float32Array rejected");
  throwsWith(() => wav.encodeWavPcm16(new Float32Array(4), 16000, 0), "EINVAL", "zero channels rejected");
  throwsWith(() => wav.encodeWavPcm16(new Float32Array(6), 16000, 3), "EINVAL", "3 channels rejected");
  throwsWith(() => wav.encodeWavPcm16(new Float32Array(3), 16000, 2), "EINVAL", "sample count not divisible by channels");
  throwsWith(() => wav.encodeWavPcm16(new Float32Array(10), 4000), "EINVAL", "sample rate below 8k rejected");
  throwsWith(() => wav.encodeWavPcm16(new Float32Array(10), 192000), "EINVAL", "sample rate above 96k rejected");
  throwsWith(() => wav.encodeWavPcm16(new Float32Array(10), 16000.5), "EINVAL", "non-integer sample rate rejected");
  throwsWith(() => wav.encodeWavPcm16(new Float32Array(16000 * 60 + 1), 16000), "ETOOLARGE", "> 60s rejected");
  ok(wav.encodeWavPcm16(new Float32Array(16000 * 60), 16000).length === 44 + 16000 * 60 * 2, "exactly 60s accepted");
  throwsWith(() => wav.encodeWavPcm16(new Float32Array(96000 * 60 * 2), 96000, 2), "ETOOLARGE", "> 10 MB rejected");

  // 5. mixToMono.
  const stereoMix = wav.mixToMono(new Float32Array([1, 0, 0.5, 0.5, -1, 1]), 2);
  eq(Array.from(stereoMix), [0.5, 0.5, 0], "stereo mixed to mono average");
  const monoCopy = wav.mixToMono(new Float32Array([0.25, -0.5]), 1);
  eq(Array.from(monoCopy), [0.25, -0.5], "mono mix returns copy");
  throwsWith(() => wav.mixToMono(new Float32Array([1, 2, 3]), 2), "EINVAL", "misaligned channels rejected");
  throwsWith(() => wav.mixToMono(new Float32Array([1]), 3), "EINVAL", "invalid channel count rejected");

  // 6. downsample / resampleLinear / resampleTo16k.
  const sine48 = makeSine(1, 48000, 440, 0.5);
  const down = wav.downsample(sine48, 48000, 16000);
  near(down.length, 16000, 1, "48k -> 16k output length");
  let rms = 0;
  for (let i = 0; i < down.length; i += 1) rms += down[i] * down[i];
  rms = Math.sqrt(rms / down.length);
  near(rms, 0.5 / Math.SQRT2, 0.02, "downsample preserves signal energy");
  throwsWith(() => wav.downsample(sine48, 16000, 48000), "EINVAL", "downsample rejects upsampling");
  const same = wav.downsample(sine48, 48000, 48000);
  eq(same.length, sine48.length, "equal-rate downsample copies");
  ok(same !== sine48, "equal-rate downsample returns a copy");
  throwsWith(() => wav.downsample(sine48, 1000, 8000), "EINVAL", "invalid source rate rejected");
  const sine8k = makeSine(1, 8000, 440, 0.5);
  const up = wav.resampleLinear(sine8k, 8000, 16000);
  near(up.length, 16000, 1, "8k -> 16k output length");
  near(Math.max(...up), 0.5, 0.03, "upsample preserves amplitude");
  const resampled48 = wav.resampleTo16k(sine48, 48000);
  near(resampled48.length, 16000, 1, "resampleTo16k downsamples 48k");
  const resampled8 = wav.resampleTo16k(sine8k, 8000);
  near(resampled8.length, 16000, 1, "resampleTo16k upsamples 8k");
  const resampled16 = wav.resampleTo16k(makeSine(0.5, 16000), 16000);
  eq(resampled16.length, 8000, "resampleTo16k at 16k keeps length");
  throwsWith(() => wav.resampleTo16k(sine48, 4000), "EINVAL", "resampleTo16k rejects invalid rate");

  // 7. convertToSttWav: 48 kHz stereo -> 16 kHz mono PCM16 with same duration.
  const stereo48Frames = 48000;
  const stereo48 = new Float32Array(stereo48Frames * 2);
  const tone = makeSine(1, 48000, 300, 0.4);
  for (let i = 0; i < stereo48Frames; i += 1) {
    stereo48[i * 2] = tone[i];
    stereo48[i * 2 + 1] = tone[i] * 0.5;
  }
  const stereo48Wav = wav.encodeWavPcm16(stereo48, 48000, 2);
  const converted = wav.convertToSttWav(stereo48Wav);
  near(converted.durationMs, 1000, 0.01, "converted duration preserved");
  eq(converted.sourceSampleRate, 48000, "source sample rate reported");
  eq(converted.sourceChannels, 2, "source channels reported");
  eq(converted.sourceBytes, stereo48Wav.length, "source bytes reported");
  const convertedParsed = wav.parseWav(converted.wav);
  eq(convertedParsed.sampleRate, 16000, "converted WAV is 16 kHz");
  eq(convertedParsed.channels, 1, "converted WAV is mono");
  near(convertedParsed.frames, 16000, 2, "converted WAV has 1s of frames");
  eq(converted.wav.length, 44 + convertedParsed.frames * 2, "converted WAV canonical size");
  near(Math.max(...convertedParsed.samples), 0.3, 0.03, "mixed stereo amplitude (0.4 * 0.75)");

  // 8. Strict parseWav rejections.
  throwsWith(() => wav.parseWav("not bytes"), "EINVAL", "non-Uint8Array rejected");
  throwsWith(() => wav.parseWav(new Uint8Array(10)), "EFORMAT", "too-short buffer rejected");
  const badMagic = monoWav.slice();
  badMagic[0] = 0x58;
  throwsWith(() => wav.parseWav(badMagic), "EFORMAT", "non-RIFF magic rejected");
  const badWave = monoWav.slice();
  badWave[8] = 0x58;
  throwsWith(() => wav.parseWav(badWave), "EFORMAT", "non-WAVE magic rejected");
  const badRiffSize = monoWav.slice();
  new DataView(badRiffSize.buffer, badRiffSize.byteOffset).setUint32(4, 1234, true);
  throwsWith(() => wav.parseWav(badRiffSize), "EFORMAT", "RIFF size mismatch rejected");
  throwsWith(() => wav.parseWav(buildWav({ format: 3 })), "EFORMAT", "IEEE float format (3) rejected");
  throwsWith(() => wav.parseWav(buildWav({ format: 2 })), "EFORMAT", "ADPCM compressed format rejected");
  throwsWith(() => wav.parseWav(buildWav({ format: 6 })), "EFORMAT", "A-law compressed format rejected");
  throwsWith(() => wav.parseWav(buildWav({ format: 0x55 })), "EFORMAT", "MP3-in-WAV format rejected");
  throwsWith(() => wav.parseWav(buildWav({ bits: 8 })), "EFORMAT", "8-bit PCM rejected");
  throwsWith(() => wav.parseWav(buildWav({ bits: 24 })), "EFORMAT", "24-bit PCM rejected");
  throwsWith(() => wav.parseWav(buildWav({ bits: 32, format: 1 })), "EFORMAT", "32-bit PCM rejected");
  throwsWith(() => wav.parseWav(buildWav({ channels: 0 })), "EFORMAT", "zero channels rejected");
  throwsWith(() => wav.parseWav(buildWav({ channels: 3 })), "EFORMAT", "3 channels rejected");
  throwsWith(() => wav.parseWav(buildWav({ sampleRate: 4000 })), "EFORMAT", "sample rate below 8k rejected");
  throwsWith(() => wav.parseWav(buildWav({ sampleRate: 192000 })), "EFORMAT", "sample rate above 96k rejected");
  throwsWith(() => wav.parseWav(buildWav({ blockAlign: 4 })), "EFORMAT", "inconsistent block align rejected");
  throwsWith(() => wav.parseWav(buildWav({ byteRate: 12345 })), "EFORMAT", "inconsistent byte rate rejected");
  throwsWith(() => wav.parseWav(buildWav({ data: new Uint8Array(0) })), "EFORMAT", "zero data chunk rejected");
  throwsWith(() => wav.parseWav(buildWav({ data: new Uint8Array(3) })), "EFORMAT", "misaligned data chunk rejected");
  const truncated = monoWav.slice(0, monoWav.length - 10);
  throwsWith(() => wav.parseWav(truncated), "EFORMAT", "truncated data chunk rejected");
  const trailing = new Uint8Array(monoWav.length + 4);
  trailing.set(monoWav);
  throwsWith(() => wav.parseWav(trailing), "EFORMAT", "trailing bytes rejected");
  // A 61-second WAV is rejected as oversize even with a valid header.
  const longWav = buildWav({ sampleRate: 8000, data: new Uint8Array(8000 * 2 * 61) });
  throwsWith(() => wav.parseWav(longWav), "ETOOLARGE", "WAV over 60s rejected");
  const oversizedWav = new Uint8Array(10 * 1024 * 1024 + 1);
  throwsWith(() => wav.parseWav(oversizedWav), "ETOOLARGE", "WAV over 10 MB rejected");
  // Extra non-audio chunks (LIST) are skipped when well-formed.
  const withList = buildWav({ sampleRate: 8000, data: new Uint8Array(8000 * 2), extra: "INFO-test!" });
  const listParsed = wav.parseWav(withList);
  eq(listParsed.sampleRate, 8000, "LIST chunk skipped and PCM parsed");
  eq(listParsed.frames, 8000, "frames parsed with LIST chunk");
  // Data before fmt is rejected.
  const dataFirst = Buffer.alloc(44 + 4);
  dataFirst.write("RIFF", 0, "ascii");
  dataFirst.writeUInt32LE(40, 4);
  dataFirst.write("WAVE", 8, "ascii");
  dataFirst.write("data", 12, "ascii");
  dataFirst.writeUInt32LE(4, 16);
  dataFirst.write("fmt ", 24, "ascii");
  dataFirst.writeUInt32LE(16, 28);
  throwsWith(() => wav.parseWav(new Uint8Array(dataFirst.buffer, dataFirst.byteOffset, dataFirst.byteLength)), "EFORMAT", "data before fmt rejected");

  // 9. Base64 strictness.
  for (let length = 1; length <= 12; length += 1) {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) bytes[i] = (i * 37 + length) & 0xff;
    const encoded = wav.bytesToBase64(bytes);
    ok(wav.isStrictBase64(encoded), `base64 length ${length} is strict`);
    const decoded = wav.base64ToBytes(encoded);
    eq(Array.from(decoded), Array.from(bytes), `base64 roundtrip length ${length}`);
  }
  ok(wav.bytesToBase64(new Uint8Array([0, 255, 255])) === "AP//", "base64 known bytes");
  ok(wav.isStrictBase64("TQ==") && wav.isStrictBase64("TWE="), "valid padded base64 accepted");
  for (const bad of ["", "abc", "ab=c", "TQ=A", "TQ===", "TQ==TQ==", "T Q==", "TQ==\n", "data:audio/wav;base64,TQ==", "TQ==!", "🎵TQ==", null, undefined, 42]) {
    ok(!wav.isStrictBase64(bad), `base64 rejects ${JSON.stringify(bad)}`);
  }
  throwsWith(() => wav.base64ToBytes("data:audio/wav;base64,TQ=="), "EINVAL", "data URL rejected");
  throwsWith(() => wav.base64ToBytes(""), "EINVAL", "empty base64 rejected");
  throwsWith(() => wav.base64ToBytes("abc"), "EINVAL", "bad padding rejected");
  throwsWith(() => wav.bytesToBase64("nope"), "EINVAL", "bytesToBase64 requires Uint8Array");

  // 10. A full roundtrip through base64 and conversion.
  const fullB64 = wav.bytesToBase64(stereo48Wav);
  const fullDecoded = wav.base64ToBytes(fullB64);
  eq(fullDecoded.length, stereo48Wav.length, "full WAV base64 roundtrip length");
  const fullConverted = wav.convertToSttWav(fullDecoded);
  eq(wav.parseWav(fullConverted.wav).channels, 1, "full pipeline produces mono WAV");

  // 11. Voice capture 60 s limit (PLAT-08): crossing 4096-frame chunks at
  // 48 kHz are trimmed so the encoded 16 kHz WAV is exactly <= 60 s.
  {
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const originalAudioContext = globalThis.AudioContext;
    const originalWebkitAudioContext = globalThis.webkitAudioContext;
    let processor = null;
    let trackStopped = false;
    let contextClosed = false;
    class FakeAudioContext {
      constructor() {
        this.sampleRate = 48000;
        this.state = "running";
        this.destination = { connect() {}, disconnect() {} };
      }
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createScriptProcessor() {
        processor = { connect() {}, disconnect() {}, onaudioprocess: null };
        return processor;
      }
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      close() {
        contextClosed = true;
        this.state = "closed";
        return Promise.resolve();
      }
      resume() {
        this.state = "running";
        return Promise.resolve();
      }
    }
    const fakeNavigator = {
      mediaDevices: {
        async getUserMedia() {
          return {
            getTracks: () => [
              {
                stop() {
                  trackStopped = true;
                },
              },
            ],
          };
        },
      },
    };
    Object.defineProperty(globalThis, "navigator", { value: fakeNavigator, configurable: true, writable: true });
    globalThis.AudioContext = FakeAudioContext;
    globalThis.webkitAudioContext = FakeAudioContext;
    try {
      let limitCalls = 0;
      const session = await voiceCapture.startMicrophoneCapture({
        maxSeconds: 60,
        onLimit: () => {
          limitCalls += 1;
        },
      });
      ok(session.state === "recording", "capture starts with mocked 48 kHz AudioContext");
      const chunk = new Float32Array(4096).fill(0.25);
      const audioEvent = { inputBuffer: { getChannelData: () => chunk } };
      // 704 * 4096 = 2,883,584 frames > 2,880,000 frames (60 s at 48 kHz).
      for (let i = 0; i < 704; i += 1) processor.onaudioprocess(audioEvent);
      // Extra frames after the limit must be ignored and onLimit must not re-enter.
      for (let i = 0; i < 5; i += 1) processor.onaudioprocess(audioEvent);
      eq(limitCalls, 1, "onLimit fires exactly once at the 60 s boundary");
      const result = await session.stop();
      ok(trackStopped && contextClosed && processor.onaudioprocess === null, "stop releases track, context and processor");
      const parsed = wav.parseWav(result.wav);
      eq(parsed.sampleRate, 16000, "captured WAV is resampled to 16 kHz");
      eq(parsed.channels, 1, "captured WAV is mono");
      ok(parsed.frames <= 960000, `captured 60 s WAV stays within 960000 frames (got ${parsed.frames})`);
      eq(parsed.frames, 960000, "captured 60 s WAV is trimmed to exactly 960000 frames");
      ok(Math.abs(result.durationMs - 60000) <= 1, "reported duration is 60 s after trim");
    } finally {
      if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
      else delete globalThis.navigator;
      if (originalAudioContext === undefined) delete globalThis.AudioContext;
      else globalThis.AudioContext = originalAudioContext;
      if (originalWebkitAudioContext === undefined) delete globalThis.webkitAudioContext;
      else globalThis.webkitAudioContext = originalWebkitAudioContext;
    }
  }

  console.log(`STT_WAV_OK ${JSON.stringify({ checks })}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

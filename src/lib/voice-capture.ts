/**
 * Browser microphone capture for local dictation (v0.5.0 step 26).
 *
 * Captures raw PCM through Web Audio (AudioContext + ScriptProcessor) only
 * after an explicit user gesture (`getUserMedia({ audio: true })`), converts
 * it to 16 kHz mono PCM16 WAV and releases every media track and the
 * AudioContext on stop, cancel or error. Audio is held in memory only and is
 * never stored or uploaded; the caller sends the WAV bytes to the local STT
 * backend via IPC.
 */
import { WAV_TARGET_SAMPLE_RATE, encodeWavPcm16, resampleTo16k } from "./wav";

export type VoiceCaptureErrorCode = "unsupported" | "denied" | "failed";

export class VoiceCaptureError extends Error {
  code: VoiceCaptureErrorCode;
  constructor(message: string, code: VoiceCaptureErrorCode = "failed") {
    super(message);
    this.name = "VoiceCaptureError";
    this.code = code;
  }
}

export interface VoiceCaptureOptions {
  /** Hard upper bound in seconds (max 60, matching the WAV contract). */
  maxSeconds?: number;
  /** Called once when the hard limit is reached; the UI should stop + transcribe. */
  onLimit?: () => void;
}

export interface VoiceCaptureResult {
  /** Canonical 16 kHz mono PCM16 WAV bytes. */
  wav: Uint8Array;
  durationMs: number;
  sampleRate: number;
}

export interface VoiceCaptureSession {
  readonly state: "recording" | "stopped" | "cancelled";
  elapsedMs(): number;
  stop(): Promise<VoiceCaptureResult>;
  cancel(): void;
}

export const VOICE_MAX_RECORDING_SECONDS = 60;

function releaseTracks(stream: MediaStream | null): void {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // track already ended
      }
    }
  } catch {
    // stream already released
  }
}

export async function startMicrophoneCapture(options: VoiceCaptureOptions = {}): Promise<VoiceCaptureSession> {
  const maxSeconds = Math.min(
    VOICE_MAX_RECORDING_SECONDS,
    Math.max(1, Number.isFinite(options.maxSeconds) ? Number(options.maxSeconds) : VOICE_MAX_RECORDING_SECONDS),
  );
  const mediaDevices = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function") {
    throw new VoiceCaptureError("Microphone capture is not available in this environment.", "unsupported");
  }

  let stream: MediaStream | null = null;
  try {
    stream = await mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    const name = (error as { name?: string } | null)?.name || "";
    if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
      throw new VoiceCaptureError("Microphone permission was denied.", "denied");
    }
    throw new VoiceCaptureError("Could not access the microphone.", "failed");
  }

  const scope = globalThis as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  const AudioContextCtor = scope.AudioContext || scope.webkitAudioContext;
  if (!AudioContextCtor) {
    releaseTracks(stream);
    throw new VoiceCaptureError("Web Audio is not available in this environment.", "unsupported");
  }

  let context: AudioContext;
  try {
    context = new AudioContextCtor();
    if (context.state === "suspended" && typeof context.resume === "function") {
      try {
        await context.resume();
      } catch {
        // best effort; processing may still work
      }
    }
  } catch {
    releaseTracks(stream);
    throw new VoiceCaptureError("Could not start local audio capture.", "failed");
  }

  const sampleRate = Number(context.sampleRate) || WAV_TARGET_SAMPLE_RATE;
  const maxFrames = Math.max(1, Math.floor(sampleRate * maxSeconds));
  let source: MediaStreamAudioSourceNode;
  let processor: ScriptProcessorNode;
  let sink: GainNode;
  try {
    source = context.createMediaStreamSource(stream);
    processor = context.createScriptProcessor(4096, 1, 1);
    sink = context.createGain();
    sink.gain.value = 0;
  } catch {
    releaseTracks(stream);
    try {
      void context.close();
    } catch {
      // ignore
    }
    throw new VoiceCaptureError("Could not start local audio capture.", "failed");
  }

  let state: "recording" | "stopped" | "cancelled" = "recording";
  let released = false;
  const chunks: Float32Array[] = [];
  let totalFrames = 0;
  let limitReached = false;
  const startedAt = Date.now();

  const release = () => {
    if (released) return;
    released = true;
    try {
      processor.onaudioprocess = null;
    } catch {
      // ignore
    }
    for (const node of [source, processor, sink]) {
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
    releaseTracks(stream);
    try {
      if (context.state !== "closed") void context.close();
    } catch {
      // ignore
    }
  };

  processor.onaudioprocess = (event: AudioProcessingEvent) => {
    if (state !== "recording" || totalFrames >= maxFrames) return;
    try {
      const input = event.inputBuffer.getChannelData(0);
      if (!input || input.length === 0) return;
      // Trim the crossing chunk to the exact frame limit so the resampled WAV
      // can never exceed the 60 s WAV contract.
      const remaining = maxFrames - totalFrames;
      const take = Math.min(input.length, remaining);
      if (take <= 0) return;
      const copy = new Float32Array(take);
      copy.set(take === input.length ? input : input.subarray(0, take));
      chunks.push(copy);
      totalFrames += take;
      if (!limitReached && totalFrames >= maxFrames) {
        limitReached = true;
        try {
          options.onLimit?.();
        } catch {
          // listener errors must not break capture cleanup
        }
      }
    } catch {
      // ignore malformed audio events
    }
  };

  try {
    source.connect(processor);
    processor.connect(sink);
    sink.connect(context.destination);
  } catch {
    release();
    throw new VoiceCaptureError("Could not start local audio capture.", "failed");
  }

  let stopPromise: Promise<VoiceCaptureResult> | null = null;
  const stop = (): Promise<VoiceCaptureResult> => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      if (state === "cancelled") throw new VoiceCaptureError("Recording was cancelled.", "failed");
      state = "stopped";
      release();
      if (totalFrames === 0) throw new VoiceCaptureError("No audio was recorded.", "failed");
      const frameCount = Math.min(totalFrames, maxFrames);
      const samples = new Float32Array(frameCount);
      let offset = 0;
      for (const chunk of chunks) {
        if (offset >= frameCount) break;
        const take = Math.min(chunk.length, frameCount - offset);
        samples.set(take === chunk.length ? chunk : chunk.subarray(0, take), offset);
        offset += take;
      }
      chunks.length = 0;
      const resampled = resampleTo16k(samples, sampleRate);
      const hardCap = WAV_TARGET_SAMPLE_RATE * VOICE_MAX_RECORDING_SECONDS;
      const mono16 = resampled.length > hardCap ? resampled.subarray(0, hardCap) : resampled;
      const wav = encodeWavPcm16(mono16, WAV_TARGET_SAMPLE_RATE, 1);
      return { wav, durationMs: (frameCount / sampleRate) * 1000, sampleRate };
    })();
    return stopPromise;
  };

  const cancel = () => {
    if (state !== "recording") return;
    state = "cancelled";
    chunks.length = 0;
    totalFrames = 0;
    release();
  };

  return {
    get state() {
      return state;
    },
    elapsedMs: () => Math.max(0, Date.now() - startedAt),
    stop,
    cancel,
  };
}

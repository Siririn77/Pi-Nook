/**
 * Pure model input-modality capability detection shared by the Electron
 * Provider Hub backend and the renderer.
 *
 * Pi's models.json schema only understands `input: ["text", "image"]`; Pi Nook
 * stores audio/video (and explicit image overrides) in its own `modalities`
 * metadata object on the model entry and derives Pi's `input` array from the
 * effective image flag. Unknown models default to text-only: heuristics are
 * conservative and never claim vision/audio/video without a known family or
 * an explicit capability marker.
 *
 * This module has no Node/Electron/React imports so it can be bundled into the
 * renderer, Electron main and unit evals.
 */

export type ModelModality = "text" | "image" | "audio" | "video";
export type ModelNonTextModality = "image" | "audio" | "video";
export type ModelModalitySource = "explicit" | "metadata" | "detected";

export interface ModelModalities {
  text: boolean;
  image: boolean;
  audio: boolean;
  video: boolean;
}

export interface ModelModalityOverrides {
  image?: boolean;
  audio?: boolean;
  video?: boolean;
}

export interface ModelModalityContext {
  name?: string;
  providerId?: string;
  /** Pi-compatible models.json `input` array, e.g. ["text", "image"]. */
  input?: unknown;
  /** Pi Nook explicit override object `{ image?, audio?, video? }`. */
  modalities?: unknown;
  /** Marker written when the entry's effective values were auto-derived. */
  modalitiesAuto?: unknown;
  /** True when `input: ["text"]` came from older Pi Nook hardcoded defaults. */
  legacyInput?: unknown;
}

export interface ModelModalitiesResolution {
  modalities: ModelModalities;
  /** Provenance per non-text modality. */
  sources: Record<ModelNonTextModality, ModelModalitySource>;
  /** Overall provenance: manual, metadata, heuristic or a mix of them. */
  source: "explicit" | "metadata" | "detected" | "mixed";
  /** Heuristic-only values (ignores Pi input and Nook overrides). */
  detected: ModelModalities;
  /** Normalized explicit override when any Nook override key was present. */
  overrides: Required<ModelModalityOverrides> | null;
  /** Pi-compatible input list: text always, image when effective image is true. */
  piInput: Array<"text" | "image">;
}

const NON_TEXT_KEYS: ModelNonTextModality[] = ["image", "audio", "video"];

/** Read a Pi-compatible `input` array. Returns null when missing/empty/invalid. */
export function readPiInput(raw: unknown): Array<"text" | "image"> | null {
  if (!Array.isArray(raw)) return null;
  const out: Array<"text" | "image"> = [];
  for (const value of raw) {
    if (value !== "text" && value !== "image") continue;
    if (!out.includes(value)) out.push(value);
  }
  return out.length > 0 ? out : null;
}

/** Read a Nook explicit override object. Returns null when no boolean keys exist. */
export function readModalityOverrides(raw: unknown): ModelModalityOverrides | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: ModelModalityOverrides = {};
  for (const key of NON_TEXT_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "boolean") out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function normalizeHaystack(modelId: string, name?: string): string {
  const rawId = String(modelId || "").trim().toLowerCase();
  const bare = rawId.split("/").pop() || rawId;
  const base = bare.replace(/@.*$/, "").replace(/:[^:]*$/, "");
  const rawName = String(name || "").trim().toLowerCase();
  return `${base} ${rawName}`.replace(/_/g, "-");
}

const NON_CHAT_INPUT_RE =
  /(?:^|[\s/.:-])(?:embedding|embed|rerank|reranker|moderation|whisper|transcrib(?:e|er|ing)|speech-to-text|tts|text-to-speech|dall-e|dalle|sora|veo|stable-diffusion|midjourney|flux|image-gen|imagegen)(?:$|[\s/.:-])/;

const GEMINI_MULTIMODAL_RE = /\bgemini[\s.-]?(?:1[.-]?5|2(?:[.-]?\d+)?|3(?:[.-]?\d+)?)(?=$|[\s/.:-])/;
const GEMINI_IMAGE_ONLY_RE = /(?:^|[\s/.:-])(?:image|imagen)(?:$|[\s/.:-])/;
const QWEN_OMNI_RE = /\bqwen[0-9.]*[\s.-]?omni\b/;
const MINICPM_OMNI_RE = /\bminicpm[\s.-]?o\b/;
const PHI4_MULTIMODAL_RE = /\bphi[\s.-]?4[\s.-]?multimodal\b/;
const AUDIO_TOKEN_RE = /(?:^|[\s/.:-])(?:audio|realtime)(?:$|[\s/.:-])/;
const VIDEO_TOKEN_RE = /(?:^|[\s/.:-])video(?:$|[\s/.:-])/;

const OPENAI_VISION_RE =
  /\b(?:chat)?gpt[\s.-]?(?:4o|4[.-]?1|4[.-]?5|5|4[\s.-]?(?:turbo|vision))\b/;
const OPENAI_AUDIO_ONLY_RE = /\bgpt[\s.-]?(?:4o(?:[\s.-]?mini)?[\s.-]?audio|audio)\b/;
const OPENAI_REALTIME_RE = /\bgpt[\s.-]?(?:(?:4o(?:[\s.-]?mini)?)[\s.-]?)?realtime\b/;
const OPENAI_O_SERIES_RE = /(?:^|[\s/.:-])o(?:1|3|4)(?:$|[\s/.:-])/;
const OPENAI_O_MINI_RE = /\bo[13][\s.-]?mini\b/;

const CLAUDE_VISION_RE = /\bclaude[\s.-]?(?:3|4|sonnet|opus|haiku)(?=$|[\s/.:-])/;
const LLAMA4_RE = /\bllama[\s.-]?4(?=$|[\s/.:-])/;
const GROK_VISION_RE = /\bgrok[\s.-]?(?:2[\s.-]?vision|vision|4)(?=$|[\s/.:-])/;
const GROK3_RE = /\bgrok[\s.-]?3(?=$|[\s/.:-])/;
const GROK3_MINI_RE = /\bgrok[\s.-]?3[\s.-]?mini\b/;
const GLM_VISION_RE = /\bglm[\s.-]?\d+(?:\.\d+)?v(?=$|[\s/.:-])/;
const DEEPSEEK_VL_RE = /\bdeepseek[\s.-]?vl\d*(?=$|[\s/.:-])/;
const MINICPM_V_RE = /\bminicpm[\s.-]?v(?=$|[\s/.:-])/;
const INTERNVL_RE = /\binternvl/;
const VISION_TOKEN_RE = /(?:^|[\s/.:-])(?:vision|vl|multimodal)(?:$|[\s/.:-])/;
const KNOWN_VLM_RE = /\b(?:llava|bakllava|pixtral|qvq|moondream|idefics|cogvlm|molmo)\b/;

/**
 * Deterministic conservative heuristic for input modalities based on model
 * id/name/family. Unknown models return text-only (`image/audio/video=false`).
 * `providerId` is accepted for callers that carry provider context but is not
 * used to widen detection: provider names alone never imply multimodal input.
 */
export function heuristicModelModalities(
  modelId: string,
  name?: string,
  _providerId?: string,
): { image: boolean; audio: boolean; video: boolean } {
  const hay = normalizeHaystack(modelId, name);
  if (!hay.trim()) return { image: false, audio: false, video: false };
  if (NON_CHAT_INPUT_RE.test(hay)) return { image: false, audio: false, video: false };

  let image = false;
  let audio = AUDIO_TOKEN_RE.test(hay);
  let video = VIDEO_TOKEN_RE.test(hay);

  const geminiMultimodal = GEMINI_MULTIMODAL_RE.test(hay);
  const geminiImageOnly = geminiMultimodal && GEMINI_IMAGE_ONLY_RE.test(hay);
  if (geminiMultimodal) {
    image = true;
    if (!geminiImageOnly) {
      audio = true;
      video = true;
    }
  }

  const qwenOmni = QWEN_OMNI_RE.test(hay);
  const minicpmOmni = MINICPM_OMNI_RE.test(hay);
  if (qwenOmni || minicpmOmni) {
    image = true;
    audio = true;
    video = true;
  }

  const phi4Multimodal = PHI4_MULTIMODAL_RE.test(hay);
  if (phi4Multimodal) {
    image = true;
    audio = true;
  }

  if (OPENAI_AUDIO_ONLY_RE.test(hay)) {
    image = false;
    audio = true;
  } else if (OPENAI_REALTIME_RE.test(hay)) {
    image = true;
    audio = true;
  } else if (OPENAI_VISION_RE.test(hay)) {
    image = true;
  }
  if (OPENAI_O_SERIES_RE.test(hay) && !OPENAI_O_MINI_RE.test(hay)) image = true;

  if (CLAUDE_VISION_RE.test(hay)) image = true;
  if (LLAMA4_RE.test(hay)) image = true;
  if (GROK_VISION_RE.test(hay) || (GROK3_RE.test(hay) && !GROK3_MINI_RE.test(hay))) image = true;
  if (GLM_VISION_RE.test(hay)) image = true;
  if (DEEPSEEK_VL_RE.test(hay)) image = true;
  if (MINICPM_V_RE.test(hay)) image = true;
  if (INTERNVL_RE.test(hay)) image = true;
  if (VISION_TOKEN_RE.test(hay) || KNOWN_VLM_RE.test(hay)) image = true;

  return { image, audio, video };
}

/**
 * Resolve effective input modalities for a model. Explicit Nook overrides win
 * over Pi metadata, which wins over the heuristic; auto-derived entries ignore
 * the stored derived `input` and re-run the heuristic so detection stays fresh.
 * For convenience `existing` also accepts a bare Pi input array (e.g.
 * `["text", "image"]`) or a bare override object `{ image, audio, video }`.
 */
export function detectModelModalities(
  modelId: string,
  existing?: ModelModalityContext | ModelModalityOverrides | unknown[] | null,
  context?: { name?: string; providerId?: string },
): ModelModalitiesResolution {
  const ctx = normalizeModalityContext(existing);
  const id = String(modelId || "").trim();
  const name = ctx?.name || context?.name;
  const providerId = ctx?.providerId || context?.providerId;
  const detectedRaw = heuristicModelModalities(id, name, providerId);
  const detected: ModelModalities = { text: true, ...detectedRaw };

  const effective = { ...detectedRaw };
  const sources: Record<ModelNonTextModality, ModelModalitySource> = {
    image: "detected",
    audio: "detected",
    video: "detected",
  };

  const overrideValues = readModalityOverrides(ctx?.modalities);
  if (overrideValues) {
    for (const key of NON_TEXT_KEYS) {
      if (typeof overrideValues[key] === "boolean") {
        effective[key] = overrideValues[key]!;
        sources[key] = "explicit";
      }
    }
  }

  const autoDerived = ctx?.modalitiesAuto === true;
  const legacyInput = ctx?.legacyInput === true;
  const piInputValues = readPiInput(ctx?.input);
  if (!autoDerived && !legacyInput && piInputValues) {
    if (sources.image !== "explicit") {
      effective.image = piInputValues.includes("image");
      sources.image = "metadata";
    }
  }

  const overrides: Required<ModelModalityOverrides> | null = overrideValues
    ? {
        image: effective.image,
        audio: effective.audio,
        video: effective.video,
      }
    : null;

  const sourceValues = [sources.image, sources.audio, sources.video];
  let source: ModelModalitiesResolution["source"];
  if (sourceValues.every((value) => value === "explicit")) source = "explicit";
  else if (sourceValues.every((value) => value === "metadata")) source = "metadata";
  else if (sourceValues.every((value) => value === "detected")) source = "detected";
  else source = "mixed";

  return {
    modalities: { text: true, image: effective.image, audio: effective.audio, video: effective.video },
    sources,
    source,
    detected,
    overrides,
    piInput: effective.image ? ["text", "image"] : ["text"],
  };
}

/** Convert effective modalities to a Pi-compatible models.json `input` array. */
export function modalitiesToPiInput(modalities: Pick<ModelModalities, "image"> | null | undefined): Array<"text" | "image"> {
  return modalities?.image ? ["text", "image"] : ["text"];
}

function normalizeModalityContext(
  existing?: ModelModalityContext | ModelModalityOverrides | unknown[] | null,
): ModelModalityContext | null | undefined {
  if (existing === null || existing === undefined) return null;
  if (Array.isArray(existing)) return { input: existing };
  if (typeof existing === "object") {
    const record = existing as Record<string, unknown>;
    const contextKeys = ["name", "providerId", "input", "modalities", "modalitiesAuto", "legacyInput"];
    if (!contextKeys.some((key) => key in record)) {
      if (["image", "audio", "video", "text"].some((key) => key in record)) {
        return { modalities: record };
      }
    }
  }
  return existing as ModelModalityContext;
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowBackUp,
  IconArrowLeft,
  IconArrowUpRight,
  IconCamera,
  IconCheck,
  IconClipboard,
  IconCopy,
  IconDeviceFloppy,
  IconHighlight,
  IconLetterT,
  IconPencil,
  IconPointer,
  IconRefresh,
  IconSquare,
  IconTrash,
  IconUpload,
  IconWindow,
  IconWorld,
  IconX,
  IconZoomExclamation,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { isComposingEvent } from "../lib/keyboard";
import { Spinner } from "./Spinner";
import type {
  VisualBrowserElement,
  VisualBrowserPickResult,
  VisualCaptureSource,
  VisualCaptureTab,
  VisualSourceListResult,
} from "../types";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DIMENSION = 4096;
const MAX_ANNOTATION_TEXT = 200;
const MAX_ANNOTATIONS = 200;

type AnnotationTool = "rect" | "arrow" | "pen" | "highlight" | "text" | "redact";

interface Annotation {
  id: string;
  tool: AnnotationTool;
  color: string;
  width: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  points?: Array<{ x: number; y: number }>;
  text?: string;
}

interface StageImage {
  dataUrl: string;
  name: string;
  width: number;
  height: number;
  element?: VisualBrowserElement;
}

const TOOLS: Array<{ id: AnnotationTool; labelKey: string; shortcut: string; icon: React.ReactNode }> = [
  { id: "rect", labelKey: "visual.tool.rect", shortcut: "R", icon: <IconSquare size={14} /> },
  { id: "arrow", labelKey: "visual.tool.arrow", shortcut: "A", icon: <IconArrowUpRight size={14} /> },
  { id: "pen", labelKey: "visual.tool.pen", shortcut: "P", icon: <IconPencil size={14} /> },
  { id: "highlight", labelKey: "visual.tool.highlight", shortcut: "H", icon: <IconHighlight size={14} /> },
  { id: "text", labelKey: "visual.tool.text", shortcut: "T", icon: <IconLetterT size={14} /> },
  { id: "redact", labelKey: "visual.tool.redact", shortcut: "X", icon: <IconZoomExclamation size={14} /> },
];

const TOOL_BY_SHORTCUT: Record<string, AnnotationTool> = {
  r: "rect",
  a: "arrow",
  p: "pen",
  h: "highlight",
  t: "text",
  x: "redact",
};

const COLORS = ["#ff5d73", "#ffb454", "#ffe66d", "#4fd1c5", "#6aa7ff", "#ffffff", "#111827"];
const STROKE_WIDTHS = [2, 4, 8];

let annotationCounter = 1;
function nextAnnotationId(): string {
  return `ann-${annotationCounter++}`;
}

function defaultColorFor(tool: AnnotationTool, current: string): string {
  if (tool === "redact") return "#000000";
  if (tool === "highlight" && current === "#ff5d73") return "#ffe66d";
  return current;
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image could not be decoded"));
    img.src = dataUrl;
  });
}

async function normalizeImageToPng(
  dataUrl: string,
  options: { maxDim?: number } = {},
): Promise<{ dataUrl: string; width: number; height: number }> {
  const maxDim = options.maxDim || MAX_DIMENSION;
  const img = await loadImageElement(dataUrl);
  const width = img.naturalWidth;
  const height = img.naturalHeight;
  if (!width || !height) throw new Error("Invalid image dimensions");
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  const isPngDataUrl = /^data:image\/png;base64,/.test(dataUrl);
  const withinBytes = dataUrl.length <= Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 128;
  if (scale === 1 && isPngDataUrl && withinBytes) {
    return { dataUrl, width, height };
  }
  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available");
  ctx.drawImage(img, 0, 0, outW, outH);
  const png = canvas.toDataURL("image/png");
  if (png.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 128) {
    throw new Error("Image exceeds the 10 MB limit");
  }
  return { dataUrl: png, width: outW, height: outH };
}

function annotationScale(width: number): number {
  return Math.max(1, width / 1200);
}

function drawAnnotation(ctx: CanvasRenderingContext2D, ann: Annotation, width: number, height: number): void {
  const scale = annotationScale(width);
  const stroke = Math.max(1, ann.width * scale);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (ann.tool === "redact") {
    const x = Math.min(ann.x1, ann.x2);
    const y = Math.min(ann.y1, ann.y2);
    const w = Math.abs(ann.x2 - ann.x1);
    const h = Math.abs(ann.y2 - ann.y1);
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#000000";
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    ctx.restore();
    return;
  }
  if (ann.tool === "rect") {
    const x = Math.min(ann.x1, ann.x2);
    const y = Math.min(ann.y1, ann.y2);
    const w = Math.abs(ann.x2 - ann.x1);
    const h = Math.abs(ann.y2 - ann.y1);
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = ann.color;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = ann.color;
    ctx.lineWidth = stroke;
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
    return;
  }
  if (ann.tool === "arrow") {
    const dx = ann.x2 - ann.x1;
    const dy = ann.y2 - ann.y1;
    const length = Math.hypot(dx, dy);
    ctx.strokeStyle = ann.color;
    ctx.fillStyle = ann.color;
    ctx.lineWidth = stroke;
    ctx.beginPath();
    ctx.moveTo(ann.x1, ann.y1);
    ctx.lineTo(ann.x2, ann.y2);
    ctx.stroke();
    if (length > 1) {
      const angle = Math.atan2(dy, dx);
      const head = Math.max(10 * scale, stroke * 3.4);
      ctx.beginPath();
      ctx.moveTo(ann.x2, ann.y2);
      ctx.lineTo(ann.x2 - head * Math.cos(angle - Math.PI / 7), ann.y2 - head * Math.sin(angle - Math.PI / 7));
      ctx.lineTo(ann.x2 - head * Math.cos(angle + Math.PI / 7), ann.y2 - head * Math.sin(angle + Math.PI / 7));
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    return;
  }
  if (ann.tool === "highlight" || ann.tool === "pen") {
    const points = ann.points && ann.points.length ? ann.points : [{ x: ann.x1, y: ann.y1 }, { x: ann.x2, y: ann.y2 }];
    ctx.strokeStyle = ann.color;
    ctx.lineWidth = ann.tool === "highlight" ? stroke * 3.2 : stroke;
    ctx.globalAlpha = ann.tool === "highlight" ? 0.36 : 1;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length; index += 1) ctx.lineTo(points[index].x, points[index].y);
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (ann.tool === "text") {
    const fontSize = Math.round(18 * scale);
    ctx.font = `600 ${fontSize}px Inter, system-ui, -apple-system, sans-serif`;
    ctx.textBaseline = "top";
    ctx.lineWidth = Math.max(2, 3 * scale);
    ctx.strokeStyle = "rgba(0, 0, 0, 0.72)";
    ctx.fillStyle = ann.color;
    const text = String(ann.text || "").slice(0, MAX_ANNOTATION_TEXT);
    const maxWidth = Math.max(40, width - ann.x1 - 8);
    ctx.strokeText(text, ann.x1, ann.y1, maxWidth);
    ctx.fillText(text, ann.x1, ann.y1, maxWidth);
    ctx.restore();
    return;
  }
  ctx.restore();
  void height;
}

function renderComposite(
  image: HTMLImageElement,
  annotations: Annotation[],
  options: { draft?: Annotation | null; exportCanvas?: HTMLCanvasElement },
): HTMLCanvasElement | null {
  const canvas = options.exportCanvas || document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  for (const ann of annotations) drawAnnotation(ctx, ann, canvas.width, canvas.height);
  if (options.draft) drawAnnotation(ctx, options.draft, canvas.width, canvas.height);
  return canvas;
}

function isVisualTab(value: unknown): value is VisualCaptureTab {
  return value === "screen" || value === "windows" || value === "browser" || value === "paste";
}

function visualApi() {
  if (typeof window === "undefined") return null;
  return window.piDesktop?.visual || null;
}

export function VisualCapture() {
  const { t } = useI18n();
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const pushToast = useApp((s) => s.pushToast);
  const attachVisualToComposer = useApp((s) => s.attachVisualToComposer);
  const payload = modal?.kind === "visualCapture" ? modal.payload || {} : {};
  const initialTab: VisualCaptureTab = isVisualTab(payload.tab) ? payload.tab : "screen";

  const [tab, setTab] = useState<VisualCaptureTab>(initialTab);
  const [phase, setPhase] = useState<"sources" | "annotate" | "picking">("sources");
  const [sources, setSources] = useState<VisualCaptureSource[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourceError, setSourceError] = useState("");
  const [browserReady, setBrowserReady] = useState<boolean | null>(null);
  const [browserHint, setBrowserHint] = useState("");
  const [pickerError, setPickerError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busyAction, setBusyAction] = useState<"" | "copy" | "save" | "attach">("");

  const [stage, setStage] = useState<StageImage | null>(null);
  const [imageEl, setImageEl] = useState<HTMLImageElement | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [selectedTool, setSelectedTool] = useState<AnnotationTool>("rect");
  const [color, setColor] = useState("#ff5d73");
  const [strokeWidth, setStrokeWidth] = useState(4);
  const [caption, setCaption] = useState("");
  const [textDraft, setTextDraft] = useState<{ x: number; y: number; value: string } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textInputRef = useRef<HTMLInputElement>(null);
  const draftRef = useRef<Annotation | null>(null);
  const drawingRef = useRef(false);
  const pickTokenRef = useRef(0);
  const pickingRef = useRef(false);
  const autoPickRef = useRef(false);
  const sourcesLoadedRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const annotationIdRef = useRef(0);
  const stageNameRef = useRef("visual-capture.png");

  const currentColor = useMemo(() => defaultColorFor(selectedTool, color), [selectedTool, color]);
  const picking = phase === "picking";

  useEffect(() => {
    pickingRef.current = phase === "picking";
  }, [phase]);

  // Load the stage image element; draw happens in the effect below.
  useEffect(() => {
    if (!stage) {
      setImageEl(null);
      return;
    }
    let cancelled = false;
    loadImageElement(stage.dataUrl)
      .then((img) => {
        if (!cancelled) setImageEl(img);
      })
      .catch(() => {
        if (cancelled) return;
        setImageEl(null);
        setActionError(t("visual.importFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [stage, t]);

  // Redraw annotation canvas whenever image or annotations change.
  useEffect(() => {
    if (!imageEl) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderComposite(imageEl, annotations, { draft, exportCanvas: canvas });
  }, [imageEl, annotations, draft]);

  const refreshSources = useCallback(async () => {
    const api = visualApi();
    if (!api) {
      setSourceError(t("visual.unavailable"));
      setSources([]);
      return;
    }
    setSourcesLoading(true);
    setSourceError("");
    try {
      const result: VisualSourceListResult = await api.sources();
      if (!result?.ok) {
        setSources(Array.isArray(result?.sources) ? result.sources : []);
        setSourceError(result?.error || t("visual.sourcesUnavailable"));
      } else {
        setSources(Array.isArray(result.sources) ? result.sources : []);
      }
    } catch (error) {
      setSources([]);
      setSourceError(error instanceof Error ? error.message : t("visual.sourcesUnavailable"));
    } finally {
      setSourcesLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (sourcesLoadedRef.current) return;
    if (initialTab === "screen" || initialTab === "windows") {
      sourcesLoadedRef.current = true;
      void refreshSources();
    }
  }, [initialTab, refreshSources]);

  useEffect(() => {
    if (tab !== "screen" && tab !== "windows") return;
    if (sourcesLoadedRef.current) return;
    sourcesLoadedRef.current = true;
    void refreshSources();
  }, [tab, refreshSources]);

  // Probe the embedded browser state for the Browser tab hint.
  useEffect(() => {
    if (phase !== "sources" || tab !== "browser") return;
    let cancelled = false;
    (async () => {
      try {
        const state = await window.piDesktop?.browser?.state?.();
        if (cancelled) return;
        const hasPage = Boolean(
          state?.tabs?.some((item: any) => item?.isActive && /^https?:\/\//i.test(String(item?.url || ""))),
        );
        setBrowserReady(hasPage);
        setBrowserHint(hasPage ? "" : t("visual.browserHint"));
      } catch {
        if (cancelled) return;
        setBrowserReady(false);
        setBrowserHint(t("visual.browserHint"));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [phase, tab, t]);

  const close = useCallback(() => {
    pickTokenRef.current += 1;
    if (pickingRef.current) {
      try {
        void visualApi()?.cancelPick?.().catch(() => undefined);
      } catch {}
    }
    setModal(null);
  }, [setModal]);

  const cancelPick = useCallback(async () => {
    pickTokenRef.current += 1;
    pickingRef.current = false;
    try {
      await visualApi()?.cancelPick?.();
    } catch {}
    setPhase("sources");
    setTab("browser");
  }, []);

  const openStage = useCallback((image: StageImage, prefillCaption = "") => {
    setStage(image);
    setImageEl(null);
    setAnnotations([]);
    setDraft(null);
    setTextDraft(null);
    setActionError("");
    setPickerError("");
    setCaption(prefillCaption);
    stageNameRef.current = image.name || "visual-capture.png";
    annotationIdRef.current = 0;
    setPhase("annotate");
  }, []);

  const openStageFromDataUrl = useCallback(
    async (dataUrl: string, name: string, element?: VisualBrowserElement, prefill = "") => {
      const normalized = await normalizeImageToPng(dataUrl);
      openStage({ dataUrl: normalized.dataUrl, name, width: normalized.width, height: normalized.height, element }, prefill);
    },
    [openStage],
  );

  const captureSource = useCallback(
    async (source: VisualCaptureSource) => {
      const api = visualApi();
      if (!api) {
        setSourceError(t("visual.unavailable"));
        return;
      }
      setSourceError("");
      try {
        const result = await api.captureSource({ sourceId: source.id });
        if (!result?.ok || !result.dataUrl) {
          setSourceError(result?.error || t("visual.captureFailed"));
          pushToast(result?.error || t("visual.captureFailed"), "error");
          return;
        }
        await openStageFromDataUrl(result.dataUrl, `${source.name || "capture"}.png`, undefined, "");
      } catch (error) {
        const message = error instanceof Error ? error.message : t("visual.captureFailed");
        setSourceError(message);
        pushToast(message, "error");
      }
    },
    [openStageFromDataUrl, pushToast, t],
  );

  const pasteFromClipboard = useCallback(async () => {
    const api = visualApi();
    if (!api) {
      pushToast(t("visual.unavailable"), "error");
      return;
    }
    try {
      const dataUrl = await api.readClipboard();
      if (!dataUrl) {
        pushToast(t("visual.clipboardEmpty"), "warning");
        return;
      }
      await openStageFromDataUrl(dataUrl, "clipboard.png", undefined, "");
    } catch (error) {
      pushToast(error instanceof Error ? error.message : t("visual.importFailed"), "error");
    }
  }, [openStageFromDataUrl, pushToast, t]);

  const importFile = useCallback(
    async (file: File | undefined | null) => {
      if (!file) return;
      if (!/^image\//i.test(file.type || "") && !/\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || "")) {
        pushToast(t("visual.unsupportedImage"), "warning");
        return;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        pushToast(t("visual.fileTooLarge"), "warning");
        return;
      }
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(reader.error || new Error("read failed"));
          reader.readAsDataURL(file);
        });
        if (!/^data:image\//i.test(dataUrl)) {
          pushToast(t("visual.unsupportedImage"), "warning");
          return;
        }
        const safeName = String(file.name || "import.png").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").slice(0, 80) || "import.png";
        const normalized = await normalizeImageToPng(dataUrl);
        openStage({ dataUrl: normalized.dataUrl, name: safeName, width: normalized.width, height: normalized.height });
      } catch (error) {
        pushToast(error instanceof Error ? error.message : t("visual.importFailed"), "error");
      }
    },
    [openStage, pushToast, t],
  );

  const startPicker = useCallback(async () => {
    const api = visualApi();
    if (!api) {
      setPickerError(t("visual.unavailable"));
      return;
    }
    if (pickingRef.current) return;
    const token = ++pickTokenRef.current;
    pickingRef.current = true;
    setPickerError("");
    setActionError("");
    setPhase("picking");
    try {
      const result: VisualBrowserPickResult = await api.pickBrowserElement({});
      if (token !== pickTokenRef.current) return;
      pickingRef.current = false;
      if (!result?.ok) {
        if (result?.cancelled) {
          setPhase("sources");
          setTab("browser");
          return;
        }
        const message =
          result?.code === "EPASSWORD"
            ? t("visual.passwordBlocked")
            : result?.code === "ETIMEDOUT"
              ? t("visual.pickTimedOut")
              : result?.error || t("visual.pickFailed");
        setPickerError(message);
        setPhase("sources");
        setTab("browser");
        return;
      }
      if (!result.screenshotDataUrl) {
        setPickerError(t("visual.pickFailed"));
        setPhase("sources");
        setTab("browser");
        return;
      }
      const captionSuggestion =
        result.caption ||
        (result.metadata
          ? `Element: ${result.metadata.selector}${result.metadata.text ? ` — "${result.metadata.text}"` : ""}`
          : "");
      await openStageFromDataUrl(
        result.screenshotDataUrl,
        result.metadata ? `${result.metadata.tagName || "element"}-element.png` : "browser-element.png",
        result.metadata,
        captionSuggestion,
      );
    } catch (error) {
      if (token !== pickTokenRef.current) return;
      pickingRef.current = false;
      setPickerError(error instanceof Error ? error.message : t("visual.pickFailed"));
      setPhase("sources");
      setTab("browser");
    }
  }, [openStageFromDataUrl, t]);

  useEffect(() => {
    if (!payload.startPicker || autoPickRef.current) return;
    if (phase !== "sources" || tab !== "browser") return;
    autoPickRef.current = true;
    const timer = window.setTimeout(() => {
      void startPicker();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [payload.startPicker, phase, tab, startPicker]);

  // Cancel an in-flight picker when the component unmounts.
  useEffect(() => {
    return () => {
      if (pickingRef.current) {
        try {
          void visualApi()?.cancelPick?.().catch(() => undefined);
        } catch {}
      }
      pickTokenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    cardRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!textDraft) return;
    const el = textInputRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [textDraft !== null]);

  const undo = useCallback(() => {
    setAnnotations((prev) => prev.slice(0, -1));
  }, []);

  const clearAnnotations = useCallback(() => {
    setAnnotations([]);
    setDraft(null);
    draftRef.current = null;
    setTextDraft(null);
  }, []);

  const exportDataUrl = useCallback((): string | null => {
    if (!imageEl) return null;
    const canvas = renderComposite(imageEl, annotations, {});
    if (!canvas) return null;
    try {
      return canvas.toDataURL("image/png");
    } catch {
      return null;
    }
  }, [imageEl, annotations]);

  const copyImage = useCallback(async () => {
    if (busyAction) return;
    const api = visualApi();
    if (!api) {
      setActionError(t("visual.unavailable"));
      return;
    }
    const dataUrl = exportDataUrl();
    if (!dataUrl) {
      setActionError(t("visual.exportFailed"));
      return;
    }
    setBusyAction("copy");
    setActionError("");
    try {
      const result = await api.copyClipboard(dataUrl);
      if (result?.ok) pushToast(t("visual.copied"), "info");
      else setActionError(result?.error || t("visual.copyFailed"));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t("visual.copyFailed"));
    } finally {
      setBusyAction("");
    }
  }, [busyAction, exportDataUrl, pushToast, t]);

  const saveCapture = useCallback(async () => {
    if (busyAction) return;
    const api = visualApi();
    if (!api) {
      setActionError(t("visual.unavailable"));
      return;
    }
    const dataUrl = exportDataUrl();
    if (!dataUrl) {
      setActionError(t("visual.exportFailed"));
      return;
    }
    setBusyAction("save");
    setActionError("");
    try {
      const result = await api.saveCapture({ dataUrl, name: stageNameRef.current });
      if (result?.ok) pushToast(t("visual.saved"), "info");
      else setActionError(result?.error || t("visual.saveFailed"));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t("visual.saveFailed"));
    } finally {
      setBusyAction("");
    }
  }, [busyAction, exportDataUrl, pushToast, t]);

  const attachToComposer = useCallback(() => {
    if (busyAction) return;
    const dataUrl = exportDataUrl();
    if (!dataUrl) {
      setActionError(t("visual.exportFailed"));
      return;
    }
    setBusyAction("attach");
    try {
      attachVisualToComposer({
        name: stageNameRef.current || "visual-capture.png",
        mimeType: "image/png",
        dataUrl,
        caption: caption.trim() || undefined,
      });
      close();
      pushToast(t("visual.attached"), "info");
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t("visual.attach"));
      setBusyAction("");
    }
  }, [attachVisualToComposer, busyAction, caption, close, exportDataUrl, pushToast, t]);

  const backToSources = useCallback(() => {
    setStage(null);
    setImageEl(null);
    setAnnotations([]);
    setDraft(null);
    draftRef.current = null;
    setTextDraft(null);
    setCaption("");
    setActionError("");
    setPhase("sources");
  }, []);

  const pointFromEvent = useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    return {
      x: Math.max(0, Math.min(canvas.width, (event.clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.min(canvas.height, (event.clientY - rect.top) * scaleY)),
    };
  }, []);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      if (!imageEl || event.button !== 0) return;
      event.preventDefault();
      const point = pointFromEvent(event);
      lastPointerRef.current = point;
      if (selectedTool === "text") {
        setTextDraft({ x: point.x, y: point.y, value: "" });
        return;
      }
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {}
      drawingRef.current = true;
      const ann: Annotation = {
        id: nextAnnotationId(),
        tool: selectedTool,
        color: defaultColorFor(selectedTool, color),
        width: strokeWidth,
        x1: point.x,
        y1: point.y,
        x2: point.x,
        y2: point.y,
        points: selectedTool === "pen" || selectedTool === "highlight" ? [{ ...point }] : undefined,
      };
      draftRef.current = ann;
      setDraft(ann);
    },
    [color, imageEl, pointFromEvent, selectedTool, strokeWidth],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      if (!drawingRef.current || !draftRef.current) return;
      const point = pointFromEvent(event);
      const current = draftRef.current;
      const next: Annotation = { ...current, x2: point.x, y2: point.y };
      if (current.tool === "pen" || current.tool === "highlight") {
        const points = current.points ? [...current.points] : [{ x: current.x1, y: current.y1 }];
        const last = points[points.length - 1];
        if (!last || Math.hypot(point.x - last.x, point.y - last.y) >= 1.5) points.push({ ...point });
        next.points = points.slice(-800);
      }
      draftRef.current = next;
      lastPointerRef.current = point;
      setDraft(next);
    },
    [pointFromEvent],
  );

  const finishStroke = useCallback(() => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    const current = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (!current) return;
    let keep = false;
    if (current.tool === "pen" || current.tool === "highlight") {
      const points = current.points || [];
      keep = points.length >= 2 || Math.hypot(current.x2 - current.x1, current.y2 - current.y1) > 2;
    } else {
      keep =
        Math.abs(current.x2 - current.x1) > 2 ||
        Math.abs(current.y2 - current.y1) > 2;
    }
    if (!keep) return;
    setAnnotations((prev) => (prev.length >= MAX_ANNOTATIONS ? prev : [...prev, current]));
  }, []);

  const addTextLabel = useCallback(() => {
    if (!textDraft || !textDraft.value.trim()) {
      setTextDraft(null);
      return;
    }
    const ann: Annotation = {
      id: nextAnnotationId(),
      tool: "text",
      color: defaultColorFor("text", color),
      width: strokeWidth,
      x1: textDraft.x,
      y1: textDraft.y,
      x2: textDraft.x,
      y2: textDraft.y,
      text: textDraft.value.trim().slice(0, MAX_ANNOTATION_TEXT),
    };
    setAnnotations((prev) => (prev.length >= MAX_ANNOTATIONS ? prev : [...prev, ann]));
    setTextDraft(null);
  }, [color, strokeWidth, textDraft]);

  // Keyboard shortcuts: Esc cancels/closes, Ctrl/Cmd+Z undoes, tool letters switch tools.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inField = Boolean(target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable));
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (phase === "picking") {
          void cancelPick();
          return;
        }
        if (textDraft) {
          setTextDraft(null);
          return;
        }
        close();
        return;
      }
      if (inField) return;
      const mod = event.ctrlKey || event.metaKey;
      if (mod && !event.altKey && event.key.toLowerCase() === "z" && phase === "annotate") {
        event.preventDefault();
        undo();
        return;
      }
      if (!mod && !event.altKey && phase === "annotate") {
        const tool = TOOL_BY_SHORTCUT[event.key.toLowerCase()];
        if (tool) {
          event.preventDefault();
          setSelectedTool(tool);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [cancelPick, close, phase, textDraft, undo]);

  const onOverlayClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      if (phase === "picking") {
        void cancelPick();
        return;
      }
      close();
    },
    [cancelPick, close, phase],
  );

  const filteredSources = useMemo(() => {
    if (tab === "screen") return sources.filter((source) => source.kind === "screen");
    if (tab === "windows") return sources.filter((source) => source.kind === "window");
    return [];
  }, [sources, tab]);

  const tabs: Array<{ id: VisualCaptureTab; labelKey: string; icon: React.ReactNode }> = [
    { id: "screen", labelKey: "visual.tab.screen", icon: <IconCamera size={14} /> },
    { id: "windows", labelKey: "visual.tab.windows", icon: <IconWindow size={14} /> },
    { id: "browser", labelKey: "visual.tab.browser", icon: <IconWorld size={14} /> },
    { id: "paste", labelKey: "visual.tab.paste", icon: <IconClipboard size={14} /> },
  ];

  const stageAspect = stage && stage.width && stage.height ? `${stage.width} / ${stage.height}` : undefined;

  return (
    <div className="modal-overlay visual-overlay" onClick={onOverlayClick}>
      <div
        ref={cardRef}
        className={`visual-capture phase-${phase}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="visual-capture-title"
        tabIndex={-1}
        data-phase={phase}
        data-tab={tab}
      >
        <header className="visual-capture-head">
          <div className="visual-capture-heading">
            <span className="visual-capture-icon" aria-hidden="true">
              <IconCamera size={16} />
            </span>
            <span className="visual-capture-heading-text">
              <span id="visual-capture-title" className="visual-capture-title">
                {t("visual.title")}
              </span>
              <span className="visual-capture-subtitle">{t("visual.subtitle")}</span>
            </span>
          </div>
          <button
            type="button"
            className="icon-btn visual-close"
            onClick={close}
            aria-label={t("visual.close")}
            title={t("visual.close")}
          >
            <IconX size={16} />
          </button>
        </header>

        {phase === "picking" && (
          <div className="visual-picker-waiting" role="status" aria-live="polite">
            <Spinner size={22} />
            <div className="visual-picker-title">{t("visual.pickingTitle")}</div>
            <div className="visual-picker-hint">{t("visual.pickingHint")}</div>
            <button type="button" className="btn visual-pick-cancel" onClick={() => void cancelPick()}>
              {t("visual.pickingCancel")}
            </button>
          </div>
        )}

        {phase === "sources" && (
          <>
            <div className="visual-tabs" role="tablist" aria-label={t("visual.tabsAria")}>
              {tabs.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === entry.id}
                  className={`visual-tab ${tab === entry.id ? "is-active" : ""}`}
                  data-tab={entry.id}
                  onClick={() => {
                    setTab(entry.id);
                    setPickerError("");
                    setSourceError("");
                  }}
                >
                  {entry.icon}
                  <span>{t(entry.labelKey)}</span>
                </button>
              ))}
            </div>

            <div className="visual-source-panel" role="tabpanel">
              {(tab === "screen" || tab === "windows") && (
                <>
                  <div className="visual-sources-head">
                    <span className="visual-sources-hint">
                      {tab === "screen" ? t("visual.tab.screen") : t("visual.tab.windows")}
                    </span>
                    <button
                      type="button"
                      className="btn btn-small visual-refresh-btn"
                      onClick={() => void refreshSources()}
                      disabled={sourcesLoading}
                    >
                      {sourcesLoading ? <Spinner size={12} /> : <IconRefresh size={13} />}
                      <span>{t("visual.refresh")}</span>
                    </button>
                  </div>
                  {sourceError && (
                    <div className="visual-error visual-sources-error" role="alert">
                      {sourceError}
                    </div>
                  )}
                  {sourcesLoading && filteredSources.length === 0 ? (
                    <div className="visual-sources-loading">
                      <Spinner size={18} />
                      <span>{t("visual.loadingSources")}</span>
                    </div>
                  ) : filteredSources.length === 0 ? (
                    <div className="visual-empty">
                      <IconCamera size={22} />
                      <span>{t("visual.noSources")}</span>
                    </div>
                  ) : (
                    <div className="visual-sources">
                      {filteredSources.map((source) => (
                        <button
                          key={source.id}
                          type="button"
                          className="visual-source-card"
                          data-source-id={source.id}
                          data-source-kind={source.kind}
                          title={source.name}
                          onClick={() => void captureSource(source)}
                        >
                          <span className="visual-source-thumb">
                            {source.thumbnailDataUrl ? (
                              <img src={source.thumbnailDataUrl} alt="" />
                            ) : (
                              <span className="visual-source-thumb-fallback" aria-hidden="true">
                                {source.kind === "screen" ? <IconCamera size={20} /> : <IconWindow size={20} />}
                              </span>
                            )}
                          </span>
                          <span className="visual-source-meta">
                            <span className="visual-source-name">{source.name}</span>
                            <span className="visual-source-kind">
                              {source.kind === "screen" ? t("visual.kind.screen") : t("visual.kind.window")}
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}

              {tab === "browser" && (
                <div className="visual-browser-panel">
                  <div className="visual-browser-icon" aria-hidden="true">
                    <IconPointer size={22} />
                  </div>
                  <div className="visual-browser-title">{t("visual.browserTitle")}</div>
                  <div className="visual-browser-desc">{t("visual.browserDescription")}</div>
                  {browserHint && (
                    <div className="visual-hint visual-browser-hint" role="status">
                      {browserHint}
                    </div>
                  )}
                  {pickerError && (
                    <div className="visual-error visual-picker-error" role="alert">
                      {pickerError}
                    </div>
                  )}
                  <button
                    type="button"
                    className="btn btn-accent visual-pick-btn"
                    onClick={() => void startPicker()}
                    disabled={picking || browserReady === false}
                    aria-disabled={picking || browserReady === false}
                    title={browserReady === false ? browserHint || t("visual.browserHint") : t("visual.pickButton")}
                  >
                    <IconPointer size={14} />
                    <span>{t("visual.pickButton")}</span>
                  </button>
                </div>
              )}

              {tab === "paste" && (
                <div className="visual-paste-panel">
                  <div className="visual-paste-icon" aria-hidden="true">
                    <IconClipboard size={22} />
                  </div>
                  <div className="visual-browser-desc">{t("visual.pasteHint")}</div>
                  {sourceError && (
                    <div className="visual-error" role="alert">
                      {sourceError}
                    </div>
                  )}
                  <div className="visual-paste-actions">
                    <button type="button" className="btn visual-paste-btn" onClick={() => void pasteFromClipboard()}>
                      <IconClipboard size={14} />
                      <span>{t("visual.pasteClipboard")}</span>
                    </button>
                    <button
                      type="button"
                      className="btn visual-import-btn"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <IconUpload size={14} />
                      <span>{t("visual.importImage")}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            <footer className="visual-footer visual-import-actions">
              {tab !== "paste" && (
                <>
                  <button type="button" className="btn btn-small visual-paste-btn" onClick={() => void pasteFromClipboard()}>
                    <IconClipboard size={13} />
                    <span>{t("visual.pasteClipboard")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-small visual-import-btn"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <IconUpload size={13} />
                    <span>{t("visual.importImage")}</span>
                  </button>
                </>
              )}
              <span className="visual-footer-spacer" />
              <button type="button" className="btn btn-ghost btn-small visual-close-btn" onClick={close}>
                {t("visual.close")}
              </button>
            </footer>
            <input
              ref={fileInputRef}
              type="file"
              className="visual-file-input"
              accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                void importFile(file);
              }}
            />
          </>
        )}

        {phase === "annotate" && stage && (
          <div className="visual-annotate-body">
            <div className="visual-annotation">
              <div className="visual-annotation-stage">
                {!imageEl ? (
                  <div className="visual-stage-loading">
                    <Spinner size={20} />
                  </div>
                ) : (
                  <canvas
                    ref={canvasRef}
                    className="visual-annotation-canvas"
                    dir="ltr"
                    width={stage.width}
                    height={stage.height}
                    style={{ aspectRatio: stageAspect }}
                    aria-label={t("visual.canvasAria")}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={finishStroke}
                    onPointerCancel={finishStroke}
                    onPointerLeave={(event) => {
                      if (drawingRef.current && event.buttons === 0) finishStroke();
                    }}
                  />
                )}
                {textDraft && (
                  <div
                    className="visual-text-popover"
                    style={{
                      left: `${Math.max(2, Math.min(70, ((textDraft.x || 0) / Math.max(1, stage.width)) * 100))}%`,
                      top: `${Math.max(2, Math.min(76, ((textDraft.y || 0) / Math.max(1, stage.height)) * 100))}%`,
                    }}
                  >
                    <input
                      ref={textInputRef}
                      type="text"
                      className="visual-text-input"
                      dir="ltr"
                      value={textDraft.value}
                      maxLength={MAX_ANNOTATION_TEXT}
                      placeholder={t("visual.textPlaceholder")}
                      aria-label={t("visual.tool.text")}
                      onChange={(event) => setTextDraft((prev) => (prev ? { ...prev, value: event.target.value } : prev))}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Enter") {
                          if (isComposingEvent(event)) return;
                          event.preventDefault();
                          addTextLabel();
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          setTextDraft(null);
                        }
                      }}
                    />
                    <button type="button" className="btn btn-small btn-accent visual-text-add" onClick={addTextLabel}>
                      {t("visual.textAdd")}
                    </button>
                  </div>
                )}
              </div>
              <div className="visual-stage-meta">
                <span className="visual-stage-name" dir="ltr">
                  {stage.name}
                </span>
                <span className="visual-stage-dims" dir="ltr">
                  {stage.width} × {stage.height}
                </span>
                <span className="visual-stage-count" data-annotation-count={annotations.length}>
                  {annotations.length}
                </span>
              </div>
            </div>

            <aside className="visual-annotation-side">
              <div className="visual-toolbar" role="toolbar" aria-label={t("visual.toolsAria")}>
                {TOOLS.map((tool) => (
                  <button
                    key={tool.id}
                    type="button"
                    className={`visual-annotation-tool ${selectedTool === tool.id ? "is-active" : ""}`}
                    data-tool={tool.id}
                    aria-pressed={selectedTool === tool.id}
                    title={`${t(tool.labelKey)} (${tool.shortcut})`}
                    onClick={() => setSelectedTool(tool.id)}
                  >
                    {tool.icon}
                    <span>{t(tool.labelKey)}</span>
                  </button>
                ))}
              </div>

              <div className="visual-options">
                <div className="visual-option-row">
                  <span className="visual-option-label">{t("visual.color")}</span>
                  <div className="visual-swatches" role="group" aria-label={t("visual.color")}>
                    {COLORS.map((swatch) => (
                      <button
                        key={swatch}
                        type="button"
                        className={`visual-swatch ${color === swatch ? "is-active" : ""}`}
                        data-color={swatch}
                        style={{ background: swatch }}
                        aria-label={`${t("visual.color")} ${swatch}`}
                        aria-pressed={color === swatch}
                        onClick={() => setColor(swatch)}
                      />
                    ))}
                  </div>
                </div>
                <div className="visual-option-row">
                  <span className="visual-option-label">{t("visual.stroke")}</span>
                  <div className="visual-widths" role="group" aria-label={t("visual.stroke")}>
                    {STROKE_WIDTHS.map((width) => (
                      <button
                        key={width}
                        type="button"
                        className={`visual-width-chip ${strokeWidth === width ? "is-active" : ""}`}
                        data-width={width}
                        aria-pressed={strokeWidth === width}
                        onClick={() => setStrokeWidth(width)}
                      >
                        {width}px
                      </button>
                    ))}
                  </div>
                </div>
                <div className="visual-history-actions">
                  <button
                    type="button"
                    className="btn btn-small visual-undo-btn"
                    onClick={undo}
                    disabled={annotations.length === 0}
                  >
                    <IconArrowBackUp size={13} />
                    <span>{t("visual.undo")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-small visual-clear-btn"
                    onClick={clearAnnotations}
                    disabled={annotations.length === 0 && !draft}
                  >
                    <IconTrash size={13} />
                    <span>{t("visual.clear")}</span>
                  </button>
                </div>
              </div>

              {stage.element && (
                <div className="visual-element-preview">
                  <div className="visual-element-label">{t("visual.elementPreview")}</div>
                  <code className="visual-element-selector" dir="ltr">
                    {stage.element.selector}
                  </code>
                  {stage.element.text && (
                    <div className="visual-element-text" dir="ltr">
                      "{stage.element.text}"
                    </div>
                  )}
                  <div className="visual-element-meta" dir="ltr">
                    {stage.element.tagName} · {stage.element.pageUrl}
                  </div>
                </div>
              )}

              <label className="visual-caption-label" htmlFor="visual-caption-input">
                {t("visual.caption")}
              </label>
              <textarea
                id="visual-caption-input"
                className="visual-caption-input"
                value={caption}
                rows={2}
                placeholder={t("visual.captionPlaceholder")}
                onChange={(event) => setCaption(event.target.value)}
              />

              <div className="visual-attach-actions">
                <button
                  type="button"
                  className="btn btn-accent visual-attach-btn"
                  onClick={attachToComposer}
                  disabled={busyAction !== "" || !imageEl}
                >
                  <IconCheck size={14} />
                  <span>{t("visual.attach")}</span>
                </button>
                <button
                  type="button"
                  className="btn visual-copy-btn"
                  onClick={() => void copyImage()}
                  disabled={busyAction !== "" || !imageEl}
                >
                  <IconCopy size={14} />
                  <span>{t("visual.copy")}</span>
                </button>
                <button
                  type="button"
                  className="btn visual-save-btn"
                  onClick={() => void saveCapture()}
                  disabled={busyAction !== "" || !imageEl}
                >
                  <IconDeviceFloppy size={14} />
                  <span>{t("visual.save")}</span>
                </button>
                <button type="button" className="btn btn-ghost visual-back-btn" onClick={backToSources}>
                  <IconArrowLeft size={14} />
                  <span>{t("visual.back")}</span>
                </button>
              </div>

              {actionError && (
                <div className="visual-error visual-action-error" role="alert">
                  {actionError}
                </div>
              )}
              <div className="visual-shortcuts-hint">{t("visual.shortcutsHint")}</div>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowUp,
  IconBolt,
  IconCamera,
  IconChevronDown,
  IconCpu,
  IconEye,
  IconFileText,
  IconHammer,
  IconLock,
  IconMap,
  IconMessageCircleQuestion,
  IconMicrophone,
  IconPaperclip,
  IconPencil,
  IconPhoto,
  IconPhotoPlus,
  IconPlayerStop,
  IconRefresh,
  IconRotateClockwise,
  IconShieldCheck,
  IconShieldOff,
  IconShieldQuestion,
  IconSitemap,
  IconUser,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import type { AgentMode, PermissionMode, PromptAttachment, PromptImageAttachment } from "../types";
import { formatBytes } from "../lib/format";
import { isComposingEvent } from "../lib/keyboard";
import { bytesToBase64 } from "../lib/wav";
import { startMicrophoneCapture, type VoiceCaptureSession } from "../lib/voice-capture";
import { promptHistoryFromMessages } from "../lib/prompt-history";
import {
  clearStoredComposerDraft,
  composerDraftKey,
  readStoredComposerDraft,
  writeStoredComposerDraft,
} from "../lib/composer-drafts";
import {
  MAX_ATTACHMENTS,
  MAX_TEXT_TOTAL_CHARS,
  attachmentFromWorkspaceRead,
  extractMentionTokens,
  filterWorkspaceFiles,
  findMentionContext,
  formatMentionText,
  isImageFile,
  isImagePath,
  nextAttachmentId,
  readBrowserFileAsAttachment,
  type MentionContext,
} from "../lib/attachments";
import { ContextMeterBar, ContextRing } from "./ContextRing";
import { ChipSelect, type ChipSelectOption } from "./ChipSelect";
import { ComposerContextMenu } from "./ComposerContextMenu";
import { MoreMenu } from "./MoreMenu";
import { NookCompanion } from "./NookCompanion";
import { Spinner } from "./Spinner";

type ComposerAttachment = PromptImageAttachment | PromptAttachment;

const COMPOSER_DRAFT_SAVE_DEBOUNCE_MS = 250;

function sanitizeVoiceError(value: unknown): string {
  return String(value ?? "")
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
}

function formatVoiceTimer(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function clampTextBudget(files: PromptAttachment[]): PromptAttachment[] {
  let remaining = MAX_TEXT_TOTAL_CHARS;
  return files.map((file) => {
    if (file.kind !== "text") return file;
    const text = file.text || "";
    if (remaining <= 0) return { ...file, text: "", truncated: true };
    if (text.length > remaining) {
      const slice = text.slice(0, remaining);
      remaining = 0;
      return { ...file, text: slice, truncated: true };
    }
    remaining -= text.length;
    return file;
  });
}

function mergeAttachments(prev: ComposerAttachment[], additions: ComposerAttachment[]): ComposerAttachment[] {
  const combined = [...prev, ...additions].slice(0, MAX_ATTACHMENTS);
  const filesOnly = combined.filter((item): item is PromptAttachment => item.kind !== "image");
  const budgeted = clampTextBudget(filesOnly);
  let fileIndex = 0;
  return combined.map((item) => (item.kind === "image" ? item : budgeted[fileIndex++]));
}

function queuedLabel(
  item: {
    text: string;
    images?: { type: "image"; data: string; mimeType: string }[];
    files?: PromptAttachment[];
  },
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  if (item.text) return item.text;
  const parts: string[] = [];
  if (item.images && item.images.length > 0) {
    parts.push(
      item.images.length === 1
        ? t("composer.imageAttachment")
        : t("composer.imagesCount", { count: item.images.length }),
    );
  }
  if (item.files && item.files.length > 0) parts.push(...item.files.map((file) => file.name));
  return parts.join(", ") || t("composer.attachment");
}

function attachmentMatchesMention(att: ComposerAttachment, token: string): boolean {
  const clean = String(token || "").replace(/^@/, "").replace(/^"|"$/g, "");
  if (!clean) return false;
  const base = clean.split("/").pop() || clean;
  if (att.kind === "image") {
    return att.relativePath === clean || att.path === clean || att.name === clean || att.name === base;
  }
  return att.relativePath === clean || att.path === clean || att.name === clean;
}

function insertMentionToken(
  text: string,
  context: MentionContext,
  token: string,
): { nextText: string; caret: number } {
  const before = text.slice(0, context.start);
  let after = text.slice(context.end);
  let gap = " ";
  if (after) {
    if (/^[ \t]+/.test(after)) {
      after = after.replace(/^[ \t]+/, "");
      gap = " ";
    } else if (/^[.,;:!?)]/.test(after)) {
      gap = "";
    }
  }
  const nextText = `${before}${token}${gap}${after}`;
  const caret = before.length + token.length + (gap ? 1 : 0);
  return { nextText, caret };
}

type AgentChoice = "sole" | "swarm";

const MODE_ICONS: Record<AgentMode, React.ReactNode> = {
  ask: <IconMessageCircleQuestion size={14} />,
  plan: <IconMap size={14} />,
  build: <IconHammer size={14} />,
};

const PERMISSION_MODE_ICONS: Record<PermissionMode, React.ReactNode> = {
  "always-ask": <IconShieldQuestion size={14} />,
  smart: <IconShieldCheck size={14} />,
  "never-ask": <IconShieldOff size={14} />,
};

export function Composer() {
  const { t } = useI18n();
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const queuedPrompts = useApp((s) => s.queuedPrompts);
  const queues = useApp((s) => s.queues);
  const queueMode = useApp((s) => s.queueMode);
  const setQueueMode = useApp((s) => s.setQueueMode);
  const sendPrompt = useApp((s) => s.sendPrompt);
  const stopAgent = useApp((s) => s.stopAgent);
  const compactSession = useApp((s) => s.compactSession);
  const reloadApp = useApp((s) => s.reloadApp);
  const commands = useApp((s) => s.commands);
  const composerPatch = useApp((s) => s.composerPatch);
  const visualAttach = useApp((s) => s.visualAttach);
  const clearVisualAttach = useApp((s) => s.clearVisualAttach);
  const pendingEdit = useApp((s) => s.pendingEdit);
  const clearPendingEdit = useApp((s) => s.clearPendingEdit);
  const rpcStatus = useApp((s) => s.rpcStatus);
  const planState = useApp((s) => s.planState);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const composerBusySending = useApp((s) => s.composerBusySending);
  const model = useApp((s) => s.model);
  const thinkingLevel = useApp((s) => s.thinkingLevel);
  const cwd = useApp((s) => s.cwd);
  const setModal = useApp((s) => s.setModal);
  const setAgentMode = useApp((s) => s.setAgentMode);
  const swarmModeActive = useApp((s) => s.swarmModeActive);
  const setSwarmMode = useApp((s) => s.setSwarmMode);
  const permissionsSnapshot = useApp((s) => s.permissionsSnapshot);
  const loadPermissions = useApp((s) => s.loadPermissions);
  const setPermissionMode = useApp((s) => s.setPermissionMode);
  const transcribeStt = useApp((s) => s.transcribeStt);
  const appReady = useApp((s) => s.appReady);
  const sessionNavSeq = useApp((s) => s.sessionNavSeq);
  const deletedComposerDraftKey = useApp((s) => s.deletedComposerDraftKey);

  const [text, setTextState] = useState("");
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const [mention, setMention] = useState<MentionContext | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [voiceState, setVoiceState] = useState<"idle" | "recording" | "transcribing">("idle");
  const [voiceElapsedMs, setVoiceElapsedMs] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const historyIndexRef = useRef(-1);
  const historyDraftRef = useRef("");
  const sentPromptsRef = useRef<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const imagePickContextRef = useRef<MentionContext | null>(null);
  const suppressMentionRef = useRef(false);
  const hadPendingEditRef = useRef(false);
  const patchSeqRef = useRef(0);
  const visualAttachSeqRef = useRef(0);
  const sendingRef = useRef(false);
  const filesCacheRef = useRef<{ cwd: string; at: number; files: string[] }>({ cwd: "", at: 0, files: [] });
  const listEpochRef = useRef(0);
  const voiceSessionRef = useRef<VoiceCaptureSession | null>(null);
  const voiceTimerRef = useRef<number | null>(null);
  const voiceMountedRef = useRef(true);
  const voiceStateRef = useRef<"idle" | "recording" | "transcribing">("idle");
  const voiceCancelTokenRef = useRef(0);
  const textRef = useRef("");
  const draftKeyRef = useRef("");
  const draftReadyRef = useRef(false);
  const draftSaveTimerRef = useRef<number | null>(null);
  const lastSessionNavSeqRef = useRef(sessionNavSeq);
  const previousRpcStatusRef = useRef(rpcStatus);
  const deletedDraftKeyRef = useRef<string | null>(deletedComposerDraftKey);
  deletedDraftKeyRef.current = deletedComposerDraftKey;

  const draftKey = useMemo(
    () => (appReady ? composerDraftKey(activeSessionPath, cwd) : ""),
    [appReady, activeSessionPath, cwd],
  );

  const cancelDraftSave = React.useCallback(() => {
    if (draftSaveTimerRef.current !== null) {
      window.clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
  }, []);

  const flushDraftNow = React.useCallback(() => {
    cancelDraftSave();
    if (!draftReadyRef.current) return;
    const key = draftKeyRef.current;
    if (!key || key === deletedDraftKeyRef.current) return;
    writeStoredComposerDraft(key, textRef.current);
  }, [cancelDraftSave]);

  const scheduleDraftSave = React.useCallback(
    (key: string, value: string) => {
      if (!draftReadyRef.current || !key) return;
      cancelDraftSave();
      draftSaveTimerRef.current = window.setTimeout(() => {
        draftSaveTimerRef.current = null;
        if (key === deletedDraftKeyRef.current) return;
        writeStoredComposerDraft(key, value);
      }, COMPOSER_DRAFT_SAVE_DEBOUNCE_MS);
    },
    [cancelDraftSave],
  );

  const setText = React.useCallback(
    (next: string | ((prev: string) => string)) => {
      const prev = textRef.current;
      const value = typeof next === "function" ? next(prev) : next;
      textRef.current = value;
      setTextState(value);
      const key = draftKeyRef.current;
      if (draftReadyRef.current && key) scheduleDraftSave(key, value);
    },
    [scheduleDraftSave],
  );

  const resetComposerSessionState = React.useCallback(() => {
    historyIndexRef.current = -1;
    historyDraftRef.current = "";
    sentPromptsRef.current = [];
    setAttachments([]);
    setMention(null);
    setMentionIndex(0);
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    try {
      voiceSessionRef.current?.cancel();
    } catch {
      // ignore cancel failure
    }
    voiceSessionRef.current = null;
    voiceStateRef.current = "idle";
    setVoiceState("idle");
    setVoiceElapsedMs(0);
    setVoiceError(null);
  }, []);

  useEffect(() => {
    if (composerPatch && composerPatch.seq !== patchSeqRef.current) {
      patchSeqRef.current = composerPatch.seq;
      historyIndexRef.current = -1;
      historyDraftRef.current = "";
      setText(composerPatch.text);
      setMention(null);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    }
  }, [composerPatch]);

  useEffect(() => {
    if (!visualAttach || visualAttach.seq === visualAttachSeqRef.current) return;
    visualAttachSeqRef.current = visualAttach.seq;
    const match = /^data:([^;]+);base64,(.*)$/.exec(visualAttach.dataUrl || "");
    if (!match) {
      clearVisualAttach(visualAttach.seq);
      return;
    }
    const mimeType = match[1] || visualAttach.mimeType || "image/png";
    const data = match[2];
    const image: PromptImageAttachment = {
      id: nextAttachmentId("img"),
      kind: "image",
      name: visualAttach.name || "visual-capture.png",
      mimeType,
      size: Math.floor((data.length * 3) / 4),
      data,
      preview: visualAttach.dataUrl,
    };
    let rejected = false;
    setAttachments((prev) => {
      if (prev.length >= MAX_ATTACHMENTS) {
        rejected = true;
        return prev;
      }
      return mergeAttachments(prev, [image]);
    });
    if (rejected) {
      useApp.getState().pushToast(t("composer.attachmentsMax", { max: MAX_ATTACHMENTS }), "warning");
    } else if (visualAttach.caption && visualAttach.caption.trim()) {
      const caption = visualAttach.caption.trim();
      setText((prev) => (prev.trim() ? `${prev.replace(/\s+$/, "")}\n${caption}` : caption));
    }
    clearVisualAttach(visualAttach.seq);
    if (!rejected) {
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    }
  }, [visualAttach, clearVisualAttach]);

  useEffect(() => {
    if (!permissionsSnapshot) void loadPermissions(true);
  }, [permissionsSnapshot, loadPermissions]);

  useEffect(() => {
    if (!pendingEdit) {
      if (hadPendingEditRef.current) {
        hadPendingEditRef.current = false;
        setAttachments((prev) => prev.filter((item) => !item.id.startsWith("edit-image-")));
      }
      return;
    }
    hadPendingEditRef.current = true;
    const images = pendingEdit.images || [];
    setAttachments(
      images.map((image, idx) => ({
        id: `edit-image-${pendingEdit.ordinalFromEnd}-${idx}-${Date.now()}`,
        kind: "image",
        name: `image-${idx + 1}.${image.mimeType.split("/")[1] || "png"}`,
        mimeType: image.mimeType,
        size: Math.floor((image.data.length * 3) / 4),
        data: image.data,
        preview: `data:${image.mimeType};base64,${image.data}`,
      })),
    );
  }, [pendingEdit]);

  useEffect(() => {
    const navChanged = lastSessionNavSeqRef.current !== sessionNavSeq;
    lastSessionNavSeqRef.current = sessionNavSeq;
    if (!appReady) {
      if (draftKeyRef.current) {
        flushDraftNow();
        draftKeyRef.current = "";
        draftReadyRef.current = false;
        resetComposerSessionState();
        setText("");
      }
      return;
    }
    const nextKey = draftKey;
    const prevKey = draftKeyRef.current;
    if (nextKey === prevKey) {
      draftReadyRef.current = true;
      if (prevKey && prevKey === deletedComposerDraftKey) cancelDraftSave();
      else if (navChanged && prevKey) flushDraftNow();
      return;
    }
    const materialized =
      !navChanged &&
      prevKey.startsWith("new:") &&
      nextKey.startsWith("session:") &&
      prevKey !== deletedComposerDraftKey;
    if (materialized) {
      cancelDraftSave();
      const currentText = textRef.current;
      if (prevKey) clearStoredComposerDraft(prevKey);
      if (currentText.trim()) writeStoredComposerDraft(nextKey, currentText);
      else clearStoredComposerDraft(nextKey);
      draftKeyRef.current = nextKey;
      draftReadyRef.current = true;
      return;
    }
    const skipFlush = Boolean(prevKey && prevKey === deletedComposerDraftKey);
    if (prevKey && !skipFlush) flushDraftNow();
    else cancelDraftSave();
    if (prevKey) resetComposerSessionState();
    draftKeyRef.current = nextKey;
    draftReadyRef.current = true;
    if (!nextKey) {
      setText("");
      return;
    }
    const restored = readStoredComposerDraft(nextKey);
    if (restored !== textRef.current) setText(restored);
    else if (restored === "" && textRef.current !== "") setText("");
  }, [
    appReady,
    draftKey,
    sessionNavSeq,
    deletedComposerDraftKey,
    flushDraftNow,
    cancelDraftSave,
    setText,
    resetComposerSessionState,
  ]);

  // Flush the unsent prompt immediately when the harness/RPC goes away and
  // restore it if the composer ever comes back empty after reconnecting.
  useEffect(() => {
    const previous = previousRpcStatusRef.current;
    previousRpcStatusRef.current = rpcStatus;
    if (previous === rpcStatus) return;
    if (previous === "ready" && rpcStatus !== "ready") {
      flushDraftNow();
      return;
    }
    if (previous !== "ready" && rpcStatus === "ready") {
      const key = draftKeyRef.current;
      if (draftReadyRef.current && key && !textRef.current) {
        const restored = readStoredComposerDraft(key);
        if (restored) setText(restored);
      }
    }
  }, [rpcStatus, flushDraftNow, setText]);

  // Persist drafts on unmount, app close/hide and page unload.
  useEffect(() => {
    const flush = () => flushDraftNow();
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") flushDraftNow();
    };
    window.addEventListener("beforeunload", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("beforeunload", flush);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flushDraftNow();
      cancelDraftSave();
    };
  }, [flushDraftNow, cancelDraftSave]);

  // Voice recording never outlives the composer: release tracks, close the
  // AudioContext and cancel any in-flight local transcription on unmount.
  useEffect(() => {
    voiceMountedRef.current = true;
    return () => {
      voiceMountedRef.current = false;
      if (voiceTimerRef.current !== null) {
        window.clearInterval(voiceTimerRef.current);
        voiceTimerRef.current = null;
      }
      try {
        voiceSessionRef.current?.cancel();
      } catch {
        // ignore cancel failure
      }
      voiceSessionRef.current = null;
      if (voiceStateRef.current === "transcribing") {
        try {
          void window.piDesktop?.stt?.cancel?.();
        } catch {
          // ignore cancel failure
        }
      }
    };
  }, []);

  useEffect(() => {
    if (voiceState === "idle") return;
    const onVoiceKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (voiceStateRef.current === "recording") {
        if (voiceTimerRef.current !== null) {
          window.clearInterval(voiceTimerRef.current);
          voiceTimerRef.current = null;
        }
        try {
          voiceSessionRef.current?.cancel();
        } catch {
          // ignore cancel failure
        }
        voiceSessionRef.current = null;
        voiceStateRef.current = "idle";
        setVoiceState("idle");
        setVoiceElapsedMs(0);
        setVoiceError(null);
      } else if (voiceStateRef.current === "transcribing") {
        voiceCancelTokenRef.current += 1;
        try {
          void window.piDesktop?.stt?.cancel?.();
        } catch {
          // ignore cancel failure
        }
        voiceStateRef.current = "idle";
        setVoiceState("idle");
        setVoiceElapsedMs(0);
      }
    };
    window.addEventListener("keydown", onVoiceKeyDown, true);
    return () => window.removeEventListener("keydown", onVoiceKeyDown, true);
  }, [voiceState]);

  useEffect(() => {
    filesCacheRef.current = { cwd: "", at: 0, files: [] };
    setWorkspaceFiles([]);
    setMention(null);
    setMentionIndex(0);
  }, [cwd]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const mentionActive = mention !== null;

  useEffect(() => {
    if (!mentionActive || !cwd) return;
    const cache = filesCacheRef.current;
    if (cache.cwd === cwd && Date.now() - cache.at < 5000) {
      setWorkspaceFiles(cache.files);
      setFilesLoading(false);
      return;
    }
    const epoch = ++listEpochRef.current;
    setFilesLoading(true);
    window.piDesktop.files
      .list(cwd)
      .then((result) => {
        if (epoch !== listEpochRef.current) return;
        const files = Array.isArray(result?.files) ? result.files : [];
        filesCacheRef.current = { cwd, at: Date.now(), files };
        setWorkspaceFiles(files);
      })
      .catch(() => {
        if (epoch !== listEpochRef.current) return;
        filesCacheRef.current = { cwd, at: Date.now(), files: [] };
        setWorkspaceFiles([]);
      })
      .finally(() => {
        if (epoch === listEpochRef.current) setFilesLoading(false);
      });
  }, [mentionActive, cwd]);

  useEffect(() => {
    setMentionIndex(0);
  }, [mention?.start, mention?.query]);

  const slashQuery = useMemo(() => {
    if (!text.startsWith("/")) return null;
    const rest = text.slice(1);
    if (/\s/.test(rest)) return null;
    return rest.toLowerCase();
  }, [text]);

  const slashMatches = useMemo(() => {
    if (slashQuery === null) return [];
    return commands.filter((cmd) => cmd.name.toLowerCase().includes(slashQuery)).slice(0, 8);
  }, [commands, slashQuery]);

  const mentionMatches = useMemo(() => {
    if (!mention) return [];
    const query = mention.query.trim();
    const matched = query ? filterWorkspaceFiles(workspaceFiles, query, 40) : workspaceFiles;
    const images = matched.filter((file) => isImagePath(file));
    const files = matched.filter((file) => !isImagePath(file));
    // Images lead so plain `@` always surfaces pictures; fuzzy order is kept within each group.
    return [...images, ...files].slice(0, 12);
  }, [mention, workspaceFiles]);

  const activeMentionIndex = mentionMatches.length > 0 ? Math.min(mentionIndex, mentionMatches.length - 1) : 0;

  const mode: AgentMode = planState.mode || (planState.active ? "plan" : "build");

  const syncMention = (value: string, caret: number, allowSpaces = false) => {
    if (suppressMentionRef.current) {
      setMention(null);
      return;
    }
    const next = findMentionContext(value, caret, { allowSpaces });
    setMention(next);
    if (!next) setMentionIndex(0);
  };

  const showHistoryText = (value: string) => {
    suppressMentionRef.current = true;
    setText(value);
    setMention(null);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(value.length, value.length);
    });
    window.setTimeout(() => {
      suppressMentionRef.current = false;
    }, 80);
  };

  const addFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    const available = MAX_ATTACHMENTS - attachments.length;
    if (available <= 0) {
      useApp.getState().pushToast(t("composer.attachmentsMax", { max: MAX_ATTACHMENTS }), "warning");
      return;
    }
    const next: ComposerAttachment[] = [];
    const errors: string[] = [];
    for (const file of list) {
      if (next.length >= available) {
        useApp.getState().pushToast(t("composer.attachmentsMax", { max: MAX_ATTACHMENTS }), "warning");
        break;
      }
      const result = await readBrowserFileAsAttachment(file);
      if (result.error) {
        errors.push(result.error);
        continue;
      }
      if (result.image) next.push(result.image);
      else if (result.file) next.push(result.file);
    }
    for (const error of errors.slice(0, 3)) useApp.getState().pushToast(error, "error");
    if (errors.length > 3) useApp.getState().pushToast(t("composer.moreFilesFailed", { count: errors.length - 3 }), "warning");
    if (next.length > 0) {
      setAttachments((prev) => mergeAttachments(prev, next));
    }
  };

  const chooseMention = async (filePath: string) => {
    if (!mention) return;
    const context = mention;
    const token = formatMentionText(filePath);
    const alreadyAttached = attachments.some((att) => attachmentMatchesMention(att, filePath));
    if (!alreadyAttached && attachments.length >= MAX_ATTACHMENTS) {
      useApp.getState().pushToast(t("composer.attachmentsMax", { max: MAX_ATTACHMENTS }), "warning");
      return;
    }
    const { nextText, caret } = insertMentionToken(text, context, token);
    suppressMentionRef.current = true;
    setText(nextText);
    setMention(null);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret, caret);
    });
    window.setTimeout(() => {
      suppressMentionRef.current = false;
    }, 80);
    if (alreadyAttached || !cwd) return;
    try {
      const result = await window.piDesktop.files.read({ cwd, path: filePath });
      const resolved = attachmentFromWorkspaceRead(result);
      let added: ComposerAttachment | null = null;
      if (resolved.image) added = resolved.image;
      else if (resolved.file) added = resolved.file;
      if (!added) {
        if (resolved.error) useApp.getState().pushToast(t("composer.couldNotAttach", { path: filePath, error: resolved.error }), "warning");
        return;
      }
      const item = added;
      setAttachments((prev) => {
        if (prev.length >= MAX_ATTACHMENTS) return prev;
        if (
          prev.some(
            (existing) =>
              attachmentMatchesMention(existing, filePath) ||
              (existing.kind === item.kind && existing.name === item.name && existing.size === item.size),
          )
        ) {
          return prev;
        }
        return mergeAttachments(prev, [item]);
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      useApp.getState().pushToast(t("composer.couldNotAttach", { path: filePath, error: message }), "warning");
    }
  };

  const chooseImagesFromDisk = async (files: FileList | File[]) => {
    const context = imagePickContextRef.current;
    imagePickContextRef.current = null;
    const list = Array.from(files).filter((file) => isImageFile(file));
    if (list.length === 0) return;
    const available = MAX_ATTACHMENTS - attachments.length;
    if (available <= 0) {
      useApp.getState().pushToast(t("composer.attachmentsMax", { max: MAX_ATTACHMENTS }), "warning");
      return;
    }
    const added: PromptImageAttachment[] = [];
    const tokens: string[] = [];
    const errors: string[] = [];
    for (const file of list) {
      if (added.length >= available) {
        useApp.getState().pushToast(t("composer.attachmentsMax", { max: MAX_ATTACHMENTS }), "warning");
        break;
      }
      const result = await readBrowserFileAsAttachment(file);
      if (result.error) {
        errors.push(result.error);
        continue;
      }
      if (result.image) {
        added.push(result.image);
        tokens.push(formatMentionText(result.image.name));
      }
    }
    for (const error of errors.slice(0, 3)) useApp.getState().pushToast(error, "error");
    if (errors.length > 3) useApp.getState().pushToast(t("composer.moreImagesFailed", { count: errors.length - 3 }), "warning");
    if (added.length === 0) return;
    setAttachments((prev) => mergeAttachments(prev, added));
    if (context) {
      const boundedStart = Math.max(0, Math.min(text.length, context.start));
      const boundedEnd = Math.max(boundedStart, Math.min(text.length, context.end));
      const { nextText, caret } = insertMentionToken(
        text,
        { ...context, start: boundedStart, end: boundedEnd },
        tokens.join(" "),
      );
      suppressMentionRef.current = true;
      setText(nextText);
      setMention(null);
      setMentionIndex(0);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(caret, caret);
      });
      window.setTimeout(() => {
        suppressMentionRef.current = false;
      }, 80);
    }
  };

  const clearVoiceTimer = () => {
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
  };

  const setVoiceStateSafe = (next: "idle" | "recording" | "transcribing") => {
    voiceStateRef.current = next;
    if (voiceMountedRef.current) setVoiceState(next);
  };

  const voiceErrorText = (error: unknown) => {
    const code = (error as { code?: string } | null)?.code || "";
    if (code === "denied") return t("voice.mic.denied");
    if (code === "unsupported") return t("voice.mic.unsupported");
    const message = sanitizeVoiceError((error as { message?: unknown } | null)?.message ?? error);
    if (message === "No audio was recorded.") return t("voice.mic.error", { error: message });
    return t("voice.mic.error", { error: message || "unknown error" });
  };

  const insertVoiceTranscript = (transcript: string): string => {
    const el = textareaRef.current;
    const current = el ? el.value : text;
    const start = el && typeof el.selectionStart === "number" ? el.selectionStart : current.length;
    const end = el && typeof el.selectionEnd === "number" ? el.selectionEnd : current.length;
    const before = current.slice(0, start);
    const after = current.slice(end);
    const separator = before.length > 0 && !/\s$/.test(before) ? " " : "";
    const insertion = `${separator}${transcript}`;
    const nextText = `${before}${insertion}${after}`;
    historyIndexRef.current = -1;
    historyDraftRef.current = "";
    suppressMentionRef.current = true;
    setText(nextText);
    setMention(null);
    window.setTimeout(() => {
      suppressMentionRef.current = false;
    }, 80);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      const position = (before + insertion).length;
      try {
        ta.setSelectionRange(position, position);
      } catch {
        // ignore selection errors
      }
    });
    return nextText;
  };

  const cancelVoice = () => {
    voiceCancelTokenRef.current += 1;
    if (voiceStateRef.current === "recording") {
      clearVoiceTimer();
      try {
        voiceSessionRef.current?.cancel();
      } catch {
        // ignore cancel failure
      }
      voiceSessionRef.current = null;
      setVoiceStateSafe("idle");
      setVoiceElapsedMs(0);
      setVoiceError(null);
    } else if (voiceStateRef.current === "transcribing") {
      try {
        void window.piDesktop?.stt?.cancel?.();
      } catch {
        // ignore cancel failure
      }
      setVoiceStateSafe("idle");
      setVoiceElapsedMs(0);
    }
  };

  const stopVoiceAndTranscribe = async () => {
    const session = voiceSessionRef.current;
    if (!session || voiceStateRef.current !== "recording") return;
    const cancelToken = voiceCancelTokenRef.current;
    voiceSessionRef.current = null;
    clearVoiceTimer();
    setVoiceElapsedMs(session.elapsedMs());
    setVoiceStateSafe("transcribing");
    try {
      const { wav } = await session.stop();
      if (!voiceMountedRef.current || voiceCancelTokenRef.current !== cancelToken) return;
      const wavBase64 = bytesToBase64(wav);
      const config = useApp.getState().sttConfig;
      const language = config?.language && config.language !== "auto" ? config.language : undefined;
      const result = await transcribeStt({ wavBase64, ...(language ? { language } : {}) });
      if (!voiceMountedRef.current || voiceCancelTokenRef.current !== cancelToken) return;
      if (result.ok !== true) {
        const failed = result as { ok: false; code?: string; error?: string };
        if (failed.code === "STT_CANCELLED") {
          setVoiceStateSafe("idle");
          setVoiceElapsedMs(0);
          return;
        }
        setVoiceError(t("voice.mic.error", { error: sanitizeVoiceError(failed.error) || "local transcription failed" }));
        setVoiceStateSafe("idle");
        setVoiceElapsedMs(0);
        return;
      }
      const transcript = result.text.trim();
      if (!transcript) {
        setVoiceError(t("voice.mic.error", { error: "empty transcript" }));
        setVoiceStateSafe("idle");
        setVoiceElapsedMs(0);
        return;
      }
      const nextText = insertVoiceTranscript(transcript);
      setVoiceStateSafe("idle");
      setVoiceElapsedMs(0);
      const latest = useApp.getState();
      const autoSendEnabled = Boolean(latest.sttConfig?.autoSend || latest.sttStatus?.autoSend);
      if (autoSendEnabled && latest.rpcStatus === "ready" && !latest.composerBusySending && nextText.trim()) {
        window.setTimeout(() => {
          void handleSend(nextText);
        }, 0);
      }
    } catch (error) {
      if (!voiceMountedRef.current) return;
      setVoiceError(voiceErrorText(error));
      setVoiceStateSafe("idle");
      setVoiceElapsedMs(0);
    }
  };

  const startVoice = async () => {
    if (voiceStateRef.current !== "idle" || rpcStatus !== "ready") return;
    voiceCancelTokenRef.current += 1;
    setVoiceError(null);
    setVoiceElapsedMs(0);
    try {
      const session = await startMicrophoneCapture({
        maxSeconds: 60,
        onLimit: () => {
          window.setTimeout(() => {
            void stopVoiceAndTranscribe();
          }, 0);
        },
      });
      if (!voiceMountedRef.current || voiceStateRef.current !== "idle") {
        session.cancel();
        return;
      }
      voiceSessionRef.current = session;
      setVoiceStateSafe("recording");
      clearVoiceTimer();
      voiceTimerRef.current = window.setInterval(() => {
        const current = voiceSessionRef.current;
        if (current) setVoiceElapsedMs(current.elapsedMs());
      }, 100);
    } catch (error) {
      if (!voiceMountedRef.current) return;
      const code = (error as { code?: string } | null)?.code || "";
      if (code === "denied") setVoiceError(t("voice.mic.denied"));
      else if (code === "unsupported") setVoiceError(t("voice.mic.unsupported"));
      else setVoiceError(voiceErrorText(error));
      setVoiceStateSafe("idle");
    }
  };

  const handleSend = async (textOverride?: string) => {
    if (composerBusySending || rpcStatus !== "ready" || sendingRef.current) return;
    const trimmed = (textOverride ?? text).trim();
    if (!trimmed && attachments.length === 0) return;
    const startDraftKey = draftKeyRef.current;
    sendingRef.current = true;
    try {
      const images: { type: "image"; data: string; mimeType: string }[] = [];
      const files: PromptAttachment[] = [];
      let total = 0;
      for (const att of attachments) {
        if (att.kind === "image") {
          images.push({ type: "image", data: att.data, mimeType: att.mimeType });
        } else {
          files.push(att);
        }
        total++;
      }

      const tokens = extractMentionTokens(trimmed);
      for (const token of tokens) {
        const already =
          attachments.some((att) => attachmentMatchesMention(att, token)) ||
          files.some((file) => attachmentMatchesMention(file, token));
        if (already) continue;
        if (total >= MAX_ATTACHMENTS) {
          useApp.getState().pushToast(t("composer.attachmentsMaxLink", { max: MAX_ATTACHMENTS, token }), "warning");
          break;
        }
        try {
          const result = await window.piDesktop.files.read({ cwd, path: token });
          const resolved = attachmentFromWorkspaceRead(result);
          if (resolved.image) {
            images.push({ type: "image", data: resolved.image.data, mimeType: resolved.image.mimeType });
            total++;
          } else if (resolved.file) {
            files.push(resolved.file);
            total++;
          } else if (resolved.error) {
            useApp.getState().pushToast(`@${token}: ${resolved.error}`, "warning");
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          useApp.getState().pushToast(t("composer.couldNotAttach", { path: token, error: message }), "warning");
        }
      }

      const budgeted = clampTextBudget(files);
      const ok = await sendPrompt(trimmed, images.length > 0 ? images : undefined, budgeted.length > 0 ? budgeted : undefined);
      if (ok) {
        if (startDraftKey) {
          cancelDraftSave();
          clearStoredComposerDraft(startDraftKey);
        }
        const stillSameChat = draftKeyRef.current === startDraftKey;
        if (pendingEdit) clearPendingEdit();
        if (stillSameChat) {
          if (trimmed && sentPromptsRef.current[sentPromptsRef.current.length - 1] !== trimmed) {
            sentPromptsRef.current.push(trimmed);
          }
          historyIndexRef.current = -1;
          historyDraftRef.current = "";
          setText("");
          setAttachments([]);
          setMention(null);
          setMentionIndex(0);
          cancelDraftSave();
        }
      }
    } finally {
      sendingRef.current = false;
    }
  };

  const cancelEdit = () => {
    if (pendingEdit) clearPendingEdit();
    historyIndexRef.current = -1;
    historyDraftRef.current = "";
    setText("");
    setAttachments([]);
    setMention(null);
    setMentionIndex(0);
    flushDraftNow();
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const disabled = rpcStatus !== "ready";
  const permissionsAvailable =
    typeof window !== "undefined" && Boolean(window.piDesktop?.permissions?.get && window.piDesktop?.permissions?.set);
  const permissionMode: PermissionMode = permissionsSnapshot?.config?.mode ?? (permissionsAvailable ? "smart" : "always-ask");
  const modeMeta: Record<AgentMode, { label: string; description: string; hint: string }> = {
    ask: { label: t("composer.ask"), description: t("composer.mode.askDesc"), hint: t("composer.mode.askHint") },
    plan: { label: t("composer.plan"), description: t("composer.mode.planDesc"), hint: t("composer.mode.planHint") },
    build: { label: t("composer.build"), description: t("composer.mode.buildDesc"), hint: t("composer.mode.buildHint") },
  };
  const modeOptions: ChipSelectOption<AgentMode>[] = [
    { value: "ask", label: modeMeta.ask.label, description: modeMeta.ask.description, icon: <IconMessageCircleQuestion size={15} /> },
    { value: "plan", label: modeMeta.plan.label, description: modeMeta.plan.description, icon: <IconMap size={15} /> },
    { value: "build", label: modeMeta.build.label, description: modeMeta.build.description, icon: <IconHammer size={15} /> },
  ];
  const agentOptions: ChipSelectOption<AgentChoice>[] = [
    { value: "sole", label: t("composer.soleAgent"), description: t("composer.soleDesc"), icon: <IconUser size={15} /> },
    { value: "swarm", label: t("composer.swarm"), description: t("composer.swarmDesc"), icon: <IconSitemap size={15} /> },
  ];
  const permissionModeMeta: Record<PermissionMode, { label: string; description: string; hint: string }> = {
    "always-ask": {
      label: t("settings.v3.agent.alwaysAsk"),
      description: t("composer.permission.alwaysAskDesc"),
      hint: t("composer.permission.alwaysAskHint"),
    },
    smart: {
      label: t("settings.v3.agent.smartAsk"),
      description: t("composer.permission.smartDesc"),
      hint: t("composer.permission.smartHint"),
    },
    "never-ask": {
      label: t("settings.v3.agent.neverAsk"),
      description: t("composer.permission.neverAskDesc"),
      hint: t("composer.permission.neverAskHint"),
    },
  };
  const permissionOptions: ChipSelectOption<PermissionMode>[] = [
    { value: "always-ask", label: permissionModeMeta["always-ask"].label, description: permissionModeMeta["always-ask"].description, icon: <IconShieldQuestion size={15} /> },
    { value: "smart", label: permissionModeMeta.smart.label, description: permissionModeMeta.smart.description, icon: <IconShieldCheck size={15} /> },
    { value: "never-ask", label: permissionModeMeta["never-ask"].label, description: permissionModeMeta["never-ask"].description, icon: <IconShieldOff size={15} /> },
  ];
  const permissionMeta = permissionModeMeta[permissionMode];
  const modeSuffix = `${mode !== "build" ? t("composer.editsOff") : ""}${compacting ? t("composer.appliesAfterCompaction") : ""}`;
  const thinkingLabel = thinkingLevel ? `${thinkingLevel.charAt(0).toUpperCase()}${thinkingLevel.slice(1)}` : thinkingLevel;
  const sendLabel = composerBusySending
    ? t("composer.sending")
    : compacting
      ? t("composer.queue")
      : busy
        ? queueMode === "steer"
          ? t("composer.steer")
          : t("composer.queue")
        : t("composer.send");

  return (
    <div className="composer-wrap">
      <NookCompanion />
      {(queuedPrompts.length > 0 || queues.steering.length > 0 || queues.followUp.length > 0) && (
        <div className="queue-bar">
          {queuedPrompts.length > 0 && (
            <div className="queue-group queue-group-queued">
              <span className="queue-label">{t("composer.queued")}</span>
              {queuedPrompts.map((item, idx) => (
                <span key={idx} className="queue-chip" title={queuedLabel(item, t)}>
                  {queuedLabel(item, t)}
                </span>
              ))}
            </div>
          )}
          {queues.steering.length > 0 && (
            <div className="queue-group">
              <span className="queue-label">{t("composer.steering")}</span>
              {queues.steering.map((item, idx) => (
                <span key={idx} className="queue-chip" title={item}>
                  {item}
                </span>
              ))}
            </div>
          )}
          {queues.followUp.length > 0 && (
            <div className="queue-group">
              <span className="queue-label">{t("composer.followUp")}</span>
              {queues.followUp.map((item, idx) => (
                <span key={idx} className="queue-chip" title={item}>
                  {item}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div
        className={`composer ${focused ? "is-focused" : ""} ${dragOver ? "is-drag" : ""} ${disabled ? "is-disabled" : ""} ${compacting ? "is-compacting" : ""}`}
        aria-busy={compacting}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer?.files?.length) void addFiles(e.dataTransfer.files);
        }}
      >
        {pendingEdit && (
          <div className="composer-edit-banner" role="status">
            <span className="composer-edit-label">
              <IconPencil size={13} />
              <span>{t("composer.editingMessage")}</span>
            </span>
            <button
              type="button"
              className="composer-edit-cancel"
              onClick={cancelEdit}
              title={t("composer.cancelEditTitle")}
              aria-label={t("composer.cancelEdit")}
            >
              {t("common.cancel")}
            </button>
          </div>
        )}

        {slashMatches.length > 0 && (
          <div className="slash-popover">
            <div className="slash-popover-head">{t("composer.commands")}</div>
            {slashMatches.map((cmd) => (
              <button
                key={cmd.name}
                className="slash-item"
                type="button"
                onClick={() => {
                  setText(`/${cmd.name} `);
                  setMention(null);
                  textareaRef.current?.focus();
                }}
              >
                <span className="slash-name">/{cmd.name}</span>
                {cmd.description && <span className="slash-desc">{cmd.description}</span>}
              </button>
            ))}
          </div>
        )}

        <input
          ref={imageInputRef}
          className="composer-image-input"
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) void chooseImagesFromDisk(e.target.files);
            e.target.value = "";
          }}
        />

        {mention && (
          <div className="mention-popover" role="listbox" aria-label={t("composer.workspaceFiles")}>
            <div className="mention-popover-head">
              <span>{t("composer.mentionHead")}</span>
              <span className="mention-popover-hint">{t("composer.mentionHint")}</span>
            </div>
            <button
              type="button"
              className="mention-choose-image"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                imagePickContextRef.current = { ...mention };
                imageInputRef.current?.click();
              }}
              title={t("composer.chooseImageTitle")}
            >
              <IconPhotoPlus size={15} />
              <span className="mention-choose-image-main">
                <span className="mention-choose-image-title">{t("composer.chooseImage")}</span>
                <span className="mention-choose-image-sub">{t("composer.chooseImageSub")}</span>
              </span>
              <span className="mention-item-kind">{t("composer.attachKind")}</span>
            </button>
            {filesLoading && workspaceFiles.length === 0 ? (
              <div className="mention-empty">{t("composer.loadingFiles")}</div>
            ) : mentionMatches.length === 0 ? (
              <div className="mention-empty">{t("composer.noMatchingFiles")}</div>
            ) : (
              mentionMatches.map((file, idx) => {
                const slash = file.lastIndexOf("/");
                const base = slash >= 0 ? file.slice(slash + 1) : file;
                const dir = slash >= 0 ? file.slice(0, slash + 1) : "";
                const isImage = isImagePath(file);
                return (
                  <button
                    key={file}
                    type="button"
                    role="option"
                    aria-selected={idx === activeMentionIndex}
                    className={`mention-item ${isImage ? "is-image" : ""} ${idx === activeMentionIndex ? "is-active" : ""}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setMentionIndex(idx)}
                    onClick={() => void chooseMention(file)}
                    title={file}
                  >
                    {isImage ? <IconPhoto size={14} /> : <IconFileText size={14} />}
                    <span className="mention-item-path">
                      {dir && <span className="mention-item-dir">{dir}</span>}
                      <span className="mention-item-name">{base}</span>
                    </span>
                    <span className="mention-item-kind">{isImage ? t("composer.imageLabel") : t("composer.fileLabel")}</span>
                  </button>
                );
              })
            )}
            <div className="mention-popover-foot">{t("composer.mentionFoot")}</div>
          </div>
        )}

        {attachments.length > 0 && (
          <div className="composer-attachments">
            {attachments.map((att) =>
              att.kind === "image" ? (
                <div key={att.id} className="attachment-chip" title={t("composer.attachmentTitleImage", { name: att.name })}>
                  <img src={att.preview} alt={att.name} />
                  <button
                    type="button"
                    className="attachment-remove"
                    onClick={() => setAttachments((prev) => prev.filter((item) => item.id !== att.id))}
                    aria-label={t("composer.removeAttachment", { name: att.name })}
                    disabled={disabled}
                  >
                    <IconX size={11} />
                  </button>
                </div>
              ) : (
                <div
                  key={att.id}
                  className="attachment-chip attachment-chip-file"
                  title={t("composer.attachmentTitleFile", {
                    name: att.name,
                    kind: att.kind === "text" ? t("composer.textLabel") : t("composer.fileLabel"),
                    size: formatBytes(att.size),
                  })}
                >
                  <IconFileText size={15} />
                  <span className="attachment-file-name">{att.name}</span>
                  {att.truncated && <span className="attachment-file-tag">{t("composer.truncated")}</span>}
                  <button
                    type="button"
                    className="attachment-remove"
                    onClick={() => setAttachments((prev) => prev.filter((item) => item.id !== att.id))}
                    aria-label={t("composer.removeAttachment", { name: att.name })}
                    disabled={disabled}
                  >
                    <IconX size={11} />
                  </button>
                </div>
              ),
            )}
          </div>
        )}

        {voiceState !== "idle" && (
          <div className="composer-voice-hud" data-voice-state={voiceState} role="status" aria-live="polite">
            <span className="composer-voice-pulse" aria-hidden="true" />
            <span className="composer-voice-label">
              {voiceState === "recording" ? t("voice.mic.recording") : t("voice.mic.transcribing")}
            </span>
            {voiceState === "recording" && (
              <span className="composer-voice-timer" data-voice-timer="true">
                {formatVoiceTimer(voiceElapsedMs)}
              </span>
            )}
            <span className="composer-voice-actions">
              {voiceState === "recording" && (
                <button
                  type="button"
                  className="composer-voice-action is-stop"
                  onClick={() => void stopVoiceAndTranscribe()}
                  title={t("voice.mic.stop")}
                  aria-label={t("voice.mic.stop")}
                >
                  <IconPlayerStop size={11} aria-hidden="true" />
                  {t("voice.mic.stopHint")}
                </button>
              )}
              <button
                type="button"
                className="composer-voice-action composer-voice-cancel"
                onClick={() => cancelVoice()}
                title={t("voice.mic.cancel")}
                aria-label={t("voice.mic.cancel")}
              >
                {t("voice.mic.cancel")}
              </button>
            </span>
          </div>
        )}
        {voiceError && (
          <div className="composer-voice-error" role="alert" data-voice-error-state="true">
            <span className="composer-voice-error-text">{voiceError}</span>
            <button
              type="button"
              className="composer-voice-error-dismiss"
              onClick={() => setVoiceError(null)}
              aria-label={t("voice.mic.cancel")}
            >
              ×
            </button>
          </div>
        )}

        <textarea
          ref={textareaRef}
          className="composer-input"
          value={text}
          rows={1}
          spellCheck={false}
          disabled={disabled}
          placeholder={
            pendingEdit
              ? "Edit message…"
              : disabled
                ? "Pi is not connected…"
                : compacting
                  ? "Compacting context… type to queue"
                  : busy
                    ? queueMode === "steer"
                      ? "Steer the current run…"
                      : "Queue a follow-up…"
                    : t("composer.placeholder")
          }
          onChange={(e) => {
            suppressMentionRef.current = false;
            historyIndexRef.current = -1;
            historyDraftRef.current = "";
            const value = e.target.value;
            setText(value);
            syncMention(value, e.target.selectionStart ?? value.length, mention !== null);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setMention(null);
          }}
          onClick={(e) => {
            const el = e.currentTarget;
            syncMention(el.value, el.selectionStart ?? el.value.length, mention !== null);
          }}
          onSelect={(e) => {
            const el = e.currentTarget;
            if (document.activeElement !== el) return;
            if (el.selectionStart === el.selectionEnd) {
              syncMention(el.value, el.selectionStart ?? 0, mention !== null);
            }
          }}
          onPaste={(e) => {
            const files = e.clipboardData?.files;
            if (files?.length) {
              e.preventDefault();
              void addFiles(files);
            }
          }}
          onKeyDown={(e) => {
            if (mention) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                if (mentionMatches.length > 0) setMentionIndex((index) => (index + 1) % mentionMatches.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                if (mentionMatches.length > 0) {
                  setMentionIndex((index) => (index - 1 + mentionMatches.length) % mentionMatches.length);
                }
                return;
              }
              if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !isComposingEvent(e)) {
                e.preventDefault();
                if (mentionMatches.length > 0) void chooseMention(mentionMatches[activeMentionIndex]);
                else setMention(null);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMention(null);
                return;
              }
            }
            if (e.key === "Escape" && pendingEdit) {
              e.preventDefault();
              cancelEdit();
              return;
            }
            if (
              !pendingEdit &&
              !isComposingEvent(e) &&
              !e.shiftKey &&
              !e.altKey &&
              !e.ctrlKey &&
              !e.metaKey &&
              (e.key === "ArrowUp" || e.key === "ArrowDown")
            ) {
              const history = promptHistoryFromMessages(useApp.getState().messages, sentPromptsRef.current);
              const el = e.currentTarget;
              const browsing = historyIndexRef.current >= 0;
              const caretStart = el.selectionStart ?? 0;
              const caretEnd = el.selectionEnd ?? text.length;
              const hasSelection = caretStart !== caretEnd;
              const multiline = text.includes("\n");

              if (e.key === "ArrowUp") {
                const canBrowse = browsing || (!hasSelection && (!multiline || caretStart === 0));
                if (canBrowse && history.length > 0) {
                  e.preventDefault();
                  if (!browsing) {
                    historyDraftRef.current = text;
                    const index = history.length - 1;
                    historyIndexRef.current = index;
                    showHistoryText(history[index]);
                  } else {
                    const current = Math.min(historyIndexRef.current, history.length - 1);
                    const index = Math.max(0, current - 1);
                    historyIndexRef.current = index;
                    showHistoryText(history[index]);
                  }
                  return;
                }
              } else {
                if (browsing) {
                  e.preventDefault();
                  const next = Math.min(historyIndexRef.current, history.length - 1) + 1;
                  if (next >= history.length) {
                    historyIndexRef.current = -1;
                    const draft = historyDraftRef.current;
                    historyDraftRef.current = "";
                    showHistoryText(draft);
                  } else {
                    historyIndexRef.current = next;
                    showHistoryText(history[next]);
                  }
                  return;
                }
              }
            }
            if (e.key === "Escape" && historyIndexRef.current >= 0) {
              e.preventDefault();
              historyIndexRef.current = -1;
              const draft = historyDraftRef.current;
              historyDraftRef.current = "";
              showHistoryText(draft);
              return;
            }
            if (e.key === "Escape" && !mention && historyIndexRef.current < 0) {
              const appState = useApp.getState();
              if (appState.busy || appState.compacting) {
                e.preventDefault();
                void appState.stopAgent();
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !isComposingEvent(e)) {
              e.preventDefault();
              void handleSend();
            }
          }}
        />

        <div className="composer-chips composer-toolbar-stack">
          <div className="composer-row composer-row-run">
            <div className="composer-chip-group composer-run-left">
              <ChipSelect<AgentMode>
                value={mode}
                options={modeOptions}
                onSelect={(next) => void setAgentMode(next)}
                icon={MODE_ICONS[mode]}
                label={modeMeta[mode].label}
                indicator={
                  mode !== "build" ? (
                    <span className="composer-chip-lock" aria-hidden="true">
                      <IconLock size={11} />
                    </span>
                  ) : undefined
                }
                title={t("composer.modeTitle", { label: modeMeta[mode].label, hint: modeMeta[mode].hint, suffix: modeSuffix })}
                ariaLabel={t("composer.modeAria", { label: modeMeta[mode].label, suffix: mode !== "build" ? t("composer.editsOff") : "" })}
                buttonClassName={`composer-chip composer-chip-mode ${mode === "plan" ? "is-active" : ""}`}
                menuLabel={t("composer.modeMenuLabel")}
                disabled={disabled}
              />
              <ChipSelect<AgentChoice>
                value={swarmModeActive ? "swarm" : "sole"}
                options={agentOptions}
                onSelect={(next) => void setSwarmMode(next === "swarm")}
                icon={swarmModeActive ? <IconSitemap size={14} /> : <IconUser size={14} />}
                label={swarmModeActive ? t("composer.swarm") : t("composer.sole")}
                title={
                  (swarmModeActive ? t("composer.agentSwarmTitle") : t("composer.agentSoleTitle")) +
                  (compacting ? t("composer.appliesAfterCompactionSentence") : "")
                }
                ariaLabel={t("composer.agentAria", {
                  label: swarmModeActive ? t("composer.swarm") : t("composer.soleAgent"),
                })}
                buttonClassName={`composer-chip composer-chip-agent ${swarmModeActive ? "is-active" : ""}`}
                menuLabel={t("composer.agentMenuLabel")}
                disabled={disabled}
              />
              <ChipSelect<PermissionMode>
                value={permissionMode}
                options={permissionOptions}
                onSelect={(next) => setPermissionMode(next)}
                icon={PERMISSION_MODE_ICONS[permissionMode]}
                label={permissionMeta.label}
                title={
                  permissionsAvailable
                    ? t("composer.permissionsChipTitle", { label: permissionMeta.label, hint: permissionMeta.hint })
                    : t("composer.permissionsUnavailable")
                }
                ariaLabel={t("composer.permissionsAria", { label: permissionMeta.label })}
                buttonClassName={`composer-chip composer-chip-permissions ${permissionMode === "never-ask" ? "is-warn" : ""}`}
                menuLabel={t("composer.permissions")}
                disabled={disabled || !permissionsAvailable}
              />
            </div>
            <div className="composer-chip-group composer-run-right">
              <button
                type="button"
                className="composer-chip composer-chip-model"
                onClick={() => setModal({ kind: "model" })}
                title={model ? t("composer.switchModelTitle", { model: `${model.provider}/${model.id}` }) + (compacting ? t("composer.appliesAfterCompaction") : "") : t("composer.switchModel")}
                disabled={disabled}
              >
                <IconCpu size={14} />
                <span className="composer-chip-value">{model?.id || t("composer.noModel")}</span>
                <IconChevronDown size={12} />
              </button>
              <button
                type="button"
                className="composer-chip composer-chip-thinking"
                onClick={() => setModal({ kind: "thinking" })}
                title={t("composer.reasoningLevel", { level: thinkingLabel }) + (compacting ? t("composer.appliesAfterCompaction") : "")}
                aria-label={t("composer.reasoningLevel", { level: thinkingLabel })}
                disabled={disabled}
              >
                <IconBolt size={14} />
                <span className="composer-chip-value">{thinkingLabel}</span>
                <IconChevronDown size={12} />
              </button>
              <button
                type="button"
                className="composer-chip composer-chip-view-plan composer-chip-icon-only is-ghost"
                onClick={() => setModal({ kind: "plan" })}
                title={t("composer.viewPlanTitle")}
                aria-label={t("composer.viewPlan")}
                disabled={disabled}
              >
                <IconEye size={15} />
              </button>
            </div>
          </div>

          <div className="composer-row composer-row-session">
            <div className="composer-chip-group composer-session-left">
              <input
                ref={fileInputRef}
                className="composer-file-input"
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files?.length) void addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className="composer-icon-btn composer-attach-btn"
                onClick={() => fileInputRef.current?.click()}
                title={t("composer.attachTitle")}
                aria-label={t("composer.attach")}
                disabled={disabled}
              >
                <IconPaperclip size={16} />
              </button>
              <button
                type="button"
                className="composer-icon-btn composer-visual-btn"
                onClick={() => setModal({ kind: "visualCapture" })}
                title={t("visual.open")}
                aria-label={t("visual.open")}
              >
                <IconCamera size={16} />
              </button>
              <button
                type="button"
                className={`composer-icon-btn composer-voice-btn ${voiceState === "recording" ? "is-recording" : voiceState === "transcribing" ? "is-busy" : ""}`.trim()}
                onClick={() => {
                  if (voiceStateRef.current === "recording") void stopVoiceAndTranscribe();
                  else if (voiceStateRef.current === "idle") void startVoice();
                }}
                title={voiceState === "recording" ? t("voice.mic.stop") : t("voice.mic.start")}
                aria-label={voiceState === "recording" ? t("voice.mic.stop") : t("voice.mic.start")}
                aria-pressed={voiceState === "recording"}
                disabled={disabled && voiceStateRef.current !== "recording"}
              >
                {voiceState === "transcribing" ? <Spinner size={15} /> : <IconMicrophone size={16} />}
              </button>
              <ComposerContextMenu disabled={disabled} />
            </div>
            <button
              type="button"
              className={`composer-chip composer-chip-context ${compacting ? "is-compacting" : ""}`}
              onClick={() => setModal({ kind: "context" })}
              title={t("composer.contextOpen")}
              aria-label={compacting ? t("contextRing.compactingAria") : t("composer.contextUsage")}
              aria-busy={compacting || undefined}
              disabled={disabled}
            >
              <ContextRing compact compacting={compacting} />
              <ContextMeterBar compacting={compacting} />
            </button>
            <div className="composer-chip-group composer-tools-right">
              <button
                type="button"
                className={`composer-chip composer-chip-icon-only composer-chip-compact ${compacting ? "is-compacting" : ""}`.trim()}
                onClick={() => void compactSession()}
                title={
                  compacting
                    ? t("contextRing.compactingNote")
                    : busy
                      ? t("composer.compactContextBusy")
                      : t("composer.compactContextTitle")
                }
                aria-label={compacting ? t("contextRing.compactingAria") : t("composer.compactContext")}
                aria-busy={compacting || undefined}
                disabled={disabled || compacting || busy}
              >
                {compacting ? <Spinner size={14} /> : <IconRotateClockwise size={15} />}
              </button>
              <button
                type="button"
                className="composer-chip composer-chip-icon-only composer-chip-reload"
                onClick={() => void reloadApp()}
                title={t("app.reload")}
                aria-label={t("app.reload")}
              >
                <IconRefresh size={15} />
              </button>
              <MoreMenu
                placement="up"
                buttonClassName="composer-chip composer-chip-icon composer-chip-icon-only"
                buttonTitle={compacting ? t("composer.compactingEllipsis") : t("composer.moreActions")}
                ariaLabel={t("composer.moreActions")}
                disabled={disabled}
              />
              {busy && (
                <button
                  type="button"
                  className="composer-mode-toggle"
                  onClick={() => setQueueMode(queueMode === "steer" ? "followUp" : "steer")}
                  title={t("composer.queueToggleTitle")}
                  disabled={disabled}
                >
                  {queueMode === "steer" ? t("composer.steer") : t("composer.followUp")}
                </button>
              )}
              {(busy || compacting) && (
                <button
                  type="button"
                  className="composer-stop-btn"
                  onClick={() => void stopAgent()}
                  title={compacting && !busy ? t("composer.stopCompactionTitle") : `${t("composer.stop")} (Esc)`}
                  aria-label={compacting && !busy ? t("composer.stopCompaction") : t("composer.stop")}
                >
                  <IconPlayerStop size={15} />
                </button>
              )}
              <button
                type="button"
                className="composer-send-btn"
                onClick={() => void handleSend()}
                disabled={disabled || composerBusySending || (!text.trim() && attachments.length === 0)}
                title={compacting ? t("composer.queueMessageTitle") : busy ? (queueMode === "steer" ? t("composer.steerRunTitle") : t("composer.queueFollowUpTitle")) : t("composer.sendTitle")}
                aria-label={sendLabel}
              >
                {composerBusySending ? <Spinner size={16} /> : <IconArrowUp size={16} />}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

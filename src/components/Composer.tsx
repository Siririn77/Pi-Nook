import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowUp,
  IconCommand,
  IconLoader2,
  IconPhoto,
  IconPlayerStop,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";

interface Attachment {
  id: string;
  data: string;
  mimeType: string;
  preview: string;
  name: string;
}

let attachCounter = 1;

async function fileToAttachment(file: File): Promise<Attachment | null> {
  if (!file.type.startsWith("image/")) return null;
  if (file.size > 12 * 1024 * 1024) return null;
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const comma = dataUrl.indexOf(",");
  const meta = dataUrl.slice(0, comma);
  const mimeType = /data:([^;]+);/.exec(meta)?.[1] || file.type || "image/png";
  const data = dataUrl.slice(comma + 1);
  return {
    id: `att-${attachCounter++}`,
    data,
    mimeType,
    preview: dataUrl,
    name: file.name || "pasted-image",
  };
}

export function Composer() {
  const busy = useApp((s) => s.busy);
  const queues = useApp((s) => s.queues);
  const queueMode = useApp((s) => s.queueMode);
  const setQueueMode = useApp((s) => s.setQueueMode);
  const sendPrompt = useApp((s) => s.sendPrompt);
  const stopAgent = useApp((s) => s.stopAgent);
  const commands = useApp((s) => s.commands);
  const composerPatch = useApp((s) => s.composerPatch);
  const rpcStatus = useApp((s) => s.rpcStatus);
  const planState = useApp((s) => s.planState);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const composerBusySending = useApp((s) => s.composerBusySending);

  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previousSessionRef = useRef<string | null>(activeSessionPath);
  const patchSeqRef = useRef(0);

  useEffect(() => {
    if (composerPatch && composerPatch.seq !== patchSeqRef.current) {
      patchSeqRef.current = composerPatch.seq;
      setText(composerPatch.text);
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
    if (previousSessionRef.current !== activeSessionPath) {
      previousSessionRef.current = activeSessionPath;
      setText("");
      setAttachments([]);
    }
  }, [activeSessionPath]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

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

  const addFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    const next: Attachment[] = [];
    for (const file of list) {
      const att = await fileToAttachment(file);
      if (att) next.push(att);
    }
    if (next.length) {
      setAttachments((prev) => [...prev, ...next].slice(0, 6));
    } else if (list.length) {
      useApp.getState().pushToast("Only images can be attached", "warning");
    }
  };

  const handleSend = async () => {
    if (composerBusySending || rpcStatus !== "ready") return;
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;
    const images = attachments.map((att) => ({ type: "image" as const, data: att.data, mimeType: att.mimeType }));
    const ok = await sendPrompt(trimmed, images);
    if (ok) {
      setText("");
      setAttachments([]);
    }
  };

  const disabled = rpcStatus !== "ready";

  return (
    <div className="composer-wrap">
      {(queues.steering.length > 0 || queues.followUp.length > 0) && (
        <div className="queue-bar">
          {queues.steering.length > 0 && (
            <div className="queue-group">
              <span className="queue-label">Steering</span>
              {queues.steering.map((item, idx) => (
                <span key={idx} className="queue-chip" title={item}>
                  {item}
                </span>
              ))}
            </div>
          )}
          {queues.followUp.length > 0 && (
            <div className="queue-group">
              <span className="queue-label">Follow-up</span>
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
        className={`composer ${focused ? "is-focused" : ""} ${dragOver ? "is-drag" : ""} ${disabled ? "is-disabled" : ""}`}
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
        {slashMatches.length > 0 && (
          <div className="slash-popover">
            <div className="slash-popover-head">Commands</div>
            {slashMatches.map((cmd) => (
              <button
                key={cmd.name}
                className="slash-item"
                type="button"
                onClick={() => {
                  setText(`/${cmd.name} `);
                  textareaRef.current?.focus();
                }}
              >
                <span className="slash-name">/{cmd.name}</span>
                {cmd.description && <span className="slash-desc">{cmd.description}</span>}
              </button>
            ))}
          </div>
        )}

        {attachments.length > 0 && (
          <div className="composer-attachments">
            {attachments.map((att) => (
              <div key={att.id} className="attachment-chip" title={att.name}>
                <img src={att.preview} alt={att.name} />
                <button
                  type="button"
                  className="attachment-remove"
                  onClick={() => setAttachments((prev) => prev.filter((item) => item.id !== att.id))}
                  aria-label="Remove attachment"
                >
                  <IconX size={11} />
                </button>
              </div>
            ))}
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
            disabled
              ? "Pi is not connected…"
              : busy
                ? queueMode === "steer"
                  ? "Steer the current run…"
                  : "Queue a follow-up…"
                : "Ask anything…"
          }
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onPaste={(e) => {
            const files = e.clipboardData?.files;
            if (files?.length) {
              const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
              if (images.length) {
                e.preventDefault();
                void addFiles(images);
              }
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleSend();
            }
          }}
        />

        <div className="composer-toolbar">
          <div className="composer-tools-left">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files?.length) void addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="composer-icon-btn"
              onClick={() => fileInputRef.current?.click()}
              title="Attach image"
              disabled={disabled}
            >
              <IconPhoto size={17} />
            </button>
            <button
              type="button"
              className="composer-icon-btn"
              onClick={() => {
                if (!text.startsWith("/")) setText(`/${text}`);
                textareaRef.current?.focus();
              }}
              title="Slash commands"
              disabled={disabled}
            >
              <IconCommand size={17} />
            </button>
            {planState.active && (
              <span className="composer-plan-badge" title="Plan mode is active — research only">
                Plan mode · research only
              </span>
            )}
          </div>
          <div className="composer-tools-right">
            {busy && (
              <button
                type="button"
                className="composer-mode-toggle"
                onClick={() => setQueueMode(queueMode === "steer" ? "followUp" : "steer")}
                title="Toggle how the next message is queued"
              >
                {queueMode === "steer" ? "Steer" : "Follow-up"}
              </button>
            )}
            {busy && (
              <button
                type="button"
                className="composer-stop-btn"
                onClick={() => void stopAgent()}
                title="Stop (Esc)"
              >
                <IconPlayerStop size={15} />
                <span>Stop</span>
              </button>
            )}
            <button
              type="button"
              className="composer-send-btn"
              onClick={() => void handleSend()}
              disabled={disabled || composerBusySending || (!text.trim() && attachments.length === 0)}
              title={busy ? (queueMode === "steer" ? "Steer run" : "Queue follow-up") : "Send (Enter)"}
            >
              {composerBusySending ? (
                <IconLoader2 size={17} className="spin" />
              ) : busy ? (
                <IconArrowUp size={17} />
              ) : (
                <IconArrowUp size={18} />
              )}
            </button>
          </div>
        </div>
      </div>
      <div className="composer-hint">
        <span>Enter send · Shift+Enter newline · / commands</span>
        <span className="composer-hint-right">
          {busy ? "Working — type to steer or queue" : "All changes are saved to the pi session"}
        </span>
      </div>
    </div>
  );
}

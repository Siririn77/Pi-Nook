import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowUp,
  IconBolt,
  IconBrain,
  IconChevronDown,
  IconCommand,
  IconCpu,
  IconFolder,
  IconGitBranch,
  IconListCheck,
  IconMap,
  IconEye,
  IconPhoto,
  IconPlayerStop,
  IconRotateClockwise,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { basenameOf } from "../lib/format";
import { ContextRing } from "./ContextRing";
import { MoreMenu } from "./MoreMenu";
import { Spinner } from "./Spinner";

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
  const compacting = useApp((s) => s.compacting);
  const queuedPrompts = useApp((s) => s.queuedPrompts);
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
  const todoItems = useApp((s) => s.todoItems);
  const model = useApp((s) => s.model);
  const thinkingLevel = useApp((s) => s.thinkingLevel);
  const cwd = useApp((s) => s.cwd);
  const gitInfo = useApp((s) => s.gitInfo);
  const setModal = useApp((s) => s.setModal);
  const togglePlanMode = useApp((s) => s.togglePlanMode);
  const chooseWorkspace = useApp((s) => s.chooseWorkspace);
  const compactSession = useApp((s) => s.compactSession);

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

  const todoDone = todoItems.filter((item) => item.status === "done").length;
  const workspaceName = basenameOf(cwd);
  const gitBranch = gitInfo?.isRepo ? (gitInfo.detached ? "HEAD" : gitInfo.branch) : "Git";
  const gitDirty = Boolean(gitInfo?.isRepo && gitInfo.changedCount > 0);
  const gitTitle = gitInfo?.isRepo
    ? `Git · ${gitBranch}${gitDirty ? ` · ${gitInfo.changedCount} changed file${gitInfo.changedCount === 1 ? "" : "s"}` : " · working tree clean"}`
    : "Open git repository";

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
  const sendLabel = composerBusySending
    ? "Sending"
    : compacting
      ? "Queue"
      : busy
        ? queueMode === "steer"
          ? "Steer"
          : "Queue"
        : "Send";

  return (
    <div className="composer-wrap">
      {(queuedPrompts.length > 0 || queues.steering.length > 0 || queues.followUp.length > 0) && (
        <div className="queue-bar">
          {queuedPrompts.length > 0 && (
            <div className="queue-group queue-group-queued">
              <span className="queue-label">Queued</span>
              {queuedPrompts.map((item, idx) => (
                <span key={idx} className="queue-chip" title={item.text || "Image attachment"}>
                  {item.text || "Image attachment"}
                </span>
              ))}
            </div>
          )}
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
                  disabled={disabled}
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
              : compacting
                ? "Compacting context… type to queue"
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

        <div className="composer-chips">
          <div className="composer-chip-group">
            <button
              type="button"
              className="composer-chip composer-chip-workspace is-ghost"
              onClick={() => void chooseWorkspace()}
              title={`Change workspace · ${cwd}`}
              disabled={disabled}
            >
              <IconFolder size={14} />
              <span className="composer-chip-label">{workspaceName}</span>
            </button>
            <button
              type="button"
              className={`composer-chip composer-chip-git is-ghost ${gitDirty ? "is-dirty" : ""}`}
              onClick={() => setModal({ kind: "git" })}
              title={gitTitle}
              disabled={disabled}
            >
              <IconGitBranch size={14} />
              <span className="composer-chip-label">{gitBranch}</span>
              {gitDirty && <span className="composer-chip-count">{gitInfo?.changedCount}</span>}
            </button>
            <button
              type="button"
              className="composer-chip composer-chip-context is-ghost"
              onClick={() => setModal({ kind: "context" })}
              title="Context usage · open context (Ctrl+4)"
              aria-label="Context usage"
              disabled={disabled}
            >
              <ContextRing compact />
            </button>
            <button
              type="button"
              className="composer-chip composer-chip-todo is-ghost"
              onClick={() => setModal({ kind: "todo" })}
              title="Open todo list (F2 / Ctrl+2)"
              disabled={disabled}
            >
              <IconListCheck size={14} />
              <span className="composer-chip-label">
                {todoItems.length > 0 ? `Todo ${todoDone}/${todoItems.length}` : "Todo"}
              </span>
            </button>
            <button
              type="button"
              className="composer-chip composer-chip-memory is-ghost"
              onClick={() => setModal({ kind: "memory" })}
              title="Open memory (Ctrl+3)"
              disabled={disabled}
            >
              <IconBrain size={14} />
              <span className="composer-chip-label">Memory</span>
            </button>
          </div>

          <span className="composer-chip-divider" aria-hidden="true" />

          <div className="composer-chip-group">
            <button
              type="button"
              className={`composer-chip composer-chip-plan ${planState.active ? "is-active" : ""}`}
              onClick={() => void togglePlanMode()}
              title={
                planState.active
                  ? "Plan mode is on — plan first, edit/write are off the table. Click to turn it off."
                  : "Turn on plan mode: plan first, edit/write off the table until you exit."
              }
              disabled={disabled}
            >
              <IconMap size={14} />
              <span className="composer-chip-label">Plan mode</span>
            </button>
            <button
              type="button"
              className="composer-chip composer-chip-view-plan"
              onClick={() => setModal({ kind: "plan" })}
              title="View plan (F4 / Ctrl+1)"
              disabled={disabled}
            >
              <IconEye size={14} />
              <span className="composer-chip-label">View plan</span>
            </button>
          </div>

          <span className="composer-chip-divider" aria-hidden="true" />

          <div className="composer-chip-group">
            <button
              type="button"
              className="composer-chip composer-chip-model is-ghost"
              onClick={() => setModal({ kind: "model" })}
              title={model ? `Switch model · ${model.provider}/${model.id}` : "Switch model"}
              disabled={disabled}
            >
              <IconCpu size={14} />
              <span className="composer-chip-value">{model?.id || "No model"}</span>
              <IconChevronDown size={12} />
            </button>
            <button
              type="button"
              className="composer-chip composer-chip-thinking is-ghost"
              onClick={() => setModal({ kind: "thinking" })}
              title="Reasoning level"
              disabled={disabled}
            >
              <IconBolt size={14} />
              <span className="composer-chip-value">{thinkingLevel}</span>
              <IconChevronDown size={12} />
            </button>
          </div>

          <span className="composer-chip-divider" aria-hidden="true" />

          <div className="composer-chip-group">
            <button
              type="button"
              className={`composer-chip composer-chip-compact ${compacting ? "is-compacting" : ""}`}
              onClick={() => void compactSession()}
              title={
                compacting
                  ? "Compacting context — new messages go to the queue"
                  : "Compact context — summarize older messages to free context"
              }
              disabled={disabled || compacting}
              aria-busy={compacting}
            >
              <IconRotateClockwise size={14} className={compacting ? "spin" : undefined} />
              <span className="composer-chip-label">{compacting ? "Compacting…" : "Compact context"}</span>
            </button>
            <MoreMenu
              placement="up"
              buttonClassName="composer-chip composer-chip-icon is-ghost"
              buttonTitle={compacting ? "Compacting context…" : "More actions"}
              ariaLabel="More actions"
              disabled={disabled}
            />
          </div>
        </div>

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
              <span className="composer-plan-badge" title="Plan mode is active — plan first, edit/write are off the table">
                Plan mode · edits off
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
                disabled={disabled}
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
              title={compacting ? "Queue message" : busy ? (queueMode === "steer" ? "Steer run" : "Queue follow-up") : "Send (Enter)"}
              aria-label={sendLabel}
            >
              {composerBusySending ? (
                <Spinner size={16} />
              ) : (
                <IconArrowUp size={16} />
              )}
              <span>{sendLabel}</span>
            </button>
          </div>
        </div>
      </div>
      <div className="composer-hint">
        <span className="composer-hint-left">
          {compacting ? (
            <span>Compacting context — new messages go to the queue</span>
          ) : (
            <>
              <kbd>Enter</kbd>
              <span>Send</span>
              <span className="hint-sep">·</span>
              <kbd>Shift</kbd>
              <span>+</span>
              <kbd>Enter</kbd>
              <span>Newline</span>
              <span className="hint-sep">·</span>
              <kbd>/</kbd>
              <span>Commands</span>
            </>
          )}
        </span>
        <span className={`composer-hint-right ${compacting ? "is-compacting" : ""}`}>
          {compacting ? "Compacting context…" : busy ? "Working — type to steer or queue" : "All changes are saved to the pi session"}
        </span>
      </div>
    </div>
  );
}

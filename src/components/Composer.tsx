import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowUp,
  IconBolt,
  IconBrain,
  IconChevronDown,
  IconCommand,
  IconCpu,
  IconFile,
  IconFileText,
  IconFolder,
  IconGitBranch,
  IconHammer,
  IconListCheck,
  IconMap,
  IconMessageCircleQuestion,
  IconEye,
  IconPaperclip,
  IconPlayerStop,
  IconRotateClockwise,
  IconSitemap,
  IconUser,
  IconX,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import type { AgentMode, PromptAttachment, PromptImageAttachment } from "../types";
import { basenameOf, formatBytes } from "../lib/format";
import {
  MAX_ATTACHMENTS,
  MAX_TEXT_TOTAL_CHARS,
  attachmentFromWorkspaceRead,
  extractMentionTokens,
  filterWorkspaceFiles,
  findMentionContext,
  formatMentionText,
  readBrowserFileAsAttachment,
  type MentionContext,
} from "../lib/attachments";
import { ContextRing } from "./ContextRing";
import { ChipSelect, type ChipSelectOption } from "./ChipSelect";
import { MoreMenu } from "./MoreMenu";
import { NookCompanion } from "./NookCompanion";
import { Spinner } from "./Spinner";

type ComposerAttachment = PromptImageAttachment | PromptAttachment;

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

function queuedLabel(item: { text: string; files?: PromptAttachment[] }): string {
  if (item.text) return item.text;
  if (item.files && item.files.length > 0) return item.files.map((file) => file.name).join(", ");
  return "Image attachment";
}

type AgentChoice = "sole" | "swarm";

const MODE_META: Record<AgentMode, { label: string; description: string; hint: string }> = {
  ask: {
    label: "Ask",
    description: "Ask questions and inspect — no edits",
    hint: "answer and inspect; edit/write and the plan tool are off the table",
  },
  plan: {
    label: "Plan",
    description: "Research and publish a plan first — no edits",
    hint: "plan first; edit/write are off the table",
  },
  build: {
    label: "Build",
    description: "Full access — edit, write, run and verify",
    hint: "full access to edit, write and run tools",
  },
};

const MODE_ICONS: Record<AgentMode, React.ReactNode> = {
  ask: <IconMessageCircleQuestion size={14} />,
  plan: <IconMap size={14} />,
  build: <IconHammer size={14} />,
};

const MODE_OPTIONS: ChipSelectOption<AgentMode>[] = [
  { value: "ask", label: "Ask", description: MODE_META.ask.description, icon: <IconMessageCircleQuestion size={15} /> },
  { value: "plan", label: "Plan", description: MODE_META.plan.description, icon: <IconMap size={15} /> },
  { value: "build", label: "Build", description: MODE_META.build.description, icon: <IconHammer size={15} /> },
];

const AGENT_OPTIONS: ChipSelectOption<AgentChoice>[] = [
  { value: "sole", label: "Sole Agent", description: "One agent handles everything — no delegation", icon: <IconUser size={15} /> },
  { value: "swarm", label: "Swarm", description: "Delegate independent work to isolated subagents", icon: <IconSitemap size={15} /> },
];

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
  const setAgentMode = useApp((s) => s.setAgentMode);
  const swarmModeActive = useApp((s) => s.swarmModeActive);
  const setSwarmMode = useApp((s) => s.setSwarmMode);
  const chooseWorkspace = useApp((s) => s.chooseWorkspace);
  const compactSession = useApp((s) => s.compactSession);

  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const [mention, setMention] = useState<MentionContext | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previousSessionRef = useRef<string | null>(activeSessionPath);
  const patchSeqRef = useRef(0);
  const sendingRef = useRef(false);
  const filesCacheRef = useRef<{ cwd: string; at: number; files: string[] }>({ cwd: "", at: 0, files: [] });
  const listEpochRef = useRef(0);

  useEffect(() => {
    if (composerPatch && composerPatch.seq !== patchSeqRef.current) {
      patchSeqRef.current = composerPatch.seq;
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
    if (previousSessionRef.current !== activeSessionPath) {
      previousSessionRef.current = activeSessionPath;
      setText("");
      setAttachments([]);
      setMention(null);
      setMentionIndex(0);
    }
  }, [activeSessionPath]);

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
    return filterWorkspaceFiles(workspaceFiles, mention.query, 12);
  }, [mention, workspaceFiles]);

  const activeMentionIndex = mentionMatches.length > 0 ? Math.min(mentionIndex, mentionMatches.length - 1) : 0;

  const todoDone = todoItems.filter((item) => item.status === "done").length;
  const mode: AgentMode = planState.mode || (planState.active ? "plan" : "build");
  const workspaceName = basenameOf(cwd);
  const gitBranch = gitInfo?.isRepo ? (gitInfo.detached ? "HEAD" : gitInfo.branch) : "Git";
  const gitDirty = Boolean(gitInfo?.isRepo && gitInfo.changedCount > 0);
  const gitTitle = gitInfo?.isRepo
    ? `Git · ${gitBranch}${gitDirty ? ` · ${gitInfo.changedCount} changed file${gitInfo.changedCount === 1 ? "" : "s"}` : " · working tree clean"}`
    : "Open git repository";

  const syncMention = (value: string, caret: number) => {
    const next = findMentionContext(value, caret);
    setMention(next);
    if (!next) setMentionIndex(0);
  };

  const addFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    const available = MAX_ATTACHMENTS - attachments.length;
    if (available <= 0) {
      useApp.getState().pushToast(`Up to ${MAX_ATTACHMENTS} attachments`, "warning");
      return;
    }
    const next: ComposerAttachment[] = [];
    const errors: string[] = [];
    for (const file of list) {
      if (next.length >= available) {
        useApp.getState().pushToast(`Up to ${MAX_ATTACHMENTS} attachments`, "warning");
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
    if (errors.length > 3) useApp.getState().pushToast(`${errors.length - 3} more file(s) could not be attached`, "warning");
    if (next.length > 0) {
      setAttachments((prev) => {
        const combined = [...prev, ...next].slice(0, MAX_ATTACHMENTS);
        const filesOnly = combined.filter((item): item is PromptAttachment => item.kind !== "image");
        const budgeted = clampTextBudget(filesOnly);
        let fileIndex = 0;
        return combined.map((item) => (item.kind === "image" ? item : budgeted[fileIndex++]));
      });
    }
  };

  const chooseMention = (filePath: string) => {
    if (!mention) return;
    const insert = `${formatMentionText(filePath)} `;
    const next = `${text.slice(0, mention.start)}${insert}${text.slice(mention.end)}`;
    setText(next);
    setMention(null);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.length, next.length);
    });
  };

  const handleSend = async () => {
    if (composerBusySending || rpcStatus !== "ready" || sendingRef.current) return;
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;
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
        if (total >= MAX_ATTACHMENTS) {
          useApp.getState().pushToast(`Up to ${MAX_ATTACHMENTS} attachments — @${token} skipped`, "warning");
          break;
        }
        const already =
          files.some((file) => file.relativePath === token || file.path === token || file.name === token) ||
          attachments.some((att) => att.kind === "image" && att.name === token);
        if (already) continue;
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
          useApp.getState().pushToast(`Could not attach @${token}: ${message}`, "warning");
        }
      }

      const budgeted = clampTextBudget(files);
      const ok = await sendPrompt(trimmed, images.length > 0 ? images : undefined, budgeted.length > 0 ? budgeted : undefined);
      if (ok) {
        setText("");
        setAttachments([]);
        setMention(null);
        setMentionIndex(0);
      }
    } finally {
      sendingRef.current = false;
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
      <NookCompanion />
      {(queuedPrompts.length > 0 || queues.steering.length > 0 || queues.followUp.length > 0) && (
        <div className="queue-bar">
          {queuedPrompts.length > 0 && (
            <div className="queue-group queue-group-queued">
              <span className="queue-label">Queued</span>
              {queuedPrompts.map((item, idx) => (
                <span key={idx} className="queue-chip" title={queuedLabel(item)}>
                  {queuedLabel(item)}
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

        {mention && (
          <div className="mention-popover" role="listbox" aria-label="Workspace files">
            <div className="mention-popover-head">Workspace files</div>
            {filesLoading && workspaceFiles.length === 0 ? (
              <div className="mention-empty">Loading files…</div>
            ) : mentionMatches.length === 0 ? (
              <div className="mention-empty">No matching files</div>
            ) : (
              mentionMatches.map((file, idx) => {
                const slash = file.lastIndexOf("/");
                const base = slash >= 0 ? file.slice(slash + 1) : file;
                const dir = slash >= 0 ? file.slice(0, slash + 1) : "";
                return (
                  <button
                    key={file}
                    type="button"
                    role="option"
                    aria-selected={idx === activeMentionIndex}
                    className={`mention-item ${idx === activeMentionIndex ? "is-active" : ""}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setMentionIndex(idx)}
                    onClick={() => chooseMention(file)}
                    title={file}
                  >
                    <IconFile size={14} />
                    <span className="mention-item-path">
                      {dir && <span className="mention-item-dir">{dir}</span>}
                      <span className="mention-item-name">{base}</span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}

        {attachments.length > 0 && (
          <div className="composer-attachments">
            {attachments.map((att) =>
              att.kind === "image" ? (
                <div key={att.id} className="attachment-chip" title={`${att.name} · image`}>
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
              ) : (
                <div
                  key={att.id}
                  className="attachment-chip attachment-chip-file"
                  title={`${att.name} · ${att.kind === "text" ? "text" : "file"} · ${formatBytes(att.size)}`}
                >
                  <IconFileText size={15} />
                  <span className="attachment-file-name">{att.name}</span>
                  {att.truncated && <span className="attachment-file-tag">truncated</span>}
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
              ),
            )}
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
                  : "Ask anything… (@ files, / commands)"
          }
          onChange={(e) => {
            const value = e.target.value;
            setText(value);
            syncMention(value, e.target.selectionStart ?? value.length);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            setMention(null);
          }}
          onClick={(e) => {
            const el = e.currentTarget;
            syncMention(el.value, el.selectionStart ?? el.value.length);
          }}
          onSelect={(e) => {
            const el = e.currentTarget;
            if (document.activeElement !== el) return;
            if (el.selectionStart === el.selectionEnd) syncMention(el.value, el.selectionStart ?? 0);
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
              if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (mentionMatches.length > 0) chooseMention(mentionMatches[activeMentionIndex]);
                else setMention(null);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMention(null);
                return;
              }
            }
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
            <ChipSelect<AgentMode>
              value={mode}
              options={MODE_OPTIONS}
              onSelect={(next) => void setAgentMode(next)}
              icon={MODE_ICONS[mode]}
              label={MODE_META[mode].label}
              title={`Mode · ${MODE_META[mode].label}: ${MODE_META[mode].hint}`}
              ariaLabel={`Mode: ${MODE_META[mode].label}`}
              buttonClassName={`composer-chip composer-chip-mode is-ghost ${mode === "plan" ? "is-active" : ""}`}
              menuLabel="Mode"
              disabled={disabled}
            />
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
            <ChipSelect<AgentChoice>
              value={swarmModeActive ? "swarm" : "sole"}
              options={AGENT_OPTIONS}
              onSelect={(next) => void setSwarmMode(next === "swarm")}
              icon={swarmModeActive ? <IconSitemap size={14} /> : <IconUser size={14} />}
              label={swarmModeActive ? "Swarm" : "Sole Agent"}
              title={
                swarmModeActive
                  ? "Agent · Swarm: the agent delegates independent work to isolated subagents. Click to switch."
                  : "Agent · Sole Agent: one agent handles everything without delegation. Click to switch."
              }
              ariaLabel={`Agent: ${swarmModeActive ? "Swarm" : "Sole Agent"}`}
              buttonClassName={`composer-chip composer-chip-agent is-ghost ${swarmModeActive ? "is-active" : ""}`}
              menuLabel="Agent"
              disabled={disabled}
            />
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
              title="Attach files (images, text, any file — max 8)"
              disabled={disabled}
            >
              <IconPaperclip size={17} />
            </button>
            <button
              type="button"
              className="composer-icon-btn"
              onClick={() => {
                if (!text.startsWith("/")) setText(`/${text}`);
                setMention(null);
                textareaRef.current?.focus();
              }}
              title="Slash commands"
              disabled={disabled}
            >
              <IconCommand size={17} />
            </button>
            {mode !== "build" && (
              <span
                className={`composer-plan-badge ${mode === "ask" ? "is-ask" : ""}`}
                title={
                  mode === "ask"
                    ? "Ask mode is active — answer and inspect, edit/write are off the table"
                    : "Plan mode is active — plan first, edit/write are off the table"
                }
              >
                {mode === "ask" ? "Ask mode · edits off" : "Plan mode · edits off"}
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
              <span className="hint-sep">·</span>
              <kbd>@</kbd>
              <span>Files</span>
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

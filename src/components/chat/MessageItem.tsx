import React, { useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  IconAlertTriangle,
  IconArrowsMinimize,
  IconArrowBackUp,
  IconCheck,
  IconChevronRight,
  IconCopy,
  IconFileText,
  IconHistory,
  IconPencil,
  IconPhoto,
  IconRefresh,
  IconTerminal2,
} from "@tabler/icons-react";
import type { ToolExecution, UIMessage } from "../../types";
import { contentImages, contentTextBlocks, contentToText } from "../../lib/messages";
import { isImagePath, parsePromptAttachments } from "../../lib/attachments";
import { isComposingEvent } from "../../lib/keyboard";
import { MarkdownImage } from "../MarkdownImage";
import { Markdown } from "./Markdown";
import { PacedMarkdown } from "./PacedMarkdown";
import { ThinkingBlock } from "./ThinkingBlock";
import { TodoGroupCard, ToolCard } from "./ToolCard";
import { ModalShell } from "../ModalShell";
import { FileAttachmentCard } from "../FileAttachmentCard";

interface MessageItemProps {
  message: UIMessage;
  toolResults: Record<string, UIMessage>;
  toolExec: Record<string, ToolExecution>;
  onOpenPlan: () => void;
  ordinal?: number;
  actionsDisabledReason?: string | null;
  runActive?: boolean;
  liveTurn?: boolean;
  onEditMessage?: (message: UIMessage, ordinalFromEnd: number) => Promise<boolean>;
  onRollbackMessage?: (message: UIMessage, ordinalFromEnd: number) => Promise<boolean>;
  onRetryMessage?: (message: UIMessage) => Promise<boolean>;
  onRestoreFiles?: (message: UIMessage) => void | Promise<void>;
  highlighted?: boolean;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="message-action-btn"
      title="Copy message"
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

function renderUserText(text: string): React.ReactNode {
  const nodes: React.ReactNode[] = [];
  const re = /(^|[\s(])@(?:"([^"\n]+)"|([^\s@<>]+))/g;
  let last = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const prefix = match[1] || "";
    const tokenStart = match.index + prefix.length;
    let raw = match[0].slice(prefix.length);
    let tokenName = match[2] || match[3] || "";
    let suffix = "";
    if (!match[2]) {
      const punctuation = /[.,;:!?]+$/.exec(tokenName);
      if (punctuation) {
        suffix = punctuation[0];
        tokenName = tokenName.slice(0, -suffix.length);
        raw = raw.slice(0, -suffix.length);
      }
    }
    if (tokenStart > last) nodes.push(text.slice(last, tokenStart));
    const image = isImagePath(tokenName);
    nodes.push(
      <span
        key={`mention-${key++}`}
        className={`user-mention-link ${image ? "is-image" : ""}`}
        title={`Referenced ${image ? "image" : "file"}: ${tokenName}`}
      >
        {image && <IconPhoto size={11} />}
        {raw}
      </span>,
    );
    if (suffix) nodes.push(suffix);
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes.length > 0 ? nodes : text;
}

function UserMessage({
  message,
  ordinal = 0,
  actionsDisabledReason = null,
  runActive = false,
  onEditMessage,
  onRollbackMessage,
  highlighted = false,
}: {
  message: UIMessage;
  ordinal?: number;
  actionsDisabledReason?: string | null;
  runActive?: boolean;
  onEditMessage?: (message: UIMessage, ordinalFromEnd: number) => Promise<boolean>;
  onRollbackMessage?: (message: UIMessage, ordinalFromEnd: number) => Promise<boolean>;
  highlighted?: boolean;
}) {
  const rawText = contentTextBlocks(message.content);
  const parsed = parsePromptAttachments(rawText);
  const text = parsed.text;
  const images = contentImages(message.content);
  const disabled = Boolean(actionsDisabledReason) || ordinal < 1;
  const disabledTitle = actionsDisabledReason || "Stop the current run to edit messages";
  return (
    <div
      className={`message-row message-user ${highlighted ? "is-recall-highlight" : ""}`}
      data-message-key={message.key}
    >
      <div className="user-bubble">
        {text && <div className="user-text">{renderUserText(text)}</div>}
        {parsed.attachments.length > 0 && (
          <div className="user-files">
            {parsed.attachments.map((att, idx) => (
              <span key={`${att.path}-${idx}`} className="user-file-chip" title={`${att.path} · ${att.mimeType}`}>
                <IconFileText size={13} />
                <span className="user-file-name">{att.name}</span>
                {att.truncated && <span className="user-file-note">truncated</span>}
              </span>
            ))}
          </div>
        )}
        {images.length > 0 && (
          <div className="user-images">
            {images.map((image, idx) => (
              <img key={idx} src={`data:${image.mimeType};base64,${image.data}`} alt="Attachment" />
            ))}
          </div>
        )}
        <div className="user-actions" role="group" aria-label="Message actions" data-message-actions="user">
          {ordinal > 0 && onEditMessage && (
            <button
              type="button"
              className="message-action-btn"
              disabled={disabled}
              title={disabled ? disabledTitle : runActive ? "Stop the current run and edit this message" : "Edit message"}
              aria-label="Edit message"
              onClick={() => void onEditMessage(message, ordinal)}
            >
              <IconPencil size={13} />
              <span>Edit</span>
            </button>
          )}
          {ordinal > 0 && onRollbackMessage && (
            <button
              type="button"
              className="message-action-btn"
              disabled={disabled}
              title={
                disabled
                  ? disabledTitle
                  : runActive
                    ? "Stop the current run and retract this message and later turns"
                    : "Retract this message and everything after it"
              }
              aria-label="Retract message"
              onClick={() => void onRollbackMessage(message, ordinal)}
            >
              <IconArrowBackUp size={13} />
              <span>Retract</span>
            </button>
          )}
          <CopyButton text={text || (parsed.attachments.length > 0 ? parsed.attachments.map((att) => att.path).join(", ") : "[image]")} />
        </div>
      </div>
    </div>
  );
}

function AssistantMessage({
  message,
  toolResults,
  toolExec,
  onOpenPlan,
  ordinal = 0,
  actionsDisabledReason = null,
  runActive = false,
  liveTurn = false,
  onRollbackMessage,
  onRetryMessage,
  onRestoreFiles,
  highlighted = false,
}: {
  message: UIMessage;
  toolResults: Record<string, UIMessage>;
  toolExec: Record<string, ToolExecution>;
  onOpenPlan: () => void;
  ordinal?: number;
  actionsDisabledReason?: string | null;
  runActive?: boolean;
  liveTurn?: boolean;
  onRollbackMessage?: (message: UIMessage, ordinalFromEnd: number) => Promise<boolean>;
  onRetryMessage?: (message: UIMessage) => Promise<boolean>;
  onRestoreFiles?: (message: UIMessage) => void | Promise<void>;
  highlighted?: boolean;
}) {
  const blocks = Array.isArray(message.content) ? message.content : [];
  const isError =
    message.stopReason === "error" ||
    (Boolean(message.errorMessage) && message.stopReason !== "aborted" && message.stopReason !== "length");
  const finalText = contentTextBlocks(message.content);
  const hasVisibleBlocks = blocks.length > 0;
  const canRestoreFiles = Boolean(
    onRestoreFiles &&
      blocks.some(
        (block: any) =>
          block &&
          block.type === "toolCall" &&
          (block.name === "edit" || block.name === "write" || block.name === "bash"),
      ),
  );
  const hasImageBlock = blocks.some((block: any) => block && block.type === "image");
  const hasFinalContent = Boolean(finalText || hasImageBlock);
  const stoppedOrError = message.stopReason === "aborted" || isError;
  const overlayActions = !hasFinalContent && canRestoreFiles;
  const renderedBlocks: React.ReactNode[] = [];
  const lastBlockIndex = blocks.length - 1;
  for (let idx = 0; idx < blocks.length; idx++) {
    const block = blocks[idx];
    if (!block || typeof block !== "object") continue;
    if (block.type === "thinking") {
      const active = Boolean(message.streaming) && !Boolean((block as any)._done) && idx === lastBlockIndex;
      renderedBlocks.push(
        <ThinkingBlock
          key={idx}
          thinking={String(block.thinking || "")}
          streaming={Boolean(message.streaming)}
          pace={active}
        />,
      );
      continue;
    }
    if (block.type === "text") {
      const active = Boolean(message.streaming) && !Boolean((block as any)._done) && idx === lastBlockIndex;
      renderedBlocks.push(
        <PacedMarkdown
          key={idx}
          text={String(block.text || "")}
          active={active}
          streaming={Boolean(message.streaming)}
        />,
      );
      continue;
    }
    if (block.type === "image" && typeof block.data === "string") {
      const mimeType = typeof block.mimeType === "string" && block.mimeType.startsWith("image/") ? block.mimeType : "image/png";
      const src = block.data.startsWith("data:") ? block.data : `data:${mimeType};base64,${block.data}`;
      renderedBlocks.push(<MarkdownImage key={`image-${idx}`} src={src} alt="Assistant image" />);
      continue;
    }
    if (block.type === "toolCall") {
      const toolName = String(block.name || toolExec[String(block.id || "")]?.name || "");
      if (toolName === "attach_file") {
        const toolId = String(block.id || "");
        const execution = toolExec[toolId];
        const result = toolResults[toolId];
        const args = execution?.args ?? (block as any).arguments ?? {};
        const details = execution?.details ?? result?.details;
        const attachment = details?.attachment ?? {};
        const status: "running" | "done" | "error" =
          execution?.status ?? (result?.isError ? "error" : message.streaming ? "running" : "done");
        const errorText =
          status === "error"
            ? String(execution?.resultText || contentToText(result?.content) || "Could not attach this file.").trim()
            : undefined;
        renderedBlocks.push(
          <FileAttachmentCard
            key={block.id || idx}
            path={String(attachment.path || args.path || "")}
            name={String(attachment.name || "")}
            title={String(attachment.title || args.title || "")}
            mimeType={String(attachment.mimeType || "")}
            size={Number(attachment.size) || undefined}
            kind={String(attachment.kind || "")}
            state={status}
            error={errorText}
            streaming={Boolean(message.streaming)}
          />,
        );
        continue;
      }
      if (toolName === "todo") {
        const group: any[] = [block];
        let next = idx + 1;
        while (next < blocks.length) {
          const candidate = blocks[next];
          if (!candidate || typeof candidate !== "object" || candidate.type !== "toolCall") break;
          const candidateName = String(candidate.name || toolExec[String(candidate.id || "")]?.name || "");
          if (candidateName !== "todo") break;
          group.push(candidate);
          next++;
        }
        if (group.length > 1) {
          renderedBlocks.push(
            <TodoGroupCard
              key={`todo-group-${block.id || idx}`}
              blocks={group}
              message={message}
              toolResults={toolResults}
              toolExec={toolExec}
              liveTurn={liveTurn}
            />,
          );
          idx = next - 1;
          continue;
        }
      }
      renderedBlocks.push(
        <ToolCard
          key={block.id || idx}
          block={block}
          message={message}
          toolResult={toolResults[block.id]}
          execution={toolExec[block.id]}
          onOpenPlan={onOpenPlan}
          liveTurn={liveTurn}
        />,
      );
    }
  }

  return (
    <div
      className={`message-row message-assistant ${message.streaming ? "is-streaming" : ""} ${isError ? "is-error" : ""} ${overlayActions ? "has-overlay-actions" : ""} ${highlighted ? "is-recall-highlight" : ""}`}
      data-message-key={message.key}
    >
      <div className="assistant-body">
        {renderedBlocks}
        {message.streaming && !hasVisibleBlocks && (
          <div className="assistant-typing">
            <span>Thinking…</span>
          </div>
        )}
        {isError && (
          <div className="error-card">
            <IconAlertTriangle size={16} />
            <div>
              <div className="error-card-title">Response error</div>
              <div className="error-card-text">{message.errorMessage || "The provider returned an error."}</div>
            </div>
          </div>
        )}
        {message.stopReason === "length" && (
          <div className="notice-card">Output limit reached — the response may be incomplete.</div>
        )}
        {message.stopReason === "aborted" && <div className="notice-card">Stopped by user.</div>}
      </div>
      {!message.streaming && (hasFinalContent || overlayActions || stoppedOrError) && (
        <div className={`assistant-actions ${overlayActions ? "is-overlay" : ""}`.trim()} role="group" aria-label="Message actions" data-message-actions="assistant">
          {ordinal > 0 && onRetryMessage && (
            <button
              type="button"
              className="message-action-btn"
              disabled={Boolean(actionsDisabledReason)}
              title={
                actionsDisabledReason || (runActive ? "Stop the current run and retry this turn" : "Retry this turn")
              }
              aria-label="Retry response"
              onClick={() => void onRetryMessage(message)}
            >
              <IconRefresh size={13} />
              <span>Retry</span>
            </button>
          )}
          {ordinal > 0 && onRollbackMessage && (
            <button
              type="button"
              className="message-action-btn"
              disabled={Boolean(actionsDisabledReason)}
              title={
                actionsDisabledReason || (runActive ? "Stop the current run and roll back this turn" : "Roll back this turn")
              }
              aria-label="Roll back turn"
              onClick={() => void onRollbackMessage(message, ordinal)}
            >
              <IconArrowBackUp size={13} />
              <span>Rollback</span>
            </button>
          )}
          {canRestoreFiles && onRestoreFiles && (
            <button
              type="button"
              className="message-action-btn"
              disabled={Boolean(actionsDisabledReason) || runActive}
              title={
                actionsDisabledReason || (runActive ? "Stop the current run to restore files" : "Restore files to this point (Rewind)")
              }
              aria-label="Restore files to this point"
              onClick={() => void onRestoreFiles(message)}
            >
              <IconHistory size={13} />
              <span>Restore files</span>
            </button>
          )}
          <CopyButton text={finalText || ""} />
        </div>
      )}
    </div>
  );
}

function CompactionNotice({ message, highlighted = false }: { message: UIMessage; highlighted?: boolean }) {
  const [open, setOpen] = useState(false);
  const noteRef = useRef<HTMLButtonElement>(null);
  const summary = typeof message.summary === "string" ? message.summary : "";
  const hasSummary = summary.trim().length > 0;
  const closeModal = () => {
    setOpen(false);
    window.requestAnimationFrame(() => noteRef.current?.focus());
  };
  return (
    <div
      className={`message-row message-notice ${highlighted ? "is-recall-highlight" : ""}`}
      data-message-key={message.key}
    >
      <div className="compaction-note-wrap">
        <button
          ref={noteRef}
          type="button"
          className={`compaction-note ${hasSummary ? "" : "is-empty"}`.trim()}
          data-compaction-note="true"
          disabled={!hasSummary}
          aria-haspopup={hasSummary ? "dialog" : undefined}
          aria-expanded={hasSummary ? open : undefined}
          aria-label={hasSummary ? "Context compacted — open conversation summary" : "Context compacted — no summary stored"}
          title={hasSummary ? "Open conversation summary" : "No summary stored"}
          onClick={() => {
            if (hasSummary) setOpen(true);
          }}
          onKeyDown={(event) => {
            if (!hasSummary) return;
            if (event.key === "Enter" || event.key === " ") {
              if (isComposingEvent(event)) return;
              event.preventDefault();
              setOpen(true);
            }
          }}
        >
          <span className="compaction-note-icon" aria-hidden="true">
            <IconArrowsMinimize size={14} />
          </span>
          <span className="compaction-note-title">Context compacted</span>
          <span className="compaction-note-hint">{hasSummary ? "Conversation summary · open" : "No summary stored"}</span>
          <span className="compaction-note-state" aria-hidden="true">
            <IconCheck size={13} className="compaction-note-check" />
            <IconChevronRight size={14} className="compaction-note-chevron rtl-flip" />
          </span>
        </button>
      </div>
      {open && hasSummary &&
        createPortal(
          <ModalShell
            title="Context compacted"
            subtitle="Full conversation summary kept for the model"
            size="large"
            className="compaction-modal"
            onClose={closeModal}
          >
            <div className="compaction-modal-body">
              <Markdown compact>{summary}</Markdown>
            </div>
            <div className="compaction-modal-foot">
              <span className="compaction-modal-foot-note">This summary replaced earlier turns in the model context.</span>
              <button type="button" className="btn btn-ghost btn-small" onClick={closeModal}>
                Close
              </button>
            </div>
          </ModalShell>,
          document.body,
        )}
    </div>
  );
}

function NoticeMessage({ message, highlighted = false }: { message: UIMessage; highlighted?: boolean }) {
  const rowClass = `message-row message-notice ${highlighted ? "is-recall-highlight" : ""}`;
  if (message.role === "compactionSummary") {
    return <CompactionNotice message={message} highlighted={highlighted} />;
  }
  if (message.role === "branchSummary") {
    return (
      <div className={rowClass} data-message-key={message.key}>
        <div className="notice-card">
          <div className="notice-title">Branch summary</div>
          {message.summary && <Markdown compact>{String(message.summary)}</Markdown>}
        </div>
      </div>
    );
  }
  if (message.role === "bashExecution") {
    return (
      <div className={rowClass} data-message-key={message.key}>
        <div className="terminal-block">
          <div className="terminal-head">
            <IconTerminal2 size={14} />
            <span className="terminal-label">{message.command || "command"}</span>
          </div>
          <pre className="terminal-output">{message.output || ""}</pre>
        </div>
      </div>
    );
  }
  if (message.role === "custom") {
    if (message.display === false) return null;
    return (
      <div className={rowClass} data-message-key={message.key}>
        <div className="notice-card">
          {message.customType && <div className="notice-title">{message.customType}</div>}
          <Markdown compact>{contentToText(message.content)}</Markdown>
        </div>
      </div>
    );
  }
  return null;
}

function MessageItemInner(props: MessageItemProps) {
  const { message } = props;
  if (message.role === "user") {
    return (
      <UserMessage
        message={message}
        ordinal={props.ordinal}
        actionsDisabledReason={props.actionsDisabledReason}
        runActive={props.runActive}
        onEditMessage={props.onEditMessage}
        onRollbackMessage={props.onRollbackMessage}
        highlighted={props.highlighted}
      />
    );
  }
  if (message.role === "assistant") return <AssistantMessage {...props} />;
  if (["compactionSummary", "branchSummary", "bashExecution", "custom"].includes(message.role)) {
    return <NoticeMessage message={message} highlighted={props.highlighted} />;
  }
  return null;
}

function sameMessageItemProps(prev: MessageItemProps, next: MessageItemProps): boolean {
  if (prev.message !== next.message) return false;
  if (prev.onOpenPlan !== next.onOpenPlan) return false;
  if (prev.ordinal !== next.ordinal) return false;
  if (prev.actionsDisabledReason !== next.actionsDisabledReason) return false;
  if (Boolean(prev.runActive) !== Boolean(next.runActive)) return false;
  if (Boolean(prev.liveTurn) !== Boolean(next.liveTurn)) return false;
  if (prev.onEditMessage !== next.onEditMessage) return false;
  if (prev.onRollbackMessage !== next.onRollbackMessage) return false;
  if (prev.onRetryMessage !== next.onRetryMessage) return false;
  if (prev.onRestoreFiles !== next.onRestoreFiles) return false;
  if (Boolean(prev.highlighted) !== Boolean(next.highlighted)) return false;
  if (prev.toolExec === next.toolExec && prev.toolResults === next.toolResults) return true;
  if (next.message.role !== "assistant") return true;
  const blocks = Array.isArray(next.message.content) ? next.message.content : [];
  for (const block of blocks) {
    if (!block || block.type !== "toolCall") continue;
    const id = String(block.id || "");
    if (!id) continue;
    if (prev.toolExec[id] !== next.toolExec[id]) return false;
    if (prev.toolResults[id] !== next.toolResults[id]) return false;
  }
  return true;
}

export const MessageItem = React.memo(MessageItemInner, sameMessageItemProps);

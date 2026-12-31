import React from "react";
import { IconArrowUpRight, IconFolder, IconMap, IconSettings, IconSparkles } from "@tabler/icons-react";
import { useApp } from "../../state/store";
import { basenameOf, homeShorten } from "../../lib/format";
import { LogoMark } from "../LogoMark";
import { NewChatSections } from "../NewChatSections";

const SUGGESTIONS = [
  { title: "Explain this workspace", prompt: "Explain the structure of this workspace and where the main entry points are." },
  { title: "Review recent changes", prompt: "Review the recent changes in this workspace and point out risks." },
  { title: "Draft an implementation plan", prompt: "Research this workspace and draft an implementation plan for the next feature.", plan: true },
  { title: "Fix a failing test", prompt: "Find failing tests and fix them, verifying the result." },
];

export function EmptyState() {
  const cwd = useApp((s) => s.cwd);
  const appInfo = useApp((s) => s.appInfo);
  const setComposerPatch = useApp((s) => s.setComposerPatch);
  const togglePlanMode = useApp((s) => s.togglePlanMode);
  const availableModels = useApp((s) => s.availableModels);
  const setModal = useApp((s) => s.setModal);
  const home = appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "");

  return (
    <div className="empty-state">
      <div className="empty-kicker">
        <span className="empty-kicker-line" />
        Pi Nook · Nocturne
        <span className="empty-kicker-line" />
      </div>
      <div className="empty-mark">
        <span className="empty-ring empty-ring-outer" aria-hidden="true" />
        <span className="empty-ring empty-ring-inner" aria-hidden="true" />
        <LogoMark size={78} />
      </div>
      <h1 className="empty-title">A calmer way to build.</h1>
      <p className="empty-subtitle">
        Plan, code, and verify with your pi agent — all in one quiet instrument.
      </p>
      <div className="empty-workspace" title={cwd}>
        <IconFolder size={14} />
        <span>{basenameOf(cwd)}</span>
        <small>{homeShorten(cwd, home)}</small>
      </div>
      <NewChatSections />
      <div className="suggestion-grid">
        {SUGGESTIONS.map((item) => (
          <button
            key={item.title}
            className="suggestion-card"
            onClick={() => {
              setComposerPatch(item.prompt);
              if (item.plan && !useApp.getState().planState.active) {
                void togglePlanMode();
              }
            }}
          >
            <span className="suggestion-icon">{item.plan ? <IconMap size={16} /> : <IconSparkles size={16} />}</span>
            <span className="suggestion-text">
              <span className="suggestion-title">{item.title}</span>
              <span className="suggestion-prompt">{item.prompt}</span>
            </span>
            <IconArrowUpRight size={15} className="suggestion-arrow" />
          </button>
        ))}
      </div>
      {availableModels.length === 0 && (
        <button className="btn btn-accent btn-small empty-connect-provider" onClick={() => setModal({ kind: "providers" })}>
          <IconSettings size={14} /> Connect an LLM provider
        </button>
      )}
      <div className="empty-hints" aria-label="Keyboard shortcuts">
        <span className="empty-hint"><kbd>F1</kbd> Command palette</span>
        <span className="empty-hint"><kbd>F3</kbd> Plan mode</span>
        <span className="empty-hint"><kbd>Ctrl 5</kbd> Git</span>
      </div>
    </div>
  );
}

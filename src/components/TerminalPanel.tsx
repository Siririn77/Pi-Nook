import React, { useCallback, useEffect, useRef, useState } from "react";
import { IconPlus, IconRefresh, IconTerminal2, IconTrash, IconX } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { homeShorten } from "../lib/format";
import { TerminalSession, type TerminalMeta, type TerminalSessionHandle } from "./TerminalSession";

const DEFAULT_HEIGHT = 280;
const MIN_HEIGHT = 160;
const MAX_VIEWPORT_FRACTION = 0.7;
const MAX_TABS = 8;

interface TerminalTab {
  key: string;
  label: string;
  cwd: string;
  meta: TerminalMeta;
}

function makeInitialMeta(cwd: string): TerminalMeta {
  return { status: "starting", shell: "bash", cwd, error: null, exitCode: null };
}

export default function TerminalPanel() {
  const visible = useApp((s) => s.terminalOpen);
  const height = useApp((s) => s.terminalHeight);
  const cwd = useApp((s) => s.cwd);
  const appInfo = useApp((s) => s.appInfo);
  const setTerminalOpen = useApp((s) => s.setTerminalOpen);
  const setTerminalHeight = useApp((s) => s.setTerminalHeight);

  const nextTabNumberRef = useRef(2);
  const nextTabKeyRef = useRef(2);
  const [tabs, setTabs] = useState<TerminalTab[]>(() => [
    { key: "term-1", label: "Terminal 1", cwd, meta: makeInitialMeta(cwd) },
  ]);
  const [activeKey, setActiveKey] = useState("term-1");

  const panelRef = useRef<HTMLElement | null>(null);
  const sessionRefs = useRef(new Map<string, TerminalSessionHandle>());
  const dragRef = useRef<number | null>(null);

  const home = appInfo?.homeDir || appInfo?.agentDir.replace(/\/\.pi\/agent\/?$/, "") || "/home/siririn";

  const createTab = () => {
    const cwdNow = useApp.getState().cwd || cwd || "/";
    const index = nextTabNumberRef.current++;
    const key = `term-${nextTabKeyRef.current++}`;
    return { key, label: `Terminal ${index}`, cwd: cwdNow, meta: makeInitialMeta(cwdNow) };
  };

  const addTab = () => {
    if (tabs.length >= MAX_TABS) return;
    const tab = createTab();
    setTabs((prev) => (prev.length >= MAX_TABS ? prev : [...prev, tab]));
    setActiveKey(tab.key);
  };

  const closeTab = (key: string) => {
    const index = tabs.findIndex((tab) => tab.key === key);
    if (index < 0) return;
    const next = tabs.filter((tab) => tab.key !== key);
    sessionRefs.current.delete(key);
    if (next.length === 0) {
      nextTabNumberRef.current = 1;
      nextTabKeyRef.current = 1;
      setTabs([]);
      setActiveKey("");
      setTerminalOpen(false);
      return;
    }
    setTabs(next);
    if (activeKey === key) {
      setActiveKey(next[Math.min(index, next.length - 1)].key);
    }
  };

  const handleMeta = useCallback((key: string, meta: TerminalMeta) => {
    setTabs((prev) => {
      const current = prev.find((tab) => tab.key === key);
      if (!current) return prev;
      const nextMeta: TerminalMeta = { ...current.meta, ...meta };
      if (
        current.meta.status === nextMeta.status &&
        current.meta.shell === nextMeta.shell &&
        current.meta.cwd === nextMeta.cwd &&
        current.meta.error === nextMeta.error &&
        current.meta.exitCode === nextMeta.exitCode
      ) {
        return prev;
      }
      return prev.map((tab) => (tab.key === key ? { ...tab, meta: nextMeta } : tab));
    });
  }, []);

  // Reopening the dock after the last tab was closed starts a fresh terminal.
  useEffect(() => {
    if (!visible || tabs.length > 0) return;
    const tab = createTab();
    setTabs([tab]);
    setActiveKey(tab.key);
  }, [visible, tabs.length, cwd]);

  const activeTab = tabs.find((tab) => tab.key === activeKey) || tabs[0] || null;
  const activeMeta = activeTab?.meta;
  const status = activeMeta?.status || "starting";
  const displayCwd = activeMeta?.cwd || activeTab?.cwd || cwd;
  const statusLabel =
    status === "exited" ? " · exited" : status === "error" ? " · error" : status === "starting" ? " · starting" : "";

  const handleClear = () => {
    if (activeTab) sessionRefs.current.get(activeTab.key)?.clear();
  };

  const handleRestart = () => {
    if (activeTab) sessionRefs.current.get(activeTab.key)?.restart();
  };

  const handleResizePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // synthetic pointer events do not always support capture
    }
    dragRef.current = event.pointerId;
    panelRef.current?.classList.add("is-resizing");
  };

  const handleResizePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current !== event.pointerId) return;
    const panel = panelRef.current;
    const bottom = panel?.getBoundingClientRect().bottom ?? window.innerHeight;
    const max = Math.max(MIN_HEIGHT, Math.floor(window.innerHeight * MAX_VIEWPORT_FRACTION));
    const next = Math.max(MIN_HEIGHT, Math.min(max, Math.round(bottom - event.clientY)));
    setTerminalHeight(next);
  };

  const handleResizePointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current !== event.pointerId) return;
    dragRef.current = null;
    panelRef.current?.classList.remove("is-resizing");
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // pointer capture may already be released
    }
  };

  const resetTerminalHeight = () => {
    setTerminalHeight(DEFAULT_HEIGHT);
  };

  return (
    <section
      ref={panelRef}
      className={`terminal-panel ${visible ? "" : "is-hidden"}`}
      style={{ height: `clamp(${MIN_HEIGHT}px, ${height}px, ${Math.round(MAX_VIEWPORT_FRACTION * 100)}vh)` }}
      aria-label="Terminal"
      data-status={status}
      data-tabs={tabs.length}
    >
      <div
        className="terminal-resize-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal"
        title="Drag to resize · double-click to reset"
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerEnd}
        onPointerCancel={handleResizePointerEnd}
        onDoubleClick={resetTerminalHeight}
      />
      <div className="terminal-header">
        <div className="terminal-heading">
          <IconTerminal2 size={14} />
          <span className="terminal-title">Terminal</span>
        </div>
        <div className="terminal-tabs" role="tablist" aria-label="Terminal sessions">
          {tabs.map((tab) => {
            const selected = tab.key === activeTab?.key;
            const exited = tab.meta.status === "exited";
            const errored = tab.meta.status === "error";
            return (
              <div
                key={tab.key}
                className={`terminal-tab ${selected ? "is-active" : ""} ${exited ? "is-exited" : ""} ${errored ? "is-error" : ""}`}
                data-status={tab.meta.status}
              >
                <button
                  type="button"
                  className="terminal-tab-label"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveKey(tab.key)}
                  title={`${tab.label} · ${tab.meta.cwd}${exited ? " · exited" : errored ? " · error" : ""}`}
                >
                  <span>{tab.label}</span>
                  {(exited || errored) && <span className="terminal-tab-state">{tab.meta.status}</span>}
                </button>
                <button
                  type="button"
                  className="terminal-tab-close"
                  aria-label={`Close ${tab.label}`}
                  title={`Close ${tab.label}`}
                  onClick={() => closeTab(tab.key)}
                >
                  <IconX size={11} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="terminal-new-btn"
            aria-label="New terminal"
            title={tabs.length >= MAX_TABS ? `Maximum ${MAX_TABS} terminals` : "New terminal (opens in current workspace)"}
            onClick={addTab}
            disabled={tabs.length >= MAX_TABS}
          >
            <IconPlus size={14} />
          </button>
        </div>
        <span
          className={`terminal-shell ${status === "exited" ? "is-exited" : ""} ${status === "error" ? "is-error" : ""}`}
          title={status === "error" ? activeMeta?.error || "Terminal error" : `Shell: ${activeMeta?.shell || "bash"}`}
        >
          {activeMeta?.shell || "bash"}
          {statusLabel}
        </span>
        <span className="terminal-cwd" title={displayCwd}>
          {homeShorten(displayCwd, home)}
        </span>
        <div className="terminal-actions">
          <button
            type="button"
            className="terminal-action"
            onClick={handleClear}
            title="Clear terminal"
            aria-label="Clear terminal"
            disabled={!activeTab}
          >
            <IconTrash size={14} />
          </button>
          <button
            type="button"
            className="terminal-action"
            onClick={handleRestart}
            title={status === "exited" ? "Restart shell" : "Restart terminal"}
            aria-label="Restart terminal"
            disabled={!activeTab}
          >
            <IconRefresh size={14} />
          </button>
          <button
            type="button"
            className="terminal-action"
            onClick={() => setTerminalOpen(false)}
            title="Hide terminal (Ctrl+`)"
            aria-label="Hide terminal"
          >
            <IconX size={15} />
          </button>
        </div>
      </div>
      <div className="terminal-body">
        {tabs.map((tab) => (
          <TerminalSession
            key={tab.key}
            ref={(handle) => {
              if (handle) sessionRefs.current.set(tab.key, handle);
              else sessionRefs.current.delete(tab.key);
            }}
            tabKey={tab.key}
            cwd={tab.cwd}
            active={tab.key === activeTab?.key}
            visible={visible}
            onMeta={handleMeta}
          />
        ))}
      </div>
    </section>
  );
}

import React, { useEffect, useRef, useState } from "react";
import { IconX, IconMinus, IconArrowsMaximize, IconCircleFilled, IconRefresh } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { LogoMark } from "./LogoMark";
import { basenameOf, cleanLabel } from "../lib/format";

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function TitleBar() {
  const activeTitle = useApp((s) => s.activeTitle);
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const runningToolName = useApp((s) => {
    let name = "";
    for (const tool of Object.values(s.toolExec)) {
      if (tool.status === "running") name = tool.name;
    }
    return name;
  });
  const rpcStatus = useApp((s) => s.rpcStatus);
  const cwd = useApp((s) => s.cwd);
  const appInfo = useApp((s) => s.appInfo);
  const reloadApp = useApp((s) => s.reloadApp);
  const [elapsed, setElapsed] = useState(0);
  const startRef = useRef<number | null>(null);

  useEffect(() => {
    if (!busy) {
      startRef.current = null;
      setElapsed(0);
      return;
    }
    if (startRef.current == null) startRef.current = Date.now();
    const tick = () => setElapsed(Math.floor((Date.now() - (startRef.current ?? Date.now())) / 1000));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [busy]);

  const runningTool = runningToolName ? cleanLabel(runningToolName) : "";

  const statusLabel =
    rpcStatus === "error" || rpcStatus === "exited"
      ? "Disconnected"
      : busy
        ? "Working"
        : rpcStatus === "starting"
          ? "Starting"
          : "Ready";

  const busyDetail = compacting ? "Compacting context" : runningTool ? `Running ${runningTool}` : "Thinking";
  const statusTitle = busy ? `${busyDetail} · ${formatElapsed(elapsed)}` : statusLabel;

  return (
    <header className="titlebar">
      <div className="titlebar-brand" title="Pi Nook">
        <LogoMark size={28} active={busy} />
        <span className="titlebar-name">Pi Nook</span>
        <span className="titlebar-version" title={`Version ${appInfo?.version || "0.2.0"}`}>
          v{appInfo?.version || "0.2.0"}
        </span>
      </div>
      <div className="titlebar-drag">
        <div className="titlebar-session">
          <span className="titlebar-session-title">{activeTitle}</span>
          <span className="titlebar-sep">·</span>
          <span className="titlebar-workspace">{basenameOf(cwd)}</span>
        </div>
      </div>
      <div className="titlebar-meta">
        <span
          className={`titlebar-status ${busy ? "is-busy" : ""} ${rpcStatus === "error" || rpcStatus === "exited" ? "is-error" : ""}`}
          title={statusTitle}
        >
          {busy ? (
            <>
              <LogoMark size={18} />
              <span className="titlebar-status-label">{statusLabel}</span>
              <span className="titlebar-elapsed">{formatElapsed(elapsed)}</span>
            </>
          ) : (
            <>
              <IconCircleFilled size={7} className="status-dot" />
              <span className="titlebar-status-label">{statusLabel}</span>
            </>
          )}
        </span>
      </div>
      <div className="window-controls">
        <button className="window-btn" onClick={() => void reloadApp()} aria-label="Reload app" title="Reload app (F5 / Ctrl+Shift+R)">
          <IconRefresh size={14} />
        </button>
        <button className="window-btn" onClick={() => void window.piDesktop.window.minimize()} aria-label="Minimize" title="Minimize">
          <IconMinus size={15} />
        </button>
        <button className="window-btn" onClick={() => void window.piDesktop.window.maximize()} aria-label="Maximize" title="Maximize">
          <IconArrowsMaximize size={13} />
        </button>
        <button className="window-btn window-btn-close" onClick={() => void window.piDesktop.window.close()} aria-label="Close" title="Close">
          <IconX size={15} />
        </button>
      </div>
    </header>
  );
}

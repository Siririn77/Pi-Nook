import React from "react";
import { IconX, IconMinus, IconArrowsMaximize, IconCircleFilled, IconRefresh } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { LogoMark } from "./LogoMark";
import { basenameOf } from "../lib/format";

export function TitleBar() {
  const activeTitle = useApp((s) => s.activeTitle);
  const busy = useApp((s) => s.busy);
  const rpcStatus = useApp((s) => s.rpcStatus);
  const cwd = useApp((s) => s.cwd);
  const model = useApp((s) => s.model);
  const thinkingLevel = useApp((s) => s.thinkingLevel);
  const reloadApp = useApp((s) => s.reloadApp);

  const statusLabel =
    rpcStatus === "error" || rpcStatus === "exited"
      ? "Disconnected"
      : busy
        ? "Working"
        : rpcStatus === "starting"
          ? "Starting"
          : "Ready";

  return (
    <header className="titlebar">
      <div className="titlebar-brand" title="Pi Nook">
        <LogoMark size={28} />
        <span className="titlebar-name">Pi Nook</span>
      </div>
      <div className="titlebar-drag">
        <div className="titlebar-session">
          <span className="titlebar-session-title">{activeTitle}</span>
          <span className="titlebar-sep">·</span>
          <span className="titlebar-workspace">{basenameOf(cwd)}</span>
        </div>
      </div>
      <div className="titlebar-meta">
        <span className={`titlebar-status ${busy ? "is-busy" : ""} ${rpcStatus === "error" || rpcStatus === "exited" ? "is-error" : ""}`}>
          <IconCircleFilled size={7} className="status-dot" />
          {statusLabel}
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

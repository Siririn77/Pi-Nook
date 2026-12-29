import React, { useEffect } from "react";
import { IconRefresh, IconAlertTriangle } from "@tabler/icons-react";
import { useApp } from "./state/store";
import { TitleBar } from "./components/TitleBar";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { MessageList } from "./components/chat/MessageList";
import { Composer } from "./components/Composer";
import { RightRail } from "./components/RightRail";
import { ModalHost } from "./components/ModalHost";
import { ExtensionDialogHost } from "./components/ExtensionDialogHost";
import { Toasts } from "./components/Toasts";

export default function App() {
  const booted = useApp((s) => s.boot);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const rightRailOpen = useApp((s) => s.rightRailOpen);
  const settings = useApp((s) => s.settings);
  const rpcStatus = useApp((s) => s.rpcStatus);
  const rpcError = useApp((s) => s.rpcError);
  const activeCwd = useApp((s) => s.cwd);
  const activeSessionPath = useApp((s) => s.activeSessionPath);

  useEffect(() => {
    void booted();
  }, [booted]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.fontScale = settings.fontScale;
    root.dataset.reducedMotion = settings.reducedMotion ? "true" : "false";
  }, [settings.fontScale, settings.reducedMotion]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      const state = useApp.getState();
      if (!mod) {
        if (event.key === "Escape" && !state.modal && state.dialogs.length === 0) {
          const target = event.target as HTMLElement | null;
          const inField = target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT");
          if (!inField && state.busy) {
            event.preventDefault();
            void state.stopAgent();
          }
        }
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "n") {
        event.preventDefault();
        void state.newChat(state.cwd);
      } else if (key === "b") {
        event.preventDefault();
        state.setSidebarOpen(!state.sidebarOpen);
      } else if (key === "k") {
        event.preventDefault();
        state.setModal({ kind: "command" });
      } else if (key === "p" && event.shiftKey) {
        event.preventDefault();
        state.setRightRailOpen(!state.rightRailOpen);
      } else if (key === ",") {
        event.preventDefault();
        state.setModal({ kind: "settings" });
      } else if (["1", "2", "3", "4"].includes(key) && !event.shiftKey && !event.altKey) {
        const tabs = ["plan", "todo", "memory", "context"] as const;
        const tab = tabs[Number(key) - 1];
        if (tab) {
          event.preventDefault();
          state.setRightRailTab(tab);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const hasError = rpcStatus === "error" || rpcStatus === "exited";

  return (
    <div className="app">
      <TitleBar />
      <div className="app-body">
        {sidebarOpen && <Sidebar />}
        <main className="main-pane">
          <TopBar />
          {hasError && (
            <div className="error-banner">
              <IconAlertTriangle size={16} />
              <div className="error-banner-text">
                <strong>Connection problem</strong>
                <span>{rpcError || "Pi process is not running."}</span>
              </div>
              <button
                className="btn btn-ghost btn-small"
                onClick={() => void useApp.getState().openSession({ path: activeSessionPath, cwd: activeCwd })}
              >
                <IconRefresh size={14} /> Reconnect
              </button>
            </div>
          )}
          <MessageList />
          <Composer />
        </main>
        {rightRailOpen && <RightRail />}
      </div>
      <ModalHost />
      <ExtensionDialogHost />
      <Toasts />
    </div>
  );
}

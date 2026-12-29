import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { useApp } from "./state/store";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/app.css";
import "./styles/signature.css";

window.piDesktop.rpc.onRecord((record) => useApp.getState().handleRpcRecord(record));
window.piDesktop.rpc.onExit((info) => useApp.getState().handleRpcExit(info));
window.piDesktop.sessions.onChanged(() => {
  void useApp.getState().refreshSessions();
});
window.piDesktop.sessions.onBusyChanged((paths) => {
  useApp.setState({ workingSessions: Array.isArray(paths) ? paths : [] });
});

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

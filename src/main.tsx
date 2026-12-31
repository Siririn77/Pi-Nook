import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { useApp } from "./state/store";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/app.css";
import "./styles/signature.css";
import "./styles/settings.css";

window.piDesktop.rpc.onRecord((record) => useApp.getState().handleRpcRecord(record));
window.piDesktop.rpc.onExit((info) => useApp.getState().handleRpcExit(info));
try {
  const profilesApi = window.piDesktop?.profiles;
  const offProfilesChanged = profilesApi?.onChanged?.((payload) => {
    useApp.getState().applyProfilesPayload(payload);
  });
  if (offProfilesChanged && import.meta.hot) {
    import.meta.hot.dispose(() => {
      try {
        offProfilesChanged();
      } catch {}
    });
  }
} catch {
  // Profiles API is optional in older preloads.
}
let sessionsRefreshTimer: number | null = null;
const scheduleSessionsRefresh = () => {
  if (sessionsRefreshTimer != null) return;
  sessionsRefreshTimer = window.setTimeout(() => {
    sessionsRefreshTimer = null;
    const state = useApp.getState();
    // Session JSONL files are appended on every stream tick; do not churn the
    // sidebar/session list while an agent is actively working. agent_settled
    // performs the final refresh.
    if (state.busy || state.compacting) {
      scheduleSessionsRefresh();
      return;
    }
    void state.refreshSessions();
  }, 600);
};
window.piDesktop.sessions.onChanged(scheduleSessionsRefresh);
window.piDesktop.sessions.onBusyChanged((paths) => {
  useApp.setState({ workingSessions: Array.isArray(paths) ? paths : [] });
});
window.piDesktop.swarm.onState((groups) => {
  useApp.getState().applySwarmState(groups, true);
});
window.piDesktop.swarm.onRecord((record) => {
  useApp.getState().handleSwarmRecord(record);
});
window.piDesktop.lsp?.onChanged?.(() => {
  void useApp.getState().refreshLsp(false);
});
try {
  const permissions = window.piDesktop?.permissions;
  permissions?.onRequest?.((request) => {
    useApp.getState().handlePermissionRequest(request);
  });
  permissions?.onResolved?.((event) => {
    useApp.getState().handlePermissionResolved(event);
  });
  permissions?.onChange?.((snapshot) => {
    useApp.getState().applyPermissionsSnapshot(snapshot);
  });
} catch {
  // Permissions bridge is optional in older preloads.
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

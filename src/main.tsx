import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { useApp } from "./state/store";
import { applyLocaleToDocument, setCustomLocalePacks, setI18nLanguage } from "./lib/i18n";
import { applyThemeToDocument } from "./lib/theme-css";
import { DEFAULT_UI_PREFS, normalizeUiPrefs, type UiIdePrefs } from "./lib/settings-registry";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/app.css";
import "./styles/signature.css";
import "./styles/settings.css";
import "./styles/plugins.css";
import "./styles/context-breakdown.css";
import "./styles/ide.css";
import "./styles/settings-v3.css";
import "./styles/remote.css";
import "./styles/spotlight.css";
import "./styles/routines.css";
import "./styles/focus.css";
import "./styles/visual-capture.css";
import "./styles/model-router.css";
import "./styles/secrets-vault.css";
import "./styles/access-vault.css";
import "./styles/accessibility.css";
import "./styles/help.css";
import "./styles/voice.css";
import "./styles/updater.css";
import "./styles/rtl.css";
import "./styles/theme-coverage.css";

const IS_DETACHED_IDE_ROUTE = (() => {
  try {
    return new URLSearchParams(window.location.search).get("ide") === "1";
  } catch {
    return false;
  }
})();

// Register lifecycle/prompt listeners synchronously in the main window so a
// pending app:open-request flushed on did-finish-load cannot race the locale
// preload before attachMainWindowListeners() runs.
if (!IS_DETACHED_IDE_ROUTE) {
  try {
    window.piDesktop?.app?.onOpenRequest?.((request) => {
      void handleAppOpenRequest(request);
    });
  } catch {
    // App open-request bridge is optional in older preloads.
  }
  try {
    window.piDesktop?.rpc?.onPromptRequest?.((request) => {
      void handlePromptRequest(request);
    });
  } catch {
    // Detached-window prompt bridge is optional in older preloads.
  }
}

function attachMainWindowListeners(): void {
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
try {
  window.piDesktop?.i18n?.onChanged?.((payload) => {
    const state = useApp.getState();
    if (payload?.uiLanguage && payload.uiLanguage !== state.uiPrefs.uiLanguage) {
      void state.updateUiPrefs({ uiLanguage: payload.uiLanguage });
      return;
    }
    void state.refreshLocales();
  });
} catch {
  // Locale-pack bridge is optional in older preloads.
}
try {
  window.piDesktop?.plugins?.onChanged?.(() => {
    void useApp.getState().refreshPlugins();
  });
} catch {
  // Plugin bridge is optional in older preloads.
}
try {
  window.piDesktop?.remote?.onChanged?.(() => {
    void useApp.getState().refreshRemote(true);
  });
} catch {
  // Remote Access bridge is optional in older preloads.
}
try {
  window.piDesktop?.vault?.onChanged?.(() => {
    void useApp.getState().loadVault();
  });
} catch {
  // Secrets vault bridge is optional in older preloads.
}
try {
  window.piDesktop?.accessVault?.onChanged?.(() => {
    void useApp.getState().loadAccessVault();
  });
} catch {
  // SSH/FTP access vault bridge is optional in older preloads.
}
try {
  window.piDesktop?.inbox?.onChanged?.(() => {
    void useApp.getState().loadInbox();
  });
} catch {
  // Inbox bridge is optional in older preloads.
}
try {
  window.piDesktop?.routines?.onChanged?.(() => {
    void useApp.getState().loadRoutines();
    void useApp.getState().loadRoutinesHistory();
  });
} catch {
  // Routines bridge is optional in older preloads.
}
try {
  window.piDesktop?.focus?.onChanged?.(() => {
    void useApp.getState().loadFocus();
  });
} catch {
  // Focus bridge is optional in older preloads.
}
try {
  window.piDesktop?.router?.onChanged?.((payload) => {
    const state = useApp.getState();
    if (payload?.reason === "config") void state.loadRouterConfig();
    void state.loadRouterUsage();
  });
} catch {
  // Router bridge is optional in older preloads.
}
try {
  window.piDesktop?.stt?.onChanged?.((payload) => {
    const state = useApp.getState();
    if (payload?.reason === "config") void state.loadSttConfig();
    if (payload?.reason === "install" && typeof payload?.step === "string") {
      state.setSttInstallStep(payload.step === "done" ? null : payload.step);
    }
    void state.loadSttStatus();
  });
} catch {
  // Local STT bridge is optional in older preloads.
}
try {
  window.piDesktop?.spotlight?.onOpen?.(() => {
    useApp.getState().setModal({ kind: "spotlight" });
  });
} catch {
  // Spotlight bridge is optional in older preloads.
}
try {
  window.piDesktop?.quickCapture?.onOpen?.(() => {
    useApp.getState().setModal({ kind: "quickCapture" });
  });
} catch {
  // Quick Capture bridge is optional in older preloads.
}
try {
  const updatesApi = window.piDesktop?.updates;
  const offUpdatesChanged = updatesApi?.onChanged?.((state) => {
    useApp.getState().applyUpdatesState(state);
  });
  void useApp.getState().refreshUpdates();
  if (offUpdatesChanged && import.meta.hot) {
    import.meta.hot.dispose(() => {
      try {
        offUpdatesChanged();
      } catch {}
    });
  }
} catch {
  // Updater bridge is optional in older preloads.
}
}

async function waitForAppReady(): Promise<boolean> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (useApp.getState().appReady) return true;
    await new Promise((resolve) => window.setTimeout(resolve, 100));
  }
  return useApp.getState().appReady;
}

async function handleAppOpenRequest(request: any): Promise<void> {
  try {
    if (!request || typeof request !== "object") return;
    if (request.kind === "workspace" && typeof request.path === "string" && request.path) {
      if (!(await waitForAppReady())) return;
      await useApp.getState().newChat(request.path);
      return;
    }
    if (
      request.kind === "file" &&
      typeof request.workspaceRoot === "string" &&
      request.workspaceRoot &&
      typeof request.filePath === "string" &&
      request.filePath
    ) {
      if (!(await waitForAppReady())) return;
      const state = useApp.getState();
      if (state.cwd !== request.workspaceRoot) {
        await state.newChat(request.workspaceRoot);
      }
      useApp.getState().openIde(request.filePath);
    }
  } catch {
    // Malformed or stale open requests must never break the renderer.
  }
}

async function handlePromptRequest(request: { id?: unknown; text?: unknown }): Promise<void> {
  const id = typeof request?.id === "string" ? request.id : "";
  const text = typeof request?.text === "string" ? request.text : "";
  if (!id || !text) return;
  let ok = false;
  try {
    ok = Boolean(await useApp.getState().sendPrompt(text));
  } catch {
    ok = false;
  }
  try {
    await window.piDesktop?.rpc?.respondPromptRequest?.(id, ok);
  } catch {
    // main window may be shutting down
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, ms);
    Promise.resolve(promise)
      .then((value) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(null);
      });
  });
}

async function preloadUiLocale(): Promise<void> {
  let language = "en";
  try {
    const ui = await withTimeout(Promise.resolve(window.piDesktop?.prefs?.ui?.get?.() as any), 1200);
    if (ui && typeof ui.uiLanguage === "string" && ui.uiLanguage) language = ui.uiLanguage;
  } catch {
    // fall back to English
  }
  try {
    const list = await withTimeout(Promise.resolve(window.piDesktop?.i18n?.list?.() as any), 1200);
    if (list && Array.isArray(list.custom)) setCustomLocalePacks(list.custom);
  } catch {
    // custom packs unavailable until boot refreshes them
  }
  setI18nLanguage(language);
  applyLocaleToDocument();
}

async function renderDetachedIde(): Promise<void> {
  document.getElementById("boot-splash")?.remove();
  const params = new URLSearchParams(window.location.search);
  const workspaceRoot = params.get("workspace") || "";
  const initialFile = params.get("file");
  let idePrefs: UiIdePrefs = normalizeUiPrefs(DEFAULT_UI_PREFS).ide;
  try {
    const ui = await window.piDesktop.prefs.ui.get();
    if (ui?.ide) idePrefs = normalizeUiPrefs(ui).ide;
  } catch {
    // fall back to defaults
  }
  try {
    const list = await window.piDesktop.themes.list();
    const active = (list?.themes || []).find((theme) => theme.id === list?.activeThemeId) || null;
    applyThemeToDocument(active);
  } catch {
    // theme defaults remain
  }
  const { IdeWorkbench } = await import("./components/IdeWorkbench");
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <div className="ide-route-root">
        <IdeWorkbench
          workspaceRoot={workspaceRoot}
          initialFile={initialFile}
          uiPrefs={idePrefs}
          detached
          onClose={() => {
            void window.piDesktop.window.close();
          }}
          onSendPrompt={async (text) => {
            try {
              return Boolean(await window.piDesktop.rpc.sendPrompt?.(text));
            } catch {
              return false;
            }
          }}
          inlineAiAvailable
        />
      </div>
    </React.StrictMode>,
  );
}

void preloadUiLocale().finally(() => {
  if (IS_DETACHED_IDE_ROUTE) {
    void renderDetachedIde();
    return;
  }
  attachMainWindowListeners();
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});

import React, { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { IconRefresh, IconAlertTriangle } from "@tabler/icons-react";
import { useApp } from "./state/store";
import { matchShortcut } from "./lib/keymap";
import { activeNookTheme, nookThemeStyle } from "./lib/nook-theme";
import { applyThemeToDocument } from "./lib/theme-css";
import { applyLocaleToDocument, setCustomLocalePacks, setI18nLanguage, useI18n } from "./lib/i18n";
import { readingCssAttrs } from "./lib/reading";
import { isComposingEvent } from "./lib/keyboard";
import type { NookPalette } from "./lib/theme-spec";
import type { ThemePreviewPayload, ThemeRecord } from "./types";
import { TitleBar } from "./components/TitleBar";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { MessageList } from "./components/chat/MessageList";
import { TodoStrip } from "./components/TodoStrip";
import { Composer } from "./components/Composer";
import { ModalHost } from "./components/ModalHost";
import { PermissionPrompt } from "./components/PermissionPrompt";
import { ExtensionDialogHost } from "./components/ExtensionDialogHost";
import { Toasts } from "./components/Toasts";

const TerminalPanel = React.lazy(() => import("./components/TerminalPanel"));
const BrowserPanel = React.lazy(() => import("./components/BrowserPanel").then((module) => ({ default: module.BrowserPanel })));
const IdeWorkbench = React.lazy(() => import("./components/IdeWorkbench").then((module) => ({ default: module.IdeWorkbench })));

const PANEL_KEYS = ["plan", "todo", "memory", "context", "git", "rewind", "flight"] as const;

export default function App() {
  const booted = useApp((s) => s.boot);
  const sidebarOpen = useApp((s) => s.sidebarOpen);
  const browserOpen = useApp((s) => s.browserOpen);
  const density = useApp((s) => s.uiPrefs.density);
  const contrast = useApp((s) => s.uiPrefs.contrast);
  const focusMode = useApp((s) => s.uiPrefs.focusMode);
  const focusSessionActive = useApp((s) => (s.focusActive?.phase === "focus" ? "true" : "false"));
  const fontScale = useApp((s) => s.uiPrefs.fontScale);
  const reducedMotion = useApp((s) => s.uiPrefs.reducedMotion);
  const dyslexiaFont = useApp((s) => s.uiPrefs.dyslexiaFont);
  const readingMode = useApp((s) => s.uiPrefs.readingMode);
  const readingWidth = useApp((s) => s.uiPrefs.readingWidth);
  const readingLineHeight = useApp((s) => s.uiPrefs.readingLineHeight);
  const readingLetterSpacing = useApp((s) => s.uiPrefs.readingLetterSpacing);
  const bionicReading = useApp((s) => s.uiPrefs.bionicReading);
  const readingRuler = useApp((s) => s.uiPrefs.readingRuler);
  const rpcStatus = useApp((s) => s.rpcStatus);
  const rpcError = useApp((s) => s.rpcError);
  const activeCwd = useApp((s) => s.cwd);
  const appReady = useApp((s) => s.appReady);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const terminalOpen = useApp((s) => s.terminalOpen);
  const ideOpen = useApp((s) => s.ideOpen);
  const ideFile = useApp((s) => s.ideFile);
  const uiPrefsIde = useApp((s) => s.uiPrefs.ide);
  const profiles = useApp((s) => s.profiles);
  const activeProfileId = useApp((s) => s.activeProfileId);
  const themes = useApp((s) => s.themes);
  const activeThemeId = useApp((s) => s.activeThemeId);
  const uiLanguage = useApp((s) => s.uiPrefs.uiLanguage);
  const customLocales = useApp((s) => s.customLocales);
  const { dir: uiDir, t: tr } = useI18n();
  const [terminalEverOpened, setTerminalEverOpened] = useState(false);
  const modal = useApp((s) => s.modal);
  const [themePreview, setThemePreview] = useState<ThemePreviewPayload | null>(null);
  const [documentPreviewNook, setDocumentPreviewNook] = useState<NookPalette | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const lastPreviewRevisionRef = useRef(0);
  const themePreviewRef = useRef<ThemePreviewPayload | null>(null);
  themePreviewRef.current = themePreview;
  const activeProfileIdRef = useRef(activeProfileId);
  activeProfileIdRef.current = activeProfileId;
  const previewProfileRef = useRef(activeProfileId);
  const activeTheme = useMemo<ThemeRecord | null>(() => {
    return themes.find((item) => item.id === activeThemeId) || themes.find((item) => item.id === "nocturne") || null;
  }, [themes, activeThemeId]);
  const activeThemeRef = useRef<ThemeRecord | null>(activeTheme);
  activeThemeRef.current = activeTheme;
  const nook = useMemo(() => activeNookTheme(profiles, activeProfileId), [profiles, activeProfileId]);
  const effectiveNook = useMemo(() => {
    if (nook.custom) return nook.theme;
    const previewNook = themePreview?.theme.tokens?.nook || documentPreviewNook;
    if (previewNook) {
      return {
        primary: previewNook.primary,
        secondary: previewNook.secondary,
        accent: previewNook.accent,
        eyes: previewNook.eyes,
      };
    }
    const themeNook = activeTheme?.tokens?.nook;
    if (themeNook) {
      return {
        primary: themeNook.primary,
        secondary: themeNook.secondary,
        accent: themeNook.accent,
        eyes: themeNook.eyes,
      };
    }
    return nook.theme;
  }, [nook, activeTheme, themePreview, documentPreviewNook]);
  const nookStyle = useMemo(() => nookThemeStyle(effectiveNook), [effectiveNook]);
  const readingAttrs = useMemo(
    () =>
      readingCssAttrs({
        dyslexiaFont,
        readingMode,
        readingWidth,
        readingLineHeight,
        readingLetterSpacing,
        bionicReading,
        readingRuler,
      }),
    [dyslexiaFont, readingMode, readingWidth, readingLineHeight, readingLetterSpacing, bionicReading, readingRuler],
  );

  useEffect(() => {
    if (themePreview) return;
    applyThemeToDocument(activeTheme);
  }, [activeTheme, themePreview]);

  useEffect(() => {
    setCustomLocalePacks(customLocales);
    setI18nLanguage(uiLanguage);
    applyLocaleToDocument();
  }, [uiLanguage, customLocales]);

  useEffect(() => {
    const onThemeChange = (event: Event) => {
      const detail = (event as CustomEvent).detail as { preview?: boolean; nook?: NookPalette } | undefined;
      setDocumentPreviewNook(detail?.preview && detail.nook ? detail.nook : null);
    };
    window.addEventListener("pi-nook-theme-change", onThemeChange);
    return () => window.removeEventListener("pi-nook-theme-change", onThemeChange);
  }, []);

  useEffect(() => {
    if (modal?.kind !== "themeStudio") return;
    const current = themePreviewRef.current;
    if (!current) return;
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setThemePreview(null);
    setDocumentPreviewNook(null);
    void window.piDesktop.themes?.previewRespond?.({ previewId: current.previewId, action: "discard" }).catch(() => {});
  }, [modal]);

  useEffect(() => {
    if (previewProfileRef.current === activeProfileId) return;
    previewProfileRef.current = activeProfileId;
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    const current = themePreviewRef.current;
    if (current) {
      setThemePreview(null);
      void window.piDesktop.themes?.previewRespond?.({ previewId: current.previewId, action: "discard" }).catch(() => {});
    }
    setDocumentPreviewNook(null);
    applyThemeToDocument(activeThemeRef.current);
  }, [activeProfileId]);

  useEffect(() => {
    const api = window.piDesktop?.themes;
    if (!api?.onPreview) return;
    const clearPreviewTimer = () => {
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
    };
    const offPreview = api.onPreview((payload) => {
      if (!payload || !payload.previewId || !payload.theme) return;
      if (payload.profileId && payload.profileId !== activeProfileIdRef.current) {
        void api.previewRespond?.({ previewId: payload.previewId, action: "discard" }).catch(() => {});
        return;
      }
      if (useApp.getState().modal?.kind === "themeStudio") {
        void api.previewRespond?.({ previewId: payload.previewId, action: "discard" }).catch(() => {});
        return;
      }
      if (typeof payload.revision === "number") {
        if (payload.revision < lastPreviewRevisionRef.current) return;
        lastPreviewRevisionRef.current = payload.revision;
      }
      clearPreviewTimer();
      setThemePreview(payload);
      applyThemeToDocument(payload.theme, { preview: true });
      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = null;
        setThemePreview(null);
        applyThemeToDocument(activeThemeRef.current);
      }, Math.max(1000, Number(payload.timeoutMs) || 30000));
    });
    const offChanged = api.onChanged?.(() => {
      void useApp.getState().refreshThemes();
    });
    const offApplied = api.onApplied?.((payload) => {
      if (!payload?.themeId || !payload?.previousThemeId || payload.themeId === payload.previousThemeId) return;
      const state = useApp.getState();
      const previousThemeId = payload.previousThemeId;
      state.pushToast(`${tr("app.themeApplied")}: ${payload.name || payload.themeId}`, "info", {
        durationMs: Math.max(1000, Math.min(60_000, Number(payload.undoMs) || 10_000)),
        action: {
          label: tr("common.undo"),
          onClick: () => {
            void useApp.getState().setActiveTheme(previousThemeId);
          },
        },
      });
    });
    return () => {
      offPreview?.();
      offChanged?.();
      offApplied?.();
      clearPreviewTimer();
    };
  }, []);

  const respondThemePreview = async (action: "keep" | "discard") => {
    const current = themePreview;
    if (!current) return;
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setThemePreview(null);
    try {
      await window.piDesktop.themes?.previewRespond?.({ previewId: current.previewId, action });
    } catch {
      // preview waiter may already be gone; re-apply the active theme below
    }
    applyThemeToDocument(activeThemeRef.current);
  };

  useEffect(() => {
    if (terminalOpen) setTerminalEverOpened(true);
  }, [terminalOpen]);

  useEffect(() => {
    void booted();
  }, [booted]);

  useEffect(() => {
    const off = window.piDesktop.browser?.onOpenRequested?.(() => {
      useApp.getState().setBrowserOpen(true);
    });
    return () => {
      try {
        off?.();
      } catch {}
    };
  }, []);

  useEffect(() => {
    if (!appReady) return;
    const splash = document.getElementById("boot-splash");
    if (!splash) return;
    let removeTimer = 0;
    let frame = 0;
    // Let the calm splash live for at least a beat so fast loads never flash.
    const wait = Math.max(0, 720 - performance.now());
    const timer = window.setTimeout(() => {
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          splash.classList.add("is-done");
          removeTimer = window.setTimeout(() => splash.remove(), 720);
        });
      });
    }, wait);
    return () => {
      clearTimeout(timer);
      clearTimeout(removeTimer);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [appReady]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.fontScale = fontScale;
    root.dataset.reducedMotion = reducedMotion ? "true" : "false";
    root.dataset.density = density;
    root.dataset.contrast = contrast;
    root.dataset.focusMode = focusMode;
    root.dataset.focusSession = focusSessionActive;
  }, [fontScale, reducedMotion, density, contrast, focusMode, focusSessionActive]);

  useEffect(() => {
    const root = document.documentElement;
    for (const [name, value] of Object.entries(readingAttrs)) {
      root.setAttribute(name, value);
    }
  }, [readingAttrs]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const state = useApp.getState();
      if (state.permissionRequests.length > 0) return;
      const target = event.target as HTMLElement | null;
      const inField = target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable);

      const dialogOpen = Boolean(
        document.querySelector(
          '.modal-overlay, .permission-overlay, .media-lightbox, [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
        ),
      );
      const menuOpen = Boolean(document.querySelector('[role="menu"], [role="listbox"], .dropdown-menu, .chip-select-menu'));
      if (event.key === "Escape") {
        if (!state.modal && state.dialogs.length === 0 && !dialogOpen && !inField && !menuOpen && (state.busy || state.compacting)) {
          event.preventDefault();
          void state.stopAgent();
        }
        return;
      }

      if (state.modal || state.dialogs.length > 0 || dialogOpen || menuOpen) return;
      if (isComposingEvent(event) || event.repeat) return;

      const shortcut = matchShortcut(event);
      if (!shortcut) return;

      switch (shortcut) {
        case "commandPalette":
          event.preventDefault();
          state.setModal({ kind: "spotlight" });
          break;
        case "commandPaletteF1":
          event.preventDefault();
          state.setModal({ kind: "command" });
          break;
        case "quickCapture":
          event.preventDefault();
          if (!event.repeat) state.setModal({ kind: "quickCapture" });
          break;
        case "visualCapture":
          event.preventDefault();
          if (!event.repeat) state.setModal({ kind: "visualCapture" });
          break;
        case "openTodoF2":
          event.preventDefault();
          state.setModal({ kind: "todo" });
          break;
        case "togglePlanModeF3":
          event.preventDefault();
          if (!event.repeat) void state.togglePlanMode();
          break;
        case "openPlanF4":
          event.preventDefault();
          state.setModal({ kind: "plan" });
          break;
        case "reloadF5":
          event.preventDefault();
          if (!event.repeat) void state.reloadApp();
          break;
        case "openSwarmF6":
          event.preventDefault();
          state.setModal({ kind: "swarm" });
          break;
        case "toggleTerminal":
          event.preventDefault();
          if (event.repeat || state.modal || state.dialogs.length > 0) return;
          state.toggleTerminal();
          break;
        case "recall":
          event.preventDefault();
          if (!event.repeat) state.setModal({ kind: "recall" });
          break;
        case "toggleBrowser":
          event.preventDefault();
          if (!event.repeat) state.toggleBrowser();
          break;
        case "openReader":
          event.preventDefault();
          if (!event.repeat) state.setModal({ kind: "reader" });
          break;
        case "openHelp":
          event.preventDefault();
          if (!event.repeat) state.openHelp();
          break;
        case "reloadShift":
          event.preventDefault();
          if (!event.repeat) void state.reloadApp();
          break;
        case "newChat":
          event.preventDefault();
          void state.newChat(state.cwd);
          break;
        case "toggleSidebar":
          event.preventDefault();
          state.setSidebarOpen(!state.sidebarOpen);
          break;
        case "settings":
          event.preventDefault();
          state.setModal({ kind: "settings" });
          break;
        default: {
          if (shortcut.startsWith("panel")) {
            event.preventDefault();
            const tab = PANEL_KEYS[Number(shortcut.slice(5)) - 1];
            if (tab) state.setModal({ kind: tab });
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const hasError = rpcStatus === "error" || rpcStatus === "exited";

  return (
    <div
      className="app"
      style={nookStyle}
      data-nook-profile={nook.profileId}
      data-nook-custom={nook.custom ? "true" : "false"}
      data-theme-id={activeThemeId}
      data-ui-language={uiLanguage}
      data-ui-dir={uiDir}
      data-density={density}
      data-contrast={contrast}
      data-focus-mode={focusMode}
      data-focus-session={focusSessionActive}
      {...readingAttrs}
    >
      <TitleBar />
      <div className={`app-body ${browserOpen ? "browser-open" : ""}`}>
        {sidebarOpen && <Sidebar />}
        <main className="main-pane">
          <TopBar />
          {hasError && (
            <div className="error-banner" role="alert" aria-live="assertive">
              <IconAlertTriangle size={16} aria-hidden="true" />
              <div className="error-banner-text">
                <strong>{tr("app.connectionProblem")}</strong>
                <span>{rpcError || "Pi process is not running."}</span>
              </div>
              <button
                className="btn btn-ghost btn-small"
                onClick={() => void useApp.getState().openSession({ path: activeSessionPath, cwd: activeCwd })}
              >
                <IconRefresh size={14} aria-hidden="true" /> {tr("app.reconnect")}
              </button>
            </div>
          )}
          <TodoStrip />
          <MessageList />
          <Composer />
          {terminalEverOpened && (
            <Suspense fallback={null}>
              <TerminalPanel />
            </Suspense>
          )}
        </main>
        {browserOpen && (
          <Suspense fallback={null}>
            <BrowserPanel />
          </Suspense>
        )}
      </div>
      <ModalHost />
      {ideOpen && (
        <div className="ide-overlay" role="region" aria-label={tr("ide.title")}>
          <Suspense fallback={null}>
            <IdeWorkbench
              workspaceRoot={activeCwd}
              initialFile={ideFile}
              uiPrefs={uiPrefsIde}
              onClose={() => useApp.getState().closeIde()}
              onSendPrompt={async (text) => await useApp.getState().sendPrompt(text)}
              inlineAiAvailable={rpcStatus === "ready"}
            />
          </Suspense>
        </div>
      )}
      <PermissionPrompt />
      <ExtensionDialogHost />
      {themePreview && (
        <div className="theme-preview-bar" role="status" aria-live="polite">
          <span
            className="theme-preview-swatch"
            aria-hidden="true"
            style={{
              background: `linear-gradient(135deg, ${themePreview.theme.tokens.accent}, ${themePreview.theme.tokens.accentAlt})`,
            }}
          />
          <span className="theme-preview-label">{tr("studio.previewBar", { name: themePreview.theme.name })}</span>
          <div className="theme-preview-actions">
            <button
              type="button"
              className="theme-preview-btn theme-preview-discard"
              onClick={() => void respondThemePreview("discard")}
            >
              {tr("studio.previewDiscard")}
            </button>
            <button
              type="button"
              className="theme-preview-btn theme-preview-keep"
              onClick={() => void respondThemePreview("keep")}
            >
              {tr("studio.previewKeep")}
            </button>
          </div>
        </div>
      )}
      <Toasts />
    </div>
  );
}

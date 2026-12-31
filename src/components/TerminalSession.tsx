import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { IconAlertTriangle, IconRefresh } from "@tabler/icons-react";
import type { TerminalExitEvent } from "../types";

export type TerminalStatus = "starting" | "running" | "exited" | "error";

export interface TerminalMeta {
  status: TerminalStatus;
  shell: string;
  cwd: string;
  error?: string | null;
  exitCode?: number | null;
}

export interface TerminalSessionHandle {
  clear: () => void;
  restart: () => void;
  focus: () => void;
}

interface TerminalSessionProps {
  tabKey: string;
  cwd: string;
  active: boolean;
  visible: boolean;
  onMeta: (key: string, meta: TerminalMeta) => void;
}

function cssToken(name: string, fallback: string): string {
  try {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  } catch {
    return fallback;
  }
}

function withAlpha(color: string, alpha: number): string {
  const value = color.trim();
  const short = /^#([0-9a-f]{3})$/i.exec(value);
  const full = /^#([0-9a-f]{6})$/i.exec(value);
  let r = 0;
  let g = 0;
  let b = 0;
  if (full) {
    r = Number.parseInt(full[1].slice(0, 2), 16);
    g = Number.parseInt(full[1].slice(2, 4), 16);
    b = Number.parseInt(full[1].slice(4, 6), 16);
  } else if (short) {
    r = Number.parseInt(short[1][0] + short[1][0], 16);
    g = Number.parseInt(short[1][1] + short[1][1], 16);
    b = Number.parseInt(short[1][2] + short[1][2], 16);
  } else {
    return value;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function buildTerminalTheme() {
  const stageDeep = cssToken("--stage-deep", "#061123");
  const text = cssToken("--text", "#eaf2ff");
  const muted = cssToken("--muted", "#b3c9f3");
  const dim = cssToken("--dim", "#91aadc");
  const faint = cssToken("--faint", "#7b95c7");
  const cobalt = cssToken("--cobalt", "#8fb4ff");
  const accentStrong = cssToken("--accent-strong", "#bcd3ff");
  const lavender = cssToken("--lavender", "#c4a7ff");
  const teal = cssToken("--teal", "#6fd3d0");
  const amber = cssToken("--amber", "#e8c98a");
  const rose = cssToken("--rose", "#ff96a9");
  return {
    background: stageDeep,
    foreground: text,
    cursor: cobalt,
    cursorAccent: stageDeep,
    selectionBackground: withAlpha(cobalt, 0.28),
    selectionInactiveBackground: withAlpha(cobalt, 0.14),
    scrollbarSliderBackground: withAlpha(cobalt, 0.16),
    scrollbarSliderHoverBackground: withAlpha(cobalt, 0.3),
    scrollbarSliderActiveBackground: withAlpha(cobalt, 0.42),
    black: dim,
    red: rose,
    green: teal,
    yellow: amber,
    blue: cobalt,
    magenta: lavender,
    cyan: accentStrong,
    white: text,
    brightBlack: faint,
    brightRed: rose,
    brightGreen: teal,
    brightYellow: amber,
    brightBlue: cobalt,
    brightMagenta: lavender,
    brightCyan: accentStrong,
    brightWhite: muted,
  };
}

export const TerminalSession = forwardRef<TerminalSessionHandle, TerminalSessionProps>(function TerminalSession(
  { tabKey, cwd, active, visible, onMeta },
  ref,
) {
  const [restartNonce, setRestartNonce] = useState(0);
  const [status, setStatus] = useState<TerminalStatus>("starting");
  const [error, setError] = useState<string | null>(null);

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const focusedRef = useRef(active && visible);
  const onMetaRef = useRef(onMeta);
  const tabKeyRef = useRef(tabKey);

  focusedRef.current = active && visible;
  onMetaRef.current = onMeta;
  tabKeyRef.current = tabKey;

  useImperativeHandle(
    ref,
    () => ({
      clear: () => {
        termRef.current?.clear();
        termRef.current?.focus();
      },
      restart: () => setRestartNonce((value) => value + 1),
      focus: () => termRef.current?.focus(),
    }),
    [],
  );

  // Each tab owns its own xterm instance + PTY. Restarting recreates both;
  // tabs that are not active stay mounted so output and scrollback survive.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let sessionId: string | null = null;
    let pendingInput = "";
    let phase: TerminalStatus = "starting";
    let shellName = "bash";
    let resolvedCwd = cwd;
    let fitFrame = 0;
    const pendingData = new Map<string, string[]>();
    const pendingExit = new Map<string, TerminalExitEvent>();

    const emit = (nextStatus: TerminalStatus, extra: Partial<TerminalMeta> = {}) => {
      phase = nextStatus;
      setStatus(nextStatus);
      onMetaRef.current(tabKeyRef.current, {
        status: nextStatus,
        shell: shellName,
        cwd: resolvedCwd,
        ...extra,
      });
    };

    setError(null);
    emit("starting", { error: null, exitCode: null });

    const fontFamily = cssToken("--font-mono", '"IBM Plex Mono", monospace');
    const term = new Terminal({
      cursorBlink: false,
      cursorStyle: "block",
      fontFamily,
      fontSize: 13,
      lineHeight: 1.2,
      letterSpacing: 0,
      scrollback: 5000,
      allowTransparency: false,
      convertEol: false,
      theme: buildTerminalTheme(),
    });
    const onThemeChange = () => {
      try {
        term.options.theme = buildTerminalTheme();
      } catch {
        // terminal disposed during theme switch
      }
    };
    window.addEventListener("pi-nook-theme-change", onThemeChange);
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        event.preventDefault();
        if (/^(https?:|mailto:)/i.test(uri)) {
          void window.piDesktop.openExternal(uri).catch(() => undefined);
        }
      }),
    );
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;

    const fitNow = () => {
      if (disposed || !focusedRef.current) return;
      const surface = surfaceRef.current;
      if (!surface) return;
      const rect = surface.getBoundingClientRect();
      if (rect.width < 24 || rect.height < 12) return;
      try {
        fit.fit();
      } catch {
        // xterm can throw if the surface is mid-layout during a resize
      }
    };

    const scheduleFit = () => {
      if (disposed || fitFrame || !focusedRef.current) return;
      fitFrame = requestAnimationFrame(() => {
        fitFrame = 0;
        fitNow();
      });
    };

    const handleExit = (event: TerminalExitEvent) => {
      if (sessionId !== event.id) return;
      sessionId = null;
      emit("exited", { exitCode: event.exitCode });
      term.write(`\r\n\x1b[38;5;244m[process exited · code ${event.exitCode}]\x1b[0m\r\n`);
    };

    const offData = window.piDesktop.terminal.onData((event) => {
      if (!event || typeof event.id !== "string" || typeof event.data !== "string") return;
      if (event.id === sessionId) {
        term.write(event.data);
      } else if (!sessionId) {
        if (pendingData.size > 8) pendingData.clear();
        const chunks = pendingData.get(event.id) || [];
        if (chunks.length < 500) chunks.push(event.data);
        pendingData.set(event.id, chunks);
      }
    });

    const offExit = window.piDesktop.terminal.onExit((event) => {
      if (!event || typeof event.id !== "string") return;
      if (event.id === sessionId) {
        handleExit(event);
      } else if (!sessionId) {
        pendingExit.set(event.id, event);
      }
    });

    const inputDisp = term.onData((data) => {
      if (!data) return;
      if (sessionId) {
        void window.piDesktop.terminal.write(sessionId, data).catch(() => undefined);
      } else if (phase === "starting" && pendingInput.length < 65536) {
        pendingInput += data;
      }
    });

    const resizeDisp = term.onResize(({ cols, rows }) => {
      if (sessionId) {
        void window.piDesktop.terminal.resize(sessionId, cols, rows).catch(() => undefined);
      }
    });

    const surface = surfaceRef.current;
    const observer = new ResizeObserver(() => scheduleFit());
    if (surface) observer.observe(surface);

    // Fit before spawning so the shell starts with the real terminal size.
    fitNow();

    void (async () => {
      try {
        const info = await window.piDesktop.terminal.create({
          cwd,
          cols: term.cols || 80,
          rows: term.rows || 24,
        });
        if (disposed) {
          void window.piDesktop.terminal.kill(info.id).catch(() => undefined);
          return;
        }
        sessionId = info.id;
        shellName = info.shell || "bash";
        resolvedCwd = info.cwd || cwd;
        emit("running");
        setError(null);

        const early = pendingData.get(info.id);
        pendingData.clear();
        if (early) {
          for (const chunk of early) term.write(chunk);
        }
        const earlyExit = pendingExit.get(info.id);
        pendingExit.clear();
        if (earlyExit) handleExit(earlyExit);

        if (pendingInput) {
          const data = pendingInput;
          pendingInput = "";
          if (sessionId) {
            void window.piDesktop.terminal.write(sessionId, data).catch(() => undefined);
          }
        }
        scheduleFit();
        if (focusedRef.current) term.focus();
      } catch (createError) {
        if (disposed) return;
        const message = createError instanceof Error ? createError.message : String(createError);
        setError(message);
        emit("error", { error: message });
      }
    })();

    return () => {
      disposed = true;
      window.removeEventListener("pi-nook-theme-change", onThemeChange);
      if (fitFrame) cancelAnimationFrame(fitFrame);
      observer.disconnect();
      offData();
      offExit();
      inputDisp.dispose();
      resizeDisp.dispose();
      if (sessionId) {
        const oldId = sessionId;
        sessionId = null;
        void window.piDesktop.terminal.kill(oldId).catch(() => undefined);
      }
      if (termRef.current === term) termRef.current = null;
      if (fitRef.current === fit) fitRef.current = null;
      try {
        term.dispose();
      } catch {
        // already disposed
      }
    };
  }, [cwd, restartNonce]);

  // Fit and focus only when this tab is both active and the dock is visible.
  useEffect(() => {
    if (!active || !visible) return;
    const frame = requestAnimationFrame(() => {
      const surface = surfaceRef.current;
      const term = termRef.current;
      if (!surface || !term) return;
      const rect = surface.getBoundingClientRect();
      if (rect.width > 24 && rect.height > 12) {
        try {
          fitRef.current?.fit();
        } catch {
          // ignore mid-layout fit
        }
      }
      term.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, visible, restartNonce, cwd]);

  return (
    <div className={`terminal-session ${active ? "" : "is-hidden"}`} data-tab-key={tabKey}>
      <div className="terminal-surface" ref={surfaceRef}>
        <div className="terminal-xterm" ref={hostRef} />
        {status === "error" && (
          <div className="terminal-error" role="alert">
            <IconAlertTriangle size={18} />
            <div className="terminal-error-title">Terminal unavailable</div>
            <div className="terminal-error-message">{error || "Failed to start shell."}</div>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={() => setRestartNonce((value) => value + 1)}
            >
              <IconRefresh size={14} /> Retry
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

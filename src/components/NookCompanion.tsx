import React, { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../state/store";
import { NOOK_LABELS, nookStateFromSession, type NookLastOutcome } from "../lib/nook";
import { NookFigure } from "./NookFigure";

function prefersReducedMotion(): boolean {
  try {
    if (document.documentElement.dataset.reducedMotion === "true") return true;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export const NookCompanion = React.memo(function NookCompanion() {
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const toolExec = useApp((s) => s.toolExec);
  const swarmGroups = useApp((s) => s.swarmGroups);
  const activeSessionPath = useApp((s) => s.activeSessionPath);
  const activeSessionId = useApp((s) => s.activeSessionId);
  const sessionNavSeq = useApp((s) => s.sessionNavSeq);
  const dialogs = useApp((s) => s.dialogs);
  const browserOpen = useApp((s) => s.browserOpen);
  const terminalOpen = useApp((s) => s.terminalOpen);
  const lastOutcome = useApp((s): NookLastOutcome => {
    if (s.rpcError && !s.busy) return "error";
    for (let i = s.messages.length - 1; i >= 0; i--) {
      const message = s.messages[i];
      if (message.role !== "assistant") continue;
      if (message.streaming) return null;
      if (message.stopReason === "error" || (message.errorMessage && message.stopReason !== "aborted" && message.stopReason !== "length")) {
        return "error";
      }
      if (message.stopReason === "aborted") return "aborted";
      return "ok";
    }
    return null;
  });

  const [done, setDone] = useState(false);
  const prevBusy = useRef(busy);
  const prevSessionNav = useRef(sessionNavSeq);
  useEffect(() => {
    if (prevSessionNav.current !== sessionNavSeq) {
      // Session navigation swaps the whole runtime snapshot: never celebrate a
      // background run's busy→idle transition as a "done" on another chat.
      prevSessionNav.current = sessionNavSeq;
      prevBusy.current = busy;
      setDone(false);
      return;
    }
    if (busy) {
      setDone(false);
      prevBusy.current = true;
      return;
    }
    if (prevBusy.current) {
      prevBusy.current = false;
      if (lastOutcome !== "error" && lastOutcome !== "aborted") {
        setDone(true);
        const timer = setTimeout(() => setDone(false), 2400);
        return () => clearTimeout(timer);
      }
    }
  }, [busy, lastOutcome, sessionNavSeq]);

  const [idle, setIdle] = useState(false);
  const lastActivity = useRef(Date.now());
  const runningNames = Object.values(toolExec || {})
    .filter((entry) => entry?.status === "running")
    .map((entry) => `${entry?.id}:${entry?.name}`)
    .sort()
    .join(",");
  const activityKey = `${sessionNavSeq}|${busy}|${compacting}|${runningNames}|${dialogs.length}|${browserOpen}|${terminalOpen}`;
  useEffect(() => {
    lastActivity.current = Date.now();
    setIdle(false);
  }, [activityKey]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (!busy && !compacting && Date.now() - lastActivity.current > 5 * 60_000) setIdle(true);
    }, 15_000);
    return () => clearInterval(timer);
  }, [busy, compacting]);

  const state = useMemo(
    () =>
      nookStateFromSession({
        busy,
        compacting,
        toolExec,
        swarmGroups,
        sessionPath: activeSessionPath,
        sessionId: activeSessionId,
        dialogs,
        browserOpen,
        terminalOpen,
        lastOutcome,
        done,
        idle,
      }),
    [busy, compacting, toolExec, swarmGroups, activeSessionPath, activeSessionId, dialogs, browserOpen, terminalOpen, lastOutcome, done, idle],
  );
  const label = NOOK_LABELS[state];

  const [blinking, setBlinking] = useState(false);
  useEffect(() => {
    setBlinking(false);
    if (state !== "rest" && state !== "browser" && state !== "terminal") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let offTimer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      timer = setTimeout(() => {
        if (cancelled) return;
        if (document.hidden || prefersReducedMotion()) {
          schedule();
          return;
        }
        setBlinking(true);
        offTimer = setTimeout(() => {
          setBlinking(false);
          schedule();
        }, 160);
      }, 5200 + Math.random() * 2600);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (offTimer) clearTimeout(offTimer);
    };
  }, [state]);

  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const onChange = () => setPaused(document.hidden);
    onChange();
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  return (
    <div
      className={`nook-companion ${blinking ? "is-blinking" : ""} ${paused ? "is-paused" : ""}`}
      data-state={state}
      title={`Nook · ${label}`}
      role="img"
      aria-label={`Nook — ${label}`}
    >
      <NookFigure state={state} blinking={blinking} paused={paused} />
    </div>
  );
});

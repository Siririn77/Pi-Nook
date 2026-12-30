import React, { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "../state/store";
import { NOOK_LABELS, NOOK_STATES, nookStateFromSession, type NookLastOutcome, type NookState } from "../lib/nook";

function prefersReducedMotion(): boolean {
  try {
    if (document.documentElement.dataset.reducedMotion === "true") return true;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Convert the 240×240 design grid into container-query units of the Nook stage. */
function u(value: number): string {
  return `${((value / 240) * 100).toFixed(3)}cqw`;
}

function Box({
  x,
  y,
  w,
  h,
  r = 0,
  className = "",
  style,
  children,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  r?: number;
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}) {
  return (
    <div
      className={className}
      style={{
        position: "absolute",
        left: u(x),
        top: u(y),
        width: u(w),
        height: u(h),
        borderRadius: r ? u(r) : undefined,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

function Body() {
  return (
    <Box x={68} y={60} w={104} h={104} r={32} className="nook-body">
      <div className="nook-body-glint" />
      <div className="nook-body-rim" />
    </Box>
  );
}

function EyesOpen({
  lookX = 0,
  lookY = 0,
  narrowLeft = false,
  narrowRight = false,
}: {
  lookX?: number;
  lookY?: number;
  narrowLeft?: boolean;
  narrowRight?: boolean;
}) {
  const transform = lookX || lookY ? `translate(${u(lookX)}, ${u(lookY)})` : undefined;
  return (
    <div className="nook-eyes" style={{ position: "absolute", inset: 0, transform }}>
      <Box x={96} y={99} w={14} h={27} r={7} className={`nook-eye nook-eye-l ${narrowLeft ? "is-narrow" : ""}`} />
      <Box x={130} y={99} w={14} h={27} r={7} className={`nook-eye nook-eye-r ${narrowRight ? "is-narrow" : ""}`} />
    </div>
  );
}

function EyesClosed({ happy = false }: { happy?: boolean }) {
  return (
    <div className="nook-eyes nook-eyes-closed" style={{ position: "absolute", inset: 0 }}>
      <Box x={96} y={108} w={14} h={9} className={`nook-eye-arc ${happy ? "is-happy" : ""}`} />
      <Box x={130} y={108} w={14} h={9} className={`nook-eye-arc ${happy ? "is-happy" : ""}`} />
    </div>
  );
}

function Person({
  dx = 0,
  dy = 0,
  tilt = 0,
  eyes,
  className = "",
}: {
  dx?: number;
  dy?: number;
  tilt?: number;
  eyes: React.ReactNode;
  className?: string;
}) {
  const transform = `translate(${u(dx)}, ${u(dy)})${tilt ? ` rotate(${tilt}deg)` : ""}`;
  return (
    <div className="nook-person-pos" style={{ position: "absolute", inset: 0, transform, transformOrigin: "50% 46.667%" }}>
      <div className={`nook-person ${className}`} style={{ position: "absolute", inset: 0 }}>
        <Body />
        {eyes}
      </div>
    </div>
  );
}

function Hand({
  kind,
  x,
  y,
  rotate = 0,
  size = 30,
  className = "",
}: {
  kind: "lavender" | "teal";
  x: number;
  y: number;
  rotate?: number;
  size?: number;
  className?: string;
}) {
  return (
    <Box
      x={x - size / 2}
      y={y - size / 2}
      w={size}
      h={size}
      className={`nook-hand-pos ${className}`}
      style={{ transform: rotate ? `rotate(${rotate}deg)` : undefined, transformOrigin: "center" }}
    >
      <div className={`nook-hand ${kind === "teal" ? "nook-hand-teal" : "nook-hand-lavender"}`}>
        <span className="nook-hand-glint" />
      </div>
    </Box>
  );
}

function MiniMark() {
  const cells: Array<[number, number, string]> = [
    [188, 68, "nook-fill-lavender"],
    [197, 68, "nook-fill-cobalt"],
    [206, 68, "nook-fill-teal"],
    [188, 77, "nook-fill-cobalt"],
    [197, 77, "nook-fill-teal"],
    [206, 77, "nook-fill-lavender"],
  ];
  return (
    <div className="nook-minimark" style={{ position: "absolute", inset: 0 }}>
      {cells.map(([x, y, cls]) => (
        <Box key={`${x}-${y}`} x={x} y={y} w={6.5} h={6.5} r={2} className={cls} />
      ))}
    </div>
  );
}

function Laptop() {
  return (
    <div className="nook-prop nook-prop-laptop" style={{ position: "absolute", inset: 0 }}>
      <Box x={126} y={120} w={78} h={50} r={10} className="nook-device" />
      <Box x={132} y={126} w={66} h={38} r={6} className="nook-screen" />
      <Box x={138} y={134} w={28} h={5} r={2.5} className="nook-fill-lavender nook-code-line nook-code-a" />
      <Box x={138} y={144} w={44} h={5} r={2.5} className="nook-fill-cobalt nook-code-line nook-code-b" />
      <Box x={138} y={154} w={22} h={5} r={2.5} className="nook-fill-teal nook-code-line nook-code-c" />
      <Box x={120} y={168} w={90} h={10} r={5} className="nook-device" />
      <Box x={170} y={171} w={28} h={4} r={2} className="nook-base-notch" />
    </div>
  );
}

function OpenBook() {
  return (
    <div className="nook-prop nook-prop-book" style={{ position: "absolute", inset: 0 }}>
      <Box x={118} y={136} w={45} h={48} r={8} className="nook-paper" />
      <Box x={165} y={136} w={45} h={48} r={8} className="nook-paper" />
      <Box x={162} y={136} w={4} h={48} className="nook-page-spine" />
      {[146, 155, 164].map((y) => (
        <Box key={`l-${y}`} x={126} y={y} w={28} h={3.5} r={1.75} className="nook-page-line" />
      ))}
      {[146, 155, 164].map((y) => (
        <Box key={`r-${y}`} x={174} y={y} w={28} h={3.5} r={1.75} className="nook-page-line" />
      ))}
      <Box x={193} y={136} w={17} h={17} r={4} className="nook-page-flap" />
    </div>
  );
}

function Notebook() {
  const rows: Array<[number, number, boolean]> = [
    [140, 42, true],
    [154, 34, false],
    [168, 38, false],
  ];
  return (
    <div className="nook-prop nook-prop-notebook" style={{ position: "absolute", inset: 0 }}>
      <Box x={124} y={126} w={86} h={66} r={10} className="nook-paper" />
      {[140, 153, 166, 179].map((y) => (
        <Box key={y} x={128} y={y} w={4} h={4} r={2} className="nook-ring" />
      ))}
      {rows.map(([y, lineW, checked], idx) => (
        <React.Fragment key={idx}>
          <Box x={138} y={y} w={8} h={8} r={2.5} className={checked ? "nook-fill-teal" : "nook-check-outline"}>
            {checked ? <span className="nook-check" /> : null}
          </Box>
          <Box x={152} y={y + 2} w={lineW} h={4} r={2} className="nook-notebook-line" />
        </React.Fragment>
      ))}
    </div>
  );
}

function Pencil() {
  return (
    <Box x={168} y={154} w={46} h={7} className="nook-pencil">
      <span className="nook-pencil-body" />
      <span className="nook-pencil-eraser" />
      <span className="nook-pencil-tip" />
    </Box>
  );
}

function TerminalCard() {
  return (
    <div className="nook-prop nook-prop-terminal" style={{ position: "absolute", inset: 0 }}>
      <Box x={118} y={130} w={100} h={64} r={10} className="nook-device" />
      {[128, 137, 146].map((x, idx) => (
        <Box key={x} x={x} y={139} w={5} h={5} r={2} className={idx === 0 ? "nook-fill-lavender" : idx === 1 ? "nook-fill-cobalt" : "nook-fill-teal"} />
      ))}
      <Box x={130} y={156} w={6} h={6} className="nook-chevron" />
      <Box x={144} y={158} w={30} h={4} r={2} className="nook-terminal-line-a" />
      <Box x={144} y={168} w={22} h={4} r={2} className="nook-terminal-line-b" />
      <Box x={180} y={156} w={5} h={11} r={1.5} className="nook-cursor" />
    </div>
  );
}

function BrowserWindow() {
  return (
    <div className="nook-prop nook-prop-browser" style={{ position: "absolute", inset: 0 }}>
      <Box x={112} y={122} w={108} h={74} r={10} className="nook-device" />
      <Box x={120} y={130} w={92} h={8} r={3} className="nook-screen" />
      {[126, 133, 140].map((x, idx) => (
        <Box key={x} x={x} y={132.4} w={3.2} h={3.2} r={1.6} className={idx === 0 ? "nook-fill-lavender" : idx === 1 ? "nook-fill-cobalt" : "nook-fill-teal"} />
      ))}
      <Box x={120} y={144} w={34} h={26} r={5} className="nook-browser-block" />
      <Box x={160} y={146} w={48} h={4} r={2} className="nook-browser-line-a" />
      <Box x={160} y={154} w={40} h={4} r={2} className="nook-browser-line-b" />
      <Box x={160} y={162} w={46} h={4} r={2} className="nook-browser-line-c" />
      <Box x={120} y={176} w={92} h={4} r={2} className="nook-browser-line-d" />
      <Box x={170} y={180} w={4} h={11} r={1.5} className="nook-cursor" />
    </div>
  );
}

function SwarmGrid() {
  const cells: Array<[number, number, string, string]> = [
    [36, 62, "nook-grad-lav", "nook-cell-1"],
    [94, 62, "nook-grad-cob", "nook-cell-2"],
    [152, 62, "nook-grad-teal", "nook-cell-3"],
    [36, 122, "nook-grad-cob", "nook-cell-4"],
    [94, 122, "nook-grad-teal", "nook-cell-5"],
    [152, 122, "nook-grad-lav", "nook-cell-6"],
  ];
  return (
    <div className="nook-prop nook-prop-swarm" style={{ position: "absolute", inset: 0 }}>
      <Box x={26} y={52} w={188} h={130} r={22} className="nook-swarm-ghost" />
      {cells.map(([x, y, grad, cls], idx) => (
        <Box key={idx} x={x} y={y} w={52} h={52} r={17}>
          <div className={`nook-swarm-cell ${grad} ${cls}`}>
            <div className="nook-swarm-rim" />
            <div className="nook-swarm-eyes">
              <span className="nook-swarm-eye nook-swarm-eye-l" />
              <span className="nook-swarm-eye nook-swarm-eye-r" />
            </div>
            {idx === 1 ? <div className="nook-lead-ring" /> : null}
          </div>
        </Box>
      ))}
    </div>
  );
}

function OrbitCells() {
  return (
    <div className="nook-orbit" style={{ position: "absolute", inset: 0 }}>
      <Box x={112} y={26} w={14} h={14} r={4.5} className="nook-fill-lavender" />
      <Box x={186} y={101} w={13} h={13} r={4} className="nook-fill-teal" />
      <Box x={66} y={165} w={13} h={13} r={4} className="nook-fill-cobalt" />
    </div>
  );
}

function Sparkles() {
  return (
    <div className="nook-sparkles" style={{ position: "absolute", inset: 0 }}>
      <Box x={38} y={34} w={11} h={11} r={3.5} className="nook-fill-teal nook-sparkle-a" />
      <Box x={196} y={42} w={9} h={9} r={3} className="nook-fill-lavender nook-sparkle-b" />
      <Box x={208} y={74} w={7} h={7} r={2.5} className="nook-fill-cobalt nook-sparkle-c" />
    </div>
  );
}

function SleepDots() {
  return (
    <div className="nook-sleep-dots" style={{ position: "absolute", inset: 0 }}>
      <Box x={188} y={54} w={10} h={10} r={3.5} className="nook-fill-lavender nook-sleep-dot-a" />
      <Box x={200} y={38} w={7} h={7} r={2.5} className="nook-fill-teal nook-sleep-dot-b" />
    </div>
  );
}

function Crack() {
  return (
    <div className="nook-crack" style={{ position: "absolute", inset: 0 }}>
      <svg viewBox="0 0 240 240" aria-hidden="true" focusable="false">
        <path d="M160 66 L154 79 L162 85 L156 97" className="nook-crack-path" />
      </svg>
    </div>
  );
}

function Pose({ state, children }: { state: NookState; children: React.ReactNode }) {
  return (
    <div className={`nook-pose nook-pose-${state}`} style={{ position: "absolute", inset: 0 }}>
      {children}
    </div>
  );
}

function buildPoses(): Record<NookState, React.ReactNode> {
  return {
    rest: (
      <Pose state="rest">
        <Person eyes={<EyesOpen />} />
        <MiniMark />
      </Pose>
    ),
    sleep: (
      <Pose state="sleep">
        <Person eyes={<EyesClosed />} className="nook-breathe" />
        <Hand kind="lavender" x={98} y={168} rotate={-14} size={26} />
        <Hand kind="teal" x={144} y={168} rotate={14} size={26} />
        <SleepDots />
      </Pose>
    ),
    think: (
      <Pose state="think">
        <div className="nook-thoughts" style={{ position: "absolute", inset: 0 }}>
          <Box x={104} y={34} w={13} h={13} r={4.5} className="nook-fill-lavender nook-thought-1" />
          <Box x={121} y={20} w={15} h={15} r={5} className="nook-fill-cobalt nook-thought-2" />
          <Box x={141} y={36} w={11} h={11} r={4} className="nook-fill-teal nook-thought-3" />
        </div>
        <Person eyes={<EyesOpen lookX={3} lookY={-2} />} />
        <Hand kind="lavender" x={84} y={142} rotate={-12} size={28} className="nook-chin" />
        <Hand kind="teal" x={188} y={132} rotate={12} size={28} className="nook-tapper" />
      </Pose>
    ),
    "work-type": (
      <Pose state="work-type">
        <Person dx={-32} dy={-4} eyes={<EyesOpen lookX={4} lookY={4} />} />
        <Laptop />
        <Hand kind="lavender" x={150} y={174} rotate={-6} size={25} className="nook-type-l" />
        <Hand kind="teal" x={186} y={174} rotate={6} size={25} className="nook-type-r" />
      </Pose>
    ),
    "work-study": (
      <Pose state="work-study">
        <Person dx={-32} dy={-4} eyes={<EyesOpen lookX={4} lookY={5} />} />
        <OpenBook />
        <Hand kind="lavender" x={114} y={172} rotate={-8} size={27} className="nook-hold-l" />
        <Hand kind="teal" x={214} y={172} rotate={8} size={27} className="nook-hold-r" />
      </Pose>
    ),
    "work-plan": (
      <Pose state="work-plan">
        <Person dx={-32} dy={-4} eyes={<EyesOpen lookX={4} lookY={5} />} />
        <Notebook />
        <Pencil />
        <Hand kind="lavender" x={114} y={176} rotate={-8} size={27} className="nook-hold-l" />
        <Hand kind="teal" x={206} y={156} rotate={10} size={26} className="nook-write-hand" />
      </Pose>
    ),
    terminal: (
      <Pose state="terminal">
        <Person dx={-26} dy={0} eyes={<EyesOpen lookX={4} lookY={5} />} />
        <TerminalCard />
        <Hand kind="lavender" x={110} y={172} rotate={-8} size={27} className="nook-hold-l" />
        <Hand kind="teal" x={216} y={172} rotate={8} size={27} className="nook-hold-r" />
      </Pose>
    ),
    browser: (
      <Pose state="browser">
        <Person dx={-28} dy={0} eyes={<EyesOpen lookX={4} lookY={4} />} />
        <BrowserWindow />
        <Hand kind="lavender" x={106} y={174} rotate={-8} size={27} className="nook-hold-l" />
        <Hand kind="teal" x={218} y={174} rotate={8} size={27} className="nook-hold-r" />
      </Pose>
    ),
    swarm: (
      <Pose state="swarm">
        <SwarmGrid />
      </Pose>
    ),
    compact: (
      <Pose state="compact">
        <OrbitCells />
        <Person eyes={<EyesClosed />} className="nook-compact-person" />
      </Pose>
    ),
    ask: (
      <Pose state="ask">
        <Person tilt={-2} eyes={<EyesOpen lookX={2} lookY={-2} />} />
        <Hand kind="lavender" x={64} y={134} rotate={-12} size={28} className="nook-ask-low" />
        <Hand kind="teal" x={194} y={58} rotate={12} size={32} className="nook-ask-raised" />
        <Box x={196} y={20} w={11} h={11} r={3.5} className="nook-fill-lavender nook-ask-dot" />
      </Pose>
    ),
    error: (
      <Pose state="error">
        <Person tilt={-4} eyes={<EyesOpen narrowLeft lookX={-1} lookY={2} />} />
        <Crack />
        <Hand kind="lavender" x={58} y={146} rotate={26} size={27} className="nook-droop-l" />
        <Hand kind="teal" x={184} y={148} rotate={-24} size={27} className="nook-droop-r" />
      </Pose>
    ),
    done: (
      <Pose state="done">
        <Sparkles />
        <Person eyes={<EyesClosed happy />} className="nook-nod" />
        <Hand kind="lavender" x={54} y={78} rotate={-18} size={28} className="nook-happy-l" />
        <Hand kind="teal" x={186} y={78} rotate={18} size={28} className="nook-happy-r" />
      </Pose>
    ),
  };
}

export function NookCompanion() {
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const toolExec = useApp((s) => s.toolExec);
  const swarmGroups = useApp((s) => s.swarmGroups);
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
  useEffect(() => {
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
  }, [busy, lastOutcome]);

  const [idle, setIdle] = useState(false);
  const lastActivity = useRef(Date.now());
  const runningNames = Object.values(toolExec || {})
    .filter((entry) => entry?.status === "running")
    .map((entry) => `${entry?.id}:${entry?.name}`)
    .sort()
    .join(",");
  const activityKey = `${busy}|${compacting}|${runningNames}|${dialogs.length}|${browserOpen}|${terminalOpen}`;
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
        dialogs,
        browserOpen,
        terminalOpen,
        lastOutcome,
        done,
        idle,
      }),
    [busy, compacting, toolExec, swarmGroups, dialogs, browserOpen, terminalOpen, lastOutcome, done, idle],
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

  const poses = useMemo(() => buildPoses(), []);

  return (
    <div
      className={`nook-companion ${blinking ? "is-blinking" : ""} ${paused ? "is-paused" : ""}`}
      data-state={state}
      title={`Nook · ${label}`}
      role="img"
      aria-label={`Nook — ${label}`}
    >
      <span className="nook-aura" aria-hidden="true" />
      <div className="nook-canvas" aria-hidden="true">
        <div className="nook-stage">
          {NOOK_STATES.map((item) => (
            <div key={item} className={`nook-pose-wrap ${item === state ? "is-active" : ""}`}>
              {poses[item]}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

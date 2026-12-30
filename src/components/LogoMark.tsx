import React, { useEffect, useRef } from "react";

interface LogoMarkProps {
  size?: number;
  /** Animate the six cubes in an activity wave (agent working / streaming). */
  active?: boolean;
  className?: string;
}

interface CubeDef {
  x: number;
  y: number;
  fill: "lav" | "cob" | "tea";
  glow: string;
  delay: number;
}

const FILLS: Record<CubeDef["fill"], [string, string, string]> = {
  lav: ["#eadfff", "#c4a7ff", "#aa8df0"],
  cob: ["#c8dbff", "#8fb4ff", "#7098ee"],
  tea: ["#b4f5f2", "#6fd3d0", "#50b9b8"],
};

const CUBES: CubeDef[] = [
  { x: 1.15, y: 2, fill: "lav", glow: "#c4a7ff", delay: 0 },
  { x: 10.85, y: 2, fill: "cob", glow: "#8fb4ff", delay: 130 },
  { x: 20.55, y: 2, fill: "tea", glow: "#6fd3d0", delay: 260 },
  { x: 20.55, y: 9.7, fill: "tea", glow: "#6fd3d0", delay: 390 },
  { x: 10.85, y: 9.7, fill: "lav", glow: "#c4a7ff", delay: 520 },
  { x: 1.15, y: 9.7, fill: "cob", glow: "#8fb4ff", delay: 650 },
];

const WAVE_MS = 1550;
// One shared 25fps ticker for all active marks. Driving the wave from JS and
// updating only transform/opacity on the cubes keeps it off the CSS animation
// engine, which ticks at display refresh (often 165Hz) and burns main-thread
// time on every frame while the agent streams.
type WaveTicker = (now: number) => void;
const waveTickers = new Set<WaveTicker>();
let waveTimer: ReturnType<typeof setInterval> | null = null;

function addWaveTicker(ticker: WaveTicker): void {
  waveTickers.add(ticker);
  if (waveTimer == null) {
    waveTimer = setInterval(() => {
      const now = performance.now();
      for (const fn of waveTickers) fn(now);
    }, 40);
  }
}

function removeWaveTicker(ticker: WaveTicker): void {
  waveTickers.delete(ticker);
  if (waveTickers.size === 0 && waveTimer != null) {
    clearInterval(waveTimer);
    waveTimer = null;
  }
}

function sample(phase: number, points: Array<[number, number]>): number {
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, v0] = points[i];
    const [p1, v1] = points[i + 1];
    if (phase >= p0 && phase <= p1) {
      const t = p1 === p0 ? 0 : (phase - p0) / (p1 - p0);
      return v0 + (v1 - v0) * t;
    }
  }
  return points[points.length - 1][1];
}

const OPACITY_POINTS: Array<[number, number]> = [
  [0, 0.46],
  [0.16, 1],
  [0.3, 0.9],
  [0.58, 0.46],
  [1, 0.46],
];
const SCALE_POINTS: Array<[number, number]> = [
  [0, 0.9],
  [0.16, 1.1],
  [0.3, 1.02],
  [0.58, 0.9],
  [1, 0.9],
];
const LIFT_POINTS: Array<[number, number]> = [
  [0, 0],
  [0.16, -1],
  [0.3, -0.3],
  [0.58, 0],
  [1, 0],
];
const GLOW_POINTS: Array<[number, number]> = [
  [0, 0.35],
  [0.18, 1],
  [0.62, 0.35],
  [1, 0.35],
];

function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.reducedMotion === "true") return true;
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

/**
 * Pi Nook mark — six equal blocks in a perfectly centered 3×2 grid.
 * Rendered as HTML/CSS blocks; when active, a shared 25fps ticker drives the
 * snake-wave by writing transform/opacity only, so idle marks cost nothing and
 * streaming stays smooth without pegging the renderer or GPU.
 */
export const LogoMark = React.memo(function LogoMark({ size = 26, active = false, className = "" }: LogoMarkProps) {
  const h = Math.max(8, Math.round((size * 18) / 30));
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!active) return;
    const root = rootRef.current;
    if (!root) return;
    const cubes = Array.from(root.querySelectorAll<HTMLElement>(".logo-cube"));
    const glows = Array.from(root.querySelectorAll<HTMLElement>(".logo-cube-glow"));
    if (cubes.length === 0) return;
    const lift = Math.max(0.5, size * 0.038);
    const start = performance.now();

    const reset = () => {
      for (const el of cubes) {
        el.style.opacity = "";
        el.style.transform = "";
      }
      for (const el of glows) el.style.opacity = "";
    };

    const tick = (now: number) => {
      if (prefersReducedMotion()) {
        reset();
        return;
      }
      const elapsed = now - start;
      for (let i = 0; i < cubes.length; i++) {
        const cube = CUBES[i];
        let phase = ((elapsed - cube.delay) / WAVE_MS) % 1;
        if (phase < 0) phase += 1;
        const opacity = sample(phase, OPACITY_POINTS);
        const scale = sample(phase, SCALE_POINTS);
        const y = sample(phase, LIFT_POINTS) * lift;
        cubes[i].style.opacity = opacity.toFixed(3);
        cubes[i].style.transform = `translateY(${y.toFixed(2)}px) scale(${scale.toFixed(3)})`;
        if (glows[i]) glows[i].style.opacity = sample(phase, GLOW_POINTS).toFixed(3);
      }
    };

    tick(performance.now());
    addWaveTicker(tick);
    return () => {
      removeWaveTicker(tick);
      reset();
    };
  }, [active, size]);

  const cubeStyle = (cube: CubeDef): React.CSSProperties =>
    ({
      left: `${(cube.x / 30) * 100}%`,
      top: `${(cube.y / 18) * 100}%`,
      "--cube-glow": cube.glow,
      "--cube-a": FILLS[cube.fill][0],
      "--cube-b": FILLS[cube.fill][1],
      "--cube-c": FILLS[cube.fill][2],
    }) as React.CSSProperties;

  return (
    <span
      ref={rootRef}
      className={`logo-mark ${active ? "is-active" : ""} ${className}`.trim()}
      style={{ width: size, height: h, "--logo-size": `${size}px` } as React.CSSProperties}
      aria-hidden="true"
    >
      {CUBES.map((cube, idx) => (
        <span key={`glow-${idx}`} className="logo-cube-glow" style={cubeStyle(cube)} />
      ))}
      {CUBES.map((cube, idx) => (
        <span key={`cube-${idx}`} className={`logo-cube logo-cube-${idx}`} style={cubeStyle(cube)} />
      ))}
    </span>
  );
});

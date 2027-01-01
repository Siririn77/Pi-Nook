import React, { useEffect, useId, useRef } from "react";

interface LogoMarkProps {
  size?: number;
  /** Animate the six facets in an activity wave (agent working / streaming). */
  active?: boolean;
  className?: string;
}

interface FacetDef {
  id: string;
  points: string;
  fill: [string, string, string, string];
  glowKey: "lav" | "cob" | "tea";
  delay: number;
}

const PI_PATH =
  "M94 108 H418 L432 122 V186 L418 200 H388 V396 L376 408 H312 L300 396 V200 H212 V396 L200 408 H136 L124 396 V200 H94 L80 186 V122 Z";

const FACETS: FacetDef[] = [
  { id: "lLintel", points: "78,106 255,106 255,202 78,202", fill: ["#F9ECFF", "#D2B0FF", "#9F7BEE", "#5A40B8"], glowKey: "lav", delay: 0 },
  { id: "rLintel", points: "257,106 434,106 434,202 257,202", fill: ["#C1D9FF", "#88B1FA", "#5F87E1", "#3552A4"], glowKey: "cob", delay: 130 },
  { id: "rLegTop", points: "298,200 390,200 390,304 298,304", fill: ["#B7D2FF", "#7FA8F5", "#557EDB", "#2E4A9F"], glowKey: "cob", delay: 260 },
  { id: "rLegLow", points: "298,308 390,308 390,410 298,410", fill: ["#98EBE4", "#60CECB", "#39A9AF", "#1E7382"], glowKey: "tea", delay: 390 },
  { id: "lLegLow", points: "122,308 214,308 214,410 122,410", fill: ["#B496FF", "#7A75E8", "#5458C8", "#2F348A"], glowKey: "lav", delay: 520 },
  { id: "lLegTop", points: "122,200 214,200 214,304 122,304", fill: ["#CBB0FF", "#9388F2", "#686BDC", "#3D42A2"], glowKey: "lav", delay: 650 },
];

const GLOW_COLORS: Record<FacetDef["glowKey"], string> = {
  lav: "#C4A7FF",
  cob: "#8FB4FF",
  tea: "#6FD3D0",
};

const WAVE_MS = 1550;
// One shared 25fps ticker for all active marks. Driving the wave from JS and
// updating only transform/opacity keeps it off the CSS animation engine, which
// ticks at display refresh and burns main-thread time while the agent streams.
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
  [0, 0.55],
  [0.16, 1],
  [0.3, 0.92],
  [0.58, 0.55],
  [1, 0.55],
];
const SCALE_POINTS: Array<[number, number]> = [
  [0, 0.94],
  [0.16, 1.07],
  [0.3, 1.01],
  [0.58, 0.94],
  [1, 0.94],
];
const LIFT_POINTS: Array<[number, number]> = [
  [0, 0],
  [0.16, -1],
  [0.3, -0.3],
  [0.58, 0],
  [1, 0],
];
const GLOW_POINTS: Array<[number, number]> = [
  [0, 0],
  [0.18, 1],
  [0.62, 0],
  [1, 0],
];

function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.reducedMotion === "true") return true;
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

/**
 * Pi Nook mark — the Obsidian π Gate: a monumental π built from six chiselled
 * facets (two lintel halves and two facets per pillar), with the light of the
 * stage glowing in the doorway. Rendered as inline SVG; when active, a shared
 * 25fps ticker pulses the facets clockwise by writing transform/opacity only.
 * Idle marks run zero animations and no filters.
 */
export const LogoMark = React.memo(function LogoMark({ size = 26, active = false, className = "" }: LogoMarkProps) {
  const rootRef = useRef<SVGSVGElement>(null);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  useEffect(() => {
    if (!active) return;
    const root = rootRef.current;
    if (!root) return;
    const facets = Array.from(root.querySelectorAll<SVGGElement>(".logo-facet"));
    const glows = Array.from(root.querySelectorAll<SVGPolygonElement>(".logo-facet-glow"));
    if (facets.length === 0) return;
    const lift = Math.max(0.5, size * 0.038);
    const start = performance.now();

    const reset = () => {
      for (const el of facets) {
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
      for (let i = 0; i < facets.length; i++) {
        const facet = FACETS[i];
        let phase = ((elapsed - facet.delay) / WAVE_MS) % 1;
        if (phase < 0) phase += 1;
        const opacity = sample(phase, OPACITY_POINTS);
        const scale = sample(phase, SCALE_POINTS);
        const y = sample(phase, LIFT_POINTS) * lift;
        facets[i].style.opacity = opacity.toFixed(3);
        facets[i].style.transform = `translateY(${y.toFixed(2)}px) scale(${scale.toFixed(3)})`;
        if (glows[i]) glows[i].style.opacity = (sample(phase, GLOW_POINTS) * 0.8).toFixed(3);
      }
    };

    tick(performance.now());
    addWaveTicker(tick);
    return () => {
      removeWaveTicker(tick);
      reset();
    };
  }, [active, size]);

  return (
    <svg
      ref={rootRef}
      viewBox="60 60 392 392"
      width={size}
      height={size}
      className={`logo-mark ${active ? "is-active" : ""} ${className}`.trim()}
      style={{ "--logo-size": `${size}px` } as React.CSSProperties}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        {FACETS.map((facet) => (
          <React.Fragment key={facet.id}>
            <linearGradient id={`${uid}-g-${facet.id}`} x1="0" y1="0" x2="0.85" y2="1">
              <stop offset="0" stopColor={facet.fill[0]} />
              <stop offset="0.32" stopColor={facet.fill[1]} />
              <stop offset="0.68" stopColor={facet.fill[2]} />
              <stop offset="1" stopColor={facet.fill[3]} />
            </linearGradient>
            <clipPath id={`${uid}-f-${facet.id}`}>
              <polygon points={facet.points} />
            </clipPath>
          </React.Fragment>
        ))}
        {(Object.keys(GLOW_COLORS) as FacetDef["glowKey"][]).map((key) => (
          <radialGradient key={key} id={`${uid}-glow-${key}`} cx="0.5" cy="0.5" r="0.62">
            <stop offset="0" stopColor={GLOW_COLORS[key]} stopOpacity="0.72" />
            <stop offset="0.55" stopColor={GLOW_COLORS[key]} stopOpacity="0.28" />
            <stop offset="1" stopColor={GLOW_COLORS[key]} stopOpacity="0" />
          </radialGradient>
        ))}
        <linearGradient id={`${uid}-light`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.42" />
          <stop offset="0.22" stopColor="#FFFFFF" stopOpacity="0.12" />
          <stop offset="0.52" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={`${uid}-dark`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0.34" stopColor="#020814" stopOpacity="0" />
          <stop offset="0.72" stopColor="#020814" stopOpacity="0.22" />
          <stop offset="1" stopColor="#020814" stopOpacity="0.56" />
        </linearGradient>
        <linearGradient id={`${uid}-edge`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.72" />
          <stop offset="0.22" stopColor="#FFFFFF" stopOpacity="0.26" />
          <stop offset="0.5" stopColor="#061123" stopOpacity="0.05" />
          <stop offset="0.78" stopColor="#020814" stopOpacity="0.35" />
          <stop offset="1" stopColor="#020814" stopOpacity="0.68" />
        </linearGradient>
        <linearGradient id={`${uid}-rim`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.88" />
          <stop offset="0.44" stopColor="#D0E1FF" stopOpacity="0.36" />
          <stop offset="1" stopColor="#3A9DA2" stopOpacity="0.55" />
        </linearGradient>
        <linearGradient id={`${uid}-spec`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.9" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0.18" />
        </linearGradient>
        <linearGradient id={`${uid}-door`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#EAF2FF" stopOpacity="0.22" />
          <stop offset="0.42" stopColor="#8FB4FF" stopOpacity="0.1" />
          <stop offset="1" stopColor="#6FD3D0" stopOpacity="0.02" />
        </linearGradient>
        <clipPath id={`${uid}-pi`}>
          <path d={PI_PATH} />
        </clipPath>
      </defs>

      <rect x="222" y="200" width="68" height="208" fill={`url(#${uid}-door)`} opacity="0.5" />

      {FACETS.map((facet) => (
        <g key={facet.id} className="logo-facet">
          <g clipPath={`url(#${uid}-pi)`}>
            <polygon points={facet.points} fill={`url(#${uid}-g-${facet.id})`} />
            <g clipPath={`url(#${uid}-f-${facet.id})`}>
              <polygon points={facet.points} fill={`url(#${uid}-light)`} />
              <polygon points={facet.points} fill={`url(#${uid}-dark)`} />
              <polygon points={facet.points} fill="none" stroke={`url(#${uid}-edge)`} strokeWidth="10" strokeLinejoin="miter" />
            </g>
            <polygon className="logo-facet-glow" points={facet.points} fill={`url(#${uid}-glow-${facet.glowKey})`} />
          </g>
        </g>
      ))}

      <g clipPath={`url(#${uid}-pi)`} pointerEvents="none">
        <g fill="none" stroke="#020714" strokeWidth="3.4">
          <path d="M256 106 V202" />
          <path d="M124 200 H212" />
          <path d="M300 200 H388" />
          <path d="M124 306 H212" />
          <path d="M300 306 H388" />
        </g>
        <g fill="none" stroke="#EAF2FF" strokeOpacity="0.34" strokeWidth="1.3">
          <path d="M253.4 112 V196" />
          <path d="M125 196.5 H211" />
          <path d="M301 196.5 H387" />
          <path d="M125 302.5 H211" />
          <path d="M301 302.5 H387" />
        </g>
        <g fill="none" stroke={`url(#${uid}-spec)`} strokeWidth="2.6" strokeLinecap="round">
          <path d="M96 112.5 H254" />
          <path d="M258 112.5 H416" />
          <path d="M107 128 V394" />
          <path d="M389 128 V394" />
          <path d="M126 122 V198" />
          <path d="M300 122 V198" />
        </g>
      </g>
      <path d={PI_PATH} fill="none" stroke={`url(#${uid}-rim)`} strokeWidth="2.2" pointerEvents="none" />
    </svg>
  );
});

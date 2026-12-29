import React, { useId } from "react";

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

const CUBES: CubeDef[] = [
  { x: 1.15, y: 2, fill: "lav", glow: "#c4a7ff", delay: 0 },
  { x: 10.85, y: 2, fill: "cob", glow: "#8fb4ff", delay: 130 },
  { x: 20.55, y: 2, fill: "tea", glow: "#6fd3d0", delay: 260 },
  { x: 20.55, y: 9.7, fill: "tea", glow: "#6fd3d0", delay: 390 },
  { x: 10.85, y: 9.7, fill: "lav", glow: "#c4a7ff", delay: 520 },
  { x: 1.15, y: 9.7, fill: "cob", glow: "#8fb4ff", delay: 650 },
];

/**
 * Pi Nook mark — six equal blocks in a perfectly centered 3×2 grid,
 * refined with soft gradients, gentle corners and a subtle glow.
 * When `active`, the blocks chase each other in a snake wave — a
 * small, wordless signal that the agent is working.
 */
export function LogoMark({ size = 26, active = false, className = "" }: LogoMarkProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const lav = `lav-${uid}`;
  const cob = `cob-${uid}`;
  const tea = `tea-${uid}`;
  const glow = `glow-${uid}`;
  const h = Math.max(8, Math.round((size * 18) / 30));

  return (
    <svg
      className={`logo-mark ${active ? "is-active" : ""} ${className}`.trim()}
      width={size}
      height={h}
      viewBox="0 0 30 18"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={lav} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#eadfff" />
          <stop offset="0.55" stopColor="#c4a7ff" />
          <stop offset="1" stopColor="#aa8df0" />
        </linearGradient>
        <linearGradient id={cob} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#c8dbff" />
          <stop offset="0.55" stopColor="#8fb4ff" />
          <stop offset="1" stopColor="#7098ee" />
        </linearGradient>
        <linearGradient id={tea} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#b4f5f2" />
          <stop offset="0.55" stopColor="#6fd3d0" />
          <stop offset="1" stopColor="#50b9b8" />
        </linearGradient>
        <filter id={glow} x="-20%" y="-40%" width="140%" height="180%">
          <feGaussianBlur stdDeviation="0.8" />
        </filter>
      </defs>

      <g filter={`url(#${glow})`} opacity="0.4">
        {CUBES.map((cube, idx) => (
          <rect
            key={`glow-${idx}`}
            x={cube.x}
            y={cube.y}
            width="8.3"
            height="6.3"
            rx="1.45"
            fill={cube.glow}
            className="logo-cube-glow"
            style={{ "--cube-delay": `${cube.delay}ms` } as React.CSSProperties}
          />
        ))}
      </g>

      {CUBES.map((cube, idx) => (
        <rect
          key={`cube-${idx}`}
          x={cube.x}
          y={cube.y}
          width="8.3"
          height="6.3"
          rx="1.45"
          fill={`url(#${cube.fill === "lav" ? lav : cube.fill === "cob" ? cob : tea})`}
          className={`logo-cube logo-cube-${idx}`}
          style={{ "--cube-delay": `${cube.delay}ms` } as React.CSSProperties}
        />
      ))}
    </svg>
  );
}

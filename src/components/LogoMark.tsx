import React, { useId } from "react";

/**
 * Pi Nook mark — six equal blocks in a perfectly centered 3×2 grid,
 * refined with soft gradients, gentle corners and a subtle glow.
 */
export function LogoMark({ size = 26 }: { size?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const lav = `lav-${uid}`;
  const cob = `cob-${uid}`;
  const tea = `tea-${uid}`;
  const glow = `glow-${uid}`;
  const h = Math.max(8, Math.round((size * 18) / 30));

  return (
    <svg className="logo-mark" width={size} height={h} viewBox="0 0 30 18" aria-hidden="true">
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
        <rect x="1.15" y="2" width="8.3" height="6.3" rx="1.45" fill="#c4a7ff" />
        <rect x="10.85" y="2" width="8.3" height="6.3" rx="1.45" fill="#8fb4ff" />
        <rect x="20.55" y="2" width="8.3" height="6.3" rx="1.45" fill="#6fd3d0" />
        <rect x="1.15" y="9.7" width="8.3" height="6.3" rx="1.45" fill="#8fb4ff" />
        <rect x="10.85" y="9.7" width="8.3" height="6.3" rx="1.45" fill="#c4a7ff" />
        <rect x="20.55" y="9.7" width="8.3" height="6.3" rx="1.45" fill="#6fd3d0" />
      </g>

      <rect x="1.15" y="2" width="8.3" height="6.3" rx="1.45" fill={`url(#${lav})`} />
      <rect x="10.85" y="2" width="8.3" height="6.3" rx="1.45" fill={`url(#${cob})`} />
      <rect x="20.55" y="2" width="8.3" height="6.3" rx="1.45" fill={`url(#${tea})`} />
      <rect x="1.15" y="9.7" width="8.3" height="6.3" rx="1.45" fill={`url(#${cob})`} />
      <rect x="10.85" y="9.7" width="8.3" height="6.3" rx="1.45" fill={`url(#${lav})`} />
      <rect x="20.55" y="9.7" width="8.3" height="6.3" rx="1.45" fill={`url(#${tea})`} />
    </svg>
  );
}

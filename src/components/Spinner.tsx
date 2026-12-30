import React from "react";

/**
 * Lightweight CSS-border activity spinner. Unlike rotating SVG icons it
 * lives on its own composited layer (transform/opacity only), so idle
 * spinners no longer keep the main thread re-rasterizing SVGs.
 */
export function Spinner({
  size = 15,
  className = "",
  label,
  animated = true,
}: {
  size?: number;
  className?: string;
  label?: string;
  animated?: boolean;
}) {
  return (
    <span
      className={`spinner ${animated ? "" : "is-static"} ${className}`.trim()}
      style={{ width: size, height: size } as React.CSSProperties}
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}

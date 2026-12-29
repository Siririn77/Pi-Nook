import React from "react";

export function LogoMark({ size = 26 }: { size?: number }) {
  const h = Math.round((size * 18) / 30);
  return (
    <svg className="logo-mark" width={size} height={h} viewBox="0 0 30 18" aria-hidden="true">
      <rect x="0" y="0" width="9" height="6" rx="0.8" fill="var(--lavender)" />
      <rect x="10" y="0" width="9" height="6" rx="0.8" fill="var(--cobalt)" />
      <rect x="20" y="0" width="9" height="6" rx="0.8" fill="var(--teal)" />
      <rect x="0" y="9" width="9" height="6" rx="0.8" fill="var(--cobalt)" />
      <rect x="10" y="9" width="9" height="6" rx="0.8" fill="var(--lavender)" />
      <rect x="22" y="9" width="8" height="6" rx="0.8" fill="var(--teal)" />
    </svg>
  );
}

import React from "react";
import { bionicSegments, splitBionicInline } from "../lib/reading";

function isSafeExternalHref(href: string): boolean {
  return /^(?:https?:|mailto:)/i.test(href);
}

/**
 * Safe React renderer for Bionic reading. Renders plain spans only — no
 * dangerouslySetInnerHTML. Inline `code` and [links](href) stay non-bionic;
 * bare URLs are skipped by `bionicSegments`.
 */
export function BionicText({ text, className }: { text: string; className?: string }) {
  if (!text) return null;
  const parts = splitBionicInline(text);
  const content: React.ReactNode[] = [];
  parts.forEach((part, partIndex) => {
    if (part.kind === "code") {
      content.push(
        <code key={`p-${partIndex}`} className="reader-inline-code bionic-skip" dir="ltr">
          {part.text}
        </code>,
      );
      return;
    }
    if (part.kind === "link") {
      const safe = isSafeExternalHref(part.href);
      content.push(
        <a
          key={`p-${partIndex}`}
          className="reader-inline-link bionic-skip"
          href={safe ? part.href : "#"}
          onClick={(event) => {
            event.preventDefault();
            if (safe) void window.piDesktop?.openExternal?.(part.href);
          }}
        >
          {part.text}
        </a>,
      );
      return;
    }
    const segments = bionicSegments(part.text);
    segments.forEach((segment, segIndex) => {
      if (segment.bold) {
        content.push(
          <span key={`p-${partIndex}-s-${segIndex}`} className="bionic-bold">
            {segment.text}
          </span>,
        );
      } else {
        content.push(<React.Fragment key={`p-${partIndex}-s-${segIndex}`}>{segment.text}</React.Fragment>);
      }
    });
  });
  return <span className={className ? `bionic-text ${className}` : "bionic-text"}>{content}</span>;
}

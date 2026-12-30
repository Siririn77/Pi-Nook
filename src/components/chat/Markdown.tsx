import React, { useContext, useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { isMermaidLanguage } from "../../lib/rich-media";
import { MarkdownImage } from "../MarkdownImage";
import { MermaidBlock } from "../MermaidBlock";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const highlightCache = new Map<string, string>();
const HIGHLIGHT_CACHE_LIMIT = 160;

function highlightCode(raw: string, requested: string | undefined, streaming: boolean): string {
  // Highlighting unlabeled blocks with highlightAuto scans dozens of grammars
  // and can stall the main thread for 100ms+; only highlight explicit
  // languages, and defer even that until the streaming message is complete.
  if (streaming || !requested || !hljs.getLanguage(requested) || raw.length > 60000) {
    return escapeHtml(raw);
  }
  const cacheKey = `${requested}\u0000${raw}`;
  const cached = highlightCache.get(cacheKey);
  if (cached !== undefined) return cached;
  let html: string;
  try {
    html = hljs.highlight(raw, { language: requested }).value;
  } catch {
    html = escapeHtml(raw);
  }
  if (highlightCache.size >= HIGHLIGHT_CACHE_LIMIT) {
    const firstKey = highlightCache.keys().next().value;
    if (firstKey !== undefined) highlightCache.delete(firstKey);
  }
  highlightCache.set(cacheKey, html);
  return html;
}

const CodeBlock = React.memo(function CodeBlock({ lang, text, html }: { lang: string; text: string; html: string }) {
  const [copied, setCopied] = useState(false);
  const label = lang && lang !== "plaintext" ? lang : "text";
  return (
    <div className="code-block">
      <div className="code-block-head">
        <span className="code-lang">{label}</span>
        <button
          className="code-copy"
          onClick={() => {
            void navigator.clipboard?.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          title="Copy code"
        >
          {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="code-pre">
        <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
});

function codeText(children: React.ReactNode): string {
  if (typeof children === "string") return children;
  if (Array.isArray(children)) return children.map(codeText).join("");
  if (React.isValidElement(children)) {
    const props = children.props as any;
    return codeText(props?.children ?? "");
  }
  return String(children ?? "");
}

const MarkdownStreamingContext = React.createContext(false);
const remarkPlugins = [remarkGfm];

function markdownUrlTransform(url: string, key: string, node?: any): string {
  // Images are classified and resolved by MarkdownImage (SSRF guard, raster-only
  // data URLs, workspace path-guard), so keep the raw src to report precise errors.
  if (key === "src" && node?.tagName === "img") return String(url ?? "");
  return defaultUrlTransform(url);
}

function MarkdownImageRenderer({ src, alt, title }: any) {
  const streaming = useContext(MarkdownStreamingContext);
  return (
    <MarkdownImage
      src={typeof src === "string" ? src : ""}
      alt={typeof alt === "string" ? alt : ""}
      title={typeof title === "string" ? title : ""}
      streaming={streaming}
    />
  );
}

const markdownComponents = {
  pre: ({ children }: any) => <>{children}</>,
  img: MarkdownImageRenderer,
  code: ({ className, children }: any) => {
    const streaming = useContext(MarkdownStreamingContext);
    const match = /language-([\w-]+)/.exec(className || "");
    const raw = codeText(children).replace(/\n$/, "");
    const isBlock = Boolean(match) || raw.includes("\n");
    if (!isBlock) {
      return <code className="inline-code">{children}</code>;
    }
    const requested = match?.[1]?.toLowerCase();
    if (isMermaidLanguage(requested)) {
      return <MermaidBlock code={raw} streaming={streaming} />;
    }
    const html = highlightCode(raw, requested, streaming);
    return <CodeBlock lang={requested || "text"} text={raw} html={html} />;
  },
  a: ({ href, children }: any) => (
    <a
      href={href || "#"}
      onClick={(event: React.MouseEvent) => {
        event.preventDefault();
        if (href) void window.piDesktop.openExternal(href);
      }}
    >
      {children}
    </a>
  ),
  table: ({ children }: any) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  ),
};

export const Markdown = React.memo(function Markdown({
  children,
  compact = false,
  streaming = false,
}: {
  children: string;
  compact?: boolean;
  streaming?: boolean;
}) {
  return (
    <div className={`markdown ${compact ? "markdown-compact" : ""}`}>
      <MarkdownStreamingContext.Provider value={streaming}>
        <ReactMarkdown remarkPlugins={remarkPlugins} urlTransform={markdownUrlTransform as any} components={markdownComponents as any}>
          {children || ""}
        </ReactMarkdown>
      </MarkdownStreamingContext.Provider>
    </div>
  );
});

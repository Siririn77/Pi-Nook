import React, { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { isMermaidLanguage } from "../../lib/rich-media";
import {
  STREAM_WORD_FADE_MS,
  commitStreamWordTracker,
  createStreamWordPlugin,
  createStreamWordTracker,
  splitMarkdownBlocks,
  type StreamWordTracker,
} from "../../lib/stream-markdown";
import { MarkdownImage } from "../MarkdownImage";
import { MermaidBlock } from "../MermaidBlock";
import { BionicText } from "../BionicText";
import { useApp } from "../../state/store";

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
const MarkdownBionicContext = React.createContext(false);
const remarkPlugins = [remarkGfm];

function bionicizeChildren(children: React.ReactNode): React.ReactNode {
  if (typeof children === "string") return children ? <BionicText text={children} /> : children;
  if (Array.isArray(children)) {
    return children.map((child, index) => <React.Fragment key={index}>{bionicizeChildren(child)}</React.Fragment>);
  }
  return children;
}

function bionicWrap(tag: string) {
  return function BionicMarkdownTag({ children, node: _node, ...rest }: any) {
    const bionic = useContext(MarkdownBionicContext);
    const Tag: any = tag;
    return <Tag {...rest}>{bionic ? bionicizeChildren(children) : children}</Tag>;
  };
}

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
  p: bionicWrap("p"),
  li: bionicWrap("li"),
  blockquote: bionicWrap("blockquote"),
  h1: bionicWrap("h1"),
  h2: bionicWrap("h2"),
  h3: bionicWrap("h3"),
  h4: bionicWrap("h4"),
  h5: bionicWrap("h5"),
  h6: bionicWrap("h6"),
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

const MarkdownChunk = React.memo(function MarkdownChunk({ markdown }: { markdown: string }) {
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} urlTransform={markdownUrlTransform as any} components={markdownComponents as any}>
      {markdown}
    </ReactMarkdown>
  );
});

function AnimatedMarkdownBlock({ markdown, completed }: { markdown: string; completed: boolean }) {
  const trackerRef = useRef<StreamWordTracker | null>(null);
  if (!trackerRef.current) trackerRef.current = createStreamWordTracker();
  const tracker = trackerRef.current;
  const [, setExpireTick] = useState(0);
  const timerRef = useRef<number | null>(null);
  // Completed blocks keep their committed spans (old words drop `.is-new`
  // once the shared fade ends); the growing tail renders faded words as plain
  // text so each pacing tick only re-wraps the active suffix.
  const rehypePlugins = useMemo(
    () => [createStreamWordPlugin(tracker, STREAM_WORD_FADE_MS, completed) as any],
    [tracker, completed],
  );
  // Commit the staged offset/set only after React mounts this tree, so an
  // interrupted render never marks never-displayed words as old.
  useLayoutEffect(() => {
    commitStreamWordTracker(tracker);
    if (!completed) return undefined;
    let maxUntil = 0;
    for (const until of tracker.active.values()) {
      if (until > maxUntil) maxUntil = until;
    }
    if (maxUntil <= performance.now()) return undefined;
    // Re-render this completed block once when its shared fade finishes so
    // `.is-new` drops without re-parsing the memoized block on every tick.
    const wait = Math.max(0, maxUntil - performance.now()) + 16;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setExpireTick((value) => value + 1);
    }, wait);
    return () => {
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  });
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      urlTransform={markdownUrlTransform as any}
      components={markdownComponents as any}
    >
      {markdown}
    </ReactMarkdown>
  );
}

const MemoAnimatedMarkdownBlock = React.memo(AnimatedMarkdownBlock);

export const Markdown = React.memo(function Markdown({
  children,
  compact = false,
  streaming = false,
  showCaret = false,
  animateWords = false,
}: {
  children: string;
  compact?: boolean;
  streaming?: boolean;
  showCaret?: boolean;
  animateWords?: boolean;
}) {
  const source = children || "";
  const bionicReading = useApp((s) => s.uiPrefs.bionicReading);
  const split = useMemo(
    () => (streaming || animateWords ? splitMarkdownBlocks(source) : null),
    [streaming, animateWords, source],
  );
  return (
    <div
      className={`markdown ${compact ? "markdown-compact" : ""} ${showCaret ? "is-streaming" : ""}`}
      data-stream-chars={source.length}
      data-streaming={showCaret ? "true" : undefined}
    >
      <MarkdownBionicContext.Provider value={bionicReading}>
        <MarkdownStreamingContext.Provider value={streaming}>
          {split && animateWords ? (
            <>
              {split.blocks.map((block, index) => (
                <MemoAnimatedMarkdownBlock key={index} markdown={block} completed />
              ))}
              {split.tail ? (
                <MemoAnimatedMarkdownBlock key={split.blocks.length} markdown={split.tail} completed={false} />
              ) : null}
            </>
          ) : split ? (
            <>
              {split.blocks.map((block, index) => (
                <MarkdownChunk key={index} markdown={block} />
              ))}
              {split.tail ? <MarkdownChunk key="tail" markdown={split.tail} /> : null}
            </>
          ) : (
            <MarkdownChunk markdown={source} />
          )}
        </MarkdownStreamingContext.Provider>
      </MarkdownBionicContext.Provider>
    </div>
  );
});

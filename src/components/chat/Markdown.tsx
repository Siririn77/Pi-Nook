import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import hljs from "highlight.js";
import { IconCheck, IconCopy } from "@tabler/icons-react";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function CodeBlock({ lang, text, html }: { lang: string; text: string; html: string }) {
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
}

function codeText(children: React.ReactNode): string {
  if (typeof children === "string") return children;
  if (Array.isArray(children)) return children.map(codeText).join("");
  if (React.isValidElement(children)) {
    const props = children.props as any;
    return codeText(props?.children ?? "");
  }
  return String(children ?? "");
}

export function Markdown({ children, compact = false }: { children: string; compact?: boolean }) {
  return (
    <div className={`markdown ${compact ? "markdown-compact" : ""}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children }) => {
            const match = /language-([\w-]+)/.exec(className || "");
            const raw = codeText(children).replace(/\n$/, "");
            const isBlock = Boolean(match) || raw.includes("\n");
            if (!isBlock) {
              return <code className="inline-code">{children}</code>;
            }
            const requested = match?.[1]?.toLowerCase();
            let html: string;
            try {
              if (requested && hljs.getLanguage(requested)) {
                html = hljs.highlight(raw, { language: requested }).value;
              } else {
                html = hljs.highlightAuto(raw).value;
              }
            } catch {
              html = escapeHtml(raw);
            }
            return <CodeBlock lang={requested || "text"} text={raw} html={html} />;
          },
          a: ({ href, children }) => (
            <a
              href={href || "#"}
              onClick={(event) => {
                event.preventDefault();
                if (href) void window.piDesktop.openExternal(href);
              }}
            >
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="table-wrap">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {children || ""}
      </ReactMarkdown>
    </div>
  );
}

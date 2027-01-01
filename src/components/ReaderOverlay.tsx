import React, { useCallback, useEffect, useId, useMemo, useRef } from "react";
import { IconBook2, IconRotateClockwise, IconX } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { formatTime } from "../lib/format";
import {
  buildReadingDocument,
  DEFAULT_READING_PREFS,
  READER_FONT_SIZE_MAX,
  READER_FONT_SIZE_MIN,
  READING_LETTER_SPACINGS,
  READING_LINE_HEIGHTS,
  READING_WIDTHS,
  readingCssAttrs,
  type ReadingBlock,
  type ReadingLetterSpacing,
  type ReadingLineHeight,
  type ReadingWidth,
} from "../lib/reading";
import { Markdown } from "./chat/Markdown";
import { BionicText } from "./BionicText";

function renderBlock(block: ReadingBlock, index: number): React.ReactNode {
  switch (block.kind) {
    case "heading": {
      const Tag = block.level === 1 ? "h3" : block.level === 2 ? "h4" : "h5";
      return React.createElement(
        Tag,
        { key: `b-${index}`, className: "reader-heading" },
        <BionicText text={block.text} />,
      );
    }
    case "paragraph":
      return (
        <p key={`b-${index}`} className="reader-paragraph">
          <BionicText text={block.text} />
        </p>
      );
    case "code":
      return (
        <div key={`b-${index}`} className="reader-code" dir="ltr">
          <div className="reader-code-lang">{block.language || "text"}</div>
          <pre>
            <code>{block.text}</code>
          </pre>
        </div>
      );
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return React.createElement(
        Tag,
        { key: `b-${index}`, className: "reader-list" },
        block.items.map((item, itemIndex) => (
          <li key={`b-${index}-i-${itemIndex}`}>
            <BionicText text={item} />
          </li>
        )),
      );
    }
    case "quote":
      return (
        <blockquote key={`b-${index}`} className="reader-quote">
          <BionicText text={block.text} />
        </blockquote>
      );
    case "divider":
      return <hr key={`b-${index}`} className="reader-divider" />;
    default:
      return null;
  }
}

/**
 * Clean full-screen Reader overlay (modal kind "reader"). Uses theme tokens,
 * logical properties for RTL, LTR code blocks, Bionic reading spans, width /
 * line-height / letter-spacing / font-size controls, reading ruler, keyboard
 * PageUp/PageDown/Home/End navigation, Escape close + focus trap. No external
 * fonts or network requests.
 */
export function ReaderOverlay() {
  const { t } = useI18n();
  const titleId = useId();
  const messages = useApp((s) => s.messages);
  const activeTitle = useApp((s) => s.activeTitle);
  const dyslexiaFont = useApp((s) => s.uiPrefs.dyslexiaFont);
  const readingWidth = useApp((s) => s.uiPrefs.readingWidth);
  const readingLineHeight = useApp((s) => s.uiPrefs.readingLineHeight);
  const readingLetterSpacing = useApp((s) => s.uiPrefs.readingLetterSpacing);
  const bionicReading = useApp((s) => s.uiPrefs.bionicReading);
  const readingRuler = useApp((s) => s.uiPrefs.readingRuler);
  const readerFontSize = useApp((s) => s.uiPrefs.readerFontSize);
  const reducedMotion = useApp((s) => s.uiPrefs.reducedMotion);
  const updateUiPrefs = useApp((s) => s.updateUiPrefs);
  const setModal = useApp((s) => s.setModal);

  const shellRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const prefs = useMemo(
    () => ({
      dyslexiaFont,
      readingMode: false,
      readingWidth,
      readingLineHeight,
      readingLetterSpacing,
      bionicReading,
      readingRuler,
      readerFontSize,
    }),
    [dyslexiaFont, readingWidth, readingLineHeight, readingLetterSpacing, bionicReading, readingRuler, readerFontSize],
  );
  const attrs = useMemo(() => readingCssAttrs(prefs), [prefs]);
  const doc = useMemo(() => buildReadingDocument(messages), [messages]);

  const close = useCallback(() => {
    const state = useApp.getState();
    state.setModal(null);
  }, []);

  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !active.closest(".reader-overlay")) {
      previousFocusRef.current = active;
    }
    const focusTarget = shellRef.current || closeRef.current;
    focusTarget?.focus();
    return () => {
      const previous = previousFocusRef.current;
      if (previous && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      const scroll = scrollRef.current;
      if (event.key === "PageDown" && scroll) {
        event.preventDefault();
        scroll.scrollBy({ top: Math.round(scroll.clientHeight * 0.85), behavior: reducedMotion ? "auto" : "smooth" });
        return;
      }
      if (event.key === "PageUp" && scroll) {
        event.preventDefault();
        scroll.scrollBy({ top: -Math.round(scroll.clientHeight * 0.85), behavior: reducedMotion ? "auto" : "smooth" });
        return;
      }
      if (event.key === "Home" && scroll) {
        event.preventDefault();
        scroll.scrollTo({ top: 0, behavior: reducedMotion ? "auto" : "smooth" });
        return;
      }
      if (event.key === "End" && scroll) {
        event.preventDefault();
        scroll.scrollTo({ top: scroll.scrollHeight, behavior: reducedMotion ? "auto" : "smooth" });
        return;
      }
      if (event.key !== "Tab") return;
      const shell = shellRef.current;
      if (!shell) return;
      const nodes = Array.from(
        shell.querySelectorAll<HTMLElement>(
          'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);
      if (nodes.length === 0) {
        event.preventDefault();
        shell.focus();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (!shell.contains(active) || active === first || active === shell) {
          event.preventDefault();
          last.focus();
        }
      } else if (!shell.contains(active) || active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, reducedMotion]);

  const adjustFont = (delta: number) => {
    const next = Math.max(READER_FONT_SIZE_MIN, Math.min(READER_FONT_SIZE_MAX, readerFontSize + delta));
    if (next === readerFontSize) return;
    void updateUiPrefs({ readerFontSize: next });
  };

  const resetReading = () => {
    void updateUiPrefs({ ...DEFAULT_READING_PREFS });
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!readingRuler) return;
    const body = bodyRef.current;
    if (!body) return;
    const rect = body.getBoundingClientRect();
    if (rect.height <= 0) return;
    const y = Math.max(6, Math.min(94, ((event.clientY - rect.top) / rect.height) * 100));
    body.style.setProperty("--reader-ruler-y", `${y.toFixed(1)}%`);
  };

  const overlayStyle = {
    "--reader-font-size": `${readerFontSize}px`,
  } as React.CSSProperties;

  return (
    <div
      className="reader-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-reader-overlay="true"
      style={overlayStyle}
      {...attrs}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="reader-shell" ref={shellRef} tabIndex={-1}>
        <header className="reader-header">
          <div className="reader-head-main">
            <span className="reader-head-icon" aria-hidden="true">
              <IconBook2 size={18} />
            </span>
            <div className="reader-head-text">
              <h2 className="reader-title" id={titleId}>
                {t("reader.title")}
              </h2>
              <div className="reader-subtitle">
                <span className="reader-session-name">{activeTitle || t("reader.subtitle")}</span>
                <span className="reader-dot" aria-hidden="true">
                  ·
                </span>
                <span className="reader-count">{t("reader.messageCount", { count: doc.messages.length })}</span>
              </div>
            </div>
            <div className="reader-head-actions">
              <button
                ref={closeRef}
                type="button"
                className="icon-btn reader-close"
                aria-label={t("reader.close")}
                title={`${t("reader.close")} · ${t("reader.closeHint")}`}
                onClick={close}
              >
                <IconX size={18} />
              </button>
            </div>
          </div>
          <div className="reader-toolbar" role="toolbar" aria-label={t("reader.toolbar")}>
            <div className="reader-control-group reader-font-controls" role="group" aria-label={t("reader.fontSize")}>
              <button
                type="button"
                className="reader-chip reader-chip-icon"
                data-reader-font="dec"
                aria-label={t("reader.fontDecrease")}
                disabled={readerFontSize <= READER_FONT_SIZE_MIN}
                onClick={() => adjustFont(-1)}
              >
                A-
              </button>
              <span className="reader-font-value" data-reader-font-size={readerFontSize} aria-live="polite">
                {readerFontSize}px
              </span>
              <button
                type="button"
                className="reader-chip reader-chip-icon"
                data-reader-font="inc"
                aria-label={t("reader.fontIncrease")}
                disabled={readerFontSize >= READER_FONT_SIZE_MAX}
                onClick={() => adjustFont(1)}
              >
                A+
              </button>
            </div>
            <div className="reader-control-group" role="group" aria-label={t("reader.width")}>
              {READING_WIDTHS.map((width: ReadingWidth) => (
                <button
                  key={width}
                  type="button"
                  className={`reader-chip ${readingWidth === width ? "is-active" : ""}`}
                  data-reader-width={width}
                  aria-pressed={readingWidth === width}
                  onClick={() => void updateUiPrefs({ readingWidth: width })}
                >
                  {t(`accessibility.width.${width}`)}
                </button>
              ))}
            </div>
            <div className="reader-control-group" role="group" aria-label={t("reader.lineHeight")}>
              {READING_LINE_HEIGHTS.map((height: ReadingLineHeight) => (
                <button
                  key={height}
                  type="button"
                  className={`reader-chip ${readingLineHeight === height ? "is-active" : ""}`}
                  data-reader-line-height={height}
                  aria-pressed={readingLineHeight === height}
                  onClick={() => void updateUiPrefs({ readingLineHeight: height })}
                >
                  {t(`accessibility.lineHeight.${height}`)}
                </button>
              ))}
            </div>
            <div className="reader-control-group" role="group" aria-label={t("reader.letterSpacing")}>
              {READING_LETTER_SPACINGS.map((spacing: ReadingLetterSpacing) => (
                <button
                  key={spacing}
                  type="button"
                  className={`reader-chip ${readingLetterSpacing === spacing ? "is-active" : ""}`}
                  data-reader-letter-spacing={spacing}
                  aria-pressed={readingLetterSpacing === spacing}
                  onClick={() => void updateUiPrefs({ readingLetterSpacing: spacing })}
                >
                  {t(`accessibility.letterSpacing.${spacing}`)}
                </button>
              ))}
            </div>
            <div className="reader-control-group reader-toggles">
              <button
                type="button"
                className={`reader-chip reader-toggle ${dyslexiaFont ? "is-active" : ""}`}
                data-reader-toggle="dyslexia"
                aria-pressed={dyslexiaFont}
                onClick={() => void updateUiPrefs({ dyslexiaFont: !dyslexiaFont })}
              >
                {t("reader.dyslexiaFont")}
              </button>
              <button
                type="button"
                className={`reader-chip reader-toggle ${bionicReading ? "is-active" : ""}`}
                data-reader-toggle="bionic"
                aria-pressed={bionicReading}
                onClick={() => void updateUiPrefs({ bionicReading: !bionicReading })}
              >
                {t("reader.bionic")}
              </button>
              <button
                type="button"
                className={`reader-chip reader-toggle ${readingRuler ? "is-active" : ""}`}
                data-reader-toggle="ruler"
                aria-pressed={readingRuler}
                onClick={() => void updateUiPrefs({ readingRuler: !readingRuler })}
              >
                {t("reader.ruler")}
              </button>
              <button type="button" className="reader-chip reader-reset" data-reader-reset onClick={resetReading}>
                <IconRotateClockwise size={13} /> {t("reader.reset")}
              </button>
            </div>
          </div>
          {doc.truncated && (
            <div className="reader-notice" role="status">
              {t("reader.truncated", { count: doc.messages.length })}
            </div>
          )}
        </header>

        <div className="reader-body" ref={bodyRef} onPointerMove={onPointerMove}>
          {readingRuler && <div className="reader-ruler" aria-hidden="true" />}
          <div className="reader-article-wrap" ref={scrollRef}>
            {doc.messages.length === 0 ? (
              <div className="reader-empty" role="status">
                <h3>{t("reader.emptyTitle")}</h3>
                <p>{t("reader.emptyBody")}</p>
              </div>
            ) : (
              <article className="reader-article" aria-label={t("reader.contentLabel")}>
                {doc.messages.map((message) => (
                  <section
                    key={message.key}
                    className={`reader-message reader-message-${message.role}`}
                    data-reader-role={message.role}
                    aria-label={message.role === "user" ? t("reader.roleUser") : t("reader.roleAssistant")}
                  >
                    <header className="reader-message-head">
                      <span className="reader-role">
                        {message.role === "user" ? t("reader.roleUser") : t("reader.roleAssistant")}
                      </span>
                      {message.timestamp !== null && (
                        <time className="reader-time" dateTime={new Date(message.timestamp).toISOString()}>
                          {formatTime(message.timestamp)}
                        </time>
                      )}
                    </header>
                    {!bionicReading ? (
                      <div className="reader-message-markdown">
                        <Markdown>{message.markdown}</Markdown>
                      </div>
                    ) : (
                      <div className="reader-message-blocks">
                        {message.blocks.map((block, index) => renderBlock(block, index))}
                      </div>
                    )}
                  </section>
                ))}
              </article>
            )}
          </div>
        </div>

        <footer className="reader-footer">
          <span>{t("reader.navHint")}</span>
          <span>{t("reader.closeHint")}</span>
        </footer>
      </div>
    </div>
  );
}

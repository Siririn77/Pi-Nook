import React from "react";
import { IconBook2, IconRotateClockwise } from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { getSettingsCategory } from "../lib/settings-registry";
import {
  DEFAULT_READING_PREFS,
  READER_FONT_SIZE_MAX,
  READER_FONT_SIZE_MIN,
  READING_LETTER_SPACINGS,
  READING_LINE_HEIGHTS,
  READING_WIDTHS,
  type ReadingLetterSpacing,
  type ReadingLineHeight,
  type ReadingWidth,
} from "../lib/reading";
import { BionicText } from "./BionicText";

function a11ySectionMeta(id: string, fallbackTitle: string, fallbackDescription: string, t: (key: string) => string) {
  const def = getSettingsCategory("accessibility");
  const found = def?.sections.find((section) => section.id === id);
  const titleKey = `settings.v3.section.accessibility.${id}`;
  const descKey = `settings.v3.sectionDesc.accessibility.${id}`;
  const titleRaw = t(titleKey);
  const descRaw = t(descKey);
  return {
    id,
    title: titleRaw && titleRaw !== titleKey ? titleRaw : found?.title || fallbackTitle,
    description: descRaw && descRaw !== descKey ? descRaw : found?.description || fallbackDescription,
  };
}

function A11ySection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="settings-section a11y-section" data-settings-section={id} tabIndex={-1}>
      <div className="settings-section-head">
        <div className="settings-section-title">{title}</div>
        <div className="settings-section-subtitle">{description}</div>
      </div>
      {children}
    </section>
  );
}

/**
 * Live Accessibility & Reading settings (Settings → Accessibility & Reading).
 * Replaces planned dyslexia/reading shells; motion + contrast remain rendered
 * by SettingsModal right after these two sections so existing hooks stay put.
 */
export function AccessibilitySettings() {
  const { t } = useI18n();
  const uiPrefs = useApp((s) => s.uiPrefs);
  const updateUiPrefs = useApp((s) => s.updateUiPrefs);
  const setModal = useApp((s) => s.setModal);
  const dyslexia = a11ySectionMeta("dyslexia", "Dyslexia", "Dyslexia-friendly typography and spacing.", t);
  const readingMode = a11ySectionMeta("reading-mode", "Reading Mode", "Focused reading layout and width.", t);

  const setReaderFontSize = (next: number) => {
    const clamped = Math.max(READER_FONT_SIZE_MIN, Math.min(READER_FONT_SIZE_MAX, Math.round(next)));
    if (clamped === uiPrefs.readerFontSize) return;
    void updateUiPrefs({ readerFontSize: clamped });
  };

  const resetReading = () => {
    void updateUiPrefs({ ...DEFAULT_READING_PREFS });
  };

  const sampleText = t("accessibility.sampleText");
  const previewBody = t("accessibility.previewBody");

  return (
    <>
      <A11ySection id={dyslexia.id} title={dyslexia.title} description={dyslexia.description}>
        <div className="settings-row">
          <div>
            <div className="settings-label">{t("accessibility.dyslexiaFont")}</div>
            <div className="settings-desc">{t("accessibility.dyslexiaFontDesc")}</div>
          </div>
          <button
            type="button"
            className={`toggle ${uiPrefs.dyslexiaFont ? "is-on" : ""}`}
            onClick={() => void updateUiPrefs({ dyslexiaFont: !uiPrefs.dyslexiaFont })}
            aria-pressed={uiPrefs.dyslexiaFont}
            aria-label={t("accessibility.dyslexiaFont")}
            data-reading-toggle="dyslexia-font"
          >
            <span />
          </button>
        </div>
        <div className="a11y-font-stack" aria-label={t("accessibility.fontStackLabel")}>
          {t("accessibility.fontStack")}
        </div>
        <div className="a11y-preview" data-a11y-preview="dyslexia">
          <div className="a11y-preview-label">{t("accessibility.sampleLabel")}</div>
          <p className="a11y-preview-text a11y-preview-sample">
            {uiPrefs.bionicReading ? <BionicText text={sampleText} /> : sampleText}
          </p>
        </div>
      </A11ySection>

      <A11ySection id={readingMode.id} title={readingMode.title} description={readingMode.description}>
        <div className="settings-row">
          <div>
            <div className="settings-label">{t("accessibility.readingMode")}</div>
            <div className="settings-desc">{t("accessibility.readingModeDesc")}</div>
          </div>
          <button
            type="button"
            className={`toggle ${uiPrefs.readingMode ? "is-on" : ""}`}
            onClick={() => void updateUiPrefs({ readingMode: !uiPrefs.readingMode })}
            aria-pressed={uiPrefs.readingMode}
            aria-label={t("accessibility.readingMode")}
            data-reading-toggle="reading-mode"
          >
            <span />
          </button>
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-label">{t("accessibility.readerFontSize")}</div>
            <div className="settings-desc">{t("accessibility.readerFontSizeDesc")}</div>
          </div>
          <div className="a11y-stepper" role="group" aria-label={t("accessibility.readerFontSize")}>
            <button
              type="button"
              className="btn btn-ghost btn-small a11y-stepper-btn"
              aria-label={t("accessibility.fontSizeDecrease")}
              data-reader-font="dec"
              disabled={uiPrefs.readerFontSize <= READER_FONT_SIZE_MIN}
              onClick={() => setReaderFontSize(uiPrefs.readerFontSize - 1)}
            >
              A-
            </button>
            <span className="a11y-stepper-value" data-reader-font-size={uiPrefs.readerFontSize} aria-live="polite">
              {uiPrefs.readerFontSize}px
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-small a11y-stepper-btn"
              aria-label={t("accessibility.fontSizeIncrease")}
              data-reader-font="inc"
              disabled={uiPrefs.readerFontSize >= READER_FONT_SIZE_MAX}
              onClick={() => setReaderFontSize(uiPrefs.readerFontSize + 1)}
            >
              A+
            </button>
          </div>
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-label">{t("accessibility.readingWidth")}</div>
            <div className="settings-desc">{t("accessibility.readingWidthDesc")}</div>
          </div>
          <div className="segmented" role="group" aria-label={t("accessibility.readingWidth")}>
            {READING_WIDTHS.map((width: ReadingWidth) => (
              <button
                key={width}
                type="button"
                className={uiPrefs.readingWidth === width ? "is-active" : ""}
                aria-pressed={uiPrefs.readingWidth === width}
                data-reading-width={width}
                onClick={() => void updateUiPrefs({ readingWidth: width })}
              >
                {t(`accessibility.width.${width}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-label">{t("accessibility.lineHeight")}</div>
            <div className="settings-desc">{t("accessibility.lineHeightDesc")}</div>
          </div>
          <div className="segmented" role="group" aria-label={t("accessibility.lineHeight")}>
            {READING_LINE_HEIGHTS.map((height: ReadingLineHeight) => (
              <button
                key={height}
                type="button"
                className={uiPrefs.readingLineHeight === height ? "is-active" : ""}
                aria-pressed={uiPrefs.readingLineHeight === height}
                data-reading-line-height={height}
                onClick={() => void updateUiPrefs({ readingLineHeight: height })}
              >
                {t(`accessibility.lineHeight.${height}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-label">{t("accessibility.letterSpacing")}</div>
            <div className="settings-desc">{t("accessibility.letterSpacingDesc")}</div>
          </div>
          <div className="segmented" role="group" aria-label={t("accessibility.letterSpacing")}>
            {READING_LETTER_SPACINGS.map((spacing: ReadingLetterSpacing) => (
              <button
                key={spacing}
                type="button"
                className={uiPrefs.readingLetterSpacing === spacing ? "is-active" : ""}
                aria-pressed={uiPrefs.readingLetterSpacing === spacing}
                data-reading-letter-spacing={spacing}
                onClick={() => void updateUiPrefs({ readingLetterSpacing: spacing })}
              >
                {t(`accessibility.letterSpacing.${spacing}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-label">{t("accessibility.bionicReading")}</div>
            <div className="settings-desc">{t("accessibility.bionicReadingDesc")}</div>
          </div>
          <button
            type="button"
            className={`toggle ${uiPrefs.bionicReading ? "is-on" : ""}`}
            onClick={() => void updateUiPrefs({ bionicReading: !uiPrefs.bionicReading })}
            aria-pressed={uiPrefs.bionicReading}
            aria-label={t("accessibility.bionicReading")}
            data-reading-toggle="bionic"
          >
            <span />
          </button>
        </div>

        <div className="settings-row">
          <div>
            <div className="settings-label">{t("accessibility.readingRuler")}</div>
            <div className="settings-desc">{t("accessibility.readingRulerDesc")}</div>
          </div>
          <button
            type="button"
            className={`toggle ${uiPrefs.readingRuler ? "is-on" : ""}`}
            onClick={() => void updateUiPrefs({ readingRuler: !uiPrefs.readingRuler })}
            aria-pressed={uiPrefs.readingRuler}
            aria-label={t("accessibility.readingRuler")}
            data-reading-toggle="ruler"
          >
            <span />
          </button>
        </div>

        <div className="a11y-reading-preview" data-a11y-preview="reading">
          {uiPrefs.readingRuler && <div className="reader-ruler a11y-ruler-preview" aria-hidden="true" />}
          <div className="a11y-preview-label">{t("accessibility.previewTitle")}</div>
          <p className="a11y-preview-text a11y-preview-body">
            {uiPrefs.bionicReading ? <BionicText text={previewBody} /> : previewBody}
          </p>
        </div>

        <div className="a11y-actions">
          <button
            type="button"
            className="btn btn-accent btn-small a11y-open-reader"
            data-reader-open
            onClick={() => setModal({ kind: "reader" })}
          >
            <IconBook2 size={14} /> {t("accessibility.openReader")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-small a11y-reset-reading"
            data-reading-reset
            onClick={resetReading}
          >
            <IconRotateClockwise size={14} /> {t("accessibility.resetReading")}
          </button>
        </div>
      </A11ySection>
    </>
  );
}

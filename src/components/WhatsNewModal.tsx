import React, { useEffect, useMemo, useState } from "react";
import {
  IconAdjustments,
  IconAt,
  IconBell,
  IconBook,
  IconCamera,
  IconChartBar,
  IconCheck,
  IconClock,
  IconCode,
  IconGitBranch,
  IconHelp,
  IconKey,
  IconLanguage,
  IconMoon,
  IconPalette,
  IconPaperclip,
  IconPuzzle,
  IconRadio,
  IconRoute,
  IconSearch,
  IconSettings,
  IconSparkles,
  IconTarget,
  IconChevronDown,
  IconVolume,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { ModalShell } from "./ModalShell";
import {
  getLatestWhatsNew,
  getPreviousWhatsNewReleases,
  type WhatsNewHighlight,
  type WhatsNewRelease,
} from "../lib/help-content";

const HIGHLIGHT_ICONS: Record<string, React.ReactNode> = {
  paperclip: <IconPaperclip size={17} />,
  volume: <IconVolume size={17} />,
  at: <IconAt size={17} />,
  moon: <IconMoon size={17} />,
  search: <IconSearch size={17} />,
  clock: <IconClock size={17} />,
  target: <IconTarget size={17} />,
  camera: <IconCamera size={17} />,
  route: <IconRoute size={17} />,
  key: <IconKey size={17} />,
  book: <IconBook size={17} />,
  help: <IconHelp size={17} />,
  adjustments: <IconAdjustments size={17} />,
  palette: <IconPalette size={17} />,
  language: <IconLanguage size={17} />,
  puzzle: <IconPuzzle size={17} />,
  chart: <IconChartBar size={17} />,
  radio: <IconRadio size={17} />,
  git: <IconGitBranch size={17} />,
  code: <IconCode size={17} />,
  sparkles: <IconSparkles size={17} />,
  bell: <IconBell size={17} />,
  settings: <IconSettings size={17} />,
  check: <IconCheck size={17} />,
};

function HighlightCard({ highlight }: { highlight: WhatsNewHighlight }) {
  const { t } = useI18n();
  return (
    <article className="whats-new-card" data-highlight-id={highlight.id}>
      <div className="whats-new-card-icon" aria-hidden="true">
        {HIGHLIGHT_ICONS[highlight.icon] || <IconSparkles size={17} />}
      </div>
      <div className="whats-new-card-main">
        <h3 className="whats-new-card-title">{t(highlight.titleKey)}</h3>
        <p className="whats-new-card-body">{t(highlight.bodyKey)}</p>
        {highlight.shortcut && <span className="whats-new-shortcut">{highlight.shortcut}</span>}
      </div>
    </article>
  );
}

function ReleaseSection({ release, latest }: { release: WhatsNewRelease; latest?: boolean }) {
  const { t } = useI18n();
  return (
    <section className="whats-new-release" data-version={release.version}>
      <div className="whats-new-release-head">
        <div className="whats-new-release-title-row">
          <span className={`whats-new-version-badge ${latest ? "is-latest" : ""}`.trim()}>v{release.version}</span>
          {latest && <span className="whats-new-latest-pill">{t("whatsNew.latestBadge")}</span>}
          <span className="whats-new-date" dir="ltr">{release.date}</span>
        </div>
        <h2 className="whats-new-release-title">{t(release.nameKey)}</h2>
        <p className="whats-new-release-subtitle">{t(release.subtitleKey)}</p>
      </div>
      <div className="whats-new-grid">
        {release.highlights.map((highlight) => (
          <HighlightCard key={highlight.id} highlight={highlight} />
        ))}
      </div>
    </section>
  );
}

export function WhatsNewModal() {
  const { t } = useI18n();
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const markWhatsNewSeen = useApp((s) => s.markWhatsNewSeen);
  const reopenOnboarding = useApp((s) => s.reopenOnboarding);
  const openHelp = useApp((s) => s.openHelp);
  const [showOlder, setShowOlder] = useState(false);
  const payload = modal?.kind === "whats-new" ? modal.payload || {} : {};
  const latest = useMemo(() => getLatestWhatsNew(), []);
  const previous = useMemo(() => getPreviousWhatsNewReleases(), []);
  const requested = typeof payload.version === "string" && payload.version.trim()
    ? previous.find((release) => release.version === payload.version.trim()) || null
    : null;

  useEffect(() => {
    setShowOlder(Boolean(requested));
  }, [requested]);

  const close = async () => {
    await markWhatsNewSeen(latest.version);
    setModal(null);
  };

  const runAction = async (action: "spotlight" | "replay-onboarding" | "help") => {
    await markWhatsNewSeen(latest.version);
    if (action === "spotlight") setModal({ kind: "spotlight" });
    else if (action === "replay-onboarding") reopenOnboarding({ replay: true });
    else openHelp();
  };

  return (
    <ModalShell
      title={t("whatsNew.title")}
      subtitle={t("whatsNew.subtitle")}
      size="xlarge"
      className="whats-new-modal"
      onClose={() => void close()}
    >
      <div className="whats-new-modal-body">
        <div className="whats-new-scroll">
          {requested ? (
            <ReleaseSection release={requested} latest={requested.version === latest.version} />
          ) : (
            <>
              <ReleaseSection release={latest} latest />
              {previous.length > 0 && (
                <section className="whats-new-previous">
                  <button
                    type="button"
                    className="whats-new-toggle"
                    aria-expanded={showOlder}
                    aria-controls="whats-new-previous-panel"
                    onClick={() => setShowOlder((value) => !value)}
                  >
                    <IconChevronDown size={15} className={`whats-new-toggle-icon ${showOlder ? "is-open" : ""}`.trim()} />
                    <span>{showOlder ? t("whatsNew.hideOlder") : t("whatsNew.showOlder")}</span>
                    <span className="whats-new-previous-pill">{t("whatsNew.previousBadge")}</span>
                  </button>
                  {showOlder && (
                    <div id="whats-new-previous-panel" className="whats-new-previous-panel">
                      {previous.map((release) => (
                        <ReleaseSection key={release.version} release={release} />
                      ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
        <div className="whats-new-actions">
          <button type="button" className="btn btn-ghost btn-small whats-new-try-spotlight" onClick={() => void runAction("spotlight")}>
            <IconSearch size={14} /> {t("whatsNew.trySpotlight")}
          </button>
          <button type="button" className="btn btn-ghost btn-small whats-new-replay-onboarding" onClick={() => void runAction("replay-onboarding")}>
            <IconSparkles size={14} /> {t("whatsNew.replayOnboarding")}
          </button>
          <button type="button" className="btn btn-ghost btn-small whats-new-open-help" onClick={() => void runAction("help")}>
            <IconHelp size={14} /> {t("whatsNew.openHelp")}
          </button>
          <span className="whats-new-actions-spacer" />
          <button type="button" className="btn btn-accent btn-small whats-new-close-btn" onClick={() => void close()}>
            <IconCheck size={14} /> {t("whatsNew.close")}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

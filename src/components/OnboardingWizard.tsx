import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowLeft,
  IconArrowRight,
  IconBell,
  IconCheck,
  IconCommand,
  IconMap,
  IconPlugConnected,
  IconShieldLock,
  IconSparkles,
} from "@tabler/icons-react";
import { useApp } from "../state/store";
import { useI18n } from "../lib/i18n";
import { ModalShell } from "./ModalShell";
import { getOnboardingSteps, type OnboardingStepId } from "../lib/help-content";

const STEP_ICONS: Record<string, React.ReactNode> = {
  sparkles: <IconSparkles size={34} />,
  map: <IconMap size={34} />,
  plug: <IconPlugConnected size={34} />,
  shield: <IconShieldLock size={34} />,
  command: <IconCommand size={34} />,
  check: <IconCheck size={34} />,
  bell: <IconBell size={34} />,
};

function isStepId(value: unknown): value is OnboardingStepId {
  return value === "welcome" || value === "modes" || value === "providers" || value === "privacy" || value === "workflow" || value === "done";
}

export function OnboardingWizard() {
  const { t } = useI18n();
  const modal = useApp((s) => s.modal);
  const setModal = useApp((s) => s.setModal);
  const pushModal = useApp((s) => s.pushModal);
  const completeOnboarding = useApp((s) => s.completeOnboarding);
  const steps = useMemo(() => getOnboardingSteps(), []);
  const payload = modal?.kind === "onboarding" ? modal.payload || {} : {};
  const initialIndex = isStepId(payload.step) ? steps.findIndex((step) => step.id === payload.step) : 0;
  const [index, setIndex] = useState(Math.max(0, initialIndex));
  const contentRef = useRef<HTMLDivElement>(null);
  const step = steps[index] || steps[0];
  const isLast = index === steps.length - 1;
  const isFirst = index === 0;

  useEffect(() => {
    setIndex(Math.max(0, initialIndex));
  }, [initialIndex]);

  useEffect(() => {
    const el = contentRef.current;
    if (el && typeof el.scrollTo === "function") {
      el.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    }
  }, [index]);

  const finish = async () => {
    await completeOnboarding();
    setModal(null);
  };

  const skip = async () => {
    await completeOnboarding();
    setModal(null);
  };

  const next = () => {
    if (isLast) {
      void finish();
      return;
    }
    setIndex((value) => Math.min(steps.length - 1, value + 1));
  };

  const back = () => {
    setIndex((value) => Math.max(0, value - 1));
  };

  const openProviders = async () => {
    await completeOnboarding();
    pushModal({ kind: "providers" });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        setIndex((value) => Math.min(steps.length - 1, value + 1));
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        setIndex((value) => Math.max(0, value - 1));
      } else if (event.key === "Home") {
        event.preventDefault();
        setIndex(0);
      } else if (event.key === "End") {
        event.preventDefault();
        setIndex(steps.length - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [steps.length]);

  return (
    <ModalShell
      title={t("onboarding.title")}
      subtitle={t("onboarding.subtitle")}
      size="large"
      className="onboarding-modal"
      onClose={() => void skip()}
    >
      <div
        className="onboarding-wizard"
        data-step={step.id}
        data-step-index={index}
        data-replay={payload.replay === true ? "true" : "false"}
      >
        <div className="onboarding-progress">
          <div className="onboarding-dots" role="list" aria-label={t("onboarding.progress", { current: index + 1, total: steps.length })}>
            {steps.map((item, itemIndex) => (
              <span
                key={item.id}
                role="listitem"
                className={`onboarding-dot ${itemIndex === index ? "is-current" : ""} ${itemIndex < index ? "is-done" : ""}`.trim()}
                aria-current={itemIndex === index ? "step" : undefined}
                data-step-id={item.id}
              />
            ))}
          </div>
          <span className="onboarding-counter" aria-live="polite">
            {t("onboarding.progress", { current: index + 1, total: steps.length })}
          </span>
        </div>

        <div ref={contentRef} className="onboarding-content" aria-live="polite">
          <div className="onboarding-hero" data-icon={step.icon} aria-hidden="true">
            {STEP_ICONS[step.icon] || <IconSparkles size={34} />}
          </div>
          <h2 className="onboarding-step-title">{t(step.titleKey)}</h2>
          <p className="onboarding-step-body">{t(step.bodyKey)}</p>
          <ul className="onboarding-points">
            {step.pointKeys.map((pointKey) => (
              <li key={pointKey} className="onboarding-point">
                <IconCheck size={15} aria-hidden="true" />
                <span>{t(pointKey)}</span>
              </li>
            ))}
          </ul>

          {step.action === "providers" && (
            <div className="onboarding-provider-cta">
              <button type="button" className="btn btn-ghost btn-small onboarding-provider-connect" onClick={() => void openProviders()}>
                <IconPlugConnected size={14} /> {t("onboarding.providers.connect")}
              </button>
              <span className="onboarding-provider-hint">{t("onboarding.providers.hint")}</span>
            </div>
          )}

          {step.id === "done" && (
            <div className="onboarding-replay-note">
              <IconBell size={14} aria-hidden="true" />
              <span>{t("onboarding.replayNote")}</span>
            </div>
          )}
        </div>

        <div className="onboarding-footer">
          <button type="button" className="btn btn-ghost btn-small onboarding-skip" onClick={() => void skip()}>
            {t("onboarding.skip")}
          </button>
          <div className="onboarding-nav">
            <button
              type="button"
              className="btn btn-ghost btn-small onboarding-back"
              onClick={back}
              disabled={isFirst}
              aria-label={t("onboarding.back")}
            >
              <IconArrowLeft size={14} className="rtl-flip" /> {t("onboarding.back")}
            </button>
            {isLast ? (
              <button type="button" className="btn btn-accent btn-small onboarding-finish" onClick={() => void finish()}>
                <IconCheck size={14} /> {t("onboarding.finish")}
              </button>
            ) : (
              <button type="button" className="btn btn-accent btn-small onboarding-next" onClick={next}>
                {t("onboarding.next")} <IconArrowRight size={14} className="rtl-flip" />
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

import React, { useMemo } from "react";
import { useApp } from "../state/store";
import { NOOK_LABELS, nookStateFromSession, type NookState } from "../lib/nook";
import restState from "../assets/nook/rest.svg";
import thinkState from "../assets/nook/think.svg";
import workTypeState from "../assets/nook/work-type.svg";
import workStudyState from "../assets/nook/work-study.svg";
import workPlanState from "../assets/nook/work-plan.svg";
import swarmState from "../assets/nook/swarm.svg";

const NOOK_IMAGES: Record<NookState, string> = {
  rest: restState,
  think: thinkState,
  "work-type": workTypeState,
  "work-study": workStudyState,
  "work-plan": workPlanState,
  swarm: swarmState,
};

const NOOK_STATES: NookState[] = ["rest", "think", "work-type", "work-study", "work-plan", "swarm"];

export function NookCompanion() {
  const busy = useApp((s) => s.busy);
  const compacting = useApp((s) => s.compacting);
  const toolExec = useApp((s) => s.toolExec);
  const swarmGroups = useApp((s) => s.swarmGroups);

  const state = useMemo(
    () => nookStateFromSession({ busy, compacting, toolExec, swarmGroups }),
    [busy, compacting, toolExec, swarmGroups],
  );
  const label = NOOK_LABELS[state];

  return (
    <div
      className="nook-companion"
      data-state={state}
      title={`Nook · ${label}`}
      role="img"
      aria-label={`Nook — ${label}`}
    >
      <span className="nook-aura" aria-hidden="true" />
      {NOOK_STATES.map((item) => (
        <img
          key={item}
          src={NOOK_IMAGES[item]}
          alt=""
          draggable={false}
          aria-hidden="true"
          className={`nook-state ${item === state ? "is-active" : ""}`}
        />
      ))}
    </div>
  );
}

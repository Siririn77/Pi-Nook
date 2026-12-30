import type { NookState } from "./nook";
import type { SwarmAgentState, SwarmGroupState } from "../types";

export type OfficeZone = "desk" | "lounge" | "board" | "corner" | "couch" | "bed";

export interface OfficeAgentPlacement {
  key: string;
  groupId: string;
  groupTitle: string;
  agentId: string;
  displayName: string;
  role: string;
  status: SwarmAgentState["status"];
  activity: string;
  zone: OfficeZone;
  pose: NookState;
  action: string;
  sleeping: boolean;
  moving: boolean;
  awaitingDecision: boolean;
  x: number;
  y: number;
  agent: SwarmAgentState;
}

export interface OfficeScene {
  placements: OfficeAgentPlacement[];
  active: boolean;
  live: boolean;
  awaitingCount: number;
  runningCount: number;
  sleepingCount: number;
  zones: Record<OfficeZone, OfficeAgentPlacement[]>;
}

interface ZoneSlot {
  x: number;
  y: number;
}

/**
 * Anchor slots (in % of the room stage) for each office zone. Slots are laid
 * out deterministically so the same swarm state always yields the same scene.
 */
const ZONE_SLOTS: Record<OfficeZone, ZoneSlot[]> = {
  desk: [
    { x: 14, y: 42 },
    { x: 28.4, y: 42 },
    { x: 42.8, y: 42 },
    { x: 57.2, y: 42 },
    { x: 71.6, y: 42 },
    { x: 86, y: 42 },
    { x: 34, y: 59 },
    { x: 44, y: 59 },
  ],
  lounge: [
    { x: 14, y: 68 },
    { x: 20, y: 70 },
    { x: 26, y: 68 },
    { x: 17, y: 76 },
    { x: 23, y: 77 },
  ],
  board: [
    { x: 64, y: 60 },
    { x: 72, y: 60 },
    { x: 80, y: 60 },
    { x: 68, y: 65 },
    { x: 76, y: 65 },
  ],
  corner: [
    { x: 90, y: 60 },
    { x: 94, y: 65 },
    { x: 88, y: 65 },
  ],
  couch: [
    { x: 30, y: 82 },
    { x: 37, y: 82 },
    { x: 44, y: 82 },
    { x: 33.5, y: 88 },
    { x: 40.5, y: 88 },
  ],
  bed: [
    { x: 72, y: 81 },
    { x: 82, y: 81 },
    { x: 92, y: 81 },
    { x: 77, y: 88 },
    { x: 87, y: 88 },
  ],
};

function activityTool(activity: string | undefined): string {
  const value = String(activity || "").toLowerCase();
  if (value.startsWith("tool ")) return value.slice(5).trim();
  return "";
}

/**
 * Map a live agent status/activity to its office zone, pose and micro-action.
 * Pure and deterministic — unit-tested without React.
 */
export function officePlacementForAgent(
  agent: SwarmAgentState,
  groupId: string,
  groupTitle: string,
  index: number,
): Omit<OfficeAgentPlacement, "x" | "y"> {
  const displayName = agent.displayName || agent.id;
  const awaiting = Boolean(agent.awaitingDecision && !agent.discarded);
  let zone: OfficeZone = "desk";
  let pose: NookState = "think";
  let action = "Working";
  let sleeping = false;
  let moving = false;

  if (awaiting) {
    zone = "board";
    pose = "ask";
    action = "Needs decision";
  } else if (agent.status === "queued") {
    zone = "lounge";
    pose = "rest";
    action = "Waiting for a slot";
  } else if (agent.status === "running") {
    zone = "desk";
    const tool = activityTool(agent.activity);
    if (tool === "bash" || tool === "terminal") {
      pose = "terminal";
      action = "Running terminal";
    } else if (["edit", "write"].includes(tool || agent.activity || "")) {
      pose = "work-type";
      action = "Editing files";
    } else if (["read", "grep", "find", "ls", "web_search", "web_fetch", "lsp", "skills", "memory"].includes(tool)) {
      pose = "work-study";
      action = tool === "memory" || tool === "skills" || tool === "lsp" ? "Consulting notes" : "Reading";
    } else if (agent.activity === "writing") {
      pose = "work-type";
      action = "Writing";
    } else if (agent.activity === "thinking" || agent.activity === "starting" || agent.activity === "calling tool") {
      pose = "think";
      action = agent.activity === "starting" ? "Starting up" : "Thinking";
    } else {
      pose = "work-type";
      action = agent.activity ? String(agent.activity) : "Working";
    }
  } else if (agent.status === "failed" || agent.status === "aborted") {
    zone = "corner";
    pose = "error";
    action = agent.status === "aborted" ? "Aborted" : "Hit an error";
  } else if (agent.status === "completed" || agent.discarded) {
    zone = "bed";
    pose = "sleep";
    action = agent.discarded ? "Worktree discarded · asleep" : "Done · asleep";
    sleeping = true;
  } else if (agent.status === "recalled" || agent.status === "cancelled" || agent.status === "skipped") {
    zone = "couch";
    pose = "rest";
    action =
      agent.status === "recalled"
        ? "Recalled · sitting down"
        : agent.status === "cancelled"
          ? "Cancelled · sitting down"
          : "Skipped";
  } else {
    zone = "lounge";
    pose = "rest";
    action = String(agent.status);
  }

  return {
    key: `${groupId}:${agent.id}`,
    groupId,
    groupTitle,
    agentId: agent.id,
    displayName,
    role: agent.role,
    status: agent.status,
    activity: String(agent.activity || ""),
    zone,
    pose,
    action,
    sleeping,
    moving,
    awaitingDecision: awaiting,
    agent,
  };
}

/**
 * Build the whole office scene from the current Mission Control groups.
 * Completed/discarded agents sleep in the bed zone; recalled/cancelled agents
 * sit on the couch; failed agents wait in the corner; awaiting decision agents
 * stand by the board; running agents work at desks; queued agents wait in the
 * lounge. Slots are per-zone and deterministic by agent input order.
 */
export function buildOfficeScene(groups: SwarmGroupState[]): OfficeScene {
  const list = Array.isArray(groups) ? groups : [];
  const zoneCounts: Record<OfficeZone, number> = { desk: 0, lounge: 0, board: 0, corner: 0, couch: 0, bed: 0 };
  const zones: Record<OfficeZone, OfficeAgentPlacement[]> = {
    desk: [],
    lounge: [],
    board: [],
    corner: [],
    couch: [],
    bed: [],
  };
  const placements: OfficeAgentPlacement[] = [];
  for (const group of list) {
    const agents = Array.isArray(group.agents) ? group.agents : [];
    for (const agent of agents) {
      const base = officePlacementForAgent(agent, group.id, group.title, placements.length);
      const zoneIndex = zoneCounts[base.zone];
      zoneCounts[base.zone] += 1;
      const slots = ZONE_SLOTS[base.zone];
      const slot = slots[zoneIndex % slots.length];
      const wrap = Math.floor(zoneIndex / slots.length);
      const x = slot.x + (wrap % 2 === 0 ? 0 : 2);
      const y = slot.y + Math.min(8, wrap * 2);
      const placed: OfficeAgentPlacement = { ...base, x, y };
      placements.push(placed);
      zones[base.zone].push(placed);
    }
  }
  const runningCount = placements.filter((item) => item.status === "running" && !item.awaitingDecision).length;
  const awaitingCount = placements.filter((item) => item.awaitingDecision).length;
  const asleep = placements.filter((item) => item.sleeping).length;
  return {
    placements,
    active: runningCount > 0 || awaitingCount > 0 || placements.some((item) => item.status === "queued"),
    live: runningCount > 0 || awaitingCount > 0,
    awaitingCount,
    runningCount,
    sleepingCount: asleep,
    zones,
  };
}

export const OFFICE_ZONE_LABELS: Record<OfficeZone, string> = {
  desk: "Desks",
  lounge: "Lounge",
  board: "Decision board",
  corner: "Corner",
  couch: "Couch",
  bed: "Bedroom",
};

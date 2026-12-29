/**
 * Cross-extension bridge. All extensions share one global object keyed by Symbol.for
 * so load order does not matter and jiti module duplication is harmless.
 */

export interface PlanInfo {
	active: boolean;
	steps: number;
	title: string;
	updatedAt: number | null;
	hasPlan: boolean;
}

export interface TodoItemView {
	id: number;
	title: string;
	details: string;
	status: "pending" | "in_progress" | "done" | "blocked";
	report?: string;
	startedAt?: number;
	completedAt?: number;
	updatedAt: number;
}

export interface TodoReportView {
	id: number;
	title: string;
	report: string;
	status: "done" | "blocked";
	at: number;
}

export interface TodoStats {
	total: number;
	done: number;
	inProgress: number;
	blocked: number;
	pending: number;
	percent: number;
	current: TodoItemView | null;
	next: TodoItemView | null;
	lastReport: TodoReportView | null;
	items: TodoItemView[];
	updatedAt: number | null;
}

export interface MemoryStats {
	files: number;
	chars: number;
	updatedAt: number | null;
}

export interface PlanBridge {
	info(): PlanInfo;
	toggle(ctx: any): void;
	openMenu(ctx: any): Promise<void>;
	clear(ctx: any): void;
}

export interface MemoryBridge {
	stats(): MemoryStats;
	openMenu(ctx: any): Promise<void>;
	review(ctx: any): void;
	agents(ctx: any): Promise<void>;
}

export interface TodoBridge {
	stats(): TodoStats;
	openMenu(ctx: any, selectedId?: number): Promise<void>;
}

export interface CockpitBridge {
	plan?: PlanBridge;
	memory?: MemoryBridge;
	todo?: TodoBridge;
	refresh?: () => void;
}

const BRIDGE_KEY = Symbol.for("pi.cockpit.bridge");

function root(): any {
	return globalThis as any;
}

export function getBridge(): CockpitBridge {
	const g = root();
	const existing = g[BRIDGE_KEY];
	if (existing && typeof existing === "object") return existing as CockpitBridge;
	const created: CockpitBridge = {};
	g[BRIDGE_KEY] = created;
	return created;
}

export function updateBridge(patch: Partial<CockpitBridge>): CockpitBridge {
	const bridge = getBridge();
	for (const key of Object.keys(patch) as Array<keyof CockpitBridge>) {
		const value = patch[key];
		if (value !== undefined) (bridge as any)[key] = value;
	}
	return bridge;
}

export function refreshCockpit(): void {
	try {
		getBridge().refresh?.();
	} catch {
		// no cockpit UI loaded / not started yet
	}
}

export function emptyTodoStats(): TodoStats {
	return {
		total: 0,
		done: 0,
		inProgress: 0,
		blocked: 0,
		pending: 0,
		percent: 0,
		current: null,
		next: null,
		lastReport: null,
		items: [],
		updatedAt: null,
	};
}

export function emptyPlanInfo(): PlanInfo {
	return { active: false, steps: 0, title: "", updatedAt: null, hasPlan: false };
}

export function emptyMemoryStats(): MemoryStats {
	return { files: 0, chars: 0, updatedAt: null };
}

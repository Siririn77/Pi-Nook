/**
 * context — live reload for Pi Nook context/compaction settings.
 *
 * Pi keeps a settings snapshot in memory, so edits to settings.json
 * (compaction.reserveTokens / keepRecentTokens / modelOverrides) only take
 * effect after a reload. Pi Nook writes the file in main and calls
 * `/nook-context-reload`; this command runs the standard ctx.reload() flow
 * while idle and defers to agent_settled when a run is in progress.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const RELOAD_COMMAND = "nook-context-reload";

export default function contextExtension(pi: ExtensionAPI) {
	let pendingReload = false;

	pi.registerCommand(RELOAD_COMMAND, {
		description: "Reload Pi runtime to apply context and compaction settings",
		handler: async (_args: string, ctx: any) => {
			if (!ctx?.isIdle || ctx.isIdle()) {
				await ctx.reload();
				return;
			}
			pendingReload = true;
		},
	});

	pi.on("agent_settled", () => {
		if (!pendingReload) return;
		pendingReload = false;
		pi.sendUserMessage(`/${RELOAD_COMMAND}`, { expandPromptTemplates: true });
	});
}

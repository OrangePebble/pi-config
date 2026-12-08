import { InteractiveMode, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Loader, type Component } from "@earendil-works/pi-tui";
import { patch, target } from "../lib/pi-patcher/index.ts";
import type { CellKind } from "./actions.ts";
import type { CellAction } from "./registry.ts";

/** Private transcript fields; never resolve a target by matching displayed text. */
interface NavigationCell {
	messageId?: string;
	timestamp?: string;
	lastMessage?: { timestamp?: number };
	toolCallId?: string;
}

const COMMAND = "cell-navigate";

export function installNavigation(pi: ExtensionAPI): (kind: CellKind, cell: Component) => CellAction[] {
	let context: ExtensionContext | undefined;
	// Restored cells get entry metadata; live user cells normally get neither an ID nor
	// a timestamp. Preserve the source message's timestamp as it enters the transcript.
	patch(target<object, [message: { role: string; timestamp: number }, options?: { messageId?: string; timestamp?: string }], void>({
		id: "InteractiveMode.addMessageToChat",
		host: () => InteractiveMode.prototype,
		key: "addMessageToChat",
	}), {
		owner: "cell-actions.navigation",
		around(next, message, options) {
			if (message.role === "user" && !options?.timestamp && Number.isFinite(message.timestamp)) {
				options = { ...options, timestamp: new Date(message.timestamp).toISOString() };
			}
			next(message, options);
		},
	});
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode === "tui") context = ctx;
	});
	pi.on("session_shutdown", (_event, ctx) => {
		if (ctx.mode === "tui") context = undefined;
	});

	pi.registerCommand(COMMAND, {
		description: "Navigate or fork from a transcript cell (used by cell actions)",
		handler: async (args, ctx) => {
			const [operation, sessionId, entryId] = args.trim().split(/\s+/);
			if ((operation !== "rewind" && operation !== "fork") || !entryId || sessionId !== ctx.sessionManager.getSessionId()) {
				ctx.ui.notify("This cell's session is no longer active", "warning");
				return;
			}
			if (!ctx.isIdle()) {
				ctx.ui.notify("Rewind and Fork are available when idle", "info");
				return;
			}
			const entry = ctx.sessionManager.getBranch().find((entry) => entry.id === entryId);
			if (!entry || entry.type !== "message" || !["user", "assistant", "toolResult"].includes(entry.message.role)) {
				ctx.ui.notify("This cell is no longer on the active branch", "warning");
				return;
			}
			if (operation === "fork") {
				await ctx.fork(entryId, { position: entry.message.role === "user" ? "before" : "at" });
				return;
			}
			// Like /tree, selecting the current non-user leaf does not navigate.
			if (entry.message.role !== "user" && ctx.sessionManager.getLeafId() === entryId) {
				ctx.ui.notify("Already at this point", "info");
				return;
			}
			// navigateTree is the API, not /tree's selector UI: collect its options here.
			let summarize = false;
			let customInstructions: string | undefined;
			if (!pi.getSettings().branchSummary?.skipPrompt) {
				while (true) {
					const choice = await ctx.ui.select("Summarize branch?", [
						"No summary", "Summarize", "Summarize with custom prompt",
					]);
					if (choice === undefined) return;
					summarize = choice !== "No summary";
					if (choice === "Summarize with custom prompt") {
						customInstructions = await ctx.ui.editor("Custom summarization instructions");
						if (customInstructions === undefined) continue;
					}
					break;
				}
			}
			// Dialogs yield control: recheck busy state and target before changing history.
			if (!ctx.isIdle() || sessionId !== ctx.sessionManager.getSessionId() ||
				!ctx.sessionManager.getBranch().some((entry) => entry.id === entryId)) {
				ctx.ui.notify("Session changed or became busy; navigation cancelled", "warning");
				return;
			}
			if (!summarize) {
				await ctx.navigateTree(entryId, { summarize, customInstructions });
				return;
			}
			// Keep the progress UI until the native operation settles, including after
			// Escape, so cancelled summarization cannot continue invisibly in the background.
			const outcome = await ctx.ui.custom<{ error?: unknown; cancelled: boolean }>((tui, theme, keybindings, done) => {
				let cancelled = false;
				let settled = false;
				const loader = new Loader(tui, (text) => theme.fg("accent", text),
					(text) => theme.fg("dim", text), "Summarizing branch… (esc to cancel)");
				const finish = (error?: unknown) => {
					settled = true;
					loader.stop();
					done({ error, cancelled });
				};
				void ctx.navigateTree(entryId, { summarize, customInstructions }).then(() => finish(), finish);
				return {
					render: (width: number) => loader.render(width),
					invalidate: () => loader.invalidate(),
					handleInput: (data: string) => {
						if (!settled && !cancelled && keybindings.matches(data, "tui.select.cancel")) {
							cancelled = true;
							loader.setMessage("Cancelling branch summary…");
							ctx.abort(); // Pi's abort also cancels its branch-summary controller.
						}
					},
					dispose: () => loader.stop(),
				};
			});
			if (outcome.error) throw outcome.error;
			if (outcome.cancelled) ctx.ui.notify("Branch summarization cancelled", "info");
		},
	});

	return (kind, component) => {
		const ctx = context;
		if (!ctx || !["user", "assistant", "tool"].includes(kind)) return [];
		const cell = component as unknown as NavigationCell;
		const branch = ctx.sessionManager.getBranch();
		const matches = branch.filter((entry) => {
			if (entry.type !== "message") return false;
			if (kind === "tool") return entry.message.role === "toolResult" && entry.message.toolCallId === cell.toolCallId;
			if (entry.message.role !== kind) return false;
			if (cell.messageId) return entry.id === cell.messageId;
			// Live cells lack entry IDs. Source timestamps survive persistence; require
			// a unique match, never match by displayed text (which may be duplicated).
			const timestamp = kind === "user" ? Date.parse(cell.timestamp ?? "") : cell.lastMessage?.timestamp;
			return timestamp !== undefined && entry.message.timestamp === timestamp;
		});
		const entryId = matches.length === 1 ? matches[0].id : undefined;
		const pendingTool = kind === "tool" && cell.toolCallId && branch.some((entry) =>
			entry.type === "message" && entry.message.role === "assistant" &&
			entry.message.content.some((block) => block.type === "toolCall" && block.id === cell.toolCallId));
		if (!entryId && !pendingTool && !(kind === "assistant" && !ctx.isIdle())) return [];
		const sessionId = ctx.sessionManager.getSessionId();
		const disabled = () => context !== ctx || !ctx.isIdle() || !entryId ||
			ctx.sessionManager.getSessionId() !== sessionId || !ctx.sessionManager.getBranch().some((entry) => entry.id === entryId);
		return (["rewind", "fork"] as const).map((operation) => ({
			label: operation,
			disabled,
			run: async () => {
				if (disabled()) return "Rewind and Fork are available when idle";
				// Commands receive the native session-navigation API. Dispatch only after the
				// overlay closes; never queue this as a prompt during an active agent turn.
				pi.sendUserMessage(`/${COMMAND} ${operation} ${sessionId} ${entryId}`, { expandPromptTemplates: true });
				return "";
			},
		}));
	};
}

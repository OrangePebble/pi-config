/**
 * cell-actions settings, read from pi's settings files: the global `settings.json` in the agent
 * directory, then the project's `.pi/settings.json`, under the `cellActions` key:
 *
 *   "cellActions": { "copyMarkdown": "rendered" }
 *
 * - `copyMarkdown`: what a selection of Markdown copies. `rendered` (default) copies the text as
 *   drawn, without Markdown syntax but with list bullets and quote bars. `source` copies the
 *   Markdown it came from, and tables as Markdown rows when whole rows are selected.
 *
 * Read live with a short cache, so an edit applies within a second.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { CopyMode } from "./source-text.ts";

interface Settings {
	copyMarkdown: CopyMode;
}

const TTL_MS = 1000;
/** On globalThis so every module copy reads the cwd the UI session set, and one cache. */
const STATE = Symbol.for("pi-cell-actions/settings");
interface State {
	cwd?: string;
	cached?: Settings;
	readAt: number;
}
const state: State = ((globalThis as typeof globalThis & { [STATE]?: State })[STATE] ??= { readAt: 0 });

export function setSettingsCwd(cwd: string | undefined): void {
	state.cwd = cwd;
	state.cached = undefined;
}

function section(path: string): Record<string, unknown> {
	if (!existsSync(path)) return {};
	try {
		const value = (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>).cellActions;
		return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
	} catch {
		// A hand-edited file with a typo must not break copying.
		return {};
	}
}

export function settings(): Settings {
	const now = Date.now();
	if (state.cached && now - state.readAt < TTL_MS) return state.cached;
	const cwd = state.cwd;
	const merged = { ...section(join(getAgentDir(), "settings.json")), ...(cwd ? section(join(cwd, ".pi", "settings.json")) : {}) };
	state.cached = { copyMarkdown: merged.copyMarkdown === "source" ? "source" : "rendered" };
	state.readAt = now;
	return state.cached;
}

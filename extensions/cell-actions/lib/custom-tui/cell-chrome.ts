/**
 * The chrome every tool cell shares: the row that says how much a cell hides and how to open it,
 * the marks before a live or failed word, and the duration every cell prints.
 *
 *   ⋮ 12 more lines ctrl+o       under the rows a cell kept, when it keeps the head
 *   ⋮ 12 earlier lines ctrl+o    above the rows a cell kept, when it keeps the tail
 *
 * A cell that keeps the head holds a document: a file's content, a report body, a match list. A
 * cell that keeps the tail holds a stream: command output, a script's output. The marker keeps one
 * shape either way, so a reader learns it once. The key comes from the host's keybindings, never
 * from the cell.
 */

/** The keybinding that opens a collapsed cell. */
const EXPAND = "app.tools.expand";
/** What the marker shows when the cell cannot ask the host for its binding. */
export const EXPAND_FALLBACK = "ctrl+o";
/** The mark before a live word, for a cell that cannot animate a spinner. */
export const LIVE_MARK = "✳";

/** The part of pi's render context a marker reads. A context without it falls back. */
export interface KeyHints {
	keyText?(keybinding: typeof EXPAND): string;
	keyHint?(keybinding: typeof EXPAND, description: string): string;
}

/** The theme methods the chrome uses, so a test can pass a plain stand-in. */
export interface ChromeTheme {
	fg(color: string, text: string): string;
}

const ANSI = /\x1b\[[0-9;:]*m/g;
const line = (count: number) => (count === 1 ? "line" : "lines");

/**
 * The host's key for `app.tools.expand`: `keyText` when the context answers it, else the key inside
 * `keyHint`, else `ctrl+o`. A context that reports no key for the id falls back, so a marker never
 * ends up with the description alone.
 */
export function expandKey(hints?: KeyHints): string {
	const text = hints?.keyText?.(EXPAND);
	if (text !== undefined) return text.trim() || EXPAND_FALLBACK;
	const hint = hints?.keyHint?.(EXPAND, "");
	return hint?.replace(ANSI, "").trim() || EXPAND_FALLBACK;
}

/** `⋮ 12 more lines`, for a cell a click opens and no keybinding does. */
export function moreCount(hidden: number): string {
	return `⋮ ${hidden} more ${line(hidden)}`;
}

/** `⋮ 12 earlier lines`, for a cell a click opens and no keybinding does. */
export function earlierCount(hidden: number): string {
	return `⋮ ${hidden} earlier ${line(hidden)}`;
}

/** `⋮ 12 more lines ctrl+o`, as plain text: the row under the rows a cell kept. */
export function moreText(hidden: number, hints?: KeyHints): string {
	return `${moreCount(hidden)} ${expandKey(hints)}`;
}

/** `⋮ 12 earlier lines ctrl+o`, as plain text: the row above the rows a cell kept. */
export function earlierText(hidden: number, hints?: KeyHints): string {
	return `${earlierCount(hidden)} ${expandKey(hints)}`;
}

/** {@link moreText} in the dim colour a cell's markers use. */
export function moreLines(theme: ChromeTheme, hidden: number, hints?: KeyHints): string {
	return theme.fg("dim", moreText(hidden, hints));
}

/** {@link earlierText} in the dim colour a cell's markers use. */
export function earlierLines(theme: ChromeTheme, hidden: number, hints?: KeyHints): string {
	return theme.fg("dim", earlierText(hidden, hints));
}

/** `✳ running`: a live state's mark and its plain word, for a cell with no spinner of its own. */
export function liveWord(word: string): string {
	return `${LIVE_MARK} ${word}`;
}

/**
 * `103ms` below a second, `4.2s` below a minute, then `1m 30s` and `2h 3m 4s`.
 * Milliseconds keep the detail of a fast nested call, which `0.1s` would round away.
 */
export function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)}ms`;
	const seconds = ms / 1000;
	if (seconds < 60) return `${seconds.toFixed(1)}s`;
	const total = Math.floor(seconds);
	const minutes = Math.floor(total / 60);
	if (minutes < 60) return `${minutes}m ${total % 60}s`;
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${total % 60}s`;
}

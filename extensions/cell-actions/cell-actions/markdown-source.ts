/**
 * Selection source for pi's `Markdown`. pi draws each top-level token as lines that it then wraps
 * to the width; this rebuilds that layout from outside (private `renderToken`, the same call pi
 * makes) and checks it against the lines on screen, so any mismatch copies as drawn.
 *
 * A unit is one logical line: a token's line as rendered at an unbounded width, so a paragraph,
 * a list item or a quote line is one unit however many rows it wraps to. Wrapped rows are placed
 * in their logical line by text, skipping the continuation indent and quote bars pi draws.
 *
 * `copyMarkdown: "rendered"` copies the logical text. `"source"` maps it back to the token's raw
 * Markdown by aligning the two: rendered text is mostly the raw with syntax dropped. A selection
 * that starts and ends on word boundaries takes the syntax around it, so a whole bold word copies
 * as `**word**` and a link as `[text](url)`.
 */

import { type Markdown, stripTerminalSequences, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { SelectedLine } from "./selection-source.ts";
import { settings } from "./settings.ts";
import { copyRows, type CopyMode, layRows, plainUnit, type RowPlace, sameLine, type Unit } from "./source-text.ts";

interface Token {
	type: string;
	raw: string;
}

/** The private `Markdown` state this reads. */
interface MarkdownInternals {
	paddingX: number;
	paddingY: number;
	cachedWidth?: number;
	cachedLines?: readonly string[];
	cachedTokens?: WeakRef<{ source: string; tokens: Token[] }>;
	renderToken(token: Token, width: number, nextTokenType: string | undefined): string[];
}

/** Wide enough that nothing wraps. */
const UNBOUNDED = 1_000_000;

const IMAGE = /\x1b_G|\x1b\]1337;File=/;

/** Row places by rendered output. Only layouts that matched are kept; a miss is tried again next copy. */
const layouts = new WeakMap<readonly string[], (RowPlace | undefined)[]>();

export function copyMarkdown(markdown: Markdown, lines: readonly SelectedLine[], rendered: readonly string[]): string | undefined {
	let places = layouts.get(rendered);
	if (!places) {
		places = layout(markdown as unknown as MarkdownInternals, rendered);
		if (!places) return undefined;
		layouts.set(rendered, places);
	}
	return copyRows(layRows(rendered, places), lines, settings().copyMarkdown);
}

function tokensOf(markdown: MarkdownInternals): Token[] | undefined {
	const tokens = markdown.cachedTokens?.deref()?.tokens;
	if (tokens) return tokens;
	// The tokens are held weakly and may be gone, or never parsed when something else draws the
	// text; a fresh render parses them. It keeps the last width, so the next frame reuses it.
	const width = markdown.cachedWidth ?? 80;
	markdown.cachedLines = undefined;
	(markdown as unknown as Markdown).render(width);
	return markdown.cachedTokens?.deref()?.tokens;
}

/**
 * The text `markdown` draws, one logical line per line: what its rows show before wrapping. For
 * components that redraw a Markdown's text behind chrome of their own.
 */
export function logicalText(markdown: Markdown): string | undefined {
	const internals = markdown as unknown as MarkdownInternals;
	const tokens = tokensOf(internals);
	if (!tokens) return undefined;
	return tokens
		.flatMap((token, index) => internals.renderToken(token, UNBOUNDED, tokens[index + 1]?.type))
		.flatMap((line) => line.split("\n"))
		.map((line) => stripTerminalSequences(line).trimEnd())
		.join("\n");
}

/** A logical line of `logicalText` that copies without its quote bars. */
export function logicalLineUnit(line: string): Unit {
	const bars = BARS.exec(line)?.[0].length ?? 0;
	return { text: line, copy: (from, to) => line.slice(Math.max(from, bars), to) };
}

/** Where every rendered row sits, or undefined when the rebuilt layout doesn't match `rendered`. */
function layout(markdown: MarkdownInternals, rendered: readonly string[]): (RowPlace | undefined)[] | undefined {
	// A parent may keep an older array with the same lines (pi-tui's renderChildLines does after an
	// invalidate), so the lines are compared, not the arrays.
	const own = markdown.cachedLines;
	if (!own || markdown.cachedWidth === undefined || own.length !== rendered.length) return undefined;
	if (own !== rendered && !own.every((line, index) => sameLine(rendered[index], line))) return undefined;
	const tokens = tokensOf(markdown);
	if (!tokens) return undefined;
	const contentWidth = Math.max(1, markdown.cachedWidth - markdown.paddingX * 2);
	const places: (RowPlace | undefined)[] = [];
	const plain = (row: string) => stripTerminalSequences(row).trimEnd();

	let row = markdown.paddingY;
	for (let index = 0; index < row; index++) places.push(undefined);
	for (const [index, token] of tokens.entries()) {
		const next = tokens[index + 1]?.type;
		const narrow = markdown.renderToken(token, contentWidth, next).flatMap((line) => (IMAGE.test(line) ? line.split("\n") : [line]));
		const rows = narrow.flatMap((line) => (IMAGE.test(line) ? [line] : wrapTextWithAnsi(line, contentWidth)));
		for (const [offset, line] of rows.entries()) {
			if (!sameLine(rendered[row + offset] ?? "", " ".repeat(markdown.paddingX) + line)) return undefined;
		}
		// A hard break is a newline inside a rendered line; wrapping splits there, so units do too.
		const wide = markdown
			.renderToken(token, UNBOUNDED, next)
			.flatMap((line) => line.split("\n"))
			.map((line) => stripTerminalSequences(line).trimEnd());
		const source = sourceText(token, wide);
		placeRows(
			rows.map((line) => plain(line)),
			wide,
			source,
		).forEach((place) => {
			places.push(place && { ...place, col: place.col + markdown.paddingX });
		});
		row += rows.length;
	}
	if (row + markdown.paddingY !== rendered.length) return undefined;
	for (let index = 0; index < markdown.paddingY; index++) places.push(undefined);
	return places;
}

/** Characters pi draws before a continuation row: indent and quote bars. */
const CONTINUATION = /^[ │]*/;

/**
 * Place each wrapped row in a logical line: a row continues the current line when its text,
 * after a continuation prefix, follows on from where the last row stopped; otherwise it starts
 * the next line. A row that fits neither copies as drawn.
 */
function placeRows(rows: readonly string[], logical: readonly string[], source: Source): (RowPlace | undefined)[] {
	const units = logical.map((text, index) => logicalUnit(text, index, source));
	let current = -1;
	let cursor = 0;
	return rows.map((row) => {
		const line = logical[current];
		if (line !== undefined && cursor > 0) {
			const prefix = CONTINUATION.exec(row)?.[0].length ?? 0;
			for (let col = 0; col <= prefix; col++) {
				let at = cursor;
				while (at < line.length && line[at] === " ") at++;
				if (row.length > col && line.startsWith(row.slice(col), at)) {
					cursor = at + row.length - col;
					return { unit: units[current], col };
				}
			}
		}
		const nextLine = logical[current + 1];
		if (nextLine !== undefined && nextLine.startsWith(row)) {
			current++;
			cursor = row.length;
			return { unit: units[current], col: 0 };
		}
		return { unit: plainUnit(row), col: 0 };
	});
}

/** Quote bars at the start of a blockquote's logical line: chrome, never copied. */
const BARS = /^(?:│(?: |$))*/;
/** A list item's marker: copied in rendered mode, replaced by the raw marker in source mode. */
const MARKER = /^ *(?:[-+*]|\d{1,9}[.)]) (?:\[[ x]\] )?/;
/** The same chrome as written in the raw line: quote markers, then a list marker. */
const RAW_CHROME = /^[ \t]*(?:>[ \t]?)*[ \t]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/;

interface Source {
	raw: string;
	/**
	 * Whether every logical line was found, character for character, on a raw line of its own,
	 * with only syntax left over. Otherwise (a table drawn as a box, a nested quote's extra bar
	 * line, an entity) source mode copies the rendered text rather than guess.
	 */
	exact: boolean;
	/** Raw offset per offset of the logical lines joined with newlines, plus one past the end. */
	map: number[];
	/** Raw offsets that no rendered character came from: syntax. */
	syntax: boolean[];
	/** Per logical line: its start in the joined text, its chrome and marker lengths, and its raw line range. */
	lines: { base: number; bars: number; marker: number; rawStart: number; rawEnd: number }[];
}

function logicalUnit(text: string, index: number, source: Source): Unit {
	return {
		text,
		copy(from: number, to: number, mode: CopyMode) {
			const line = source.lines[index];
			if (mode === "rendered" || !source.exact) return text.slice(Math.max(from, line.bars), to);
			return rawSlice(source, index, from, to, from === 0 || text[from - 1] === " ", to === text.length || text[to] === " ");
		},
	};
}

/** Characters raw Markdown may have that the rendered text drops. */
const SYNTAX = /[*_~`\\#>|<![\]()+\-\s]/;

/**
 * Align `wide`, the token's logical lines, with its raw Markdown. Rendered text is the raw with
 * syntax dropped, so each rendered character is matched to the next equal raw character,
 * skipping syntax between them. Each logical line after the first starts on the next raw line.
 * Line chrome (quote bars, list markers) is left out of the match: its raw form differs.
 */
function sourceText(token: Token, wide: readonly string[]): Source {
	const raw = token.raw.replace(/\n+$/, "");
	const map: number[] = [];
	const syntax = Array.from({ length: raw.length }, () => true);
	const lines: Source["lines"] = [];
	let exact = true;
	const onlySyntax = (from: number, to: number) => {
		for (let k = from; k < to; k++) if (!SYNTAX.test(raw[k])) return false;
		return true;
	};
	let j = 0;
	let base = 0;
	for (const line of wide) {
		const bars = token.type === "blockquote" ? (BARS.exec(line)?.[0].length ?? 0) : 0;
		const marker = bars + (token.type === "list" ? (MARKER.exec(line.slice(bars))?.[0].length ?? 0) : 0);
		if (lines.length > 0) {
			const newline = raw.indexOf("\n", j);
			if (newline < 0) exact = false;
			j = newline < 0 ? raw.length : newline + 1;
		}
		const rawStart = j;
		if (marker > 0) j += RAW_CHROME.exec(raw.slice(j, raw.indexOf("\n", j) < 0 ? raw.length : raw.indexOf("\n", j)))?.[0].length ?? 0;
		for (let i = 0; i < line.length; i++) {
			if (i < marker) {
				map.push(j);
				continue;
			}
			const char = line[i];
			for (;;) {
				if (j >= raw.length || raw[j] === char || raw[j] === "\n") break;
				// A link's destination: skip it whole.
				if (raw.startsWith("](", j)) {
					const close = raw.indexOf(")", j + 2);
					j = close < 0 ? j + 2 : close + 1;
					continue;
				}
				if (!SYNTAX.test(raw[j])) break;
				j++;
			}
			map.push(j);
			if (j < raw.length && raw[j] === char) {
				syntax[j] = false;
				j++;
			} else exact = false;
		}
		const newline = raw.indexOf("\n", j);
		const rawEnd = newline < 0 ? raw.length : newline;
		// Content left on the raw line was dropped from this logical line.
		if (!onlySyntax(j, rawEnd) && !raw.startsWith("](", j)) exact = false;
		lines.push({ base, bars, marker, rawStart, rawEnd });
		map.push(j);
		base += line.length + 1;
	}
	// Raw lines past the last logical line must hold nothing but syntax.
	if (!onlySyntax(j, raw.length)) exact = false;
	return { raw, exact, map, syntax, lines };
}

/**
 * Raw Markdown for `from..to` of logical line `index`, kept within its raw line. A selection that
 * starts on the line's marker starts at the raw line's start; on word boundaries it widens over
 * the syntax around it.
 */
function rawSlice(source: Source, index: number, from: number, to: number, wordStart: boolean, wordEnd: boolean): string {
	if (to <= from) return "";
	const { raw, map, syntax } = source;
	const line = source.lines[index];
	let start = from <= line.marker ? line.rawStart : map[line.base + from];
	let end = to - 1 < line.marker ? start : map[line.base + to - 1] + 1;
	if (wordStart) while (start > line.rawStart && syntax[start - 1] && raw[start - 1] !== " ") start--;
	// A link's destination counts as syntax, so a selection ending on a link's text takes it.
	if (wordEnd) while (end < line.rawEnd && syntax[end] && raw[end] !== " ") end++;
	start = Math.max(line.rawStart, start);
	end = Math.min(line.rawEnd, end);
	return start < end ? raw.slice(start, end) : "";
}

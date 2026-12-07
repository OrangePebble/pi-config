/**
 * The model selection sources share: a component's rendered rows, each placed in a `Unit` of
 * source text. A unit is one logical line as it was before wrapping (a paragraph, a list item, a
 * line of code); its rows are the wrapped pieces of it. A copy maps each selected row's columns
 * to offsets in its unit, then asks the unit for the text between them.
 */

import { sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { SelectedLine } from "./selection-source.ts";

/** How Markdown copies; see settings.ts. Units that don't come from Markdown ignore it. */
export type CopyMode = "rendered" | "source";

export interface Unit {
	/** The unit's text as drawn, before wrapping; row offsets index into it. */
	text: string;
	/** What a selection of `text` from `from` to `to` copies as; undefined leaves it out (chrome). */
	copy(from: number, to: number, mode: CopyMode): string | undefined;
}

/** Where a rendered row's text sits: its unit, and the display column where the unit's text starts. */
export interface RowPlace {
	unit: Unit;
	col: number;
}

export interface LaidRow extends RowPlace {
	/** Offset in `unit.text` where this row starts. */
	start: number;
	/** The row's text from `col`, as drawn. */
	text: string;
}

const graphemes = new Intl.Segmenter();

/** Character index in `text` at display column `col`; past the end it is `text.length`. */
export function charAt(text: string, col: number): number {
	let x = 0;
	let index = 0;
	for (const { segment } of graphemes.segment(text)) {
		if (x >= col) break;
		x += visibleWidth(segment);
		index += segment.length;
	}
	return index;
}

/**
 * Offset in `source` where each wrapped line starts, or undefined if a line isn't found where
 * wrapping would have put it. Wrapping drops only whitespace between lines.
 */
export function lineStarts(source: string, lines: readonly string[]): number[] | undefined {
	const starts: number[] = [];
	let cursor = 0;
	for (const line of lines) {
		while (cursor < source.length && /\s/.test(source[cursor]) && !source.startsWith(line, cursor)) cursor++;
		if (!source.startsWith(line, cursor)) return undefined;
		starts.push(cursor);
		cursor += line.length;
	}
	return starts;
}

/** A unit that copies its drawn text, whatever the mode. */
export function plainUnit(text: string): Unit {
	return { text, copy: (from, to) => text.slice(from, to) };
}

/**
 * Whether `drawn`, a line as a parent output it, shows the same text as `own`, the line its
 * component rendered. Escape sequences (styles, OSC 133 prompt marks) and trailing padding don't count.
 */
export function sameLine(drawn: string, own: string): boolean {
	return stripTerminalSequences(drawn).trimEnd() === stripTerminalSequences(own).trimEnd();
}

/** Plain text of a rendered line from display column `col`, without trailing padding. */
export function textFrom(line: string, col: number): string {
	const plain = stripTerminalSequences(line);
	return sliceByColumn(plain, col, Math.max(0, visibleWidth(plain) - col), true).trimEnd();
}

/**
 * Rows of a component from its rendered `lines` and where each sits. Each run of consecutive rows
 * in one unit must be found in the unit's text where wrapping would have put it; a run that isn't
 * copies its rows as drawn. Rows without a place stay undefined and copy nothing.
 */
export function layRows(lines: readonly string[], places: readonly (RowPlace | undefined)[]): (LaidRow | undefined)[] {
	const rows: (LaidRow | undefined)[] = lines.map(() => undefined);
	let index = 0;
	while (index < lines.length) {
		const place = places[index];
		if (!place) {
			index++;
			continue;
		}
		let end = index + 1;
		while (end < lines.length && places[end]?.unit === place.unit) end++;
		const texts = lines.slice(index, end).map((line, offset) => textFrom(line, places[index + offset]!.col));
		const starts = lineStarts(place.unit.text, texts);
		texts.forEach((text, offset) => {
			const at = places[index + offset]!;
			rows[index + offset] = starts ? { ...at, start: starts[offset], text } : { ...at, unit: plainUnit(text), start: 0, text };
		});
		index = end;
	}
	return rows;
}

/**
 * Text for the selected lines of a laid-out component. Lines without a row (chrome) are left
 * out. Consecutive rows of one unit copy as one piece, so soft wraps disappear; pieces join with
 * newlines. Undefined when no selected line has a row.
 */
export function copyRows(rows: readonly (LaidRow | undefined)[], lines: readonly SelectedLine[], mode: CopyMode): string | undefined {
	interface Piece {
		unit: Unit;
		from: number;
		to: number;
	}
	const pieces: Piece[] = [];
	for (const selected of lines) {
		const row = rows[selected.line];
		if (!row) continue;
		const from = row.start + charAt(row.text, Math.max(0, selected.start - row.col));
		const to = row.start + charAt(row.text, Math.max(0, selected.end - row.col));
		const last = pieces.at(-1);
		if (last?.unit === row.unit) {
			last.to = to;
			continue;
		}
		pieces.push({ unit: row.unit, from, to });
	}
	const texts = pieces.flatMap((piece) => {
		const text = piece.unit.copy(piece.from, Math.max(piece.from, piece.to), mode);
		return text === undefined ? [] : [text];
	});
	if (texts.length === 0) return undefined;
	return texts
		.join("\n")
		.split("\n")
		.map((line) => line.trimEnd())
		.join("\n");
}

/**
 * Places for rows that show `text` behind chrome this code doesn't know (a gutter, a marker, a
 * bar): each row's text is looked for at the first display column, up to `maxChrome`, where it
 * continues the current line of `text` or starts the next. Blank rows, and rows of at most
 * `CHROME_ONLY` columns (a bar), match blank lines; elsewhere such rows are padding with no place. Undefined when any other
 * row isn't found: the text was drawn differently (rendered Markdown), so the rows copy as drawn.
 */
export function placeByText(
	rendered: readonly string[],
	text: string,
	maxChrome: number,
	makeUnit: (line: string) => Unit = plainUnit,
): (RowPlace | undefined)[] | undefined {
	const logical = text.replace(/\t/g, "   ").split("\n").map((line) => line.trimEnd());
	const units = logical.map(makeUnit);
	let current = -1;
	let cursor = 0;
	let lost = false;
	const places = rendered.map((line): RowPlace | undefined => {
		const plain = stripTerminalSequences(line).trimEnd();
		const width = visibleWidth(plain);
		// A blank line may come with a bar drawn on it.
		if (width <= CHROME_ONLY && current >= 0 && logical[current + 1] === "") {
			current++;
			cursor = 0;
			return { unit: units[current], col: width };
		}
		if (width === 0) {
			if (logical[current + 1] !== "" || current < 0) return undefined;
			current++;
			cursor = 0;
			return { unit: units[current], col: 0 };
		}
		for (let col = 0; col <= Math.min(maxChrome, width - 1); col++) {
			const rest = sliceByColumn(plain, col, width - col, true);
			const here = logical[current];
			if (here !== undefined && cursor > 0) {
				let at = cursor;
				while (at < here.length && here[at] === " ") at++;
				if (here.startsWith(rest, at)) {
					cursor = at + rest.length;
					return { unit: units[current], col };
				}
			}
			// Blank lines between may have been drawn as chrome-only rows; skip over them.
			let next = current + 1;
			while (logical[next] === "") next++;
			if (logical[next]?.startsWith(rest)) {
				current = next;
				cursor = rest.length;
				return { unit: units[current], col };
			}
		}
		if (width > CHROME_ONLY) lost = true;
		return undefined;
	});
	return lost ? undefined : places;
}

const CHROME_ONLY = 2;

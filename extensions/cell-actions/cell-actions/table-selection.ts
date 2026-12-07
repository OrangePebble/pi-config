/**
 * Spreadsheet-style selection in tables. A drag that starts inside a table cell selects text
 * within that cell while the pointer stays in it. Once the pointer moves into another cell, the
 * selection becomes the rectangle of whole cells between the start cell and the cell under the
 * pointer; past the table's edge it stops at the last row or column. A double-click selects one
 * whole cell and a triple-click one whole table row; a drag after either extends by cells or rows. A drag that starts outside a cell is left
 * alone.
 *
 * All of it rides on pi's fullscreen selection (private `TuiAltScreen` methods):
 * - `getWordSelection` answers with the cell, so double-click and word-wise drags use cells;
 *   `getLineSelection` answers with the table row, for triple-click.
 * - `getSelectionBounds` widens a rectangle to whole table rows, so pi visits every line of it.
 * - `getSelectionColumns` cuts each line to the cell (in-cell) or the rectangle; pi calls it in
 *   content coordinates for copying and screen coordinates for drawing, and the two differ by the
 *   offset between `selection` and the bounds.
 * - `getActiveSelectionText` copies cell source text, not wrapped lines: within a cell, soft
 *   wraps keep the source's spaces, broken words come back whole and `<br>` (drawn as text)
 *   becomes a newline; a rectangle copies as TSV.
 * Anything that can't be mapped falls back to pi's on-screen text.
 */

import { sliceByColumn, stripTerminalSequences, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import {
	original,
	patch,
	type SelectionBounds as Bounds,
	type SelectionInternals as PiSelection,
	type SelectionPoint as Point,
	selectionTargets,
	type Target,
	tuiHasOverlay,
} from "../lib/pi-patcher/index.ts";
import { tsvField } from "./actions.ts";
import { charAt, lineStarts } from "./source-text.ts";
import type { DrawnCell, TableBlock } from "./tables.ts";

/** pi's selection, plus the column cut this file layers on and calls back into. */
type SelectionInternals = PiSelection & {
	getSelectionColumns(line: string, row: number, selection: Bounds, minColumn?: number, maxColumn?: number): Columns;
};

interface Columns {
	start: number;
	end: number;
}

const OWNER = "cell-actions.table-selection";
const BORDER = "│";
/** Longest gap between clicks of a double- or triple-click; pi's own is 500 ms. */
const MULTI_CLICK_MS = 650;
const PI_MULTI_CLICK_MS = 500;
/** pi's Markdown pads each table cell with one space a side. */
export const PADDING = 1;
const graphemes = new Intl.Segmenter();

interface Shared {
	/** The press being dispatched, if it landed on a table cell; lives until the dispatch returns. */
	press?: {
		block: TableBlock;
		/** Block line, block column and table cell of the press. */
		line: number;
		x: number;
		row: number;
		column: number;
		screenX: number;
		screenY: number;
		/** Set once pi turns the press into a selection point (see `cellSelection`). */
		place?: Placement;
	};
	/** The table the active selection started on, and the cell it started in. */
	anchored?: Placement & { block: TableBlock; row: number; column: number };
}

/** Where a block sits in scroll content: the content row of its first line and its column offset. */
interface Placement {
	top: number;
	left: number;
}

/** A selection of whole cells: table rows `rows[0]..rows[1]` and columns `columns[0]..columns[1]`. */
interface Rectangle {
	rows: [number, number];
	columns: [number, number];
}

/**
 * On globalThis so every module copy shares it: after `/reload`, `TableBlock`s rendered before
 * it still call the old module's `notePress`, while the patch is the new module's.
 */
const SHARED = Symbol.for("pi-cell-actions/table-selection-state");
const PRESS_HOOK = Symbol.for("pi-cell-actions/table-selection-press");
type PressHook = (block: TableBlock, event: TuiMouseEvent) => void;
const host = globalThis as typeof globalThis & { [SHARED]?: Shared; [PRESS_HOOK]?: PressHook };
const shared = (host[SHARED] ??= {});
/** True while pi handles a selection press; read by the `hasOverlay` layer. */
let pressing = false;

/** The live module's `notePress`, for `TableBlock.handleMouse`. */
export function pressHook(): PressHook | undefined {
	return host[PRESS_HOOK];
}

/**
 * For `TableBlock.handleMouse`: a left press landed on `line` of `block`. pi dispatches the
 * press to components and then, synchronously, to its selection handler if none took it, which
 * claims the note. The note is dropped after the current task so a press that some component
 * handled can't leak into a later one.
 */
function notePress(block: TableBlock, event: TuiMouseEvent): void {
	const place = block.placeOf(event.y);
	const borders = borderColumns(stripTerminalSequences(block.renderedLine(event.y) ?? ""));
	const column = borders.findIndex((x) => x > event.x) - 1;
	if (!place || column < 0) return;
	const press = { block, line: event.y, x: event.x, row: place.row, column, screenX: event.screenX, screenY: event.screenY };
	shared.press = press;
	queueMicrotask(() => {
		if (shared.press === press) shared.press = undefined;
	});
}

/** Display columns of every `│` on a plain line. */
export function borderColumns(text: string): number[] {
	const columns: number[] = [];
	let x = 0;
	for (const { segment } of graphemes.segment(text)) {
		if (segment === BORDER) columns.push(x);
		x += visibleWidth(segment);
	}
	return columns;
}

/** Border columns either side of `col` on `line`, or undefined when `col` is not inside a cell. */
export function cellAround(line: string, col: number): { left: number; right: number } | undefined {
	const borders = borderColumns(stripTerminalSequences(line));
	const right = borders.findIndex((x) => x > col);
	return right > 0 && borders[right - 1] < col ? { left: borders[right - 1], right: borders[right] } : undefined;
}

function isBorderAt(line: string, col: number): boolean {
	return stripTerminalSequences(sliceByColumn(line, col, 1, true)) === BORDER;
}

/** `source` from `from` to `to`, with each `<br>` in it as a newline and whitespace around lines trimmed. */
function cellText({ source, breaks }: DrawnCell, from: number, to: number): string {
	let text = "";
	let at = from;
	for (const [start, end] of breaks) {
		if (end <= from || start >= to) continue;
		text += `${source.slice(at, Math.max(at, start))}\n`;
		at = Math.min(to, end);
	}
	text += source.slice(at, to);
	return text
		.split("\n")
		.map((line) => line.trim())
		.join("\n")
		.trim();
}

interface CellSpan {
	row: number;
	/** First and last selected wrapped line, with their selected display columns. */
	from: { line: number; col: number };
	to: { line: number; col: number };
}

/**
 * The whole table cell under `point`, as a selection range, for a double-click or a drag after
 * one. Undefined when the point is not inside a cell of the table the press landed on.
 */
function cellSelection(screen: SelectionInternals, point: Point): Bounds | undefined {
	const target = tableAt(point);
	if (!target) return undefined;
	const { block, top } = target;
	const place = block.placeOf(point.row - top);
	const cell = place && cellAround(screen.getSelectionSourceLine(point), point.col);
	if (!place || !cell) return undefined;
	const lines = block.linesOf(place.row);
	return {
		start: { ...point, row: top + lines.first, col: cell.left + PADDING + 1 },
		end: { ...point, row: top + lines.last, col: cell.right - PADDING, boundary: true },
	};
}

/** The table the current press or selection is on, placed in scroll content. */
function tableAt(point: Point): (Placement & { block: TableBlock }) | undefined {
	const { press, anchored } = shared;
	if (!point.scrollView) return undefined;
	// pi looks up the word under every press before setting the anchor, so this point is the press
	// point; it ties the block's own coordinates to the scroll content's.
	if (press && !press.place) press.place = { top: point.row - press.line, left: point.col - press.x };
	return press?.place ? { block: press.block, ...press.place } : anchored;
}

/** The whole table row under `point`, for a triple-click or a drag after one. */
function rowSelection(point: Point): Bounds | undefined {
	const target = tableAt(point);
	if (!target) return undefined;
	const { block, top, left } = target;
	const place = block.placeOf(point.row - top);
	if (!place) return undefined;
	const borders = block.borders();
	const lines = block.linesOf(place.row);
	return {
		start: { ...point, row: top + lines.first, col: left + borders[0] + PADDING + 1 },
		end: { ...point, row: top + lines.last, col: left + borders[borders.length - 1] - PADDING, boundary: true },
	};
}

/** The table row and column under `point`, clamped to the table. */
function cellAt({ block, top, left }: NonNullable<Shared["anchored"]>, point: Point): { row: number; column: number } {
	const borders = block.borders();
	const x = point.col - left;
	const column = Math.min(Math.max(0, borders.findLastIndex((border) => border < x)), borders.length - 2);
	return { row: block.rowAt(point.row - top), column };
}

/** The selection's rectangle of cells, or undefined while it stays in its first cell. */
function rectangle(screen: SelectionInternals): Rectangle | undefined {
	const { anchored } = shared;
	const anchor = screen.selectionAnchor;
	const focus = screen.selectionFocus;
	if (!anchored || !anchor || !focus || focus.scrollView !== anchor.scrollView) return undefined;
	// pi moves the anchor to the edge of a double- or triple-click's range, so both ends are read
	// from the points rather than from the press.
	const from = cellAt(anchored, anchor);
	const to = cellAt(anchored, focus);
	if (from.row === to.row && from.column === to.column) return undefined;
	return {
		rows: [Math.min(from.row, to.row), Math.max(from.row, to.row)],
		columns: [Math.min(from.column, to.column), Math.max(from.column, to.column)],
	};
}

/** A rectangle as TSV, one table row per line, each cell from its source text. */
function rectangleText(block: TableBlock, { rows, columns }: Rectangle): string | undefined {
	const lines: string[] = [];
	for (let row = rows[0]; row <= rows[1]; row++) {
		const cells: string[] = [];
		for (let column = columns[0]; column <= columns[1]; column++) {
			const drawn = block.cell(row, column);
			if (!drawn) return undefined;
			cells.push(tsvField(cellText(drawn, 0, drawn.source.length)));
		}
		lines.push(cells.join("\t"));
	}
	return lines.join("\n");
}

/** Source text for a selection that started in a table cell, or undefined to fall back. */
function sourceSelection(screen: SelectionInternals): string | undefined {
	const bounds = screen.getSelectionBounds();
	const anchor = screen.selectionAnchor;
	const { anchored } = shared;
	if (!anchored || !bounds || !anchor?.scrollView) return undefined;
	const rect = rectangle(screen);
	if (rect) return rectangleText(anchored.block, rect);
	const cell = cellAround(screen.getSelectionSourceLine(anchor), anchor.col);
	if (!cell) return undefined;
	const { block, top, column } = anchored;
	const first = cell.left + PADDING + 1;

	const spans: CellSpan[] = [];
	for (let row = bounds.start.row; row <= bounds.end.row; row++) {
		// Past the table's edge the on-screen text is all there is.
		if (row < top || row - top >= block.lineCount()) return undefined;
		const place = block.placeOf(row - top);
		if (!place) continue;
		const line = screen.getSelectionSourceLine({ row, col: 0, scrollView: anchor.scrollView });
		const { start, end } = screen.getSelectionColumns(line, row, bounds);
		if (end <= start) continue;
		const from = { line: place.line, col: start - first };
		const to = { line: place.line, col: end - first };
		const last = spans.at(-1);
		if (last?.row === place.row) last.to = to;
		else spans.push({ row: place.row, from, to });
	}

	const parts: string[] = [];
	for (const span of spans) {
		const drawn = block.cell(span.row, column);
		const starts = drawn && lineStarts(drawn.source, drawn.lines);
		if (!drawn || !starts) return undefined;
		const from = starts[span.from.line] + charAt(drawn.lines[span.from.line], span.from.col);
		const to = starts[span.to.line] + charAt(drawn.lines[span.to.line], span.to.col);
		parts.push(cellText(drawn, from, to));
	}
	const text = parts.join("\n");
	return text.length > 0 ? text : undefined;
}

export function installTableSelection(): void {
	host[PRESS_HOOK] = notePress;

	// pi anchors a press in screen rows while any overlay shows, non-capturing ones included (the
	// subagent card, hover overlays). Such a selection has no scroll view, so tables ignore it, and
	// it stays on its screen rows while streamed output scrolls the transcript under it. During the
	// press only capturing overlays count; a modal overlay still keeps selection on the screen.
	patch(tuiHasOverlay, {
		owner: OWNER,
		around(next) {
			if (!pressing) return next();
			return this.overlayStack.some((entry) => !entry.options?.nonCapturing && this.isOverlayVisible(entry));
		},
	});

	const t = selectionTargets;
	// Private API: if a pi-tui update renames any of these, selection keeps pi's own behaviour.
	if (!(Object.values(t) as Target<any, any, any>[]).every((target) => original(target))) return;
	const layer = <Args extends unknown[], R>(
		target: Target<PiSelection, Args, R>,
		around: (this: SelectionInternals, next: (...args: Args) => R, ...args: Args) => R,
	) => patch(target, { owner: OWNER, around: around as (this: PiSelection, next: (...args: Args) => R, ...args: Args) => R });

	// pi's double-click selects the word, and a drag after it extends word by word. In a table the
	// "word" is the whole cell. pi also uses the word to count clicks, which still works: a second
	// click on the same cell yields the same range.
	layer(t.getWordSelection, function (next, point) {
		return cellSelection(this, point) ?? next(point);
	});

	// pi's click interval is a module constant, so a click that comes after it but within ours is
	// made to look recent; pi still checks that it hit the same word (or cell).
	layer(t.getClickCount, function (next, point, word) {
		const previous = this.lastClick;
		if (previous) {
			const elapsed = Date.now() - previous.timestamp;
			if (elapsed > PI_MULTI_CLICK_MS && elapsed <= MULTI_CLICK_MS) previous.timestamp = Date.now();
		}
		return next(point, word);
	});

	// pi's triple-click selects the line; in a table it selects the table row.
	layer(t.getLineSelection, function (next, point) {
		return rowSelection(point) ?? next(point);
	});

	// A rectangle spans whole table rows, whatever lines the anchor and focus are on.
	layer(t.getSelectionBounds, function (next) {
		const bounds = next();
		const rect = bounds && rectangle(this);
		if (!bounds || !rect || !shared.anchored) return bounds;
		const { block, top } = shared.anchored;
		return {
			start: { ...bounds.start, row: top + block.linesOf(rect.rows[0]).first, col: 0 },
			end: { ...bounds.end, row: top + block.linesOf(rect.rows[1]).last, col: 0, boundary: true },
		};
	});

	layer(t.handleSelectionMouseEvent, function (next, event) {
		const isPress = !event.release && (event.button & 32) === 0 && (event.button & 3) === 0;
		// A new press starts a new selection; the last one's table must not answer its word lookup.
		if (isPress) shared.anchored = undefined;
		pressing = isPress;
		try {
			next(event);
		} finally {
			pressing = false;
		}
		if (!isPress) return;
		const anchor = this.selectionAnchor;
		const { press } = shared;
		shared.anchored =
			press?.place && anchor?.scrollView && press.screenX === event.x && press.screenY === event.y
				? { block: press.block, ...press.place, row: press.row, column: press.column }
				: undefined;
	});

	layer(t.getActiveSelectionText, function (next) {
		return sourceSelection(this) ?? next();
	});

	layer(t.getSelectionColumns, function (next, line, row, selection, minColumn = 0, maxColumn = visibleWidth(line)) {
		const anchor = this.selectionAnchor;
		const bounds = this.getSelectionBounds();
		const rect = bounds && rectangle(this);
		if (bounds && rect && shared.anchored) {
			// One solid block from the first column's left border to the last column's right border,
			// separators and inner borders included, like a spreadsheet's selection.
			const borders = shared.anchored.block.borders();
			const shift = selection.start.col - bounds.start.col + shared.anchored.left;
			return {
				start: Math.max(minColumn, shift + borders[rect.columns[0]] + 1),
				end: Math.min(maxColumn, shift + borders[rect.columns[1] + 1]),
			};
		}
		const cell = anchor && bounds ? cellAround(this.getSelectionSourceLine(anchor), anchor.col) : undefined;
		if (!cell || !bounds) return next(line, row, selection, minColumn, maxColumn);

		const offset = selection.start.col - bounds.start.col;
		const left = cell.left + offset;
		const right = cell.right + offset;
		if (!isBorderAt(line, left) || !isBorderAt(line, right)) return { start: 0, end: 0 };

		const first = left + PADDING + 1;
		const end = right - PADDING;
		// A point left or right of the content snaps to that edge as a boundary, so a focus
		// beside the cell selects up to its edge and nothing past it.
		const clamp = (point: Point): Point =>
			point.col < first ? { ...point, col: first, boundary: true }
			: point.col >= end ? { ...point, col: end, boundary: true }
			: point;
		return next(
			line,
			row,
			{ start: clamp(selection.start), end: clamp(selection.end) },
			Math.max(minColumn, first),
			Math.min(maxColumn, end),
		);
	});
}

/**
 * Top-level GFM tables in assistant messages render as their own `TableBlock` cells, split out
 * alongside code fences (code-blocks.ts). The table itself is still drawn by pi's `Markdown`, so
 * it looks the same as inline; the block keeps the parsed cells for copying, and the inline tokens
 * so a selection inside a cell can copy its source text instead of the wrapped lines
 * (table-selection.ts).
 */

import { type Component, type Markdown, sliceByColumn, stripTerminalSequences, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { tsvField } from "./actions.ts";
import {
	COPY_SELECTION,
	type ColumnsSourced,
	type ContentColumns,
	insideMargin,
	SELECTION_COLUMNS,
	type SelectedLine,
	type SelectionSourced,
} from "./selection-source.ts";
import { settings } from "./settings.ts";
import { borderColumns, PADDING, pressHook } from "./table-selection.ts";

interface InlineToken {
	type: string;
	text?: string;
	tokens?: InlineToken[];
}

/** Plain cell text: inline Markdown with its formatting dropped. */
export interface TableData {
	raw: string;
	header: string[];
	rows: string[][];
	/** Inline tokens per cell: the header row, then the body rows. */
	tokens: InlineToken[][][];
}

interface CellToken {
	tokens?: InlineToken[];
}

/** Table data from a marked `table` token. */
export function tableData(token: { raw: string; header?: CellToken[]; rows?: CellToken[][] }): TableData {
	return {
		raw: token.raw.trim(),
		header: (token.header ?? []).map(cellText),
		rows: (token.rows ?? []).map((row) => row.map(cellText)),
		tokens: [token.header ?? [], ...(token.rows ?? [])].map((row) => row.map((cell) => cell.tokens ?? [])),
	};
}

function cellText(cell: CellToken): string {
	return inlineText(cell.tokens ?? []).trim();
}

function inlineText(tokens: readonly InlineToken[]): string {
	return tokens
		.map((token) => {
			if (token.type === "html") return "";
			if (token.type === "br") return " ";
			return token.tokens ? inlineText(token.tokens) : (token.text ?? "");
		})
		.join("");
}

/** Where a rendered line sits in the table: its row (0 is the header) and line within that row. */
export interface LinePlace {
	row: number;
	line: number;
}

/** One cell as drawn: its text as pi renders it before wrapping, and its wrapped lines. */
export interface DrawnCell {
	source: string;
	lines: string[];
	/** Ranges of `source` that are `<br>` tags; pi draws them as text, a copy turns them into newlines. */
	breaks: [start: number, end: number][];
}

const BR = /^<br\s*\/?>$/i;

/** The private `Markdown` method that turns a cell's tokens into the text it wraps. */
interface InlineRenderer {
	renderInlineTokens(tokens: InlineToken[]): string;
}

export class TableBlock implements Component, SelectionSourced, ColumnsSourced {
	data: TableData = { raw: "", header: [], rows: [], tokens: [] };
	private lines: readonly string[] = [];
	private places: (LinePlace | undefined)[] = [];

	/** Renders the table; its padding, theme and options come from the message's Markdown. */
	constructor(private readonly markdown: Markdown) {}

	update(data: TableData): void {
		if (data.raw !== this.data.raw) this.markdown.setText(data.raw);
		this.data = data;
	}

	invalidate(): void {
		this.markdown.invalidate();
	}

	/** A selection stays inside the margin its Markdown draws either side. */
	[SELECTION_COLUMNS](line: number, rendered: readonly string[]): ContentColumns | undefined {
		const padding = (this.markdown as unknown as { paddingX?: unknown }).paddingX;
		return typeof padding === "number" ? insideMargin(padding, rendered[line] ?? "") : undefined;
	}

	render(width: number): readonly string[] {
		const lines = this.markdown.render(width);
		if (lines !== this.lines) {
			this.lines = lines;
			this.places = placeLines(lines);
		}
		return lines;
	}

	/**
	 * Records where a press landed, in case it starts a selection. Goes through a global hook:
	 * blocks outlive `/reload`, and the hook always reaches the live table-selection module.
	 */
	handleMouse(event: TuiMouseEvent): undefined {
		if (event.type === "press" && event.button === "left") pressHook()?.(this, event);
		return undefined;
	}

	lineCount(): number {
		return this.lines.length;
	}

	renderedLine(line: number): string | undefined {
		return this.lines[line];
	}

	/** Table row and line within it for a rendered line; undefined for borders and padding. */
	placeOf(line: number): LinePlace | undefined {
		return this.places[line];
	}

	/** Table row at `line`, or the row above it on a separator; clamped to the table's rows. */
	rowAt(line: number): number {
		for (let index = Math.min(line, this.places.length - 1); index >= 0; index--) {
			const place = this.places[index];
			if (place) return place.row;
		}
		return 0;
	}

	/** Display columns of the table's `│` borders, from its header line. */
	borders(): number[] {
		return borderColumns(stripTerminalSequences(this.lines[this.linesOf(0).first] ?? ""));
	}

	/** First and last rendered line of table row `row`. */
	linesOf(row: number): { first: number; last: number } {
		const first = this.places.findIndex((place) => place?.row === row);
		return { first, last: this.places.findLastIndex((place) => place?.row === row) };
	}

	/**
	 * Selection source for a selection that passes through the table (one that starts in a cell is
	 * table-selection's). Every table row the selection touches copies whole: as TSV, or with
	 * `copyMarkdown: "source"` as its Markdown row, the delimiter row following the header.
	 */
	[COPY_SELECTION](lines: readonly SelectedLine[], rendered: readonly string[]): string | undefined {
		if (rendered !== this.lines) return undefined;
		const rows = [...new Set(lines.flatMap(({ line, start, end }) => (end > start && this.places[line] ? [this.places[line].row] : [])))];
		if (rows.length === 0) return undefined;
		if (settings().copyMarkdown === "source") {
			const raw = this.data.raw.split("\n");
			return rows.flatMap((row) => (row === 0 ? raw.slice(0, 2) : [raw[row + 1] ?? ""])).join("\n");
		}
		const table = [this.data.header, ...this.data.rows];
		return rows.map((row) => (table[row] ?? []).map(tsvField).join("\t")).join("\n");
	}

	/** The cell at `row` and `column` as last drawn, or undefined if it isn't there. */
	cell(row: number, column: number): DrawnCell | undefined {
		const tokens = this.data.tokens[row]?.[column];
		const renderer = this.markdown as unknown as Partial<InlineRenderer>;
		if (!tokens || typeof renderer.renderInlineTokens !== "function") return undefined;
		const lines: string[] = [];
		for (const [index, place] of this.places.entries()) {
			if (place?.row !== row) continue;
			const text = stripTerminalSequences(this.lines[index]);
			const borders = borderColumns(text);
			const left = borders[column];
			const right = borders[column + 1];
			if (left === undefined || right === undefined) return undefined;
			lines.push(sliceByColumn(text, left + PADDING + 1, right - PADDING - (left + PADDING + 1), true).trimEnd());
		}
		// Rendered token by token to know where each `<br>` lands; pi renders the cell the same way,
		// one token after another.
		let source = "";
		const breaks: DrawnCell["breaks"] = [];
		for (const token of tokens) {
			const text = stripTerminalSequences(renderer.renderInlineTokens.call(this.markdown, [token]));
			if (token.type === "html" && BR.test(text)) breaks.push([source.length, source.length + text.length]);
			source += text;
		}
		return { source, lines, breaks };
	}
}

function placeLines(lines: readonly string[]): (LinePlace | undefined)[] {
	let row = -1;
	let line = 0;
	return lines.map((rendered) => {
		const text = stripTerminalSequences(rendered).trimStart();
		if (text.startsWith("┌")) [row, line] = [0, 0];
		else if (text.startsWith("├")) [row, line] = [row + 1, 0];
		else if (text.startsWith("└")) row = -1;
		else if (text.startsWith("│") && row >= 0) return { row, line: line++ };
		return undefined;
	});
}


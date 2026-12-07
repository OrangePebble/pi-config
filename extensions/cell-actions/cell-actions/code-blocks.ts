/**
 * Top-level fenced code blocks in assistant messages render as their own `CodeBlock`
 * components instead of inside pi's `Markdown`; top-level tables likewise become
 * `TableBlock`s (tables.ts). That makes each block a cell of its own
 * (with its own button) and gives the extension control over how code is drawn.
 *
 * Layers on `AssistantMessageComponent.updateContent` through pi-patch, inside mermaid's layer.
 * Mermaid fences are left in the Markdown for the mermaid extension (or pi's built-in
 * renderer) to own. Fences nested in lists or blockquotes stay
 * inside their Markdown: splitting them out would break the surrounding block.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	type DefaultTextStyle,
	Markdown,
	type MarkdownOptions,
	type MarkdownTheme,
	Marked,
	Spacer,
	sliceByColumn,
	stripTerminalSequences,
	truncateToWidth,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { moreCount } from "../lib/custom-tui/cell-chrome.ts";
import { inactiveChip } from "../lib/custom-tui/chips.ts";
import { type AssistantInternals, assistantUpdateContent, patch } from "../lib/pi-patcher/index.ts";
import {
	COPY_SELECTION,
	type ColumnsSourced,
	type ContentColumns,
	insideMargin,
	SELECTION_COLUMNS,
	type SelectedLine,
	type SelectionSourced,
} from "./selection-source.ts";
import { copyRows, layRows, type RowPlace, type Unit } from "./source-text.ts";
import { TableBlock, type TableData, tableData } from "./tables.ts";
import { BUTTON_COLUMN, BUTTON_WIDTH } from "./style.ts";

/** The private `Markdown` fields segments are rebuilt from. */
interface MarkdownFields {
	text: string;
	paddingX: number;
	paddingY: number;
	theme: MarkdownTheme;
	defaultTextStyle?: DefaultTextStyle;
	options: MarkdownOptions;
}

type ThemeSource = () => Theme | undefined;

/** On globalThis so blocks drawn by a module copy from before `/reload` read the live theme. */
const THEME = Symbol.for("pi-cell-actions/code-block-theme");
const hooks = globalThis as typeof globalThis & { [THEME]?: ThemeSource };

/**
 * Muted language chip and header rule, dim line numbers, a muted gutter bar and a dim
 * marker. Without a UI theme (tests, print mode) everything
 * falls back to the Markdown border colour.
 */
interface Chrome {
	chip: (text: string) => string;
	rule: (text: string) => string;
	number: (text: string) => string;
	bar: (text: string) => string;
	toggle: (text: string) => string;
	mark: (text: string) => string;
}

function chrome(markdown: MarkdownTheme): Chrome {
	const theme = hooks[THEME]?.();
	if (!theme) {
		const border = markdown.codeBlockBorder;
		return { chip: (text) => border(text), rule: border, number: border, bar: border, toggle: border, mark: border };
	}
	return {
		chip: (text) => inactiveChip(theme, text),
		rule: (text) => theme.fg("borderMuted", text),
		number: (text) => theme.fg("dim", text),
		bar: (text) => theme.fg("borderMuted", text),
		toggle: (text) => inactiveChip(theme, text),
		mark: (text) => theme.fg("dim", text),
	};
}

/**
 * Children each message component's split produced, by ordinal, so they survive rebuilds: code
 * blocks keep their expanded state, prose keeps Markdown's render and per-block caches. A prose
 * entry is reused only for the same source Markdown, whose padding, theme and options it copies.
 */
interface Owned {
	code: CodeBlock[];
	prose: { source: Markdown; markdown: Markdown }[];
	tables: { source: Markdown; block: TableBlock }[];
}

const owned = new WeakMap<object, Owned>();

const lexer = new Marked();

/** Blocks longer than this many source lines start collapsed. */
const COLLAPSE_OVER = 20;
/** Source lines a collapsed block shows; pi previews tool output the same way. */
const PREVIEW_LINES = 10;

/** A top-level fenced code block, drawn by this extension rather than pi's Markdown. */
export class CodeBlock implements Component, SelectionSourced, ColumnsSourced {
	code = "";
	lang = "";
	expanded = false;
	private cache: { width: number; theme: Theme | undefined; lines: string[]; places: (RowPlace | undefined)[]; columns: ContentColumns[] } | undefined;
	/** Rendered row of the expand/collapse chip, if the block is long enough to have one. */
	private toggleRow: number | undefined;

	constructor(
		private padX: number,
		private theme: MarkdownTheme,
	) {}

	update(code: string, lang: string, padX: number, theme: MarkdownTheme): void {
		if (code === this.code && lang === this.lang && padX === this.padX && theme === this.theme) return;
		this.code = code;
		this.lang = lang;
		this.padX = padX;
		this.theme = theme;
		this.cache = undefined;
	}

	invalidate(): void {
		this.cache = undefined;
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "click" || event.button !== "left" || event.y !== this.toggleRow) return undefined;
		this.expanded = !this.expanded;
		this.cache = undefined;
		return { handled: true };
	}

	/** Place the menu immediately after the language chip, without covering its label. */
	[BUTTON_COLUMN](width: number): number | undefined {
		const column = this.padX + (this.lang ? visibleWidth(` ${this.lang} `) : 0);
		return column + BUTTON_WIDTH <= width - this.padX ? column : undefined;
	}

	/**
	 * A muted header rule carrying the language (the cell button follows its label), then the
	 * code behind a numbered gutter. Wrapped continuations get a blank gutter, so numbers
	 * always mark source lines. Long blocks collapse to a preview with a chip to toggle them.
	 */
	render(width: number): string[] {
		const uiTheme = hooks[THEME]?.();
		if (this.cache?.width === width && this.cache.theme === uiTheme) return this.cache.lines;
		const colour = chrome(this.theme);
		const margin = " ".repeat(this.padX);
		const contentWidth = Math.max(1, width - this.padX * 2);
		const pad = (line: string) => {
			const padded = margin + line;
			return padded + " ".repeat(Math.max(0, width - visibleWidth(padded)));
		};

		const caption = this.lang ? `${colour.chip(` ${this.lang} `)}${colour.rule("─")}` : "";
		const header = truncateToWidth(caption + colour.rule("─".repeat(Math.max(0, contentWidth - visibleWidth(caption)))), contentWidth, "");

		// Same tab normalisation as pi's Markdown, before highlighting so columns stay true.
		const code = this.code.replace(/\t/g, "   ");
		const body = this.theme.highlightCode
			? this.theme.highlightCode(code, this.lang || undefined)
			: code.split("\n").map((line) => this.theme.codeBlock(line));
		const numberWidth = String(body.length).length;
		const gutterWidth = numberWidth + 3;
		const codeWidth = Math.max(1, contentWidth - gutterWidth);
		const blankGutter = `${" ".repeat(numberWidth + 1)}${colour.bar("│")} `;

		const collapsible = body.length > COLLAPSE_OVER;
		const shown = collapsible && !this.expanded ? body.slice(0, PREVIEW_LINES) : body;

		const lines = [pad(header)];
		const places: (RowPlace | undefined)[] = [undefined];
		// Only code is content: the language rule, the line numbers, the bar and the chip are chrome.
		const NONE: ContentColumns = { first: 0, end: 0 };
		const columns: ContentColumns[] = [NONE];
		const units = sourceLines(this.code);
		const codeCol = this.padX + gutterWidth;
		shown.forEach((line, index) => {
			const gutter = `${colour.number(String(index + 1).padStart(numberWidth))} ${colour.bar("│")} `;
			const { parts, hang } = wrapCode(line, codeWidth);
			parts.forEach((part, row) => {
				lines.push(pad((row === 0 ? gutter : blankGutter) + part));
				places.push(units[index] && { unit: units[index], col: codeCol + (row === 0 ? 0 : hang) });
				columns.push({ first: codeCol, end: Math.max(codeCol, width - this.padX) });
			});
		});
		this.toggleRow = undefined;
		if (collapsible) {
			// A click opens the block; the expand key toggles tool output, not a message's code.
			const label = this.expanded ? colour.toggle(" collapse ") : colour.mark(moreCount(body.length - shown.length));
			this.toggleRow = lines.length;
			lines.push(pad(blankGutter + label));
			places.push(undefined);
			columns.push(NONE);
		}
		this.cache = { width, theme: uiTheme, lines, places, columns };
		return lines;
	}

	/** Selection source: the code under the selected lines, without gutter, hang or soft wraps. */
	[COPY_SELECTION](lines: readonly SelectedLine[], rendered: readonly string[]): string | undefined {
		const places = this.cache?.places;
		if (!places || places.length !== rendered.length) return undefined;
		return copyRows(layRows(rendered, places), lines, "rendered");
	}

	/** A selection covers only the code: never the language rule, the gutter or the chip. */
	[SELECTION_COLUMNS](line: number, rendered: readonly string[]): ContentColumns | undefined {
		const columns = this.cache?.columns;
		if (columns && columns.length === rendered.length) return columns[line];
		return insideMargin(this.padX, rendered[line] ?? "");
	}
}

/**
 * One unit per source line. The drawn text has tabs as three spaces, like pi's Markdown; a copy
 * maps back to the source, so tabs come back.
 */
function sourceLines(code: string): Unit[] {
	return code.split("\n").map((line) => {
		let text = "";
		/** Source offset for each drawn offset, plus one past the end. */
		const origin: number[] = [];
		for (let index = 0; index < line.length; index++) {
			const piece = line[index] === "\t" ? "   " : line[index];
			for (let k = 0; k < piece.length; k++) origin.push(index);
			text += piece;
		}
		origin.push(line.length);
		// A selection that ends inside a tab's spaces takes the whole tab.
		const end = (to: number) => (to > 0 && origin[to] === origin[to - 1] ? origin[to] + 1 : origin[to]);
		return { text, copy: (from, to) => line.slice(origin[from], end(to)) };
	});
}

/**
 * Wrap one highlighted source line, hanging continuation rows under its indentation so nested
 * code keeps its shape. When the indentation leaves less than half the width for code, the
 * line wraps flush instead: a deep hang would leave only a sliver per row.
 */
function wrapCode(line: string, width: number): { parts: string[]; hang: number } {
	const indent = /^ */.exec(stripTerminalSequences(line))?.[0].length ?? 0;
	if (indent === 0 || indent > width / 2) return { parts: wrapTextWithAnsi(line, width), hang: 0 };
	// The slice keeps the highlighter's styles from before the cut and every trailing reset.
	const hang = " ".repeat(indent);
	const parts = wrapTextWithAnsi(sliceByColumn(line, indent, Number.POSITIVE_INFINITY), width - indent).map((part) => hang + part);
	return { parts, hang: indent };
}

/** `theme` supplies the UI theme for block chrome; it is read on every render, so theme switches apply. */
export function installCodeBlockSplit(theme: ThemeSource): void {
	hooks[THEME] = theme;
	patch(assistantUpdateContent, {
		owner: "cell-actions.code-blocks",
		// Inside mermaid's layer: split code first, mermaid then takes the fences left in the Markdown.
		order: -10,
		around(next, message, isStreaming) {
			next(message, isStreaming);
			splitCodeBlocks(this);
		},
	});
}

type Segment =
	| { kind: "markdown"; text: string }
	| { kind: "code"; code: string; lang: string }
	| { kind: "table"; data: TableData };

interface Token {
	type: string;
	raw: string;
	lang?: string;
	text?: string;
}

function isSplitFence(token: Token): boolean {
	if (token.type !== "code" || !/^ {0,3}(`{3,}|~{3,})/.test(token.raw)) return false;
	return token.lang?.trim().split(/\s+/, 1)[0]?.toLowerCase() !== "mermaid";
}

/** A fence opener, or a table delimiter row such as `|---|---|` or `--- | :---:`. */
const SPLIT_CANDIDATE = /^ {0,3}(```|~~~)|^[ \t]*\|?[ \t]*:?-+:?[ \t]*\|/m;

/**
 * Split Markdown into prose, top-level code fences and top-level tables. Joining prose texts
 * and block raws in order gives back the input, except that whitespace-only prose is dropped.
 */
export function splitCodeFences(markdown: string): Segment[] {
	if (!SPLIT_CANDIDATE.test(markdown)) return [{ kind: "markdown", text: markdown }];

	const segments: Segment[] = [];
	let pending = "";
	const flush = () => {
		if (pending.trim() !== "") segments.push({ kind: "markdown", text: pending });
		pending = "";
	};
	const tokens = lexer.lexer(markdown);
	for (const token of tokens as Token[]) {
		if (token.type === "table") {
			flush();
			segments.push({ kind: "table", data: tableData(token as Parameters<typeof tableData>[0]) });
			continue;
		}
		if (!isSplitFence(token)) {
			pending += token.raw;
			continue;
		}
		flush();
		segments.push({ kind: "code", code: withoutPartialFence(token), lang: token.lang?.trim() ?? "" });
	}
	flush();
	return withLinkDefinitions(segments, tokens.links);
}

/**
 * Same trim as pi's Markdown: while streaming, a closing fence arrives a character at a time
 * and marked keeps the partial fence as code, which would make the block flicker.
 */
function withoutPartialFence(token: Token): string {
	const code = token.text ?? "";
	const marker = /^ {0,3}(`{3,}|~{3,})/.exec(token.raw)?.[1];
	const lastLine = token.raw.split("\n").pop();
	if (!marker || !lastLine || lastLine.length >= marker.length || lastLine !== marker[0].repeat(lastLine.length)) return code;
	return code.slice(0, -lastLine.length).replace(/\n$/, "");
}

/** Reference-style links resolve document-wide; give every prose segment all definitions. */
function withLinkDefinitions(segments: Segment[], links: Record<string, { href: string | null; title?: string | null }>): Segment[] {
	const labels = Object.keys(links);
	if (labels.length === 0 || segments.length < 2) return segments;
	const definitions = labels
		.map((label) => {
			const { href, title } = links[label];
			return `[${label}]: <${href ?? ""}>${title ? ` "${title.replace(/"/g, '\\"')}"` : ""}`;
		})
		.join("\n");
	return segments.map((segment) =>
		// Leading, one per line, with no blank line after: a trailing block or blank line would
		// render as extra spacing, while definitions directly before a paragraph produce no tokens.
		segment.kind === "markdown" ? { kind: "markdown", text: `${definitions}\n${segment.text.replace(/^(?:[ \t]*\n)+/, "")}` } : segment,
	);
}

function splitCodeBlocks(component: AssistantInternals): void {
	const container = component.contentContainer;
	// Assistant text is a direct Markdown child; thinking is wrapped in a MouseRegion.
	if (!container.children.some((child) => child instanceof Markdown)) return;

	const own = owned.get(component) ?? { code: [], prose: [], tables: [] };
	let codeOrdinal = 0;
	let proseOrdinal = 0;
	let tableOrdinal = 0;
	let changed = false;
	const children: Component[] = [];

	for (const child of container.children) {
		if (!(child instanceof Markdown)) {
			children.push(child);
			continue;
		}
		const fields = child as unknown as MarkdownFields;
		const segments = splitCodeFences(fields.text);
		if (segments.length === 1 && segments[0].kind === "markdown") {
			children.push(child);
			continue;
		}
		changed = true;
		segments.forEach((segment, index) => {
			if (index > 0) children.push(new Spacer(1));
			if (segment.kind === "markdown") {
				const text = trimBlankLines(segment.text);
				const slot = own.prose[proseOrdinal];
				if (slot?.source === child) {
					// setText drops the render cache even for the same text.
					if ((slot.markdown as unknown as MarkdownFields).text !== text) slot.markdown.setText(text);
				} else {
					const markdown = new Markdown(text, fields.paddingX, fields.paddingY, fields.theme, fields.defaultTextStyle, fields.options);
					own.prose[proseOrdinal] = { source: child, markdown };
				}
				children.push(own.prose[proseOrdinal].markdown);
				proseOrdinal++;
				return;
			}
			if (segment.kind === "table") {
				if (own.tables[tableOrdinal]?.source !== child) {
					const markdown = new Markdown("", fields.paddingX, fields.paddingY, fields.theme, fields.defaultTextStyle, fields.options);
					own.tables[tableOrdinal] = { source: child, block: new TableBlock(markdown) };
				}
				const { block } = own.tables[tableOrdinal];
				tableOrdinal++;
				block.update(segment.data);
				children.push(block);
				return;
			}
			const block = (own.code[codeOrdinal] ??= new CodeBlock(fields.paddingX, fields.theme));
			codeOrdinal++;
			block.update(segment.code, segment.lang, fields.paddingX, fields.theme);
			children.push(block);
		});
	}

	if (!changed) return;
	own.prose.length = proseOrdinal;
	own.tables.length = tableOrdinal;
	owned.set(component, own);
	container.clear();
	for (const child of children) container.addChild(child);
}

/** Segment edges carry the blank lines between blocks; the Spacer provides them instead. */
function trimBlankLines(text: string): string {
	return text.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
}

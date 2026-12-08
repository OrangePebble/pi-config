/**
 * Top-level fenced code blocks in assistant messages render as their own `CodeBlock`
 * components instead of inside pi's `Markdown`; top-level tables likewise become
 * `TableBlock`s (tables.ts). That makes each block a cell of its own
 * (with its own button), while code is drawn by pi's native Markdown renderer.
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
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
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
 * Children each message component's split produced, by ordinal, so they survive rebuilds: code
 * blocks and prose keep Markdown's render and per-block caches. A prose
 * entry is reused only for the same source Markdown, whose padding, theme and options it copies.
 */
interface Owned {
	code: CodeBlock[];
	prose: { source: Markdown; markdown: Markdown }[];
	tables: { source: Markdown; block: TableBlock }[];
}

const owned = new WeakMap<object, Owned>();

const lexer = new Marked();

/** A top-level fenced code block with copy actions and pi's native Markdown rendering. */
export class CodeBlock implements Component, SelectionSourced, ColumnsSourced {
	code = "";
	lang = "";
	private cache: { width: number; theme: Theme | undefined; lines: string[]; places: (RowPlace | undefined)[]; columns: ContentColumns[] } | undefined;
	private markdown: Markdown | undefined;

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
		this.markdown = undefined;
		this.cache = undefined;
	}

	invalidate(): void {
		this.markdown?.invalidate();
		this.cache = undefined;
	}

	/** Align with every other cell's button at the left edge. */
	[BUTTON_COLUMN](width: number): number | undefined {
		return BUTTON_WIDTH <= width ? 0 : undefined;
	}

	/** Delegate all visual styling and wrapping to pi's Markdown component. */
	render(width: number): string[] {
		const uiTheme = hooks[THEME]?.();
		if (this.cache?.width === width && this.cache.theme === uiTheme) return this.cache.lines;
		// A fence longer than any run in the source safely contains literal backticks.
		let fenceLength = 3;
		for (const match of this.code.matchAll(/`+/g)) fenceLength = Math.max(fenceLength, match[0].length + 1);
		const fence = "`".repeat(fenceLength);
		this.markdown ??= new Markdown(`${fence}${this.lang}\n${this.code}\n${fence}`, this.padX, 0, this.theme);
		this.markdown.invalidate();
		const lines = this.markdown.render(width);
		const contentWidth = Math.max(1, width - this.padX * 2);
		const indent = this.theme.codeBlockIndent ?? "  ";
		const NONE: ContentColumns = { first: 0, end: 0 };
		const places: (RowPlace | undefined)[] = [];
		const columns: ContentColumns[] = [];
		// Opening fences can wrap too. Use the native token renderer for the logical lines
		// so ANSI styles and word wrapping match the actual Markdown output exactly.
		const renderer = this.markdown as unknown as {
			renderToken(token: object, width: number, next: undefined): string[];
		};
		const logical = renderer.renderToken({ type: "code", text: this.code.replace(/\t/g, "   "), lang: this.lang }, contentWidth, undefined);
		const units = sourceLines(this.code);
		logical.forEach((line, index) => {
			wrapTextWithAnsi(line, contentWidth).forEach((_part, row) => {
				const unit = index > 0 && index < logical.length - 1 ? units[index - 1] : undefined;
				const col = this.padX + (row === 0 ? visibleWidth(indent) : 0);
				places.push(unit && { unit, col });
				columns.push(unit ? { first: col, end: Math.max(col, width - this.padX) } : NONE);
			});
		});
		this.cache = { width, theme: uiTheme, lines, places, columns };
		return lines;
	}

	/** Selection source: code without fences, renderer indentation or soft wraps. */
	[COPY_SELECTION](lines: readonly SelectedLine[], rendered: readonly string[]): string | undefined {
		const places = this.cache?.places;
		if (!places || places.length !== rendered.length) return undefined;
		return copyRows(layRows(rendered, places), lines, "rendered");
	}

	/** A selection covers only code, never the opening and closing fences. */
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

/** Read the live UI theme on every render so theme switches invalidate the code cache. */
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

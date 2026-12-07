import type { Component } from "@earendil-works/pi-tui";

/** Hover button at the left edge, or after a code block's language label. */
export const BUTTON_TEXT = " ⋯ ";
export const BUTTON_WIDTH = 3;

/** Stable across /reload, including code blocks created by an older module copy. */
export const BUTTON_COLUMN = Symbol.for("pi-cell-actions/button-column");

type PositionedCell = Component & {
	[BUTTON_COLUMN]?: (width: number) => number | undefined;
};

/** Assistant cells use their leading spacer; other blocks skip outside spacers. */
export function buttonRow(lines: readonly string[], includeLeadingSpacer = false): number | undefined {
	if (includeLeadingSpacer && lines.length > 0) return 0;
	const row = lines.findIndex((line) => line.trim().length > 0);
	return row >= 0 ? row : undefined;
}

/** Shared by rendering, hit-testing and menu placement; hide if it cannot fit. */
export function buttonColumn(cell: Component, width: number): number | undefined {
	const position = (cell as PositionedCell)[BUTTON_COLUMN];
	const column = position ? position.call(cell, width) : 0;
	return column !== undefined && column >= 0 && column + BUTTON_WIDTH <= width ? column : undefined;
}

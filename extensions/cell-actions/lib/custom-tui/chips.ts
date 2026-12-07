/**
 * Tab-chip styling after herdr's tab bar: the active chip is a solid accent block with
 * background-coloured text, inactive chips sit on a muted block, and a thin accent rule
 * underlines a strip. Inverse video over the accent foreground yields the solid block in any
 * theme without picking a contrasting text colour by hand.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

/** Minimum chip width, so short labels still read as tabs rather than highlighted words. */
const MIN_CHIP_WIDTH = 7;

/** `label` centred in a chip at least 7 columns wide, with two columns of room either side. */
export function chipLabel(label: string): string {
	const width = Math.max(MIN_CHIP_WIDTH, visibleWidth(label) + 4);
	const left = Math.floor((width - visibleWidth(label)) / 2);
	return " ".repeat(left) + label + " ".repeat(width - left - visibleWidth(label));
}

export function activeChip(theme: Pick<Theme, "style">, text: string): string {
	return theme.style(text, { fg: "accent", inverse: true });
}

export function inactiveChip(theme: Pick<Theme, "style">, text: string): string {
	return theme.style(text, { fg: "muted", bg: "selectedBg" });
}

/** An accent rule `width` columns long. */
export function rule(theme: Pick<Theme, "fg">, width: number): string {
	return theme.fg("accent", "─".repeat(Math.max(0, width)));
}

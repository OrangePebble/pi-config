/**
 * A horizontal strip of actions, styled as a herdr tab bar: a row of chips with an `esc` hint,
 * then a rule captioned with the strip's title. Left, right and tab move the selection, enter or
 * a click picks, and escape closes. Shown as an overlay; `width` is the width it needs.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Key,
	matchesKey,
	truncateToWidth,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { activeChip, chipLabel, inactiveChip, rule } from "./chips.ts";

const GAP = 1;
const HINT = "esc";

export class ActionStrip<T extends { label: string }> implements Component {
	private selected = 0;
	private readonly labels: string[];
	/** Start column of each chip, for mouse hit-testing. */
	private readonly starts: number[] = [];
	readonly width: number;

	constructor(
		private readonly actions: readonly T[],
		private readonly title: string,
		private readonly theme: Theme,
		private readonly done: (action: T | undefined) => void,
	) {
		this.labels = actions.map((action) => chipLabel(action.label));
		let col = 0;
		for (const label of this.labels) {
			this.starts.push(col);
			col += visibleWidth(label) + GAP;
		}
		const chipsWidth = col + GAP + visibleWidth(HINT) + 1;
		this.width = Math.max(chipsWidth, visibleWidth(title) + 4);
	}

	render(width: number): string[] {
		const chips = this.labels
			.map((label, i) => (i === this.selected ? activeChip(this.theme, label) : inactiveChip(this.theme, label)))
			.join(" ".repeat(GAP));
		const tabs = `${chips}${" ".repeat(GAP * 2)}${this.theme.fg("dim", HINT)} `;
		const caption = `${this.theme.fg("accent", "─ ")}${this.theme.fg("dim", this.title)} `;
		const underline = caption + rule(this.theme, width - visibleWidth(caption));
		return [truncateToWidth(tabs, width), truncateToWidth(underline, width)];
	}

	invalidate(): void {}

	handleInput(data: string): void {
		if (matchesKey(data, Key.left)) this.select(this.selected - 1);
		else if (matchesKey(data, Key.right) || matchesKey(data, Key.tab)) this.select(this.selected + 1);
		else if (matchesKey(data, Key.enter)) this.done(this.actions[this.selected]);
		else if (matchesKey(data, Key.escape)) this.done(undefined);
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const index = event.y === 0 ? this.chipAt(event.x) : -1;
		if (index < 0) return event.type === "click" ? { handled: true } : undefined;
		if (event.type === "move") {
			const changed = index !== this.selected;
			this.selected = index;
			return { handled: true, render: changed };
		}
		if (event.type === "click") {
			this.done(this.actions[index]);
			return { handled: true };
		}
		return undefined;
	}

	private select(index: number): void {
		const count = this.actions.length;
		this.selected = ((index % count) + count) % count;
	}

	private chipAt(x: number): number {
		return this.starts.findIndex((start, i) => x >= start && x < start + visibleWidth(this.labels[i]));
	}
}

/**
 * Which transcript components are cells, and what each offers. Any extension can register a
 * component prototype; cell-actions gives its instances the hover button and action menu.
 *
 * The registry lives on globalThis under a `Symbol.for` key, so the registering extension and
 * cell-actions may load in either order, and every module copy (after `/reload`, or under a
 * loader without a module cache) shares it. Importing this file has no side effects.
 */

import type { Component } from "@earendil-works/pi-tui";

export interface CellAction {
	label: string;
	/** Evaluated live while the menu is open; disabled actions cannot be activated. */
	disabled?: () => boolean;
	/** Performs the action and returns the confirmation to flash. */
	run(): Promise<string>;
}

export interface CellType {
	/** Names the cell in the menu caption and the "nothing to do" notice. */
	kind: string;
	/** Actions for one instance, computed when its menu opens; empty means the menu stays shut. */
	actions(cell: Component): CellAction[];
	/**
	 * Where the menu opens relative to the button; default `below`. Use `above` for cells that
	 * draw terminal images under their first row: kitty places images over text, so a menu
	 * drawn on those rows would be hidden. Falls back to below when there is no room above.
	 */
	menu?: "above" | "below";
}

type Patch = (proto: object, type: CellType) => void;

interface Registry {
	types: Map<object, CellType>;
	/** Set by cell-actions; absent until it loads. */
	patch?: Patch;
}

const REGISTRY = Symbol.for("pi-cell-actions/registry");

function registry(): Registry {
	return ((globalThis as typeof globalThis & { [REGISTRY]?: Registry })[REGISTRY] ??= { types: new Map() });
}

/**
 * Make instances of `proto` cells. Registering the same prototype again replaces its type, so
 * a reloaded extension re-registers rather than stacking. The innermost cell under the pointer
 * gets the button, so cells nested in other cells (a diagram in a message) work as expected.
 */
export function registerCell(proto: object, type: CellType): void {
	const reg = registry();
	reg.types.set(proto, type);
	reg.patch?.(proto, type);
}

/** For cell-actions: patch every registered prototype now, and each one registered later. */
export function onCellRegistered(patch: Patch): void {
	const reg = registry();
	reg.patch = patch;
	for (const [proto, type] of reg.types) patch(proto, type);
}

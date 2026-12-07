/**
 * Actions offered for each kind of cell. The cells are pi's built-in transcript components;
 * their content lives in private fields, so the views below name exactly the fields read.
 */

import { copyToClipboard } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { CellAction } from "./registry.ts";
import type { TableData } from "./tables.ts";

export type CellKind = "user" | "assistant" | "tool" | "custom" | "code" | "table";

type TextBlock = { type: string; text?: string };

interface UserCell {
	text: string;
}

interface AssistantCell {
	lastMessage?: { content: TextBlock[] };
}

interface ToolCell {
	args: unknown;
	result?: unknown;
	getTextOutput(): string;
}

interface CodeCell {
	code: string;
}

interface TableCell {
	data: TableData;
}

interface CustomCell {
	message: { content: string | TextBlock[] };
}

export interface CopyTarget {
	label: string;
	text: string;
}

/** Copy actions only; code blocks never execute from the transcript. */
export function cellActions(kind: CellKind, cell: Component): CellAction[] {
	return copyTargets(kind, cell).map(({ label, text }) => ({
		label,
		run: async () => {
			await copyToClipboard(text);
			return "Copied!";
		},
	}));
}

/** What a cell can copy, one entry per non-empty text; an empty cell offers nothing. */
export function copyTargets(kind: CellKind, cell: Component): CopyTarget[] {
	return candidates(kind, cell)
		.map(([label, text]) => ({ label, text: text.trim() }))
		.filter(({ text }) => text.length > 0);
}

function candidates(kind: CellKind, cell: Component): (readonly [label: string, text: string])[] {
	switch (kind) {
		case "user":
			return [["copy", (cell as unknown as UserCell).text]];
		case "assistant":
			return [["copy", joinText((cell as unknown as AssistantCell).lastMessage?.content ?? [])]];
		case "tool": {
			const tool = cell as unknown as ToolCell;
			return [
				["copy output", tool.result === undefined ? "" : tool.getTextOutput()],
				["copy input", JSON.stringify(tool.args, null, 2) ?? ""],
			];
		}
		case "code":
			return [["copy", (cell as unknown as CodeCell).code]];
		case "table": {
			const { raw, header, rows } = (cell as unknown as TableCell).data;
			const table = [header, ...rows];
			return [
				["copy markdown", raw],
				["copy TSV", table.map((row) => row.map(tsvField).join("\t")).join("\n")],
				["copy CSV", table.map((row) => row.map(csvField).join(",")).join("\n")],
			];
		}
		case "custom": {
			const { content } = (cell as unknown as CustomCell).message;
			return [["copy", typeof content === "string" ? content : joinText(content)]];
		}
	}
}

/** TSV has no quoting; spreadsheets paste a tab or newline inside a field as a new cell. */
export function tsvField(text: string): string {
	return text.replace(/[\t\n]/g, " ");
}

function csvField(text: string): string {
	return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Same extraction as pi's `/copy`: text blocks concatenated, thinking and tool calls left out. */
function joinText(blocks: readonly TextBlock[]): string {
	return blocks.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("");
}

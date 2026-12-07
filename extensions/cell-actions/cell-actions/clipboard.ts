/**
 * Image clipboard writes. pi's `copyToClipboard` handles text only, and its native clipboard
 * helper has no image setter, so this goes through the platform's own tools. There is no
 * terminal fallback: OSC 52 carries text only, so remote sessions cannot copy images.
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TIMEOUT_MS = 5000;

/** Put a PNG on the system clipboard. Throws when no route works. */
export async function copyPngToClipboard(png: Uint8Array): Promise<void> {
	if (process.platform === "darwin") {
		// AppleScript reads raw bytes from a file only; stdin would arrive as text.
		const file = join(tmpdir(), `pi-cell-image-${randomUUID()}.png`);
		writeFileSync(file, png, { mode: 0o600 });
		try {
			const script = ["on run argv", "set the clipboard to (read (POSIX file (item 1 of argv)) as «class PNGf»)", "end run"];
			if (await run("osascript", [...script.flatMap((line) => ["-e", line]), file])) return;
		} finally {
			unlinkSync(file);
		}
		throw new Error("Image copy failed: osascript could not set the clipboard");
	}
	if (process.platform === "linux") {
		if (process.env.WAYLAND_DISPLAY && (await run("wl-copy", ["--type", "image/png"], png))) return;
		if (process.env.DISPLAY && (await run("xclip", ["-selection", "clipboard", "-t", "image/png", "-i"], png))) return;
		throw new Error("Image copy needs `wl-copy` (Wayland) or `xclip` (X11)");
	}
	throw new Error(`Image copy is not supported on ${process.platform}`);
}

/**
 * Whether the command exited 0. Clipboard owners on Linux daemonize to keep the selection, so
 * the child gets no output pipes to hold open and is detached from pi's process group (same as
 * pi's own clipboard commands).
 */
function run(command: string, args: readonly string[], input?: Uint8Array): Promise<boolean> {
	return new Promise((resolve) => {
		const child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"], detached: true });
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			resolve(false);
		}, TIMEOUT_MS);
		const finish = (ok: boolean) => {
			clearTimeout(timer);
			resolve(ok);
		};
		child.on("error", () => finish(false));
		child.on("close", (code) => finish(code === 0));
		child.stdin.on("error", () => {});
		child.stdin.end(input);
	});
}

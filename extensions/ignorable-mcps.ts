import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Exact mcpServers names. Edit this list and /reload to apply changes.
const ignorableMcps = new Set(["freecad"]);
const header = "MCP servers need attention:\n";
const footer = "\nRun /mcp to fix.";

export function filterMcpWarning(
  message: string,
  ignored: ReadonlySet<string> = ignorableMcps,
): string | undefined {
  // Unknown formats pass through unchanged; never hide unrelated warnings.
  if (!message.startsWith(header) || !message.endsWith(footer)) return message;

  const lines = message.slice(header.length, -footer.length).split("\n");
  const remaining = lines.filter((line) => {
    const failed = /^  ([A-Za-z0-9_-]+): failed(?::|$)/.exec(line);
    return !failed || !ignored.has(failed[1]);
  });
  if (remaining.length === lines.length) return message;
  return remaining.length ? header + remaining.join("\n") + footer : undefined;
}

export default function (pi: ExtensionAPI) {
  let restore: (() => void) | undefined;

  pi.on("session_start", (_event, ctx) => {
    restore?.();
    restore = undefined;
    if (!ctx.hasUI) return;

    // Pi has no notification-filter hook. Its shared UI object lets us wrap
    // only notify, without replacing MCP support or changing server state.
    const ui = ctx.ui;
    const notify = ui.notify;
    const filteredNotify: typeof notify = (message, type) => {
      const filtered = type === "warning" ? filterMcpWarning(message) : message;
      if (filtered !== undefined) notify.call(ui, filtered, type);
    };
    ui.notify = filteredNotify;
    restore = () => {
      if (ui.notify === filteredNotify) ui.notify = notify;
    };
  });

  pi.on("session_shutdown", () => {
    restore?.();
    restore = undefined;
  });
}

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { TuiAltScreen } from "@earendil-works/pi-tui";

/** Opt into hover events that Pi disables by default under tmux to avoid lag. */
export default function (pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui" || !process.env.TMUX) return;

    // A zero-height widget exposes the live TUI without replacing the editor/footer.
    ctx.ui.setWidget("tmux-hover", (tui) => {
      const terminal = tui.terminal;
      const enabled = tui instanceof TuiAltScreen;
      if (enabled) terminal.write("\x1b[?1003h");

      return {
        render: () => [],
        invalidate() {},
        // Restore Pi's button-motion mode when the widget is removed on reload.
        // Pi also disables all mouse reporting when the fullscreen TUI stops.
        dispose() {
          if (enabled) terminal.write("\x1b[?1003l\x1b[?1002h");
        },
      };
    }, { placement: "belowEditor" });
  });
}

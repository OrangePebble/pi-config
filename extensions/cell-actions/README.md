# Local pi-cell-actions

Vendored from [EJX537/pi-cell-actions](https://github.com/EJX537/pi-cell-actions)
at revision `40149333828f33d77f5eb2d83c985514b4f5dc03`, written for Pi 1.8.0.
The original MIT [LICENSE](LICENSE) is retained.

## Local changes

- Removed the **Run** action, its execution code and its shell-fence parser.
  Transcript menus do not execute code blocks.
- Put `⋯` flush against the left edge of every cell, including code blocks,
  with an extra trailing space. Menus open aligned with the button's left edge,
  clear of the scrollbar. Rendering, hit-testing and menu placement share
  `buttonColumn()` in `cell-actions/style.ts`. Hide the button if it cannot fit.
- Render code blocks with Pi's native Markdown component: standard fences,
  indentation, syntax highlighting and wrapping, without custom headers, line
  numbers, gutters or collapsed previews.
- Skip leading unpainted spacers, but include the block's styled top-padding row,
  so the button sits at the top inside the block rather than on its first text row.
  Hit-testing uses the same rendered row.

## Features

- Wrapped paragraph selections copy without terminal-wrap newlines.
- Code selections omit fences and renderer indentation, rejoining wrapped lines
  and restoring source tabs.
- Table drags select text within one cell or rectangular ranges across cells.
  Double-click selects a cell; triple-click selects a row. Rectangles copy as TSV.
- Hover messages, code blocks, tables or tool calls for action menus. Tables offer
  Markdown, TSV and CSV; tools offer input/output copies. Menus support arrow
  keys, Enter and Escape.
- User, assistant and tool cells also offer **rewind** and **fork** when they map
  to a session entry. Code, table and custom cells stay copy-only. Navigation
  actions are dimmed and cannot be clicked or selected while the agent is busy;
  copy actions remain enabled. Unfinished tools have disabled navigation actions.
- Rewind uses Pi's `/tree` semantics: user messages return to the editor ready
  to resend, while assistant messages and tool results are included in the active
  branch. Fork creates a separate session with the same before/through behavior.
  Rewind offers the same No summary, Summarize and Summarize with custom prompt
  choices as `/tree`, respecting `branchSummary.skipPrompt`. Cancelling the custom
  instructions returns to the summary choices; cancelling the selector does not
  navigate or open `/tree`. Summarization shows an animated progress loader;
  Escape aborts Pi's native branch summary and keeps the loader visible until
  cancellation settles. Fork does not request a summary, matching Pi's native
  fork behavior.
  Neither action undoes file edits or shell-command effects. Later history is
  retained. Targets are checked again against the active session and branch.
  Live user cells are mapped through source-message timestamps, not displayed
  text; restored cells use session-entry IDs. Reopen an unfinished tool's menu
  after completion to enable its navigation actions.
- `/cell-navigate` is the internal command bridge used by the menu to access Pi's
  native navigation APIs; it does not send the action to the model.

Selections require fullscreen mode. In tmux, `tmux-hover.ts` enables the mouse
motion events needed for the button to appear.

Settings go under `cellActions` in Pi's global or project settings:

```json
{ "cellActions": { "copyMarkdown": "rendered" } }
```

`rendered` is the upstream default; `source` copies raw Markdown instead.

## Loading and maintenance

Home Manager links this directory mutably to `~/.config/pi/cell-actions`.
The existing settings entry loads `cell-actions/index.ts`; no package manager
installation or generated wrapper is required. Rebuild/activate once to replace
the old store-backed source, then restart Pi. Subsequent source edits use `/reload`.

The extension still patches private TUI internals. Upstream is explicitly
unmaintained; recheck loading, selection and mouse behavior before upgrading Pi.

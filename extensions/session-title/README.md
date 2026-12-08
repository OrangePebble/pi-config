# Session-wide titles

A dependency-free Pi extension shared by terminal Pi and Pi Web. It replaces
`npm:pi-title` without a custom UI, image-installed extensions, or config-saving
commands.

## Context

Title requests contain the opening user request (up to 3,000 characters), the
latest compaction summary (up to 3,000), up to six earlier user requests sampled
across the history (up to 300 each), the last eight text-bearing user/assistant
messages (up to 600 each), and the existing title. The earlier-request outline
covers the middle of sessions that have not compacted. The serialized request is
limited to 12,000 characters, including JSON escaping. The prompt anchors names
to the session's overall goal, not incidental debugging or the last prompt.

Only the active branch is read. Branch-local context edits are honored. Direct
tool output, tool arguments, images, thinking blocks, and failed assistant
responses are excluded. Summaries can themselves contain information from tools;
this is not a sensitive-data redaction system.

## Commands

- `/title`: regenerate using the broader session context; refuses to overwrite a
  manual name.
- `/title force`: explicitly replace a manual name and return ownership to the
  extension.

Use Pi's built-in `/name <text>` to set a protected manual name.

Preferences are read from `<agent-dir>/session-title.json` on each request. Edit
`../../session-title.json` in this repo; commands never rewrite the config or its
symlink. Home Manager forces the config symlink, and Pi Web mounts it read-only.

| Option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Automatic naming after the first successful settled reply |
| `model` | `github-copilot/gpt-6-luna:low` | Exact `provider/model[:thinking]`; `null` follows the active model |
| `maxTokens` | `2112` | Total output budget, **including reasoning** |
| `maxLength` | `60` | Title character limit |
| `refreshTurns` | `0` | No periodic retitling; positive values refresh every N completed user exchanges |
| `timeoutMs` | `30000` | Deadline for a title request |

A configured model is fail-closed: missing authentication, lookup failures, or
provider errors do not fall back to a different model/provider. Model usage is
recorded in session totals. No tools are supplied to the naming model.

Attempts and ownership are stored in branch-local custom entries, not model
context. Reload/resume do not repeat initial attempts, including failed ones;
manual regeneration retries explicitly. Existing automatic `pi-title` names are
recognized without immediately renaming them. Other existing names are protected.
Pending calls are cancelled on manual renames, shutdown, reload, session switches,
and tree navigation, with generation checks guarding against late results.

## Tests

From the pi-config root:

```sh
node --experimental-strip-types --test tests/session-title.test.ts
```

Tests exercise the actual extension with a stub host and no provider calls or
user credentials. They cover context budgets, compaction, context edits, manual
names, persisted attempts, cadence, provider failures, timeouts, and cancellation.

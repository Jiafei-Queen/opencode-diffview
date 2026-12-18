# Web viewer

`ocdiff --web` serves a native web interface on localhost and opens it in the
browser. The CLI and TUI remain unchanged and can be used at the same time.

```sh
ocdiff --web
ocdiff --web --port 8080
ocdiff --web --port 0 --no-open
ocdiff --web --patch changes.diff
ocdiff --web --open "payments refactor"
git diff HEAD | ocdiff --web -
```

The server binds to `127.0.0.1` only and prints a URL containing a per-launch
access token. Open that URL; the token is kept in session storage for reloads.
Requests must target localhost and carry the token. `--port` defaults to 4317;
`0` selects a free port. `--no-open` skips opening the browser.

## Features

The web viewer mirrors the OpenCode keymap and the TUI feature set:

- File tree with reviewed markers, collapsing reviewed files, file/hunk
  navigation, single-file mode, and split/unified layouts with a narrow-width
  unified fallback
- Branch, committed, working-tree, patch, and saved-review sources; base
  branch selection with search
- All 34 bundled themes with runtime `t`/`T` switching; dark/light mode comes
  from config or CLI flags
- Inline comments created by selecting new-file text or clicking/dragging new
  line numbers, then pressing `C` or `Enter` (double-clicking a line number
  opens the editor directly). The comment editor and saved comment cards render
  inline at the anchored diff line and span the full diff width; editing stays
  inline. Pressing `C` with no selection enters comment mode; `Esc` cancels.
  Comment list, edit/delete, and Markdown preview/download/clipboard export are
  included.
- Diff rows, file headers, and line gutters have hover and selection
  highlights. Long lines wrap within the diff pane instead of scrolling
  horizontally.
- Named review snapshots, progress, comments, and deletion
- Branch and working-tree image previews with click-to-enlarge
- Shared settings file with the CLI (`--no-save` disables writes)

Differences from the TUI:

- Only the OpenCode keymap is implemented; Vim mode is TUI-only.
- Syntax highlighting uses a lightweight browser tokenizer styled with the
  active OpenCode theme syntax colors rather than Tree-sitter grammars.
- Native browser text selection/copy replaces OSC 52; `q` asks you to close
  the browser tab. Comment Markdown exports through browser download or the
  clipboard instead of writing a workspace path.
- Working diff refreshes by reloading the page; there is no filesystem watcher.

## Keys

`j`/`k` and arrows scroll, `PgUp`/`PgDn` and `Ctrl+B`/`Ctrl+F` page,
`Ctrl+U`/`Ctrl+D` half-page, `gg`/`G` start/end, `[`/`]` hunks, `n`/`p` files,
`b` tree, `s` single-file, `v` split/unified, `d` source/base, `t`/`T` themes,
`m` reviewed (collapses the file until unmarked), `C` comment selected text/lines,
`Enter` confirm a line selection, `c` comment list, `e` export,
`Ctrl+S`/`S` save review, `r` saved reviews, `?` help, and `Esc` closes dialogs
or clears the line selection. Keyboard shortcuts are ignored while typing in
form fields.

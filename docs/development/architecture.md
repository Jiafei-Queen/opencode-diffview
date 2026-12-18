# Architecture

## Data flow

```text
CLI arguments / stdin
  → GitProvider or PatchProvider
  → DiffFile[]
  → DiffViewer controller
  → OpenTUI + Solid renderables
```

Both providers implement the small `DiffProvider` interface in `src/model.ts`.
The viewer does not import Git, filesystem, HTTP, OpenCode client, or session
code. A result contains only file paths, unified patches, change counts, status,
and display metadata.

`GitProvider` executes the system Git binary with `Bun.spawn`. `branch` compares
the merge base with the working copy, `committed` compares it with `HEAD`, and
`working` compares `HEAD` with the working copy. Working comparisons also add
untracked files. Binary untracked files receive a placeholder rather than being
decoded as text.

`PatchProvider` splits Git and generic unified patches into the same model. It
can read a file or stdin. For piped input, the CLI opens the controlling TTY for
keyboard input after consuming the patch.

## Viewer boundary

The upstream plugin context is intentionally absent. `DiffViewer` owns local
signals for source, base, selection, reviewed files, layout, keymap, and dialogs.
It uses OpenTUI keyboard handling directly. There is no router, panel host,
plugin registry, background service, updater, or persistent OpenCode
configuration.

`src/ui/keymap.ts` defines the `opencode` and `vim` keymaps. The OpenCode handler
stays in `DiffViewer`; Vim mode is routed to `src/ui/vim/controller.ts`. The
controller has no JSX and is split into a pure state/command parser, a logical
document/search model, and a render adapter:

- `state.ts` parses mode keys and `:` commands.
- `document.ts` builds searchable diff lines from `DiffFile.patch`, maps unified
  and split rows, and owns structured VISUAL ranges.
- `render.ts` maps logical lines to `CodeRenderable` coordinates through the
  renderable's `lineInfo` (including wrapped lines and the two-cell tab
  indicator), maps clicks back to diff lines/columns, positions the terminal
  cursor, and drives OpenTUI text selection.
- `view.tsx` renders the status line and the `:` / `/` input.

`src/ui/clipboard.ts` owns the clipboard boundary. It writes through the
OpenTUI host clipboard and OSC 52 together, falling back to OSC 52 when the host
is unavailable. `DiffViewer` takes an optional `ClipboardPort` so tests can
observe writes without touching the real clipboard. In OpenCode mode the
renderer's `selection` event copies completed mouse drags and shows a toast;
Vim mode routes `y` and `yy` through the same port and reports in the status
line.

Dialogs keep priority over both keymaps. Vim mode suspends its cursor and
selection while a dialog is open. `v` is migrated to VISUAL and layout moves to
`:diff`; file navigation moves from `n`/`p` to `}`/`{` because `n`/`N` are search
matches. VISUAL ranges are clamped to the file where the selection started, and
scrolling clamps the cursor to the visible diff lines. The file tree highlight,
`m`, and `:mark` use the cursor's file rather than the viewport top. Clicking diff
text moves the cursor; clicking a header or tree row moves to that file.
Convenience keys such as `b`, `s`, `d`, `t`/`T`, `m` and `r` remain.

The file tree highlights the file at the top of the patch viewport. Clicking a
file in the patch pane selects it without scrolling, so `m` can mark a short
file that cannot reach the viewport top. Hovering a file lifts its header with a
neutral tint; the selected header uses a low-alpha accent tint plus a bold
basename, avoiding the bright focused surface some themes define. User scrolling
drops the selection and the viewport-top file wins again; programmatic
navigation and layout reflows keep it. Every file header also has a clickable
`mark`/`unmark` button for the same toggle.

`DiffViewer` receives an optional `SnapshotPort` and never touches the
filesystem itself. `src/store/snapshot.ts` implements the port: it writes one
directory per named review under the machine state directory, validates metadata
on read, and skips damaged entries when listing. `src/config/paths.ts` resolves
`OCDIFF_STATE_HOME`, `XDG_STATE_HOME`, and the `~/.local/state` fallback.
Saving a review is explicit (`Ctrl+S`); progress is persisted only after a
review exists. Opening a saved review swaps the viewer's provider to a
read-only `Saved` provider and restores reviewed markers.

Comments are structured data (`Comment` with a file/hunk/side/line anchor) and
are persisted in a separate `comments.json` per snapshot, so editing a comment
never rewrites the stored diff. `snapshot.updateComments` is debounced like
review progress. Without a saved review comments stay in memory and closing or
switching source can prompt to save, export, or discard them. Markdown is an
export format only; `src/comment/format.ts` owns the template parser and
formatter, while `src/comment/anchor.ts` normalizes selections, resolves anchors
back to logical lines, and implements overlap snapping. `C` selection in
OpenCode maps mouse coordinates through the same `positionAt` document model as
Vim, exposed by `src/ui/diff-document.ts`.

`PatchDiff` retains the upstream multi-hunk rendering and large-addition
virtualization. Files over 3000 added lines are split into 128-line chunks;
only the visible chunks and one chunk on either side are mounted. Highlighting
runs against the whole file before highlights are sliced into chunks. An active
comment card temporarily disables virtualization for its file and splits the
target hunk at the selected line, recomputing both `@@` headers and row counts;
saved comments only tint the rows through `setLineColor`.

## Themes

`src/ui/themes/index.ts` registers all 34 bundled OpenCode palettes: the two v2
documents and 32 v1 presets. V1 sources are migrated with `migrateV1`; v2
sources are parsed with `parseThemeDocument`. Documents and resolved palettes
are cached lazily per `name` and mode. Themes that only provide one mode fall
back to it, and the footer shows the effective mode.

`ThemeProvider` keeps the active name and mode in signals. It exposes the
resolved palette through `createComponentTheme`, whose getters read the active
selection, so components can keep `const theme = useTheme()` and still repaint
when the theme changes. `useSyntax()` returns an accessor because replacing the
palette regenerates the OpenTUI `SyntaxStyle`; the previous style is destroyed
after the renderer goes idle.

`t` and `T` cycle palettes in `THEME_ORDER`, preserving the requested mode.
Switching does not remount the viewer, so reviewed state, scroll position, and
layout survive. The footer always shows the active theme; `--theme` and
`--mode` select the initial values, and `--list-themes` prints the names.

Image files in working comparisons render a working-tree thumbnail through the
provider's `loadImage`; clicking it opens a local enlarge dialog. Committed
comparisons never show the working-tree image, and deleted images have no
previous-revision preview.

## Web viewer

`ocdiff --web` starts a local HTTP server (`src/server/web-server.ts`) and
serves a dependency-free browser UI bundled from `src/web/`. The TUI and web
viewer are separate presentation layers over the same providers, comment
anchors/formatters, file tree, snapshot store, settings, and theme palettes.

The browser bundle is built by `script/build-web.ts` into `dist/web/` and
inlined into `src/server/embedded-assets.ts`, so the compiled `ocdiff` binary
still contains both viewers. `src/server/protocol.ts` holds the shared request
and response types. The server binds to `127.0.0.1`, validates `Host`/`Origin`,
and requires a per-launch token on `/api/*`; `cwd` is fixed at launch, image
requests are limited to working-content files inside the workspace, and
`--no-save` keeps snapshots and settings read-only. Diff and saved-review
transitions use session generations so a stale response cannot replace the
current provider or source.

Routes cover initial state, diff fetching, branch/default-base queries,
themes (resolved palettes serialized to CSS variables), image bytes, settings
updates, and saved-review list/save/open/progress/comments/delete. The client
keeps transient UI state (selection, dialogs, scroll) locally and persists
settings through the same serialized writer as the TUI. `src/web/app.ts` is a
small DOM store with delegated events; `src/web/review-session.ts` serializes
saved-review writes and restores the first unreviewed file. `src/web/diff.ts`
builds unified/split rows from the shared patch parser, `src/web/highlight.ts`
tokenizes lines into theme syntax classes, and `src/web/theme.ts` applies
palette variables.

The web viewer intentionally supports only the OpenCode keymap. Native
selection/copy replaces OSC 52, exports download Markdown or copy to the
clipboard, and syntax highlighting is a lightweight tokenizer rather than
Tree-sitter.

## Configuration

`src/config/settings.ts` owns the settings schema, per-field validation, and CLI
override merging, including the `keymap` field. `src/config/paths.ts` resolves
the XDG config and state directories. Interactive viewer changes flow through
`onPreferencesChange` and the theme provider's `onChange` callback to a
serialized writer in `src/index.ts`; command-line overrides never reach that
writer. `--no-save` disables the writer and wraps the snapshot port in a
read-only adapter. `src/config/io.ts` provides the shared atomic JSON read/write
helpers used by both settings and saved reviews.

## Lifecycle

`src/ui/app.tsx` owns the OpenTUI renderer. Closing the viewer destroys the
renderer and restores the terminal. A non-interactive stdout is rejected. Patch
input may use a non-TTY stdin; interactive keys then come from a separately
opened terminal: `/dev/tty` on POSIX, and on Windows a read/write `CONIN$`
stream whose raw mode is applied via `SetConsoleMode` FFI
(`src/util/win32-tty.ts`), because Bun's `tty.ReadStream.setRawMode` only
works on fd 0 there. Piped patch input (`ocdiff -`) is POSIX-only: Bun on
Windows cannot consume a piped fd 0 and reopen the console for keys in the
same process, so the CLI rejects it with a message pointing at `--patch <file>`
or bash/zsh process substitution. After the viewer closes and pending config
writes flush, the CLI exits explicitly: a `tty.ReadStream` on `/dev/tty` keeps
Bun's event loop alive even after `destroy()`.

## Testing

- `test/patch.test.ts`: patch parsing, counts, paths, hunks, and chunking
- `test/git.test.ts`: real temporary Git repositories and source semantics
- `test/file-tree.test.ts`: pure tree and navigation algorithms
- `test/cli.test.ts`: argument validation
- `test/settings.test.ts`: config defaults, validation, overrides, and disk round-trips
- `test/snapshot.test.ts`: saved review storage, naming, progress, and validation
- `test/viewer.test.tsx`: real OpenTUI frames, layouts, review, errors,
  scroll-following highlight, and large-file mount counts
- `test/viewer-settings.test.tsx`: persisted preferences and layout callbacks
- `test/viewer-snapshot.test.tsx`: saving, listing, opening, deleting, and
  progress recording in the viewer
- `test/viewer-source.test.tsx`: source/base keyboard workflows
- `test/vim-document.test.ts`, `test/vim-state.test.ts`: Vim document rows,
  search/smartcase, selection text, commands, and hunk/file navigation
- `test/viewer-vim.test.tsx`: Vim modes, visual selection, search, conflict keys,
  status line, and keymap switching
- `test/viewer-copy.test.tsx`: copy-on-select, the clipboard toast, Vim yanks,
  and the clipboard port boundary
- `test/themes.test.ts`: theme resolution, mode fallback, labels, and cycling
- `test/theme-switch.test.tsx`: real frames, syntax replacement, footer labels,
  reviewed-state retention, and base-search input isolation
- `test/image.test.tsx`, `test/viewer-image.test.tsx`: image decode, abort,
  error recovery, and the committed-image constraint
- `test/web-server.test.ts`: web assets, local auth/host checks, diff/theme/
  settings routes, saved-review lifecycle, stale request handling, and images
- `test/web-review-session.test.ts`: serialized review writes and file restore
- `test/web-api.test.ts`: unload-safe review request behavior
- `test/web-style.test.ts`: split-cell diff kind styling

Run checks from the project root with `bun run check`. `bun run build:web`
rebuilds the browser assets and the generated embedded-assets module; `test`
and `typecheck` run it first, and the test preload builds it if missing.

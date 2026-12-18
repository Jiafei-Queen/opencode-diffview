# opencode-diffview

> **Unofficial project.** This is a community project, not an official OpenCode
> product. It is not affiliated with, endorsed by, or maintained by OpenCode or
> its authors. The "OpenCode" name is used only to describe the origin of the
> adapted Diff Viewer code and theme assets. See [NOTICE](NOTICE) for upstream
> attribution.

A standalone terminal Diff Viewer extracted from OpenCode's TUI. It renders local
Git comparisons and unified patches with OpenTUI, Solid, and Tree-sitter syntax
highlighting. It does not start or require an OpenCode server.

The command is `ocdiff`; the project is named after the OpenCode Diff Viewer it
was extracted from.

## Features

- File tree, addition/deletion counts, and reviewed markers
- Named, self-contained review snapshots that survive branch and working-tree changes
- Split and unified layouts with narrow-terminal fallback
- File and hunk navigation, paging, and single-file mode
- Branch, committed, and working-tree comparisons
- Unified diff files and stdin input
- Working-tree image previews with click-to-enlarge
- Large added-file virtualization
- All 34 bundled OpenCode color themes with runtime `t` / `T` switching
- Dark and light modes
- OpenCode or Vim keybindings with NORMAL, VISUAL and COMMAND modes
- Inline line comments with Markdown export to file, clipboard, or stdout, saved with reviews
- Copy-on-select in OpenCode mode and `y` / `yy` in Vim mode, with host clipboard and OSC 52 support
- Persistent theme, layout, keymap, and scroll settings
- Local web viewer (`ocdiff --web`) with a native browser UI sharing the same
  diff, comment, review, theme, and settings data as the TUI

## Install from source

Bun 1.4 or later and Git are required for development. Git is only needed at
runtime for repository comparisons, not for patch-file input.

```sh
bun install
bun run build -- --compile
./dist/ocdiff --help
```

## Usage

```sh
# Branch commits and local changes relative to the detected base
ocdiff

# Select the comparison explicitly
ocdiff --base main --source committed

# Staged, unstaged, and untracked changes relative to HEAD
ocdiff --source working

# Read a patch file
ocdiff --patch changes.diff

# Pipe a patch; keyboard input is reconnecting to the controlling terminal
git diff HEAD | ocdiff -

# Start with a bundled theme and color mode
ocdiff --theme tokyonight --mode light

# Use Vim keybindings
ocdiff --keymap vim

# Discover theme names
ocdiff --list-themes

# Open the browser UI on localhost
ocdiff --web

# Save a review from the viewer with Ctrl+S, then reopen it later
ocdiff --list-saved
ocdiff --open "payments refactor"
```

Display options include `--theme <name>` (default from config or `opencode2`),
`--mode dark|light`, `--keymap opencode|vim`, `--view auto|split|unified`,
`--no-tree`, and `--single`. Scroll speed is adjustable with `--scroll-lines
<1-20>` for `j`/`k` and arrow keys and `--scroll-wheel <0.25-5>` for the mouse
wheel. For the web viewer, `--port <n>` selects the local port (default 4317;
`0` picks a free port) and `--no-open` skips opening the browser. The web
viewer supports the OpenCode keymap only and binds to localhost with a
per-launch access token; see [Web viewer](docs/features/web.md).

Theme, layout, keymap, and scroll settings are read from
`$XDG_CONFIG_HOME/ocdiff/config.json`; interactive changes such as `t`, `b`,
`s`, `:diff`, and `:set` are written back. Command-line values only affect the
current run. Use `--no-save` to disable all writes.

## Keys

The default keymap is OpenCode. Start with `--keymap vim` or set
`"keymap": "vim"` in the config file.

### OpenCode keymap

| Key | Action |
| --- | --- |
| `j` / `k`, arrows | Scroll (step set by `--scroll-lines`) |
| `PgUp` / `PgDn`, `Ctrl+B` / `Ctrl+F` | Page up/down |
| `Ctrl+U` / `Ctrl+D` | Half-page up/down |
| `gg` / `G`, `Home` / `End` | Start/end |
| `[` / `]` | Previous/next hunk |
| `n` / `p` | Previous/next file |
| `b` | Toggle file tree |
| `s` | Toggle single-file mode |
| `v` | Toggle split/unified view |
| `d` | Choose source or base |
| `t` / `T` | Next/previous color theme |
| `m` | Mark file reviewed |
| `C` / `c` | Comment selection / comment list |
| `e` | Export comments (file, clipboard, or stdout) |
| `Ctrl+S` / `S` | Save a named review snapshot |
| `r` | Open saved reviews |
| `?` | Help |
| Mouse drag | Copy selected text and show a toast |
| `q`, `Esc`, `Ctrl+C` | Close |

Click a highlighted line number to expand or collapse its comment.

### Vim keymap

`v` enters VISUAL and split/unified moves to `:diff`. Search uses `/` and `?`;
`n` / `N` move between matches. `?` is no longer help; use `:help`.

| Key | Action |
| --- | --- |
| `h` / `j` / `k` / `l`, arrows | Move cursor |
| `0` / `^` / `$` | Line start/first non-blank/end |
| `gg` / `G`, `Home` / `End` | Start/end |
| `Ctrl+D` / `Ctrl+U`, `Ctrl+F` / `Ctrl+B` | Half/full page |
| `[` / `]` | Previous/next hunk |
| `}` / `{` | Previous/next file |
| `v` / `V` | VISUAL character / line |
| `y` / `yy` | Copy selection / current line |
| `C` | Comment selection; `Enter` confirms |
| `c` | Comment list (NORMAL); create from selection (VISUAL) |
| `e` | Export comments (file, clipboard, or stdout) |
| `/` / `?` | Search forward/backward |
| `n` / `N` | Next/previous match |
| `:` | COMMAND mode |
| `:diff` | Toggle split/unified |
| `:help` | Help |
| `:q` | Close |
| `b` / `s` / `d` / `t` / `T` / `m` / `r` | Keep their OpenCode actions |
| `q`, `Ctrl+C` | Close |
| `Esc` | Cancel pending input, VISUAL, or COMMAND |

See [Vim mode](docs/features/vim-mode.md) for commands and selection details.

Reviewed state and source/base last only for the current process unless the
review is saved with `Ctrl+S`; saved reviews keep the diff, timestamps,
comments, and progress under the state directory. Comments also export to
Markdown with `e` / `:export`, which offers file, clipboard, and stdout targets.
Theme, layout, keymap, scroll, and the last export target persist in the config
file. Image previews show the working tree only; committed and deleted images are
never substituted with working-tree content. OpenCode session-based “Last turn”
diffs are outside this tool's scope.

## npm packages

```sh
bun run build -- --compile            # host binary
bun run build -- --compile --target linux-x64   # optional cross targets
bun run pack                          # dist/npm/*.tgz
```

`pack` produces one package per compiled platform plus an `opencode-diffview`
wrapper whose optional dependencies select the right binary at install time and
expose the `ocdiff` command.

## Development

```sh
bun run typecheck
bun test --timeout 30000
bun run build
```

See [the architecture guide](docs/development/architecture.md),
[Web viewer](docs/features/web.md),
[comments](docs/features/comments.md),
[saved reviews](docs/features/saved-reviews.md),
[configuration](docs/features/configuration.md),
[Vim mode](docs/features/vim-mode.md),
[build and release notes](docs/development/release.md), and
[upstream provenance](docs/development/upstream.md).

## License

MIT. This project includes adapted OpenCode source and theme assets; see
[NOTICE](NOTICE).

# Vim mode

Start with `--keymap vim` or set `"keymap": "vim"` in the config file. The
default keymap is OpenCode and is unchanged.

The viewer uses Vim's three main modes: NORMAL, VISUAL and COMMAND. Search uses a
separate prompt.

## Conflict mapping

Only keys that conflict with Vim or comment selection are migrated. The rest of
the OpenCode convenience keys stay available.

| OpenCode key | Vim mode |
| --- | --- |
| `v` split/unified | `v` VISUAL; use `:diff` for layout |
| `n` / `p` files | `n` / `N` search matches; use `}` / `{` or `:next` / `:prev` |
| `/`, `?` help | `/`, `?` search; use `:help` |
| `c` / `C` comments | `c` comment list in NORMAL and comment creation in VISUAL, `C` comment selection; Vim's change operators are not implemented |
| `e` export | `e` exports comments; the word motion is not implemented |
| `Esc` close | `Esc` cancels a mode; use `q`, `:q` or `Ctrl+C` |

`b`, `s`, `d`, `t` / `T`, `m`, `r`, `Ctrl+S` / `S` keep their OpenCode actions.

## NORMAL

| Key | Action |
| --- | --- |
| `h` / `j` / `k` / `l`, arrows | Move the cursor |
| `0` / `^` / `$` | Line start, first non-blank, line end |
| `gg` / `G`, `Home` / `End` | Start/end |
| `Ctrl+D` / `Ctrl+U` | Half page |
| `Ctrl+F` / `Ctrl+B`, `PgDn` / `PgUp` | Page |
| `[` / `]` | Previous/next hunk |
| `{` / `}` | Previous/next file |
| `v` / `V` | VISUAL character / line |
| `y` / `yy` | Copy selection / current line |
| `C` | Comment selection; `Enter` confirms |
| `c` / `e` | Comment list / export picker |
| `/` / `?` | Search forward/backward |
| `n` / `N` | Next/previous search match |
| `:` | COMMAND |
| `q` | Close |

`j` / `k` always move one diff line in Vim mode. `--scroll-lines` only applies to
the OpenCode keymap. While the cursor line stays visible, mouse scrolling keeps
it on that logical diff line. If scrolling would move it outside the viewport,
the cursor is clamped to the nearest visible diff line so it always remains on
screen.

Clicking diff text moves the cursor to the clicked line and column. Clicking a
file header or a tree row moves to the first line of that file. Dragging still
creates a text selection. The file tree highlight and current-file commands such
as `m` and `:mark` follow the cursor. After a file is marked reviewed, it
stays selected until the cursor moves again.

## VISUAL

`v` starts characterwise selection and `V` starts linewise selection. Motions
extend the selection. `y` copies it to the system clipboard and returns to
NORMAL. The copy writes to the host clipboard when one is available and also
uses OSC 52, which covers remote terminals. `c` creates a comment from the
selection and opens the inline card. `Esc` cancels. `o` swaps the anchor and
focus. VISUAL is limited to the file where it started: motions stop at that
file's boundaries and file navigation is ignored.

In the OpenCode keymap, dragging with the left mouse button copies the selected
text on release and shows a temporary "Copied to clipboard" toast. Mouse
selection does not trigger that copy in Vim mode, where `y` is explicit.

The selection is stored as a structured range of file, hunk, diff line and
column, which feeds the comment action. In the split layout the screen highlight
uses OpenTUI's text selection and follows the rendered rectangle. In unified
layout a plain VISUAL selection also uses the native text selection and covers
every rendered row, including removed lines, so deleted code can still be
copied. Comment selection (`C` / `:comment`) highlights only the new-file rows
(context and added lines), so removed rows inside the range are not tinted.
Copied text is rebuilt from the logical range in both layouts.

## COMMAND

Commands are typed on the bottom line. `Enter` executes and `Esc` cancels.
Up/down recall command history.

```text
:diff                  Toggle split/unified
:next / :prev          Next/previous file
:source [mode]         Open the source picker or set branch/committed/working
:base [ref]            Open the base picker or set a base
:tree                  Toggle the file tree
:single                Toggle single-file mode
:theme [name|next|prev]
:mark                  Toggle the current file's reviewed state
:save [name]           Open the save dialog (optional name)
:saved                 Open saved reviews
:comment               Start comment selection, or use the VISUAL range
:export [path]         Export comments (picker, or write to path)
:export-clipboard      Copy comments to the clipboard
:export-stdout         Close the viewer and print comments to stdout
:help                  Show Vim shortcuts
:set keymap=vim|opencode
:noh                   Clear the search highlight
:q / :quit             Close
```

`b`, `s`, `d`, `t` / `T`, `m`, `r` and `Ctrl+S` / `S` remain shortcuts for the
same actions.

`:set keymap=opencode` switches back immediately. OpenCode mode has no command
line, so switching from OpenCode to Vim at runtime requires the config file or
`--keymap`.

## Search

Search uses JavaScript regular expressions. Smart case is enabled: a pattern
with no uppercase characters ignores case; any uppercase character makes the
search case-sensitive.

- `/pattern` searches forward and `?pattern` searches backward.
- `n` repeats the last direction and `N` reverses it.
- Matches wrap around. The status line shows the pattern and `[current/total]`.
- The current match is highlighted. `:noh` clears the highlight while keeping the
  pattern for `n` / `N`.
- Invalid patterns keep the prompt open and show an error.

Search runs against the logical diff text, including content that is currently
outside the viewport and content in virtualized large additions. Reviewed files
are hidden from the rendered diff and are therefore not searched.

## Status line

In Vim mode the bottom line shows the active mode, pending key, current file and
line/column, and search position. The command/search input appears below it.

## Limitations

This is a viewer-oriented Vim layer, not a full text editor. Macros, registers,
operators, text objects, counts, blockwise selection, marks and undo are not
implemented. Word motions are omitted so that `b` keeps its OpenCode file-tree
action and `e` can export comments. Wrapped long lines use OpenTUI's line map:
`j` / `k` still move by logical diff line, while the cursor and selection are
placed on the correct visual row.

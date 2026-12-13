# Comments

Line comments turn a diff review into Markdown without leaving the viewer.
Comments are linewise and anchored to one file and one hunk. They persist with
saved reviews; without a saved review they exist only for the session.

## Selecting lines

Press `C` in either keymap to enter comment selection.

- **Vim**: `C` starts a VISUAL LINE selection at the cursor. Extend it with
  `j` / `k` and press `Enter`. `c` inside VISUAL or VISUAL LINE creates a
  comment from the current range. `:comment` does the same and keeps the range.
- **OpenCode**: drag the mouse over the lines and press `Enter`. A click selects
  a single line. `Esc` cancels.

Selections are clamped to one file and one hunk. Comments are always anchored to
the new file: context and added lines can be selected, while removed lines cannot.
This keeps exported line numbers aligned with the modified file in both split and
unified views. Selecting only removed lines shows a notice instead of creating a
comment. In unified view the comment-selection highlight skips removed rows, so
a range that crosses a change block highlights its context and added lines only.
Plain Vim VISUAL stays a normal text selection and still covers removed rows.

## Cards and indicators

A new comment stays expanded as a read-only card after it is saved. It can be
collapsed to a left gutter/line indicator and expanded again at any time; only
one card is expanded at a time. Commented lines keep their tint while the card is
open.

| Action | Result |
| --- | --- |
| Click a highlighted line number | Expand or collapse the comment |
| Click a collapsed commented line | Expand the comment |
| Read-only card: click or `Enter` | Edit the comment |
| Read-only card: `Esc` | Collapse |
| Edit: `Ctrl+Enter` | Save and keep the card expanded |
| Edit: `Esc` | Cancel |
| Edit: `Tab` / `Shift+Tab` | Move between fields and the body |
| Right-click a commented line | Show / Delete menu |
| `c` | Open the comment list |
| List: `Enter` or click | Show the comment |
| List: `e` | Edit the comment |
| List: `d` | Delete with confirmation |

The card is inserted between the selected lines and the following line, so it
never covers the code being reviewed. The rest of the diff stays compact. Vim is
suspended while a card is open; `j` / `k` and the mouse wheel still scroll.

## Overlapping ranges

Comment ranges may not overlap. Selecting the exact same range, or any range
that intersects an existing comment on the same file, hunk and side, opens the
existing comment instead of creating another one. The comment list always shows
every comment.

## Export

Press `e`, run `:export`, or use `:export <path>` to export Markdown. Export
writes Markdown only; importing is not supported. `e` and `:export` open a target
picker:

- **Write to file** writes to a path, absolute, relative to the workspace, or
  starting with `~/`.
- **Clipboard** copies the Markdown to the system clipboard immediately.
- **Stdout** closes the viewer and prints the Markdown, so the output does not
  corrupt the TUI. From Vim, `:export-clipboard` and `:export-stdout` select the
  same targets directly.

The last target is stored in the config file. `:export <path>` still opens the
file path dialog directly.

The default template lives at:

```text
$OCDIFF_CONFIG_HOME/comment_format.md     # when set
$XDG_CONFIG_HOME/ocdiff/comment_format.md # otherwise
~/.config/ocdiff/comment_format.md
```

```md
### [{{level}}] {{FILE}}#L{{LINE_RANGE}}
> {{COMMENT}}
```

Reserved placeholders are case-sensitive: `FILE`, `START_LINE`, `END_LINE`,
`LINE_RANGE`, `SIDE`, `COMMENT`, `SOURCE`, `BASE`, `DETAIL`, and `CREATED_AT`.
Every other placeholder becomes a custom field, in template order; `level` and
`LEVEL` are different fields. `COMMENT` is the multiline body and must appear in
the template, otherwise the default template is used. Multiline bodies keep the
`>` prefix on every line.

Clipboard and stdout export are also available on exit:

```sh
ocdiff --comments-clipboard        # copy Markdown on exit
ocdiff --comments-stdout           # print Markdown after the viewer closes
```

Both can be disabled again with `--no-comments-clipboard` and
`--no-comments-stdout`. Precedence is CLI, then `OCDIFF_COMMENTS_CLIPBOARD` /
`OCDIFF_COMMENTS_STDOUT`, then the config file.

Choosing **Save review** from the exit prompt stores the review; it does not
trigger the on-exit stdout export.

## Persistence

Comments are part of a saved review: `Ctrl+S` stores them in the snapshot's
`comments.json`. While a saved review is open, adding, editing, or deleting a
comment writes back automatically, like reviewed progress.

Without a saved review, comments are session-only. Closing with unsaved comments
asks whether to save the review, export, discard, or cancel. Switching diff
source or base runs the same check. `--no-save` keeps comments in memory and
still allows explicit export.

## Limitations

Indicators use line and gutter tinting; a true one-cell vertical bar and a wider
hover state are future overlay work.

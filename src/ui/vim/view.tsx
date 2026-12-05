/** @jsxImportSource @opentui/solid */
import type { InputRenderable } from "@opentui/core"
import { useTheme } from "../theme"
import type { VimStatus } from "./controller"
import type { VimPrompt } from "./state"

export function vimStatusText(status: VimStatus) {
  const mode = status.mode === "visual-line" ? "VISUAL LINE"
    : status.mode === "command" ? "COMMAND"
      : status.mode === "search" ? "SEARCH"
        : status.mode === "visual" ? "VISUAL"
          : "NORMAL"
  const parts = [`-- ${mode} --`]
  if (status.pending !== "") parts.push(status.pending)
  if (status.file) parts.push(`${status.file}:${status.line ?? "?"}:${status.column}`)
  if (status.searchPattern) {
    parts.push(`/${status.searchPattern}${status.searchIndex === undefined ? "" : ` [${status.searchIndex}/${status.searchTotal}]`}`)
  }
  return parts.join("  ")
}

export function VimPromptBar(props: {
  prompt: VimPrompt
  onChange: (value: string) => void
}) {
  const theme = useTheme()
  return (
    <box width="100%" height={1} flexShrink={0} flexDirection="row" gap={1}
      paddingLeft={2} paddingRight={1} backgroundColor={theme.background.raised.base}>
      <text fg={theme.text.action.secondary.base} wrapMode="none">
        {props.prompt.kind === "command" ? ":" : props.prompt.direction === 1 ? "/" : "?"}
      </text>
      <input value={props.prompt.value} onInput={props.onChange}
        ref={(element: InputRenderable) => queueMicrotask(() => element.focus())}
        focusedTextColor={theme.text.base} focusedBackgroundColor={theme.background.raised.base}
        placeholderColor={theme.text.muted} cursorColor={theme.text.base}
        placeholder={props.prompt.kind === "command" ? "command" : "search"}
        flexGrow={1} />
    </box>
  )
}

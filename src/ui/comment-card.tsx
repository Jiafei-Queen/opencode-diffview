/** @jsxImportSource @opentui/solid */
import { MouseButton, type InputRenderable, type TextareaRenderable } from "@opentui/core"
import { createSignal, For, Show } from "solid-js"
import { COMMENT_BODY_KEY } from "../comment/format"
import { useTheme } from "./theme"

export type CommentInput = InputRenderable | TextareaRenderable

export type CommentCardProps = {
  readonly mode: "view" | "edit"
  /** Custom template fields, in template order. `COMMENT` is rendered separately. */
  readonly fields: readonly string[]
  readonly values: Readonly<Record<string, string>>
  readonly label: string
  readonly existing: boolean
  readonly error?: string
  readonly registerInput?: (key: string, element: CommentInput) => void
  readonly onChange: (key: string, value: string) => void
  readonly onSave: () => void
  readonly onDelete: () => void
  readonly onCancel: () => void
  readonly onEdit: () => void
  readonly onClose: () => void
}

export function CommentCard(props: CommentCardProps) {
  const theme = useTheme()
  const body = () => props.values[COMMENT_BODY_KEY] ?? ""
  const fieldValue = (key: string) => props.values[key] ?? ""
  let bodyInput: TextareaRenderable | undefined

  if (props.mode === "view") {
    return (
      <box width="100%" onMouseUp={(event) => {
        if (event.button !== MouseButton.LEFT) return
        event.stopPropagation()
        props.onEdit()
      }}>
        <box width="100%" border={["left"]} borderColor={theme.text.action.primary.base}
          backgroundColor={theme.background.raised.base} paddingLeft={1} paddingRight={2}
          paddingTop={0} paddingBottom={0}>
          <box flexDirection="row" gap={1}>
            <text fg={theme.text.action.secondary.base} attributes={1} wrapMode="none">{props.label}</text>
            <text fg={theme.text.muted} wrapMode="none">enter/click edit · esc close</text>
          </box>
          <For each={props.fields}>{key =>
            <text fg={theme.text.base} wrapMode="word">{`${key}: ${fieldValue(key)}`}</text>}</For>
          <Show when={body().length > 0} fallback={<text fg={theme.text.muted}>(no comment body)</text>}>
            <text fg={theme.text.base} wrapMode="word">{body()}</text>
          </Show>
        </box>
      </box>
    )
  }

  return (
    <box width="100%" onMouseDown={(event) => event.stopPropagation()}
      onMouseUp={(event) => event.stopPropagation()}>
      <box width="100%" border={["left"]} borderColor={theme.text.action.primary.base}
        backgroundColor={theme.background.raised.base} paddingLeft={1} paddingRight={2}
        paddingTop={1} paddingBottom={1} flexDirection="column" gap={0}>
        <box flexDirection="row" gap={1}>
          <text fg={theme.text.action.secondary.base} attributes={1} wrapMode="none">{props.label}</text>
          <text fg={theme.text.muted} wrapMode="none">ctrl+enter save · esc cancel</text>
        </box>
        <For each={props.fields}>{key => (
          <box flexDirection="row" gap={1}>
            <text fg={theme.text.muted} width={16} wrapMode="none">{key}</text>
            <input value={fieldValue(key)} onInput={(value) => props.onChange(key, value)}
              ref={(element: InputRenderable) => {
                props.registerInput?.(key, element)
              }}
              focusedTextColor={theme.text.base} focusedBackgroundColor={theme.background.raised.high}
              placeholderColor={theme.text.muted} cursorColor={theme.text.base}
              placeholder={`${key}…`} flexGrow={1} />
          </box>
        )}</For>
        <box flexDirection="row" gap={1}>
          <text fg={theme.text.muted} width={16} wrapMode="none">{COMMENT_BODY_KEY.toLowerCase()}</text>
          <textarea initialValue={body()}
            onContentChange={() => props.onChange(COMMENT_BODY_KEY, bodyInput?.plainText ?? "")}
            ref={(element: TextareaRenderable) => {
              bodyInput = element
              props.registerInput?.(COMMENT_BODY_KEY, element)
              queueMicrotask(() => element.focus())
            }}
            focusedTextColor={theme.text.base} focusedBackgroundColor={theme.background.raised.high}
            textColor={theme.text.base} backgroundColor={theme.background.raised.base}
            placeholderColor={theme.text.muted} placeholder="comment…"
            height={3} flexGrow={1} />
        </box>
        <Show when={props.error}><text fg={theme.text.feedback.error.base}>{props.error}</text></Show>
        <box flexDirection="row" gap={2}>
          <Show when={props.existing}>
            <Button label="Delete" tone="danger" onPress={props.onDelete} />
          </Show>
          <Button label="Save" tone="primary" onPress={props.onSave} />
          <Button label="Cancel" tone="muted" onPress={props.onCancel} />
        </box>
      </box>
    </box>
  )
}

function Button(props: { label: string; tone: "primary" | "danger" | "muted"; onPress: () => void }) {
  const theme = useTheme()
  const [hovered, setHovered] = createSignal(false)
  const fg = () => props.tone === "danger"
    ? theme.text.feedback.error.base
    : props.tone === "primary" ? theme.text.action.primary.base : theme.text.muted
  return (
    <box paddingLeft={1} paddingRight={1} flexShrink={0}
      backgroundColor={hovered() ? theme.background.action.primary.focused : undefined}
      onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)}
      onMouseUp={(event) => {
        if (event.button !== MouseButton.LEFT) return
        event.stopPropagation()
        props.onPress()
      }}>
      <text fg={hovered() ? theme.text.action.primary.focused : fg()} selectable={false}>{props.label}</text>
    </box>
  )
}

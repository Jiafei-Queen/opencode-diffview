import type { ResolvedTheme } from "@opencode/theme/tui"
import { resolveTheme, themeLabel, type ThemeMode } from "../ui/themes"
import type { WebTheme, WebThemePalette } from "./protocol"

type ColorLike = { toInts(): [number, number, number, number] | number[] }

function hexPair(value: number) {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0")
}

export function serializeColor(color: ColorLike) {
  const [r = 0, g = 0, b = 0, a = 255] = color.toInts()
  if (a >= 255) return `#${hexPair(r)}${hexPair(g)}${hexPair(b)}`
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${(a / 255).toFixed(3)})`
}

export function serializePalette(theme: ResolvedTheme): WebThemePalette {
  const syntax = theme.syntax
  return {
    bg: serializeColor(theme.background.base),
    bgRaised: serializeColor(theme.background.raised.base),
    bgHigh: serializeColor(theme.background.raised.high),
    bgMax: serializeColor(theme.background.raised.max),
    border: serializeColor(theme.border.base),
    scrollbar: serializeColor(theme.scrollbar.base),
    text: serializeColor(theme.text.base),
    textMuted: serializeColor(theme.text.muted),
    textFaint: serializeColor(theme.text.faint),
    accent: serializeColor(theme.text.action.primary.base),
    accentHover: serializeColor(theme.text.action.primary.hovered),
    accentSelected: serializeColor(theme.text.action.primary.selected),
    accentFg: serializeColor(theme.text.action.primary.focused),
    accentBg: serializeColor(theme.background.action.primary.focused),
    accentBgHover: serializeColor(theme.background.action.primary.hovered),
    secondary: serializeColor(theme.text.action.secondary.base),
    secondaryHover: serializeColor(theme.text.action.secondary.hovered),
    destructive: serializeColor(theme.background.action.destructive.base),
    error: serializeColor(theme.text.feedback.error.base),
    warning: serializeColor(theme.text.feedback.warning.base),
    success: serializeColor(theme.text.feedback.success.base),
    info: serializeColor(theme.text.feedback.info.base),
    diffAddedBg: serializeColor(theme.diff.background.added),
    diffRemovedBg: serializeColor(theme.diff.background.removed),
    diffContextBg: serializeColor(theme.diff.background.context),
    diffAddedText: serializeColor(theme.diff.text.added),
    diffRemovedText: serializeColor(theme.diff.text.removed),
    diffContextText: serializeColor(theme.diff.text.context),
    diffHunkText: serializeColor(theme.diff.text.hunkHeader),
    diffAddedSign: serializeColor(theme.diff.highlight.added),
    diffRemovedSign: serializeColor(theme.diff.highlight.removed),
    lineNumber: serializeColor(theme.diff.lineNumber.text),
    lineNumberAddedBg: serializeColor(theme.diff.lineNumber.background.added),
    lineNumberRemovedBg: serializeColor(theme.diff.lineNumber.background.removed),
    synComment: serializeColor(syntax.comment),
    synKeyword: serializeColor(syntax.keyword),
    synFunction: serializeColor(syntax.function),
    synVariable: serializeColor(syntax.variable),
    synString: serializeColor(syntax.string),
    synNumber: serializeColor(syntax.number),
    synType: serializeColor(syntax.type),
    synOperator: serializeColor(syntax.operator),
    synPunctuation: serializeColor(syntax.punctuation),
  }
}

export function resolveWebTheme(name: string, requestedMode: ThemeMode): WebTheme {
  const resolved = resolveTheme(name, requestedMode)
  const label = themeLabel(resolved.name)
  return {
    name: resolved.name,
    mode: resolved.mode,
    requestedMode,
    label: resolved.mode === requestedMode ? label : `${label} (${resolved.mode})`,
    palette: serializePalette(resolved.theme),
  }
}

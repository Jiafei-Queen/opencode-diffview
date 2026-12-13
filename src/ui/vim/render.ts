import {
  CodeRenderable,
  type CliRenderer,
  type Renderable,
  type ScrollBoxRenderable,
} from "@opentui/core"
import type { PatchDiffRef } from "../patch-diff"
import type { VimDocument, VimLine } from "./document"

export type ScreenPosition = {
  readonly x: number
  readonly y: number
  readonly code?: CodeRenderable
}

export type VimRenderContext = {
  readonly renderer: CliRenderer
  readonly scroll: () => ScrollBoxRenderable | undefined
  readonly patches: ReadonlyMap<number, PatchDiffRef>
  readonly view: () => "split" | "unified"
}

export function screenPosition(
  context: VimRenderContext,
  document: VimDocument,
  lineIndex: number,
  column: number,
): ScreenPosition | undefined {
  const line = document.lines[lineIndex]
  if (!line) return
  const node = context.patches.get(line.fileIndex)?.hunks()[line.hunkIndex]
    ?? context.patches.get(line.fileIndex)?.hunks()[0]
  if (!node || node.isDestroyed) return
  const row = context.view() === "unified" ? line.row : line.splitRow
  const codes = collectCodeRenderables(node)
  const code = chooseCode(codes, line, context.view())
  if (!code || code.isDestroyed) return fallbackPosition(node, line, row, context.view())
  const visual = visualLine(code, row, line.text, column)
  return {
    x: Math.trunc(code.x) + visual.column,
    y: Math.trunc(code.y) + visual.row,
    code,
  }
}

export function screenPositionPair(
  context: VimRenderContext,
  document: VimDocument,
  start: { line: number; column: number },
  end: { line: number; column: number },
): { start: ScreenPosition; end: ScreenPosition } | undefined {
  const left = screenPosition(context, document, start.line, start.column)
  const right = screenPosition(context, document, end.line, end.column)
  if (!left || !right) return
  return { start: left, end: right }
}

export function applySelection(
  context: VimRenderContext,
  document: VimDocument,
  start: { line: number; column: number },
  end: { line: number; column: number },
  linewise: boolean,
) {
  if (context.renderer.isDestroyed) return
  const pair = screenPositionPair(context, document, start, end)
  if (!pair?.start.code || !pair.end.code) {
    context.renderer.clearSelection()
    return
  }
  context.renderer.startSelection(
    pair.start.code,
    Math.trunc(pair.start.x),
    Math.trunc(pair.start.y),
    linewise ? "line" : "cell",
  )
  // A selection starts below the anchor's immediate container. Re-applying the
  // focus walks up through the renderable tree so cross-file ranges are visible.
  for (let index = 0; index < 6; index++) {
    context.renderer.updateSelection(
      pair.end.code,
      Math.trunc(pair.end.x),
      Math.trunc(pair.end.y),
      { finishDragging: true },
    )
  }
}

export function clearSelection(context: VimRenderContext) {
  if (context.renderer.isDestroyed) return
  context.renderer.clearSelection()
}

export function positionAt(
  context: VimRenderContext,
  document: VimDocument,
  x: number,
  y: number,
): { line: number; column: number } | undefined {
  const split = context.view() === "split"
  for (const [fileIndex, reference] of context.patches) {
    const nodes = reference.hunks()
    for (const [hunkIndex, node] of nodes.entries()) {
      if (!node || node.isDestroyed) continue
      const codes = collectCodeRenderables(node)
      for (const [codeIndex, code] of codes.entries()) {
        if (code.isDestroyed) continue
        if (x < Math.trunc(code.x) || x >= Math.trunc(code.x) + code.width) continue
        const localRow = Math.trunc(y) - Math.trunc(code.y)
        if (localRow < 0 || localRow >= code.height) continue
        const lineIndex = lineIndexForRow(
          split, document, fileIndex, hunkIndex, node, codes, codeIndex, code, localRow,
        )
        if (lineIndex === undefined) continue
        const line = document.lines[lineIndex]!
        const info = code.lineInfo
        const sourceRow = info.lineSources[localRow]
        const first = info.lineSources.findIndex((source) => source === sourceRow)
        const base = first === -1 ? 0 : info.lineStartCols[first] ?? 0
        const display = Math.trunc(x) - Math.trunc(code.x) + (info.lineStartCols[localRow] ?? 0) - base
        return { line: lineIndex, column: charColumn(line.text, display) }
      }
    }
  }
}

/** Map a click on a line-number gutter to a logical diff line. */
export function gutterLineAt(
  context: VimRenderContext,
  document: VimDocument,
  x: number,
  y: number,
): number | undefined {
  const split = context.view() === "split"
  let best: {
    fileIndex: number
    hunkIndex: number
    node: Renderable
    codes: CodeRenderable[]
    codeIndex: number
    code: CodeRenderable
    localRow: number
  } | undefined
  for (const [fileIndex, reference] of context.patches) {
    const nodes = reference.hunks()
    for (const [hunkIndex, node] of nodes.entries()) {
      if (!node || node.isDestroyed) continue
      const codes = collectCodeRenderables(node)
      for (const [codeIndex, code] of codes.entries()) {
        if (code.isDestroyed) continue
        // The gutter sits between the line-number container's left edge and
        // the code cells. Checking the container prevents a content click on
        // one split side from being read as the other side's gutter.
        const parent = code.parent
        if (!parent) continue
        const left = Math.trunc(parent.x)
        if (Math.trunc(x) < left || Math.trunc(x) >= Math.trunc(code.x)) continue
        const localRow = Math.trunc(y) - Math.trunc(code.y)
        if (localRow < 0 || localRow >= code.height) continue
        if (best && Math.trunc(best.code.x) <= Math.trunc(code.x)) continue
        best = { fileIndex, hunkIndex, node, codes, codeIndex, code, localRow }
      }
    }
  }
  if (!best) return
  return lineIndexForRow(
    split, document, best.fileIndex, best.hunkIndex, best.node,
    best.codes, best.codeIndex, best.code, best.localRow,
  )
}

function lineIndexForRow(
  split: boolean,
  document: VimDocument,
  fileIndex: number,
  hunkIndex: number,
  node: Renderable,
  codes: readonly CodeRenderable[],
  codeIndex: number,
  code: CodeRenderable,
  localRow: number,
): number | undefined {
  const info = code.lineInfo
  const sourceRow = info.lineSources[localRow]
  if (sourceRow === undefined) return
  const offset = Math.max(0, Math.trunc(code.y) - Math.trunc(node.y))
  const index = document.lines.findIndex((line) => {
    if (line.fileIndex !== fileIndex || line.hunkIndex !== hunkIndex) return false
    if (!split) return line.row === sourceRow + offset
    if (line.splitRow !== sourceRow) return false
    if (codes.length <= 1) return true
    if (codeIndex === 0) return line.splitSide === "left" || line.splitSide === "both"
    return line.splitSide === "right" || line.splitSide === "both"
  })
  return index === -1 ? undefined : index
}

export function revealLine(context: VimRenderContext, y: number) {
  const scroll = context.scroll()
  if (!scroll || scroll.isDestroyed) return
  const row = y - scroll.content.y
  const top = scroll.scrollTop
  const bottom = top + scroll.viewport.height
  if (row < top) scroll.scrollTo(Math.max(0, row))
  else if (row >= bottom) scroll.scrollTo(row - scroll.viewport.height + 1)
}

export function showCursor(context: VimRenderContext, position: ScreenPosition | undefined) {
  if (!position || !visibleInViewport(context, position)) {
    hideCursor(context)
    return
  }
  if (context.renderer.isDestroyed) return
  context.renderer.setCursorStyle({ style: "block", blinking: false })
  // OpenTUI's cursor API is one-based; renderable coordinates are zero-based.
  context.renderer.setCursorPosition(Math.trunc(position.x) + 1, Math.trunc(position.y) + 1, true)
}

export function hideCursor(context: VimRenderContext) {
  if (context.renderer.isDestroyed) return
  context.renderer.setCursorPosition(0, 0, false)
}

function visibleInViewport(context: VimRenderContext, position: ScreenPosition) {
  const scroll = context.scroll()
  if (!scroll || scroll.isDestroyed) return false
  const viewport = scroll.viewport
  return position.x >= viewport.x && position.x < viewport.x + viewport.width
    && position.y >= viewport.y && position.y < viewport.y + viewport.height
}

function collectCodeRenderables(node: Renderable): CodeRenderable[] {
  return [
    ...(node instanceof CodeRenderable ? [node] : []),
    ...node.getChildren().flatMap(collectCodeRenderables),
  ].filter((code) => !code.isDestroyed)
}

function chooseCode(
  codes: readonly CodeRenderable[],
  line: VimLine,
  view: "split" | "unified",
): CodeRenderable | undefined {
  if (codes.length === 0) return
  if (view === "unified" || codes.length === 1) return codes[0]
  if (line.splitSide === "left") return codes[0]
  return codes[1] ?? codes[0]
}

function fallbackPosition(
  node: Renderable,
  line: VimLine,
  row: number,
  view: "split" | "unified",
): ScreenPosition {
  const x = Math.trunc(node.x) + (view === "split" && line.splitSide === "left" ? 1 : 3)
  return {
    x,
    y: Math.trunc(node.y) + row,
  }
}

/**
 * `DiffRenderable` wraps with wrapMode="char", so one logical line can occupy
 * several visual rows. `lineInfo` maps visual rows back to source lines and
 * reports the starting column of each wrapped segment.
 */
function visualLine(code: CodeRenderable, row: number, text: string, column: number) {
  const display = displayColumn(text, column)
  const info = code.lineInfo
  let base: number | undefined
  let fallback: { row: number; start: number } | undefined
  for (let index = 0; index < info.lineSources.length; index++) {
    if (info.lineSources[index] !== row) continue
    const absolute = info.lineStartCols[index] ?? 0
    base ??= absolute
    const start = absolute - base
    const width = info.lineWidthCols[index] ?? 0
    fallback = { row: index, start }
    if (display >= start && display < start + width) return { row: index, column: display - start }
    if (display === start && width === 0) return { row: index, column: 0 }
  }
  if (fallback) return { row: fallback.row, column: Math.max(0, display - fallback.start) }
  return { row, column: display }
}

function displayColumn(text: string, column: number) {
  // OpenTUI renders the default tab indicator as two cells.
  return Bun.stringWidth(text.slice(0, Math.max(0, Math.min(text.length, column))).replace(/\t/g, "  "))
}

function charColumn(text: string, display: number) {
  let width = 0
  let index = 0
  for (const char of text) {
    const next = width + (char === "\t" ? 2 : Bun.stringWidth(char))
    if (display < next) return index
    width = next
    index += char.length
  }
  return text.length
}

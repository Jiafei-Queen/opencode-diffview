import type { DiffFile } from "../../model"
import { parsePatchHunkBodies } from "../../util/diff"

export type VimLineKind = "context" | "added" | "removed"

export type VimLine = {
  readonly fileIndex: number
  readonly hunkIndex: number
  /** Index among rendered content lines in the hunk, excluding "\\ No newline". */
  readonly lineIndex: number
  readonly kind: VimLineKind
  readonly text: string
  readonly oldLine?: number
  readonly newLine?: number
  /** Row in unified layout. */
  readonly row: number
  /** Row in split layout. Context lines occupy both sides. */
  readonly splitRow: number
  readonly splitSide: "left" | "right" | "both"
}

export type VimDocument = {
  readonly lines: readonly VimLine[]
}

export type VimCursor = {
  readonly line: number
  readonly column: number
}

export type VimSelection = {
  readonly anchor: VimCursor
  readonly focus: VimCursor
  readonly linewise: boolean
}

export type SearchMatch = {
  readonly line: number
  readonly column: number
  readonly length: number
}

export type SearchResult =
  | { readonly matches: readonly SearchMatch[] }
  | { readonly error: string }

export type DocumentFile = {
  readonly fileIndex: number
  readonly file: DiffFile
}

export function buildVimDocument(files: readonly DocumentFile[]): VimDocument {
  const lines: VimLine[] = []
  for (const entry of files) {
    if (!entry.file.patch) continue
    const hunks = parsePatchHunkBodies(entry.file.patch)
    for (const [hunkIndex, hunk] of hunks.entries()) {
      const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(hunk.header)
      if (!header) continue
      let oldLine = Number(header[1])
      let newLine = Number(header[2])
      const parsed: Omit<VimLine, "row" | "splitRow" | "splitSide">[] = []
      for (const raw of hunk.lines) {
        const prefix = raw[0]
        if (prefix === "\\") continue
        if (prefix === "+") {
          parsed.push({
            fileIndex: entry.fileIndex,
            hunkIndex,
            lineIndex: parsed.length,
            kind: "added",
            text: raw.slice(1),
            newLine,
          })
          newLine++
        } else if (prefix === "-") {
          parsed.push({
            fileIndex: entry.fileIndex,
            hunkIndex,
            lineIndex: parsed.length,
            kind: "removed",
            text: raw.slice(1),
            oldLine,
          })
          oldLine++
        } else if (prefix === " " || prefix === undefined) {
          parsed.push({
            fileIndex: entry.fileIndex,
            hunkIndex,
            lineIndex: parsed.length,
            kind: "context",
            text: raw.slice(1),
            oldLine,
            newLine,
          })
          oldLine++
          newLine++
        }
      }
      lines.push(...assignRows(parsed))
    }
  }
  return { lines }
}

function assignRows(lines: readonly Omit<VimLine, "row" | "splitRow" | "splitSide">[]): VimLine[] {
  const result: VimLine[] = lines.map((line) => ({
    ...line,
    row: line.lineIndex,
    splitRow: 0,
    splitSide: "right",
  }))
  let row = 0
  let index = 0
  while (index < result.length) {
    const line = result[index]!
    if (line.kind === "context") {
      result[index] = { ...line, splitRow: row, splitSide: "both" }
      row++
      index++
      continue
    }
    const removes: number[] = []
    const adds: number[] = []
    while (index < result.length && result[index]!.kind !== "context") {
      if (result[index]!.kind === "removed") removes.push(index)
      else adds.push(index)
      index++
    }
    const height = Math.max(removes.length, adds.length)
    for (let offset = 0; offset < height; offset++) {
      const removed = removes[offset]
      if (removed !== undefined) {
        result[removed] = { ...result[removed]!, splitRow: row + offset, splitSide: "left" }
      }
      const added = adds[offset]
      if (added !== undefined) {
        result[added] = { ...result[added]!, splitRow: row + offset, splitSide: "right" }
      }
    }
    row += height
  }
  return result
}

export function lineAt(document: VimDocument, line: number) {
  return document.lines[Math.max(0, Math.min(document.lines.length - 1, line))]
}

export function searchDocument(document: VimDocument, pattern: string): SearchResult {
  let regex: RegExp
  try {
    const literal = pattern.replace(/\\./g, "")
    const flags = /[A-Z]/.test(literal) ? "gu" : "giu"
    regex = new RegExp(pattern, flags)
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
  const matches: SearchMatch[] = []
  for (const [line, value] of document.lines.entries()) {
    regex.lastIndex = 0
    for (let match = regex.exec(value.text); match; match = regex.exec(value.text)) {
      if (match[0].length === 0) {
        regex.lastIndex++
        continue
      }
      matches.push({ line, column: match.index, length: match[0].length })
    }
  }
  return { matches }
}

/** Index of the first match after the cursor; wraps around. */
export function nextMatch(
  matches: readonly SearchMatch[],
  cursor: VimCursor,
  direction: 1 | -1,
): number | undefined {
  if (matches.length === 0) return
  if (direction === 1) {
    const next = matches.findIndex((match) =>
      match.line > cursor.line || match.line === cursor.line && match.column > cursor.column,
    )
    return next === -1 ? 0 : next
  }
  let found: number | undefined
  for (const [index, match] of matches.entries()) {
    if (match.line < cursor.line || match.line === cursor.line && match.column < cursor.column) found = index
    else break
  }
  return found ?? matches.length - 1
}

export function selectionText(document: VimDocument, selection: VimSelection): string {
  const start = orderedStart(document, selection)
  const end = orderedEnd(document, selection)
  if (!start || !end) return ""
  if (selection.linewise) {
    return document.lines.slice(start.line, end.line + 1).map((line) => line.text).join("\n")
  }
  if (start.line === end.line) {
    const line = document.lines[start.line]
    if (!line) return ""
    return line.text.slice(start.column, end.column + 1)
  }
  const parts: string[] = []
  const first = document.lines[start.line]
  const last = document.lines[end.line]
  if (first) parts.push(first.text.slice(start.column))
  for (let index = start.line + 1; index < end.line; index++) {
    const line = document.lines[index]
    if (line) parts.push(line.text)
  }
  if (last) parts.push(last.text.slice(0, end.column + 1))
  return parts.join("\n")
}

export function selectionCursorRange(selection: VimSelection): { start: VimCursor; end: VimCursor } {
  const before = compareCursor(selection.anchor, selection.focus) <= 0
  return {
    start: before ? selection.anchor : selection.focus,
    end: before ? selection.focus : selection.anchor,
  }
}

export function moveCursorToLine(document: VimDocument, cursor: VimCursor, line: number): VimCursor {
  const target = Math.max(0, Math.min(document.lines.length - 1, line))
  const targetLine = document.lines[target]
  return { line: target, column: clampColumn(targetLine?.text ?? "", cursor.column) }
}

export function clampColumn(text: string, column: number) {
  return Math.max(0, Math.min(text.length, Math.trunc(column)))
}

function orderedStart(document: VimDocument, selection: VimSelection): VimCursor | undefined {
  const { start } = selectionCursorRange(selection)
  const line = document.lines[start.line]
  if (!line) return
  return { line: start.line, column: clampColumn(line.text, start.column) }
}

function orderedEnd(document: VimDocument, selection: VimSelection): VimCursor | undefined {
  const { end } = selectionCursorRange(selection)
  const line = document.lines[end.line]
  if (!line) return
  return { line: end.line, column: clampColumn(line.text, end.column) }
}

function compareCursor(left: VimCursor, right: VimCursor) {
  return left.line === right.line ? left.column - right.column : left.line - right.line
}

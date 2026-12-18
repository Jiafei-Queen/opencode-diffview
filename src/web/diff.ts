import type { DiffFile } from "../model"
import { parsePatchHunkBodies } from "../util/diff"

export type LineKind = "context" | "added" | "removed" | "empty"

export type DiffCell = {
  readonly kind: LineKind
  readonly text: string
  readonly oldLine?: number
  readonly newLine?: number
}

export type DiffRow =
  | { readonly type: "hunk"; readonly hunkIndex: number; readonly header: string }
  | {
      readonly type: "line"
      readonly fileIndex: number
      readonly hunkIndex: number
      readonly left: DiffCell
      readonly right?: DiffCell
    }

export type ParsedLine = {
  readonly kind: "context" | "added" | "removed"
  readonly text: string
  readonly oldLine?: number
  readonly newLine?: number
}

const EMPTY: DiffCell = { kind: "empty", text: "" }

export function parseFileLines(file: DiffFile): ParsedLine[][] {
  if (!file.patch) return []
  const hunks = parsePatchHunkBodies(file.patch)
  return hunks.map((hunk) => {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(hunk.header)
    if (!header) return []
    let oldLine = Number(header[1])
    let newLine = Number(header[2])
    const lines: ParsedLine[] = []
    for (const raw of hunk.lines) {
      const prefix = raw[0]
      if (prefix === "\\" || prefix === undefined) continue
      const text = raw.slice(1)
      if (prefix === " ") {
        lines.push({ kind: "context", text, oldLine, newLine })
        oldLine++
        newLine++
      } else if (prefix === "-") {
        lines.push({ kind: "removed", text, oldLine })
        oldLine++
      } else if (prefix === "+") {
        lines.push({ kind: "added", text, newLine })
        newLine++
      }
    }
    return lines
  })
}

export function buildRows(fileIndex: number, file: DiffFile, unified: boolean): DiffRow[] {
  if (!file.patch) return []
  const hunks = parsePatchHunkBodies(file.patch)
  const parsedHunks = parseFileLines(file)
  const rows: DiffRow[] = []
  for (const [hunkIndex, hunk] of hunks.entries()) {
    rows.push({ type: "hunk", hunkIndex, header: hunk.header })
    const lines = parsedHunks[hunkIndex] ?? []
    if (unified) {
      for (const line of lines) {
        rows.push({
          type: "line",
          fileIndex,
          hunkIndex,
          left: cellFor(line),
        })
      }
      continue
    }
    let index = 0
    while (index < lines.length) {
      const line = lines[index]!
      if (line.kind === "context") {
        const cell = cellFor(line)
        rows.push({ type: "line", fileIndex, hunkIndex, left: cell, right: cell })
        index++
        continue
      }
      const removed: ParsedLine[] = []
      const added: ParsedLine[] = []
      while (index < lines.length && lines[index]!.kind !== "context") {
        const change = lines[index]!
        if (change.kind === "removed") removed.push(change)
        else added.push(change)
        index++
      }
      const count = Math.max(removed.length, added.length)
      for (let pair = 0; pair < count; pair++) {
        const leftLine = removed[pair]
        const rightLine = added[pair]
        rows.push({
          type: "line",
          fileIndex,
          hunkIndex,
          left: leftLine ? cellFor(leftLine) : EMPTY,
          right: rightLine ? cellFor(rightLine) : EMPTY,
        })
      }
    }
  }
  return rows
}

function cellFor(line: ParsedLine): DiffCell {
  return {
    kind: line.kind,
    text: line.text,
    ...(line.oldLine === undefined ? {} : { oldLine: line.oldLine }),
    ...(line.newLine === undefined ? {} : { newLine: line.newLine }),
  }
}

/** The new-file line a row anchors comments to, if any. */
export function commentLineForRow(row: DiffRow): { hunkIndex: number; newLine: number } | undefined {
  if (row.type !== "line") return
  const cell = row.right ?? row.left
  if (cell.kind !== "context" && cell.kind !== "added") return
  if (cell.newLine === undefined) return
  return { hunkIndex: row.hunkIndex, newLine: cell.newLine }
}

export function isUnifiedRow(row: DiffRow): boolean {
  return row.type === "line" && row.right === undefined
}

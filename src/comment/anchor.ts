import type { Comment, CommentAnchor } from "../model"
import type { DocumentFile, VimDocument, VimLine } from "../ui/vim/document"

export type AnchorRange = {
  readonly first: number
  readonly last: number
}

/**
 * Convert a logical document line range into a stable anchor. Ranges are
 * clamped to one file and one hunk. Only lines that exist in the new file can
 * be commented on, so removed-only selections produce no anchor: their line
 * numbers do not exist in the modified file.
 */
export function anchorFromLines(
  document: VimDocument,
  files: readonly DocumentFile[],
  startLine: number,
  endLine: number,
): CommentAnchor | undefined {
  const start = Math.max(0, Math.min(document.lines.length - 1, Math.min(startLine, endLine)))
  const first = document.lines[start]
  if (!first) return
  let last = Math.max(start, Math.min(document.lines.length - 1, Math.max(startLine, endLine)))
  while (last > start) {
    const line = document.lines[last]!
    if (line.fileIndex === first.fileIndex && line.hunkIndex === first.hunkIndex) break
    last--
  }
  const file = files.find((entry) => entry.fileIndex === first.fileIndex)?.file.file
  if (!file) return
  const selected = document.lines.slice(start, last + 1)
  const newLines = selected.flatMap((line) => line.newLine === undefined ? [] : [line.newLine])
  if (newLines.length === 0) return
  return {
    file,
    hunkIndex: first.hunkIndex,
    side: "new",
    startLine: Math.min(...newLines),
    endLine: Math.max(...newLines),
  }
}

/** Document line indexes covered by an anchor in the current frozen diff. */
export function anchorRange(
  document: VimDocument,
  fileIndex: number,
  anchor: CommentAnchor,
): AnchorRange | undefined {
  let first: number | undefined
  let last: number | undefined
  for (const [index, line] of document.lines.entries()) {
    if (line.fileIndex !== fileIndex || line.hunkIndex !== anchor.hunkIndex) continue
    const value = anchor.side === "new" ? line.newLine : line.oldLine
    if (value === undefined || value < anchor.startLine || value > anchor.endLine) continue
    first ??= index
    last = index
  }
  if (first === undefined || last === undefined) return
  return { first, last }
}

export function sameAnchor(left: CommentAnchor, right: CommentAnchor) {
  return left.file === right.file
    && left.hunkIndex === right.hunkIndex
    && left.side === right.side
    && left.startLine === right.startLine
    && left.endLine === right.endLine
}

export function findExact(comments: readonly Comment[], anchor: CommentAnchor): Comment | undefined {
  return comments.find((comment) => sameAnchor(comment.anchor, anchor))
}

/**
 * Comment ranges may not overlap. Exact duplicates and partial overlaps both
 * resolve to the existing comment so new comments never stack on the same line.
 */
export function findOverlap(comments: readonly Comment[], anchor: CommentAnchor): Comment | undefined {
  return comments.find((comment) =>
    comment.anchor.file === anchor.file
    && comment.anchor.hunkIndex === anchor.hunkIndex
    && comment.anchor.side === anchor.side
    && comment.anchor.startLine <= anchor.endLine
    && anchor.startLine <= comment.anchor.endLine)
}

/** Cut position for the inline card: content lines rendered before it. */
export function cardCut(document: VimDocument, lastLine: VimLine, unified: boolean): number {
  if (unified) return lastLine.lineIndex + 1
  let cut = lastLine.lineIndex + 1
  for (const line of document.lines) {
    if (line.fileIndex !== lastLine.fileIndex || line.hunkIndex !== lastLine.hunkIndex) continue
    if (line.splitRow <= lastLine.splitRow) cut = Math.max(cut, line.lineIndex + 1)
  }
  return cut
}

/** Rows of one hunk that should carry the saved-comment indicator. */
export function indicatorRows(
  document: VimDocument,
  fileIndex: number,
  anchor: CommentAnchor,
  unified: boolean,
): { hunkIndex: number; rows: number[] } | undefined {
  const range = anchorRange(document, fileIndex, anchor)
  if (!range) return
  const rows = new Set<number>()
  let hunkIndex: number | undefined
  for (let index = range.first; index <= range.last; index++) {
    const line = document.lines[index]!
    // Unified has one screen row per diff line, so removed rows inside the
    // anchor span are not part of the new file and must not be tinted.
    if (unified && line.newLine === undefined) continue
    hunkIndex ??= line.hunkIndex
    rows.add(unified ? line.row : line.splitRow)
  }
  if (hunkIndex === undefined) return
  return { hunkIndex, rows: [...rows].sort((left, right) => left - right) }
}

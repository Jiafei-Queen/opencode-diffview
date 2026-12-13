import { expect, test } from "bun:test"
import type { Comment } from "../src/model"
import { parsePatch } from "../src/provider/patch"
import { buildVimDocument } from "../src/ui/vim/document"
import {
  anchorFromLines,
  anchorRange,
  cardCut,
  findExact,
  findOverlap,
  indicatorRows,
} from "../src/comment/anchor"

const PATCH = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -10,4 +10,5 @@
 context
-old
+new
+extra
 tail
`

function setup() {
  const files = parsePatch(PATCH)
  const documentFiles = files.map((file, fileIndex) => ({ file, fileIndex }))
  const document = buildVimDocument(documentFiles)
  return { files, documentFiles, document }
}

function comment(id: string, startLine: number, endLine: number, updatedAt = "2026-01-01"): Comment {
  return {
    id,
    anchor: { file: "a.ts", hunkIndex: 0, side: "new", startLine, endLine },
    fields: { COMMENT: id },
    createdAt: updatedAt,
    updatedAt,
  }
}

test("anchors a new-side line range by default", () => {
  const { document, documentFiles } = setup()
  // Lines: 0 context, 1 removed, 2 added(new 11), 3 added(new 12), 4 context(new 13)
  const anchor = anchorFromLines(document, documentFiles, 2, 3)
  expect(anchor).toEqual({ file: "a.ts", hunkIndex: 0, side: "new", startLine: 11, endLine: 12 })
})

test("rejects a pure deletion because it has no lines in the new file", () => {
  const { document, documentFiles } = setup()
  const anchor = anchorFromLines(document, documentFiles, 1, 1)
  expect(anchor).toBeUndefined()
})

test("clamps a selection to its hunk", () => {
  const { document, documentFiles } = setup()
  const anchor = anchorFromLines(document, documentFiles, 3, 99)
  expect(anchor).toEqual({ file: "a.ts", hunkIndex: 0, side: "new", startLine: 12, endLine: 13 })
})

test("resolves an anchor back to document line indexes", () => {
  const { document } = setup()
  expect(anchorRange(document, 0, {
    file: "a.ts", hunkIndex: 0, side: "new", startLine: 11, endLine: 12,
  })).toEqual({ first: 2, last: 3 })
})

test("detects exact ranges only", () => {
  const anchor = { file: "a.ts", hunkIndex: 0, side: "new" as const, startLine: 10, endLine: 12 }
  expect(findExact([comment("a", 10, 12)], anchor)?.id).toBe("a")
  expect(findExact([comment("a", 10, 11)], anchor)).toBeUndefined()
})

test("finds partial overlaps on the same file, hunk and side", () => {
  const comments = [comment("a", 10, 15)]
  expect(findOverlap(comments, { file: "a.ts", hunkIndex: 0, side: "new", startLine: 15, endLine: 20 })?.id).toBe("a")
  expect(findOverlap(comments, { file: "a.ts", hunkIndex: 0, side: "new", startLine: 16, endLine: 20 })).toBeUndefined()
  expect(findOverlap(comments, { file: "a.ts", hunkIndex: 0, side: "old", startLine: 12, endLine: 13 })).toBeUndefined()
  expect(findOverlap(comments, { file: "b.ts", hunkIndex: 0, side: "new", startLine: 12, endLine: 13 })).toBeUndefined()
})

test("computes card cuts and indicator rows for both layouts", () => {
  const { document } = setup()
  const removed = document.lines[1]!
  expect(cardCut(document, removed, true)).toBe(2)
  // Split keeps the removed/added pair together, so the cut moves past the added line.
  expect(cardCut(document, removed, false)).toBe(3)
  expect(indicatorRows(document, 0, {
    file: "a.ts", hunkIndex: 0, side: "new", startLine: 11, endLine: 12,
  }, true)).toEqual({ hunkIndex: 0, rows: [2, 3] })
})

test("skips removed rows inside a unified indicator range", () => {
  const { document } = setup()
  const anchor = {
    file: "a.ts", hunkIndex: 0, side: "new" as const, startLine: 10, endLine: 13,
  }
  // Unified renders one row per diff line, so the removed row is not tinted.
  expect(indicatorRows(document, 0, anchor, true)).toEqual({ hunkIndex: 0, rows: [0, 2, 3, 4] })
  // Split keeps the removed/added pair on the same rows, so both sides tint.
  expect(indicatorRows(document, 0, anchor, false)).toEqual({ hunkIndex: 0, rows: [0, 1, 2, 3] })
})

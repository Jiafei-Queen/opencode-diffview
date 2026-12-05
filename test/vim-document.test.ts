import { expect, test } from "bun:test"
import { parsePatch } from "../src/provider/patch"
import {
  buildVimDocument,
  nextMatch,
  searchDocument,
  selectionText,
  type VimCursor,
} from "../src/ui/vim/document"
import { ADDED_PATCH, MODIFIED_PATCH } from "./fixtures"

function document() {
  const files = parsePatch(MODIFIED_PATCH + ADDED_PATCH)
  return buildVimDocument(files.map((file, fileIndex) => ({ file, fileIndex })))
}

test("builds unified and split rows from patch hunks", () => {
  const lines = document().lines
  expect(lines.map((line) => [line.fileIndex, line.kind, line.text])).toEqual([
    [0, "removed", "const oldValue = true"],
    [0, "added", "const newValue = true"],
    [0, "added", "console.log(newValue)"],
    [1, "added", "one"],
    [1, "added", "two"],
  ])
  expect(lines.map((line) => line.row)).toEqual([0, 1, 2, 0, 1])
  expect(lines.slice(0, 3).map((line) => [line.splitRow, line.splitSide])).toEqual([
    [0, "left"],
    [0, "right"],
    [1, "right"],
  ])
})

test("maps context and paired changes in split layout", () => {
  const patch = `diff --git a/mixed.txt b/mixed.txt
--- a/mixed.txt
+++ b/mixed.txt
@@ -1,3 +1,4 @@
 context
-old
+new
+extra
 tail
`
  const files = parsePatch(patch)
  const lines = buildVimDocument(files.map((file, fileIndex) => ({ file, fileIndex }))).lines
  expect(lines.map((line) => [line.kind, line.row, line.splitRow, line.splitSide])).toEqual([
    ["context", 0, 0, "both"],
    ["removed", 1, 1, "left"],
    ["added", 2, 1, "right"],
    ["added", 3, 2, "right"],
    ["context", 4, 3, "both"],
  ])
})

test("searches with smart case and reports invalid patterns", () => {
  const value = document()
  const lower = searchDocument(value, "newvalue")
  expect("matches" in lower && lower.matches).toEqual([
    { line: 1, column: 6, length: 8 },
    { line: 2, column: 12, length: 8 },
  ])
  const upper = searchDocument(value, "NEWVALUE")
  expect("matches" in upper && upper.matches).toEqual([])
  const regex = searchDocument(value, "new.*true")
  expect("matches" in regex && regex.matches.length).toBe(1)
  const invalid = searchDocument(value, "[")
  expect("error" in invalid).toBe(true)
})

test("wraps search navigation", () => {
  const matches = [
    { line: 0, column: 0, length: 1 },
    { line: 1, column: 2, length: 1 },
    { line: 2, column: 1, length: 1 },
  ]
  const cursor = (line: number, column: number): VimCursor => ({ line, column })
  expect(nextMatch(matches, cursor(0, 0), 1)).toBe(1)
  expect(nextMatch(matches, cursor(2, 1), 1)).toBe(0)
  expect(nextMatch(matches, cursor(0, 0), -1)).toBe(2)
  expect(nextMatch(matches, cursor(1, 2), -1)).toBe(0)
})

test("extracts characterwise and linewise selection text", () => {
  const value = document()
  expect(selectionText(value, {
    anchor: { line: 1, column: 6 },
    focus: { line: 1, column: 13 },
    linewise: false,
  })).toBe("newValue")
  expect(selectionText(value, {
    anchor: { line: 0, column: 0 },
    focus: { line: 2, column: 0 },
    linewise: true,
  })).toBe("const oldValue = true\nconst newValue = true\nconsole.log(newValue)")
  expect(selectionText(value, {
    anchor: { line: 1, column: 6 },
    focus: { line: 2, column: 12 },
    linewise: false,
  })).toBe("newValue = true\nconsole.log(n")
})

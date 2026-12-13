import { expect, test } from "bun:test"
import { parsePatch } from "../src/provider/patch"
import { buildVimDocument } from "../src/ui/vim/document"
import {
  nextFileLine,
  nextHunkLine,
  parseVimCommand,
  plainKey,
  shiftedKey,
} from "../src/ui/vim/state"

const MULTI_PATCH = `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-a
+b
@@ -10 +10 @@
-c
+d
diff --git a/b.txt b/b.txt
--- a/b.txt
+++ b/b.txt
@@ -1 +1 @@
-e
+f
`

test("parses Vim commands and arguments", () => {
  expect(parseVimCommand(":diff")).toEqual({ type: "diff" })
  expect(parseVimCommand(":q")).toEqual({ type: "quit" })
  expect(parseVimCommand(":source working")).toEqual({ type: "source", mode: "working" })
  expect(parseVimCommand(":base main")).toEqual({ type: "base", ref: "main" })
  expect(parseVimCommand(":save my review")).toEqual({ type: "save", name: "my review" })
  expect(parseVimCommand(":theme tokyonight")).toEqual({ type: "theme", value: "tokyonight" })
  expect(parseVimCommand(":export")).toEqual({ type: "export" })
  expect(parseVimCommand(":export review.md")).toEqual({ type: "export", path: "review.md" })
  expect(parseVimCommand(":export-clipboard")).toEqual({ type: "exportClipboard" })
  expect(parseVimCommand(":export-stdout")).toEqual({ type: "exportStdout" })
  expect(parseVimCommand(":set keymap=vim")).toEqual({ type: "set", option: "keymap", value: "vim" })
  expect(parseVimCommand(":set keymap vim")).toEqual({ type: "set", option: "keymap vim" })
  expect(parseVimCommand(":noh")).toEqual({ type: "noh" })
  expect(parseVimCommand(":missing")).toEqual({ type: "unknown", input: ":missing" })
})

test("distinguishes plain and shifted keys", () => {
  const key = (name: string, shift = false) => ({
    name, shift, ctrl: false, meta: false, option: false,
  })
  expect(plainKey(key("g"), "g")).toBe(true)
  expect(plainKey(key("g", true), "g")).toBe(false)
  expect(shiftedKey(key("g", true), "g")).toBe(true)
  expect(shiftedKey(key("g"), "g")).toBe(false)
})

test("navigates hunk and file starts", () => {
  const doc = buildVimDocument(parsePatch(MULTI_PATCH).map((file, fileIndex) => ({ file, fileIndex })))
  expect(doc.lines).toHaveLength(6)
  expect(nextHunkLine(doc, 0, 1)).toBe(2)
  expect(nextHunkLine(doc, 3, 1)).toBe(4)
  expect(nextHunkLine(doc, 5, 1)).toBe(0)
  expect(nextHunkLine(doc, 1, -1)).toBe(0)
  expect(nextFileLine(doc, 0, 1)).toBe(4)
  expect(nextFileLine(doc, 5, 1)).toBe(0)
  expect(nextFileLine(doc, 4, -1)).toBe(0)
})

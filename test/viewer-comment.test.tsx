/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { CodeRenderable, type Renderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { DEFAULT_COMMENT_FORMAT } from "../src/comment/format"
import type { DiffFile, SnapshotDraft, SnapshotPort, SnapshotSummary } from "../src/model"
import { createPatchProvider } from "../src/provider/patch"
import { createSavedProvider } from "../src/store/snapshot"
import { ThemeProvider } from "../src/ui/theme"
import { tint } from "../src/ui/color"
import { DEFAULT_THEME, resolveTheme } from "../src/ui/themes"
import { DiffViewer, type ViewerPreferences } from "../src/ui/viewer"
import type { ClipboardPort } from "../src/ui/clipboard"
import { MODIFIED_PATCH } from "./fixtures"

const CONTEXT_PATCH = `diff --git a/src/hello.ts b/src/hello.ts
index 0000000..1111111 100644
--- a/src/hello.ts
+++ b/src/hello.ts
@@ -9,6 +9,6 @@
 context nine
 context ten
-removed eleven
-removed twelve
+added eleven
+added twelve
 context thirteen
 context fourteen
`

async function settle(app: Awaited<ReturnType<typeof testRender>>) {
  for (let pass = 0; pass < 4; pass++) {
    await app.renderOnce()
    await Promise.resolve()
  }
}

function allCodes(root: Renderable): CodeRenderable[] {
  return [...(root instanceof CodeRenderable ? [root] : []), ...root.getChildren().flatMap(allCodes)]
}

function backgroundOf(app: Awaited<ReturnType<typeof testRender>>, text: string) {
  for (const line of app.captureSpans().lines) {
    for (const span of line.spans) {
      if (span.text.includes(text)) return span.bg?.toString()
    }
  }
}

function selectionBackground() {
  const theme = resolveTheme(DEFAULT_THEME, "dark").theme
  return tint(theme.diff.background.context, theme.text.action.primary.selected, 0.4).toString()
}

function indicatorBackground() {
  const theme = resolveTheme(DEFAULT_THEME, "dark").theme
  return tint(theme.diff.background.context, theme.text.action.primary.base, 0.14).toString()
}

function viewer(props: {
  patch?: string
  preferences?: ViewerPreferences
  snapshots?: SnapshotPort
  clipboard?: ClipboardPort
  exportComments?: (path: string, markdown: string) => Promise<string>
  onPreferencesChange?: (value: ViewerPreferences) => void
  onStdoutExport?: (markdown: string) => void
  onCommentsExport?: (markdown: string) => void
  onClose?: () => void
}) {
  return (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(props.patch ?? MODIFIED_PATCH)}
        preferences={props.preferences} snapshots={props.snapshots}
        workspace="/tmp/demo" commentFormat={DEFAULT_COMMENT_FORMAT}
        clipboard={props.clipboard}
        exportComments={props.exportComments} onStdoutExport={props.onStdoutExport}
        onCommentsExport={props.onCommentsExport}
        onPreferencesChange={props.onPreferencesChange}
        onClose={props.onClose ?? (() => {})} />
    </ThemeProvider>
  )
}

function memoryPort() {
  const drafts: SnapshotDraft[] = []
  const outcomes: { comments: readonly unknown[] }[] = []
  const records = new Map<string, { summary: SnapshotSummary; files: readonly DiffFile[]; comments: readonly never[] }>()
  let counter = 0
  const port: SnapshotPort = {
    list: async () => [...records.values()].map((record) => record.summary),
    async save(draft) {
      drafts.push(draft)
      const id = draft.id ?? `saved-${++counter}`
      const now = new Date().toISOString()
      const summary: SnapshotSummary = {
        id, name: draft.name, createdAt: now, updatedAt: now, cwd: draft.cwd,
        source: draft.source, fileCount: draft.files.length, reviewed: [...draft.reviewed],
        commentCount: draft.comments?.length ?? 0, bytes: 1,
      }
      records.set(id, { summary, files: draft.files, comments: (draft.comments ?? []) as never[] })
      return summary
    },
    async updateProgress(id, reviewed) {
      const record = records.get(id)
      if (record) record.summary = { ...record.summary, reviewed: [...reviewed] }
    },
    async updateComments(id, comments) {
      outcomes.push({ comments })
      const record = records.get(id)
      if (record) record.summary = { ...record.summary, commentCount: comments.length }
    },
    async remove(id) {
      records.delete(id)
    },
    async open(id) {
      const record = records.get(id)
      if (!record) throw new Error("missing")
      return { summary: record.summary, provider: createSavedProvider(record.files, record.summary.name), comments: record.comments }
    },
  }
  return { port, drafts, outcomes }
}

test("creates a comment with Vim C, Enter and ctrl+enter", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "vim" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    await settle(app)
    expect(app.captureCharFrame()).toContain("VISUAL LINE")
    app.mockInput.pressKey("j")
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("ctrl+enter save")

    await app.mockInput.typeText("please fix this")
    await settle(app)
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)
    expect(app.captureCharFrame()).toContain("1 comment")
    expect(app.captureCharFrame()).not.toContain("ctrl+enter save")
    // A new comment stays expanded instead of collapsing to an indicator.
    expect(app.captureCharFrame()).toContain("enter/click edit")
    expect(app.captureCharFrame()).toContain("please fix this")
  } finally {
    app.renderer.destroy()
  }
})

test("creates a comment from Vim VISUAL with c", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "vim" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("v")
    app.mockInput.pressKey("j")
    await settle(app)
    app.mockInput.pressKey("c")
    await settle(app)
    expect(app.captureCharFrame()).toContain("ctrl+enter save")
    expect(app.captureCharFrame()).toContain("src/hello.ts:L1-2")
  } finally {
    app.renderer.destroy()
  }
})

test("selects lines with the mouse in OpenCode and opens the card", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "opencode" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("C", { shift: true })
    await settle(app)
    const codes = allCodes(app.renderer.root)
    const code = codes.find((node) => node.plainText.includes("newValue"))!
    await app.mockMouse.drag(code.x + 2, code.y, code.x + 10, code.y + 1)
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("ctrl+enter save")
  } finally {
    app.renderer.destroy()
  }
})

for (const view of ["split", "unified"] as const) {
  test(`does not comment on removed lines in ${view} view`, async () => {
    const app = await testRender(() => viewer({ preferences: { keymap: "opencode", view } }),
      { width: 160, height: 30, kittyKeyboard: true })
    try {
      await settle(app)
      app.mockInput.pressKey("C", { shift: true })
      await settle(app)
      const code = allCodes(app.renderer.root).find((node) => node.plainText.includes("oldValue"))!
      await app.mockMouse.click(code.x + 2, code.y)
      await settle(app)
      app.mockInput.pressEnter()
      await settle(app)
      expect(app.captureCharFrame()).not.toContain("ctrl+enter save")
      expect(app.captureCharFrame()).toContain("Comments can")
    } finally {
      app.renderer.destroy()
    }
  })
}

test("does not comment on removed lines with Vim", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "vim" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("C")
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).not.toContain("ctrl+enter save")
    expect(app.captureCharFrame()).toContain("Comments can")
  } finally {
    app.renderer.destroy()
  }
})

test("highlights only new-file rows when selecting in unified", async () => {
  const app = await testRender(() => viewer({
    patch: CONTEXT_PATCH,
    preferences: { keymap: "opencode", view: "unified" },
  }), { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("C", { shift: true })
    await settle(app)
    const code = allCodes(app.renderer.root).find((node) => node.plainText.includes("context nine"))!
    const lines = code.plainText.split("\n")
    const start = code.y + lines.indexOf("context nine")
    const end = code.y + lines.indexOf("added twelve")
    await app.mockMouse.drag(code.x + 2, start, code.x + 5, end)
    await settle(app)

    const selected = selectionBackground()
    for (const text of ["context nine", "context ten", "added eleven", "added twelve"]) {
      expect(backgroundOf(app, text)).toBe(selected)
    }
    for (const text of ["removed eleven", "removed twelve", "context thirteen", "context fourteen"]) {
      expect(backgroundOf(app, text)).not.toBe(selected)
    }
  } finally {
    app.renderer.destroy()
  }
})

test("Vim comment selection skips removed rows in unified", async () => {
  const app = await testRender(() => viewer({
    patch: CONTEXT_PATCH,
    preferences: { keymap: "vim", view: "unified" },
  }), { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("C")
    await settle(app)
    for (let step = 0; step < 5; step++) app.mockInput.pressKey("j")
    await settle(app)

    const selected = selectionBackground()
    for (const text of ["context nine", "context ten", "added eleven", "added twelve"]) {
      expect(backgroundOf(app, text)).toBe(selected)
    }
    for (const text of ["removed eleven", "removed twelve", "context thirteen", "context fourteen"]) {
      expect(backgroundOf(app, text)).not.toBe(selected)
    }

    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("src/hello.ts:L9-12")
  } finally {
    app.renderer.destroy()
  }
})

test("Vim VISUAL selection includes removed rows in unified", async () => {
  const app = await testRender(() => viewer({
    patch: CONTEXT_PATCH,
    preferences: { keymap: "vim", view: "unified" },
  }), { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("V")
    await settle(app)
    for (let step = 0; step < 5; step++) app.mockInput.pressKey("j")
    await settle(app)

    const selected = selectionBackground()
    for (const text of [
      "context nine", "context ten", "removed eleven", "removed twelve", "added eleven", "added twelve",
    ]) {
      expect(backgroundOf(app, text)).toBe(selected)
    }
    for (const text of ["context thirteen", "context fourteen"]) {
      expect(backgroundOf(app, text)).not.toBe(selected)
    }

    // Commenting still anchors to the new file and skips the removed rows.
    app.mockInput.pressKey("c")
    await settle(app)
    expect(app.captureCharFrame()).toContain("src/hello.ts:L9-12")
  } finally {
    app.renderer.destroy()
  }
})

test("open comment card tints only new-file rows in unified", async () => {
  const app = await testRender(() => viewer({
    patch: CONTEXT_PATCH,
    preferences: { keymap: "vim", view: "unified" },
  }), { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("C")
    await settle(app)
    for (let step = 0; step < 5; step++) app.mockInput.pressKey("j")
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("note")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)
    expect(app.captureCharFrame()).toContain("src/hello.ts:L9-12")

    const indicator = indicatorBackground()
    for (const text of ["context nine", "context ten", "added eleven", "added twelve"]) {
      expect(backgroundOf(app, text)).toBe(indicator)
    }
    for (const text of ["removed eleven", "removed twelve", "context thirteen", "context fourteen"]) {
      expect(backgroundOf(app, text)).not.toBe(indicator)
    }
  } finally {
    app.renderer.destroy()
  }
})

test("toggles a saved comment from its line number", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "vim" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("toggle me")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)
    expect(app.captureCharFrame()).toContain("enter/click edit")

    const code = allCodes(app.renderer.root).find((node) => node.plainText.includes("newValue"))!
    await app.mockMouse.click(code.x - 1, code.y)
    await settle(app)
    expect(app.captureCharFrame()).not.toContain("enter/click edit")
    expect(app.captureCharFrame()).toContain("1 comment")

    const collapsedCode = allCodes(app.renderer.root).find((node) => node.plainText.includes("newValue"))!
    await app.mockMouse.click(collapsedCode.x - 1, collapsedCode.y)
    await settle(app)
    expect(app.captureCharFrame()).toContain("enter/click edit")
    expect(app.captureCharFrame()).toContain("toggle me")
  } finally {
    app.renderer.destroy()
  }
})

test("does not open a comment from a removed-only row", async () => {
  const app = await testRender(() => viewer({
    patch: CONTEXT_PATCH,
    preferences: { keymap: "vim", view: "unified" },
  }), { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("C")
    await settle(app)
    for (let step = 0; step < 5; step++) app.mockInput.pressKey("j")
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("note")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)
    expect(app.captureCharFrame()).toContain("enter/click edit")

    app.mockInput.pressEscape()
    await settle(app)
    expect(app.captureCharFrame()).not.toContain("enter/click edit")

    // Removed rows have no new-file line, so they cannot belong to a comment.
    const removedRow = app.captureSpans().lines.findIndex((line) =>
      line.spans.some((span) => span.text.includes("removed eleven")))
    expect(removedRow).toBeGreaterThan(0)
    const removed = allCodes(app.renderer.root).find((node) => node.plainText.includes("removed eleven"))!
    await app.mockMouse.click(removed.x + 2, removedRow)
    await settle(app)
    expect(app.captureCharFrame()).not.toContain("enter/click edit")
  } finally {
    app.renderer.destroy()
  }
})

test("rejects overlapping ranges and opens the existing comment", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "vim" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("first")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    app.mockInput.pressEscape()
    await settle(app)
    app.mockInput.pressKey("C")
    app.mockInput.pressKey("j")
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("Comments cannot overlap")
    expect(app.captureCharFrame()).toContain("first")
    expect(app.captureCharFrame()).toContain("1 comment")
  } finally {
    app.renderer.destroy()
  }
})

test("lists, shows, and edits a saved comment", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "opencode" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    const codes = allCodes(app.renderer.root)
    const code = codes.find((node) => node.plainText.includes("newValue"))!
    app.mockInput.pressKey("C", { shift: true })
    await settle(app)
    await app.mockMouse.click(code.x + 2, code.y)
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("look here")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    app.mockInput.pressKey("c")
    await settle(app)
    expect(app.captureCharFrame()).toContain("Comments")
    expect(app.captureCharFrame()).toContain("look here")
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("enter/click edit")
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("ctrl+enter save")
  } finally {
    app.renderer.destroy()
  }
})

test("exports comments to a path", async () => {
  const writes: { path: string; markdown: string }[] = []
  const app = await testRender(() => viewer({
    preferences: { keymap: "vim", exportTarget: "file" },
    exportComments: async (path, markdown) => {
      writes.push({ path, markdown })
      return `/tmp/demo/${path}`
    },
  }), { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("hello")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    app.mockInput.pressKey("e")
    await settle(app)
    expect(app.captureCharFrame()).toContain("Export comments")
    expect(app.captureCharFrame()).toContain("File export")
    expect(app.captureCharFrame()).toContain("Clipboard")
    expect(app.captureCharFrame()).toContain("Stdout")
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("Export to file")
    app.mockInput.pressEscape()
    await settle(app)
    expect(app.captureCharFrame()).toContain("Export comments")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("review.md")
    app.mockInput.pressEnter()
    await settle(app)
    expect(writes).toHaveLength(1)
    expect(writes[0]!.path).toBe("review.md")
    expect(writes[0]!.markdown).toContain("hello")
  } finally {
    app.renderer.destroy()
  }
})

test("exports comments to the clipboard", async () => {
  const copies: string[] = []
  const changes: ViewerPreferences[] = []
  const app = await testRender(() => viewer({
    preferences: { keymap: "vim", exportTarget: "file" },
    clipboard: { write: async (text) => { copies.push(text); return true } },
    onPreferencesChange: (value) => { changes.push(value) },
  }), { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("copy me")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    app.mockInput.pressKey("e")
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressEnter()
    await settle(app)
    expect(copies).toHaveLength(1)
    expect(copies[0]).toContain("copy me")
    expect(changes.at(-1)).toEqual({ exportTarget: "clipboard" })
    expect(app.captureCharFrame()).toContain("Exported comments to the clipboard.")
  } finally {
    app.renderer.destroy()
  }
})

test("copies comments with :export-clipboard", async () => {
  const copies: string[] = []
  const app = await testRender(() => viewer({
    preferences: { keymap: "vim" },
    clipboard: { write: async (text) => { copies.push(text); return true } },
  }), { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("command copy")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    app.mockInput.pressEscape()
    await settle(app)
    app.mockInput.pressKey(":")
    await settle(app)
    await app.mockInput.typeText("export-clipboard")
    app.mockInput.pressEnter()
    await settle(app)
    expect(copies).toHaveLength(1)
    expect(copies[0]).toContain("command copy")
  } finally {
    app.renderer.destroy()
  }
})

test("prints comments to stdout and closes the viewer", async () => {
  const printed: string[] = []
  let closed = 0
  const app = await testRender(() => viewer({
    preferences: { keymap: "vim" },
    onStdoutExport: (markdown) => { printed.push(markdown) },
    onClose: () => { closed++ },
  }), { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("print me")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    app.mockInput.pressEscape()
    await settle(app)
    app.mockInput.pressKey(":")
    await settle(app)
    await app.mockInput.typeText("export-stdout")
    app.mockInput.pressEnter()
    await settle(app)
    expect(printed).toHaveLength(1)
    expect(printed[0]).toContain("print me")
    expect(closed).toBe(1)
  } finally {
    app.renderer.destroy()
  }
})

test("opens the target picker from the command line", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "vim", exportTarget: "file" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("body")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    app.mockInput.pressEscape()
    await settle(app)
    app.mockInput.pressKey(":")
    await settle(app)
    await app.mockInput.typeText("export")
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("Export comments")
    expect(app.captureCharFrame()).toContain("File export")
  } finally {
    app.renderer.destroy()
  }
})

test("persists comments with a saved review", async () => {
  const memory = memoryPort()
  const app = await testRender(() => viewer({ preferences: { keymap: "vim" }, snapshots: memory.port }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("saved body")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    app.mockInput.pressKey("s", { ctrl: true })
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    expect(memory.drafts.at(-1)?.comments).toHaveLength(1)

    app.mockInput.pressKey("m")
    await app.renderOnce()
    await Bun.sleep(250)
    await settle(app)
    expect(memory.outcomes.at(-1)?.comments).toHaveLength(1)
  } finally {
    app.renderer.destroy()
  }
})

test("prompts before closing with unsaved comments", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "vim" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("body")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    app.mockInput.pressKey("q")
    await settle(app)
    expect(app.captureCharFrame()).toContain("Unsaved comments")
    expect(app.captureCharFrame()).toContain("Save review")
    expect(app.captureCharFrame()).toContain("Discard")
  } finally {
    app.renderer.destroy()
  }
})

test("does not export on exit when saving from the exit prompt", async () => {
  const memory = memoryPort()
  const exported: string[] = []
  let closed = 0
  const app = await testRender(() => viewer({
    preferences: { keymap: "vim" },
    snapshots: memory.port,
    onCommentsExport: (markdown) => { exported.push(markdown) },
    onClose: () => { closed++ },
  }), { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("stored body")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    app.mockInput.pressKey("q")
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    await Bun.sleep(10)
    await settle(app)

    expect(memory.drafts.at(-1)?.comments).toHaveLength(1)
    expect(exported).toHaveLength(0)
    expect(closed).toBe(1)
  } finally {
    app.renderer.destroy()
  }
})

test("exports on exit when the review is already saved", async () => {
  const memory = memoryPort()
  const exported: string[] = []
  let closed = 0
  const app = await testRender(() => viewer({
    preferences: { keymap: "vim" },
    snapshots: memory.port,
    onCommentsExport: (markdown) => { exported.push(markdown) },
    onClose: () => { closed++ },
  }), { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("saved body")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    app.mockInput.pressKey("s", { ctrl: true })
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    await Bun.sleep(10)
    await settle(app)

    app.mockInput.pressKey("q")
    await settle(app)
    await Bun.sleep(10)
    await settle(app)

    expect(exported).toHaveLength(1)
    expect(exported[0]).toContain("saved body")
    expect(closed).toBe(1)
  } finally {
    app.renderer.destroy()
  }
})

test("clicks the indicator to show a saved comment", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "vim" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("click me")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)

    const code = allCodes(app.renderer.root).find((node) => node.plainText.includes("newValue"))!
    await app.mockMouse.click(code.x + 2, code.y)
    await settle(app)
    expect(app.captureCharFrame()).toContain("enter/click edit")
    expect(app.captureCharFrame()).toContain("click me")
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("ctrl+enter save")
  } finally {
    app.renderer.destroy()
  }
})

test("keeps the Visual range for :comment", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "vim" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("v")
    app.mockInput.pressKey("j")
    await settle(app)
    app.mockInput.pressKey(":")
    await settle(app)
    await app.mockInput.typeText("comment")
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("ctrl+enter save")
    expect(app.captureCharFrame()).toContain("src/hello.ts:L1-2")
  } finally {
    app.renderer.destroy()
  }
})

test("deletes a comment from the list", async () => {
  const app = await testRender(() => viewer({ preferences: { keymap: "vim" } }),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("C")
    app.mockInput.pressEnter()
    await settle(app)
    await app.mockInput.typeText("remove me")
    app.mockInput.pressEnter({ ctrl: true })
    await settle(app)
    expect(app.captureCharFrame()).toContain("1 comment")

    app.mockInput.pressKey("c")
    await settle(app)
    app.mockInput.pressKey("d")
    await settle(app)
    expect(app.captureCharFrame()).toContain("Delete comment")
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).not.toContain("1 comment")
  } finally {
    app.renderer.destroy()
  }
})

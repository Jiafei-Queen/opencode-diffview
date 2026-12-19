/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { CodeRenderable, TextAttributes, TextRenderable, type Renderable, type ScrollBoxRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createPatchProvider } from "../src/provider/patch"
import { ThemeProvider } from "../src/ui/theme"
import { DiffViewer, type ViewerPreferences } from "../src/ui/viewer"
import { ADDED_PATCH, MODIFIED_PATCH } from "./fixtures"

function highlightedTreeRow(root: Renderable): number | undefined {
  for (let fileIndex = 0; ; fileIndex++) {
    const row = root.findDescendantById(`diff-file-row-${fileIndex}`)
    if (!row) return undefined
    const bold = (node: Renderable): boolean => (node instanceof TextRenderable
      && (node.attributes & TextAttributes.BOLD) !== 0) || node.getChildren().some(bold)
    if (bold(row)) return fileIndex
  }
}

async function settle(app: Awaited<ReturnType<typeof testRender>>) {
  await app.renderOnce()
  await Promise.resolve()
  await Promise.resolve()
  await app.renderOnce()
}

function statusLine(app: Awaited<ReturnType<typeof testRender>>) {
  return app.captureCharFrame().split("\n")
    .find((line) => /-- (NORMAL|VISUAL|COMMAND|SEARCH)/.test(line)) ?? ""
}

function allCodes(root: Renderable): CodeRenderable[] {
  return [...(root instanceof CodeRenderable ? [root] : []), ...root.getChildren().flatMap(allCodes)]
}

function firstCode(root: Renderable): CodeRenderable | undefined {
  return allCodes(root)[0]
}

function addedFile(name: string, count: number) {
  const lines = Array.from({ length: count }, (_, index) => `+${name} ${index}`).join("\n")
  return `diff --git a/${name} b/${name}\nnew file mode 100644\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${count} @@\n${lines}\n`
}

function viewer(preferences: ViewerPreferences, changes: ViewerPreferences[], closed: () => void) {
  return (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(MODIFIED_PATCH + ADDED_PATCH)}
        preferences={preferences} onPreferencesChange={(value) => changes.push(value)}
        onClose={closed} />
    </ThemeProvider>
  )
}

test("starts in NORMAL, enters VISUAL, and uses :diff for layout", async () => {
  const changes: ViewerPreferences[] = []
  let closed = false
  const app = await testRender(() => viewer({ keymap: "vim" }, changes, () => (closed = true)),
    { width: 180, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    expect(app.captureCharFrame()).toContain("NORMAL")

    app.mockInput.pressKey("v")
    await settle(app)
    expect(app.captureCharFrame()).toContain("VISUAL")
    expect(changes).toHaveLength(0)

    app.mockInput.pressKey("j")
    await settle(app)
    app.mockInput.pressKey("y")
    await settle(app)
    expect(app.captureCharFrame()).toContain("NORMAL")

    app.mockInput.pressKey(":")
    await settle(app)
    await app.mockInput.typeText("diff")
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    expect(changes.at(-1)).toEqual({ view: "unified" })
    expect(app.captureCharFrame()).toContain("NORMAL")

    app.mockInput.pressKey("?")
    await settle(app)
    expect(app.captureCharFrame()).toContain("SEARCH")
    app.mockInput.pressEscape()
    await settle(app)

    app.mockInput.pressEscape()
    expect(closed).toBe(false)
    app.mockInput.pressKey("q")
    await settle(app)
    expect(closed).toBe(true)
  } finally {
    app.renderer.destroy()
  }
})

test("searches regular expressions and handles missing patterns", async () => {
  const changes: ViewerPreferences[] = []
  const app = await testRender(() => viewer({ keymap: "vim" }, changes, () => {}),
    { width: 200, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("/")
    await settle(app)
    await app.mockInput.typeText("newValue")
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    const frame = app.captureCharFrame()
    expect(frame).toContain("/newValue")
    expect(frame).toContain("[1/2]")

    app.mockInput.pressKey("n")
    await settle(app)
    expect(app.captureCharFrame()).toContain("[2/2]")

    app.mockInput.pressKey("?")
    await settle(app)
    await app.mockInput.typeText("newValue")
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("[1/2]")

    app.mockInput.pressKey("n")
    await settle(app)
    expect(app.captureCharFrame()).toContain("[2/2]")

    app.mockInput.pressKey("n", { shift: true })
    await settle(app)
    expect(app.captureCharFrame()).toContain("[1/2]")

    app.mockInput.pressKey("/")
    await settle(app)
    await app.mockInput.typeText("foo(")
    await settle(app)
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("Invalid pattern")

    app.mockInput.pressEscape()
    await settle(app)
    app.mockInput.pressKey(":")
    await settle(app)
    await app.mockInput.typeText("missing")
    app.mockInput.pressEnter()
    await settle(app)
    expect(app.captureCharFrame()).toContain("Unknown command")
  } finally {
    app.renderer.destroy()
  }
})

test("selects characters and lines with OpenTUI selection", async () => {
  const changes: ViewerPreferences[] = []
  const app = await testRender(() => viewer({ keymap: "vim" }, changes, () => {}),
    { width: 180, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("v")
    app.mockInput.pressKey("j")
    await settle(app)
    expect(app.renderer.getSelection()?.getSelectedText()).toContain("const oldValue = true")
    app.mockInput.pressKey("y")
    await settle(app)
    expect(app.renderer.getSelection()).toBeNull()
    expect(app.captureCharFrame()).toContain("NORMAL")

    app.mockInput.pressKey("v", { shift: true })
    await settle(app)
    expect(app.captureCharFrame()).toContain("VISUAL LINE")
    app.mockInput.pressKey("j")
    await settle(app)
    expect(app.renderer.getSelection()?.getSelectedText()).toContain("const newValue = true")
    app.mockInput.pressKey("y")
    await settle(app)
    expect(app.captureCharFrame()).toContain("NORMAL")
  } finally {
    app.renderer.destroy()
  }
})

test("keeps convenience keys and migrates conflicting file navigation", async () => {
  const changes: ViewerPreferences[] = []
  const app = await testRender(() => viewer({ keymap: "vim" }, changes, () => {}),
    { width: 180, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("b")
    await settle(app)
    expect(changes.at(-1)).toEqual({ tree: false })

    app.mockInput.pressKey("b")
    await settle(app)
    expect(changes.at(-1)).toEqual({ tree: true })

    app.mockInput.pressKey("m")
    await settle(app)
    expect(app.captureCharFrame()).toContain("1/2")

    app.mockInput.pressKey("n")
    await settle(app)
    expect(app.captureCharFrame()).toContain("No previous search")
  } finally {
    app.renderer.destroy()
  }
})

test("keeps the marked file selected and anchored in vim mode", async () => {
  const patch = addedFile("vim-big.txt", 200) + addedFile("vim-next.txt", 60)
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(patch)}
        preferences={{ keymap: "vim" }} onClose={() => {}} />
    </ThemeProvider>
  ), { width: 120, height: 24, kittyKeyboard: true })
  try {
    await settle(app)
    const scroll = app.renderer.root.findDescendantById("diff-patches") as ScrollBoxRenderable
    scroll.scrollTo(120)
    await settle(app)
    app.mockInput.pressKey("m")
    await settle(app)
    expect(scroll.scrollTop).toBe(0)
    expect(highlightedTreeRow(app.renderer.root)).toBe(0)
    const frame = app.captureCharFrame()
    expect(frame).toContain("vim-big.txt")
    expect(frame).toContain("vim-next.txt")

    app.mockInput.pressKey("j")
    await settle(app)
    expect(highlightedTreeRow(app.renderer.root)).toBe(1)
  } finally {
    app.renderer.destroy()
  }
})

test("keeps the cursor and viewport when toggling single-file mode", async () => {
  const changes: ViewerPreferences[] = []
  const patch = addedFile("a.txt", 40) + addedFile("b.txt", 40) + addedFile("c.txt", 40)
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(patch)}
        preferences={{ keymap: "vim" }} onPreferencesChange={(value) => changes.push(value)}
        onClose={() => {}} />
    </ThemeProvider>
  ), { width: 120, height: 25, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("}")
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("j")
    await settle(app)
    expect(statusLine(app)).toContain("b.txt:3")
    const scroll = app.renderer.root.findDescendantById("diff-patches") as ScrollBoxRenderable
    const before = scroll.scrollTop

    app.mockInput.pressKey("s")
    await settle(app)
    expect(statusLine(app)).toContain("b.txt:3")
    expect(app.captureCharFrame()).toContain("Single")
    expect(app.captureCharFrame()).not.toContain("c.txt 0")

    app.mockInput.pressKey("s")
    await settle(app)
    expect(statusLine(app)).toContain("b.txt:3")
    expect(app.captureCharFrame()).not.toContain("Single")
    expect(scroll.scrollTop).toBe(before)
  } finally {
    app.renderer.destroy()
  }
})

test("positions the cursor on the code cell and keeps its logical line when scrolling", async () => {
  const changes: ViewerPreferences[] = []
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(addedFile("long.txt", 200))}
        preferences={{ keymap: "vim" }} onPreferencesChange={(value) => changes.push(value)}
        onClose={() => {}} />
    </ThemeProvider>
  ), { width: 120, height: 25, kittyKeyboard: true })
  try {
    await settle(app)
    const code = firstCode(app.renderer.root)!
    expect(app.captureSpans().cursor).toEqual([Math.trunc(code.x) + 1, Math.trunc(code.y) + 1])
    expect(statusLine(app)).toContain("long.txt:1")

    const scroll = app.renderer.root.findDescendantById("diff-patches") as ScrollBoxRenderable
    scroll.scrollTo(50)
    await settle(app)
    const clamped = Number(/long\.txt:(\d+)/.exec(statusLine(app))?.[1])
    expect(clamped).toBeGreaterThan(1)

    app.mockInput.pressKey("j")
    await settle(app)
    expect(statusLine(app)).toContain(`long.txt:${clamped + 1}`)

    app.mockInput.pressKey("G")
    await settle(app)
    expect(statusLine(app)).toContain("long.txt:200")

    app.mockInput.pressKey("g")
    app.mockInput.pressKey("g")
    await settle(app)
    expect(statusLine(app)).toContain("long.txt:1")
  } finally {
    app.renderer.destroy()
  }
})

test("maps wrapped logical lines to the correct visual rows", async () => {
  const changes: ViewerPreferences[] = []
  const long = "x".repeat(400)
  const patch = `diff --git a/wrapped.txt b/wrapped.txt\nnew file mode 100644\n--- /dev/null\n+++ b/wrapped.txt\n@@ -0,0 +1,4 @@\n+${long}\n+second\n+third\n+fourth\n`
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(patch)}
        preferences={{ keymap: "vim" }} onPreferencesChange={(value) => changes.push(value)}
        onClose={() => {}} />
    </ThemeProvider>
  ), { width: 120, height: 25, kittyKeyboard: true })
  try {
    await settle(app)
    const code = firstCode(app.renderer.root)!
    const secondRow = code.lineInfo.lineSources.findIndex((source) => source === 1)
    expect(secondRow).toBeGreaterThan(1)

    app.mockInput.pressKey("j")
    await settle(app)
    expect(statusLine(app)).toContain("wrapped.txt:2")
    expect(app.captureSpans().cursor).toEqual([Math.trunc(code.x) + 1, Math.trunc(code.y) + secondRow + 1])

    app.mockInput.pressKey("j")
    await settle(app)
    const thirdRow = code.lineInfo.lineSources.findIndex((source) => source === 2)
    expect(statusLine(app)).toContain("wrapped.txt:3")
    expect(app.captureSpans().cursor).toEqual([Math.trunc(code.x) + 1, Math.trunc(code.y) + thirdRow + 1])

    await app.mockMouse.click(code.x + 2, code.y + secondRow)
    await settle(app)
    expect(statusLine(app)).toContain("wrapped.txt:2:3")
  } finally {
    app.renderer.destroy()
  }
})

test("keeps a visible cursor fixed and follows the viewport when it leaves the screen", async () => {
  const changes: ViewerPreferences[] = []
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(addedFile("long.txt", 200))}
        preferences={{ keymap: "vim" }} onPreferencesChange={(value) => changes.push(value)}
        onClose={() => {}} />
    </ThemeProvider>
  ), { width: 120, height: 25, kittyKeyboard: true })
  try {
    await settle(app)
    const scroll = app.renderer.root.findDescendantById("diff-patches") as ScrollBoxRenderable
    expect(statusLine(app)).toContain("long.txt:1")

    scroll.scrollTo(scroll.scrollTop + 1)
    await settle(app)
    expect(statusLine(app)).toContain("long.txt:1")

    scroll.scrollTo(80)
    await settle(app)
    const clamped = Number(/long\.txt:(\d+)/.exec(statusLine(app))?.[1])
    expect(clamped).toBeGreaterThan(1)
    app.mockInput.pressKey("j")
    await settle(app)
    expect(statusLine(app)).toContain(`long.txt:${clamped + 1}`)
  } finally {
    app.renderer.destroy()
  }
})

test("limits VISUAL selection to the file where it started", async () => {
  const changes: ViewerPreferences[] = []
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(addedFile("first.txt", 5) + addedFile("second.txt", 5))}
        preferences={{ keymap: "vim" }} onPreferencesChange={(value) => changes.push(value)}
        onClose={() => {}} />
    </ThemeProvider>
  ), { width: 180, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("v")
    app.mockInput.pressKey("G")
    await settle(app)
    expect(statusLine(app)).toContain("first.txt:5")
    const selected = app.renderer.getSelection()?.getSelectedText() ?? ""
    expect(selected).toContain("first.txt 0")
    expect(selected).not.toContain("second.txt")

    app.mockInput.pressKey("}")
    app.mockInput.pressKey("j")
    await settle(app)
    expect(statusLine(app)).toContain("first.txt:5")
    expect(app.renderer.getSelection()?.getSelectedText() ?? "").not.toContain("second.txt")

    app.mockInput.pressKey("g")
    app.mockInput.pressKey("g")
    await settle(app)
    expect(statusLine(app)).toContain("first.txt:1")
  } finally {
    app.renderer.destroy()
  }
})

test("moves the cursor and current file by clicking diff content", async () => {
  const changes: ViewerPreferences[] = []
  const app = await testRender(() => viewer({ keymap: "vim" }, changes, () => {}),
    { width: 180, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    const codes = allCodes(app.renderer.root)
    expect(codes.length).toBeGreaterThan(1)
    const second = codes.find((code) => code.plainText.includes("one"))!
    await app.mockMouse.click(second.x + 2, second.y + 1)
    await settle(app)
    expect(statusLine(app)).toContain("new.txt:2")
    expect(app.renderer.getSelection()).toBeNull()

    app.mockInput.pressKey("m")
    await settle(app)
    expect(app.captureCharFrame()).toContain("1/2")

    const firstRow = app.renderer.root.findDescendantById("diff-file-row-0")!
    await app.mockMouse.click(firstRow.x + 2, firstRow.y)
    await settle(app)
    expect(statusLine(app)).toContain("src/hello.ts:1")
  } finally {
    app.renderer.destroy()
  }
})

test("switches back to OpenCode keys with :set keymap=opencode", async () => {
  const changes: ViewerPreferences[] = []
  const app = await testRender(() => viewer({ keymap: "vim" }, changes, () => {}),
    { width: 180, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey(":")
    await settle(app)
    await app.mockInput.typeText("set keymap=opencode")
    app.mockInput.pressEnter()
    await settle(app)
    expect(changes.at(-1)).toEqual({ keymap: "opencode" })
    expect(app.captureCharFrame()).not.toContain("-- NORMAL --")

    app.mockInput.pressKey("v")
    await settle(app)
    expect(changes.at(-1)).toEqual({ view: "unified" })
  } finally {
    app.renderer.destroy()
  }
})

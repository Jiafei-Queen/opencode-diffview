/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { DiffRenderable, TextAttributes, TextRenderable, type Renderable, type ScrollBoxRenderable } from "@opentui/core"
import { createPatchProvider } from "../src/provider/patch"
import { ThemeProvider } from "../src/ui/theme"
import { DiffViewer } from "../src/ui/viewer"
import { ADDED_PATCH, MODIFIED_PATCH } from "./fixtures"

test.each([80, 160])("renders and navigates a patch at %i columns", async (width) => {
  let closed = false
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(MODIFIED_PATCH + ADDED_PATCH)} onClose={() => (closed = true)} />
    </ThemeProvider>
  ), { width, height: 24, kittyKeyboard: true })
  try {
    await settle(app)
    const frame = app.captureCharFrame()
    expect(frame).toContain("src/hello.ts")
    expect(frame).toContain("new.txt")
    expect(frame).toContain("Patch")
    if (width === 160) expect(frame).toContain("0/2")
    else expect(frame).toContain("0/2 reviewed")

    app.mockInput.pressKey("n")
    await app.renderOnce()
    app.mockInput.pressKey("m")
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("1/2")
    app.mockInput.pressEscape()
    expect(closed).toBe(true)
  } finally {
    app.renderer.destroy()
  }
})

test("virtualizes a large added file", async () => {
  const count = 3001
  const lines = Array.from({ length: count }, (_, index) => `+line ${index}`).join("\n")
  const patch = `diff --git a/large.txt b/large.txt\nnew file mode 100644\n--- /dev/null\n+++ b/large.txt\n@@ -0,0 +1,${count} @@\n${lines}\n`
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(patch)} onClose={() => {}} />
    </ThemeProvider>
  ), { width: 120, height: 24, kittyKeyboard: true })
  try {
    await settle(app)
    const diffs = findDiffs(app.renderer.root)
    expect(diffs.length).toBeGreaterThan(0)
    expect(diffs.length).toBeLessThanOrEqual(4)
  } finally {
    app.renderer.destroy()
  }
})

test("shows an error for unrecognized patch input", async () => {
  const app = await testRender(() => (
    <ThemeProvider mode="light">
      <DiffViewer provider={createPatchProvider("not a patch")} onClose={() => {}} />
    </ThemeProvider>
  ), { width: 80, height: 20, kittyKeyboard: true })
  try {
    await settle(app)
    expect(app.captureCharFrame()).toContain("does not contain a recognizable unified diff")
  } finally {
    app.renderer.destroy()
  }
})

test("scrolls by the configured keyboard step and wheel speed", async () => {
  const count = 80
  const lines = Array.from({ length: count }, (_, index) => `+line ${index}`).join("\n")
  const patch = `diff --git a/long.txt b/long.txt\nnew file mode 100644\n--- /dev/null\n+++ b/long.txt\n@@ -0,0 +1,${count} @@\n${lines}\n`
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(patch)} preferences={{ scrollLines: 4, scrollWheel: 2 }} onClose={() => {}} />
    </ThemeProvider>
  ), { width: 100, height: 20, kittyKeyboard: true })
  try {
    await settle(app)
    const scroll = app.renderer.root.findDescendantById("diff-patches") as ScrollBoxRenderable
    expect(scroll.scrollTop).toBe(0)
    app.mockInput.pressKey("j")
    await settle(app)
    expect(scroll.scrollTop).toBe(4)
    app.mockInput.pressKey("k")
    await settle(app)
    expect(scroll.scrollTop).toBe(0)
    await app.mockMouse.scroll(60, 10, "down")
    await settle(app)
    expect(scroll.scrollTop).toBe(2)
  } finally {
    app.renderer.destroy()
  }
})

test("keeps the file tree highlight in sync with diff scrolling", async () => {
  const lines = (name: string, count: number) => Array.from({ length: count }, (_, index) => `+${name} ${index}`).join("\n")
  const patch = `diff --git a/first.txt b/first.txt\nnew file mode 100644\n--- /dev/null\n+++ b/first.txt\n@@ -0,0 +1,200 @@\n${lines("first", 200)}\n`
    + `diff --git a/second.txt b/second.txt\nnew file mode 100644\n--- /dev/null\n+++ b/second.txt\n@@ -0,0 +1,60 @@\n${lines("second", 60)}\n`
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(patch)} onClose={() => {}} />
    </ThemeProvider>
  ), { width: 120, height: 24, kittyKeyboard: true })
  try {
    await settle(app)
    expect(highlightedTreeRow(app.renderer.root)).toBe(0)
    const scroll = app.renderer.root.findDescendantById("diff-patches") as ScrollBoxRenderable
    scroll.scrollTo(210)
    await settle(app)
    expect(highlightedTreeRow(app.renderer.root)).toBe(1)
    scroll.scrollTo(0)
    await settle(app)
    expect(highlightedTreeRow(app.renderer.root)).toBe(0)
    app.mockInput.pressKey("n")
    await settle(app)
    expect(highlightedTreeRow(app.renderer.root)).toBe(1)
    scroll.scrollTo(0)
    await settle(app)
    expect(highlightedTreeRow(app.renderer.root)).toBe(0)
  } finally {
    app.renderer.destroy()
  }
})

test("anchors the viewport to the file when marking it reviewed", async () => {
  const lines = (name: string, count: number) => Array.from({ length: count }, (_, index) => `+${name} ${index}`).join("\n")
  const file = (name: string, count: number) =>
    `diff --git a/${name} b/${name}\nnew file mode 100644\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${count} @@\n${lines(name, count)}\n`
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(file("io.txt", 200) + file("main.txt", 60) + file("ctx.txt", 60))}
        onClose={() => {}} />
    </ThemeProvider>
  ), { width: 120, height: 24, kittyKeyboard: true })
  try {
    await settle(app)
    const scroll = app.renderer.root.findDescendantById("diff-patches") as ScrollBoxRenderable
    scroll.scrollTo(100)
    await settle(app)
    app.mockInput.pressKey("m")
    await settle(app)
    expect(scroll.scrollTop).toBe(0)
    const frame = app.captureCharFrame()
    expect(frame).toContain("io.txt")
    expect(frame).toContain("main.txt")
    expect(frame).toContain("main.txt 0")
    expect(frame).not.toContain("ctx.txt 0")
  } finally {
    app.renderer.destroy()
  }
})

test("marks the file at the viewport top after marking a lower file", async () => {
  const lines = (name: string, count: number) => Array.from({ length: count }, (_, index) => `+${name} ${index}`).join("\n")
  const file = (name: string, count: number) =>
    `diff --git a/${name} b/${name}\nnew file mode 100644\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${count} @@\n${lines(name, count)}\n`
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(file("arch.md", 200) + file("cli.ts", 60))} onClose={() => {}} />
    </ThemeProvider>
  ), { width: 120, height: 24, kittyKeyboard: true })
  try {
    await settle(app)
    const scroll = app.renderer.root.findDescendantById("diff-patches") as ScrollBoxRenderable
    scroll.scrollTo(210)
    await settle(app)
    app.mockInput.pressKey("m")
    await settle(app)
    expect(app.captureCharFrame()).toContain("1/2")
    // Top of the viewport is back inside arch.md while cli.ts is still visible below.
    scroll.scrollTo(180)
    await settle(app)
    app.mockInput.pressKey("m")
    await settle(app)
    const frame = app.captureCharFrame()
    expect(frame).toContain("2/2")
    expect(frame).not.toContain("0/2")
  } finally {
    app.renderer.destroy()
  }
})

test("keeps the file tree in the diff pane order", async () => {
  const file = (name: string) =>
    `diff --git a/${name} b/${name}\nnew file mode 100644\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,2 @@\n+one\n+two\n`
  const patch = file("docs/development/architecture.md") + file("src/index.ts") + file("src/ui/viewer.tsx")
  const app = await testRender(() => (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(patch)} onClose={() => {}} />
    </ThemeProvider>
  ), { width: 120, height: 24, kittyKeyboard: true })
  try {
    await settle(app)
    expect(fileRowOrder(app.renderer.root)).toEqual([0, 1, 2])
  } finally {
    app.renderer.destroy()
  }
})

function fileRowOrder(root: Renderable): number[] {
  const rows: number[] = []
  const visit = (node: Renderable) => {
    if (node.id?.startsWith("diff-file-row-")) {
      rows.push(Number(node.id.slice("diff-file-row-".length)))
    }
    node.getChildren().forEach(visit)
  }
  visit(root)
  return rows
}

function highlightedTreeRow(root: Renderable): number | undefined {
  for (let fileIndex = 0; ; fileIndex++) {
    const row = root.findDescendantById(`diff-file-row-${fileIndex}`)
    if (!row) return undefined
    const bold = (node: Renderable): boolean => (node instanceof TextRenderable
      && (node.attributes & TextAttributes.BOLD) !== 0) || node.getChildren().some(bold)
    if (bold(row)) return fileIndex
  }
}

function findDiffs(root: Renderable): DiffRenderable[] {
  return [...(root instanceof DiffRenderable ? [root] : []), ...root.getChildren().flatMap(findDiffs)]
}

async function settle(app: Awaited<ReturnType<typeof testRender>>) {
  await app.renderOnce()
  await Promise.resolve()
  await Promise.resolve()
  await app.renderOnce()
}

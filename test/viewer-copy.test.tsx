/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { CodeRenderable, type Renderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createPatchProvider } from "../src/provider/patch"
import type { ClipboardPort } from "../src/ui/clipboard"
import { ThemeProvider } from "../src/ui/theme"
import { DiffViewer, type ViewerPreferences } from "../src/ui/viewer"
import { ADDED_PATCH, MODIFIED_PATCH } from "./fixtures"

async function settle(app: Awaited<ReturnType<typeof testRender>>) {
  await app.renderOnce()
  await Promise.resolve()
  await Promise.resolve()
  await app.renderOnce()
}

function allCodes(root: Renderable): CodeRenderable[] {
  return [...(root instanceof CodeRenderable ? [root] : []), ...root.getChildren().flatMap(allCodes)]
}

function clipboardSpy() {
  const writes: string[] = []
  const clipboard: ClipboardPort = {
    async write(text) {
      writes.push(text)
      return true
    },
  }
  return { clipboard, writes }
}

function viewer(preferences: ViewerPreferences, clipboard: ClipboardPort) {
  return (
    <ThemeProvider mode="dark">
      <DiffViewer provider={createPatchProvider(MODIFIED_PATCH + ADDED_PATCH)}
        preferences={preferences} clipboard={clipboard} onClose={() => {}} />
    </ThemeProvider>
  )
}

test("copies OpenCode mouse selections and shows a toast", async () => {
  const { clipboard, writes } = clipboardSpy()
  const app = await testRender(() => viewer({ keymap: "opencode" }, clipboard),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    const code = allCodes(app.renderer.root).find((node) => node.plainText.includes("newValue"))!
    await app.mockMouse.drag(code.x + 2, code.y + 1, code.x + 22, code.y + 1)
    await settle(app)

    expect(writes).toHaveLength(1)
    expect(writes[0]).toContain("newValue")
    expect(app.captureCharFrame()).toContain("Copied to clipboard")
  } finally {
    app.renderer.destroy()
  }
})

test("does not copy mouse selections in Vim mode", async () => {
  const { clipboard, writes } = clipboardSpy()
  const app = await testRender(() => viewer({ keymap: "vim" }, clipboard),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    const code = allCodes(app.renderer.root).find((node) => node.plainText.includes("newValue"))!
    await app.mockMouse.drag(code.x + 2, code.y + 1, code.x + 22, code.y + 1)
    await settle(app)

    expect(writes).toHaveLength(0)
    expect(app.captureCharFrame()).not.toContain("Copied to clipboard")
  } finally {
    app.renderer.destroy()
  }
})

test("yanks Vim selections through the shared clipboard", async () => {
  const { clipboard, writes } = clipboardSpy()
  const app = await testRender(() => viewer({ keymap: "vim" }, clipboard),
    { width: 160, height: 30, kittyKeyboard: true })
  try {
    await settle(app)
    app.mockInput.pressKey("v")
    app.mockInput.pressKey("j")
    app.mockInput.pressKey("y")
    await settle(app)

    expect(writes).toHaveLength(1)
    expect(writes[0]).toContain("oldValue")
    expect(app.captureCharFrame()).toContain("Copied 2 lines.")
    expect(app.captureCharFrame()).toContain("NORMAL")
  } finally {
    app.renderer.destroy()
  }
})

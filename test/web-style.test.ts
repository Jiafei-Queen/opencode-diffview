import { expect, test } from "bun:test"

test("split styles target the diff kind classes emitted by the web renderer", async () => {
  const css = await Bun.file(new URL("../src/web/style.css", import.meta.url)).text()
  expect(css).toContain(".split-cell.kind-added")
  expect(css).toContain(".split-cell.kind-removed")
  expect(css).toContain(".split-cell.kind-empty")
  expect(css).toContain(".split-cell.kind-added .line-no")
  expect(css).toContain(".split-cell.kind-removed .line-no")
  expect(css).toContain(".split-cell.kind-added .sign")
  expect(css).toContain(".split-cell.kind-removed .sign")
})

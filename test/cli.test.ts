import { expect, test } from "bun:test"
import { parseArguments } from "../src/cli"

test("parses Git display options", () => {
  expect(parseArguments(["--cwd", "/repo", "--base=main", "--source", "committed", "--view", "unified", "--single", "--no-tree"])).toEqual({
    type: "run", cwd: "/repo", source: "committed", base: "main", noSave: false, web: false, noOpen: false,
    overrides: { view: "unified", tree: false, single: true },
  })
})

test("selects a color theme, mode and keymap", () => {
  expect(parseArguments(["--theme", "tokyonight", "--mode", "light", "--keymap", "vim"])).toMatchObject({
    type: "run", overrides: { theme: "tokyonight", mode: "light", keymap: "vim" },
  })
  expect(parseArguments(["--list-themes"])).toEqual({ type: "themes" })
  expect(() => parseArguments(["--theme", "missing"])).toThrow("Unknown theme")
  expect(() => parseArguments(["--mode", "dim"])).toThrow("--mode")
  expect(() => parseArguments(["--keymap", "emacs"])).toThrow("--keymap")
})

test("parses scroll speed options", () => {
  expect(parseArguments(["--scroll-lines", "3", "--scroll-wheel", "1.5"])).toMatchObject({
    type: "run", overrides: { scrollLines: 3, scrollWheel: 1.5 },
  })
  expect(parseArguments([])).toMatchObject({ type: "run", overrides: {} })
  expect(() => parseArguments(["--scroll-lines", "0"])).toThrow("--scroll-lines")
  expect(() => parseArguments(["--scroll-lines", "2.5"])).toThrow("--scroll-lines")
  expect(() => parseArguments(["--scroll-wheel", "6"])).toThrow("--scroll-wheel")
  expect(() => parseArguments(["--scroll-wheel", "fast"])).toThrow("--scroll-wheel")
})

test("accepts stdin and patch files", () => {
  expect(parseArguments(["-"])).toMatchObject({ type: "run", patch: "-" })
  expect(parseArguments(["--patch", "a.diff"])).toMatchObject({ type: "run", patch: "a.diff" })
})

test("opens and lists saved reviews", () => {
  expect(parseArguments(["--list-saved"])).toEqual({ type: "saved" })
  expect(parseArguments(["--open", "my review"])).toMatchObject({ type: "run", open: "my review" })
  expect(parseArguments(["--open=my review", "--theme", "aura"])).toMatchObject({
    type: "run", open: "my review", overrides: { theme: "aura" },
  })
  expect(() => parseArguments(["--open", "review", "--source", "working"])).toThrow("--open")
  expect(() => parseArguments(["--open", "review", "--base", "main"])).toThrow("--open")
  expect(() => parseArguments(["--open", "review", "--patch", "a.diff"])).toThrow("--open")
  expect(() => parseArguments(["--open", "review", "--list-saved"])).toThrow("--list-saved")
})

test("disables writes with --no-save", () => {
  expect(parseArguments(["--no-save"])).toMatchObject({ type: "run", noSave: true })
})

test("parses web server options", () => {
  expect(parseArguments(["--web"])).toMatchObject({ type: "run", web: true, noOpen: false })
  expect(parseArguments(["--web", "--port", "8080", "--no-open"])).toMatchObject({
    type: "run", web: true, port: 8080, noOpen: true,
  })
  expect(parseArguments(["--web", "--port=0"])).toMatchObject({ type: "run", port: 0 })
  expect(() => parseArguments(["--port", "8080"])).toThrow("--port")
  expect(() => parseArguments(["--no-open"])).toThrow("--no-open")
  expect(() => parseArguments(["--web", "--port", "70000"])).toThrow("--port")
})

test("parses comment export options", () => {
  expect(parseArguments(["--comments-clipboard", "--comments-stdout"])).toMatchObject({
    type: "run", overrides: { commentsClipboard: true, commentsStdout: true },
  })
  expect(parseArguments(["--no-comments-clipboard", "--no-comments-stdout"])).toMatchObject({
    type: "run", overrides: { commentsClipboard: false, commentsStdout: false },
  })
})

test("rejects conflicting or unknown arguments", () => {
  expect(() => parseArguments(["--patch", "a.diff", "--base", "main"])).toThrow("--base")
  expect(() => parseArguments(["--source", "turn"])).toThrow("--source")
  expect(() => parseArguments(["--unknown"])).toThrow("Unknown argument")
  expect(() => parseArguments(["--base"])).toThrow("requires a value")
})

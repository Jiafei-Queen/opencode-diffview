import type { DiffMode } from "../../model"
import type { VimDocument, VimLine } from "./document"

export type VimMode = "normal" | "visual" | "visual-line" | "command" | "search"

export type VimPrompt = {
  readonly kind: "command" | "search"
  readonly direction: 1 | -1
  readonly value: string
}

export type VimKey = {
  readonly name: string
  readonly ctrl: boolean
  readonly meta: boolean
  readonly option: boolean
  readonly shift: boolean
}

export type VimCommand =
  | { readonly type: "diff" }
  | { readonly type: "quit" }
  | { readonly type: "next" }
  | { readonly type: "prev" }
  | { readonly type: "source"; readonly mode?: DiffMode }
  | { readonly type: "base"; readonly ref?: string }
  | { readonly type: "tree" }
  | { readonly type: "single" }
  | { readonly type: "theme"; readonly value?: string }
  | { readonly type: "mark" }
  | { readonly type: "save"; readonly name?: string }
  | { readonly type: "saved" }
  | { readonly type: "comment" }
  | { readonly type: "export"; readonly path?: string }
  | { readonly type: "exportClipboard" }
  | { readonly type: "exportStdout" }
  | { readonly type: "help" }
  | { readonly type: "set"; readonly option: string; readonly value?: string }
  | { readonly type: "noh" }
  | { readonly type: "unknown"; readonly input: string }

export function plainKey(key: VimKey, name: string) {
  return key.name === name && !key.ctrl && !key.meta && !key.option && !key.shift
}

export function shiftedKey(key: VimKey, name: string) {
  return key.name === name && key.shift && !key.ctrl && !key.meta && !key.option
}

/** Accept both "g" + shift and a terminal that reports the letter as "G". */
export function upperKey(key: VimKey, name: string) {
  if (key.ctrl || key.meta || key.option) return false
  return key.name === name.toUpperCase() || (key.name === name && key.shift)
}

export function parseVimCommand(input: string): VimCommand {
  const value = input.trim().replace(/^:/, "")
  if (value.length === 0) return { type: "unknown", input }
  const separator = value.search(/\s/)
  const name = separator === -1 ? value : value.slice(0, separator)
  const argument = separator === -1 ? "" : value.slice(separator + 1).trim()
  switch (name) {
    case "diff":
      return { type: "diff" }
    case "q":
    case "q!":
    case "quit":
    case "close":
      return { type: "quit" }
    case "next":
    case "n":
      return { type: "next" }
    case "prev":
    case "previous":
      return { type: "prev" }
    case "source":
    case "src":
      return argument === "" ? { type: "source" } : { type: "source", mode: argument as DiffMode }
    case "base":
      return argument === "" ? { type: "base" } : { type: "base", ref: argument }
    case "tree":
      return { type: "tree" }
    case "single":
      return { type: "single" }
    case "theme":
      return argument === "" ? { type: "theme" } : { type: "theme", value: argument }
    case "mark":
      return { type: "mark" }
    case "save":
      return argument === "" ? { type: "save" } : { type: "save", name: argument }
    case "saved":
      return { type: "saved" }
    case "comment":
      return { type: "comment" }
    case "export":
      return argument === "" ? { type: "export" } : { type: "export", path: argument }
    case "export-clipboard":
      return { type: "exportClipboard" }
    case "export-stdout":
      return { type: "exportStdout" }
    case "help":
    case "h":
      return { type: "help" }
    case "noh":
    case "nohlsearch":
      return { type: "noh" }
    case "set":
      return parseSet(argument)
    default:
      return { type: "unknown", input }
  }
}

function parseSet(argument: string): VimCommand {
  if (argument === "") return { type: "set", option: "" }
  if (argument.includes("=")) {
    const [option, ...rest] = argument.split("=")
    return { type: "set", option: option!.trim(), value: rest.join("=").trim() }
  }
  return { type: "set", option: argument }
}

export function hunkStartLines(document: VimDocument): number[] {
  return document.lines.flatMap((line, index) => line.lineIndex === 0 ? [index] : [])
}

export function fileStartLines(document: VimDocument): number[] {
  return document.lines.flatMap((line, index) =>
    index === 0 || document.lines[index - 1]!.fileIndex !== line.fileIndex ? [index] : [],
  )
}

export function nextHunkLine(document: VimDocument, current: number, direction: 1 | -1): number | undefined {
  const starts = hunkStartLines(document)
  if (starts.length === 0) return
  if (direction === 1) return starts.find((line) => line > current) ?? starts[0]
  return starts.findLast((line) => line < current) ?? starts.at(-1)
}

export function nextFileLine(document: VimDocument, current: number, direction: 1 | -1): number | undefined {
  const starts = fileStartLines(document)
  if (starts.length === 0) return
  if (direction === 1) return starts.find((line) => line > current) ?? starts[0]
  return starts.findLast((line) => line < current) ?? starts.at(-1)
}

export function lineNumber(line: VimLine | undefined) {
  return line?.newLine ?? line?.oldLine
}

import type { CliRenderer, KeyEvent, ScrollBoxRenderable } from "@opentui/core"
import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js"
import type { DiffMode } from "../../model"
import type { Keymap } from "../keymap"
import type { PatchDiffRef } from "../patch-diff"
import {
  buildVimDocument,
  clampColumn,
  lineAt,
  moveCursorToLine,
  nextMatch,
  searchDocument,
  selectionCursorRange,
  selectionText,
  type DocumentFile,
  type SearchMatch,
  type VimCursor,
  type VimDocument,
  type VimSelection,
} from "./document"
import {
  applySelection,
  clearSelection,
  hideCursor,
  positionAt,
  revealLine,
  screenPosition,
  showCursor,
  type VimRenderContext,
} from "./render"
import {
  lineNumber,
  nextFileLine,
  nextHunkLine,
  parseVimCommand,
  plainKey,
  upperKey,
  type VimMode,
  type VimPrompt,
} from "./state"

export type VimKeyResult = "handled" | "input" | "ignored"

export type VimStatus = {
  readonly mode: VimMode
  readonly pending: string
  readonly file?: string
  readonly line?: number
  readonly column: number
  readonly searchPattern?: string
  readonly searchIndex?: number
  readonly searchTotal?: number
}

/** Cursor identity that survives a change in the visible file list. */
export type VimCursorLocation = {
  readonly fileIndex: number
  readonly hunkIndex: number
  readonly lineIndex: number
  readonly column: number
}

export type VimActions = {
  readonly close: () => void
  readonly toggleDiff: () => void
  readonly toggleTree: () => void
  readonly toggleSingle: () => void
  readonly openSource: () => void
  readonly setSource: (mode: DiffMode) => void
  readonly openBase: () => void
  readonly setBase: (ref: string) => void
  readonly openSave: (name?: string) => void
  readonly openSaved: () => void
  readonly openHelp: () => void
  readonly commentList: () => void
  readonly commentSelection: (selection: VimSelection) => void
  readonly exportComments: (path?: string) => void
  readonly exportClipboard: () => void
  readonly exportStdout: () => void
  readonly cycleTheme: (step: number) => void
  readonly setTheme: (name: string) => boolean
  readonly markReviewed: () => void
  readonly setKeymap: (value: Keymap) => void
  readonly copy: (text: string) => Promise<boolean>
  readonly notice: (text: string) => void
}

export type VimControllerOptions = {
  readonly renderer: CliRenderer
  readonly scroll: () => ScrollBoxRenderable | undefined
  readonly patches: ReadonlyMap<number, PatchDiffRef>
  readonly view: () => "split" | "unified"
  readonly files: () => readonly DocumentFile[]
  readonly reviewed: () => ReadonlySet<string>
  readonly sourceModes: () => readonly DiffMode[]
  readonly actions: VimActions
}

export type VimController = {
  readonly handleKey: (event: KeyEvent) => VimKeyResult
  readonly prompt: Accessor<VimPrompt | undefined>
  readonly status: Accessor<VimStatus>
  readonly cursorFileIndex: Accessor<number | undefined>
  /** Current cursor identity, used to restore it after the file list changes. */
  readonly cursorLocation: Accessor<VimCursorLocation | undefined>
  /** Structured VISUAL range, intended for the future comment action. */
  readonly selection: Accessor<VimSelection | undefined>
  readonly document: Accessor<VimDocument>
  readonly commentSelecting: Accessor<boolean>
  readonly moveCursorToScreen: (x: number, y: number) => boolean
  readonly moveCursorToFile: (fileIndex: number) => boolean
  readonly restoreCursor: (location: VimCursorLocation) => boolean
  readonly setPromptValue: (value: string) => void
  readonly submitPrompt: () => void
  readonly cancelPrompt: () => void
  readonly activate: () => void
  readonly deactivate: () => void
  readonly suspend: () => void
  readonly resume: () => void
  readonly refresh: () => void
  /** Repaint the logical cursor after scrolling without revealing it. */
  readonly repaint: () => void
}

type SearchState = {
  readonly pattern: string
  readonly matches: readonly SearchMatch[]
  index: number
  readonly direction: 1 | -1
}

export function createVimController(options: VimControllerOptions): VimController {
  const renderContext: VimRenderContext = {
    renderer: options.renderer,
    scroll: options.scroll,
    patches: options.patches,
    view: options.view,
  }
  const [mode, setMode] = createSignal<VimMode>("normal")
  const [cursor, setCursor] = createSignal<VimCursor>({ line: 0, column: 0 })
  const [anchor, setAnchor] = createSignal<VimCursor>()
  const [linewise, setLinewise] = createSignal(false)
  const [selection, setSelection] = createSignal<VimSelection>()
  const [prompt, setPrompt] = createSignal<VimPrompt>()
  const [commentSelecting, setCommentSelecting] = createSignal(false)
  const [search, setSearch] = createSignal<SearchState>()
  const [pending, setPendingState] = createSignal("")
  const commandHistory: string[] = []
  const searchHistory: string[] = []
  let historyIndex = 0
  let pendingTimer: ReturnType<typeof setTimeout> | undefined
  let preservedSelection: VimSelection | undefined
  let enabled = false
  let suspended = false
  let revealing = false
  let revealToken = 0

  const documentFiles = createMemo(() => options.files(), undefined, {
    // Single-file mode recreates the visible array on scroll even when the
    // current file has not changed. Keep the document stable in that case.
    equals: (left, right) => left.length === right.length && left.every((entry, index) => {
      const other = right[index]
      return other !== undefined && entry.fileIndex === other.fileIndex && entry.file === other.file
    }),
  })
  const document = createMemo(() => buildVimDocument(documentFiles().filter((entry) =>
    !options.reviewed().has(entry.file.file),
  )))

  const cursorFileIndex = createMemo(() => document().lines[cursor().line]?.fileIndex)

  const cursorLocation = createMemo((): VimCursorLocation | undefined => {
    const line = document().lines[cursor().line]
    if (!line) return
    return {
      fileIndex: line.fileIndex,
      hunkIndex: line.hunkIndex,
      lineIndex: line.lineIndex,
      column: cursor().column,
    }
  })

  const visualRange = createMemo(() => {
    const start = anchor()
    if (!start) return
    const lines = document().lines
    const anchorLine = lines[start.line]
    if (!anchorLine) return
    let first = start.line
    while (first > 0 && lines[first - 1]!.fileIndex === anchorLine.fileIndex) first--
    let last = start.line
    while (last + 1 < lines.length && lines[last + 1]!.fileIndex === anchorLine.fileIndex) last++
    return { first, last }
  })

  const documentKey = createMemo(() => document().lines
    .map((line) => `${line.fileIndex}/${line.hunkIndex}/${line.lineIndex}/${line.text.length}`)
    .join("|"))

  const status = createMemo((): VimStatus => {
    const lines = document().lines
    const current = cursor()
    const line = lines[current.line]
    const file = line === undefined
      ? undefined
      : options.files().find((entry) => entry.fileIndex === line.fileIndex)?.file.file
    const active = search()
    const lineNumberValue = lineNumber(line)
    return {
      mode: mode(),
      pending: pending(),
      ...(file === undefined ? {} : { file }),
      ...(lineNumberValue === undefined ? {} : { line: lineNumberValue }),
      column: current.column + 1,
      ...(active === undefined ? {} : { searchPattern: active.pattern }),
      ...(active === undefined || active.matches.length === 0 ? {} : {
        searchIndex: active.index + 1,
        searchTotal: active.matches.length,
      }),
    }
  })

  createEffect(on(documentKey, () => {
    if (!enabled) return
    resetMode()
    clearSelection(renderContext)
    setSearch(undefined)
    setAnchor(undefined)
    setSelection(undefined)
    clearPending()
    const lines = document().lines
    if (lines.length === 0) {
      hideCursor(renderContext)
      return
    }
    const current = untrack(cursor)
    const next = moveCursorToLine(document(), current, Math.min(current.line, lines.length - 1))
    setCursor(next)
    revealAndPaint()
  }, { defer: true }))

  onCleanup(() => {
    clearTimeout(pendingTimer)
    hideCursor(renderContext)
  })

  function activate() {
    enabled = true
    suspended = false
    revealing = false
    revealAndPaint()
  }

  function deactivate() {
    enabled = false
    suspended = false
    revealing = false
    resetMode()
    clearSelection(renderContext)
    hideCursor(renderContext)
  }

  function suspend() {
    suspended = true
    revealing = false
    clearSelection(renderContext)
    hideCursor(renderContext)
  }

  function resume() {
    suspended = false
    if (!enabled) return
    if (mode() === "visual" || mode() === "visual-line") refreshVisual()
    else revealAndPaint()
  }

  function refresh() {
    if (!enabled || suspended) return
    if (mode() === "visual" || mode() === "visual-line") refreshVisual()
    else revealAndPaint()
  }

  function repaint() {
    if (!enabled || suspended || prompt()) return
    const paint = () => {
      if (!enabled || suspended || prompt()) return
      if (!revealing) clampCursorToViewport()
      paintCursor()
      if (mode() === "visual" || mode() === "visual-line") {
        const active = selection()
        if (!active) return
        paintVisualSelection(active)
        return
      }
      const active = search()
      const match = active?.matches[active.index]
      if (match) paintSearchSelection(match)
    }
    paint()
    options.scroll()?.afterLayout(paint)
    options.renderer.requestAnimationFrame(paint)
  }

  function visibleLineRange() {
    const scroll = options.scroll()
    if (!scroll || scroll.isDestroyed) return
    const lines = document().lines
    if (lines.length === 0) return
    const top = scroll.viewport.y
    const bottom = top + scroll.viewport.height
    const yAt = (index: number) => screenPosition(renderContext, document(), index, 0)?.y
    let low = 0
    let high = lines.length
    while (low < high) {
      const middle = (low + high) >> 1
      const y = yAt(middle)
      if (y !== undefined && y >= top) high = middle
      else low = middle + 1
    }
    const first = Math.min(low, lines.length - 1)
    low = 0
    high = lines.length
    while (low < high) {
      const middle = (low + high) >> 1
      const y = yAt(middle)
      if (y !== undefined && y >= bottom) high = middle
      else low = middle + 1
    }
    const last = Math.max(first, low - 1)
    return { first, last }
  }

  function clampCursorToViewport() {
    const scroll = options.scroll()
    if (!scroll || scroll.isDestroyed) return
    const current = cursor()
    const position = screenPosition(renderContext, document(), current.line, current.column)
    if (!position) return
    const top = scroll.viewport.y
    const bottom = top + scroll.viewport.height
    if (position.y >= top && position.y < bottom) return
    const range = visibleLineRange()
    if (!range) return
    const target = position.y < top ? range.first : range.last
    if (target === current.line) return
    setCursor(moveCursorToLine(document(), current, clampVisualLine(target)))
  }

  function resetMode() {
    setMode("normal")
    setPrompt(undefined)
    setAnchor(undefined)
    setSelection(undefined)
    setLinewise(false)
    setCommentSelecting(false)
    preservedSelection = undefined
  }

  function handleKey(event: KeyEvent): VimKeyResult {
    if (!enabled) return "ignored"
    if (prompt()) return handlePromptKey(event)
    if (suspended) return "ignored"
    if (mode() === "visual" || mode() === "visual-line") {
      return handleVisualKey(event) ? "handled" : "ignored"
    }
    return handleNormalKey(event) ? "handled" : "ignored"
  }

  function handleNormalKey(event: KeyEvent): boolean {
    if (pending() !== "") {
      if (pending() === "g") {
        clearPending()
        if (plainKey(event, "g")) {
          setCursorToLine(0)
          return true
        }
        return true
      }
      if (pending() === "y") {
        clearPending()
        if (plainKey(event, "y")) {
          yankLine()
          return true
        }
        return true
      }
      clearPending()
      return true
    }
    if (event.name === "escape") {
      clearPending()
      clearSelection(renderContext)
      revealAndPaint()
      return true
    }
    if (plainKey(event, "q")) {
      options.actions.close()
      return true
    }
    if (plainKey(event, "v")) {
      enterVisual(false)
      return true
    }
    if (upperKey(event, "v")) {
      enterVisual(true)
      return true
    }
    if (upperKey(event, "c")) {
      enterCommentSelection()
      return true
    }
    if (plainKey(event, "c")) {
      options.actions.commentList()
      return true
    }
    if (plainKey(event, "e")) {
      options.actions.exportComments()
      return true
    }
    if (plainKey(event, "y")) {
      setPending("y")
      return true
    }
    if (upperKey(event, "y")) {
      yankLine()
      return true
    }
    if (upperKey(event, "g")) {
      setCursorToLine(document().lines.length - 1)
      return true
    }
    if (plainKey(event, "g")) {
      setPending("g")
      return true
    }
    if (plainKey(event, "b")) {
      options.actions.toggleTree()
      return true
    }
    if (plainKey(event, "s")) {
      options.actions.toggleSingle()
      return true
    }
    if (plainKey(event, "d")) {
      options.actions.openSource()
      return true
    }
    if (plainKey(event, "t")) {
      options.actions.cycleTheme(1)
      return true
    }
    if (upperKey(event, "t")) {
      options.actions.cycleTheme(-1)
      return true
    }
    if (plainKey(event, "m")) {
      options.actions.markReviewed()
      return true
    }
    if (plainKey(event, "r")) {
      options.actions.openSaved()
      return true
    }
    if ((event.name === "s" && event.ctrl) || upperKey(event, "s")) {
      options.actions.openSave()
      return true
    }
    if (plainKey(event, "n")) {
      moveSearch(1)
      return true
    }
    if (upperKey(event, "n")) {
      moveSearch(-1)
      return true
    }
    if (event.name === "/") {
      openPrompt("search", 1)
      return true
    }
    if (event.name === "?") {
      openPrompt("search", -1)
      return true
    }
    if (event.name === ":") {
      openPrompt("command", 1)
      return true
    }
    return handleMotion(event)
  }

  function handleVisualKey(event: KeyEvent): boolean {
    if (pending() !== "") {
      if (pending() === "g") {
        clearPending()
        if (plainKey(event, "g")) {
          setCursorToLine(0)
          return true
        }
        return true
      }
      clearPending()
      return true
    }
    if (event.name === "escape") {
      exitVisual()
      return true
    }
    if (commentSelecting() && (event.name === "return" || upperKey(event, "c"))) {
      finishCommentSelection()
      return true
    }
    if (plainKey(event, "v")) {
      if (mode() === "visual") exitVisual()
      else {
        setLinewise(false)
        setMode("visual")
        refreshVisual()
      }
      return true
    }
    if (upperKey(event, "v")) {
      if (mode() === "visual-line") exitVisual()
      else {
        setLinewise(true)
        setMode("visual-line")
        refreshVisual()
      }
      return true
    }
    if (plainKey(event, "y")) {
      yankSelection()
      return true
    }
    if (plainKey(event, "c")) {
      finishCommentSelection()
      return true
    }
    if (plainKey(event, "o")) {
      const current = cursor()
      const previous = anchor()
      if (previous) {
        setAnchor(current)
        setCursor(previous)
        refreshVisual()
      }
      return true
    }
    if (event.name === ":") {
      preservedSelection = selection()
      exitVisual()
      openPrompt("command", 1)
      return true
    }
    if (event.name === "/") {
      exitVisual()
      openPrompt("search", 1)
      return true
    }
    if (event.name === "?") {
      exitVisual()
      openPrompt("search", -1)
      return true
    }
    if (plainKey(event, "g")) {
      setPending("g")
      return true
    }
    return handleMotion(event)
  }

  function handleMotion(event: KeyEvent): boolean {
    if (plainKey(event, "j")) {
      moveLine(1)
      return true
    }
    if (plainKey(event, "k")) {
      moveLine(-1)
      return true
    }
    if (plainKey(event, "h")) {
      moveColumn(-1)
      return true
    }
    if (plainKey(event, "l")) {
      moveColumn(1)
      return true
    }
    if (upperKey(event, "g")) {
      setCursorToLine(document().lines.length - 1)
      return true
    }
    if (event.name === "down" || event.name === "up") {
      moveLine(event.name === "down" ? 1 : -1)
      return true
    }
    if (event.name === "left" || event.name === "right") {
      moveColumn(event.name === "right" ? 1 : -1)
      return true
    }
    if (plainKey(event, "0") || event.name === "home") {
      setColumn(0)
      return true
    }
    if (event.name === "^") {
      const line = lineAt(document(), cursor().line)
      const first = line?.text.search(/\S/) ?? -1
      setColumn(first === -1 ? 0 : first)
      return true
    }
    if (event.name === "$" || event.name === "end") {
      const line = lineAt(document(), cursor().line)
      setColumn(line?.text.length ?? 0)
      return true
    }
    if (event.name === "c" && event.ctrl && !event.meta && !event.option) {
      options.actions.close()
      return true
    }
    if (event.ctrl && event.name === "d") {
      movePage(0.5)
      return true
    }
    if (event.ctrl && event.name === "u") {
      movePage(-0.5)
      return true
    }
    if (event.ctrl && event.name === "f" || event.name === "pagedown") {
      movePage(1)
      return true
    }
    if (event.ctrl && event.name === "b" || event.name === "pageup") {
      movePage(-1)
      return true
    }
    if (event.name === "]") {
      moveHunk(1)
      return true
    }
    if (event.name === "[") {
      moveHunk(-1)
      return true
    }
    if (event.name === "}") {
      moveFile(1)
      return true
    }
    if (event.name === "{") {
      moveFile(-1)
      return true
    }
    return false
  }

  function clampVisualLine(line: number) {
    if (mode() !== "visual" && mode() !== "visual-line") return line
    const range = visualRange()
    if (!range) return line
    return Math.max(range.first, Math.min(range.last, line))
  }

  function moveLine(delta: number) {
    setCursor(moveCursorToLine(document(), cursor(), clampVisualLine(cursor().line + delta)))
    afterMove()
  }

  function moveColumn(delta: number) {
    const line = lineAt(document(), cursor().line)
    setCursor({ line: cursor().line, column: clampColumn(line?.text ?? "", cursor().column + delta) })
    afterMove()
  }

  function setColumn(column: number) {
    const line = lineAt(document(), cursor().line)
    setCursor({ line: cursor().line, column: clampColumn(line?.text ?? "", column) })
    afterMove()
  }

  function setCursorToLine(line: number) {
    setCursor(moveCursorToLine(document(), cursor(), clampVisualLine(line)))
    afterMove()
  }

  function movePage(direction: number) {
    const height = options.scroll()?.viewport.height ?? 20
    const delta = Math.max(1, Math.floor(height * Math.abs(direction))) * Math.sign(direction)
    setCursorToLine(cursor().line + delta)
  }

  function moveHunk(direction: 1 | -1) {
    const target = nextHunkLine(document(), cursor().line, direction)
    if (target === undefined) return
    const range = visualRange()
    if (range && (target < range.first || target > range.last)) return
    setCursorToLine(target)
  }

  function moveFile(direction: 1 | -1) {
    if (mode() === "visual" || mode() === "visual-line") return
    const target = nextFileLine(document(), cursor().line, direction)
    if (target !== undefined) setCursorToLine(target)
    else options.actions.notice("No files to navigate.")
  }

  function afterMove() {
    if (mode() === "visual" || mode() === "visual-line") refreshVisual()
    else revealAndPaint()
  }

  function enterVisual(linewiseSelection: boolean) {
    const current = cursor()
    setAnchor(current)
    setLinewise(linewiseSelection)
    setMode(linewiseSelection ? "visual-line" : "visual")
    setSelection({ anchor: current, focus: current, linewise: linewiseSelection })
    clearSelection(renderContext)
    refreshVisual()
  }

  function exitVisual() {
    setAnchor(undefined)
    setSelection(undefined)
    setLinewise(false)
    setCommentSelecting(false)
    setMode("normal")
    clearSelection(renderContext)
    revealAndPaint()
  }

  function enterCommentSelection() {
    setCommentSelecting(true)
    if (mode() === "visual" || mode() === "visual-line") {
      // The native highlight may already be on screen from plain VISUAL; repaint
      // so it follows the comment-mode rules (new-file rows only in unified).
      refreshVisual()
      return
    }
    const current = cursor()
    setAnchor(current)
    setLinewise(true)
    setMode("visual-line")
    setSelection({ anchor: current, focus: current, linewise: true })
    clearSelection(renderContext)
    refreshVisual()
  }

  function finishCommentSelection() {
    const active = selection()
    setCommentSelecting(false)
    exitVisual()
    if (active) options.actions.commentSelection(active)
  }

  function moveCursorToScreen(x: number, y: number) {
    if (!enabled || suspended || prompt()) return false
    const position = positionAt(renderContext, document(), x, y)
    if (!position) return false
    resetVisual()
    setCursor(position)
    clearSelection(renderContext)
    repaint()
    return true
  }

  function moveCursorToFile(fileIndex: number) {
    if (!enabled || suspended || prompt()) return false
    const line = document().lines.findIndex((value) => value.fileIndex === fileIndex)
    if (line === -1) return false
    resetVisual()
    setCursor({ line, column: 0 })
    clearSelection(renderContext)
    revealAndPaint()
    return true
  }

  function restoreCursor(location: VimCursorLocation) {
    if (!enabled || suspended || prompt()) return false
    const line = document().lines.findIndex((value) =>
      value.fileIndex === location.fileIndex
      && value.hunkIndex === location.hunkIndex
      && value.lineIndex === location.lineIndex,
    )
    if (line === -1) return false
    resetVisual()
    setCursor({
      line,
      column: clampColumn(document().lines[line]?.text ?? "", location.column),
    })
    clearSelection(renderContext)
    revealAndPaint()
    return true
  }

  function resetVisual() {
    if (mode() !== "visual" && mode() !== "visual-line") return
    setAnchor(undefined)
    setSelection(undefined)
    setLinewise(false)
    setMode("normal")
  }

  function paintVisualSelection(active: VimSelection) {
    // Comment selection in unified only covers new-file rows, which the
    // viewer paints from the structured range. Plain VISUAL keeps the native
    // selection so removed rows remain selectable (and copyable).
    if (commentSelecting() && renderContext.view() === "unified") {
      clearSelection(renderContext)
      return
    }
    const range = selectionCursorRange(active)
    applySelection(renderContext, document(), range.start, range.end, active.linewise)
  }

  function refreshVisual() {
    const start = anchor()
    if (!start) return
    const current = cursor()
    const active: VimSelection = { anchor: start, focus: current, linewise: linewise() }
    setSelection(active)
    revealAndPaint()
    const paint = () => paintVisualSelection(active)
    paint()
    options.scroll()?.afterLayout(paint)
    options.renderer.requestAnimationFrame(paint)
  }

  function yankLine() {
    const line = lineAt(document(), cursor().line)
    if (!line) return
    copy(line.text, 1)
  }

  function yankSelection() {
    const active = selection()
    if (!active) return
    const text = selectionText(document(), active)
    const count = active.linewise
      ? selectionCursorRange(active).end.line - selectionCursorRange(active).start.line + 1
      : text.split("\n").length
    copy(text, count)
    exitVisual()
  }

  function copy(text: string, count: number) {
    if (text.length === 0) {
      options.actions.notice("Nothing to copy.")
      return
    }
    void options.actions.copy(text)
      .then((copied) => options.actions.notice(copied
        ? `Copied ${count} line${count === 1 ? "" : "s"}.`
        : "Clipboard is unavailable."))
      .catch(() => options.actions.notice("Clipboard is unavailable."))
  }

  function openPrompt(kind: "command" | "search", direction: 1 | -1) {
    clearPending()
    clearSelection(renderContext)
    historyIndex = (kind === "command" ? commandHistory : searchHistory).length
    setPrompt({ kind, direction, value: "" })
    setMode(kind)
    hideCursor(renderContext)
  }

  function handlePromptKey(event: KeyEvent): VimKeyResult {
    if (event.name === "escape") {
      cancelPrompt()
      return "handled"
    }
    if (event.name === "return") {
      submitPrompt()
      return "handled"
    }
    if (event.name === "up" || event.name === "down") {
      const active = prompt()
      if (!active) return "input"
      const history = active.kind === "command" ? commandHistory : searchHistory
      if (history.length === 0) return "handled"
      if (event.name === "up") historyIndex = Math.max(0, historyIndex - 1)
      else historyIndex = Math.min(history.length, historyIndex + 1)
      setPrompt({ ...active, value: history[historyIndex] ?? "" })
      return "handled"
    }
    return "input"
  }

  function setPromptValue(value: string) {
    const active = prompt()
    if (active) setPrompt({ ...active, value })
  }

  function cancelPrompt() {
    setPrompt(undefined)
    setMode("normal")
    preservedSelection = undefined
    revealAndPaint()
  }

  function submitPrompt() {
    const active = prompt()
    if (!active) return
    if (active.kind === "command") {
      const value = active.value.trim()
      setPrompt(undefined)
      setMode("normal")
      if (value.length > 0) {
        commandHistory.push(value)
        executeCommand(value)
      }
      preservedSelection = undefined
      revealAndPaint()
      return
    }
    const value = active.value
    const pattern = value.trim() === "" ? search()?.pattern : value
    if (!pattern) {
      setPrompt(undefined)
      setMode("normal")
      options.actions.notice("No previous search.")
      revealAndPaint()
      return
    }
    if (value.trim() !== "") searchHistory.push(value)
    if (executeSearch(pattern, active.direction)) {
      setPrompt(undefined)
      setMode("normal")
      revealAndPaint()
    }
  }

  function executeSearch(pattern: string, direction: 1 | -1): boolean {
    const result = searchDocument(document(), pattern)
    if ("error" in result) {
      options.actions.notice(`Invalid pattern: ${result.error}`)
      return false
    }
    if (result.matches.length === 0) {
      setSearch({ pattern, matches: [], index: 0, direction })
      clearSelection(renderContext)
      options.actions.notice(`Pattern not found: ${pattern}`)
      return true
    }
    const index = nextMatch(result.matches, cursor(), direction) ?? 0
    const match = result.matches[index]!
    setSearch({ pattern, matches: result.matches, index, direction })
    setCursor({ line: match.line, column: match.column })
    paintSearch(match)
    revealAndPaint()
    return true
  }

  function moveSearch(repeat: 1 | -1) {
    const active = search()
    if (!active) {
      options.actions.notice("No previous search.")
      return
    }
    if (active.matches.length === 0) {
      options.actions.notice(`Pattern not found: ${active.pattern}`)
      return
    }
    const index = nextMatch(active.matches, cursor(), (active.direction * repeat) as 1 | -1)
    if (index === undefined) return
    const match = active.matches[index]!
    setSearch({ ...active, index })
    setCursor({ line: match.line, column: match.column })
    paintSearch(match)
    revealAndPaint()
  }

  function paintSearch(match: SearchMatch) {
    const paint = () => paintSearchSelection(match)
    paint()
    options.scroll()?.afterLayout(paint)
    options.renderer.requestAnimationFrame(paint)
  }

  function paintSearchSelection(match: SearchMatch) {
    applySelection(
      renderContext,
      document(),
      { line: match.line, column: match.column },
      { line: match.line, column: match.column + match.length - 1 },
      false,
    )
  }

  function executeCommand(value: string) {
    const command = parseVimCommand(value)
    switch (command.type) {
      case "diff":
        options.actions.toggleDiff()
        break
      case "quit":
        options.actions.close()
        break
      case "next":
        moveFile(1)
        break
      case "prev":
        moveFile(-1)
        break
      case "source":
        if (command.mode === undefined) options.actions.openSource()
        else if (options.sourceModes().includes(command.mode)) options.actions.setSource(command.mode)
        else options.actions.notice(`Unknown source: ${command.mode}`)
        break
      case "base":
        if (command.ref === undefined) options.actions.openBase()
        else options.actions.setBase(command.ref)
        break
      case "tree":
        options.actions.toggleTree()
        break
      case "single":
        options.actions.toggleSingle()
        break
      case "theme":
        if (command.value === undefined || command.value === "next") options.actions.cycleTheme(1)
        else if (command.value === "prev") options.actions.cycleTheme(-1)
        else if (!options.actions.setTheme(command.value)) options.actions.notice(`Unknown theme: ${command.value}`)
        break
      case "mark":
        options.actions.markReviewed()
        break
      case "save":
        options.actions.openSave(command.name)
        break
      case "saved":
        options.actions.openSaved()
        break
      case "comment": {
        const active = preservedSelection ?? selection()
        preservedSelection = undefined
        if (active) {
          setCommentSelecting(false)
          options.actions.commentSelection(active)
        } else {
          enterCommentSelection()
        }
        break
      }
      case "export":
        options.actions.exportComments(command.path)
        break
      case "exportClipboard":
        options.actions.exportClipboard()
        break
      case "exportStdout":
        options.actions.exportStdout()
        break
      case "help":
        options.actions.openHelp()
        break
      case "noh":
        clearSelection(renderContext)
        break
      case "set":
        executeSet(command.option, command.value)
        break
      case "unknown":
        options.actions.notice(`Unknown command: ${command.input}`)
        break
    }
  }

  function executeSet(option: string, value: string | undefined) {
    const [name, inline] = option.split(/\s+/, 2)
    const target = name === "keymap" ? value ?? inline : undefined
    if (name === "keymap" || name === "vim" || name === "opencode") {
      const selected = name === "keymap" ? target : name
      if (selected === "vim" || selected === "opencode") {
        options.actions.setKeymap(selected)
        options.actions.notice(`Keymap: ${selected === "vim" ? "Vim" : "OpenCode"}`)
      } else {
        options.actions.notice("Usage: :set keymap=vim|opencode")
      }
      return
    }
    options.actions.notice(`Unknown option: ${name}`)
  }

  function setPending(value: string) {
    clearTimeout(pendingTimer)
    setPendingState(value)
    if (value !== "") {
      pendingTimer = setTimeout(() => setPendingState(""), 600)
    }
  }

  function clearPending() {
    clearTimeout(pendingTimer)
    setPendingState("")
  }

  function revealAndPaint() {
    if (!enabled || suspended || prompt()) return
    revealing = true
    const token = ++revealToken
    const current = cursor()
    const position = screenPosition(renderContext, document(), current.line, current.column)
    if (position) revealLine(renderContext, position.y)
    const finish = () => {
      paintCursor()
      if (token === revealToken) revealing = false
    }
    paintCursor()
    options.scroll()?.afterLayout(finish)
    options.renderer.requestAnimationFrame(finish)
  }

  function paintCursor() {
    if (!enabled || suspended || prompt()) return
    const current = cursor()
    showCursor(renderContext, screenPosition(renderContext, document(), current.line, current.column))
  }

  return {
    handleKey,
    prompt,
    status,
    cursorFileIndex,
    cursorLocation,
    selection,
    document,
    commentSelecting,
    moveCursorToScreen,
    moveCursorToFile,
    restoreCursor,
    setPromptValue,
    submitPrompt,
    cancelPrompt,
    activate,
    deactivate,
    suspend,
    resume,
    refresh,
    repaint,
  }
}

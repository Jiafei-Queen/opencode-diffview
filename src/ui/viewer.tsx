/** @jsxImportSource @opentui/solid */
import {
  BoxRenderable,
  MouseButton,
  TextAttributes,
  type InputRenderable,
  type MouseEvent,
  type ScrollBoxRenderable,
  type Selection,
} from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js"
import {
  SOURCE_LABELS,
  type Comment,
  type CommentAnchor,
  type DiffFile,
  type DiffMode,
  type DiffProvider,
  type SnapshotPort,
  type SnapshotSummary,
} from "../model"
import { defaultSnapshotName, formatBytes, formatTimestamp } from "../util/format"
import { filetype } from "../util/filetype"
import type { Keymap } from "./keymap"
import { createVimController, type VimController } from "./vim/controller"
import { VimPromptBar, vimStatusText } from "./vim/view"
import { COMMENT_BODY_KEY, commentLabel, commentPreview, formatComments, lineRange, parseCommentTemplate } from "../comment/format"
import { EXPORT_TARGETS, type ExportTarget } from "../comment/export"
import {
  anchorFromLines,
  anchorRange,
  cardCut,
  findExact,
  findOverlap,
  indicatorRows,
  sameAnchor,
} from "../comment/anchor"
import { CommentCard, type CommentInput } from "./comment-card"
import { applySelection, gutterLineAt, positionAt, selectionCursorRange, type VimSelection } from "./diff-document"
import type { PatchCardPlacement, PatchIndicators } from "./patch-diff"
import {
  allExpandedFileTreeDirectories,
  buildFileTree,
  fileTreeFileSelection,
  movePatchFileIndex,
  toggleFileTreeDirectory,
  type FileTreeRow,
} from "./file-tree"
import { tint } from "./color"
import type { ClipboardPort } from "./clipboard"
import { DiffViewerFileTree } from "./file-tree-view"
import { FilePath } from "./file-path"
import { DiffViewerImage, isDiffImageFile } from "./image"
import { PatchDiff, type PatchDiffRef } from "./patch-diff"
import { scrollLines, scrollWheel, wheelAcceleration } from "./scroll"
import { useSyntax, useTheme, useThemeControls } from "./theme"

const MIN_SPLIT_WIDTH = 100
const COMPACT_MAX_WIDTH = 87
const COMMENT_NEW_LINES_ONLY = "Comments can only be attached to lines in the new file."
// Low-alpha tints keep the patch header states subtle: several themes use the
// raw accent as their focused surface, which is too bright for a wide header.
const SELECTED_HEADER_TINT = 0.12
const HOVERED_HEADER_TINT = 0.05
const HOVERED_BUTTON_TINT = 0.08

type DialogState =
  | { type: "source" }
  | { type: "base" }
  | { type: "help" }
  | { type: "menu"; fileIndex: number }
  | { type: "image"; file: string; bytes: Uint8Array }
  | { type: "save" }
  | { type: "saved" }
  | { type: "delete"; id: string; name: string }
  | { type: "comments" }
  | { type: "export" }
  | { type: "exportFile" }
  | { type: "exit" }
  | { type: "commentDelete"; id: string }
  | { type: "commentMenu"; id: string }

type CommentCardState =
  | { type: "view"; id: string; anchor: CommentAnchor }
  | {
      type: "edit"
      id?: string
      anchor: CommentAnchor
      fields: Record<string, string>
      error?: string
    }

export type ViewerPreferences = {
  readonly keymap?: Keymap
  readonly tree?: boolean
  readonly single?: boolean
  readonly view?: "auto" | "split" | "unified"
  readonly scrollLines?: number
  readonly scrollWheel?: number
  readonly exportTarget?: ExportTarget
}

export type OpenSnapshot = {
  readonly id: string
  readonly name: string
  readonly reviewed?: readonly string[]
  readonly cwd?: string
  readonly source?: string
  readonly base?: string
  readonly detail?: string
  readonly comments?: readonly Comment[]
  readonly opened?: boolean
}

export function DiffViewer(props: {
  provider: DiffProvider
  preferences?: ViewerPreferences
  onPreferencesChange?: (value: ViewerPreferences) => void
  snapshots?: SnapshotPort
  workspace?: string
  snapshot?: OpenSnapshot
  clipboard?: ClipboardPort
  commentFormat?: string
  commentsClipboardOnExit?: boolean
  exportComments?: (path: string, markdown: string) => Promise<string>
  onCommentsExport?: (markdown: string) => void
  onStdoutExport?: (markdown: string) => void
  onClose: () => void
}) {
  const theme = useTheme()
  const syntax = useSyntax()
  const themeControls = useThemeControls()
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const [activeProvider, setActiveProvider] = createSignal<DiffProvider>(props.provider)
  const [mode, setMode] = createSignal<DiffMode>(props.provider.initialMode)
  const [base, setBase] = createSignal<string>()
  const [generation, setGeneration] = createSignal(0)
  const input = createMemo(() => ({ provider: activeProvider(), source: mode(), base: base(), generation: generation() }))
  const [diff] = createResource(input, async (value) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const result = await value.provider.diff({ source: value.source, base: value.base, signal: controller.signal })
    return { ...result, generation: value.generation }
  })
  const files = () => diff.loading || diff.error ? [] : (diff()?.files ?? [])
  const detail = () => diff.loading ? "Resolving diff…" : diff.error ? "Diff unavailable" : diff()?.detail
  const [dialog, setDialog] = createSignal<DialogState>()
  const [dialogIndex, setDialogIndex] = createSignal(0)
  const [query, setQuery] = createSignal("")
  const branchInput = () => dialog()?.type === "base" ? query() : false
  const [branches] = createResource(branchInput, async (search) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return activeProvider().branches?.(search, controller.signal) ?? []
  })
  const [keymap, setKeymap] = createSignal<Keymap>(props.preferences?.keymap ?? "opencode")
  let vimApi: VimController | undefined
  const [treeEnabled, setTreeEnabled] = createSignal(props.preferences?.tree ?? true)
  const [single, setSingle] = createSignal(props.preferences?.single ?? false)
  const [lineStep] = createSignal(scrollLines(props.preferences?.scrollLines))
  const [wheelSpeed] = createSignal(scrollWheel(props.preferences?.scrollWheel))
  const [viewOverride, setViewOverride] = createSignal<"split" | "unified">()
  const [expandedNodes, setExpandedNodes] = createSignal<ReadonlySet<number>>(new Set())
  const [selectedFile, setSelectedFile] = createSignal<number>()
  const [reviewed, setReviewed] = createSignal<ReadonlySet<string>>(new Set(props.snapshot?.reviewed ?? []))
  const [currentSaved, setCurrentSaved] = createSignal<OpenSnapshot | undefined>(props.snapshot)
  const [comments, setComments] = createSignal<readonly Comment[]>(props.snapshot?.comments ?? [])
  const [commentCard, setCommentCard] = createSignal<CommentCardState>()
  const [commentSelecting, setCommentSelecting] = createSignal(false)
  const [commentDrag, setCommentDrag] = createSignal<{ anchor: number; focus: number }>()
  const [exportPath, setExportPath] = createSignal("comments.md")
  const [exportError, setExportError] = createSignal<string>()
  const [exportTarget, setExportTarget] = createSignal<ExportTarget>(props.preferences?.exportTarget ?? "file")
  const commentInputs = new Map<string, CommentInput>()
  const commentTemplate = createMemo(() => parseCommentTemplate(props.commentFormat))
  let pendingAction: (() => void) | undefined
  let commentDragAnchor: number | undefined
  const [snapshotName, setSnapshotName] = createSignal("")
  const [saveError, setSaveError] = createSignal<string>()
  const [savedItems, setSavedItems] = createSignal<readonly SnapshotSummary[]>([])
  const [savedError, setSavedError] = createSignal<string>()
  const [savedLoading, setSavedLoading] = createSignal(false)
  const [notice, setNotice] = createSignal("")
  const [toast, setToast] = createSignal("")
  let restoreGeneration: number | undefined = props.snapshot === undefined ? undefined : 0
  let patchMouseDown: { x: number; y: number } | undefined
  let savedSignature: string | undefined
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  const fileTree = createMemo(() => buildFileTree(files()))
  const SAVED_ROWS = 8
  const savedWindow = createMemo(() => {
    const items = savedItems()
    const start = Math.max(0, Math.min(dialogIndex() - SAVED_ROWS + 1, items.length - SAVED_ROWS))
    return { start, items: items.slice(start, start + SAVED_ROWS) }
  })
  const compact = createMemo(() => dimensions().width <= COMPACT_MAX_WIDTH)
  const showTree = createMemo(() => !compact() && treeEnabled() && files().length > 0)
  const treeWidth = createMemo(() => Math.max(30, Math.min(40, Math.floor(dimensions().width / 4))))
  const inset = createMemo(() => compact() ? 0 : 2)
  const patchWidth = createMemo(() => dimensions().width - (showTree() ? treeWidth() : 0) - inset() * 2)
  const splitAvailable = createMemo(() => patchWidth() >= MIN_SPLIT_WIDTH)
  const view = createMemo(() => splitAvailable()
    ? viewOverride() ?? (props.preferences?.view === "unified" ? "unified" : "split")
    : "unified")
  const patchNodes = new Map<number, BoxRenderable>()
  const patchDiffs = new Map<number, PatchDiffRef>()
  let scroll: ScrollBoxRenderable | undefined
  const commentRenderContext = { renderer, scroll: () => scroll, patches: patchDiffs, view }
  // Reactive mirror of scroll.scrollTop so the tree highlight follows scrolling.
  const [scrollTop, setScrollTop] = createSignal(0, { equals: false })
  // Programmatic scrolls and layout reflows must not count as user scrolling.
  let navigating = false
  let reflowing = false
  let reflowTimer: ReturnType<typeof setTimeout> | undefined
  const fileIndexes = createMemo(() => files().map((_, index) => index))
  const visibleFiles = createMemo((): { file: DiffFile; fileIndex: number }[] => {
    const all = files().map((file, fileIndex) => ({ file, fileIndex }))
    if (!single()) return all
    const current = selectedFile() ?? currentFileIndex() ?? 0
    return all.filter((entry) => entry.fileIndex === current)
  })
  let lastG = false
  // View to restore when leaving single-file mode; the offset is only applied
  // while the single view has not scrolled since it was entered.
  let singleRestore: { fileIndex: number; offset: number; enteredScrollTop?: number } | undefined

  createEffect(() => {
    files()
    setExpandedNodes(allExpandedFileTreeDirectories(fileTree()))
    setSelectedFile(undefined)
    scroll?.scrollTo(0)
    // Re-evaluate the highlight after the new file nodes have been laid out;
    // requestAnimationFrame would run before layout and read stale positions.
    scroll?.afterLayout(() => setScrollTop(scroll?.scrollTop ?? 0))
    if (savedSignature !== undefined && currentSaved() && reviewSignature() !== savedSignature) {
      savedSignature = undefined
      setCurrentSaved(undefined)
    }
  })

  createEffect(() => {
    if (diff.error) return
    const result = diff()
    const target = restoreGeneration
    if (!result || target === undefined || result.generation !== target) return
    restoreGeneration = undefined
    const marked = reviewed()
    const index = Math.max(0, result.files.findIndex((file) => !marked.has(file.file)))
    setSelectedFile(index)
    renderer.requestAnimationFrame(() => scrollToFile(index))
  })

  // Review progress is only persisted after the review has been saved explicitly.
  let progressTimer: ReturnType<typeof setTimeout> | undefined
  let progressQueue: Promise<void> = Promise.resolve()
  createEffect(() => {
    const current = currentSaved()
    const names = reviewed()
    const port = props.snapshots
    if (!current || !port || port.writable === false) return
    clearTimeout(progressTimer)
    progressTimer = setTimeout(() => {
      progressQueue = progressQueue
        .then(() => port.updateProgress(current.id, [...names]))
        .catch(() => {})
    }, 150)
  })
  onCleanup(() => clearTimeout(progressTimer))
  onCleanup(() => clearTimeout(reflowTimer))
  onCleanup(() => clearTimeout(toastTimer))

  // Comments on an open saved review are written back like review progress.
  let commentsTimer: ReturnType<typeof setTimeout> | undefined
  let commentsQueue: Promise<void> = Promise.resolve()
  createEffect(() => {
    const current = currentSaved()
    const list = comments()
    const port = props.snapshots
    if (!current || !port || port.writable === false || !port.updateComments) return
    clearTimeout(commentsTimer)
    commentsTimer = setTimeout(() => {
      commentsQueue = commentsQueue
        .then(() => port.updateComments!(current.id, list))
        .catch(() => {})
    }, 150)
  })
  onCleanup(() => clearTimeout(commentsTimer))

  let warnedTemplate = false
  createEffect(() => {
    if (warnedTemplate || !commentTemplate().missingBody) return
    warnedTemplate = true
    showNotice("comment_format.md needs {{COMMENT}}; using the default template.")
  })

  function currentFileIndex(): number | undefined {
    const selected = selectedFile()
    if (selected !== undefined) return selected
    if (!scroll) return fileIndexes()[0]
    const top = scrollTop()
    return fileIndexes().findLast((fileIndex) => {
      const node = patchNodes.get(fileIndex)
      return node ? node.y - scroll!.content.y <= top + 1 : false
    }) ?? fileIndexes()[0]
  }

  // Marking a file reviewed removes it from the Vim document, so the cursor
  // moves to the next file. Keep the marked file selected until the cursor
  // moves again.
  const [pinnedReviewedFile, setPinnedReviewedFile] = createSignal<number>()
  let pinnedCursor: string | null | undefined

  function activeFileIndex(): number | undefined {
    const pinned = pinnedReviewedFile()
    if (pinned !== undefined) return pinned
    if (keymap() === "vim") {
      const fromCursor = vimApi?.cursorFileIndex()
      if (fromCursor !== undefined) return fromCursor
    }
    return currentFileIndex()
  }

  createEffect(() => {
    const pinned = pinnedReviewedFile()
    if (pinned === undefined) {
      pinnedCursor = undefined
      return
    }
    if (keymap() !== "vim") {
      setPinnedReviewedFile(undefined)
      pinnedCursor = undefined
      return
    }
    const location = vimApi?.cursorLocation()
    const key = location === undefined
      ? null
      : `${location.fileIndex}/${location.hunkIndex}/${location.lineIndex}/${location.column}`
    if (pinnedCursor === undefined) {
      pinnedCursor = key
      return
    }
    if (key !== pinnedCursor) {
      setPinnedReviewedFile(undefined)
      pinnedCursor = undefined
    }
  })

  // Selection is independent of scrolling: clicking a file in the patch pane
  // selects it even when it cannot reach the viewport top. Scrolling drops the
  // selection so the file at the viewport top becomes current again.
  function selectFile(fileIndex: number | undefined, moveCursor = true) {
    if (fileIndex === undefined) return
    setSelectedFile(fileIndex)
    const selection = fileTreeFileSelection(fileTree(), fileIndex)
    if (selection) {
      setExpandedNodes((current) => {
        let next: Set<number> | undefined
        for (const id of selection.expandedNodes) {
          if (current.has(id)) continue
          next ??= new Set(current)
          next.add(id)
        }
        return next ?? current
      })
    }
    if (moveCursor && keymap() === "vim") {
      renderer.requestAnimationFrame(() => vimApi?.moveCursorToFile(fileIndex))
    }
  }

  // Offset of the viewport from the file header, used to keep the scroll
  // position across layout changes such as toggling single-file mode.
  function fileScrollOffset(fileIndex: number): number {
    const node = patchNodes.get(fileIndex)
    if (!node || !scroll) return 0
    return scroll.scrollTop - (node.y - scroll.content.y - 1)
  }

  function scrollToFile(
    fileIndex: number | undefined,
    offset = 0,
    options: {
      moveCursor?: boolean
      after?: () => void
      afterLayout?: boolean
      preserveSelection?: boolean
    } = {},
  ) {
    if (fileIndex === undefined) return
    if (!options.preserveSelection) selectFile(fileIndex, options.moveCursor ?? true)
    const apply = () => {
      const node = patchNodes.get(fileIndex)
      if (node && scroll) {
        navigating = true
        try {
          scroll.scrollTo(Math.max(0, node.y - scroll.content.y - 1 + offset))
        } finally {
          navigating = false
        }
      }
      options.after?.()
    }
    if (options.afterLayout && scroll) scroll.afterLayout(apply)
    else renderer.requestAnimationFrame(apply)
  }

  // Collapsing a reviewed file reflows the content and can clamp the scroll
  // offset. Keep the selection through that layout instead of treating the
  // clamp as a user scroll.
  function keepSelectionThroughLayout() {
    reflowing = true
    clearTimeout(reflowTimer)
    reflowTimer = setTimeout(() => (reflowing = false), 250)
    scroll?.afterLayout(() => {
      reflowing = false
      clearTimeout(reflowTimer)
    })
  }

  // Scrolling by hand returns the viewer to "viewport top wins"; programmatic
  // navigation keeps its selection until the user scrolls.
  function clearSelection() {
    setSelectedFile(undefined)
  }

  function moveFile(offset: number) {
    scrollToFile(movePatchFileIndex(fileIndexes(), currentFileIndex(), offset))
  }

  function moveHunk(offset: number) {
    if (!scroll) return
    clearSelection()
    const nodes = visibleFiles().flatMap((entry) => [...(patchDiffs.get(entry.fileIndex)?.hunks() ?? [])])
      .filter((node) => !node.isDestroyed)
      .sort((left, right) => left.y - right.y)
    const positions = nodes.map((node) => node.y - scroll!.content.y)
    const current = scroll.scrollTop + 2
    const target = offset > 0
      ? positions.find((position) => position > current)
      : positions.findLast((position) => position < current - 1)
    if (target !== undefined) scroll.scrollTo(Math.max(0, target - 1))
  }

  function page(direction: number, divisor = 1) {
    clearSelection()
    if (scroll) scroll.scrollBy(direction * Math.max(1, Math.floor(scroll.viewport.height / divisor)))
  }

  function scrollByLines(direction: number) {
    clearSelection()
    if (scroll) scroll.scrollBy(direction * lineStep())
  }

  function toggleReviewed(fileIndex: number) {
    const file = files()[fileIndex]
    if (!file) return
    const wasReviewed = reviewed().has(file.file)
    keepSelectionThroughLayout()
    setReviewed((current) => {
      const next = new Set(current)
      if (wasReviewed) next.delete(file.file)
      else next.add(file.file)
      return next
    })
    if (!wasReviewed && commentCard()?.anchor.file === file.file) closeCommentCard()
    if (single() && !wasReviewed) {
      const next = movePatchFileIndex(fileIndexes(), fileIndex, 1)
      if (next !== fileIndex) scrollToFile(next)
      return
    }
    // Collapsing shrinks the content above the viewport; keep the file's
    // header at the top instead of jumping past the following files.
    if (!wasReviewed) {
      scrollToFile(fileIndex, 0, {
        afterLayout: true,
        preserveSelection: true,
        after: keymap() === "vim" ? () => setPinnedReviewedFile(fileIndex) : undefined,
      })
    } else if (keymap() === "vim") {
      setPinnedReviewedFile(undefined)
    }
  }

  function showNotice(text: string) {
    setNotice(text)
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => setNotice(""), 4000)
  }

  function showToast(text: string) {
    setToast(text)
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => setToast(""), 3000)
  }

  function copyText(text: string): Promise<boolean> {
    if (props.clipboard) return props.clipboard.write(text)
    try {
      return Promise.resolve(renderer.copyToClipboardOSC52(text))
    } catch {
      return Promise.resolve(false)
    }
  }

  function copySelection(selection: Selection) {
    if (keymap() !== "opencode") return
    if (commentSelecting()) return
    // A plain click creates an empty "cell" selection; only a real drag has text.
    if (selection.isStart && selection.behavior === "cell") return
    const text = selection.getSelectedText()
    if (text.length === 0) return
    void copyText(text)
      .then((copied) => showToast(copied ? "Copied to clipboard" : "Clipboard is unavailable."))
      .catch(() => showToast("Clipboard is unavailable."))
  }

  renderer.on("selection", copySelection)
  onCleanup(() => renderer.off("selection", copySelection))

  function exportMarkdown() {
    return formatComments(commentTemplate(), comments(), {
      source: sourceLabel(),
      base: base() ?? diff()?.base,
      detail: detail(),
      fileOrder: files().map((file) => file.file),
    })
  }

  function openCommentList() {
    if (comments().length === 0) {
      showNotice("No comments yet. Press C to add one.")
      return
    }
    setDialogIndex(0)
    setQuery("")
    setDialog({ type: "comments" })
  }

  function ensureComments() {
    if (comments().length > 0) return true
    showNotice("There are no comments to export.")
    return false
  }

  function rememberExportTarget(target: ExportTarget) {
    setExportTarget(target)
    props.onPreferencesChange?.({ exportTarget: target })
  }

  function openExport(path?: string) {
    if (!ensureComments()) return
    setExportError(undefined)
    if (path !== undefined) {
      rememberExportTarget("file")
      setExportPath(path)
      setDialog({ type: "exportFile" })
      return
    }
    setDialogIndex(EXPORT_TARGETS.indexOf(exportTarget()))
    setDialog({ type: "export" })
  }

  async function submitFileExport() {
    const port = props.exportComments
    if (!port) {
      setExportError("Export is unavailable.")
      return
    }
    try {
      const resolved = await port(exportPath().trim() || "comments.md", exportMarkdown())
      closeDialog()
      showNotice(`Exported to ${resolved}`)
      runPending()
    } catch (error) {
      setExportError(errorMessage(error))
    }
  }

  async function exportToClipboard() {
    if (!ensureComments()) return
    rememberExportTarget("clipboard")
    closeDialog()
    const copied = await copyText(exportMarkdown())
      .catch(() => false)
    showNotice(copied ? "Exported comments to the clipboard." : "Clipboard is unavailable.")
  }

  function exportToStdout() {
    if (!ensureComments()) return
    if (!props.onStdoutExport) {
      showNotice("stdout export is unavailable.")
      return
    }
    rememberExportTarget("stdout")
    closeDialog()
    props.onStdoutExport(exportMarkdown())
    flushSavedComments()
  }

  function flushSavedComments() {
    const current = currentSaved()
    const port = props.snapshots
    if (current && port?.updateComments && port.writable !== false) {
      clearTimeout(commentsTimer)
      void port.updateComments(current.id, comments()).catch(() => {}).finally(() => props.onClose())
      return
    }
    props.onClose()
  }

  function exportOptions() {
    return [
      {
        title: "File export",
        description: "Write Markdown in the workspace",
        select: () => {
          rememberExportTarget("file")
          setExportError(undefined)
          setDialog({ type: "exportFile" })
        },
      },
      {
        title: "Clipboard",
        description: "Copy Markdown to the system clipboard",
        select: () => void exportToClipboard(),
      },
      {
        title: "Stdout",
        description: "Print Markdown after closing",
        select: () => exportToStdout(),
      },
    ]
  }

  function runPending() {
    const action = pendingAction
    pendingAction = undefined
    action?.()
  }

  function requestClose() {
    if (comments().length > 0 && !currentSaved()) {
      pendingAction = finishClose
      setDialogIndex(0)
      setDialog({ type: "exit" })
      return
    }
    finishClose()
  }

  function finishClose(exportComments = true) {
    const markdown = comments().length > 0 ? exportMarkdown() : undefined
    if (markdown !== undefined && exportComments) props.onCommentsExport?.(markdown)
    const close = () => {
      if (markdown !== undefined && props.commentsClipboardOnExit) {
        void copyText(markdown).finally(() => props.onClose())
        return
      }
      props.onClose()
    }
    const current = currentSaved()
    const port = props.snapshots
    if (current && port?.updateComments && port.writable !== false) {
      // Flush the debounced write before the renderer goes away.
      clearTimeout(commentsTimer)
      void port.updateComments(current.id, comments()).catch(() => {}).finally(close)
      return
    }
    close()
  }

  function exitOptions() {
    return [
      {
        title: "Save review",
        description: "Store comments with the diff",
        select: () => {
          if (!props.snapshots || props.snapshots.writable === false) {
            showNotice("Saving is unavailable.")
            return
          }
          closeDialog()
          // Saving stores the review; it is not an export-on-exit.
          if (pendingAction === finishClose) pendingAction = () => finishClose(false)
          openSaveDialog()
        },
      },
      {
        title: "Export",
        description: "Write comments to a Markdown file",
        select: () => {
          closeDialog()
          openExport()
        },
      },
      {
        title: "Discard",
        description: "Drop the comments and continue",
        select: () => {
          setComments([])
          closeDialog()
          if (pendingAction) runPending()
          else finishClose()
        },
      },
      {
        title: "Cancel",
        description: "Keep editing",
        select: () => {
          pendingAction = undefined
          closeDialog()
        },
      },
    ]
  }

  function focusCommentFile(anchor: CommentAnchor) {
    const fileIndex = files().findIndex((file) => file.file === anchor.file)
    if (fileIndex === -1) {
      showNotice("The commented file is not in this diff.")
      return false
    }
    if (reviewed().has(anchor.file)) {
      setReviewed((current) => {
        const next = new Set(current)
        next.delete(anchor.file)
        return next
      })
      showNotice("Unmarked the reviewed file to show its comment.")
    }
    if (single() && activeFileIndex() !== fileIndex) scrollToFile(fileIndex)
    return true
  }

  function openCommentView(comment: Comment) {
    if (!focusCommentFile(comment.anchor)) return
    clearCommentSelection()
    commentInputs.clear()
    setCommentCard({ type: "view", id: comment.id, anchor: comment.anchor })
  }

  function openComment(anchor: CommentAnchor) {
    if (!focusCommentFile(anchor)) return
    clearCommentSelection()
    const exact = findExact(comments(), anchor)
    if (exact) {
      openCommentView(exact)
      return
    }
    const overlap = findOverlap(comments(), anchor)
    if (overlap) {
      showNotice("Comments cannot overlap; opened the existing comment.")
      openCommentView(overlap)
      return
    }
    commentInputs.clear()
    setCommentCard({ type: "edit", anchor, fields: { [COMMENT_BODY_KEY]: "" } })
  }

  function toggleCommentExpansion(comment: Comment) {
    const current = commentCard()
    if (current?.type === "edit" && current.id === comment.id) return
    if (current?.type === "view" && current.id === comment.id) {
      closeCommentCard()
      return
    }
    openCommentView(comment)
  }

  function editCommentCard() {
    const current = commentCard()
    if (!current || current.type === "edit") return
    const comment = comments().find((value) => value.id === current.id)
    if (!comment) {
      setCommentCard(undefined)
      return
    }
    commentInputs.clear()
    setCommentCard({ type: "edit", id: comment.id, anchor: comment.anchor, fields: { ...comment.fields } })
  }

  function closeCommentCard() {
    setCommentCard(undefined)
    commentInputs.clear()
  }

  function cycleCommentInput(direction: number) {
    const order = [...commentTemplate().fields, COMMENT_BODY_KEY]
    const current = order.findIndex((key) => commentInputs.get(key)?.focused)
    const next = ((current === -1 ? 0 : current + direction) % order.length + order.length) % order.length
    commentInputs.get(order[next]!)?.focus()
  }

  function updateCommentField(key: string, value: string) {
    setCommentCard((current) => current?.type === "edit"
      ? { ...current, fields: { ...current.fields, [key]: value }, error: undefined }
      : current)
  }

  function saveCommentCard() {
    const current = commentCard()
    if (!current || current.type !== "edit") return
    const now = new Date().toISOString()
    const fields = { ...current.fields }
    if (typeof fields[COMMENT_BODY_KEY] !== "string") fields[COMMENT_BODY_KEY] = ""
    if (current.id) {
      setComments((list) => list.map((comment) => comment.id === current.id
        ? { ...comment, fields, updatedAt: now }
        : comment))
      commentInputs.clear()
      setCommentCard({ type: "view", id: current.id, anchor: current.anchor })
    } else {
      const comment: Comment = {
        id: crypto.randomUUID(),
        anchor: current.anchor,
        fields,
        createdAt: now,
        updatedAt: now,
      }
      setComments((list) => [...list, comment])
      commentInputs.clear()
      // A new comment stays expanded until the user collapses it.
      setCommentCard({ type: "view", id: comment.id, anchor: comment.anchor })
    }
  }

  function deleteComment(id: string) {
    setComments((list) => list.filter((comment) => comment.id !== id))
    closeCommentCard()
  }

  function commentSelectionFromVim(selection: VimSelection) {
    const range = selectionCursorRange(selection)
    const anchor = anchorFromLines(vim.document(), visibleFiles(), range.start.line, range.end.line)
    if (!anchor) {
      showNotice(COMMENT_NEW_LINES_ONLY)
      return
    }
    openComment(anchor)
  }

  function clearCommentSelection() {
    setCommentSelecting(false)
    setCommentDrag(undefined)
    commentDragAnchor = undefined
    if (!renderer.isDestroyed) renderer.clearSelection()
  }

  function commentLineAt(x: number, y: number) {
    return positionAt(commentRenderContext, vim.document(), x, y)?.line
  }

  function commentAtLine(lineIndex: number | undefined) {
    if (lineIndex === undefined) return
    const line = vim.document().lines[lineIndex]
    if (!line) return
    const entry = visibleFiles().find((value) => value.fileIndex === line.fileIndex)
    if (!entry) return
    // Anchors use new-file line numbers, so removed-only rows never match.
    const value = line.newLine
    if (value === undefined) return
    return comments().find((comment) =>
      comment.anchor.file === entry.file.file
      && comment.anchor.hunkIndex === line.hunkIndex
      && comment.anchor.startLine <= value
      && value <= comment.anchor.endLine)
  }

  function commentAtScreen(x: number, y: number) {
    return commentAtLine(commentLineAt(x, y))
  }

  function commentMenuOptions(id: string) {
    const comment = comments().find((value) => value.id === id)
    return [
      {
        title: "Show comment",
        description: "Open the comment card",
        select: () => {
          closeDialog()
          if (comment) openCommentView(comment)
        },
      },
      {
        title: "Delete",
        description: "Remove this comment",
        select: () => {
          setDialogIndex(0)
          setDialog({ type: "commentDelete", id })
        },
      },
    ]
  }

  function startCommentDrag(x: number, y: number) {
    const line = commentLineAt(x, y)
    if (line === undefined) return
    commentDragAnchor = line
    setCommentDrag({ anchor: line, focus: line })
    paintCommentDrag()
  }

  function updateCommentDrag(x: number, y: number) {
    const line = commentLineAt(x, y)
    if (line === undefined || commentDragAnchor === undefined) return
    setCommentDrag({ anchor: commentDragAnchor, focus: line })
    paintCommentDrag()
  }

  function paintCommentDrag() {
    const drag = commentDrag()
    if (!drag) return
    const document = vim.document()
    const anchorLine = document.lines[drag.anchor]
    if (!anchorLine) return
    let focus = drag.focus
    const step = focus >= drag.anchor ? -1 : 1
    while (focus !== drag.anchor) {
      const line = document.lines[focus]
      if (line && line.fileIndex === anchorLine.fileIndex && line.hunkIndex === anchorLine.hunkIndex) break
      focus += step
    }
    const start = Math.min(drag.anchor, focus)
    const end = Math.max(drag.anchor, focus)
    // Unified layout can only draw one contiguous screen selection, so removed
    // rows would be highlighted too. Paint the new-file rows instead.
    if (view() === "unified") {
      if (!renderer.isDestroyed) renderer.clearSelection()
      return
    }
    applySelection(commentRenderContext, document,
      { line: start, column: 0 }, { line: end, column: 0 }, true)
  }

  function confirmCommentSelection() {
    const current = commentDrag()
    if (!current) {
      showNotice("Select one or more lines first.")
      return
    }
    const anchor = anchorFromLines(vim.document(), visibleFiles(), current.anchor, current.focus)
    clearCommentSelection()
    if (anchor) openComment(anchor)
    else showNotice(COMMENT_NEW_LINES_ONLY)
  }

  function startCommentMode() {
    closeDialog()
    closeCommentCard()
    setCommentSelecting(true)
    setCommentDrag(undefined)
    commentDragAnchor = undefined
    showNotice("Drag to select lines, then press Enter.")
  }

  function openSaveDialog(name?: string) {
    const port = props.snapshots
    if (!port) return
    if (port.writable === false) {
      showNotice("Saving disabled.")
      return
    }
    const saved = currentSaved()
    setSnapshotName(name ?? saved?.name ?? defaultSnapshotName(props.workspace ?? "", sourceLabel()))
    setSaveError(undefined)
    setDialogIndex(0)
    setQuery("")
    setDialog({ type: "save" })
  }

  async function submitSave() {
    const port = props.snapshots
    if (!port) return
    const currentFiles = files()
    if (currentFiles.length === 0) {
      setSaveError("There are no changes to save.")
      return
    }
    const current = currentSaved()
    const opened = current?.opened === true
    try {
      const saved = await port.save({
        id: current?.id,
        name: snapshotName(),
        cwd: opened ? current.cwd ?? props.workspace ?? "" : props.workspace ?? "",
        source: opened ? current.source ?? sourceLabel() : sourceLabel(),
        base: opened ? current.base : base() ?? diff()?.base,
        detail: opened ? current.detail : detail(),
        files: currentFiles,
        reviewed: [...reviewed()],
        comments: comments(),
      })
      setCurrentSaved({
        id: saved.id,
        name: saved.name,
        reviewed: [...reviewed()],
        cwd: saved.cwd,
        source: saved.source,
        base: saved.base,
        detail: saved.detail,
        opened: current?.opened,
      })
      savedSignature = reviewSignature()
      closeDialog()
      showNotice(`Saved “${saved.name}”`)
      if (pendingAction) runPending()
    } catch (error) {
      setSaveError(errorMessage(error))
    }
  }

  async function loadSavedReviews() {
    const port = props.snapshots
    if (!port) return
    setSavedLoading(true)
    setSavedError(undefined)
    try {
      setSavedItems(await port.list())
    } catch (error) {
      setSavedItems([])
      setSavedError(errorMessage(error))
    } finally {
      setSavedLoading(false)
    }
  }

  function openSavedReviews() {
    if (!props.snapshots) return
    setDialogIndex(0)
    setQuery("")
    setDialog({ type: "saved" })
    void loadSavedReviews()
  }

  async function openSaved(item: SnapshotSummary) {
    const port = props.snapshots
    if (!port) return
    try {
      const opened = await port.open(item.id)
      const next = generation() + 1
      setGeneration(next)
      restoreGeneration = next
      setActiveProvider(opened.provider)
      setMode(opened.provider.initialMode)
      setBase(undefined)
      setCurrentSaved({
        id: opened.summary.id,
        name: opened.summary.name,
        reviewed: opened.summary.reviewed,
        cwd: opened.summary.cwd,
        source: opened.summary.source,
        base: opened.summary.base,
        detail: opened.summary.detail,
        opened: true,
      })
      setReviewed(new Set(opened.summary.reviewed))
      setComments(opened.comments ?? [])
      savedSignature = `saved\u0000${opened.summary.id}`
      closeDialog()
      showNotice(`Opened “${opened.summary.name}”`)
    } catch (error) {
      setSavedError(errorMessage(error))
    }
  }

  async function deleteSaved(target: Extract<DialogState, { type: "delete" }>) {
    const port = props.snapshots
    if (!port) return
    try {
      await port.remove(target.id)
      closeDialog()
      showNotice(`Deleted “${target.name}”`)
      void loadSavedReviews()
    } catch (error) {
      setSavedError(errorMessage(error))
    }
  }

  function openDialog(state: DialogState) {
    closeCommentCard()
    setDialogIndex(0)
    setQuery("")
    setDialog(state)
  }

  function clickRow(row: FileTreeRow) {
    if (row.kind === "directory") {
      setExpandedNodes((current) => toggleFileTreeDirectory(fileTree(), current, row.id))
      return
    }
    if (row.fileIndex !== undefined) scrollToFile(row.fileIndex)
  }

  function openFileMenu(fileIndex: number, event: MouseEvent) {
    if (event.button !== MouseButton.RIGHT) return
    event.preventDefault()
    event.stopPropagation()
    openDialog({ type: "menu", fileIndex })
  }

  function sourceLabel() {
    return activeProvider().label ?? SOURCE_LABELS[mode()].label
  }

  function reviewSignature() {
    const current = currentSaved()
    if (current?.opened) return `saved\u0000${current.id}`
    return [mode(), base() ?? "", detail() ?? ""].join("\u0000")
  }

  function changeDiff(action: () => void) {
    const apply = () => {
      closeCommentCard()
      clearCommentSelection()
      setComments([])
      action()
    }
    if (comments().length > 0 && !currentSaved()) {
      pendingAction = apply
      setDialogIndex(0)
      setDialog({ type: "exit" })
      return
    }
    apply()
  }

  function selectSource(value: DiffMode) {
    changeDiff(() => {
      setMode(value)
      closeDialog()
    })
  }

  function selectBase(value: string) {
    changeDiff(() => {
      setBase(value)
      closeDialog()
    })
  }

  function sourceOptions() {
    return [
      ...activeProvider().modes.map((value) => ({
        title: SOURCE_LABELS[value].label,
        description: SOURCE_LABELS[value].description,
        select: () => selectSource(value),
      })),
      ...(activeProvider().branches ? [{
        title: "Base",
        description: diff.error ? "Unavailable" : diff()?.base ?? "Choose…",
        select: () => openDialog({ type: "base" }),
      }] : []),
    ]
  }

  function closeDialog() {
    setDialog(undefined)
  }

  function toggleDiff() {
    if (!splitAvailable()) {
      showNotice("Split view is unavailable at this width.")
      return
    }
    const next = view() === "split" ? "unified" : "split"
    setViewOverride(next)
    props.onPreferencesChange?.({ view: next })
  }

  function toggleTree() {
    if (compact()) {
      showNotice("The file tree is hidden at this width.")
      return
    }
    const next = !treeEnabled()
    setTreeEnabled(next)
    props.onPreferencesChange?.({ tree: next })
  }

  function toggleSingle() {
    const next = !single()
    // Capture the current file, its viewport offset and the Vim cursor before
    // the visible list changes; the scroll signal is not reliable mid-reflow.
    const fileIndex = activeFileIndex() ?? 0
    const cursor = keymap() === "vim" ? vimApi?.cursorLocation() : undefined
    const entered = next ? { fileIndex, offset: fileScrollOffset(fileIndex) } : singleRestore
    // Leaving restores the view from before entering unless the single view
    // was scrolled in the meantime.
    const offset = !next && entered?.fileIndex === fileIndex
      && entered.enteredScrollTop === scroll?.scrollTop
      ? entered.offset
      : fileScrollOffset(fileIndex)
    if (next) {
      singleRestore = entered
      setSelectedFile(fileIndex)
    } else {
      singleRestore = undefined
    }
    setSingle(next)
    props.onPreferencesChange?.({ single: next })
    // Wait for the reflowed file list to be laid out before restoring the view.
    renderer.requestAnimationFrame(() => scrollToFile(fileIndex, offset, {
      moveCursor: false,
      after: () => {
        if (cursor !== undefined) vimApi?.restoreCursor(cursor)
        if (next && entered !== undefined) entered.enteredScrollTop = scroll?.scrollTop
      },
    }))
  }

  function markCurrentFile() {
    const current = activeFileIndex()
    if (current !== undefined) toggleReviewed(current)
  }

  function openSourceDialog() {
    if (activeProvider().modes.length <= 1) {
      showNotice("Only one diff source is available.")
      return
    }
    openDialog({ type: "source" })
  }

  function openBaseDialog() {
    if (!activeProvider().branches) {
      showNotice("Base branches are unavailable.")
      return
    }
    openDialog({ type: "base" })
  }

  function openHelp() {
    openDialog({ type: "help" })
  }

  function changeKeymap(value: Keymap) {
    setKeymap(value)
    props.onPreferencesChange?.({ keymap: value })
  }

  const vim = createVimController({
    renderer,
    scroll: () => scroll,
    patches: patchDiffs,
    view,
    files: visibleFiles,
    reviewed,
    sourceModes: () => activeProvider().modes,
    actions: {
      close: requestClose,
      toggleDiff,
      toggleTree,
      toggleSingle,
      openSource: openSourceDialog,
      setSource: selectSource,
      openBase: openBaseDialog,
      setBase: selectBase,
      openSave: openSaveDialog,
      openSaved: openSavedReviews,
      openHelp,
      commentList: openCommentList,
      commentSelection: commentSelectionFromVim,
      exportComments: openExport,
      exportClipboard: () => void exportToClipboard(),
      exportStdout: exportToStdout,
      cycleTheme: (step) => themeControls.cycleTheme(step),
      setTheme: (name) => themeControls.setTheme(name),
      markReviewed: markCurrentFile,
      setKeymap: changeKeymap,
      copy: copyText,
      notice: showNotice,
    },
  })
  vimApi = vim

  const sortedComments = createMemo(() => {
    const order = files().map((file) => file.file)
    const rank = (file: string) => {
      const index = order.indexOf(file)
      return index === -1 ? order.length : index
    }
    return [...comments()].sort((left, right) =>
      rank(left.anchor.file) - rank(right.anchor.file)
      || left.anchor.startLine - right.anchor.startLine
      || left.anchor.endLine - right.anchor.endLine
      || left.createdAt.localeCompare(right.createdAt))
  })

  const activeCommentAnchor = createMemo(() => commentCard()?.anchor, undefined, {
    equals: (left, right) => left === undefined && right === undefined
      || (left !== undefined && right !== undefined && sameAnchor(left, right)),
  })

  const commentIndicators = createMemo(() => {
    const result = new Map<number, PatchIndicators>()
    const anchors = comments().map((comment) => comment.anchor)
    const active = activeCommentAnchor()
    if (active) anchors.push(active)
    if (anchors.length === 0) return result
    const document = vim.document()
    for (const entry of visibleFiles()) {
      const unified = entry.file.status === "modified" ? view() === "unified" : true
      const rows = new Map<number, number[]>()
      for (const anchor of anchors) {
        if (anchor.file !== entry.file.file) continue
        const indicator = indicatorRows(document, entry.fileIndex, anchor, unified)
        if (!indicator) continue
        const list = rows.get(indicator.hunkIndex) ?? []
        list.push(...indicator.rows)
        rows.set(indicator.hunkIndex, list)
      }
      if (rows.size === 0) continue
      for (const [hunkIndex, values] of rows) rows.set(hunkIndex, [...new Set(values)].sort((a, b) => a - b))
      result.set(entry.fileIndex, {
        gutter: theme.text.action.primary.base,
        content: tint(theme.diff.background.context, theme.text.action.primary.base, 0.14),
        rows,
      })
    }
    return result
  })

  /**
   * Highlight for an active comment selection in unified layout. Native
   * selection spans every row between its endpoints, which would include
   * removed lines; only context and added rows belong to the new file. Plain
   * VISUAL keeps the native selection so removed rows stay selectable.
   */
  const commentSelection = createMemo(() => {
    const result = new Map<number, PatchIndicators>()
    if (view() !== "unified") return result
    const range = (() => {
      if (keymap() === "vim") {
        if (!vim.commentSelecting()) return
        const selection = vim.selection()
        return selection ? selectionCursorRange(selection) : undefined
      }
      if (!commentSelecting()) return
      const drag = commentDrag()
      if (!drag) return
      return { start: { line: Math.min(drag.anchor, drag.focus) }, end: { line: Math.max(drag.anchor, drag.focus) } }
    })()
    if (!range) return result
    const document = vim.document()
    const first = document.lines[range.start.line]
    if (!first) return result
    const rows = new Map<number, number[]>()
    for (let index = range.start.line; index <= range.end.line; index++) {
      const line = document.lines[index]
      if (!line || line.fileIndex !== first.fileIndex || line.hunkIndex !== first.hunkIndex) break
      if (line.newLine === undefined) continue
      const list = rows.get(line.hunkIndex) ?? []
      list.push(line.row)
      rows.set(line.hunkIndex, list)
    }
    if (rows.size === 0) return result
    for (const [hunkIndex, values] of rows) rows.set(hunkIndex, [...new Set(values)].sort((a, b) => a - b))
    result.set(first.fileIndex, {
      gutter: theme.text.action.primary.selected,
      content: tint(theme.diff.background.context, theme.text.action.primary.selected, 0.4),
      rows,
    })
    return result
  })

  const cardPlacement = createMemo(() => {
    const current = commentCard()
    if (!current) return
    const entry = visibleFiles().find((value) => value.file.file === current.anchor.file)
    if (!entry) return
    const document = vim.document()
    const range = anchorRange(document, entry.fileIndex, current.anchor)
    if (!range) return
    const last = document.lines[range.last]
    if (!last) return
    return {
      fileIndex: entry.fileIndex,
      placement: {
        hunkIndex: last.hunkIndex,
        contentBefore: cardCut(document, last,
          entry.file.status === "modified" ? view() === "unified" : true),
        render: () => <ActiveCommentCard />,
      } as PatchCardPlacement,
    }
  }, undefined, {
    equals: (left, right) => left?.fileIndex === right?.fileIndex
      && left?.placement.hunkIndex === right?.placement.hunkIndex
      && left?.placement.contentBefore === right?.placement.contentBefore,
  })

  createEffect(() => {
    if (keymap() === "vim") untrack(() => vim.activate())
    else untrack(() => vim.deactivate())
  })

  createEffect(() => {
    if (dialog() || commentCard()) untrack(() => vim.suspend())
    else untrack(() => vim.resume())
  })

  createEffect(() => {
    dimensions()
    view()
    untrack(() => vim.refresh())
  })

  createEffect(() => {
    scrollTop()
    untrack(() => vim.repaint())
  })

  useKeyboard((event) => {
    const currentCard = commentCard()
    if (currentCard) {
      if (currentCard.type === "edit") {
        if (event.name === "escape") {
          event.preventDefault()
          closeCommentCard()
          return
        }
        if (event.name === "return" && (event.ctrl || event.option)) {
          event.preventDefault()
          saveCommentCard()
          return
        }
        if (event.name === "tab") {
          event.preventDefault()
          cycleCommentInput(event.shift ? -1 : 1)
          return
        }
        return
      }
      if (event.name === "escape") {
        event.preventDefault()
        closeCommentCard()
        return
      }
      if (event.name === "return") {
        event.preventDefault()
        editCommentCard()
        return
      }
      if (event.name === "down" || event.name === "j") {
        event.preventDefault()
        scrollByLines(1)
        return
      }
      if (event.name === "up" || event.name === "k") {
        event.preventDefault()
        scrollByLines(-1)
        return
      }
      if (event.name === "q" || (event.name === "c" && event.ctrl)) {
        event.preventDefault()
        closeCommentCard()
        requestClose()
        return
      }
      if ((event.name === "s" && (event.ctrl || event.shift)) || event.name === "S") {
        event.preventDefault()
        closeCommentCard()
        openSaveDialog()
        return
      }
      if (event.name === "e" && !event.ctrl && !event.meta && !event.option && !event.shift) {
        event.preventDefault()
        closeCommentCard()
        openExport()
        return
      }
      if (event.name === "c" && !event.ctrl && !event.meta && !event.option && !event.shift) {
        event.preventDefault()
        closeCommentCard()
        openCommentList()
        return
      }
      if (event.name === "?") {
        event.preventDefault()
        closeCommentCard()
        openHelp()
        return
      }
      // Viewing is non-modal: collapse so the next keystroke acts normally.
      closeCommentCard()
      return
    }
    if (commentSelecting()) {
      if (event.name === "escape") {
        event.preventDefault()
        clearCommentSelection()
        return
      }
      if (event.name === "return") {
        event.preventDefault()
        confirmCommentSelection()
        return
      }
      return
    }
    const currentDialog = dialog()
    if (currentDialog) {
      if (event.name === "escape" && currentDialog.type === "exportFile") {
        event.preventDefault()
        setDialogIndex(EXPORT_TARGETS.indexOf(exportTarget()))
        setDialog({ type: "export" })
        return
      }
      const textInput = currentDialog.type === "base" || currentDialog.type === "save"
        || currentDialog.type === "exportFile"
      if (event.name === "escape" || event.name === "q" && !textInput || (event.name === "c" && event.ctrl)) {
        event.preventDefault()
        if (currentDialog.type === "exit" || currentDialog.type === "save"
          || currentDialog.type === "export" || currentDialog.type === "exportFile") pendingAction = undefined
        closeDialog()
        return
      }
      if (currentDialog.type === "image") return
      if (currentDialog.type === "comments") {
        const items = sortedComments()
        if (event.name === "down" || event.name === "j") {
          event.preventDefault()
          setDialogIndex((index) => Math.min(Math.max(0, items.length - 1), index + 1))
          return
        }
        if (event.name === "up" || event.name === "k") {
          event.preventDefault()
          setDialogIndex((index) => Math.max(0, index - 1))
          return
        }
        if (event.name === "e" && !event.ctrl) {
          event.preventDefault()
          const item = items[dialogIndex()]
          if (item) {
            closeDialog()
            openCommentView(item)
            editCommentCard()
          }
          return
        }
        if (event.name === "d" && !event.ctrl) {
          event.preventDefault()
          const item = items[dialogIndex()]
          if (item) {
            setDialogIndex(0)
            setDialog({ type: "commentDelete", id: item.id })
          }
          return
        }
        if (event.name === "return") {
          event.preventDefault()
          const item = items[dialogIndex()]
          if (item) {
            closeDialog()
            openCommentView(item)
          }
        }
        return
      }
      if (currentDialog.type === "commentDelete") {
        if (event.name === "down" || event.name === "j" || event.name === "up" || event.name === "k") {
          event.preventDefault()
          setDialogIndex((index) => index === 0 ? 1 : 0)
          return
        }
        if (event.name === "return") {
          event.preventDefault()
          if (dialogIndex() === 0) {
            deleteComment(currentDialog.id)
            closeDialog()
          } else {
            closeDialog()
          }
        }
        return
      }
      if (currentDialog.type === "commentMenu") {
        const options = commentMenuOptions(currentDialog.id)
        if (event.name === "down" || event.name === "j") {
          event.preventDefault()
          setDialogIndex((index) => Math.min(options.length - 1, index + 1))
          return
        }
        if (event.name === "up" || event.name === "k") {
          event.preventDefault()
          setDialogIndex((index) => Math.max(0, index - 1))
          return
        }
        if (event.name === "return") {
          event.preventDefault()
          options[dialogIndex()]?.select()
        }
        return
      }
      if (currentDialog.type === "export") {
        const options = exportOptions()
        if (event.name === "down" || event.name === "j") {
          event.preventDefault()
          setDialogIndex((index) => Math.min(options.length - 1, index + 1))
          return
        }
        if (event.name === "up" || event.name === "k") {
          event.preventDefault()
          setDialogIndex((index) => Math.max(0, index - 1))
          return
        }
        if (event.name === "return") {
          event.preventDefault()
          options[dialogIndex()]?.select()
        }
        return
      }
      if (currentDialog.type === "exportFile") {
        if (event.name === "return") {
          event.preventDefault()
          void submitFileExport()
        }
        return
      }
      if (currentDialog.type === "exit") {
        const options = exitOptions()
        if (event.name === "down" || event.name === "j") {
          event.preventDefault()
          setDialogIndex((index) => Math.min(options.length - 1, index + 1))
          return
        }
        if (event.name === "up" || event.name === "k") {
          event.preventDefault()
          setDialogIndex((index) => Math.max(0, index - 1))
          return
        }
        if (event.name === "return") {
          event.preventDefault()
          options[dialogIndex()]?.select()
        }
        return
      }
      if (currentDialog.type === "help") {
        if (event.name === "return" || event.name === "?") {
          event.preventDefault()
          closeDialog()
        }
        return
      }
      if (currentDialog.type === "save") {
        if (event.name === "return") {
          event.preventDefault()
          void submitSave()
        }
        return
      }
      if (currentDialog.type === "delete") {
        if (event.name === "down" || event.name === "j" || event.name === "up" || event.name === "k") {
          event.preventDefault()
          setDialogIndex((index) => index === 0 ? 1 : 0)
          return
        }
        if (event.name === "return") {
          event.preventDefault()
          if (dialogIndex() === 0) void deleteSaved(currentDialog)
          else closeDialog()
        }
        return
      }
      if (currentDialog.type === "saved") {
        const items = savedItems()
        if (event.name === "down" || event.name === "j") {
          event.preventDefault()
          setDialogIndex((index) => Math.min(Math.max(0, items.length - 1), index + 1))
          return
        }
        if (event.name === "up" || event.name === "k") {
          event.preventDefault()
          setDialogIndex((index) => Math.max(0, index - 1))
          return
        }
        if (event.name === "d" && !event.ctrl) {
          event.preventDefault()
          if (props.snapshots?.writable === false) {
            showNotice("Saving disabled.")
            return
          }
          const item = items[dialogIndex()]
          if (item) {
            setDialogIndex(0)
            setDialog({ type: "delete", id: item.id, name: item.name })
          }
          return
        }
        if (event.name === "return") {
          event.preventDefault()
          const item = items[dialogIndex()]
          if (item) void openSaved(item)
        }
        return
      }
      const count = currentDialog.type === "source" ? sourceOptions().length
        : currentDialog.type === "base" ? (branches()?.length ?? 0)
          : 2
      if (event.name === "down" || event.name === "j") {
        event.preventDefault()
        setDialogIndex((index) => Math.min(Math.max(0, count - 1), index + 1))
        return
      }
      if (event.name === "up" || event.name === "k") {
        event.preventDefault()
        setDialogIndex((index) => Math.max(0, index - 1))
        return
      }
      if (event.name === "return") {
        event.preventDefault()
        if (currentDialog.type === "source") sourceOptions()[dialogIndex()]?.select()
        if (currentDialog.type === "base") {
          const value = branches()?.[dialogIndex()]
          if (value) {
            setBase(value)
            closeDialog()
          }
        }
        if (currentDialog.type === "menu") {
          if (dialogIndex() === 0) toggleReviewed(currentDialog.fileIndex)
          closeDialog()
        }
        return
      }
      if (currentDialog.type === "base") return
      if (currentDialog.type === "source" || currentDialog.type === "menu") return
    }
    if (keymap() === "vim") {
      if (event.name === "c" && event.ctrl) {
        event.preventDefault()
        requestClose()
        return
      }
      const result = vim.handleKey(event)
      if (result === "handled") event.preventDefault()
      return
    }
    if (event.name === "C" || (event.name === "c" && event.shift)) {
      event.preventDefault()
      startCommentMode()
      return
    }
    if (event.name === "c" && !event.ctrl && !event.meta && !event.option) {
      event.preventDefault()
      openCommentList()
      return
    }
    if (event.name === "e" && !event.ctrl && !event.meta && !event.option) {
      event.preventDefault()
      openExport()
      return
    }
    if (event.name === "s" && (event.ctrl || event.shift)) {
      event.preventDefault()
      openSaveDialog()
      return
    }
    if (event.name === "r" && !event.ctrl && !event.meta && !event.option) {
      event.preventDefault()
      openSavedReviews()
      return
    }
    if (event.name === "t" && !event.ctrl && !event.meta && !event.option) {
      event.preventDefault()
      themeControls.cycleTheme(event.shift ? -1 : 1)
      return
    }
    if (event.name === "escape" || event.name === "q" || (event.name === "c" && event.ctrl)) {
      event.preventDefault()
      requestClose()
      return
    }
    if (event.name === "down" || event.name === "j") {
      event.preventDefault()
      scrollByLines(1)
      return
    }
    if (event.name === "up" || event.name === "k") {
      event.preventDefault()
      scrollByLines(-1)
      return
    }
    if (event.name === "pagedown" || (event.name === "f" && event.ctrl)) {
      event.preventDefault()
      page(1)
      return
    }
    if (event.name === "pageup" || (event.name === "b" && event.ctrl)) {
      event.preventDefault()
      page(-1)
      return
    }
    if (event.name === "d" && event.ctrl) {
      event.preventDefault()
      page(1, 2)
      return
    }
    if (event.name === "u" && event.ctrl) {
      event.preventDefault()
      page(-1, 2)
      return
    }
    if (event.name === "home" || event.name === "g" && !event.shift) {
      event.preventDefault()
      if (event.name === "home" || lastG) {
        clearSelection()
        scroll?.scrollTo(0)
        lastG = false
      } else {
        lastG = true
        setTimeout(() => (lastG = false), 600)
      }
      return
    }
    lastG = false
    if (event.name === "end" || event.name === "g" && event.shift) {
      event.preventDefault()
      clearSelection()
      if (scroll) scroll.scrollTo(scroll.scrollHeight)
      return
    }
    if (event.name === "]") {
      event.preventDefault()
      moveHunk(1)
      return
    }
    if (event.name === "[") {
      event.preventDefault()
      moveHunk(-1)
      return
    }
    if (event.name === "n" || event.name === "down" && event.meta) {
      event.preventDefault()
      moveFile(1)
      return
    }
    if (event.name === "p" || event.name === "up" && event.meta) {
      event.preventDefault()
      moveFile(-1)
      return
    }
    if (event.name === "b" && !compact()) {
      event.preventDefault()
      toggleTree()
      return
    }
    if (event.name === "s") {
      event.preventDefault()
      toggleSingle()
      return
    }
    if (event.name === "d" && activeProvider().modes.length > 1) {
      event.preventDefault()
      openSourceDialog()
      return
    }
    if (event.name === "v" && splitAvailable()) {
      event.preventDefault()
      toggleDiff()
      return
    }
    if (event.name === "m") {
      event.preventDefault()
      markCurrentFile()
      return
    }
    if (event.name === "?" || event.name === "/" && event.shift) {
      event.preventDefault()
      openHelp()
    }
  })

  function ActiveCommentCard() {
    const view = () => {
      const card = commentCard()
      return card?.type === "view" ? card : undefined
    }
    const edit = () => {
      const card = commentCard()
      return card?.type === "edit" ? card : undefined
    }
    return <>
      <Show when={view()}>{(current) =>
        <CommentCard mode="view" fields={commentTemplate().fields}
          values={comments().find((comment) => comment.id === current().id)?.fields ?? {}}
          label={`${current().anchor.file}:L${lineRange(current().anchor.startLine, current().anchor.endLine)}`}
          existing={false}
          onChange={updateCommentField} onSave={saveCommentCard}
          onDelete={() => {}} onCancel={closeCommentCard}
          onEdit={editCommentCard} onClose={closeCommentCard} />}
      </Show>
      <Show when={edit()}>{(current) =>
        <CommentCard mode="edit" fields={commentTemplate().fields}
          values={current().fields}
          label={`${current().anchor.file}:L${lineRange(current().anchor.startLine, current().anchor.endLine)}`}
          existing={current().id !== undefined}
          error={current().error}
          registerInput={(key, element) => commentInputs.set(key, element)}
          onChange={updateCommentField} onSave={saveCommentCard}
          onDelete={() => {
            const card = current()
            if (card.id) deleteComment(card.id)
          }}
          onCancel={closeCommentCard} onEdit={editCommentCard} onClose={closeCommentCard} />}
      </Show>
    </>
  }

  function Help() {
    return <text id="diff-help-shortcut" fg={theme.text.muted} selectable={false} wrapMode="none"
      onMouseUp={(event) => {
        if (event.button !== MouseButton.LEFT) return
        event.stopPropagation()
        openHelp()
      }}>{keymap() === "vim" ? ":help" : "? help"}</text>
  }

  function footerLabel() {
    const singleLabel = single() ? "Single" : ""
    const commentCount = comments().length > 0
      ? `${comments().length} comment${comments().length === 1 ? "" : "s"}`
      : ""
    if (keymap() !== "vim") {
      return [singleLabel, commentCount, notice() || themeControls.label()].filter(Boolean).join("  ")
    }
    return [vimStatusText(vim.status()), singleLabel, commentCount, notice() || themeControls.label()]
      .filter(Boolean).join("  ")
  }

  function helpRows(): [string, string][] {
    if (keymap() === "vim") return [
      ["h/j/k/l, arrows", "Move cursor"], ["0/^/$", "Line start/end"],
      ["gg/G, Home/End", "Start/end"], ["ctrl+d/u, ctrl+f/b", "Half/full page"],
      ["[/] · }/{", "Previous/next hunk · file"], ["v / V", "Visual character / line"],
      ["y / yy", "Copy selection / line"], ["/ · ?", "Search forward / backward"],
      ["n / N", "Next / previous match"], [":", "Command mode"],
      [":diff", "Split/unified"], ["b/s/d", "Tree/single/source"],
      ["t/T · m · r", "Theme · mark · saved reviews"], ["ctrl+s / S", "Save review"],
      ["C · :comment", "Comment selection"], ["c (VISUAL) · c", "Create comment · comment list"],
      ["e", "Export (file / clipboard / stdout)"], ["q / :q", "Close"],
      [":export-clipboard", "Copy comments to clipboard"],
      [":export-stdout", "Print comments and close"],
      ["Esc", "Cancel pending or VISUAL"], [":help", "This help"],
      ["click", "Select file (diff) · mark (header)"],
    ]
    return [
      ["j/k, ↓/↑", "Scroll"], ["PgUp/PgDn, ctrl+b/f", "Page"], ["ctrl+u/d", "Half page"],
      ["gg/G, Home/End", "Start/end"], ["[/]", "Previous/next hunk"], ["n/p", "Previous/next file"],
      ["b", "Toggle file tree"], ["s", "Single file"], ["v", "Split/unified"], ["d", "Diff source"],
      ["m", "Mark reviewed"], ["ctrl+s / S", "Save review"], ["r", "Saved reviews"],
      ["C / c", "Comment selection / list"], ["e", "Export comments"],
      ["t / T", "Next/previous theme"], ["q/Esc", "Close"],
      ["drag", "Copy selected text"], ["click", "Select file (diff) · mark (header)"],
    ]
  }

  const footer = (
    <box flexDirection="row" gap={1} width="100%">
      <text fg={theme.text.muted} wrapMode="none" truncate flexGrow={1}>{footerLabel()}</text>
      <Help />
    </box>
  )

  return (
    <box width="100%" height="100%" backgroundColor={theme.background.base}>
      <Show when={!showTree()}>
        <box id="diff-source-header" paddingLeft={2} paddingRight={1} height={1} flexShrink={0}
          flexDirection="row" gap={1}>
          <box flexDirection="row" flexGrow={1} minWidth={0} onMouseUp={() => openDialog({ type: "source" })}>
            <text fg={theme.text.action.secondary.base} attributes={TextAttributes.BOLD} wrapMode="none">
              {sourceLabel()}
            </text>
            <Show when={detail()}><text fg={theme.text.muted} wrapMode="none" truncate>{` · ${detail()}`}</text></Show>
          </box>
          <text fg={theme.text.muted}>{files().filter((file) => reviewed().has(file.file)).length}/{files().length} reviewed</text>
        </box>
      </Show>
      <box flexGrow={1} minHeight={0}>
        <Switch>
          <Match when={diff.loading}><CenteredText text="Loading diff…" /></Match>
          <Match when={diff.error}><CenteredText text={errorMessage(diff.error)} error /></Match>
          <Match when={files().length === 0}><CenteredText text="No changes to show" /></Match>
          <Match when={files().length > 0}>
            <box flexDirection="row" flexGrow={1} minHeight={0}>
              <Show when={showTree()}>
                <DiffViewerFileTree files={files()} loading={diff.loading} error={diff.error} width={treeWidth()}
                  selectedFileIndex={activeFileIndex()} reviewedFileNames={reviewed()}
                  expandedNodes={expandedNodes()} onRowClick={clickRow} onFileContextMenu={openFileMenu}
                  source={sourceLabel()} sourceDetail={detail()}
                  onSwitchSource={activeProvider().modes.length > 1 ? () => openDialog({ type: "source" }) : undefined}
                  footer={keymap() === "vim" ? undefined : footer} />
              </Show>
              <box flexGrow={1} minWidth={0} minHeight={0}>
                <box height={1} flexShrink={0} marginLeft={inset()} marginRight={inset()}
                  backgroundColor={theme.diff.background.context} />
                <scrollbox id="diff-patches" ref={(element: ScrollBoxRenderable) => {
                  scroll = element
                  element.scrollAcceleration = wheelAcceleration(wheelSpeed)
                  element.verticalScrollBar.onChange = (position) => {
                    setScrollTop(position)
                    if (!navigating && !reflowing) setSelectedFile(undefined)
                  }
                  element.onMouseScroll = () => clearSelection()
                  element.afterLayout(() => setScrollTop(element.scrollTop))
                }}
                  flexGrow={1} minHeight={0}
                  verticalScrollbarOptions={{
                    trackOptions: {
                      foregroundColor: theme.scrollbar.base,
                      backgroundColor: theme.diff.background.context,
                    },
                  }}
                  horizontalScrollbarOptions={{ visible: false }}>
                  <For each={visibleFiles()}>{(entry, index) => {
                    const isReviewed = () => reviewed().has(entry.file.file)
                    const [hovered, setHovered] = createSignal(false)
                    const [markHovered, setMarkHovered] = createSignal(false)
                    const background = () => isReviewed() ? theme.background.raised.high : theme.diff.background.context
                    const selected = () => activeFileIndex() === entry.fileIndex
                    // Selection and hover are low-alpha tints over the header's
                    // own surface: theme focused/accent colors can be very bright.
                    const headerBackground = () => selected()
                      ? tint(background(), theme.text.action.primary.selected, SELECTED_HEADER_TINT)
                      : hovered() ? tint(background(), theme.text.base, HOVERED_HEADER_TINT) : background()
                    const basenameFg = () => selected() || hovered() ? theme.text.base
                      : isReviewed() ? theme.text.muted : theme.text.base
                    const image = () => isDiffImageFile(entry.file.file)
                    return (
                      <box ref={(node: BoxRenderable) => {
                        patchNodes.set(entry.fileIndex, node)
                        onCleanup(() => patchNodes.delete(entry.fileIndex))
                      }} onMouseOver={() => setHovered(true)} onMouseOut={() => setHovered(false)}
                        onMouseDown={(event) => {
                          if (event.button === MouseButton.RIGHT) {
                            const line = commentLineAt(event.x, event.y)
                              ?? gutterLineAt(commentRenderContext, vim.document(), event.x, event.y)
                            const comment = commentAtLine(line)
                            if (!comment) return
                            event.preventDefault()
                            event.stopPropagation()
                            setDialogIndex(0)
                            setDialog({ type: "commentMenu", id: comment.id })
                            return
                          }
                          if (event.button !== MouseButton.LEFT) return
                          if (commentSelecting() && keymap() === "opencode") {
                            event.stopPropagation()
                            startCommentDrag(event.x, event.y)
                            return
                          }
                          patchMouseDown = { x: event.x, y: event.y }
                        }}
                        onMouseDrag={(event) => {
                          if (!commentSelecting() || keymap() !== "opencode") return
                          event.stopPropagation()
                          updateCommentDrag(event.x, event.y)
                        }}
                        onMouseUp={(event) => {
                          if (event.button !== MouseButton.LEFT) return
                          event.stopPropagation()
                          if (commentSelecting() && keymap() === "opencode") {
                            updateCommentDrag(event.x, event.y)
                            return
                          }
                          const start = patchMouseDown
                          patchMouseDown = undefined
                          const dragged = start
                            ? Math.abs(event.x - start.x) > 1 || Math.abs(event.y - start.y) > 1
                            : event.isDragging === true
                          if (!dragged) {
                            const gutterLine = gutterLineAt(commentRenderContext, vim.document(), event.x, event.y)
                            const gutterComment = commentAtLine(gutterLine)
                            if (gutterComment) {
                              toggleCommentExpansion(gutterComment)
                              return
                            }
                            const comment = commentAtScreen(event.x, event.y)
                            if (comment) {
                              const current = commentCard()
                              if (current?.type === "edit" && current.id === comment.id) return
                              if (!(current?.type === "view" && current.id === comment.id)) {
                                openCommentView(comment)
                                return
                              }
                            }
                          }
                          if (keymap() === "vim") {
                            if (dragged) return
                            if (vimApi?.moveCursorToScreen(event.x, event.y)) return
                          }
                          selectFile(entry.fileIndex)
                        }}>
                        <Show when={index() > 0}><box height={1} backgroundColor={theme.background.base} /></Show>
                        <box backgroundColor={background()} marginLeft={inset()} marginRight={inset()}>
                          <box height={1} flexShrink={0} backgroundColor={theme.diff.background.context} />
                          <box id={`diff-file-header-${entry.fileIndex}`} flexDirection="row" gap={1} flexShrink={0}
                            height={2} backgroundColor={headerBackground()} paddingLeft={compact() ? 2 : 1}
                            paddingRight={1} paddingBottom={1} onMouseDown={(event) => openFileMenu(entry.fileIndex, event)}>
                            <box flexGrow={1} minWidth={0}>
                              <FilePath value={entry.file.file} maxWidth={Math.max(1, patchWidth() - 26)}
                                fg={theme.text.muted} basenameFg={basenameFg()} basenameBold={selected()} />
                            </box>
                            <Show when={isReviewed()}><text fg={theme.text.muted}>✓</text></Show>
                            <Show when={!image()} fallback={<text fg={theme.text.muted}>Image</text>}>
                              <text fg={isReviewed() ? theme.text.muted : theme.diff.text.added}>+{entry.file.additions}</text>
                              <text fg={isReviewed() ? theme.text.muted : theme.diff.text.removed}>-{entry.file.deletions}</text>
                            </Show>
                            <box id={`diff-mark-${entry.fileIndex}`} height={1} flexShrink={0}
                              paddingLeft={1} paddingRight={1}
                              backgroundColor={markHovered() ? tint(headerBackground(), theme.text.base, HOVERED_BUTTON_TINT) : undefined}
                              onMouseOver={() => setMarkHovered(true)} onMouseOut={() => setMarkHovered(false)}
                              onMouseDown={(event) => event.stopPropagation()}
                              onMouseUp={(event) => {
                                if (event.button !== MouseButton.LEFT) return
                                event.stopPropagation()
                                toggleReviewed(entry.fileIndex)
                              }}>
                              <text fg={markHovered() ? theme.text.base : theme.text.muted} selectable={false}>
                                {isReviewed() ? "unmark" : "mark"}
                              </text>
                            </box>
                          </box>
                          <Show when={!isReviewed()}>
                            <Switch fallback={
                              <box paddingLeft={compact() ? 2 : 1} paddingRight={1} paddingBottom={1}>
                                <text fg={theme.text.muted}>
                                  {mode() === "committed" && image()
                                    ? "Committed image preview unavailable. The working-tree image is not shown."
                                    : entry.file.status === "deleted" && image()
                                      ? "Deleted image. The previous revision is not available for preview."
                                      : "No patch available for this file."}
                                </text>
                              </box>
                            }>
                              <Match when={mode() !== "committed" && entry.file.status !== "deleted" && image() && activeProvider().loadImage}>
                                {(load) => <DiffViewerImage file={entry.file.file} load={load()}
                                  onEnlarge={(bytes) => openDialog({ type: "image", file: entry.file.file, bytes })} />}
                              </Match>
                              <Match when={!(mode() === "committed" && image()) && entry.file.patch}>
                                {(patch) => <PatchDiff ref={(component) => {
                                  patchDiffs.set(entry.fileIndex, component)
                                  onCleanup(() => patchDiffs.delete(entry.fileIndex))
                                }} diff={patch()} scroll={() => scroll} hunkFg={theme.diff.text.hunkHeader}
                                  card={cardPlacement()?.fileIndex === entry.fileIndex
                                    ? cardPlacement()?.placement : undefined}
                                  indicators={commentIndicators().get(entry.fileIndex)}
                                  selection={commentSelection().get(entry.fileIndex)}
                                  view={entry.file.status === "modified" ? view() : "unified"}
                                  filetype={filetype(entry.file.file)} syntaxStyle={syntax()} showLineNumbers
                                  selectionBg={tint(theme.diff.background.context, theme.text.action.primary.selected, 0.4)}
                                  gutterPadding={compact() ? 1 : 0} width="100%" wrapMode="char" fg={theme.text.base}
                                  addedBg={theme.diff.background.added} removedBg={theme.diff.background.removed}
                                  contextBg={theme.diff.background.context} addedSignColor={theme.diff.highlight.added}
                                  removedSignColor={theme.diff.highlight.removed} lineNumberFg={theme.diff.lineNumber.text}
                                  lineNumberBg={theme.diff.background.context}
                                  addedLineNumberBg={theme.diff.lineNumber.background.added}
                                  removedLineNumberBg={theme.diff.lineNumber.background.removed} />}
                              </Match>
                            </Switch>
                          </Show>
                        </box>
                      </box>
                    )
                  }}</For>
                </scrollbox>
              </box>
            </box>
          </Match>
        </Switch>
      </box>
      <Show when={keymap() === "vim"}>
        <box height={1} flexShrink={0} flexDirection="row" gap={1} paddingLeft={2} paddingRight={1}>
          <text fg={theme.text.muted} flexGrow={1} wrapMode="none" truncate>{footerLabel()}</text>
          <Help />
        </box>
      </Show>
      <Show when={vim.prompt()}>{(prompt) =>
        <VimPromptBar prompt={prompt()} onChange={vim.setPromptValue} />
      }</Show>
      <Show when={keymap() !== "vim" && (compact() || !showTree())}>
        <box height={1} flexShrink={0} flexDirection="row" gap={1} paddingLeft={2} paddingRight={1}>
          <text fg={theme.text.muted} flexGrow={1} wrapMode="none" truncate>
            {`q close · ${themeControls.label()}`}
          </text>
          <Help />
        </box>
      </Show>
      <Show when={toast()}>{(message) =>
        <box position="absolute" top={1} right={2} zIndex={2000}
          maxWidth={Math.max(1, Math.min(60, dimensions().width - 6))}
          border={["left", "right"]} borderColor={theme.text.feedback.info.base}
          backgroundColor={theme.background.raised.high}
          paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1}>
          <text fg={theme.text.base} wrapMode="word">{message()}</text>
        </box>
      }</Show>
      <Show when={dialog()}>{(state) => <>
        <Show when={state().type === "source"}>
          <Picker title="Diff source" options={sourceOptions()} index={dialogIndex()}
            onSelect={(index) => setDialogIndex(index)} />
        </Show>
        <Show when={state().type === "base"}>
          <DialogFrame title="Base branch" width={72}>
            <input placeholder="Search local and remote branches" value={query()} onInput={(value) => {
              setQuery(value)
              setDialogIndex(0)
            }}
              ref={(element: InputRenderable) => queueMicrotask(() => element.focus())}
              focusedTextColor={theme.text.base} focusedBackgroundColor={theme.background.raised.base}
              placeholderColor={theme.text.muted} cursorColor={theme.text.base} />
            <box height={1} />
            <Show when={!branches.loading} fallback={<text fg={theme.text.muted}>Loading branches…</text>}>
              <Show when={!branches.error} fallback={<text fg={theme.text.feedback.error.base}>Could not load branches</text>}>
              <Show when={(branches()?.length ?? 0) > 0} fallback={<text fg={theme.text.muted}>No branches found</text>}>
                <For each={branches()}>{(branch, index) => <PickerRow title={branch}
                  selected={dialogIndex() === index()} onMouseUp={() => setDialogIndex(index())} />}</For>
              </Show>
              </Show>
            </Show>
            <text fg={theme.text.muted}>enter select · esc close</text>
          </DialogFrame>
        </Show>
        <Show when={state().type === "help"}>
          <DialogFrame title={keymap() === "vim" ? "Vim shortcuts" : "Diff shortcuts"}
            width={keymap() === "vim" ? 76 : 68} gap={0}>
            <For each={helpRows()}>{([key, label]) => <box flexDirection="row"><text width={24} fg={theme.text.base}>{key}</text>
              <text fg={theme.text.muted}>{label}</text></box>}</For>
          </DialogFrame>
        </Show>
        <Show when={state().type === "comments"}>
          <DialogFrame title="Comments" width={88}>
            <For each={sortedComments()}>{(comment, index) => {
              const selected = () => dialogIndex() === index()
              return (
                <box flexDirection="row" gap={1} height={1}
                  backgroundColor={selected() ? theme.background.action.primary.focused : undefined}
                  onMouseUp={(event) => {
                    if (event.button !== MouseButton.LEFT) return
                    event.stopPropagation()
                    setDialogIndex(index())
                    closeDialog()
                    openCommentView(comment)
                  }}>
                  <text fg={selected() ? theme.text.action.primary.focused : theme.text.base}
                    flexShrink={0} wrapMode="none">{commentLabel(comment)}</text>
                  <text fg={theme.text.muted} flexGrow={1} minWidth={0} wrapMode="none" truncate>
                    {commentPreview(comment)}
                  </text>
                </box>
              )
            }}</For>
            <text fg={theme.text.muted}>enter show · e edit · d delete · esc close</text>
          </DialogFrame>
        </Show>
        <Show when={state().type === "export"}>
          <Picker title="Export comments" options={exportOptions()} index={dialogIndex()}
            onSelect={setDialogIndex} />
        </Show>
        <Show when={state().type === "exportFile"}>
          <DialogFrame title="Export to file" width={76}>
            <text fg={theme.text.muted}>Markdown is written relative to the workspace.</text>
            <input placeholder="comments.md" value={exportPath()}
              onInput={(value) => {
                setExportPath(value)
                setExportError(undefined)
              }}
              ref={(element: InputRenderable) => queueMicrotask(() => {
                element.focus()
                element.selectAll()
              })}
              focusedTextColor={theme.text.base} focusedBackgroundColor={theme.background.raised.base}
              placeholderColor={theme.text.muted} cursorColor={theme.text.base} />
            <Show when={exportError()} fallback={<text fg={theme.text.muted}>enter export · esc back</text>}>
              <text fg={theme.text.feedback.error.base}>{exportError()}</text>
            </Show>
          </DialogFrame>
        </Show>
        <Show when={state().type === "exit"}>
          <Picker title="Unsaved comments" options={exitOptions()} index={dialogIndex()}
            onSelect={setDialogIndex} />
        </Show>
        <Show when={state().type === "commentDelete"}>
          <DialogFrame title="Delete comment" width={70}>
            <text fg={theme.text.base}>Delete this comment?</text>
            <For each={["Delete", "Cancel"]}>{(label, index) =>
              <PickerRow title={label} selected={dialogIndex() === index()} onMouseUp={() => {
                setDialogIndex(index())
                if (index() === 0) {
                  deleteComment((state() as { id: string }).id)
                  closeDialog()
                } else {
                  closeDialog()
                }
              }} />}</For>
            <text fg={theme.text.muted}>enter select · esc cancel</text>
          </DialogFrame>
        </Show>
        <Show when={state().type === "commentMenu"}>
          <Picker title="Comment" options={commentMenuOptions((state() as { id: string }).id)}
            index={dialogIndex()} onSelect={setDialogIndex} />
        </Show>
        <Show when={state().type === "menu"}>
          <Picker title={files()[(state() as { fileIndex: number }).fileIndex]?.file ?? "File"}
            options={[{ title: reviewed().has(files()[(state() as { fileIndex: number }).fileIndex]?.file ?? "")
              ? "Mark incomplete" : "Mark complete", description: "Toggle reviewed state", select: () => {
                toggleReviewed((state() as { fileIndex: number }).fileIndex)
                closeDialog()
              } },
              { title: "Cancel", description: "Close menu", select: closeDialog }]}
            index={dialogIndex()} onSelect={setDialogIndex} />
        </Show>
        <Show when={state().type === "save"}>
          <DialogFrame title={currentSaved() ? "Update saved review" : "Save review"} width={76}>
            <text fg={theme.text.muted} wrapMode="none">
              {`${files().length} files · ${reviewed().size} reviewed. The current diff is stored as a snapshot.`}
            </text>
            <input placeholder="Review name" value={snapshotName()}
              onInput={(value) => {
                setSnapshotName(value)
                setSaveError(undefined)
              }}
              ref={(element: InputRenderable) => queueMicrotask(() => element.focus())}
              focusedTextColor={theme.text.base} focusedBackgroundColor={theme.background.raised.base}
              placeholderColor={theme.text.muted} cursorColor={theme.text.base} />
            <Show when={saveError()} fallback={<text fg={theme.text.muted}>enter save · esc cancel</text>}>
              <text fg={theme.text.feedback.error.base}>{saveError()}</text>
            </Show>
          </DialogFrame>
        </Show>
        <Show when={state().type === "saved"}>
          <DialogFrame title="Saved reviews" width={88}>
            <Show when={!savedLoading()} fallback={<text fg={theme.text.muted}>Loading saved reviews…</text>}>
              <Show when={!savedError()} fallback={<text fg={theme.text.feedback.error.base}>{savedError()}</text>}>
                <Show when={savedItems().length > 0}
                  fallback={<text fg={theme.text.muted}>No saved reviews yet. Press ctrl+s to save the current diff.</text>}>
                  <For each={savedWindow().items}>{(review, index) => {
                    const selected = () => dialogIndex() === savedWindow().start + index()
                    const complete = () => review.fileCount > 0 && review.reviewed.length >= review.fileCount
                    const commentLabel = (review.commentCount ?? 0) > 0
                      ? ` · ${review.commentCount} comments`
                      : ""
                    return (
                      <box id={`saved-review-${review.id}`} flexDirection="row" gap={1} height={1}
                        backgroundColor={selected() ? theme.background.action.primary.focused : undefined}
                        onMouseUp={(event) => {
                          if (event.button !== MouseButton.LEFT) return
                          event.stopPropagation()
                          setDialogIndex(savedWindow().start + index())
                        }}>
                        <text fg={selected() ? theme.text.action.primary.focused : theme.text.base}
                          flexGrow={1} minWidth={0} wrapMode="none" truncate>
                          {`${complete() ? "✓ " : ""}${review.name}`}
                        </text>
                        <text fg={theme.text.muted} flexShrink={0} wrapMode="none">
                          {`${review.source} · ${review.reviewed.length}/${review.fileCount}${commentLabel} · ${formatBytes(review.bytes)} · ${formatTimestamp(review.updatedAt)}`}
                        </text>
                      </box>
                    )
                  }}</For>
                </Show>
              </Show>
            </Show>
            <text fg={theme.text.muted}>enter open · d delete · esc close</text>
          </DialogFrame>
        </Show>
        <Show when={state().type === "delete" ? (state() as Extract<DialogState, { type: "delete" }>) : undefined} keyed>
          {(target) => (
            <DialogFrame title="Delete saved review" width={70}>
              <text fg={theme.text.base} wrapMode="none" truncate>{`Delete “${target.name}”?`}</text>
              <text fg={theme.text.muted}>The saved diff will be removed from disk.</text>
              <For each={["Delete", "Cancel"]}>{(label, index) =>
                <PickerRow title={label} selected={dialogIndex() === index()} onMouseUp={() => {
                  setDialogIndex(index())
                  if (index() === 0) void deleteSaved(target)
                  else closeDialog()
                }} />}</For>
              <text fg={theme.text.muted}>enter select · esc cancel</text>
            </DialogFrame>
          )}
        </Show>
        <Show when={state().type === "image" ? (state() as Extract<DialogState, { type: "image" }>) : undefined} keyed>
          {(image) => (
            <DialogFrame title={image.file} width={Math.min(dimensions().width - 4, 100)}>
              <box width="100%" height={Math.max(6, dimensions().height - 10)}>
                <image source={image.bytes} fit="fit" protocol="auto" width="100%" height="100%" />
              </box>
              <text fg={theme.text.muted}>esc close</text>
            </DialogFrame>
          )}
        </Show>
      </>}</Show>
    </box>
  )

  function CenteredText(props: { text: string; error?: boolean }) {
    return <box flexGrow={1} padding={2}><text fg={props.error
      ? theme.text.feedback.error.base : theme.text.muted}>{props.text}</text></box>
  }

  function Picker(props: {
    title: string
    options: readonly { title: string; description: string; select: () => void }[]
    index: number
    onSelect: (index: number) => void
  }) {
    return <DialogFrame title={props.title} width={68}><For each={props.options}>{(option, index) =>
      <PickerRow title={option.title.padEnd(13)} description={option.description}
        selected={props.index === index()} onMouseUp={() => {
          props.onSelect(index())
          option.select()
        }} />
    }</For><text fg={theme.text.muted}>enter select · esc close</text></DialogFrame>
  }

  function PickerRow(props: { title: string; description?: string; selected: boolean; onMouseUp: () => void }) {
    return <box flexDirection="row" backgroundColor={props.selected ? theme.background.action.primary.focused : undefined}
      onMouseUp={props.onMouseUp}><text fg={props.selected ? theme.text.action.primary.focused : theme.text.base}>
        {props.title}</text><Show when={props.description}><text fg={theme.text.muted}>{props.description}</text></Show></box>
  }

  function DialogFrame(props: { title: string; width: number; gap?: number; children: import("solid-js").JSX.Element }) {
    return <box position="absolute" left={0} top={0} width={dimensions().width} height={dimensions().height}
      zIndex={3000} alignItems="center" justifyContent="center" backgroundColor={theme.background.base}>
      <box width={Math.min(props.width, Math.max(20, dimensions().width - 4))} maxHeight={dimensions().height - 2}
        border borderColor={theme.border.base} backgroundColor={theme.background.raised.base}
        paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1} flexDirection="column" gap={props.gap ?? 1}>
        <text attributes={TextAttributes.BOLD} fg={theme.text.base}>{props.title}</text>{props.children}
      </box>
    </box>
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

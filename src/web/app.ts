import {
  COMMENT_BODY_KEY,
  commentLabel,
  commentPreview,
  formatComments,
  lineRange,
  parseCommentTemplate,
} from "../comment/format"
import { findExact, findOverlap } from "../comment/anchor"
import type { Comment, CommentAnchor, DiffFile, DiffMode, DiffResult, SnapshotSummary } from "../model"
import { SOURCE_LABELS } from "../model"
import type { ViewMode } from "../config/settings"
import type { WebSettingsUpdate, WebState, WebTheme } from "../server/protocol"
import {
  allExpandedFileTreeDirectories,
  buildFileTree,
  fileTreeFileSelection,
  flattenFileTree,
  movePatchFileIndex,
  toggleFileTreeDirectory,
} from "../ui/file-tree"
import { defaultSnapshotName, formatBytes, formatTimestamp } from "../util/format"
import { createApi } from "./api"
import { applyPalette } from "./theme"
import { buildRows, commentLineForRow, type DiffCell, type DiffRow } from "./diff"
import { escapeHtml, highlightLine, languageForFile } from "./highlight"
import { ReviewWriteQueue, firstUnreviewedFile, hasCommentDraft } from "./review-session"

type CurrentSaved = {
  id: string
  name: string
  reviewed: readonly string[]
  cwd?: string
  source?: string
  base?: string
  detail?: string
  opened?: boolean
}

type Selection = {
  fileIndex: number
  hunkIndex: number
  startLine: number
  endLine: number
}

type Dragging = {
  fileIndex: number
  hunkIndex: number
  anchorLine: number
  moved: boolean
}

type ModalState =
  | { type: "source" }
  | { type: "base" }
  | { type: "help" }
  | { type: "theme" }
  | { type: "save"; name: string; error?: string }
  | { type: "saved" }
  | { type: "delete-review"; item: SnapshotSummary }
  | { type: "export"; filename: string }
  | { type: "comments" }
  | { type: "comment-delete"; id: string }
  | { type: "confirm-change" }
  | { type: "image"; file: string; url: string }

type CommentEditorState = {
  readonly id?: string
  readonly anchor: CommentAnchor
  readonly fields: Record<string, string>
}

type AppState = {
  session: WebState
  source: DiffMode
  base?: string
  diff?: DiffResult
  loading: boolean
  error?: string
  reviewed: Set<string>
  comments: Comment[]
  currentSaved?: CurrentSaved
  view: ViewMode
  treeEnabled: boolean
  single: boolean
  expanded: ReadonlySet<number>
  selectedFile?: number
  currentFileIndex: number
  selection?: Selection
  commentSelecting: boolean
  commentEditor?: CommentEditorState
  modal?: ModalState
  theme: WebTheme
  notice: string
  savedList: SnapshotSummary[]
  savedLoading: boolean
  savedError?: string
  branches: string[]
  branchError?: string
  defaultBase?: string
  imageUrls: Map<string, string>
  imageErrors: Map<string, string>
}

type Refs = {
  root: HTMLElement
  topbar: HTMLElement
  workspace: HTMLElement
  sidebar: HTMLElement
  pane: HTMLElement
  statusbar: HTMLElement
  modalRoot: HTMLElement
  toast: HTMLElement
}

const MIN_SPLIT_WIDTH = 900
const HINT = "j/k scroll · n/p files · v view · C comment · e export · Ctrl+S save · ? help"
const COMMENT_MODE_HINT = "Comment mode: click or drag line numbers or select diff text, then press C or Enter."

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id)
  if (!node) throw new Error(`Missing element #${id}`)
  return node as T
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function escapeAttr(text: string) {
  return escapeHtml(text).replace(/'/g, "&#39;")
}

function isImageFile(file: string) {
  return /\.(png|jpe?g|webp|gif)$/i.test(file)
}

function isEditable(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName.toLowerCase()
  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable
}

export async function mountApp(root: HTMLElement, token: string) {
  const api = createApi(() => token)
  let session: WebState
  try {
    session = await api.state()
  } catch (error) {
    root.innerHTML = `<div class="fatal"><h1>ocdiff web</h1><p>${escapeHtml(errorMessage(error))}</p>`
      + `<p>Open the URL printed by <code>ocdiff --web</code> (it includes an access token).</p></div>`
    return
  }
  applyPalette(session.theme.palette)

  root.innerHTML = `
    <div class="app-shell">
      <header id="topbar" class="topbar"></header>
      <div id="workspace" class="workspace">
        <aside id="sidebar" class="sidebar"></aside>
        <main id="diff-pane" class="diff-pane" tabindex="0" aria-label="Diff"></main>
      </div>
      <footer id="statusbar" class="statusbar"></footer>
      <div id="modal-root"></div>
      <div id="toast" class="toast" role="status" aria-live="polite"></div>
    </div>`

  const refs: Refs = {
    root,
    topbar: el("topbar"),
    workspace: el("workspace"),
    sidebar: el("sidebar"),
    pane: el("diff-pane"),
    statusbar: el("statusbar"),
    modalRoot: el("modal-root"),
    toast: el("toast"),
  }

  const state: AppState = {
    session,
    source: session.source,
    ...(session.base === undefined ? {} : { base: session.base }),
    loading: true,
    reviewed: new Set(session.snapshot?.reviewed ?? []),
    comments: [...(session.snapshot?.comments ?? [])],
    ...(session.snapshot === undefined ? {} : {
      currentSaved: {
        id: session.snapshot.id,
        name: session.snapshot.name,
        reviewed: session.snapshot.reviewed,
        ...(session.snapshot.cwd === undefined ? {} : { cwd: session.snapshot.cwd }),
        ...(session.snapshot.source === undefined ? {} : { source: session.snapshot.source }),
        ...(session.snapshot.base === undefined ? {} : { base: session.snapshot.base }),
        ...(session.snapshot.detail === undefined ? {} : { detail: session.snapshot.detail }),
        opened: session.snapshot.opened,
      },
    }),
    view: session.settings.view,
    treeEnabled: session.settings.tree,
    single: session.settings.single,
    expanded: new Set(),
    currentFileIndex: 0,
    commentSelecting: false,
    theme: session.theme,
    notice: "",
    savedList: [],
    savedLoading: false,
    branches: [],
    imageUrls: new Map(),
    imageErrors: new Map(),
  }

  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  let pendingAction: (() => void) | undefined
  let dragState: Dragging | undefined
  let diffRequest = 0
  let saveRequest = 0
  const saveOperations = new Set<Promise<void>>()
  let imageRequest = 0
  let branchRequest = 0
  let savedSignature: string | undefined
  let singleRestore: { fileIndex: number; offset: number; enteredScrollTop?: number } | undefined
  const reviewWrites = new ReviewWriteQueue(
    (id, update) => api.updateReview(id, update),
    150,
    (_id, _update, error) => {
      showToast(`Review changes were not saved: ${errorMessage(error)}`)
    },
  )
  let lastG = false
  let gTimer: ReturnType<typeof setTimeout> | undefined
  let resizeTimer: ReturnType<typeof setTimeout> | undefined
  let navigating = false
  let navigatingTimer: ReturnType<typeof setTimeout> | undefined

  const commentTemplate = () => parseCommentTemplate(session.commentFormat)
  const files = () => state.loading || state.error ? [] : (state.diff?.files ?? [])

  function currentDetail() {
    if (state.loading) return "Resolving diff…"
    if (state.error) return "Diff unavailable"
    return state.diff?.detail
  }

  function sourceLabel() {
    return state.session.provider.label ?? SOURCE_LABELS[state.source].label
  }

  function effectiveView(): "split" | "unified" {
    if (window.innerWidth < MIN_SPLIT_WIDTH) return "unified"
    return state.view === "unified" ? "unified" : "split"
  }

  function showTree() {
    return window.innerWidth >= MIN_SPLIT_WIDTH && state.treeEnabled && files().length > 0
  }

  function reviewSignature() {
    const current = state.currentSaved
    if (current?.opened) return `saved\u0000${current.id}`
    return [state.source, state.base ?? "", state.diff?.detail ?? ""].join("\u0000")
  }

  function showNotice(text: string) {
    state.notice = text
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => {
      if (state.notice === text) {
        state.notice = ""
        renderStatus()
      }
    }, 4000)
    renderStatus()
  }

  function showToast(text: string) {
    refs.toast.textContent = text
    refs.toast.classList.add("show")
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => refs.toast.classList.remove("show"), 3000)
  }

  function persistSettings(change: WebSettingsUpdate) {
    void api.updateSettings(change).then((response) => {
      state.session = { ...state.session, settings: response.settings, theme: response.theme }
    }).catch((error: unknown) => showToast(errorMessage(error)))
  }

  function persistComments() {
    const current = state.currentSaved
    if (!current || !state.session.snapshotsWritable) return
    reviewWrites.schedule(current.id, { comments: [...state.comments] })
  }

  function persistReviewed() {
    const current = state.currentSaved
    if (!current || !state.session.snapshotsWritable) return
    reviewWrites.schedule(current.id, { reviewed: [...state.reviewed] })
  }

  function hasUnsavedCommentChanges() {
    return hasCommentDraft(state.commentEditor, state.comments)
      || (state.comments.length > 0 && !state.currentSaved)
  }

  // ---- rendering -----------------------------------------------------------

  function renderTopbar() {
    const count = files().filter((file) => state.reviewed.has(file.file)).length
    const base = state.base ?? state.diff?.base
    refs.topbar.innerHTML = `
      <div class="brand">ocdiff</div>
      <div class="context">
        <span class="workspace-name" title="${escapeAttr(state.session.workspace)}">${escapeHtml(state.session.workspace)}</span>
        <span class="header-sep">/</span>
        <span class="header-source">${escapeHtml(sourceLabel())}</span>
        ${state.session.provider.hasBranches ? `<span class="header-sep">/</span><span class="header-base">${escapeHtml(base ?? "auto")}</span>` : ""}
        <span class="detail" title="${escapeAttr(currentDetail() ?? "")}">· ${escapeHtml(currentDetail() ?? "")}</span>
      </div>
      <span class="review-count">${count}/${files().length} reviewed</span>`
  }

  function renderSidebar() {
    const all = files()
    const tree = buildFileTree(all)
    const rows = flattenFileTree(tree, state.expanded)
    const active = activeFileIndex()
    const count = all.filter((file) => state.reviewed.has(file.file)).length
    const body = rows.map((row) => {
      const pad = 8 + row.depth * 14
      if (row.kind === "directory") {
        const open = state.expanded.has(row.id)
        return `<div class="tree-row directory" data-tree-dir="${row.id}" style="padding-left:${pad}px">`
          + `<span class="chevron">${open ? "▾" : "▸"}</span>`
          + `<span class="tree-name">${escapeHtml(row.name)}</span></div>`
      }
      const index = row.fileIndex
      const file = index === undefined ? undefined : all[index]
      if (!file || index === undefined) return ""
      const reviewed = state.reviewed.has(file.file)
      const selected = index === active
      return `<div class="tree-row file ${selected ? "selected" : ""} ${reviewed ? "reviewed" : ""}" `
        + `data-tree-file="${index}" style="padding-left:${pad}px">`
        + `<span class="tree-name" title="${escapeAttr(file.file)}">${escapeHtml(row.name)}</span>`
        + `<button class="tree-mark ${reviewed ? "active" : ""}" data-mark-file="${index}" `
        + `title="${reviewed ? "Unmark reviewed" : "Mark reviewed"}">${reviewed ? "✓" : "○"}</button>`
        + `</div>`
    }).join("")
    refs.sidebar.innerHTML = `
      <div class="sidebar-header">
        <span>Files</span>
        <span class="muted">${count}/${all.length} reviewed</span>
      </div>
      <div class="tree">${body || `<div class="empty-note">No files</div>`}</div>`
  }

  function renderAll(scrollTop?: number) {
    renderTopbar()
    renderSidebar()
    renderLayout()
    renderDiff(scrollTop)
    renderStatus()
    renderModal()
  }

  function renderLayout() {
    refs.workspace.classList.toggle("compact", window.innerWidth < MIN_SPLIT_WIDTH)
    refs.workspace.classList.toggle("sidebar-hidden", !showTree())
  }

  function programmaticScroll(action: () => void) {
    navigating = true
    action()
    clearTimeout(navigatingTimer)
    navigatingTimer = setTimeout(() => {
      navigating = false
    }, 80)
  }

  function renderDiff(scrollTop = refs.pane.scrollTop) {
    refs.pane.classList.toggle("loading", state.loading)
    refs.pane.classList.toggle("comment-selecting", state.commentSelecting)
    if (state.loading) {
      refs.pane.innerHTML = `<div class="pane-message">Resolving diff…</div>`
      refs.pane.scrollTop = 0
      return
    }
    if (state.error) {
      refs.pane.innerHTML = `<div class="pane-message error"><div>Diff unavailable: ${escapeHtml(state.error)}</div>`
        + `<button class="btn" data-action="refresh">Try again</button></div>`
      refs.pane.scrollTop = 0
      return
    }
    const all = files()
    if (all.length === 0) {
      refs.pane.innerHTML = `<div class="pane-message">No changes.</div>`
      refs.pane.scrollTop = 0
      return
    }
    const unified = effectiveView() === "unified"
    const active = activeFileIndex()
    const entries = all.map((file, fileIndex) => ({ file, fileIndex }))
    const visible = state.single
      ? entries.filter((entry) => entry.fileIndex === (active ?? 0))
      : entries
    const html = visible.map(({ file, fileIndex }) => renderFileSection(file, fileIndex, unified)).join("")
    refs.pane.innerHTML = html
    programmaticScroll(() => {
      refs.pane.scrollTop = scrollTop
    })
    ensureImages()
    paintSelectionDom()
    if (state.commentEditor && !state.modal) focusCommentEditor()
  }

  function focusCommentEditor() {
    const textarea = refs.pane.querySelector<HTMLTextAreaElement>("#inline-comment-form textarea[name='COMMENT']")
    if (!textarea) return
    textarea.focus()
    const end = textarea.value.length
    textarea.setSelectionRange(end, end)
    textarea.closest<HTMLElement>(".comment-editor")?.scrollIntoView({ block: "nearest" })
  }

  function renderFileSection(file: DiffFile, fileIndex: number, unified: boolean) {
    const reviewed = state.reviewed.has(file.file)
    const selected = fileIndex === activeFileIndex()
    const image = isImageFile(file.file) && (state.source === "working" || state.source === "branch")
      && file.status !== "deleted"
      && !state.currentSaved?.opened && state.session.provider.hasBranches
    const status = file.status === "added" ? "added" : file.status === "deleted" ? "deleted" : "modified"
    const header = `
      <div class="file-header ${selected ? "selected" : ""}" data-file-header="${fileIndex}">
        <div class="file-title">
          <span class="file-path">${escapeHtml(file.file)}</span>
          <span class="file-status ${status}">${status}</span>
        </div>
        <div class="file-meta">
          <span class="stat added">+${file.additions}</span>
          <span class="stat removed">-${file.deletions}</span>
          <button class="btn small mark-btn ${reviewed ? "active" : ""}" data-mark-file="${fileIndex}">
            ${reviewed ? "✓ Reviewed" : "Mark reviewed"}
          </button>
        </div>
      </div>`
    const sectionClass = `file-section ${selected ? "selected" : ""}`
    if (reviewed) {
      return `<section class="${sectionClass} reviewed" data-file-index="${fileIndex}">${header}</section>`
    }
    if (image) {
      return `<section class="${sectionClass}" data-file-index="${fileIndex}">${header}`
        + `<div class="image-preview" data-image-file="${escapeAttr(file.file)}">Loading image…</div></section>`
    }
    if (!file.patch) {
      return `<section class="${sectionClass}" data-file-index="${fileIndex}">${header}`
        + `<div class="pane-message small">No textual diff.</div></section>`
    }
    const language = languageForFile(file.file)
    // Added/deleted files render unified like the TUI; partial edits follow the chosen layout.
    const fileUnified = unified || file.status !== "modified"
    const rows = buildRows(fileIndex, file, fileUnified)
    const fileComments = state.comments.filter((comment) => comment.anchor.file === file.file)
    const editor = state.commentEditor?.anchor.file === file.file ? state.commentEditor : undefined
    const placed = new Set<string>()
    const rendered: string[] = []
    let editorPlaced = false
    for (const row of rows) {
      rendered.push(renderRow(row, fileUnified, language, fileIndex))
      const target = commentLineForRow(row)
      if (!target) continue
      if (editor && !editor.id && !editorPlaced
        && editor.anchor.hunkIndex === target.hunkIndex
        && editor.anchor.endLine === target.newLine) {
        rendered.push(renderCommentEditor(editor))
        editorPlaced = true
      }
      const matching = fileComments.filter((comment) =>
        !placed.has(comment.id)
        && comment.anchor.hunkIndex === target.hunkIndex
        && comment.anchor.endLine === target.newLine)
      for (const comment of matching) {
        placed.add(comment.id)
        if (editor?.id === comment.id) {
          rendered.push(renderCommentEditor(editor))
          editorPlaced = true
        } else {
          rendered.push(renderCommentCard(comment))
        }
      }
    }
    for (const comment of fileComments) {
      if (placed.has(comment.id)) continue
      placed.add(comment.id)
      if (editor?.id === comment.id) {
        rendered.push(renderCommentEditor(editor))
        editorPlaced = true
      } else {
        rendered.push(renderCommentCard(comment))
      }
    }
    if (editor && !editorPlaced) rendered.push(renderCommentEditor(editor))
    return `<section class="${sectionClass}" data-file-index="${fileIndex}">${header}`
      + `<div class="file-body">${rendered.join("")}</div></section>`
  }

  function selectionClass(fileIndex: number, hunkIndex: number, cell: DiffCell) {
    const selection = state.selection
    if (!selection) return ""
    if (cell.kind !== "context" && cell.kind !== "added") return ""
    if (cell.newLine === undefined) return ""
    if (selection.fileIndex !== fileIndex || selection.hunkIndex !== hunkIndex) return ""
    return cell.newLine >= selection.startLine && cell.newLine <= selection.endLine ? "selected" : ""
  }

  function commentClass(file: string, hunkIndex: number, cell: DiffCell) {
    if (cell.kind !== "context" && cell.kind !== "added") return ""
    if (cell.newLine === undefined) return ""
    return state.comments.some((comment) =>
      comment.anchor.file === file
      && comment.anchor.hunkIndex === hunkIndex
      && comment.anchor.startLine <= cell.newLine!
      && cell.newLine! <= comment.anchor.endLine) ? "commented" : ""
  }

  function renderRow(row: DiffRow, unified: boolean, language: string, fileIndex: number) {
    if (row.type === "hunk") {
      return `<div class="hunk-row" data-hunk-index="${row.hunkIndex}">${escapeHtml(row.header)}</div>`
    }
    const file = files()[fileIndex]
    const fileName = file?.file ?? ""
    if (unified) {
      const cell = row.left
      const kind = cell.kind === "empty" ? "context" : cell.kind
      const sign = kind === "added" ? "+" : kind === "removed" ? "-" : " "
      const selected = selectionClass(fileIndex, row.hunkIndex, cell)
      const commented = commentClass(fileName, row.hunkIndex, cell)
      const target = commentLineForRow(row)
      // Unified shows one gutter line: old lines for removals, new lines otherwise.
      const shownLine = kind === "removed" ? cell.oldLine : cell.newLine ?? cell.oldLine
      const gutter = target && cell.newLine !== undefined
        ? `<div class="line-no new ${selected ? "selected" : ""}" data-comment-line="${cell.newLine}" `
          + `data-file-index="${fileIndex}" data-hunk-index="${row.hunkIndex}" `
          + `title="Click or drag to select lines for a comment">${shownLine ?? ""}</div>`
        : `<div class="line-no ${kind === "removed" ? "old" : "new"}">${shownLine ?? ""}</div>`
      const text = cell.kind === "empty" ? "" : highlightLine(cell.text, language)
      return `<div class="diff-row unified kind-${kind} ${selected} ${commented}" data-file-index="${fileIndex}">`
        + `${gutter}<div class="sign">${sign}</div><div class="line-text">${text || " "}</div></div>`
    }
    const left = row.left
    const right = row.right ?? { kind: "empty", text: "" }
    const leftSign = left.kind === "added" ? "+" : left.kind === "removed" ? "-" : " "
    const rightSign = right.kind === "added" ? "+" : right.kind === "removed" ? "-" : " "
    const rightSelected = selectionClass(fileIndex, row.hunkIndex, right)
    const rightCommented = commentClass(fileName, row.hunkIndex, right)
    const rightTarget = right.kind === "context" || right.kind === "added"
      ? (right.newLine === undefined ? undefined : { hunkIndex: row.hunkIndex, newLine: right.newLine })
      : undefined
    const leftText = left.kind === "empty" ? "" : highlightLine(left.text, language)
    const rightText = right.kind === "empty" ? "" : highlightLine(right.text, language)
    const rightGutter = rightTarget
      ? `<div class="line-no new ${rightSelected ? "selected" : ""}" data-comment-line="${rightTarget.newLine}" `
        + `data-file-index="${fileIndex}" data-hunk-index="${row.hunkIndex}" `
        + `title="Click or drag to select lines for a comment">${rightTarget.newLine}</div>`
      : `<div class="line-no new">${right.newLine ?? ""}</div>`
    return `<div class="diff-row split ${rightCommented}" data-file-index="${fileIndex}">`
      + `<div class="split-cell left kind-${left.kind}">`
      + `<div class="line-no old">${left.oldLine ?? ""}</div><div class="sign">${leftSign}</div>`
      + `<div class="line-text">${leftText || " "}</div></div>`
      + `<div class="split-cell right kind-${right.kind} ${rightSelected} ${rightCommented}">`
      + `${rightGutter}<div class="sign">${rightSign}</div>`
      + `<div class="line-text">${rightText || " "}</div></div></div>`
  }

  function renderCommentCard(comment: Comment) {
    const template = commentTemplate()
    const fields = template.fields.map((key) =>
      `<div class="comment-field"><span class="field-key">${escapeHtml(key)}:</span> `
      + `${escapeHtml(comment.fields[key] ?? "")}</div>`).join("")
    const body = comment.fields[COMMENT_BODY_KEY] ?? ""
    return `<article class="comment-card" data-comment-id="${escapeAttr(comment.id)}">`
      + `<div class="comment-head"><span class="comment-label">${escapeHtml(commentLabel(comment))}</span>`
      + `<div class="comment-actions"><button class="btn small" data-edit-comment="${escapeAttr(comment.id)}">Edit</button>`
      + `<button class="btn small danger" data-delete-comment="${escapeAttr(comment.id)}">Delete</button></div></div>`
      + fields
      + (body.length > 0 ? `<div class="comment-body">${escapeHtml(body)}</div>`
        : `<div class="comment-body muted">(no comment body)</div>`)
      + `</article>`
  }

  function renderCommentEditor(editor: CommentEditorState) {
    const template = commentTemplate()
    const customFields = template.fields.map((key) =>
      `<div class="comment-field-row"><label class="field-key" for="inline-field-${escapeAttr(key)}">${escapeHtml(key)}</label>`
      + `<input id="inline-field-${escapeAttr(key)}" class="input" type="text" name="field-${escapeAttr(key)}" `
      + `value="${escapeAttr(editor.fields[key] ?? "")}" autocomplete="off"></div>`).join("")
    const label = `${editor.anchor.file}:L${lineRange(editor.anchor.startLine, editor.anchor.endLine)}`
    return `<article class="comment-card comment-editor" data-comment-editor>`
      + `<form id="inline-comment-form" class="comment-form">`
      + `<div class="comment-head"><span class="comment-label">${escapeHtml(label)}</span>`
      + `<span class="comment-hint">Ctrl+Enter save · Esc cancel</span></div>`
      + customFields
      + `<textarea class="textarea comment-textarea" name="${COMMENT_BODY_KEY}" rows="3" `
      + `placeholder="comment…" aria-label="Comment">${escapeHtml(editor.fields[COMMENT_BODY_KEY] ?? "")}</textarea>`
      + `<div class="comment-editor-actions">`
      + `<button type="button" class="btn small" data-cancel-comment>Cancel</button>`
      + `<button type="submit" class="btn small primary">Save</button>`
      + `</div></form></article>`
  }

  function renderStatus() {
    const all = files()
    const selection = state.selection
    let message = state.notice
    if (!message) {
      if (state.loading) message = "Resolving diff…"
      else if (state.error) message = state.error
      else if (selection) {
        const file = all[selection.fileIndex]?.file ?? ""
        const range = selection.startLine === selection.endLine
          ? `L${selection.startLine}`
          : `L${selection.startLine}-${selection.endLine}`
        message = `Selected ${file}:${range} — press C or Enter to comment`
      } else if (state.commentSelecting) {
        message = "Comment mode: click or drag line numbers or select diff text, then press C or Enter."
      } else {
        message = `${all.filter((file) => state.reviewed.has(file.file)).length}/${all.length} reviewed`
      }
    }
    refs.statusbar.innerHTML = `<span class="status-left">${escapeHtml(message)}</span>`
      + `<span class="status-right">${escapeHtml(HINT)}</span>`
  }

  function activeFileIndex() {
    if (state.selectedFile !== undefined) return state.selectedFile
    return state.currentFileIndex
  }

  function viewportFileIndex() {
    const sections = [...refs.pane.querySelectorAll<HTMLElement>(".file-section")]
    if (sections.length === 0) return 0
    const top = refs.pane.getBoundingClientRect().top + 12
    let current = Number(sections[0]!.dataset.fileIndex ?? 0)
    for (const section of sections) {
      if (section.getBoundingClientRect().top <= top) current = Number(section.dataset.fileIndex ?? current)
      else break
    }
    return current
  }

  function updateSidebarHighlight() {
    const active = activeFileIndex()
    for (const row of refs.sidebar.querySelectorAll<HTMLElement>(".tree-row.file")) {
      row.classList.toggle("selected", Number(row.dataset.treeFile) === active)
    }
    for (const header of refs.pane.querySelectorAll<HTMLElement>(".file-header")) {
      header.classList.toggle("selected", Number(header.dataset.fileHeader) === active)
    }
    for (const section of refs.pane.querySelectorAll<HTMLElement>(".file-section")) {
      section.classList.toggle("selected", Number(section.dataset.fileIndex) === active)
    }
  }

  function paintSelectionDom() {
    const selection = state.selection
    for (const gutter of refs.pane.querySelectorAll<HTMLElement>("[data-comment-line]")) {
      const fileIndex = Number(gutter.dataset.fileIndex)
      const hunkIndex = Number(gutter.dataset.hunkIndex)
      const line = Number(gutter.dataset.commentLine)
      const selected = selection !== undefined
        && selection.fileIndex === fileIndex
        && selection.hunkIndex === hunkIndex
        && line >= selection.startLine
        && line <= selection.endLine
      gutter.classList.toggle("selected", selected)
      const host = gutter.closest<HTMLElement>(".split-cell.right") ?? gutter.closest<HTMLElement>(".diff-row")
      host?.classList.toggle("selected", selected)
    }
  }

  /** Map a native text selection to new-file commentable lines. */
  function selectionFromDom(): Selection | undefined {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed || selection.toString().trim().length === 0) return
    const range = selection.getRangeAt(0)
    let result: Selection | undefined
    for (const gutter of refs.pane.querySelectorAll<HTMLElement>("[data-comment-line]")) {
      const host = gutter.closest<HTMLElement>(".split-cell.right") ?? gutter.closest<HTMLElement>(".diff-row")
      if (!host || !range.intersectsNode(host)) continue
      const fileIndex = Number(gutter.dataset.fileIndex)
      const hunkIndex = Number(gutter.dataset.hunkIndex)
      const line = Number(gutter.dataset.commentLine)
      if (!result) {
        result = { fileIndex, hunkIndex, startLine: line, endLine: line }
      } else if (result.fileIndex === fileIndex && result.hunkIndex === hunkIndex) {
        result.startLine = Math.min(result.startLine, line)
        result.endLine = Math.max(result.endLine, line)
      }
    }
    return result
  }

  function clearCommentModeNotice() {
    if (state.notice !== COMMENT_MODE_HINT) return
    state.notice = ""
    clearTimeout(noticeTimer)
  }

  function clearCommentSelection() {
    state.selection = undefined
    state.commentSelecting = false
    clearCommentModeNotice()
    refs.pane.classList.remove("comment-selecting")
    paintSelectionDom()
    renderStatus()
  }

  function openCommentFromSelectionOrMode() {
    const nativeSelection = selectionFromDom()
    if (nativeSelection) {
      state.selection = nativeSelection
      paintSelectionDom()
      openCommentEditorForSelection()
      return
    }
    if (state.selection) {
      openCommentEditorForSelection()
      return
    }
    state.commentSelecting = true
    refs.pane.classList.add("comment-selecting")
    showNotice(COMMENT_MODE_HINT)
    renderStatus()
  }

  // ---- comments and selections --------------------------------------------

  function ensureSelection() {
    if (!state.selection) {
      showNotice("Select one or more lines first: click or drag line numbers.")
      return
    }
    return state.selection
  }

  function openCommentEditorForSelection() {
    const selection = ensureSelection()
    if (!selection) return
    const file = files()[selection.fileIndex]
    if (!file) return
    const anchor: CommentAnchor = {
      file: file.file,
      hunkIndex: selection.hunkIndex,
      side: "new",
      startLine: selection.startLine,
      endLine: selection.endLine,
    }
    const exact = findExact(state.comments, anchor)
    if (exact) {
      openCommentEditor(exact)
      return
    }
    const overlap = findOverlap(state.comments, anchor)
    if (overlap) {
      showNotice("Comments cannot overlap; opened the existing comment.")
      openCommentEditor(overlap)
      return
    }
    state.selection = undefined
    state.commentSelecting = false
    clearCommentModeNotice()
    state.modal = undefined
    state.commentEditor = {
      anchor,
      fields: { [COMMENT_BODY_KEY]: "" },
    }
    renderModal()
    renderDiff()
    renderStatus()
  }

  function openCommentEditor(comment: Comment) {
    if (!focusCommentFile(comment.anchor)) return
    state.selection = undefined
    state.commentSelecting = false
    clearCommentModeNotice()
    state.modal = undefined
    state.commentEditor = {
      id: comment.id,
      anchor: comment.anchor,
      fields: { ...comment.fields },
    }
    renderAll()
  }

  function cancelCommentEditor() {
    if (!state.commentEditor) return
    state.commentEditor = undefined
    renderDiff()
    renderStatus()
  }

  function syncCommentEditorFields(form: HTMLFormElement) {
    const editor = state.commentEditor
    if (!editor) return
    const data = new FormData(form)
    const fields: Record<string, string> = {}
    for (const key of commentTemplate().fields) {
      fields[key] = String(data.get(`field-${key}`) ?? "")
    }
    fields[COMMENT_BODY_KEY] = String(data.get(COMMENT_BODY_KEY) ?? "")
    state.commentEditor = { ...editor, fields }
  }

  function saveCommentFromForm() {
    const editor = state.commentEditor
    if (!editor) return
    const form = refs.pane.querySelector<HTMLFormElement>("#inline-comment-form")
    if (form) syncCommentEditorFields(form)
    const fields = state.commentEditor?.fields ?? editor.fields
    const now = new Date().toISOString()
    if (editor.id) {
      state.comments = state.comments.map((comment) => comment.id === editor.id
        ? { ...comment, fields, updatedAt: now }
        : comment)
    } else {
      state.comments = [...state.comments, {
        id: crypto.randomUUID(),
        anchor: editor.anchor,
        fields,
        createdAt: now,
        updatedAt: now,
      }]
    }
    state.commentEditor = undefined
    persistComments()
    renderAll()
  }

  function deleteComment(id: string) {
    state.comments = state.comments.filter((comment) => comment.id !== id)
    if (state.commentEditor?.id === id) state.commentEditor = undefined
    state.modal = undefined
    persistComments()
    renderAll()
  }

  function openCommentList() {
    if (state.comments.length === 0) {
      showNotice("No comments yet. Press C to add one.")
      return
    }
    state.modal = { type: "comments" }
    renderModal()
  }

  function sortedComments() {
    const order = files().map((file) => file.file)
    const rank = (file: string) => {
      const index = order.indexOf(file)
      return index === -1 ? order.length : index
    }
    return [...state.comments].sort((left, right) =>
      rank(left.anchor.file) - rank(right.anchor.file)
      || left.anchor.startLine - right.anchor.startLine
      || left.anchor.endLine - right.anchor.endLine
      || left.createdAt.localeCompare(right.createdAt))
  }

  function focusCommentFile(anchor: CommentAnchor) {
    const fileIndex = files().findIndex((file) => file.file === anchor.file)
    if (fileIndex === -1) {
      showNotice("The commented file is not in this diff.")
      return false
    }
    if (state.reviewed.has(anchor.file)) {
      const next = new Set(state.reviewed)
      next.delete(anchor.file)
      state.reviewed = next
      persistReviewed()
      showNotice("Unmarked the reviewed file to show its comment.")
    }
    if (state.single && activeFileIndex() !== fileIndex) {
      state.selectedFile = fileIndex
      state.currentFileIndex = fileIndex
    }
    return true
  }

  function jumpToComment(id: string) {
    const comment = state.comments.find((item) => item.id === id)
    if (!comment || !focusCommentFile(comment.anchor)) return
    state.modal = undefined
    renderAll()
    const card = refs.pane.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(id)}"]`)
    if (!card) {
      showNotice("The comment is not visible in the current view.")
      return
    }
    card.scrollIntoView({ block: "center" })
    card.classList.remove("flash")
    void card.offsetWidth
    card.classList.add("flash")
  }

  // ---- export --------------------------------------------------------------

  function exportMarkdown() {
    return formatComments(commentTemplate(), state.comments, {
      source: sourceLabel(),
      base: state.base ?? state.diff?.base,
      detail: state.diff?.detail,
      fileOrder: files().map((file) => file.file),
    })
  }

  function openExport() {
    if (state.comments.length === 0) {
      showNotice("There are no comments to export.")
      return
    }
    state.modal = { type: "export", filename: "comments.md" }
    renderModal()
  }

  async function copyText(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {
      // Fall back to a hidden textarea below.
    }
    try {
      const area = document.createElement("textarea")
      area.value = text
      area.style.position = "fixed"
      area.style.opacity = "0"
      document.body.appendChild(area)
      area.select()
      const copied = document.execCommand("copy")
      area.remove()
      return copied
    } catch {
      return false
    }
  }

  function downloadMarkdown(filename: string, markdown: string) {
    const name = filename.trim() || "comments.md"
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = name
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    persistSettings({ exportTarget: "file" })
    state.session = { ...state.session, settings: { ...state.session.settings, exportTarget: "file" } }
    state.modal = undefined
    renderModal()
    showNotice(`Downloaded ${name}`)
  }

  async function copyExport() {
    const copied = await copyText(exportMarkdown())
    persistSettings({ exportTarget: "clipboard" })
    state.session = { ...state.session, settings: { ...state.session.settings, exportTarget: "clipboard" } }
    state.modal = undefined
    renderModal()
    showNotice(copied ? "Exported comments to the clipboard." : "Clipboard is unavailable.")
  }

  // ---- diff, sources and reviews -------------------------------------------

  function resetImages() {
    imageRequest++
    for (const url of state.imageUrls.values()) URL.revokeObjectURL(url)
    state.imageUrls.clear()
    state.imageErrors.clear()
  }

  async function loadDiff() {
    const request = ++diffRequest
    resetImages()
    singleRestore = undefined
    state.loading = true
    state.error = undefined
    state.selection = undefined
    state.commentEditor = undefined
    renderTopbar()
    renderSidebar()
    renderLayout()
    renderDiff()
    renderStatus()
    try {
      const result = await api.diff({
        source: state.source,
        ...(state.base === undefined ? {} : { base: state.base }),
      })
      if (request !== diffRequest) return
      state.diff = result
      state.loading = false
      const restore = state.currentSaved?.opened === true
      const target = restore ? firstUnreviewedFile(result.files, state.reviewed) : 0
      state.selectedFile = restore ? target : undefined
      state.currentFileIndex = target
      state.selection = undefined
      state.expanded = allExpandedFileTreeDirectories(buildFileTree(result.files))
      if (savedSignature !== undefined && state.currentSaved && reviewSignature() !== savedSignature) {
        savedSignature = undefined
        state.currentSaved = undefined
      }
      renderAll(0)
      if (restore && result.files.length > 0) scrollToFile(target)
    } catch (error) {
      if (request !== diffRequest) return
      state.loading = false
      state.error = errorMessage(error)
      state.diff = undefined
      renderAll()
    }
  }

  function refreshDiff() {
    const run = () => {
      state.selection = undefined
      renderDiff()
      void loadDiff()
    }
    if (hasUnsavedCommentChanges()) {
      pendingAction = run
      state.modal = { type: "confirm-change" }
      renderModal()
      return
    }
    run()
  }

  function changeDiff(action: () => void) {
    const apply = () => {
      state.selection = undefined
      state.commentEditor = undefined
      state.comments = []
      state.reviewed = new Set()
      state.currentSaved = undefined
      savedSignature = undefined
      action()
      state.modal = undefined
      renderModal()
      void loadDiff()
    }
    if (hasUnsavedCommentChanges()) {
      pendingAction = apply
      state.modal = { type: "confirm-change" }
      renderModal()
      return
    }
    apply()
  }

  function selectSource(value: DiffMode) {
    if (value === state.source) {
      state.modal = undefined
      renderModal()
      return
    }
    changeDiff(() => {
      state.source = value
    })
  }

  function selectBase(value: string | undefined) {
    if (value === state.base) {
      state.modal = undefined
      renderModal()
      return
    }
    changeDiff(() => {
      if (value === undefined) delete state.base
      else state.base = value
    })
  }

  async function searchBranches(search: string) {
    const request = ++branchRequest
    state.branchError = undefined
    try {
      const branches = await api.branches(search)
      if (request !== branchRequest) return
      state.branches = branches
      renderBaseResults()
    } catch (error) {
      if (request !== branchRequest) return
      state.branchError = errorMessage(error)
      renderBaseResults()
    }
  }

  function renderBaseResults() {
    const container = refs.modalRoot.querySelector<HTMLElement>("#base-results")
    if (!container) return
    if (state.branchError) {
      container.innerHTML = `<div class="list-empty error">${escapeHtml(state.branchError)}</div>`
      return
    }
    if (state.branches.length === 0) {
      container.innerHTML = `<div class="list-empty">No branches found</div>`
      return
    }
    container.innerHTML = state.branches.map((branch) =>
      `<button class="list-item ${branch === state.base ? "active" : ""}" data-base="${escapeAttr(branch)}">`
      + `<span class="list-title">${escapeHtml(branch)}</span></button>`).join("")
  }

  function openBaseDialog() {
    if (!state.session.provider.hasBranches) {
      showNotice("Base branches are unavailable.")
      return
    }
    state.branches = []
    state.branchError = undefined
    state.defaultBase = undefined
    state.modal = { type: "base" }
    renderModal()
    void api.defaultBase().then((base) => {
      state.defaultBase = base
      const label = refs.modalRoot.querySelector<HTMLElement>("#base-default-label")
      if (label) label.textContent = base ? `(${base})` : ""
    }).catch(() => {})
    void searchBranches("")
  }

  function openSourceDialog() {
    if (state.session.provider.modes.length <= 1) {
      showNotice("Only one diff source is available.")
      return
    }
    state.modal = { type: "source" }
    renderModal()
  }

  function openSaveDialog() {
    if (!state.session.snapshotsWritable) {
      showNotice("Saving disabled.")
      return
    }
    const saved = state.currentSaved
    const name = saved?.name ?? defaultSnapshotName(state.session.workspace, sourceLabel())
    state.modal = { type: "save", name }
    renderModal()
  }

  async function submitSaveFromForm() {
    const modal = state.modal
    if (!modal || modal.type !== "save") return
    const input = refs.modalRoot.querySelector<HTMLInputElement>("#save-name")
    const name = input?.value ?? modal.name
    modal.name = name
    const all = files()
    if (all.length === 0) {
      modal.error = "There are no changes to save."
      renderModal()
      return
    }
    const request = ++saveRequest
    const current = state.currentSaved
    const opened = current?.opened === true
    try {
      await reviewWrites.flush(current?.id)
      if (request !== saveRequest) return
      const saved = await api.saveReview({
        ...(current === undefined ? {} : { id: current.id }),
        name,
        cwd: opened ? current?.cwd ?? state.session.workspace : state.session.workspace,
        source: opened ? current?.source ?? sourceLabel() : sourceLabel(),
        ...(opened ? (current?.base === undefined ? {} : { base: current.base })
          : (state.base ?? state.diff?.base) === undefined ? {} : { base: state.base ?? state.diff?.base }),
        ...(opened ? (current?.detail === undefined ? {} : { detail: current.detail })
          : (state.diff?.detail === undefined ? {} : { detail: state.diff.detail })),
        files: all,
        reviewed: [...state.reviewed],
        comments: state.comments,
      })
      if (request !== saveRequest) return
      state.currentSaved = {
        id: saved.id,
        name: saved.name,
        reviewed: [...state.reviewed],
        cwd: saved.cwd,
        source: saved.source,
        ...(saved.base === undefined ? {} : { base: saved.base }),
        ...(saved.detail === undefined ? {} : { detail: saved.detail }),
        ...(current?.opened === undefined ? {} : { opened: current.opened }),
      }
      savedSignature = reviewSignature()
      state.modal = undefined
      renderAll()
      showNotice(`Saved “${saved.name}”`)
      const action = pendingAction
      pendingAction = undefined
      action?.()
    } catch (error) {
      if (request !== saveRequest) return
      modal.error = errorMessage(error)
      renderModal()
    }
  }

  function startSave() {
    const operation = submitSaveFromForm()
    saveOperations.add(operation)
    void operation.then(
      () => saveOperations.delete(operation),
      () => saveOperations.delete(operation),
    )
  }

  async function loadSavedReviews() {
    state.savedLoading = true
    state.savedError = undefined
    renderModal()
    try {
      state.savedList = await api.listReviews()
    } catch (error) {
      state.savedList = []
      state.savedError = errorMessage(error)
    } finally {
      state.savedLoading = false
      if (state.modal?.type === "saved") renderModal()
    }
  }

  function openSavedReviews() {
    state.savedList = []
    state.savedLoading = true
    state.savedError = undefined
    state.modal = { type: "saved" }
    renderModal()
    void loadSavedReviews()
  }

  async function openReview(id: string) {
    const request = ++diffRequest
    saveRequest++
    try {
      await Promise.allSettled([...saveOperations])
      await reviewWrites.flush()
      if (request !== diffRequest) return
      const response = await api.openReview(id)
      if (request !== diffRequest) return
      resetImages()
      singleRestore = undefined
      const snapshot = response.snapshot
      state.source = "patch"
      delete state.base
      state.session = {
        ...state.session,
        provider: { modes: ["patch"], initialMode: "patch", label: "Saved", hasBranches: false },
        source: "patch",
        base: undefined,
        snapshot,
      }
      state.diff = response.diff
      state.loading = false
      state.error = undefined
      state.reviewed = new Set(response.summary.reviewed)
      state.comments = [...response.comments]
      state.currentSaved = {
        id: response.summary.id,
        name: response.summary.name,
        reviewed: response.summary.reviewed,
        cwd: response.summary.cwd,
        source: response.summary.source,
        ...(response.summary.base === undefined ? {} : { base: response.summary.base }),
        ...(response.summary.detail === undefined ? {} : { detail: response.summary.detail }),
        opened: true,
      }
      savedSignature = `saved\u0000${response.summary.id}`
      const target = firstUnreviewedFile(response.diff.files, state.reviewed)
      state.selectedFile = target
      state.currentFileIndex = target
      state.selection = undefined
      state.commentEditor = undefined
      state.expanded = allExpandedFileTreeDirectories(buildFileTree(response.diff.files))
      state.modal = undefined
      renderAll(0)
      if (response.diff.files.length > 0) scrollToFile(target)
      showNotice(`Opened “${response.summary.name}”`)
    } catch (error) {
      if (request !== diffRequest) return
      state.savedError = errorMessage(error)
      renderModal()
      if (state.loading) void loadDiff()
    }
  }

  async function deleteReview(id: string) {
    try {
      await api.deleteReview(id)
      state.modal = { type: "saved" }
      state.savedList = []
      state.savedLoading = true
      renderModal()
      showNotice("Deleted saved review")
      await loadSavedReviews()
    } catch (error) {
      state.savedError = errorMessage(error)
      renderModal()
    }
  }

  // ---- themes and keyboard -------------------------------------------------

  async function changeTheme(name: string, mode: "dark" | "light") {
    try {
      const response = await api.updateSettings({ theme: name, mode })
      state.theme = response.theme
      state.session = { ...state.session, theme: response.theme, settings: response.settings }
      applyPalette(response.theme.palette)
      renderAll()
    } catch (error) {
      showToast(errorMessage(error))
    }
  }

  function cycleTheme(step: number) {
    const names = state.session.themes.map((theme) => theme.name)
    if (names.length === 0) return
    const index = names.indexOf(state.theme.name)
    const next = (index + step + names.length) % names.length
    void changeTheme(names[next]!, state.session.settings.mode)
  }

  function toggleDiff() {
    if (window.innerWidth < MIN_SPLIT_WIDTH) {
      showNotice("Split view is unavailable at this width.")
      return
    }
    const next = effectiveView() === "split" ? "unified" : "split"
    state.view = next
    state.session = { ...state.session, settings: { ...state.session.settings, view: next } }
    persistSettings({ view: next })
    renderTopbar()
    renderDiff()
  }

  function toggleTree() {
    if (window.innerWidth < MIN_SPLIT_WIDTH) {
      showNotice("The file tree is hidden at this width.")
      return
    }
    state.treeEnabled = !state.treeEnabled
    state.session = { ...state.session, settings: { ...state.session.settings, tree: state.treeEnabled } }
    persistSettings({ tree: state.treeEnabled })
    renderAll()
  }

  function toggleSingle() {
    const next = !state.single
    const current = activeFileIndex()
    const entered: { fileIndex: number; offset: number; enteredScrollTop?: number } | undefined = next
      ? { fileIndex: current, offset: fileScrollOffset(current) }
      : singleRestore
    const offset = !next && entered?.fileIndex === current
      && entered.enteredScrollTop === refs.pane.scrollTop
      ? entered.offset
      : fileScrollOffset(current)
    if (next) {
      singleRestore = entered
      state.selectedFile = current
    } else {
      singleRestore = undefined
    }
    state.single = next
    state.session = { ...state.session, settings: { ...state.session.settings, single: next } }
    persistSettings({ single: next })
    renderTopbar()
    renderSidebar()
    renderLayout()
    renderDiff()
    renderStatus()
    scrollToFile(current, offset)
    if (next && entered) entered.enteredScrollTop = refs.pane.scrollTop
  }

  function toggleReviewed(fileIndex: number) {
    const file = files()[fileIndex]
    if (!file) return
    const wasReviewed = state.reviewed.has(file.file)
    const next = new Set(state.reviewed)
    if (wasReviewed) next.delete(file.file)
    else next.add(file.file)
    state.reviewed = next
    if (!wasReviewed && state.commentEditor?.anchor.file === file.file) {
      state.commentEditor = undefined
    }
    persistReviewed()
    if (state.single && !wasReviewed) {
      const indices = files().map((_, index) => index)
      const target = movePatchFileIndex(indices, fileIndex, 1)
      if (target !== undefined && target !== fileIndex) {
        state.selectedFile = target
        renderTopbar()
        renderSidebar()
        renderLayout()
        renderDiff()
        renderStatus()
        scrollToFile(target)
        return
      }
    }
    renderTopbar()
    renderSidebar()
    renderDiff()
    renderStatus()
    // Collapsing removes the file body; re-anchor to its header instead of
    // keeping the old scroll offset, which would land deeper in the diff.
    if (!wasReviewed) scrollToFile(fileIndex)
  }

  function selectFile(fileIndex: number) {
    state.selectedFile = fileIndex
    state.currentFileIndex = fileIndex
    const selection = fileTreeFileSelection(buildFileTree(files()), fileIndex)
    if (selection) {
      const next = new Set(state.expanded)
      for (const id of selection.expandedNodes) next.add(id)
      state.expanded = next
    }
    renderSidebar()
    updateSidebarHighlight()
  }

  function fileScrollOffset(fileIndex: number) {
    const section = refs.pane.querySelector<HTMLElement>(`.file-section[data-file-index="${fileIndex}"]`)
    if (!section) return 0
    const top = section.getBoundingClientRect().top - refs.pane.getBoundingClientRect().top + refs.pane.scrollTop
    return refs.pane.scrollTop - top
  }

  function scrollToFile(fileIndex: number, offset = 0) {
    selectFile(fileIndex)
    let section = refs.pane.querySelector<HTMLElement>(`.file-section[data-file-index="${fileIndex}"]`)
    if (!section && state.single) {
      renderTopbar()
      renderSidebar()
      renderLayout()
      renderDiff()
      renderStatus()
      section = refs.pane.querySelector<HTMLElement>(`.file-section[data-file-index="${fileIndex}"]`)
    }
    if (!section) return
    const top = section.getBoundingClientRect().top - refs.pane.getBoundingClientRect().top + refs.pane.scrollTop
    programmaticScroll(() => {
      refs.pane.scrollTop = Math.max(0, top + offset)
    })
  }

  function moveFile(offset: number) {
    const indices = files().map((_, index) => index)
    const next = movePatchFileIndex(indices, activeFileIndex(), offset)
    if (next !== undefined) scrollToFile(next)
  }

  function moveHunk(offset: number) {
    const nodes = [...refs.pane.querySelectorAll<HTMLElement>(".hunk-row")]
    if (nodes.length === 0) return
    const base = refs.pane.getBoundingClientRect().top
    const header = refs.pane.querySelector<HTMLElement>(".file-header")
    const inset = (header?.getBoundingClientRect().height ?? 0) + 2
    const current = refs.pane.scrollTop + inset
    const positions = nodes.map((node) => node.getBoundingClientRect().top - base + refs.pane.scrollTop)
    const target = offset > 0
      ? positions.find((position) => position > current)
      : positions.findLast((position) => position < current - 1)
    if (target !== undefined) {
      programmaticScroll(() => {
        refs.pane.scrollTop = Math.max(0, target - inset)
      })
    }
  }

  function lineHeight() {
    const row = refs.pane.querySelector<HTMLElement>(".diff-row")
    return row ? Math.max(1, row.getBoundingClientRect().height) : 20
  }

  function scrollByLines(direction: number) {
    refs.pane.scrollTop += direction * state.session.settings.scrollLines * lineHeight()
  }

  function page(direction: number, divisor = 1) {
    refs.pane.scrollTop += direction * Math.max(1, refs.pane.clientHeight / divisor) * 0.9
  }

  function scrollToEdge(edge: "top" | "bottom") {
    refs.pane.scrollTop = edge === "top" ? 0 : refs.pane.scrollHeight
  }

  function openHelp() {
    state.modal = { type: "help" }
    renderModal()
  }

  function openCommentsFromKey() {
    openCommentList()
  }

  // ---- images --------------------------------------------------------------

  async function ensureImages() {
    const request = imageRequest
    for (const node of refs.pane.querySelectorAll<HTMLElement>(".image-preview")) {
      const file = node.dataset.imageFile
      if (!file) continue
      const error = state.imageErrors.get(file)
      if (error) {
        node.classList.add("error")
        node.textContent = `Could not load image: ${error}`
        continue
      }
      let url = state.imageUrls.get(file)
      if (!url) {
        try {
          const loaded = await api.image(file)
          if (request !== imageRequest) {
            URL.revokeObjectURL(loaded)
            continue
          }
          url = loaded
          state.imageUrls.set(file, url)
        } catch (caught) {
          if (request !== imageRequest) continue
          state.imageErrors.set(file, errorMessage(caught))
          node.classList.add("error")
          node.textContent = `Could not load image: ${errorMessage(caught)}`
          continue
        }
      }
      if (request !== imageRequest || !node.isConnected) continue
      node.innerHTML = `<img src="${escapeAttr(url)}" alt="${escapeAttr(file)}">`
        + `<div class="image-meta"><span>${escapeHtml(file)}</span><span class="muted">Click to enlarge</span></div>`
    }
  }

  // ---- dialogs -------------------------------------------------------------

  function modalFrame(title: string, body: string, footer = "") {
    return `<div class="modal-overlay"><div class="modal" role="dialog" aria-modal="true" aria-label="${escapeAttr(title)}">`
      + `<div class="modal-header"><h2>${escapeHtml(title)}</h2>`
      + `<button class="icon-btn" data-close title="Close">✕</button></div>`
      + `<div class="modal-body">${body}</div>`
      + (footer ? `<div class="modal-footer">${footer}</div>` : "")
      + `</div></div>`
  }

  function renderModal() {
    const modal = state.modal
    if (!modal) {
      refs.modalRoot.innerHTML = ""
      return
    }
    switch (modal.type) {
      case "source": {
        const items = state.session.provider.modes.map((mode) => {
          const label = SOURCE_LABELS[mode]
          return `<button class="list-item ${mode === state.source ? "active" : ""}" data-source="${mode}">`
            + `<span class="list-title">${escapeHtml(label.label)}</span>`
            + `<span class="list-desc">${escapeHtml(label.description)}</span></button>`
        }).join("")
        const baseItem = state.session.provider.hasBranches
          ? `<button class="list-item" data-action="base"><span class="list-title">Base</span>`
            + `<span class="list-desc">${escapeHtml(state.error ? "Unavailable" : state.diff?.base ?? "Choose…")}</span></button>`
          : ""
        refs.modalRoot.innerHTML = modalFrame("Diff source", `<div class="list">${items}${baseItem}</div>`)
        break
      }
      case "base": {
        const defaultName = state.defaultBase ? `(${state.defaultBase})` : ""
        refs.modalRoot.innerHTML = modalFrame(
          "Base branch",
          `<div class="search-row"><input id="base-search" class="input" data-autofocus type="search" `
          + `placeholder="Search branches…" autocomplete="off"></div>`
          + `<div class="list">`
          + `<button class="list-item ${state.base === undefined ? "active" : ""}" data-base="">`
          + `<span class="list-title">Auto (default)</span> <span class="list-desc" id="base-default-label">${escapeHtml(defaultName)}</span>`
          + `</button></div>`
          + `<div class="list" id="base-results"><div class="list-empty">Loading branches…</div></div>`,
          `<button class="btn" data-close>Cancel</button>`,
        )
        renderBaseResults()
        break
      }
      case "help": {
        const rows: [string, string][] = [
          ["j / k, arrows", "Scroll"],
          ["PgUp / PgDn, Ctrl+B / Ctrl+F", "Page up/down"],
          ["Ctrl+U / Ctrl+D", "Half-page up/down"],
          ["gg / G, Home / End", "Start/end"],
          ["[ / ]", "Previous/next hunk"],
          ["n / p", "Next/previous file"],
          ["b", "Toggle file tree"],
          ["s", "Toggle single-file mode"],
          ["v", "Toggle split/unified view"],
          ["d", "Choose source or base"],
          ["t / T", "Next/previous color theme"],
          ["m", "Mark current file reviewed"],
          ["C", "Comment selected lines"],
          ["c", "Comment list"],
          ["e", "Export comments"],
          ["Ctrl+S / S", "Save a named review snapshot"],
          ["r", "Open saved reviews"],
          ["?", "Help"],
          ["Esc", "Close dialog or clear selection"],
          ["Mouse", "Select text natively; drag line numbers to select lines"],
        ]
        const grid = rows.map(([key, label]) =>
          `<div class="help-key">${escapeHtml(key)}</div><div class="help-label">${escapeHtml(label)}</div>`).join("")
        refs.modalRoot.innerHTML = modalFrame("Help", `<div class="help-grid">${grid}</div>`)
        break
      }
      case "theme": {
        const mode = state.session.settings.mode
        const themes = state.session.themes.map((theme) =>
          `<button class="theme-item ${theme.name === state.theme.name ? "active" : ""}" data-theme="${escapeAttr(theme.name)}">`
          + `<span>${escapeHtml(theme.label)}</span>`
          + `<span class="theme-id">${escapeHtml(theme.name)}</span></button>`).join("")
        refs.modalRoot.innerHTML = modalFrame(
          "Theme",
          `<div class="mode-row">`
          + `<button class="btn ${mode === "dark" ? "active" : ""}" data-mode="dark">Dark</button>`
          + `<button class="btn ${mode === "light" ? "active" : ""}" data-mode="light">Light</button>`
          + `<span class="muted">Current: ${escapeHtml(state.theme.label)}</span></div>`
          + `<div class="theme-grid">${themes}</div>`,
        )
        break
      }
      case "save": {
        refs.modalRoot.innerHTML = modalFrame(
          "Save review",
          `<form id="save-form" class="form">`
          + `<label class="form-label" for="save-name">Review name</label>`
          + `<input id="save-name" class="input" data-autofocus type="text" maxlength="80" `
          + `value="${escapeAttr(modal.name)}" autocomplete="off">`
          + (modal.error ? `<div class="form-error">${escapeHtml(modal.error)}</div>`
            : `<div class="form-hint">Saves the diff, reviewed state and comments together.</div>`)
          + `</form>`,
          `<button class="btn" data-close>Cancel</button>`
          + `<button class="btn primary" data-save-review>Save</button>`,
        )
        break
      }
      case "saved": {
        let body = ""
        if (state.savedLoading) body = `<div class="list-empty">Loading saved reviews…</div>`
        else if (state.savedError) body = `<div class="list-empty error">${escapeHtml(state.savedError)}</div>`
        else if (state.savedList.length === 0) {
          body = `<div class="list-empty">No saved reviews yet. Press Ctrl+S to save the current diff.</div>`
        } else {
          body = `<div class="list">${state.savedList.map((item) =>
            `<div class="review-item">`
            + `<button class="review-main" data-open-review="${escapeAttr(item.id)}">`
            + `<span class="list-title">${escapeHtml(item.name)}</span>`
            + `<span class="review-meta">${escapeHtml(formatTimestamp(item.updatedAt))} · ${escapeHtml(item.source)}`
            + ` · ${item.reviewed.length}/${item.fileCount} reviewed · ${item.commentCount ?? 0} comments`
            + ` · ${escapeHtml(formatBytes(item.bytes))}</span></button>`
            + `<button class="btn small danger" data-delete-review="${escapeAttr(item.id)}">Delete</button>`
            + `</div>`).join("")}</div>`
        }
        refs.modalRoot.innerHTML = modalFrame("Saved reviews", body)
        break
      }
      case "delete-review": {
        refs.modalRoot.innerHTML = modalFrame(
          "Delete saved review",
          `<p>Delete “${escapeHtml(modal.item.name)}”?</p>`
          + `<p class="muted">The saved diff will be removed from disk.</p>`,
          `<button class="btn" data-close>Cancel</button>`
          + `<button class="btn danger" data-confirm-delete-review="${escapeAttr(modal.item.id)}">Delete</button>`,
        )
        break
      }
      case "comments": {
        const items = sortedComments().map((comment) =>
          `<div class="comment-list-item">`
          + `<button class="comment-list-main" data-show-comment="${escapeAttr(comment.id)}">`
          + `<span class="list-title">${escapeHtml(commentLabel(comment))}</span>`
          + `<span class="list-desc">${escapeHtml(commentPreview(comment))}</span></button>`
          + `<button class="btn small" data-edit-comment="${escapeAttr(comment.id)}">Edit</button>`
          + `<button class="btn small danger" data-delete-comment="${escapeAttr(comment.id)}">Delete</button>`
          + `</div>`).join("")
        refs.modalRoot.innerHTML = modalFrame("Comments", `<div class="list">${items}</div>`)
        break
      }
      case "export": {
        const markdown = exportMarkdown()
        refs.modalRoot.innerHTML = modalFrame(
          "Export comments",
          `<div class="form">`
          + `<label class="form-label" for="export-filename">Markdown filename</label>`
          + `<input id="export-filename" class="input" type="text" value="${escapeAttr(modal.filename)}" autocomplete="off">`
          + `<pre class="export-preview">${escapeHtml(markdown)}</pre></div>`,
          `<button class="btn" data-close>Cancel</button>`
          + `<button class="btn" data-export-copy>Copy to clipboard</button>`
          + `<button class="btn primary" data-export-download>Download</button>`,
        )
        break
      }
      case "comment-delete": {
        const comment = state.comments.find((item) => item.id === modal.id)
        refs.modalRoot.innerHTML = modalFrame(
          "Delete comment",
          `<p>Delete this comment${comment ? ` on ${escapeHtml(commentLabel(comment))}` : ""}?</p>`,
          `<button class="btn" data-close>Cancel</button>`
          + `<button class="btn danger" data-confirm-delete-comment="${escapeAttr(modal.id)}">Delete</button>`,
        )
        break
      }
      case "confirm-change": {
        const draft = hasCommentDraft(state.commentEditor, state.comments)
        const unsavedComments = state.comments.length > 0 && !state.currentSaved
        const canSave = state.session.snapshotsWritable && !draft
        const summary = draft
          ? (unsavedComments
            ? `You have ${state.comments.length} unsaved comment${state.comments.length === 1 ? "" : "s"}`
              + " and an uncommitted comment draft."
            : "You have an uncommitted comment draft.")
          : `You have ${state.comments.length} unsaved comment${state.comments.length === 1 ? "" : "s"}.`
        const guidance = draft
          ? "Save or discard the comment before leaving this diff."
          : "Save them with a review before leaving this diff, or discard them."
        refs.modalRoot.innerHTML = modalFrame(
          "Unsaved comments",
          `<p>${summary} ${guidance}</p>`,
          `<button class="btn" data-confirm-change-cancel>Cancel</button>`
          + `<button class="btn danger" data-confirm-change-discard>Discard</button>`
          + (canSave ? `<button class="btn primary" data-confirm-change-save>Save review</button>` : ""),
        )
        break
      }
      case "image": {
        refs.modalRoot.innerHTML = modalFrame(
          modal.file,
          `<div class="image-enlarge"><img src="${escapeAttr(modal.url)}" alt="${escapeAttr(modal.file)}"></div>`,
        )
        break
      }
    }
    const focus = refs.modalRoot.querySelector<HTMLElement>("[data-autofocus]")
    if (focus) {
      focus.focus()
      if (focus instanceof HTMLTextAreaElement) focus.setSelectionRange(focus.value.length, focus.value.length)
    }
  }

  // ---- event wiring --------------------------------------------------------

  refs.sidebar.addEventListener("click", (event) => {
    const target = event.target as HTMLElement
    const mark = target.closest<HTMLElement>("[data-mark-file]")
    if (mark) {
      event.stopPropagation()
      toggleReviewed(Number(mark.dataset.markFile))
      return
    }
    const fileRow = target.closest<HTMLElement>("[data-tree-file]")
    if (fileRow) {
      scrollToFile(Number(fileRow.dataset.treeFile))
      return
    }
    const dirRow = target.closest<HTMLElement>("[data-tree-dir]")
    if (dirRow) {
      const id = Number(dirRow.dataset.treeDir)
      state.expanded = toggleFileTreeDirectory(buildFileTree(files()), state.expanded, id)
      renderSidebar()
    }
  })

  refs.pane.addEventListener("click", (event) => {
    const target = event.target as HTMLElement
    if (target.closest("[data-cancel-comment]")) {
      cancelCommentEditor()
      return
    }
    const mark = target.closest<HTMLElement>("[data-mark-file]")
    if (mark) {
      toggleReviewed(Number(mark.dataset.markFile))
      return
    }
    const edit = target.closest<HTMLElement>("[data-edit-comment]")
    if (edit) {
      const comment = state.comments.find((item) => item.id === edit.dataset.editComment)
      if (comment) openCommentEditor(comment)
      return
    }
    const del = target.closest<HTMLElement>("[data-delete-comment]")
    if (del) {
      state.modal = { type: "comment-delete", id: del.dataset.deleteComment! }
      renderModal()
      return
    }
    const refresh = target.closest<HTMLElement>("[data-action='refresh']")
    if (refresh) {
      refreshDiff()
      return
    }
    const header = target.closest<HTMLElement>("[data-file-header]")
    if (header) {
      selectFile(Number(header.dataset.fileHeader))
      return
    }
    const image = target.closest<HTMLElement>("[data-image-file]")
    if (image?.dataset.imageFile) {
      const file = image.dataset.imageFile
      const url = state.imageUrls.get(file)
      if (url) {
        state.modal = { type: "image", file, url }
        renderModal()
      }
      return
    }
    const section = target.closest<HTMLElement>(".file-section")
    if (section) {
      selectFile(Number(section.dataset.fileIndex))
    }
  })

  refs.pane.addEventListener("submit", (event) => {
    const form = event.target as HTMLElement
    if (form.id !== "inline-comment-form") return
    event.preventDefault()
    saveCommentFromForm()
  })

  refs.pane.addEventListener("input", (event) => {
    if (!state.commentEditor) return
    const form = (event.target as HTMLElement).closest<HTMLFormElement>("#inline-comment-form")
    if (form) syncCommentEditorFields(form)
  })

  refs.pane.addEventListener("keydown", (event) => {
    if (!state.commentEditor) return
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      cancelCommentEditor()
      return
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      event.stopPropagation()
      saveCommentFromForm()
    }
  })

  refs.pane.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-comment-line]")
    if (!target) return
    event.preventDefault()
    const fileIndex = Number(target.dataset.fileIndex)
    const hunkIndex = Number(target.dataset.hunkIndex)
    const line = Number(target.dataset.commentLine)
    dragState = { fileIndex, hunkIndex, anchorLine: line, moved: false }
    state.selection = { fileIndex, hunkIndex, startLine: line, endLine: line }
    paintSelectionDom()
    renderStatus()
  })

  refs.pane.addEventListener("mouseover", (event) => {
    if (!dragState) return
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-comment-line]")
    if (!target) return
    const fileIndex = Number(target.dataset.fileIndex)
    const hunkIndex = Number(target.dataset.hunkIndex)
    if (fileIndex !== dragState.fileIndex || hunkIndex !== dragState.hunkIndex) return
    const line = Number(target.dataset.commentLine)
    if (line !== dragState.anchorLine) dragState.moved = true
    state.selection = {
      fileIndex,
      hunkIndex,
      startLine: Math.min(dragState.anchorLine, line),
      endLine: Math.max(dragState.anchorLine, line),
    }
    paintSelectionDom()
  })

  window.addEventListener("mouseup", () => {
    if (!dragState) return
    dragState = undefined
    renderStatus()
  })

  refs.pane.addEventListener("dblclick", (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-comment-line]")
    if (!target) return
    const fileIndex = Number(target.dataset.fileIndex)
    const hunkIndex = Number(target.dataset.hunkIndex)
    const line = Number(target.dataset.commentLine)
    state.selection = { fileIndex, hunkIndex, startLine: line, endLine: line }
    openCommentEditorForSelection()
  })

  refs.pane.addEventListener("wheel", (event) => {
    const speed = state.session.settings.scrollWheel
    if (speed === 1 || event.ctrlKey || event.deltaY === 0) return
    event.preventDefault()
    const unit = event.deltaMode === 1 ? lineHeight() : event.deltaMode === 2 ? refs.pane.clientHeight : 1
    refs.pane.scrollTop += event.deltaY * unit * speed
  }, { passive: false })

  refs.pane.addEventListener("scroll", () => {
    if (navigating) return
    const viewportTop = viewportFileIndex()
    if (state.selectedFile !== undefined) {
      const section = refs.pane.querySelector<HTMLElement>(
        `.file-section[data-file-index="${state.selectedFile}"]`,
      )
      if (section) {
        const paneRect = refs.pane.getBoundingClientRect()
        const rect = section.getBoundingClientRect()
        const visible = rect.bottom > paneRect.top + 2 && rect.top < paneRect.bottom - 2
        if (visible) {
          state.currentFileIndex = state.selectedFile
          updateSidebarHighlight()
          return
        }
      }
      state.selectedFile = undefined
    }
    state.currentFileIndex = viewportTop
    updateSidebarHighlight()
  })

  function closeModal() {
    if (state.modal?.type === "save") saveRequest++
    if (state.modal?.type === "confirm-change" || state.modal?.type === "save") {
      pendingAction = undefined
    }
    state.modal = undefined
    renderModal()
  }

  refs.modalRoot.addEventListener("click", (event) => {
    const target = event.target as HTMLElement
    const modal = state.modal
    if (!modal) return
    if (target.classList.contains("modal-overlay")) {
      if (modal.type !== "save" && modal.type !== "export") closeModal()
      return
    }
    if (target.closest("[data-close]")) {
      closeModal()
      return
    }
    const source = target.closest<HTMLElement>("[data-source]")
    if (source) {
      selectSource(source.dataset.source as DiffMode)
      return
    }
    const base = target.closest<HTMLElement>("[data-base]")
    if (base) {
      selectBase(base.dataset.base ? base.dataset.base : undefined)
      return
    }
    if (target.closest("[data-action='base']")) {
      state.modal = undefined
      openBaseDialog()
      return
    }
    const theme = target.closest<HTMLElement>("[data-theme]")
    if (theme) {
      void changeTheme(theme.dataset.theme!, state.session.settings.mode)
      return
    }
    const mode = target.closest<HTMLElement>("[data-mode]")
    if (mode) {
      const value = mode.dataset.mode === "light" ? "light" : "dark"
      void changeTheme(state.theme.name, value)
      return
    }
    const openReviewButton = target.closest<HTMLElement>("[data-open-review]")
    if (openReviewButton) {
      void openReview(openReviewButton.dataset.openReview!)
      return
    }
    const deleteReviewButton = target.closest<HTMLElement>("[data-delete-review]")
    if (deleteReviewButton) {
      const item = state.savedList.find((review) => review.id === deleteReviewButton.dataset.deleteReview)
      if (item) {
        state.modal = { type: "delete-review", item }
        renderModal()
      }
      return
    }
    const confirmDeleteReview = target.closest<HTMLElement>("[data-confirm-delete-review]")
    if (confirmDeleteReview) {
      void deleteReview(confirmDeleteReview.dataset.confirmDeleteReview!)
      return
    }
    const showComment = target.closest<HTMLElement>("[data-show-comment]")
    if (showComment) {
      jumpToComment(showComment.dataset.showComment!)
      return
    }
    const editComment = target.closest<HTMLElement>("[data-edit-comment]")
    if (editComment) {
      const comment = state.comments.find((item) => item.id === editComment.dataset.editComment)
      if (comment) openCommentEditor(comment)
      return
    }
    const deleteCommentButton = target.closest<HTMLElement>("[data-delete-comment]")
    if (deleteCommentButton) {
      state.modal = { type: "comment-delete", id: deleteCommentButton.dataset.deleteComment! }
      renderModal()
      return
    }
    const confirmDeleteComment = target.closest<HTMLElement>("[data-confirm-delete-comment]")
    if (confirmDeleteComment) {
      deleteComment(confirmDeleteComment.dataset.confirmDeleteComment!)
      return
    }
    if (target.closest("[data-save-review]")) {
      startSave()
      return
    }
    if (target.closest("[data-export-download]")) {
      if (modal.type !== "export") return
      const input = refs.modalRoot.querySelector<HTMLInputElement>("#export-filename")
      downloadMarkdown(input?.value ?? modal.filename, exportMarkdown())
      return
    }
    if (target.closest("[data-export-copy]")) {
      void copyExport()
      return
    }
    if (target.closest("[data-confirm-change-save]")) {
      openSaveDialog()
      return
    }
    if (target.closest("[data-confirm-change-discard]")) {
      state.comments = []
      const action = pendingAction
      pendingAction = undefined
      state.modal = undefined
      renderModal()
      action?.()
      return
    }
    if (target.closest("[data-confirm-change-cancel]")) {
      closeModal()
    }
  })

  refs.modalRoot.addEventListener("submit", (event) => {
    event.preventDefault()
    const form = event.target as HTMLElement
    if (form.id === "save-form") startSave()
  })

  refs.modalRoot.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement
    const modal = state.modal
    if (!modal) return
    if (target.id === "base-search") {
      void searchBranches(target.value)
    } else if (target.id === "save-name" && modal.type === "save") {
      modal.name = target.value
    } else if (target.id === "export-filename" && modal.type === "export") {
      modal.filename = target.value
    }
  })

  document.addEventListener("keydown", (event) => {
    const key = event.key
    if (state.modal) {
      if (key === "Escape") {
        event.preventDefault()
        closeModal()
      }
      return
    }
    if (isEditable(event.target)) return
    const ctrl = event.ctrlKey || event.metaKey
    if (event.key === "Escape") {
      if (state.selection || state.commentSelecting) {
        clearCommentSelection()
      }
      return
    }
    if (key === "Enter") {
      if (state.selection || state.commentSelecting) {
        event.preventDefault()
        openCommentFromSelectionOrMode()
      }
      return
    }
    if (ctrl && event.code === "KeyS" || (!ctrl && !event.altKey && key === "S")) {
      event.preventDefault()
      openSaveDialog()
      return
    }
    if (ctrl && event.code === "KeyF" || key === "PageDown") {
      event.preventDefault()
      page(1)
      return
    }
    if (ctrl && event.code === "KeyB" || key === "PageUp") {
      event.preventDefault()
      page(-1)
      return
    }
    if (ctrl && event.code === "KeyD") {
      event.preventDefault()
      page(1, 2)
      return
    }
    if (ctrl && event.code === "KeyU") {
      event.preventDefault()
      page(-1, 2)
      return
    }
    if (ctrl || event.altKey) return
    if (key === "j" || key === "ArrowDown") {
      event.preventDefault()
      scrollByLines(1)
      return
    }
    if (key === "k" || key === "ArrowUp") {
      event.preventDefault()
      scrollByLines(-1)
      return
    }
    if (key === "Home" || (key === "g" && !event.shiftKey)) {
      event.preventDefault()
      if (key === "Home" || lastG) {
        scrollToEdge("top")
        lastG = false
        clearTimeout(gTimer)
      } else {
        lastG = true
        clearTimeout(gTimer)
        gTimer = setTimeout(() => (lastG = false), 600)
      }
      return
    }
    lastG = false
    if (key === "End" || (key === "G" && event.shiftKey)) {
      event.preventDefault()
      scrollToEdge("bottom")
      return
    }
    if (key === "]") {
      event.preventDefault()
      moveHunk(1)
      return
    }
    if (key === "[") {
      event.preventDefault()
      moveHunk(-1)
      return
    }
    if (key === "n" || (key === "ArrowDown" && event.metaKey)) {
      event.preventDefault()
      moveFile(1)
      return
    }
    if (key === "p" || (key === "ArrowUp" && event.metaKey)) {
      event.preventDefault()
      moveFile(-1)
      return
    }
    if (key === "b") {
      event.preventDefault()
      toggleTree()
      return
    }
    if (key === "s") {
      event.preventDefault()
      toggleSingle()
      return
    }
    if (key === "d") {
      event.preventDefault()
      openSourceDialog()
      return
    }
    if (key === "v") {
      event.preventDefault()
      toggleDiff()
      return
    }
    if (key === "m") {
      event.preventDefault()
      const index = activeFileIndex()
      if (index !== undefined) toggleReviewed(index)
      return
    }
    if (key === "t") {
      event.preventDefault()
      cycleTheme(1)
      return
    }
    if (key === "T") {
      event.preventDefault()
      cycleTheme(-1)
      return
    }
    if (key === "C") {
      event.preventDefault()
      openCommentFromSelectionOrMode()
      return
    }
    if (key === "c") {
      event.preventDefault()
      openCommentsFromKey()
      return
    }
    if (key === "e") {
      event.preventDefault()
      openExport()
      return
    }
    if (key === "r") {
      event.preventDefault()
      openSavedReviews()
      return
    }
    if (key === "?") {
      event.preventDefault()
      openHelp()
      return
    }
    if (key === "q") {
      event.preventDefault()
      showNotice("Close the browser tab to leave ocdiff.")
    }
  })

  window.addEventListener("beforeunload", (event) => {
    const pending = reviewWrites.hasPending || saveOperations.size > 0
    void reviewWrites.flush()
    if (pending || hasUnsavedCommentChanges()
      || (state.reviewed.size > 0 && !state.currentSaved)) {
      event.preventDefault()
      event.returnValue = ""
    }
  })

  window.addEventListener("pagehide", () => {
    void reviewWrites.flush()
  })

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void reviewWrites.flush()
  })

  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      renderLayout()
      renderTopbar()
      renderDiff()
      renderSidebar()
      renderStatus()
    }, 150)
  })

  if (commentTemplate().missingBody) {
    showNotice("comment_format.md needs {{COMMENT}}; using the default template.")
  }
  await loadDiff()
}

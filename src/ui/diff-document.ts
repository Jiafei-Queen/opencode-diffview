/**
 * Shared logical diff document and screen mapping. The Vim controller and the
 * OpenCode comment selection both read the same model so anchors stay stable.
 */
export {
  buildVimDocument as buildDiffDocument,
  selectionCursorRange,
  type DocumentFile,
  type VimCursor,
  type VimDocument,
  type VimLine,
  type VimSelection,
} from "./vim/document"
export { positionAt, type ScreenPosition } from "./vim/render"
export { applySelection, gutterLineAt } from "./vim/render"

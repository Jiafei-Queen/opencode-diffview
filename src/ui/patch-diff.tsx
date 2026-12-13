/** @jsxImportSource @opentui/solid */
import {
  BoxRenderable,
  CodeRenderable,
  DiffRenderable,
  getTreeSitterClient,
  type ColorInput,
  type DiffGutterOptions,
  type OnHighlightCallback,
  type Renderable,
  type ScrollBoxRenderable,
  type SimpleHighlight,
} from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { useRenderer } from "@opentui/solid"
import { batch, createEffect, createMemo, createSignal, For, onCleanup, Show, splitProps } from "solid-js"
import { patchRows, splitAddedPatch, splitHunkPatch, splitPatchHunks, type AddedPatchChunk } from "../util/diff"

export interface PatchDiffRef {
  readonly hunks: () => readonly (DiffRenderable | BoxRenderable)[]
}

export type PatchCardPlacement = {
  readonly hunkIndex: number
  /** Content lines of the hunk rendered before the card. */
  readonly contentBefore: number
  readonly render: () => JSX.Element
}

export type PatchIndicators = {
  readonly gutter: ColorInput
  readonly content: ColorInput
  /** Hunk index to rendered row indexes. */
  readonly rows: ReadonlyMap<number, readonly number[]>
}

const VIRTUAL_MIN_LINES = 3000
const VIRTUAL_CHUNK_LINES = 128

type Props = Omit<JSX.IntrinsicElements["diff"], "diff" | "lineNumberBg" | "ref"> & {
  diff: string
  hunkFg: ColorInput
  lineNumberBg: ColorInput
  ref?: (value: PatchDiffRef) => void
  scroll?: () => ScrollBoxRenderable | undefined
  gutterPadding?: number
  card?: PatchCardPlacement
  indicators?: PatchIndicators
  /** Comment-selection rows; these override saved-comment tints. */
  selection?: PatchIndicators
}

type Segment =
  | {
      readonly kind: "hunk"
      readonly key: string
      readonly hunkIndex: number
      readonly header?: string
      readonly patch: string
      /** First rendered row of this segment within the original hunk. */
      readonly rowStart: number
      /** Rendered rows in this segment. */
      readonly rows: number
    }
  | { readonly kind: "card"; readonly key: string }

export function PatchDiff(props: Props) {
  const [local, diffProps] = splitProps(props, ["diff", "hunkFg", "lineNumberBg", "ref", "scroll", "gutterPadding", "card", "indicators", "selection"])
  // DiffRenderable treats an omitted view as unified, so mirror that default.
  const unified = () => props.view !== "split"
  const hunks = createMemo(() => splitPatchHunks(local.diff, unified()))
  const chunks = createMemo(() => {
    if (!local.scroll || local.card) return
    const result = splitAddedPatch(local.diff, VIRTUAL_CHUNK_LINES)
    return result && lineCount(result) > VIRTUAL_MIN_LINES ? result : undefined
  })
  const gutter = createMemo((): DiffGutterOptions => {
    const items = chunks()
    const paddingLeft = 1 + (local.gutterPadding ?? 0)
    if (items) return { paddingLeft, minDigits: String(lineCount(items)).length }
    const last = [...local.diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].flatMap((match) => [
      Number(match[1]) + Number(match[2] ?? 1) - 1,
      Number(match[3]) + Number(match[4] ?? 1) - 1,
    ])
    return { paddingLeft, minDigits: String(Math.max(1, ...last)).length }
  })
  const segments = createMemo((): Segment[] => {
    // Reading indicators keeps hunk identity tied to the tinted rows. When a
    // comment is deleted the hunk is recreated with its default diff colors
    // instead of trying to reconstruct the per-line background.
    local.indicators
    const card = local.card
    const result: Segment[] = []
    for (const [index, hunk] of hunks().entries()) {
      const header = index > 0 ? hunk.header : undefined
      if (card?.hunkIndex === index) {
        const split = splitHunkPatch(hunk.patch, card.contentBefore)
        if (split) {
          const beforeRows = patchRows(split.before, unified())
          result.push({
            kind: "hunk", key: `h${index}-a`, hunkIndex: index, header, rowStart: 0,
            patch: split.before, rows: beforeRows,
          })
          result.push({ kind: "card", key: `card-${index}` })
          if (split.after) {
            result.push({
              kind: "hunk", key: `h${index}-b`, hunkIndex: index, rowStart: beforeRows,
              patch: split.after, rows: patchRows(split.after, unified()),
            })
          }
          continue
        }
      }
      result.push({
        kind: "hunk", key: `h${index}`, hunkIndex: index, header, rowStart: 0,
        patch: hunk.patch, rows: hunk.rows ?? patchRows(hunk.patch, unified()),
      })
    }
    return result
  })
  const nodes = new Map<string, DiffRenderable>()
  const applied = new Map<DiffRenderable, Set<number>>()
  let virtualRoot: BoxRenderable | undefined
  local.ref?.({
    hunks: () => {
      if (chunks()) return virtualRoot && !virtualRoot.isDestroyed ? [virtualRoot] : []
      const byHunk = new Map<number, DiffRenderable>()
      for (const segment of segments()) {
        if (segment.kind !== "hunk") continue
        const node = nodes.get(segment.key)
        if (node && !node.isDestroyed && !byHunk.has(segment.hunkIndex)) byHunk.set(segment.hunkIndex, node)
      }
      return [...byHunk.entries()].sort(([left], [right]) => left - right).map(([, node]) => node)
    },
  })
  const paintIndicators = (node: DiffRenderable, hunkIndex: number, rowStart: number, rowCount: number) => {
    const previous = applied.get(node)
    if (previous) {
      for (const row of previous) node.clearLineColor(row)
      applied.delete(node)
    }
    // Selection wins over the saved-comment tint when their rows overlap.
    const colors = new Map<number, { gutter: ColorInput; content: ColorInput }>()
    if (local.indicators) {
      for (const row of local.indicators.rows.get(hunkIndex) ?? []) {
        colors.set(row, { gutter: local.indicators.gutter, content: local.indicators.content })
      }
    }
    if (local.selection) {
      for (const row of local.selection.rows.get(hunkIndex) ?? []) {
        colors.set(row, { gutter: local.selection.gutter, content: local.selection.content })
      }
    }
    const localRows = [...colors.entries()]
      .filter(([row]) => row >= rowStart && row < rowStart + rowCount)
      .map(([row, color]) => [row - rowStart, color] as const)
    if (localRows.length === 0) return
    for (const [row, color] of localRows) node.setLineColor(row, color)
    applied.set(node, new Set(localRows.map(([row]) => row)))
  }
  const register = (
    key: string,
    hunkIndex: number,
    rowStart: number,
    rowCount: number,
    node: DiffRenderable,
  ) => {
    nodes.set(key, node)
    paintIndicators(node, hunkIndex, rowStart, rowCount)
    onCleanup(() => {
      nodes.delete(key)
      applied.delete(node)
    })
  }
  createEffect(() => {
    local.indicators
    local.selection
    for (const segment of segments()) {
      if (segment.kind !== "hunk") continue
      const node = nodes.get(segment.key)
      if (node && !node.isDestroyed) paintIndicators(node, segment.hunkIndex, segment.rowStart, segment.rows)
    }
  })
  return (
    <Show when={chunks()} fallback={
      <For each={segments()}>{(segment) => segment.kind === "card"
        ? <box width="100%">{local.card!.render()}</box>
        : <>
          <Show when={segment.header !== undefined}>
            <box width="100%" height={1} backgroundColor={local.lineNumberBg}>
              <text fg={local.hunkFg} bg={local.lineNumberBg}>{` ${segment.header}`}</text>
            </box>
          </Show>
          <diff {...diffProps} ref={(node: DiffRenderable) => register(
            segment.key, segment.hunkIndex, segment.rowStart, segment.rows, node)}
            diff={segment.patch} minHeight={segment.rows} lineNumberBg={local.lineNumberBg} gutter={gutter()} />
        </>}</For>
    }>
      {(items) => <VirtualAddedPatch chunks={items()} scroll={local.scroll!} diffProps={diffProps}
        lineNumberBg={local.lineNumberBg} gutter={gutter()} register={register}
        registerRoot={(root) => (virtualRoot = root)} />}
    </Show>
  )
}

function VirtualAddedPatch(props: {
  chunks: readonly AddedPatchChunk[]
  scroll: () => ScrollBoxRenderable | undefined
  diffProps: Omit<JSX.IntrinsicElements["diff"], "diff" | "lineNumberBg" | "ref">
  lineNumberBg: ColorInput
  gutter: DiffGutterOptions
  register: (key: string, hunkIndex: number, rowStart: number, rowCount: number, node: DiffRenderable) => void
  registerRoot: (root: BoxRenderable) => void
}) {
  const renderer = useRenderer()
  const [first, setFirst] = createSignal(0)
  const [last, setLast] = createSignal(0)
  const contents = createMemo(() => props.chunks.map((chunk) => chunk.lines.map((line) => line.slice(1)).join("\n")))
  const offsets = createMemo(() => contents().map((_, index, all) =>
    all.slice(0, index).reduce((sum, content) => sum + content.length + 1, 0),
  ))
  const fileHighlights = createMemo(() => {
    const filetype = props.diffProps.filetype
    if (!filetype) return
    return getTreeSitterClient().highlightOnce(contents().join("\n"), filetype)
      .then((result) => result.highlights).catch(() => undefined)
  })
  const chunkHighlights = (index: number): OnHighlightCallback => async () => {
    const all = await fileHighlights()
    if (!all) return
    const start = offsets()[index]!
    const end = start + contents()[index]!.length
    return all.flatMap((highlight): SimpleHighlight[] => highlight[0] < end && highlight[1] > start
      ? [[Math.max(highlight[0], start) - start, Math.min(highlight[1], end) - start, highlight[2], highlight[3]]]
      : [],
    )
  }
  return (
    <box width="100%" ref={(root: BoxRenderable) => {
      props.registerRoot(root)
      root.onLifecyclePass = () => {
        const scroll = props.scroll()
        if (!scroll) return
        const top = scroll.scrollTop - (root.y - scroll.content.y)
        batch(() => {
          setFirst(Math.floor(top / VIRTUAL_CHUNK_LINES))
          setLast(Math.floor((top + scroll.viewport.height) / VIRTUAL_CHUNK_LINES))
        })
      }
      renderer.registerLifecyclePass(root)
      onCleanup(() => renderer.unregisterLifecyclePass(root))
    }}>
      <For each={props.chunks}>{(chunk, index) => (
        <Show when={index() >= first() - 1 && index() <= last() + 1} fallback={<box height={chunk.rows} />}>
          <diff {...props.diffProps} ref={(node: DiffRenderable) => {
            props.register(`chunk-${index()}`, 0, index() * VIRTUAL_CHUNK_LINES, chunk.rows, node)
            queueMicrotask(() => {
              const code = findCode(node)
              if (code) code.onHighlight = chunkHighlights(index())
            })
          }} diff={chunk.patch} wrapMode="none" height={chunk.rows}
            lineNumberBg={props.lineNumberBg} gutter={props.gutter} />
        </Show>
      )}</For>
    </box>
  )
}

function findCode(node: Renderable): CodeRenderable | undefined {
  if (node instanceof CodeRenderable) return node
  return node.getChildren().reduce<CodeRenderable | undefined>((found, child) => found ?? findCode(child), undefined)
}

function lineCount(chunks: readonly AddedPatchChunk[]) {
  return chunks.reduce((count, chunk) => count + chunk.rows, 0)
}

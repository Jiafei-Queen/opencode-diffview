export interface PatchHunk {
  readonly patch: string
  readonly header?: string
  readonly rows?: number
}

export interface PatchHunkBody {
  readonly header: string
  readonly lines: readonly string[]
}

/** Split a patch into hunk headers and their raw body lines. */
export function parsePatchHunkBodies(patch: string): PatchHunkBody[] {
  const starts = [...patch.matchAll(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@.*$/gm)]
  return starts.map((match, index) => {
    const start = match.index
    const end = starts[index + 1]?.index ?? patch.length
    const block = patch.slice(start, end)
    const headerEnd = block.indexOf("\n")
    const body = (headerEnd === -1 ? "" : block.slice(headerEnd + 1)).replace(/\n$/, "")
    return {
      header: match[0],
      lines: body.length === 0 ? [] : body.split("\n"),
    }
  })
}

export interface AddedPatchChunk {
  readonly patch: string
  readonly lines: readonly string[]
  readonly rows: number
}

/** Split only full-file additions; mixed patches need line numbers recomputed at every cut. */
export function splitAddedPatch(patch: string, size: number): AddedPatchChunk[] | undefined {
  const header = /^@@ -0,0 \+1,(\d+) @@[^\n]*\n/m.exec(patch)
  if (!header) return
  const count = Number(header[1])
  const lines = patch.slice(header.index + header[0].length).replace(/\n$/, "").split("\n")
  const marker = lines.at(-1)?.startsWith("\\ No newline at end of file") ? lines.pop() : undefined
  if (lines.length !== count || lines.some((line) => !line.startsWith("+"))) return
  const prefix = patch.slice(0, header.index)
  return Array.from({ length: Math.ceil(count / size) }, (_, index) => {
    const start = index * size
    const slice = lines.slice(start, start + size)
    return {
      patch: `${prefix}@@ -0,0 +${start + 1},${slice.length} @@\n${slice.join("\n")}${marker && start + size >= count ? `\n${marker}` : ""}`,
      lines: slice,
      rows: slice.length,
    }
  })
}

export function splitPatchHunks(patch: string): PatchHunk[] {
  const starts = [...patch.matchAll(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@.*$/gm)].map((match) => match.index)
  if (starts.length <= 1) return [{ patch }]
  const prefix = patch.slice(0, starts[0])
  return starts.map((start, index) => {
    const end = starts[index + 1] ?? patch.length
    const lineEnd = patch.indexOf("\n", start)
    return {
      header: patch.slice(start, lineEnd === -1 ? end : lineEnd),
      patch: prefix + patch.slice(start, end),
      rows: splitRows(patch.slice(start, end)),
    }
  })
}

function splitRows(hunk: string) {
  const lines = hunk.replace(/\n$/, "").split("\n").slice(1)
  let rows = 0
  let index = 0
  while (index < lines.length) {
    const prefix = lines[index]![0]
    if (prefix === " " || !prefix) {
      rows++
      index++
      continue
    }
    if (prefix === "\\") {
      index++
      continue
    }
    let additions = 0
    let deletions = 0
    while (index < lines.length && (lines[index]![0] === "+" || lines[index]![0] === "-")) {
      if (lines[index]![0] === "+") additions++
      if (lines[index]![0] === "-") deletions++
      index++
    }
    rows += Math.max(additions, deletions)
  }
  return rows
}

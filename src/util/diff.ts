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

export function splitPatchHunks(patch: string, unified = false): PatchHunk[] {
  const starts = [...patch.matchAll(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@.*$/gm)].map((match) => match.index)
  if (starts.length <= 1) return [{ patch }]
  const prefix = patch.slice(0, starts[0])
  return starts.map((start, index) => {
    const end = starts[index + 1] ?? patch.length
    const lineEnd = patch.indexOf("\n", start)
    return {
      header: patch.slice(start, lineEnd === -1 ? end : lineEnd),
      patch: prefix + patch.slice(start, end),
      rows: splitRows(patch.slice(start, end), unified),
    }
  })
}

export interface SplitHunkPatch {
  readonly before: string
  readonly after?: string
}

/**
 * Split a single-hunk patch after `contentBefore` content lines so an inline
 * card can be inserted. Hunk headers and line counts are recomputed; prefix
 * lines (`diff --git`, `---`, `+++`) are repeated in both pieces.
 */
export function splitHunkPatch(patch: string, contentBefore: number): SplitHunkPatch | undefined {
  const start = patch.search(/^@@ /m)
  if (start === -1) return
  const headerEnd = patch.indexOf("\n", start)
  const headerLine = patch.slice(start, headerEnd === -1 ? patch.length : headerEnd)
  const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(headerLine)
  if (!header) return
  const body = headerEnd === -1 ? "" : patch.slice(headerEnd + 1).replace(/\n$/, "")
  const raw = body.length === 0 ? [] : body.split("\n")
  const content = raw.filter((line) => !line.startsWith("\\"))
  if (contentBefore <= 0) return
  if (contentBefore >= content.length) return { before: patch }

  let cut = 0
  let seen = 0
  while (cut < raw.length && seen < contentBefore) {
    if (!raw[cut]!.startsWith("\\")) seen++
    cut++
  }
  // Keep "\ No newline" markers attached to the preceding line.
  while (cut < raw.length && raw[cut]!.startsWith("\\")) cut++

  const beforeRaw = raw.slice(0, cut)
  const afterRaw = raw.slice(cut)
  const prefix = prefixOf(patch, start)
  const beforeCounts = countHunkLines(beforeRaw)
  const afterCounts = countHunkLines(afterRaw)
  const oldStart = Number(header[1])
  const newStart = Number(header[3])
  const rest = header[5] ?? ""
  const beforeHeader = hunkHeader(oldStart, beforeCounts.old, newStart, beforeCounts.new, rest)
  const afterHeader = hunkHeader(
    oldStart + beforeCounts.old,
    afterCounts.old,
    newStart + beforeCounts.new,
    afterCounts.new,
    rest,
  )
  return {
    before: `${prefix}${beforeHeader}\n${beforeRaw.join("\n")}`,
    after: `${prefix}${afterHeader}\n${afterRaw.join("\n")}`,
  }
}

function prefixOf(patch: string, headerStart: number) {
  return patch.slice(0, headerStart)
}

function hunkHeader(oldStart: number, oldCount: number, newStart: number, newCount: number, rest: string) {
  return `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${rest}`
}

function countHunkLines(lines: readonly string[]) {
  let oldCount = 0
  let newCount = 0
  for (const line of lines) {
    const prefix = line[0]
    if (prefix === " ") {
      oldCount++
      newCount++
    } else if (prefix === "-") {
      oldCount++
    } else if (prefix === "+") {
      newCount++
    }
  }
  return { old: oldCount, new: newCount }
}

/** Display rows of a patch, starting at its first hunk header. */
export function patchRows(patch: string, unified = false) {
  const start = patch.search(/^@@ /m)
  return start === -1 ? 0 : splitRows(patch.slice(start), unified)
}

function splitRows(hunk: string, unified = false) {
  const lines = hunk.replace(/\n$/, "").split("\n").slice(1)
  // Unified renders every context/added/removed line on its own row. Split
  // pairs a change block, so it only occupies max(additions, deletions) rows.
  if (unified) {
    return lines.filter((line) =>
      line.startsWith(" ") || line.startsWith("+") || line.startsWith("-")).length
  }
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

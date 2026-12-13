import { randomUUID } from "node:crypto"
import { mkdir, readFile, readdir, rm, stat } from "node:fs/promises"
import path from "node:path"
import type {
  Comment,
  CommentAnchor,
  DiffFile,
  DiffMode,
  DiffProvider,
  SnapshotPort,
  SnapshotSummary,
} from "../model"
import { readJsonFile, writeJsonFile } from "../config/io"
import { snapshotsDirectory } from "../config/paths"

const VERSION = 1
const MAX_NAME_LENGTH = 80
const ID_PATTERN = /^[a-z0-9-]+$/

type StoredFile = {
  readonly file: string
  readonly additions: number
  readonly deletions: number
  readonly status: DiffFile["status"]
}

type StoredMeta = {
  readonly version: number
  readonly id: string
  readonly name: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly cwd: string
  readonly source: string
  readonly base?: string
  readonly detail?: string
  readonly reviewed: readonly string[]
  readonly commentCount?: number
  readonly files: readonly StoredFile[]
}

type StoredDiff = { readonly version: number; readonly files: readonly DiffFile[] }

type StoredComments = { readonly version: number; readonly comments: readonly Comment[] }

export function createSnapshotStore(directory = snapshotsDirectory()): SnapshotPort {
  async function readMeta(id: string): Promise<StoredMeta | undefined> {
    if (!ID_PATTERN.test(id)) return
    const value = await readJsonFile(path.join(directory, id, "meta.json"))
    return isMeta(value, id) ? value : undefined
  }

  async function directorySize(id: string) {
    const sizes = await Promise.all(["meta.json", "diff.json", "comments.json"].map((file) =>
      stat(path.join(directory, id, file)).then((value) => value.size).catch(() => 0)))
    return sizes.reduce((total, size) => total + size, 0)
  }

  async function readComments(id: string): Promise<readonly Comment[]> {
    const value = await readJsonFile(path.join(directory, id, "comments.json"))
    return isComments(value) ? value.comments : []
  }

  async function allMeta(): Promise<StoredMeta[]> {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch {
      return []
    }
    const metas = await Promise.all(entries
      .filter((entry) => entry.isDirectory() && ID_PATTERN.test(entry.name))
      .map((entry) => readMeta(entry.name)))
    return metas
      .filter((meta): meta is StoredMeta => meta !== undefined)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  }

  async function summarize(meta: StoredMeta) {
    return summary(meta, await directorySize(meta.id))
  }

  async function writeMeta(meta: StoredMeta) {
    await writeJsonFile(path.join(directory, meta.id, "meta.json"), meta)
  }

  async function resolve(idOrName: string): Promise<StoredMeta | undefined> {
    const metas = await allMeta()
    const exact = metas.find((meta) => meta.id === idOrName)
      ?? metas.find((meta) => meta.name === idOrName)
    if (exact) return exact
    const query = idOrName.toLocaleLowerCase()
    const named = metas.filter((meta) => meta.name.toLocaleLowerCase() === query)
    if (named.length === 1) return named[0]
    const prefixed = metas.filter((meta) => meta.id.startsWith(query))
    return prefixed.length === 1 ? prefixed[0] : undefined
  }

  return {
    list: async () => Promise.all((await allMeta()).map(summarize)),

    async save(draft) {
      const name = normalizeName(draft.name)
      const metas = await allMeta()
      const duplicate = metas.find((meta) => meta.id !== draft.id
        && meta.name.toLocaleLowerCase() === name.toLocaleLowerCase())
      if (duplicate) throw new Error(`A saved review named "${duplicate.name}" already exists.`)

      const previous = draft.id ? metas.find((meta) => meta.id === draft.id) : undefined
      if (draft.id && !previous) throw new Error("The saved review no longer exists.")

      const id = previous?.id ?? newId()
      const now = new Date().toISOString()
      const files = draft.files.map((file) => ({
        file: file.file,
        additions: file.additions,
        deletions: file.deletions,
        status: file.status,
      }))
      const names = new Set(files.map((file) => file.file))
      const comments = (draft.comments ?? []).filter((comment) => names.has(comment.anchor.file))
      const meta: StoredMeta = {
        version: VERSION,
        id,
        name,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
        cwd: draft.cwd,
        source: draft.source,
        ...(draft.base === undefined ? {} : { base: draft.base }),
        ...(draft.detail === undefined ? {} : { detail: draft.detail }),
        reviewed: [...new Set(draft.reviewed)].filter((file) => names.has(file)),
        commentCount: comments.length,
        files,
      }
      const diff: StoredDiff = { version: VERSION, files: draft.files }
      const storedComments: StoredComments = { version: VERSION, comments }
      await mkdir(path.join(directory, id), { recursive: true, mode: 0o700 })
      await writeJsonFile(path.join(directory, id, "diff.json"), diff)
      await writeJsonFile(path.join(directory, id, "comments.json"), storedComments)
      await writeMeta(meta)
      return summarize(meta)
    },

    async updateProgress(id, reviewed) {
      const meta = await readMeta(id)
      if (!meta) throw new Error("The saved review no longer exists.")
      const names = new Set(meta.files.map((file) => file.file))
      await writeMeta({
        ...meta,
        updatedAt: new Date().toISOString(),
        reviewed: [...new Set(reviewed)].filter((file) => names.has(file)),
      })
    },

    async updateComments(id, comments) {
      const meta = await readMeta(id)
      if (!meta) throw new Error("The saved review no longer exists.")
      const names = new Set(meta.files.map((file) => file.file))
      const filtered = comments.filter((comment) => names.has(comment.anchor.file))
      const stored: StoredComments = { version: VERSION, comments: filtered }
      await writeJsonFile(path.join(directory, meta.id, "comments.json"), stored)
      await writeMeta({
        ...meta,
        updatedAt: new Date().toISOString(),
        commentCount: filtered.length,
      })
    },

    async remove(idOrName) {
      const meta = await resolve(idOrName)
      if (!meta) throw new Error(`No saved review matches "${idOrName}".`)
      await rm(path.join(directory, meta.id), { recursive: true, force: true })
    },

    async open(idOrName) {
      const meta = await resolve(idOrName)
      if (!meta) throw new Error(`No saved review matches "${idOrName}".`)
      let diff: StoredDiff
      try {
        const value: unknown = JSON.parse(await readFile(path.join(directory, meta.id, "diff.json"), "utf8"))
        if (!isDiff(value)) throw new Error("invalid")
        diff = value
      } catch {
        throw new Error(`The saved review "${meta.name}" is damaged.`)
      }
      return {
        summary: await summarize(meta),
        provider: createSavedProvider(diff.files, meta.name),
        comments: await readComments(meta.id),
      }
    },
  }
}

export function createSavedProvider(files: readonly DiffFile[], name: string): DiffProvider {
  return {
    modes: ["patch"] as readonly DiffMode[],
    initialMode: "patch",
    label: "Saved",
    diff: async ({ signal }) => {
      signal?.throwIfAborted()
      return { files, detail: name }
    },
  }
}

/** Keeps listing and opening available while blocking every write. */
export function readOnlySnapshotPort(store: SnapshotPort): SnapshotPort {
  const deny = async (): Promise<never> => {
    throw new Error("Saving is disabled by --no-save.")
  }
  return {
    list: () => store.list(),
    open: (id) => store.open(id),
    writable: false,
    save: deny,
    updateProgress: deny,
    updateComments: deny,
    remove: deny,
  }
}

function newId() {
  return `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
}

function normalizeName(input: string) {
  const name = input.trim()
  if (!name) throw new Error("A saved review needs a name.")
  if (name.length > MAX_NAME_LENGTH) {
    throw new Error(`A saved review name can be at most ${MAX_NAME_LENGTH} characters.`)
  }
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error("A saved review name cannot contain control characters.")
  return name
}

function summary(meta: StoredMeta, bytes: number): SnapshotSummary {
  return {
    id: meta.id,
    name: meta.name,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    cwd: meta.cwd,
    source: meta.source,
    ...(meta.base === undefined ? {} : { base: meta.base }),
    ...(meta.detail === undefined ? {} : { detail: meta.detail }),
    fileCount: meta.files.length,
    reviewed: meta.reviewed,
    commentCount: meta.commentCount ?? 0,
    bytes,
  }
}

function isMeta(value: unknown, id: string): value is StoredMeta {
  if (!value || typeof value !== "object") return false
  const meta = value as Record<string, unknown>
  return meta.version === VERSION
    && meta.id === id
    && typeof meta.name === "string"
    && typeof meta.createdAt === "string"
    && typeof meta.updatedAt === "string"
    && typeof meta.cwd === "string"
    && typeof meta.source === "string"
    && (meta.base === undefined || typeof meta.base === "string")
    && (meta.detail === undefined || typeof meta.detail === "string")
    && (meta.commentCount === undefined || typeof meta.commentCount === "number")
    && Array.isArray(meta.reviewed) && meta.reviewed.every((file) => typeof file === "string")
    && Array.isArray(meta.files) && meta.files.every(isStoredFile)
}

function isStoredFile(value: unknown): value is StoredFile {
  if (!value || typeof value !== "object") return false
  const file = value as Record<string, unknown>
  return typeof file.file === "string"
    && typeof file.additions === "number"
    && typeof file.deletions === "number"
    && (file.status === "added" || file.status === "deleted" || file.status === "modified")
}

function isDiff(value: unknown): value is StoredDiff {
  if (!value || typeof value !== "object") return false
  const diff = value as Record<string, unknown>
  return diff.version === VERSION && Array.isArray(diff.files) && diff.files.every(isDiffFile)
}

function isDiffFile(value: unknown): value is DiffFile {
  if (!value || typeof value !== "object") return false
  const file = value as Record<string, unknown>
  return typeof file.file === "string"
    && (file.patch === undefined || typeof file.patch === "string")
    && typeof file.additions === "number"
    && typeof file.deletions === "number"
    && (file.status === "added" || file.status === "deleted" || file.status === "modified")
}

function isComments(value: unknown): value is StoredComments {
  if (!value || typeof value !== "object") return false
  const stored = value as Record<string, unknown>
  return stored.version === VERSION
    && Array.isArray(stored.comments)
    && stored.comments.every(isComment)
}

function isComment(value: unknown): value is Comment {
  if (!value || typeof value !== "object") return false
  const comment = value as Record<string, unknown>
  return typeof comment.id === "string"
    && isAnchor(comment.anchor)
    && isFields(comment.fields)
    && typeof comment.createdAt === "string"
    && typeof comment.updatedAt === "string"
}

function isAnchor(value: unknown): value is CommentAnchor {
  if (!value || typeof value !== "object") return false
  const anchor = value as Record<string, unknown>
  return typeof anchor.file === "string"
    && isLineNumber(anchor.hunkIndex)
    && (anchor.side === "old" || anchor.side === "new")
    && isLineNumber(anchor.startLine)
    && isLineNumber(anchor.endLine)
    && anchor.startLine <= anchor.endLine
}

function isLineNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
}

function isFields(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object") return false
  return Object.values(value).every((field) => typeof field === "string")
}

import { expect, test } from "bun:test"
import type { Comment, DiffFile } from "../src/model"
import type { WebReviewUpdate } from "../src/server/protocol"
import { ReviewWriteQueue, firstUnreviewedFile, hasCommentDraft } from "../src/web/review-session"

const files: DiffFile[] = [
  { file: "a.ts", additions: 1, deletions: 0, status: "modified" },
  { file: "b.ts", additions: 1, deletions: 0, status: "modified" },
  { file: "c.ts", additions: 1, deletions: 0, status: "modified" },
]

function comment(id: string): Comment {
  return {
    id,
    anchor: { file: "a.ts", hunkIndex: 0, side: "new", startLine: 1, endLine: 1 },
    fields: { COMMENT: id },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }
}

test("restores the first unreviewed file", () => {
  expect(firstUnreviewedFile(files, new Set(["a.ts"]))).toBe(1)
  expect(firstUnreviewedFile(files, new Set(["a.ts", "b.ts", "c.ts"]))).toBe(0)
  expect(firstUnreviewedFile([], new Set())).toBe(0)
})

test("detects only comment editors with unsaved changes", () => {
  const existing = comment("existing")
  expect(hasCommentDraft(undefined, [existing])).toBe(false)
  expect(hasCommentDraft({ id: existing.id, fields: existing.fields }, [existing])).toBe(false)
  expect(hasCommentDraft({ id: existing.id, fields: { COMMENT: "edited" } }, [existing])).toBe(true)
  expect(hasCommentDraft({ fields: { COMMENT: "" } }, [])).toBe(false)
  expect(hasCommentDraft({ fields: { COMMENT: "draft" } }, [])).toBe(true)
})

test("coalesces pending fields without dropping another review", async () => {
  const writes: { id: string; update: WebReviewUpdate }[] = []
  const queue = new ReviewWriteQueue(async (id, update) => {
    writes.push({ id, update })
  }, 60_000)

  queue.schedule("a", { comments: [comment("old")] })
  queue.schedule("a", { comments: [comment("new")], reviewed: ["a.ts"] })
  queue.schedule("b", { reviewed: ["b.ts"] })
  expect(queue.hasPending).toBe(true)
  await queue.flush()
  expect(queue.hasPending).toBe(false)

  expect(writes).toEqual([
    { id: "a", update: { comments: [comment("new")], reviewed: ["a.ts"] } },
    { id: "b", update: { reviewed: ["b.ts"] } },
  ])
})

test("keeps failed writes pending and reports the error", async () => {
  const errors: unknown[] = []
  const writes: { id: string; update: WebReviewUpdate }[] = []
  let attempts = 0
  const queue = new ReviewWriteQueue(async (id, update) => {
    attempts++
    if (attempts === 1) throw new Error("disk full")
    writes.push({ id, update })
  }, 60_000, (_id, _update, error) => errors.push(error))

  queue.schedule("review", { reviewed: ["a.ts"] })
  await queue.flush()
  expect(errors).toHaveLength(1)
  expect(queue.hasPending).toBe(true)
  expect(writes).toEqual([])

  await queue.flush()
  expect(queue.hasPending).toBe(false)
  expect(writes).toEqual([{ id: "review", update: { reviewed: ["a.ts"] } }])
})

test("merges a failed write under a newer pending update", async () => {
  const errors: unknown[] = []
  const writes: WebReviewUpdate[] = []
  let releaseFirst!: () => void
  const first = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  const queue = new ReviewWriteQueue(async (_id, update) => {
    writes.push(update)
    if (writes.length === 1) {
      await first
      throw new Error("request failed")
    }
  }, 60_000, (_id, _update, error) => errors.push(error))

  queue.schedule("review", { comments: [comment("old")], reviewed: ["a.ts"] })
  const firstFlush = queue.flush()
  await Promise.resolve()
  queue.schedule("review", { reviewed: ["b.ts"] })
  const secondFlush = queue.flush()
  await Promise.resolve()
  expect(writes).toEqual([{ comments: [comment("old")], reviewed: ["a.ts"] }])

  releaseFirst()
  await Promise.all([firstFlush, secondFlush])
  expect(errors).toHaveLength(1)
  expect(queue.hasPending).toBe(false)
  expect(writes).toEqual([
    { comments: [comment("old")], reviewed: ["a.ts"] },
    { comments: [comment("old")], reviewed: ["b.ts"] },
  ])
})

test("serializes writes when an earlier request finishes late", async () => {
  const writes: WebReviewUpdate[] = []
  let releaseFirst!: () => void
  const first = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  const queue = new ReviewWriteQueue(async (_id, update) => {
    writes.push(update)
    if (writes.length === 1) await first
  }, 60_000)

  queue.schedule("review", { comments: [comment("old")] })
  const firstFlush = queue.flush()
  await Promise.resolve()
  queue.schedule("review", { comments: [] })
  const secondFlush = queue.flush()
  await Promise.resolve()

  expect(writes).toEqual([{ comments: [comment("old")] }])
  expect(queue.hasPending).toBe(true)
  releaseFirst()
  await Promise.all([firstFlush, secondFlush])
  expect(queue.hasPending).toBe(false)
  expect(writes).toEqual([{ comments: [comment("old")] }, { comments: [] }])
})

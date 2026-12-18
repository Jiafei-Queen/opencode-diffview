import type { Comment, DiffFile } from "../model"
import type { WebReviewUpdate } from "../server/protocol"

type PendingWrite = {
  id: string
  update: WebReviewUpdate
  ready: boolean
  timer?: ReturnType<typeof setTimeout>
}

type Waiter = {
  targets: Set<PendingWrite>
  resolve: () => void
}

/** Debounces writes per review and serializes every request in schedule order. */
export class ReviewWriteQueue {
  private readonly pending = new Map<string, PendingWrite>()
  private activeWrite: { id: string; entry: PendingWrite } | undefined
  private readonly waiters: Waiter[] = []
  private running = false

  get hasPending() {
    return this.pending.size > 0 || this.activeWrite !== undefined
  }

  constructor(
    private readonly write: (id: string, update: WebReviewUpdate) => Promise<unknown>,
    private readonly delay = 150,
    private readonly onError?: (id: string, update: WebReviewUpdate, error: unknown) => void,
  ) {}

  schedule(id: string, update: WebReviewUpdate) {
    let entry = this.pending.get(id)
    if (entry?.timer !== undefined) clearTimeout(entry.timer)
    if (!entry) {
      entry = { id, update, ready: false }
      this.pending.set(id, entry)
    } else {
      entry.update = { ...entry.update, ...update }
      entry.ready = false
    }
    const target = entry
    target.timer = setTimeout(() => {
      if (this.pending.get(id) !== target) return
      target.timer = undefined
      target.ready = true
      this.pump()
    }, this.delay)
  }

  flush(id?: string): Promise<void> {
    const targets = new Set<PendingWrite>()
    for (const [review, entry] of this.pending) {
      if (id !== undefined && review !== id) continue
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      entry.timer = undefined
      entry.ready = true
      targets.add(entry)
    }
    const active = this.activeWrite
    if (active && (id === undefined || active.id === id)) targets.add(active.entry)
    if (targets.size === 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      this.waiters.push({ targets, resolve })
      this.pump()
    })
  }

  private pump() {
    if (this.running) return
    let next: PendingWrite | undefined
    for (const entry of this.pending.values()) {
      if (entry.ready && entry.timer === undefined) {
        next = entry
        break
      }
    }
    if (!next) {
      this.settleWaiters()
      return
    }
    const entry = next
    this.pending.delete(entry.id)
    this.running = true
    this.activeWrite = { id: entry.id, entry }
    void this.run(entry)
  }

  private async run(entry: PendingWrite) {
    try {
      await this.write(entry.id, entry.update)
      this.activeWrite = undefined
      this.running = false
      this.settleWaiters()
      this.pump()
    } catch (error) {
      this.activeWrite = undefined
      this.running = false
      const newer = this.pending.get(entry.id)
      if (newer) {
        newer.update = { ...entry.update, ...newer.update }
      } else {
        this.pending.set(entry.id, { id: entry.id, update: entry.update, ready: false })
      }
      try {
        this.onError?.(entry.id, entry.update, error)
      } catch {
        // Keep failed writes queued even if reporting the error fails.
      }
      this.settleWaiters()
      this.pump()
    }
  }

  private settleWaiters() {
    for (let index = this.waiters.length - 1; index >= 0; index--) {
      const waiter = this.waiters[index]!
      let waiting = false
      for (const entry of waiter.targets) {
        if (this.activeWrite?.entry === entry || this.pending.get(entry.id) === entry) {
          waiting = true
          break
        }
      }
      if (waiting) continue
      this.waiters.splice(index, 1)
      waiter.resolve()
    }
  }
}

export function firstUnreviewedFile(files: readonly DiffFile[], reviewed: ReadonlySet<string>) {
  return Math.max(0, files.findIndex((file) => !reviewed.has(file.file)))
}

export function hasCommentDraft(
  editor: { readonly id?: string; readonly fields: Readonly<Record<string, string>> } | undefined,
  comments: readonly Comment[],
) {
  if (!editor) return false
  const original = editor.id === undefined ? undefined : comments.find((comment) => comment.id === editor.id)
  if (editor.id !== undefined && !original) return true
  const keys = new Set([...Object.keys(editor.fields), ...Object.keys(original?.fields ?? {})])
  return [...keys].some((key) => editor.fields[key] !== (original?.fields[key] ?? ""))
}

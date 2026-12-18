import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { DEFAULT_SETTINGS } from "../src/config/settings"
import type { Comment, DiffProvider, SnapshotDraft } from "../src/model"
import { createPatchProvider } from "../src/provider/patch"
import { startWebServer } from "../src/server/web-server"
import { createSnapshotStore } from "../src/store/snapshot"
import type { WebSettingsUpdate } from "../src/server/protocol"

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!()
})

async function tempDir() {
  const dir = await mkdtemp(path.join(tmpdir(), "ocdiff-web-"))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const token = "test-token"

function api(tokenHeader = token) {
  return async (pathname: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    headers.set("x-ocdiff-token", tokenHeader)
    if (init.body !== undefined) headers.set("content-type", "application/json")
    return fetch(`${base}${pathname}`, { ...init, headers })
  }
}

let base = ""

test("serves the web shell and enforces local access", async () => {
  const provider = createPatchProvider("", "empty")
  const server = await startWebServer({
    workspace: "/repo",
    cwd: "/repo",
    provider,
    settings: DEFAULT_SETTINGS,
    token,
    port: 0,
  })
  cleanups.push(() => server.stop())
  base = `http://127.0.0.1:${server.port}`

  const page = await fetch(`${base}/?token=${token}`)
  expect(page.status).toBe(200)
  const html = await page.text()
  expect(html).toContain("/assets/app.js")
  expect((await fetch(`${base}/assets/app.js`)).status).toBe(200)
  expect((await fetch(`${base}/assets/app.css`)).status).toBe(200)

  expect((await fetch(`${base}/api/state`)).status).toBe(401)
  const deniedOrigin = await fetch(`${base}/api/state`, {
    headers: { "x-ocdiff-token": token, Origin: "http://evil.example" },
  })
  expect(deniedOrigin.status).toBe(403)

  const state = await (await api()("/api/state")).json()
  expect(state.provider.modes).toEqual(["patch"])
  expect(state.source).toBe("patch")
  expect(state.theme.palette.bg).toMatch(/^#/)
  expect(state.theme.palette.synKeyword).toMatch(/^#/)
  expect(state.snapshotsWritable).toBe(false)
})

test("serves diffs, themes, settings and saved reviews", async () => {
  const directory = await tempDir()
  const patch = await Bun.file(path.join(import.meta.dir, "fixture.diff")).text()
  const provider = createPatchProvider(patch, "fixture")
  const snapshots = createSnapshotStore(path.join(directory, "state"))
  const persisted: WebSettingsUpdate[] = []
  const server = await startWebServer({
    workspace: "/repo",
    cwd: "/repo",
    provider,
    settings: DEFAULT_SETTINGS,
    snapshots,
    token,
    port: 0,
    persistSettings: (change) => persisted.push(change),
  })
  cleanups.push(() => server.stop())
  base = `http://127.0.0.1:${server.port}`
  const request = api()

  const diffResponse = await request("/api/diff", {
    method: "POST",
    body: JSON.stringify({ source: "patch" }),
  })
  expect(diffResponse.status).toBe(200)
  const diff = await diffResponse.json()
  expect(diff.files.length).toBeGreaterThan(0)
  expect((await request("/api/diff", {
    method: "POST",
    body: JSON.stringify({ source: "working" }),
  })).status).toBe(400)

  const theme = await (await request("/api/theme?name=tokyonight&mode=light")).json()
  expect(theme.name).toBe("tokyonight")
  expect(theme.mode).toBe("light")
  expect(theme.palette.diffAddedBg).toMatch(/^#|^rgba/)

  const updated = await request("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ theme: "gruvbox", view: "unified", tree: false, exportTarget: "clipboard" }),
  })
  expect(updated.status).toBe(200)
  const updateBody = await updated.json()
  expect(updateBody.settings.theme).toBe("gruvbox")
  expect(updateBody.settings.view).toBe("unified")
  expect(updateBody.settings.tree).toBe(false)
  expect(updateBody.theme.name).toBe("gruvbox")
  expect(persisted).toEqual([{ theme: "gruvbox", view: "unified", tree: false, exportTarget: "clipboard" }])
  expect((await request("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ theme: "missing" }),
  })).status).toBe(400)

  const now = new Date().toISOString()
  const comment: Comment = {
    id: "comment-1",
    anchor: { file: diff.files[0].file, hunkIndex: 0, side: "new", startLine: 1, endLine: 1 },
    fields: { COMMENT: "looks good" },
    createdAt: now,
    updatedAt: now,
  }
  const draft: SnapshotDraft = {
    name: "fixture review",
    cwd: "/repo",
    source: "Patch",
    files: diff.files,
    reviewed: [diff.files[0].file],
    comments: [comment],
  }
  const savedResponse = await request("/api/reviews", {
    method: "POST",
    body: JSON.stringify(draft),
  })
  expect(savedResponse.status).toBe(200)
  const saved = await savedResponse.json()
  expect(saved.name).toBe("fixture review")
  expect(saved.commentCount).toBe(1)

  const list = await (await request("/api/reviews")).json()
  expect(list.reviews.map((item: { id: string }) => item.id)).toEqual([saved.id])

  expect((await request(`/api/reviews/${saved.id}`, {
    method: "PATCH",
    body: JSON.stringify({ reviewed: [] }),
  })).status).toBe(200)

  const opened = await (await request(`/api/reviews/${saved.id}/open`, { method: "POST" })).json()
  expect(opened.snapshot.opened).toBe(true)
  expect(opened.diff.files).toHaveLength(diff.files.length)
  expect(opened.comments).toHaveLength(1)
  const stateAfterOpen = await (await request("/api/state")).json()
  expect(stateAfterOpen.provider.label).toBe("Saved")
  expect(stateAfterOpen.provider.hasBranches).toBe(false)
  expect(stateAfterOpen.snapshot.id).toBe(saved.id)

  expect((await request(`/api/reviews/${saved.id}`, { method: "DELETE" })).status).toBe(200)
  const empty = await (await request("/api/reviews")).json()
  expect(empty.reviews).toEqual([])
})

test("clears the active saved review when switching diff source or base", async () => {
  const directory = await tempDir()
  const snapshots = createSnapshotStore(path.join(directory, "state"))
  const files = [{ file: "a.ts", additions: 1, deletions: 0, status: "modified" as const }]
  const provider: DiffProvider = {
    modes: ["branch", "working"],
    initialMode: "working",
    diff: async ({ base }) => ({
      files,
      ...(base === undefined ? {} : { base }),
    }),
  }
  const server = await startWebServer({
    workspace: "/repo",
    cwd: "/repo",
    provider,
    settings: DEFAULT_SETTINGS,
    snapshots,
    token,
    port: 0,
  })
  cleanups.push(() => server.stop())
  base = `http://127.0.0.1:${server.port}`
  const request = api()
  const save = async (name: string) => {
    const response = await request("/api/reviews", {
      method: "POST",
      body: JSON.stringify({ name, cwd: "/repo", source: "Working", files, reviewed: ["a.ts"] }),
    })
    expect(response.status).toBe(200)
    return await response.json() as { id: string }
  }
  const state = async () => await (await request("/api/state")).json()

  const first = await save("first")
  expect((await state()).snapshot.id).toBe(first.id)
  expect((await request("/api/diff", {
    method: "POST",
    body: JSON.stringify({ source: "working" }),
  })).status).toBe(200)
  expect((await state()).snapshot.id).toBe(first.id)

  expect((await request("/api/diff", {
    method: "POST",
    body: JSON.stringify({ source: "branch" }),
  })).status).toBe(200)
  const switchedSource = await state()
  expect(switchedSource.snapshot).toBeUndefined()
  expect(switchedSource.source).toBe("branch")

  const second = await save("second")
  expect((await state()).snapshot.id).toBe(second.id)
  expect((await request("/api/diff", {
    method: "POST",
    body: JSON.stringify({ source: "branch", base: "main" }),
  })).status).toBe(200)
  const switchedBase = await state()
  expect(switchedBase.snapshot).toBeUndefined()
  expect(switchedBase.base).toBe("main")
})

test("does not let an older diff overwrite an opened review session", async () => {
  const directory = await tempDir()
  const snapshots = createSnapshotStore(path.join(directory, "state"))
  const saved = await snapshots.save({
    name: "saved review",
    cwd: "/repo",
    source: "branch",
    files: [{ file: "saved.txt", additions: 1, deletions: 0, status: "modified" }],
    reviewed: [],
  })
  let markStarted!: () => void
  let releaseStale!: () => void
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  const stale = new Promise<void>((resolve) => {
    releaseStale = resolve
  })
  const provider: DiffProvider = {
    modes: ["branch"],
    initialMode: "branch",
    diff: async () => {
      markStarted()
      await stale
      return {
        files: [{ file: "stale.txt", additions: 1, deletions: 0, status: "modified" }],
        detail: "stale diff",
        base: "main",
      }
    },
  }
  const server = await startWebServer({
    workspace: "/repo",
    cwd: "/repo",
    provider,
    settings: DEFAULT_SETTINGS,
    snapshots,
    token,
    port: 0,
  })
  cleanups.push(() => server.stop())
  base = `http://127.0.0.1:${server.port}`
  const request = api()

  const staleRequest = request("/api/diff", {
    method: "POST",
    body: JSON.stringify({ source: "branch", base: "main" }),
  })
  await started
  let opened: Response
  try {
    opened = await request(`/api/reviews/${saved.id}/open`, { method: "POST" })
  } finally {
    releaseStale()
  }
  expect(opened.status).toBe(200)
  expect((await staleRequest).status).toBe(200)

  const state = await (await request("/api/state")).json()
  expect(state.provider.label).toBe("Saved")
  expect(state.source).toBe("patch")
  expect(state.base).toBeUndefined()
  expect(state.snapshot.id).toBe(saved.id)
})

test("serves working-content images only inside the workspace", async () => {
  const provider: DiffProvider = {
    modes: ["branch", "committed", "working", "patch"],
    initialMode: "committed",
    diff: async () => ({
      files: [{ file: "pic.png", additions: 0, deletions: 0, status: "modified" }],
    }),
    loadImage: async (file) => {
      expect(file).toBe("pic.png")
      return new Uint8Array([137, 80, 78, 71])
    },
  }
  const server = await startWebServer({
    workspace: "/repo",
    cwd: "/repo",
    provider,
    settings: DEFAULT_SETTINGS,
    token,
    port: 0,
  })
  cleanups.push(() => server.stop())
  base = `http://127.0.0.1:${server.port}`
  const request = api()

  expect((await request("/api/image?file=pic.png")).status).toBe(404)
  expect((await request("/api/diff", {
    method: "POST",
    body: JSON.stringify({ source: "branch" }),
  })).status).toBe(200)
  expect((await request("/api/image?file=pic.png")).status).toBe(200)

  expect((await request("/api/diff", {
    method: "POST",
    body: JSON.stringify({ source: "patch" }),
  })).status).toBe(200)
  expect((await request("/api/image?file=pic.png")).status).toBe(404)

  expect((await request("/api/diff", {
    method: "POST",
    body: JSON.stringify({ source: "working" }),
  })).status).toBe(200)

  const image = await request("/api/image?file=pic.png")
  expect(image.status).toBe(200)
  expect(image.headers.get("content-type")).toBe("image/png")
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]))

  expect((await request("/api/image?file=../outside.png")).status).toBe(400)
  expect((await request("/api/image?file=/etc/passwd")).status).toBe(400)
})

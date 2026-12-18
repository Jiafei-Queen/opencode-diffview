import { randomBytes } from "node:crypto"
import path from "node:path"
import type { Comment, DiffMode, DiffProvider, SnapshotDraft } from "../model"
import {
  mergeSettings,
  type CommentSettings,
  type ScrollSettings,
  type Settings,
  type SettingsChange,
  type ViewMode,
} from "../config/settings"
import { isExportTarget } from "../comment/export"
import { hasTheme, themeLabel, themeNames, type ThemeMode } from "../ui/themes"
import {
  SCROLL_LINES_MAX,
  SCROLL_LINES_MIN,
  SCROLL_WHEEL_MAX,
  SCROLL_WHEEL_MIN,
} from "../ui/scroll"
import { loadWebAssets } from "./assets"
import type {
  WebDiffRequest,
  WebOpenReviewResponse,
  WebOpenSnapshot,
  WebProviderInfo,
  WebReviewUpdate,
  WebSessionInput,
  WebSettings,
  WebSettingsResponse,
  WebSettingsUpdate,
  WebState,
} from "./protocol"
import { WEB_DEFAULT_PORT } from "./protocol"
import { resolveWebTheme } from "./theme-palette"

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"])

export type WebServerHandle = {
  readonly url: string
  readonly port: number
  readonly token: string
  stop(): void
}

type Session = {
  readonly input: WebSessionInput
  provider: DiffProvider
  readonly token: string
  settings: Settings
  currentSource: DiffMode
  currentBase?: string
  currentSnapshot?: WebOpenSnapshot
  generation: number
}

export async function startWebServer(input: WebSessionInput): Promise<WebServerHandle> {
  const assets = await loadWebAssets()
  const token = input.token ?? randomBytes(24).toString("base64url")
  const session: Session = {
    input,
    provider: input.provider,
    token,
    settings: input.settings,
    currentSource: input.provider.initialMode,
    ...(input.snapshot === undefined ? {} : { currentSnapshot: input.snapshot }),
    generation: 0,
  }
  const fetch = createRequestHandler(session, assets)
  let server: ReturnType<typeof Bun.serve>
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: input.port ?? WEB_DEFAULT_PORT,
      fetch,
      development: false,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/address already in use|EADDRINUSE/i.test(message)) {
      throw new Error(`Port ${input.port ?? WEB_DEFAULT_PORT} is already in use. Use --port <n> or --port 0.`)
    }
    throw error
  }
  const port = server.port ?? input.port ?? WEB_DEFAULT_PORT
  const url = `http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`
  return {
    url,
    port,
    token,
    stop: () => server.stop(true),
  }
}

function createRequestHandler(
  session: Session,
  assets: { indexHtml: string; appJs: string; appCss: string },
) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const hostError = validateLocalHost(request)
    if (hostError) return jsonError(403, hostError)

    if (url.pathname === "/" || url.pathname === "/index.html") {
      if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed()
      return new Response(assets.indexHtml, {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      })
    }
    if (url.pathname === "/assets/app.js") {
      if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed()
      return new Response(assets.appJs, {
        headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" },
      })
    }
    if (url.pathname === "/assets/app.css") {
      if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed()
      return new Response(assets.appCss, {
        headers: { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" },
      })
    }
    if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 })
    if (!url.pathname.startsWith("/api/")) return jsonError(404, "Not found.")

    if (!isAuthorized(request, url, session.token)) return jsonError(401, "Missing or invalid token.")
    if (request.method === "OPTIONS") return new Response(null, { status: 204 })

    try {
      return await routeApi(session, request, url)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return jsonError(400, message)
    }
  }
}

async function routeApi(session: Session, request: Request, url: URL): Promise<Response> {
  const route = url.pathname
  const method = request.method
  const provider = session.provider

  if (route === "/api/state" && method === "GET") {
    return json(currentState(session))
  }

  if (route === "/api/theme" && method === "GET") {
    const name = url.searchParams.get("name") ?? session.settings.theme
    const mode = parseMode(url.searchParams.get("mode") ?? session.settings.mode)
    if (!hasTheme(name)) return jsonError(400, `Unknown theme: ${name}.`)
    return json(resolveWebTheme(name, mode))
  }

  if (route === "/api/diff" && method === "POST") {
    const body = await readJson<Partial<WebDiffRequest>>(request)
    const source = body?.source
    if (!isDiffMode(source) || !provider.modes.includes(source)) {
      return jsonError(400, "Unsupported diff source.")
    }
    const base = typeof body?.base === "string" && body.base.length > 0 ? body.base : undefined
    const generation = ++session.generation
    const result = await provider.diff({ source, base, signal: request.signal })
    if (session.generation === generation && session.provider === provider) {
      if (session.currentSource !== source || session.currentBase !== base) {
        session.currentSnapshot = undefined
      }
      session.currentSource = source
      session.currentBase = base
    }
    return json(result)
  }

  if (route === "/api/branches" && method === "GET") {
    if (!provider.branches) return json({ branches: [] satisfies string[] })
    const search = url.searchParams.get("search") ?? ""
    return json({ branches: await provider.branches(search, request.signal) })
  }

  if (route === "/api/default-base" && method === "GET") {
    if (!provider.defaultBase) return json({ base: undefined })
    try {
      const base = await provider.defaultBase(request.signal)
      return json({ base })
    } catch {
      return json({ base: undefined })
    }
  }

  if (route === "/api/image" && method === "GET") {
    const file = url.searchParams.get("file")
    if (!file) return jsonError(400, "An image file is required.")
    if ((session.currentSource !== "working" && session.currentSource !== "branch") || !provider.loadImage) {
      return jsonError(404, "Image previews are only available for branch and working tree changes.")
    }
    const root = path.resolve(session.input.cwd)
    const resolved = path.resolve(root, file)
    const relative = path.relative(root, resolved)
    if (path.isAbsolute(file) || relative.startsWith("..") || path.isAbsolute(relative)) {
      return jsonError(400, "Image path is outside the workspace.")
    }
    const bytes = await provider.loadImage(file, request.signal)
    const body = bytes.slice().buffer
    return new Response(body, {
      headers: {
        "content-type": imageContentType(file),
        "cache-control": "no-store",
      },
    })
  }

  if (route === "/api/settings" && method === "PUT") {
    const body = await readJson<Record<string, unknown>>(request)
    const change = parseSettingsUpdate(body)
    const next = mergeSettings(session.settings, change.settings)
    session.settings = next
    session.input.persistSettings?.(change.update)
    const response: WebSettingsResponse = {
      settings: webSettings(next),
      theme: resolveWebTheme(next.theme, next.mode),
    }
    return json(response)
  }

  if (route === "/api/reviews" && method === "GET") {
    if (!session.input.snapshots) return json({ reviews: [] })
    return json({ reviews: await session.input.snapshots.list() })
  }

  if (route === "/api/reviews" && method === "POST") {
    const snapshots = session.input.snapshots
    if (!snapshots) return jsonError(400, "Saved reviews are unavailable.")
    const draft = parseSnapshotDraft(await readJson<unknown>(request))
    const saved = await snapshots.save(draft)
    updateSnapshotAfterSave(session, saved.id, saved, draft)
    return json(saved)
  }

  const openMatch = /^\/api\/reviews\/([^/]+)\/open$/.exec(route)
  if (openMatch && method === "POST") {
    const snapshots = session.input.snapshots
    if (!snapshots) return jsonError(400, "Saved reviews are unavailable.")
    const id = decodeURIComponent(openMatch[1]!)
    const generation = ++session.generation
    const opened = await snapshots.open(id)
    const summary = opened.summary
    const nextSnapshot: WebOpenSnapshot = {
      id: summary.id,
      name: summary.name,
      reviewed: summary.reviewed,
      ...(summary.cwd === undefined ? {} : { cwd: summary.cwd }),
      ...(summary.source === undefined ? {} : { source: summary.source }),
      ...(summary.base === undefined ? {} : { base: summary.base }),
      ...(summary.detail === undefined ? {} : { detail: summary.detail }),
      comments: opened.comments ?? [],
      opened: true,
    }
    const source = opened.provider.initialMode
    const diff = await opened.provider.diff({ source })
    if (session.generation !== generation) {
      return jsonError(409, "Opening the saved review was superseded by another diff request.")
    }
    session.provider = opened.provider
    session.currentSource = source
    session.currentBase = undefined
    session.currentSnapshot = nextSnapshot
    const response: WebOpenReviewResponse = {
      summary,
      snapshot: nextSnapshot,
      diff,
      comments: opened.comments ?? [],
    }
    return json(response)
  }

  const reviewMatch = /^\/api\/reviews\/([^/]+)$/.exec(route)
  if (reviewMatch) {
    const snapshots = session.input.snapshots
    if (!snapshots) return jsonError(400, "Saved reviews are unavailable.")
    const id = decodeURIComponent(reviewMatch[1]!)
    if (method === "PATCH") {
      const body = await readJson<Partial<WebReviewUpdate>>(request)
      if (body?.reviewed !== undefined) {
        if (!isStringArray(body.reviewed)) return jsonError(400, "Invalid reviewed list.")
        await snapshots.updateProgress(id, body.reviewed)
        if (session.currentSnapshot?.id === id) {
          session.currentSnapshot = { ...session.currentSnapshot, reviewed: [...new Set(body.reviewed)] }
        }
      }
      if (body?.comments !== undefined) {
        if (!Array.isArray(body.comments) || !body.comments.every(isCommentLike)) {
          return jsonError(400, "Invalid comment list.")
        }
        if (!snapshots.updateComments) return jsonError(400, "Comments cannot be saved.")
        await snapshots.updateComments(id, body.comments)
        if (session.currentSnapshot?.id === id) {
          session.currentSnapshot = { ...session.currentSnapshot, comments: body.comments }
        }
      }
      return json({ ok: true })
    }
    if (method === "DELETE") {
      await snapshots.remove(id)
      return json({ ok: true })
    }
  }

  return jsonError(404, "Not found.")
}

function currentState(session: Session): WebState {
  const settings = session.settings
  const provider = session.provider
  const info: WebProviderInfo = {
    modes: provider.modes,
    initialMode: provider.initialMode,
    ...(provider.label === undefined ? {} : { label: provider.label }),
    hasBranches: typeof provider.branches === "function",
  }
  return {
    workspace: session.input.workspace,
    provider: info,
    settings: webSettings(settings),
    theme: resolveWebTheme(settings.theme, settings.mode),
    themes: themeNames().map((name) => ({ name, label: themeLabel(name) })),
    ...(session.input.commentFormat === undefined ? {} : { commentFormat: session.input.commentFormat }),
    ...(session.currentSnapshot === undefined ? {} : { snapshot: session.currentSnapshot }),
    snapshotsWritable: session.input.snapshots !== undefined && session.input.snapshots.writable !== false,
    source: session.currentSource,
    ...(session.currentBase === undefined ? {} : { base: session.currentBase }),
  }
}

function webSettings(settings: Settings): WebSettings {
  return {
    theme: settings.theme,
    mode: settings.mode,
    view: settings.view,
    tree: settings.tree,
    single: settings.single,
    scrollLines: settings.scroll.lines,
    scrollWheel: settings.scroll.wheel,
    exportTarget: settings.comments.exportTarget,
  }
}

function updateSnapshotAfterSave(
  session: Session,
  savedId: string,
  summary: { name: string; reviewed: readonly string[]; cwd: string; source: string; base?: string; detail?: string },
  draft: SnapshotDraft,
) {
  const current = session.currentSnapshot
  if (current && current.id === savedId) {
    session.currentSnapshot = {
      ...current,
      name: summary.name,
      reviewed: summary.reviewed,
      cwd: summary.cwd,
      source: summary.source,
      ...(summary.base === undefined ? {} : { base: summary.base }),
      ...(summary.detail === undefined ? {} : { detail: summary.detail }),
      ...(draft.comments === undefined ? {} : { comments: draft.comments }),
    }
    return
  }
  if (current?.opened) return
  session.currentSnapshot = {
    id: savedId,
    name: summary.name,
    reviewed: summary.reviewed,
    cwd: summary.cwd,
    source: summary.source,
    ...(summary.base === undefined ? {} : { base: summary.base }),
    ...(summary.detail === undefined ? {} : { detail: summary.detail }),
    ...(draft.comments === undefined ? {} : { comments: draft.comments }),
    opened: false,
  }
}

function validateLocalHost(request: Request): string | undefined {
  const host = request.headers.get("host")
  if (host) {
    let hostname: string
    try {
      hostname = new URL(`http://${host}`).hostname
    } catch {
      return "Invalid host."
    }
    if (!LOCAL_HOSTS.has(hostname)) return "Requests must target localhost."
  }
  const origin = request.headers.get("origin")
  if (origin) {
    try {
      const hostname = new URL(origin).hostname
      if (!LOCAL_HOSTS.has(hostname)) return "Cross-origin requests are not allowed."
    } catch {
      return "Invalid origin."
    }
  }
  return undefined
}

function isAuthorized(request: Request, url: URL, token: string) {
  const header = request.headers.get("x-ocdiff-token")
  const query = url.searchParams.get("token")
  return header === token || query === token
}

function parseSettingsUpdate(value: unknown): { settings: SettingsChange; update: WebSettingsUpdate } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid settings update.")
  }
  const input = value as Record<string, unknown>
  const change: {
    theme?: string
    mode?: ThemeMode
    view?: ViewMode
    tree?: boolean
    single?: boolean
    scroll?: Partial<ScrollSettings>
    comments?: Partial<CommentSettings>
  } = {}
  const update: {
    theme?: string
    mode?: ThemeMode
    view?: ViewMode
    tree?: boolean
    single?: boolean
    scrollLines?: number
    scrollWheel?: number
    exportTarget?: CommentSettings["exportTarget"]
  } = {}

  if (input.theme !== undefined) {
    if (typeof input.theme !== "string" || !hasTheme(input.theme)) {
      throw new Error(`Unknown theme: ${String(input.theme)}.`)
    }
    change.theme = input.theme
    update.theme = input.theme
  }
  if (input.mode !== undefined) {
    const mode = parseMode(input.mode)
    change.mode = mode
    update.mode = mode
  }
  if (input.view !== undefined) {
    if (input.view !== "auto" && input.view !== "split" && input.view !== "unified") {
      throw new Error("View must be auto, split, or unified.")
    }
    change.view = input.view
    update.view = input.view
  }
  if (input.tree !== undefined) {
    if (typeof input.tree !== "boolean") throw new Error("tree must be a boolean.")
    change.tree = input.tree
    update.tree = input.tree
  }
  if (input.single !== undefined) {
    if (typeof input.single !== "boolean") throw new Error("single must be a boolean.")
    change.single = input.single
    update.single = input.single
  }
  if (input.scrollLines !== undefined) {
    if (typeof input.scrollLines !== "number" || !Number.isFinite(input.scrollLines)
      || !Number.isInteger(input.scrollLines)
      || input.scrollLines < SCROLL_LINES_MIN || input.scrollLines > SCROLL_LINES_MAX) {
      throw new Error(`scrollLines must be an integer between ${SCROLL_LINES_MIN} and ${SCROLL_LINES_MAX}.`)
    }
    change.scroll = { ...change.scroll, lines: input.scrollLines }
    update.scrollLines = input.scrollLines
  }
  if (input.scrollWheel !== undefined) {
    if (typeof input.scrollWheel !== "number" || !Number.isFinite(input.scrollWheel)
      || input.scrollWheel < SCROLL_WHEEL_MIN || input.scrollWheel > SCROLL_WHEEL_MAX) {
      throw new Error(`scrollWheel must be between ${SCROLL_WHEEL_MIN} and ${SCROLL_WHEEL_MAX}.`)
    }
    change.scroll = { ...change.scroll, wheel: input.scrollWheel }
    update.scrollWheel = input.scrollWheel
  }
  if (input.exportTarget !== undefined) {
    if (!isExportTarget(input.exportTarget)) throw new Error("Invalid export target.")
    change.comments = { ...change.comments, exportTarget: input.exportTarget }
    update.exportTarget = input.exportTarget
  }
  return { settings: change, update }
}

function parseSnapshotDraft(value: unknown): SnapshotDraft {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid saved review payload.")
  }
  const draft = value as Partial<SnapshotDraft>
  if (typeof draft.name !== "string") throw new Error("A saved review needs a name.")
  if (typeof draft.cwd !== "string" || typeof draft.source !== "string") {
    throw new Error("Invalid saved review metadata.")
  }
  if (!Array.isArray(draft.files) || !Array.isArray(draft.reviewed)) {
    throw new Error("Invalid saved review payload.")
  }
  if (!draft.files.every((file) =>
    file && typeof file === "object"
    && typeof file.file === "string"
    && typeof file.additions === "number"
    && typeof file.deletions === "number"
    && (file.status === "added" || file.status === "deleted" || file.status === "modified")
    && (file.patch === undefined || typeof file.patch === "string"))) {
    throw new Error("Invalid saved review files.")
  }
  if (!draft.reviewed.every((item) => typeof item === "string")) {
    throw new Error("Invalid saved review progress.")
  }
  if (draft.comments !== undefined && (!Array.isArray(draft.comments) || !draft.comments.every(isCommentLike))) {
    throw new Error("Invalid saved review comments.")
  }
  return draft as SnapshotDraft
}

function isCommentLike(value: unknown): value is Comment {
  if (!value || typeof value !== "object") return false
  const comment = value as Record<string, unknown>
  const anchor = comment.anchor as Record<string, unknown> | undefined
  return typeof comment.id === "string"
    && typeof comment.createdAt === "string"
    && typeof comment.updatedAt === "string"
    && comment.fields !== null && typeof comment.fields === "object"
    && anchor !== null && typeof anchor === "object"
    && typeof anchor.file === "string"
    && typeof anchor.hunkIndex === "number"
    && (anchor.side === "old" || anchor.side === "new")
    && typeof anchor.startLine === "number"
    && typeof anchor.endLine === "number"
}

function isDiffMode(value: unknown): value is DiffMode {
  return value === "branch" || value === "committed" || value === "working" || value === "patch"
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

function parseMode(value: unknown): ThemeMode {
  if (value === "dark" || value === "light") return value
  throw new Error("Mode must be dark or light.")
}

function imageContentType(file: string) {
  const lower = file.toLowerCase()
  if (lower.endsWith(".png")) return "image/png"
  if (lower.endsWith(".gif")) return "image/gif"
  if (lower.endsWith(".webp")) return "image/webp"
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg"
  return "application/octet-stream"
}

async function readJson<T>(request: Request): Promise<T> {
  try {
    return await request.json() as T
  } catch {
    throw new Error("Request body must be valid JSON.")
  }
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  })
}

function jsonError(status: number, error: string) {
  return json({ error }, status)
}

function methodNotAllowed() {
  return jsonError(405, "Method not allowed.")
}

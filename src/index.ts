import { openSync } from "node:fs"
import { ReadStream } from "node:tty"
import { homedir } from "node:os"
import path from "node:path"
import { createGitProvider } from "./provider/git"
import { createPatchProvider } from "./provider/patch"
import { HELP, parseArguments } from "./cli"
import { applyOverrides, loadSettings, mergeSettings, saveSettings, type SettingsChange, type SettingsOverrides } from "./config/settings"
import type { WebSettingsUpdate } from "./server/protocol"
import { writeTextFile } from "./config/io"
import { commentFormatFile } from "./config/paths"
import type { ViewerPreferences } from "./ui/viewer"
import { createSnapshotStore, readOnlySnapshotPort } from "./store/snapshot"
import { runViewer } from "./ui/app"
import { themeLabel, themeNames } from "./ui/themes"
import { formatBytes, formatTimestamp } from "./util/format"

async function main() {
  const args = parseArguments(Bun.argv.slice(2))
  if (args.type === "help") {
    console.log(HELP)
    return
  }
  if (args.type === "version") {
    console.log("ocdiff 0.1.0")
    return
  }
  if (args.type === "themes") {
    for (const name of themeNames()) console.log(`${name}\t${themeLabel(name)}`)
    return
  }
  if (args.type === "saved") {
    const reviews = await createSnapshotStore().list()
    if (reviews.length === 0) console.log("No saved reviews.")
    for (const review of reviews) {
      console.log([
        review.name,
        formatTimestamp(review.updatedAt),
        review.source,
        `${review.reviewed.length}/${review.fileCount}`,
        `${review.commentCount ?? 0} comments`,
        formatBytes(review.bytes),
      ].join("\t"))
    }
    return
  }
  if (args.type !== "run") return
  if (!args.web && !process.stdout.isTTY) throw new Error("ocdiff requires an interactive terminal on stdout.")
  if (!args.web && args.patch === "-" && process.platform === "win32" && !process.stdin.isTTY) {
    throw new Error(
      "Piped stdin patch input (-) is not supported on Windows: the console cannot be reopened "
      + "for interactive input while stdin is a pipe. Use --patch <file>, or process substitution "
      + "in bash/zsh: ocdiff --patch <(git diff HEAD~3).",
    )
  }

  const stored = await loadSettings()
  const settings = applyOverrides(applyOverrides(stored, environmentOverrides()), args.overrides)
  const cwd = path.resolve(args.cwd)
  const store = createSnapshotStore()
  const snapshots = args.noSave ? readOnlySnapshotPort(store) : store
  const opened = args.open === undefined ? undefined : await store.open(args.open)
  const commentFormat = await readCommentFormat()
  let exportedMarkdown: string | undefined
  let stdoutMarkdown: string | undefined
  let patch: string | undefined
  if (opened === undefined && args.patch !== undefined) {
    patch = args.patch === "-" ? await Bun.stdin.text()
      : await Bun.file(path.resolve(cwd, args.patch)).text()
  }
  const provider = opened?.provider ?? (patch !== undefined
    ? createPatchProvider(patch, args.patch === "-" ? "stdin" : args.patch!)
    : createGitProvider(cwd, args.source, args.base))
  const snapshot = opened === undefined ? undefined : {
    id: opened.summary.id,
    name: opened.summary.name,
    reviewed: opened.summary.reviewed,
    cwd: opened.summary.cwd,
    source: opened.summary.source,
    base: opened.summary.base,
    detail: opened.summary.detail,
    comments: opened.comments,
    opened: true,
  }
  const preferences: ViewerPreferences = {
    keymap: settings.keymap,
    view: settings.view,
    tree: settings.tree,
    single: settings.single,
    scrollLines: settings.scroll.lines,
    scrollWheel: settings.scroll.wheel,
    exportTarget: settings.comments.exportTarget,
  }

  let fileSettings = stored
  let writes: Promise<unknown> = Promise.resolve()
  const noSave = args.noSave
  function persist(change: SettingsChange) {
    if (noSave) return
    fileSettings = mergeSettings(fileSettings, change)
    const next = fileSettings
    writes = writes.then(() => saveSettings(next)).catch(() => {})
  }

  if (args.web) {
    const { startWebServer } = await import("./server/web-server")
    const webSnapshot = snapshot === undefined ? undefined : {
      id: snapshot.id,
      name: snapshot.name,
      reviewed: snapshot.reviewed,
      ...(snapshot.cwd === undefined ? {} : { cwd: snapshot.cwd }),
      ...(snapshot.source === undefined ? {} : { source: snapshot.source }),
      ...(snapshot.base === undefined ? {} : { base: snapshot.base }),
      ...(snapshot.detail === undefined ? {} : { detail: snapshot.detail }),
      ...(snapshot.comments === undefined ? {} : { comments: snapshot.comments }),
      opened: true,
    }
    const server = await startWebServer({
      workspace: cwd,
      cwd,
      provider,
      settings,
      snapshots,
      ...(webSnapshot === undefined ? {} : { snapshot: webSnapshot }),
      ...(commentFormat === undefined ? {} : { commentFormat }),
      ...(args.port === undefined ? {} : { port: args.port }),
      persistSettings: (change) => persist(webChangeToSettingsChange(change)),
    })
    console.log(`ocdiff web: ${server.url}`)
    if (!args.noOpen) openBrowser(server.url)
    try {
      await new Promise<void>((resolve) => {
        const stop = () => {
          server.stop()
          resolve()
        }
        process.once("SIGINT", stop)
        process.once("SIGTERM", stop)
      })
    } finally {
      server.stop()
      await writes
    }
    return
  }

  const stdin = process.stdin.isTTY ? process.stdin : await openTerminalInput()
  try {
    await runViewer({
      provider,
      preferences,
      theme: settings.theme,
      mode: settings.mode,
      snapshots,
      workspace: cwd,
      snapshot,
      commentFormat,
      commentsClipboardOnExit: settings.comments.clipboardOnExit,
      exportComments: (target, markdown) => {
        const file = resolveExportPath(target, cwd)
        return writeTextFile(file, markdown).then(() => file)
      },
      onCommentsExport: (markdown) => {
        exportedMarkdown = markdown
      },
      onStdoutExport: (markdown) => {
        stdoutMarkdown = markdown
      },
      onThemeChange: (name) => persist({ theme: name }),
      onPreferencesChange: (value) => {
        const scroll = {
          ...(value.scrollLines === undefined ? {} : { lines: value.scrollLines }),
          ...(value.scrollWheel === undefined ? {} : { wheel: value.scrollWheel }),
        }
        persist({
          ...(value.keymap === undefined ? {} : { keymap: value.keymap }),
          ...(value.tree === undefined ? {} : { tree: value.tree }),
          ...(value.single === undefined ? {} : { single: value.single }),
          ...(value.view === undefined ? {} : { view: value.view }),
          ...(value.exportTarget === undefined ? {} : { comments: { exportTarget: value.exportTarget } }),
          ...(Object.keys(scroll).length === 0 ? {} : { scroll }),
        })
      },
      stdin,
    })
    const output = stdoutMarkdown ?? (settings.comments.stdout ? exportedMarkdown : undefined)
    if (output !== undefined) {
      process.stdout.write(`${output}\n`)
    }
  } finally {
    if (stdin !== process.stdin) stdin.destroy()
    await writes
  }
}

async function readCommentFormat() {
  try {
    return await Bun.file(commentFormatFile()).text()
  } catch {
    return undefined
  }
}

function environmentOverrides(): SettingsOverrides {
  const overrides: { commentsClipboard?: boolean; commentsStdout?: boolean } = {}
  const clipboard = envBoolean(process.env.OCDIFF_COMMENTS_CLIPBOARD)
  if (clipboard !== undefined) overrides.commentsClipboard = clipboard
  const stdout = envBoolean(process.env.OCDIFF_COMMENTS_STDOUT)
  if (stdout !== undefined) overrides.commentsStdout = stdout
  return overrides
}

function envBoolean(value: string | undefined) {
  if (value === undefined) return
  const normalized = value.trim().toLocaleLowerCase()
  if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") return true
  if (normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") return false
  return undefined
}

function resolveExportPath(target: string, cwd: string) {
  const value = target.trim()
  if (value.length === 0) throw new Error("An export path is required.")
  const expanded = value === "~"
    ? homedir()
    : value.startsWith("~/") ? path.join(homedir(), value.slice(2)) : value
  return path.resolve(cwd, expanded)
}

function webChangeToSettingsChange(change: WebSettingsUpdate): SettingsChange {
  return {
    ...(change.theme === undefined ? {} : { theme: change.theme }),
    ...(change.mode === undefined ? {} : { mode: change.mode }),
    ...(change.view === undefined ? {} : { view: change.view }),
    ...(change.tree === undefined ? {} : { tree: change.tree }),
    ...(change.single === undefined ? {} : { single: change.single }),
    ...(change.exportTarget === undefined ? {} : { comments: { exportTarget: change.exportTarget } }),
    ...(change.scrollLines === undefined && change.scrollWheel === undefined
      ? {}
      : {
          scroll: {
            ...(change.scrollLines === undefined ? {} : { lines: change.scrollLines }),
            ...(change.scrollWheel === undefined ? {} : { wheel: change.scrollWheel }),
          },
        }),
  }
}

function openBrowser(url: string) {
  try {
    const command = process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url]
    const child = Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" })
    child.unref()
  } catch {
    // Opening the browser is best-effort; the URL is printed above.
  }
}

async function openTerminalInput() {
  if (process.platform === "win32") {
    const { openConsoleInput } = await import("./util/win32-tty")
    return openConsoleInput()
  }
  const fd = openSync("/dev/tty", "r")
  return new ReadStream(fd)
}

main().then(
  // A tty.ReadStream opened on /dev/tty keeps Bun's event loop alive even
  // after destroy(), so exit explicitly once the terminal is restored and
  // pending writes have flushed.
  () => process.exit(process.exitCode ?? 0),
  (error) => {
    console.error(`ocdiff: ${error instanceof Error ? error.message : String(error)}`)
    if (process.env.OCDIFF_DEBUG) console.error(error)
    process.exit(1)
  },
)

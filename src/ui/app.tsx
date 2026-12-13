/** @jsxImportSource @opentui/solid */
import { createCliRenderer } from "@opentui/core"
import { render } from "@opentui/solid"
import type { ReadStream } from "node:tty"
import type { DiffProvider, SnapshotPort } from "../model"
import { createSystemClipboard } from "./clipboard"
import { ThemeProvider, type ThemeMode } from "./theme"
import { DiffViewer, type OpenSnapshot, type ViewerPreferences } from "./viewer"

export async function runViewer(options: {
  provider: DiffProvider
  preferences: ViewerPreferences
  theme: string
  mode: ThemeMode
  snapshots?: SnapshotPort
  workspace?: string
  snapshot?: OpenSnapshot
  commentFormat?: string
  commentsClipboardOnExit?: boolean
  exportComments?: (path: string, markdown: string) => Promise<string>
  onCommentsExport?: (markdown: string) => void
  onStdoutExport?: (markdown: string) => void
  onThemeChange?: (name: string) => void
  onPreferencesChange?: (value: ViewerPreferences) => void
  stdin?: ReadStream
}) {
  const renderer = await createCliRenderer({
    stdin: options.stdin,
    targetFps: 60,
    gatherStats: false,
    exitOnCtrlC: false,
    useKittyKeyboard: {},
    autoFocus: false,
    openConsoleOnError: false,
    useMouse: true,
  })
  const clipboard = createSystemClipboard(renderer)
  try {
    await render(() => (
      <ThemeProvider mode={options.mode} theme={options.theme} onChange={options.onThemeChange}>
        <DiffViewer provider={options.provider} preferences={options.preferences}
          snapshots={options.snapshots} workspace={options.workspace} snapshot={options.snapshot}
          clipboard={clipboard}
          commentFormat={options.commentFormat}
          commentsClipboardOnExit={options.commentsClipboardOnExit}
          exportComments={options.exportComments}
          onCommentsExport={options.onCommentsExport}
          onStdoutExport={options.onStdoutExport}
          onPreferencesChange={options.onPreferencesChange}
          onClose={() => renderer.destroy()} />
      </ThemeProvider>
    ), renderer)
    await renderer.closed
  } finally {
    if (!renderer.isDestroyed) renderer.destroy()
    await renderer.closed.catch(() => {})
    await clipboard.dispose().catch(() => {})
  }
}

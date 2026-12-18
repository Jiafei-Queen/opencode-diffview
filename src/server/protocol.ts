import type {
  Comment,
  DiffMode,
  DiffProvider,
  DiffResult,
  SnapshotDraft,
  SnapshotSummary,
} from "../model"
import type { Settings, ViewMode } from "../config/settings"
import type { ExportTarget } from "../comment/export"
import type { ThemeMode } from "../ui/themes"

export type WebProviderInfo = {
  readonly modes: readonly DiffMode[]
  readonly initialMode: DiffMode
  readonly label?: string
  readonly hasBranches: boolean
}

export type WebThemeSummary = {
  readonly name: string
  readonly label: string
}

export type WebThemePalette = Readonly<Record<string, string>>

export type WebTheme = {
  readonly name: string
  readonly mode: ThemeMode
  readonly requestedMode: ThemeMode
  readonly label: string
  readonly palette: WebThemePalette
}

export type WebOpenSnapshot = {
  readonly id: string
  readonly name: string
  readonly reviewed: readonly string[]
  readonly cwd?: string
  readonly source?: string
  readonly base?: string
  readonly detail?: string
  readonly comments?: readonly Comment[]
  readonly opened: boolean
}

export type WebSettings = {
  readonly theme: string
  readonly mode: ThemeMode
  readonly view: ViewMode
  readonly tree: boolean
  readonly single: boolean
  readonly scrollLines: number
  readonly scrollWheel: number
  readonly exportTarget: ExportTarget
}

export type WebState = {
  readonly workspace: string
  readonly provider: WebProviderInfo
  readonly settings: WebSettings
  readonly theme: WebTheme
  readonly themes: readonly WebThemeSummary[]
  readonly commentFormat?: string
  readonly snapshot?: WebOpenSnapshot
  readonly snapshotsWritable: boolean
  readonly source: DiffMode
  readonly base?: string
}

export type WebDiffRequest = {
  readonly source: DiffMode
  readonly base?: string
}

export type WebOpenReviewResponse = {
  readonly summary: SnapshotSummary
  readonly snapshot: WebOpenSnapshot
  readonly diff: DiffResult
  readonly comments: readonly Comment[]
}

export type WebSettingsUpdate = {
  readonly theme?: string
  readonly mode?: ThemeMode
  readonly view?: ViewMode
  readonly tree?: boolean
  readonly single?: boolean
  readonly scrollLines?: number
  readonly scrollWheel?: number
  readonly exportTarget?: ExportTarget
}

export type WebReviewUpdate = {
  readonly reviewed?: readonly string[]
  readonly comments?: readonly Comment[]
}

export type WebSettingsResponse = {
  readonly settings: WebSettings
  readonly theme: WebTheme
}

export const WEB_DEFAULT_PORT = 4317

export type WebSessionInput = {
  readonly workspace: string
  readonly cwd: string
  readonly provider: DiffProvider
  readonly settings: Settings
  readonly snapshots?: {
    list(): Promise<readonly SnapshotSummary[]>
    save(draft: SnapshotDraft): Promise<SnapshotSummary>
    updateProgress(id: string, reviewed: readonly string[]): Promise<void>
    updateComments?(id: string, comments: readonly Comment[]): Promise<void>
    remove(id: string): Promise<void>
    open(id: string): Promise<{
      summary: SnapshotSummary
      provider: DiffProvider
      comments?: readonly Comment[]
    }>
    readonly writable?: boolean
  }
  readonly snapshot?: WebOpenSnapshot
  readonly commentFormat?: string
  readonly persistSettings?: (change: WebSettingsUpdate) => void
  readonly port?: number
  readonly token?: string
}

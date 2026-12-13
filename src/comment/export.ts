export type ExportTarget = "file" | "clipboard" | "stdout"

export const EXPORT_TARGETS: readonly ExportTarget[] = ["file", "clipboard", "stdout"]

export function isExportTarget(value: unknown): value is ExportTarget {
  return value === "file" || value === "clipboard" || value === "stdout"
}

import {
  createClipboard,
  createHostClipboard,
  createRendererClipboardAdapter,
  type CliRenderer,
  type ClipboardService,
} from "@opentui/core"

/** UI-facing boundary so the viewer can be tested without touching the host clipboard. */
export type ClipboardPort = {
  write(text: string): Promise<boolean>
}

export type SystemClipboard = ClipboardPort & {
  dispose(): Promise<void>
}

export function createSystemClipboard(renderer: CliRenderer): SystemClipboard {
  let service: ClipboardService | undefined
  const getService = () => service ??= createClipboard({
    host: createHostClipboard(),
    terminal: createRendererClipboardAdapter(renderer),
  })
  return {
    async write(text) {
      // OpenTUI rejects NUL before either destination, and clipboard text cannot contain it.
      const value = text.replaceAll("\0", "")
      if (value.length === 0) return false
      try {
        const result = await getService().writeText(value, {
          destination: "all-available",
          selection: "clipboard",
        })
        if (result.host.status === "written" || result.terminal.status === "attempted") return true
        if (result.host.status === "failed") throw result.host.error
        return false
      } catch {
        // The host backend can be unavailable on minimal or headless systems.
        try {
          return renderer.copyToClipboardOSC52(value)
        } catch {
          return false
        }
      }
    },
    async dispose() {
      await service?.dispose()
    },
  }
}

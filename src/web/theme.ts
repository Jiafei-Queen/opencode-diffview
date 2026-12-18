import type { WebThemePalette } from "../server/protocol"

export function applyPalette(palette: WebThemePalette) {
  const style = document.documentElement.style
  for (const [key, value] of Object.entries(palette)) {
    style.setProperty(key.startsWith("--") ? key : `--${key}`, value)
  }
}

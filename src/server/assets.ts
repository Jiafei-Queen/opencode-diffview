import path from "node:path"

export type WebAssets = {
  readonly indexHtml: string
  readonly appJs: string
  readonly appCss: string
}

let cached: WebAssets | undefined

export async function loadWebAssets(): Promise<WebAssets> {
  if (cached) return cached
  try {
    const embedded = await import("./embedded-assets")
    cached = embedded.webAssets
    return cached
  } catch {
    // Development without the generated module falls back to dist/web.
  }
  const directory = path.resolve(import.meta.dir, "../../dist/web")
  try {
    const [indexHtml, appJs, appCss] = await Promise.all([
      Bun.file(path.join(directory, "index.html")).text(),
      Bun.file(path.join(directory, "app.js")).text(),
      Bun.file(path.join(directory, "app.css")).text(),
    ])
    cached = { indexHtml, appJs, appCss }
    return cached
  } catch {
    throw new Error("Web assets are missing. Run `bun run build:web` first.")
  }
}

import { mountApp } from "./app"

function readToken() {
  const params = new URLSearchParams(location.search)
  const fromUrl = params.get("token")
  const storageKey = "ocdiff-web-token"
  if (fromUrl) {
    try {
      sessionStorage.setItem(storageKey, fromUrl)
    } catch {
      // Storage may be unavailable in strict privacy modes.
    }
    params.delete("token")
    const query = params.toString()
    history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}${location.hash}`)
    return fromUrl
  }
  try {
    return sessionStorage.getItem(storageKey) ?? ""
  } catch {
    return ""
  }
}

const token = readToken()
const root = document.getElementById("app")
if (root) {
  void mountApp(root, token).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    root.innerHTML = `<div class="fatal"><h1>ocdiff web</h1><p>${message.replace(/</g, "&lt;")}</p></div>`
  })
}

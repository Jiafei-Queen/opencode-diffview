import { expect, test } from "bun:test"
import { createApi } from "../src/web/api"

test("uses keepalive for review writes within the fetch body limit", async () => {
  const originalFetch = globalThis.fetch
  const inits: (RequestInit | undefined)[] = []
  globalThis.fetch = Object.assign(async (_input: RequestInfo | URL, init?: RequestInit | BunFetchRequestInit) => {
    inits.push(init)
    return Response.json({ ok: true })
  }, { preconnect: originalFetch.preconnect })
  try {
    const api = createApi(() => "token")
    await api.updateReview("review", { reviewed: ["a.ts"] })
    await api.updateReview("review", { reviewed: ["x".repeat(61_000)] })
  } finally {
    globalThis.fetch = originalFetch
  }

  expect(inits[0]?.keepalive).toBe(true)
  expect(inits[1]?.keepalive).toBe(false)
})

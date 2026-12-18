import type { DiffResult, SnapshotDraft, SnapshotSummary } from "../model"
import type {
  WebDiffRequest,
  WebOpenReviewResponse,
  WebReviewUpdate,
  WebSettingsResponse,
  WebSettingsUpdate,
  WebState,
  WebTheme,
} from "../server/protocol"

export function createApi(token: () => string) {
  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers)
    headers.set("x-ocdiff-token", token())
    if (init?.body !== undefined) headers.set("content-type", "application/json")
    const response = await fetch(path, { ...init, headers })
    if (!response.ok) {
      let message = `Request failed (${response.status}).`
      try {
        const body = await response.json() as { error?: unknown }
        if (typeof body.error === "string" && body.error.length > 0) message = body.error
      } catch {
        // Keep the status fallback message.
      }
      throw new Error(message)
    }
    if (response.status === 204) return undefined as T
    return response.json() as Promise<T>
  }

  return {
    state: () => request<WebState>("/api/state"),

    theme: (name: string, mode: "dark" | "light") =>
      request<WebTheme>(`/api/theme?name=${encodeURIComponent(name)}&mode=${mode}`),

    diff: (body: WebDiffRequest) =>
      request<DiffResult>("/api/diff", { method: "POST", body: JSON.stringify(body) }),

    branches: async (search: string) => {
      const result = await request<{ branches: string[] }>(`/api/branches?search=${encodeURIComponent(search)}`)
      return result.branches
    },

    defaultBase: async () => {
      const result = await request<{ base?: string }>("/api/default-base")
      return result.base
    },

    image: async (file: string) => {
      const response = await fetch(`/api/image?file=${encodeURIComponent(file)}`, {
        headers: { "x-ocdiff-token": token() },
      })
      if (!response.ok) {
        let message = `Could not load image (${response.status}).`
        try {
          const body = await response.json() as { error?: unknown }
          if (typeof body.error === "string") message = body.error
        } catch {
          // Keep status fallback.
        }
        throw new Error(message)
      }
      return URL.createObjectURL(await response.blob())
    },

    updateSettings: (update: WebSettingsUpdate) =>
      request<WebSettingsResponse>("/api/settings", { method: "PUT", body: JSON.stringify(update) }),

    listReviews: async () => {
      const result = await request<{ reviews: SnapshotSummary[] }>("/api/reviews")
      return result.reviews
    },

    saveReview: (draft: SnapshotDraft) =>
      request<SnapshotSummary>("/api/reviews", { method: "POST", body: JSON.stringify(draft) }),

    openReview: (id: string) =>
      request<WebOpenReviewResponse>(`/api/reviews/${encodeURIComponent(id)}/open`, { method: "POST" }),

    updateReview: (id: string, update: WebReviewUpdate) => {
      const body = JSON.stringify(update)
      // Keep small writes alive during unload without exceeding fetch's body limit.
      const keepalive = new TextEncoder().encode(body).byteLength <= 60_000
      return request<{ ok: true }>(`/api/reviews/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body,
        keepalive,
      })
    },

    deleteReview: (id: string) =>
      request<{ ok: true }>(`/api/reviews/${encodeURIComponent(id)}`, { method: "DELETE" }),
  }
}

export type Api = ReturnType<typeof createApi>

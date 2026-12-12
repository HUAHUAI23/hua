/**
 * 蘑菇云's asset API (`/v1/assets` on its own host), called with the connection's own key. Creating
 * an asset is asynchronous: it answers `processing`, and the asset is usable once `active`.
 */
const REQUEST_TIMEOUT_MS = 30_000

export interface MoguAsset {
  id: string
  /** What a video request names instead of the medium: `asset://<id>`. */
  uri?: string
  name?: string
  status?: 'processing' | 'active' | 'failed' | 'disabled' | string
}

/** An answer that is not a result: its HTTP status and the `error.type` it named. */
export class MoguAssetError extends Error {
  constructor(readonly statusCode: number, readonly errorType: string | undefined, message: string) {
    super(message)
    this.name = 'MoguAssetError'
  }
}

export type MoguFetch = (input: string, init: RequestInit) => Promise<Response>

export class MoguAssetClient {
  constructor(private readonly fetcher: MoguFetch = (input, init) => fetch(input, init)) {}

  create(origin: string, apiKey: string, body: { asset_type: 'image' | 'video' | 'audio'; source_url: string; name: string }): Promise<MoguAsset> {
    return this.request(origin, apiKey, 'POST', '/v1/assets', body)
  }

  get(origin: string, apiKey: string, id: string): Promise<MoguAsset> {
    return this.request(origin, apiKey, 'GET', `/v1/assets/${encodeURIComponent(id)}`)
  }

  list(origin: string, apiKey: string, query: { name?: string; pageSize: number }): Promise<{ items?: MoguAsset[] }> {
    const params = new URLSearchParams({ page: '1', page_size: String(query.pageSize), ...(query.name ? { name: query.name } : {}) })
    return this.request(origin, apiKey, 'GET', `/v1/assets?${params}`)
  }

  private async request<T>(origin: string, apiKey: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let response: Response
    try {
      response = await this.fetcher(`${origin}${path}`, {
        method,
        headers: { Authorization: `Bearer ${apiKey}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new MoguAssetError(0, undefined, error instanceof Error ? error.message : 'The asset API could not be reached.')
    }
    // Error bodies are not promised to be JSON (an unknown route answers in text).
    const text = await response.text()
    let payload: { error?: { type?: string; message?: string } } & T | undefined
    try { payload = text ? JSON.parse(text) : undefined } catch { payload = undefined }
    if (!response.ok || !payload || payload.error) {
      throw new MoguAssetError(response.status, payload?.error?.type, payload?.error?.message ?? `${method} ${path.split('?')[0]} failed with HTTP ${response.status}.`)
    }
    return payload
  }
}

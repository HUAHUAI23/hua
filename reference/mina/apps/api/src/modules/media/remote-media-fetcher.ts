import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'

import { readResponseBytes, requestDeadline } from '../../lib/http/abortable-response'
import { createPinnedCredentialLookup } from '../ai-credentials/credential-http-transport'
import {
  createPublicDnsResolver,
  isDnsResolutionError,
  type PublicDnsResolver,
  type ResolvedAddress,
} from './public-dns-fallback'

export interface RemoteMediaFetchInput {
  signal?: AbortSignal
  maxBytes: number
  timeoutMs: number
  url: string
}

export interface RemoteMediaFetchResult {
  body: Uint8Array
  byteSize: number
  contentType?: string
}

export interface RemoteMediaFetcher {
  fetch(input: RemoteMediaFetchInput): Promise<RemoteMediaFetchResult>
}

const bodyFromDataUrl = (url: string): RemoteMediaFetchResult => {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url)
  if (!match) {
    throw new Error('Invalid data URL.')
  }

  const contentType = match[1] || undefined
  const isBase64 = match[2] === ';base64'
  const raw = match[3] ?? ''
  const body = isBase64
    ? Uint8Array.from(Buffer.from(raw, 'base64'))
    : new TextEncoder().encode(decodeURIComponent(raw))
  return {
    body,
    byteSize: body.byteLength,
    ...(contentType ? { contentType } : {}),
  }
}

/**
 * The result's host has no address anywhere this server can ask. Coded so a task says which
 * address the service handed back, instead of a bare "output failed"; the message keeps what the
 * system resolver and each public resolver did, so an operator can tell a blocked resolver from a
 * name nobody knows.
 */
export class RemoteMediaUnreachableError extends Error {
  readonly code = 'REMOTE_MEDIA_UNREACHABLE'

  constructor(readonly host: string, systemError: unknown, publicError?: unknown) {
    const system = systemError instanceof Error ? systemError.message : `Remote media host ${host} could not be resolved`
    const fallback = publicError instanceof Error ? publicError.message : 'public DNS has no address for it either.'
    super(`${system}; ${fallback}`, { cause: systemError })
    this.name = 'RemoteMediaUnreachableError'
  }
}

export interface PinnedMediaResponse {
  status: number
  location?: string
  contentType?: string
  body: Uint8Array
}

export type PinnedMediaRequest = (
  url: URL,
  addresses: ResolvedAddress[],
  maxBytes: number,
  signal: AbortSignal,
) => Promise<PinnedMediaResponse>

const tooLargeError = (): Error => new Error('Remote media exceeds the maximum allowed size.')
const header = (response: IncomingMessage, name: string): string | undefined => {
  const value = response.headers[name]
  return Array.isArray(value) ? value[0] : value
}

/** GET over addresses already resolved and checked; TLS still verifies the URL's own host name. */
export const requestPinnedMedia: PinnedMediaRequest = (url, addresses, maxBytes, signal) =>
  new Promise((resolve, reject) => {
    let settled = false
    const settle = (finish: () => void) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      finish()
    }
    const fail = (error: Error) => settle(() => {
      request.destroy()
      reject(error)
    })
    const onAbort = () => fail(signal.reason instanceof Error ? signal.reason : new Error('Remote media fetch was aborted.'))
    const secure = url.protocol === 'https:'
    const request = (secure ? httpsRequest : httpRequest)(url, {
      method: 'GET',
      lookup: createPinnedCredentialLookup(addresses),
      ...(secure ? { servername: url.hostname } : {}),
    }, (response) => {
      const status = response.statusCode ?? 502
      const location = header(response, 'location')
      const contentType = header(response, 'content-type')
      if (status < 200 || status >= 300) {
        response.resume()
        settle(() => resolve({ status, ...(location ? { location } : {}), body: new Uint8Array() }))
        request.destroy()
        return
      }
      if (Number(header(response, 'content-length')) > maxBytes) { fail(tooLargeError()); return }
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.byteLength
        if (size > maxBytes) { fail(tooLargeError()); return }
        chunks.push(chunk)
      })
      response.on('error', fail)
      response.on('aborted', () => fail(new Error('Remote media connection closed before completion.')))
      response.on('end', () => settle(() => resolve({
        status,
        ...(contentType ? { contentType } : {}),
        body: new Uint8Array(Buffer.concat(chunks, size)),
      })))
    })
    request.on('error', fail)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    request.end()
  })

const MAX_REDIRECTS = 5

export class FetchRemoteMediaFetcher implements RemoteMediaFetcher {
  private readonly resolvePublicDns: PublicDnsResolver

  constructor(private readonly options: {
    fetch?: typeof fetch
    resolvePublicDns?: PublicDnsResolver
    requestPinned?: PinnedMediaRequest
  } = {}) {
    this.resolvePublicDns = options.resolvePublicDns ?? createPublicDnsResolver()
  }

  async fetch(input: RemoteMediaFetchInput): Promise<RemoteMediaFetchResult> {
    input.signal?.throwIfAborted()
    if (input.url.startsWith('data:')) {
      const result = bodyFromDataUrl(input.url)
      if (result.byteSize > input.maxBytes) {
        throw new Error('Remote media exceeds the maximum allowed size.')
      }
      return result
    }

    const deadline = requestDeadline(input.timeoutMs, input.signal)
    try {
      return await this.fetchUrl(input.url, input.maxBytes, deadline.signal, 0)
    } catch (error) {
      input.signal?.throwIfAborted()
      if (deadline.signal.aborted) {
        throw new Error('Remote media fetch timed out.')
      }
      throw error
    } finally {
      deadline.dispose()
    }
  }

  private async fetchUrl(url: string, maxBytes: number, signal: AbortSignal, redirects: number): Promise<RemoteMediaFetchResult> {
    try {
      return await this.fetchDirect(url, maxBytes, signal)
    } catch (error) {
      if (signal.aborted || !isDnsResolutionError(error)) throw error
      return this.fetchViaPublicDns(url, maxBytes, signal, redirects, error)
    }
  }

  private async fetchDirect(url: string, maxBytes: number, signal: AbortSignal): Promise<RemoteMediaFetchResult> {
    const response = await (this.options.fetch ?? fetch)(url, { signal })
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      throw new Error(`Remote media fetch failed with HTTP ${response.status}.`)
    }
    const body = await readResponseBytes(response, maxBytes, signal)
    const contentType = response.headers.get('content-type') ?? undefined
    return {
      body,
      byteSize: body.byteLength,
      ...(contentType ? { contentType } : {}),
    }
  }

  /** The system resolver had no address; public DNS may, and only public addresses are dialled. */
  private async fetchViaPublicDns(
    url: string,
    maxBytes: number,
    signal: AbortSignal,
    redirects: number,
    dnsError: unknown,
  ): Promise<RemoteMediaFetchResult> {
    const target = new URL(url)
    let addresses: ResolvedAddress[]
    try {
      addresses = await this.resolvePublicDns(target.hostname, signal)
    } catch (error) {
      signal.throwIfAborted()
      throw new RemoteMediaUnreachableError(target.hostname, dnsError, error)
    }
    const response = await (this.options.requestPinned ?? requestPinnedMedia)(target, addresses, maxBytes, signal)
    if (response.status >= 300 && response.status < 400 && response.location) {
      if (redirects >= MAX_REDIRECTS) throw new Error('Remote media redirected too many times.')
      return this.fetchUrl(new URL(response.location, target).toString(), maxBytes, signal, redirects + 1)
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Remote media fetch failed with HTTP ${response.status}.`)
    }
    return {
      body: response.body,
      byteSize: response.body.byteLength,
      ...(response.contentType ? { contentType: response.contentType } : {}),
    }
  }
}

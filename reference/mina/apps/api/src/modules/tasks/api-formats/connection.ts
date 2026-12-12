/**
 * Turns whatever a pool handed out — a platform channel or a personal credential — into the one
 * connection shape callers use, and turns a connection into client options. A personal connection
 * that names its own address goes through the DNS-pinned transport: the address was checked when
 * the credential was saved, but only re-resolving and pinning per request stops a hostname from
 * pointing at link-local metadata by the time we connect. Custom paths stay on that host, so they
 * never need a check of their own.
 */
import { apiFormatOf, effectiveUpstream, upstreamBaseUrl, upstreamSiteFor, type AiUpstream, type SiteUrls } from '@mina/contracts/schemas/ai-upstreams'
import type { ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'

import { HttpsCredentialHttpTransport, type CredentialHttpTransport } from '../../ai-credentials/credential-http-transport'
import type { ResolvedUserCredential } from '../../ai-credentials/credential-resolver'
import type { PlatformChannel } from '../../ai-routing/platform-channel-directory'
import type { UpstreamConnection } from './model-caller'

let sharedTransport: CredentialHttpTransport | undefined

/** Shared safely: the transport holds no per-request state and re-resolves addresses on every call. */
const pinnedTransport = (): CredentialHttpTransport => (sharedTransport ??= new HttpsCredentialHttpTransport())

const connection = (input: {
  provider: string
  upstream: AiUpstream
  /** The model this attempt calls: a relay with several sites serves it from one of them. */
  model: string
  baseUrl: string | undefined
  siteUrls: SiteUrls | undefined
  apiKey: string
  modelAliases: Readonly<Record<string, string>> | undefined
  endpoints: Readonly<ProviderEndpoints> | undefined
  transport?: CredentialHttpTransport
  timeoutMs: number | undefined
}): UpstreamConnection | undefined => {
  const format = apiFormatOf(input.upstream, input.provider)
  const baseUrl = upstreamBaseUrl(input.upstream, input.provider, input.baseUrl, input.model, input.siteUrls)
  if (!format || !baseUrl) return undefined
  return {
    upstream: input.upstream,
    format,
    baseUrl,
    apiKey: input.apiKey,
    modelAliases: input.modelAliases ?? {},
    endpoints: input.endpoints ?? {},
    ...(input.transport ? { transport: input.transport } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
  }
}

/** A platform channel as the connection one call of `model` uses; undefined when it cannot serve it. */
export const platformConnection = (channel: PlatformChannel, model: string, timeoutMs?: number): UpstreamConnection | undefined => {
  const upstream = effectiveUpstream(channel.provider, channel.upstream, channel.baseUrl)
  return upstream ? connection({
    provider: channel.provider, upstream, model, baseUrl: channel.baseUrl, siteUrls: channel.siteUrls, apiKey: channel.apiKey,
    modelAliases: channel.modelAliases, endpoints: channel.endpoints, timeoutMs,
  }) : undefined
}

/** A personal media credential as the connection one call of `model` uses; undefined for a language credential. */
export const accountConnection = (credential: ResolvedUserCredential, model: string, timeoutMs?: number): UpstreamConnection | undefined => {
  const config = credential.providerConfig
  if (config.provider === 'openai_compatible') return undefined
  const baseUrl = config.baseUrl ?? credential.baseUrl
  const upstream = effectiveUpstream(config.provider, config.upstream, baseUrl)
  if (!upstream) return undefined
  // Only an address a person typed is untrusted; the vendor's and a relay's known ones are ours.
  const site = upstreamSiteFor(upstream, config.provider, model)
  const typed = site ? Boolean(config.siteUrls?.[site.id]?.trim()) : Boolean(baseUrl)
  return connection({
    provider: config.provider, upstream, model, baseUrl, siteUrls: config.siteUrls, apiKey: credential.apiKey,
    modelAliases: config.modelAliases, endpoints: config.endpoints, timeoutMs,
    ...(typed ? { transport: pinnedTransport() } : {}),
  })
}

/** What every format's HTTP client takes from a connection. */
export const clientOptions = (connection: UpstreamConnection) => ({
  apiBaseUrl: connection.baseUrl,
  apiKey: connection.apiKey,
  endpoints: connection.endpoints,
  ...(connection.transport ? { transport: connection.transport } : {}),
  ...(connection.timeoutMs !== undefined ? { timeoutMs: connection.timeoutMs } : {}),
})

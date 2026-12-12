/**
 * How a task reaches an upstream. A `ModelSpec` says what a model is — its parameters, media
 * slots and price — and never sends anything; a `ModelCaller` sends one model's validated task in
 * one API format. The router picks a connection, the connection's upstream names the format, and
 * the format's caller for the task's model does the request. Relays that copy a vendor's API reuse
 * the vendor's callers; a relay that deviates gets callers of its own, and no spec changes.
 */
import type { MediaApiFormat } from '@mina/contracts/schemas/provider-endpoints'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
import type { ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'

import type { CredentialHttpTransport } from '../../ai-credentials/credential-http-transport'
import type { ResolvedProviderCredential } from '../../ai-credentials/credential-resolver'
import type { ModelKey } from '../models/model-key'
import type { ParsedTask } from '../models/model-spec'
import type { ProviderPollResult, ProviderStartResult, TaskProviderControl } from '../providers/provider'

/**
 * The API formats callers are written for: the public media formats, plus, for a provider outside
 * the upstream registry (the development provider, test doubles), the provider's own id.
 */
export type ApiFormat = MediaApiFormat | 'dev' | (string & {})

/**
 * Everything one attempt needs to talk to its upstream, whichever pool it came from: a platform
 * channel and a personal credential end up as the same shape.
 */
export interface UpstreamConnection {
  upstream: AiUpstream
  format: MediaApiFormat
  /** Never empty: the vendor's address, the relay's known one, or the connection's own. */
  baseUrl: string
  apiKey: string
  /** Platform model id → the name this upstream knows it by. */
  modelAliases: Readonly<Record<string, string>>
  /** Per-operation paths on the address's host, for a relay whose paths differ from the format's. */
  endpoints: Readonly<ProviderEndpoints>
  /** Set when a person named the address: requests then pin the resolved IP (see `connection.ts`). */
  transport?: CredentialHttpTransport
  /** The administrator's request timeout for the provider. */
  timeoutMs?: number
}

export interface ProviderCallContext {
  /** Who pays and, for a personal connection, whose key this is. */
  credential: ResolvedProviderCredential
  /** Absent only where no pool is wired (the development provider, unit tests): the caller's own client is used. */
  connection?: UpstreamConnection
}

export interface ModelCaller<TParams extends Record<string, unknown> = Record<string, unknown>> {
  readonly format: ApiFormat
  readonly key: ModelKey
  /**
   * Why this format cannot carry this task — a relay without reference audio, say — or undefined
   * when it can. The router leaves such a connection out of this task's attempts.
   */
  unsupported?(task: ParsedTask<TParams>): string | undefined
  start(task: ParsedTask<TParams>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderStartResult>
  /** Asynchronous models only. */
  poll?(task: ParsedTask<TParams>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderPollResult>
  cancel?(task: ParsedTask<TParams>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<void>
}

/** Where a caller gets its HTTP client; tests replace either side. */
export interface CallerClients<TClient> {
  /** Used when an attempt carries no connection (development, unit tests). */
  fallback?: TClient
  /** Builds the client for a connection. */
  forConnection?: (connection: UpstreamConnection) => TClient
}

/** The client of one attempt: the connection's, or the caller's own when there is none. */
export const clientSource = <TClient>(create: (connection: UpstreamConnection) => TClient, standalone: () => TClient, overrides: CallerClients<TClient> = {}) => {
  let own: TClient | undefined
  return (context: ProviderCallContext | undefined): TClient => context?.connection
    ? (overrides.forConnection ?? create)(context.connection)
    : overrides.fallback ?? (own ??= standalone())
}

/** The name the upstream knows a platform model by. */
export const upstreamModel = (context: ProviderCallContext | undefined, model: string, fallback?: ReadonlyMap<string, string>): string =>
  context?.connection?.modelAliases[model] ?? fallback?.get(model) ?? model

/** Whether provider messages must stay out of task output: a personal key's upstream speaks to its owner only. */
export const isPersonalCall = (context: ProviderCallContext | undefined): boolean => context?.credential.source === 'user'

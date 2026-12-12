/**
 * One upstream's way of registering media (真人素材备案, docs/design/media-review): how a connection
 * proves its review credentials and prepares the space registrations go to, and how one medium is
 * submitted, watched, and removed. The engine owns every state, retry and lease; a driver only talks
 * to its upstream and reduces each answer to a `ReviewError` code.
 */
import type { MediaReviewErrorCode, MediaReviewFailureDetail } from '@mina/contracts/modules/media-review'
import type { ResourceKind, ResourceRole } from '@mina/contracts/modules/tasks'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
import type { z } from 'zod'

/** The upstream's own answer behind a `ReviewError`; never a secret or a media URL. */
export type ReviewUpstreamAnswer = Omit<MediaReviewFailureDetail, 'at' | 'message'>

export class ReviewError extends Error {
  constructor(
    readonly code: MediaReviewErrorCode,
    message: string,
    readonly upstream?: ReviewUpstreamAnswer & {
      /** The upstream asked us to slow down: the call did nothing and costs no attempt. */
      throttled?: boolean
    },
  ) {
    super(message)
    this.name = 'ReviewError'
  }
}

/** What a binding keeps about the failure that stopped it. */
export const failureDetailOf = (error: unknown, at = new Date()): MediaReviewFailureDetail => {
  const upstream = error instanceof ReviewError ? error.upstream : undefined
  const message = error instanceof Error ? error.message : undefined
  return {
    ...(upstream?.action ? { action: upstream.action.slice(0, 60) } : {}),
    ...(upstream?.httpStatus !== undefined ? { httpStatus: upstream.httpStatus } : {}),
    ...(upstream?.upstreamCode ? { upstreamCode: upstream.upstreamCode.slice(0, 160) } : {}),
    ...(message ? { message: message.slice(0, 500) } : {}),
    ...(upstream?.requestId ? { requestId: upstream.requestId.slice(0, 200) } : {}),
    at: at.toISOString(),
  }
}

/** Worth asking again later: the same request may well succeed. */
export const isRetryableReviewError = (code: MediaReviewErrorCode): boolean =>
  code === 'transient' || code === 'source_unreachable'

/** About the connection's review settings rather than the medium: the settings stop being usable. */
export const isSettingsReviewError = (code: MediaReviewErrorCode): boolean =>
  code === 'auth_failed' || code === 'permission_denied' || code === 'space_unavailable'

export const reviewErrorCode = (error: unknown): MediaReviewErrorCode =>
  error instanceof ReviewError ? error.code : 'transient'

/** The key a connection itself calls its upstream with, and the address its video requests go to. */
export interface ConnectionKey {
  apiKey: string
  baseUrl: string
}

export interface ReviewContext<Config, Secret, State> {
  config: Config
  secret: Secret
  state: State
}

export type ReviewInspection =
  | { state: 'processing' }
  | { state: 'ready'; ref: string }
  | { state: 'rejected'; detail?: string }

/** What is known of a medium before it is sent: its kind, and for a stored file its format, size and pixels. */
export interface ReviewMedium {
  kind: ResourceKind
  mimeType?: string | undefined
  byteSize?: number | undefined
  width?: number | undefined
  height?: number | undefined
}

/** Why an upstream's published limits rule a medium out, with what the person needs to fix it. */
export interface ReviewRefusal {
  reason: 'format' | 'file_size' | 'dimensions' | 'aspect_ratio'
  params: Record<string, string | number>
}

export interface ReviewDriver<Config = unknown, Secret = unknown, State = unknown> {
  readonly upstream: AiUpstream
  /**
   * Registers with the connection's own key (`Secret` is a `ConnectionKey`): the binding keeps no
   * secret of its own and always uses the key the connection has now.
   */
  readonly usesConnectionKey?: boolean
  readonly configSchema: z.ZodType<Config>
  readonly secretSchema: z.ZodType<Secret>
  readonly stateSchema: z.ZodType<State>
  /** The part of the secret a person may see again, to tell keys apart. */
  secretPreview(secret: Secret): string
  /** Where registrations go, as a person recognizes it. */
  spaceLabel(config: Config, state: State): string

  /** The models whose requests on this upstream can carry registered media. */
  supports(model: string): boolean
  /** Whether this input of a task for `model` is registered before the task is sent. */
  reviews(model: string, input: { kind: ResourceKind; role: ResourceRole }): boolean

  /** Proves the credentials and finds or creates the space; must be safe to repeat. */
  setup(context: ReviewContext<Config, Secret, State | undefined>): Promise<{ spaceKey: string; state: State }>
  /** Starts registering one medium; `clientRef` lets `find` recover it when the answer is lost. */
  submit(context: ReviewContext<Config, Secret, State>, input: { sourceUrl: string; kind: ResourceKind; clientRef: string }): Promise<string>
  /** A medium the upstream's published limits rule out, known before anything is sent; none when it may go. */
  refuses?(medium: ReviewMedium): ReviewRefusal | undefined
  find(context: ReviewContext<Config, Secret, State>, clientRef: string): Promise<string | undefined>
  inspect(context: ReviewContext<Config, Secret, State>, remoteId: string): Promise<ReviewInspection>
  /** Removes a registration; one that is already gone counts as removed. */
  remove(context: ReviewContext<Config, Secret, State>, remoteId: string): Promise<void>
}

/** The upstreams that can register media, each with its driver. */
export class ReviewDriverRegistry {
  private readonly drivers: ReadonlyMap<AiUpstream, ReviewDriver>

  constructor(drivers: readonly ReviewDriver[]) {
    this.drivers = new Map(drivers.map(driver => [driver.upstream, driver]))
  }

  find(upstream: AiUpstream | undefined): ReviewDriver | undefined {
    return upstream ? this.drivers.get(upstream) : undefined
  }

  /** Whether any upstream can carry registered media for this model. */
  supportsAnywhere(model: string): boolean {
    return [...this.drivers.values()].some(driver => driver.supports(model))
  }
}

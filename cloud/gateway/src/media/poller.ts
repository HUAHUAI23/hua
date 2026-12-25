/**
 * Pinned-channel caller resolution for asynchronous media task polling and cancellation.
 * Adapts runtime-neutral `@hua/provider-callers` implementations to the exact channel revision
 * persisted when the task was submitted.
 */
import type { ConnectionId, GenTaskId } from '@hua/ids'
import {
  GOOGLE_GENAI_FORMAT,
  GoogleVeoCaller,
  ProviderCallerError,
  VOLCENGINE_ARK_FORMAT,
  VolcengineArkSeedanceCaller,
  type HttpTransport,
  type ModelCaller,
  type ProviderCallContext,
  type ProviderPoll,
  type ProviderTask,
} from '@hua/provider-callers'
import type { PlatformChannel } from '../channels/platform.ts'
import type { WorkLease } from '../db/leases.ts'

type ModelKey = ProviderTask['model']

const SEEDANCE_KEY_PATTERN = /^video\/volcengine\/(doubao-seedance-[a-z0-9-]+)$/
const SEEDANCE_ALIAS_PATTERN = /^(?:video\/volcengine\/)?(doubao-seedance-[a-z0-9-]+)$/
const VEO_KEY_PATTERN = /^video\/google\/(veo-[\w.-]+)$/
const VEO_ALIAS_PATTERN = /^(?:video\/google\/)?(veo-[\w.-]+)$/

/** Pinned channel credentials and persisted receipt metadata for one poll or cancel attempt. */
export interface PinnedMediaAttempt {
  readonly id: string
  readonly kind: 'image' | 'video'
  /** Logical model key persisted on `gateway_tasks`. */
  readonly model: string
  /** Upstream model name resolved from the pinned channel's `modelAliases`, or `model` when unaliased. */
  readonly upstreamModel: string
  readonly submissionId: string | null
  readonly providerTaskId: string
  readonly route: PlatformChannel
  readonly key: Buffer
  readonly lease: WorkLease
}

/** Pinned-channel operations for an accepted asynchronous media task. */
export interface MediaTaskPoller {
  /** Query the current status and deliverables of `attempt.providerTaskId` on the pinned channel. */
  poll(attempt: PinnedMediaAttempt, transport: HttpTransport, signal: AbortSignal): Promise<ProviderPoll>
  /** Request and confirm upstream cancellation when supported by the provider protocol. */
  cancel?(attempt: PinnedMediaAttempt, transport: HttpTransport, signal: AbortSignal): Promise<void>
}

/** Routing fields used to select a {@link MediaTaskPoller} for a stored task. */
export type MediaPollerTarget = Pick<PinnedMediaAttempt, 'kind' | 'model' | 'upstreamModel' | 'route'>

function authHeaders(format: string, key: Buffer): Readonly<Record<string, string>> {
  const secret = key.toString('utf8')
  if (format === GOOGLE_GENAI_FORMAT) return { 'x-goog-api-key': secret }
  return { Authorization: `Bearer ${secret}` }
}

function buildCallContext(
  attempt: PinnedMediaAttempt,
  transport: HttpTransport,
  signal: AbortSignal,
): ProviderCallContext {
  return {
    connectionId: attempt.route.channelId as ConnectionId,
    taskId: attempt.id as GenTaskId,
    source: 'cloud',
    transport,
    signal,
    baseUrl: attempt.route.upstream,
    providerTaskId: attempt.providerTaskId,
    ...(attempt.submissionId ? { submissionToken: attempt.submissionId } : {}),
    headers: authHeaders(attempt.route.format, attempt.key),
  }
}

function wrapModelCaller(caller: ModelCaller, taskModel: ModelKey): MediaTaskPoller | undefined {
  const poll = caller.poll
  if (!poll) return undefined
  const task: ProviderTask = {
    model: taskModel,
    config: {},
    media: [],
    mode: 'async',
    pricingInput: {},
  }
  const cancel = caller.cancel
  return {
    poll: (attempt, transport, signal) => poll.call(caller, task, buildCallContext(attempt, transport, signal)),
    ...(cancel && {
      cancel: (attempt, transport, signal) => cancel.call(caller, task, buildCallContext(attempt, transport, signal)),
    }),
  }
}

function resolveSeedanceCaller(model: string, upstreamModel: string): { caller: ModelCaller; key: ModelKey } | undefined {
  const direct = SEEDANCE_KEY_PATTERN.exec(model)?.[1]
  const aliased = direct ?? SEEDANCE_ALIAS_PATTERN.exec(upstreamModel)?.[1]
  if (!aliased) return undefined
  const key = `video/volcengine/${aliased}` as ModelKey
  return {
    key,
    caller: new VolcengineArkSeedanceCaller(key, { GenerationError: ProviderCallerError }),
  }
}

function resolveVeoCaller(model: string, upstreamModel: string): { caller: ModelCaller; key: ModelKey } | undefined {
  // Prefer the upstream alias when it names a Veo model so operation path validation matches the upstream response.
  const aliased = VEO_ALIAS_PATTERN.exec(upstreamModel)?.[1] ?? VEO_KEY_PATTERN.exec(model)?.[1]
  if (!aliased) return undefined
  const key = `video/google/${aliased}` as ModelKey
  return {
    key,
    caller: new GoogleVeoCaller(key),
  }
}

/**
 * Create a pinned-channel media task poller resolver supporting custom {@link ModelCaller} registrations
 * alongside built-in Volcengine Ark Seedance and Google GenAI Veo callers.
 * @param callers - Optional registered `ModelCaller` instances matched before built-in callers.
 * @returns Lookup function returning a {@link MediaTaskPoller} when the format and model support async polling.
 */
export function createMediaTaskPoller(
  callers: readonly ModelCaller[] = [],
): (target: MediaPollerTarget) => MediaTaskPoller | undefined {
  return ({ kind, model, upstreamModel, route }) => {
    const exact = callers.find(caller => caller.format === route.format && caller.key === model && caller.poll)
      ?? callers.find(caller => caller.format === route.format && caller.key === '*' && caller.poll)
    if (exact) {
      const taskModel = (exact.key === '*' ? model : exact.key) as ModelKey
      return wrapModelCaller(exact, taskModel)
    }

    if (route.format === VOLCENGINE_ARK_FORMAT && kind === 'video') {
      const seedance = resolveSeedanceCaller(model, upstreamModel)
      if (seedance) return wrapModelCaller(seedance.caller, seedance.key)
    }

    if (route.format === GOOGLE_GENAI_FORMAT && kind === 'video') {
      const veo = resolveVeoCaller(model, upstreamModel)
      if (veo) return wrapModelCaller(veo.caller, veo.key)
    }

    return undefined
  }
}

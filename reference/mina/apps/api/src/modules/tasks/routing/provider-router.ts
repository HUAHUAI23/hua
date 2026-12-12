import type { Task } from '@mina/contracts/modules/tasks'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import {
  CREDENTIAL_PROVIDER_FAILURE_MESSAGE,
  credentialError,
  sanitizedCredentialProviderError,
} from '../../ai-credentials/credential-errors'
import type { ChannelHealth } from '../../ai-routing/channel-health'
import { channelFailure, channelFaultCode, channelHealthFailure } from '../../ai-routing/failover'
import type { PlatformChannelStatusRecorder } from '../../ai-routing/platform-channels.service'
import type { RouteTelemetry } from '../../ai-routing/route-telemetry'
import { describeUpstreamFailure, upstreamFailureDetail, upstreamResultDetail, withUpstreamDetail } from '../../../lib/ai/upstream-failure'
import { isProviderRequestTimeout, providerErrorCode, withRequestTimeout } from '../provider-failure'
import type { ProviderPollResult, ProviderStartResult, TaskProvider, TaskProviderControl } from '../providers/provider'
import { ProviderRequestNotSentError } from '../providers/provider'
import type { ModelCaller, ProviderCallContext } from '../api-formats/model-caller'
import type { ModelRegistry } from '../models/model-registry'
import type { ParsedTask } from '../models/model-spec'
import type { ChannelAttempt, ChannelSelector } from './channel-selector'
import type { TaskMediaReview } from '../task-media-review.port'

export interface CredentialUsageObserver {
  reportAuthFailure(versionId: string, errorCode: string): Promise<void>
  /** A failure that is the connection's but leaves its key valid, such as a wrong address. */
  reportFailure?(versionId: string, errorCode: string): Promise<void>
  reportSuccess(versionId: string): Promise<void>
}

/** Everything that hears how each channel did; all of it optional and none of it may fail a task. */
export interface RouteObservers {
  credentials?: CredentialUsageObserver
  health?: Pick<ChannelHealth, 'reportFailure' | 'reportSuccess'>
  telemetry?: RouteTelemetry
  platformStatus?: Pick<PlatformChannelStatusRecorder, 'success' | 'failure'>
}

type CallKind = 'start' | 'poll' | 'cancel'

const providerStatusCode = (error: unknown): number | undefined =>
  error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number'
    ? error.statusCode
    : undefined

/**
 * A personal connection's failure as its owner sees it: the status and identifier-shaped upstream
 * code (`SetLimitExceeded`, `ModelNotOpen`) that tell a quota stop from a bad key, plus what the
 * upstream said, redacted (see `upstream-failure.ts`). The raw body and message never leave here.
 */
const userProviderFailure = (statusCode: number | undefined, error: unknown, secrets: readonly string[]): Error => {
  const providerCode = providerErrorCode(error)
  const detail = upstreamFailureDetail(error, secrets)
  return withUpstreamDetail(Object.assign(sanitizedCredentialProviderError(statusCode ?? 0, error), {
    ...(providerCode ? { providerCode } : {}),
    message: describeUpstreamFailure(CREDENTIAL_PROVIDER_FAILURE_MESSAGE.replace(/\.$/, ''), detail ?? {
      ...(statusCode ? { httpStatus: statusCode } : {}), ...(providerCode ? { code: providerCode } : {}),
    }),
  }), detail)
}

const isFailedProviderResult = (result: unknown): result is Record<string, unknown> & { code?: string; message?: string } =>
  Boolean(result && typeof result === 'object' && 'status' in result && result.status === 'failed')

/**
 * A personal connection's failed task, kept to its code and its redacted message. Metadata is
 * dropped whole: callers put per-request upstream text there for platform channels.
 */
const sanitizeFailedProviderResult = <T>(result: T, secrets: readonly string[]): T => {
  if (!isFailedProviderResult(result)) return result
  const { metadata: _metadata, ...safe } = result
  const detail = upstreamResultDetail(result, secrets)
  return withUpstreamDetail({
    ...safe,
    message: describeUpstreamFailure(CREDENTIAL_PROVIDER_FAILURE_MESSAGE.replace(/\.$/, ''), detail),
  }, detail) as T
}

/** What a personal connection's answers must never repeat: the key that sent the request. */
const connectionSecrets = (context: ProviderCallContext | undefined): string[] =>
  [context?.connection?.apiKey, context?.credential.source === 'user' ? context.credential.apiKey : undefined]
    .filter((secret): secret is string => Boolean(secret))

/**
 * The upstream a failure came from, on the error or failed result itself: a message about an
 * account names the relay the person signed up with (蘑菇云), not the model's vendor.
 */
const withUpstream = <T>(value: T, upstream: AiUpstream | undefined): T =>
  upstream && value && typeof value === 'object' ? Object.assign(value, { upstream }) : value

/** Which channel a failed submission ended on and how many it skipped, for the task's diagnostics. */
const withRouteDiagnostics = (error: unknown, attempt: ChannelAttempt, failovers: number): unknown =>
  attempt.channelKey && error && typeof error === 'object'
    ? Object.assign(error, { route: { channel: attempt.channelKey, failovers } })
    : error

/** A synchronous model has nothing to poll; asking is a lifecycle mistake, answered as a failure. */
const notAsync = (task: Task): ProviderPollResult => ({
  code: 'TASK_NOT_ASYNC',
  message: `${task.provider}/${task.model} tasks complete on submission and cannot be polled.`,
  status: 'failed',
})

/**
 * The task provider: validates a task against its model (`ModelSpec`), asks the selector which
 * connections may carry it, and lets each connection's format caller (`ModelCaller`) send it. A
 * submission tries the connections in order and moves on only when an answer proves nothing was
 * generated (see `channelFailure`); poll and cancel go back to the connection that accepted it.
 */
export class ProviderRouter implements TaskProvider {
  constructor(
    private readonly registry: ModelRegistry,
    private readonly selector: ChannelSelector,
    private readonly observers: RouteObservers = {},
    /** Keeps a real-person task on the connections that can see its registered media. */
    private readonly review?: Pick<TaskMediaReview, 'accept'>,
  ) {}

  async cancel(task: Task, control?: TaskProviderControl): Promise<void> {
    const parsed = this.parse(task)
    const attempt = await this.selector.assigned(task)
    const caller: ModelCaller = attempt.caller
    if (!caller.cancel) return
    await this.call(attempt, 'cancel', (context) => caller.cancel!(parsed, context, control), control)
  }

  async poll(task: Task, control?: TaskProviderControl): Promise<ProviderPollResult> {
    const parsed = this.parse(task)
    const attempt = await this.selector.assigned(task)
    const caller: ModelCaller = attempt.caller
    if (!caller.poll) return notAsync(task)
    return this.call(attempt, 'poll', (context) => caller.poll!(parsed, context, control), control)
  }

  async start(task: Task, control?: TaskProviderControl): Promise<ProviderStartResult> {
    const parsed = this.parse(task)
    control?.signal?.throwIfAborted()
    const accept = await this.review?.accept(task)
    control?.signal?.throwIfAborted()
    const attempts = await this.selector.forSubmit(task, parsed, accept)
    for (let index = 0; ; index += 1) {
      const attempt = attempts[index]!
      try {
        const result = await this.call(attempt, 'start', (context) => attempt.caller.start(parsed, context, control), control)
        return attempt.route ? { ...result, route: attempt.route } : result
      } catch (error) {
        // Only an answer that proves nothing was generated may be retried elsewhere; anything else
        // could be a paid generation already running on this channel.
        if (index + 1 >= attempts.length || control?.signal?.aborted || !channelFailure(error)) {
          throw withRouteDiagnostics(error, attempt, index)
        }
      }
    }
  }

  private parse(task: Task): ParsedTask<Record<string, unknown>> {
    return this.registry.getForTask(task).parseTask(task)
  }

  private async call<T>(
    attempt: ChannelAttempt,
    kind: CallKind,
    call: (context: ProviderCallContext | undefined) => Promise<T>,
    control?: TaskProviderControl,
  ): Promise<T> {
    control?.signal?.throwIfAborted()
    const context = await attempt.context()
    control?.signal?.throwIfAborted()
    const user = context?.credential.source === 'user' ? context.credential : undefined
    try {
      const result = await call(context)
      this.reportSuccess(attempt, kind)
      if (user && !isFailedProviderResult(result)) {
        await this.observers.credentials?.reportSuccess(user.credentialVersionId).catch(() => undefined)
      }
      const answered = user ? sanitizeFailedProviderResult(result, connectionSecrets(context)) : result
      return isFailedProviderResult(answered) ? withUpstream(answered, context?.connection?.upstream) : answered
    } catch (error) {
      // Cancellation is a local control signal, never evidence about a channel or a key.
      control?.signal?.throwIfAborted()
      this.reportFailure(attempt, kind, error)
      if (error instanceof ProviderRequestNotSentError) throw error
      const statusCode = providerStatusCode(error)
      // Only 401 proves the key itself is bad. A 403 also covers an unpaid account or a model the
      // key may not use; locking the credential for those would outlive the fix on the provider side.
      const upstream = context?.connection?.upstream
      if (user && statusCode === 401) {
        await this.observers.credentials?.reportAuthFailure(user.credentialVersionId, 'AI_PROVIDER_AUTH_FAILED').catch(() => undefined)
        throw withUpstream(withUpstreamDetail(credentialError.invalid(), upstreamFailureDetail(error, connectionSecrets(context))), upstream)
      }
      const timeoutMs = isProviderRequestTimeout(error) ? attempt.timeoutMs : undefined
      if (user) throw withUpstream(withRequestTimeout(userProviderFailure(statusCode, error, connectionSecrets(context)), timeoutMs, error), upstream)
      throw withUpstream(withRequestTimeout(error, timeoutMs), upstream)
    }
  }

  private reportSuccess(attempt: ChannelAttempt, kind: CallKind): void {
    if (!attempt.channelKey) return
    this.observers.health?.reportSuccess(attempt.channelKey)
    // Traffic counts submissions; a poll is the same task coming back, not another request.
    if (kind === 'start') this.observers.telemetry?.record(attempt.channelKey, 'success')
    if (attempt.route?.source === 'system') this.observers.platformStatus?.success(attempt.route.channelId)
  }

  private reportFailure(attempt: ChannelAttempt, kind: CallKind, error: unknown): void {
    if (!attempt.channelKey) return
    const failure = channelHealthFailure(error)
    if (!failure) {
      // The channel answered; the request itself was refused. That is a working channel.
      if (kind === 'start') this.observers.telemetry?.record(attempt.channelKey, 'success')
      return
    }
    this.observers.health?.reportFailure(attempt.channelKey, failure)
    if (kind === 'start') this.observers.telemetry?.record(attempt.channelKey, 'failure')
    if (attempt.route?.source === 'system') {
      this.observers.platformStatus?.failure(attempt.route.channelId, channelFaultCode(failure))
    }
  }
}

/**
 * Picks the connections a media task goes to. Which pool pays — the platform's channels or the
 * account's own connections — was settled when the task was created; which connection serves it is
 * decided here, at submission, from the pool as it is now:
 *
 *   1. the pool's connections that serve the task's provider and model (enabled, with a key, the
 *      model on their list, and an upstream that offers it);
 *   2. whose API format has a caller for the model;
 *   3. whose caller can carry this task (`ModelCaller.unsupported`);
 *   4. ordered by weight and health (`orderChannels`): the weighted pick, the other weighted ones,
 *      standby, then those cooling down.
 *
 * A submitted task is pinned to the one connection that accepted it: the upstream's task id only
 * exists there, so poll and cancel go back to it through the same format.
 */
import { isMediaSystemProvider } from '@mina/contracts/modules/admin'
import { apiFormatOf, effectiveUpstream, isMediaModelProvider, type AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
import type { Task } from '@mina/contracts/modules/tasks'

import { HttpError } from '../../../lib/http/http-error'
import type { AiCredentialResolver, ResolvedProviderCredential } from '../../ai-credentials/credential-resolver'
import { credentialError } from '../../ai-credentials/credential-errors'
import type { PlatformChannel, PlatformChannelDirectory } from '../../ai-routing/platform-channel-directory'
import { orderChannels, type RoutePlannerDeps } from '../../ai-routing/route-planner'
import { accountRotationKey, accountRouteId, narrowedRotationKey, platformRotationKey, platformRouteId } from '../../ai-routing/route-ids'
import type { SystemProviderSource } from '../../system-settings/system-settings.repository'
import { accountConnection, platformConnection } from '../api-formats/connection'
import { vendorFormat, type CallerRegistry } from '../api-formats/caller-registry'
import type { ApiFormat, ModelCaller, ProviderCallContext } from '../api-formats/model-caller'
import { getTaskExecutionBinding, taskRouteOf, type TaskRoute } from '../execution-binding'
import type { ParsedTask } from '../models/model-spec'
import { ProviderRequestNotSentError } from '../providers/provider'

/** Which stored connection an attempt uses: a platform connection, or a personal one by credential (not version). */
export interface ConnectionIdentity {
  type: 'platform_channel' | 'account_credential'
  id: string
}

/** Narrows a submission to some connections, such as those that can see a task's registered media. */
export type ConnectionFilter = (connection: ConnectionIdentity) => boolean

/** One connection one call goes to, with the caller that speaks its format. */
export interface ChannelAttempt {
  caller: ModelCaller
  /** Absent outside the pools (the development provider). */
  connection?: ConnectionIdentity
  /** Recorded on the task once this connection accepts it. Absent outside the pools (the development provider). */
  route?: TaskRoute
  /** Health and rotation identity of the connection. */
  channelKey?: string
  /** The administrator's request timeout, for the message of a call that ran out of it. */
  timeoutMs?: number
  /** Opens the key only for the connection actually tried. */
  context: () => Promise<ProviderCallContext | undefined>
}

interface Candidate {
  id: string
  weight: number
  caller: ModelCaller
  attempt: Omit<ChannelAttempt, 'caller'>
}

const capabilityOf = (task: Task): 'image' | 'video' => task.kind === 'image_generation' ? 'image' : 'video'

const systemModelDisabled = () => new HttpError(409, 'SYSTEM_MODEL_DISABLED', { fallbackMessage: 'This model is disabled by the administrator.', messageKey: 'api_error_system_model_disabled' })

export class ChannelSelector {
  constructor(private readonly deps: {
    callers: CallerRegistry
    credentials?: AiCredentialResolver
    channels?: PlatformChannelDirectory
    settings?: SystemProviderSource
    planner: RoutePlannerDeps
  }) {}

  /**
   * The connections a submission tries, best first. Never empty: an unroutable task throws instead.
   * `accept` leaves out connections this task may not use; it is applied with the caller check, so
   * the remaining connections keep their shares (see `order`).
   */
  async forSubmit(task: Task, parsed: ParsedTask<Record<string, unknown>>, accept?: ConnectionFilter): Promise<ChannelAttempt[]> {
    const credentials = this.deps.credentials
    if (!credentials) return [this.standalone(task, async () => undefined)]
    const capability = capabilityOf(task)
    const binding = getTaskExecutionBinding(task)
    const timeoutMs = await this.requestTimeoutMs(task.provider)
    if (binding.source === 'user') {
      const active = await credentials.resolveActive({ accountId: task.accountId, capability, provider: task.provider, model: task.model })
      // The account switched back to the platform after this task was created: it still bills to the
      // account's own keys, so it needs one of them, not a platform channel.
      if (active.source !== 'user') throw credentialError.missing()
      const candidates = active.members.flatMap((member): Candidate[] => {
        const config = member.providerConfig
        const caller = this.callerFor(task, config.provider === 'openai_compatible' ? undefined : effectiveUpstream(config.provider, config.upstream, config.baseUrl))
        if (!caller) return []
        const id = accountRouteId(member.credentialId)
        return [{ id, weight: member.weight, caller, attempt: {
          connection: { type: 'account_credential', id: member.credentialId },
          route: { source: 'user', credentialVersionId: member.credentialVersionId },
          channelKey: id,
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          context: async () => this.accountContext(member.open(), task.model, timeoutMs),
        } }]
      })
      return this.order(accountRotationKey(task.accountId, capability, `${task.provider}:${task.model}`), candidates, parsed, accept)
    }
    const credential = await credentials.resolveSystem({ capability, expectedProvider: task.provider })
    if (!isMediaSystemProvider(task.provider) || !this.deps.channels) return [this.standalone(task, async () => ({ credential }))]
    const config = await this.deps.settings?.resolve(task.provider)
    const enabled = capability === 'image' ? config?.imageModels : config?.videoModels
    if (enabled?.length && !enabled.includes(task.model)) throw systemModelDisabled()
    const candidates = (await this.deps.channels.candidates(task.provider, task.model)).flatMap((candidate): Candidate[] => {
      const channel = candidate.channel
      const caller = this.callerFor(task, effectiveUpstream(channel.provider, channel.upstream, channel.baseUrl))
      if (!caller || !platformConnection(channel, task.model)) return []
      const id = platformRouteId(channel.id)
      return [{ id, weight: candidate.weight, caller, attempt: {
        connection: { type: 'platform_channel', id: channel.id },
        route: { source: 'system', channelId: channel.id },
        channelKey: id,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        context: async () => this.platformContext(credential, channel, task.model, timeoutMs),
      } }]
    })
    if (!candidates.length) throw new ProviderRequestNotSentError('PROVIDER_NOT_CONFIGURED')
    return this.order(platformRotationKey(task.provider, task.model), candidates, parsed, accept)
  }

  /** The connection a submitted task is pinned to, for poll and cancel. */
  async assigned(task: Task): Promise<ChannelAttempt> {
    const credentials = this.deps.credentials
    if (!credentials) return this.standalone(task, async () => undefined)
    const capability = capabilityOf(task)
    const binding = getTaskExecutionBinding(task)
    const route = taskRouteOf(binding)
    const timeoutMs = await this.requestTimeoutMs(task.provider)
    if (binding.source === 'user') {
      if (route?.source !== 'user') throw credentialError.missing()
      const credential = await credentials.resolvePinned({ accountId: task.accountId, capability, expectedProvider: task.provider, credentialVersionId: route.credentialVersionId })
      if (credential.source !== 'user') throw credentialError.missing()
      const config = credential.providerConfig
      const caller = this.callerFor(task, config.provider === 'openai_compatible' ? undefined : effectiveUpstream(config.provider, config.upstream, config.baseUrl ?? credential.baseUrl))
      if (!caller) throw new ProviderRequestNotSentError('PROVIDER_NOT_CONFIGURED')
      return { caller, route, ...(timeoutMs !== undefined ? { timeoutMs } : {}), context: async () => this.accountContext(credential, task.model, timeoutMs) }
    }
    const credential = await credentials.resolveSystem({ capability, expectedProvider: task.provider })
    if (!isMediaSystemProvider(task.provider) || !this.deps.channels) return this.standalone(task, async () => ({ credential }))
    const channel = route?.source === 'system'
      ? await this.deps.channels.channel(route.channelId)
      // Submitted before channels recorded routes: any channel of the provider is the best guess.
      : (await this.deps.channels.candidates(task.provider, task.model))[0]?.channel
    const caller = channel ? this.callerFor(task, effectiveUpstream(channel.provider, channel.upstream, channel.baseUrl)) : undefined
    if (!channel || !caller) throw new ProviderRequestNotSentError('PROVIDER_NOT_CONFIGURED')
    return {
      caller,
      route: { source: 'system', channelId: channel.id },
      channelKey: platformRouteId(channel.id),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      context: async () => this.platformContext(credential, channel, task.model, timeoutMs),
    }
  }

  /**
   * Orders the candidates that can carry this task. When some cannot, the rest rotate in a cycle
   * of their own, so the configured shares hold among them (see `narrowedRotationKey`).
   */
  private order(key: string, candidates: Candidate[], parsed: ParsedTask<Record<string, unknown>>, accept?: ConnectionFilter): ChannelAttempt[] {
    const able = candidates.filter(candidate => candidate.caller.unsupported?.(parsed) === undefined
      && (!accept || (candidate.attempt.connection !== undefined && accept(candidate.attempt.connection))))
    if (!able.length) {
      throw new ProviderRequestNotSentError(candidates.length ? 'PROVIDER_REQUEST_UNSUPPORTED' : 'PROVIDER_NOT_CONFIGURED')
    }
    const rotation = able.length < candidates.length ? narrowedRotationKey(key, able.map(candidate => candidate.id)) : key
    return orderChannels(rotation, able, this.deps.planner).map(({ caller, attempt }) => ({ caller, ...attempt }))
  }

  /**
   * The caller for this task in the format its connection's upstream speaks. Providers outside the
   * upstream registry (the development one) have only their own format.
   */
  private callerFor(task: Task, upstream: AiUpstream | undefined): ModelCaller | undefined {
    const format: ApiFormat | undefined = upstream && isMediaModelProvider(task.provider) ? apiFormatOf(upstream, task.provider) : vendorFormat(task.provider)
    return format ? this.deps.callers.find(format, task) : undefined
  }

  /** Outside the pools — the development provider, or no channels wired — the vendor's caller, with no connection. */
  private standalone(task: Task, context: ChannelAttempt['context']): ChannelAttempt {
    const caller = this.callerFor(task, undefined)
    if (!caller) throw new ProviderRequestNotSentError('PROVIDER_NOT_CONFIGURED')
    return { caller, context }
  }

  private accountContext(credential: Extract<ResolvedProviderCredential, { source: 'user' }>, model: string, timeoutMs: number | undefined): ProviderCallContext {
    const connection = accountConnection(credential, model, timeoutMs)
    return { credential, ...(connection ? { connection } : {}) }
  }

  private platformContext(credential: ResolvedProviderCredential, channel: PlatformChannel, model: string, timeoutMs: number | undefined): ProviderCallContext {
    const connection = platformConnection(channel, model, timeoutMs)
    return { credential, ...(connection ? { connection } : {}) }
  }

  /**
   * The administrator's per-provider timeout. It bounds personal connections too: they run on the
   * same scheduler slots, so the platform decides how long one may hold one.
   */
  private async requestTimeoutMs(provider: string): Promise<number | undefined> {
    if (!this.deps.settings || !isMediaSystemProvider(provider)) return undefined
    return (await this.deps.settings.resolve(provider).catch(() => undefined))?.timeoutMs
  }
}

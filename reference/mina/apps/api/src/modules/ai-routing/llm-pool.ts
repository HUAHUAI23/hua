/**
 * Language-model pools. A pool is the channels one run may use — the platform's language
 * channels, or an account's own OpenAI-compatible connections — and hands out one
 * `RoutedLanguageModel` per logical model. Platform pools route a model id (each channel applies
 * its own alias); account pools route a tier, which each connection answers with its own model.
 */
import { createHash } from 'node:crypto'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { SystemProviderConfig } from '@mina/contracts/modules/admin'
import { upstreamModelName, type LanguageModelEntry } from '@mina/contracts/modules/language-models'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
import type { ModelEndpointLimits } from '@mina/contracts/schemas/model-call'
import type { LanguageModel } from 'ai'

import { rejectWebPageResponses } from '../../lib/ai/model-errors'
import { probeToolCalling, type ToolCallingProbeResult } from '../../lib/ai/tool-calling'
import { isVideoInputRejection, promptHasVideo, rewriteVideoParts } from '../../lib/ai/video-parts'
import type { MediaProbeResult } from '@mina/contracts/modules/language-models'
import { probeAudioInput, probeVideoInput } from '../../lib/ai/media-probe'
import { transcribe, TranscriptionError, type Transcript } from '../../lib/ai/transcription'
import { appLogger } from '../../lib/logger/logger'
import { modelProviderQueueKey } from '../../lib/ai/provider-queue'
import { RoutedLanguageModel, type LanguageRoute, type LanguageRoutePlanner, type RouteCapacity } from '../../lib/ai/routed-language-model'
import type { ResolvedUserCredential } from '../ai-credentials/credential-resolver'
import { channelFailure, channelFaultCode, channelHealthFailure } from './failover'
import { channelServes, splitFor, type PlatformChannel, type PlatformChannelDirectory } from './platform-channel-directory'
import { accountRotationKey, accountRouteId, platformRotationKey, platformRouteId } from './route-ids'
import { orderChannels } from './route-planner'
import { learnedAt, type ProtocolStep } from './model-capabilities'
import type { RoutingRuntime } from './routing-runtime'

export type LlmTier = 'chat' | 'main' | 'fast' | 'judge'

/**
 * A platform model's name on one connection's upstream (docs/design/language-models): the relay's
 * own name, the official id, or `null` when the relay does not offer it. Built from the catalogue
 * with `upstreamModelName`; without one, every name goes out as it is.
 */
export type LanguageModelNames = (upstream: AiUpstream | undefined, model: string) => string | null

/** An account pool's logical name for a model a person chose, rather than a tier's. */
const CHOSEN = 'model:'
export const sameModelNames: LanguageModelNames = (_upstream, model) => model

/** Known upstreams share the catalogue mapping, including connections saved with old overrides. */
export const platformLlmModelName = (
  channel: Pick<PlatformChannel, 'upstream' | 'modelAliases'>,
  model: string,
  names: LanguageModelNames,
): string | null => channel.upstream && channel.upstream !== 'custom'
  ? names(channel.upstream, model)
  : channel.modelAliases[model] ?? names(channel.upstream, model)

/** Where the names come from: the language-model catalogue, read once per run. */
export interface LanguageModelDirectory {
  catalog(): Promise<readonly (Pick<LanguageModelEntry, 'id' | 'relayNames'> & Partial<Pick<LanguageModelEntry, 'enabled' | 'platform'>>)[]>
}

/**
 * Whether people on the platform's AI may run a model: one of the administrator's own, or a
 * catalogue model offered to the platform and still enabled.
 */
export const platformOffers = async (directory: LanguageModelDirectory | undefined, config: Pick<SystemProviderConfig, 'chatModel' | 'mainModel'> & Partial<Pick<SystemProviderConfig, 'fastModel' | 'judgeModel' | 'accountModelDefaults'>>, model: string): Promise<boolean> => {
  if (model === config.chatModel || model === config.mainModel || model === config.fastModel || model === config.judgeModel) return true
  if (Object.values(config.accountModelDefaults ?? {}).includes(model)) return true
  const models = await directory?.catalog().catch(() => undefined)
  return Boolean(models?.some(entry => entry.id === model && entry.platform === true && entry.enabled !== false))
}

/** Whether some enabled platform channel can send a model: it lists the model, and its relay offers it. */
export const platformServes = async (directory: PlatformChannelDirectory, config: SystemProviderConfig, languageModels?: LanguageModelDirectory): Promise<(model: string) => boolean> => {
  const pool = await platformLlmPool(directory, config, await languageModelNames(languageModels))
  return model => pool.members.some(member => member.upstreamModel(model) !== undefined)
}

/**
 * The catalogue's names for one run. A catalogue that cannot be read (a database not yet upgraded,
 * a blip) must not stop language calls: every model then goes out by its own name, as before.
 */
export const languageModelNames = async (directory: LanguageModelDirectory | undefined): Promise<LanguageModelNames> => {
  if (!directory) return sameModelNames
  const models = await directory.catalog().catch((error: unknown) => {
    appLogger.warn({ err: error }, 'Language-model catalogue unavailable; sending models by their own names.')
    return undefined
  })
  return models ? (upstream, model) => upstreamModelName(models, upstream, model) : sameModelNames
}

export interface LlmPoolMember {
  routeId: string
  weight: number
  channelId?: string
  credentialVersionId?: string
  /** The account's own name for its connection; platform channels have none. */
  label?: string
  baseUrl: string
  apiKey: string
  fetch?: typeof fetch
  /** What whoever configured this member said about its model. */
  limits?: ModelEndpointLimits
  /** The upstream's name for a logical model, or `undefined` when this member cannot serve it. */
  upstreamModel(logical: string): string | undefined
}

export interface LlmPool {
  readonly providerName: string
  readonly members: readonly LlmPoolMember[]
  /** Stable while endpoints and keys stay the same: the admission key and part of resume hashes. */
  readonly key: string
  /** The logical model a tier asks this pool for. */
  logical(tier: LlmTier): string | undefined
  /** The logical model for one chosen model (official id), as a conversation or script picked it. */
  logicalFor(model: string): string
  /** The name traces and prices use for a logical model. */
  displayModel(logical: string): string
  rotationKey(logical: string): string
  /** A member's share for one logical model: a per-model split wins over the member's own weight. */
  weight(member: LlmPoolMember, logical: string): number
}

const poolKey = (members: readonly LlmPoolMember[]): string => members.length === 1
  ? modelProviderQueueKey(members[0]!.baseUrl, members[0]!.apiKey)
  : createHash('sha256').update(JSON.stringify(members.map(member => [member.baseUrl.replace(/\/+$/, ''), member.apiKey]).sort())).digest('hex')

/**
 * The platform's language channels, with the tiers the administrator mapped to model ids. A channel
 * uses the relay's catalogue name. Custom endpoints may have deployment names of their own.
 * A model the relay does not offer is left out.
 */
export const platformLlmPool = async (directory: PlatformChannelDirectory, config: SystemProviderConfig, names: LanguageModelNames = sameModelNames): Promise<LlmPool> => {
  const snapshot = await directory.snapshot()
  const channels = (snapshot.channels.get('llm') ?? []).filter(channel => channel.enabled && channel.apiKey && channel.baseUrl)
  const tierModel = (tier: LlmTier): string | undefined => (tier === 'chat' ? config.chatModel || config.mainModel
    : tier === 'fast' ? config.fastModel || config.mainModel
      : tier === 'judge' ? config.judgeModel || config.mainModel : config.mainModel) || undefined
  const members = channels.map((channel): LlmPoolMember => ({
    routeId: platformRouteId(channel.id),
    weight: channel.weight,
    channelId: channel.id,
    baseUrl: channel.baseUrl,
    apiKey: channel.apiKey,
    ...(channel.limits ? { limits: channel.limits } : {}),
    upstreamModel: logical => channelServes(channel, logical) ? platformLlmModelName(channel, logical, names) ?? undefined : undefined,
  }))
  return {
    providerName: config.providerName,
    members,
    key: poolKey(members),
    logical: tierModel,
    logicalFor: model => model,
    displayModel: logical => logical,
    rotationKey: logical => platformRotationKey('llm', logical),
    // A model with its own split gives a channel it does not list nothing: standby for that model.
    weight: (member, logical) => {
      const split = splitFor(snapshot, 'llm', logical)
      return split ? split.get(member.channelId!) ?? 0 : member.weight
    },
  }
}

/**
 * The strictest structured-output mode every connection of an account pool supports: one that
 * cannot take a JSON schema pulls the whole pool down to plain JSON, which every member can.
 */
export const accountStructuredOutputMode = (members: readonly ResolvedUserCredential[]): 'schema' | 'json' =>
  members.every(member => member.providerConfig.provider === 'openai_compatible' && member.providerConfig.supportsStructuredOutputs) ? 'schema' : 'json'

/**
 * An account's usable OpenAI-compatible connections, each answering a tier with its own model —
 * stored by its official id and sent by the name the connection's relay knows it by.
 */
export const accountLlmPool = (
  accountId: string,
  connections: readonly { credential: ResolvedUserCredential; weight: number; fetch: typeof fetch; limits?: ModelEndpointLimits; label?: string }[],
  names: LanguageModelNames = sameModelNames,
): LlmPool => {
  const official: ((tier: string) => string)[] = []
  const members = connections.flatMap(({ credential, weight, fetch, limits, label }): LlmPoolMember[] => {
    const config = credential.providerConfig
    if (config.provider !== 'openai_compatible') return []
    // A chosen model (`model:<official id>`) replaces the tier's on every connection.
    const model = (tier: string): string => tier.startsWith(CHOSEN) ? tier.slice(CHOSEN.length)
      : tier === 'fast' ? config.fastModel ?? config.mainModel ?? ''
      : tier === 'judge' ? config.judgeModel ?? config.mainModel ?? ''
        // The canvas and studio assistant reads images; the script workbench only writes.
        : tier === 'chat' ? config.chatModel ?? config.mainModel ?? '' : config.mainModel ?? ''
    official.push(model)
    return [{
      routeId: accountRouteId(credential.credentialId),
      weight,
      credentialVersionId: credential.credentialVersionId,
      ...(label ? { label } : {}),
      baseUrl: config.baseUrl,
      apiKey: credential.apiKey,
      fetch,
      ...(limits ? { limits } : {}),
      upstreamModel: tier => {
        const official = model(tier)
        if (!official || (config.allowedModels?.length && !config.allowedModels.includes(official))) return undefined
        return names(config.upstream, official) ?? undefined
      },
    }]
  })
  return {
    providerName: 'openai_compatible',
    members,
    key: poolKey(members),
    logical: tier => tier,
    logicalFor: chosen => `${CHOSEN}${chosen}`,
    // Traces show the model's official id when every connection agrees on it, the tier when they differ.
    displayModel: logical => {
      if (logical.startsWith(CHOSEN)) return logical.slice(CHOSEN.length)
      const models = new Set(official.map(model => model(logical)))
      return models.size === 1 ? [...models][0]! : logical
    },
    rotationKey: logical => accountRotationKey(accountId, 'llm', logical),
    weight: member => member.weight,
  }
}

/**
 * A route that refused native tools is probed again after this long. Short on purpose: the
 * negative only decides the protocol (the envelope works too), relays change, and a probe is one
 * small request, while a wrong negative leaves a route on the envelope for the whole period.
 */
export const TOOL_CALLING_RETRY_MS = 24 * 60 * 60_000
/** A route that refused video or audio input is tried again after this long: relays and models change. */
export const MEDIA_INPUT_RETRY_MS = 7 * 24 * 60 * 60_000
/** An inconclusive probe (timeout, outage) is not repeated sooner than this, per replica. */
export const TOOL_CALLING_UNKNOWN_RETRY_MS = 10 * 60_000
const toolCallingProbes = new Map<string, { running: boolean; at: number }>()
/** A route whose owner keeps agents on the text envelope: never offered tools, never probed. */
const textOnly = (member: LlmPoolMember): boolean => member.limits?.toolProtocol === 'text'

/**
 * Builds routed models from a pool. One instance per binding: it caches one provider client per
 * member, so a run reuses connections across its calls.
 */
export class LlmPoolModels {
  readonly #providers = new Map<string, ReturnType<typeof createOpenAICompatible>>()

  constructor(
    readonly pool: LlmPool,
    private readonly runtime: RoutingRuntime,
    private readonly options: { structuredOutputs: boolean },
  ) {}

  serving(logical: string): LlmPoolMember[] {
    return this.pool.members.filter(member => member.upstreamModel(logical) !== undefined)
  }

  /** Reject globally only when every serving route has a known ceiling. Individual routes
   * still fit the real serialized request to their own configured/learned limits. */
  contextWindowTokens(logical: string): number | undefined {
    const values = this.serving(logical).map(member => this.#capacity(member, member.upstreamModel(logical)!).limits().contextWindowTokens)
    return !values.length || values.some(value => value === undefined) ? undefined : Math.max(...values as number[])
  }

  /** Whether this route has a persisted positive probe. */
  #takesTools(member: LlmPoolMember, logical: string): boolean {
    return !textOnly(member) && this.runtime.capabilities?.get(member.routeId, member.upstreamModel(logical)!)?.toolCalling === true
  }

  /**
   * Native tool calls are enabled when some serving route has a persisted positive probe: a call
   * with tools goes only to such routes (see the planner), so a route that is unknown or refused
   * them never holds the others back. The envelope is for a pool where none takes them.
   */
  toolCallingSupported(logical: string): boolean {
    return this.serving(logical).some(member => this.#takesTools(member, logical))
  }

  /**
   * Starts a background probe for each serving route whose tool calling is not known (routes kept
   * on the text envelope by their owner are never probed): never
   * probed, a negative result older than {@link TOOL_CALLING_RETRY_MS}, or an inconclusive probe
   * older than {@link TOOL_CALLING_UNKNOWN_RETRY_MS}. The current call does not wait for it; later
   * calls use what it learned. Returns the probes started, so a caller (or a test) can await them.
   */
  learnToolCalling(logical: string, probe: (model: LanguageModel) => Promise<ToolCallingProbeResult> = probeToolCalling): Promise<void>[] {
    const registry = this.runtime.capabilities
    if (!registry) return []
    const now = Date.now()
    return this.serving(logical).filter(member => !textOnly(member)).flatMap(member => {
      const upstream = member.upstreamModel(logical)!
      const key = `${member.routeId}\u0000${upstream}`
      const learned = registry.get(member.routeId, upstream)
      if (learned?.toolCalling === true) return []
      if (learned?.toolCalling === false && now - learnedAt(learned, 'toolCalling').getTime() < TOOL_CALLING_RETRY_MS) return []
      const last = toolCallingProbes.get(key)
      if (last && (last.running || now - last.at < TOOL_CALLING_UNKNOWN_RETRY_MS)) return []
      const entry = { running: true, at: now }
      toolCallingProbes.set(key, entry)
      return [probe(this.#provider(member)(upstream) as LanguageModel).then(result => {
        if (result !== 'unknown') registry.learn(member.routeId, upstream, { toolCalling: result === 'supported' })
      }).catch(() => undefined).finally(() => { entry.running = false; entry.at = Date.now() })]
    })
  }

  /**
   * A native step failed before saying anything and the envelope then got through. That is a
   * suspicion, never a verdict: a passing outage looks exactly the same. The route the failed call
   * went to (every serving route when unknown) is probed with the agent's own tools, even if it
   * was proven before; only the probe's refusal sends it back to the envelope. A probe already
   * running, or an inconclusive one within {@link TOOL_CALLING_UNKNOWN_RETRY_MS}, is not repeated.
   * Routes not on native tools are left to {@link learnToolCalling}.
   */
  suspectToolCalling(logical: string, probe: (model: LanguageModel) => Promise<ToolCallingProbeResult> = probeToolCalling, routeId?: string): Promise<void>[] {
    const registry = this.runtime.capabilities
    if (!registry) return []
    const now = Date.now()
    return this.#members(logical, routeId).filter(member => !textOnly(member)).flatMap(member => {
      const upstream = member.upstreamModel(logical)!
      if (registry.get(member.routeId, upstream)?.toolCalling !== true) return []
      const key = `${member.routeId}\u0000${upstream}`
      const last = toolCallingProbes.get(key)
      if (last && (last.running || now - last.at < TOOL_CALLING_UNKNOWN_RETRY_MS)) return []
      const entry = { running: true, at: now }
      toolCallingProbes.set(key, entry)
      return [probe(this.#provider(member)(upstream) as LanguageModel).then(result => {
        if (result === 'unsupported') registry.learn(member.routeId, upstream, { toolCalling: false })
      }).catch(() => undefined).finally(() => { entry.running = false; entry.at = Date.now() })]
    })
  }

  /**
   * The provider rejected the `tools` parameter in words: that route (every serving route when
   * the caller cannot tell which one answered) goes back to the text envelope.
   */
  rejectToolCalling(logical: string, routeId?: string): void {
    for (const member of this.#members(logical, routeId)) this.runtime.capabilities?.learn(member.routeId, member.upstreamModel(logical)!, { toolCalling: false })
  }

  /** Counts one agent step against the route that served it; a route no longer in the pool is not counted. */
  countProtocol(logical: string, routeId: string, step: ProtocolStep): void {
    const member = this.serving(logical).find(candidate => candidate.routeId === routeId)
    if (member) this.runtime.capabilities?.countProtocol(routeId, member.upstreamModel(logical)!, step)
  }

  /** The serving routes, or the one named when it serves this model. */
  #members(logical: string, routeId?: string): LlmPoolMember[] {
    const serving = this.serving(logical)
    const named = routeId ? serving.filter(member => member.routeId === routeId) : []
    return named.length ? named : serving
  }

  /** Whether this route refused video input within {@link MEDIA_INPUT_RETRY_MS}; it is tried again once the lesson is a week old. */
  #refusesVideo(member: LlmPoolMember, logical: string): boolean {
    const learned = this.runtime.capabilities?.get(member.routeId, member.upstreamModel(logical)!)
    return learned?.videoInput === false && Date.now() - learnedAt(learned, 'videoInput').getTime() < MEDIA_INPUT_RETRY_MS
  }

  /**
   * Whether every serving route refused video input. A call with a video goes only to routes that
   * have not refused it (see the planner), so one refusing relay does not cost the others; the
   * caller reads from stills only when none is left.
   */
  videoInputRefused(logical: string): boolean {
    const serving = this.serving(logical)
    return serving.length > 0 && serving.every(member => this.#refusesVideo(member, logical))
  }

  /** A video call was refused after every route that might take it had its turn: all of them read from stills until tried again. */
  rejectVideoInput(logical: string): void {
    for (const member of this.serving(logical)) this.runtime.capabilities?.learn(member.routeId, member.upstreamModel(logical)!, { videoInput: false })
  }

  /** Whether some serving route was seen reading video (a probe or a call that proved it) and has not refused it since. */
  videoInputConfirmed(logical: string): boolean {
    return this.serving(logical).some(member => this.runtime.capabilities?.get(member.routeId, member.upstreamModel(logical)!)?.videoInput === true)
  }

  /**
   * Sends every serving route the short probe clip and records what each did with it: read it
   * (true), refused or silently dropped it (false); a probe that could not be asked teaches nothing.
   */
  async probeVideoInput(logical: string, signal?: AbortSignal): Promise<Array<{ routeId: string; result: MediaProbeResult }>> {
    return Promise.all(this.serving(logical).map(async member => {
      const upstream = member.upstreamModel(logical)!
      const result = await probeVideoInput(this.#provider(member)(upstream) as LanguageModel, signal)
      if (result !== 'unknown') this.runtime.capabilities?.learn(member.routeId, upstream, { videoInput: result === 'supported' })
      return { routeId: member.routeId, result }
    }))
  }

  /** Whether this route refused or dropped audio within {@link MEDIA_INPUT_RETRY_MS}. */
  #refusesAudio(member: LlmPoolMember, logical: string): boolean {
    const learned = this.runtime.capabilities?.get(member.routeId, member.upstreamModel(logical)!)
    return learned?.audioInput === false && Date.now() - learnedAt(learned, 'audioInput').getTime() < MEDIA_INPUT_RETRY_MS
  }

  #transcriptionTarget(member: LlmPoolMember, upstream: string) {
    return { baseUrl: member.baseUrl, apiKey: member.apiKey, model: upstream, fetch: rejectWebPageResponses(member.fetch ?? globalThis.fetch, [member.apiKey]) }
  }

  /** A successful speech-to-text probe alone does not establish chat audio support. */
  audioInputConfirmed(logical: string): boolean {
    return this.serving(logical).some(member => {
      const learned = this.runtime.capabilities?.get(member.routeId, member.upstreamModel(logical)!)
      return learned?.audioInput === true && learned.audioTransport === 'chat_audio'
    })
  }

  /** Whether every serving route refused audio recently: transcription is skipped and the words come from the picture. */
  audioInputRefused(logical: string): boolean {
    const serving = this.serving(logical)
    return serving.length > 0 && serving.every(member => this.#refusesAudio(member, logical))
  }

  /** The probe clip for audio on every serving route; a route that heard it keeps the request shape it took. */
  async probeAudioInput(logical: string, signal?: AbortSignal): Promise<Array<{ routeId: string; result: MediaProbeResult }>> {
    return Promise.all(this.serving(logical).map(async member => {
      const upstream = member.upstreamModel(logical)!
      const probe = await probeAudioInput(this.#transcriptionTarget(member, upstream), signal)
      if (probe.result !== 'unknown') this.runtime.capabilities?.learn(member.routeId, upstream, { audioInput: probe.result === 'supported', ...(probe.transport ? { audioTransport: probe.transport } : {}) })
      return { routeId: member.routeId, result: probe.result }
    }))
  }

  /**
   * One clip transcribed by the first route that takes it: routes known to read audio first,
   * those that refused it recently left out. A route that refuses learns it; one that fails
   * otherwise is skipped for this clip only. Throws when no route produced a transcript.
   */
  async transcribe(logical: string, audio: { bytes: Uint8Array; mime: string; format: string; name: string }, signal?: AbortSignal): Promise<Transcript> {
    const registry = this.runtime.capabilities
    const candidates = this.serving(logical).filter(member => !this.#refusesAudio(member, logical))
      .sort((a, b) => Number(registry?.get(b.routeId, b.upstreamModel(logical)!)?.audioInput === true) - Number(registry?.get(a.routeId, a.upstreamModel(logical)!)?.audioInput === true))
    let last: unknown = new TranscriptionError('No route takes audio for this model.', undefined, true)
    for (const member of candidates) {
      const upstream = member.upstreamModel(logical)!
      const target = this.#transcriptionTarget(member, upstream)
      let learned = registry?.get(member.routeId, upstream)
      // A route not yet seen transcribing hears the known clip first: one that accepts audio but
      // never passes it on would otherwise return words nobody said.
      if (learned?.audioInput !== true || !learned.audioTransport) {
        const probe = await probeAudioInput(target, signal)
        if (probe.result === 'unknown') { last = new TranscriptionError('The audio probe could not be asked.'); continue }
        registry?.learn(member.routeId, upstream, { audioInput: probe.result === 'supported', ...(probe.transport ? { audioTransport: probe.transport } : {}) })
        if (probe.result !== 'supported') { last = new TranscriptionError('The route does not read audio.', undefined, true); continue }
        learned = registry?.get(member.routeId, upstream) ?? { audioInput: true, ...(probe.transport ? { audioTransport: probe.transport } : {}), updatedAt: new Date() }
      }
      try {
        const transcript = await transcribe(target, audio, { ...(learned.audioTransport ? { transport: learned.audioTransport } : {}), ...(signal ? { signal } : {}) })
        return transcript
      } catch (error) {
        if (signal?.aborted) throw error
        last = error
        if (error instanceof TranscriptionError && error.refused) registry?.learn(member.routeId, upstream, { audioInput: false })
      }
    }
    throw last
  }

  /** Loads what the pool's routes already learned, so the first call starts inside known bounds. */
  async prepare(): Promise<this> {
    await this.runtime.capabilities?.preload(this.pool.members.map(member => member.routeId))
    return this
  }

  /** The longest first-chunk wait any member asked for: one call's budget is set before routing. */
  firstChunkTimeoutMs(): number | undefined {
    const values = this.pool.members.map(member => member.limits?.firstChunkTimeoutMs).filter((value): value is number => value !== undefined)
    return values.length ? Math.max(...values) : undefined
  }

  /**
   * Concurrency slots: one per channel that takes regular traffic, at the concurrency its owner set
   * (unset follows the platform default), so a channel added adds its own capacity.
   */
  slots(): readonly (number | undefined)[] {
    const serving = this.pool.members.filter(member => member.weight > 0)
    return serving.length ? serving.map(member => member.limits?.concurrency) : [undefined]
  }

  create(logical: string): LanguageModel | undefined {
    if (!this.serving(logical).length) return undefined
    return new RoutedLanguageModel(this.pool.providerName, this.pool.displayModel(logical), this.#planner(logical))
  }

  #planner(logical: string): LanguageRoutePlanner {
    const runtime = this.runtime
    const routeOf = new Map<string, LlmPoolMember>()
    const report = (route: LanguageRoute, outcome: 'success' | 'failure', error?: unknown, committed = false) => {
      const member = routeOf.get(route.id)
      if (outcome === 'success') {
        runtime.health.reportSuccess(route.id)
        runtime.telemetry?.record(route.id, 'success')
        if (member?.channelId) runtime.platformStatus?.success(member.channelId)
        return
      }
      // A route that does not take video learns it alone; the call moves on to the next route.
      if (isVideoInputRejection(error)) {
        if (member) runtime.capabilities?.learn(route.id, member.upstreamModel(logical)!, { videoInput: false })
        return
      }
      const failure = channelHealthFailure(error)
      if (!failure) return
      runtime.health.reportFailure(route.id, failure)
      // A committed stream was already counted when it started.
      if (!committed) runtime.telemetry?.record(route.id, 'failure')
      if (member?.channelId) runtime.platformStatus?.failure(member.channelId, channelFaultCode(failure))
    }
    return {
      plan: options => {
        const serving = this.serving(logical)
        // A call with native tools goes only to routes proven to take them, and a call with a video
        // skips routes that refused video; each filter applies unless it would leave nothing.
        const withTools = options?.tools?.length ? serving.filter(member => this.#takesTools(member, logical)) : serving
        const able = withTools.length ? withTools : serving
        const willing = options && promptHasVideo(options.prompt) ? able.filter(member => !this.#refusesVideo(member, logical)) : able
        const candidates = (willing.length ? willing : able).map(member => ({ id: member.routeId, weight: this.pool.weight(member, logical), member }))
        return orderChannels(this.pool.rotationKey(logical), candidates, runtime).map(({ member }) => {
          routeOf.set(member.routeId, member)
          const upstream = member.upstreamModel(logical)!
          return {
            id: member.routeId,
            ...(member.credentialVersionId ? { credentialVersionId: member.credentialVersionId } : {}),
            ...(member.label ? { label: member.label } : {}),
            // Platform channels may rename a model; the response keeps reporting the platform's id.
            ...(member.channelId && upstream !== logical ? { reportedModelId: logical } : {}),
            modelId: upstream,
            capacity: this.#capacity(member, upstream),
            model: () => this.#provider(member)(upstream) as ReturnType<LanguageRoute['model']>,
          }
        })
      },
      failover: error => channelFailure(error) !== undefined || isVideoInputRejection(error),
      reportSuccess: route => report(route, 'success'),
      reportFailure: (route, error, committed) => report(route, 'failure', error, committed),
    }
  }

  #capacity(member: LlmPoolMember, upstream: string): RouteCapacity {
    const registry = this.runtime.capabilities
    return {
      limits: () => {
        const learned = registry?.get(member.routeId, upstream)
        const min = (a?: number, b?: number) => a === undefined ? b : b === undefined ? a : Math.min(a, b)
        const maxOutputTokens = min(member.limits?.maxOutputTokens, learned?.maxOutputTokens)
        const contextWindowTokens = min(member.limits?.contextWindowTokens, learned?.contextWindowTokens)
        return { ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
          ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
          ...(learned?.tokenParameter ? { tokenParameter: learned.tokenParameter } : {}) }
      },
      learn: patch => registry?.learn(member.routeId, upstream, patch),
    }
  }

  #provider(member: LlmPoolMember) {
    let provider = this.#providers.get(member.routeId)
    if (!provider) {
      const registry = this.runtime.capabilities
      provider = createOpenAICompatible({
        apiKey: member.apiKey,
        baseURL: member.baseUrl,
        includeUsage: true,
        name: this.pool.providerName,
        // A wrong base URL on a relay answers 200 with its web site; caught here it is a channel
        // fault with a name, instead of a stream that parses as empty.
        fetch: rejectWebPageResponses(member.fetch ?? globalThis.fetch, [member.apiKey]),
        supportsStructuredOutputs: this.options.structuredOutputs,
        // OpenAI's current models take the output limit as `max_completion_tokens`; most relays still
        // want `max_tokens`. The route switches once the upstream says so.
        transformRequestBody: raw => {
          const body = rewriteVideoParts(raw)
          if (body.max_tokens === undefined || typeof body.model !== 'string'
            || registry?.get(member.routeId, body.model)?.tokenParameter !== 'max_completion_tokens') return body
          const { max_tokens: limit, ...rest } = body
          return { ...rest, max_completion_tokens: limit }
        },
      })
      this.#providers.set(member.routeId, provider)
    }
    return provider
  }
}

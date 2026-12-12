/**
 * One logical language model over several upstream channels. Each call asks the planner for an
 * ordered list of channels and delegates to the first; an error raised before the provider returned
 * a stream — an HTTP rejection, a refused connection — moves on to the next channel when the
 * planner says the failure belongs to the channel. Once a stream is returned the call is committed:
 * text may already be on its way to the user, so a mid-stream failure is the caller's to handle.
 *
 * Before moving on, a channel gets to adapt: an upstream that rejects the output limit — too large
 * for the model, too large for its context next to this prompt, or sent under the wrong parameter
 * name — rejected a request it provably did not accept, so the same channel is asked again within
 * the bounds the rejection named, and the route remembers them for its next call.
 */
import type { ModelCallSkippedRoute } from '@mina/contracts/schemas/ai-routing'
import type { LanguageModel } from 'ai'

import { ModelCallError, providerFailureDetails } from './model-errors'
import { estimateTokens, MIN_OUTPUT_ROOM } from './request-budget'

export type LanguageModelV3 = Extract<LanguageModel, { specificationVersion: 'v3' }>
type CallOptions = Parameters<LanguageModelV3['doStream']>[0]
type StreamResult = Awaited<ReturnType<LanguageModelV3['doStream']>>

export interface LanguageRoute {
  /** Health and rotation identity; also what traces record as the channel. */
  id: string
  /** The connection version a BYOK call is billed to. */
  credentialVersionId?: string
  /**
   * The id the response should report when the channel renamed the model: prices and traces key on
   * the platform's model id, not on whatever a relay calls it.
   */
  reportedModelId?: string
  /** The model this route asks its upstream for; traces name it when the call fails before answering. */
  modelId?: string
  /** What the account calls this connection, for telling its owner which one failed; absent on platform channels. */
  label?: string
  /** What the route knows about its model; absent, requests go out exactly as the caller built them. */
  capacity?: RouteCapacity
  model(): LanguageModelV3
}

export interface RouteCapacityLimits {
  maxOutputTokens?: number
  contextWindowTokens?: number
  tokenParameter?: 'max_tokens' | 'max_completion_tokens'
}

export interface RouteCapacity {
  /** Configured bounds tightened by what the upstream proved. */
  limits(): RouteCapacityLimits
  learn(patch: RouteCapacityLimits): void
}

/** Output limits tried in turn when a rejection names no number. */
export const OUTPUT_LIMIT_LADDER = [65_536, 32_768, 16_384, 8_192, 4_096] as const
/** Rejections one channel may answer by adapting before the call moves on. */
const MAX_ADAPTATIONS = 3
/** Slack left between the prompt and the window, for the template tokens the upstream adds. */
const WINDOW_MARGIN = 256

export interface LanguageRoutePlanner {
  /** Ordered channels for one call, best first; the call's options let a planner leave out routes that cannot take it. */
  plan(options?: CallOptions): LanguageRoute[]
  /** Whether another channel may take the call after this failure. */
  failover(error: unknown): boolean
  reportSuccess(route: LanguageRoute): void
  /** `committed`: the failure came after the stream started, inside a call already counted. */
  reportFailure(route: LanguageRoute, error: unknown, committed?: boolean): void
}

export interface LanguageRouteInfo {
  channel: string
  credentialVersionId?: string
  /** The account's own name for the connection (see {@link LanguageRoute.label}). */
  label?: string
  /** The model asked for on that channel: the platform's id when the channel renamed it. */
  modelId?: string
  failovers: number
  /** The channels the call left behind, and why; empty when the first channel served it. */
  skipped: ModelCallSkippedRoute[]
  /** The output limit the channel finally accepted, when it differs from what the caller asked. */
  adaptedMaxOutputTokens?: number
}

/** A left-behind channel's failure, reduced to the identifiers traces may keep. */
const skippedRoute = (route: LanguageRoute, error: unknown): ModelCallSkippedRoute => {
  const details = providerFailureDetails(error)
  const own = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : undefined
  const code = details.permanentCode ?? (own && /^[A-Z][A-Z0-9_]{0,79}$/.test(own) ? own : undefined)
  return { channel: route.id, ...(details.status !== undefined ? { httpStatus: details.status } : {}),
    ...(code ? { code } : {}), ...(details.providerCode ? { providerCode: details.providerCode.slice(0, 64) } : {}) }
}

/** The route part of a call's trace diagnostics. */
export const routeDiagnostics = (route: LanguageRouteInfo) => ({ channel: route.channel, failovers: route.failovers,
  ...(route.skipped.length ? { skipped: route.skipped } : {}) })

const lastRouteKey: unique symbol = Symbol('mina.routedModel.lastRoute')

/**
 * The channel the model's latest call went to. A model instance serves one call at a time in every
 * runtime that reads this (one instance per chain call), so the latest call is the caller's call.
 */
export const lastRouteOf = (model: LanguageModel | undefined): LanguageRouteInfo | undefined =>
  model && typeof model === 'object' ? (model as { [lastRouteKey]?: LanguageRouteInfo })[lastRouteKey] : undefined

export class RoutedLanguageModel implements LanguageModelV3 {
  readonly specificationVersion = 'v3' as const
  [lastRouteKey]: LanguageRouteInfo | undefined

  constructor(
    readonly provider: string,
    readonly modelId: string,
    private readonly planner: LanguageRoutePlanner,
  ) {}

  /**
   * OpenAI-compatible upstreams accept no URL parts natively, so media is always inlined. Asking a
   * channel here would also advance the rotation without a request.
   */
  readonly supportedUrls: LanguageModelV3['supportedUrls'] = {}

  doGenerate(options: CallOptions): ReturnType<LanguageModelV3['doGenerate']> {
    return this.#route(options, async (route, model, callOptions) => {
      const result = await model.doGenerate(callOptions)
      this.planner.reportSuccess(route)
      return route.reportedModelId && result.response
        ? { ...result, response: { ...result.response, modelId: route.reportedModelId } }
        : result
    })
  }

  doStream(options: CallOptions): ReturnType<LanguageModelV3['doStream']> {
    return this.#route(options, async (route, model, callOptions) => {
      const result = await model.doStream(callOptions)
      this.planner.reportSuccess(route)
      return { ...result, stream: this.#observe(result.stream, route) }
    })
  }

  async #route<T>(options: CallOptions, call: (route: LanguageRoute, model: LanguageModelV3, options: CallOptions) => Promise<T>): Promise<T> {
    const routes = this.planner.plan(options)
    if (!routes.length) throw Object.assign(new Error('No language model channel can serve this model.'), { code: 'AI_NOT_CONFIGURED' })
    const skipped: ModelCallSkippedRoute[] = []
    for (let index = 0; ; index += 1) {
      const route = routes[index]!
      const window = route.capacity?.limits().contextWindowTokens
      if (window !== undefined && promptTokens(options.prompt) + WINDOW_MARGIN + MIN_OUTPUT_ROOM > window) {
        const error = new ModelCallError('AI_CONTEXT_TOO_LARGE', { contextWindowTokens: window, estimatedInputTokens: promptTokens(options.prompt) })
        const modelId = route.reportedModelId ?? route.modelId
        this[lastRouteKey] = { channel: route.id, ...(modelId ? { modelId } : {}), failovers: index, skipped: [...skipped] }
        if (index + 1 >= routes.length) throw error
        skipped.push(skippedRoute(route, error))
        continue
      }
      let callOptions = withoutRefused(fitToRoute(options, route), route)
      for (let adaptations = 0; ; adaptations += 1) {
        const modelId = route.reportedModelId ?? route.modelId
        this[lastRouteKey] = { channel: route.id, ...(route.credentialVersionId ? { credentialVersionId: route.credentialVersionId } : {}),
          ...(route.label ? { label: route.label } : {}), ...(modelId ? { modelId } : {}), failovers: index, skipped: [...skipped],
          ...(callOptions.maxOutputTokens !== options.maxOutputTokens && callOptions.maxOutputTokens !== undefined ? { adaptedMaxOutputTokens: callOptions.maxOutputTokens } : {}) }
        try {
          return await call(route, route.model(), callOptions)
        } catch (error) {
          // A caller that gave up is not evidence about the channel.
          if (options.abortSignal?.aborted) throw error
          const adapted = adaptations < MAX_ADAPTATIONS ? adaptToRejection(error, callOptions, route) : undefined
          if (adapted) { callOptions = adapted; continue }
          this.planner.reportFailure(route, error)
          // A relay can return 5xx after dispatching a paid generation. HTTP failure alone does
          // not authorize a second generation, even when another channel is healthy; an answer
          // saying the upstream was too busy to take the request does.
          const details = providerFailureDetails(error)
          if (details.status === 408 || (details.status !== undefined && details.status >= 500 && !details.upstreamDeclined)) throw error
          if (index + 1 >= routes.length || !this.planner.failover(error)) throw error
          skipped.push(skippedRoute(route, error))
          break
        }
      }
    }
  }

  /** A failure inside an already-committed stream still counts against its channel's health. */
  #observe(stream: StreamResult['stream'], route: LanguageRoute): StreamResult['stream'] {
    const planner = this.planner
    return stream.pipeThrough(new TransformStream({
      transform(part, controller) {
        if (part.type === 'error') planner.reportFailure(route, part.error, true)
        controller.enqueue(part.type === 'response-metadata' && route.reportedModelId ? { ...part, modelId: route.reportedModelId } : part)
      },
    }))
  }
}

/** Prompt text as the upstream will count it; media parts are charged a flat share each. */
const promptTokens = (prompt: CallOptions['prompt']): number => {
  let text = '', media = 0
  for (const message of prompt) {
    if (typeof message.content === 'string') { text += message.content; continue }
    for (const part of message.content as readonly { type: string; text?: unknown }[]) {
      if (typeof part.text === 'string') text += part.text
      else if (part.type === 'file' || part.type === 'image') media += 1
      else text += JSON.stringify(part).slice(0, 20_000)
    }
  }
  return estimateTokens(text) + media * 1_500
}

/** Start every call inside what the route already knows, instead of relearning it. */
const fitToRoute = (options: CallOptions, route: LanguageRoute): CallOptions => {
  const limits = route.capacity?.limits()
  if (!limits || options.maxOutputTokens === undefined) return options
  let max = Math.min(options.maxOutputTokens, limits.maxOutputTokens ?? Infinity)
  if (limits.contextWindowTokens !== undefined) {
    const room = limits.contextWindowTokens - promptTokens(options.prompt) - WINDOW_MARGIN
    // Too little room is the input's problem: send it and let the upstream say so.
    if (room >= MIN_OUTPUT_ROOM) max = Math.min(max, room)
  }
  return max === options.maxOutputTokens ? options : { ...options, maxOutputTokens: max }
}

/** Optional hint fields each route's upstream has refused, remembered for this process. */
const refusedHints = new Map<string, Set<string>>()
/** Where each optional request field sits among a call's provider options. */
const HINT_KEYS: Record<string, readonly string[]> = { prompt_cache_key: ['prompt_cache_key'], reasoning_effort: ['reasoningEffort', 'reasoning_effort'] }

const stripHints = (options: CallOptions, names: ReadonlySet<string>): CallOptions => {
  if (!names.size || !options.providerOptions) return options
  const keys = new Set([...names].flatMap(name => HINT_KEYS[name] ?? [name]))
  let changed = false
  const providerOptions = Object.fromEntries(Object.entries(options.providerOptions).map(([provider, values]) => {
    const kept = Object.fromEntries(Object.entries(values ?? {}).filter(([key]) => {
      const drop = keys.has(key)
      changed ||= drop
      return !drop
    }))
    return [provider, kept]
  }))
  return changed ? { ...options, providerOptions: providerOptions as NonNullable<CallOptions['providerOptions']> } : options
}

/** A call leaves out the hints this route's upstream already refused. */
const withoutRefused = (options: CallOptions, route: LanguageRoute): CallOptions => stripHints(options, refusedHints.get(route.id) ?? new Set())

/**
 * The same request within the bounds a rejection named, or `undefined` when the rejection is not
 * about the output limit. Only provably unaccepted answers (HTTP 400/413/422) qualify.
 */
const adaptToRejection = (error: unknown, options: CallOptions, route: LanguageRoute): CallOptions | undefined => {
  const { status, requestHints: hints } = providerFailureDetails(error)
  if (!hints || (status !== undefined && ![400, 413, 422].includes(status))) return undefined
  if (hints.optionalParametersRejected?.length) {
    const refused = refusedHints.get(route.id) ?? new Set<string>()
    const before = refused.size
    for (const name of hints.optionalParametersRejected) refused.add(name)
    refusedHints.set(route.id, refused)
    const stripped = stripHints(options, refused)
    // Something was taken out: the request is whole without it. Otherwise the hint was not the cause.
    if (stripped !== options || refused.size > before) return stripped !== options ? stripped : undefined
  }
  if (hints.tokenParameterRejected) {
    if (!route.capacity || route.capacity.limits().tokenParameter === 'max_completion_tokens') return undefined
    route.capacity.learn({ tokenParameter: 'max_completion_tokens' })
    return { ...options }
  }
  if (hints.contextWindow !== undefined) route.capacity?.learn({ contextWindowTokens: hints.contextWindow })
  const current = options.maxOutputTokens
  if (current === undefined) return undefined
  let next: number | undefined
  if (hints.contextWindow !== undefined && hints.promptTokens !== undefined) {
    // The prompt itself does not fit: no output limit can fix that.
    if (hints.promptTokens + MIN_OUTPUT_ROOM > hints.contextWindow) return undefined
    next = hints.contextWindow - hints.promptTokens - WINDOW_MARGIN
  } else if (hints.outputLimitRejected) {
    next = hints.limitCandidates?.filter(value => value < current).sort((a, b) => b - a)[0]
      ?? OUTPUT_LIMIT_LADDER.find(value => value < current)
    if (next !== undefined) route.capacity?.learn({ maxOutputTokens: next })
  }
  if (next === undefined || next < 256 || next >= current) return undefined
  return { ...options, maxOutputTokens: next }
}

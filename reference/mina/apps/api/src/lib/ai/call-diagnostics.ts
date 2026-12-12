import { ModelCallDiagnosticsSchema, type ModelCallDiagnostics } from '@mina/contracts/schemas/model-call'
import { modelFailureDetails, providerFailureDetails } from './model-errors'
import { taggedUpstreamDetailOnChain } from './upstream-failure'

export function modelResponseDiagnostics(response?: { id?: string; headers?: Record<string, string> }, rawFinishReason?: string): ModelCallDiagnostics {
  const requestId = providerFailureDetails({ headers: response?.headers }).requestId ?? response?.id
  return {
    ...(requestId && /^[\w.:/-]{1,200}$/.test(requestId) ? { providerRequestId: requestId } : {}),
    ...(rawFinishReason && /^[\w-]{1,160}$/.test(rawFinishReason) ? { rawFinishReason } : {}),
  }
}

type CacheUsage = {
  inputTokenDetails?: { cacheReadTokens?: number | undefined; cacheWriteTokens?: number | undefined } | undefined
  cachedInputTokens?: number | undefined
  /** The upstream's own usage report, as it sent it. */
  raw?: unknown
}

const tokenCount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined

/**
 * Where upstreams report prompt-cache reads in their own usage: OpenAI and most relays under
 * `prompt_tokens_details`, DeepSeek as `prompt_cache_hit_tokens`, Anthropic-style relays as
 * `cache_read_input_tokens`, Kimi at the top level, Gemini as its cached content count.
 */
const CACHE_READ_FIELDS = [
  'prompt_tokens_details.cached_tokens', 'prompt_cache_hit_tokens', 'cache_read_input_tokens', 'prompt_tokens_details.cache_read_input_tokens',
  'input_tokens_details.cached_tokens', 'cached_tokens', 'cached_content_token_count', 'cachedContentTokenCount', 'usage_metadata.cached_content_token_count',
] as const
const CACHE_WRITE_FIELDS = ['cache_creation_input_tokens', 'prompt_tokens_details.cache_creation_input_tokens', 'prompt_tokens_details.cache_write_tokens'] as const

const at = (raw: unknown, path: string): unknown => path.split('.').reduce<unknown>((value, key) =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined, raw)

/** The largest cache figure the upstream reported under any name it uses, and that name. */
const reported = (raw: unknown, fields: readonly string[]): { tokens: number; field: string } | undefined => {
  let best: { tokens: number; field: string } | undefined
  for (const field of fields) {
    const tokens = tokenCount(at(raw, field))
    if (tokens !== undefined && (!best || tokens > best.tokens)) best = { tokens, field }
  }
  return best
}

/** Cache reads as the SDK mapped them, or as the upstream reported them where the SDK does not look. */
export function promptCacheReadTokens(usage?: CacheUsage): number | undefined {
  const mapped = tokenCount(usage?.inputTokenDetails?.cacheReadTokens ?? usage?.cachedInputTokens)
  const raw = reported(usage?.raw, CACHE_READ_FIELDS)?.tokens
  return mapped === undefined ? raw : raw === undefined ? mapped : Math.max(mapped, raw)
}

/**
 * Prompt-cache usage as the provider reported it: how much of the input was read from, or
 * written to, its cache. Recorded only, never billed differently; absent when not reported.
 */
export function promptCacheDiagnostics(usage?: CacheUsage): ModelCallDiagnostics {
  const read = promptCacheReadTokens(usage)
  const rawWrite = reported(usage?.raw, CACHE_WRITE_FIELDS)?.tokens
  const mappedWrite = tokenCount(usage?.inputTokenDetails?.cacheWriteTokens)
  const write = mappedWrite === undefined ? rawWrite : rawWrite === undefined ? mappedWrite : Math.max(mappedWrite, rawWrite)
  const source = reported(usage?.raw, CACHE_READ_FIELDS)?.field
  const fields = usage?.raw && typeof usage.raw === 'object' && !Array.isArray(usage.raw)
    ? Object.keys(usage.raw).filter(key => key.length <= 80).slice(0, 40) : undefined
  return { ...(read !== undefined ? { cacheReadTokens: read } : {}), ...(write !== undefined ? { cacheWriteTokens: write } : {}),
    ...(source ? { cacheReportedBy: source } : {}), ...(fields?.length ? { usageFields: fields } : {}) }
}

/** A classified replacement drops the raw SDK error; keep its upstream request ID for support. */
export function providerRequestDiagnostics(error: unknown): ModelCallDiagnostics {
  const { requestId } = providerFailureDetails(error)
  return requestId && /^[\w.:/-]{1,200}$/.test(requestId) ? { providerRequestId: requestId } : {}
}

export function modelFailureDiagnostics(error: unknown): ModelCallDiagnostics {
  const details = providerFailureDetails(error)
  const { phase, ...failure } = modelFailureDetails(error)
  // A connection's fetch keeps the upstream's identifiers on the error it reduced; the trace keeps
  // them too (never its words), so a failure can be quoted to whoever runs that upstream.
  const tagged = taggedUpstreamDetailOnChain(error)
  const requestId = details.requestId ?? tagged?.requestId
  const providerCode = details.providerCode ?? tagged?.code
  return { classificationVersion: 2,
    ...(details.status && details.status >= 100 && details.status <= 599 ? { httpStatus: details.status } : {}),
    ...failure,
    ...(phase && phase !== 'queue' ? { timeoutPhase: phase } : {}),
    ...(requestId && /^[\w.:/-]{1,200}$/.test(requestId) ? { providerRequestId: requestId } : {}),
    ...(providerCode ? { providerCode: providerCode.slice(0, 64) } : {}) }
}

/** Stored diagnostics outlive contract changes. A field that no longer validates
 * (for example an old zero output limit) is dropped instead of failing the trace. */
export function readableDiagnostics(raw: unknown): ModelCallDiagnostics | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const value: Record<string, unknown> = { ...raw as Record<string, unknown> }
  for (let attempt = 0; attempt < 3; attempt++) {
    const parsed = ModelCallDiagnosticsSchema.safeParse(value)
    if (parsed.success) return parsed.data
    const invalid = new Set(parsed.error.issues.map(issue => issue.path[0]).filter((key): key is string => typeof key === 'string'))
    if (!invalid.size) return undefined
    for (const key of invalid) delete value[key]
  }
  return undefined
}

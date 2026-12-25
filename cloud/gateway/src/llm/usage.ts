import type { Usage } from '../contracts/cloud-api.ts'
import type { UpstreamUsage } from './openai.ts'

/**
 * Where OpenAI-compatible providers report prompt-cache hits: OpenAI and most relays in `prompt_tokens_details`,
 * DeepSeek as `prompt_cache_hit_tokens`, Kimi at the top level, Anthropic-style relays as `cache_read_input_tokens`.
 */
const CACHE_HITS = [
  ['prompt_tokens_details', 'cached_tokens'], ['prompt_tokens_details', 'cache_read_input_tokens'],
  ['input_tokens_details', 'cached_tokens'], ['prompt_cache_hit_tokens'], ['cached_tokens'], ['cache_read_input_tokens'],
] as const

function at(report: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((value, key) =>
    typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined, report)
}

/** Every metric CLD-API prices for a chat call. */
export type ChatUsage = Required<Pick<Usage, 'input_tokens' | 'cached_tokens' | 'output_tokens'>>

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0

/** Relays can fill one name and leave another at zero, so the largest figure is the hit count. Null when one is unreadable. */
function cacheHits(report: UpstreamUsage) {
  let hits = 0
  for (const path of CACHE_HITS) {
    const value = at(report, path)
    if (value === undefined || value === null) continue
    if (!isCount(value)) return null
    hits = Math.max(hits, value)
  }
  return hits
}

/**
 * Turn a provider's final usage into chargeable quantities. Nothing is estimated or corrected.
 * @param report - Usage of the finished answer.
 * @param produced - Whether the provider sent any text or tool call.
 * @returns The quantities, or null when the report contradicts itself or the answer. `input_tokens` cache hits.
 * A provider that reports no hits had none.
 */
export function meterChat(report: UpstreamUsage, produced: boolean): ChatUsage | null {
  const { prompt_tokens: input, completion_tokens: output, total_tokens: total } = report
  const cached = cacheHits(report)
  if (cached === null || cached > input) return null
  // A different total means tokens were left out, such as reasoning output or cached input reported separately.
  if (total !== undefined && total !== null && total !== input + output) return null
  // Relays that do not count send zeros.
  if (output === 0 ? produced : input === 0) return null
  return { input_tokens: BigInt(input), cached_tokens: BigInt(cached), output_tokens: BigInt(output) }
}

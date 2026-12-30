import { DEFAULT_MAX_OUTPUT_TOKENS, type ModelRequestLimits } from '@mina/contracts/schemas/model-call'
import { ModelCallError } from './model-errors'

const WIDE_CHARACTERS = /[⺀-鿿가-힯豈-﫿＀-￯]/g

/**
 * A rough token count for admission only, never for billing: CJK characters cost about one token
 * each in current tokenizers, other text about one per 3.5 characters. It errs a little high.
 */
export function estimateTokens(text: string): number {
  const wide = text.match(WIDE_CHARACTERS)?.length ?? 0
  return wide + Math.ceil((text.length - wide) / 3.5)
}

/**
 * Check before provider I/O. Never trim a prompt to make it fit. Only limits someone configured
 * are enforced: without them the upstream decides, and its rejection is classified for the author.
 * A configured context window shrinks the output reservation before it rejects the input.
 */
export function modelRequestBudget(text: string, limits: ModelRequestLimits = {}, requestedOutputTokens?: number) {
  return limitModelRequest({ requestCharacters: text.length, estimatedInputTokens: estimateTokens(text) + 512 }, limits, requestedOutputTokens)
}

export function limitModelRequest({ requestCharacters, estimatedInputTokens }: { requestCharacters: number; estimatedInputTokens: number }, limits: ModelRequestLimits = {}, requestedOutputTokens?: number) {
  const ceiling = limits.maxOutputTokens ?? Infinity
  let maxOutputTokens = Math.min(requestedOutputTokens ?? limits.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS, ceiling)
  const tooLarge = () => new ModelCallError('AI_CONTEXT_TOO_LARGE', { requestCharacters, estimatedInputTokens,
    ...(limits.maxInputCharacters !== undefined ? { maxInputCharacters: limits.maxInputCharacters } : {}),
    ...(limits.contextWindowTokens !== undefined ? { contextWindowTokens: limits.contextWindowTokens } : {}) })
  if (limits.maxInputCharacters !== undefined && requestCharacters > limits.maxInputCharacters) throw tooLarge()
  if (limits.contextWindowTokens !== undefined) {
    const room = limits.contextWindowTokens - estimatedInputTokens
    if (room < MIN_OUTPUT_ROOM) throw tooLarge()
    maxOutputTokens = Math.min(maxOutputTokens, room)
  }
  return { estimatedInputTokens, maxOutputTokens }
}

/** Less room than this cannot hold a usable answer; the request is reported as too large instead. */
export const MIN_OUTPUT_ROOM = 1024

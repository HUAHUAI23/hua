/** 登记前的请求校验与进度分母。 */
import { ChainError } from './errors.ts'
import type { ChainRequest } from './requests.ts'

/** @param input - 链请求。 @returns 可报告进度的工作项数。 */
export function workUnits(input: ChainRequest): number {
  if (!input.idempotencyKey.trim()) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  if (input.chain === 'shots_compile' || input.chain === 'review') {
    const { shotIds } = input.intent
    if (!shotIds.length || new Set(shotIds).size !== shotIds.length) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    if (input.chain === 'shots_compile' && input.intent.edits) {
      const edited = new Set<string>()
      for (const { shotId, body, firstFrame } of input.intent.edits) {
        if (!shotIds.includes(shotId) || edited.has(shotId) || (body === undefined && firstFrame === undefined)
          || (body !== undefined && !body.trim()) || (typeof firstFrame === 'string' && !firstFrame.trim())) {
          throw new ChainError('HUA_CHAIN_INVALID_INPUT')
        }
        edited.add(shotId)
      }
    }
    return shotIds.length
  }
  if (input.chain === 'watch') {
    const { segments } = input.intent
    if (!segments.length || segments.some(({ fromMs, toMs }) =>
      !Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs < 0 || toMs <= fromMs)) {
      throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    }
    return segments.length
  }
  if (input.chain === 'screenplay' && !input.intent.instruction.trim()) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  if (input.chain === 'style' && !input.intent.script && !input.intent.description?.trim()) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  return 1
}

/** 链服务的错误码可直接用于区分重新估价、刷新输入与核对未知结果。 */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Host 与消费方共享的错误码。 */
export const HUA_CHAIN_ERROR_CODES = [
  'HUA_CHAIN_INVALID_INPUT', 'HUA_CHAIN_FORBIDDEN', 'HUA_CHAIN_KEY_CONFLICT', 'HUA_CHAIN_RUN_NOT_FOUND',
  'HUA_CHAIN_PACK_INVALID', 'HUA_CHAIN_MODEL_UNAVAILABLE', 'HUA_CHAIN_MEDIA_UNAVAILABLE',
  'HUA_CHAIN_ESTIMATE_UNAVAILABLE', 'HUA_CHAIN_APPROVAL_REQUIRED', 'HUA_CHAIN_BUDGET_EXCEEDED',
  'HUA_CHAIN_OUTPUT_INVALID', 'HUA_CHAIN_PLAN_BLOCKED', 'HUA_CHAIN_STALE_INPUT', 'HUA_CHAIN_WRITE_CONFLICT',
  'HUA_CHAIN_INTERRUPTED', 'HUA_CHAIN_OUTCOME_UNKNOWN', 'HUA_CHAIN_SESSION_LOG_FAILED',
] as const

/** 可持久化的失败原因。 */
export type ChainErrorCode = typeof HUA_CHAIN_ERROR_CODES[number]

/** 异常详情仅保留在 Host 的 cause 中。 */
export class ChainError extends HarnessError {
  constructor(override readonly code: ChainErrorCode, options?: ErrorOptions) {
    super(code, code, options)
    this.name = 'ChainError'
  }
}

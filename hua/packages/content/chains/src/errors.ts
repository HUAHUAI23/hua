/** 链服务的错误码可直接用于区分重新估价、刷新输入与核对未知结果。 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-typert-protocol'
import type { ShotId } from '@hua/contracts'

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

/** 可持久化的单条诊断，可选绑定到镜头。 */
export interface ChainDiagnostic {
  readonly code: string
  readonly message: string
  readonly shotId?: ShotId
}

/** 跨进程安全透传的链错误定位信息（如缺少价格的模型标识）。 */
export interface ChainErrorDetails {
  readonly model?: string
  /** 仅当该模型没有任何可用价格时出现，界面据此引导用户填写价格。 */
  readonly priceMissing?: true
}

/** 附带可持久化诊断、模型标识与底层原因的链异常选项。 */
export interface ChainErrorOptions extends ErrorOptions {
  readonly diagnostics?: readonly ChainDiagnostic[]
  readonly model?: string
  readonly priceMissing?: boolean
}

/** 异常详情仅保留在 Host 的 cause 中；diagnostics 随终态保存，details 可跨 Remote 透传。 */
export class ChainError extends HarnessError {
  /** 允许 Typert Gateway 跨进程透传 code 和 details，不暴露 cause 或堆栈。 */
  readonly isDSHRemoteError: true = true
  readonly diagnostics: readonly ChainDiagnostic[]
  readonly model: string | undefined
  readonly priceMissing: boolean
  readonly details: ChainErrorDetails

  constructor(override readonly code: ChainErrorCode, options?: ChainErrorOptions) {
    const model = options?.model?.trim() || undefined
    super(model ? `${code} (${model})` : code, code, options)
    this.name = 'ChainError'
    this.model = model
    this.priceMissing = model !== undefined && options?.priceMissing === true
    this.details = model ? { model, ...(this.priceMissing ? { priceMissing: true as const } : {}) } : {}
    this.diagnostics = options?.diagnostics ? options.diagnostics.map(item => ({ ...item })) : []
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    HUA_CHAIN_INVALID_INPUT: ChainErrorDetails
    HUA_CHAIN_FORBIDDEN: ChainErrorDetails
    HUA_CHAIN_KEY_CONFLICT: ChainErrorDetails
    HUA_CHAIN_RUN_NOT_FOUND: ChainErrorDetails
    HUA_CHAIN_PACK_INVALID: ChainErrorDetails
    HUA_CHAIN_MODEL_UNAVAILABLE: ChainErrorDetails
    HUA_CHAIN_MEDIA_UNAVAILABLE: ChainErrorDetails
    HUA_CHAIN_ESTIMATE_UNAVAILABLE: ChainErrorDetails
    HUA_CHAIN_APPROVAL_REQUIRED: ChainErrorDetails
    HUA_CHAIN_BUDGET_EXCEEDED: ChainErrorDetails
    HUA_CHAIN_OUTPUT_INVALID: ChainErrorDetails
    HUA_CHAIN_PLAN_BLOCKED: ChainErrorDetails
    HUA_CHAIN_STALE_INPUT: ChainErrorDetails
    HUA_CHAIN_WRITE_CONFLICT: ChainErrorDetails
    HUA_CHAIN_INTERRUPTED: ChainErrorDetails
    HUA_CHAIN_OUTCOME_UNKNOWN: ChainErrorDetails
    HUA_CHAIN_SESSION_LOG_FAILED: ChainErrorDetails
  }
}

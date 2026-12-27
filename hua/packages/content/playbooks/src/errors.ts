/** 工作台的错误及安全定位信息。 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ChainErrorCode } from '@hua/chains'
import type { DocumentErrorCode } from '@hua/documents'
import type { BasisChange, Position, RunId, ScriptId } from './types.ts'

/** Host、工作台与工具共用的稳定错误码。 */
export const HUA_PLY_ERROR_CODES = [
  'HUA_PLY_NOT_FOUND', 'HUA_PLY_INVALID_METHOD', 'HUA_PLY_INVALID_POSITION',
  'HUA_PLY_UNREADABLE_ATTACHMENT', 'HUA_PLY_MISSING_INPUT', 'HUA_PLY_STALE_INPUT', 'HUA_PLY_BUSY', 'HUA_PLY_REVISION_CONFLICT',
  'HUA_PLY_REQUEST_CONFLICT', 'HUA_PLY_APPROVAL_REQUIRED', 'HUA_PLY_CHAIN_FAILED',
  'HUA_PLY_BUDGET_EXCEEDED', 'HUA_PLY_BUDGET_UNAVAILABLE',
  'HUA_PLY_STORAGE_FAILED', 'HUA_PLY_OUTCOME_UNKNOWN',
] as const

/** 消费方据此选择重读、重新估价或核对结果。 */
export type PlaybookErrorCode = typeof HUA_PLY_ERROR_CODES[number]

/** 只携带授权域内的定位信息。 */
export interface PlaybookErrorDetails {
  readonly scriptId?: ScriptId
  readonly runId?: RunId
  readonly revision?: number
  readonly positions?: readonly Position[]
  readonly changes?: readonly BasisChange[]
  readonly causeCode?: ChainErrorCode | DocumentErrorCode
  readonly model?: string
  /** 仅当该模型没有任何可用价格时出现。 */
  readonly priceMissing?: true
}

/** 仅 Host 保留原始异常，跨进程只传 code 和 details。 */
export class PlaybookError extends HarnessError {
  /** 允许 Typert Gateway 跨进程透传 code 和 details，不暴露 cause 或堆栈。 */
  readonly isDSHRemoteError: true = true

  constructor(override readonly code: PlaybookErrorCode, readonly details: PlaybookErrorDetails = {}, options?: ErrorOptions) {
    super(code, code, options)
    this.name = 'PlaybookError'
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    HUA_PLY_NOT_FOUND: PlaybookErrorDetails
    HUA_PLY_INVALID_METHOD: PlaybookErrorDetails
    HUA_PLY_INVALID_POSITION: PlaybookErrorDetails
    HUA_PLY_MISSING_INPUT: PlaybookErrorDetails
    HUA_PLY_STALE_INPUT: PlaybookErrorDetails
    HUA_PLY_BUSY: PlaybookErrorDetails
    HUA_PLY_REVISION_CONFLICT: PlaybookErrorDetails
    HUA_PLY_REQUEST_CONFLICT: PlaybookErrorDetails
    HUA_PLY_APPROVAL_REQUIRED: PlaybookErrorDetails
    HUA_PLY_CHAIN_FAILED: PlaybookErrorDetails
    HUA_PLY_BUDGET_EXCEEDED: PlaybookErrorDetails
    HUA_PLY_BUDGET_UNAVAILABLE: PlaybookErrorDetails
    HUA_PLY_STORAGE_FAILED: PlaybookErrorDetails
    HUA_PLY_OUTCOME_UNKNOWN: PlaybookErrorDetails
  }
}

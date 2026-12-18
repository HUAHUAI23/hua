/** 单链失败分类：将链错误、LLM 失败和中止信号统一映射为终态状态、分类与可持久化诊断。 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { LlmFailure } from '@deepseek-ai/dsh-llm/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { ChainError, type ChainDiagnostic, type ChainErrorCode } from './errors.ts'

/** 面向用户操作与上层路由的失败类别，与 CHN §8 错误码分组一致。 */
export type ChainFailureCategory =
  | 'input'
  | 'permission'
  | 'availability'
  | 'budget'
  | 'output'
  | 'conflict'
  | 'cancelled'
  | 'interrupted'
  | 'unknown'

/** 异常和不可修复失败的统一分类结果；抛出异常均不进入自动修复循环。 */
export type ChainFailureClassification =
  | {
    readonly status: 'cancelled'
    readonly category: 'cancelled'
    readonly errorCode?: undefined
    readonly repairable: false
    readonly diagnostics: readonly ChainDiagnostic[]
  }
  | {
    readonly status: 'failed' | 'interrupted' | 'unknown'
    readonly category: Exclude<ChainFailureCategory, 'cancelled'>
    readonly errorCode: ChainErrorCode
    readonly repairable: false
    readonly diagnostics: readonly ChainDiagnostic[]
  }

const HTTP_FAILURE_CODE = /^HTTP_([1-5]\d{2})$/

const LLM_MEDIA_CODES = new Set(['UNSUPPORTED_CONTENT', 'IMAGE_OFFLOAD_REQUIRED', 'FILES_API'])
const LLM_OUTPUT_CODES = new Set([
  'CONTENT_REFUSED', 'EMPTY_RESPONSE', 'MALFORMED_RESPONSE', 'INVALID_RESPONSE', 'INVALID_TOOL_ARGUMENTS',
])
const LLM_INPUT_CODES = new Set([
  'INVALID_REQUEST', 'UNSUPPORTED_OPTION', 'UNSUPPORTED_REASONING_EFFORT', 'INVALID_MODEL_MAX_TOKENS',
  'INVALID_MODEL_CONTEXT', 'INVALID_MODEL_REASONING', 'INVALID_PREPARED_CALL', 'INVALID_REPLAY_STATE',
])
const LLM_UNKNOWN_CODES = new Set(['TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED', 'UNKNOWN'])
const LLM_AUTH_CODES = new Set([
  'AUTH', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID',
  'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'NO_CREDENTIAL_STORE',
])
const LLM_QUOTA_CODES = new Set(['ACCOUNT_QUOTA', 'QUOTA', 'RATE_LIMIT'])
const LLM_UNAVAILABLE_CODES = new Set([
  ...LLM_AUTH_CODES,
  ...LLM_QUOTA_CODES,
  'SERVER', 'NO_ADAPTER', 'NO_DISCOVERY', 'INVALID_MODEL_INFO',
  'UNKNOWN_MODEL', 'MODEL_UNSUPPORTED', 'CLIENT_UPGRADE_REQUIRED', 'DISCOVERY_FAILED', 'DISCOVERY_UNSUPPORTED',
  'PI_AI_ERROR', 'REGISTRATION_DISPOSED', 'INVALID_ADAPTER', 'INVALID_CATALOG', 'INVALID_CONFIG',
  'INVALID_DIRECTORY', 'INVALID_DISCOVERY', 'DUPLICATE_ADAPTER', 'DUPLICATE_DIRECTORY', 'DUPLICATE_DISCOVERY',
  'REQUEST_EXTENSION', 'REQUEST_HEADERS', 'UNSTORABLE_PROVIDER_ID', 'MODEL_SWITCH_COMPACTION_FAILED',
])

function normalizeLlmCode(rawCode: string): string {
  const code = rawCode.trim()
  if (
    code === 'ABORTED'
    || code === 'CONTEXT_WINDOW_EXCEEDED'
    || LLM_MEDIA_CODES.has(code)
    || LLM_OUTPUT_CODES.has(code)
    || LLM_INPUT_CODES.has(code)
    || LLM_UNAVAILABLE_CODES.has(code)
    || LLM_UNKNOWN_CODES.has(code)
    || HTTP_FAILURE_CODE.test(code)
  ) {
    return code
  }
  return 'UNKNOWN'
}

function controlledLlmMessage(llmCode: string, chainCode: ChainErrorCode): string {
  switch (chainCode) {
    case 'HUA_CHAIN_INTERRUPTED':
      return '模型调用已中断，请确认状态后再决定是否重新运行。'
    case 'HUA_CHAIN_BUDGET_EXCEEDED':
      return '模型请求超出上下文或预算上限，请调整输入或预算后重新运行。'
    case 'HUA_CHAIN_MEDIA_UNAVAILABLE':
      return '所选模型不支持当前媒体或内容形态，请检查媒体授权与模型能力。'
    case 'HUA_CHAIN_OUTPUT_INVALID':
      return llmCode === 'CONTENT_REFUSED'
        ? '模型拒绝生成本次内容，未产出可用结果。'
        : '模型返回空响应或格式异常，未产出可用结果。'
    case 'HUA_CHAIN_INVALID_INPUT':
      return '模型请求参数或输入不被支持，请检查配置与输入后重试。'
    case 'HUA_CHAIN_MODEL_UNAVAILABLE':
      if (LLM_AUTH_CODES.has(llmCode) || llmCode === 'HTTP_401' || llmCode === 'HTTP_403') {
        return '模型凭证缺失或鉴权失败，请检查模型配置。'
      }
      if (LLM_QUOTA_CODES.has(llmCode) || llmCode === 'HTTP_429') {
        return '模型额度不足或触发限流，请稍后再试。'
      }
      return '模型服务当前不可用，请检查模型配置或稍后再试。'
    default:
      return '模型调用超时或结果未确认，请核对远端状态与账单后再决定是否重新运行。'
  }
}

function diagnosticFromFailure(llmCode: string, chainCode: ChainErrorCode): ChainDiagnostic {
  return { code: llmCode, message: controlledLlmMessage(llmCode, chainCode) }
}

function llmFailureCode(code: string): ChainErrorCode {
  if (code === 'ABORTED') return 'HUA_CHAIN_INTERRUPTED'
  if (code === 'CONTEXT_WINDOW_EXCEEDED') return 'HUA_CHAIN_BUDGET_EXCEEDED'
  if (LLM_MEDIA_CODES.has(code)) return 'HUA_CHAIN_MEDIA_UNAVAILABLE'
  if (LLM_OUTPUT_CODES.has(code)) return 'HUA_CHAIN_OUTPUT_INVALID'
  if (LLM_INPUT_CODES.has(code)) return 'HUA_CHAIN_INVALID_INPUT'
  if (LLM_UNAVAILABLE_CODES.has(code)) return 'HUA_CHAIN_MODEL_UNAVAILABLE'
  if (LLM_UNKNOWN_CODES.has(code)) return 'HUA_CHAIN_OUTCOME_UNKNOWN'
  const http = HTTP_FAILURE_CODE.exec(code)
  if (http) {
    const status = Number(http[1])
    if (status === 400 || status === 422) return 'HUA_CHAIN_INVALID_INPUT'
    if (status === 401 || status === 403 || status === 404 || status === 429 || status >= 500) {
      return 'HUA_CHAIN_MODEL_UNAVAILABLE'
    }
  }
  return 'HUA_CHAIN_OUTCOME_UNKNOWN'
}

/**
 * 判断错误是否为中止信号引发的 `AbortError`。
 * @param error - 捕获到的任意异常值。
 * @returns 是否为中止异常。
 */
export function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
}

/**
 * 将业务错误码映射为终态状态与失败类别。
 * @param code - 链错误码。
 * @returns 对应的终态状态与分类。
 */
export function classifyChainErrorCode(
  code: ChainErrorCode,
): { readonly status: 'failed' | 'interrupted' | 'unknown'; readonly category: Exclude<ChainFailureCategory, 'cancelled'> } {
  switch (code) {
    case 'HUA_CHAIN_INVALID_INPUT':
    case 'HUA_CHAIN_RUN_NOT_FOUND':
      return { status: 'failed', category: 'input' }
    case 'HUA_CHAIN_FORBIDDEN':
      return { status: 'failed', category: 'permission' }
    case 'HUA_CHAIN_KEY_CONFLICT':
    case 'HUA_CHAIN_STALE_INPUT':
    case 'HUA_CHAIN_WRITE_CONFLICT':
      return { status: 'failed', category: 'conflict' }
    case 'HUA_CHAIN_PACK_INVALID':
    case 'HUA_CHAIN_MODEL_UNAVAILABLE':
    case 'HUA_CHAIN_MEDIA_UNAVAILABLE':
    case 'HUA_CHAIN_ESTIMATE_UNAVAILABLE':
    case 'HUA_CHAIN_SESSION_LOG_FAILED':
      return { status: 'failed', category: 'availability' }
    case 'HUA_CHAIN_APPROVAL_REQUIRED':
    case 'HUA_CHAIN_BUDGET_EXCEEDED':
      return { status: 'failed', category: 'budget' }
    case 'HUA_CHAIN_OUTPUT_INVALID':
    case 'HUA_CHAIN_PLAN_BLOCKED':
      return { status: 'failed', category: 'output' }
    case 'HUA_CHAIN_INTERRUPTED':
      return { status: 'interrupted', category: 'interrupted' }
    case 'HUA_CHAIN_OUTCOME_UNKNOWN':
      return { status: 'unknown', category: 'unknown' }
    default:
      return assertNever(code)
  }
}

/**
 * 将 `dsh-llm` 的提供商中立失败事实归类为链错误码与可持久化诊断。
 * 仅保留白名单错误码和受控文案，不持久化原始供应商报错文本，避免密钥或临时签名链接落库。
 * @param failure - LLM 流终态或异常携带的失败码（原始消息不会落盘）。
 * @returns 链错误码及受控诊断条目。
 */
export function classifyLlmFailure(
  failure: Pick<LlmFailure, 'code'> & { readonly message?: string },
): { readonly code: ChainErrorCode; readonly diagnostics: readonly [ChainDiagnostic] } {
  const safeCode = normalizeLlmCode(failure.code)
  const chainCode = llmFailureCode(safeCode)
  return {
    code: chainCode,
    diagnostics: [diagnosticFromFailure(safeCode, chainCode)],
  }
}

/**
 * 统一分类单链执行过程中捕获的异常；已中止的信号优先归为 `cancelled`，未识别异常归为 `HUA_CHAIN_OUTCOME_UNKNOWN`。
 * @param error - 执行器、流或模型层抛出的异常。
 * @param signal - 当前运行的中止信号。
 * @returns 不可自动修复的终态失败分类。
 */
export function classifyChainFailure(error: unknown, signal?: AbortSignal): ChainFailureClassification {
  if (signal?.aborted || isAbortError(error)) {
    return { status: 'cancelled', category: 'cancelled', repairable: false, diagnostics: [] }
  }
  if (error instanceof ChainError) {
    return {
      ...classifyChainErrorCode(error.code),
      errorCode: error.code,
      repairable: false,
      diagnostics: error.diagnostics,
    }
  }
  if (error instanceof HarnessError) {
    const { code, diagnostics } = classifyLlmFailure({ code: error.code })
    return {
      ...classifyChainErrorCode(code),
      errorCode: code,
      repairable: false,
      diagnostics,
    }
  }
  return {
    status: 'unknown',
    category: 'unknown',
    errorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN',
    repairable: false,
    diagnostics: [],
  }
}

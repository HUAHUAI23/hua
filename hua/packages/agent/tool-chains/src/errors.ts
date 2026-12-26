/** 链工具的受控错误映射，不向模型暴露内部原因、密钥或跨作用域信息。 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { ChainError, type ChainErrorCode } from '@hua/chains'

const MESSAGES: Readonly<Record<ChainErrorCode, string>> = {
  HUA_CHAIN_INVALID_INPUT: '请求参数或运行状态无效，请检查链键、输入版本和目标字段。',
  HUA_CHAIN_FORBIDDEN: '无权访问该作用域、画布或运行，请确认当前会话绑定与权限。',
  HUA_CHAIN_KEY_CONFLICT: '同一幂等键已绑定其他请求，请使用新的 idempotencyKey 或查询原运行。',
  HUA_CHAIN_RUN_NOT_FOUND: '未找到指定的链运行，请核对 runId。',
  HUA_CHAIN_PACK_INVALID: '提示词包或内置协议无效，请检查提示词模块设置。',
  HUA_CHAIN_MODEL_UNAVAILABLE: '当前模型不可用或缺少所需能力，请检查模型配置后重试，勿静默切换其他付费渠道。',
  HUA_CHAIN_MEDIA_UNAVAILABLE: '所需媒体或时间区间不可用，请确认媒体已导入且在有效时长内。',
  HUA_CHAIN_ESTIMATE_UNAVAILABLE: '无法确认本次运行费用，请检查模型计价配置，禁止按零元放行。',
  HUA_CHAIN_APPROVAL_REQUIRED: '缺少有效审批或输入与报价已变化，请重新估价并确认后再运行。',
  HUA_CHAIN_BUDGET_EXCEEDED: '本次运行超出获批预算或输入上限，请缩小范围或重新确认预算。',
  HUA_CHAIN_OUTPUT_INVALID: '链输出校验失败且修复已耗尽，请用 chain_read 查看诊断。',
  HUA_CHAIN_PLAN_BLOCKED: '编译计划存在阻塞镜头，请先用 chain_read 查看阻塞原因并修复后再应用。',
  HUA_CHAIN_STALE_INPUT: '上游文档、资产或风格已更新，当前候选已过期，请刷新输入后重跑。',
  HUA_CHAIN_WRITE_CONFLICT: '目标正在写入或发生并发版本冲突，请核对当前状态，勿重复写入。',
  HUA_CHAIN_INTERRUPTED: '链运行已中断，请用 chain_read 核对状态和已发生用量，勿自动重发。',
  HUA_CHAIN_OUTCOME_UNKNOWN: '无法确认远端用量或目标写入结果，请用户核对，禁止自动重放。',
  HUA_CHAIN_SESSION_LOG_FAILED: '会话日志写入失败，已停止本次模型调用。',
}

const PRICE_MISSING_MESSAGE = '缺少模型价格，无法估价。请用户在“设置 → AI 服务”填写该模型的价格后重新估价，禁止按零元放行。'

/**
 * 可穿透 agent-kit 审批门控的参数或前置校验错误，保持精确 HUA_CHAIN_* 错误码且不触发审批。
 */
export class ChainToolInputError extends ToolArgsError {
  readonly model: string | undefined

  constructor(
    override readonly code: ChainErrorCode,
    guidance: string,
    options?: ErrorOptions & { readonly model?: string },
  ) {
    super([guidance])
    this.name = 'ChainToolInputError'
    this.model = options?.model?.trim() || undefined
    if (options?.cause !== undefined) this.cause = options.cause
  }
}

/**
 * 按错误码返回可操作的受控文案，可选附带需要配置价格或检查能力的模型标识。
 * 缺价文案以“缺少模型价格”开头并以“（模型：…）”结尾，对话卡片据此提供价格设置入口。
 * @param code - 链服务错误码。
 * @param model - 可选模型标识（如 `provider/model`）。
 * @param priceMissing - 该模型没有任何可用价格。
 * @returns 面向模型与用户的安全提示。
 */
export function chainErrorMessage(code: ChainErrorCode, model?: string, priceMissing = false): string {
  const trimmed = model?.trim()
  const message = priceMissing && trimmed ? PRICE_MISSING_MESSAGE : MESSAGES[code]
  return trimmed ? `${message}（模型：${trimmed}）` : message
}

/**
 * 审批失效或输入/报价在审批等待期间发生漂移时返回的统一错误。
 * @returns 带 HUA_SPEND_NOT_APPROVED 的受控错误。
 */
export function spendDenied(): HarnessError {
  return new HarnessError('无法确认审批，或链请求、费用与额度来源已变化，请重新估价并申请审批。', 'HUA_SPEND_NOT_APPROVED')
}

/**
 * 将底层链异常转为受控工具错误。
 * @param error - 捕获到的异常。
 * @param passthroughInput - 为 true 时转为可穿透审批门控的 ChainToolInputError。
 * @returns 不泄露内部细节的 HarnessError。
 */
export function toChainToolError(error: unknown, passthroughInput = false): HarnessError {
  if (error instanceof ChainToolInputError) return error
  if (error instanceof ToolArgsError) return error
  if (error instanceof ChainError) {
    const message = chainErrorMessage(error.code, error.model, error.priceMissing)
    return passthroughInput
      ? new ChainToolInputError(error.code, message, {
        cause: error,
        ...(error.model !== undefined ? { model: error.model } : {}),
      })
      : new HarnessError(message, error.code, { cause: error })
  }
  if (error instanceof HarnessError) return error
  const fallback = chainErrorMessage('HUA_CHAIN_OUTCOME_UNKNOWN')
  return passthroughInput
    ? new ChainToolInputError('HUA_CHAIN_OUTCOME_UNKNOWN', fallback, { cause: error })
    : new HarnessError(fallback, 'HUA_CHAIN_OUTCOME_UNKNOWN', { cause: error })
}

/**
 * 拒绝参数对象中的未声明键，防止模型伪造 scope、approval 或 author 字段。
 * @param args - 调用方传入的参数对象。
 * @param allowed - 工具声明允许的顶层键。
 * @param passthroughInput - 是否以 ChainToolInputError 抛出。
 */
export function rejectExtraKeys(args: object, allowed: readonly string[], passthroughInput = false): void {
  const valid = new Set(allowed)
  const extra = Object.keys(args).filter(key => !valid.has(key))
  if (!extra.length) return
  const message = allowed.length
    ? `请只提供以下参数：${allowed.join('、')}。`
    : '该工具不接受任何参数。'
  if (passthroughInput) throw new ChainToolInputError('HUA_CHAIN_INVALID_INPUT', message)
  throw new HarnessError(message, 'HUA_CHAIN_INVALID_INPUT')
}

/**
 * 用于闭合联合分支的穷尽性检查。
 * @param value - 不应到达的分支值。
 * @returns 永不返回。
 */
export function assertNever(value: never): never {
  throw new HarnessError(`未支持的分支值：${String(value)}`, 'HUA_CHAIN_INVALID_INPUT')
}

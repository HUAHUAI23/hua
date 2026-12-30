/** 写作任务只向会话传递受控的失败原因和操作建议。 */
import type { ChainErrorCode } from '../errors.ts'

/** 助手收到的写作诊断。客户端用同一组键选择本地化文案。 */
export const writingReasons = {
  writeEmpty: '模型没有返回正文，请重试或更换模型',
  writeInvalid: '正文未通过检查，请调整要求后重试',
  writeRefused: '模型拒绝生成，请调整写作要求',
  writeQuota: '模型额度不足，请补充额度或更换模型',
  writeLimit: '模型请求过于频繁，请稍后再试',
  writeAuth: '模型认证失败，请检查密钥和访问权限',
  writeOffline: '模型连接断开，请检查网络并核对用量后再试',
  writeTimeout: '模型无响应，请核对用量后再试',
  writeBudget: '超出预算或上下文上限，请检查预算或精简输入',
  writeInput: '写作输入不可用，请检查材料和模型设置',
  writeService: '模型服务不可用，请检查配置或更换模型',
  writeInterrupted: '写作中断，请核对用量后再试',
  writeUnknown: '写作结果未确认，请先核对任务和用量',
  writeStorage: '写作记录保存失败，请检查本机存储',
  writeFailed: '本次写作未生成可用稿件，请检查模型后重试',
} as const

/** 写作状态条、任务查询和会话通知共用的诊断键。 */
export type WritingReason = keyof typeof writingReasons

/**
 * @param code - 创作链终态错误码。
 * @param diagnostics - 按发生顺序排列的诊断，修复次数耗尽时取最后一次实际失败。
 * @returns 可向用户说明的原因及下一步。
 */
export function writingReason(code: ChainErrorCode | undefined, diagnostics?: readonly { readonly code: string }[]): WritingReason {
  switch (diagnostics?.findLast(item => item.code !== 'REPAIR_EXHAUSTED')?.code) {
    case undefined: break
    case 'EMPTY_RESPONSE': case 'EMPTY_SCREENPLAY': return 'writeEmpty'
    case 'CONTENT_REFUSED': return 'writeRefused'
    case 'QUOTA': case 'ACCOUNT_QUOTA': case 'HTTP_402': return 'writeQuota'
    case 'RATE_LIMIT': case 'HTTP_429': return 'writeLimit'
    case 'AUTH': case 'HTTP_401': case 'HTTP_403': case 'MISSING_CREDENTIAL': case 'INVALID_CREDENTIAL':
    case 'ACCOUNT_SIGN_IN_REQUIRED': case 'ACCOUNT_TOKEN_INVALID': case 'NO_CREDENTIAL_STORE': return 'writeAuth'
    case 'TRANSPORT': case 'STREAM_CLOSED': return 'writeOffline'
    case 'TIMEOUT': case 'HTTP_408': case 'HTTP_504': return 'writeTimeout'
  }
  switch (code) {
    case 'HUA_CHAIN_OUTPUT_INVALID': return 'writeInvalid'
    case 'HUA_CHAIN_MODEL_UNAVAILABLE': return 'writeService'
    case 'HUA_CHAIN_BUDGET_EXCEEDED': return 'writeBudget'
    case 'HUA_CHAIN_INTERRUPTED': return 'writeInterrupted'
    case 'HUA_CHAIN_OUTCOME_UNKNOWN': return 'writeUnknown'
    case 'HUA_CHAIN_SESSION_LOG_FAILED': return 'writeStorage'
    case 'HUA_CHAIN_MEDIA_UNAVAILABLE': case 'HUA_CHAIN_INVALID_INPUT': case 'HUA_CHAIN_STALE_INPUT': return 'writeInput'
    default: return 'writeFailed'
  }
}

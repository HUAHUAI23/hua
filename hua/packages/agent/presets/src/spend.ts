/** 旧会话仍可读取预授权记录。当前审批与预算由 @hua/policy 管理。 */
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session'

type Currency = 'USD' | 'CNY'

declare module '@deepseek-ai/dsh-session/types' {
  interface IgnorableSessionEventMap {
    'hua/spend-authorized': true
  }
  interface SessionEventMap {
    /** Estimated cost committed against the Session cap before dispatch. */
    'hua/spend-authorized': { callId: ToolCallId; currency: Currency; micros: number }
  }
}

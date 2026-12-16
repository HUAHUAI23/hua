/** 生成任务通知随 Session 消息持久化，正文不携带收据键。 */
import type {} from '@deepseek-ai/dsh-llm'
import type { Notice } from './receipts.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'hua-task-notice': { readonly kind: 'hua-task-notice'; readonly notices: readonly Notice[] }
  }
}

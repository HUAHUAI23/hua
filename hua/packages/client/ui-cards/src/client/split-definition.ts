/** 工具过程收起后仍能从对话正文打开各张画布。 */
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/types'
import { readSplit } from './router.ts'

type Split = NonNullable<ReturnType<typeof readSplit>>

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'hua-split': Split
  }
}

/** 只显示成功提交或已存在的批次，原文预览留在工具详情。 */
export const splitDefinition: ConversationNodeDefinition<Split | null> = {
  kind: 'hua-split',
  target: 'chat',
  match(event) {
    if (event.type !== 'tool/result' || !isAppendSurfaceEvent(event) || event.data.message.isError || !readSplit(event.data.meta)) return null
    return { id: String(event.data.message.source.callId), role: 'start' }
  },
  start(_context, { event }) {
    return event.type === 'tool/result' ? readSplit(event.data.meta) : null
  },
  update: context => context.state,
  buildViewNode({ start, state, key, id }): ChatConversationViewNode | null {
    if (!start || !state) return null
    return {
      key, id, kind: 'hua-split', target: 'chat', groupTree: 'turn',
      anchorSeq: start.event.seq, location: start.location, visibility: 'visible', data: state,
    }
  },
}

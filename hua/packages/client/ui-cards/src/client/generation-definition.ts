/** Keep generated media in the conversation when the tool process is folded. */
import type { ChatConversationViewNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/types'
import { readGenerateImagePresentation, readGenerateVideoPresentation } from './router.ts'
import type { GenerationTaskPresentation } from './task-projection.ts'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'hua-generation': GenerationTaskPresentation
  }
}

/** Durable results identify the task. The card reads its latest state from the Host. */
export const generationDefinition: ConversationNodeDefinition<GenerationTaskPresentation | null> = {
  kind: 'hua-generation',
  target: 'chat',
  match(event) {
    if (event.type !== 'tool/result' || !isAppendSurfaceEvent(event) || event.data.message.isError) return null
    if (!readGenerateImagePresentation(event.data.meta) && !readGenerateVideoPresentation(event.data.meta)) return null
    return { id: String(event.data.message.source.callId), role: 'start' }
  },
  start(_context, { event }) {
    if (event.type !== 'tool/result') return null
    return readGenerateImagePresentation(event.data.meta) ?? readGenerateVideoPresentation(event.data.meta)
  },
  update: context => context.state,
  buildViewNode({ start, state, key, id }): ChatConversationViewNode | null {
    if (!start || !state) return null
    return {
      key, id, kind: 'hua-generation', target: 'chat', groupTree: 'turn',
      anchorSeq: start.event.seq, location: start.location, visibility: 'visible', data: state,
    }
  },
}

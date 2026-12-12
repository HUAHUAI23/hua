import { isPromptDetailsVisible, type PromptSource } from '@mina/contracts/modules/market'
import { ChainKeySchema } from '@mina/contracts/modules/agent/chain'
import type { ChatEvent, ChatMessage, ChatRunStepEvent, ChatRunStepSnapshot } from '@mina/contracts/modules/chat'
import { ModelCallProgressSchema } from '@mina/contracts/schemas/model-call'

/** Only server-recorded provenance can unlock details. Older runs fail closed. */
export const canViewChatProcess = (message: ChatMessage, isAdmin: boolean): boolean =>
  isAdmin || Boolean(message.runTimeline?.steps.length && message.runTimeline.steps.every(step => isPromptDetailsVisible(step.data?.promptSource as PromptSource | undefined) && step.data?.visibility !== 'platform_restricted'))

/** What a step cost is shown to everyone who sees the conversation; how it was produced is not. */
const USAGE_KEYS = ['totalTokens', 'inputTokens', 'outputTokens'] as const

const projectStep = <T extends ChatRunStepEvent | ChatRunStepSnapshot>(step: T, visible: boolean): T => {
  if (visible) return { ...step, data: { ...step.data, detailsVisible: true } }
  const { preview: _preview, data, ...title } = step
  const progress = ModelCallProgressSchema.safeParse(data)
  // Public document progress and routing are independent of prompt/model traces.
  return { ...title, data: {
    detailsVisible: false,
    ...(progress.success ? progress.data : {}),
    ...(ChainKeySchema.safeParse(data?.chainKey).success ? { chainKey: data?.chainKey } : {}),
    ...(typeof data?.batchId === 'string' ? { batchId: data.batchId } : {}),
    // Which operation a tool step ran, and how the call ended, is what the person asked for and watches happen;
    // what the operation reported back (the preview) stays with the prompt details.
    ...(step.kind === 'tool' && typeof data?.tool === 'string' ? { tool: data.tool, ...(typeof data.status === 'string' ? { status: data.status } : {}) } : {}),
    ...(['script_batch', 'episode_script', 'storyboard'].includes(String(data?.docType)) ? { docType: data?.docType } : {}),
    ...(data?.documentOperation === 'normalize' || data?.documentOperation === 'revise' ? { documentOperation: data.documentOperation } : {}),
    ...Object.fromEntries(USAGE_KEYS.flatMap(key => typeof data?.[key] === 'number' && Number.isFinite(data[key]) ? [[key, data[key]]] : [])),
  } } as unknown as T
}

export const projectChatMessage = (message: ChatMessage, isAdmin: boolean): ChatMessage => {
  if (!message.runTimeline) return message
  const visible = canViewChatProcess(message, isAdmin)
  return { ...message, runTimeline: { ...message.runTimeline, steps: message.runTimeline.steps.map(step => projectStep(step, visible)) } }
}

export const projectChatEvent = (event: ChatEvent, isAdmin: boolean): ChatEvent => {
  if (event.type === 'chat.run.step') return projectStep(event, isAdmin || (isPromptDetailsVisible(event.data?.promptSource as PromptSource | undefined) && event.data?.visibility !== 'platform_restricted'))
  if (event.type === 'chat.message.created' || event.type === 'chat.message.updated') {
    return { ...event, message: projectChatMessage(event.message, isAdmin) }
  }
  return event
}

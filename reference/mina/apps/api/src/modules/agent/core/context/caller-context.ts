/**
 * What an agent knows beyond one call's words (docs/design/agent-plaza/34 §6.3 P1): everything the
 * person said in the session, in order and verbatim, and the brief with whose each fact is. Every
 * chain an agent starts reads them beside the call, so a fact the agent's request left out, or a
 * rewritten description dropped, is still in front of the model with its source.
 */
import type { ModelMessage } from 'ai'

import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'

export const callerContextText = (input: Pick<GenerateAssistantMessageInput, 'run' | 'locale'>): string => {
  const context = input.run?.callerContext
  const words = context?.personWords?.trim()
  const brief = context?.brief?.trim()
  if (!words && !brief) return ''
  const zh = input.locale === 'zh-Hans'
  return [
    zh ? '# 会话背景（来自 Agent 会话；这次调用要做的事在后面的消息里）' : '# Session background (from the agent session; what this call is for is in the message after it)',
    words ? `${zh ? '## 人在会话里说过的话（出处：人；按时间顺序，原话照录）' : '## What the person said in the session (source: the person; in order, verbatim)'}\n${words}` : '',
    brief ? `${zh ? '## 需求摘要（每条注明出处）' : '## The brief (each item says whose it is)'}\n${brief}` : '',
  ].filter(Boolean).join('\n\n')
}

/** The session background as the first message of a chain's history; nothing when the run has none. */
export const withCallerContext = (input: Pick<GenerateAssistantMessageInput, 'run' | 'locale'>, messages: ModelMessage[]): ModelMessage[] => {
  const text = callerContextText(input)
  return text ? [{ role: 'user', content: [{ type: 'text', text }] }, ...messages] : messages
}

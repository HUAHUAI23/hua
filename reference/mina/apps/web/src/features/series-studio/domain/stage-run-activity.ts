import type { ChatMessage } from '@mina/contracts/modules/chat'
import { agentChainKeyForMessage } from '../../workflow-canvas/agent-chat/domain/agent-output-policy'
import type { AgentRunTimeline } from '../../workflow-canvas/agent-chat/plan/run-timeline-store'

/** Chat display may include an unidentified placeholder in every stage. It must
 * not make every stage claim its own generation is running. */
export const stageRunIsWorking = (
  messages: readonly ChatMessage[],
  chainKey?: string,
  timelines: Readonly<Record<string, AgentRunTimeline>> = {},
): boolean => {
  const latest = messages.findLast(message => message.role === 'assistant'
    && (!chainKey || agentChainKeyForMessage(message, timelines[message.id]) === chainKey))
  if (!latest || (latest.status !== 'streaming' && latest.status !== 'retrying')) return false
  const timeline = timelines[latest.id] ?? latest.runTimeline
  const chain = timeline?.steps.findLast(step => step.kind === 'chain' && step.stepId === 'chain'
    && (!chainKey || step.data?.chainKey === chainKey))
  // The chain can finish before its enclosing chat message receives its final status.
  return !chain || chain.state === 'running'
}

import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../../app/i18n-provider'
import { ModelCallProgress, useModelProgressNow } from '../../../../components/ai/ModelCallProgress'
import { getErrorMessage } from '../../../../lib/http'
import { cancelChatMessage } from '../api/chat-client'
import { chatKeys } from '../api/chat-keys'
import { upsertChatMessage, type AgentChatMessageListCache } from '../../../chat-core/domain/chat-message-cache'
import type { AgentRunTimeline } from '../plan/run-timeline-store'

export function AgentModelProgress({ message, timeline }: { message: ChatMessage; timeline?: AgentRunTimeline | undefined }) {
  const m = useMessages(), client = useQueryClient()
  const active = message.role === 'assistant' && ['streaming', 'retrying'].includes(message.status)
  const now = useModelProgressNow(active)
  const cancel = useMutation({ mutationFn: () => cancelChatMessage(message.threadId, message.id), onSuccess: response => {
    client.setQueryData<AgentChatMessageListCache>(chatKeys.messages(message.threadId), current => upsertChatMessage(current, response.item))
    void client.invalidateQueries({ queryKey: chatKeys.messages(message.threadId) })
  } })
  if (!active) return null
  const steps = timeline?.steps.filter(step => step.kind === 'llm' && step.state === 'running') ?? []
  return <div className="grid w-full gap-1" data-agent-model-progress>
    {steps.map(step => <ModelCallProgress key={step.stepId} data={step.data} now={now} />)}
    <Button className="justify-self-start" variant="ghost" size="xs" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
      {cancel.isPending ? m.ai_progress_cancelling() : m.ai_progress_cancel()}
    </Button>
    {cancel.error ? <p className="text-xs text-destructive" role="alert">{getErrorMessage(cancel.error, m.workflow_canvas_agent_message_failed())}</p> : null}
  </div>
}

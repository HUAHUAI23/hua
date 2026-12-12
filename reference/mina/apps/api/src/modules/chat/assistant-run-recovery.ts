import { ChatGeneratedResponseSchema } from '@mina/contracts/modules/chat'
import { toClassification } from './chat-error-classifier'

/** Running is an intent, never proof that an interrupted provider request was not sent. */
export const interruptedAssistantRecovery = (run: { generatedResponse?: unknown; attemptCount: number; maxAttempts: number }) => {
  const saved = ChatGeneratedResponseSchema.safeParse(run.generatedResponse)
  const hasResult = saved.success && saved.data.status === 'sent'
  const retry = hasResult && run.attemptCount < run.maxAttempts
  const classification = hasResult
    ? toClassification('AI_RESPONSE_PERSIST_FAILED', 'Execution interrupted after saving the complete response; resume local persistence only.')
    : toClassification('CHAT_RUN_INTERRUPTED', 'Execution interrupted without a durable complete response; provider outcome is unknown.')
  return { retry, hasResult, classification }
}

/** Old versions queued whole-run retries even when a paid result was unknown. */
export const isUnsafeQueuedAssistantRetry = (run: {
  status: string; attemptCount: number; maxAttempts: number; errorCode?: string | null; generatedResponse?: unknown
}) => run.status === 'queued' && run.attemptCount > 0 && Boolean(run.errorCode)
  && !interruptedAssistantRecovery(run).hasResult

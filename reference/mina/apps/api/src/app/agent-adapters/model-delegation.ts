import { and, eq } from 'drizzle-orm'
import { chatAssistantRuns } from '../../db/schema'
import type { VerifyModelDelegation } from '../../modules/agent-kernel/objective-model-budget'

/** Only the chat worker that owns the durable child attempt can present this reference. */
export const verifyModelDelegation: VerifyModelDelegation = async (tx, input) => {
  if (input.origin?.kind !== 'delegated' || !input.runAttempt) return false
  const [row] = await tx.select({ delegation: chatAssistantRuns.budgetDelegation }).from(chatAssistantRuns).where(and(
    eq(chatAssistantRuns.id, input.runId), eq(chatAssistantRuns.accountId, input.accountId),
    eq(chatAssistantRuns.threadId, input.threadId), eq(chatAssistantRuns.status, 'running'),
    eq(chatAssistantRuns.attemptCount, input.runAttempt),
  )).limit(1)
  return row?.delegation?.sessionId === input.origin.delegation.sessionId
    && row.delegation.parentKey === input.origin.delegation.parentKey
}

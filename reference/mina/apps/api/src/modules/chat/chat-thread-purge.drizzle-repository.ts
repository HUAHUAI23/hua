import { inArray } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { agentPlans, chatThreads } from '../../db/schema'

/**
 * Removes whole conversations for good — only for ones that were never the user's to keep, such as
 * market trials past their retention. Messages, runs, steps and model calls go with the thread
 * through their cascades; plans do not cascade and go first. Billing is untouched.
 */
export const purgeThreads = async (db: MinaDbClient, threadIds: readonly string[]): Promise<void> => {
  if (!threadIds.length) return
  await db.transaction(async tx => {
    await tx.delete(agentPlans).where(inArray(agentPlans.threadId, [...threadIds]))
    await tx.delete(chatThreads).where(inArray(chatThreads.id, [...threadIds]))
  })
}

/** Durable accounting boundary for platform model calls made while an objective is active. */
export interface ModelCallBudgetPort {
  reserve(input: {
    callId: string
    runId: string
    accountId: string
    threadId: string
    provider: string
    model: string
    /** Whether this request spends platform credits. User-owned BYOK calls are usage-only. */
    platformBilled?: boolean
    estimatedCredits?: number
    inputUnitPrice?: number
    outputUnitPrice?: number
    estimatedInputTokens?: number
    estimatedOutputTokens?: number
    leaseUntil: Date
  }): Promise<'not_applicable' | 'not_active' | 'not_reusable' | 'reserved' | 'exceeded' | 'unpriced'>
  settle(input: { callId: string; status: 'settled' | 'released' | 'unknown'; inputTokens?: number; outputTokens?: number }): Promise<void>
  markStaleUnknown?(input: { before: Date; limit: number }): Promise<number>
  /** Settles held/unknown admissions when the durable LLM trace already has complete usage. */
  reconcileSettledTraces?(input: { limit: number }): Promise<number>
  unknownUsage?(sessionId: string): Promise<{ count: number; reservedCredits: number; unpricedCount: number }>
  /** The model calls a task has made so far and the tokens they used, for reporting. */
  objectiveUsage?(objectiveId: string): Promise<{ calls: number; inputTokens: number; cacheReadTokens: number; outputTokens: number }>
}

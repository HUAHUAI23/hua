import type { AgentLlmCall } from '@mina/contracts/modules/agent/llm-trace'
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'

import type { LlmCallTraceRecord } from '../core/runtime/llm-trace'

export interface InsertLlmCallInput extends LlmCallTraceRecord {
  id: string
  credentialSource?: CredentialSource
  credentialVersionId?: string
}

/**
 * Storage for the per-call LLM trace. Inserts happen on the hot path
 * of every model call; reads back the trace of one assistant message
 * for the debug view.
 */
export interface AgentLlmCallsRepository {
  findCompleted?(input: { accountId: string; runId: string; threadId?: string; requestHash: string }): Promise<string | undefined>
  insert(input: InsertLlmCallInput): Promise<void>
  listByMessage(input: { accountId: string; messageId: string; threadId: string }): Promise<AgentLlmCall[]>
}

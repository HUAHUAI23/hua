import type { AgentLlmCall } from '@mina/contracts/modules/agent/llm-trace'
import { traceVisibility } from '../../../modules/agent/core/runtime/trace-visibility'

import type {
  AgentLlmCallsRepository,
  InsertLlmCallInput,
} from '../../../modules/agent/repositories/llm-calls.repository'

export class FakeAgentLlmCallsRepository implements AgentLlmCallsRepository {
  readonly calls: InsertLlmCallInput[] = []
  async findCompleted(input: { accountId: string; runId: string; threadId?: string; requestHash: string }): Promise<string | undefined> {
    return [...this.calls].reverse().find(call => call.accountId === input.accountId && (input.threadId ? call.threadId === input.threadId : call.runId === input.runId)
      && (call.diagnostics?.resumeHash ?? call.diagnostics?.requestHash) === input.requestHash && call.finishReason === 'stop' && !call.errorCode)?.responseText
  }

  async insert(input: InsertLlmCallInput): Promise<void> {
    const index = this.calls.findIndex((call) => call.id === input.id)
    if (input.finishReason === 'pending' && index >= 0) return
    const snapshotId = input.knowledgeContextSnapshotId ?? this.calls[index]?.knowledgeContextSnapshotId
    if (index >= 0) this.calls[index] = { ...input, visibility: this.calls[index]!.visibility === 'platform_restricted' ? 'platform_restricted' : traceVisibility(input), ...(snapshotId ? { knowledgeContextSnapshotId: snapshotId } : {}) }
    else this.calls.push({ ...input, visibility: traceVisibility(input) })
  }

  async listByMessage(input: { accountId: string; messageId: string; threadId: string }): Promise<AgentLlmCall[]> {
    return this.calls
      .filter((call) =>
        call.accountId === input.accountId &&
        call.threadId === input.threadId &&
        call.messageId === input.messageId)
      .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
      .map((call) => ({
        id: call.id,
        runId: call.runId,
        threadId: call.threadId,
        messageId: call.messageId,
        ...(call.chainKey ? { chainKey: call.chainKey } : {}),
        stepId: call.stepId,
        purpose: call.purpose,
        attempt: call.attempt,
        credentialSource: call.credentialSource ?? 'system',
        providerName: call.providerName,
        ...(call.modelId ? { modelId: call.modelId } : {}),
        promptSource: call.promptSource ?? 'system',
        visibility: traceVisibility(call),
        requestSystem: call.requestSystem,
        requestMessages: call.requestMessages,
        responseText: call.responseText,
        ...(call.finishReason ? { finishReason: call.finishReason } : {}),
        ...(call.diagnostics ? { diagnostics: call.diagnostics } : {}),
        ...(call.inputTokens !== undefined ? { inputTokens: call.inputTokens } : {}),
        ...(call.outputTokens !== undefined ? { outputTokens: call.outputTokens } : {}),
        ...(call.totalTokens !== undefined ? { totalTokens: call.totalTokens } : {}),
        durationMs: call.durationMs,
        ...(call.errorCode ? { errorCode: call.errorCode } : {}),
        ...(call.errorMessage ? { errorMessage: call.errorMessage } : {}),
        startedAt: call.startedAt.toISOString(),
        finishedAt: call.finishedAt.toISOString(),
      }))
  }
}

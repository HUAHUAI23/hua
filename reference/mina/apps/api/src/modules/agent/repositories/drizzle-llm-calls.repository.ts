import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm'
import { AgentLlmCallSchema, type AgentLlmCall } from '@mina/contracts/modules/agent/llm-trace'

import type { MinaDbClient } from '../../../db/client'
import { agentLlmCallPayloads, agentLlmCallResults, agentLlmCalls, chatAssistantRuns } from '../../../db/schema'
import { SupersededAssistantRunError } from '../../chat/superseded-assistant-run'
import { traceVisibility } from '../core/runtime/trace-visibility'
import { readableDiagnostics } from '../../../lib/ai/call-diagnostics'
import type { AgentLlmCallsRepository, InsertLlmCallInput } from './llm-calls.repository'

type AgentLlmCallRow = typeof agentLlmCalls.$inferSelect

const fromRow = (row: AgentLlmCallRow & Partial<Pick<typeof agentLlmCallPayloads.$inferSelect, 'requestSystem' | 'requestMessages'>> & { resultText?: string | null }): AgentLlmCall => {
  const diagnostics = readableDiagnostics(row.diagnostics)
  return AgentLlmCallSchema.parse({
    id: row.id,
    runId: row.runId,
    threadId: row.threadId,
    messageId: row.messageId,
    ...(row.chainKey ? { chainKey: row.chainKey } : {}),
    stepId: row.stepId,
    purpose: row.purpose,
    attempt: row.attempt,
    credentialSource: row.credentialSource,
    providerName: row.providerName,
    ...(row.modelId ? { modelId: row.modelId } : {}),
    promptSource: row.promptSource,
    visibility: row.visibility,
    requestSystem: row.requestDetailsExpiredAt ? '' : row.requestSystem,
    requestMessages: row.requestDetailsExpiredAt ? [] : row.requestMessages,
    responseText: row.resultText ?? row.responseText,
    ...(row.requestDetailsExpiredAt ? { requestDetailsExpiredAt: row.requestDetailsExpiredAt.toISOString() } : {}),
    ...(row.diagnosticDetailsExpiredAt ? { diagnosticDetailsExpiredAt: row.diagnosticDetailsExpiredAt.toISOString() } : {}),
    ...(row.finishReason ? { finishReason: row.finishReason } : {}),
    ...(diagnostics ? { diagnostics } : {}),
    ...(row.inputTokens !== null ? { inputTokens: row.inputTokens } : {}),
    ...(row.outputTokens !== null ? { outputTokens: row.outputTokens } : {}),
    ...(row.totalTokens !== null ? { totalTokens: row.totalTokens } : {}),
    durationMs: row.durationMs,
    ...(row.errorCode ? { errorCode: row.errorCode } : {}),
    ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}),
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt.toISOString(),
  })
}

export class DrizzleAgentLlmCallsRepository implements AgentLlmCallsRepository {
  constructor(private readonly db: MinaDbClient) {}
  async findCompleted(input: { accountId: string; runId: string; threadId?: string; requestHash: string }): Promise<string | undefined> {
    const [row] = await this.db.select({ text: sql<string>`coalesce(${agentLlmCallResults.responseText}, ${agentLlmCallPayloads.responseText}, ${agentLlmCalls.responseText})` }).from(agentLlmCalls)
      .leftJoin(agentLlmCallPayloads, eq(agentLlmCallPayloads.callId, agentLlmCalls.id))
      .leftJoin(agentLlmCallResults, eq(agentLlmCallResults.callId, agentLlmCalls.id)).where(and(
      eq(agentLlmCalls.accountId, input.accountId), input.threadId ? eq(agentLlmCalls.threadId, input.threadId) : eq(agentLlmCalls.runId, input.runId),
      eq(sql`coalesce(${agentLlmCalls.diagnostics}->>'resumeHash', ${agentLlmCalls.diagnostics}->>'requestHash')`, input.requestHash),
      eq(agentLlmCalls.finishReason, 'stop'), isNull(agentLlmCalls.errorCode),
    )).orderBy(desc(agentLlmCalls.finishedAt)).limit(1)
    return row?.text
  }

  async insert(input: InsertLlmCallInput): Promise<void> {
    if (input.finishReason === 'pending') {
      await this.db.transaction(async tx => {
        await tx.execute(sql`select set_config('lock_timeout', '3s', true), set_config('statement_timeout', '5s', true)`)
        const [run] = await tx.select({ status: chatAssistantRuns.status, attempt: chatAssistantRuns.attemptCount })
          .from(chatAssistantRuns).where(and(eq(chatAssistantRuns.id, input.runId), eq(chatAssistantRuns.accountId, input.accountId)))
          .for('update')
        if (!run || run.status !== 'running' || run.attempt !== input.attempt) throw new SupersededAssistantRunError(input.runId)
        // Idempotent replay checks one indexed receipt; historical usage is accounting,
        // not a lifetime admission quota. Keep the run/attempt fence above.
        const [existing] = await tx.select({ id: agentLlmCalls.id }).from(agentLlmCalls).where(eq(agentLlmCalls.id, input.id)).limit(1)
        if (existing) return
        await this.write(tx, input)
      })
      return
    }
    await this.db.transaction(tx => this.write(tx, input))
  }

  private async write(db: Pick<MinaDbClient, 'insert'>, input: InsertLlmCallInput): Promise<void> {
    const [written] = await db.insert(agentLlmCalls).values({
      id: input.id,
      runId: input.runId,
      threadId: input.threadId,
      accountId: input.accountId,
      messageId: input.messageId,
      ...(input.chainKey ? { chainKey: input.chainKey } : {}),
      stepId: input.stepId,
      purpose: input.purpose,
      attempt: input.attempt,
      credentialSource: input.credentialSource ?? 'system',
      credentialVersionId: input.credentialVersionId ?? null,
      providerName: input.providerName,
      ...(input.modelId ? { modelId: input.modelId } : {}),
      promptSource: input.promptSource ?? 'system',
      visibility: traceVisibility(input),
      knowledgeContextSnapshotId: input.knowledgeContextSnapshotId ?? null,
      // Large bodies are written to the payload row below. Empty legacy values
      // keep old schema readers safe during the additive rollout.
      requestSystem: '',
      requestMessages: [],
      responseText: '',
      ...(input.finishReason ? { finishReason: input.finishReason } : {}),
      ...(input.diagnostics ? { diagnostics: input.diagnostics } : {}),
      ...(input.inputTokens !== undefined ? { inputTokens: input.inputTokens } : {}),
      ...(input.outputTokens !== undefined ? { outputTokens: input.outputTokens } : {}),
      ...(input.totalTokens !== undefined ? { totalTokens: input.totalTokens } : {}),
      durationMs: input.durationMs,
      ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
      startedAt: input.startedAt,
      finishedAt: input.finishedAt,
      createdAt: input.finishedAt,
      updatedAt: input.finishedAt,
    }).onConflictDoUpdate({ target: agentLlmCalls.id, set: {
      visibility: sql`case when ${agentLlmCalls.visibility} = 'platform_restricted' then 'platform_restricted' else ${traceVisibility(input)} end`,
      knowledgeContextSnapshotId: input.knowledgeContextSnapshotId ?? sql`${agentLlmCalls.knowledgeContextSnapshotId}`,
      responseText: '', finishReason: input.finishReason ?? null,
      diagnostics: sql`case when ${agentLlmCalls.diagnosticDetailsExpiredAt} is not null
        then ${agentLlmCalls.diagnostics} else ${input.diagnostics ? JSON.stringify(input.diagnostics) : null}::jsonb end`,
      modelId: input.modelId ?? null, inputTokens: input.inputTokens ?? null,
      outputTokens: input.outputTokens ?? null, totalTokens: input.totalTokens ?? null,
      durationMs: input.durationMs, errorCode: input.errorCode ?? null, errorMessage: input.errorMessage ?? null,
      finishedAt: input.finishedAt, updatedAt: input.finishedAt,
    } }).returning({ expiredAt: agentLlmCalls.requestDetailsExpiredAt })
    if (!written?.expiredAt) await db.insert(agentLlmCallPayloads).values({ callId: input.id, requestSystem: input.requestSystem,
      requestMessages: input.requestMessages, responseText: '', createdAt: input.finishedAt, updatedAt: input.finishedAt })
      .onConflictDoUpdate({ target: agentLlmCallPayloads.callId, set: {
        requestSystem: input.requestSystem, requestMessages: input.requestMessages, responseText: '', updatedAt: input.finishedAt,
      } })
    await db.insert(agentLlmCallResults).values({ callId: input.id, responseText: input.responseText,
      createdAt: input.finishedAt, updatedAt: input.finishedAt })
      .onConflictDoUpdate({ target: agentLlmCallResults.callId, set: {
        responseText: input.responseText, updatedAt: input.finishedAt,
      } })
  }

  async listByMessage(input: { accountId: string; messageId: string; threadId: string }): Promise<AgentLlmCall[]> {
    const rows = await this.db.select({ call: agentLlmCalls, payload: agentLlmCallPayloads, result: agentLlmCallResults })
      .from(agentLlmCalls)
      .leftJoin(agentLlmCallPayloads, eq(agentLlmCallPayloads.callId, agentLlmCalls.id))
      .leftJoin(agentLlmCallResults, eq(agentLlmCallResults.callId, agentLlmCalls.id))
      .where(and(
        eq(agentLlmCalls.accountId, input.accountId),
        eq(agentLlmCalls.threadId, input.threadId),
        eq(agentLlmCalls.messageId, input.messageId),
      ))
      .orderBy(asc(agentLlmCalls.startedAt))
    return rows.map(row => fromRow({ ...row.call, ...(row.payload ?? {}), ...(row.result?.responseText !== undefined ? { resultText: row.result.responseText } : {}) }))
  }
}

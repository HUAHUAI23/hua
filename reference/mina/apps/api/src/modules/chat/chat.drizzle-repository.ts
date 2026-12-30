import { HttpError } from '../../lib/http/http-error'
/** Persists durable chat threads, messages, and assistant-run state with Drizzle. */
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, gt, lt, lte, or, sql, type SQL } from 'drizzle-orm'
import { ChatDocumentPartSchema, ChatGeneratedResponseSchema, type ChatMessage, type ChatMessagePart, type ChatThreadPurpose } from '@mina/contracts/modules/chat'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { SupersededAssistantRunError } from './superseded-assistant-run'
import { interruptedAssistantRecovery, isUnsafeQueuedAssistantRetry } from './assistant-run-recovery'
import {
  chatAssistantRuns,
  studioOperations,
  chatMessageAttachments,
  chatMessageParts,
  chatMessageVersions,
  chatMessages,
  chatRunSteps,
  chatThreads,
} from '../../db/schema'
import { digestMessageParts } from './message-digest'
import { chatAssistantRunFromRow, chatMessageFromRows, chatThreadFromRow } from './chat-mappers'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type {
  ChatAssistantRun,
  ChatRepository,
  ClaimNextChatAssistantRunInput,
  CreateChatMessageRecordInput,
  CreateChatMessageWithAssistantRunInput,
  CreateChatMessageWithAssistantRunResult,
  CreateChatThreadRecordInput,
  CompleteChatAssistantMessageInput,
  CompleteChatAssistantRunInput,
  ListChatAssistantContextInput,
  ListChatMessagesInput,
  ListChatMessagesResult,
  ListChatThreadsInput,
  ListChatThreadsResult,
  ListPendingChatAssistantRunThreadsInput,
  RecordChatRunStepInput,
  RequeueStaleChatAssistantRunsInput,
  RequeueAssistantVersionInput,
  RetryAssistantMessageInput,
  RetryChatAssistantRunInput,
  UpdateChatMessageRecordInput,
  UpdateChatThreadModelInput,
  UpdateChatThreadTitleInput,
} from './chat.repository'

type ChatMessageRow = typeof chatMessages.$inferSelect
type ChatMessagePartRow = typeof chatMessageParts.$inferSelect
type ChatRunStepRow = typeof chatRunSteps.$inferSelect

// Read run identity in the same SQL snapshot as message status. A separate lookup
// could pair a previous failure with the next retry's attempt and incorrectly end it.
// Keep static qualified identifiers: Drizzle removes the table prefix from direct
// Column interpolations in a single-table selection, including scalar subqueries.
const messageGeneration = sql<{ runId: string; attempt: number } | null>`(
  select jsonb_build_object('runId', r.id, 'attempt',
    greatest(1, r.attempt_count + case when r.status = 'queued' then 1 else 0 end))
  from chat_assistant_runs as r where r.assistant_message_id = chat_messages.id
    and r.account_id = chat_messages.account_id and r.thread_id = chat_messages.thread_id
  order by r.updated_at desc, r.id desc limit 1
)`

const toDate = (value: string): Date => new Date(value)
const toIso = (value: Date): string => value.toISOString()
const cursorSeparator = '|'

const cursorFromThread = (thread: Pick<typeof chatThreads.$inferSelect, 'id' | 'updatedAt'>): string =>
  `${toIso(thread.updatedAt)}${cursorSeparator}${thread.id}`

const parseCursor = (cursor: string): { id?: string; updatedAt: Date } | undefined => {
  const [updatedAtValue, ...idParts] = cursor.split(cursorSeparator)
  if (!updatedAtValue) {
    return undefined
  }
  const updatedAt = new Date(updatedAtValue)
  if (!Number.isFinite(updatedAt.getTime())) {
    return undefined
  }
  const id = idParts.join(cursorSeparator)
  return id ? { id, updatedAt } : { updatedAt }
}

export class DrizzleChatRepository implements ChatRepository {
  constructor(private readonly db: MinaDbClient) {}

  async createThread(input: CreateChatThreadRecordInput) {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.insert(chatThreads).values({
      accountId: input.accountId,
      createdAt: timestamp,
      id: input.id,
      ...(input.title ? { title: input.title } : {}),
      ...(input.workflowId ? { workflowId: input.workflowId } : {}),
      ...(input.nodeId ? { nodeId: input.nodeId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.purpose ? { purpose: input.purpose } : {}),
      ...(input.createdByUserId ? { createdByUserId: input.createdByUserId } : {}),
      ...(input.marketTrialListingId ? { marketTrialListingId: input.marketTrialListingId } : {}),
      status: 'active',
      updatedAt: timestamp,
    }).returning()
    if (!row) {
      throw new Error('Failed to create chat thread.')
    }
    return chatThreadFromRow(row)
  }

  async ensureThread(input: CreateChatThreadRecordInput) {
    const timestamp = toDate(input.timestamp)
    const scopeKey = [input.accountId, input.workflowId ?? '', input.projectId ?? '', input.purpose ?? '', input.nodeId ?? ''].join(':')
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${scopeKey}))`)
      const [existing] = await tx.select()
        .from(chatThreads)
        .where(and(
          eq(chatThreads.accountId, input.accountId),
          eq(chatThreads.status, 'active' as const),
          input.workflowId ? eq(chatThreads.workflowId, input.workflowId) : isNull(chatThreads.workflowId),
          input.projectId ? eq(chatThreads.projectId, input.projectId) : isNull(chatThreads.projectId),
          input.purpose ? eq(chatThreads.purpose, input.purpose) : isNull(chatThreads.purpose),
          input.nodeId ? eq(chatThreads.nodeId, input.nodeId) : isNull(chatThreads.nodeId),
        ))
        .orderBy(desc(chatThreads.updatedAt), desc(chatThreads.id))
        .limit(1)
      if (existing) {
        return chatThreadFromRow(existing)
      }
      const [created] = await tx.insert(chatThreads).values({
        accountId: input.accountId,
        createdAt: timestamp,
        id: input.id,
        ...(input.title ? { title: input.title } : {}),
        ...(input.workflowId ? { workflowId: input.workflowId } : {}),
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.nodeId ? { nodeId: input.nodeId } : {}),
        ...(input.purpose ? { purpose: input.purpose } : {}),
        ...(input.createdByUserId ? { createdByUserId: input.createdByUserId } : {}),
        status: 'active' as const,
        updatedAt: timestamp,
      }).returning()
      if (!created) {
        throw new Error('Failed to ensure chat thread.')
      }
      return chatThreadFromRow(created)
    })
  }

  async updateThreadTitle(input: UpdateChatThreadTitleInput) {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.update(chatThreads)
      .set({ title: input.title, updatedAt: timestamp })
      .where(and(eq(chatThreads.accountId, input.accountId), eq(chatThreads.id, input.threadId)))
      .returning()
    if (!row) {
      throw new Error('Failed to update chat thread.')
    }
    return chatThreadFromRow(row)
  }

  async updateThreadModel(input: UpdateChatThreadModelInput) {
    const [row] = await this.db.update(chatThreads)
      .set({ model: input.model, updatedAt: toDate(input.timestamp) })
      .where(and(eq(chatThreads.accountId, input.accountId), eq(chatThreads.id, input.threadId)))
      .returning()
    if (!row) {
      throw new Error('Failed to update chat thread.')
    }
    return chatThreadFromRow(row)
  }

  async createMessage(input: CreateChatMessageRecordInput) {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      await tx.select({ id: chatThreads.id })
        .from(chatThreads)
        .where(eq(chatThreads.id, input.threadId))
        .limit(1)
        .for('update')

      const [latest] = await tx.select({ orderIndex: chatMessages.orderIndex })
        .from(chatMessages)
        .where(eq(chatMessages.threadId, input.threadId))
        .orderBy(desc(chatMessages.orderIndex))
        .limit(1)
      const orderIndex = (latest?.orderIndex ?? -1) + 1
      const [message] = await tx.insert(chatMessages).values({
        accountId: input.accountId,
        ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
        createdAt: timestamp,
        id: input.id,
        orderIndex,
        laneId: input.laneId ?? null,
        ...digestMessageParts(input.parts, input.extraTokens),
        role: input.role ?? 'user',
        status: input.status ?? 'sent',
        threadId: input.threadId,
        updatedAt: timestamp,
      }).returning()
      if (!message) {
        throw new Error('Failed to create chat message.')
      }

      const partInputs = input.parts.map((part, index) => ({
        content: part,
        id: `chat_part_${crypto.randomUUID()}`,
        messageId: input.id,
        orderIndex: index,
        type: part.type,
      }))
      const parts = await tx.insert(chatMessageParts).values(partInputs).returning()

      const attachments = parts.flatMap((part, index) => {
        const content = input.parts[index]
        return content?.type === 'image' || content?.type === 'file'
          ? [{
              id: `chat_attachment_${crypto.randomUUID()}`,
              mediaObjectId: content.mediaObjectId,
              messageId: input.id,
              partId: part.id,
            }]
          : []
      })
      if (attachments.length > 0) {
        await tx.insert(chatMessageAttachments).values(attachments)
      }

      await tx.update(chatThreads)
        .set({ lastMessageAt: timestamp, updatedAt: timestamp })
        .where(eq(chatThreads.id, input.threadId))

      const runSteps = await tx.select()
        .from(chatRunSteps)
        .where(eq(chatRunSteps.messageId, input.id))
        .orderBy(asc(chatRunSteps.sequence), asc(chatRunSteps.stepId))

      return chatMessageFromRows(message, parts, runSteps)
    })
  }

  async createMessageWithAssistantRun(
    input: CreateChatMessageWithAssistantRunInput,
  ): Promise<CreateChatMessageWithAssistantRunResult> {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      await tx.select({ id: chatThreads.id })
        .from(chatThreads)
        .where(eq(chatThreads.id, input.threadId))
        .limit(1)
        .for('update')

      // The service's preflight lookup is only an optimization. Concurrent replicas or an
      // interrupted submit can both pass it; deduplicate again while holding the thread lock.
      if (input.clientMessageId) {
        const [existing] = await tx.select().from(chatMessages).where(and(
          eq(chatMessages.threadId, input.threadId), eq(chatMessages.accountId, input.accountId),
          eq(chatMessages.clientMessageId, input.clientMessageId),
        )).limit(1)
        if (existing) {
          const [run] = await tx.select().from(chatAssistantRuns).where(and(
            eq(chatAssistantRuns.accountId, input.accountId), eq(chatAssistantRuns.threadId, input.threadId),
            eq(chatAssistantRuns.userMessageId, existing.id),
          )).orderBy(desc(chatAssistantRuns.updatedAt), desc(chatAssistantRuns.id)).limit(1)
          const [assistant] = run ? await tx.select().from(chatMessages).where(and(
            eq(chatMessages.id, run.assistantMessageId), eq(chatMessages.threadId, input.threadId),
          )).limit(1) : []
          if (!run || !assistant) throw new Error('The existing chat trigger has no assistant run.')
          const parts = await tx.select().from(chatMessageParts)
            .where(inArray(chatMessageParts.messageId, [existing.id, assistant.id])).orderBy(asc(chatMessageParts.orderIndex))
          return {
            userMessage: chatMessageFromRows(existing, parts.filter(part => part.messageId === existing.id)),
            assistantMessage: chatMessageFromRows(assistant, parts.filter(part => part.messageId === assistant.id)),
            assistantRun: chatAssistantRunFromRow(run),
          }
        }
      }

      const operation = input.studioOperation ? (await tx.select().from(studioOperations).where(and(
        eq(studioOperations.id, input.studioOperation.id), eq(studioOperations.accountId, input.accountId),
      )).for('update'))[0] : undefined
      if (input.studioOperation && (!operation || operation.revision !== input.studioOperation.revision
        || (!['queued', 'running'].includes(operation.state) && !(operation.state === 'paused' && operation.payload.items[input.studioOperation.itemIndex]?.phase === 'breakdown')) || !operation.leaseUntil || operation.leaseUntil <= timestamp)) {
        throw new HttpError(409, 'STUDIO_OPERATION_SUPERSEDED', { fallbackMessage: 'The batch operation was paused, cancelled or taken over.' })
      }
      const [latest] = await tx.select({ orderIndex: chatMessages.orderIndex })
        .from(chatMessages)
        .where(eq(chatMessages.threadId, input.threadId))
        .orderBy(desc(chatMessages.orderIndex))
        .limit(1)
      const userOrderIndex = (latest?.orderIndex ?? -1) + 1
      const assistantOrderIndex = userOrderIndex + 1

      const [userMessage] = await tx.insert(chatMessages).values({
        accountId: input.accountId,
        ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
        createdAt: timestamp,
        id: input.userMessageId,
        orderIndex: userOrderIndex,
        laneId: input.laneId ?? null,
        ...digestMessageParts(input.parts, input.extraTokens),
        role: input.triggerRole ?? 'user',
        status: 'sent',
        threadId: input.threadId,
        updatedAt: timestamp,
      }).returning()
      if (!userMessage) {
        throw new Error('Failed to create chat message.')
      }
      const userParts = await tx.insert(chatMessageParts).values(input.parts.map((part, index) => ({
        content: part,
        id: `chat_part_${crypto.randomUUID()}`,
        messageId: input.userMessageId,
        orderIndex: index,
        type: part.type,
      }))).returning()

      const userAttachments = userParts.flatMap((part, index) => {
        const content = input.parts[index]
        return content?.type === 'image' || content?.type === 'file'
          ? [{
              id: `chat_attachment_${crypto.randomUUID()}`,
              mediaObjectId: content.mediaObjectId,
              messageId: input.userMessageId,
              partId: part.id,
            }]
          : []
      })
      if (userAttachments.length > 0) {
        await tx.insert(chatMessageAttachments).values(userAttachments)
      }

      const assistantPartsInput: ChatMessagePart[] = input.assistantParts ?? [{ type: 'text', text: '' }]
      const [assistantMessage] = await tx.insert(chatMessages).values({
        accountId: input.accountId,
        createdAt: timestamp,
        id: input.assistantMessageId,
        orderIndex: assistantOrderIndex,
        laneId: input.laneId ?? null,
        role: 'assistant',
        status: 'streaming',
        threadId: input.threadId,
        updatedAt: timestamp,
      }).returning()
      if (!assistantMessage) {
        throw new Error('Failed to create assistant message.')
      }
      const assistantParts = await tx.insert(chatMessageParts).values(assistantPartsInput.map((part, index) => ({
        content: part,
        id: `chat_part_${crypto.randomUUID()}`,
        messageId: input.assistantMessageId,
        orderIndex: index,
        type: part.type,
      }))).returning()

      const [assistantRun] = await tx.insert(chatAssistantRuns).values({
        accountId: input.accountId,
        assistantMessageId: input.assistantMessageId,
        attemptCount: 0,
        chainKey: input.chainKey ?? null,
        credentialSource: input.credentialSource ?? 'system',
        credentialVersionId: input.credentialVersionId ?? null,
        model: input.model ?? null,
        runIntent: input.runIntent ?? null,
        createdAt: timestamp,
        documentTarget: input.documentTarget ?? null,
        formTarget: input.formTarget ?? null,
        callerContext: input.callerContext ?? null,
        budgetDelegation: input.budgetDelegation ?? null,
        locale: input.locale ?? null,
        id: input.assistantRunId,
        maxAttempts: input.maxAttempts,
        status: 'queued',
        threadId: input.threadId,
        updatedAt: timestamp,
        userId: input.userId,
        userMessageId: input.userMessageId,
      }).returning()
      if (!assistantRun) {
        throw new Error('Failed to create assistant run.')
      }

      if (operation && input.studioOperation) {
        const payload = operation.payload
        const item = payload.items[input.studioOperation.itemIndex]
        if (!item || item.state !== 'queued') throw new HttpError(409, 'STUDIO_OPERATION_SUPERSEDED', { fallbackMessage: 'This batch operation has already advanced.' })
        item.batchId = input.studioOperation.batchId; item.runId = assistantRun.id; item.messageId = assistantMessage.id; item.state = 'running'
        if (input.studioOperation.phase) item.phase = input.studioOperation.phase
        if (payload.state !== 'paused') payload.state = 'running'; payload.updatedAt = input.timestamp
        await tx.update(studioOperations).set({ payload, state: payload.state, updatedAt: timestamp }).where(eq(studioOperations.id, operation.id))
      }
      await tx.update(chatThreads)
        .set({ lastMessageAt: timestamp, updatedAt: timestamp })
        .where(eq(chatThreads.id, input.threadId))

      const created: CreateChatMessageWithAssistantRunResult = {
        assistantMessage: chatMessageFromRows(assistantMessage, assistantParts),
        assistantRun: chatAssistantRunFromRow(assistantRun),
        userMessage: chatMessageFromRows(userMessage, userParts),
      }
      await input.afterWrite?.(tx, created)
      return created
    })
  }

  async cancelAssistantRun(input: { accountId: string; threadId: string; messageId: string; timestamp: string }): Promise<ChatAssistantRun | undefined> {
    return this.db.transaction(async (tx) => {
      const timestamp = toDate(input.timestamp)
      const [run] = await tx.update(chatAssistantRuns).set({ status: 'cancelled', finishedAt: timestamp,
        nextRetryAt: null, errorCode: 'CHAT_RUN_CANCELLED', errorMessageKey: 'chat_error_run_cancelled', updatedAt: timestamp,
      }).where(and(eq(chatAssistantRuns.accountId, input.accountId), eq(chatAssistantRuns.threadId, input.threadId),
        eq(chatAssistantRuns.assistantMessageId, input.messageId), inArray(chatAssistantRuns.status, ['queued', 'running']))).returning()
      if (!run) return undefined
      await tx.update(chatMessages).set({ status: 'failed', updatedAt: timestamp }).where(eq(chatMessages.id, input.messageId))
      await tx.delete(chatMessageParts).where(eq(chatMessageParts.messageId, input.messageId))
      await tx.insert(chatMessageParts).values({ id: `chat_part_${crypto.randomUUID()}`, messageId: input.messageId, orderIndex: 0, type: 'error', content: {
        type: 'error', code: 'CHAT_RUN_CANCELLED', message: 'Operation cancelled. Saved work is available.',
        messageKey: 'chat_error_run_cancelled', retryable: false,
      } })
      await tx.update(chatRunSteps).set({ state: 'failed', finishedAt: timestamp, updatedAt: timestamp })
        .where(and(eq(chatRunSteps.runId, run.id), eq(chatRunSteps.state, 'running')))
      return chatAssistantRunFromRow(run)
    })
  }

  async listProjectBatchRuns(accountId: string, projectId: string): Promise<ChatAssistantRun[]> {
    const batchId = sql`${chatAssistantRuns.documentTarget}->>'batchId'`
    const rows = await this.db.selectDistinctOn([batchId], { run: chatAssistantRuns }).from(chatAssistantRuns)
      .innerJoin(chatThreads, eq(chatThreads.id, chatAssistantRuns.threadId))
      .where(and(eq(chatAssistantRuns.accountId, accountId), eq(chatThreads.projectId, projectId), sql`${batchId} is not null`))
      .orderBy(batchId, desc(chatAssistantRuns.createdAt), desc(chatAssistantRuns.id))
    return rows.map(row => chatAssistantRunFromRow(row.run))
  }

  async findAssistantRun(input: { accountId: string; runId?: string; messageId?: string; userMessageId?: string }) {
    if (!input.runId && !input.messageId && !input.userMessageId) return undefined
    const [row] = await this.db.select().from(chatAssistantRuns).where(and(
      eq(chatAssistantRuns.accountId, input.accountId),
      ...(input.runId ? [eq(chatAssistantRuns.id, input.runId)] : []),
      ...(input.messageId ? [eq(chatAssistantRuns.assistantMessageId, input.messageId)] : []),
      ...(input.userMessageId ? [eq(chatAssistantRuns.userMessageId, input.userMessageId)] : []),
    )).orderBy(desc(chatAssistantRuns.updatedAt), desc(chatAssistantRuns.id)).limit(1)
    return row ? chatAssistantRunFromRow(row) : undefined
  }

  async heartbeatAssistantRun(input: { runId: string; attempt: number; timestamp: string }): Promise<boolean> {
    const rows = await this.db.update(chatAssistantRuns).set({ updatedAt: toDate(input.timestamp) }).where(and(
      eq(chatAssistantRuns.id, input.runId), eq(chatAssistantRuns.attemptCount, input.attempt),
      eq(chatAssistantRuns.status, 'running'),
    )).returning({ id: chatAssistantRuns.id })
    return rows.length > 0
  }

  private async lockAttempt(tx: MinaDbTransaction, runId: string, attempt: number | undefined): Promise<void> {
    if (attempt === undefined) return
    const [run] = await tx.select({ id: chatAssistantRuns.id }).from(chatAssistantRuns).where(and(
      eq(chatAssistantRuns.id, runId), eq(chatAssistantRuns.attemptCount, attempt), eq(chatAssistantRuns.status, 'running'),
    )).for('update')
    if (!run) throw new SupersededAssistantRunError(runId)
  }

  async claimNextAssistantRun(input: ClaimNextChatAssistantRunInput): Promise<ChatAssistantRun | undefined> {
    const timestamp = toDate(input.timestamp)
    const [claimed] = await this.db.transaction(async (tx) => {
      const [thread] = await tx.select({ id: chatThreads.id })
        .from(chatThreads)
        .where(eq(chatThreads.id, input.threadId))
        .limit(1)
        .for('update')
      if (!thread) {
        return []
      }

      const [running] = await tx.select({ id: chatAssistantRuns.id })
        .from(chatAssistantRuns)
        .where(and(eq(chatAssistantRuns.threadId, input.threadId), eq(chatAssistantRuns.status, 'running' as const)))
        .limit(1)
      if (running) {
        return []
      }

      // Bound upgrade cleanup while letting later fresh messages proceed.
      for (let examined = 0; examined < 50; examined += 1) {
        const [queued] = await tx.select()
          .from(chatAssistantRuns)
          .where(and(
            eq(chatAssistantRuns.threadId, input.threadId),
            eq(chatAssistantRuns.status, 'queued' as const),
            or(isNull(chatAssistantRuns.nextRetryAt), lte(chatAssistantRuns.nextRetryAt, timestamp)),
          ))
          .orderBy(asc(chatAssistantRuns.createdAt), asc(chatAssistantRuns.id))
          .limit(1)
          .for('update', { skipLocked: true })
        if (!queued) {
          return []
        }

        if (isUnsafeQueuedAssistantRetry(queued)) {
          await this.recoverInterruptedRun(tx, queued, timestamp)
          continue
        }
        const limit = [input.accountLimit ?? []].flat().find(entry => queued.chainKey && entry.chainKeys.includes(queued.chainKey))
        if (limit) {
          const [busy] = await tx.select({ count: sql<number>`count(*)::int` }).from(chatAssistantRuns)
            .where(and(eq(chatAssistantRuns.accountId, queued.accountId), eq(chatAssistantRuns.status, 'running' as const),
              inArray(chatAssistantRuns.chainKey, [...limit.chainKeys])))
          // Over the account's share the run stays queued; its deadline has not started.
          if ((busy?.count ?? 0) >= limit.max) return []
        }
        return tx.update(chatAssistantRuns)
          .set({
            attemptCount: sql`${chatAssistantRuns.attemptCount} + 1`,
            ...(input.timeoutMs !== undefined ? { deadlineAt: queued.deadlineAt ?? new Date(timestamp.getTime() + input.timeoutMs) } : {}),
            errorCode: null,
            errorDebugMessage: null,
            errorMessageKey: null,
            errorParams: null,
            finishedAt: null,
            nextRetryAt: null,
            startedAt: timestamp,
            status: 'running',
            updatedAt: timestamp,
          })
          .where(eq(chatAssistantRuns.id, queued.id))
          .returning()
      }
      return []
    })

    return claimed ? chatAssistantRunFromRow(claimed) : undefined
  }

  async completeAssistantRun(input: CompleteChatAssistantRunInput): Promise<ChatAssistantRun> {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
    const [row] = await tx.update(chatAssistantRuns)
      .set({
        errorCode: input.errorCode ?? null,
        errorDebugMessage: input.errorDebugMessage ?? null,
        errorMessageKey: input.errorMessageKey ?? null,
        errorParams: input.errorParams ?? null,
        finishedAt: timestamp,
        nextRetryAt: null,
        status: input.status,
        updatedAt: timestamp,
      })
      .where(and(eq(chatAssistantRuns.id, input.id), eq(chatAssistantRuns.threadId, input.threadId),
        ...(input.attempt !== undefined ? [eq(chatAssistantRuns.attemptCount, input.attempt), eq(chatAssistantRuns.status, 'running')] : [])))
      .returning()
    if (!row) {
      throw new SupersededAssistantRunError(input.id)
    }
    await tx.update(chatMessages).set({ status: input.status === 'succeeded' ? 'sent' : 'failed', updatedAt: timestamp }).where(eq(chatMessages.id, row.assistantMessageId))
    await tx.update(chatRunSteps).set({ state: input.status === 'succeeded' ? 'complete' : 'failed', finishedAt: timestamp, updatedAt: timestamp })
      .where(and(eq(chatRunSteps.runId, row.id), eq(chatRunSteps.state, 'running')))
    return chatAssistantRunFromRow(row)
    })
  }

  async saveGeneratedAssistantResponse(input: Parameters<ChatRepository['saveGeneratedAssistantResponse']>[0]): Promise<void> {
    const response = ChatGeneratedResponseSchema.parse(input.response)
    await this.db.transaction(async tx => {
      await this.lockAttempt(tx, input.runId, input.attempt)
      const [saved] = await tx.update(chatAssistantRuns).set({ generatedResponse: response, updatedAt: toDate(input.timestamp) })
        .where(and(eq(chatAssistantRuns.id, input.runId), eq(chatAssistantRuns.accountId, input.accountId))).returning({ id: chatAssistantRuns.id })
      if (!saved) throw new SupersededAssistantRunError(input.runId)
    })
  }

  async completeAssistantMessage(
    input: CompleteChatAssistantMessageInput,
  ): Promise<{ message: ChatMessage; run: ChatAssistantRun }> {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      await this.lockAttempt(tx, input.assistantRunId, input.attempt)
      await tx.delete(chatMessageAttachments)
        .where(eq(chatMessageAttachments.messageId, input.id))
      await tx.delete(chatMessageParts)
        .where(eq(chatMessageParts.messageId, input.id))

      const [message] = await tx.update(chatMessages)
        .set({
          status: input.status,
          ...digestMessageParts(input.parts),
          ...(input.tokenEstimate !== undefined ? { tokenEstimate: input.tokenEstimate } : {}),
          updatedAt: timestamp,
        })
        .where(and(
          eq(chatMessages.id, input.id),
          eq(chatMessages.threadId, input.threadId),
          eq(chatMessages.role, 'assistant' as const),
        ))
        .returning()
      if (!message) {
        throw new Error('Failed to complete assistant message.')
      }

      const partInputs = input.parts.map((part, index) => ({
        content: part,
        id: `chat_part_${crypto.randomUUID()}`,
        messageId: input.id,
        orderIndex: index,
        type: part.type,
      }))
      const parts = await tx.insert(chatMessageParts).values(partInputs).returning()

      const attachments = parts.flatMap((part, index) => {
        const content = input.parts[index]
        return content?.type === 'image' || content?.type === 'file'
          ? [{
              id: `chat_attachment_${crypto.randomUUID()}`,
              mediaObjectId: content.mediaObjectId,
              messageId: input.id,
              partId: part.id,
            }]
          : []
      })
      if (attachments.length > 0) {
        await tx.insert(chatMessageAttachments).values(attachments)
      }

      const [run] = await tx.update(chatAssistantRuns)
        .set({
          errorCode: null,
          errorDebugMessage: null,
          errorMessageKey: null,
          errorParams: null,
          finishedAt: timestamp,
          nextRetryAt: null,
          status: input.status === 'failed' ? 'failed' : 'succeeded',
          updatedAt: timestamp,
        })
        .where(and(
          eq(chatAssistantRuns.id, input.assistantRunId),
          eq(chatAssistantRuns.threadId, input.threadId),
          eq(chatAssistantRuns.assistantMessageId, input.id),
          eq(chatAssistantRuns.status, 'running' as const),
        ))
        .returning()
      if (!run) {
        // Another attempt owns this run now. Its result is the one the
        // thread will show; this one rolls back and says nothing.
        throw new SupersededAssistantRunError(input.assistantRunId)
      }
      // A step that never reported an outcome did not finish; leaving it
      // running keeps a committed reply looking busy forever.
      await tx.update(chatRunSteps).set({ state: 'failed', finishedAt: timestamp, updatedAt: timestamp })
        .where(and(eq(chatRunSteps.runId, run.id), eq(chatRunSteps.state, 'running')))

      await tx.update(chatThreads)
        .set({ lastMessageAt: timestamp, updatedAt: timestamp })
        .where(eq(chatThreads.id, input.threadId))

      const completed = { message: chatMessageFromRows(message, parts), run: chatAssistantRunFromRow(run) }
      // Work that must land with the reply or not at all (a free chat lane summary).
      await input.afterWrite?.(tx, completed)
      return completed
    })
  }

  async findMessageByClientId(threadId: string, clientMessageId: string) {
    const [message] = await this.db.select()
      .from(chatMessages)
      .where(and(eq(chatMessages.threadId, threadId), eq(chatMessages.clientMessageId, clientMessageId)))
      .limit(1)
    if (!message) {
      return undefined
    }
    const parts = await this.partsForMessages([message.id])
    const runSteps = await this.runStepsForMessages([message.id])
    return chatMessageFromRows(message, parts.get(message.id) ?? [], runSteps.get(message.id) ?? [])
  }

  async findMessageById(input: { messageId: string; threadId: string }) {
    const [row] = await this.db.select({ message: chatMessages, generation: messageGeneration })
      .from(chatMessages)
      .where(and(eq(chatMessages.threadId, input.threadId), eq(chatMessages.id, input.messageId))).limit(1)
    if (!row) return undefined
    const { message, generation } = row
    const [parts, runSteps] = await Promise.all([this.partsForMessages([message.id]), this.runStepsForMessages([message.id])])
    return { ...chatMessageFromRows(message, parts.get(message.id) ?? [], runSteps.get(message.id) ?? []), ...(generation ? { generation } : {}) }
  }

  async findThreadById(accountId: string, threadId: string) {
    const [row] = await this.db.select()
      .from(chatThreads)
      .where(and(eq(chatThreads.accountId, accountId), eq(chatThreads.id, threadId)))
      .limit(1)
    return row ? chatThreadFromRow(row) : undefined
  }

  async findThreadByIdUnscoped(threadId: string) {
    const [row] = await this.db.select().from(chatThreads).where(eq(chatThreads.id, threadId)).limit(1)
    return row ? chatThreadFromRow(row) : undefined
  }

  async findLatestSplitRules(input: { accountId: string; threadId: string; beforeOrder?: number }) {
    const [row] = await this.db.select({ message: chatMessages }).from(chatMessages)
      .innerJoin(chatMessageParts, eq(chatMessageParts.messageId, chatMessages.id))
      .where(and(eq(chatMessages.accountId, input.accountId), eq(chatMessages.threadId, input.threadId),
        eq(chatMessages.role, 'assistant'), eq(chatMessages.status, 'sent'), eq(chatMessageParts.type, 'split_rules'),
        ...(input.beforeOrder !== undefined ? [lt(chatMessages.orderIndex, input.beforeOrder)] : [])))
      .orderBy(desc(chatMessages.orderIndex)).limit(1)
    if (!row) return undefined
    const parts = await this.partsForMessages([row.message.id])
    return chatMessageFromRows(row.message, parts.get(row.message.id) ?? [], [])
  }

  async listMessages(input: ListChatMessagesInput): Promise<ListChatMessagesResult> {
    if (input.aroundOrder !== undefined) return this.listMessagesAround(input, input.aroundOrder)
    const conditions: SQL[] = [eq(chatMessages.threadId, input.threadId)]
    if (input.laneId) conditions.push(eq(chatMessages.laneId, input.laneId))
    if (input.cursor) {
      const cursorMessage = await this.findMessageRow(input.threadId, input.cursor)
      if (cursorMessage) {
        conditions.push(lt(chatMessages.orderIndex, cursorMessage.orderIndex))
      }
    }
    const rows = await this.db.select({ message: chatMessages, generation: messageGeneration })
      .from(chatMessages)
      .where(and(...conditions))
      .orderBy(desc(chatMessages.orderIndex))
      .limit(input.limit + 1)

    const page = rows.slice(0, input.limit)
    const ids = page.map(row => row.message.id)
    const [parts, runSteps] = await Promise.all([this.partsForMessages(ids), this.runStepsForMessages(ids)])
    const items = page
      .map(({ message, generation }) => ({ ...chatMessageFromRows(message, parts.get(message.id) ?? [], runSteps.get(message.id) ?? []), ...(generation ? { generation } : {}) }))
      .reverse()
    const nextCursor = rows.length > input.limit ? page.at(-1)?.message.id : undefined
    return {
      items,
      ...(nextCursor ? { nextCursor } : {}),
    }
  }

  /** A page centred on one message: half older, half newer, with cursors for both sides. */
  private async listMessagesAround(input: ListChatMessagesInput, order: number): Promise<ListChatMessagesResult> {
    const scope: SQL[] = [eq(chatMessages.threadId, input.threadId), ...(input.laneId ? [eq(chatMessages.laneId, input.laneId)] : [])]
    const half = Math.max(1, Math.floor(input.limit / 2))
    const [older, newer] = await Promise.all([
      this.db.select({ message: chatMessages, generation: messageGeneration }).from(chatMessages)
        .where(and(...scope, lt(chatMessages.orderIndex, order))).orderBy(desc(chatMessages.orderIndex)).limit(half + 1),
      this.db.select({ message: chatMessages, generation: messageGeneration }).from(chatMessages)
        .where(and(...scope, gte(chatMessages.orderIndex, order))).orderBy(asc(chatMessages.orderIndex)).limit(input.limit - half + 1),
    ])
    const olderPage = older.slice(0, half), newerPage = newer.slice(0, input.limit - half)
    const rows = [...olderPage.reverse(), ...newerPage]
    const ids = rows.map(row => row.message.id)
    const [parts, runSteps] = await Promise.all([this.partsForMessages(ids), this.runStepsForMessages(ids)])
    const items = rows.map(({ message, generation }) => ({ ...chatMessageFromRows(message, parts.get(message.id) ?? [], runSteps.get(message.id) ?? []), ...(generation ? { generation } : {}) }))
    const nextCursor = older.length > half ? items[0]?.id : undefined
    const newerCursor = newer.length > input.limit - half ? items.at(-1)?.id : undefined
    return { items, ...(nextCursor ? { nextCursor } : {}), ...(newerCursor ? { newerCursor } : {}) }
  }

  async listPendingAssistantRunThreadIds(input: ListPendingChatAssistantRunThreadsInput): Promise<string[]> {
    const timestamp = toDate(input.timestamp)
    const rows = await this.db.selectDistinctOn([chatAssistantRuns.threadId], {
      threadId: chatAssistantRuns.threadId,
    })
      .from(chatAssistantRuns)
      .where(and(
        eq(chatAssistantRuns.status, 'queued' as const),
        or(isNull(chatAssistantRuns.nextRetryAt), lte(chatAssistantRuns.nextRetryAt, timestamp)),
      ))
      .orderBy(asc(chatAssistantRuns.threadId), asc(chatAssistantRuns.createdAt), asc(chatAssistantRuns.id))
      .limit(input.limit)

    return rows.map((row) => row.threadId)
  }

  async listAssistantContext(input: ListChatAssistantContextInput): Promise<ChatMessage[]> {
    const boundary = await this.findMessageRow(input.threadId, input.assistantMessageId)
    if (!boundary) {
      return []
    }
    const rows = await this.db.select()
      .from(chatMessages)
      .where(and(
        eq(chatMessages.threadId, input.threadId),
        lt(chatMessages.orderIndex, boundary.orderIndex),
      ))
      .orderBy(desc(chatMessages.orderIndex))
      .limit(input.limit)
    const parts = await this.partsForMessages(rows.map((message) => message.id))
    const runSteps = await this.runStepsForMessages(rows.map((message) => message.id))
    return rows
      .map((message) => chatMessageFromRows(message, parts.get(message.id) ?? [], runSteps.get(message.id) ?? []))
      .reverse()
  }

  async findFirstProjectScriptBatch(input: { accountId: string; projectId: string }) {
    const rows = await this.db.select({
      content: chatMessageParts.content,
      messageOrderIndex: chatMessages.orderIndex,
      partOrderIndex: chatMessageParts.orderIndex,
    })
      .from(chatMessageParts)
      .innerJoin(chatMessages, eq(chatMessages.id, chatMessageParts.messageId))
      .innerJoin(chatThreads, eq(chatThreads.id, chatMessages.threadId))
      .where(and(
        eq(chatThreads.accountId, input.accountId),
        eq(chatThreads.projectId, input.projectId),
        eq(chatThreads.purpose, 'series_script' as const),
        eq(chatMessages.role, 'assistant' as const),
        eq(chatMessages.status, 'sent' as const),
        eq(chatMessageParts.type, 'document' as const),
      ))
      // A cleared workbench starts a fresh script thread. Prefer that latest
      // flow, while retaining the first batch within the thread.
      .orderBy(desc(chatThreads.createdAt), asc(chatMessages.orderIndex), asc(chatMessageParts.orderIndex))

    for (const row of rows) {
      const parsed = ChatDocumentPartSchema.safeParse(row.content)
      if (parsed.success && parsed.data.batch?.index === 1) {
        return {
          content: parsed.data.text,
          label: parsed.data.batch.label,
          ...(parsed.data.outline ? { outline: parsed.data.outline } : {}),
        }
      }
    }
    return undefined
  }

  async listThreads(input: ListChatThreadsInput): Promise<ListChatThreadsResult> {
    const cursor = input.cursor ? parseCursor(input.cursor) : undefined
    const conditions = [
      eq(chatThreads.accountId, input.accountId),
      eq(chatThreads.status, 'active' as const),
      // Internal media observations have a dedicated queue and no user-facing transcript.
      ...(!input.purpose ? [sql`(${chatThreads.purpose} IS NULL OR ${chatThreads.purpose} <> 'production_watch')`] : []),
      // Market trial conversations belong to their trial panel, never to a thread list.
      isNull(chatThreads.marketTrialListingId),
      ...(input.workflowId ? [eq(chatThreads.workflowId, input.workflowId)] : []),
      ...(input.projectId ? [eq(chatThreads.projectId, input.projectId)] : []),
      ...(input.nodeId ? [eq(chatThreads.nodeId, input.nodeId)] : []),
      ...(!input.nodeId && input.purpose === 'node_form' ? [isNull(chatThreads.nodeId)] : []),
      ...(input.purpose ? [eq(chatThreads.purpose, input.purpose)] : []),
      ...(cursor
        ? [
            cursor.id
              ? or(
                  lt(chatThreads.updatedAt, cursor.updatedAt),
                  and(eq(chatThreads.updatedAt, cursor.updatedAt), lt(chatThreads.id, cursor.id)),
                )
              : lt(chatThreads.updatedAt, cursor.updatedAt),
          ]
        : []),
    ]
    const rows = await this.db.select()
      .from(chatThreads)
      .where(and(...conditions))
      .orderBy(desc(chatThreads.updatedAt), desc(chatThreads.id))
      .limit(input.limit + 1)
    const page = rows.slice(0, input.limit)
    const last = page.at(-1)
    return {
      items: page.map(chatThreadFromRow),
      ...(rows.length > input.limit && last ? { nextCursor: cursorFromThread(last) } : {}),
    }
  }

  private async recoverInterruptedRun(tx: MinaDbTransaction, run: typeof chatAssistantRuns.$inferSelect, timestamp: Date): Promise<void> {
    const { retry, classification } = interruptedAssistantRecovery(run)
    await tx.update(chatAssistantRuns).set({
      nextRetryAt: null, startedAt: null, status: retry ? 'queued' : 'failed',
      // A saved reply needs a new local persistence budget, never a new generation.
      ...(retry ? { deadlineAt: null } : {}),
      finishedAt: retry ? null : timestamp, updatedAt: timestamp,
      errorCode: classification.code, errorMessageKey: classification.messageKey,
      errorDebugMessage: classification.debugMessage, errorParams: null,
    }).where(eq(chatAssistantRuns.id, run.id))
    await tx.update(chatMessages).set({ status: retry ? 'retrying' : 'failed', updatedAt: timestamp })
      .where(eq(chatMessages.id, run.assistantMessageId))
    await tx.delete(chatMessageAttachments).where(eq(chatMessageAttachments.messageId, run.assistantMessageId))
    await tx.delete(chatMessageParts).where(eq(chatMessageParts.messageId, run.assistantMessageId))
    await tx.insert(chatMessageParts).values({
      id: 'chat_part_' + crypto.randomUUID(), messageId: run.assistantMessageId, orderIndex: 0, type: 'error',
      content: { type: 'error', code: classification.code, message: classification.message,
        messageKey: classification.messageKey, retryable: true, retryState: retry ? 'retrying' : 'exhausted' },
    })
    await tx.update(chatRunSteps).set({ state: 'failed', finishedAt: timestamp, updatedAt: timestamp })
      .where(and(eq(chatRunSteps.runId, run.id), eq(chatRunSteps.state, 'running')))
  }

  async requeueStaleAssistantRuns(input: RequeueStaleChatAssistantRunsInput): Promise<string[]> {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      const rows = await tx.select().from(chatAssistantRuns).where(or(
        and(eq(chatAssistantRuns.status, 'running'), or(
          and(lt(chatAssistantRuns.startedAt, toDate(input.staleBefore)), lt(chatAssistantRuns.updatedAt, toDate(input.staleBefore))),
          lte(chatAssistantRuns.deadlineAt, timestamp),
        )),
        // Upgrade recovery: old whole-run retries could already be queued.
        and(eq(chatAssistantRuns.status, 'queued'), gt(chatAssistantRuns.attemptCount, 0),
          isNotNull(chatAssistantRuns.errorCode), isNull(chatAssistantRuns.generatedResponse)),
      )).orderBy(asc(chatAssistantRuns.updatedAt), asc(chatAssistantRuns.id))
        .limit(input.limit ?? 50).for('update', { skipLocked: true })
      for (const run of rows) await this.recoverInterruptedRun(tx, run, timestamp)
      return [...new Set(rows.map(row => row.threadId))]
    })
  }

  async recordRunStep(input: RecordChatRunStepInput) {
    // One round trip per progress write: lock the attempt, upsert the step and advance
    // liveness in a single statement instead of a five-statement transaction.
    const timestamp = toDate(input.timestamp).toISOString()
    const finishedAt = input.state === 'running' ? null : timestamp
    const data = input.data ? JSON.stringify(input.data) : null
    const preview = input.preview ?? null
    const [locked] = await this.db.execute<{ owned: number }>(sql`
      with run as (
        select ${chatAssistantRuns.id} as id from ${chatAssistantRuns}
        where ${chatAssistantRuns.id} = ${input.runId}
          ${input.attempt === undefined ? sql`` : sql`and ${chatAssistantRuns.attemptCount} = ${input.attempt} and ${chatAssistantRuns.status} = 'running'`}
        for update
      ), step as (
        insert into ${chatRunSteps} (id, run_id, thread_id, message_id, step_id, kind, state, sequence,
          last_event_sequence, preview, data, started_at, finished_at, created_at, updated_at)
        select ${`chat_run_step_${crypto.randomUUID()}`}, run.id, ${input.threadId}, ${input.messageId}, ${input.stepId},
          ${input.kind}, ${input.state}, ${input.sequence}, ${input.eventSequence}, ${preview}, ${data}::jsonb,
          ${toDate(input.startedAt).toISOString()}::timestamptz, ${finishedAt}::timestamptz,
          ${timestamp}::timestamptz, ${timestamp}::timestamptz
        from run
        on conflict (run_id, step_id) do update set
          data = ${input.data ? sql`excluded.data` : sql`${chatRunSteps.data}`},
          finished_at = excluded.finished_at,
          kind = excluded.kind,
          last_event_sequence = excluded.last_event_sequence,
          message_id = excluded.message_id,
          preview = ${input.preview !== undefined ? sql`excluded.preview` : sql`${chatRunSteps.preview}`},
          state = excluded.state,
          thread_id = excluded.thread_id,
          updated_at = excluded.updated_at
        where ${chatRunSteps.lastEventSequence} < excluded.last_event_sequence
      ), liveness as (
        -- A coalesced preview can be older than the independent heartbeat. Never
        -- move the liveness timestamp backwards when that delayed write arrives.
        update ${chatAssistantRuns}
        set updated_at = greatest(${chatAssistantRuns.updatedAt}, ${timestamp}::timestamptz)
        where ${chatAssistantRuns.id} in (select id from run)
      )
      select count(*)::int as owned from run
    `)
    if (input.attempt !== undefined && !locked?.owned) throw new SupersededAssistantRunError(input.runId)
  }

  async retryAssistantRun(input: RetryChatAssistantRunInput): Promise<ChatAssistantRun> {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
    const [row] = await tx.update(chatAssistantRuns)
      .set({
        errorCode: input.errorCode ?? null,
        errorDebugMessage: input.errorDebugMessage ?? null,
        errorMessageKey: input.errorMessageKey ?? null,
        errorParams: input.errorParams ?? null,
        finishedAt: null,
        nextRetryAt: toDate(input.nextRetryAt),
        startedAt: null,
        status: 'queued',
        updatedAt: timestamp,
      })
      .where(and(
        eq(chatAssistantRuns.id, input.id),
        eq(chatAssistantRuns.threadId, input.threadId),
        eq(chatAssistantRuns.status, 'running' as const),
        ...(input.attempt !== undefined ? [eq(chatAssistantRuns.attemptCount, input.attempt)] : []),
      ))
      .returning()
    if (!row) {
      throw new SupersededAssistantRunError(input.id)
    }
    await tx.update(chatMessages).set({ status: 'retrying', updatedAt: timestamp }).where(eq(chatMessages.id, row.assistantMessageId))
    await tx.update(chatRunSteps).set({ state: 'failed', finishedAt: timestamp, updatedAt: timestamp })
      .where(and(eq(chatRunSteps.runId, row.id), eq(chatRunSteps.state, 'running')))
    return chatAssistantRunFromRow(row)
    })
  }

  async retryAssistantMessage(
    input: RetryAssistantMessageInput,
  ): Promise<{ message: ChatMessage; run: ChatAssistantRun } | undefined> {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      const [message] = await tx.select()
        .from(chatMessages)
        .where(and(eq(chatMessages.id, input.messageId), eq(chatMessages.threadId, input.threadId)))
        .limit(1)
        .for('update')
      if (!message || message.role !== 'assistant' || message.status !== 'failed') {
        return undefined
      }

      const existingParts = await tx.select()
        .from(chatMessageParts)
        .where(eq(chatMessageParts.messageId, input.messageId))
        .orderBy(asc(chatMessageParts.orderIndex))
      const retryable = existingParts.some((part) => {
        const content = part.content
        return content.type === 'error' && content.retryable === true
      })
      if (!retryable) {
        return undefined
      }

      const [run] = await tx.select()
        .from(chatAssistantRuns)
        .where(and(
          eq(chatAssistantRuns.assistantMessageId, input.messageId),
          eq(chatAssistantRuns.threadId, input.threadId),
          eq(chatAssistantRuns.status, 'failed' as const),
        ))
        .orderBy(desc(chatAssistantRuns.updatedAt), desc(chatAssistantRuns.id))
        .limit(1)
        .for('update')
      if (!run) {
        return undefined
      }

      await tx.delete(chatMessageAttachments)
        .where(eq(chatMessageAttachments.messageId, input.messageId))
      await tx.delete(chatMessageParts)
        .where(eq(chatMessageParts.messageId, input.messageId))

      const retryPartsInput = [{ type: 'text' as const, text: '' }]
      const [updatedMessage] = await tx.update(chatMessages)
        .set({
          status: 'streaming',
          updatedAt: timestamp,
        })
        .where(and(eq(chatMessages.id, input.messageId), eq(chatMessages.threadId, input.threadId)))
        .returning()
      if (!updatedMessage) {
        throw new Error('Failed to retry assistant message.')
      }
      const retryParts = await tx.insert(chatMessageParts).values(retryPartsInput.map((part, index) => ({
        content: part,
        id: `chat_part_${crypto.randomUUID()}`,
        messageId: input.messageId,
        orderIndex: index,
        type: part.type,
      }))).returning()

      const [updatedRun] = await tx.update(chatAssistantRuns)
        .set({
          maxAttempts: run.attemptCount + 3,
          deadlineAt: null,
          ...(input.locale ? { locale: input.locale } : {}),
          ...(input.locale && run.locale !== input.locale ? { generatedResponse: null } : {}),
          errorCode: null,
          errorDebugMessage: null,
          errorMessageKey: null,
          errorParams: null,
          finishedAt: null,
          nextRetryAt: null,
          startedAt: null,
          status: 'queued',
          updatedAt: timestamp,
        })
        .where(eq(chatAssistantRuns.id, run.id))
        .returning()
      if (!updatedRun) {
        throw new Error('Failed to retry assistant run.')
      }
      await tx.delete(chatRunSteps)
        .where(eq(chatRunSteps.runId, run.id))

      await tx.update(chatThreads)
        .set({ lastMessageAt: timestamp, updatedAt: timestamp })
        .where(eq(chatThreads.id, input.threadId))

      return {
        message: chatMessageFromRows(updatedMessage, retryParts),
        run: chatAssistantRunFromRow(updatedRun),
      }
    })
  }

  async updateMessage(input: UpdateChatMessageRecordInput): Promise<ChatMessage> {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      if (input.ownership) await this.lockAttempt(tx, input.ownership.runId, input.ownership.attempt)
      await tx.delete(chatMessageAttachments)
        .where(eq(chatMessageAttachments.messageId, input.id))
      await tx.delete(chatMessageParts)
        .where(eq(chatMessageParts.messageId, input.id))

      const [message] = await tx.update(chatMessages)
        .set({
          status: input.status,
          updatedAt: timestamp,
        })
        .where(and(eq(chatMessages.id, input.id), eq(chatMessages.threadId, input.threadId)))
        .returning()
      if (!message) {
        throw new Error('Failed to update chat message.')
      }

      const partInputs = input.parts.map((part, index) => ({
        content: part,
        id: `chat_part_${crypto.randomUUID()}`,
        messageId: input.id,
        orderIndex: index,
        type: part.type,
      }))
      const parts = await tx.insert(chatMessageParts).values(partInputs).returning()

      const attachments = parts.flatMap((part, index) => {
        const content = input.parts[index]
        return content?.type === 'image' || content?.type === 'file'
          ? [{
              id: `chat_attachment_${crypto.randomUUID()}`,
              mediaObjectId: content.mediaObjectId,
              messageId: input.id,
              partId: part.id,
            }]
          : []
      })
      if (attachments.length > 0) {
        await tx.insert(chatMessageAttachments).values(attachments)
      }

      await tx.update(chatThreads)
        .set({ lastMessageAt: timestamp, updatedAt: timestamp })
        .where(eq(chatThreads.id, input.threadId))

      return chatMessageFromRows(message, parts)
    })
  }

  async requeueAssistantVersion(input: RequeueAssistantVersionInput): Promise<{ userMessage?: ChatMessage; message: ChatMessage; run: ChatAssistantRun }> {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      await tx.select({ id: chatThreads.id }).from(chatThreads).where(eq(chatThreads.id, input.threadId)).limit(1).for('update')
      const [running] = await tx.select({ id: chatAssistantRuns.id }).from(chatAssistantRuns)
        .where(and(eq(chatAssistantRuns.threadId, input.threadId), inArray(chatAssistantRuns.status, ['running', 'queued'] as const))).limit(1)
      if (running) throw new HttpError(409, 'FREE_CHAT_RUN_IN_PROGRESS', { fallbackMessage: 'Wait for the current reply to finish.', messageKey: 'api_error_free_chat_run_in_progress' })
      const [assistant] = await tx.select().from(chatMessages)
        .where(and(eq(chatMessages.id, input.assistantMessageId), eq(chatMessages.threadId, input.threadId), eq(chatMessages.accountId, input.accountId))).for('update')
      if (!assistant || assistant.role !== 'assistant') throw new HttpError(404, 'CHAT_MESSAGE_NOT_FOUND', { fallbackMessage: 'Message not found.', messageKey: 'api_error_chat_message_not_found' })
      const [previousRun] = await tx.select().from(chatAssistantRuns).where(eq(chatAssistantRuns.assistantMessageId, assistant.id))
        .orderBy(desc(chatAssistantRuns.createdAt)).limit(1)
      if (!previousRun) throw new HttpError(409, 'CHAT_ASSISTANT_MESSAGE_NOT_RETRYABLE', { fallbackMessage: 'This answer cannot be regenerated.', messageKey: 'api_error_chat_assistant_message_not_retryable' })
      let userMessage: ChatMessage | undefined
      let pairedUserVersion = assistant.pairedUserVersion ?? 1
      if (input.editUser) {
        const [user] = await tx.select().from(chatMessages)
          .where(and(eq(chatMessages.id, input.editUser.messageId), eq(chatMessages.threadId, input.threadId))).for('update')
        if (!user || user.role !== 'user' || user.orderIndex >= assistant.orderIndex) throw new HttpError(404, 'CHAT_MESSAGE_NOT_FOUND', { fallbackMessage: 'Message not found.', messageKey: 'api_error_chat_message_not_found' })
        await this.archiveCurrentVersion(tx, user, undefined, input.keepVersions)
        const version = user.versionCount + 1
        await tx.delete(chatMessageAttachments).where(eq(chatMessageAttachments.messageId, user.id))
        await tx.delete(chatMessageParts).where(eq(chatMessageParts.messageId, user.id))
        const parts = await this.insertParts(tx, user.id, input.editUser.parts)
        const [updated] = await tx.update(chatMessages).set({ versionCount: version, selectedVersion: version, updatedAt: timestamp,
          ...digestMessageParts(input.editUser.parts, input.editUser.extraTokens) }).where(eq(chatMessages.id, user.id)).returning()
        userMessage = chatMessageFromRows(updated!, parts)
        pairedUserVersion = version
      }
      await this.archiveCurrentVersion(tx, assistant, previousRun.model ?? undefined, input.keepVersions)
      const version = assistant.versionCount + 1
      await tx.delete(chatMessageAttachments).where(eq(chatMessageAttachments.messageId, assistant.id))
      await tx.delete(chatMessageParts).where(eq(chatMessageParts.messageId, assistant.id))
      const parts = await this.insertParts(tx, assistant.id, [{ type: 'text', text: '' }])
      const [message] = await tx.update(chatMessages).set({ status: 'streaming', versionCount: version, selectedVersion: version,
        pairedUserVersion, preview: '', tokenEstimate: 0, updatedAt: timestamp }).where(eq(chatMessages.id, assistant.id)).returning()
      const [run] = await tx.insert(chatAssistantRuns).values({
        id: input.runId, accountId: input.accountId, threadId: input.threadId, userId: input.userId,
        userMessageId: previousRun.userMessageId, assistantMessageId: assistant.id, attemptCount: 0,
        chainKey: previousRun.chainKey, credentialSource: previousRun.credentialSource, credentialVersionId: previousRun.credentialVersionId,
        budgetDelegation: previousRun.budgetDelegation,
        runIntent: previousRun.runIntent, callerContext: previousRun.callerContext, locale: input.locale ?? previousRun.locale, model: input.model ?? null,
        maxAttempts: input.maxAttempts, status: 'queued', createdAt: timestamp, updatedAt: timestamp,
      }).returning()
      await tx.update(chatThreads).set({ lastMessageAt: timestamp, updatedAt: timestamp }).where(eq(chatThreads.id, input.threadId))
      return { ...(userMessage ? { userMessage } : {}), message: chatMessageFromRows(message!, parts), run: chatAssistantRunFromRow(run!) }
    })
  }

  async selectMessageVersion(input: { accountId: string; threadId: string; messageId: string; version: number; timestamp: string }): Promise<ChatMessage[]> {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      await tx.select({ id: chatThreads.id }).from(chatThreads).where(eq(chatThreads.id, input.threadId)).limit(1).for('update')
      const [busy] = await tx.select({ id: chatAssistantRuns.id }).from(chatAssistantRuns)
        .where(and(eq(chatAssistantRuns.threadId, input.threadId), inArray(chatAssistantRuns.status, ['running', 'queued'] as const))).limit(1)
      if (busy) throw new HttpError(409, 'FREE_CHAT_RUN_IN_PROGRESS', { fallbackMessage: 'Wait for the current reply to finish.', messageKey: 'api_error_free_chat_run_in_progress' })
      const [message] = await tx.select().from(chatMessages)
        .where(and(eq(chatMessages.id, input.messageId), eq(chatMessages.threadId, input.threadId), eq(chatMessages.accountId, input.accountId))).for('update')
      if (!message) throw new HttpError(404, 'CHAT_MESSAGE_NOT_FOUND', { fallbackMessage: 'Message not found.', messageKey: 'api_error_chat_message_not_found' })
      const changed = [await this.switchVersion(tx, message, input.version, timestamp)]
      if (message.role === 'user') {
        // The answer follows the question: show the newest answer given to this version of it.
        const [assistant] = await tx.select().from(chatMessages).where(and(eq(chatMessages.threadId, input.threadId),
          eq(chatMessages.orderIndex, message.orderIndex + 1), eq(chatMessages.role, 'assistant'))).for('update')
        if (assistant) {
          const candidates = await tx.select({ version: chatMessageVersions.version }).from(chatMessageVersions)
            .where(and(eq(chatMessageVersions.messageId, assistant.id), eq(chatMessageVersions.pairedUserVersion, input.version)))
            .orderBy(desc(chatMessageVersions.version)).limit(1)
          const target = (assistant.pairedUserVersion ?? 1) === input.version ? assistant.selectedVersion : candidates[0]?.version
          if (target && target !== assistant.selectedVersion) changed.push(await this.switchVersion(tx, assistant, target, timestamp))
        }
      }
      return changed
    })
  }

  async listMessageVersions(input: { accountId: string; threadId: string; messageId: string }) {
    const [message] = await this.db.select().from(chatMessages)
      .where(and(eq(chatMessages.id, input.messageId), eq(chatMessages.threadId, input.threadId), eq(chatMessages.accountId, input.accountId)))
    if (!message) return []
    const rows = await this.db.select().from(chatMessageVersions).where(eq(chatMessageVersions.messageId, message.id)).orderBy(asc(chatMessageVersions.version))
    const current = await this.partsForMessages([message.id])
    const versions = rows.filter(row => row.version !== message.selectedVersion).map(row => ({
      version: row.version, status: row.status, parts: row.parts, createdAt: toIso(row.createdAt),
      ...(row.pairedUserVersion ? { pairedUserVersion: row.pairedUserVersion } : {}), ...(row.model ? { model: row.model } : {}),
    }))
    versions.push({ version: message.selectedVersion, status: message.status, parts: (current.get(message.id) ?? []).map(part => part.content),
      createdAt: toIso(message.updatedAt), ...(message.pairedUserVersion ? { pairedUserVersion: message.pairedUserVersion } : {}) })
    return versions.sort((left, right) => left.version - right.version)
  }

  async pruneRunSteps(input: { purpose: ChatThreadPurpose; before: string; limit: number }): Promise<number> {
    // Bounded per call; a run still in progress keeps its steps whatever their age.
    const rows = await this.db.execute<{ id: string }>(sql`
      delete from chat_run_steps where id in (
        select s.id from chat_run_steps s
        join chat_threads t on t.id = s.thread_id and t.purpose = ${input.purpose}
        join chat_assistant_runs r on r.id = s.run_id and r.status in ('succeeded', 'failed', 'cancelled')
        where s.created_at < ${input.before}::timestamptz
        limit ${input.limit}
      ) returning id`)
    return rows.length
  }

  async listQueuedThreadIdsForAccount(input: { accountId: string; chainKeys: readonly ChainKey[]; limit: number }): Promise<string[]> {
    const rows = await this.db.selectDistinct({ threadId: chatAssistantRuns.threadId }).from(chatAssistantRuns)
      .where(and(eq(chatAssistantRuns.accountId, input.accountId), eq(chatAssistantRuns.status, 'queued' as const), inArray(chatAssistantRuns.chainKey, [...input.chainKeys])))
      .limit(input.limit)
    return rows.map(row => row.threadId)
  }

  /** Keep the current parts as a stored version, then trim the oldest beyond the limit. */
  private async archiveCurrentVersion(tx: MinaDbTransaction, message: ChatMessageRow, model: string | undefined, keep: number): Promise<void> {
    const parts = await tx.select().from(chatMessageParts).where(eq(chatMessageParts.messageId, message.id)).orderBy(asc(chatMessageParts.orderIndex))
    await tx.insert(chatMessageVersions).values({ messageId: message.id, version: message.selectedVersion, accountId: message.accountId,
      parts: parts.map(part => part.content), status: message.status, pairedUserVersion: message.pairedUserVersion, model: model ?? null,
      tokenEstimate: message.tokenEstimate }).onConflictDoUpdate({ target: [chatMessageVersions.messageId, chatMessageVersions.version],
      set: { parts: parts.map(part => part.content), status: message.status, tokenEstimate: message.tokenEstimate } })
    if (Number.isFinite(keep)) await tx.delete(chatMessageVersions).where(and(eq(chatMessageVersions.messageId, message.id),
      lte(chatMessageVersions.version, message.versionCount + 1 - keep)))
  }

  private async switchVersion(tx: MinaDbTransaction, message: ChatMessageRow, version: number, timestamp: Date): Promise<ChatMessage> {
    if (version === message.selectedVersion) {
      const parts = await tx.select().from(chatMessageParts).where(eq(chatMessageParts.messageId, message.id))
      return chatMessageFromRows(message, parts)
    }
    const [target] = await tx.select().from(chatMessageVersions).where(and(eq(chatMessageVersions.messageId, message.id), eq(chatMessageVersions.version, version)))
    if (!target) throw new HttpError(404, 'CHAT_MESSAGE_VERSION_NOT_FOUND', { fallbackMessage: 'That version no longer exists.', messageKey: 'api_error_chat_message_version_not_found' })
    await this.archiveCurrentVersion(tx, message, undefined, Number.POSITIVE_INFINITY)
    await tx.delete(chatMessageAttachments).where(eq(chatMessageAttachments.messageId, message.id))
    await tx.delete(chatMessageParts).where(eq(chatMessageParts.messageId, message.id))
    const parts = await this.insertParts(tx, message.id, target.parts)
    const [updated] = await tx.update(chatMessages).set({ selectedVersion: version, status: target.status, pairedUserVersion: target.pairedUserVersion,
      ...digestMessageParts(target.parts), tokenEstimate: target.tokenEstimate, updatedAt: timestamp }).where(eq(chatMessages.id, message.id)).returning()
    return chatMessageFromRows(updated!, parts)
  }

  private async insertParts(tx: MinaDbTransaction, messageId: string, input: ChatMessagePart[]): Promise<ChatMessagePartRow[]> {
    const parts = await tx.insert(chatMessageParts).values(input.map((part, index) => ({
      content: part, id: `chat_part_${crypto.randomUUID()}`, messageId, orderIndex: index, type: part.type,
    }))).returning()
    const attachments = parts.flatMap((part, index) => {
      const content = input[index]
      return content?.type === 'image' || content?.type === 'file'
        ? [{ id: `chat_attachment_${crypto.randomUUID()}`, mediaObjectId: content.mediaObjectId, messageId, partId: part.id }] : []
    })
    if (attachments.length > 0) await tx.insert(chatMessageAttachments).values(attachments)
    return parts
  }

  private async findMessageRow(threadId: string, messageId: string): Promise<ChatMessageRow | undefined> {
    const [message] = await this.db.select()
      .from(chatMessages)
      .where(and(eq(chatMessages.threadId, threadId), eq(chatMessages.id, messageId)))
      .limit(1)
    return message
  }

  private async partsForMessages(messageIds: string[]): Promise<Map<string, ChatMessagePartRow[]>> {
    if (messageIds.length === 0) {
      return new Map()
    }
    const rows = await this.db.select()
      .from(chatMessageParts)
      .where(inArray(chatMessageParts.messageId, messageIds))
      .orderBy(asc(chatMessageParts.messageId), asc(chatMessageParts.orderIndex))
    const grouped = new Map<string, ChatMessagePartRow[]>()
    for (const row of rows) {
      const current = grouped.get(row.messageId) ?? []
      current.push(row)
      grouped.set(row.messageId, current)
    }
    return grouped
  }

  private async runStepsForMessages(messageIds: string[]): Promise<Map<string, ChatRunStepRow[]>> {
    if (messageIds.length === 0) {
      return new Map()
    }
    const rows = await this.db.select()
      .from(chatRunSteps)
      .where(inArray(chatRunSteps.messageId, messageIds))
      .orderBy(asc(chatRunSteps.messageId), asc(chatRunSteps.sequence), asc(chatRunSteps.stepId))
    const grouped = new Map<string, ChatRunStepRow[]>()
    for (const row of rows) {
      const current = grouped.get(row.messageId) ?? []
      current.push(row)
      grouped.set(row.messageId, current)
    }
    return grouped
  }
}

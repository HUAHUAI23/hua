import type { SeriesRepository } from '../../../modules/series/series.repository'
import { HttpError } from '../../../lib/http/http-error'
import type { MinaDbTransaction } from '../../../db/client'

import type { ChatDocumentPart, ChatMessage, ChatRunStepSnapshot, ChatRunTimeline, ChatThread } from '@mina/contracts/modules/chat'

import { SupersededAssistantRunError } from '../../../modules/chat/superseded-assistant-run'
import { interruptedAssistantRecovery, isUnsafeQueuedAssistantRetry } from '../../../modules/chat/assistant-run-recovery'
import type {
  ChatAssistantRun,
  ChatRepository,
  ClaimNextChatAssistantRunInput,
  CompleteChatAssistantMessageInput,
  CompleteChatAssistantRunInput,
  CreateChatMessageRecordInput,
  CreateChatMessageWithAssistantRunInput,
  CreateChatMessageWithAssistantRunResult,
  CreateChatThreadRecordInput,
  ListChatAssistantContextInput,
  ListChatMessagesInput,
  ListChatMessagesResult,
  ListChatThreadsInput,
  ListChatThreadsResult,
  ListPendingChatAssistantRunThreadsInput,
  RecordChatRunStepInput,
  RequeueStaleChatAssistantRunsInput,
  ChatMessageVersionRecord,
  RequeueAssistantVersionInput,
  RetryAssistantMessageInput,
  RetryChatAssistantRunInput,
  UpdateChatThreadModelInput,
  UpdateChatThreadTitleInput,
} from '../../../modules/chat/chat.repository'
import { clone } from '../shared/clone'

const cursorSeparator = '|'

const cursorFromThread = (thread: Pick<ChatThread, 'id' | 'updatedAt'>): string =>
  `${thread.updatedAt}${cursorSeparator}${thread.id}`

const parseCursor = (cursor: string): { id?: string; updatedAt: string } | undefined => {
  const [updatedAt, ...idParts] = cursor.split(cursorSeparator)
  if (!updatedAt || !Number.isFinite(new Date(updatedAt).getTime())) {
    return undefined
  }
  const id = idParts.join(cursorSeparator)
  return id ? { id, updatedAt } : { updatedAt }
}

export class FakeChatRepository implements ChatRepository {
  async saveGeneratedAssistantResponse(input: Parameters<ChatRepository['saveGeneratedAssistantResponse']>[0]): Promise<void> {
    this.assertAttempt(input.runId, input.attempt)
    const run = this.#runs.get(input.runId)!
    if (run.accountId !== input.accountId) throw new SupersededAssistantRunError(input.runId)
    run.generatedResponse = clone(input.response)
  }
  constructor(private readonly series?: SeriesRepository) {}
  async cancelAssistantRun(input: { accountId: string; threadId: string; messageId: string; timestamp: string }): Promise<ChatAssistantRun | undefined> {
    const run = [...this.#runs.values()].find((run) => run.accountId === input.accountId && run.threadId === input.threadId
      && run.assistantMessageId === input.messageId && (run.status === 'queued' || run.status === 'running'))
    if (!run) return undefined
    const updated: ChatAssistantRun = { ...run, status: 'cancelled', finishedAt: input.timestamp, updatedAt: input.timestamp,
      errorCode: 'CHAT_RUN_CANCELLED', errorMessageKey: 'chat_error_run_cancelled' }
    delete updated.nextRetryAt
    this.#runs.set(run.id, updated)
    const message = this.#messages.get(run.assistantMessageId)
    if (message) this.#messages.set(message.id, { ...message, status: 'failed', updatedAt: input.timestamp,
      parts: [{ type: 'error', code: 'CHAT_RUN_CANCELLED', message: 'Operation cancelled. Saved work is available.', messageKey: 'chat_error_run_cancelled', retryable: false }] })
    for (const [key, step] of this.#runSteps) if (step.runId === run.id && step.state === 'running') {
      this.#runSteps.set(key, { ...step, state: 'failed', finishedAt: input.timestamp, updatedAt: input.timestamp })
    }
    return clone(updated)
  }

  async listProjectBatchRuns(accountId: string, projectId: string): Promise<ChatAssistantRun[]> {
    const byBatch = new Map<string, ChatAssistantRun>()
    for (const run of this.#runs.values()) if (run.accountId === accountId && this.#threads.get(run.threadId)?.projectId === projectId && run.documentTarget?.batchId) {
      byBatch.set(run.documentTarget.batchId, run)
    }
    return clone([...byBatch.values()])
  }

  async findAssistantRun(input: { accountId: string; runId?: string; messageId?: string; userMessageId?: string }) {
    const run = [...this.#runs.values()].filter(item => item.accountId === input.accountId
      && (!input.runId || item.id === input.runId) && (!input.messageId || item.assistantMessageId === input.messageId)
      && (!input.userMessageId || item.userMessageId === input.userMessageId))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id))[0]
    return run ? clone(run) : undefined
  }

  async heartbeatAssistantRun(input: { runId: string; attempt: number; timestamp: string }): Promise<boolean> {
    const run = this.#runs.get(input.runId)
    if (!run || run.status !== 'running' || run.attemptCount !== input.attempt) return false
    this.#runs.set(run.id, { ...run, updatedAt: input.timestamp })
    return true
  }

  private assertAttempt(runId: string, attempt?: number) {
    const run = this.#runs.get(runId)
    if (attempt !== undefined && (!run || run.status !== 'running' || run.attemptCount !== attempt)) {
      throw new SupersededAssistantRunError(runId)
    }
  }
  readonly #messages = new Map<string, ChatMessage>()
  readonly #runs = new Map<string, ChatAssistantRun>()
  readonly #runSteps = new Map<string, ChatRunStepSnapshot & {
    lastEventSequence: number
    messageId: string
    runId: string
    threadId: string
    updatedAt: string
  }>()
  readonly #threads = new Map<string, ChatThread>()

  async createThread(input: CreateChatThreadRecordInput): Promise<ChatThread> {
    const thread: ChatThread = {
      accountId: input.accountId,
      createdAt: input.timestamp,
      id: input.id,
      ...(input.title ? { title: input.title } : {}),
      status: 'active',
      updatedAt: input.timestamp,
      ...(input.workflowId ? { workflowId: input.workflowId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.nodeId ? { nodeId: input.nodeId } : {}),
      ...(input.purpose ? { purpose: input.purpose } : {}),
    }
    this.#threads.set(thread.id, thread)
    return clone(thread)
  }

  async ensureThread(input: CreateChatThreadRecordInput): Promise<ChatThread> {
    const existing = [...this.#threads.values()]
      .filter((thread) =>
        thread.accountId === input.accountId &&
        thread.status === 'active' &&
        thread.workflowId === input.workflowId &&
        thread.projectId === input.projectId &&
        thread.purpose === input.purpose &&
        thread.nodeId === input.nodeId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id))[0]
    return existing ? clone(existing) : this.createThread(input)
  }

  async createMessage(input: CreateChatMessageRecordInput): Promise<ChatMessage> {
    const message: ChatMessage = {
      accountId: input.accountId,
      ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
      createdAt: input.timestamp,
      id: input.id,
      orderIndex: this.nextMessageOrderIndex(input.threadId),
      parts: clone(input.parts),
      role: input.role ?? 'user',
      status: input.status ?? 'sent',
      threadId: input.threadId,
      updatedAt: input.timestamp,
    }
    this.#messages.set(message.id, message)
    const thread = this.#threads.get(input.threadId)
    if (thread) {
      this.#threads.set(thread.id, {
        ...thread,
        lastMessageAt: input.timestamp,
        updatedAt: input.timestamp,
      })
    }
    return this.cloneMessage(message)
  }

  async createMessageWithAssistantRun(
    input: CreateChatMessageWithAssistantRunInput,
  ): Promise<CreateChatMessageWithAssistantRunResult> {
    if (input.studioOperation && this.series) {
      const gate = input.studioOperation
      const op = await this.series.findStudioOperation(input.accountId, gate.id)
      if (!op) throw new Error('Operation not found')
      return this.series.withStudioWrite({ accountId: input.accountId, projectId: op.projectId }, async series => {
        const current = await series.findStudioOperation(input.accountId, gate.id)
        if (!current || current.revision !== gate.revision || (!['queued', 'running'].includes(current.state) && !(current.state === 'paused' && current.items[gate.itemIndex]?.phase === 'breakdown'))
          || !current.leaseUntil || current.leaseUntil <= input.timestamp) throw new HttpError(409, 'STUDIO_OPERATION_SUPERSEDED', { fallbackMessage: 'Operation superseded.' })
        const { studioOperation: _gate, ...plain } = input
        const result = await this.createMessageWithAssistantRun(plain)
        const item = current.items[gate.itemIndex]!
        item.batchId = gate.batchId; item.runId = result.assistantRun.id; item.messageId = result.assistantMessage.id; item.state = 'running'
        if (gate.phase) item.phase = gate.phase
        if (current.state !== 'paused') current.state = 'running'; current.updatedAt = input.timestamp
        await series.saveStudioOperation(current, current.revision)
        return result
      })
    }
    const userOrderIndex = this.nextMessageOrderIndex(input.threadId)
    const assistantOrderIndex = userOrderIndex + 1
    const userMessage: ChatMessage = {
      accountId: input.accountId,
      ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
      createdAt: input.timestamp,
      id: input.userMessageId,
      orderIndex: userOrderIndex,
      parts: clone(input.parts),
      role: input.triggerRole ?? 'user',
      status: 'sent',
      threadId: input.threadId,
      updatedAt: input.timestamp,
      ...(input.laneId ? { laneId: input.laneId } : {}),
    }
    const assistantMessage: ChatMessage = {
      accountId: input.accountId,
      createdAt: input.timestamp,
      id: input.assistantMessageId,
      orderIndex: assistantOrderIndex,
      ...(input.laneId ? { laneId: input.laneId } : {}),
      parts: clone(input.assistantParts ?? [{ type: 'text', text: '' }]),
      role: 'assistant',
      status: 'streaming',
      threadId: input.threadId,
      updatedAt: input.timestamp,
    }
    const assistantRun: ChatAssistantRun = {
      accountId: input.accountId,
      assistantMessageId: input.assistantMessageId,
      attemptCount: 0,
      ...(input.chainKey ? { chainKey: input.chainKey } : {}),
      credentialSource: input.credentialSource ?? 'system',
      ...(input.credentialVersionId ? { credentialVersionId: input.credentialVersionId } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.runIntent ? { runIntent: input.runIntent } : {}),
      createdAt: input.timestamp,
      ...(input.documentTarget ? { documentTarget: input.documentTarget } : {}),
      ...(input.formTarget ? { formTarget: input.formTarget } : {}),
      ...(input.locale ? { locale: input.locale } : {}),
      id: input.assistantRunId,
      maxAttempts: input.maxAttempts,
      status: 'queued',
      threadId: input.threadId,
      updatedAt: input.timestamp,
      userId: input.userId,
      userMessageId: input.userMessageId,
    }
    this.#messages.set(userMessage.id, userMessage)
    this.#messages.set(assistantMessage.id, assistantMessage)
    this.#runs.set(assistantRun.id, assistantRun)
    const thread = this.#threads.get(input.threadId)
    if (thread) {
      this.#threads.set(thread.id, {
        ...thread,
        lastMessageAt: input.timestamp,
        updatedAt: input.timestamp,
      })
    }
    const created: CreateChatMessageWithAssistantRunResult = {
      assistantMessage: this.cloneMessage(assistantMessage),
      assistantRun: clone(assistantRun),
      userMessage: this.cloneMessage(userMessage),
    }
    await input.afterWrite?.({} as MinaDbTransaction, created)
    return created
  }

  async claimNextAssistantRun(input: ClaimNextChatAssistantRunInput): Promise<ChatAssistantRun | undefined> {
    const running = [...this.#runs.values()].find(
      (run) => run.threadId === input.threadId && run.status === 'running',
    )
    if (running) {
      return undefined
    }
    for (let examined = 0; examined < 50; examined += 1) {
      const queued = [...this.#runs.values()]
        .filter((run) =>
          run.threadId === input.threadId &&
          run.status === 'queued' &&
          (!run.nextRetryAt || new Date(run.nextRetryAt) <= new Date(input.timestamp))
        )
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))[0]
      if (!queued) {
        return undefined
      }
      if (isUnsafeQueuedAssistantRetry(queued)) {
        this.recoverInterruptedRun(queued, input.timestamp)
        continue
      }
      const claimed: ChatAssistantRun = {
        ...queued,
        attemptCount: queued.attemptCount + 1,
        ...(input.timeoutMs !== undefined ? { deadlineAt: queued.deadlineAt ?? new Date(Date.parse(input.timestamp) + input.timeoutMs).toISOString() } : {}),
        startedAt: input.timestamp,
        status: 'running',
        updatedAt: input.timestamp,
      }
      this.clearRunTransientFields(claimed)
      this.#runs.set(claimed.id, claimed)
      return clone(claimed)
    }
    return undefined
  }

  async completeAssistantRun(input: CompleteChatAssistantRunInput): Promise<ChatAssistantRun> {
    this.assertAttempt(input.id, input.attempt)
    const existing = this.#runs.get(input.id)
    if (!existing || existing.threadId !== input.threadId) {
      throw new Error('Failed to complete assistant run.')
    }
    const updated: ChatAssistantRun = {
      ...existing,
      finishedAt: input.timestamp,
      status: input.status,
      updatedAt: input.timestamp,
    }
    this.clearRunErrorFields(updated)
    if (input.errorCode) {
      updated.errorCode = input.errorCode
    }
    if (input.errorDebugMessage) {
      updated.errorDebugMessage = input.errorDebugMessage
    }
    if (input.errorMessageKey) {
      updated.errorMessageKey = input.errorMessageKey
    }
    if (input.errorParams) {
      updated.errorParams = input.errorParams
    }
    this.#runs.set(updated.id, updated)
    for (const [key, step] of this.#runSteps) if (step.runId === updated.id && step.state === 'running') {
      this.#runSteps.set(key, { ...step, state: updated.status === 'succeeded' ? 'complete' : 'failed', finishedAt: input.timestamp, updatedAt: input.timestamp })
    }
    const message = this.#messages.get(updated.assistantMessageId)
    if (message) this.#messages.set(message.id, { ...message, status: updated.status === 'queued' ? 'retrying' : updated.status === 'succeeded' ? 'sent' : 'failed', updatedAt: input.timestamp })
    return clone(updated)
  }

  async completeAssistantMessage(
    input: CompleteChatAssistantMessageInput,
  ): Promise<{ message: ChatMessage; run: ChatAssistantRun }> {
    this.assertAttempt(input.assistantRunId, input.attempt)
    const existingMessage = this.#messages.get(input.id)
    if (!existingMessage || existingMessage.threadId !== input.threadId || existingMessage.role !== 'assistant') {
      throw new Error('Failed to complete assistant message.')
    }
    const existingRun = this.#runs.get(input.assistantRunId)
    if (
      !existingRun ||
      existingRun.threadId !== input.threadId ||
      existingRun.assistantMessageId !== input.id
    ) {
      throw new Error('Failed to complete assistant run.')
    }
    if (existingRun.status !== 'running') {
      throw new SupersededAssistantRunError(input.assistantRunId)
    }

    const updatedMessage: ChatMessage = {
      ...existingMessage,
      parts: clone(input.parts),
      status: input.status,
      updatedAt: input.timestamp,
    }
    const updatedRun: ChatAssistantRun = {
      ...existingRun,
      finishedAt: input.timestamp,
      status: input.status === 'failed' ? 'failed' : 'succeeded',
      updatedAt: input.timestamp,
    }
    this.clearRunErrorFields(updatedRun)
    delete updatedRun.nextRetryAt
    this.#messages.set(updatedMessage.id, updatedMessage)
    this.#runs.set(updatedRun.id, updatedRun)
    const thread = this.#threads.get(input.threadId)
    if (thread) {
      this.#threads.set(thread.id, {
        ...thread,
        lastMessageAt: input.timestamp,
        updatedAt: input.timestamp,
      })
    }
    const completed = {
      message: this.cloneMessage(updatedMessage),
      run: clone(updatedRun),
    }
    // The fake has no transaction; settlement hooks receive an empty stand-in.
    await input.afterWrite?.({} as never, completed)
    return completed
  }

  async updateMessage(input: {
    ownership?: { runId: string; attempt: number }
    id: string
    parts: ChatMessage['parts']
    status: ChatMessage['status']
    threadId: string
    timestamp: string
  }): Promise<ChatMessage> {
    if (input.ownership) this.assertAttempt(input.ownership.runId, input.ownership.attempt)
    const existing = this.#messages.get(input.id)
    if (!existing || existing.threadId !== input.threadId) {
      throw new Error('Failed to update chat message.')
    }
    const updated: ChatMessage = {
      ...existing,
      parts: clone(input.parts),
      status: input.status,
      updatedAt: input.timestamp,
    }
    this.#messages.set(updated.id, updated)
    const thread = this.#threads.get(input.threadId)
    if (thread) {
      this.#threads.set(thread.id, {
        ...thread,
        lastMessageAt: input.timestamp,
        updatedAt: input.timestamp,
      })
    }
    return this.cloneMessage(updated)
  }

  async findMessageByClientId(threadId: string, clientMessageId: string): Promise<ChatMessage | undefined> {
    const message = [...this.#messages.values()].find(
      (item) => item.threadId === threadId && item.clientMessageId === clientMessageId,
    )
    return message ? this.cloneMessage(message) : undefined
  }

  async findMessageById(input: { messageId: string; threadId: string }): Promise<ChatMessage | undefined> {
    const message = this.#messages.get(input.messageId)
    return message?.threadId === input.threadId ? this.cloneMessage(message) : undefined
  }

  async updateThreadTitle(input: UpdateChatThreadTitleInput): Promise<ChatThread> {
    const thread = this.#threads.get(input.threadId)
    if (!thread || thread.accountId !== input.accountId) {
      throw new Error('Failed to update chat thread.')
    }
    const updated: ChatThread = { ...thread, title: input.title, updatedAt: input.timestamp }
    this.#threads.set(updated.id, updated)
    return clone(updated)
  }

  async updateThreadModel(input: UpdateChatThreadModelInput): Promise<ChatThread> {
    const thread = this.#threads.get(input.threadId)
    if (!thread || thread.accountId !== input.accountId) {
      throw new Error('Failed to update chat thread.')
    }
    const { model: _previous, ...rest } = thread
    const updated: ChatThread = { ...rest, ...(input.model ? { model: input.model } : {}), updatedAt: input.timestamp }
    this.#threads.set(updated.id, updated)
    return clone(updated)
  }

  async findThreadById(accountId: string, threadId: string): Promise<ChatThread | undefined> {
    const thread = this.#threads.get(threadId)
    return thread?.accountId === accountId ? clone(thread) : undefined
  }

  async findThreadByIdUnscoped(threadId: string): Promise<ChatThread | undefined> {
    const thread = this.#threads.get(threadId)
    return thread ? clone(thread) : undefined
  }

  async findLatestSplitRules(input: { accountId: string; threadId: string; beforeOrder?: number }) {
    const message = [...this.#messages.values()].filter(message => message.accountId === input.accountId && message.threadId === input.threadId && message.role === 'assistant' && message.status === 'sent'
      && (input.beforeOrder === undefined || message.orderIndex < input.beforeOrder) && message.parts.some(part => part.type === 'split_rules'))
      .sort((a, b) => b.orderIndex - a.orderIndex)[0]
    return message ? this.cloneMessage(message) : undefined
  }

  async listMessages(input: ListChatMessagesInput): Promise<ListChatMessagesResult> {
    const all = [...this.#messages.values()]
      .filter((message) => message.threadId === input.threadId)
      .sort((left, right) => left.orderIndex - right.orderIndex)
    const cursor = input.cursor ? all.find((message) => message.id === input.cursor) : undefined
    const eligible = cursor
      ? all.filter((message) => message.orderIndex < cursor.orderIndex)
      : all
    const items = eligible.slice(Math.max(0, eligible.length - input.limit))
    return {
      items: items.map((message) => this.cloneMessage(message)),
      ...(eligible.length > items.length && items[0] ? { nextCursor: items[0].id } : {}),
    }
  }

  async listPendingAssistantRunThreadIds(input: ListPendingChatAssistantRunThreadsInput): Promise<string[]> {
    const seen = new Set<string>()
    const threadIds: string[] = []
    for (const run of [...this.#runs.values()]
      .filter((item) =>
        item.status === 'queued' &&
        (!item.nextRetryAt || new Date(item.nextRetryAt) <= new Date(input.timestamp))
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))) {
      if (seen.has(run.threadId)) {
        continue
      }
      seen.add(run.threadId)
      threadIds.push(run.threadId)
      if (threadIds.length >= input.limit) {
        break
      }
    }
    return threadIds
  }

  async listAssistantContext(input: ListChatAssistantContextInput): Promise<ChatMessage[]> {
    const boundary = this.#messages.get(input.assistantMessageId)
    if (!boundary || boundary.threadId !== input.threadId) {
      return []
    }
    return [...this.#messages.values()]
      .filter((message) => message.threadId === input.threadId && message.orderIndex < boundary.orderIndex)
      .sort((left, right) => left.orderIndex - right.orderIndex)
      .slice(-input.limit)
      .map((message) => this.cloneMessage(message))
  }

  async findFirstProjectScriptBatch(input: { accountId: string; projectId: string }) {
    const candidates = [...this.#threads.values()]
      .filter((thread) => thread.accountId === input.accountId && thread.projectId === input.projectId && thread.purpose === 'series_script')
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
    for (const thread of candidates) {
      const messages = [...this.#messages.values()]
        .filter((message) => message.threadId === thread.id && message.role === 'assistant' && message.status === 'sent')
        .sort((left, right) => left.orderIndex - right.orderIndex)
      for (const message of messages) {
        for (const part of message.parts) {
          const batch = part.type === 'document' ? part.batch : undefined
          if (part.type === 'document' && batch?.index === 1) {
            const document: ChatDocumentPart = part
            return {
              content: document.text,
              label: batch.label,
              ...(document.outline ? { outline: document.outline } : {}),
            }
          }
        }
      }
    }
    return undefined
  }

  async listThreads(input: ListChatThreadsInput): Promise<ListChatThreadsResult> {
    const cursor = input.cursor ? parseCursor(input.cursor) : undefined
    const rows = [...this.#threads.values()]
      .filter((thread) => thread.accountId === input.accountId && thread.status === 'active')
      .filter((thread) => !input.workflowId || thread.workflowId === input.workflowId)
      .filter((thread) => !input.projectId || thread.projectId === input.projectId)
      .filter((thread) => !input.nodeId || thread.nodeId === input.nodeId)
      .filter((thread) => input.nodeId || input.purpose !== 'node_form' || !thread.nodeId)
      .filter((thread) => !input.purpose || thread.purpose === input.purpose)
      .filter((thread) => {
        if (!cursor) {
          return true
        }
        const byTime = thread.updatedAt.localeCompare(cursor.updatedAt)
        return cursor.id ? byTime < 0 || (byTime === 0 && thread.id < cursor.id) : byTime < 0
      })
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id))
    const page = rows.slice(0, input.limit)
    const last = page.at(-1)
    return {
      items: page.map(clone),
      ...(rows.length > input.limit && last ? { nextCursor: cursorFromThread(last) } : {}),
    }
  }

  async recordRunStep(input: RecordChatRunStepInput): Promise<void> {
    this.assertAttempt(input.runId, input.attempt)
    const key = `${input.runId}:${input.stepId}`
    const existing = this.#runSteps.get(key)
    if (existing && existing.lastEventSequence >= input.eventSequence) {
      return
    }
    const step: ChatRunStepSnapshot & {
      lastEventSequence: number
      messageId: string
      runId: string
      threadId: string
      updatedAt: string
    } = {
      ...(input.data ? { data: clone(input.data) } : existing?.data ? { data: clone(existing.data) } : {}),
      eventSequence: input.eventSequence,
      ...(input.state === 'running' ? {} : { finishedAt: input.timestamp }),
      kind: input.kind,
      lastEventSequence: input.eventSequence,
      messageId: input.messageId,
      ...(input.preview !== undefined ? { preview: input.preview } : existing?.preview !== undefined ? { preview: existing.preview } : {}),
      runId: input.runId,
      sequence: existing?.sequence ?? input.sequence,
      startedAt: existing?.startedAt ?? input.startedAt,
      state: input.state,
      stepId: input.stepId,
      threadId: input.threadId,
      updatedAt: input.timestamp,
    }
    this.#runSteps.set(key, step)
    // A step is the run's heartbeat; see requeueStaleAssistantRuns.
    const run = this.#runs.get(input.runId)
    if (run) {
      this.#runs.set(run.id, { ...run, updatedAt: run.updatedAt > input.timestamp ? run.updatedAt : input.timestamp })
    }
  }

  private recoverInterruptedRun(run: ChatAssistantRun, timestamp: string): void {
    const { retry, classification } = interruptedAssistantRecovery(run)
    const next: ChatAssistantRun = { ...run, status: retry ? 'queued' : 'failed', updatedAt: timestamp,
      errorCode: classification.code, errorMessageKey: classification.messageKey, errorDebugMessage: classification.debugMessage }
    delete next.errorParams
    if (retry) { delete next.deadlineAt; delete next.finishedAt }
    delete next.startedAt
    delete next.nextRetryAt
    if (!retry) next.finishedAt = timestamp
    this.#runs.set(run.id, next)
    const message = this.#messages.get(run.assistantMessageId)
    if (message) this.#messages.set(message.id, { ...message, status: retry ? 'retrying' : 'failed', updatedAt: timestamp,
      parts: [{ type: 'error', code: classification.code, message: classification.message,
        messageKey: classification.messageKey, retryable: true, retryState: retry ? 'retrying' : 'exhausted' }] })
    for (const [key, step] of this.#runSteps) if (step.runId === run.id && step.state === 'running') {
      this.#runSteps.set(key, { ...step, state: 'failed', finishedAt: timestamp, updatedAt: timestamp })
    }
  }

  async requeueStaleAssistantRuns(input: RequeueStaleChatAssistantRunsInput): Promise<string[]> {
    const staleBefore = Date.parse(input.staleBefore)
    const threadIds = new Set<string>()
    let processed = 0
    for (const run of [...this.#runs.values()].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id))) {
      const unsafeQueued = isUnsafeQueuedAssistantRetry(run)
      if (run.status !== 'running' && !unsafeQueued) continue
      const expired = run.deadlineAt !== undefined && Date.parse(run.deadlineAt) <= Date.parse(input.timestamp)
      if (!unsafeQueued && !expired && (!run.startedAt || Date.parse(run.startedAt) >= staleBefore || Date.parse(run.updatedAt) >= staleBefore)) continue
      if (processed++ >= (input.limit ?? 50)) break
      this.recoverInterruptedRun(run, input.timestamp)
      threadIds.add(run.threadId)
    }
    return [...threadIds]
  }

  async retryAssistantRun(input: RetryChatAssistantRunInput): Promise<ChatAssistantRun> {
    this.assertAttempt(input.id, input.attempt)
    const existing = this.#runs.get(input.id)
    if (!existing || existing.threadId !== input.threadId || existing.status !== 'running') {
      throw new Error('Failed to retry assistant run.')
    }
    const updated: ChatAssistantRun = {
      ...existing,
      nextRetryAt: input.nextRetryAt,
      status: 'queued',
      updatedAt: input.timestamp,
    }
    this.clearRunErrorFields(updated)
    delete updated.finishedAt
    delete updated.startedAt
    if (input.errorCode) {
      updated.errorCode = input.errorCode
    }
    if (input.errorDebugMessage) {
      updated.errorDebugMessage = input.errorDebugMessage
    }
    if (input.errorMessageKey) {
      updated.errorMessageKey = input.errorMessageKey
    }
    if (input.errorParams) {
      updated.errorParams = input.errorParams
    }
    this.#runs.set(updated.id, updated)
    for (const [key, step] of this.#runSteps) if (step.runId === updated.id && step.state === 'running') {
      this.#runSteps.set(key, { ...step, state: updated.status === 'succeeded' ? 'complete' : 'failed', finishedAt: input.timestamp, updatedAt: input.timestamp })
    }
    const message = this.#messages.get(updated.assistantMessageId)
    if (message) this.#messages.set(message.id, { ...message, status: updated.status === 'queued' ? 'retrying' : updated.status === 'succeeded' ? 'sent' : 'failed', updatedAt: input.timestamp })
    return clone(updated)
  }

  async retryAssistantMessage(
    input: RetryAssistantMessageInput,
  ): Promise<{ message: ChatMessage; run: ChatAssistantRun } | undefined> {
    const message = this.#messages.get(input.messageId)
    if (!message || message.threadId !== input.threadId || message.role !== 'assistant' || message.status !== 'failed') {
      return undefined
    }
    const retryable = message.parts.some((part) => part.type === 'error' && part.retryable === true)
    if (!retryable) {
      return undefined
    }
    const run = [...this.#runs.values()]
      .filter((item) =>
        item.threadId === input.threadId &&
        item.assistantMessageId === input.messageId &&
        item.status === 'failed'
      )
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id))[0]
    if (!run) {
      return undefined
    }
    const updatedMessage: ChatMessage = {
      ...message,
      parts: [{ type: 'text', text: '' }],
      status: 'streaming',
      updatedAt: input.timestamp,
    }
    const updatedRun: ChatAssistantRun = {
      ...run,
      maxAttempts: run.attemptCount + 3,
      ...(input.locale ? { locale: input.locale } : {}),
      status: 'queued',
      updatedAt: input.timestamp,
    }
    this.clearRunTransientFields(updatedRun)
    if (input.locale && run.locale !== input.locale) delete updatedRun.generatedResponse
    delete updatedRun.deadlineAt
    this.#messages.set(updatedMessage.id, updatedMessage)
    this.#runs.set(updatedRun.id, updatedRun)
    for (const [key, step] of this.#runSteps) {
      if (step.runId === updatedRun.id) {
        this.#runSteps.delete(key)
      }
    }
    const thread = this.#threads.get(input.threadId)
    if (thread) {
      this.#threads.set(thread.id, {
        ...thread,
        lastMessageAt: input.timestamp,
        updatedAt: input.timestamp,
      })
    }
    return {
      message: this.cloneMessage(updatedMessage),
      run: clone(updatedRun),
    }
  }

  readonly #versions = new Map<string, Map<number, ChatMessageVersionRecord>>()

  async requeueAssistantVersion(input: RequeueAssistantVersionInput) {
    if ([...this.#runs.values()].some(run => run.threadId === input.threadId && (run.status === 'queued' || run.status === 'running'))) {
      throw new HttpError(409, 'FREE_CHAT_RUN_IN_PROGRESS', { fallbackMessage: 'Wait for the current reply to finish.' })
    }
    const assistant = this.#messages.get(input.assistantMessageId)
    const previous = [...this.#runs.values()].filter(run => run.assistantMessageId === input.assistantMessageId).at(-1)
    if (!assistant || assistant.threadId !== input.threadId || !previous) throw new HttpError(404, 'CHAT_MESSAGE_NOT_FOUND', { fallbackMessage: 'Message not found.' })
    const keep = (message: ChatMessage) => {
      const versions = this.#versions.get(message.id) ?? new Map<number, ChatMessageVersionRecord>()
      versions.set(message.versions?.selected ?? 1, { version: message.versions?.selected ?? 1, status: message.status, parts: clone(message.parts), createdAt: message.updatedAt })
      this.#versions.set(message.id, versions)
      return (message.versions?.count ?? 1) + 1
    }
    let userMessage: ChatMessage | undefined
    if (input.editUser) {
      const user = this.#messages.get(input.editUser.messageId)
      if (!user) throw new HttpError(404, 'CHAT_MESSAGE_NOT_FOUND', { fallbackMessage: 'Message not found.' })
      const count = keep(user)
      userMessage = { ...user, parts: clone(input.editUser.parts), versions: { count, selected: count }, updatedAt: input.timestamp }
      this.#messages.set(user.id, userMessage)
    }
    const count = keep(assistant)
    const message: ChatMessage = { ...assistant, parts: [{ type: 'text', text: '' }], status: 'streaming', versions: { count, selected: count }, updatedAt: input.timestamp }
    this.#messages.set(message.id, message)
    const run: ChatAssistantRun = { ...previous, id: input.runId, attemptCount: 0, status: 'queued', maxAttempts: input.maxAttempts,
      createdAt: input.timestamp, updatedAt: input.timestamp, ...(input.model ? { model: input.model } : {}) }
    this.clearRunTransientFields(run)
    delete run.generatedResponse
    this.#runs.set(run.id, run)
    return { ...(userMessage ? { userMessage: this.cloneMessage(userMessage) } : {}), message: this.cloneMessage(message), run: clone(run) }
  }

  async selectMessageVersion(input: { accountId: string; threadId: string; messageId: string; version: number; timestamp: string }) {
    const message = this.#messages.get(input.messageId)
    const target = this.#versions.get(input.messageId)?.get(input.version)
    if (!message || !target) throw new HttpError(404, 'CHAT_MESSAGE_VERSION_NOT_FOUND', { fallbackMessage: 'That version no longer exists.' })
    const selected = message.versions?.selected ?? 1
    this.#versions.get(input.messageId)!.set(selected, { version: selected, status: message.status, parts: clone(message.parts), createdAt: message.updatedAt })
    const updated: ChatMessage = { ...message, parts: clone(target.parts), status: target.status, versions: { count: message.versions?.count ?? 1, selected: input.version }, updatedAt: input.timestamp }
    this.#messages.set(updated.id, updated)
    return [this.cloneMessage(updated)]
  }

  async listMessageVersions(input: { accountId: string; threadId: string; messageId: string }) {
    const message = this.#messages.get(input.messageId)
    if (!message) return []
    const stored = [...(this.#versions.get(input.messageId)?.values() ?? [])].filter(item => item.version !== (message.versions?.selected ?? 1))
    return clone([...stored, { version: message.versions?.selected ?? 1, status: message.status, parts: message.parts, createdAt: message.updatedAt }]
      .sort((left, right) => left.version - right.version))
  }

  async pruneRunSteps(): Promise<number> { return 0 }

  async listQueuedThreadIdsForAccount(input: { accountId: string; chainKeys: readonly string[]; limit: number }) {
    return [...new Set([...this.#runs.values()].filter(run => run.accountId === input.accountId && run.status === 'queued'
      && run.chainKey && input.chainKeys.includes(run.chainKey)).map(run => run.threadId))].slice(0, input.limit)
  }

  private nextMessageOrderIndex(threadId: string): number {
    const latest = [...this.#messages.values()]
      .filter((message) => message.threadId === threadId)
      .sort((left, right) => right.orderIndex - left.orderIndex)[0]
    return (latest?.orderIndex ?? -1) + 1
  }

  private cloneMessage(message: ChatMessage): ChatMessage {
    const timeline = this.timelineForMessage(message.id, message.threadId)
    const run = [...this.#runs.values()].filter(run => run.assistantMessageId === message.id
      && run.accountId === message.accountId && run.threadId === message.threadId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))[0]
    return clone({
      ...message,
      ...(timeline ? { runTimeline: timeline } : {}),
      ...(run ? { generation: { runId: run.id, attempt: Math.max(1, run.attemptCount + (run.status === 'queued' ? 1 : 0)) } } : {}),
    })
  }

  private timelineForMessage(messageId: string, threadId: string): ChatRunTimeline | undefined {
    const steps = [...this.#runSteps.values()]
      .filter((step) => step.messageId === messageId && step.threadId === threadId)
      .sort((left, right) => left.sequence - right.sequence || left.stepId.localeCompare(right.stepId))
    if (steps.length === 0 || !steps[0]) {
      return undefined
    }
    return clone({
      messageId,
      runId: steps[0].runId,
      steps: steps.map(({
        lastEventSequence: _lastEventSequence,
        messageId: _messageId,
        runId: _runId,
        threadId: _threadId,
        updatedAt: _updatedAt,
        ...step
      }) => step),
      threadId,
      updatedAt: steps.reduce((latest, step) => step.updatedAt > latest ? step.updatedAt : latest, steps[0].updatedAt),
    })
  }

  private clearRunErrorFields(run: ChatAssistantRun): void {
    delete run.errorCode
    delete run.errorDebugMessage
    delete run.errorMessageKey
    delete run.errorParams
  }

  private clearRunTransientFields(run: ChatAssistantRun): void {
    this.clearRunErrorFields(run)
    delete run.finishedAt
    delete run.nextRetryAt
  }
}

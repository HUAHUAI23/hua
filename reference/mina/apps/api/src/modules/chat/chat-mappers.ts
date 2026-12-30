import {
  ChatMessageSchema,
  ChatAssistantErrorCodeSchema,
  ChatRunStepSnapshotSchema,
  ChatRunTimelineSchema,
  ChatThreadSchema,
  type ChatMessage,
  type ChatMessagePart,
  type ChatRunStepSnapshot,
  type ChatRunTimeline,
  type ChatThread,
} from '@mina/contracts/modules/chat'

import type { chatMessages, chatMessageParts, chatRunSteps, chatThreads } from '../../db/schema'
import type { chatAssistantRuns } from '../../db/schema'
import type { ChatAssistantRun } from './chat.repository'

type ChatThreadRow = typeof chatThreads.$inferSelect
type ChatMessageRow = typeof chatMessages.$inferSelect
type ChatMessagePartRow = typeof chatMessageParts.$inferSelect
type ChatRunStepRow = typeof chatRunSteps.$inferSelect
type ChatAssistantRunRow = typeof chatAssistantRuns.$inferSelect

export const toIso = (value: Date): string => value.toISOString()

export const chatThreadFromRow = (row: ChatThreadRow): ChatThread =>
  ChatThreadSchema.parse({
    id: row.id,
    accountId: row.accountId,
    ...(row.workflowId ? { workflowId: row.workflowId } : {}),
    ...(row.projectId ? { projectId: row.projectId } : {}),
    ...(row.nodeId ? { nodeId: row.nodeId } : {}),
    ...(row.purpose ? { purpose: row.purpose } : {}),
    ...(row.title ? { title: row.title } : {}),
    ...(row.model ? { model: row.model } : {}),
    ...(row.marketTrialListingId ? { marketTrialListingId: row.marketTrialListingId } : {}),
    status: row.status,
    ...(row.lastMessageAt ? { lastMessageAt: toIso(row.lastMessageAt) } : {}),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  })

export const chatRunStepFromRow = (row: ChatRunStepRow): ChatRunStepSnapshot =>
  ChatRunStepSnapshotSchema.parse({
    ...(row.data ? { data: row.data } : {}),
    eventSequence: row.lastEventSequence,
    ...(row.finishedAt ? { finishedAt: toIso(row.finishedAt) } : {}),
    kind: row.kind,
    ...(row.preview ? { preview: row.preview } : {}),
    sequence: row.sequence,
    startedAt: toIso(row.startedAt),
    state: row.state,
    stepId: row.stepId,
  })

export const chatRunTimelineFromRows = (
  message: ChatMessageRow,
  rows: ChatRunStepRow[],
): ChatRunTimeline | undefined => {
  if (rows.length === 0) {
    return undefined
  }
  const orderedRows = [...rows].sort((left, right) => left.sequence - right.sequence || left.stepId.localeCompare(right.stepId))
  return ChatRunTimelineSchema.parse({
    messageId: message.id,
    runId: orderedRows[0]?.runId,
    steps: orderedRows.map(chatRunStepFromRow),
    threadId: message.threadId,
    updatedAt: toIso(orderedRows.reduce((latest, row) =>
      row.updatedAt > latest ? row.updatedAt : latest, orderedRows[0]?.updatedAt ?? message.updatedAt)),
  })
}

export const chatMessageFromRows = (
  message: ChatMessageRow,
  parts: ChatMessagePartRow[],
  runSteps: ChatRunStepRow[] = [],
): ChatMessage => {
  const runTimeline = chatRunTimelineFromRows(message, runSteps)
  return ChatMessageSchema.parse({
    id: message.id,
    threadId: message.threadId,
    accountId: message.accountId,
    role: message.role,
    status: message.status,
    orderIndex: message.orderIndex,
    ...(message.clientMessageId ? { clientMessageId: message.clientMessageId } : {}),
    parts: parts
      .sort((left, right) => left.orderIndex - right.orderIndex)
      .map((part) => part.content satisfies ChatMessagePart),
    ...(runTimeline ? { runTimeline } : {}),
    ...(message.laneId ? { laneId: message.laneId } : {}),
    ...(message.versionCount > 1 ? { versions: { count: message.versionCount, selected: message.selectedVersion } } : {}),
    createdAt: toIso(message.createdAt),
    updatedAt: toIso(message.updatedAt),
  })
}

export const chatAssistantRunFromRow = (row: ChatAssistantRunRow): ChatAssistantRun => ({
  accountId: row.accountId,
  assistantMessageId: row.assistantMessageId,
  attemptCount: row.attemptCount,
  ...(row.deadlineAt ? { deadlineAt: toIso(row.deadlineAt) } : {}),
  ...(row.chainKey ? { chainKey: row.chainKey } : {}),
  credentialSource: row.credentialSource,
  ...(row.credentialVersionId ? { credentialVersionId: row.credentialVersionId } : {}),
  ...(row.model ? { model: row.model } : {}),
  ...(row.runIntent ? { runIntent: row.runIntent } : {}),
  ...(row.documentTarget ? { documentTarget: row.documentTarget } : {}),
  ...(row.formTarget ? { formTarget: row.formTarget } : {}),
  ...(row.callerContext ? { callerContext: row.callerContext } : {}),
  ...(row.budgetDelegation ? { budgetDelegation: row.budgetDelegation } : {}),
  ...(row.generatedResponse ? { generatedResponse: row.generatedResponse } : {}),
  ...(row.locale ? { locale: row.locale } : {}),
  createdAt: toIso(row.createdAt),
  ...(row.errorCode ? { errorCode: ChatAssistantErrorCodeSchema.parse(row.errorCode) } : {}),
  ...(row.errorDebugMessage ? { errorDebugMessage: row.errorDebugMessage } : {}),
  ...(row.errorMessageKey ? { errorMessageKey: row.errorMessageKey } : {}),
  ...(row.errorParams ? { errorParams: row.errorParams } : {}),
  ...(row.finishedAt ? { finishedAt: toIso(row.finishedAt) } : {}),
  id: row.id,
  maxAttempts: row.maxAttempts,
  ...(row.nextRetryAt ? { nextRetryAt: toIso(row.nextRetryAt) } : {}),
  ...(row.startedAt ? { startedAt: toIso(row.startedAt) } : {}),
  status: row.status,
  threadId: row.threadId,
  updatedAt: toIso(row.updatedAt),
  userId: row.userId,
  userMessageId: row.userMessageId,
})

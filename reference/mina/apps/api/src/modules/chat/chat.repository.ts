/** Declares persistence boundaries for durable chat threads, messages, and assistant runs. */
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { NodeFormSnapshot } from '@mina/contracts/modules/canvas/node-form-revise'
import type { ChainCallerContext } from '@mina/contracts/modules/chat'
import type { DocumentTarget } from '@mina/contracts/modules/series/story-document'
import type {
  ChatAssistantErrorCode,
  ChatGeneratedResponse,
  RunIntent,
  ChatMessage,
  ChatMessagePart,
  ChatMessageRole,
  ChatRunStepData,
  ChatRunStepKind,
  ChatRunStepSnapshot,
  ChatMessageStatus,
  ChatThread,
  ChatThreadPurpose,
  CreateChatThreadInput,
} from '@mina/contracts/modules/chat'
import type { MinaLocale } from '@mina/i18n'
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'
import type { MinaDbTransaction } from '../../db/client'

export type ChatAssistantRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export type TerminalChatAssistantRunStatus = Exclude<ChatAssistantRunStatus, 'queued' | 'running'>

export interface ChatAssistantRun {
  accountId: string
  assistantMessageId: string
  attemptCount: number
  chainKey?: ChainKey
  credentialSource: CredentialSource
  credentialVersionId?: string
  /** This run's model when it differs from the conversation's. */
  model?: string
  runIntent?: RunIntent
  createdAt: string
  deadlineAt?: string
  /** Durable so retries keep the same document landing target. */
  documentTarget?: DocumentTarget
  /** Durable current-form truth so scheduler retries use the exact submitted snapshot. */
  formTarget?: NodeFormSnapshot
  /** An agent's context for the run: the person's words and the brief. */
  budgetDelegation?: import('../../lib/ai/model-call-budget').ModelDelegation
  callerContext?: ChainCallerContext
  generatedResponse?: ChatGeneratedResponse
  errorCode?: ChatAssistantErrorCode
  errorDebugMessage?: string
  errorMessageKey?: string
  errorParams?: Record<string, string | number | boolean>
  finishedAt?: string
  id: string
  locale?: MinaLocale
  maxAttempts: number
  nextRetryAt?: string
  startedAt?: string
  status: ChatAssistantRunStatus
  threadId: string
  updatedAt: string
  userId: string
  userMessageId: string
}

export interface ChatRunStepRecord extends ChatRunStepSnapshot {
  messageId: string
  runId: string
  threadId: string
  updatedAt: string
}

export interface CreateChatThreadRecordInput extends CreateChatThreadInput {
  /** Set only by the market's trial start, never from a request. */
  marketTrialListingId?: string
  accountId: string
  createdByUserId?: string
  id: string
  timestamp: string
}

export interface UpdateChatThreadTitleInput {
  accountId: string
  threadId: string
  timestamp: string
  title: string
}

export interface UpdateChatThreadModelInput {
  accountId: string
  threadId: string
  timestamp: string
  /** `null` returns the conversation to the account's default model. */
  model: string | null
}

/** Free chat placement and digest of a new message; ignored by other conversations. */
export interface ChatMessagePlacement {
  laneId?: string
  /** Tokens the parts stand for beyond their own text (expanded output references). */
  extraTokens?: number
}

export interface CreateChatMessageRecordInput extends ChatMessagePlacement {
  accountId: string
  clientMessageId?: string
  id: string
  parts: ChatMessagePart[]
  role?: ChatMessageRole
  status?: ChatMessage['status']
  threadId: string
  timestamp: string
}

export interface UpdateChatMessageRecordInput {
  ownership?: { runId: string; attempt: number }
  id: string
  parts: ChatMessagePart[]
  status: ChatMessageStatus
  threadId: string
  timestamp: string
}

export interface CompleteChatAssistantMessageInput extends UpdateChatMessageRecordInput {
  assistantRunId: string
  attempt?: number
  /** Real output tokens of the reply, when the provider reported them. */
  tokenEstimate?: number
  /** Runs inside the completing transaction; a throw rolls the completion back. */
  afterWrite?: (tx: MinaDbTransaction, completed: { message: ChatMessage; run: ChatAssistantRun }) => Promise<void>
}

export interface StudioOperationGate { id: string; revision: number; itemIndex: number; batchId: string; phase?: 'normalize' | 'breakdown' }

export interface CreateChatMessageWithAssistantRunInput extends ChatMessagePlacement {
  /** Domain inbox delivery shares the message/run commit; throwing rolls all of it back. */
  afterWrite?: (tx: MinaDbTransaction, created: CreateChatMessageWithAssistantRunResult) => Promise<void>
  studioOperation?: StudioOperationGate
  /** Assistant placeholder parts; a plain empty text part when absent. */
  assistantParts?: ChatMessagePart[]
  /** Role of the message that triggers the run; `system` for a notice no person wrote. */
  triggerRole?: 'user' | 'system'
  model?: string
  accountId: string
  assistantMessageId: string
  assistantRunId: string
  chainKey?: ChainKey
  credentialSource?: CredentialSource
  credentialVersionId?: string
  runIntent?: RunIntent
  clientMessageId?: string
  documentTarget?: DocumentTarget
  formTarget?: NodeFormSnapshot
  budgetDelegation?: import('../../lib/ai/model-call-budget').ModelDelegation
  callerContext?: ChainCallerContext
  locale?: MinaLocale
  maxAttempts: number
  parts: ChatMessagePart[]
  threadId: string
  timestamp: string
  userId: string
  userMessageId: string
}

export interface CreateChatMessageWithAssistantRunResult {
  assistantMessage: ChatMessage
  assistantRun: ChatAssistantRun
  userMessage: ChatMessage
}

export interface ListChatMessagesInput {
  cursor?: string
  limit: number
  threadId: string
  laneId?: string
  aroundOrder?: number
}

export interface ListChatThreadsInput {
  accountId: string
  cursor?: string
  limit: number
  nodeId?: string
  projectId?: string
  purpose?: ChatThreadPurpose
  workflowId?: string
}

export interface ListChatAssistantContextInput {
  assistantMessageId: string
  limit: number
  threadId: string
}

export interface ListPendingChatAssistantRunThreadsInput {
  limit: number
  timestamp: string
}

export interface ListChatMessagesResult {
  items: ChatMessage[]
  nextCursor?: string
  newerCursor?: string
}

export interface ListChatThreadsResult {
  items: ChatThread[]
  nextCursor?: string
}

export interface ChatAccountRunLimit { chainKeys: readonly ChainKey[]; max: number }

export interface ClaimNextChatAssistantRunInput {
  timeoutMs?: number
  threadId: string
  timestamp: string
  /** Runs of these chains wait while the account already runs this many of them; the first limit naming the run's chain applies. */
  accountLimit?: ChatAccountRunLimit | readonly ChatAccountRunLimit[]
}

export interface CompleteChatAssistantRunInput {
  attempt?: number
  errorCode?: ChatAssistantErrorCode
  errorDebugMessage?: string
  errorMessageKey?: string
  errorParams?: Record<string, string | number | boolean>
  id: string
  status: TerminalChatAssistantRunStatus
  threadId: string
  timestamp: string
}

export interface RecordChatRunStepInput {
  attempt?: number
  data?: ChatRunStepData
  eventSequence: number
  kind: ChatRunStepKind
  messageId: string
  preview?: string
  runId: string
  sequence: number
  startedAt: string
  state: ChatRunStepSnapshot['state']
  stepId: string
  threadId: string
  timestamp: string
}

export interface RetryChatAssistantRunInput {
  attempt?: number
  errorCode?: ChatAssistantErrorCode
  errorDebugMessage?: string
  errorMessageKey?: string
  errorParams?: Record<string, string | number | boolean>
  id: string
  nextRetryAt: string
  threadId: string
  timestamp: string
}

export interface RetryAssistantMessageInput {
  locale?: MinaLocale
  messageId: string
  threadId: string
  timestamp: string
}

export interface RequeueStaleChatAssistantRunsInput {
  limit?: number
  staleBefore: string
  timestamp: string
}

export interface ChatMessageVersionRecord {
  version: number
  status: ChatMessageStatus
  parts: ChatMessagePart[]
  pairedUserVersion?: number
  model?: string
  createdAt: string
}

/** Regenerate the latest answer: the current one becomes a kept version, a fresh run takes its place. */
export interface RequeueAssistantVersionInput {
  accountId: string
  threadId: string
  assistantMessageId: string
  runId: string
  userId: string
  model?: string
  locale?: MinaLocale
  maxAttempts: number
  timestamp: string
  /** Edit and resend: the user message gets these parts as a new version first. */
  editUser?: { messageId: string; parts: ChatMessagePart[]; extraTokens?: number }
  keepVersions: number
}

export interface ChatRepository {
  requeueAssistantVersion(input: RequeueAssistantVersionInput): Promise<{ userMessage?: ChatMessage; message: ChatMessage; run: ChatAssistantRun }>
  selectMessageVersion(input: { accountId: string; threadId: string; messageId: string; version: number; timestamp: string }): Promise<ChatMessage[]>
  listMessageVersions(input: { accountId: string; threadId: string; messageId: string }): Promise<ChatMessageVersionRecord[]>
  /** Account-scoped queued runs of these chains whose threads wait for a slot. */
  listQueuedThreadIdsForAccount(input: { accountId: string; chainKeys: readonly ChainKey[]; limit: number }): Promise<string[]>
  /**
   * Removes the step timelines of finished runs older than `before` in conversations of one purpose.
   * Messages, runs and their results stay; only the record of how a reply was worked out goes.
   */
  pruneRunSteps(input: { purpose: ChatThreadPurpose; before: string; limit: number }): Promise<number>
  saveGeneratedAssistantResponse(input: { accountId: string; runId: string; attempt: number; response: ChatGeneratedResponse; timestamp: string }): Promise<void>
  cancelAssistantRun(input: { accountId: string; threadId: string; messageId: string; timestamp: string }): Promise<ChatAssistantRun | undefined>
  listProjectBatchRuns(accountId: string, projectId: string): Promise<ChatAssistantRun[]>
  findAssistantRun(input: { accountId: string; runId?: string; messageId?: string; userMessageId?: string }): Promise<ChatAssistantRun | undefined>
  heartbeatAssistantRun(input: { runId: string; attempt: number; timestamp: string }): Promise<boolean>
  completeAssistantMessage(input: CompleteChatAssistantMessageInput): Promise<{ message: ChatMessage; run: ChatAssistantRun }>
  createMessage(input: CreateChatMessageRecordInput): Promise<ChatMessage>
  createMessageWithAssistantRun(input: CreateChatMessageWithAssistantRunInput): Promise<CreateChatMessageWithAssistantRunResult>
  createThread(input: CreateChatThreadRecordInput): Promise<ChatThread>
  ensureThread(input: CreateChatThreadRecordInput): Promise<ChatThread>
  claimNextAssistantRun(input: ClaimNextChatAssistantRunInput): Promise<ChatAssistantRun | undefined>
  completeAssistantRun(input: CompleteChatAssistantRunInput): Promise<ChatAssistantRun>
  findMessageById(input: { messageId: string; threadId: string }): Promise<ChatMessage | undefined>
  findMessageByClientId(threadId: string, clientMessageId: string): Promise<ChatMessage | undefined>
  findThreadById(accountId: string, threadId: string): Promise<ChatThread | undefined>
  /** Account-agnostic lookup used to authorize collaborators on shared-canvas threads. */
  findThreadByIdUnscoped(threadId: string): Promise<ChatThread | undefined>
  listAssistantContext(input: ListChatAssistantContextInput): Promise<ChatMessage[]>
  /** First imported normalized script batch; later appended batches are excluded. */
  findFirstProjectScriptBatch(input: {
    accountId: string
    projectId: string
  }): Promise<{
    content: string
    label: string
    outline?: import('@mina/contracts/modules/chat').ChatDocumentOutlineEntry[]
  } | undefined>
  findLatestSplitRules(input: { accountId: string; threadId: string; beforeOrder?: number }): Promise<ChatMessage | undefined>
  listMessages(input: ListChatMessagesInput): Promise<ListChatMessagesResult>
  listPendingAssistantRunThreadIds(input: ListPendingChatAssistantRunThreadsInput): Promise<string[]>
  listThreads(input: ListChatThreadsInput): Promise<ListChatThreadsResult>
  recordRunStep(input: RecordChatRunStepInput): Promise<void>
  retryAssistantMessage(input: RetryAssistantMessageInput): Promise<{ message: ChatMessage; run: ChatAssistantRun } | undefined>
  retryAssistantRun(input: RetryChatAssistantRunInput): Promise<ChatAssistantRun>
  requeueStaleAssistantRuns(input: RequeueStaleChatAssistantRunsInput): Promise<string[]>
  updateMessage(input: UpdateChatMessageRecordInput): Promise<ChatMessage>
  updateThreadTitle(input: UpdateChatThreadTitleInput): Promise<ChatThread>
  updateThreadModel(input: UpdateChatThreadModelInput): Promise<ChatThread>
}

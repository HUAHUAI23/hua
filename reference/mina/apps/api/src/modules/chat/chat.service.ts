import { LiveChatStream } from './live-chat-stream'
import type { ChatLiveStreamStore } from './chat-live-stream-store'
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'
import { CoalescingStepWriter } from './coalescing-step-writer'
import { retryModelResultSave } from '../../lib/ai/persist-retry'
import { DEFAULT_CHAT_RUN_TIMEOUT_MS } from '@mina/contracts/schemas/model-call'
import { DOCUMENT_MAX_BYTES, DOCUMENT_TOTAL_TEXT, documentTextParserKey, isTextDocument } from '@mina/contracts/modules/media/document-text'
import { attachmentTextHash, attachmentTextNotFound, type AttachmentTextRepository } from '../media/attachment-text.repository'
import { extractDocumentText } from '../../lib/documents/extract-document-text'
import {
  ChainKeySchema,
  type ChainKey,
  type ChainTarget,
} from '@mina/contracts/modules/agent/chain'
import {
  nodeFormSnapshotHash,
  type NodeFormSnapshot,
} from '@mina/contracts/modules/canvas/node-form-revise'
import {
  ChatMessagePartSchema,
  ChatGeneratedResponseSchema,
  ChatStepEventBuffer,
  type ChatAssistantErrorCode,
  type ChatAssistantRetryState,
  type ChatEvent,
  type ChatMessageSnapshotEvent,
  type ChatRunStepEvent,
  type ChatMessage,
  type ChatMessagePart,
  type ChatCanvasNodesPart,
  type ChatDocumentOutlineEntry,
  type ChatDocumentLanding,
  type ChatThread,
  type CreateChatMessageInput,
  type CreateChatThreadInput,
  type ListChatMessagesQuery,
  type ListChatThreadsQuery,
  type ChatThreadListResponse,
  type ChainCallerContext,
} from '@mina/contracts/modules/chat'
import type { ScriptBatchSummary } from '@mina/contracts/modules/series/script-batch'
import type {
  DocumentTarget,
  StoryDocument,
  StoryDocumentDiffStats,
} from '@mina/contracts/modules/series/story-document'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import type { MinaLocale } from '@mina/i18n'

import { HttpError } from '../../lib/http/http-error'
import { appLogger } from '../../lib/logger/logger'
import type { MediaObjectService } from '../media/media-object.service'
import { createChatEventId, type ChatEventPublisher } from './chat-event-bus'
import type { CanvasNodeFactsResolver, NodeFormContextResolver } from './node-form-context'
import { deriveThreadTitle } from './chat-thread-title'
import type { StoryboardVideoSync } from '@mina/contracts/modules/series/storyboard-video-sync'
import type { AssistantChatResponder, AssistantRunStepInput } from './assistant-responder'
import type { AiCredentialResolver } from '../ai-credentials/credential-resolver'
import { CREDENTIAL_PROVIDER_FAILURE_MESSAGE } from '../ai-credentials/credential-errors'
import { describeUpstreamFailure, upstreamDetailFromParams } from '../../lib/ai/upstream-failure'
import type { OperationGuard } from '../security/operation-guard'
import type { ChatAccountRunLimit, ChatAssistantRun, ChatMessagePlacement, ChatRepository, StudioOperationGate } from './chat.repository'
import type { AssembledConversation, ChatRunObserver, ChatRunSettledHook, ChatThreadActivity, ConversationContextSource, ConversationDomain, ConversationDomains } from './conversation-context'
import { ConversationRunCancelledError, SupersededAssistantRunError } from './superseded-assistant-run'
import { withAbort, type AssistantRunControl } from './run-control'
import { PendingWork } from '../../lib/process/pending-work'
import {
  attributeToConnection,
  ClassifiedChatAssistantError,
  classifyChatAssistantError,
  toClassification,
  type ChatAssistantErrorClassification,
} from './chat-error-classifier'

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
const MAX_ASSISTANT_STREAM_TEXT_CHARS = 20_000
const MAX_ACTIVE_CHAT_STREAMS = 1024
const STEP_PREVIEW_FLUSH_MS = 750
const MAX_RUN_STEPS = 1024
// Ownership checks before effects reuse a confirmation this recent. Durable writes
// still lock the attempt, and a local cancel aborts the signal at once.
const ACTIVE_CHECK_REUSE_MS = 1_000
/** Chains of free chat, the conversation domain the legacy options describe. */
const FREE_CHAT_CHAINS: readonly ChainKey[] = ['conversation.free', 'conversation.compact']
const MESSAGE_VERSIONS_KEPT = 10
const CHAT_CONTROL_CHANNEL = 'chat-control'
type RunStepRecord = {
  step: Omit<ChatRunStepEvent, 'createdAt' | 'id' | 'messageId' | 'runId' | 'threadId' | 'type'>
  displaySequence: number
  startedAt: string
  createdAt: string
}
const DEFAULT_ASSISTANT_RUN_RECONCILE_LIMIT = 50
const DEFAULT_ASSISTANT_RUN_STALE_MS = 5 * 60 * 1000
const DEFAULT_ASSISTANT_RUN_MAX_ATTEMPTS = 3
const DEFAULT_ASSISTANT_RETRY_BASE_MS = 1_000
const DEFAULT_ASSISTANT_RETRY_MAX_MS = 30_000

const isValidThreadListCursor = (cursor: string): boolean => {
  const [updatedAtValue, ...idParts] = cursor.split('|')
  if (!updatedAtValue || idParts.length === 0) {
    return false
  }
  return Number.isFinite(new Date(updatedAtValue).getTime()) && idParts.join('|').length > 0
}

const invalidCursorError = (): HttpError =>
  new HttpError(400, 'VALIDATION_FAILED', {
    fallbackMessage: 'The chat list cursor is invalid.',
    issues: [{ code: 'INVALID', message: 'Invalid cursor.', path: ['cursor'] }],
    messageKey: 'api_error_validation_failed',
  })

export interface ChatServiceOptions {
  attachmentTexts?: AttachmentTextRepository
  assistantRetryBaseMs?: number
  assistantRetryMaxMs?: number
  assistantRunMaxAttempts?: number
  assistantRunReconcileLimit?: number
  assistantRunStaleMs?: number
  assistantRunTimeoutMs?: number
  assistantHeartbeatMs?: number
  /**
   * Threads executing assistant runs at once in this process; others wait with their runs
   * still queued. A function follows a limit an administrator changes at runtime.
   */
  maxConcurrentRuns?: number | (() => number)
  /** Present with several replicas: in-flight text and cancellation reach the replica that needs them. */
  realtime?: { bridge: Pick<RealtimeBridge, 'publish' | 'subscribe'>; liveStreams: ChatLiveStreamStore }
  /** Where chain-produced documents land; absent disables documentTarget. */
  documentSink?: ChatDocumentSink
  /** 用于填充节点表单结果上下文的可信工作流/任务读取器。 */
  nodeFormContextResolver?: NodeFormContextResolver
  /** Reads the canvas nodes a message refers to; absent rejects canvasNodeIds. */
  canvasNodeFacts?: CanvasNodeFactsResolver
  /** What each chain works on (canvas or a node form); absent skips the check. */
  chainAccepts?: (chainKey: ChainKey) => readonly ChainTarget[] | undefined
  credentialResolver?: AiCredentialResolver
  operationGuard?: OperationGuard
  /** The creative market's trial gate, read lazily: the market is composed after chat. */
  marketTrials?: () => ChatMarketTrials | undefined
  /** Context of conversations that own it (free chat); asked only for such threads. */
  conversationContext?: ConversationContextSource
  /** End of a run of such a conversation; on success it shares the completing transaction. */
  runSettled?: ChatRunSettledHook
  /** Run start and end of such conversations, for live conversation lists. */
  threadActivity?: (activity: ChatThreadActivity) => void
  /** Replies of such conversations one account may generate at once; the rest wait queued. */
  conversationRunsPerAccount?: () => number
  /**
   * Further conversation domains by thread purpose (docs/design/agent-plaza/08). The four options
   * above describe the `free_chat` domain; every domain is treated the same way from here on.
   */
  conversationDomains?: ConversationDomains
  /** Told when any assistant run ends, after its commit. */
  runObservers?: readonly ChatRunObserver[]
}

/** Free chat placement of a new turn (docs/design/free-chat). */
export interface ConversationTurnPlacement extends ChatMessagePlacement {
  chainKey: ChainKey
  model?: string
  /** Server-resolved parts appended to the user's (pinned output references). */
  appendParts?: ChatMessagePart[]
}

/** Trial conversations: each sent message spends a trial turn on a chain the trial opened. */
export interface ChatMarketTrials {
  takeTurn(accountId: string, listingId: string, target: { chainKey: string }): Promise<void>
}

/**
 * The narrow document landing port the chat runtime drives when a run
 * carries a `documentTarget`. Implemented by the series module's
 * StoryDocumentsService; chat owns only the sequencing (save before
 * the assistant message commits, so a failed save fails the run under
 * the AI_RESPONSE_PERSIST_FAILED semantics) and the update event.
 */
export interface ChatDocumentSink {
  findCurrentDocument(
    accountId: string,
    scope: AssetScope,
    docType: DocumentTarget['docType'],
    episodeId?: string,
    batchId?: string,
  ): Promise<StoryDocument | undefined>
  resolveThreadScope(
    accountId: string,
    thread: { projectId?: string; workflowId?: string },
  ): Promise<AssetScope | undefined>
  validateTargetForRun(accountId: string, scope: AssetScope, target: DocumentTarget, options?: { readOnly?: boolean }): Promise<void>
  /**
   * A run that exhausted its retries without producing a document. The
   * target owns what that means; a script batch records it so the
   * import queue can move on and offer this batch alone for a retry.
   */
  recordRunFailure?(accountId: string, target: DocumentTarget): Promise<void>
  findStoryboardForWorkflow?(accountId: string, workflowId: string): Promise<StoryDocument | undefined>
  saveFromRun(input: {
    videoSync?: StoryboardVideoSync
    accountId: string
    batchMetadata?: {
      outline?: readonly ChatDocumentOutlineEntry[]
      summary?: ScriptBatchSummary
    }
    content: string
    scope: AssetScope
    source: { chainKey?: ChainKey; messageId?: string; runId?: string; attempt?: number; threadId?: string }
    target: DocumentTarget
    title?: string
    userId?: string
  }): Promise<
    | { kind: 'committed'; document: StoryDocument; fromVersion: number; toVersion: number; stats?: StoryDocumentDiffStats; skippedShotIds?: string[] }
    | {
        kind: 'proposal'
        document: StoryDocument
        proposal: { id: string; baseVersion: number }
        diff: { hunks: Array<{ id: string }>; stats: StoryDocumentDiffStats }
      }
  >
}

/** Whether an account may switch a conversation to a model (docs/design/language-models). */
export interface LanguageModelChoicePolicy {
  assertSelectable(accountId: string, model: string, role?: 'assistant'): Promise<void>
}

export class ChatService {
  readonly #pendingWork = new PendingWork()
  readonly #retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  #stopping = false
  readonly #assistantRunDrains = new Map<string, Promise<void>>()
  readonly #assistantRunDrainRequests = new Set<string>()
  /** Insertion-ordered threads waiting for a run slot; their runs remain durably queued. */
  readonly #waitingAssistantRunDrains = new Set<string>()
  readonly #maxConcurrentRuns: () => number
  readonly #liveStreams = new Map<string, LiveChatStream>()
  readonly #activeExecutions = new Map<string, { run: ChatAssistantRun; controller: AbortController }>()
  readonly #assistantRunTimeoutMs: number
  readonly #assistantHeartbeatMs: number
  readonly #assistantRetryBaseMs: number
  readonly #assistantRetryMaxMs: number
  readonly #assistantRunMaxAttempts: number
  readonly #assistantRunReconcileLimit: number
  readonly #assistantRunStaleMs: number
  readonly #documentSink: ChatDocumentSink | undefined
  readonly #nodeFormContextResolver: NodeFormContextResolver | undefined
  readonly #canvasNodeFacts: CanvasNodeFactsResolver | undefined
  readonly #chainAccepts: ChatServiceOptions['chainAccepts']
  readonly #credentialResolver: AiCredentialResolver | undefined
  readonly #operationGuard: OperationGuard | undefined
  readonly #attachmentTexts: AttachmentTextRepository | undefined
  readonly #realtime: ChatServiceOptions['realtime']
  readonly #marketTrials: ChatServiceOptions['marketTrials']
  readonly #stopControl: (() => void) | undefined
  readonly #domains: ConversationDomains
  readonly #runObservers: readonly ChatRunObserver[]
  #modelPolicy: LanguageModelChoicePolicy | undefined

  constructor(
    private readonly repository: ChatRepository,
    private readonly mediaObjectService: MediaObjectService,
    private readonly eventPublisher: ChatEventPublisher,
    private readonly aiChatService?: AssistantChatResponder,
    options: ChatServiceOptions = {},
  ) {
    this.#assistantRunReconcileLimit = options.assistantRunReconcileLimit ?? DEFAULT_ASSISTANT_RUN_RECONCILE_LIMIT
    this.#assistantRunStaleMs = options.assistantRunStaleMs ?? DEFAULT_ASSISTANT_RUN_STALE_MS
    this.#assistantRunTimeoutMs = options.assistantRunTimeoutMs ?? DEFAULT_CHAT_RUN_TIMEOUT_MS
    const maxConcurrentRuns = options.maxConcurrentRuns ?? Number.POSITIVE_INFINITY
    this.#maxConcurrentRuns = typeof maxConcurrentRuns === 'function' ? maxConcurrentRuns : () => maxConcurrentRuns
    this.#assistantHeartbeatMs = options.assistantHeartbeatMs ?? 10_000
    this.#assistantRunMaxAttempts = options.assistantRunMaxAttempts ?? DEFAULT_ASSISTANT_RUN_MAX_ATTEMPTS
    this.#assistantRetryBaseMs = options.assistantRetryBaseMs ?? DEFAULT_ASSISTANT_RETRY_BASE_MS
    this.#assistantRetryMaxMs = options.assistantRetryMaxMs ?? DEFAULT_ASSISTANT_RETRY_MAX_MS
    this.#documentSink = options.documentSink
    this.#nodeFormContextResolver = options.nodeFormContextResolver
    this.#canvasNodeFacts = options.canvasNodeFacts
    this.#chainAccepts = options.chainAccepts
    this.#credentialResolver = options.credentialResolver
    this.#operationGuard = options.operationGuard
    this.#marketTrials = options.marketTrials
    this.#attachmentTexts = options.attachmentTexts
    this.#realtime = options.realtime
    this.#domains = {
      ...options.conversationDomains,
      ...(options.conversationContext || options.runSettled || options.threadActivity || options.conversationRunsPerAccount ? { free_chat: {
        chainKeys: FREE_CHAT_CHAINS,
        ...(options.conversationContext ? { context: options.conversationContext } : {}),
        ...(options.runSettled ? { runSettled: options.runSettled } : {}),
        ...(options.threadActivity ? { threadActivity: options.threadActivity } : {}),
        ...(options.conversationRunsPerAccount ? { runsPerAccount: options.conversationRunsPerAccount } : {}),
      } } : {}),
    }
    this.#runObservers = options.runObservers ?? []
    // A cancel served by another replica reaches the replica running the reply at once,
    // instead of at its next ownership heartbeat.
    this.#stopControl = this.#realtime?.bridge.subscribe(CHAT_CONTROL_CHANNEL, payload => {
      const { runId, threadId } = payload as { runId?: string; threadId?: string }
      const active = threadId ? this.#activeExecutions.get(threadId) : undefined
      if (runId && active?.run.id === runId) active.controller.abort(new SupersededAssistantRunError(runId))
    })
  }

  /**
   * Workflow access is authorized by the route (it owns the
   * `AccessAuthorizer`); `accountId` is the resolved owner account that holds
   * the thread, and `createdByUserId` attributes it to the acting user.
   */
  /** A market trial conversation: no canvas, no project; only the market's trial start creates one. */
  async createTrialThread(accountId: string, userId: string, listingId: string, title: string): Promise<ChatThread> {
    return this.repository.createThread({ accountId, createdByUserId: userId, id: createId('chat_thread'), marketTrialListingId: listingId, title, timestamp: nowIso() })
  }

  async createThread(accountId: string, input: CreateChatThreadInput, createdByUserId?: string): Promise<ChatThread> {
    const record = {
      accountId,
      id: createId('chat_thread'),
      ...(input.title ? { title: input.title.trim() } : {}),
      ...(input.workflowId ? { workflowId: input.workflowId } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.nodeId ? { nodeId: input.nodeId } : {}),
      ...(input.purpose ? { purpose: input.purpose } : {}),
      ...(createdByUserId ? { createdByUserId } : {}),
      timestamp: nowIso(),
    }
    return input.ensure
      ? this.repository.ensureThread(record)
      : this.repository.createThread(record)
  }

  /**
   * Account-agnostic thread metadata used by the route to authorize a
   * collaborator against the thread's workflow before delegating to the
   * account-scoped methods below.
   */
  async getThreadMeta(threadId: string): Promise<{
    accountId: string
    nodeId?: string
    projectId?: string
    purpose?: ChatThread['purpose']
    workflowId?: string
  } | undefined> {
    const thread = await this.repository.findThreadByIdUnscoped(threadId)
    if (!thread) {
      return undefined
    }
    return {
      accountId: thread.accountId,
      ...(thread.workflowId ? { workflowId: thread.workflowId } : {}),
      ...(thread.projectId ? { projectId: thread.projectId } : {}),
      ...(thread.nodeId ? { nodeId: thread.nodeId } : {}),
      ...(thread.purpose ? { purpose: thread.purpose } : {}),
    }
  }

  /** Which models a conversation may switch to; without it, any model is taken as chosen. */
  useLanguageModelPolicy(policy: LanguageModelChoicePolicy): void {
    this.#modelPolicy = policy
  }

  /**
   * Switches the conversation to another language model from its next reply on (`null`: back to
   * the account's default). On the platform's AI only a model it offers may be chosen.
   */
  async chooseThreadModel(accountId: string, threadId: string, model: string | null): Promise<ChatThread> {
    await this.getThread(accountId, threadId)
    if (model) await this.#modelPolicy?.assertSelectable(accountId, model, 'assistant')
    const thread = await this.repository.updateThreadModel({ accountId, threadId, timestamp: nowIso(), model })
    this.publishThreadUpdated(thread)
    return thread
  }

  async renameThread(accountId: string, threadId: string, title: string): Promise<ChatThread> {
    await this.getThread(accountId, threadId)
    const thread = await this.repository.updateThreadTitle({
      accountId,
      threadId,
      timestamp: nowIso(),
      title: title.trim(),
    })
    this.publishThreadUpdated(thread)
    return thread
  }

  async listThreads(accountId: string, query: ListChatThreadsQuery): Promise<ChatThreadListResponse> {
    if (query.cursor && !isValidThreadListCursor(query.cursor)) {
      throw invalidCursorError()
    }
    return this.repository.listThreads({
      accountId,
      ...(query.cursor ? { cursor: query.cursor } : {}),
      limit: query.limit,
      ...(query.workflowId ? { workflowId: query.workflowId } : {}),
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.nodeId ? { nodeId: query.nodeId } : {}),
      ...(query.purpose ? { purpose: query.purpose } : {}),
    })
  }

  async getThread(accountId: string, threadId: string): Promise<ChatThread> {
    const thread = await this.repository.findThreadById(accountId, threadId)
    if (!thread) {
      throw this.threadNotFound()
    }
    return thread
  }

  async getMessage(accountId: string, threadId: string, messageId: string): Promise<ChatMessage> {
    await this.getThread(accountId, threadId)
    const message = await this.repository.findMessageById({ messageId, threadId })
    if (!message) {
      throw new HttpError(404, 'CHAT_MESSAGE_NOT_FOUND', {
        fallbackMessage: 'Chat message not found.',
        messageKey: 'api_error_not_found',
      })
    }
    return await this.withLiveStream(message)
  }

  async listMessages(
    accountId: string,
    threadId: string,
    query: ListChatMessagesQuery,
  ) {
    const thread = await this.getThread(accountId, threadId)
    if (query.cursor) {
      const cursorMessage = await this.repository.findMessageById({ messageId: query.cursor, threadId })
      if (!cursorMessage) {
        throw invalidCursorError()
      }
    }
    const page = await this.repository.listMessages({
      ...(query.cursor ? { cursor: query.cursor } : {}),
      ...(query.laneId ? { laneId: query.laneId } : {}),
      ...(query.aroundOrder !== undefined ? { aroundOrder: query.aroundOrder } : {}),
      limit: query.limit,
      threadId,
    })
    const rules = thread.purpose === 'series_script' ? await this.repository.findLatestSplitRules({ accountId, threadId }) : undefined
    const splitRules = rules?.parts.find(part => part.type === 'split_rules')
    return { ...page, items: await Promise.all(page.items.map(message => this.withLiveStream(message))), ...(splitRules ? { splitRules } : {}) }
  }

  async createMessage(
    accountId: string,
    userId: string,
    threadId: string,
    input: CreateChatMessageInput,
    options: { locale?: MinaLocale; sourceClientId?: string; studioOperation?: StudioOperationGate; placement?: ConversationTurnPlacement
      /** Set by the agent adapter only, never from a request body. */
      budgetDelegation?: import('../../lib/ai/model-call-budget').ModelDelegation
      callerContext?: ChainCallerContext } = {},
  ): Promise<ChatMessage> {
    const thread = await this.getThread(accountId, threadId)
    const placement = options.placement
    if (input.clientMessageId) {
      const existing = await this.repository.findMessageByClientId(threadId, input.clientMessageId)
      if (existing) {
        return existing
      }
    }

    const canvasNodes = input.canvasNodeIds ? await this.canvasNodesPart(accountId, thread, input.canvasNodeIds) : undefined
    const parts = [...await this.materializeParts(accountId, input.parts), ...canvasNodes ? [canvasNodes] : [], ...placement?.appendParts ?? []]
    if (parts.length === 0) {
      throw new HttpError(422, 'CHAT_MESSAGE_EMPTY', {
        fallbackMessage: 'Message content is required.',
        messageKey: 'api_error_chat_message_empty',
      })
    }
    let chainKey = placement?.chainKey ?? this.resolveChainKey(input.chainKey)
    if (!placement && chainKey && this.isDomainChain(chainKey)) throw new HttpError(400, 'AGENT_CHAIN_UNKNOWN', {
      fallbackMessage: `Agent chain is not known: ${chainKey}.`, messageKey: 'api_error_agent_chain_unknown', params: { chainKey } })
    if (thread.marketTrialListingId) {
      const trials = this.#marketTrials?.()
      if (!trials) throw new HttpError(409, 'MARKET_TRIAL_UNAVAILABLE', { fallbackMessage: 'This package cannot be tried right now.', messageKey: 'api_error_market_trial_unavailable' })
      chainKey = chainKey ?? 'conversation.general'
      await trials.takeTurn(accountId, thread.marketTrialListingId, { chainKey })
    }
    let runIntent = input.runIntent
    this.assertChainTarget(thread, chainKey)
    const formTarget = await this.validatedFormTarget(accountId, thread, chainKey, input.formTarget)
    let documentTarget = input.documentTarget ?? await this.implicitDocumentTarget(accountId, thread, chainKey)
    if (documentTarget) {
      await this.assertDocumentTargetUsable(accountId, thread, documentTarget, chainKey === 'writing.episode_breakdown')
      documentTarget = await this.withDocumentBaseVersion(accountId, {
        ...(thread.projectId ? { projectId: thread.projectId } : {}),
        ...(thread.workflowId ? { workflowId: thread.workflowId } : {}),
      }, documentTarget)
    }
    const shouldGenerateAssistantResponse = input.assistantResponse !== false && Boolean(this.aiChatService)
    if (shouldGenerateAssistantResponse) {
      const submitted = thread.purpose ? this.#domains[thread.purpose]?.messageSubmitted : undefined
      const requiresModel = chainKey !== 'writing.episode_breakdown'
      const credential = requiresModel && this.#credentialResolver
        ? await this.#credentialResolver.resolveActive({ accountId, capability: 'llm' })
        : undefined
      if (requiresModel) await this.#operationGuard?.assertBillingAllowed({
        billableAccountId: accountId,
        billingModes: [credential?.billingMode ?? 'platform_credit'],
      })
      const result = await this.repository.createMessageWithAssistantRun({
        ...(submitted ? { afterWrite: (tx, created) => submitted({ tx, thread, message: created.userMessage, run: created.assistantRun }) } : {}),
        ...(options.studioOperation ? { studioOperation: options.studioOperation } : {}),
        ...(placement?.laneId ? { laneId: placement.laneId } : {}),
        ...(placement?.extraTokens ? { extraTokens: placement.extraTokens } : {}),
        ...(placement?.model ? { model: placement.model } : {}),
        accountId,
        assistantMessageId: createId('chat_message'),
        assistantRunId: createId('chat_assistant_run'),
        ...(chainKey ? { chainKey } : {}),
        // The run keeps its paying pool; each model call picks a channel from it.
        credentialSource: credential?.source ?? 'system',
        ...(runIntent ? { runIntent } : {}),
        ...(documentTarget ? { documentTarget } : {}),
        ...(formTarget ? { formTarget } : {}),
        ...(options.callerContext ? { callerContext: options.callerContext } : {}),
        ...(options.budgetDelegation ? { budgetDelegation: options.budgetDelegation } : {}),
        ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
        ...(options.locale ? { locale: options.locale } : {}),
        maxAttempts: this.#assistantRunMaxAttempts,
        parts,
        threadId,
        timestamp: nowIso(),
        userId,
        userMessageId: createId('chat_message'),
      })
      this.publishMessageCreated(threadId, result.userMessage, options.sourceClientId)
      this.publishMessageCreated(threadId, { ...result.assistantMessage, generation: { runId: result.assistantRun.id, attempt: 1 } })
      if (thread.purpose) {
        const committed = this.#domains[thread.purpose]?.messageCommitted
        if (committed) await committed({ thread, message: result.userMessage, run: result.assistantRun }).catch(() => undefined)
      }
      await this.applyDerivedThreadTitle(thread, parts)
      this.scheduleAssistantRunDrain(threadId)
      return result.userMessage
    }

    const message = await this.repository.createMessage({
      accountId,
      ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
      id: createId('chat_message'),
      parts,
      threadId,
      timestamp: nowIso(),
    })
    this.publishMessageCreated(threadId, message, options.sourceClientId)
    await this.applyDerivedThreadTitle(thread, parts)
    return message
  }

  /**
   * A compression run of a conversation that owns its context: the request line and the summary
   * placeholder are server-made parts, and the run never takes part in any reply's context.
   */
  async startConversationRun(accountId: string, userId: string, threadId: string, input: {
    laneId: string
    chainKey: ChainKey
    userParts: ChatMessagePart[]
    assistantParts: ChatMessagePart[]
    model?: string
    locale?: MinaLocale
  }): Promise<{ userMessage: ChatMessage; assistantMessage: ChatMessage }> {
    await this.getThread(accountId, threadId)
    const credential = this.#credentialResolver ? await this.#credentialResolver.resolveActive({ accountId, capability: 'llm' }) : undefined
    await this.#operationGuard?.assertBillingAllowed({ billableAccountId: accountId, billingModes: [credential?.billingMode ?? 'platform_credit'] })
    const result = await this.repository.createMessageWithAssistantRun({
      accountId, threadId, userId, laneId: input.laneId, chainKey: input.chainKey,
      assistantMessageId: createId('chat_message'), assistantRunId: createId('chat_assistant_run'), userMessageId: createId('chat_message'),
      credentialSource: credential?.source ?? 'system', maxAttempts: this.#assistantRunMaxAttempts,
      parts: input.userParts, assistantParts: input.assistantParts,
      ...(input.model ? { model: input.model } : {}), ...(input.locale ? { locale: input.locale } : {}), timestamp: nowIso(),
    })
    this.publishMessageCreated(threadId, result.userMessage)
    this.publishMessageCreated(threadId, { ...result.assistantMessage, generation: { runId: result.assistantRun.id, attempt: 1 } })
    this.scheduleAssistantRunDrain(threadId)
    return { userMessage: result.userMessage, assistantMessage: result.assistantMessage }
  }

  /**
   * A run nobody typed for: the conversation's owner states a notice (work finished, a decision
   * was taken) and the assistant answers it. The notice is a `system` message, so it reads as an
   * event rather than as something the person said.
   */
  async startSystemRun(accountId: string, userId: string, threadId: string, input: {
    chainKey: ChainKey
    noticeParts: ChatMessagePart[]
    clientMessageId?: string
    model?: string
    locale?: MinaLocale
  }): Promise<{ noticeMessage: ChatMessage; assistantMessage: ChatMessage; assistantRun: ChatAssistantRun }> {
    await this.getThread(accountId, threadId)
    if (input.clientMessageId) {
      const existing = await this.repository.findMessageByClientId(threadId, input.clientMessageId)
      if (existing) {
        const run = await this.repository.findAssistantRun({ accountId, userMessageId: existing.id })
        const assistant = run ? await this.repository.findMessageById({ threadId, messageId: run.assistantMessageId }) : undefined
        if (!run || !assistant) throw new Error('The existing system notice has no assistant run.')
        return { noticeMessage: existing, assistantMessage: assistant, assistantRun: run }
      }
    }
    const credential = this.#credentialResolver ? await this.#credentialResolver.resolveActive({ accountId, capability: 'llm' }) : undefined
    await this.#operationGuard?.assertBillingAllowed({ billableAccountId: accountId, billingModes: [credential?.billingMode ?? 'platform_credit'] })
    const result = await this.repository.createMessageWithAssistantRun({
      accountId, threadId, userId, chainKey: input.chainKey, triggerRole: 'system',
      assistantMessageId: createId('chat_message'), assistantRunId: createId('chat_assistant_run'), userMessageId: createId('chat_message'),
      credentialSource: credential?.source ?? 'system', maxAttempts: this.#assistantRunMaxAttempts, parts: input.noticeParts,
      ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
      ...(input.model ? { model: input.model } : {}), ...(input.locale ? { locale: input.locale } : {}), timestamp: nowIso(),
    })
    this.publishMessageCreated(threadId, result.userMessage)
    this.publishMessageCreated(threadId, { ...result.assistantMessage, generation: { runId: result.assistantRun.id, attempt: 1 } })
    this.scheduleAssistantRunDrain(threadId)
    return { noticeMessage: result.userMessage, assistantMessage: result.assistantMessage, assistantRun: result.assistantRun }
  }

  /** Reads one system-triggered attempt by its durable idempotency key or run id. */
  async inspectAssistantRun(accountId: string, threadId: string, input: { runId?: string; clientMessageId?: string }): Promise<ChatAssistantRun | undefined> {
    await this.getThread(accountId, threadId)
    if (input.runId) {
      const run = await this.repository.findAssistantRun({ accountId, runId: input.runId })
      return run?.threadId === threadId ? run : undefined
    }
    if (!input.clientMessageId) return undefined
    const message = await this.repository.findMessageByClientId(threadId, input.clientMessageId)
    if (!message) return undefined
    return this.repository.findAssistantRun({ accountId, userMessageId: message.id })
  }

  /** A message the conversation's owner states without asking for a reply (an event line, a card). */
  async postSystemMessage(accountId: string, threadId: string, input: { parts: ChatMessagePart[]; clientMessageId?: string }): Promise<ChatMessage> {
    await this.getThread(accountId, threadId)
    if (input.clientMessageId) {
      const existing = await this.repository.findMessageByClientId(threadId, input.clientMessageId)
      if (existing) return existing
    }
    const message = await this.repository.createMessage({ accountId, id: createId('chat_message'), parts: input.parts, role: 'system', threadId, timestamp: nowIso(),
      ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}) })
    this.publishMessageCreated(threadId, message)
    return message
  }

  /** Removes old step timelines of one kind of conversation (see the repository); returns how many rows went. */
  pruneRunSteps(input: { purpose: NonNullable<ChatThread['purpose']>; before: string; limit: number }): Promise<number> {
    return this.repository.pruneRunSteps(input)
  }

  /** Tells clients on a thread that state kept for it elsewhere changed; carries no content. */
  publishSignal(threadId: string, signal: { namespace: string; kind: string }): void {
    this.publish({ createdAt: nowIso(), id: createChatEventId(), threadId, type: 'chat.signal', ...signal })
  }

  private async toolLoopTrigger(run: ChatAssistantRun): Promise<ChatMessage[]> {
    const trigger = await this.repository.findMessageById({ threadId: run.threadId, messageId: run.userMessageId })
    return trigger && trigger.role === 'user' ? [trigger] : []
  }

  /**
   * Regenerate an answer (optionally on another model), or edit the question before it and
   * answer again; the previous version is kept and stays selectable.
   */
  async requeueAssistantVersion(accountId: string, userId: string, threadId: string, input: {
    assistantMessageId: string
    model?: string
    editUser?: { messageId: string; parts: CreateChatMessageInput['parts']; appendParts?: ChatMessagePart[]; extraTokens?: number }
    locale?: MinaLocale
  }): Promise<{ userMessage?: ChatMessage; message: ChatMessage }> {
    await this.getThread(accountId, threadId)
    if (input.model) await this.#modelPolicy?.assertSelectable(accountId, input.model)
    const credential = this.#credentialResolver ? await this.#credentialResolver.resolveActive({ accountId, capability: 'llm' }) : undefined
    await this.#operationGuard?.assertBillingAllowed({ billableAccountId: accountId, billingModes: [credential?.billingMode ?? 'platform_credit'] })
    const editParts = input.editUser
      ? [...await this.materializeParts(accountId, input.editUser.parts), ...input.editUser.appendParts ?? []] : undefined
    const result = await this.repository.requeueAssistantVersion({
      accountId, threadId, userId, assistantMessageId: input.assistantMessageId, runId: createId('chat_assistant_run'),
      maxAttempts: this.#assistantRunMaxAttempts, keepVersions: MESSAGE_VERSIONS_KEPT, timestamp: nowIso(),
      ...(input.model ? { model: input.model } : {}), ...(input.locale ? { locale: input.locale } : {}),
      ...(input.editUser && editParts ? { editUser: { messageId: input.editUser.messageId, parts: editParts, ...(input.editUser.extraTokens ? { extraTokens: input.editUser.extraTokens } : {}) } } : {}),
    })
    if (result.userMessage) this.publish({ createdAt: nowIso(), id: createChatEventId(), message: result.userMessage, threadId, type: 'chat.message.updated' })
    const message = { ...result.message, generation: { runId: result.run.id, attempt: 1 } }
    this.publish({ createdAt: nowIso(), id: createChatEventId(), message, threadId, type: 'chat.message.updated' })
    this.scheduleAssistantRunDrain(threadId)
    return { ...(result.userMessage ? { userMessage: result.userMessage } : {}), message }
  }

  async selectMessageVersion(accountId: string, threadId: string, messageId: string, version: number): Promise<ChatMessage[]> {
    await this.getThread(accountId, threadId)
    const changed = await this.repository.selectMessageVersion({ accountId, threadId, messageId, version, timestamp: nowIso() })
    for (const message of changed) this.publish({ createdAt: nowIso(), id: createChatEventId(), message, threadId, type: 'chat.message.updated' })
    return changed
  }

  /** Replace a finished message's parts as a new version (an edited free chat summary). */
  async editMessageParts(accountId: string, threadId: string, messageId: string, parts: ChatMessagePart[]): Promise<ChatMessage> {
    await this.getThread(accountId, threadId)
    const updated = await this.repository.updateMessage({ id: messageId, parts, status: 'sent', threadId, timestamp: nowIso() })
    this.publish({ createdAt: nowIso(), id: createChatEventId(), message: updated, threadId, type: 'chat.message.updated' })
    return updated
  }

  async listMessageVersions(accountId: string, threadId: string, messageId: string) {
    await this.getThread(accountId, threadId)
    return this.repository.listMessageVersions({ accountId, threadId, messageId })
  }

  /**
   * Auto-name a thread from its first user message. Only fills a still-empty
   * title so user-chosen names and subsequent messages never overwrite it.
   */
  private async applyDerivedThreadTitle(thread: ChatThread, parts: ChatMessagePart[]): Promise<void> {
    if (thread.title) {
      return
    }
    const title = deriveThreadTitle(parts)
    if (!title) {
      return
    }
    const updated = await this.repository.updateThreadTitle({
      accountId: thread.accountId,
      threadId: thread.id,
      timestamp: nowIso(),
      title,
    })
    this.publishThreadUpdated(updated)
  }

  private publishThreadUpdated(thread: ChatThread): void {
    this.publish({
      createdAt: nowIso(),
      id: createChatEventId(),
      thread,
      threadId: thread.id,
      type: 'chat.thread.updated',
    })
  }

  reconcileAssistantRuns(): Promise<number> {
    return this.#pendingWork.track(this.reconcilePendingAssistantRuns())
  }

  private async reconcilePendingAssistantRuns(): Promise<number> {
    if (this.#stopping || !this.aiChatService) {
      return 0
    }
    const timestamp = nowIso()
    const staleBefore = new Date(Date.now() - this.#assistantRunStaleMs).toISOString()
    const staleThreadIds = await this.repository.requeueStaleAssistantRuns({
      limit: this.#assistantRunReconcileLimit,
      staleBefore,
      timestamp,
    })
    for (const threadId of staleThreadIds) {
      const active = this.#activeExecutions.get(threadId)
      if (active) {
        const current = await this.repository.findAssistantRun({ accountId: active.run.accountId, runId: active.run.id })
        // Upgrade cleanup can recover an older queued run in this same thread.
        if (!current || current.status !== 'running' || current.attemptCount !== active.run.attemptCount) {
          active.controller.abort(new SupersededAssistantRunError(active.run.id))
        }
      }
      const messages = await this.repository.listMessages({ threadId, limit: 24 })
      for (const message of messages.items.filter(item => item.role === 'assistant')) {
        this.publish({ createdAt: nowIso(), id: createChatEventId(), message, threadId, type: 'chat.message.updated' })
        const run = await this.repository.findAssistantRun({ accountId: message.accountId, messageId: message.id })
        if (run?.status === 'failed' && run.documentTarget) {
          await this.#documentSink?.recordRunFailure?.(run.accountId, run.documentTarget)
        }
      }
    }
    const pendingThreadIds = await this.repository.listPendingAssistantRunThreadIds({
      limit: this.#assistantRunReconcileLimit,
      timestamp,
    })
    const threadIds = [...new Set([...staleThreadIds, ...pendingThreadIds])]
    for (const threadId of threadIds) {
      this.scheduleAssistantRunDrain(threadId)
    }
    return threadIds.length
  }

  async cancelAssistantMessage(accountId: string, threadId: string, messageId: string): Promise<ChatMessage> {
    await this.getThread(accountId, threadId)
    const run = await this.repository.cancelAssistantRun({ accountId, threadId, messageId, timestamp: nowIso() })
    if (run) {
      const active = this.#activeExecutions.get(threadId)
      if (active?.run.id === run.id) active.controller.abort(new SupersededAssistantRunError(run.id))
      else this.#realtime?.bridge.publish(CHAT_CONTROL_CHANNEL, { runId: run.id, threadId })
      if (run.documentTarget) await this.#documentSink?.recordRunFailure?.(accountId, run.documentTarget)
    }
    const message = await this.getMessage(accountId, threadId, messageId)
    if (run) await this.settleConversationRun(run, message, 'cancelled')
    if (run) this.notifyRunObservers(run, 'cancelled')
    this.publish({ createdAt: nowIso(), id: createChatEventId(), message, threadId, type: 'chat.message.updated' })
    return message
  }

  async retryAssistantMessage(
    accountId: string,
    threadId: string,
    messageId: string,
    options: { locale?: MinaLocale } = {},
  ): Promise<ChatMessage> {
    await this.getThread(accountId, threadId)
    // A retry keeps its recorded paying pool, even if the account has since switched sources.
    const run = await this.repository.findAssistantRun({ accountId, messageId })
    if (run?.threadId === threadId && run.chainKey !== 'writing.episode_breakdown') {
      await this.#operationGuard?.assertBillingAllowed({
        billableAccountId: accountId,
        billingModes: [run.credentialSource === 'user' ? 'byok' : 'platform_credit'],
      })
    }
    const result = await this.repository.retryAssistantMessage({
      ...(options.locale ? { locale: options.locale } : {}),
      messageId,
      threadId,
      timestamp: nowIso(),
    })
    if (!result) {
      throw new HttpError(409, 'CHAT_ASSISTANT_MESSAGE_NOT_RETRYABLE', {
        fallbackMessage: 'This assistant message cannot be retried.',
        messageKey: 'api_error_chat_assistant_message_not_retryable',
      })
    }
    this.publish({
      createdAt: nowIso(),
      id: createChatEventId(),
      message: { ...result.message, generation: { runId: result.run.id, attempt: result.run.attemptCount + 1 } },
      threadId,
      type: 'chat.message.updated',
    })
    this.scheduleAssistantRunDrain(threadId)
    return { ...result.message, generation: { runId: result.run.id, attempt: result.run.attemptCount + 1 } }
  }

  /** Tells a context-owning conversation that a run ended without a reply. */
  private async settleConversationRun(run: ChatAssistantRun, message: ChatMessage, status: 'failed' | 'cancelled'): Promise<void> {
    if (!this.domainOfChain(run.chainKey)?.runSettled) return
    // Failure/cancellation was persisted after this execution snapshot was loaded. Domains
    // need its authoritative stop code (notably a budget refusal), not the old running row.
    const current = await this.repository.findAssistantRun({ accountId: run.accountId, runId: run.id })
    if (!current || current.status !== status) return
    const thread = await this.repository.findThreadById(run.accountId, run.threadId)
    const settled = thread?.purpose ? this.#domains[thread.purpose]?.runSettled : undefined
    if (thread && settled) await settled({ run: current, thread, message, status }).catch(() => undefined)
  }

  private isDomainChain(chainKey: ChainKey): boolean {
    return FREE_CHAT_CHAINS.includes(chainKey) || Boolean(this.domainOfChain(chainKey))
  }

  private domainOfChain(chainKey: ChainKey | undefined): ConversationDomain | undefined {
    if (!chainKey) return undefined
    return Object.values(this.#domains).find(domain => domain.chainKeys.includes(chainKey))
  }

  /** Each domain's allowance applies to its own chains only. */
  private accountRunLimits(): ChatAccountRunLimit[] {
    return Object.values(this.#domains).flatMap(domain => domain.runsPerAccount ? [{ chainKeys: domain.chainKeys, max: domain.runsPerAccount() }] : [])
  }

  private notifyRunObservers(run: ChatAssistantRun, status: 'succeeded' | 'failed' | 'cancelled'): void {
    for (const observer of this.#runObservers) {
      try { observer({ run, status }) } catch { /* An observer never affects the run it watched. */ }
    }
  }

  private publishMessageCreated(threadId: string, message: ChatMessage, sourceClientId?: string): void {
    this.publish({
      createdAt: nowIso(),
      id: createChatEventId(),
      message,
      ...(sourceClientId ? { sourceClientId } : {}),
      threadId,
      type: 'chat.message.created',
    })
  }

  private scheduleAssistantRunDrain(threadId: string): void {
    if (this.#stopping) return
    if (this.#assistantRunDrains.has(threadId)) {
      // An empty claim may already be in flight. Remember this wakeup so a message/retry
      // arriving before that drain exits does not wait for the periodic recovery sweep.
      this.#assistantRunDrainRequests.add(threadId)
      return
    }
    if (this.#assistantRunDrains.size >= this.#maxConcurrentRuns()) {
      // Over the process budget the run waits unclaimed, so its deadline has not started.
      this.#waitingAssistantRunDrains.add(threadId)
      return
    }
    this.#waitingAssistantRunDrains.delete(threadId)
    const drain = this.drainAssistantRuns(threadId)
      .catch((error) => {
        this.publishAssistantError(threadId, classifyChatAssistantError(error))
      })
      .finally(() => {
        this.#assistantRunDrains.delete(threadId)
        // Waiting threads take the freed slot first; a thread that asked again queues behind them.
        this.startWaitingAssistantRunDrains()
        if (this.#assistantRunDrainRequests.delete(threadId)) this.scheduleAssistantRunDrain(threadId)
      })
    this.#assistantRunDrains.set(threadId, drain)
    this.#pendingWork.track(drain)
  }

  private startWaitingAssistantRunDrains(): void {
    for (const threadId of this.#waitingAssistantRunDrains) {
      if (this.#stopping || this.#assistantRunDrains.size >= this.#maxConcurrentRuns()) return
      this.#waitingAssistantRunDrains.delete(threadId)
      this.scheduleAssistantRunDrain(threadId)
    }
  }

  private async drainAssistantRuns(threadId: string): Promise<void> {
    while (!this.#stopping) {
      const run = await this.repository.claimNextAssistantRun({
        timeoutMs: this.#assistantRunTimeoutMs,
        threadId,
        timestamp: nowIso(),
        accountLimit: this.accountRunLimits(),
      })
      if (!run) {
        return
      }
      if (this.#stopping) {
        // Claim raced with shutdown, but no provider was called. Leave durable work
        // ready for the next process instead of starting a paid request on exit.
        await this.repository.retryAssistantRun({ id: run.id, attempt: run.attemptCount,
          threadId, nextRetryAt: nowIso(), timestamp: nowIso() })
        return
      }
      await this.generateAssistantResponse(run)
    }
  }

  private async generateAssistantResponse(run: ChatAssistantRun): Promise<void> {
    const controller = new AbortController()
    const deadlineAt = run.deadlineAt ? Date.parse(run.deadlineAt) : Date.now() + this.#assistantRunTimeoutMs
    const timeoutError = () => new ClassifiedChatAssistantError(toClassification('AI_PROVIDER_TIMEOUT', 'The operation reached its total time limit.'))
    let ownershipConfirmedAt = Number.NEGATIVE_INFINITY
    const control: AssistantRunControl = {
      signal: controller.signal,
      deadlineAt,
      assertActive: async () => {
        if (Date.now() >= deadlineAt && !controller.signal.aborted) controller.abort(timeoutError())
        controller.signal.throwIfAborted()
        if (Date.now() - ownershipConfirmedAt < ACTIVE_CHECK_REUSE_MS) return
        const checkedAt = Date.now()
        const current = await this.repository.findAssistantRun({ accountId: run.accountId, runId: run.id })
        controller.signal.throwIfAborted()
        if (!current || current.status !== 'running' || current.attemptCount !== run.attemptCount) {
          const error = new SupersededAssistantRunError(run.id)
          controller.abort(error)
          throw error
        }
        ownershipConfirmedAt = checkedAt
      },
    }
    const executionStart = Date.now()
    this.#activeExecutions.set(run.threadId, { run, controller })
    const domain = this.domainOfChain(run.chainKey)
    domain?.threadActivity?.({ accountId: run.accountId, threadId: run.threadId, running: true })
    const deadline = setTimeout(() => controller.abort(timeoutError()), Math.max(0, deadlineAt - Date.now()))
    let heartbeatPending = false
    const heartbeat = setInterval(() => {
      if (heartbeatPending || controller.signal.aborted) return
      heartbeatPending = true
      const checkedAt = Date.now()
      void this.#pendingWork.track(this.repository.heartbeatAssistantRun({ runId: run.id, attempt: run.attemptCount, timestamp: nowIso() })
        .then(owned => { if (owned) ownershipConfirmedAt = Math.max(ownershipConfirmedAt, checkedAt); else controller.abort(new SupersededAssistantRunError(run.id)) })
        .catch(error => controller.abort(error))
        .finally(() => { heartbeatPending = false }))
    }, this.#assistantHeartbeatMs)
    try {
      await withAbort(this.#pendingWork.track(this.executeAssistantResponse(run, control)), controller.signal)
    } catch (error) {
      if (error instanceof ConversationRunCancelledError) {
        await this.cancelAssistantMessage(run.accountId, run.threadId, run.assistantMessageId)
        return
      }
      if (!(error instanceof SupersededAssistantRunError)) {
        const current = await this.repository.findAssistantRun({ accountId: run.accountId, runId: run.id })
        if (current?.status === 'running' && current.attemptCount === run.attemptCount) {
          await this.handleAssistantResponseFailure(run, error, '')
        }
      }
    } finally {
      clearTimeout(deadline)
      clearInterval(heartbeat)
      // Queue and execution overlap with other chains. On retry createdAt includes
      // earlier attempts, so only the original attempt has an exact queue interval.
      if (run.chainKey && run.startedAt) {
        const started = Date.parse(run.startedAt)
        appLogger.info({ event: 'chain.attempt', chain: run.chainKey, runId: run.id, attempt: run.attemptCount,
          startedAt: run.startedAt, ...(run.attemptCount === 1 ? { queueMs: Math.max(0, started - Date.parse(run.createdAt)) } : {}),
          executionMs: Math.max(0, Date.now() - executionStart) }, 'Chain attempt ended.')
      }
      if (this.#activeExecutions.get(run.threadId)?.controller === controller) this.#activeExecutions.delete(run.threadId)
      if (domain) {
        domain.threadActivity?.({ accountId: run.accountId, threadId: run.threadId, running: false })
        // A slot of this account's allowance is free: wake its conversations that waited for one.
        if (domain.runsPerAccount && !this.#stopping) void this.#pendingWork.track(this.repository
          .listQueuedThreadIdsForAccount({ accountId: run.accountId, chainKeys: domain.chainKeys, limit: domain.runsPerAccount() })
          .then(ids => { for (const id of ids) if (id !== run.threadId) this.scheduleAssistantRunDrain(id) }).catch(() => undefined))
      }
    }
  }

  private async executeAssistantResponse(run: ChatAssistantRun, control: AssistantRunControl): Promise<void> {
    if (!this.aiChatService) {
      await this.handleAssistantResponseFailure(
        run,
        toClassification('AI_NOT_CONFIGURED', 'AI service is not configured.'),
        '',
      )
      return
    }
    if (run.attemptCount > 1) {
      await this.resetAssistantMessageForRetry(run)
    }
    const storedThread = await this.repository.findThreadById(run.accountId, run.threadId)
    // A run on another model (retry with another model, compression) answers as that model.
    const thread = storedThread && run.model ? { ...storedThread, model: run.model } : storedThread
    let conversation: AssembledConversation | undefined
    const threadDomain = thread?.purpose ? this.#domains[thread.purpose] : undefined
    if (thread && threadDomain?.context) conversation = await threadDomain.context.assemble(run, thread)
    const history = conversation
      ? conversation.kind === 'reply' ? conversation.history
        // A tool loop reads its own transcript; it is handed the triggering message for its attachments.
        : conversation.kind === 'tool_loop' ? await this.toolLoopTrigger(run) : []
      : await this.repository.listAssistantContext({
        assistantMessageId: run.assistantMessageId,
        limit: 24,
        threadId: run.threadId,
      })
    if (run.chainKey === 'writing.episode_plan') {
      const boundary = await this.repository.findMessageById({ threadId: run.threadId, messageId: run.userMessageId })
      const rules = boundary ? await this.repository.findLatestSplitRules({ accountId: run.accountId, threadId: run.threadId, beforeOrder: boundary.orderIndex }) : undefined
      if (rules && !history.some(message => message.id === rules.id)) history.unshift(rules)
    }
    if (this.#liveStreams.size >= MAX_ACTIVE_CHAT_STREAMS) {
      throw new ClassifiedChatAssistantError(toClassification('AI_PROVIDER_RATE_LIMITED', 'Active chat preview capacity reached before provider submission.'))
    }
    const liveOwner = { accountId: run.accountId, threadId: run.threadId, messageId: run.assistantMessageId }
    const stream: LiveChatStream = new LiveChatStream({ ...liveOwner, runId: run.id, attempt: run.attemptCount }, event => {
      // Recorded before publishing: whoever sees this sequence can read at least it.
      this.#realtime?.liveStreams.record(liveOwner, event, () => stream.snapshot())
      this.publish(event)
    })
    this.#liveStreams.set(run.assistantMessageId, stream)
    const stopStream = () => {
      stream.close()
      if (this.#liveStreams.get(run.assistantMessageId) === stream) this.#liveStreams.delete(run.assistantMessageId)
      this.#realtime?.liveStreams.clear(liveOwner)
    }
    control.signal.addEventListener('abort', stopStream, { once: true })
    let latestText = ''
    const stepWriter = new CoalescingStepWriter<RunStepRecord>(record => this.#pendingWork.track(this.persistRunStep(run, record)),
      { intervalMs: STEP_PREVIEW_FLUSH_MS, maxKeys: MAX_RUN_STEPS, signal: control.signal })
    const stepEvents = new ChatStepEventBuffer(events => { for (const event of events) this.publish(event) }, { immediateLifecycle: true })
    const stopStepEvents = () => stepEvents.close()
    control.signal.addEventListener('abort', stopStepEvents, { once: true })
    let stepSequence = (run.attemptCount - 1) * 1_000_000
    const stepFirstSequenceById = new Map<string, number>()
    const stepStartedAtById = new Map<string, string>()
    const stepPreviewById = new Map<string, string>()
    const documentStepData: Record<string, string> = run.documentTarget ? {
      ...(run.chainKey ? { chainKey: run.chainKey } : {}),
      docType: run.documentTarget.docType,
      ...(run.documentTarget.batchId ? { batchId: run.documentTarget.batchId } : {}),
      ...(!run.chainKey || run.chainKey.startsWith('writing.') || run.chainKey.startsWith('conversation.')
        ? { documentOperation: run.runIntent?.mode === 'plan_episodes' ? 'split_draft' : run.runIntent?.mode === 'append' && run.runIntent.scriptBatch?.outline ? 'normalize' : 'revise' } : {}),
    } : {}
    const publishStep = (step: AssistantRunStepInput) => {
      if (control.signal.aborted) return
      if (!stepFirstSequenceById.has(step.stepId) && stepFirstSequenceById.size >= MAX_RUN_STEPS) {
        throw new ClassifiedChatAssistantError({ ...toClassification('AI_OUTPUT_LIMIT', 'Too many progress steps in one generation.'),
          origin: 'application', automaticRetryable: false })
      }
      stepSequence += 1
      // A retry may select a different prompt package. Every update carries
      // this attempt's preview, never a preview retained from an earlier run.
      const preview = (step.preview ?? stepPreviewById.get(step.stepId) ?? '').slice(-2_000)
      stepPreviewById.set(step.stepId, preview)
      const startedAt = stepStartedAtById.get(step.stepId) ?? nowIso()
      stepStartedAtById.set(step.stepId, startedAt)
      const displaySequence = stepFirstSequenceById.get(step.stepId) ?? stepSequence
      stepFirstSequenceById.set(step.stepId, displaySequence)
      const event = { ...step, data: { ...step.data, ...documentStepData }, preview, sequence: stepSequence }
      const createdAt = nowIso()
      stepWriter.enqueue(step.stepId, { step: event, displaySequence, startedAt, createdAt }, step.status !== 'delta')
      // Live preview delivery does not wait on a database round trip. The bounded
      // writer keeps the latest recoverable snapshot; heartbeats remain independent.
      stepEvents.push({ ...event, attempt: run.attemptCount, createdAt, id: createChatEventId(), messageId: run.assistantMessageId,
        runId: run.id, threadId: run.threadId, type: 'chat.run.step' })
    }
    let responsePersistStarted = false
    try {
      await control.assertActive()
      stream.start()
      if (documentStepData.documentOperation) publishStep({ kind: 'chain', status: 'complete', stepId: 'document.prepare' })
      const response = run.generatedResponse ?? await this.aiChatService.streamAssistantMessage(
        {
          accountId: run.accountId,
          control,
          history,
          locale: run.locale ?? 'en',
          publishStep,
          run: {
            assistantMessageId: run.assistantMessageId,
            attempt: run.attemptCount,
            ...(run.chainKey ? { chainKey: run.chainKey } : {}),
            credentialSource: run.credentialSource,
            ...(run.credentialVersionId ? { credentialVersionId: run.credentialVersionId } : {}),
            ...(run.runIntent ? { runIntent: run.runIntent } : {}),
            ...(run.documentTarget ? { documentTarget: run.documentTarget } : {}),
            ...(run.formTarget ? { formTarget: run.formTarget } : {}),
            ...(run.callerContext ? { callerContext: run.callerContext } : {}),
            ...(run.budgetDelegation ? { budgetDelegation: run.budgetDelegation } : {}),
            id: run.id,
          },
          ...(thread ? { thread } : {}),
          ...(conversation ? { conversation } : {}),
          userId: run.userId,
        },
        (chunk) => {
          control.signal.throwIfAborted()
          latestText = chunk.text
          stream.append(chunk.delta, chunk.text)
        },
      )
      await control.assertActive()
      responsePersistStarted = true
      if (!run.generatedResponse && response.status === 'sent') {
        await retryModelResultSave(() => this.repository.saveGeneratedAssistantResponse({ accountId: run.accountId, runId: run.id,
          attempt: run.attemptCount, response: ChatGeneratedResponseSchema.parse(response), timestamp: nowIso() }), control.signal)
      }
      if (run.generatedResponse) publishStep({ kind: 'persist', status: 'complete', stepId: 'response.recovered', data: { reused: true } })
      stream.flush()
      stepEvents.flush()
      await stepWriter.flush()
      responsePersistStarted = true
      // Land the document target before the assistant message commits:
      // a failed save fails the run (AI_RESPONSE_PERSIST_FAILED path)
      // instead of surfacing a successful reply with an unsaved document.
      // The document receipt makes retries of this commit idempotent.
      if (run.documentTarget && response.parts.some(part => part.type === 'document')) publishStep({ kind: 'persist', status: 'start', stepId: 'document.persist' })
      await control.assertActive()
      const savedDocument = await this.saveDocumentTargetFromRun(run, thread, response.parts)
      await control.assertActive()
      // Shots the canvas kept back are part of what this step did, so the work log says so too.
      const skippedShots = savedDocument?.kind === 'committed' ? savedDocument.skippedShotIds?.length ?? 0 : 0
      if (run.documentTarget && response.parts.some(part => part.type === 'document')) publishStep({ kind: 'persist', status: 'complete', stepId: 'document.persist',
        ...(skippedShots ? { data: { skippedShots } } : {}) })
      await stepWriter.flush()
      const persistedParts = savedDocument
        ? this.withDocumentLanding(response.parts, savedDocument)
        : response.parts
      const settled = threadDomain?.runSettled
      const { message: updated } = await this.repository.completeAssistantMessage({
        assistantRunId: run.id,
        attempt: run.attemptCount,
        id: run.assistantMessageId,
        parts: persistedParts,
        status: response.status,
        threadId: run.threadId,
        timestamp: nowIso(),
        ...('outputTokens' in response && typeof response.outputTokens === 'number' ? { tokenEstimate: response.outputTokens } : {}),
        ...(conversation && settled && thread ? { afterWrite: (tx, completed) => settled({ tx, thread, run: completed.run, message: completed.message, status: 'succeeded' }) } : {}),
      })
      this.publish({
        createdAt: nowIso(),
        id: createChatEventId(),
        message: updated,
        threadId: run.threadId,
        type: 'chat.message.updated',
      })
      this.notifyRunObservers(run, 'succeeded')
      if (savedDocument?.kind === 'committed') {
        this.publish({
          createdAt: nowIso(),
          docType: savedDocument.document.docType,
          documentId: savedDocument.document.id,
          ...(savedDocument.document.episodeId ? { episodeId: savedDocument.document.episodeId } : {}),
          id: createChatEventId(),
          threadId: run.threadId,
          type: 'chat.document.updated',
          version: savedDocument.document.version,
        })
      }
    } catch (error) {
      if (control.signal.aborted) return
      // The original error may itself be a flush failure. Observe the writer's
      // result without skipping terminal handling or starting an unhandled promise.
      await stepWriter.flush().catch(() => undefined)
      if (error instanceof SupersededAssistantRunError) {
        // Another attempt owns this run. It will report its own result;
        // this one has nothing to add and must not overwrite it with a
        // failure the user did not experience.
        return
      }
      await this.handleAssistantResponseFailure(
        run,
        responsePersistStarted ? classifyChatAssistantError(error, 'AI_RESPONSE_PERSIST_FAILED') : error,
        latestText,
      )
    } finally {
      stopStream()
      stepEvents.close()
      control.signal.removeEventListener('abort', stopStepEvents)
      control.signal.removeEventListener('abort', stopStream)
      stepWriter.close()
    }
  }

  /**
   * A documentTarget only makes sense on a thread that resolves to a
   * document scope (a canvas or project thread) and when a sink is
   * wired. Checked at send time so the user gets a 400 instead of a
   * failed run later.
   */
  private async assertDocumentTargetUsable(
    accountId: string,
    thread: { projectId?: string | undefined; workflowId?: string | undefined },
    target: DocumentTarget,
    readOnly = false,
  ): Promise<void> {
    if (!this.#documentSink || (!thread.projectId && !thread.workflowId)) {
      throw new HttpError(400, 'STORY_DOCUMENT_TARGET_INVALID', {
        fallbackMessage: 'This thread cannot land documents.',
      })
    }
    if (target.docType === 'master_script') {
      throw new HttpError(400, 'STORY_DOCUMENT_TARGET_INVALID', {
        fallbackMessage: 'The master script is a read-only projection and cannot be an AI target.',
      })
    }
    if (target.docType === 'script_batch') {
      if (!thread.projectId || !target.batchId || target.episodeId) {
        throw new HttpError(400, 'STORY_DOCUMENT_TARGET_INVALID', {
          fallbackMessage: 'Script batch targets require a project thread and batchId.',
        })
      }
    } else if (target.batchId) {
      throw new HttpError(400, 'STORY_DOCUMENT_TARGET_INVALID', {
        fallbackMessage: 'Episode and workflow documents cannot target a script batch.',
      })
    }
    const scope = await this.#documentSink.resolveThreadScope(accountId, {
      ...(thread.projectId ? { projectId: thread.projectId } : {}),
      ...(thread.workflowId ? { workflowId: thread.workflowId } : {}),
    })
    if (!scope) {
      throw new HttpError(400, 'STORY_DOCUMENT_TARGET_INVALID', {
        fallbackMessage: 'This thread cannot resolve a document scope.',
      })
    }
    await this.#documentSink.validateTargetForRun(accountId, scope, target, { readOnly })
  }

  /** A pinned workflow storyboard upgrades later storyboard authoring runs to document-backed iteration. */
  private async implicitDocumentTarget(
    accountId: string,
    thread: ChatThread,
    chainKey: ChainKey | undefined,
  ): Promise<DocumentTarget | undefined> {
    if ((chainKey !== 'writing.storyboard' && chainKey !== 'production.storyboard_to_video') || !thread.workflowId || !this.#documentSink) {
      return undefined
    }
    const scope = await this.#documentSink.resolveThreadScope(accountId, { workflowId: thread.workflowId })
    if (!scope) {
      return undefined
    }
    const document = this.#documentSink.findStoryboardForWorkflow
      ? await this.#documentSink.findStoryboardForWorkflow(accountId, thread.workflowId)
      : await this.#documentSink.findCurrentDocument(accountId, scope, 'storyboard')
    return document ? { docType: 'storyboard', ...(document.episodeId ? { episodeId: document.episodeId } : {}) } : undefined
  }

  private async withDocumentBaseVersion(
    accountId: string,
    thread: { projectId?: string; workflowId?: string },
    target: DocumentTarget,
  ): Promise<DocumentTarget> {
    if (!this.#documentSink) return target
    const scope = await this.#documentSink.resolveThreadScope(accountId, thread)
    if (!scope) return target
    const current = await this.#documentSink.findCurrentDocument(
      accountId,
      scope,
      target.docType,
      target.episodeId,
      target.batchId,
    )
    const baseVersion = target.selection?.version ?? current?.version
    if (baseVersion) return { ...target, baseVersion }
    const { baseVersion: _untrustedBaseVersion, ...withoutBaseVersion } = target
    return withoutBaseVersion
  }

  private withDocumentLanding(
    parts: ChatMessagePart[],
    saved: Awaited<ReturnType<ChatDocumentSink['saveFromRun']>>,
  ): ChatMessagePart[] {
    let attached = false
    return parts.map((part) => {
      if (attached || part.type !== 'document') return part
      attached = true
      const landing: ChatDocumentLanding = saved.kind === 'committed'
        ? {
            documentId: saved.document.id,
            ...(saved.document.batchId ? { batchId: saved.document.batchId } : {}),
            fromVersion: saved.fromVersion,
            ...(saved.stats ? { stats: saved.stats } : {}),
            kind: 'committed',
            toVersion: saved.toVersion,
          }
        : {
            baseVersion: saved.proposal.baseVersion,
            documentId: saved.document.id,
            ...(saved.document.batchId ? { batchId: saved.document.batchId } : {}),
            hunkIds: saved.diff.hunks.map((hunk) => hunk.id),
            kind: 'proposal',
            proposalId: saved.proposal.id,
            stats: saved.diff.stats,
          }
      // A shot whose node the person edited meanwhile did not land: it leaves the landed list
      // and joins the shots that can be run again, with that as its reason.
      const skipped = new Set(saved.kind === 'committed' ? saved.skippedShotIds ?? [] : [])
      const shotIdOf = (item: StoryboardVideoSync['items'][number]) => item.identity?.kind === 'shot' ? item.identity.shotId : undefined
      const videoSync = part.videoSync && skipped.size ? { ...part.videoSync,
        items: part.videoSync.items.filter(item => !skipped.has(shotIdOf(item) ?? '')),
        expectedBindings: part.videoSync.expectedBindings.filter(binding => !skipped.has(binding.shotId)) } : part.videoSync
      const videoFailures = part.videoSync && skipped.size ? [...part.videoFailures ?? [],
        ...part.videoSync.items.flatMap(item => {
          const shotId = shotIdOf(item)
          return shotId && skipped.has(shotId) ? [{ shot: Number(/\d+$/.exec(item.key)?.[0] ?? 1), shotId, repairAttempts: 0,
            reason: 'The video node changed on the canvas while the AI was working.', messageKey: 'chat_video_shot_canvas_changed' }] : []
        })].sort((a, b) => a.shot - b.shot) : part.videoFailures
      return { ...part, ...(videoSync ? { videoSync } : {}), ...(videoFailures ? { videoFailures } : {}),
        ...(part.videoSync && saved.kind === 'committed' ? { text: saved.document.content } : {}), landing }
    })
  }

  private async saveDocumentTargetFromRun(
    run: ChatAssistantRun,
    thread: { projectId?: string | undefined; workflowId?: string | undefined } | undefined,
    parts: ChatMessagePart[],
  ): Promise<Awaited<ReturnType<ChatDocumentSink['saveFromRun']>> | undefined> {
    if (!run.documentTarget || !this.#documentSink || !thread) {
      return undefined
    }
    const documentPart = parts.find(
      (part): part is Extract<ChatMessagePart, { type: 'document' }> => part.type === 'document',
    )
    if (!documentPart) {
      return undefined
    }
    const scope = await this.#documentSink.resolveThreadScope(run.accountId, {
      ...(thread.projectId ? { projectId: thread.projectId } : {}),
      ...(thread.workflowId ? { workflowId: thread.workflowId } : {}),
    })
    if (!scope) {
      return undefined
    }
    return this.#documentSink.saveFromRun({
      accountId: run.accountId,
      ...((documentPart.outline || documentPart.batch?.summary)
        ? {
            batchMetadata: {
              ...(documentPart.outline ? { outline: documentPart.outline } : {}),
              ...(documentPart.batch?.summary ? { summary: documentPart.batch.summary } : {}),
            },
          }
        : {}),
      content: documentPart.text,
      ...(documentPart.videoSync ? { videoSync: documentPart.videoSync } : {}),
      scope,
      source: {
        ...(run.chainKey ? { chainKey: run.chainKey } : {}),
        messageId: run.assistantMessageId,
        runId: run.id,
        attempt: run.attemptCount,
        threadId: run.threadId,
      },
      target: run.documentTarget,
      userId: run.userId,
    })
  }

  private async resetAssistantMessageForRetry(run: ChatAssistantRun): Promise<void> {
    const updated = await this.repository.updateMessage({
      ownership: { runId: run.id, attempt: run.attemptCount },
      id: run.assistantMessageId,
      parts: [{ type: 'text', text: '' }],
      status: 'streaming',
      threadId: run.threadId,
      timestamp: nowIso(),
    })
    this.publish({
      createdAt: nowIso(),
      id: createChatEventId(),
      message: updated,
      threadId: run.threadId,
      type: 'chat.message.updated',
    })
  }

  private async handleAssistantResponseFailure(
    run: ChatAssistantRun,
    error: unknown,
    latestText: string,
  ): Promise<void> {
    const unsafeClassification = error instanceof ClassifiedChatAssistantError
      ? error.classification
      : this.isAssistantErrorClassification(error) ? error : classifyChatAssistantError(error)
    // The stream already reduced a personal connection's failure to its redacted upstream detail;
    // anything else that reaches here unclassified keeps only that detail, never its raw text.
    const classification = attributeToConnection(run.credentialSource === 'user' && unsafeClassification.origin !== 'application'
      ? { ...unsafeClassification, debugMessage: describeUpstreamFailure(CREDENTIAL_PROVIDER_FAILURE_MESSAGE.replace(/\.$/, ''), upstreamDetailFromParams(unsafeClassification.params)) }
      : unsafeClassification, run.credentialSource)
    await this.persistAssistantFailure(
      run,
      classification,
      run.credentialSource === 'user' ? '' : latestText,
    )
  }

  private isAssistantErrorClassification(error: unknown): error is ChatAssistantErrorClassification {
    return Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      'debugMessage' in error &&
      'message' in error &&
      'messageKey' in error &&
      'retryable' in error &&
      typeof error.retryable === 'boolean',
    )
  }

  private async persistAssistantFailure(
    run: ChatAssistantRun,
    classification: ChatAssistantErrorClassification,
    latestText: string,
  ): Promise<void> {
    const current = await this.repository.findAssistantRun({ accountId: run.accountId, runId: run.id })
    if (!current || current.status !== 'running' || current.attemptCount !== run.attemptCount) return
    // A chain may already have completed other paid calls before this failure.
    // Only a durable final reply proves that repeating the responder is unnecessary.
    const hasSavedResponse = current.generatedResponse?.status === 'sent'
    const canRetryPersistence = hasSavedResponse && (classification.automaticRetryable ?? classification.retryable)
    const shouldRetry = canRetryPersistence && run.attemptCount < run.maxAttempts && (!run.deadlineAt || Date.parse(run.deadlineAt) > Date.now())
    const retryState: ChatAssistantRetryState = shouldRetry
      ? 'retrying'
      : classification.retryable ? 'exhausted' : 'none'
    const status: ChatMessage['status'] = shouldRetry ? 'retrying' : 'failed'
    let updated: ChatMessage | undefined

    try {
      updated = await this.repository.updateMessage({
        ownership: { runId: run.id, attempt: run.attemptCount },
        id: run.assistantMessageId,
        parts: this.assistantFailureParts(latestText, classification, retryState),
        status,
        threadId: run.threadId,
        timestamp: nowIso(),
      })
    } catch (error) {
      if (error instanceof SupersededAssistantRunError) return
      const persistenceClassification = toClassification(
        'AI_RESPONSE_PERSIST_FAILED',
        error instanceof Error ? error.message : 'Failed to persist assistant response error.',
      )
      const shouldRetryPersistenceFailure = hasSavedResponse && run.attemptCount < run.maxAttempts && (!run.deadlineAt || Date.parse(run.deadlineAt) > Date.now())
      await this.persistAssistantRunAfterFailure(run, persistenceClassification, shouldRetryPersistenceFailure)
      this.publishAssistantError(run.threadId, persistenceClassification)
      return
    }

    try {
      await this.persistAssistantRunAfterFailure(run, classification, shouldRetry)
    } catch (error) {
      if (error instanceof SupersededAssistantRunError) return
      // The run moved on (finished, or handed to another attempt), so
      // no retry is coming. A message left saying "retrying" would spin
      // forever and hold every stage that reads the thread's activity.
      if (shouldRetry) {
        updated = await this.repository.updateMessage({
          ownership: { runId: run.id, attempt: run.attemptCount },
          id: run.assistantMessageId,
          parts: this.assistantFailureParts(latestText, classification, 'exhausted'),
          status: 'failed',
          threadId: run.threadId,
          timestamp: nowIso(),
        }).catch(() => updated)
      }
    }
    if (updated) {
      updated = await this.repository.findMessageById({ threadId: run.threadId, messageId: run.assistantMessageId }) ?? updated
      this.publish({
        createdAt: nowIso(),
        id: createChatEventId(),
        message: updated,
        threadId: run.threadId,
        type: 'chat.message.updated',
      })
      if (status === 'failed') await this.settleConversationRun(run, updated, 'failed')
      if (status === 'failed') this.notifyRunObservers(run, 'failed')
    }
    this.publishAssistantError(run.threadId, classification)
  }

  private async persistAssistantRunAfterFailure(
    run: ChatAssistantRun,
    classification: ChatAssistantErrorClassification,
    shouldRetry: boolean,
  ): Promise<void> {
    if (shouldRetry) {
      const retryDelayMs = Math.max(this.assistantRetryDelayMs(run), classification.retryAfterMs ?? 0)
      await this.repository.retryAssistantRun({
        attempt: run.attemptCount,
        ...this.assistantRunErrorInput(classification),
        id: run.id,
        nextRetryAt: new Date(Date.now() + retryDelayMs).toISOString(),
        threadId: run.threadId,
        timestamp: nowIso(),
      })
      this.scheduleAssistantRunDrainAfter(run.threadId, retryDelayMs)
      return
    }
    await this.repository.completeAssistantRun({
      attempt: run.attemptCount,
      ...this.assistantRunErrorInput(classification),
      id: run.id,
      status: classification.code === 'CHAT_RUN_CANCELLED' ? 'cancelled' : 'failed',
      threadId: run.threadId,
      timestamp: nowIso(),
    })
    // Out of retries. Tell the target, so a document that was waiting on
    // this run stops looking like it is still on its way. Never let this
    // bookkeeping turn a failed run into an unhandled rejection.
    if (run.documentTarget && this.#documentSink?.recordRunFailure) {
      await this.#documentSink.recordRunFailure(run.accountId, run.documentTarget).catch(() => undefined)
    }
  }

  private assistantRunErrorInput(classification: ChatAssistantErrorClassification): {
    errorCode: ChatAssistantErrorCode
    errorDebugMessage: string
    errorMessageKey: string
    errorParams?: Record<string, string | number | boolean>
  } {
    return {
      errorCode: classification.code,
      errorDebugMessage: classification.debugMessage,
      errorMessageKey: classification.messageKey,
      ...(classification.params ? { errorParams: classification.params } : {}),
    }
  }

  private assistantFailureParts(
    latestText: string,
    classification: ChatAssistantErrorClassification,
    retryState: ChatAssistantRetryState,
  ): ChatMessagePart[] {
    const parts: ChatMessagePart[] = []
    const partialText = classification.code === 'AI_BILLING_FAILED' || classification.code === 'AI_RESPONSE_PERSIST_FAILED'
      ? ''
      : latestText.trim().slice(0, MAX_ASSISTANT_STREAM_TEXT_CHARS)
    if (partialText) {
      parts.push({ type: 'text', text: partialText })
    }
    parts.push({
      type: 'error',
      code: classification.code,
      message: classification.message,
      messageKey: classification.messageKey,
      ...(classification.params ? { params: classification.params } : {}),
      retryable: classification.retryable,
      retryState,
    })
    return parts
  }

  private assistantRetryDelayMs(run: ChatAssistantRun): number {
    const attemptIndex = Math.max(0, run.attemptCount - 1)
    const delay = this.#assistantRetryBaseMs * 2 ** attemptIndex
    return Math.min(Math.max(0, delay), this.#assistantRetryMaxMs)
  }

  private scheduleAssistantRunDrainAfter(threadId: string, delayMs: number): void {
    if (this.#stopping) return
    clearTimeout(this.#retryTimers.get(threadId))
    const dueAt = Date.now() + delayMs
    const wake = () => {
      this.#retryTimers.delete(threadId)
      if (this.#stopping) return
      const remaining = dueAt - Date.now()
      if (remaining > 0) { this.#retryTimers.set(threadId, setTimeout(wake, remaining)); return }
      this.scheduleAssistantRunDrain(threadId)
    }
    this.#retryTimers.set(threadId, setTimeout(wake, delayMs))
  }

  /** Finish the current response, while queued/retry work remains in the database. */
  stop(): void {
    this.#stopping = true
    this.#stopControl?.()
    for (const timer of this.#retryTimers.values()) clearTimeout(timer)
    this.#retryTimers.clear()
    this.#assistantRunDrainRequests.clear()
  }

  abort(): void {
    this.stop()
    // A forced deployment interruption is not permission to repeat a paid call.
    const error = new ClassifiedChatAssistantError({
      ...toClassification('AI_PROVIDER_UNAVAILABLE', 'Server shutdown interrupted this response; check it before retrying.'),
      origin: 'application', automaticRetryable: false,
    })
    for (const { controller } of this.#activeExecutions.values()) controller.abort(error)
  }

  drain(): Promise<void> { return this.#pendingWork.settled() }

  getExecutionState() {
    return { accepting: !this.#stopping, pending: this.#pendingWork.size, retryTimers: this.#retryTimers.size }
  }

  private publishAssistantError(threadId: string, classification: ChatAssistantErrorClassification): void {
    this.publish({
      code: classification.code,
      createdAt: nowIso(),
      id: createChatEventId(),
      message: classification.message,
      threadId,
      type: 'chat.error',
    })
  }

  private async persistRunStep(run: ChatAssistantRun, record: RunStepRecord): Promise<void> {
    const { step } = record
    const state = step.status === 'complete' ? 'complete' : step.status === 'failed' ? 'failed' : 'running'
    await this.repository.recordRunStep({
      attempt: run.attemptCount,
      ...(step.data ? { data: step.data } : {}),
      kind: step.kind,
      messageId: run.assistantMessageId,
      ...(step.preview !== undefined ? { preview: step.preview } : {}),
      eventSequence: step.sequence,
      runId: run.id,
      sequence: record.displaySequence,
      startedAt: record.startedAt,
      state,
      stepId: step.stepId,
      threadId: run.threadId,
      timestamp: record.createdAt,
    })
  }

  async prepareAttachment(accountId: string, input: { mediaObjectId: string; name: string }) {
    // The upload preview is the only response that eagerly includes the body.
    const [part] = await this.materializeParts(accountId, [{ type: 'file', ...input }], true)
    return part
  }

  async getAttachmentText(accountId: string, threadId: string, messageId: string, partIndex: number) {
    const message = await this.getMessage(accountId, threadId, messageId)
    const part = message.parts[partIndex]
    if (!part || part.type !== 'file') throw attachmentTextNotFound()
    if (part.extractedRef) {
      if (!this.#attachmentTexts) throw attachmentTextNotFound()
      return this.#attachmentTexts.read(accountId, part.mediaObjectId, part.extractedRef)
    }
    if (part.extracted) return part.extracted
    throw attachmentTextNotFound()
  }

  private async materializeParts(
    accountId: string,
    parts: CreateChatMessageInput['parts'],
    includeText = false,
  ): Promise<ChatMessagePart[]> {
    const materialized: ChatMessagePart[] = []
    for (const part of parts) {
      if (part.type === 'text') {
        const text = part.text.trim()
        if (text) {
          materialized.push(ChatMessagePartSchema.parse({ type: 'text', text }))
        }
        continue
      }
      const mediaObject = await this.mediaObjectService.getReadyMediaObject(accountId, part.mediaObjectId)
      if (mediaObject.status !== 'ready') {
        throw new HttpError(409, 'CHAT_ATTACHMENT_NOT_READY', {
          fallbackMessage: 'Chat attachment is not ready.',
          messageKey: 'api_error_chat_attachment_not_ready',
        })
      }
      if (mediaObject.purpose !== 'chat_attachment') {
        throw new HttpError(422, 'CHAT_ATTACHMENT_PURPOSE_INVALID', {
          fallbackMessage: 'Chat attachments must be uploaded with chat_attachment purpose.',
          messageKey: 'api_error_chat_attachment_invalid',
        })
      }
      if (part.type === 'image') {
        if (mediaObject.kind !== 'image') {
          throw new HttpError(422, 'CHAT_ATTACHMENT_TYPE_INVALID', {
            fallbackMessage: 'Chat image parts must reference image media objects.',
            messageKey: 'api_error_chat_attachment_invalid',
          })
        }
        materialized.push(ChatMessagePartSchema.parse({
          type: 'image',
          mediaObjectId: mediaObject.id,
          ...(part.alt ? { alt: part.alt } : {}),
          ...(mediaObject.byteSize !== undefined ? { byteSize: mediaObject.byteSize } : {}),
          ...(mediaObject.height ? { height: mediaObject.height } : {}),
          ...(mediaObject.mimeType ? { mimeType: mediaObject.mimeType } : {}),
          ...(mediaObject.width ? { width: mediaObject.width } : {}),
        }))
        continue
      }
      const name = part.name?.trim() || this.defaultFileName(mediaObject.id, mediaObject.mimeType)
      if (isTextDocument(name, mediaObject.mimeType) && mediaObject.byteSize > DOCUMENT_MAX_BYTES) {
        throw new HttpError(422, 'ATTACHMENT_TOO_LARGE', { fallbackMessage: '单个文档附件不能超过 8 MB。' })
      }
      let extracted, extractedRef
      if (mediaObject.kind !== 'image' && isTextDocument(name, mediaObject.mimeType)) {
        const parserKey = documentTextParserKey(name, mediaObject.mimeType ?? '')
        // Only a server-verified source checksum can reuse an extraction. A
        // caller's text/reference is never accepted as authoritative input.
        const sourceHash = mediaObject.checksum && /^[a-f0-9]{64}$/.test(mediaObject.checksum) ? mediaObject.checksum : undefined
        extractedRef = sourceHash ? await this.#attachmentTexts?.find({ accountId, mediaObjectId: mediaObject.id, sourceHash, parserKey }) : undefined
        if (!extractedRef) {
          const body = await this.mediaObjectService.readBody(accountId, mediaObject.id, DOCUMENT_MAX_BYTES)
          const actualHash = attachmentTextHash(body)
          if (sourceHash && sourceHash !== actualHash) throw new HttpError(409, 'ATTACHMENT_TEXT_CORRUPT', { fallbackMessage: 'The attachment checksum changed.' })
          // Some storage drivers do not expose a SHA-256 checksum. Hashing
          // their bytes still lets us avoid a second PDF/Word extraction.
          if (!sourceHash) extractedRef = await this.#attachmentTexts?.find({ accountId, mediaObjectId: mediaObject.id, sourceHash: actualHash, parserKey })
          if (!extractedRef) {
            extracted = await extractDocumentText(body, name, mediaObject.mimeType ?? '')
            extractedRef = await this.#attachmentTexts?.save({ accountId, mediaObjectId: mediaObject.id, sourceHash: actualHash, parserKey, document: extracted })
          } else if (includeText) extracted = await this.#attachmentTexts!.read(accountId, mediaObject.id, extractedRef)
        } else if (includeText) {
          extracted = await this.#attachmentTexts!.read(accountId, mediaObject.id, extractedRef)
        }
        if (extractedRef && !includeText) extracted = undefined
      }
      materialized.push(ChatMessagePartSchema.parse({
        type: 'file',
        mediaObjectId: mediaObject.id,
        name,
        ...(extracted ? { extracted } : {}),
        ...(extractedRef ? { extractedRef } : {}),
        byteSize: mediaObject.byteSize,
        ...(mediaObject.mimeType ? { mimeType: mediaObject.mimeType } : {}),
      }))
    }
    const textLength = materialized.reduce((total, part) => total + (part.type === 'file' ? part.extractedRef?.characters ?? part.extracted?.text.length ?? 0 : 0), 0)
    if (textLength > DOCUMENT_TOTAL_TEXT) throw new HttpError(422, 'ATTACHMENT_TOTAL_TEXT_LIMIT', { fallbackMessage: '本条消息的附件文字不能超过 20 万字符，请分批发送。' })
    return materialized
  }

  /**
   * A node form thread runs only chains that work on a node form, and a canvas thread only chains
   * that work on the canvas: the thread is the target, and a chain sent to the wrong one would
   * read context it was not written for.
   */
  private assertChainTarget(thread: ChatThread, chainKey: ChainKey | undefined): void {
    if (!this.#chainAccepts || !thread.workflowId || thread.marketTrialListingId) return
    const target: ChainTarget | undefined = thread.purpose === 'node_form' ? 'node_form' : thread.purpose ? undefined : 'canvas'
    if (!target) return
    const accepts = this.#chainAccepts(chainKey ?? 'conversation.general') ?? ['canvas']
    if (accepts.includes(target)) return
    throw new HttpError(400, 'AGENT_CHAIN_TARGET_MISMATCH', {
      fallbackMessage: target === 'node_form'
        ? 'This conversation belongs to a node form; only node form chains run here.'
        : 'This chain works on a node form and runs only in that node\'s conversation.',
      messageKey: 'api_error_agent_chain_target_mismatch',
    })
  }

  /** The referenced nodes as the canvas holds them now, frozen into the message. */
  private async canvasNodesPart(accountId: string, thread: ChatThread, nodeIds: readonly string[]): Promise<ChatCanvasNodesPart> {
    if (!thread.workflowId || thread.purpose || !this.#canvasNodeFacts) {
      throw new HttpError(400, 'CANVAS_NODE_REFERENCE_INVALID', {
        fallbackMessage: 'Canvas nodes can be referenced only in a canvas conversation.',
        messageKey: 'api_error_canvas_node_reference_invalid',
      })
    }
    const read = await this.#canvasNodeFacts.read(accountId, thread.workflowId, [...new Set(nodeIds)])
    if (read.nodes.length === 0) {
      throw new HttpError(409, 'CANVAS_NODE_REFERENCE_GONE', {
        fallbackMessage: 'The referenced nodes are no longer on the canvas.',
        messageKey: 'api_error_canvas_node_reference_gone',
      })
    }
    return { type: 'canvas_nodes', nodes: read.nodes, facts: read.facts }
  }

  private async validatedFormTarget(
    accountId: string,
    thread: ChatThread,
    chainKey: ChainKey | undefined,
    submitted: NodeFormSnapshot | undefined,
  ): Promise<NodeFormSnapshot | undefined> {
    const isNodeFormRun = chainKey === 'production.node_form_revise'
    if (!isNodeFormRun && !submitted) {
      return undefined
    }
    if (!isNodeFormRun || !submitted || thread.purpose !== 'node_form' || !thread.workflowId) {
      throw new HttpError(400, 'NODE_FORM_TARGET_INVALID', {
        fallbackMessage: 'Node form context is only valid for node form assistant threads.',
      })
    }
    if (
      submitted.workflowId !== thread.workflowId ||
      (submitted.nodeId ?? undefined) !== (thread.nodeId ?? undefined)
    ) {
      throw new HttpError(400, 'NODE_FORM_TARGET_INVALID', {
        fallbackMessage: 'The submitted form does not match this assistant thread.',
      })
    }

    const cleanMediaSlots: NodeFormSnapshot['mediaSlots'] = submitted.mediaSlots.map((item) => ({
      order: item.order,
      slot: item.slot,
      slotItemId: item.slotItemId,
      source: item.source,
    }))
    const cleanTarget: NodeFormSnapshot = {
      baseHash: submitted.baseHash,
      kind: submitted.kind,
      mediaSlots: cleanMediaSlots,
      model: submitted.model,
      ...(submitted.nodeId ? { nodeId: submitted.nodeId } : {}),
      ...(submitted.nodeTitle ? { nodeTitle: submitted.nodeTitle } : {}),
      params: submitted.params,
      prompt: submitted.prompt,
      provider: submitted.provider,
      workflowId: submitted.workflowId,
    }
    const resolved: {
      mediaSlots: NodeFormSnapshot['mediaSlots']
      outputContext?: NodeFormSnapshot['outputContext']
    } = this.#nodeFormContextResolver
      ? await this.#nodeFormContextResolver.resolve(accountId, cleanTarget)
      : { mediaSlots: cleanMediaSlots }

    const mediaObjectIds = new Set<string>()
    for (const item of resolved.mediaSlots) {
      if (item.source.type === 'media_object') {
        mediaObjectIds.add(item.source.mediaObjectId)
      }
      if (item.resolvedMediaObjectId) {
        mediaObjectIds.add(item.resolvedMediaObjectId)
      }
      for (const visual of item.visualContext ?? []) {
        mediaObjectIds.add(visual.mediaObjectId)
      }
    }
    for (const visual of resolved.outputContext?.visualContext ?? []) {
      mediaObjectIds.add(visual.mediaObjectId)
    }
    if (resolved.outputContext?.selectedResource?.mediaObjectId) {
      mediaObjectIds.add(resolved.outputContext.selectedResource.mediaObjectId)
    }
    const mediaObjects = new Map((await Promise.all([...mediaObjectIds].map((mediaObjectId) =>
      this.mediaObjectService.getMediaObject(accountId, mediaObjectId)))).map((media) => [media.id, media]))

    const baseHash = nodeFormSnapshotHash(cleanTarget)
    return {
      ...cleanTarget,
      baseHash,
      mediaSlots: resolved.mediaSlots.map((item) => {
        const mediaObjectId = item.resolvedMediaObjectId ??
          (item.source.type === 'media_object' ? item.source.mediaObjectId : undefined)
        const media = mediaObjectId ? mediaObjects.get(mediaObjectId) : undefined
        return media
          ? {
              ...item,
              byteSize: media.byteSize,
              mediaKind: media.kind,
              ...(media.mimeType ? { mimeType: media.mimeType } : {}),
              ...(item.visualContext
                ? {
                    visualContext: item.visualContext.map((visual) => {
                      const visualMedia = mediaObjects.get(visual.mediaObjectId)
                      return visualMedia
                        ? {
                            ...visual,
                            byteSize: visualMedia.byteSize,
                            ...(visualMedia.mimeType ? { mimeType: visualMedia.mimeType } : {}),
                          }
                        : visual
                    }),
                  }
                : {}),
            }
          : item
      }),
      ...(resolved.outputContext
        ? {
            outputContext: {
              ...resolved.outputContext,
              visualContext: resolved.outputContext.visualContext.map((visual) => {
                const media = mediaObjects.get(visual.mediaObjectId)
                return media
                  ? {
                      ...visual,
                      byteSize: media.byteSize,
                      ...(media.mimeType ? { mimeType: media.mimeType } : {}),
                    }
                  : visual
              }),
            },
          }
        : {}),
    }
  }

  private defaultFileName(mediaObjectId: string, mimeType: string | undefined): string {
    if (!mimeType) {
      return mediaObjectId
    }
    const extension = mimeType.split('/')[1]?.split(';')[0]
    return extension ? `${mediaObjectId}.${extension}` : mediaObjectId
  }

  async getLiveSnapshot(accountId: string, threadId: string): Promise<ChatMessageSnapshotEvent | undefined> {
    const active = this.#activeExecutions.get(threadId)
    if (active && !active.controller.signal.aborted && active.run.accountId === accountId) {
      return this.#liveStreams.get(active.run.assistantMessageId)?.snapshot()
    }
    // The reply may be running on another replica.
    const remote = await this.#realtime?.liveStreams.readThread(threadId).catch(() => undefined)
    if (!remote || remote.accountId !== accountId || remote.threadId !== threadId) return undefined
    const { accountId: _owner, ...snapshot } = remote
    return snapshot
  }

  private async withLiveStream(message: ChatMessage): Promise<ChatMessage> {
    if (message.status !== 'streaming') return message
    const stream = this.#liveStreams.get(message.id)
    if (stream) {
      if (stream.owner.accountId !== message.accountId || stream.owner.threadId !== message.threadId) return message
      return { ...message, generation: { runId: stream.owner.runId, attempt: stream.owner.attempt },
        stream: stream.cursor, parts: [{ type: 'text', text: stream.text }], updatedAt: stream.updatedAt }
    }
    const remote = await this.#realtime?.liveStreams.read(message.id).catch(() => undefined)
    if (!remote || remote.accountId !== message.accountId || remote.threadId !== message.threadId) return message
    return { ...message, generation: { runId: remote.stream.runId, attempt: remote.stream.attempt },
      stream: remote.stream, parts: [{ type: 'text', text: remote.text }], updatedAt: remote.createdAt }
  }

  private publish(event: ChatEvent): void {
    if (event.type === 'chat.message.created' || event.type === 'chat.message.updated') {
      const run = this.#activeExecutions.get(event.threadId)?.run
      if (run?.assistantMessageId === event.message.id && (!event.message.generation || event.message.generation.attempt <= run.attemptCount)) {
        event = { ...event, message: { ...event.message, generation: { runId: run.id, attempt: run.attemptCount } } }
      }
      if (event.message.status !== 'streaming') {
        this.#liveStreams.get(event.message.id)?.close()
        this.#liveStreams.delete(event.message.id)
      }
    }
    this.eventPublisher.publish(event)
  }

  private resolveChainKey(value: string | undefined): ChainKey | undefined {
    if (!value) {
      return undefined
    }
    const parsed = ChainKeySchema.safeParse(value)
    if (parsed.success) {
      return parsed.data
    }
    throw new HttpError(400, 'AGENT_CHAIN_UNKNOWN', {
      fallbackMessage: `Agent chain is not known: ${value}.`,
      messageKey: 'api_error_agent_chain_unknown',
      params: { chainKey: value },
    })
  }

  private threadNotFound(): HttpError {
    return new HttpError(404, 'CHAT_THREAD_NOT_FOUND', {
      fallbackMessage: 'Chat thread not found.',
      messageKey: 'api_error_chat_thread_not_found',
    })
  }
}

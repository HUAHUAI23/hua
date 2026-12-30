import { AGENT_REF_NAMESPACE } from '@mina/contracts/modules/agent-kernel'
import type { ChatMessage, ChatMessagePart } from '@mina/contracts/modules/chat'

import type { MinaDbClient } from '../../db/client'
import type { AgentKernel } from '../../modules/agent-kernel/agent-kernel'
import type { MaterialReader, Transcript, TranscriptCard, TurnRunner, TurnTrigger } from '../../modules/agent-kernel/public/ports'
import { applicationFailure } from '../../modules/chat/chat-error-classifier'
import { ConversationRunCancelledError } from '../../modules/chat/superseded-assistant-run'
import { preserveRoomMessages } from './editroom-index'
import { purgeThreads } from '../../modules/chat/chat-thread-purge.drizzle-repository'
import type { ChatRepository } from '../../modules/chat/chat.repository'
import type { ChatService } from '../../modules/chat/chat.service'
import type { ChatRunObserver, ConversationDomain } from '../../modules/chat/conversation-context'

export const AGENT_TURN_CHAIN = 'agent.turn' as const
export const AGENT_CHAIN_JOB_KIND = 'chain_run'

const cardParts = (cards: readonly TranscriptCard[]): ChatMessagePart[] => cards.map(card => ({
  type: 'ref' as const, namespace: AGENT_REF_NAMESPACE, kind: card.kind, id: card.id,
  ...(card.version !== undefined ? { version: card.version } : {}), ...(card.label ? { label: card.label.slice(0, 500) } : {}),
}))

/** The slice of the chat runtime the kernel is driven through; nothing else of chat is touched. */
export type AgentChatRuntime = Pick<ChatService,
  'createThread' | 'chooseThreadModel' | 'renameThread' | 'createMessage' | 'getMessage' | 'startSystemRun' | 'postSystemMessage' | 'cancelAssistantMessage'
  | 'inspectAssistantRun' | 'getAttachmentText' | 'publishSignal' | 'pruneRunSteps'>

/** Reasoning segments as durable chat runs, and the session's conversation as a chat thread. */
export const createTurnRunner = (chat: AgentChatRuntime, db: MinaDbClient): TurnRunner => ({
  createConversation: async input => {
    const thread = await chat.createThread(input.accountId, { purpose: 'agent_session' }, input.userId)
    if (input.model) await chat.chooseThreadModel(input.accountId, thread.id, input.model)
    return { threadId: thread.id }
  },
  userTurn: async (session, input) => {
    const message = await chat.createMessage(session.accountId, session.userId, session.threadId,
      { parts: input.parts, ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}) },
      { locale: input.locale, placement: { chainKey: AGENT_TURN_CHAIN, ...(input.model ? { model: input.model } : {}) } })
    return { messageId: message.id }
  },
  noticeTurn: async (session, input) => {
    const result = await chat.startSystemRun(session.accountId, session.userId, session.threadId, {
      chainKey: AGENT_TURN_CHAIN, noticeParts: cardParts(input.cards), clientMessageId: input.clientMessageId, locale: input.locale,
      ...(input.model ? { model: input.model } : {}),
    })
    return { runId: result.assistantRun.id, messageId: result.assistantRun.assistantMessageId, status: result.assistantRun.status,
      ...(result.assistantRun.errorCode ? { errorCode: result.assistantRun.errorCode } : {}),
      ...(result.assistantRun.errorParams ? { errorParams: result.assistantRun.errorParams } : {}) }
  },
  inspectRun: async (session, input) => {
    const run = await chat.inspectAssistantRun(session.accountId, session.threadId, input)
    return run ? { runId: run.id, messageId: run.assistantMessageId, status: run.status,
      ...(run.errorCode ? { errorCode: run.errorCode } : {}), ...(run.errorParams ? { errorParams: run.errorParams } : {}) } : undefined
  },
  rename: async (session, title) => { await chat.renameThread(session.accountId, session.threadId, title) },
  // The conversation keeps the choice too: a segment queued without a model of its own answers with the conversation's.
  chooseModel: async (session, model) => { await chat.chooseThreadModel(session.accountId, session.threadId, model) },
  cancel: async (session, messageId) => { await chat.cancelAssistantMessage(session.accountId, session.threadId, messageId) },
  purge: async threadIds => {
    await preserveRoomMessages(db, threadIds)
    await purgeThreads(db, threadIds)
  },
  pruneProcess: (before, limit) => chat.pruneRunSteps({ purpose: 'agent_session', before, limit }),
})

export const createTranscript = (chat: AgentChatRuntime): Transcript => ({
  post: async (session, input) => {
    await chat.postSystemMessage(session.accountId, session.threadId, { parts: cardParts(input.cards), clientMessageId: input.clientMessageId })
  },
  signal: (session, kind) => chat.publishSignal(session.threadId, { namespace: AGENT_REF_NAMESPACE, kind }),
})

/** An attachment handle is `<messageId>:<partIndex>` of the message that carried the file. */
export const createMaterialReader = (chat: AgentChatRuntime): MaterialReader => ({
  read: async (session, input) => {
    const separator = input.handle.lastIndexOf(':')
    const partIndex = Number(input.handle.slice(separator + 1))
    if (separator <= 0 || !Number.isInteger(partIndex) || partIndex < 0) return undefined
    try {
      const extracted = await chat.getAttachmentText(session.accountId, session.threadId, input.handle.slice(0, separator), partIndex)
      return { text: extracted.text.slice(input.offset, input.offset + input.limit), totalCharacters: extracted.text.length }
    } catch { return undefined }
  },
  describe: async (session, handle) => {
    const separator = handle.lastIndexOf(':')
    const partIndex = Number(handle.slice(separator + 1))
    if (separator <= 0 || !Number.isInteger(partIndex) || partIndex < 0) return undefined
    // Read through the conversation the session owns, so a handle can only name a file sent in it.
    const message = await chat.getMessage(session.accountId, session.threadId, handle.slice(0, separator)).catch(() => undefined)
    const part = message?.role === 'user' ? message.parts[partIndex] : undefined
    if (part?.type === 'image') return { kind: 'image', name: part.alt || 'image', ref: part.mediaObjectId }
    if (part?.type === 'file') return { kind: part.mimeType?.startsWith('image/') ? 'image' : part.mimeType?.startsWith('video/') ? 'video' : 'file', name: part.name, ref: part.mediaObjectId }
    return undefined
  },
})

const triggerOf = (message: ChatMessage): TurnTrigger => ({
  messageId: message.id,
  ...(message.clientMessageId ? { clientMessageId: message.clientMessageId } : {}),
  role: message.role === 'user' ? 'user' : 'system',
  text: message.parts.flatMap(part => part.type === 'text' || part.type === 'document' ? [part.text] : []).join('\n').trim(),
  attachments: message.parts.flatMap((part, index): TurnTrigger['attachments'] => part.type === 'image'
    ? [{ handle: `${message.id}:${index}`, name: part.alt || 'image', kind: 'image' as const, ...(part.byteSize !== undefined ? { byteSize: part.byteSize } : {}) }]
    : part.type === 'file' ? [{ handle: `${message.id}:${index}`, name: part.name, kind: part.mimeType?.startsWith('image/') ? 'image' as const : part.mimeType?.startsWith('video/') ? 'video' as const : 'file' as const, ...(part.byteSize !== undefined ? { byteSize: part.byteSize } : {}) }] : []),
})

/**
 * How chat reaches the kernel: an `agent_session` thread asks it for each run's transcript and
 * tools, and tells it how the run ended. The kernel is bound after chat exists, so it is read
 * through a getter.
 */
export const createAgentConversationDomain = (input: {
  owner?: (threadId: string) => Promise<AgentKernel | undefined>
  kernel: () => AgentKernel | undefined
  chatRepository: Pick<ChatRepository, 'findMessageById'>
  runsPerAccount: () => number
}): ConversationDomain => ({
  chainKeys: [AGENT_TURN_CHAIN],
  runsPerAccount: input.runsPerAccount,
  messageSubmitted: async ({ message, run, thread, tx }) => {
    const kernel = await input.owner?.(thread.id) ?? input.kernel()
    if (!kernel) throw new Error('The agent kernel is unavailable for message delivery.')
    await kernel.turns.receive({ threadId: thread.id, runId: run.id, assistantMessageId: run.assistantMessageId, trigger: triggerOf(message) }, tx)
  },
  messageCommitted: async ({ message, run, thread }) => (await input.owner?.(thread.id) ?? input.kernel())?.turns.interruptCommitted(thread.id, message.id, run.id) ?? Promise.resolve(),
  context: {
    assemble: async (run, thread) => {
      const kernel = await input.owner?.(thread.id) ?? input.kernel()
      const trigger = await input.chatRepository.findMessageById({ threadId: thread.id, messageId: run.userMessageId })
      const turn = await kernel?.turns.open({
        threadId: thread.id, runId: run.id, assistantMessageId: run.assistantMessageId,
        ...(run.locale ? { locale: run.locale } : {}), ...(trigger ? { trigger: triggerOf(trigger) } : {}),
      })
      if (!kernel) throw applicationFailure('CHAT_ASSISTANT_RESPONSE_FAILED', 'The agent kernel is unavailable.')
      if (!turn) throw new ConversationRunCancelledError(run.id)
      return { kind: 'tool_loop', promptSource: 'system', session: turn, report: turn.report }
    },
  },
  runSettled: async ({ run, thread, status, tx }) => {
    await (await input.owner?.(thread.id) ?? input.kernel())?.turns.settle({
      threadId: thread.id,
      runId: run.id,
      status,
      ...(run.errorCode ? { errorCode: run.errorCode } : {}),
      ...(typeof run.errorParams?.reason === 'string' ? { errorReason: run.errorParams.reason } : {}),
    }, tx)
  },
})

/** Every finished chat run is offered to the kernel: it settles the job waiting on it, if any. */
export const createChainRunObserver = (kernel: () => AgentKernel | undefined): ChatRunObserver => ({ run, status }) => {
  if (run.chainKey === AGENT_TURN_CHAIN) return
  void kernel()?.signals.targetSettled(AGENT_CHAIN_JOB_KIND, run.id, status).catch(() => undefined)
}

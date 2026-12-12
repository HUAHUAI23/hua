import type { ChatMessage, ChatMessagePart, ChatThread } from '@mina/contracts/modules/chat'
import { estimateTokens, FREE_CHAT_LIMITS } from '@mina/contracts/modules/free-chat'
import type { MinaLocale } from '@mina/i18n'
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'
import { freeChatHistoryBudget, fitsFreeChatInput, CONTEXT_OVERHEAD_TOKENS } from './budget'

import type { ChatAssistantRun } from '../../chat/chat.repository'
import type { AssembledConversation, ConversationContextSource } from '../../chat/conversation-context'
import { ClassifiedChatAssistantError, toClassification } from '../../chat/chat-error-classifier'
import type { FreeChatRepository, LaneRecord, MessageBody } from '../free-chat.repository'
import { chunkTurns, expandOutput, type RenderedTurn } from './render'
import { planReply } from './reply-plan'
import { effectiveAutoCompaction } from './settings'
import { isContextTurn, lastOrderOf, sumTokens, turnsFromMetas, type Turn } from './turns'
import type { FreeChatCaches } from './caches'

/** Never scan more than this many message rows for one reply, however large the window. */
const META_SCAN_LIMIT = 400
const COMPACTION_CHUNK_CHARS = 200_000
const COMPACTION_KEEP = FREE_CHAT_LIMITS.compactionCheckpoints

export interface ContextWindowResolver {
  windowTokens(model: string | undefined, context?: { accountId: string; credentialSource?: CredentialSource }): Promise<number | undefined>
}

export interface AssemblerDeps {
  repository: FreeChatRepository
  caches: FreeChatCaches
  windows: ContextWindowResolver
  accountSettings(accountId: string): Promise<import('@mina/contracts/modules/free-chat').AutoCompaction | undefined>
  /** A new checkpoint landed: tell open pages. */
  onCompaction(accountId: string, threadId: string, laneId: string): void
}

const tooLarge = () => new ClassifiedChatAssistantError(toClassification('AI_CONTEXT_TOO_LARGE', 'The message and its references exceed the model context.'))

/** The shape a chain reads; free chat stores only what it needs of a message. */
const toChatMessage = (thread: ChatThread, body: MessageBody, parts: ChatMessagePart[] = body.parts): ChatMessage => ({
  id: body.id, threadId: thread.id, accountId: thread.accountId, role: body.role, status: body.status, orderIndex: body.orderIndex,
  parts: parts.length ? parts : [{ type: 'text', text: '' }], ...(body.laneId ? { laneId: body.laneId } : {}),
  createdAt: body.createdAt, updatedAt: body.updatedAt,
})

/**
 * The context source the chat runtime asks for free chat runs (docs/design/free-chat/03 §3.1):
 * the lane's prompts, frozen references, rolling summary and the turns that fit — two or three
 * reads, however long the conversation.
 */
export class FreeChatContextAssembler implements ConversationContextSource {
  constructor(private readonly deps: AssemblerDeps) {}

  async assemble(run: ChatAssistantRun, thread: ChatThread): Promise<AssembledConversation> {
    const { repository } = this.deps
    const locale: MinaLocale = run.locale ?? 'en'
    const current = await repository.findMessageMeta(thread.id, run.userMessageId)
    const lane = current?.laneId ? await repository.findLane(thread.id, current.laneId) : undefined
    if (!current || !lane) throw new ClassifiedChatAssistantError(toClassification('CHAT_ASSISTANT_RESPONSE_FAILED', 'The run has no lane.'))
    if (run.chainKey === 'conversation.compact') return this.compaction(run, thread, lane, locale)

    const [revision, references, checkpoints, conversation, account] = await Promise.all([
      lane.systemPreset ?? (lane.presetId && lane.presetRevision ? this.deps.caches.presetRevision(lane.presetId, lane.presetRevision) : undefined),
      this.deps.caches.laneReferences(lane.id),
      repository.latestCompactions([lane.id]),
      repository.findConversation(thread.accountId, thread.id),
      this.deps.accountSettings(thread.accountId),
    ])
    const checkpoint = checkpoints[0]
    const settings = effectiveAutoCompaction(lane.autoCompaction, conversation?.autoCompaction, account)
    const system = revision?.systemPrompt ?? ''
    const metas = await repository.listMessageMetas({
      threadId: thread.id, beforeOrder: current.orderIndex, limit: META_SCAN_LIMIT,
      lanes: [{ laneId: lane.id }, ...lane.seed.map(range => ({ laneId: range.laneId, fromOrder: range.fromOrder, toOrder: range.toOrder }))],
    })
    const turns = turnsFromMetas(metas).filter(isContextTurn)
      .filter(turn => !checkpoint || lastOrderOf(turn) > checkpoint.upToOrder)

    const window = await this.deps.windows.windowTokens(thread.model, { accountId: thread.accountId, credentialSource: run.credentialSource })
    const fixed = estimateTokens(system) + (checkpoint?.tokenEstimate ?? 0) + current.tokenEstimate + CONTEXT_OVERHEAD_TOKENS
    let kept = [...references]
    // Whole reference blocks go first, oldest first, when the window cannot hold them.
    while (!fitsFreeChatInput(fixed + sumBlocks(kept), window) && kept.length) kept = kept.slice(1)
    if (!fitsFreeChatInput(fixed, window)) throw tooLarge()
    const budget = freeChatHistoryBudget(fixed + sumBlocks(kept), window)

    const plan = planReply(turns, budget, settings)
    const fallback = plan.fallback
    const needed = [...plan.kept, ...plan.fold ?? [], ...fallback?.kept ?? []]
    const bodies = await this.bodies(thread, needed, run.userMessageId)
    const asMessages = (list: readonly Turn[]): ChatMessage[] => list.flatMap(turn => [turn.user.id, turn.assistant?.id])
      .flatMap(id => id && bodies.messages.get(id) ? [bodies.messages.get(id)!] : [])
    const currentMessage = bodies.messages.get(run.userMessageId)
    if (!currentMessage) throw new ClassifiedChatAssistantError(toClassification('CHAT_ASSISTANT_RESPONSE_FAILED', 'The question is missing.'))
    const report = {
      laneId: lane.id, includedTurns: plan.kept.length, omittedTurns: plan.omitted, budgetTokens: budget,
      ...(window !== undefined ? { windowTokens: window } : {}),
      references: kept.length, omittedReferences: references.length - kept.length,
      estimatedInputTokens: fixed + sumBlocks(kept) + sumTokens(plan.kept),
      ...(revision ? { presetId: revision.presetId, presetRevision: revision.revision } : {}),
      ...(checkpoint ? { compactionSeq: checkpoint.seq } : {}),
    }
    return {
      kind: 'reply',
      promptSource: lane.systemPreset || !revision?.systemPrompt.trim() ? 'system' : 'user',
      system,
      references: kept,
      ...(checkpoint ? { summary: checkpoint.summary } : {}),
      history: [...asMessages(plan.kept), currentMessage],
      report,
      ...(plan.fold?.length ? { compaction: {
        ...(checkpoint ? { previousSummary: checkpoint.summary } : {}),
        chunks: chunkTurns(plan.fold.map(turn => this.rendered(turn, bodies.raw)), locale, COMPACTION_CHUNK_CHARS),
        foldedTurns: plan.fold.length,
        detail: settings.detail,
        ...(settings.model ? { model: settings.model } : {}),
        fallbackHistory: [...asMessages(fallback?.kept ?? []), currentMessage],
        fallbackOmittedTurns: fallback?.omitted ?? 0,
        save: async (summary, meta) => {
          await repository.insertCompaction({
            laneId: lane.id, accountId: thread.accountId, upToOrder: lastOrderOf(plan.fold!.at(-1)!),
            foldedTurns: (checkpoint?.foldedTurns ?? 0) + plan.fold!.length, summary, tokenEstimate: estimateTokens(summary),
            trigger: plan.trigger ?? 'auto', keep: COMPACTION_KEEP, runId: meta.runId, ...(meta.model ? { model: meta.model } : {}),
          })
          this.deps.onCompaction(thread.accountId, thread.id, lane.id)
        },
      } } : {}),
    }
  }

  /** A compression run: the lane's frozen compress source, or (manual) its uncompacted turns. */
  private async compaction(run: ChatAssistantRun, thread: ChatThread, lane: LaneRecord, locale: MinaLocale): Promise<AssembledConversation> {
    const { repository } = this.deps
    const [request] = await repository.loadMessages(thread.id, [run.userMessageId])
    const part = request?.parts[0]
    if (part?.type !== 'compress_request') throw new ClassifiedChatAssistantError(toClassification('CHAT_ASSISTANT_RESPONSE_FAILED', 'The compression request is missing.'))
    const lanes = await repository.listLanes(thread.id)
    const labels = new Map(lanes.map(item => [item.id, laneLabel(item)]))
    let turns: Turn[]
    let previousSummary: string | undefined
    if (part.purpose === 'lane_summary') {
      const ranges = lane.compressSource ?? []
      const metas = await repository.listMessageMetas({ threadId: thread.id, limit: FREE_CHAT_LIMITS.compactionInputTurns * 2,
        lanes: ranges.map(range => ({ laneId: range.laneId, fromOrder: range.fromOrder, toOrder: range.toOrder })) })
      turns = turnsFromMetas(metas).filter(isContextTurn)
    } else {
      const [checkpoint] = await repository.latestCompactions([lane.id])
      previousSummary = checkpoint?.summary
      const metas = await repository.listMessageMetas({ threadId: thread.id, beforeOrder: request!.orderIndex, limit: FREE_CHAT_LIMITS.compactionInputTurns * 2,
        lanes: [{ laneId: lane.id }, ...lane.seed.map(range => ({ laneId: range.laneId, fromOrder: range.fromOrder, toOrder: range.toOrder }))] })
      turns = turnsFromMetas(metas).filter(isContextTurn)
        .filter(turn => (!checkpoint || lastOrderOf(turn) > checkpoint.upToOrder) && (part.upToOrder === undefined || lastOrderOf(turn) <= part.upToOrder))
    }
    const bodies = await this.bodies(thread, turns)
    const rendered = turns.map(turn => ({ ...this.rendered(turn, bodies.raw), label: labels.get(turn.laneId) ?? '' }))
    return {
      kind: 'compact',
      promptSource: 'system', purpose: part.purpose, chunks: chunkTurns(rendered, locale, COMPACTION_CHUNK_CHARS), turns: turns.length, detail: part.detail,
      ...(part.focus ? { focus: part.focus } : {}), ...(previousSummary ? { previousSummary } : {}),
      report: { laneId: lane.id, compressedTurns: turns.length, inputTokens: sumTokens(turns) },
    }
  }

  /** Message bodies of the turns (and the current question), output references expanded in place. */
  private async bodies(thread: ChatThread, turns: readonly Turn[], currentId?: string) {
    const ids = [...new Set([...turns.flatMap(turn => [turn.user.id, ...(turn.assistant ? [turn.assistant.id] : [])]), ...(currentId ? [currentId] : [])])]
    const raw = new Map((await this.deps.repository.loadMessages(thread.id, ids)).map(body => [body.id, body]))
    const messages = new Map<string, ChatMessage>()
    for (const body of raw.values()) messages.set(body.id, toChatMessage(thread, body, await this.expandReferences(body.parts)))
    return { raw, messages }
  }

  private async expandReferences(parts: ChatMessagePart[]): Promise<ChatMessagePart[]> {
    if (!parts.some(part => part.type === 'output_ref')) return parts
    return Promise.all(parts.map(async (part): Promise<ChatMessagePart> => {
      if (part.type !== 'output_ref') return part
      const content = await this.deps.caches.outputRevision(part.outputId, part.revision)
      // A deleted output keeps its sent revision; only a purged one is gone.
      return { type: 'text', text: content === undefined ? `@${part.name}` : expandOutput(part.name, part.revision, content) }
    }))
  }

  private rendered(turn: Turn, raw: ReadonlyMap<string, MessageBody>): RenderedTurn {
    const user = raw.get(turn.user.id)!
    const assistant = turn.assistant ? raw.get(turn.assistant.id) : undefined
    return { user, ...(assistant ? { assistant } : {}) }
  }
}

const sumBlocks = (blocks: readonly string[]): number => blocks.reduce((total, block) => total + estimateTokens(block), 0)

export const laneLabel = (lane: Pick<LaneRecord, 'ordinal' | 'name'>): string => lane.name ? `#${lane.ordinal} · ${lane.name}` : `#${lane.ordinal}`

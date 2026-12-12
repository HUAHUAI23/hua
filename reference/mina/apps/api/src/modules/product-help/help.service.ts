/**
 * Help conversations. A send streams one turn; the turn runs to its end and
 * is saved even if the person closes the card. Without a usable model the
 * turn is a document search, with the same recovery any AI feature offers.
 */
import { generateText, type ModelMessage, type UserContent } from 'ai'
import type {
  HelpActivity, HelpAssistantPart, HelpBootstrap, HelpCompaction, HelpContext, HelpConversation, HelpConversationDetail,
  HelpLocale, HelpMessage, HelpMessagePart, HelpProgress, HelpRetrieval, HelpSection, HelpStreamEvent, HelpTrial, HelpUnavailable, SendHelpMessage,
} from '@mina/contracts/modules/product-help'

import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { runHelpTurn, type HelpTurnResult } from './agent/help-agent'
import { buildLexicalIndex } from './domain/ranking'
import { answerParts } from './domain/markers'
import { isHelpDestination } from './domain/destinations'
import { settingsView, type HelpContentSnapshot, type HelpContentStore, type SnapshotSection } from './content/snapshot'
import { helpErrors } from './help-errors'
import type { ConversationRow, HelpRepository, MessageRow } from './help.repository'
import { HelpModelUnavailableError, type HelpAccessGuard, type HelpAnswerModel, type HelpMedia, type HelpModelAccess } from './ports'
import type { HelpRetriever } from './retrieval/retriever'

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`
const FLUSH_MS = 800
/** A turn that stopped writing this long ago died with its process. */
const STALE_MS = 10 * 60_000
const SEARCH_RESULTS = 5
/** Fold older turns once a conversation fills this share of the model's window. */
const COMPACT_AT = 0.6
const KEEP_RECENT = 2

const emptySnapshot = (): HelpContentSnapshot => ({ releaseId: undefined, settings: settingsView(undefined), articles: [], sections: new Map(), lexical: buildLexicalIndex([]) })

const userText = (parts: readonly HelpMessagePart[]) => parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
const titleOf = (text: string) => { const line = text.trim().split(/\r?\n/)[0] ?? ''; return line.length > 60 ? `${line.slice(0, 60)}…` : line || 'Help' }
const sectionView = (section: SnapshotSection): HelpSection => ({
  sectionId: section.sectionId, articleKey: section.articleKey, title: section.title, headingPath: section.headingPath, body: section.body, areas: section.areas,
})
const estimateTokens = (text: string) => Math.ceil(text.length / 3)

/** A channel the turn writes to and the request reads from; the turn never waits for the reader. */
class EventChannel implements AsyncIterable<HelpStreamEvent> {
  #queue: HelpStreamEvent[] = []
  #wake: (() => void) | undefined
  #closed = false
  push(event: HelpStreamEvent) { if (this.#closed) return; this.#queue.push(event); this.#wake?.() }
  close() { this.#closed = true; this.#wake?.() }
  async *[Symbol.asyncIterator]() {
    while (true) {
      if (this.#queue.length) { yield this.#queue.shift()!; continue }
      if (this.#closed) return
      await new Promise<void>(resolve => { this.#wake = resolve })
      this.#wake = undefined
    }
  }
}

export class HelpService {
  readonly #running = new Map<string, AbortController>()

  constructor(
    private readonly repository: HelpRepository,
    private readonly store: HelpContentStore,
    private readonly retriever: HelpRetriever,
    private readonly models: HelpModelAccess,
    private readonly guard: HelpAccessGuard,
    private readonly media: HelpMedia,
  ) {}

  /* ---------- reading ---------- */

  async bootstrap(actor: AuthActor, area: string, locale: HelpLocale): Promise<HelpBootstrap> {
    const content = await this.store.active()
    const suggestions = content?.settings.suggestions[`${locale}:${area}`] ?? content?.settings.suggestions[`${locale}:general`] ?? []
    try {
      const model = await this.models.resolve({ accountId: actor.accountId, userId: actor.userId, recommendedModel: content?.settings.recommendedModel })
      return { suggestions, answering: { mode: 'agent', ...(model.modelId ? { model: model.modelId } : {}), source: model.credentialSource }, published: Boolean(content) }
    } catch (error) {
      return { suggestions, answering: { mode: 'search', unavailable: this.unavailableOf(error) }, published: Boolean(content) }
    }
  }

  async conversations(actor: AuthActor): Promise<HelpConversation[]> {
    return (await this.repository.listConversations(actor.accountId)).map(conversationView)
  }

  async conversation(actor: AuthActor, id: string): Promise<HelpConversationDetail> {
    const conversation = await this.repository.findConversation(actor.accountId, id)
    if (!conversation) throw helpErrors.notFound()
    const [messages, compactions] = await Promise.all([this.repository.messages(id), this.repository.compactions(id)])
    const ratings = await this.repository.ratings(messages.filter(message => message.role === 'assistant').map(message => message.id))
    return {
      conversation: conversationView(conversation),
      messages: messages.map(message => messageView(message, ratings.get(message.id))),
      compactions: compactions.map((row): HelpCompaction => ({ throughMessageId: row.throughMessageId, summary: row.summary, createdAt: row.createdAt.toISOString() })),
    }
  }

  async updateConversation(actor: AuthActor, id: string, patch: { title?: string | undefined; model?: string | null | undefined }): Promise<HelpConversation> {
    const updated = await this.repository.updateConversation(actor.accountId, id, {
      ...(patch.title !== undefined ? { title: patch.title } : {}), ...(patch.model !== undefined ? { model: patch.model } : {}),
    })
    if (!updated) throw helpErrors.notFound()
    return conversationView(updated)
  }

  async deleteConversation(actor: AuthActor, id: string): Promise<void> {
    if (!await this.repository.deleteConversation(actor.accountId, id)) throw helpErrors.notFound()
  }

  async article(key: string, locale: HelpLocale) {
    const content = await this.store.active()
    const article = content?.articles.find(entry => entry.key === key && entry.locale === locale) ?? content?.articles.find(entry => entry.key === key)
    if (!article) throw helpErrors.notFound()
    return article
  }

  async feedback(actor: AuthActor, messageId: string, rating: 'up' | 'down' | null, note: string | undefined): Promise<void> {
    const message = await this.repository.findMessage(actor.accountId, messageId)
    if (!message) throw helpErrors.notFound()
    if (message.role !== 'assistant') throw helpErrors.notAnswer()
    await this.repository.saveFeedback(actor.accountId, messageId, rating, note)
  }

  async cancel(actor: AuthActor, messageId: string): Promise<void> {
    if (!await this.repository.cancelMessage(actor.accountId, messageId)) throw helpErrors.messageNotCancellable()
    this.#running.get(messageId)?.abort()
  }

  /* ---------- sending ---------- */

  async send(actor: AuthActor, input: SendHelpMessage): Promise<AsyncIterable<HelpStreamEvent>> {
    const text = userText(input.parts)
    let conversation: ConversationRow | undefined
    let created = false
    if (input.conversationId) {
      conversation = await this.repository.findConversation(actor.accountId, input.conversationId)
      if (!conversation) throw helpErrors.notFound()
    } else {
      conversation = await this.repository.createConversation({
        id: newId('help_conv'), accountId: actor.accountId, userId: actor.userId, title: titleOf(text), model: input.model ?? null,
      })
      created = true
    }
    const history = await this.repository.messages(conversation.id)
    const [question, answer] = await this.repository.appendMessages(conversation.id, [
      { id: newId('help_msg'), accountId: actor.accountId, role: 'user', parts: input.parts, context: input.context, status: 'complete' },
      { id: newId('help_msg'), accountId: actor.accountId, role: 'assistant', parts: [], status: 'streaming' },
    ])
    const channel = new EventChannel()
    if (created) channel.push({ type: 'conversation', conversation: conversationView(conversation) })
    channel.push({ type: 'message', message: messageView(question!) })
    channel.push({ type: 'message', message: messageView(answer!) })
    channel.push({ type: 'progress', messageId: answer!.id, phase: 'preparing' })
    const controller = new AbortController()
    this.#running.set(answer!.id, controller)
    void this.answer({ actor, conversation, history, question: question!, answerId: answer!.id, context: input.context, text, channel, signal: controller.signal })
      .catch(async (error: unknown) => {
        // Anything the turn did not handle itself still ends the answer, with the reason.
        const final = await this.finish(answer!.id, { status: 'failed', unavailable: this.models.describe(error) }).catch(() => undefined)
        if (final) channel.push({ type: 'done', message: final })
      })
      .finally(() => { this.#running.delete(answer!.id); channel.close() })
    return channel
  }

  private async answer(turn: {
    actor: AuthActor; conversation: ConversationRow; history: MessageRow[]; question: MessageRow; answerId: string
    context: HelpContext; text: string; channel: EventChannel; signal: AbortSignal
  }): Promise<void> {
    const { actor, channel } = turn
    const progress = (phase: HelpProgress) => channel.push({ type: 'progress' as const, messageId: turn.answerId, phase })
    const content = await this.store.active().catch(() => undefined) ?? emptySnapshot()
    const payer = { accountId: actor.accountId, callId: () => newId('help_call') }
    let model: HelpAnswerModel
    try {
      progress('connecting')
      model = await this.models.resolve({ accountId: actor.accountId, userId: actor.userId, model: turn.conversation.model ?? undefined, recommendedModel: content.settings.recommendedModel })
      await this.guard.assertAllowed(actor.accountId, model.credentialSource)
    } catch (error) {
      progress('searching')
      return this.searchInstead(turn, content, payer, this.unavailableOf(error))
    }

    progress('preparing')
    let text = ''
    let flushedAt = Date.now()
    let flushing: Promise<void> = Promise.resolve()
    const activities: HelpActivity[] = []
    const flush = (force = false) => {
      if (!force && Date.now() - flushedAt < FLUSH_MS) return flushing
      flushedAt = Date.now()
      const parts: HelpMessagePart[] = [...activities.map(activity => ({ type: 'activity' as const, activity })), ...(text ? [{ type: 'text' as const, text }] : [])]
      flushing = flushing.then(async () => {
        // Cancelled from another replica: stop this one too.
        if (!await this.repository.updateStreamingMessage(turn.answerId, { parts, activities, model: model.modelId ?? null })) this.#running.get(turn.answerId)?.abort()
      }).catch(() => undefined)
      return flushing
    }
    const callId = newId('help_call')
    await this.repository.beginCall({ id: callId, accountId: actor.accountId, conversationId: turn.conversation.id, messageId: turn.answerId,
      purpose: 'answer', credentialSource: model.credentialSource, providerName: model.providerName, modelId: model.modelId ?? null, startedAt: new Date() })
    try {
      const images = model.readsImages ? await this.imagesOf(actor.accountId, turn.question.parts) : []
      const history = await this.historyFor(turn, content, model)
      const result = await runHelpTurn({
        content, model, context: turn.context, history, text: turn.text, images, payer,
        retriever: this.retriever, signal: turn.signal,
        imagesAttached: turn.question.parts.filter(part => part.type === 'image').length,
        onProgress: phase => progress(phase),
        onText: delta => { text += delta; channel.push({ type: 'delta', messageId: turn.answerId, text: delta }); void flush() },
        onActivity: activity => { activities.push(activity); channel.push({ type: 'activity', messageId: turn.answerId, activity }); void flush(true) },
      })
      await flushing
      const settled = await this.models.settle({ accountId: actor.accountId, callId, model, inputTokens: result.inputTokens, outputTokens: result.outputTokens })
        .catch((error: unknown) => ({ error }))
      await this.repository.finishCall(callId, {
        inputTokens: result.inputTokens, outputTokens: result.outputTokens,
        ...('error' in settled ? { errorCode: 'HELP_BILLING_FAILED' } : settled.chargedCredits !== undefined ? { chargedCredits: settled.chargedCredits } : {}),
      })
      const final = await this.finish(turn.answerId, {
        parts: [...activities.map(activity => ({ type: 'activity' as const, activity })), ...this.partsOf(result)],
        status: turn.signal.aborted ? 'cancelled' : 'complete', mode: 'agent', model: model.modelId ?? null, retrieval: result.retrieval,
        activities, usage: { inputTokens: result.inputTokens, outputTokens: result.outputTokens, credentialSource: model.credentialSource },
      })
      if (final) channel.push({ type: 'done', message: final })
    } catch (error) {
      await flushing
      const cancelled = turn.signal.aborted
      await this.repository.finishCall(callId, { errorCode: cancelled ? 'HELP_CANCELLED' : 'HELP_ANSWER_FAILED' }).catch(() => undefined)
      const final = await this.finish(turn.answerId, {
        parts: [...activities.map(activity => ({ type: 'activity' as const, activity })), ...(text ? [{ type: 'text' as const, text }] : [])],
        status: cancelled ? 'cancelled' : 'failed', mode: 'agent', model: model.modelId ?? null, activities,
        ...(cancelled ? {} : { unavailable: this.models.describe(error, model) }),
      })
      if (final) channel.push({ type: 'done', message: final })
    }
  }

  /** No model to answer with: the sections the person's words find, and why there is no answer. */
  private async searchInstead(turn: { actor: AuthActor; answerId: string; context: HelpContext; text: string; channel: EventChannel; signal: AbortSignal },
    content: HelpContentSnapshot, payer: { accountId: string; callId: () => string }, unavailable: HelpUnavailable): Promise<void> {
    let sections: SnapshotSection[] = []
    let retrieval: HelpRetrieval = { mode: 'lexical' }
    try {
      const found = await this.retriever.search(content, { query: turn.text, locale: turn.context.locale, area: turn.context.area, limit: SEARCH_RESULTS, payer, signal: turn.signal })
      sections = found.sections
      retrieval = found.retrieval
    } catch { /* The answer still says why there is no AI answer. */ }
    const final = await this.finish(turn.answerId, {
      parts: [{ type: 'sections', sections: sections.map(sectionView) }], status: 'complete', mode: 'search', retrieval, unavailable,
    })
    if (final) turn.channel.push({ type: 'done', message: final })
  }

  private async finish(id: string, patch: Parameters<HelpRepository['updateMessage']>[1]): Promise<HelpMessage | undefined> {
    const row = await this.repository.updateMessage(id, patch)
    return row ? messageView(row) : undefined
  }

  private partsOf(result: HelpTurnResult): HelpAssistantPart[] {
    return answerParts(result.text, {
      section: id => {
        const section = result.seen.get(id)
        return section ? { sectionId: section.sectionId, articleKey: section.articleKey, title: section.title, headingPath: section.headingPath } : undefined
      },
      destination: isHelpDestination,
    })
  }

  private unavailableOf(error: unknown): HelpUnavailable {
    return error instanceof HelpModelUnavailableError ? error.unavailable : this.models.describe(error)
  }

  private async imagesOf(accountId: string, parts: readonly HelpMessagePart[]) {
    const ids = parts.flatMap(part => part.type === 'image' ? [part.mediaObjectId] : [])
    return Promise.all(ids.map(id => this.media.readImage(accountId, id)))
  }

  /**
   * Earlier turns in model form. When they no longer fit the model's window, the older ones are
   * folded once into a summary that is kept and shown; nothing is dropped silently.
   */
  private async historyFor(turn: { actor: AuthActor; conversation: ConversationRow; history: MessageRow[] }, content: HelpContentSnapshot, model: HelpAnswerModel): Promise<ModelMessage[]> {
    const compactions = await this.repository.compactions(turn.conversation.id)
    const latest = compactions[compactions.length - 1]
    let summary = latest?.summary
    let rows = turn.history.filter(row => !latest || row.position > latest.throughPosition)
    const window = model.contextWindowTokens
    const size = () => estimateTokens(JSON.stringify(rows.map(row => row.parts)) + (summary ?? '')) + estimateTokens(content.articles.map(article => article.title + article.summary).join('\n'))
    if (window && size() > window * COMPACT_AT && rows.length > KEEP_RECENT) {
      const fold = rows.slice(0, rows.length - KEEP_RECENT)
      summary = await this.compact(turn, model, summary, fold)
      const through = fold[fold.length - 1]!
      await this.repository.insertCompaction({ conversationId: turn.conversation.id, throughPosition: through.position, throughMessageId: through.id, summary })
      rows = rows.slice(fold.length)
    }
    const messages: ModelMessage[] = summary
      ? [{ role: 'user', content: `Earlier in this conversation (folded into a summary to fit the model's window):\n\n${summary}` },
         { role: 'assistant', content: 'Noted.' }]
      : []
    for (const row of rows) {
      if (row.role === 'user') {
        const content: UserContent = [{ type: 'text', text: [
          row.context ? `(Asked on the page area "${row.context.area}"${row.context.errorCode ? `, from the error ${row.context.errorCode}` : ''}.)` : '',
          userText(row.parts),
        ].filter(Boolean).join('\n') }]
        const images = row.parts.filter(part => part.type === 'image')
        if (images.length && model.readsImages) {
          for (const image of await this.imagesOf(turn.actor.accountId, images).catch(() => [])) content.push({ type: 'image', image: image.bytes, mediaType: image.mimeType })
        } else if (images.length) {
          content.push({ type: 'text', text: `(They attached ${images.length} image(s) here; the current model cannot see images.)` })
        }
        messages.push({ role: 'user', content })
      } else {
        const said = assistantText(row)
        if (said) messages.push({ role: 'assistant', content: said })
      }
    }
    return messages
  }

  private async compact(turn: { actor: AuthActor; conversation: ConversationRow }, model: HelpAnswerModel, previous: string | undefined, rows: readonly MessageRow[]): Promise<string> {
    const transcript = rows.map(row => `${row.role === 'user' ? 'Person' : 'Help'}: ${row.role === 'user' ? userText(row.parts) : assistantText(row)}`).join('\n\n')
    const callId = newId('help_call')
    await this.repository.beginCall({ id: callId, accountId: turn.actor.accountId, conversationId: turn.conversation.id, purpose: 'compaction',
      credentialSource: model.credentialSource, providerName: model.providerName, modelId: model.modelId ?? null, startedAt: new Date() })
    const result = await model.admit(new AbortController().signal, signal => generateText({
      model: model.create(), abortSignal: signal, maxRetries: 0,
      system: 'Fold a help conversation into a factual summary that keeps every question asked, every fact and step given, every product name, setting and error mentioned, and anything still open. Write it in the conversation\'s language.',
      prompt: `${previous ? `Summary so far:\n${previous}\n\n` : ''}Conversation:\n${transcript}`,
    }))
    const inputTokens = result.totalUsage.inputTokens ?? 0, outputTokens = result.totalUsage.outputTokens ?? 0
    const settled = await this.models.settle({ accountId: turn.actor.accountId, callId, model, inputTokens, outputTokens }).catch(() => ({}))
    await this.repository.finishCall(callId, { inputTokens, outputTokens, ...('chargedCredits' in settled && settled.chargedCredits !== undefined ? { chargedCredits: settled.chargedCredits } : {}) })
    return result.text.trim()
  }

  /* ---------- trial console ---------- */

  /** Asks once against the drafts or the active release on the administrator's own access; nothing is saved but the calls. */
  async trial(actor: AuthActor, input: HelpTrial, signal: AbortSignal): Promise<AsyncIterable<HelpStreamEvent>> {
    assertAdmin(actor)
    const content = input.content === 'draft' ? await this.store.drafts() : await this.store.active() ?? emptySnapshot()
    const channel = new EventChannel()
    const id = newId('help_trial')
    const now = new Date().toISOString()
    const message = (patch: Partial<HelpMessage>): HelpMessage => ({ id, conversationId: 'trial', role: 'assistant', parts: [], status: 'streaming', createdAt: now, ...patch })
    channel.push({ type: 'message', message: message({}) })
    const payer = { accountId: actor.accountId, callId: () => newId('help_call') }
    void (async () => {
      let model: HelpAnswerModel
      try {
        model = await this.models.resolve({ accountId: actor.accountId, userId: actor.userId, model: input.model, recommendedModel: content.settings.recommendedModel })
      } catch (error) {
        const found = await this.retriever.search(content, { query: input.question, locale: input.context.locale, area: input.context.area, limit: SEARCH_RESULTS, payer, signal })
        channel.push({ type: 'done', message: message({ status: 'complete', mode: 'search', retrieval: found.retrieval, unavailable: this.unavailableOf(error),
          parts: [{ type: 'sections', sections: found.sections.map(sectionView) }] }) })
        return
      }
      const activities: HelpActivity[] = []
      let text = ''
      const callId = newId('help_call')
      await this.repository.beginCall({ id: callId, accountId: actor.accountId, purpose: 'answer', credentialSource: model.credentialSource,
        providerName: model.providerName, modelId: model.modelId ?? null, startedAt: new Date() })
      try {
        const result = await runHelpTurn({
          content, model, context: input.context, history: [], text: input.question, images: [], imagesAttached: 0, payer, retriever: this.retriever, signal,
          onText: delta => { text += delta; channel.push({ type: 'delta', messageId: id, text: delta }) },
          onActivity: activity => { activities.push(activity); channel.push({ type: 'activity', messageId: id, activity }) },
        })
        const settled = await this.models.settle({ accountId: actor.accountId, callId, model, inputTokens: result.inputTokens, outputTokens: result.outputTokens }).catch(() => ({}))
        await this.repository.finishCall(callId, { inputTokens: result.inputTokens, outputTokens: result.outputTokens,
          ...('chargedCredits' in settled && settled.chargedCredits !== undefined ? { chargedCredits: settled.chargedCredits } : {}) })
        channel.push({ type: 'done', message: message({ status: 'complete', mode: 'agent', ...(model.modelId ? { model: model.modelId } : {}), retrieval: result.retrieval,
          parts: [...activities.map(activity => ({ type: 'activity' as const, activity })), ...this.partsOf(result)] }) })
      } catch (error) {
        await this.repository.finishCall(callId, { errorCode: 'HELP_ANSWER_FAILED' }).catch(() => undefined)
        channel.push({ type: 'done', message: message({ status: 'failed', mode: 'agent', unavailable: this.models.describe(error, model),
          parts: [...activities.map(activity => ({ type: 'activity' as const, activity })), ...(text ? [{ type: 'text' as const, text }] : [])] }) })
      }
    })().catch(() => undefined).finally(() => channel.close())
    return channel
  }
}

/** What the model said, with its marks as it wrote them, so a later turn sees its own words. */
function assistantText(row: MessageRow): string {
  return row.parts.map(part => {
    if (part.type === 'text') return part.text
    if (part.type === 'source') return `[[source:${part.section.sectionId}]]`
    if (part.type === 'go') return `[[go:${part.destination}]]`
    if (part.type === 'sections') return `(No AI answer was available; these help sections were shown: ${part.sections.map(section => [section.title, ...section.headingPath].join(' › ')).join('; ') || 'none'}.)`
    return ''
  }).join('')
}

const conversationView = (row: ConversationRow): HelpConversation => ({
  id: row.id, title: row.title, ...(row.model ? { model: row.model } : {}), createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
})

function messageView(row: MessageRow, rating?: 'up' | 'down'): HelpMessage {
  const stale = row.status === 'streaming' && Date.now() - row.updatedAt.getTime() > STALE_MS
  return {
    id: row.id, conversationId: row.conversationId, role: row.role, parts: row.parts,
    ...(row.context ? { context: row.context } : {}),
    status: stale ? 'failed' : row.status,
    ...(row.mode ? { mode: row.mode } : {}),
    ...(row.model ? { model: row.model } : {}),
    ...(row.retrieval ? { retrieval: row.retrieval } : {}),
    ...(stale ? { unavailable: { code: 'HELP_ANSWER_INTERRUPTED', messageKey: 'api_error_help_answer_interrupted' } } : row.unavailable ? { unavailable: row.unavailable } : {}),
    ...(rating ? { rating } : {}),
    createdAt: row.createdAt.toISOString(),
  }
}

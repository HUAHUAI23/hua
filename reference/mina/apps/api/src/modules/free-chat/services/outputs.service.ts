import {
  FREE_CHAT_LIMITS, type FreeChatAccountOutput, type FreeChatAccountOutputDetail, type FreeChatOutput, type FreeChatOutputSummary,
} from '@mina/contracts/modules/free-chat'

import { HttpError } from '../../../lib/http/http-error'
import type { AccountOutputRecord, FreeChatRepository, OutputRecord } from '../free-chat.repository'
import { conversationNotFound, limitReached, outputUnavailable } from '../free-chat-errors'
import { accountOutputView, outputSummaryView } from './views'
import type { FreeChatNotifier } from './notifier'
import type { FreeChatRuntime } from './ports'

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

/**
 * Outputs (docs/design/free-chat/01 §5): named text collected from a reply, editable with kept
 * revisions, and referenced from any lane of the conversation. Another conversation's output is
 * taken in as a copy when it is first referenced, so deleting its origin never changes this one.
 */
export class FreeChatOutputsService {
  constructor(private readonly repository: FreeChatRepository, private readonly runtime: FreeChatRuntime, private readonly notifier: FreeChatNotifier) {}

  async list(accountId: string, threadId: string): Promise<FreeChatOutputSummary[]> {
    await this.assertConversation(accountId, threadId)
    return (await this.repository.listOutputs(threadId)).map(outputSummaryView)
  }

  async get(accountId: string, threadId: string, outputId: string): Promise<FreeChatOutput> {
    await this.assertConversation(accountId, threadId)
    const output = await this.repository.findOutput(threadId, outputId)
    if (!output) throw outputUnavailable()
    return { ...outputSummaryView(output), content: output.content }
  }

  async collect(accountId: string, userId: string, threadId: string, input: { name: string; sourceMessageId: string; content?: string | undefined; excerpt?: { start: number; end: number } | undefined }): Promise<FreeChatOutput> {
    await this.assertConversation(accountId, threadId)
    if (await this.repository.countOutputs(threadId) >= FREE_CHAT_LIMITS.outputsPerConversation) throw limitReached('outputs', FREE_CHAT_LIMITS.outputsPerConversation)
    const message = await this.runtime.getMessage(accountId, threadId, input.sourceMessageId)
    if (message.role !== 'assistant' || message.status !== 'sent') throw outputUnavailable()
    const text = message.parts.flatMap(part => part.type === 'text' || part.type === 'reference_summary' ? [part.text] : []).join('\n\n').trim()
    const content = (input.content ?? text).slice(0, FREE_CHAT_LIMITS.outputChars)
    if (!content.trim()) throw outputUnavailable()
    const output = await this.repository.createOutput({
      id: createId('free_chat_output'), accountId, threadId, userId, name: input.name, content, sourceMessageId: message.id,
      ...(message.laneId ? { sourceLaneId: message.laneId } : {}), ...(message.versions ? { sourceVersion: message.versions.selected } : {}),
      ...(input.excerpt ? { excerpt: input.excerpt } : {}),
    })
    this.notifier.outputs(accountId, threadId)
    return { ...outputSummaryView(output), content: output.content }
  }

  async update(accountId: string, threadId: string, outputId: string, input: { name?: string | undefined; content?: string | undefined }): Promise<FreeChatOutput> {
    await this.assertConversation(accountId, threadId)
    const output = await this.repository.updateOutput(threadId, outputId, { ...input, keepRevisions: FREE_CHAT_LIMITS.outputRevisions })
    if (!output) throw outputUnavailable()
    this.notifier.outputs(accountId, threadId)
    return { ...outputSummaryView(output), content: output.content }
  }

  async remove(accountId: string, threadId: string, outputId: string): Promise<void> {
    await this.assertConversation(accountId, threadId)
    if (!await this.repository.deleteOutput(threadId, outputId)) throw outputUnavailable()
    this.notifier.outputs(accountId, threadId)
  }

  async revisions(accountId: string, threadId: string, outputId: string) {
    await this.assertConversation(accountId, threadId)
    if (!await this.repository.findOutput(threadId, outputId)) throw outputUnavailable()
    return this.repository.listOutputRevisions(outputId)
  }

  /** A revision as it was sent; still readable after the output itself was deleted. */
  async revision(accountId: string, threadId: string, outputId: string, revision: number) {
    await this.assertConversation(accountId, threadId)
    if (await this.repository.findOutputThread(outputId) !== threadId) throw outputUnavailable()
    const content = await this.repository.findOutputRevision(outputId, revision)
    if (content === undefined) throw outputUnavailable()
    return { revision, charCount: content.length, content }
  }

  /** Outputs of the account's other conversations, for the cross-conversation picker. */
  async listAccount(accountId: string, query: { q?: string | undefined; exclude?: string | undefined; project?: string | undefined; limit: number }): Promise<FreeChatAccountOutput[]> {
    const rows = await this.repository.listAccountOutputs({ accountId, limit: query.limit, ...(query.q ? { q: query.q } : {}),
      ...(query.exclude ? { excludeThreadId: query.exclude } : {}), ...(query.project ? { preferProjectId: query.project } : {}) })
    return rows.map(accountOutputView)
  }

  async getAccount(accountId: string, outputId: string): Promise<FreeChatAccountOutputDetail> {
    const output = await this.repository.findAccountOutput(accountId, outputId)
    if (!output) throw outputUnavailable()
    return { ...accountOutputView(output), content: output.content }
  }

  /**
   * This conversation's copy of another conversation's output: made on first reference, brought
   * up to the origin's latest revision when that moved on since. The copy keeps its own name.
   */
  async takeIn(accountId: string, userId: string, threadId: string, origin: AccountOutputRecord): Promise<OutputRecord> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const copy = await this.repository.findOutputCopy(threadId, origin.id)
      if (copy) {
        if ((copy.origin?.revision ?? 0) >= origin.revision) return copy
        const updated = await this.repository.updateOutput(threadId, copy.id, { content: origin.content, originRevision: origin.revision, keepRevisions: FREE_CHAT_LIMITS.outputRevisions })
        if (!updated) continue
        this.notifier.outputs(accountId, threadId)
        return updated
      }
      const existing = await this.repository.listOutputs(threadId)
      if (existing.length >= FREE_CHAT_LIMITS.outputsPerConversation) throw limitReached('outputs', FREE_CHAT_LIMITS.outputsPerConversation)
      try {
        const created = await this.repository.createOutput({
          id: createId('free_chat_output'), accountId, threadId, userId, name: freeName(origin.name, existing.map(output => output.name)), content: origin.content,
          origin: { outputId: origin.id, threadId: origin.threadId, revision: origin.revision },
        })
        this.notifier.outputs(accountId, threadId)
        return created
      } catch (error) {
        // A concurrent send took the same copy in, or the name was just taken: look again.
        if (!(error instanceof HttpError && error.code === 'FREE_CHAT_OUTPUT_NAME_TAKEN')) throw error
      }
    }
    throw outputUnavailable()
  }

  private async assertConversation(accountId: string, threadId: string) {
    if (!await this.repository.findConversation(accountId, threadId)) throw conversationNotFound()
  }
}

/** The name itself when free in this conversation, else the first free `name (n)`. */
export const freeName = (name: string, taken: readonly string[]): string => {
  const used = new Set(taken.map(item => item.toLowerCase()))
  if (!used.has(name.toLowerCase())) return name
  for (let n = 2; ; n += 1) {
    const suffix = ` (${n})`
    const candidate = `${name.slice(0, FREE_CHAT_LIMITS.outputNameChars - suffix.length).trimEnd()}${suffix}`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

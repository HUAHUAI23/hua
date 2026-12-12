import type { ModelMessage, UserModelMessage } from 'ai'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { MinaLocale } from '@mina/i18n'
import { isTextDocument } from '@mina/contracts/modules/media/document-text'

import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import type { UserModelContentPart } from '../../../chat/chat-attachment-reader'
import type { ChainRuntimeDeps } from '../chain-module'
import { withCallerContext } from '../context/caller-context'
import { historyForChain, historyForDocumentBatch } from '../context/chain-history'
import { streamChainText } from './llm-stream'

export const runLocale = (input: GenerateAssistantMessageInput): MinaLocale =>
  input.locale ?? 'en'

export const latestUserMessage = (history: ChatMessage[]): ChatMessage | undefined =>
  history.filter((message) => message.role === 'user').at(-1)

export const latestUserText = (history: ChatMessage[]): string =>
  latestUserMessage(history)?.parts.flatMap((part) => {
    if (part.type === 'text' || part.type === 'document') {
      return [part.text]
    }
    return []
  }).join('\n').trim() ?? ''

/**
 * Image/file attachments of the latest user message as model content
 * parts. Documents must not disappear when an attachment read fails;
 * image-only requests retain their existing best-effort behavior.
 */
export const latestUserAttachmentContent = async (
  deps: Pick<ChainRuntimeDeps, 'attachmentReader'>,
  input: GenerateAssistantMessageInput,
): Promise<UserModelContentPart[]> => {
  const mediaParts = latestUserMessage(input.history)?.parts
    .filter((part) => part.type === 'image' || part.type === 'file') ?? []
  if (mediaParts.length === 0) {
    return []
  }
  try {
    const content = await deps.attachmentReader.toUserContent(input.accountId, mediaParts)
    const items: UserModelContentPart[] = typeof content === 'string' ? (content.trim() ? [{ type: 'text', text: content }] : []) : content
    // One item per attachment: name each one right before it, so "图2" and upload_2 are the same
    // picture for the model instead of a position it has to count.
    if (items.length !== mediaParts.length) return items
    const zh = input.locale === 'zh-Hans'
    return items.flatMap((item, index) => [
      { type: 'text' as const, text: zh ? `[附件 ${index + 1}｜upload_${index + 1}]` : `[Attachment ${index + 1} | upload_${index + 1}]` },
      item,
    ])
  } catch (error) {
    if (mediaParts.some(part => part.type === 'file' && (part.extractedRef || part.extracted || isTextDocument(part.name, part.mimeType)))) throw error
    return []
  }
}

/**
 * How an assistant's document output is carried in history.
 *
 * `full` is the only way a chain without a document context block can
 * see what it wrote. `reference` collapses it to a one-line marker, for
 * chains that inject the document separately: otherwise the current
 * version arrives twice — once labelled as the current draft, once as
 * an unlabelled assistant turn — alongside every superseded version,
 * and the model has to guess which one it is supposed to be revising.
 */
export type HistoryDocumentParts = 'full' | 'reference'

const documentReference = (part: { protocol: string; text: string }): string =>
  `[previous ${part.protocol} output omitted: ${part.text.length} characters]`

const historyPartText = (
  part: ChatMessage['parts'][number],
  role: ChatMessage['role'],
  documentParts: HistoryDocumentParts,
): string[] => {
  if (part.type === 'text') {
    return [part.text]
  }
  if (part.type === 'document') {
    // A document the *user* sent is source material, never an echo.
    return [role === 'assistant' && documentParts === 'reference'
      ? documentReference(part)
      : part.text]
  }
  if (part.type === 'canvas_nodes') {
    // The canvas nodes the person had selected, as the canvas held them when the message was sent.
    return [part.facts]
  }
  if (part.type === 'error') {
    // An application notice about a failed turn, not something the assistant said or produced.
    return [`[This turn failed without a result: ${part.message}]`]
  }
  if (part.type === 'node_form_proposal') {
    const changes = part.changes.map((change) => {
      if (change.field === 'prompt') return `prompt -> ${change.after}`
      if (change.field === 'model') return `model -> ${change.after.kind}/${change.after.provider}/${change.after.model}`
      if (change.field === 'param') return `param.${change.key} -> ${JSON.stringify(change.after)}`
      if (change.field === 'media_add') {
        return `media.${change.slot} -> ${change.after.present ? `add @${change.after.item.refKey}` : 'remove added asset'}`
      }
      return `media.${change.slot} -> ${JSON.stringify(change.after)}`
    }).join('\n')
    return [`[node form proposal; compare with the current snapshot to infer whether it was applied]\n${part.summary}\n${changes}`]
  }
  return []
}

/**
 * Chat history as model messages. Text everywhere; attachments are
 * included only for the latest user message when the chain declares
 * the attachments context need. `excludeLatestUser` drops the latest
 * user message so chains that frame the current input themselves can
 * prepend conversational context without duplicating it.
 */
export const chainModelMessages = async (
  deps: Pick<ChainRuntimeDeps, 'attachmentReader'>,
  input: GenerateAssistantMessageInput,
  options: {
    documentParts?: HistoryDocumentParts
    excludeLatestUser?: boolean
    includeAttachments: boolean
  },
): Promise<ModelMessage[]> => {
  const latest = latestUserMessage(input.history)
  const messages: ModelMessage[] = []
  for (const message of input.history) {
    if (message.role === 'system') {
      continue
    }
    if (options.excludeLatestUser && message.id === latest?.id) {
      continue
    }
    const text = message.parts
      .flatMap((part) => historyPartText(part, message.role, options.documentParts ?? 'full'))
      .join('\n')
      .trim()
    if (message.role === 'assistant') {
      if (text) {
        messages.push({ role: 'assistant', content: text })
      }
      continue
    }
    const attachmentContent = options.includeAttachments && message.id === latest?.id
      ? await latestUserAttachmentContent(deps, input)
      : []
    if (!text && attachmentContent.length === 0) {
      continue
    }
    const content: UserModelMessage['content'] = attachmentContent.length === 0
      ? [{ type: 'text', text }]
      : [...(text ? [{ type: 'text' as const, text }] : []), ...attachmentContent]
    messages.push({ role: 'user', content })
  }
  return messages
}

type ConfiguredHistoryDeps = Pick<
  ChainRuntimeDeps,
  'attachmentReader' | 'contextSettingsService' | 'llmTrace' | 'modelFactory' | 'timeoutMs'
>

interface ConfiguredHistoryOptions {
  chainKey: ChainKey
  defaultHistoryEnabled: boolean
  /** Defaults to `full`; see {@link HistoryDocumentParts}. */
  documentParts?: HistoryDocumentParts
  excludeLatestUser?: boolean
  includeAttachments: boolean
  /** Limit screenplay conversation turns to the selected script batch. */
  documentBatchId?: string
  /**
   * Keep only this chain's own turns. A pipeline thread carries every
   * stage; a stage that reads the whole thread pays for the others and
   * takes their instructions as its own.
   */
  scopeToChain?: boolean
}

const textFromMessage = (message: ChatMessage, documentParts: HistoryDocumentParts): string =>
  message.parts.flatMap((part) => {
    if (part.type === 'image') {
      return ['[historical image omitted]']
    }
    if (part.type === 'file') {
      return [`[historical file omitted${part.name ? `: ${part.name}` : ''}]`]
    }
    return historyPartText(part, message.role, documentParts)
  }).join('\n').trim()

const transcriptForSummary = (messages: ChatMessage[], documentParts: HistoryDocumentParts): string =>
  messages.map((message) => {
    const text = textFromMessage(message, documentParts)
    return text ? `${message.role.toUpperCase()}:\n${text}` : undefined
  }).filter(Boolean).join('\n\n---\n\n')

const historyCharacterCount = (messages: ChatMessage[], documentParts: HistoryDocumentParts): number =>
  messages.reduce((total, message) => total + textFromMessage(message, documentParts).length, 0)

const historyOverrideFor = (
  settings: Awaited<ReturnType<ChainRuntimeDeps['contextSettingsService']['resolve']>>,
  chainKey: ChainKey,
) => settings.chainOverrides.find((override) => override.chainKey === chainKey)

export const effectiveHistoryPolicy = (
  settings: Awaited<ReturnType<ChainRuntimeDeps['contextSettingsService']['resolve']>>,
  chainKey: ChainKey,
  defaultHistoryEnabled: boolean,
) => {
  const override = historyOverrideFor(settings, chainKey)
  const enabled = override?.historyMode === 'enabled'
    ? true
    : override?.historyMode === 'disabled'
      ? false
      : defaultHistoryEnabled && settings.defaults.historyEnabled
  return {
    compression: settings.defaults.compression,
    enabled,
    limit: override?.historyMessageLimit ?? settings.defaults.historyMessageLimit,
  }
}

const latestOnlyHistory = (input: GenerateAssistantMessageInput, excludeLatestUser: boolean | undefined): ChatMessage[] => {
  if (excludeLatestUser) {
    return []
  }
  const latest = latestUserMessage(input.history)
  return latest ? [latest] : []
}

const candidateHistory = (input: GenerateAssistantMessageInput, excludeLatestUser: boolean | undefined): ChatMessage[] => {
  const latest = latestUserMessage(input.history)
  return input.history.filter((message) => {
    if (message.role === 'system') {
      return false
    }
    return !(excludeLatestUser && message.id === latest?.id)
  })
}

const compactHistory = async (
  deps: ConfiguredHistoryDeps,
  input: GenerateAssistantMessageInput,
  options: Pick<ConfiguredHistoryOptions, 'chainKey' | 'documentParts' | 'includeAttachments'>,
  prompt: string,
  olderMessages: ChatMessage[],
  recentMessages: ChatMessage[],
): Promise<ModelMessage[]> => {
  const documentParts = options.documentParts ?? 'full'
  const transcript = transcriptForSummary(olderMessages, documentParts)
  if (!transcript) {
    return chainModelMessages(deps, { ...input, history: recentMessages }, {
      documentParts,
      includeAttachments: options.includeAttachments,
    })
  }

  try {
    const summary = await streamChainText(deps, input, {
      data: {
        chainKey: options.chainKey,
        messageCount: olderMessages.length,
        recentCount: recentMessages.length,
      },
      messages: [{
        role: 'user',
        content: [{ type: 'text' as const, text: `Earlier conversation transcript:\n\n${transcript}` }],
      }],
      purpose: 'compact',
      stepId: 'context.compact',
      system: prompt,
    })
    const recent = await chainModelMessages(deps, { ...input, history: recentMessages }, {
      documentParts,
      includeAttachments: options.includeAttachments,
    })
    return [
      {
        role: 'user',
        content: [{
          type: 'text',
          text: `Earlier conversation summary for context only; this is not a new user request:\n${summary}`,
        }],
      },
      ...recent,
    ]
  } catch {
    return chainModelMessages(deps, { ...input, history: recentMessages }, {
      documentParts,
      includeAttachments: options.includeAttachments,
    })
  }
}

/**
 * Chain history with account defaults, chain overrides and optional
 * compression applied. Historical attachments are always omitted; only
 * the latest user message may carry binary content.
 */
export const configuredChainModelMessages = async (
  deps: ConfiguredHistoryDeps,
  input: GenerateAssistantMessageInput,
  options: ConfiguredHistoryOptions,
): Promise<ModelMessage[]> => withCallerContext(input, await configuredHistoryMessages(deps, input, options))

const configuredHistoryMessages = async (
  deps: ConfiguredHistoryDeps,
  input: GenerateAssistantMessageInput,
  options: ConfiguredHistoryOptions,
): Promise<ModelMessage[]> => {
  const batchScopedHistory = options.documentBatchId
    ? historyForDocumentBatch(input.history, options.documentBatchId)
    : input.history
  const scoped = options.scopeToChain
    ? { ...input, history: historyForChain(batchScopedHistory, options.chainKey) }
    : batchScopedHistory === input.history ? input : { ...input, history: batchScopedHistory }
  const settings = await deps.contextSettingsService.resolve(input.accountId)
  const policy = effectiveHistoryPolicy(settings, options.chainKey, options.defaultHistoryEnabled)
  if (!policy.enabled) {
    const history = latestOnlyHistory(scoped, options.excludeLatestUser)
    return chainModelMessages(deps, { ...scoped, history }, {
      ...(options.documentParts ? { documentParts: options.documentParts } : {}),
      includeAttachments: options.includeAttachments,
    })
  }

  const candidates = candidateHistory(scoped, options.excludeLatestUser)
  const recentMessages = candidates.slice(-policy.limit)
  const exceedsCompressionThreshold = candidates.length > policy.compression.thresholdMessages ||
    historyCharacterCount(candidates, options.documentParts ?? 'full') > policy.compression.thresholdCharacters
  const shouldCompact = policy.compression.enabled &&
    exceedsCompressionThreshold &&
    candidates.length > recentMessages.length
  if (!shouldCompact) {
    return chainModelMessages(deps, { ...scoped, history: recentMessages }, {
      ...(options.documentParts ? { documentParts: options.documentParts } : {}),
      includeAttachments: options.includeAttachments,
    })
  }

  const olderMessages = candidates.slice(0, -policy.limit)
  return compactHistory(
    deps,
    scoped,
    {
      chainKey: options.chainKey,
      ...(options.documentParts ? { documentParts: options.documentParts } : {}),
      includeAttachments: options.includeAttachments,
    },
    policy.compression.prompt,
    olderMessages,
    recentMessages,
  )
}

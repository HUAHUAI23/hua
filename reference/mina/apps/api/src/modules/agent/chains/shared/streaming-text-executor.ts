import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import { assertModelOutputSize } from '../../../../lib/ai/model-errors'
import { ModelCallBudget } from '../../../../lib/ai/call-policy'
import type { ChatMessagePart, ScriptBatchIntent } from '@mina/contracts/modules/chat'
import type { ScriptBatchSummary } from '@mina/contracts/modules/series/script-batch'

import type { ChainContextNeeds, ChainExecutor, ChainPrompts, ChainRuntimeDeps } from '../../core/chain-module'
import { buildChainContext } from '../../core/context/chain-context'
import { buildDocumentRunFrame } from '../../core/context/document-run-frame'
import { assembleSystemForChain } from '../../core/prompting/assemble-prompt'
import { clampAssistantText, streamChainText } from '../../core/runtime/llm-stream'
import { configuredChainModelMessages, runLocale } from '../../core/runtime/messages'
import { parseWithRepair } from '../../core/runtime/protocol-completion'
import { parseScreenplayOutputEnvelope, screenplayOutlineProtocol } from '../writing/screenplay/output-envelope'
import { sourceNormalization, sourceNormalizationProtocol } from '../writing/screenplay/source-normalization'
import { generateSourceMetadata } from '../writing/screenplay/source-metadata'
import { resolveSourceNormalization } from '../writing/screenplay/source-boundaries'
import type { ReferenceFocus } from '@mina/contracts/modules/reference-video'
import { referenceBriefFor, referenceStepLayersText } from '../../core/context/reference-brief'

const MAX_DOCUMENT_PART_CHARS = 500_000

export const scriptBatchMetadata = (
  options: ScriptBatchIntent | undefined,
  summary?: ScriptBatchSummary,
  batchId?: string,
): { id?: string; index: number; label: string; summary?: ScriptBatchSummary } | undefined => {
  if (!options) {
    return undefined
  }
  const candidate = Number(options.batchIndex)
  const index = Number.isSafeInteger(candidate) && candidate > 0 && candidate <= 10_000
    ? candidate
    : 1
  const requestedLabel = typeof options.batchLabel === 'string' ? options.batchLabel.trim() : ''
  return {
    ...(batchId ? { id: batchId } : {}),
    index,
    label: (requestedLabel || `Batch ${index}`).slice(0, 200),
    ...(summary ? { summary } : {}),
  }
}

/**
 * Executor for chains whose deliverable is the model's text itself:
 * tokens stream straight into the assistant message and the trimmed
 * result becomes the final text part. Shared by plain conversation
 * and the markdown writing chains.
 *
 * When the run carries a `documentTarget`, two behaviors switch on:
 * the target's current draft (plus any declared context documents) is
 * injected ahead of the conversation so instructions refine the draft
 * instead of restarting it, and the output is promoted to a document
 * part so the chat runtime can land it as a new document version.
 */
export const createStreamingTextExecutor = (
  chainKey: ChainKey,
  prompts: ChainPrompts,
  deps: ChainRuntimeDeps,
  options: {
    contextNeeds?: ChainContextNeeds
    defaultHistoryEnabled: boolean
    structuredScreenplay?: boolean
    /** The reference-video layers this chain follows, when the episode follows a reference. */
    referenceLayers?: readonly ReferenceFocus[]
  } = { defaultHistoryEnabled: true },
): ChainExecutor => async (input, onDelta) => {
  const locale = runLocale(input)
  const scriptBatchIntent = input.run?.runIntent?.mode === 'append'
    ? input.run.runIntent.scriptBatch
    : undefined
  const structuredScreenplay = options.structuredScreenplay === true && scriptBatchIntent?.outline === true
  let system = await assembleSystemForChain(deps, input, chainKey, prompts)
  let normalization: ReturnType<typeof sourceNormalization> | undefined
  const wantsDocuments = Boolean(input.run?.documentTarget) ||
    Boolean(options.contextNeeds?.documents)
  const targetBatchId = input.run?.documentTarget?.docType === 'script_batch'
    ? input.run.documentTarget.batchId
    : undefined
  const messages = await configuredChainModelMessages(deps, input, {
    chainKey,
    defaultHistoryEnabled: options.defaultHistoryEnabled,
    // When the draft is injected below, history carrying it again would
    // put two versions of the same document in front of the model.
    ...(wantsDocuments ? { documentParts: 'reference' as const } : {}),
    ...(targetBatchId ? { documentBatchId: targetBatchId, scopeToChain: true } : {}),
    includeAttachments: true,
  })
  const documentMessages: Array<{ content: string; role: 'user' }> = []
  if (wantsDocuments && options.contextNeeds) {
    const context = await buildChainContext(deps, input, options.contextNeeds)
    // A targeted run works on exactly what the user scoped it to: the
    // selected excerpt, or the whole document when nothing is
    // selected. Untargeted runs still get their declared documents.
    if (structuredScreenplay && targetBatchId && scriptBatchIntent?.preserveSource !== false) {
      const source = context.documents.scriptBatch?.content
      if (!source?.trim() || !deps.scriptBatchesService) throw new Error('Script normalization requires the original selected batch.')
      const batch = await deps.scriptBatchesService.get(input.accountId, targetBatchId)
      normalization = await resolveSourceNormalization(deps, input, source, batch.startEpisodeNumber, {
        preserveEpisodeBoundaries: scriptBatchIntent?.preserveEpisodeBoundaries !== false,
        sourceVersion: batch.document.version, importSnapshot: batch.importSnapshot,
      })
    }
    const rendered = normalization?.sourceMessage ?? buildDocumentRunFrame(context.documents, input, locale, context.revisionBase).contextText
    if (rendered) {
      documentMessages.push({ content: rendered, role: 'user' })
    }
    const brief = context.reference && options.referenceLayers ? referenceBriefFor(context.reference, locale) : ''
    if (brief) documentMessages.push({ content: [brief, referenceStepLayersText(context.reference!, options.referenceLayers!, locale)].filter(Boolean).join('\n\n'), role: 'user' })
    if (targetBatchId && deps.scriptBatchReader.previousBatchContext) {
      const previous = await deps.scriptBatchReader.previousBatchContext(input.accountId, targetBatchId, locale)
      if (previous) {
        documentMessages.unshift({ content: previous, role: 'user' })
      }
    }
  }
  if (structuredScreenplay) system += '\n\n' + (normalization ? sourceNormalizationProtocol : screenplayOutlineProtocol(locale))
  const fixedScreenplay = normalization?.fixedEpisodes.length ? await generateSourceMetadata(deps, input, normalization) : undefined
  const budget = new ModelCallBudget(3)
  const text = fixedScreenplay ? '' : structuredScreenplay
    ? await streamChainText(deps, input, {
        data: { chainKey, structured: true },
        budget,
        kind: normalization ? 'structured' : 'creative',
        ...(normalization ? { outputSchema: normalization.parse.outputSchema } : {}),
        messages: [...documentMessages, ...messages],
        purpose: 'generate',
        stepId: 'chain.generate',
        system,
      })
    : await streamChainText(deps, input, {
        data: { chainKey },
        messages: [...documentMessages, ...messages],
        onText: (delta, streamedText) => onDelta({ delta, text: streamedText }),
        purpose: 'generate',
        stepId: 'chain.generate',
        system,
      })
  if (structuredScreenplay) input.publishStep?.({ kind: 'compile', status: 'start', stepId: 'document.validate' })
  const parsedScreenplay = fixedScreenplay ? { value: fixedScreenplay, errors: [] } : structuredScreenplay
    ? await parseWithRepair(deps, {
        data: { chainKey, structured: true },
        input,
        budget,
        stepId: 'chain.repair',
      }, {
        buildRepairPrompt: (raw, errors) => [
          normalization ? 'The previous response did not match the lossless normalization plan.' : 'The previous screenplay response did not match the required mina-outline/mina-batch-summary/mina-script protocol.',
          `Parser errors:\n${errors.map((error) => `- ${error}`).join('\n')}`,
          `Invalid response:\n${raw}`,
          normalization ? 'Return the corrected JSON plan using exact source line numbers. Do not return or rewrite the source text.' : 'Return the complete response again using exactly the required three-tag protocol. Keep every outline anchor identical to a line in mina-script.',
        ].join('\n\n'),
        historyMessages: [...documentMessages, ...messages],
        parse: normalization?.parse ?? parseScreenplayOutputEnvelope,
        raw: text,
        system,
      })
    : undefined
  if (structuredScreenplay && !parsedScreenplay?.value) {
    input.publishStep?.({ kind: 'compile', status: 'failed', stepId: 'document.validate' })
    throw new Error(parsedScreenplay?.errors.join(' ') || 'The model returned an invalid screenplay output envelope.')
  }
  if (structuredScreenplay) input.publishStep?.({ kind: 'compile', status: 'complete', stepId: 'document.validate' })
  const trimmed = normalization && parsedScreenplay?.value
    ? parsedScreenplay.value.script
    : parsedScreenplay?.value ? parsedScreenplay.value.script.trim() : text.trim()
  assertModelOutputSize(trimmed, MAX_DOCUMENT_PART_CHARS)
  const documentText = trimmed
  const batch = scriptBatchMetadata(
    scriptBatchIntent,
    parsedScreenplay?.value?.summary,
    input.run?.documentTarget?.batchId,
  )
  const parts: ChatMessagePart[] = input.run?.documentTarget && trimmed
    ? [{
        ...(parsedScreenplay?.value
          ? { outline: parsedScreenplay.value.outline.filter((entry) => documentText.includes(entry.anchor)) }
          : {}),
        ...(batch ? { batch } : {}),
        protocol: 'markdown' as const,
        text: documentText,
        type: 'document' as const,
      }]
    : [{
        type: 'text' as const,
        text: clampAssistantText(text),
      }]
  return {
    parts,
    status: 'sent' as const,
  }
}

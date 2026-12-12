import type { MinaLocale } from '@mina/i18n'
import type { DocumentSelection, StoryDocument, StoryDocumentVersion } from '@mina/contracts/modules/series/story-document'

import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import type { ChainContext } from './chain-context'
import { documentWorkingText, renderContextDocuments } from './chain-context'

const slotForDocType = {
  edit: 'edit',
  episode_script: 'episodeScript',
  master_script: 'masterScript',
  script_batch: 'scriptBatch',
  storyboard: 'storyboard',
} as const

export interface DocumentRunFrame {
  contextText?: string
  targetDocument?: StoryDocument
  writeScope:
    | { kind: 'none' }
    | { kind: 'full' }
    | { kind: 'selection'; selection: DocumentSelection }
}

/**
 * One source of truth for a document run's read and write range. The
 * target draft is rendered from the same target/selection object that
 * the terminal document sink later uses to write the result.
 */
export const buildDocumentRunFrame = (
  documents: ChainContext['documents'],
  input: GenerateAssistantMessageInput,
  locale: MinaLocale,
  /** The earlier version a revision starts from; the target's current version when absent. */
  revisionBase?: StoryDocumentVersion,
): DocumentRunFrame => {
  const target = input.run?.documentTarget
  if (!target) {
    const contextText = renderContextDocuments(documents, locale)
    return {
      ...(contextText ? { contextText } : {}),
      writeScope: { kind: 'none' },
    }
  }
  const slot = slotForDocType[target.docType]
  const targetDocument = documents[slot]
  const references = { ...documents, [slot]: undefined }
  const contextText = [
    renderContextDocuments(references, locale),
    documentWorkingText(documents, input, locale, revisionBase),
  ].filter(Boolean).join('\n\n')
  return {
    ...(contextText ? { contextText } : {}),
    ...(targetDocument ? { targetDocument } : {}),
    writeScope: target.selection
      ? { kind: 'selection', selection: target.selection }
      : { kind: 'full' },
  }
}

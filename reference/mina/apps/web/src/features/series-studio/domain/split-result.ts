import type { ChatMessage } from '@mina/contracts/modules/chat'
import type { ScriptBatchListItem } from '@mina/contracts/modules/series/script-batch'

/** Confirmation may renumber the document; it does not create another AI turn. */
export function splitResultVersion(batch: ScriptBatchListItem): number {
  return batch.status === 'locked' ? batch.summary?.confirmedDraftVersion ?? batch.document.version : batch.document.version
}

export function hasSplitResultMessage(messages: ChatMessage[], batch: ScriptBatchListItem): boolean {
  return messages.some(message => message.role === 'assistant' && message.parts.some(part => part.type === 'document'
    && part.landing?.kind === 'committed'
    && (part.landing.batchId === batch.id || part.batch?.id === batch.id || part.landing.documentId === batch.document.id)
    && part.landing.toVersion === splitResultVersion(batch)))
}

/** Old stored summaries may contain prompt field names. Preserve the explanation. */
export function readableSplitSummary(summary: string, boundaryLabel: string): string {
  return summary.replace(/`?requiredEpisodeStartLines`?/g, boundaryLabel)
}

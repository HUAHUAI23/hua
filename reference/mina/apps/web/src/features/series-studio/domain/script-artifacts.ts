import type {
  ChatDocumentOutlineEntry,
  ChatMessage,
} from '@mina/contracts/modules/chat'

export interface ScriptBatchArtifact {
  batchId?: string
  batchIndex: number
  content: string
  id: string
  label: string
  messageId: string
  outline: ChatDocumentOutlineEntry[]
  partIndex: number
}

/** Chat artifacts point back to authoritative batches; they are never the batch source of truth. */
export const deriveScriptBatchArtifacts = (
  messages: readonly ChatMessage[],
): ScriptBatchArtifact[] => {
  const byBatchIndex = new Map<number, ScriptBatchArtifact>()
  for (const message of messages) {
    if (message.role !== 'assistant' || message.status !== 'sent') {
      continue
    }
    message.parts.forEach((part, partIndex) => {
      if (part.type !== 'document' || !part.batch) {
        return
      }
      byBatchIndex.set(part.batch.index, {
        ...(part.batch.id ? { batchId: part.batch.id } : {}),
        batchIndex: part.batch.index,
        content: part.text,
        id: `${message.id}:${partIndex}`,
        label: part.batch.label,
        messageId: message.id,
        outline: part.outline ?? [],
        partIndex,
      })
    })
  }
  return [...byBatchIndex.values()].sort((left, right) => left.batchIndex - right.batchIndex)
}

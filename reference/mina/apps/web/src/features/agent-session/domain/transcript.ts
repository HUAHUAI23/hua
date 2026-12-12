import { AGENT_REF_NAMESPACE } from '@mina/contracts/modules/agent-kernel'
import type { ChatMessage, ChatMessagePart, ChatRefPart } from '@mina/contracts/modules/chat'

/** What one message of an agent conversation shows, in order. */
export type TranscriptBlock =
  | { kind: 'text'; text: string }
  | { kind: 'image'; mediaObjectId: string; alt: string }
  | { kind: 'file'; name: string }
  | { kind: 'video'; name: string; mediaObjectId: string }
  | { kind: 'gate'; gateId: string }
  | { kind: 'job'; jobId: string }
  | { kind: 'artifact'; pack: string; artifact: string; version?: number; label?: string }
  | { kind: 'notice'; text: string }
  | { kind: 'error'; part: Extract<ChatMessagePart, { type: 'error' }> }

const refBlock = (part: ChatRefPart): TranscriptBlock | undefined => {
  if (part.namespace !== AGENT_REF_NAMESPACE) return part.label ? { kind: 'notice', text: part.label } : undefined
  if (part.kind === 'gate') return { kind: 'gate', gateId: part.id }
  if (part.kind === 'job') return { kind: 'job', jobId: part.id }
  if (part.kind === 'artifact') {
    const separator = part.id.indexOf(':')
    return separator > 0 ? { kind: 'artifact', pack: part.id.slice(0, separator), artifact: part.id.slice(separator + 1),
      ...(part.version !== undefined ? { version: part.version } : {}), ...(part.label ? { label: part.label } : {}) } : undefined
  }
  // An unlabeled notice only marks that something woke the agent; there is nothing to read.
  return part.label ? { kind: 'notice', text: part.label } : undefined
}

/** The gates and jobs a conversation shows, by id, in the order they first appear. */
export const referencedRecords = (messages: readonly ChatMessage[]): { gates: string[]; jobs: string[] } => {
  const gates = new Set<string>(), jobs = new Set<string>()
  for (const message of messages) for (const part of message.parts) {
    if (part.type !== 'ref' || part.namespace !== AGENT_REF_NAMESPACE) continue
    if (part.kind === 'gate') gates.add(part.id)
    else if (part.kind === 'job') jobs.add(part.id)
  }
  return { gates: [...gates], jobs: [...jobs] }
}

export const transcriptBlocks = (message: ChatMessage): TranscriptBlock[] => message.parts.flatMap((part): TranscriptBlock[] => {
  if (part.type === 'text') return part.text.trim() ? [{ kind: 'text', text: part.text }] : []
  if (part.type === 'image') return [{ kind: 'image', mediaObjectId: part.mediaObjectId, alt: part.alt ?? '' }]
  if (part.type === 'file') return [part.mimeType?.startsWith('video/') ? { kind: 'video', name: part.name, mediaObjectId: part.mediaObjectId } : { kind: 'file', name: part.name }]
  if (part.type === 'error') return [{ kind: 'error', part }]
  if (part.type === 'ref') { const block = refBlock(part); return block ? [block] : [] }
  return []
})

/**
 * When the same artifact is shown several times, only its newest card stays prominent. Returns
 * the message id of the newest card per artifact.
 */
export const latestArtifactCards = (messages: readonly ChatMessage[]): Map<string, string> => {
  const latest = new Map<string, string>()
  for (const message of messages) for (const block of transcriptBlocks(message)) {
    if (block.kind === 'artifact') latest.set(`${block.pack}:${block.artifact}`, message.id)
  }
  return latest
}

export const isGenerating = (message: ChatMessage): boolean => message.role === 'assistant' && (message.status === 'streaming' || message.status === 'retrying')

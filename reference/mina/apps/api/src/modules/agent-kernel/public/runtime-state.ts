import type { MinaLocale } from '@mina/i18n'
import type { TranscriptCard } from './ports'

/** Persisted authority and submission identity of one reasoning segment. */
export interface ActiveRunRecord {
  runId: string
  messageId: string
  clientMessageId?: string
  claimedAt?: string
  /** Distinguishes queue binding from the first actual kernel opening, including after restart. */
  openedAt?: string
  objectiveId?: string
  objectiveRevision?: number
  controlRevision?: number
  /** A committed user message has a queued run; this segment yields before its next action. */
  interruptedBy?: string
  /** Exact notice input survives exit between claiming the session and queueing chat. */
  wake?: { cards: TranscriptCard[]; model?: string; locale: MinaLocale }
}

/** Latest accepted user turn still owned by the chat queue, never by a process callback. */
export interface PendingUserTurnRecord {
  runId: string
  messageId: string
  assistantMessageId: string
  submittedAt: string
  /** Continuous insertions are consumed together; measure from the oldest waiting message. */
  firstSubmittedAt?: string
  objectiveId?: string
  objectiveRevision?: number
  controlRevision?: number
}

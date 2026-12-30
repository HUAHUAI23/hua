import type { MinaLocale } from '@mina/i18n'
import type { TranscriptCard } from './ports'

/** A durable description of one offer. No prompt, media or credentials are stored here. */
export interface StepOffer {
  stepId: string
  permissionRevision: number
  version: number
  tools: Array<{ name: string; version: number }>
  toolHash: string
  systemHash: string
  guideHash: string
  throughSeq: number
  summaryThroughSeq?: number
  /** Most recent decision when the model request was assembled. */
  decisionCursor?: string
  /** Positions of pending observations projected into this particular request. */
  observationCursors?: number[]
  entriesHash?: string
  stateHash?: string
  factsHash?: string
  objectiveId?: string
  objectiveRevision?: number
  controlRevision?: number
}

/** Persisted authority and submission identity of one reasoning segment. */
export interface ActiveRunRecord {
  /** Original long request awaiting its first goal summary. The text stays in the item log. */
  goalSourceSeq?: number
  runId: string
  messageId: string
  clientMessageId?: string
  claimedAt?: string
  /** Distinguishes queue binding from the first actual kernel opening, including after restart. */
  openedAt?: string
  pendingStep?: StepOffer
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
  /** Original long request awaiting its first goal summary. The text stays in the item log. */
  goalSourceSeq?: number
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

import type {
  MediaReviewBindingStatus,
  MediaReviewConnection,
  MediaReviewErrorCode,
  MediaReviewFailureDetail,
} from '@mina/contracts/modules/media-review'
import type { ResourceKind } from '@mina/contracts/modules/tasks'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import type { SealedSecret } from '../../lib/crypto/secret-box'

/** A connection's review settings as stored; the secret stays sealed. */
export interface StoredReviewBinding {
  id: string
  connection: MediaReviewConnection
  accountId?: string
  upstream: AiUpstream
  config: Record<string, unknown>
  secret?: SealedSecret
  keyPreview?: string
  state?: Record<string, unknown>
  spaceKey?: string
  status: MediaReviewBindingStatus
  errorCode?: MediaReviewErrorCode
  /** The upstream's answer behind `errorCode`, when the binding stopped working. */
  errorDetail?: MediaReviewFailureDetail
  checkedAt?: string
  revision: number
}

export type ReviewStatus = 'pending' | 'submitting' | 'processing' | 'ready' | 'rejected' | 'failed' | 'releasing'

export interface StoredReview {
  id: string
  accountId: string
  upstream: AiUpstream
  spaceKey: string
  subjectKey: string
  mediaObjectId?: string
  sourceUrl?: string
  kind: ResourceKind
  status: ReviewStatus
  remoteId?: string
  ref?: string
  errorCode?: MediaReviewErrorCode
  errorDetail?: string
  attempts: number
  /** Present on a claimed row; every write of the claim must carry it. */
  leaseToken?: string
}

/** One input of a task that is registered before the task is sent. */
export interface ReviewAttachment {
  slot: string
  slotIndex: number
  subjectKey: string
  mediaObjectId?: string
  sourceUrl?: string
  kind: ResourceKind
}

export interface ReviewUse {
  slot: string
  slotIndex: number
  review: StoredReview
}

/** What a claimed review becomes; the claim's lease is released with the write. */
export interface ReviewPatch {
  status?: ReviewStatus
  remoteId?: string | null
  ref?: string | null
  errorCode?: MediaReviewErrorCode | null
  errorDetail?: string | null
  attempts?: number
  /** Seconds from now until the engine looks at it again. */
  retryInSeconds?: number
  /** Releasing only: seconds until the removal is tried again. */
  releaseInSeconds?: number
}

export interface MediaReviewRepository {
  findBinding(connection: MediaReviewConnection): Promise<StoredReviewBinding | undefined>
  /** An account's personal bindings, or every platform binding. */
  listBindings(owner: { accountId: string } | { platform: true }): Promise<StoredReviewBinding[]>
  listBindingsFor(connections: readonly MediaReviewConnection[]): Promise<StoredReviewBinding[]>
  /** The working bindings that can act on a space, best first. */
  listReadyBindings(upstream: AiUpstream, spaceKey: string): Promise<StoredReviewBinding[]>
  /** Creates or replaces a binding's settings; it is `checking` until `recordSetup`. */
  saveBinding(input: {
    id: string
    connection: MediaReviewConnection
    accountId?: string
    upstream: AiUpstream
    config: Record<string, unknown>
    /** None for a driver that registers with the connection's own key. */
    secret?: SealedSecret
    keyPreview?: string
  }): Promise<StoredReviewBinding>
  /** Records a setup run, unless the settings changed again since it started. */
  recordSetup(id: string, revision: number, result:
    | { status: 'ready'; spaceKey: string; state: Record<string, unknown> }
    | { status: 'unavailable'; errorCode: MediaReviewErrorCode; errorDetail?: MediaReviewFailureDetail }): Promise<StoredReviewBinding | undefined>
  markUnavailable(id: string, errorCode: MediaReviewErrorCode, errorDetail?: MediaReviewFailureDetail): Promise<void>
  deleteBinding(connection: MediaReviewConnection): Promise<boolean>

  /** Registers a task's inputs, reusing a live registration of the same medium in the same space. */
  /**
   * Registers the items (reusing live registrations of the same subject) and records them as the task's uses.
   * Without a task the registration is made ahead of any use: unused, it is released after the usual grace.
   */
  attach(input: { taskId?: string | undefined; accountId: string; upstream: AiUpstream; spaceKey: string; items: readonly ReviewAttachment[] }): Promise<void>
  usesOf(taskId: string): Promise<ReviewUse[]>
  waitingTasks(reviewId: string): Promise<string[]>
  /** Registrations with upstream work due: to submit, to recover, or to look at. */
  claimDue(limit: number, leaseSeconds: number): Promise<StoredReview[]>
  /** Registrations nothing uses any more whose grace has run out. */
  claimReleases(limit: number, leaseSeconds: number): Promise<StoredReview[]>
  /** Writes a claimed registration; false when the claim was lost. */
  updateReview(review: StoredReview, patch: ReviewPatch): Promise<boolean>
  /** Forgets a released registration once its upstream copy is gone. */
  deleteReleased(review: StoredReview): Promise<void>
  /** Drops the uses of finished tasks and starts the grace of registrations left unused. */
  sweepUses(graceSeconds: number): Promise<void>
}

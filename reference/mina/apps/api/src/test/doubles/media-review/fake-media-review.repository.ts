import type { MediaReviewConnection, MediaReviewErrorCode, MediaReviewFailureDetail } from '@mina/contracts/modules/media-review'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import type {
  MediaReviewRepository,
  ReviewAttachment,
  ReviewPatch,
  ReviewUse,
  StoredReview,
  StoredReviewBinding,
} from '../../../modules/media-review/media-review.repository'

const LIVE = new Set(['pending', 'submitting', 'processing', 'ready'])
const keyOf = (connection: MediaReviewConnection) => `${connection.type}:${connection.id}`

/** In-memory media review storage; time is the test's to move (`at`). */
export class FakeMediaReviewRepository implements MediaReviewRepository {
  readonly bindings = new Map<string, StoredReviewBinding>()
  readonly reviews = new Map<string, StoredReview & { nextAttemptAt: number; releaseAt?: number; leaseUntil?: number }>()
  readonly uses: Array<{ taskId: string; slot: string; slotIndex: number; reviewId: string }> = []
  /** Task statuses, for the sweep: what `tasks` would say. */
  readonly taskStatuses = new Map<string, string>()
  at = 0
  #sequence = 0

  seedBinding(binding: StoredReviewBinding): void { this.bindings.set(keyOf(binding.connection), binding) }

  async findBinding(connection: MediaReviewConnection) { return this.bindings.get(keyOf(connection)) }

  async listBindings(owner: { accountId: string } | { platform: true }) {
    return [...this.bindings.values()].filter(binding => 'accountId' in owner
      ? binding.connection.type === 'account_credential' && binding.accountId === owner.accountId
      : binding.connection.type === 'platform_channel')
  }

  async listBindingsFor(connections: readonly MediaReviewConnection[]) {
    return connections.flatMap(connection => this.bindings.get(keyOf(connection)) ?? [])
  }

  async listReadyBindings(upstream: AiUpstream, spaceKey: string) {
    return [...this.bindings.values()].filter(binding => binding.upstream === upstream && binding.spaceKey === spaceKey && binding.status === 'ready')
  }

  async saveBinding(input: Parameters<MediaReviewRepository['saveBinding']>[0]) {
    const existing = this.bindings.get(keyOf(input.connection))
    const binding: StoredReviewBinding = {
      id: existing?.id ?? input.id, connection: input.connection, ...(input.accountId ? { accountId: input.accountId } : {}),
      upstream: input.upstream, config: input.config, ...(input.secret ? { secret: input.secret } : {}), ...(input.keyPreview ? { keyPreview: input.keyPreview } : {}),
      ...(existing?.state ? { state: existing.state } : {}), ...(existing?.spaceKey ? { spaceKey: existing.spaceKey } : {}),
      status: 'checking', revision: (existing?.revision ?? 0) + 1,
    }
    this.bindings.set(keyOf(input.connection), binding)
    return binding
  }

  async recordSetup(id: string, revision: number, result: Parameters<MediaReviewRepository['recordSetup']>[2]) {
    const binding = [...this.bindings.values()].find(item => item.id === id)
    if (!binding || binding.revision !== revision) return undefined
    const { errorCode: _errorCode, errorDetail: _errorDetail, ...rest } = binding
    const next: StoredReviewBinding = result.status === 'ready'
      ? { ...rest, status: 'ready', spaceKey: result.spaceKey, state: result.state, checkedAt: new Date().toISOString() }
      : { ...rest, status: 'unavailable', errorCode: result.errorCode, ...(result.errorDetail ? { errorDetail: result.errorDetail } : {}), checkedAt: new Date().toISOString() }
    this.bindings.set(keyOf(binding.connection), next)
    return next
  }

  /** Every settings failure reported, in order, so a test can tell who disabled a binding. */
  readonly failures: Array<{ id: string; errorCode: MediaReviewErrorCode; errorDetail?: MediaReviewFailureDetail }> = []

  async markUnavailable(id: string, errorCode: MediaReviewErrorCode, errorDetail?: MediaReviewFailureDetail) {
    this.failures.push({ id, errorCode, ...(errorDetail ? { errorDetail } : {}) })
    const binding = [...this.bindings.values()].find(item => item.id === id)
    if (binding?.status === 'ready') this.bindings.set(keyOf(binding.connection), { ...binding, status: 'unavailable', errorCode, ...(errorDetail ? { errorDetail } : {}) })
  }

  async deleteBinding(connection: MediaReviewConnection) { return this.bindings.delete(keyOf(connection)) }

  async attach(input: { taskId?: string | undefined; accountId: string; upstream: AiUpstream; spaceKey: string; items: readonly ReviewAttachment[] }) {
    for (const item of input.items) {
      let review = [...this.reviews.values()].find(row => row.upstream === input.upstream && row.spaceKey === input.spaceKey
        && row.accountId === input.accountId && row.subjectKey === item.subjectKey && LIVE.has(row.status))
      if (!review) {
        review = {
          id: `review_${++this.#sequence}`, accountId: input.accountId, upstream: input.upstream, spaceKey: input.spaceKey,
          subjectKey: item.subjectKey, ...(item.mediaObjectId ? { mediaObjectId: item.mediaObjectId } : {}),
          ...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}), kind: item.kind, status: 'pending', attempts: 0, nextAttemptAt: 0,
        }
        this.reviews.set(review.id, review)
      }
      delete review.releaseAt
      if (input.taskId && !this.uses.some(use => use.taskId === input.taskId && use.slot === item.slot && use.slotIndex === item.slotIndex)) {
        this.uses.push({ taskId: input.taskId!, slot: item.slot, slotIndex: item.slotIndex, reviewId: review.id })
      }
    }
  }

  async waitingTasks(reviewId: string): Promise<string[]> {
    return [...new Set(this.uses.filter(use => use.reviewId === reviewId &&
      (this.taskStatuses.get(use.taskId) ?? 'preparing') === 'preparing').map(use => use.taskId))]
  }

  async usesOf(taskId: string): Promise<ReviewUse[]> {
    return this.uses.filter(use => use.taskId === taskId).map(use => ({ slot: use.slot, slotIndex: use.slotIndex, review: this.public(this.reviews.get(use.reviewId)!) }))
  }

  async claimDue(limit: number) {
    return this.claim(limit, review => ['pending', 'submitting', 'processing'].includes(review.status) && review.releaseAt === undefined && review.nextAttemptAt <= this.at,
      review => { if (review.status !== 'processing') { review.status = 'submitting'; review.attempts += 1 } })
  }

  async claimReleases(limit: number) {
    return this.claim(limit, review => review.releaseAt !== undefined && review.releaseAt <= this.at && !this.uses.some(use => use.reviewId === review.id),
      review => { review.status = 'releasing' })
  }

  async updateReview(review: StoredReview, patch: ReviewPatch) {
    const row = this.reviews.get(review.id)
    if (!row || !review.leaseToken || row.leaseToken !== review.leaseToken) return false
    if (patch.status) row.status = patch.status
    for (const key of ['remoteId', 'ref', 'errorCode', 'errorDetail'] as const) {
      if (patch[key] === null) delete row[key]
      else if (patch[key] !== undefined) (row as unknown as Record<string, unknown>)[key] = patch[key]
    }
    if (patch.attempts !== undefined) row.attempts = patch.attempts
    if (patch.retryInSeconds !== undefined) row.nextAttemptAt = this.at + patch.retryInSeconds
    if (patch.releaseInSeconds !== undefined) row.releaseAt = this.at + patch.releaseInSeconds
    delete row.leaseToken
    delete row.leaseUntil
    return true
  }

  async deleteReleased(review: StoredReview) {
    const row = this.reviews.get(review.id)
    if (row && row.leaseToken === review.leaseToken && !this.uses.some(use => use.reviewId === review.id)) this.reviews.delete(review.id)
  }

  async sweepUses(graceSeconds: number) {
    const ended = new Set<string>()
    for (let index = this.uses.length - 1; index >= 0; index -= 1) {
      if (['succeeded', 'failed', 'cancelled'].includes(this.taskStatuses.get(this.uses[index]!.taskId) ?? '')) ended.add(this.uses.splice(index, 1)[0]!.reviewId)
    }
    for (const review of this.reviews.values()) {
      if (review.releaseAt === undefined && !this.uses.some(use => use.reviewId === review.id)
        && (ended.has(review.id) || ['ready', 'rejected', 'failed'].includes(review.status))) review.releaseAt = this.at + graceSeconds
    }
  }

  private claim(limit: number, eligible: (review: StoredReview & { nextAttemptAt: number; releaseAt?: number }) => boolean, mutate: (review: StoredReview) => void) {
    const claimed = [...this.reviews.values()].filter(review => (review.leaseUntil ?? 0) <= this.at && eligible(review)).slice(0, limit)
    for (const review of claimed) {
      mutate(review)
      review.leaseToken = `lease_${++this.#sequence}`
      review.leaseUntil = this.at + 60
    }
    return claimed.map(review => this.public(review))
  }

  private public(review: StoredReview & { nextAttemptAt?: number; releaseAt?: number; leaseUntil?: number }): StoredReview {
    const { nextAttemptAt: _next, releaseAt: _release, leaseUntil: _lease, ...rest } = review
    return { ...rest }
  }
}

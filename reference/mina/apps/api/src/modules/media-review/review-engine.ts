/**
 * Moves registrations along on the scheduler (docs/design/media-review): submits pending media,
 * recovers submissions whose answer was lost, watches the upstream until each is ready or refused,
 * and removes the upstream copy once no task uses it. Drivers only talk to their upstream; every
 * state, retry and lease is decided here.
 */
import { appLogger } from '../../lib/logger/logger'
import type { MediaReviewBindingsService } from './bindings.service'
import type { MediaReviewRepository, StoredReview } from './media-review.repository'
import { failureDetailOf, isRetryableReviewError, isSettingsReviewError, ReviewError, reviewErrorCode } from './review-driver'

const LEASE_SECONDS = 60
const BATCH_SIZE = 20
/** Submissions retried after this many tries end as `failed`. */
const MAX_SUBMIT_ATTEMPTS = 5
const POLL_SECONDS = 5
/** Waiting for settings someone has to fix. */
const SETTINGS_WAIT_SECONDS = 60
const RELEASE_RETRY_SECONDS = 300
/** The upstream fetches the source asynchronously and promises no duration. */
const SOURCE_URL_SECONDS = 6 * 60 * 60

const backoffSeconds = (attempt: number): number => Math.min(600, 60 * 2 ** Math.max(0, attempt - 1))
/** Asked to slow down: soon, with some spread so a batch does not come back at once. */
const THROTTLE_SECONDS = 15
const throttleSeconds = (): number => THROTTLE_SECONDS + Math.floor(Math.random() * THROTTLE_SECONDS)

/**
 * The upstream answered this submission and created nothing (it refused the file, or asked us to
 * slow down): the try is not counted, so the registration never looks as if a copy might exist.
 */
const answeredWithoutCopy = (error: unknown): boolean => {
  const upstream = error instanceof ReviewError ? error.upstream : undefined
  return upstream?.action === 'CreateAsset' ? Boolean(upstream.throttled) || (upstream.httpStatus !== undefined && upstream.httpStatus >= 400 && upstream.httpStatus < 500)
    : Boolean(upstream?.throttled)
}
const clientRefOf = (review: StoredReview): string => `mina:${review.id}`

export interface ReviewEngineOptions {
  /** How long an unused registration is kept for a task that may need it again. */
  releaseGraceSeconds(): number
}

export class MediaReviewEngine {
  constructor(
    private readonly repository: MediaReviewRepository,
    private readonly bindings: Pick<MediaReviewBindingsService, 'context' | 'reportFailure'>,
    private readonly media: { createReadUrl(accountId: string, mediaObjectId: string, options: { expiresInSeconds: number }): Promise<string> },
    private readonly options: ReviewEngineOptions,
  ) {}

  async advance(onSettled?: (taskIds: string[]) => Promise<unknown>): Promise<void> {
    await this.repository.sweepUses(this.options.releaseGraceSeconds())
    const due = await this.repository.claimDue(BATCH_SIZE, LEASE_SECONDS)
    await this.settle(due, async review => {
      // Notify as each registration settles. Other inspections can be slow. A failed
      // notification must never change the recorded result or resubmit the media.
      if (!(await this.work(review)) || !onSettled) return
      try {
        const taskIds = await this.repository.waitingTasks(review.id)
        if (taskIds.length) await onSettled(taskIds)
      } catch (error) {
        appLogger.warn({ error, reviewId: review.id }, 'Preparation wake failed. Scheduled checks will resume the tasks.')
      }
    })
    const releases = await this.repository.claimReleases(BATCH_SIZE, LEASE_SECONDS)
    await this.settle(releases, review => this.release(review))
  }

  private async settle(reviews: StoredReview[], run: (review: StoredReview) => Promise<void>): Promise<void> {
    const results = await Promise.allSettled(reviews.map(run))
    for (const result of results) {
      if (result.status === 'rejected') appLogger.error({ error: result.reason }, 'Media review step failed; the lease will expire.')
    }
  }

  /** The working settings that can act on a registration's space. */
  private async open(review: StoredReview) {
    for (const binding of await this.repository.listReadyBindings(review.upstream, review.spaceKey)) {
      const opened = await this.bindings.context(binding)
      if (opened) return { binding, ...opened }
    }
    return undefined
  }

  private async work(review: StoredReview): Promise<boolean | void> {
    const opened = await this.open(review)
    // No working settings for the space: the tasks waiting on it see that and give up.
    if (!opened) {
      await this.repository.updateReview(review, { retryInSeconds: SETTINGS_WAIT_SECONDS })
      return
    }
    const { binding, driver, context } = opened
    try {
      if (review.status === 'submitting') {
        // The claim counted this try; any earlier one may have created the asset without telling us.
        const recovered = review.attempts > 1 ? await driver.find(context, clientRefOf(review)) : undefined
        const remoteId = recovered ?? await driver.submit(context, { sourceUrl: await this.sourceUrl(review), kind: review.kind, clientRef: clientRefOf(review) })
        await this.repository.updateReview(review, { status: 'processing', remoteId, errorCode: null, errorDetail: null, retryInSeconds: POLL_SECONDS })
        return
      }
      const inspection = await driver.inspect(context, review.remoteId!)
      if (inspection.state === 'processing') await this.repository.updateReview(review, { retryInSeconds: POLL_SECONDS })
      else if (inspection.state === 'ready') return await this.repository.updateReview(review, { status: 'ready', ref: inspection.ref, errorCode: null, errorDetail: null })
      else return await this.repository.updateReview(review, { status: 'rejected', errorCode: 'rejected', errorDetail: inspection.detail ?? null })
    } catch (error) {
      const code = reviewErrorCode(error)
      const detail = error instanceof Error ? error.message : null
      const throttled = error instanceof ReviewError && Boolean(error.upstream?.throttled)
      appLogger.warn({ error, reviewId: review.id, upstream: review.upstream, code, action: error instanceof ReviewError ? error.upstream?.action : undefined }, 'Media review call failed.')
      // The claim counted this try; one the upstream answered without creating anything is given back.
      const uncounted = review.status === 'submitting' && answeredWithoutCopy(error) ? { attempts: Math.max(0, review.attempts - 1) } : {}
      if (throttled) {
        await this.repository.updateReview(review, { ...uncounted, errorCode: code, errorDetail: detail, retryInSeconds: throttleSeconds() })
      } else if (isSettingsReviewError(code)) {
        await this.bindings.reportFailure(binding, code, failureDetailOf(error))
        await this.repository.updateReview(review, { ...uncounted, errorCode: code, errorDetail: detail, retryInSeconds: SETTINGS_WAIT_SECONDS })
      } else if (!isRetryableReviewError(code)) {
        return await this.repository.updateReview(review, { ...uncounted, status: 'rejected', errorCode: code, errorDetail: detail })
      } else if (review.status === 'submitting' && review.attempts >= MAX_SUBMIT_ATTEMPTS) {
        return await this.repository.updateReview(review, { status: 'failed', errorCode: code, errorDetail: detail })
      } else {
        await this.repository.updateReview(review, { errorCode: code, errorDetail: detail,
          retryInSeconds: review.status === 'submitting' ? backoffSeconds(review.attempts) : POLL_SECONDS * 2 })
      }
    }
  }

  /**
   * Removes the upstream copy of a registration nothing uses, then forgets it. Housekeeping only: a
   * failure here is retried later and never marks the settings unusable, since new registrations
   * do not depend on it (docs/design/media-review/binding-resilience.md).
   */
  private async release(review: StoredReview): Promise<void> {
    const opened = await this.open(review)
    // A submission was tried but its answer never recorded: the upstream may hold a copy all the same.
    // Tries the upstream answered without creating anything are not counted (see `work`).
    const mayHaveCopy = Boolean(review.remoteId) || review.attempts > 0
    try {
      if (mayHaveCopy && !opened) {
        // Kept until the upstream copy can be removed; settings fixed later let it go.
        await this.repository.updateReview(review, { releaseInSeconds: RELEASE_RETRY_SECONDS })
        return
      }
      const remoteId = review.remoteId ?? (mayHaveCopy && opened ? await opened.driver.find(opened.context, clientRefOf(review)) : undefined)
      if (remoteId && opened) await opened.driver.remove(opened.context, remoteId)
      await this.repository.deleteReleased(review)
    } catch (error) {
      const code = reviewErrorCode(error)
      appLogger.warn({ error, reviewId: review.id, upstream: review.upstream, code, action: error instanceof ReviewError ? error.upstream?.action : undefined },
        'Removing a released registration failed; it is tried again later.')
      await this.repository.updateReview(review, { errorCode: code, errorDetail: error instanceof Error ? error.message : null, releaseInSeconds: RELEASE_RETRY_SECONDS })
    }
  }

  private async sourceUrl(review: StoredReview): Promise<string> {
    if (review.mediaObjectId) return this.media.createReadUrl(review.accountId, review.mediaObjectId, { expiresInSeconds: SOURCE_URL_SECONDS })
    if (review.sourceUrl) return review.sourceUrl
    throw new Error(`Registration ${review.id} has no source.`)
  }
}

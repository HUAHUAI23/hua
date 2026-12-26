/** Billing-source aware quotes shared by approval, flows and task persistence. */

import { isDeepStrictEqual } from 'node:util'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ModelKey, PriceSpec } from '@hua/contracts'
import type { CostEstimate, ParsedTaskConfig } from './index.ts'

/** The account and price a cloud estimate was issued for. */
export interface CloudQuoteTerms {
  readonly accountId: string
  readonly environment: string
  readonly priceVersion: string
  /** Unix milliseconds. Refresh the price after this time without discarding the approval. */
  readonly expiresAt: number
}

/** Free pricing request derived from the exact parameters that will be submitted. */
export interface CloudQuoteRequest {
  /** Resolve only the active account and environment, without a pricing request. */
  readonly direct?: true
  readonly model: ModelKey
  readonly kind: 'image' | 'video'
  /** Billable quantities computed by the ModelSpec, such as `{ images: 1 }` or `{ durationSeconds: 5 }`. */
  readonly metrics: CostEstimate['metrics']
  readonly spec?: PriceSpec
}

/** Prices one request for the signed-in account. The result always carries {@link CostEstimate.cloud}. */
export type CloudQuoter = (request: CloudQuoteRequest, signal: AbortSignal) => Promise<CostEstimate>

/** A cloud price could not be obtained. The message is safe to show and tells the user what to do. */
export class CloudQuoteError extends HarnessError {
  /**
   * @param code - Stable code from the account, pricing or generation service.
   * @param guidance - User-facing recovery advice without response bodies.
   * @param options - Optional chained cause.
   */
  constructor(override readonly code: string, guidance: string, options?: ErrorOptions) {
    super(guidance, code, options)
    this.name = 'CloudQuoteError'
  }
}

/**
 * Generation parameters as the cloud gateway receives them. Media references travel as uploaded input IDs instead.
 * @param config - Parsed configuration of one task.
 * @returns The nested `params` of catalog models, or the whole configuration of models that keep parameters at the top level.
 */
export function submittedParams(config: ParsedTaskConfig): Readonly<Record<string, unknown>> {
  const { params } = config
  return typeof params === 'object' && params !== null && !Array.isArray(params)
    ? params as Readonly<Record<string, unknown>>
    : config
}

/**
 * @param estimate - BYOK estimate or cloud quote.
 * @returns Fixed approval terms. A cloud amount is an upper bound and its expiry only applies to that quote.
 */
export function quoteTerms(
  estimate: CostEstimate,
): Omit<CostEstimate, 'amount' | 'cloud'> & {
  readonly amount?: number
  readonly cloud?: Omit<CloudQuoteTerms, 'expiresAt'>
} {
  if (estimate.direct) {
    const { cloud } = estimate
    return { direct: true, currency: cloud ? estimate.currency : 'UNPRICED', metrics: {},
      ...(cloud && { cloud: { accountId: cloud.accountId, environment: cloud.environment, priceVersion: 'unquoted' } }) }
  }
  if (!estimate.cloud) return estimate
  const { cloud: { accountId, environment, priceVersion }, amount: _amount, ...terms } = estimate
  return { ...terms, cloud: { accountId, environment, priceVersion } }
}

/**
 * @param estimate - BYOK estimate or cloud quote.
 * @param now - Current time in Unix milliseconds.
 * @returns Whether a cloud price has lapsed. BYOK estimates never expire.
 */
export function quoteExpired(estimate: CostEstimate, now = Date.now()): boolean {
  return estimate.cloud !== undefined && now >= estimate.cloud.expiresAt
}

/**
 * Whether an approval still covers the current price.
 * @param approved - Quote shown to the user.
 * @param current - Quote for the request about to be submitted.
 * @param now - Current time in Unix milliseconds.
 * @returns Whether the fresh quote matches the approved terms and stays within the cloud spending limit.
 */
export function quoteStillValid(approved: CostEstimate, current: CostEstimate, now = Date.now()): boolean {
  if (approved.direct) return current.direct === true && isDeepStrictEqual(quoteTerms(approved), quoteTerms(current))
  if (approved.cloud && !(current.amount >= 0 && current.amount <= approved.amount)) return false
  return !quoteExpired(current, now) && isDeepStrictEqual(quoteTerms(approved), quoteTerms(current))
}

/**
 * Keep the user's spending limit when a temporary discount ends while queued.
 * @param approved - The original quote that sets the limit.
 * @param current - A refreshed quote already checked with {@link quoteStillValid}.
 * @returns The latest quote for the approved amount.
 */
export function taskQuote(approved: CostEstimate, current: CostEstimate): CostEstimate {
  if (approved.direct) return current
  return current.amount < approved.amount ? { ...current, amount: approved.amount } : current
}

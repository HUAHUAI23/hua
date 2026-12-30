import type { TaskCostEstimate } from '@mina/contracts/modules/tasks'
import { digest } from './content-digest'
import { HttpError } from './http/http-error'

/** Internal, server-authored constraints for one task. Never parsed from a public task request. */
export interface GenerationAuthorization {
  billingMode: TaskCostEstimate['billingMode']
  usageHash: string
  credits: number
  realPersonMode: boolean
  model: string
  provider: string
  usage: number
  metric: string
}

export const generationAuthorization = (price: TaskCostEstimate, realPersonMode: boolean): GenerationAuthorization => {
  const { taskKind, provider, model, billingMode, billingMetric, usageAmount, pricingKey, estimatedCost, currency } = price
  if (!['byok', 'platform_credit'].includes(billingMode) || !Number.isFinite(estimatedCost) || estimatedCost < 0
    || !Number.isFinite(usageAmount) || usageAmount < 0 || billingMode === 'byok' && estimatedCost !== 0) {
    throw new HttpError(422, 'GENERATION_PRICE_UNAVAILABLE', 'The generation price could not be verified.')
  }
  // Round upward only when there is a real sub-microcredit remainder.
  const scaled = estimatedCost * 1_000_000
  const credits = Math.max(estimatedCost > 0 ? 1 : 0, Math.ceil(scaled - Number.EPSILON * scaled)) / 1_000_000
  return { billingMode, realPersonMode, credits, model, provider, usage: usageAmount, metric: billingMetric,
    usageHash: digest({ taskKind, provider, model, billingMode, billingMetric, usageAmount, pricingKey, currency }) }
}

export const assertGenerationAuthorized = (allowed: GenerationAuthorization, price: TaskCostEstimate) => {
  const now = generationAuthorization(price, allowed.realPersonMode)
  if (allowed.usageHash !== now.usageHash || allowed.billingMode !== now.billingMode || !Number.isFinite(allowed.credits)
    || now.credits > allowed.credits) throw new HttpError(409, 'GENERATION_AUTHORIZATION_CHANGED',
      'The usage, payer or price no longer matches the authorized generation.')
}

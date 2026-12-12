/**
 * What one language-model call costs on the platform's AI: input and output tokens each at their
 * own price. A rule priced for one tier (`input`, `output`) wins over a rule without one, and a rule
 * without a tier prices both — so a model priced once costs the same either way, as before.
 */
import type { PricingEstimate, PricingEstimateRequest } from '@mina/contracts/modules/pricing'

export const LLM_TOKEN_TIERS = ['input', 'output'] as const

export interface TokenUsage {
  inputTokens?: number | undefined
  outputTokens?: number | undefined
  totalTokens?: number | undefined
}

export interface TokenCharge {
  amount: number
  currency: string
  inputTokens: number
  outputTokens: number
  inputCost: number
  outputCost: number
  /** Credits per token, input and output. */
  inputUnitPrice: number
  outputUnitPrice: number
  ruleIds: string[]
}

/**
 * Splits a call's usage: the reported input and output, and anything the total adds beyond them
 * (reasoning a provider counts apart) as output. A call that reports only a total is all output,
 * the dearer side, so it is never undercharged.
 */
export const splitTokenUsage = (usage: TokenUsage): { inputTokens: number; outputTokens: number } => {
  const input = Math.max(0, usage.inputTokens ?? 0)
  const output = Math.max(0, usage.outputTokens ?? 0)
  const extra = Math.max(0, (usage.totalTokens ?? 0) - input - output)
  return { inputTokens: input, outputTokens: output + extra }
}

export const estimateTokenCharge = async (
  pricing: { estimate(input: PricingEstimateRequest): Promise<PricingEstimate> },
  input: { provider: string; model: string } & TokenUsage,
): Promise<TokenCharge> => {
  const { inputTokens, outputTokens } = splitTokenUsage(input)
  const priced = (pricingKey: 'input' | 'output', usageAmount: number) => pricing.estimate({
    taskKind: 'ai_chat', provider: input.provider, model: input.model, pricingKey, billingMetric: 'token', usageAmount,
  })
  const [inputPrice, outputPrice] = await Promise.all([priced('input', inputTokens), priced('output', outputTokens)])
  return {
    amount: inputPrice.estimatedCost + outputPrice.estimatedCost,
    currency: outputPrice.currency,
    inputTokens,
    outputTokens,
    inputCost: inputPrice.estimatedCost,
    outputCost: outputPrice.estimatedCost,
    inputUnitPrice: inputPrice.unitPrice,
    outputUnitPrice: outputPrice.unitPrice,
    ruleIds: [...new Set([inputPrice.ruleId, outputPrice.ruleId])],
  }
}

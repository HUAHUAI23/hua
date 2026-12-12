import type { PricingEstimate, PricingEstimateRequest, PricingRule } from '@mina/contracts/modules/pricing'

import { HttpError } from '../../lib/http/http-error'
import type { PricingRepository } from './pricing.repository'

const isRuleActive = (rule: PricingRule, at: Date): boolean => {
  const activeFrom = new Date(rule.activeFrom)
  const activeTo = rule.activeTo ? new Date(rule.activeTo) : undefined

  return activeFrom <= at && (!activeTo || activeTo > at)
}

const matchesPricingKey = (rule: PricingRule, pricingKey: string | undefined): boolean =>
  rule.pricingKey === pricingKey || rule.pricingKey === undefined

const modelSpecificity = (ruleModel: string, inputModel: string): number => {
  if (ruleModel === inputModel) {
    return 2
  }
  if (ruleModel === 'default') {
    return 1
  }
  return 0
}

export class PricingService {
  constructor(private readonly pricingRepository: PricingRepository) {}

  /**
   * Identity keys (`taskKind:provider:model`) of every model that has at least
   * one pricing rule active at `at`. Models without a configured or
   * currently-active price are absent, letting callers treat pricing as the
   * source of truth for which models are sellable. The key format matches
   * `modelKey` in the task model registry so descriptors can be cross-checked.
   *
   * The window is applied in SQL: the model picker asks for this on every
   * render, and it only ever needs three columns of the open rules.
   */
  async listAvailableModelKeys(at = new Date()): Promise<ReadonlySet<string>> {
    return new Set(await this.pricingRepository.listActiveModelKeys(at))
  }

  /**
   * The rule that prices one request. Task kind, provider, model and metric are
   * matched in SQL against `pricing_rules_lookup_idx`; only the tier fallback,
   * the window and the precedence order are decided here, because those are
   * policy rather than filtering.
   */
  async estimate(input: PricingEstimateRequest, at = new Date()): Promise<PricingEstimate> {
    const rules = await this.pricingRepository.listMatchingRules({
      billingMetric: input.billingMetric,
      model: input.model,
      provider: input.provider,
      taskKind: input.taskKind,
    })
    const matched = rules
      .filter(
        (rule) =>
          modelSpecificity(rule.model, input.model) > 0 &&
          matchesPricingKey(rule, input.pricingKey) &&
          isRuleActive(rule, at),
      )
      .sort((left, right) => {
        const priorityDiff = right.priority - left.priority
        if (priorityDiff !== 0) {
          return priorityDiff
        }

        const modelDiff = modelSpecificity(right.model, input.model) - modelSpecificity(left.model, input.model)
        if (modelDiff !== 0) {
          return modelDiff
        }

        const leftSpecificity = left.pricingKey ? 1 : 0
        const rightSpecificity = right.pricingKey ? 1 : 0
        return rightSpecificity - leftSpecificity
      })[0]

    if (!matched) {
      throw new HttpError(422, 'PRICING_RULE_NOT_FOUND', {
        fallbackMessage: 'No active pricing rule matches the task configuration.',
        messageKey: 'api_error_pricing_rule_not_found',
      })
    }

    return {
      ruleId: matched.id,
      billingMetric: matched.billingMetric,
      usageAmount: input.usageAmount,
      unitPrice: matched.unitPrice,
      estimatedCost: input.usageAmount * matched.unitPrice,
      currency: matched.currency,
    }
  }
}

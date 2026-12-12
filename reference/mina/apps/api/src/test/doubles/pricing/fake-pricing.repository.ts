import type { PricingRule } from '@mina/contracts/modules/pricing'

import { PRICING_DEFAULT_MODEL, createDefaultPricingRules } from '../../../modules/pricing/pricing.repository'
import type { PricingRepository, PricingRuleMatchQuery } from '../../../modules/pricing/pricing.repository'

export class FakePricingRepository implements PricingRepository {
  readonly #rules: PricingRule[]

  constructor(rules: PricingRule[] = createDefaultPricingRules()) {
    this.#rules = rules.map((rule) => ({ ...rule }))
  }

  async listRules(): Promise<PricingRule[]> {
    return this.#rules.map((rule) => ({ ...rule }))
  }

  async listMatchingRules(query: PricingRuleMatchQuery): Promise<PricingRule[]> {
    return this.#rules
      .filter(
        (rule) =>
          rule.taskKind === query.taskKind &&
          rule.provider === query.provider &&
          (rule.model === query.model || rule.model === PRICING_DEFAULT_MODEL) &&
          rule.billingMetric === query.billingMetric,
      )
      .map((rule) => ({ ...rule }))
  }

  async listActiveModelKeys(at: Date): Promise<string[]> {
    const keys = new Set<string>()
    for (const rule of this.#rules) {
      const startsBy = Date.parse(rule.activeFrom) <= at.getTime()
      const stillOpen = !rule.activeTo || Date.parse(rule.activeTo) > at.getTime()
      if (startsBy && stillOpen) {
        keys.add(`${rule.taskKind}:${rule.provider}:${rule.model}`)
      }
    }
    return [...keys]
  }

  /** Lets a test add or replace a rule the way the console would. */
  writeRule(rule: PricingRule): void {
    const index = this.#rules.findIndex((item) => item.id === rule.id)
    if (index === -1) {
      this.#rules.push({ ...rule })
      return
    }
    this.#rules[index] = { ...rule }
  }

  deleteRule(ruleId: string): void {
    const index = this.#rules.findIndex((item) => item.id === ruleId)
    if (index !== -1) {
      this.#rules.splice(index, 1)
    }
  }
}

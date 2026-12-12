import type { AdminPricingRuleListQuery } from '@mina/contracts/modules/admin'
import type { PricingRule } from '@mina/contracts/modules/pricing'

import type {
  AdminPricingIdentityQuery,
  AdminPricingModelAggregate,
  AdminPricingRepository,
  AdminPricingRuleListResult,
  AdminPricingRuleRecord,
  AdminPricingRuleWrite,
} from '../../../modules/admin/admin-pricing.repository'
import type { FakePricingRepository } from '../pricing/fake-pricing.repository'

const isActive = (rule: PricingRule, at: Date): boolean =>
  Date.parse(rule.activeFrom) <= at.getTime()
  && (!rule.activeTo || Date.parse(rule.activeTo) > at.getTime())

const matchesSearch = (rule: PricingRule, search: string): boolean => {
  const needle = search.toLowerCase()
  return [rule.model, rule.provider, rule.pricingKey, rule.id]
    .some((field) => field?.toLowerCase().includes(needle))
}

const identityKey = (rule: Pick<PricingRule, 'model' | 'provider' | 'taskKind'>): string =>
  `${rule.taskKind}:${rule.provider}:${rule.model}`

/**
 * Writes through the pricing double rather than keeping a second copy, so a
 * price set in a test through the administration console is the price the very
 * next estimate charges.
 */
export class FakeAdminPricingRepository implements AdminPricingRepository {
  readonly #updatedAt = new Map<string, string>()

  constructor(private readonly pricing: FakePricingRepository) {}

  async countRules(at: Date): Promise<{ activeRuleCount: number; ruleCount: number }> {
    const rules = await this.pricing.listRules()
    return {
      activeRuleCount: rules.filter((rule) => isActive(rule, at)).length,
      ruleCount: rules.length,
    }
  }

  async deleteRule(ruleId: string): Promise<boolean> {
    const rules = await this.pricing.listRules()
    if (!rules.some((rule) => rule.id === ruleId)) {
      return false
    }
    this.pricing.deleteRule(ruleId)
    this.#updatedAt.delete(ruleId)
    return true
  }

  async findRule(ruleId: string): Promise<AdminPricingRuleRecord | undefined> {
    const rule = (await this.pricing.listRules()).find((item) => item.id === ruleId)
    return rule ? this.toRecord(rule) : undefined
  }

  async insertRule(input: AdminPricingRuleWrite): Promise<void> {
    this.pricing.writeRule(input.rule)
    this.#updatedAt.set(input.rule.id, input.now)
  }

  async listModelAggregates(at: Date): Promise<AdminPricingModelAggregate[]> {
    const grouped = new Map<string, AdminPricingModelAggregate>()
    for (const rule of (await this.pricing.listRules()).filter((item) => isActive(item, at))) {
      const key = identityKey(rule)
      const existing = grouped.get(key)
      if (!existing) {
        grouped.set(key, {
          activeRuleCount: 1,
          maxUnitPrice: rule.unitPrice,
          minUnitPrice: rule.unitPrice,
          model: rule.model,
          provider: rule.provider,
          taskKind: rule.taskKind,
        })
        continue
      }
      existing.activeRuleCount += 1
      existing.maxUnitPrice = Math.max(existing.maxUnitPrice, rule.unitPrice)
      existing.minUnitPrice = Math.min(existing.minUnitPrice, rule.unitPrice)
    }
    return [...grouped.values()]
  }

  async listRules(query: AdminPricingRuleListQuery, at: Date): Promise<AdminPricingRuleListResult> {
    const matched = (await this.pricing.listRules())
      .filter((rule) => (query.search ? matchesSearch(rule, query.search) : true))
      .filter((rule) => (query.taskKind ? rule.taskKind === query.taskKind : true))
      .filter((rule) => (query.provider ? rule.provider === query.provider : true))
      .filter((rule) => (query.billingMetric ? rule.billingMetric === query.billingMetric : true))
      .filter((rule) => {
        switch (query.state) {
          case 'active':
            return isActive(rule, at)
          case 'scheduled':
            return Date.parse(rule.activeFrom) > at.getTime()
          case 'expired':
            return Boolean(rule.activeTo) && Date.parse(rule.activeTo as string) <= at.getTime()
          default:
            return true
        }
      })

    const sorted = [...matched].sort((left, right) => {
      switch (query.sort) {
        case 'price_desc':
          return right.unitPrice - left.unitPrice
        case 'price_asc':
          return left.unitPrice - right.unitPrice
        case 'updated_desc':
          return Date.parse(this.updatedAtOf(right.id)) - Date.parse(this.updatedAtOf(left.id))
        default:
          return `${identityKey(left)}${left.pricingKey ?? ''}`
            .localeCompare(`${identityKey(right)}${right.pricingKey ?? ''}`)
      }
    })

    return {
      items: sorted.slice(query.offset, query.offset + query.limit).map((rule) => this.toRecord(rule)),
      totalCount: sorted.length,
    }
  }

  async listRulesForIdentity(query: AdminPricingIdentityQuery): Promise<AdminPricingRuleRecord[]> {
    return (await this.pricing.listRules())
      .filter((rule) =>
        rule.taskKind === query.taskKind
        && rule.provider === query.provider
        && rule.model === query.model
        && rule.billingMetric === query.billingMetric
        && rule.pricingKey === query.pricingKey
        && rule.id !== query.excludeRuleId)
      .map((rule) => this.toRecord(rule))
  }

  async updateRule(input: AdminPricingRuleWrite): Promise<boolean> {
    const rules = await this.pricing.listRules()
    if (!rules.some((rule) => rule.id === input.rule.id)) {
      return false
    }
    this.pricing.writeRule(input.rule)
    this.#updatedAt.set(input.rule.id, input.now)
    return true
  }

  private toRecord(rule: PricingRule): AdminPricingRuleRecord {
    return { rule, updatedAt: this.updatedAtOf(rule.id) }
  }

  private updatedAtOf(ruleId: string): string {
    return this.#updatedAt.get(ruleId) ?? '2026-01-01T00:00:00.000Z'
  }
}

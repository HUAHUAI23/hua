import type { AdminPricingRuleListQuery } from '@mina/contracts/modules/admin'
import type { PricingRule } from '@mina/contracts/modules/pricing'

/** A rule as the console reads it: the rule itself, plus when it last changed. */
export interface AdminPricingRuleRecord {
  rule: PricingRule
  updatedAt: string
}

export interface AdminPricingRuleListResult {
  items: AdminPricingRuleRecord[]
  totalCount: number
}

export interface AdminPricingRuleWrite {
  now: string
  rule: PricingRule
}

/**
 * The five columns pricing matches a request on. Two rules that share all five
 * and the same priority are indistinguishable at estimate time, so the service
 * asks for the siblings of an identity before writing one.
 */
export interface AdminPricingIdentityQuery {
  billingMetric: PricingRule['billingMetric']
  excludeRuleId?: string
  model: string
  pricingKey?: string | undefined
  provider: string
  taskKind: PricingRule['taskKind']
}

/** What one model's price book looks like at a glance, for the coverage list. */
export interface AdminPricingModelAggregate {
  activeRuleCount: number
  maxUnitPrice: number
  minUnitPrice: number
  model: string
  provider: string
  taskKind: PricingRule['taskKind']
}

export interface AdminPricingRepository {
  countRules(at: Date): Promise<{ activeRuleCount: number; ruleCount: number }>
  /** Active rules folded down to one row per model, for the coverage list. */
  listModelAggregates(at: Date): Promise<AdminPricingModelAggregate[]>
  deleteRule(ruleId: string): Promise<boolean>
  findRule(ruleId: string): Promise<AdminPricingRuleRecord | undefined>
  insertRule(input: AdminPricingRuleWrite): Promise<void>
  listRules(query: AdminPricingRuleListQuery, at: Date): Promise<AdminPricingRuleListResult>
  /** Every rule that matches the same request this one would. */
  listRulesForIdentity(query: AdminPricingIdentityQuery): Promise<AdminPricingRuleRecord[]>
  updateRule(input: AdminPricingRuleWrite): Promise<boolean>
}

import type {
  AdminPricingCatalogResponse,
  AdminPricingModel,
  AdminPricingRule,
  AdminPricingRuleListQuery,
  AdminPricingRuleListResponse,
  CreateAdminPricingRuleInput,
  PricingRuleState,
  UpdateAdminPricingRuleInput,
} from '@mina/contracts/modules/admin'
import type { BillingMetric } from '@mina/contracts/modules/tasks'
import type { PricingRule, PricingSubjectKind } from '@mina/contracts/modules/pricing'

import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import type { SecurityService } from '../security/security.service'
import type { AdminPricingRepository, AdminPricingRuleRecord } from './admin-pricing.repository'

/**
 * One model the platform can charge for. The provider adapters are the source:
 * a price on a model no adapter implements can be written, but it is marked as
 * unregistered rather than counted as coverage.
 */
export interface PriceableModel {
  billingMetric: BillingMetric
  displayName: string
  model: string
  pricingKeys: readonly string[]
  provider: string
  taskKind: PricingSubjectKind
}

export interface PriceableModelSource {
  listPriceableModels(): Promise<PriceableModel[]>
}

/** Implemented by `PricingService`; kept narrow so the console never reaches past it. */
export interface ActiveModelKeySource {
  listAvailableModelKeys(at?: Date): Promise<ReadonlySet<string>>
}

const modelKeyOf = (input: { model: string; provider: string; taskKind: string }): string =>
  `${input.taskKind}:${input.provider}:${input.model}`

const ruleNotFound = (): HttpError =>
  new HttpError(404, 'PRICING_RULE_NOT_FOUND_ADMIN', {
    fallbackMessage: 'Pricing rule not found.',
    messageKey: 'api_error_admin_pricing_rule_not_found',
  })

/**
 * Two rules that match the same request at the same priority are picked between
 * arbitrarily, which is how a price silently stops being the price. The console
 * refuses to create the second one rather than letting an operator discover it
 * from a bill.
 */
const ruleConflict = (): HttpError =>
  new HttpError(409, 'PRICING_RULE_CONFLICT', {
    fallbackMessage: 'Another rule already prices this model tier over the same period.',
    messageKey: 'api_error_admin_pricing_rule_conflict',
  })

const windowsOverlap = (
  left: Pick<PricingRule, 'activeFrom' | 'activeTo'>,
  right: Pick<PricingRule, 'activeFrom' | 'activeTo'>,
): boolean => {
  const leftFrom = Date.parse(left.activeFrom)
  const leftTo = left.activeTo ? Date.parse(left.activeTo) : Number.POSITIVE_INFINITY
  const rightFrom = Date.parse(right.activeFrom)
  const rightTo = right.activeTo ? Date.parse(right.activeTo) : Number.POSITIVE_INFINITY
  return leftFrom < rightTo && rightFrom < leftTo
}

const ruleState = (rule: PricingRule, at: Date): PricingRuleState => {
  if (Date.parse(rule.activeFrom) > at.getTime()) {
    return 'scheduled'
  }
  if (rule.activeTo && Date.parse(rule.activeTo) <= at.getTime()) {
    return 'expired'
  }
  return 'active'
}

const createRuleId = (): string => `price_${crypto.randomUUID().replaceAll('-', '')}`

/**
 * The price book, as an administrator edits it. Pricing is already the switch
 * that decides which models the product will sell — `listAvailableModelKeys`
 * hides a model with no live rule from every picker — so this console is where
 * "what does it cost" and "is it on sale" are the same question.
 */
export class AdminPricingService {
  constructor(
    private readonly repository: AdminPricingRepository,
    private readonly modelSource: PriceableModelSource,
    private readonly availability: ActiveModelKeySource,
    private readonly securityService?: SecurityService,
  ) {}

  async listRules(
    actor: AuthActor,
    query: AdminPricingRuleListQuery,
    at = new Date(),
  ): Promise<AdminPricingRuleListResponse> {
    assertAdmin(actor)
    const [{ items, totalCount }, summary, models] = await Promise.all([
      this.repository.listRules(query, at),
      this.repository.countRules(at),
      this.modelSource.listPriceableModels(),
    ])
    const activeKeys = await this.availability.listAvailableModelKeys(at)
    const known = new Map(models.map((model) => [modelKeyOf(model), model]))
    const pricedModelCount = models.filter((model) => activeKeys.has(modelKeyOf(model))).length

    return {
      items: items.map((record) => this.toAdminRule(record, known, at)),
      limit: query.limit,
      offset: query.offset,
      summary: {
        activeRuleCount: summary.activeRuleCount,
        modelCount: models.length,
        pricedModelCount,
        ruleCount: summary.ruleCount,
        unpricedModelCount: models.length - pricedModelCount,
      },
      totalCount,
    }
  }

  /**
   * Every priceable model with what it currently costs. This is the coverage
   * view: a model with `activeRuleCount: 0` is one the product is not selling,
   * whatever else is configured for it.
   */
  async listCatalog(actor: AuthActor, at = new Date()): Promise<AdminPricingCatalogResponse> {
    assertAdmin(actor)
    const [models, aggregates] = await Promise.all([
      this.modelSource.listPriceableModels(),
      this.repository.listModelAggregates(at),
    ])
    const byKey = new Map(aggregates.map((aggregate) => [modelKeyOf(aggregate), aggregate]))

    return {
      items: models.map((model): AdminPricingModel => {
        const aggregate = byKey.get(modelKeyOf(model))
        return {
          activeRuleCount: aggregate?.activeRuleCount ?? 0,
          billingMetric: model.billingMetric,
          displayName: model.displayName,
          ...(aggregate ? { maxUnitPrice: aggregate.maxUnitPrice, minUnitPrice: aggregate.minUnitPrice } : {}),
          model: model.model,
          pricingKeys: [...model.pricingKeys],
          provider: model.provider,
          taskKind: model.taskKind,
        }
      }),
    }
  }

  async createRule(
    actor: AuthActor,
    input: CreateAdminPricingRuleInput,
    at = new Date(),
  ): Promise<AdminPricingRule> {
    assertAdmin(actor)
    const rule: PricingRule = {
      activeFrom: input.activeFrom ?? at.toISOString(),
      ...(input.activeTo ? { activeTo: input.activeTo } : {}),
      billingMetric: input.billingMetric,
      currency: input.currency,
      id: createRuleId(),
      model: input.model,
      ...(input.pricingKey ? { pricingKey: input.pricingKey } : {}),
      priority: input.priority,
      provider: input.provider,
      taskKind: input.taskKind,
      unitPrice: input.unitPrice,
    }

    await this.assertNoAmbiguousSibling(rule)
    await this.repository.insertRule({ now: at.toISOString(), rule })
    await this.recordChange(actor, 'pricing_rule_create', rule)
    return this.readRule(rule.id, at)
  }

  /**
   * Price, window and priority are editable; identity is not. Re-targeting a
   * rule at a different model would keep its id and history while silently
   * changing what it charges for, so that is a delete and a create.
   */
  async updateRule(
    actor: AuthActor,
    ruleId: string,
    input: UpdateAdminPricingRuleInput,
    at = new Date(),
  ): Promise<AdminPricingRule> {
    assertAdmin(actor)
    const existing = await this.repository.findRule(ruleId)
    if (!existing) {
      throw ruleNotFound()
    }

    const rule: PricingRule = {
      ...existing.rule,
      activeFrom: input.activeFrom ?? existing.rule.activeFrom,
      currency: input.currency,
      priority: input.priority,
      unitPrice: input.unitPrice,
    }
    if (input.activeTo) {
      rule.activeTo = input.activeTo
    } else {
      delete rule.activeTo
    }

    await this.assertNoAmbiguousSibling(rule)
    if (!(await this.repository.updateRule({ now: at.toISOString(), rule }))) {
      throw ruleNotFound()
    }
    await this.recordChange(actor, 'pricing_rule_update', rule)
    return this.readRule(rule.id, at)
  }

  /**
   * Deletes outright rather than expiring the rule. A price is not a ledger
   * entry: what a task actually charged is already recorded on the task and in
   * billing, so a removed rule loses nothing an operator can audit. Ending a
   * price while keeping the record is what `activeTo` is for.
   */
  async deleteRule(actor: AuthActor, ruleId: string): Promise<void> {
    assertAdmin(actor)
    const existing = await this.repository.findRule(ruleId)
    if (!existing || !(await this.repository.deleteRule(ruleId))) {
      throw ruleNotFound()
    }
    await this.recordChange(actor, 'pricing_rule_delete', existing.rule)
  }

  private async readRule(ruleId: string, at: Date): Promise<AdminPricingRule> {
    const record = await this.repository.findRule(ruleId)
    if (!record) {
      throw ruleNotFound()
    }
    const models = await this.modelSource.listPriceableModels()
    return this.toAdminRule(record, new Map(models.map((model) => [modelKeyOf(model), model])), at)
  }

  private toAdminRule(
    record: AdminPricingRuleRecord,
    known: Map<string, PriceableModel>,
    at: Date,
  ): AdminPricingRule {
    const model = known.get(modelKeyOf(record.rule))
    return {
      ...record.rule,
      ...(model ? { displayName: model.displayName } : {}),
      registered: Boolean(model),
      state: ruleState(record.rule, at),
      updatedAt: record.updatedAt,
    }
  }

  private async assertNoAmbiguousSibling(rule: PricingRule): Promise<void> {
    const siblings = await this.repository.listRulesForIdentity({
      billingMetric: rule.billingMetric,
      excludeRuleId: rule.id,
      model: rule.model,
      pricingKey: rule.pricingKey,
      provider: rule.provider,
      taskKind: rule.taskKind,
    })
    const clash = siblings.some(
      (sibling) => sibling.rule.priority === rule.priority && windowsOverlap(sibling.rule, rule),
    )
    if (clash) {
      throw ruleConflict()
    }
  }

  /**
   * Written to the acting administrator's own auth history, next to the sign-in
   * that made the change. A price change has no target user, so the actor is
   * the subject.
   */
  private async recordChange(actor: AuthActor, action: string, rule: PricingRule): Promise<void> {
    await this.securityService?.recordAuthEvent({
      kind: 'admin_moderation',
      metadata: {
        actorUserId: actor.userId,
        adminAction: action,
        billingMetric: rule.billingMetric,
        model: rule.model,
        pricingKey: rule.pricingKey,
        provider: rule.provider,
        ruleId: rule.id,
        taskKind: rule.taskKind,
        unitPrice: rule.unitPrice,
      },
      userId: actor.userId,
    })
  }
}

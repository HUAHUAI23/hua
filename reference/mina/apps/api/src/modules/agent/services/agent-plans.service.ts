import {
  PlanGraphSchema,
  type AgentPlanStatus,
  type PlanGraph,
  type PlanItem,
} from '@mina/contracts/modules/agent/plan-graph'
import type { AgentTracePlanDebug } from '@mina/contracts/modules/agent/llm-trace'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'

import type { MinaLocale } from '@mina/i18n'
import { HttpError } from '../../../lib/http/http-error'
import type { AgentPlanRecord, AgentPlansRepository, LatestPlanQuery } from '../repositories/agent-plans.repository'
import type { AssetPlanRecovery } from './asset-plan-recovery'
import { aggregatePlanStatus } from '../chains/shared/plan-result'

const nowIso = (): string => new Date().toISOString()

const isUniqueViolation = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('agent_plans_assistant_run_uidx') || message.includes('23505')
}
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

export interface CreateCompiledPlanInput {
  accountId: string
  refreshExisting?: boolean
  attempt?: number
  assistantMessageId?: string
  assistantRunId?: string
  chainKey: ChainKey
  graph: PlanGraph
  items: Array<{
    generatedText?: string
    item: PlanItem
    sourceText: string
  }>
  projectId?: string
  sourceText: string
  status: AgentPlanStatus
  threadId?: string
  workflowId?: string
}

export class AgentPlansService {
  constructor(private readonly plans: AgentPlansRepository,
    private readonly recoverAssets?: (plan: AgentPlanRecord, locale: MinaLocale) => Promise<AssetPlanRecovery>) {}

  async recompileAssets(accountId: string, planId: string, locale: MinaLocale = 'zh-Hans'): Promise<AgentPlanRecord> {
    const plan = await this.getPlan(accountId, planId)
    if (!this.recoverAssets || plan.chainKey !== 'assets.extract') throw new HttpError(422, 'ASSET_PLAN_RECOVERY_UNSUPPORTED', {
      fallbackMessage: 'This plan does not support asset dependency recovery.',
    })
    const recovery = await this.recoverAssets(plan, locale)
    const graph = PlanGraphSchema.parse(recovery.graph)
    if (JSON.stringify(graph) === JSON.stringify(plan.planGraph) && !recovery.assetVariantRepairs.length) return plan
    return this.plans.replacePlan({ ...plan, expectedUpdatedAt: plan.updatedAt,
      planGraph: graph, status: aggregatePlanStatus(graph.items), timestamp: nowIso(),
      assetVariantRepairs: recovery.assetVariantRepairs,
      items: graph.items.map((item, index) => {
        const record = { ...plan.items[index]!, itemIndex: index, title: item.title, status: item.status, compileReport: item.report }
        if (item.status === 'planned') { delete record.errorCode; delete record.errorDebugMessage }
        return record
      }),
    })
  }

  listPlansForScope(input: { accountId: string; workflowId?: string; threadId?: string }) {
    return this.plans.listPlansForScope(input)
  }

  findPlanByAssistantRun(accountId: string, assistantRunId: string) {
    return this.plans.findPlanByAssistantRunId({ accountId, assistantRunId })
  }

  async createCompiledPlan(input: CreateCompiledPlanInput): Promise<AgentPlanRecord> {
    const graph = PlanGraphSchema.parse(input.graph)
    if (input.chainKey === 'assets.extract') graph.imagePurpose ??= 'batch'
    if (input.assistantRunId) {
      const existing = await this.plans.findPlanByAssistantRunId({
        accountId: input.accountId,
        assistantRunId: input.assistantRunId,
      })
      if (existing) {
        return this.resumePlan(input, graph, existing)
      }
    }
    try {
      return await this.createPlanRecord(input, graph)
    } catch (error) {
      // A concurrent retry of the same run may have won the unique
      // index race; the existing plan is the durable answer.
      if (input.assistantRunId && isUniqueViolation(error)) {
        const existing = await this.plans.findPlanByAssistantRunId({
          accountId: input.accountId,
          assistantRunId: input.assistantRunId,
        })
        if (existing) {
          return this.resumePlan(input, graph, existing)
        }
      }
      throw error
    }
  }

  private resumePlan(input: CreateCompiledPlanInput, graph: PlanGraph, existing: AgentPlanRecord) {
    return input.refreshExisting
      ? this.plans.replacePlan({ ...this.planRecordInput(input, graph), id: existing.id,
          expectedUpdatedAt: existing.updatedAt, ...(input.attempt !== undefined ? { attempt: input.attempt } : {}) })
      : existing
  }

  private async createPlanRecord(input: CreateCompiledPlanInput, graph: PlanGraph): Promise<AgentPlanRecord> {
    return this.plans.createPlan(this.planRecordInput(input, graph))
  }

  private planRecordInput(input: CreateCompiledPlanInput, graph: PlanGraph) {
    return {
      accountId: input.accountId,
      ...(input.assistantMessageId ? { assistantMessageId: input.assistantMessageId } : {}),
      ...(input.assistantRunId ? { assistantRunId: input.assistantRunId } : {}),
      chainKey: input.chainKey,
      id: createId('agent_plan'),
      items: input.items.map((item, index) => ({
        ...(item.item.report ? { compileReport: item.item.report } : {}),
        ...(item.item.report.durationSeconds ? { durationSeconds: item.item.report.durationSeconds } : {}),
        ...(item.generatedText ? { generatedText: item.generatedText } : {}),
        id: createId('agent_plan_item'),
        itemIndex: index,
        sourceText: item.sourceText,
        status: item.item.status,
        title: item.item.title,
      })),
      planGraph: graph,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      sourceText: input.sourceText,
      status: input.status,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      timestamp: nowIso(),
      ...(input.workflowId ? { workflowId: input.workflowId } : {}),
    }
  }

  async getPlan(accountId: string, planId: string): Promise<AgentPlanRecord> {
    const plan = await this.plans.findPlanById({ accountId, planId })
    if (!plan) {
      throw new HttpError(404, 'AGENT_PLAN_NOT_FOUND', {
        fallbackMessage: 'Agent plan not found.',
        messageKey: 'api_error_agent_plan_not_found',
      })
    }
    return plan
  }

  async findLatestPlan(input: LatestPlanQuery): Promise<AgentPlanRecord | undefined> {
    return this.plans.findLatestPlan(input)
  }

  async listPlanDebugByAssistantMessage(input: {
    accountId: string
    assistantMessageId: string
    planIds?: readonly string[]
    threadId: string
  }): Promise<AgentTracePlanDebug[]> {
    const byMessage = await this.plans.listPlansByAssistantMessageId(input)
    const messagePlanIds = new Set(byMessage.map((plan) => plan.id))
    const missingPlanIds = [...new Set(input.planIds ?? [])].filter((planId) => !messagePlanIds.has(planId))
    const byPlanIds = (await this.plans.listPlansByIds({
      accountId: input.accountId,
      planIds: missingPlanIds,
    })).filter((plan) => plan.threadId === input.threadId)
    const plans = [...byMessage, ...byPlanIds]
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
    return plans.map((plan) => {
      const graphItems = plan.planGraph?.items ?? []
      const items = graphItems.map((item) => ({
        blockedRefCount: item.report.blockedRefs.length,
        issueCount: item.report.issues.length,
        key: item.key,
        nodeCount: item.nodes.length,
        nodes: item.nodes.map((node) => ({
          ...(node.nodeType === 'image_generation' && node.assetBinding
            ? { assetBinding: node.assetBinding }
            : {}),
          key: node.key,
          nodeType: node.nodeType,
          promptLength: node.prompt.length,
          slotCount: node.mediaSlots.length,
          title: node.title,
        })),
        report: item.report,
        status: item.status,
        title: item.title,
      }))
      return {
        chainKey: plan.chainKey,
        createdAt: plan.createdAt,
        id: plan.id,
        itemCount: graphItems.length,
        items,
        nodeCount: graphItems.reduce((count, item) => count + item.nodes.length, 0),
        status: plan.status,
        updatedAt: plan.updatedAt,
      }
    })
  }
}

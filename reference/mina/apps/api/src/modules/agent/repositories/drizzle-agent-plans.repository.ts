import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'

import { SupersededAssistantRunError } from '../../chat/superseded-assistant-run'
import type { MinaDbClient } from '../../../db/client'
import { agentPlanItems, agentPlans, chatAssistantRuns, storyAssetVariants } from '../../../db/schema'
import type {
  AgentPlanItemRecord,
  AgentPlanRecord,
  AgentPlansRepository,
  LatestPlanQuery,
  CreateAgentPlanRecordInput,
  AssetVariantContextRepair,
} from './agent-plans.repository'

type AgentPlanRow = typeof agentPlans.$inferSelect
type AgentPlanItemRow = typeof agentPlanItems.$inferSelect

const toDate = (value: string): Date => new Date(value)
const toIso = (value: Date): string => value.toISOString()

const itemFromRow = (row: AgentPlanItemRow): AgentPlanItemRecord => ({
  ...(row.compileReport ? { compileReport: row.compileReport } : {}),
  ...(row.durationSeconds !== null ? { durationSeconds: row.durationSeconds } : {}),
  ...(row.errorCode ? { errorCode: row.errorCode } : {}),
  ...(row.errorDebugMessage ? { errorDebugMessage: row.errorDebugMessage } : {}),
  ...(row.generatedText ? { generatedText: row.generatedText } : {}),
  id: row.id,
  itemIndex: row.itemIndex,
  sourceText: row.sourceText,
  status: row.status,
  title: row.title,
})

const planFromRows = (row: AgentPlanRow, items: AgentPlanItemRow[]): AgentPlanRecord => ({
  accountId: row.accountId,
  ...(row.assistantMessageId ? { assistantMessageId: row.assistantMessageId } : {}),
  ...(row.assistantRunId ? { assistantRunId: row.assistantRunId } : {}),
  chainKey: row.chainKey,
  createdAt: toIso(row.createdAt),
  ...(row.errorCode ? { errorCode: row.errorCode } : {}),
  ...(row.errorDebugMessage ? { errorDebugMessage: row.errorDebugMessage } : {}),
  ...(row.errorMessageKey ? { errorMessageKey: row.errorMessageKey } : {}),
  ...(row.errorParams ? { errorParams: row.errorParams } : {}),
  id: row.id,
  items: items.map(itemFromRow),
  ...(row.planGraph ? { planGraph: row.planGraph } : {}),
  ...(row.projectId ? { projectId: row.projectId } : {}),
  sourceText: row.sourceText,
  status: row.status,
  ...(row.threadId ? { threadId: row.threadId } : {}),
  updatedAt: toIso(row.updatedAt),
  ...(row.workflowId ? { workflowId: row.workflowId } : {}),
})

export class DrizzleAgentPlansRepository implements AgentPlansRepository {
  constructor(private readonly db: MinaDbClient) {}

  async listPlansForScope(input: { accountId: string; workflowId?: string; threadId?: string }) {
    if (!input.workflowId && !input.threadId) return []
    const plans = await this.db.select().from(agentPlans).where(and(
      eq(agentPlans.accountId, input.accountId),
      input.workflowId ? eq(agentPlans.workflowId, input.workflowId) : eq(agentPlans.threadId, input.threadId!),
    )).orderBy(desc(agentPlans.createdAt), desc(agentPlans.id))
    // Inventory needs durable graph facts, not potentially large model transcripts.
    return plans.map(plan => planFromRows(plan, []))
  }

  async createPlan(input: CreateAgentPlanRecordInput) {
    const timestamp = toDate(input.timestamp)
    await this.db.transaction(async (tx) => {
      await tx.insert(agentPlans).values({
        accountId: input.accountId,
        assistantMessageId: input.assistantMessageId ?? null,
        assistantRunId: input.assistantRunId ?? null,
        chainKey: input.chainKey,
        createdAt: timestamp,
        errorCode: input.errorCode ?? null,
        errorDebugMessage: input.errorDebugMessage ?? null,
        errorMessageKey: input.errorMessageKey ?? null,
        errorParams: input.errorParams ?? null,
        id: input.id,
        planGraph: input.planGraph ?? null,
        projectId: input.projectId ?? null,
        sourceText: input.sourceText,
        status: input.status,
        threadId: input.threadId ?? null,
        updatedAt: timestamp,
        workflowId: input.workflowId ?? null,
      })
      if (input.items.length > 0) {
        await tx.insert(agentPlanItems).values(this.itemRows(input))
      }
    })
    const plan = await this.findPlanById({ accountId: input.accountId, planId: input.id })
    if (!plan) {
      throw new Error('Agent plan was not loaded after creation.')
    }
    return plan
  }

  private itemRows(input: CreateAgentPlanRecordInput) {
    const timestamp = toDate(input.timestamp)
    return input.items.map((item) => ({
      compileReport: item.compileReport ?? null,
      createdAt: timestamp,
      durationSeconds: item.durationSeconds ?? null,
      errorCode: item.errorCode ?? null,
      errorDebugMessage: item.errorDebugMessage ?? null,
      generatedText: item.generatedText ?? null,
      id: item.id,
      itemIndex: item.itemIndex,
      planId: input.id,
      sourceText: item.sourceText,
      status: item.status,
      title: item.title,
      updatedAt: timestamp,
    }))
  }

  async replacePlan(input: CreateAgentPlanRecordInput & { expectedUpdatedAt: string; attempt?: number; assetVariantRepairs?: AssetVariantContextRepair[] }) {
    return this.db.transaction(async tx => {
      for (const repair of input.assetVariantRepairs ?? []) {
        const [updated] = await tx.update(storyAssetVariants).set({ productionContext: repair.productionContext, updatedAt: toDate(input.timestamp) })
          .where(and(eq(storyAssetVariants.id, repair.variantId), eq(storyAssetVariants.accountId, input.accountId),
            eq(storyAssetVariants.updatedAt, toDate(repair.expectedUpdatedAt)))).returning({ id: storyAssetVariants.id })
        if (!updated) throw new SupersededAssistantRunError(input.assistantRunId ?? input.id)
      }
      if (input.assistantRunId && input.attempt !== undefined) {
        const [run] = await tx.select({ status: chatAssistantRuns.status, attempt: chatAssistantRuns.attemptCount })
          .from(chatAssistantRuns).where(and(eq(chatAssistantRuns.id, input.assistantRunId), eq(chatAssistantRuns.accountId, input.accountId))).for('update')
        if (!run || run.status !== 'running' || run.attempt !== input.attempt) throw new SupersededAssistantRunError(input.assistantRunId)
      }
      const [updated] = await tx.update(agentPlans).set({ planGraph: input.planGraph ?? null, sourceText: input.sourceText,
        status: input.status, errorCode: null, errorDebugMessage: null, errorMessageKey: null, errorParams: null,
        updatedAt: toDate(input.timestamp) }).where(and(eq(agentPlans.id, input.id), eq(agentPlans.accountId, input.accountId),
        eq(agentPlans.updatedAt, toDate(input.expectedUpdatedAt)))).returning()
      if (!updated) throw new SupersededAssistantRunError(input.assistantRunId ?? input.id)
      await tx.delete(agentPlanItems).where(eq(agentPlanItems.planId, input.id))
      const items = input.items.length ? await tx.insert(agentPlanItems).values(this.itemRows(input)).returning() : []
      return planFromRows(updated, items.sort((a, b) => a.itemIndex - b.itemIndex))
    })
  }

  async findPlanByAssistantRunId(input: { accountId: string; assistantRunId: string }) {
    const [plan] = await this.db.select()
      .from(agentPlans)
      .where(and(
        eq(agentPlans.accountId, input.accountId),
        eq(agentPlans.assistantRunId, input.assistantRunId),
      ))
      .limit(1)
    if (!plan) {
      return undefined
    }
    const items = await this.db.select()
      .from(agentPlanItems)
      .where(eq(agentPlanItems.planId, plan.id))
      .orderBy(asc(agentPlanItems.itemIndex), asc(agentPlanItems.id))
    return planFromRows(plan, items)
  }

  async listPlansByAssistantMessageId(input: { accountId: string; assistantMessageId: string }) {
    const plans = await this.db.select()
      .from(agentPlans)
      .where(and(
        eq(agentPlans.accountId, input.accountId),
        eq(agentPlans.assistantMessageId, input.assistantMessageId),
      ))
      .orderBy(asc(agentPlans.createdAt), asc(agentPlans.id))
    if (plans.length === 0) {
      return []
    }
    const items = await this.db.select()
      .from(agentPlanItems)
      .where(inArray(agentPlanItems.planId, plans.map((plan) => plan.id)))
      .orderBy(asc(agentPlanItems.planId), asc(agentPlanItems.itemIndex), asc(agentPlanItems.id))
    const itemsByPlanId = new Map<string, AgentPlanItemRow[]>()
    for (const item of items) {
      const current = itemsByPlanId.get(item.planId) ?? []
      current.push(item)
      itemsByPlanId.set(item.planId, current)
    }
    return plans.map((plan) => planFromRows(plan, itemsByPlanId.get(plan.id) ?? []))
  }

  async listPlansByIds(input: { accountId: string; planIds: readonly string[] }) {
    if (input.planIds.length === 0) {
      return []
    }
    const plans = await this.db.select()
      .from(agentPlans)
      .where(and(
        eq(agentPlans.accountId, input.accountId),
        inArray(agentPlans.id, [...input.planIds]),
      ))
      .orderBy(asc(agentPlans.createdAt), asc(agentPlans.id))
    if (plans.length === 0) {
      return []
    }
    const items = await this.db.select()
      .from(agentPlanItems)
      .where(inArray(agentPlanItems.planId, plans.map((plan) => plan.id)))
      .orderBy(asc(agentPlanItems.planId), asc(agentPlanItems.itemIndex), asc(agentPlanItems.id))
    const itemsByPlanId = new Map<string, AgentPlanItemRow[]>()
    for (const item of items) {
      const current = itemsByPlanId.get(item.planId) ?? []
      current.push(item)
      itemsByPlanId.set(item.planId, current)
    }
    return plans.map((plan) => planFromRows(plan, itemsByPlanId.get(plan.id) ?? []))
  }

  async findPlanById(input: { accountId: string; planId: string }) {
    const [plan] = await this.db.select()
      .from(agentPlans)
      .where(and(eq(agentPlans.accountId, input.accountId), eq(agentPlans.id, input.planId)))
      .limit(1)
    if (!plan) {
      return undefined
    }
    const items = await this.db.select()
      .from(agentPlanItems)
      .where(eq(agentPlanItems.planId, plan.id))
      .orderBy(asc(agentPlanItems.itemIndex), asc(agentPlanItems.id))
    return planFromRows(plan, items)
  }

  async findLatestPlan(input: LatestPlanQuery) {
    const [plan] = await this.db.select()
      .from(agentPlans)
      .where(and(
        eq(agentPlans.accountId, input.accountId),
        eq(agentPlans.chainKey, input.chainKey),
        input.imagePurpose ? sql`${agentPlans.planGraph}->>'imagePurpose' = ${input.imagePurpose}` : undefined,
        ...(input.workflowId
          ? [eq(agentPlans.workflowId, input.workflowId)]
          : input.threadId ? [eq(agentPlans.threadId, input.threadId)] : []),
      ))
      .orderBy(desc(agentPlans.createdAt), desc(agentPlans.id))
      .limit(1)
    if (!plan) {
      return undefined
    }
    if (input.includeItems === false) return planFromRows(plan, [])
    const items = await this.db.select()
      .from(agentPlanItems)
      .where(eq(agentPlanItems.planId, plan.id))
      .orderBy(asc(agentPlanItems.itemIndex), asc(agentPlanItems.id))
    return planFromRows(plan, items)
  }
}

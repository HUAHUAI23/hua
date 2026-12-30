import type {
  AgentPlanRecord,
  AgentPlansRepository,
  LatestPlanQuery,
  CreateAgentPlanRecordInput,
} from '../../../modules/agent/repositories/agent-plans.repository'
import { clone } from '../shared/clone'
import { SupersededAssistantRunError } from '../../../modules/chat/superseded-assistant-run'

export class FakeAgentPlansRepository implements AgentPlansRepository {
  readonly #plans = new Map<string, AgentPlanRecord>()

  async listPlansForScope(input: { accountId: string; workflowId?: string; threadId?: string }): Promise<AgentPlanRecord[]> {
    if (!input.workflowId && !input.threadId) return []
    return [...this.#plans.values()].filter(plan => plan.accountId === input.accountId &&
      (input.workflowId ? plan.workflowId === input.workflowId : plan.threadId === input.threadId)).map(clone)
  }

  get plansForTest(): AgentPlanRecord[] {
    return [...this.#plans.values()].map(clone)
  }

  async createPlan(input: CreateAgentPlanRecordInput): Promise<AgentPlanRecord> {
    if (input.assistantRunId) {
      const existing = await this.findPlanByAssistantRunId({
        accountId: input.accountId,
        assistantRunId: input.assistantRunId,
      })
      if (existing) {
        throw new Error(`duplicate key value violates unique constraint "agent_plans_assistant_run_uidx"`)
      }
    }
    const plan: AgentPlanRecord = {
      accountId: input.accountId,
      ...(input.assistantMessageId ? { assistantMessageId: input.assistantMessageId } : {}),
      ...(input.assistantRunId ? { assistantRunId: input.assistantRunId } : {}),
      chainKey: input.chainKey,
      createdAt: input.timestamp,
      ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.errorDebugMessage ? { errorDebugMessage: input.errorDebugMessage } : {}),
      ...(input.errorMessageKey ? { errorMessageKey: input.errorMessageKey } : {}),
      ...(input.errorParams ? { errorParams: clone(input.errorParams) } : {}),
      id: input.id,
      items: clone(input.items).sort((left, right) => left.itemIndex - right.itemIndex),
      ...(input.planGraph ? { planGraph: clone(input.planGraph) } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      sourceText: input.sourceText,
      status: input.status,
      ...(input.threadId ? { threadId: input.threadId } : {}),
      updatedAt: input.timestamp,
      ...(input.workflowId ? { workflowId: input.workflowId } : {}),
    }
    this.#plans.set(plan.id, plan)
    return clone(plan)
  }

  async replacePlan(input: CreateAgentPlanRecordInput & { expectedUpdatedAt: string; attempt?: number }): Promise<AgentPlanRecord> {
    const existing = this.#plans.get(input.id)
    if (!existing || existing.accountId !== input.accountId || existing.updatedAt !== input.expectedUpdatedAt) throw new SupersededAssistantRunError(input.assistantRunId ?? input.id)
    const plan: AgentPlanRecord = { ...existing, ...(input.planGraph ? { planGraph: input.planGraph } : {}), items: clone(input.items), sourceText: input.sourceText,
      status: input.status, updatedAt: input.timestamp }
    if (!input.planGraph) delete plan.planGraph
    delete plan.errorCode; delete plan.errorDebugMessage; delete plan.errorMessageKey; delete plan.errorParams
    this.#plans.set(input.id, clone(plan))
    return clone(plan)
  }

  async findPlanByAssistantRunId(input: { accountId: string; assistantRunId: string }): Promise<AgentPlanRecord | undefined> {
    const plan = [...this.#plans.values()].find((candidate) =>
      candidate.accountId === input.accountId && candidate.assistantRunId === input.assistantRunId)
    return plan ? clone(plan) : undefined
  }

  async listPlansByAssistantMessageId(input: { accountId: string; assistantMessageId: string }): Promise<AgentPlanRecord[]> {
    return [...this.#plans.values()]
      .filter((candidate) =>
        candidate.accountId === input.accountId && candidate.assistantMessageId === input.assistantMessageId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
      .map(clone)
  }

  async listPlansByIds(input: { accountId: string; planIds: readonly string[] }): Promise<AgentPlanRecord[]> {
    const ids = new Set(input.planIds)
    return [...this.#plans.values()]
      .filter((candidate) => candidate.accountId === input.accountId && ids.has(candidate.id))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
      .map(clone)
  }

  async findPlanById(input: { accountId: string; planId: string }): Promise<AgentPlanRecord | undefined> {
    const plan = this.#plans.get(input.planId)
    return plan?.accountId === input.accountId ? clone(plan) : undefined
  }

  async findLatestPlan(input: LatestPlanQuery): Promise<AgentPlanRecord | undefined> {
    const plan = [...this.#plans.values()]
      .filter((candidate) =>
        candidate.accountId === input.accountId &&
        candidate.chainKey === input.chainKey &&
        (!input.imagePurpose || candidate.planGraph?.imagePurpose === input.imagePurpose) &&
        (input.workflowId
          ? candidate.workflowId === input.workflowId
          : input.threadId ? candidate.threadId === input.threadId : true))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))[0]
    return plan ? clone(input.includeItems === false ? { ...plan, items: [] } : plan) : undefined
  }
}

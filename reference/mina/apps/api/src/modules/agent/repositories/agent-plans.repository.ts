import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { StoryAssetProductionContext } from '@mina/contracts/modules/story-assets'
import type {
  AgentPlanStatus,
  CompileReport,
  PlanGraph,
  PlanItemStatus,
} from '@mina/contracts/modules/agent/plan-graph'

export interface AgentPlanItemRecord {
  compileReport?: CompileReport
  durationSeconds?: number
  errorCode?: string
  errorDebugMessage?: string
  generatedText?: string
  id: string
  itemIndex: number
  sourceText: string
  status: PlanItemStatus
  title: string
}

export interface AgentPlanRecord {
  accountId: string
  assistantMessageId?: string
  assistantRunId?: string
  chainKey: ChainKey
  createdAt: string
  errorCode?: string
  errorDebugMessage?: string
  errorMessageKey?: string
  errorParams?: Record<string, string | number | boolean>
  id: string
  items: AgentPlanItemRecord[]
  planGraph?: PlanGraph
  projectId?: string
  sourceText: string
  status: AgentPlanStatus
  threadId?: string
  updatedAt: string
  workflowId?: string
}

export interface CreateAgentPlanRecordInput {
  accountId: string
  assistantMessageId?: string
  assistantRunId?: string
  chainKey: ChainKey
  errorCode?: string
  errorDebugMessage?: string
  errorMessageKey?: string
  errorParams?: Record<string, string | number | boolean>
  id: string
  items: AgentPlanItemRecord[]
  planGraph?: PlanGraph
  projectId?: string
  sourceText: string
  status: AgentPlanStatus
  threadId?: string
  timestamp: string
  workflowId?: string
}

export interface LatestPlanQuery {
  imagePurpose?: 'batch' | 'edit' | 'supplement'
  accountId: string
  chainKey: ChainKey
  threadId?: string
  workflowId?: string
  /** Overview reads need only the plan graph. Omit the per-item source and generated text rows. */
  includeItems?: boolean
}

export interface AgentPlansRepository {
  listPlansForScope(input: { accountId: string; workflowId?: string; threadId?: string }): Promise<AgentPlanRecord[]>
  createPlan(input: CreateAgentPlanRecordInput): Promise<AgentPlanRecord>
  replacePlan(input: CreateAgentPlanRecordInput & { expectedUpdatedAt: string; attempt?: number; assetVariantRepairs?: AssetVariantContextRepair[] }): Promise<AgentPlanRecord>
  listPlansByAssistantMessageId(input: { accountId: string; assistantMessageId: string }): Promise<AgentPlanRecord[]>
  listPlansByIds(input: { accountId: string; planIds: readonly string[] }): Promise<AgentPlanRecord[]>
  findPlanByAssistantRunId(input: { accountId: string; assistantRunId: string }): Promise<AgentPlanRecord | undefined>
  findPlanById(input: { accountId: string; planId: string }): Promise<AgentPlanRecord | undefined>
  findLatestPlan(input: LatestPlanQuery): Promise<AgentPlanRecord | undefined>
}

export interface AssetVariantContextRepair {
  variantId: string
  expectedUpdatedAt: string
  productionContext: StoryAssetProductionContext
}

import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { AgentPlanStatus, PlanGraph, PlanItem } from '@mina/contracts/modules/agent/plan-graph'

import type {
  GenerateAssistantMessageInput,
  GenerateAssistantMessageResult,
} from '../../../chat/assistant-responder'
import { compileTexts } from '../../compiler/compile-text'
import type { ChainRuntimeDeps } from '../../core/chain-module'
import { resolveAssetScope, scopeProjectId } from '../../core/context/asset-scope'
import { runLocale } from '../../core/runtime/messages'
import { publishStep } from '../../core/runtime/step-events'
import type { AgentPlanRecord } from '../../repositories/agent-plans.repository'

export interface GeneratedPlanItem {
  generatedText: string
  item: PlanItem
  sourceText: string
}

const savePlan = async (deps: ChainRuntimeDeps, input: {
  chainKey: ChainKey
  imagePurpose?: PlanGraph['imagePurpose']
  refreshExisting?: boolean
  generated: GeneratedPlanItem[]
  input: GenerateAssistantMessageInput
  sourceText: string
}, status: AgentPlanStatus): Promise<AgentPlanRecord> => {
  const projectId = scopeProjectId(await resolveAssetScope(deps, input.input))
  await input.input.control?.assertActive()
  return deps.agentPlansService.createCompiledPlan({
    accountId: input.input.accountId,
    chainKey: input.chainKey,
    ...(input.refreshExisting ? { refreshExisting: true, ...(input.input.run?.attempt !== undefined ? { attempt: input.input.run.attempt } : {}) } : {}),
    graph: { ...(input.imagePurpose ? { imagePurpose: input.imagePurpose } : {}), items: input.generated.map((item) => item.item) },
    items: input.generated,
    ...(input.input.run?.assistantMessageId ? { assistantMessageId: input.input.run.assistantMessageId } : {}),
    ...(input.input.run?.id ? { assistantRunId: input.input.run.id } : {}),
    ...(projectId ? { projectId } : {}),
    sourceText: input.sourceText,
    status,
    ...(input.input.thread ? { threadId: input.input.thread.id } : {}),
    ...(input.input.thread?.workflowId ? { workflowId: input.input.thread.workflowId } : {}),
  })
}

/**
 * Save what a fan-out has finished so far into the run's own plan, with a pending entry for every
 * unit still to come. A run that ends early then leaves its finished units where a retry of the
 * same run finds them. Saving progress is never what fails a unit: the final save reports problems.
 */
export const checkpointPlan = async (
  deps: ChainRuntimeDeps,
  input: { chainKey: ChainKey; generated: GeneratedPlanItem[]; input: GenerateAssistantMessageInput; sourceText: string },
): Promise<void> => {
  if (!input.input.run) return
  try { await savePlan(deps, { ...input, refreshExisting: true }, 'partial') } catch { /* progress only */ }
}

export const aggregatePlanStatus = (items: PlanItem[]): AgentPlanStatus => {
  const executable = items.some((item) => item.status !== 'failed')
  if (!executable) {
    return 'failed'
  }
  if (items.some((item) => item.status === 'failed')) {
    return 'partial'
  }
  if (items.some((item) => item.status === 'blocked')) {
    return 'blocked'
  }
  return 'planned'
}

/**
 * Persist a compiled plan and shape the standard plan chat result
 * (plan part + localized summary). Shared by every plan-producing
 * chain family.
 */
export const persistPlanResult = async (
  deps: ChainRuntimeDeps,
  input: {
    chainKey: ChainKey
    imagePurpose?: PlanGraph['imagePurpose']
    refreshExisting?: boolean
    generated: GeneratedPlanItem[]
    input: GenerateAssistantMessageInput
    sourceText: string
  },
): Promise<GenerateAssistantMessageResult> => {
  const graph: PlanGraph = {
    items: input.generated.map((item) => item.item),
  }
  const status = aggregatePlanStatus(graph.items)
  publishStep(input.input, 'plan.persist', 'persist', 'start', { data: { chainKey: input.chainKey, status } })
  const plan = await savePlan(deps, input, status)
  // The compile's quality counts ride on the step that already closes it, so the timeline gains
  // no row and the counts are kept with the run.
  publishStep(input.input, 'plan.persist', 'persist', 'complete', { data: { ...planQualityData(input.chainKey, graph), planId: plan.id } })
  return compiledPlanResponse(plan, input.input)
}

/**
 * How often rules touch the work, per compile: failures and warnings by code, repair rounds and
 * degradations (refs dropped, states substituted, storyboard blocks unread). Recorded on the run's
 * step timeline so whether a rule is getting in the way of creative output can be measured
 * instead of guessed. Counts and codes only; no model text.
 */
export const planQualityData = (chainKey: string, graph: PlanGraph): Record<string, string | number> => {
  const data: Record<string, string | number> = { chainKey, items: graph.items.length,
    failed: graph.items.filter(item => item.status === 'failed').length, blocked: graph.items.filter(item => item.status === 'blocked').length }
  let warnings = 0, repairs = 0
  for (const item of graph.items) {
    for (const issue of item.report.issues) {
      const key = `${issue.severity === 'error' ? 'fail' : issue.severity === 'warning' ? 'warn' : 'info'}_${issue.code}`.slice(0, 80)
      data[key] = (Number(data[key]) || 0) + 1
      if (issue.severity === 'warning') warnings += 1
      if (typeof issue.params.repairAttempts === 'number') repairs = Math.max(repairs, issue.params.repairAttempts)
    }
    for (const adjustment of item.report.adjustments) {
      const key = `adjust_${adjustment.code}`.slice(0, 80)
      data[key] = (Number(data[key]) || 0) + 1
    }
  }
  return { ...data, warnings, maxRepairAttempts: repairs }
}

export const compiledPlanResponse = (plan: AgentPlanRecord, input: GenerateAssistantMessageInput): GenerateAssistantMessageResult => {
  const texts = compileTexts(runLocale(input))
  const graph = plan.planGraph ?? { items: [] }
  const blockedCount = graph.items.filter((item) => item.status === 'blocked').length
  const failedCount = graph.items.filter((item) => item.status === 'failed').length
  const warningCount = graph.items.reduce((total, item) => total + item.report.issues.filter(issue => issue.severity === 'warning').length, 0)
  return {
    parts: [
      {
        blockedCount,
        chainKey: plan.chainKey,
        failedCount,
        itemCount: graph.items.length,
        planId: plan.id,
        status: plan.status,
        type: 'plan',
        ...(warningCount ? { warningCount } : {}),
      },
      {
        text: texts.planSummary({
          blocked: blockedCount,
          count: graph.items.length,
          failed: failedCount,
          ...(warningCount ? { warnings: warningCount } : {}),
        }),
        type: 'text',
      },
    ],
    status: 'sent',
  }
}

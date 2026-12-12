import type { CreateAgentPlanRecordInput } from '../../../modules/agent/repositories/agent-plans.repository'

const timestamp = '2026-01-01T00:00:00.000Z'

export const buildCreateAgentPlanInput = (
  patch: Partial<CreateAgentPlanRecordInput> = {},
): CreateAgentPlanRecordInput => ({
  accountId: patch.accountId ?? 'account_test',
  chainKey: patch.chainKey ?? 'production.storyboard_to_video',
  id: patch.id ?? 'agent_plan_1',
  items: patch.items ?? [
    {
      id: 'agent_plan_item_1',
      itemIndex: 1,
      sourceText: 'Shot 1 source.',
      status: 'planned',
      title: 'Shot 1',
    },
  ],
  sourceText: patch.sourceText ?? 'Storyboard source.',
  status: patch.status ?? 'planned',
  timestamp: patch.timestamp ?? timestamp,
  ...(patch.assistantMessageId ? { assistantMessageId: patch.assistantMessageId } : {}),
  ...(patch.errorCode ? { errorCode: patch.errorCode } : {}),
  ...(patch.errorDebugMessage ? { errorDebugMessage: patch.errorDebugMessage } : {}),
  ...(patch.errorMessageKey ? { errorMessageKey: patch.errorMessageKey } : {}),
  ...(patch.errorParams ? { errorParams: patch.errorParams } : {}),
  ...(patch.planGraph ? { planGraph: patch.planGraph } : {}),
  ...(patch.projectId ? { projectId: patch.projectId } : {}),
  ...(patch.threadId ? { threadId: patch.threadId } : {}),
  ...(patch.workflowId ? { workflowId: patch.workflowId } : {}),
})

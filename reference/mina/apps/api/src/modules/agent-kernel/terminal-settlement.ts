import type { MinaDbTransaction } from '../../db/client'
import type { AgentKernelRepository, NewItem, SessionRecord } from './agent-kernel.repository'

export const skippedAfterTerminal = (call: { id: string; name: string }) => ({
  callId: call.id, name: call.name, status: 'error' as const,
  summary: 'This call was not executed because the objective already ended.',
})

/** Session and objective are locked. Nothing may return false once any write has succeeded. */
export const recordTerminal = async (repository: AgentKernelRepository, session: SessionRecord,
  input: Parameters<AgentKernelRepository['settleObjective']>[1], tx: MinaDbTransaction): Promise<boolean> => {
  const receipt = input.terminal
  if (!receipt) return true
  if (session.activeRun?.interruptedBy || receipt.runId && receipt.runId !== session.activeRun?.runId) return false
  if (receipt.validate && !await receipt.validate(tx)) return false
  const result = await repository.settleToolCall(session.id, receipt.callId, {
    workerId: receipt.workerId, status: 'succeeded', timestamp: receipt.timestamp, result: receipt.result,
    receipt: { eventKey: input.eventKey, ...input.eventPayload },
  }, tx)
  if (!result) return false
  if (result.objectiveId !== session.activeObjectiveId || result.name !== receipt.result.name) throw new Error('Terminal ledger ownership changed.')
  const run = receipt.runId ? { runId: receipt.runId } : {}
  const items: NewItem[] = [
    { kind: 'tool_result', refId: receipt.callId, ...run, payload: { ...receipt.result } },
    ...receipt.skipped.map(call => ({ kind: 'tool_result' as const, refId: call.id, ...run, payload: skippedAfterTerminal(call) })),
    { kind: 'notice', refId: input.eventKey, ...run, payload: { type: `objective_${input.status}`, ...input.eventPayload } },
  ]
  if ((await repository.appendItems(session, items, tx)).length !== items.length) throw new Error('Terminal transcript conflicts with an existing result.')
  return true
}

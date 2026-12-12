import { estimateTokens } from '@mina/contracts/modules/free-chat'

import type { ChatRunSettledHook } from '../../chat/conversation-context'
import type { FreeChatRepository } from '../free-chat.repository'
import type { FreeChatCaches } from './caches'
import { renderReferenceSummary } from './render'
import { isContextTurn, turnsFromMetas } from './turns'

const CHECKPOINTS_KEPT = 20

/**
 * Lands a compression run's result in the same transaction as the summary message: a lane's
 * reference summary becomes part of its frozen context, a manual compaction a new checkpoint.
 * A failed lane summary leaves the lane `failed`, offering retry or verbatim history.
 */
export const createRunSettlement = (deps: {
  repository: FreeChatRepository
  caches: FreeChatCaches
  laneChanged(accountId: string, threadId: string, laneId: string): void
}): ChatRunSettledHook => async ({ run, thread, message, status, tx }) => {
  if (run.chainKey !== 'conversation.compact' || !message.laneId) return
  const { repository } = deps
  const [request] = await repository.loadMessages(thread.id, [run.userMessageId])
  const part = request?.parts[0]
  const lane = await repository.findLane(thread.id, message.laneId)
  if (part?.type !== 'compress_request' || !lane) return
  if (status !== 'succeeded') {
    if (part.purpose === 'lane_summary') {
      await repository.setLaneStatus(thread.id, lane.id, 'failed')
      deps.laneChanged(thread.accountId, thread.id, lane.id)
    }
    return
  }
  const summary = message.parts.find(item => item.type === 'reference_summary')
  if (summary?.type !== 'reference_summary' || !summary.text.trim()) return
  if (part.purpose === 'lane_summary') {
    const metas = await repository.listMessageMetas({ threadId: thread.id, limit: 4_000,
      lanes: (lane.compressSource ?? []).map(range => ({ laneId: range.laneId, fromOrder: range.fromOrder, toOrder: range.toOrder })) })
    const content = renderReferenceSummary(part.sourceLabel, summary.text, run.locale ?? 'en')
    await repository.upsertSummaryReference({
      laneId: lane.id, accountId: thread.accountId, kind: 'summary', sourceLabel: part.sourceLabel, summaryMessageId: message.id, content,
      contentMode: 'both', turnCount: part.turns, omittedTurns: 0, tokenEstimate: estimateTokens(content),
      sourceUserOrders: turnsFromMetas(metas).filter(isContextTurn).map(turn => turn.userOrder),
    }, tx)
    await repository.setLaneStatus(thread.id, lane.id, 'ready', tx)
    deps.caches.forgetLaneReferences(lane.id)
    return
  }
  const [previous] = await repository.latestCompactions([lane.id])
  await repository.insertCompaction({
    laneId: lane.id, accountId: thread.accountId, upToOrder: part.upToOrder ?? request!.orderIndex - 1,
    foldedTurns: (previous?.foldedTurns ?? 0) + part.turns, summary: summary.text, tokenEstimate: estimateTokens(summary.text),
    trigger: 'manual', runId: run.id, userId: run.userId, keep: CHECKPOINTS_KEPT, ...(run.model ? { model: run.model } : {}),
  }, tx)
}

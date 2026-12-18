/** 持久应用编排。未知写入保留占位，恢复只接受 Host 唯一核实的回执。 */
import type { TaskInitiator } from '@hua/contracts'
import type { PlaybookRunId } from './contract.ts'
import { ChainError } from './errors.ts'
import type { ChainContext } from './input.ts'
import { revalidate } from './revalidate.ts'
import type { ChainRequest, ChainRunId } from './requests.ts'
import type { ApplyReceipt, ChainCandidate, Selection } from './results.ts'
import { ChainStore } from './store.ts'
import type { PendingApplication } from './applications.ts'
import { writeCandidate, type ChainTargets } from './write-candidate.ts'

/** 供 Host 冷启动前加载的已记录上下文和目标核验器。 */
export interface ChainApplicationHost {
  readonly authorize: (request: ChainRequest, origin: TaskInitiator, owner?: PlaybookRunId) => void
  readonly targets: ChainTargets
  readonly context: (runId: ChainRunId) => ChainContext
  /** 只在唯一证明目标已经写入时返回回执，查无或歧义都返回 undefined。 */
  readonly verify: (
    request: ChainRequest, candidate: ChainCandidate, intent: PendingApplication,
  ) => ApplyReceipt | undefined
}

/**
 * @param store - 本机运行和应用存储。
 * @param host - 当前绑定 Host 的目标服务、冻结上下文和恢复核验器。
 * @param runId - 已授权的成功运行。
 * @param selection - 候选整体或一个 AST 项。
 * @param origin - Host 绑定的发起人。
 * @param owner - 工作台运行 ID（若运行属于工作台）。
 * @returns 原回执或本次目标写入返回的回执。
 */
export function applyStoredCandidate(
  store: ChainStore, host: ChainApplicationHost, runId: ChainRunId, selection: Selection,
  origin: TaskInitiator, owner?: PlaybookRunId,
): ApplyReceipt {
  const run = store.get(runId)
  host.authorize(run.request, origin, owner)
  const outcome = store.outcome(runId)
  const reservation = store.beginApplication(runId, selection, origin, owner)
  if (reservation.state === 'applied') return reservation.receipt
  if (outcome?.status !== 'succeeded') throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
  try {
    revalidate(host.targets, run.request, host.context(runId), outcome.candidate, selection)
  } catch (cause) {
    if (cause instanceof ChainError && [
      'HUA_CHAIN_INVALID_INPUT', 'HUA_CHAIN_FORBIDDEN', 'HUA_CHAIN_STALE_INPUT',
      'HUA_CHAIN_WRITE_CONFLICT', 'HUA_CHAIN_PLAN_BLOCKED', 'HUA_CHAIN_OUTPUT_INVALID',
    ].includes(cause.code)) store.releaseApplication(reservation.id)
    throw cause
  }
  // Once a target method is called, an exception may follow a committed write.
  // Leave the durable intent pending until Host verification can establish the result.
  const receipt = writeCandidate(host.targets, runId, run.request, outcome.candidate, selection, origin)
  store.recordApplicationEvidence(reservation.id, receipt)
  return store.commitApplication(reservation.id, receipt)
}

/**
 * @param store - 本机运行和应用存储。
 * @param host - 当前绑定 Host 的目标服务与唯一目标核验器。
 * @param runId - 需恢复检查的运行。
 * @returns 唯一核实且补记的回执，未知项继续保留 pending。
 */
export function recoverStoredApplications(
  store: ChainStore, host: ChainApplicationHost, runId: ChainRunId,
): readonly ApplyReceipt[] {
  const run = store.get(runId)
  const pending = store.pendingApplications(runId)
  for (const intent of pending) host.authorize(run.request, intent.origin, run.playbookRunId)
  const outcome = store.outcome(runId)
  if (outcome?.status !== 'succeeded') throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
  const recovered: ApplyReceipt[] = []
  for (const intent of pending) {
    const receipt = intent.evidence ?? host.verify(run.request, outcome.candidate, intent)
    if (receipt) recovered.push(store.commitApplication(intent.id, receipt))
  }
  return recovered
}

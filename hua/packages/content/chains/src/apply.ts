/** 持久应用编排。未知写入保留占位，恢复只接受 Host 唯一核实的回执。 */
import type { TaskInitiator } from '@hua/contracts'
import { AssetError } from '@hua/story-assets'
import { StyleProfileError } from '@hua/style-profiles'
import type { PlaybookRunId } from './contract.ts'
import { ChainError } from './errors.ts'
import type { ChainContext } from './input.ts'
import { revalidate } from './revalidate.ts'
import type { ChainRequest, ChainRunId } from './requests.ts'
import type { ApplyReceipt, ChainCandidate, Selection } from './results.ts'
import { ChainStore } from './store.ts'
import type { PendingApplication } from './applications.ts'
import { reviewedCandidate, writeCandidate, type ChainTargets } from './write-candidate.ts'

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
 * @param reviewedContent - 工作台逐处确认后合成的稿件。
 * @param owner - 工作台运行 ID（若运行属于工作台）。
 * @returns 原回执或本次目标写入返回的回执。
 */
export function applyStoredCandidate(
  store: ChainStore, host: ChainApplicationHost, runId: ChainRunId, selection: Selection,
  origin: TaskInitiator, owner?: PlaybookRunId, reviewedContent?: string,
): ApplyReceipt {
  const run = store.get(runId)
  host.authorize(run.request, origin, owner)
  const reservation = store.beginApplication(runId, selection, origin, owner)
  if (reservation.state === 'applied') return reservation.receipt
  let candidate: ChainCandidate
  try {
    const outcome = store.outcome(runId)
    if (outcome?.status !== 'succeeded') throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    candidate = reviewedCandidate(outcome.candidate, owner, reviewedContent)
    revalidate(host.targets, run.request, host.context(runId), candidate, selection)
  } catch (cause) {
    store.releaseApplication(reservation.id)
    throw cause
  }
  // 目标可能在提交后抛错，进入写入后须保留占位供 Host 核实；写前资产冲突、无变更风格候选与原子写前修订冲突均未写入，可释放占位。
  let receipt: ApplyReceipt
  try {
    receipt = writeCandidate(host.targets, runId, run.request, candidate, selection, origin)
  } catch (cause) {
    if (
      (cause instanceof AssetError && cause.code === 'HUA_ASSET_CONFLICT')
      || (candidate.chain === 'style' && candidate.unchanged)
      || (cause instanceof ChainError && cause.code === 'HUA_CHAIN_WRITE_CONFLICT'
        && cause.cause instanceof StyleProfileError && cause.cause.code === 'HUA_STYLE_PROFILE_REV_CONFLICT')
    ) {
      store.releaseApplication(reservation.id)
    }
    throw cause
  }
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
  const pending = store.pendingApplications(runId)
  if (!pending.length) return []
  const run = store.get(runId)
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

/** 以注入的内存服务模拟用户确认，只接受完整候选或一个资产项。 */
import { InsertablePlanGraphSchema, type InsertPlanResult, type PlanGraph, type TaskInitiator } from '@hua/contracts'
import type { Documents } from '@hua/documents'
import type { CanvasId } from '@hua/ids'
import type { StoryAssets } from '@hua/story-assets'
import type { StyleProfiles } from '@hua/style-profiles'
import { ChainError } from './errors.ts'
import type { ChainRequest, ChainRunId } from './requests.ts'
import type { ApplyReceipt, ChainCandidate, Selection } from './results.ts'

/** 新建和追加稿件使用同一文档类型。 */
export const documentKinds = { screenplay: 'script', storyboard: 'storyboard' } as const

/** 测试方提供目标服务，画布只需返回插入回执。 */
export interface FakeChainTargets {
  readonly documents: Pick<Documents, 'list' | 'create' | 'save'>
  readonly storyAssets: Pick<StoryAssets, 'upsert'>
  readonly styleProfiles: Pick<StyleProfiles, 'save'>
  readonly insertPlan: (canvasId: CanvasId, graph: PlanGraph, runId: ChainRunId) => InsertPlanResult
}

/**
 * @param targets - 测试的写入目标。
 * @param runId - 已授权的成功运行。
 * @param request - 登记时保存的请求。
 * @param candidate - 完整产物。
 * @param selection - 需要首次应用的项。
 * @param origin - Host 绑定的发起人。
 * @returns 目标实际写入的版本、引用键或节点映射。
 */
export function writeCandidate(
  targets: FakeChainTargets, runId: ChainRunId, request: ChainRequest, candidate: ChainCandidate,
  selection: Selection, origin: TaskInitiator,
): ApplyReceipt {
  const { scope } = request
  if (selection.kind === 'asset') {
    const item = candidate.chain === 'assets_extract' && candidate.items.find(entry => entry.itemId === selection.itemId)
    if (!item) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    const asset = targets.storyAssets.upsert(scope, item.input, origin)
    return { kind: 'asset', runId, itemId: item.itemId, assetId: asset.id, refKey: asset.refKey }
  }
  if ((request.chain === 'screenplay' || request.chain === 'storyboard') && candidate.chain === request.chain) {
    const { target } = request.intent
    const { content, basisRefs } = candidate
    const author = origin.author
    if (target.kind === 'create') {
      const kind = documentKinds[request.chain]
      const doc = targets.documents.create(scope, { kind, title: target.title, content, basisRefs, author })
      return { kind: 'document', runId, documentId: doc.id, version: doc.currentVersion }
    }
    const saved = targets.documents.save(target.documentId, content, { expectedVersion: target.expectedVersion, basisRefs, author })
    return { kind: 'document', runId, documentId: saved.documentId, version: saved.version }
  }
  if (request.chain === 'style' && candidate.chain === 'style') {
    const saved = targets.styleProfiles.save(scope, candidate.profile, request.intent.current?.rev ?? null)
    return { kind: 'style', runId, id: saved.id, rev: saved.rev }
  }
  if (request.chain === 'shots_compile' && candidate.chain === 'shots_compile') {
    const { canvasId, storyboard, shotIds } = request.intent
    const graph = InsertablePlanGraphSchema.safeParse(candidate.graph)
    if (!graph.success || graph.data.items.length !== shotIds.length || graph.data.items.some(({ identity }) =>
      identity.documentId !== storyboard.documentId || !shotIds.includes(identity.shotId))) {
      throw new ChainError('HUA_CHAIN_PLAN_BLOCKED')
    }
    return { kind: 'plan', runId, result: targets.insertPlan(canvasId, graph.data, runId) }
  }
  throw new ChainError('HUA_CHAIN_INVALID_INPUT')
}

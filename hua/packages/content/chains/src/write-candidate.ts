/** 校验通过后调用 Host 目标，回执只取目标实际返回的标识。 */
import { type InsertPlanResult, type PlanGraph, type PlanItem, type PlanNode, type TaskInitiator } from '@hua/contracts'
import type { Documents } from '@hua/documents'
import type { GenerationService } from '@hua/generation'
import type { CanvasId, MediaObjectId } from '@hua/ids'
import type { StoryAssets } from '@hua/story-assets'
import { StyleProfileError, type StyleProfiles } from '@hua/style-profiles'
import type { PlaybookRunId } from './contract.ts'
import { ChainError } from './errors.ts'
import type { ChainInputServices } from './input.ts'
import type { ChainRequest, ChainRunId } from './requests.ts'
import type { ApplyReceipt, ChainCandidate, Selection } from './results.ts'

/**
 * @param candidate - 链产生的完整候选，保留原始对照和依据。
 * @param owner - 经授权的工作台运行。
 * @param content - 由工作台按已接受的修改合成的正文。
 * @returns 仅供本次写入的候选。
 */
export function reviewedCandidate(candidate: ChainCandidate, owner?: PlaybookRunId, content?: string): ChainCandidate {
  if (content === undefined) return candidate
  if (!owner || candidate.chain !== 'screenplay' || !content.trim()) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  return { ...candidate, content }
}

/** 新建和追加稿件使用同一文档类型。 */
export const documentKinds = { screenplay: 'script', storyboard: 'storyboard' } as const

/** Host 复用编译器的逐镜解析，按当前文本、分集、声音和媒体授权返回绑定。 */
export interface ChainTargets extends Pick<ChainInputServices, 'shotResources'> {
  readonly documents: Pick<Documents, 'list' | 'read' | 'create' | 'save'>
  readonly storyAssets: Pick<StoryAssets, 'upsert' | 'manifest' | 'get'>
  readonly styleProfiles: Pick<StyleProfiles, 'read' | 'save'>
  readonly generation: Pick<GenerationService, 'spec'>
  /** 同一引用键在首帧提示词与视频提示词中可指向不同的资产变体。 */
  readonly resolveBinding: (
    request: ChainRequest<'shots_compile'>, item: PlanItem, key: string, node: Exclude<PlanNode, { nodeType: 'text' }>,
  ) => MediaObjectId | undefined
  readonly insertPlan: (canvasId: CanvasId, graph: PlanGraph, runId: ChainRunId) => InsertPlanResult
}

/**
 * @param targets - 已授权的写入目标。
 * @param runId - 已授权的成功运行。
 * @param request - 登记时保存的请求。
 * @param candidate - 完整产物。
 * @param selection - 需要首次应用的项。
 * @param origin - Host 绑定的发起人。
 * @returns 目标实际写入的版本、引用键或节点映射。
 */
export function writeCandidate(
  targets: ChainTargets, runId: ChainRunId, request: ChainRequest, candidate: ChainCandidate,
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
    if (candidate.unchanged) {
      const expected = request.intent.current
      if (!expected) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
      const current = targets.styleProfiles.read(scope)
      if (!current || current.id !== expected.id || current.rev !== expected.rev) {
        throw new ChainError('HUA_CHAIN_WRITE_CONFLICT', {
          cause: new StyleProfileError('HUA_STYLE_PROFILE_REV_CONFLICT', current?.rev ?? null),
        })
      }
      return { kind: 'style', runId, id: current.id, rev: current.rev }
    }
    try {
      const saved = targets.styleProfiles.save(scope, candidate.profile, request.intent.current?.rev ?? null)
      return { kind: 'style', runId, id: saved.id, rev: saved.rev }
    } catch (cause) {
      if (cause instanceof StyleProfileError && cause.code === 'HUA_STYLE_PROFILE_REV_CONFLICT') {
        throw new ChainError('HUA_CHAIN_WRITE_CONFLICT', { cause })
      }
      throw cause
    }
  }
  if (request.chain === 'shots_compile' && candidate.chain === 'shots_compile') {
    return { kind: 'plan', runId, result: targets.insertPlan(request.intent.canvasId, candidate.graph, runId) }
  }
  throw new ChainError('HUA_CHAIN_INVALID_INPUT')
}

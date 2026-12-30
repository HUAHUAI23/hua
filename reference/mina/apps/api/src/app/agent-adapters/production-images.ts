import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import type { WorkflowCanvasNode, WorkflowCanvasEdge } from '@mina/contracts/modules/canvas'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { MinaDbTransaction } from '../../db/client'
import { agentPlans, storyAssets, storyAssetImages, storyAssetVariants, styleProfiles } from '../../db/schema'
import { digest } from '../../lib/content-digest'
import type { AgentPlanRecord } from '../../modules/agent/repositories/agent-plans.repository'
import type { ProductionWorkspace } from '../../modules/agent-capabilities/video-studio/ports'
import type { SessionRef } from '../../modules/agent-kernel/public/capability'
import { ExecutionRefusal, type ExecutionCandidate, type ExecutionTarget, type PreparedTarget } from '../../modules/agent-kernel/public/execution'
import { AssetPlanInputChanged, projectAssetPlanItems } from '../../modules/series/asset-plan-canvas-sync'
import { applyServerCanvasChange } from '../../modules/workflows/collaboration/server-canvas-write'

type Canvas = { nodes: WorkflowCanvasNode[]; edges: WorkflowCanvasEdge[] }
type Version = {
  assetId: string; assetVersion: string; id: string; version: string; ref: string; label?: string
  views?: Array<{ renderKey: string; title: string }>
  images: Array<readonly [string, string]>
}
type Input = {
  session: SessionRef; workspace: ProductionWorkspace; plan: AgentPlanRecord
  styled: { styleRevision: string; styleVersion: number; items: readonly PlanItem[]; versions: Version[]
    recovery?: Array<{ code: string; state: string }>; waiting?: number
    supplied?: string[]; omitted?: string[]; dependencies?: Map<string, string[]>; bindings?: Map<string, Set<string>>
    refreshItemKeys: string[]; outdatedRefs: string[]; unrestyledRefs: string[] }
  regenerate: string[]
  runtime: readonly { nodeId: string; status?: string | undefined }[]
  snapshot: Canvas
}

export interface ImageProjection {
  project(canvas: Canvas): Canvas
  place(tx: MinaDbTransaction, key: string): Promise<void>
}
type RunInput = { selectedNodeId: string; targetNodeIds?: string[] }
const changed = () => new ExecutionRefusal('plan_changed', 'The image plan, state, inputs or selection changed. Check the current generation scope.')

/** Check the plan and precisely the selected state versions while holding the same locks as admission. */
const verify = async (tx: MinaDbTransaction, input: Input, versions: Version[]) => {
  const { plan, session: { accountId }, workspace, styled } = input
  const [source] = await tx.select({ version: agentPlans.updatedAt, status: agentPlans.status, graph: agentPlans.planGraph }).from(agentPlans)
    .where(and(eq(agentPlans.accountId, accountId), eq(agentPlans.workflowId, workspace.workflowId), eq(agentPlans.id, plan.id))).for('share')
  const [style] = await tx.select({ version: styleProfiles.version }).from(styleProfiles)
    .where(and(eq(styleProfiles.accountId, accountId), eq(styleProfiles.scopeType, 'project'), eq(styleProfiles.scopeId, workspace.projectId))).for('share')
  if (!source || source.status !== plan.status || source.version.toISOString() !== plan.updatedAt
    || digest(source.graph) !== digest(plan.planGraph) || (style?.version ?? 0) !== styled.styleVersion) throw changed()
  const ids = versions.map(version => version.id)
  const assets = await tx.select({ id: storyAssets.id, updated: storyAssets.updatedAt }).from(storyAssets)
    .where(and(eq(storyAssets.accountId, accountId), eq(storyAssets.scopeType, 'project'), eq(storyAssets.scopeId, workspace.projectId),
      inArray(storyAssets.id, versions.map(v => v.assetId)), isNull(storyAssets.deletedAt))).orderBy(storyAssets.id).for('share')
  const variants = await tx.select({ id: storyAssetVariants.id, updated: storyAssetVariants.updatedAt }).from(storyAssetVariants)
    .where(and(eq(storyAssetVariants.accountId, accountId), inArray(storyAssetVariants.id, ids), isNull(storyAssetVariants.deletedAt)))
    .orderBy(storyAssetVariants.id).for('update')
  const images = await tx.select({ id: storyAssetImages.id, variant: storyAssetImages.variantId, updated: storyAssetImages.updatedAt }).from(storyAssetImages)
    .where(and(eq(storyAssetImages.accountId, accountId), inArray(storyAssetImages.variantId, ids), isNull(storyAssetImages.deletedAt)))
    .orderBy(storyAssetImages.id).for('share')
  for (const version of versions) {
    if (assets.find(row => row.id === version.assetId)?.updated.toISOString() !== version.assetVersion
      || variants.find(row => row.id === version.id)?.updated.toISOString() !== version.version
      || digest(images.filter(row => row.variant === version.id).map(row => [row.id, row.updated.toISOString()]).sort()) !== digest(version.images)) throw changed()
  }
}


/** Project in memory for pricing. Only approved nodes are merged, under the workflow snapshot lock. */
export const prepareImageTargets = async (input: Input,
  prepare: (runs: RunInput[], projection: ImageProjection) => Promise<PreparedTarget[]>,
  fixed?: readonly ExecutionTarget[]): Promise<ExecutionCandidate> => {
  const { session, workspace, styled, plan, regenerate, runtime, snapshot } = input
  const zh = session.locale.startsWith('zh')
  const variants = new Set(styled.items.flatMap(item => item.identity?.kind === 'asset_variant' ? [item.identity.variantId] : []))
  if (regenerate.some(id => !variants.has(id))) throw changed()
  const layout = { planId: plan.id, items: styled.items, executePlan: true, episodeId: workspace.episodeId, reboundSlots: styled.bindings,
    sectionTitle: zh ? '资产' : 'Assets', refreshItemKeys: styled.refreshItemKeys }
  const project = (canvas: Canvas) => {
    try { return projectAssetPlanItems(structuredClone({ nodes: canvas.nodes, edges: canvas.edges }), layout) }
    catch (error) {
      if (error instanceof AssetPlanInputChanged) throw changed()
      throw error
    }
  }
  const projected = project(snapshot)
  const nodes = new Map(projected.nodes.map(node => [node.id, node]))
  const statuses = new Map(runtime.map(row => [row.nodeId, row.status]))
  const again = new Set([...projected.insertedNodeIds, ...projected.refreshedNodeIds])
  const skip = (id: string) => ['queued', 'running', 'preparing'].includes(statuses.get(id) ?? '') ? 'already_running'
    : !again.has(id) && statuses.get(id) === 'succeeded' ? 'already_satisfied' : undefined
  const groups = new Map<string, string[]>()
  const prepared = new Map<string, PreparedTarget>()
  const scope = digest(workspace)
  if (fixed) {
    for (const original of fixed) {
      const ids = original.charges.map(price => price.key)
      if (!ids.length || original.selection.planId !== plan.id || original.selection.workspace !== scope ||
        ids.some(id => !projected.nodeIds.includes(id) ||
          (nodes.get(id)?.parentId === projected.sectionId ? projected.sectionId : id) !== original.key)) throw changed()
      if (ids.every(skip)) {
        prepared.set(original.key, { terms: original, skip: ids.some(id => skip(id) === 'already_running') ? 'already_running' : 'already_satisfied' })
      } else {
        // A section is one atomic run. A subset requires a new review of its dependency graph.
        if (ids.some(skip)) throw changed()
        groups.set(original.key, ids)
      }
    }
  } else {
    for (const id of new Set(projected.nodeIds)) {
      if (skip(id)) continue
      const key = nodes.get(id)?.parentId === projected.sectionId ? projected.sectionId : id
      groups.set(key, [...groups.get(key) ?? [], id])
    }
  }
  const versions = (ids: string[], includeSources = false) => {
    const stateIds = new Set(ids.map(id => {
      const data = nodes.get(id)?.data
      if (data?.nodeType !== 'image_generation' || !data.config.assetBinding?.variantId) throw changed()
      return data.config.assetBinding.variantId
    }))
    if (includeSources) for (const id of [...stateIds]) {
      for (const source of styled.dependencies?.get(id) ?? []) stateIds.add(source)
    }
    const selected = styled.versions.filter(v => stateIds.has(v.id)).sort((a, b) => a.id.localeCompare(b.id))
    if (selected.length !== stateIds.size) throw changed()
    return selected
  }
  const merge = (current: Canvas, ids: string[]) => {
    const next = project(current)
    const selected = new Set(ids)
    if (next.sectionId !== projected.sectionId || ids.some(id => !next.nodeIds.includes(id))) throw changed()
    const material = (canvas: Canvas) => digest(canvas.nodes.filter(node => selected.has(node.id))
      .map(node => [node.id, node.parentId, node.data]).sort())
    if (material(next) !== material(projected) || material(current) !== material(snapshot)) throw changed()
    if (ids.some(id => nodes.get(id)?.parentId === projected.sectionId)) selected.add(next.sectionId)
    const existingEdges = new Set(current.edges.map(edge => edge.id))
    const retained = new Set(next.edges.map(edge => edge.id))
    return { nodes: [...current.nodes.filter(node => !selected.has(node.id)), ...next.nodes.filter(node => selected.has(node.id))],
      edges: [...current.edges.filter(edge => !selected.has(edge.target) || retained.has(edge.id)),
        ...next.edges.filter(edge => selected.has(edge.target) && !existingEdges.has(edge.id))] }
  }
  const runs = [...groups].map(([selectedNodeId, ids]) => ({
    selectedNodeId, ...(selectedNodeId === projected.sectionId ? { targetNodeIds: ids } : {}),
  }))
  const resolved = !runs.length ? [] : await prepare(runs, {
    project: canvas => merge(canvas, [...groups.values()].flat()),
    place: async (tx, key) => {
      const ids = groups.get(key)
      if (!ids) throw changed()
      await verify(tx, input, versions(ids, true))
      await applyServerCanvasChange(tx, { accountId: session.accountId, workflowId: workspace.workflowId }, current =>
        ({ ...merge(current, ids), value: undefined }))
    },
  })
  for (const item of resolved) {
    const { key, charges } = item.terms
    const ids = groups.get(key)
    if (!ids || digest([...ids].sort()) !== digest(charges.map(charge => charge.key).sort())) throw changed()
    const states = versions(ids)
    const replace = ids.some(id => {
      const data = nodes.get(id)?.data
      return data?.nodeType === 'image_generation' && data.config.assetBinding?.replacePrimary
    })
    const selection = { planId: plan.id, workspace: scope, revision: digest([plan.updatedAt, plan.planGraph, styled.styleVersion, styled.styleRevision,
      versions(ids, true), regenerate,
      snapshot.nodes.filter(node => ids.includes(node.id)).map(node => [node.id, node.data]).sort()]), replace, canvas: item.terms.selection }
    const policies = new Set(ids.flatMap(id => {
      const data = nodes.get(id)?.data
      return data?.nodeType === 'image_generation' ? [data.config.assetBinding?.request?.resultPolicy] : []
    }))
    const policy = [
      replace ? (zh ? ' · 替换主图，保留原图' : ' · replace primary and retain original') : '',
      policies.has('candidate') ? (zh ? ' · 等待采用，保留主图' : ' · candidate, keep primary') : '',
      policies.has('additional') ? (zh ? ' · 新增补充图' : ' · add picture') : '',
    ].join('')
    const lines = charges.map(charge => {
      const data = nodes.get(charge.key)?.data
      const binding = data?.nodeType === 'image_generation' && data.config.assetBinding
      if (!binding) throw changed()
      const state = states.find(state => state.id === binding.variantId)
      if (!state) throw changed()
      const view = state.views?.find(view => view.renderKey === binding.profile?.renderKey)
      const label = [state.label ?? state.ref, view?.title || view?.renderKey].filter(Boolean).join(' · ')
      return { ...charge, label }
    })
    const suffix = ` ×${ids.length}${policy}`
    const label = [...new Set(lines.map(line => line.label))].join(zh ? '、' : ', ').slice(0, 200 - suffix.length) + suffix
    prepared.set(key, { ...item, terms: { ...item.terms, charges: lines, selection, label, semanticHash: digest([selection, item.terms.semanticHash]) } })
  }
  const targets = fixed ? fixed.map(target => prepared.get(target.key)) : [...prepared.values()]
  if (targets.some(target => !target) || resolved.length !== groups.size) throw changed()
  const count = [...groups.values()].flat().length
  const omitted = [...styled.outdatedRefs, ...styled.unrestyledRefs, ...projected.skippedItemKeys]
  const unresolved = (plan.planGraph?.items ?? []).filter(item => item.status !== 'planned' || !item.nodes.length)
  const excluded = unresolved.slice(0, 12).map(item => item.title.slice(0, 80))
  const running = (styled.waiting ?? 0) + projected.nodeIds.filter(id => skip(id) === 'already_running').length
  const completed = projected.nodeIds.filter(id => skip(id) === 'already_satisfied').length + (styled.supplied?.length ?? 0)
  const names = targets.map(target => target?.terms.label).join(zh ? '、' : ', ')
  const summary = zh ? `${names}。生成 ${count} 张，已有 ${completed} 张，生成中 ${running} 张。${omitted.length ? `已过期或缺依赖，跳过 ${omitted.join('、')}。` : ''}`
    : `${names}. ${count} to render, ${completed} complete, ${running} running.${omitted.length ? ` Skipped stale or unavailable items: ${omitted.join(', ')}.` : ''}`
  const recovery = (styled.recovery ?? []).slice(0, 12).map(issue => issue.state + ' (' + issue.code + ')').join(', ')
  const note = recovery ? (zh ? ' 请先核对资产和任务记录，回写失败可重试同步或采用原图。' : ' Inspect asset and task history. Retry failed sync or adopt the original result. ') + recovery : ''
  const scopeSummary = note + (unresolved.length ? summary + (zh
    ? ` 另有 ${unresolved.length} 项规划未就绪，本次不生成。${excluded.join('、')}${unresolved.length > excluded.length ? '…' : ''}`
    : ` ${unresolved.length} unplanned and excluded from this batch. ${excluded.join(', ')}${unresolved.length > excluded.length ? '…' : ''}`) : summary)
  if (!targets.length) throw new ExecutionRefusal(running ? 'already_running' : 'nothing_to_do', scopeSummary)
  return { title: zh ? `参考图 ×${count}` : `Reference images ×${count}`, summary: scopeSummary, targets: targets as PreparedTarget[],
    ...(!fixed ? { withoutRunning: (ids: readonly string[]) => prepareImageTargets({
      ...input, runtime: [...input.runtime, ...ids.map(nodeId => ({ nodeId, status: 'queued' }))],
    }, prepare) } : {}), timeoutMs: 2 * 60 * 60_000 }
}

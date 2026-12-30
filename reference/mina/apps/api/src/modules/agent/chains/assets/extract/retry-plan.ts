import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import { assetAnchorRenderKey, assetReferenceRevision, type StoryAsset } from '@mina/contracts/modules/story-assets'
import { HttpError } from '../../../../../lib/http/http-error'
import type { AgentPlanRecord } from '../../../repositories/agent-plans.repository'
import type { GeneratedPlanItem } from '../../shared/plan-result'
import type { AssetImageTarget } from './target-selection'

const changed = () => new HttpError(409, 'ASSET_PLAN_CHANGED', {
  messageKey: 'api_error_asset_plan_changed',
  fallbackMessage: 'The named image plan, its assets, style or dependencies have changed. No other plan was selected.',
})
const pair = (variantId: string, view: string) => JSON.stringify([variantId, view])

/** Retain only the ready work in the exact plan selected for retry. Never
 * search an earlier plan by title, description, or visual similarity. */
export function prepareImagePlanRetry(
  latest: AgentPlanRecord | undefined,
  scope: { accountId: string; workflowId: string; projectId?: string; planId: string; styleRevision: string },
  assets: readonly StoryAsset[], selected: readonly AssetImageTarget[],
) {
  if (!latest?.planGraph || latest.id !== scope.planId || latest.accountId !== scope.accountId ||
    latest.chainKey !== 'assets.extract' || latest.workflowId !== scope.workflowId || latest.projectId !== scope.projectId ||
    latest.status === 'planned') throw changed()
  const variants = new Map(assets.flatMap(asset => asset.variants.map(variant => [variant.id, { asset, variant }] as const)))
  const keyOf = (item: PlanItem) => {
    const id = item.identity
    if (id?.kind !== 'asset_variant') throw changed()
    const owner = variants.get(id.variantId)
    if (!owner) throw changed()
    return pair(id.variantId, id.renderKey ?? assetAnchorRenderKey(owner.asset.assetType))
  }
  const original = latest.planGraph.items
  const byKey = new Map(original.map(item => [keyOf(item), item]))
  if (original.length !== byKey.size) throw changed()
  const missing = original.filter(item => item.status !== 'planned')
  const targets = selected.filter(target => {
    const item = byKey.get(pair(target.variant.id, target.reference.renderKey))
    // Selection may include a source on which an unresolved item depends.
    if (!item) throw changed()
    return item.status !== 'planned'
  })
  if (!missing.length || targets.length !== missing.length ||
    new Set(targets.map(target => pair(target.variant.id, target.reference.renderKey))).size !== missing.length) throw changed()
  for (const item of original) {
    // A remake may have been an edit of a particular source picture. A retry
    // has no permission to reconstruct that edit as a text-to-image request.
    if (item.report.adjustments.some(row => row.code === 'image_planned' && (row.params.reason === 'explicit_remake' || row.params.reason === 'explicit_edit'))) throw changed()
    if (item.status !== 'planned') continue
    if (!item.nodes.length) throw changed()
    for (const node of item.nodes) {
      if (node.nodeType !== 'image_generation') throw changed()
      const binding = node.assetBinding, profile = binding?.profile
      const owner = binding?.variantId && variants.get(binding.variantId)
      if (!owner || !profile || item.identity?.kind !== 'asset_variant' || item.identity.variantId !== binding?.variantId ||
        binding.storyAssetId !== owner.asset.id || profile.styleRevision !== scope.styleRevision ||
        profile.sourceRevision !== assetReferenceRevision(owner.asset, owner.variant, profile.renderKey ?? assetAnchorRenderKey(owner.asset.assetType))) throw changed()
    }
  }
  const records = new Map(latest.items.map(record => [record.itemIndex, record]))
  const merge = (generated: GeneratedPlanItem[]) => {
    const updates = new Map(generated.map(entry => [keyOf(entry.item), entry]))
    if (updates.size !== missing.length) throw changed()
    return original.map((item, index): GeneratedPlanItem => {
      if (item.status !== 'planned') {
        const update = updates.get(keyOf(item))
        if (!update) throw changed()
        return update
      }
      const record = records.get(index)
      return { item, sourceText: record?.sourceText ?? '', generatedText: record?.generatedText ?? '' }
    })
  }
  return { targets, merge, sourceText: latest.sourceText, updatedAt: latest.updatedAt }
}

/**
 * Carry forward only items of the exact plan produced for the same user input.
 * A new result replaces the same state and view, including a newly failed result.
 * Changed sources remain visible as unresolved items and contribute no runnable nodes.
 */
export function mergeRevisionPlan(
  prior: AgentPlanRecord | undefined,
  scope: { accountId: string; workflowId: string; projectId?: string; planId: string; styleRevision: string },
  assets: readonly StoryAsset[], generated: GeneratedPlanItem[],
): GeneratedPlanItem[] {
  if (!prior?.planGraph || prior.id !== scope.planId || prior.accountId !== scope.accountId || prior.chainKey !== 'assets.extract'
    || prior.workflowId !== scope.workflowId || prior.projectId !== scope.projectId) return generated
  const states = new Map(assets.flatMap(asset => asset.variants.map(variant => [variant.id, { asset, variant }] as const)))
  const key = (item: PlanItem) => {
    if (item.identity?.kind !== 'asset_variant') return
    const state = states.get(item.identity.variantId)
    return state && pair(state.variant.id, item.identity.renderKey ?? assetAnchorRenderKey(state.asset.assetType))
  }
  const selected = new Set(generated.map(entry => key(entry.item)))
  const keys = new Set(generated.map(entry => entry.item.key))
  const nodes = new Set(generated.flatMap(entry => entry.item.nodes.map(n => n.key)))
  const records = new Map(prior.items.map(item => [item.itemIndex, item]))
  const retained: GeneratedPlanItem[] = []
  for (const [index, item] of prior.planGraph.items.entries()) {
    const identity = key(item)
    if (!identity || selected.has(identity) || keys.has(item.key) || item.identity?.kind !== 'asset_variant') continue
    const { asset, variant } = states.get(item.identity.variantId)!
    const valid = item.nodes.length > 0 && item.nodes.every(node => {
      if (node.nodeType !== 'image_generation' || nodes.has(node.key)) return false
      const binding = node.assetBinding, profile = binding?.profile
      return binding?.variantId === variant.id && binding.storyAssetId === asset.id && profile?.styleRevision === scope.styleRevision
        && profile.sourceRevision === assetReferenceRevision(asset, variant, profile.renderKey ?? assetAnchorRenderKey(asset.assetType))
    })
    const record = records.get(index)
    const retainedItem: PlanItem = valid || item.status === 'failed' ? item : { ...item, status: 'failed', nodes: [], edges: [],
      report: { ...item.report, issues: [...item.report.issues, { code: 'image_plan_generation_failed', severity: 'error',
        message: 'The source or style for this earlier image changed. Its previous prompt cannot be used.', params: {} }] } }
    retained.push({ item: retainedItem, generatedText: record?.generatedText ?? '', sourceText: record?.sourceText ?? '' })
    keys.add(item.key)
    selected.add(identity)
    for (const node of retainedItem.nodes) nodes.add(node.key)
  }
  return [...retained, ...generated]
}

export const assertCurrentRetry = (plan: AgentPlanRecord | undefined, id: string, updatedAt: string) => {
  if (plan?.id !== id || plan.updatedAt !== updatedAt) throw changed()
}

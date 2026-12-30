import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import { assetAnchorRenderKey, type StoryAsset } from '@mina/contracts/modules/story-assets'
import type { ImagePlanFact } from '../../modules/agent-capabilities/video-studio/ports'

/** Keep diagnostic codes, never relay upstream error text, headers or prompts. */
const code = (value: unknown) => typeof value === 'string' && /^[a-z0-9_.-]{1,120}$/i.test(value) ? value : undefined

export const imagePlanFacts = (planId: string, items: readonly PlanItem[], assets?: ReadonlyArray<Pick<StoryAsset, 'assetType' | 'variants'>>): ImagePlanFact | undefined => {
  if (!items.length || items.some(item => item.identity?.kind !== 'asset_variant')) return undefined
  const variants = new Map(assets?.flatMap(asset => asset.variants.map(variant =>
    [variant.id, { state: variant.refKey, view: assetAnchorRenderKey(asset.assetType) }] as const)))
  const issues: ImagePlanFact['issues'] = []
  let ready = 0, failed = 0, blocked = 0
  for (const item of items) {
    if (item.status === 'planned' && item.nodes.some(node => node.nodeType === 'image_generation')) {
      ready++
      continue
    }
    const status = item.status === 'blocked' ? 'blocked' : 'failed'
    if (status === 'blocked') blocked++
    else failed++
    const issue = item.report.issues.find(row => row.severity === 'error') ?? item.report.issues[0]
    const errorCode = code(issue?.params?.errorCode)
    const identity = item.identity
    if (identity?.kind !== 'asset_variant') continue
    const variant = variants.get(identity.variantId)
    const view = identity.renderKey ?? variant?.view
    issues.push({ title: item.title, status, state: variant?.state ?? identity.variantId, ...(view ? { view } : {}),
      code: code(issue?.code) ?? (status === 'blocked' ? 'reference_blocked' : 'image_plan_missing'), ...(errorCode ? { errorCode } : {}) })
  }
  const canRetry = issues.length > 0 && issues.length <= 200 && items.every(item => item.identity?.kind === 'asset_variant'
    && (!assets || variants.has(item.identity.variantId)) && (item.status !== 'planned' || item.nodes.length > 0)
    && !item.report.adjustments.some(row => row.code === 'image_planned' && (row.params.reason === 'explicit_remake' || row.params.reason === 'explicit_edit')))
  return { planId, total: items.length, ready, failed, blocked, issues, canRetry }
}

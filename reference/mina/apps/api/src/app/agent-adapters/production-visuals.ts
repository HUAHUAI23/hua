import { imageReceiptWithRuntime, imageWork, type ImageReceipt } from '../../modules/story-assets/asset-image-work'
import { planItemIdentityKey, type PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
export { shotVisualResolver } from '@mina/contracts/modules/series/episode-asset'
import { assetAnchorRenderKey, assetReferenceRequirements, assetReferenceRevision, assetStateBinding,
  type StoryAsset, type StoryAssetImage, type StoryAssetVariant } from '@mina/contracts/modules/story-assets'
import type { VisualView } from '../../modules/agent-capabilities/video-studio/ports'
import { imagePlanChoices, visualRef } from '../../modules/agent-capabilities/video-studio/visual-inputs'
import type { SessionRef } from '../../modules/agent-kernel/public/capability'
import { digest } from '../../lib/content-digest'
import { ExecutionRefusal } from '../../modules/agent-kernel/public/execution'

const identity = (asset: StoryAsset, variant: StoryAssetVariant, key: string, style: string) => ({
  ref: visualRef(variant.refKey, key, assetAnchorRenderKey(asset.assetType)),
  revision: digest([asset.id, asset.name, variant.id, variant.title, key, assetReferenceRevision(asset, variant, key), style]),
})

export const primarySelection = (image: StoryAssetImage) =>
  digest([image.variantId, image.id, image.refKey, image.mediaObjectId, image.updatedAt])

/** Being retained as a secondary picture does not change the original content. */
export const pictureIdentity = (image: StoryAssetImage) =>
  digest([image.variantId, image.id, image.refKey, image.mediaObjectId, image.profile?.renderKey])

/** Pre-upgrade graphs can contain an image render in front of a video, including
 * through a keyframe. Mark only consumers of that legacy branch for recompilation. */
export function legacyAssetDependencies(nodes: readonly WorkflowCanvasNode[]) {
  const affected = new Set<string>()
  const consumers = new Map<string, string[]>()
  for (const { id, data } of nodes) {
    if (data.nodeType === 'image_generation' && data.config.assetBinding?.profile?.tags?.includes('generative-fallback')) affected.add(id)
    if (!('mediaSlots' in data)) continue
    for (const slots of Object.values(data.mediaSlots ?? {})) for (const { source } of slots ?? []) {
      if (source.type !== 'node_output') continue
      const list = consumers.get(source.nodeId) ?? []
      list.push(id)
      consumers.set(source.nodeId, list)
    }
  }
  for (const id of affected) for (const consumer of consumers.get(id) ?? []) affected.add(consumer)
  return affected
}

/** Planning, execution and an actually bound reference are independent observations.
 * In particular a succeeded task whose image is not linked is not a usable picture. */
export function visualOverview(items: readonly PlanItem[], nodes: readonly WorkflowCanvasNode[],
  runtime: ReadonlyMap<string, { status?: string | undefined; latestTaskId?: string | undefined }>, pending: Set<string>, style: string,
  syncing: ReadonlySet<string>, receipts?: ReadonlyMap<string, ImageReceipt>) {
  const plan = new Map<string, VisualView['phase']>()
  const active = new Map<string, VisualView['phase']>()
  const id = (variant: string, key?: string) => variant + ':' + (key ?? '')
  for (const item of items) {
    if (item.identity?.kind !== 'asset_variant') continue
    const receipt = receipts?.get(planItemIdentityKey(item.identity))
    plan.set(id(item.identity.variantId, item.identity.renderKey),
      // Only the exact task lookup below can report a running attachment.
      receipt === 'generation_failed' ? 'failed'
      : receipt ? 'blocked' : item.status === 'planned' && item.nodes.length
      ? 'planned' : item.status === 'blocked' ? 'blocked' : 'failed')
  }
  for (const node of nodes) {
    if (node.data.nodeType !== 'image_generation') continue
    const binding = node.data.config.assetBinding
    if (!binding?.variantId) continue
    const key = id(binding.variantId, binding.profile?.renderKey)
    const latest = runtime.get(node.id)
    const status = latest?.status
    if (pending.has(node.id) || status === 'queued' || status === 'preparing' || status === 'running') active.set(key, 'running')
    else if (latest?.latestTaskId && syncing.has(latest.latestTaskId) && active.get(key) !== 'running') active.set(key, 'syncing')
    else if (status === 'failed' && !active.has(key)) active.set(key, 'failed')
  }
  return (asset: StoryAsset, variant: StoryAssetVariant): VisualView[] => {
    const anchor = assetAnchorRenderKey(asset.assetType)
    return assetReferenceRequirements(asset, variant).map(req => {
      const key = req.renderKey
      const image = assetStateBinding(asset, variant, { renderKey: key, styleRevision: style })?.image
      const slot = id(variant.id, key)
      const defaultSlot = key === anchor ? id(variant.id) : slot
      const phase = active.get(slot) ?? active.get(defaultSlot) ?? plan.get(slot) ?? plan.get(defaultSlot)
      return { key, title: req.title, anchor: key === anchor, revision: identity(asset, variant, key, style).revision,
        ...(image ? { bound: image.refKey } : {}), ...(phase ? { phase } : {}) }
    })
  }
}

type Owner = { asset: StoryAsset; variant: StoryAssetVariant }

// A finished canvas task alone is never proof that its output was attached.
// Read runtime only for nodes belonging to this plan, since different plans can reuse node ids.
export function imageReceipts(planId: string, saved: ReadonlyMap<string, ImageReceipt> | undefined,
  nodes: readonly WorkflowCanvasNode[], runtime: ReadonlyMap<string, { status?: string | undefined }>, pending: ReadonlySet<string>) {
  const receipts = new Map(saved)
  for (const node of nodes) {
    if (node.data.nodeType !== 'image_generation') continue
    const ref = node.data.config.planItemRef
    if (ref?.planId !== planId) continue
    const receipt = pending.has(node.id) ? 'pending'
      : imageReceiptWithRuntime(receipts.get(ref.identityKey), runtime.get(node.id)?.status)
    if (receipt) receipts.set(ref.identityKey, receipt)
  }
  return receipts
}

/** Work from the current library for both the first approval and the locked re-prepare.
 * A supplied picture replaces a planned source, including dependencies of other views.
 * An explicit edit is its own plan and may still name that picture as its input. */
export function remainingImagePlan(session: SessionRef, items: readonly PlanItem[], owner: Map<string, Owner>, style: string,
  input: { only?: readonly string[] | undefined; regenerate: readonly string[]; edit: boolean; receipts?: ReadonlyMap<string, ImageReceipt> | undefined }) {
  const only = new Set(input.only)
  const found = new Set<string>()
  const sources = new Map<string, { media: string; variant: string }>()
  const selected = new Set<string>()
  const redrawPrimary = new Map<string, string | null>()
  const choices = imagePlanChoices(session)
  const requestedByPerson = new Set<string>()
  // A plan contains only the successful subset. Derive the person's selection
  // from all current requirements, even if none of them made it into the plan.
  if (!input.edit && choices.size) for (const { asset, variant } of owner.values()) {
    for (const requirement of assetReferenceRequirements(asset, variant)) {
      const ref = visualRef(variant.refKey, requirement.renderKey, assetAnchorRenderKey(asset.assetType))
      const choice = choices.get(ref)
      if (choice?.decision !== 'generate' || choice.revision !== identity(asset, variant, requirement.renderKey, style).revision) continue
      if (!assetStateBinding(asset, variant, { renderKey: requirement.renderKey, styleRevision: style })) requestedByPerson.add(ref)
    }
  }
  const supplied: string[] = [], omitted: string[] = []
  const recovery: Array<{ title: string; state: string; code: string; status: 'blocked' }> = []
  let waiting = 0
  const bindings = new Map<string, Set<string>>()
  for (const item of items) {
    if (item.identity?.kind !== 'asset_variant') continue
    const value = owner.get(item.identity.variantId)
    if (!value) continue
    const { asset, variant } = value
    const anchor = assetAnchorRenderKey(asset.assetType)
    const key = item.identity.renderKey ?? anchor
    const target = identity(asset, variant, key, style)
    const aliases = [target.ref, ...(variant.isDefault && key === anchor ? [asset.refKey] : [])]
    for (const ref of aliases) if (only.has(ref)) found.add(ref)
    const requested = (!only.size || aliases.some(ref => only.has(ref)))
      && (!requestedByPerson.size || requestedByPerson.has(target.ref) || input.regenerate.includes(variant.id))
    const choice = choices.get(target.ref)
    const binding = assetStateBinding(asset, variant, { renderKey: key, styleRevision: style })
    const current = binding?.image
    const node = item.nodes.find(node => node.nodeType === 'image_generation')
    const intent = node?.assetBinding?.request
    const reason = item.report.adjustments.find(row => row.code === 'image_planned')?.params.reason
    const receipt = input.receipts?.get(planItemIdentityKey(item.identity))
    const again = key === anchor && input.regenerate.includes(variant.id)
      && (intent ? intent.resultPolicy === 'primary' : node?.assetBinding?.isPrimary !== false)
    const decision = imageWork(receipt, !!current, reason === 'explicit_edit' || intent?.operation === 'regenerate' || intent?.operation === 'edit'
      || reason === 'explicit_remake' || (reason === 'requested_reference' && !!binding?.outdated.length), again)
    const blocked = decision === 'wait' || decision === 'recover'
    if (blocked && requested && receipt) {
      if (receipt === 'pending') waiting++
      else recovery.push({ title: item.title, state: target.ref, status: 'blocked',
        code: receipt === 'bound' ? 'unavailable' : receipt })
    }
    // A retained primary can still supply downstream nodes while a replacement waits.
    if (blocked && !current) {
      omitted.push(target.ref)
      continue
    }
    const redraw = decision === 'generate'
    if (requested && redraw && !again && intent?.resultPolicy === 'primary' && intent.previousImage !== undefined
        && intent.previousImage !== (current?.refKey ?? null)) {
      throw new ExecutionRefusal('plan_changed', 'The primary image changed. Review the current picture before replacing it.')
    }
    if (current && !redraw) {
      if (requested && !blocked) supplied.push(target.ref)
      for (const node of item.nodes) if (node.nodeType === 'image_generation') {
        const renderKey = node.assetBinding?.profile?.renderKey ?? key
        const picture = renderKey === key ? current : assetStateBinding(asset, variant, { renderKey, styleRevision: style })?.image
        if (picture) sources.set(node.key, { media: picture.mediaObjectId, variant: variant.id })
      }
      continue
    }
    if (key !== anchor && reason !== 'requested_reference' && !only.size && !requestedByPerson.has(target.ref) && !redraw) {
      omitted.push(target.ref)
      continue
    }
    if (!requested || !input.edit && !current && choice?.revision === target.revision && (choice.decision === 'ignore' || choice.decision === 'upload')) {
      omitted.push(target.ref)
      continue
    }
    if (again && node) redrawPrimary.set(node.key, current?.refKey ?? null)
    selected.add(item.key)
  }
  if (only.size !== found.size) throw new ExecutionRefusal('plan_changed', 'A selected image or view is missing from this plan. Check the current asset states.')
  const dependencies = new Map<string, string[]>()
  const remaining = items.filter(item => selected.has(item.key)).map(item => {
    if (item.identity?.kind !== 'asset_variant') return item
    const variantId = item.identity.variantId
    const variants = new Set<string>()
    const nodes = item.nodes.map(node => {
      if (node.nodeType !== 'image_generation') return node
      const mediaSlots = (node.mediaSlots ?? []).map(slot => {
        if (slot.source.type !== 'plan_node_output') return slot
        const source = sources.get(slot.source.nodeKey)
        // Leave an unavailable input unresolved. The canvas projector excludes
        // that item and its dependents without expanding the approved batch.
        if (!source) return slot
        variants.add(source.variant)
        const slots = bindings.get(node.key) ?? new Set<string>()
        slots.add(slot.key)
        bindings.set(node.key, slots)
        return { ...slot, source: { type: 'media_object' as const, mediaObjectId: source.media } }
      })
      const previousImage = redrawPrimary.get(node.key)
      if (previousImage === undefined || !node.assetBinding) return { ...node, mediaSlots }
      return { ...node, mediaSlots, assetBinding: { ...node.assetBinding, isPrimary: true, replacePrimary: true,
        request: { ...node.assetBinding.request, operation: 'regenerate' as const, resultPolicy: 'primary' as const, previousImage } } }
    })
    if (variants.size) dependencies.set(variantId, [...new Set([...(dependencies.get(variantId) ?? []), ...variants])])
    return { ...item, nodes }
  })
  const refreshItemKeys = remaining.filter(item => item.nodes.some(node => redrawPrimary.has(node.key))).map(item => item.key)
  return { items: remaining, recovery, waiting, supplied, omitted, dependencies, bindings, refreshItemKeys }
}

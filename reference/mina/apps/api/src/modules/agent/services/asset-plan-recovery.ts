import { assetAnchorRenderKey, assetReferenceRequirements, assetReferenceRevision, type StoryAsset, type ScenePopulation } from '@mina/contracts/modules/story-assets'
import { canRecompileAssetPlanItem, type PlanGraph, type PlanNode } from '@mina/contracts/modules/agent/plan-graph'
import type { MinaLocale } from '@mina/i18n'
import { HttpError } from '../../../lib/http/http-error'
import { mapProductionRefs } from '../chains/assets/extract/extraction-references'
import { extractionParserForAssets } from '../chains/assets/extract/schema'
import { deriveEdges } from '../compiler/plan-graph-builder'
import { compileAssetImagePlan } from '../compiler/compile-asset-image-plan'
import type { CompilerModelRegistry } from '../compiler/compiler-types'
import type { AgentPlanRecord, AssetVariantContextRepair } from '../repositories/agent-plans.repository'

export interface AssetPlanRecovery { graph: PlanGraph; assetVariantRepairs: AssetVariantContextRepair[] }
type ImagePlanNode = Extract<PlanNode, { nodeType: 'image_generation' }>
const imageNodes = (nodes: PlanNode[]): ImagePlanNode[] => nodes.filter((node): node is ImagePlanNode => node.nodeType === 'image_generation')
const stale = () => new HttpError(409, 'ASSET_PLAN_RECOVERY_STALE', { fallbackMessage: 'Assets changed after this plan. Generate a plan for the current asset descriptions.' })

/** Recompile stored prompts; never invoke a model or render a media task. */
export function recoverAssetPlan(input: {
  plan: AgentPlanRecord
  assets: StoryAsset[]
  extractionResponses: string[]
  modelRegistry: CompilerModelRegistry
  locale?: MinaLocale
}): AssetPlanRecovery {
  const { plan } = input
  const graph = plan.planGraph
  if (plan.chainKey !== 'assets.extract' || !graph) throw new HttpError(422, 'ASSET_PLAN_RECOVERY_UNSUPPORTED', { fallbackMessage: 'This plan cannot be recovered as an asset image plan.' })
  const candidates = graph.items.filter(canRecompileAssetPlanItem)
  if (!candidates.length) return { graph, assetVariantRepairs: [] }
  const candidateKeys = new Set(candidates.map(item => item.key))
  const variantIds = new Set<string>()
  for (const node of candidates.flatMap(item => imageNodes(item.nodes))) {
    const binding = node.assetBinding!
    const asset = input.assets.find(asset => asset.id === binding.storyAssetId)
    const variant = asset?.variants.find(variant => variant.id === binding.variantId)
    const render = binding.profile?.renderKey ?? (asset ? assetAnchorRenderKey(asset.assetType) : '')
    if (!asset || !variant || !binding.profile?.sourceRevision
      || binding.profile.sourceRevision !== assetReferenceRevision(asset, variant, render)) throw stale()
    variantIds.add(variant.id)
  }
  const known = new Set(input.assets.map(asset => asset.refKey))
  const aliases = new Map<string, string>()
  // Match structural snapshots from the same run, not guessed spellings or names
  // embedded in an undeclared pending ID. Ambiguity leaves the reference unresolved.
  const parse = extractionParserForAssets(input.assets)
  for (const raw of input.extractionResponses) {
    const parsed = parse(raw)
    if (!parsed.ok) continue
    const targets = new Map(parsed.value.newEntities.flatMap(entity => {
      const matches = input.assets.filter(asset => asset.name === entity.name && asset.assetType === entity.assetType)
      return entity.tempRef && matches.length === 1 ? [[entity.tempRef, matches[0]!] as const] : []
    }))
    const match = (current: ScenePopulation | undefined, original: ScenePopulation | undefined) => {
      if (!current || !original || current.mode !== original.mode || current.description !== original.description
        || current.subjects?.length !== original.subjects?.length) return
      for (const [index, subject] of (current.subjects ?? []).entries()) {
        const before = original.subjects?.[index]
        if (!before || known.has(subject.assetRef) || before.placement !== subject.placement || before.stateKey !== subject.stateKey) continue
        const resolved = targets.get(before.assetRef)?.refKey ?? (known.has(before.assetRef) ? before.assetRef : undefined)
        if (!resolved) continue
        if (aliases.has(subject.assetRef) && aliases.get(subject.assetRef) !== resolved) throw stale()
        aliases.set(subject.assetRef, resolved)
      }
    }
    for (const entity of parsed.value.newEntities) {
      const asset = entity.tempRef ? targets.get(entity.tempRef) : undefined
      const base = asset?.variants.find(variant => variant.isDefault)
      if (base && variantIds.has(base.id)) match(base.productionContext?.population, entity.baseProductionContext?.population)
    }
  }
  const assetVariantRepairs: AssetVariantContextRepair[] = []
  const assets = input.assets.map(asset => ({ ...asset, variants: asset.variants.map(variant => {
    if (!variantIds.has(variant.id) || !variant.productionContext) return variant
    const productionContext = mapProductionRefs(variant.productionContext, ref => aliases.get(ref) ?? ref)!
    if (JSON.stringify(productionContext) === JSON.stringify(variant.productionContext)) return variant
    assetVariantRepairs.push({ variantId: variant.id, expectedUpdatedAt: variant.updatedAt, productionContext })
    return { ...variant, productionContext }
  }) }))
  const storedNodeKeys = new Set(graph.items.flatMap(item => item.nodes.map(node => node.key)))
  const items = graph.items.map(item => {
    if (!candidateKeys.has(item.key)) return item
    const originalNodes = imageNodes(item.nodes)
    const node = originalNodes[0]!
    const binding = node.assetBinding!
    const asset = assets.find(asset => asset.id === binding.storyAssetId)!
    const variant = asset.variants.find(variant => variant.id === binding.variantId)!
    const reference = assetReferenceRequirements(asset, variant).find(ref => ref.renderKey === binding.profile?.renderKey)
    if (!reference) throw stale()
    const ownNodeKeys = new Set(item.nodes.map(node => node.key))
    const inherited = node.mediaSlots.find(slot => slot.key === 'slot-image-previous-output' || slot.key === 'slot-image-existing-node')?.source
    const draft = node.taskDraft!
    const spec = input.modelRegistry.get(draft.kind, draft.provider, draft.model)
    const next = compileAssetImagePlan({ asset, targetVariant: variant, reference, force: true,
      locale: input.locale ?? 'zh-Hans',
      ...(binding.request ? { request: binding.request } : {}),
      ...(inherited?.type === 'plan_node_output' && storedNodeKeys.has(inherited.nodeKey) && !ownNodeKeys.has(inherited.nodeKey) ? { inheritedSourceNodeKey: inherited.nodeKey } : {}),
      ...(inherited?.type === 'canvas_node_output' ? { inheritedCanvasNodeId: inherited.nodeId } : {}),
      capability: { maxImageInputs: spec.capabilities.media.inputImages?.max ?? 0,
        imageTaskDraft: ({ prompt }) => ({ ...draft, prompt, media: { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [] } }),
      },
      variants: originalNodes.map(node => ({ key: node.assetBinding!.profile?.renderKey ?? reference.renderKey,
        prompt: node.prompt, title: node.title, tags: node.assetBinding!.profile?.tags ?? [] })),
    })
    // Preserve durable plan identities and every original generation parameter.
    next.key = item.key
    next.identity = item.identity
    const originalKeyByCompiled = new Map(next.nodes.map((node, index) => [node.key, originalNodes[index]!.key]))
    next.report.adjustments = item.report.adjustments
    next.nodes = imageNodes(next.nodes).map((compiled, index): ImagePlanNode => {
      const original = originalNodes[index]!
      // Repair only the missing inheritance edge. Keep explicit files and selected
      // character dependencies in their original order, with their roles and labels.
      const inheritedKeys = new Set(['slot-image-previous-output', 'slot-image-existing-node', 'slot-image-existing-asset'])
      const explicit = original.mediaSlots.filter(slot => !inheritedKeys.has(slot.key))
      const fixed = original.mediaSlots.some(slot => slot.key === 'slot-image-edit-base' || slot.key.startsWith('slot-image-input-'))
      const continuity = fixed ? [] : compiled.mediaSlots.map(slot => slot.source.type === 'plan_node_output'
        ? { ...slot, source: { ...slot.source, nodeKey: originalKeyByCompiled.get(slot.source.nodeKey) ?? slot.source.nodeKey } } : slot)
      const mediaSlots = [...continuity, ...explicit].map((slot, order) => ({ ...slot, order }))
      if (mediaSlots.length > (spec.capabilities.media.inputImages?.max ?? 0)
          || mediaSlots.some(slot => slot.role === 'base' && slot.order !== 0)) {
        next.status = 'failed'
        next.report.issues.push({ code: 'invalid_image_input', severity: 'error', params: {},
          message: 'The repaired dependency conflicts with an explicit input. Replan this image.' })
      }
      return { ...compiled, key: original.key, mediaSlots, taskDraft: original.taskDraft!,
        assetBinding: { ...original.assetBinding!, profile: { ...original.assetBinding!.profile!,
          sourceRevision: compiled.assetBinding!.profile!.sourceRevision } } }
    })
    next.edges = deriveEdges(next.nodes)
    return next
  })
  // Do not advertise a dependent item as runnable if another producer remains failed.
  let changed = true
  while (changed) {
    changed = false
    const available = new Set(items.filter(item => item.status !== 'failed').flatMap(item => item.nodes.map(node => node.key)))
    for (const item of items.filter(item => candidateKeys.has(item.key) && item.status !== 'failed')) {
      const missing = item.nodes.flatMap(node => node.mediaSlots).find(slot => slot.source.type === 'plan_node_output' && !available.has(slot.source.nodeKey))
      if (missing) { item.status = 'failed'; item.report.issues.push({ code: 'variant_source_plan_missing', severity: 'error', params: {} }); changed = true }
    }
  }
  return { graph: { ...graph, items }, assetVariantRepairs }
}

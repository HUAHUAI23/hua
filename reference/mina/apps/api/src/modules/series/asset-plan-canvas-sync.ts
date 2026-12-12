import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import { planItemIdentityKey } from '@mina/contracts/modules/agent/plan-graph'
import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { defaultSelectorForMediaSlot } from '@mina/contracts/modules/canvas/group-conversion'
import { planNodeRoleKeys, planProjectionElementId, repairSectionParents } from '@mina/contracts/modules/canvas/plan-projection'
import type { NodeMediaSlots } from '@mina/contracts/modules/media'

/**
 * Places the reference-image items of a compiled asset plan in an episode's asset section, on
 * the server. It is what the web client does when a person opens the plan card, reduced to what
 * unattended work needs: every node gets the id the client would give it, so a later projection
 * by the client lands on these nodes and takes over their layout instead of duplicating them.
 *
 * Insert-only by default. A node that already exists is left exactly as it is: it may hold a
 * person's edits or finished output. The one exception is asked for by name: for the asset states in
 * `refreshVariantIds` an existing node takes the plan's prompt and settings again (its place, size
 * and inputs stay), which is how a reference image is rendered anew after its description changed.
 */
export interface AssetPlanProjection {
  nodes: WorkflowCanvasNode[]
  edges: WorkflowCanvasEdge[]
  sectionId: string
  /** Every image node the selected items map to, existing or new, in plan order. */
  nodeIds: string[]
  insertedNodeIds: string[]
  /** Existing nodes that took the plan's prompt again. */
  refreshedNodeIds: string[]
  /** Items left out because a dependency could not be placed. */
  skippedItemKeys: string[]
  repairedNodeIds: string[]
}

const NODE_WIDTH = 320, NODE_HEIGHT = 320, GAP_X = 40, GAP_Y = 60, PADDING_X = 32, HEADER_Y = 64, COLUMNS = 4

export const projectAssetPlanItems = (
  snapshot: { nodes: WorkflowCanvasNode[]; edges: WorkflowCanvasEdge[] },
  input: { planId: string; items: readonly PlanItem[]; episodeId: string; sectionTitle: string; itemKeys?: readonly string[] | undefined; refreshVariantIds?: readonly string[] | undefined },
): AssetPlanProjection => {
  const nodes = [...snapshot.nodes]
  const edges = [...snapshot.edges]
  const existingIds = new Set(nodes.map(node => node.id))
  const selected = input.itemKeys ? new Set(input.itemKeys) : undefined
  const allItems = input.items.filter(item => item.identity?.kind === 'asset_variant' && item.nodes.length > 0)
  const items = allItems.filter(item => item.status !== 'failed')
  // Ids of every plan node first: an item may read another item's image.
  const idByPlanKey = new Map<string, string>()
  const itemOfPlanKey = new Map<string, PlanItem>()
  for (const item of allItems) {
    const seed = planItemIdentityKey(item.identity!)
    const roles = planNodeRoleKeys(item)
    for (const node of item.nodes) {
      if (item.status !== 'failed') idByPlanKey.set(node.key, planProjectionElementId('node', seed, 'item', roles.get(node.key) ?? node.nodeType))
      itemOfPlanKey.set(node.key, item)
    }
  }
  let section = nodes.find(node => node.data.nodeType === 'node_group' && node.data.config.section?.kind === 'episode_assets'
    && node.data.config.section.episodeId === input.episodeId)
  if (!section) {
    const bottom = nodes.filter(node => !node.parentId).reduce((max, node) => Math.max(max, node.position.y + (node.height ?? 0)), 0)
    section = { id: `asset_section_${input.episodeId}`, type: 'node_group', position: { x: 0, y: bottom ? bottom + 160 : 0 }, width: 1600, height: 480,
      data: { nodeType: 'node_group', title: input.sectionTitle, config: { section: { kind: 'episode_assets', episodeId: input.episodeId } } } }
    nodes.push(section)
  }
  const sectionId = section.id
  const children = () => nodes.filter(node => node.parentId === sectionId)
  const startY = children().reduce((max, node) => Math.max(max, node.position.y + (node.height ?? NODE_HEIGHT)), HEADER_Y - GAP_Y) + GAP_Y
  // Items a selected item depends on come along, so its inputs resolve in the same run.
  const wanted = new Set<string>()
  const want = (item: PlanItem): void => {
    if (wanted.has(item.key)) return
    wanted.add(item.key)
    for (const node of item.nodes) for (const slot of node.mediaSlots) {
      const source = slot.source.type === 'plan_node_output' ? itemOfPlanKey.get(slot.source.nodeKey) : undefined
      if (source) want(source)
    }
  }
  for (const item of items) if (!selected || selected.has(item.key)) want(item)
  const nodeIds: string[] = [], insertedNodeIds: string[] = [], refreshedNodeIds: string[] = []
  // Keep the dependency decision at the item level. A plan item may contain
  // more than one image node, and an id can be known before its producer was
  // actually placed. Checking only `idByPlanKey` therefore used to let a
  // dependent item point at a node that had never been inserted. The run then
  // reported the whole batch as deferred, leaving the later asset looking as
  // if it had never been attempted.
  const refresh = new Set(input.refreshVariantIds ?? [])
  let placed = 0
  const wantedItems = items.filter(candidate => wanted.has(candidate.key))
  const wantedKeys = new Set(wantedItems.map(item => item.key))
  const skippedItemKeys: string[] = allItems.filter(item => item.status === 'failed' && wanted.has(item.key)).map(item => item.key)
  const blockedBy = new Map<string, string>(skippedItemKeys.map(key => [key, key]))
  const orderedItems: PlanItem[] = []
  const visited = new Set<string>(), stack: string[] = [], cyclic = new Set<string>()
  const visit = (item: PlanItem): void => {
    if (visited.has(item.key)) return
    const cycleAt = stack.indexOf(item.key)
    if (cycleAt >= 0) { stack.slice(cycleAt).forEach(key => cyclic.add(key)); return }
    stack.push(item.key)
    for (const node of item.nodes) for (const slot of node.mediaSlots) {
      if (slot.source.type !== 'plan_node_output') continue
      const sourceItem = itemOfPlanKey.get(slot.source.nodeKey)
      if (sourceItem && wantedKeys.has(sourceItem.key)) visit(sourceItem)
    }
    stack.pop()
    visited.add(item.key)
    orderedItems.push(item)
  }
  for (const item of wantedItems) visit(item)
  for (const item of orderedItems) {
    if (cyclic.has(item.key)) {
      skippedItemKeys.push(item.key)
      blockedBy.set(item.key, item.key)
      continue
    }
    const identityKey = planItemIdentityKey(item.identity!)
    const roles = planNodeRoleKeys(item)
    const unresolved = item.nodes.some(node => node.mediaSlots.some(slot => {
      if (slot.source.type === 'plan_node_output') {
        const sourceItem = itemOfPlanKey.get(slot.source.nodeKey)
        return !idByPlanKey.has(slot.source.nodeKey)
          || Boolean(sourceItem && (sourceItem.status === 'failed' || skippedItemKeys.includes(sourceItem.key) || blockedBy.has(sourceItem.key)))
      }
      if (slot.source.type === 'canvas_node_output') {
        const sourceNodeId = slot.source.nodeId
        return !existingIds.has(sourceNodeId)
          && !nodes.some(existing => existing.id === sourceNodeId)
      }
      return false
    }))
    if (unresolved) {
      const dependency = item.nodes.flatMap(node => node.mediaSlots)
        .map(slot => slot.source.type === 'plan_node_output' ? itemOfPlanKey.get(slot.source.nodeKey) : undefined)
        .find((source): source is PlanItem => Boolean(source && (source.status === 'failed' || skippedItemKeys.includes(source.key) || blockedBy.has(source.key))))
      skippedItemKeys.push(item.key)
      if (dependency) blockedBy.set(item.key, dependency.key)
      continue
    }
    for (const planned of item.nodes) {
      if (planned.nodeType !== 'image_generation') continue
      const id = idByPlanKey.get(planned.key)!
      nodeIds.push(id)
      if (existingIds.has(id) && item.identity?.kind === 'asset_variant' && refresh.has(item.identity.variantId) && !refreshedNodeIds.includes(id)) {
        const index = nodes.findIndex(node => node.id === id)
        const existing = nodes[index]!
        if (existing.data.nodeType === 'image_generation') {
          nodes[index] = { ...existing, data: { ...existing.data, title: planned.title,
            config: { ...existing.data.config, task: { ...planned.taskDraft, prompt: planned.prompt },
              planItemRef: { ...existing.data.config.planItemRef, identityKey, planId: input.planId, ...(planned.assetBinding ? { storyAssetId: planned.assetBinding.storyAssetId } : {}) },
              // The binding carries the style and description revisions the image is made for.
              ...(planned.assetBinding ? { assetBinding: planned.assetBinding } : {}) } } }
          refreshedNodeIds.push(id)
        }
        continue
      }
      if (existingIds.has(id) || insertedNodeIds.includes(id)) continue
      const role = roles.get(planned.key) ?? planned.nodeType
      const mediaSlots: NodeMediaSlots = {}
      for (const slot of planned.mediaSlots) {
        // A shot's continuation is never an asset image's input.
        if (slot.source.type === 'placeholder' || slot.source.type === 'shot_output') continue
        const slotId = planProjectionElementId('slot', identityKey, 'item', role, slot.slot, String(slot.order))
        const source = slot.source.type === 'media_object'
          ? { type: 'media_object' as const, mediaObjectId: slot.source.mediaObjectId }
          : { type: 'node_output' as const, resolve: 'run_output' as const, selector: defaultSelectorForMediaSlot(slot.slot),
              nodeId: slot.source.type === 'plan_node_output' ? idByPlanKey.get(slot.source.nodeKey)! : slot.source.nodeId }
        mediaSlots[slot.slot] = [...mediaSlots[slot.slot] ?? [], { id: slotId, slot: slot.slot, order: slot.order, required: slot.required, source }]
        if (source.type === 'node_output') edges.push({
          id: planProjectionElementId('edge', identityKey, id, slotId, source.nodeId), source: source.nodeId, target: id, type: 'media',
          data: { connection: { kind: 'media_link', targetSlot: slot.slot, targetSlotItemId: slotId } } })
      }
      nodes.push({
        id, type: 'image_generation', parentId: sectionId, extent: 'parent',
        position: { x: PADDING_X + (placed % COLUMNS) * (NODE_WIDTH + GAP_X), y: startY + Math.floor(placed / COLUMNS) * (NODE_HEIGHT + GAP_Y) },
        width: NODE_WIDTH, height: NODE_HEIGHT,
        data: { nodeType: 'image_generation', title: planned.title, mediaSlots,
          config: { task: { ...planned.taskDraft, prompt: planned.prompt },
            planItemRef: { identityKey, planId: input.planId, ...(planned.assetBinding ? { storyAssetId: planned.assetBinding.storyAssetId } : {}) },
            ...(planned.assetBinding ? { assetBinding: planned.assetBinding } : {}) } },
      })
      insertedNodeIds.push(id)
      placed += 1
    }
  }
  // The section grows to hold what was added; it never shrinks.
  for (const child of children()) {
    section.width = Math.max(section.width ?? 0, child.position.x + (child.width ?? NODE_WIDTH) + PADDING_X)
    section.height = Math.max(section.height ?? 0, child.position.y + (child.height ?? NODE_HEIGHT) + PADDING_X)
  }
  const repaired = repairSectionParents(nodes, { episodeId: input.episodeId, title: input.sectionTitle })
  return { nodes: repaired.nodes, edges, sectionId, nodeIds, insertedNodeIds, refreshedNodeIds, skippedItemKeys, repairedNodeIds: repaired.repairedNodeIds }
}

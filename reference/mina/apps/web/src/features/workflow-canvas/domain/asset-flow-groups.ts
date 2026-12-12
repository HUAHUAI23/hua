import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { defaultSelectorForMediaSlot } from '@mina/contracts/modules/canvas/group-conversion'
import { isShotFlowGroup } from '@mina/contracts/modules/canvas/shot-bindings'
import type { MediaSlotName } from '@mina/contracts/modules/media'
import { createWorkflowCanvasNode } from './canvas-node-types'
import { getWorkflowNodeSize, getWorkflowNodesBoundsUnion } from './canvas-node-geometry'
import { absoluteNodePosition } from './group-graph-commands'
import { layoutPlanItemNodes } from './plan-item-layout'

export const flowAssetId = (node: WorkflowCanvasNode): string | undefined => node.data.nodeType === 'image_generation'
  ? node.data.config.assetBinding?.storyAssetId ?? node.data.config.planItemRef?.storyAssetId : undefined

type AssetNode = WorkflowCanvasNode & { data: Extract<WorkflowCanvasNode['data'], { nodeType: 'image_generation' }> }

/** One visual group per identity; execution resolves references across sibling asset groups.
 * Nodes retain their IDs, bindings, task configs and selected outputs.
 */
export function groupAssetFlowNodes(nodes: readonly WorkflowCanvasNode[], touchedAssetIds: ReadonlySet<string>,
  titles: ReadonlyMap<string, string> = new Map(), containerId?: string): WorkflowCanvasNode[] {
  if (!touchedAssetIds.size) return [...nodes]
  const map = new Map(nodes.map(node => [node.id, node]))
  const container = (node: WorkflowCanvasNode): string | undefined | false => {
    const visited = new Set<string>()
    let parent = node.parentId ? map.get(node.parentId) : undefined
    while (parent && !visited.has(parent.id)) {
      visited.add(parent.id)
      if (isShotFlowGroup(parent)) return false
      if (parent.data.nodeType === 'node_group') return parent.data.config.section?.kind === 'episode_shots' ? false : parent.id
      parent = parent.parentId ? map.get(parent.parentId) : undefined
    }
    return undefined
  }
  const assets = nodes.filter((node): node is AssetNode => node.data.nodeType === 'image_generation'
    && Boolean(flowAssetId(node) || node.data.config.planItemRef?.identityKey.startsWith('asset_variant:')) && container(node) !== false
    && (containerId === undefined || container(node) === containerId))
  const byId = new Map(assets.map(node => [node.id, node]))
  const roots = new Map(assets.map(node => [node.id, node.id]))
  const root = (id: string): string => {
    const parent = roots.get(id)!
    if (parent === id) return id
    const value = root(parent); roots.set(id, value); return value
  }
  const join = (left: AssetNode, right: AssetNode) => {
    if (container(left) !== container(right)) return
    roots.set(root(right.id), root(left.id))
  }
  const identity = new Map<string, AssetNode>()
  for (const node of assets) {
    const assetId = flowAssetId(node)
    if (assetId) {
      const key = `${container(node) ?? ''}:${assetId}`
      const previous = identity.get(key)
      if (previous) join(previous, node)
      else identity.set(key, node)
    }
  }
  // Split all identities in a touched legacy component together, without moving manual children.
  const touched = new Set(touchedAssetIds)
  for (const group of nodes.filter(node => node.data.nodeType === 'flow_group' && node.data.config.assetIds?.some(id => touched.has(id))
    && (containerId === undefined || container(node) === containerId))) {
    for (const child of assets.filter(node => node.parentId === group.id)) {
      const id = flowAssetId(child)
      if (id) touched.add(id)
    }
  }
  // A reference to another asset image resolves to the run that produced it, wherever that image sits.
  const runOutputSlots = (node: AssetNode) => Object.fromEntries(Object.entries(node.data.mediaSlots ?? {}).map(([slot, items]) => [slot,
    items.map(item => item.source.type === 'node_output' && byId.has(item.source.nodeId) && item.source.nodeId !== node.id
      && container(byId.get(item.source.nodeId)!) === container(node)
      ? { ...item, source: { type: 'node_output' as const, nodeId: item.source.nodeId, resolve: 'run_output' as const,
        selector: item.source.resolve === 'run_output' ? item.source.selector : {
          ...defaultSelectorForMediaSlot(slot as MediaSlotName), index: byId.get(item.source.nodeId)?.data.mediaView?.outputIndex ?? 0,
        } } }
      : item),
  ]))
  const components = new Map<string, AssetNode[]>()
  for (const node of assets) {
    const key = root(node.id)
    components.set(key, [...(components.get(key) ?? []), node])
  }
  const updates = new Map<string, WorkflowCanvasNode>()
  const removed = new Set<string>()
  const created: WorkflowCanvasNode[] = []
  for (const members of components.values()) {
    const assetIds = [...new Set(members.flatMap(node => flowAssetId(node) ? [flowAssetId(node)!] : []))].sort()
    if (!assetIds.some(id => touched.has(id))) continue
    members.sort((a, b) => a.id.localeCompare(b.id))
    const ids = new Set(members.map(node => node.id))
    const parentId = container(members[0]!) || undefined
    // A lone image has no order to run in: it sits in the section itself. A group it was alone in
    // goes away, and the group comes back when a second state of the asset arrives.
    if (members.length === 1) {
      const node = members[0]!
      const current = node.parentId ? map.get(node.parentId) : undefined
      // Only a group the system made for assets lets go of it; a group the user drew keeps what they put in.
      const leaving = Boolean(current && current.id !== parentId && current.data.nodeType === 'flow_group' && !isShotFlowGroup(current)
        && current.data.config.assetIds)
      const { extent: _extent, parentId: _parentId, ...rest } = node
      const absolute = absoluteNodePosition(node, map)
      const origin = parentId ? absoluteNodePosition(map.get(parentId)!, map) : { x: 0, y: 0 }
      updates.set(node.id, { ...(leaving ? { ...rest, ...(parentId ? { parentId, extent: 'parent' as const } : {}),
        position: { x: absolute.x - origin.x, y: absolute.y - origin.y } } : node), ...(node.data.mediaSlots ? { data: { ...node.data, mediaSlots: runOutputSlots(node) } } : {}) })
      continue
    }
    const groups = nodes.filter(node => node.data.nodeType === 'flow_group' && !isShotFlowGroup(node)
      && node.parentId === parentId && (nodes.some(child => child.parentId === node.id)
        || node.data.config.assetIds?.some(id => assetIds.includes(id)))
      && nodes.filter(child => child.parentId === node.id).every(child => ids.has(child.id)))
      .sort((a, b) => Number(b.data.nodeType === 'flow_group' && !!b.data.config.assetIds)
        - Number(a.data.nodeType === 'flow_group' && !!a.data.config.assetIds) || a.id.localeCompare(b.id))
    const existing = groups[0]
    const group = existing ? { ...existing, data: { ...existing.data } } : createWorkflowCanvasNode('flow_group', nodes.length + created.length)
    if (group.data.nodeType !== 'flow_group') continue
    if (!existing) {
      const seed = `asset_flow_${assetIds[0]}_${parentId ?? 'root'}`
      group.id = seed
      // A previous group can contain unrelated manual children. Keep that
      // group and use a free ID instead of overwriting it during migration.
      let suffix = 1
      while (map.has(group.id) || created.some(node => node.id === group.id)) group.id = `${seed}_${suffix++}`
    }
    const names = assetIds.flatMap(id => titles.has(id) ? [titles.get(id)!] : [])
    group.data = { ...group.data, title: existing?.data.title ?? (names.length ? names.join(' · ') : members[0]!.data.title),
      config: { ...group.data.config, assetIds } }
    const bounds = getWorkflowNodesBoundsUnion(members, map)
    const parentPosition = parentId ? absoluteNodePosition(map.get(parentId)!, map) : { x: 0, y: 0 }
    if (!existing) group.position = { x: (bounds?.left ?? 120) - parentPosition.x, y: (bounds?.top ?? 120) - parentPosition.y }
    if (parentId) { group.parentId = parentId; group.extent = 'parent' }
    const edges = members.flatMap(node => Object.values(node.data.mediaSlots ?? {}).flat().flatMap(slot =>
      slot.source.type === 'node_output' && ids.has(slot.source.nodeId) && slot.source.nodeId !== node.id
        ? [{ fromNodeKey: slot.source.nodeId, toNodeKey: node.id }] : []))
    const unchangedMembership = Boolean(existing && members.every(node => node.parentId === existing.id))
    const layout = layoutPlanItemNodes({ edges, nodes: members.map(node => ({ key: node.id, ...getWorkflowNodeSize(node) })) })
    if (!unchangedMembership) { group.width = layout.width; group.height = layout.height }
    if (existing) updates.set(group.id, group)
    else created.push(group)
    for (const old of groups) if (old.id !== group.id) removed.add(old.id)
    for (const [index, node] of members.entries()) {
      const mediaSlots = runOutputSlots(node)
      updates.set(node.id, { ...node, parentId: group.id, extent: 'parent', position: unchangedMembership ? node.position : layout.positions[index]!, data: { ...node.data, mediaSlots } })
    }
  }
  const nextNodes = [...nodes.map(node => updates.get(node.id) ?? node), ...created]
  for (const old of nodes) {
    if ((containerId !== undefined && container(old) !== containerId) || old.data.nodeType !== 'flow_group' || !old.data.config.assetIds?.some(id => touched.has(id)) || updates.has(old.id)) continue
    const children = nextNodes.filter(node => node.parentId === old.id)
    if (!children.length) removed.add(old.id)
    else {
      const assetIds = [...new Set(children.flatMap(node => flowAssetId(node) ? [flowAssetId(node)!] : []))]
      const { assetIds: _previousIds, ...config } = old.data.config
      updates.set(old.id, { ...old, data: { ...old.data, config: { ...config, ...(assetIds.length ? { assetIds } : {}) } } })
    }
  }
  const result = nextNodes.filter(node => !removed.has(node.id)).map(node => updates.get(node.id) ?? node)
  // Parents must precede their children for canvas hydration.
  const resultMap = new Map(result.map(node => [node.id, node]))
  const ordered: WorkflowCanvasNode[] = []
  const visited = new Set<string>()
  const visit = (node: WorkflowCanvasNode) => {
    if (visited.has(node.id)) return
    visited.add(node.id)
    const parent = node.parentId ? resultMap.get(node.parentId) : undefined
    if (parent) visit(parent)
    ordered.push(node)
  }
  result.forEach(visit)
  return ordered
}

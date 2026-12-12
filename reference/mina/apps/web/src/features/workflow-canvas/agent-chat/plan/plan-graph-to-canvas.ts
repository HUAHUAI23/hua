import type {
  PlanItem,
  PlanNode,
} from '@mina/contracts/modules/agent/plan-graph'
import { planItemIdentityKey } from '@mina/contracts/modules/agent/plan-graph'
import { planNodeRoleKeys, planProjectionElementId } from '@mina/contracts/modules/canvas/plan-projection'
import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { shotBindingFor, shotOrigin, type ShotBinding, type ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import { ShotRefSchema, type ShotRef } from '@mina/contracts/modules/series/episode'
import { defaultSelectorForMediaSlot, normalizeWorkflowMediaSourceScopes } from '@mina/contracts/modules/canvas/group-conversion'
import type { MediaSlotName, NodeMediaSlotItem, NodeMediaSlots } from '@mina/contracts/modules/media'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'

import {
  createWorkflowCanvasNode,
  isMediaGenerationNode,
} from '../../domain/canvas-node-types'
import { getWorkflowNodeSize, getWorkflowNodesBoundsUnion, TEXT_NODE_FRAME } from '../../domain/canvas-node-geometry'
import { mediaNodeAspectFromTask } from '../../domain/media-node-aspect'
import {
  ITEM_HEADER_Y as GROUP_HEADER_Y,
  ITEM_PADDING_X as GROUP_PADDING_X,
  layoutPlanItemNodes,
} from '../../domain/plan-item-layout'
import { SECTION_GAP_X, SECTION_GAP_Y, SECTION_ROW_MAX_WIDTH } from '../../domain/section-layout'
import { createStoreId } from '../../store/store-helpers'
import { groupAssetFlowNodes } from '../../domain/asset-flow-groups'

const ITEM_GAP_Y = SECTION_GAP_Y
const ITEM_GAP_X = SECTION_GAP_X
const INSERT_MARGIN_X = 140

export interface PlanInsertReport {
  completeItemIdentityKeys: string[]
  insertedItemKeys: string[]
  insertedNodeIds: string[]
  nodeIdByPlanKey: Map<string, string>
  /** Shot items land on the shot's bound nodes when it has them, and bind the nodes they create. */
  shotBindings: Array<{ ref: ShotRef; binding: ShotBinding }>
  skippedPlaceholders: Array<{ itemKey: string; label: string }>
  skippedItems: Array<{ itemKey: string; reason: 'failed_item' | 'empty_item' }>
}

export interface PlanCanvasConversion {
  edges: WorkflowCanvasEdge[]
  nodes: WorkflowCanvasNode[]
  report: PlanInsertReport
}

export interface PlanCanvasInsertOptions {
  itemKeys?: readonly string[]
  projectionId?: string
  sectionNodeId?: string
  /** Current canvas bindings: a shot item updates the shot's bound nodes instead of planting new ones. */
  shotBindings?: ShotBindings
}

interface SlotConversion {
  mediaSlots: NodeMediaSlots
  slotItemsWithNodeSource: Array<{ item: NodeMediaSlotItem; planNodeKey: string }>
}

export { planProjectionElementId }

/** Stable, domain-owned identity used across independent plan runs. */
export const identityKey = planItemIdentityKey

const convertSlotItems = (
  planNode: PlanNode,
  report: PlanInsertReport,
  itemKey: string,
  projectionId?: string,
  nodeElementKey = planNode.key,
): SlotConversion => {
  const mediaSlots: NodeMediaSlots = {}
  const slotItemsWithNodeSource: SlotConversion['slotItemsWithNodeSource'] = []
  for (const planSlot of planNode.mediaSlots) {
    if (planSlot.source.type === 'placeholder') {
      report.skippedPlaceholders.push({ itemKey, label: planSlot.source.label })
      continue
    }
    // A continuation's frame is wired by the storyboard sync on the server, once every shot is bound.
    if (planSlot.source.type === 'shot_output') continue
    const slot = planSlot.slot as MediaSlotName
    const item: NodeMediaSlotItem = {
      id: projectionId
        ? planProjectionElementId('slot', projectionId, itemKey, nodeElementKey, planSlot.slot, String(planSlot.order))
        : createStoreId('slot_item'),
      order: planSlot.order,
      required: planSlot.required,
      slot,
      source: planSlot.source.type === 'media_object'
        ? { mediaObjectId: planSlot.source.mediaObjectId, type: 'media_object' }
        : {
            nodeId: planSlot.source.type === 'canvas_node_output' ? planSlot.source.nodeId : planSlot.source.nodeKey,
            resolve: 'run_output',
            selector: defaultSelectorForMediaSlot(slot),
            type: 'node_output',
          },
    }
    mediaSlots[slot] = [...(mediaSlots[slot] ?? []), item]
    if (planSlot.source.type === 'plan_node_output' || planSlot.source.type === 'canvas_node_output') {
      slotItemsWithNodeSource.push({ item, planNodeKey: planSlot.source.type === 'canvas_node_output' ? planSlot.source.nodeId : planSlot.source.nodeKey })
    }
  }
  return { mediaSlots, slotItemsWithNodeSource }
}

const remapNodeOutputSources = (
  mediaSlots: NodeMediaSlots,
  nodeIdByPlanKey: Map<string, string>,
): NodeMediaSlots => {
  const next: NodeMediaSlots = {}
  for (const [slot, items] of Object.entries(mediaSlots)) {
    next[slot as MediaSlotName] = (items ?? []).map((item) =>
      item.source.type === 'node_output'
        ? {
            ...item,
            source: {
              ...item.source,
              nodeId: nodeIdByPlanKey.get(item.source.nodeId) ?? item.source.nodeId,
            },
          }
        : item)
  }
  return next
}

const isInsertablePlanItem = (item: PlanItem): boolean =>
  item.status !== 'failed' && item.nodes.length > 0

/**
 * Pure conversion from compiled PlanGraph items into canvas nodes and
 * media edges. Layout places wrapped rows of items to the right of the
 * existing canvas content; multi-node items get a flow_group container
 * so node_output slot sources resolve as run_output dependencies.
 */
export const planItemsToCanvasInsert = (
  items: PlanItem[],
  existingNodes: readonly WorkflowCanvasNode[],
  options: PlanCanvasInsertOptions = {},
): PlanCanvasConversion => {
  const report: PlanInsertReport = {
    completeItemIdentityKeys: [],
    insertedItemKeys: [],
    insertedNodeIds: [],
    nodeIdByPlanKey: new Map(),
    shotBindings: [],
    skippedItems: [],
    skippedPlaceholders: [],
  }
  const nodes: WorkflowCanvasNode[] = []
  const edges: WorkflowCanvasEdge[] = []
  const requestedKeys = options.itemKeys ? new Set(options.itemKeys) : undefined
  const includedNodeIds = new Set<string>()
  const pendingNodes: Array<{
    node: WorkflowCanvasNode
    planNode: PlanNode
    itemKey: string
    nodeElementKey: string
    projectionSeed: string | undefined
  }> = []
  const existingMap = new Map(existingNodes.map((node) => [node.id, node]))
  const bounds = getWorkflowNodesBoundsUnion(existingNodes, existingMap)
  const section = options.sectionNodeId ? existingMap.get(options.sectionNodeId) : undefined
  const sectionChildren = options.sectionNodeId
    ? existingNodes.filter((node) => node.parentId === options.sectionNodeId)
    : []
  // Inside a section a second batch starts on a fresh row under what is
  // already there, rather than extending the first row off to the right.
  const sectionContentBottom = sectionChildren.reduce(
    (bottom, node) => Math.max(bottom, node.position.y + getWorkflowNodeSize(node).height),
    GROUP_HEADER_Y,
  )
  const originX = section
    ? GROUP_PADDING_X
    : bounds ? bounds.right + INSERT_MARGIN_X : 120
  const originY = section
    ? (sectionChildren.length > 0 ? sectionContentBottom + ITEM_GAP_Y : GROUP_HEADER_Y)
    : (bounds ? bounds.top : 120)
  let cursorY = originY
  let cursorX = originX
  let rowHeight = 0

  for (const item of items) {
    const requested = !requestedKeys || requestedKeys.has(item.key)
    if (!isInsertablePlanItem(item)) {
      if (requested) report.skippedItems.push({
        itemKey: item.key,
        reason: item.status === 'failed' ? 'failed_item' : 'empty_item',
      })
      continue
    }
    const useGroup = item.nodes.length > 1 && item.identity?.kind !== 'asset_variant'
    const itemIdentityKey = item.identity ? identityKey(item.identity) : undefined
    if (requested && itemIdentityKey) report.completeItemIdentityKeys.push(itemIdentityKey)
    const projectionSeed = itemIdentityKey ?? options.projectionId
    const assetNode = item.nodes.find((node): node is Extract<PlanNode, { nodeType: 'image_generation' }> => node.nodeType === 'image_generation' && Boolean(node.assetBinding))
    const planItemRef = itemIdentityKey && options.projectionId
      ? { identityKey: itemIdentityKey, planId: options.projectionId,
          ...(item.identity?.kind === 'asset_variant' && assetNode?.assetBinding ? { storyAssetId: assetNode.assetBinding.storyAssetId } : {}),
          ...(item.identity?.kind === 'shot' && item.compileInputs ? { compileInputs: item.compileInputs } : {}) }
      : undefined
    // Only a real storyboard shot identity binds; anything else lands as an ordinary plan item.
    const shotRefCandidate = item.identity?.kind === 'shot' ? { documentId: item.identity.documentId, shotId: item.identity.shotId } : undefined
    const shotRef = shotRefCandidate && ShotRefSchema.safeParse(shotRefCandidate).success ? shotRefCandidate : undefined
    const boundShot = shotRef ? shotBindingFor(options.shotBindings ?? {}, shotRef) : undefined
    let shotVideoId: string | undefined
    const nodeRoleByKey = planNodeRoleKeys(item)
    // Producers left, what they feed right, each column centred: the
    // wiring stays one column long instead of running the width of the
    // group, and the group keeps a shape a screen can hold.
    const itemSizes = item.nodes.map((node) => ({
      key: node.key,
      ...(node.nodeType === 'text' ? TEXT_NODE_FRAME : mediaNodeAspectFromTask(node.taskDraft as TaskDraftConfig)),
    }))
    const itemLayout = layoutPlanItemNodes({ edges: item.edges, nodes: itemSizes })
    const groupWidth = itemLayout.width
    const groupHeight = itemLayout.height

    const itemWidth = useGroup ? groupWidth : itemSizes[0]!.width
    const itemHeight = useGroup ? groupHeight : itemSizes[0]!.height
    if (cursorX > originX && cursorX + itemWidth > originX + SECTION_ROW_MAX_WIDTH) {
      cursorX = originX
      cursorY += rowHeight + ITEM_GAP_Y
      rowHeight = 0
    }
    const itemX = cursorX
    let groupId: string | undefined
    if (useGroup) {
      const groupNode = createWorkflowCanvasNode('flow_group', nodes.length + existingNodes.length)
      if (projectionSeed) {
        groupNode.id = planProjectionElementId('group', projectionSeed, itemIdentityKey ? 'item' : item.key)
      }
      if (boundShot?.group) groupNode.id = boundShot.group
      groupNode.position = { x: itemX, y: cursorY }
      groupNode.width = groupWidth
      groupNode.height = groupHeight
      groupNode.data.title = item.group?.title ?? item.title
      if (groupNode.data.nodeType === 'flow_group' && (item.group?.note || shotRef)) {
        groupNode.data.config = {
          ...(item.group?.note ? { note: item.group.note } : {}),
          ...(shotRef ? { origin: shotOrigin(shotRef) } : {}),
        }
      }
      if (options.sectionNodeId) {
        groupNode.parentId = options.sectionNodeId
        groupNode.extent = 'parent'
      }
      nodes.push(groupNode)
      if (requested) includedNodeIds.add(groupNode.id)
      groupId = groupNode.id
    }

    for (const [index, planNode] of item.nodes.entries()) {
      const canvasNode = createWorkflowCanvasNode(
        planNode.nodeType,
        nodes.length + existingNodes.length,
        planNode.taskDraft as TaskDraftConfig,
      )
      const nodeElementKey = itemIdentityKey ? nodeRoleByKey.get(planNode.key) ?? planNode.nodeType : planNode.key
      if (projectionSeed) {
        canvasNode.id = planProjectionElementId('node', projectionSeed, itemIdentityKey ? 'item' : item.key, nodeElementKey)
      }
      if (shotRef && planNode.nodeType === 'video_generation' && !shotVideoId) {
        if (boundShot) canvasNode.id = boundShot.video
        shotVideoId = canvasNode.id
      }
      canvasNode.data.title = planNode.title
      if (groupId) {
        canvasNode.parentId = groupId
        canvasNode.extent = 'parent'
        canvasNode.position = itemLayout.positions[index] ?? { x: GROUP_PADDING_X, y: GROUP_HEADER_Y }
      } else {
        canvasNode.position = { x: itemX, y: cursorY }
        if (options.sectionNodeId) {
          canvasNode.parentId = options.sectionNodeId
          canvasNode.extent = 'parent'
        }
      }
      if (isMediaGenerationNode(canvasNode)) {
        const previous = existingMap.get(canvasNode.id)
        if (previous && isMediaGenerationNode(previous) && previous.data.mediaView) {
          canvasNode.data.mediaView = previous.data.mediaView
        }
        if (planItemRef) {
          canvasNode.data.config = { ...canvasNode.data.config, planItemRef }
        }
      }
      if (
        planNode.nodeType === 'image_generation' &&
        planNode.assetBinding &&
        canvasNode.data.nodeType === 'image_generation'
      ) {
        canvasNode.data.config = { ...canvasNode.data.config, assetBinding: planNode.assetBinding }
      }
      if (shotRef && canvasNode.data.nodeType === 'video_generation' && canvasNode.id === shotVideoId) {
        canvasNode.data.config = { ...canvasNode.data.config, origin: shotOrigin(shotRef) }
      }
      report.nodeIdByPlanKey.set(planNode.key, canvasNode.id)
      report.insertedNodeIds.push(canvasNode.id)
      nodes.push(canvasNode)
      if (requested) includedNodeIds.add(canvasNode.id)
      pendingNodes.push({ node: canvasNode, planNode, itemKey: itemIdentityKey ? 'item' : item.key, nodeElementKey, projectionSeed })
    }

    if (requested) report.insertedItemKeys.push(item.key)
    if (shotRef && shotVideoId) report.shotBindings.push({ ref: shotRef, binding: { video: shotVideoId, ...(groupId ? { group: groupId } : {}) } })
    cursorX += itemWidth + ITEM_GAP_X
    rowHeight = Math.max(rowHeight, itemHeight)
  }

  // Resolve dependencies only after every item has registered its node IDs.
  // A single-shot insert brings its missing producers, not their other videos.
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const pendingById = new Map(pendingNodes.map(pending => [pending.node.id, pending]))
  const referencedNodeIds = new Set<string>()
  for (const nodeId of includedNodeIds) {
    const node = nodeById.get(nodeId)!
    if (node.parentId && nodeById.has(node.parentId) && !existingMap.has(node.parentId)) {
      includedNodeIds.add(node.parentId)
    }
    const pending = pendingById.get(nodeId)
    for (const slot of pending?.planNode.mediaSlots ?? []) {
      if (slot.source.type === 'canvas_node_output') {
        if (!existingMap.has(slot.source.nodeId)) throw new Error(`Missing existing reference node ${slot.source.nodeId}. Refresh the plan.`)
        continue
      }
      if (slot.source.type !== 'plan_node_output') continue
      const sourceNodeId = report.nodeIdByPlanKey.get(slot.source.nodeKey)
      if (!sourceNodeId) {
        throw new Error(`Missing plan dependency "${slot.source.nodeKey}" required by "${pending!.planNode.key}".`)
      }
      referencedNodeIds.add(sourceNodeId)
      if (!existingMap.has(sourceNodeId)) includedNodeIds.add(sourceNodeId)
    }
  }

  for (const pending of pendingNodes) {
    if (!includedNodeIds.has(pending.node.id)) continue
    const conversion = convertSlotItems(pending.planNode, report, pending.itemKey, pending.projectionSeed, pending.nodeElementKey)
    if (isMediaGenerationNode(pending.node)) {
      pending.node.data.mediaSlots = remapNodeOutputSources(conversion.mediaSlots, report.nodeIdByPlanKey)
      const previous = existingMap.get(pending.node.id)
      if (pending.node.data.config.planItemRef?.identityKey.startsWith('asset_variant:')
        && previous && isMediaGenerationNode(previous)) {
        for (const [slot, items] of Object.entries(pending.node.data.mediaSlots)) {
          const oldItems = previous.data.mediaSlots?.[slot as MediaSlotName] ?? []
          for (const item of items) {
            const old = oldItems.find(candidate => candidate.id === item.id)
            if (old?.source.type === 'node_output' && item.source.type === 'node_output'
              && old.source.nodeId === item.source.nodeId) item.source = old.source
          }
        }
      }
    }
    for (const slotLink of conversion.slotItemsWithNodeSource) {
      const sourceNodeId = report.nodeIdByPlanKey.get(slotLink.planNodeKey) ?? slotLink.planNodeKey
      edges.push({
        data: {
          connection: {
            kind: 'media_link',
            targetSlot: slotLink.item.slot,
            targetSlotItemId: slotLink.item.id,
          },
        },
        id: pending.projectionSeed
          ? planProjectionElementId('edge', pending.projectionSeed, pending.node.id, slotLink.item.id, sourceNodeId)
          : createStoreId('edge'),
        source: sourceNodeId,
        target: pending.node.id,
        type: 'media',
      })
    }
  }
  report.insertedNodeIds = report.insertedNodeIds.filter(id => includedNodeIds.has(id))
  report.shotBindings = report.shotBindings.filter(entry => includedNodeIds.has(entry.binding.video))
  report.nodeIdByPlanKey = new Map([...report.nodeIdByPlanKey].filter(([, id]) => includedNodeIds.has(id) || referencedNodeIds.has(id)))
  const insertedNodes = nodes.filter(node => includedNodeIds.has(node.id))
  const finalNodes = new Map([...existingNodes, ...insertedNodes].map(node => [node.id, node]))
  const assetItemIds = new Set(items.filter(item => item.identity?.kind === 'asset_variant').flatMap(item => item.nodes.flatMap(node =>
    node.nodeType === 'image_generation' && node.assetBinding ? [node.assetBinding.storyAssetId] : [])))
  const assetIds = new Set(insertedNodes.flatMap(node => node.data.nodeType === 'image_generation' && node.data.config.assetBinding
    && assetItemIds.has(node.data.config.assetBinding.storyAssetId) ? [node.data.config.assetBinding.storyAssetId] : []))
  const titles = new Map(items.filter(item => item.identity?.kind === 'asset_variant').flatMap(item => item.nodes.flatMap(node =>
    node.nodeType === 'image_generation' && node.assetBinding ? [[node.assetBinding.storyAssetId, item.group?.title ?? item.title] as const] : [])))
  const grouped = groupAssetFlowNodes([...finalNodes.values()], assetIds, titles)
  const insertedIds = new Set(insertedNodes.map(node => node.id))
  return { edges, nodes: normalizeWorkflowMediaSourceScopes(grouped).filter(node => insertedIds.has(node.id)
    || JSON.stringify(existingMap.get(node.id)) !== JSON.stringify(node)), report }
}

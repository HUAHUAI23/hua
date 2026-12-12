import {
  type CanvasSection,
  type LocalUploadNodeConfig,
  type WorkflowCanvasEdge,
  type WorkflowCanvasNode,
  type WorkflowNodeType,
} from '@mina/contracts/modules/canvas'
import {
  canConvertWorkflowGroupNodeType,
  convertWorkflowGroupNodeType,
  isWorkflowGroupNode,
  normalizeWorkflowMediaSourceScopes,
  type WorkflowGroupNodeType,
} from '@mina/contracts/modules/canvas/group-conversion'
import type { MediaSlotName, NodeMediaSlotItem, NodeMediaSlots, VideoInput } from '@mina/contracts/modules/media'
import { bindVideoFrame, changeVideoInputMode } from '../../domain/video-input-policy'
import { effectiveNodeMediaSlots, mergeVideoInputEdits, storedMediaItem } from '@mina/contracts/modules/media/video-input'
import type { NodeMediaViewState } from '@mina/contracts/modules/canvas'
import type { ShotRef } from '@mina/contracts/modules/series/episode'
import {
  bindShot, isShotFlowGroup, shotBindingFor, shotBindingKey, shotOrigin, ShotBindingSchema, type ShotBinding, type ShotBindings,
} from '@mina/contracts/modules/canvas/shot-bindings'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'

import { createWorkflowCanvasNode, isMediaGenerationNode, isVideoGenerationNode } from '../../domain/canvas-node-types'
import type { DocumentRefCanvasNode } from '../../domain/canvas-node-types'
import {
  getLogicalGroupFrameFromChildren,
  getWorkflowNodesBoundsUnion,
  WORKFLOW_GROUP_PADDING_BOTTOM,
  WORKFLOW_GROUP_PADDING_TOP,
  WORKFLOW_GROUP_PADDING_X,
} from '../../domain/canvas-node-geometry'
import {
  absoluteNodePosition,
  canAttachNodeToGroup,
  canGroupNodesAtParent,
  changedFrameNodes,
  clearParentFrame,
  fitGroupFrameToChildren,
  fitGroupsToChildren,
  nextGroupTitle,
  reparentAfterRemovedAncestors,
  withParentFrame,
} from '../../domain/group-graph-commands'
import { createStoreId } from '../../store/store-helpers'
import { groupAssetFlowNodes } from '../../domain/asset-flow-groups'
import type {
  AddConnectedMediaGenerationNodeInput,
  AddNodesToGroupOptions,
  AddNodeOptions,
  CanvasNodeFramePatch,
  MediaConnectionInput,
} from '../../store/store-types'
import {
  exportWorkflowSnapshotFromYjs,
  readWorkflowPlanProjection,
  writeWorkflowPlanProjection,
  writeWorkflowNodeTaskPrompt,
  writeShotBindings,
  writeWorkflowTextNodeText,
  type WorkflowYDocHandles,
} from './yjs-document'
import { exportWorkflowYjsSnapshot } from './yjs-snapshot'
import { getWorkflowYjsRuntimeForWorkflow } from './workflow-yjs-store'
import { canEditActiveCanvas } from '../../store/canvas-permissions-store'
import { validateWorkflowCanvasGraph } from '../../domain/canvas-graph-validation'
import {
  createSectionGroupNode,
  findRedundantSectionGroupIds,
  findSectionGroup,
} from '../../domain/canvas-sections'
import { layoutSectionRows, SECTION_HEADER_Y, SECTION_PADDING_X } from '../../domain/section-layout'
import { orderStoryboardCanvasNodes, type StoryboardCanvasOrder } from '../../domain/storyboard-canvas-order'
import { findFreeNodePosition, placeInsertedNode, placementObstacles, resolveInsertionParent, separateSectionGroups } from '../../domain/node-placement'
import { getWorkflowNodeSize } from '../../domain/canvas-node-geometry'
import {
  deleteEdge,
  deleteNode,
  replaceNodeOrder,
  updateNode,
  upsertEdge,
  upsertNode,
  writeNodeFrame,
} from './workflow-yjs-graph-writer'
import { resolveCommittedNodeFrameNodes } from './node-frame-commands'
import {
  addSlotItemToNode,
  mediaCapabilitiesForTask,
  initializeMediaGenerationNodeData,
  removeSlotItemFromNode,
  reorderSlotItemInNode,
  reorderSlotItemsInNode,
  replaceSlotItemWithMediaObject,
  resolveConnectedMediaGenerationPatch,
  resolveMediaConnectionPatch,
  resolveNodesAfterRemovedEdges,
  setMediaViewOnNode,
  updateSlotItemInNode,
} from './media-slot-commands'

export interface WorkflowYjsCommandContext {
  focusedSectionNodeId?: string | undefined
  edges: WorkflowCanvasEdge[]
  nodes: WorkflowCanvasNode[]
  shotBindings?: ShotBindings | undefined
  workflowId: string
}

interface WorkflowYjsCaptureOptions {
  discrete?: boolean | undefined
  origin?: 'mina-local' | 'mina-derived'
}

const withYDoc = (
  context: WorkflowYjsCommandContext,
  apply: (y: WorkflowYDocHandles, workflowId: string) => void,
  options: WorkflowYjsCaptureOptions = {},
): void => {
  // Read-only (viewer) collaborators never mutate the document. Dropping the
  // write here is the authoritative client guard: it keeps the local ydoc in
  // sync with the server (which also rejects viewer updates) no matter which
  // UI control fired the command.
  if (!canEditActiveCanvas()) {
    return
  }
  const runtime = getWorkflowYjsRuntimeForWorkflow(context.workflowId)
  if (!runtime) {
    throw new Error(`Yjs runtime not registered for workflow ${context.workflowId}`)
  }
  const discrete = options.origin !== 'mina-derived' && (options.discrete ?? true)
  if (discrete) {
    runtime.undo.stopCapturing()
  }
  runtime.y.ydoc.transact(() => apply(runtime.y, runtime.workflowId), options.origin ?? 'mina-local')
  if (discrete) {
    runtime.undo.stopCapturing()
  }
  if (!import.meta.env.PROD) {
    const snapshot = exportWorkflowSnapshotFromYjs(runtime.y)
    validateWorkflowCanvasGraph(snapshot.nodes, snapshot.edges)
  }
}

const withNodeFrameYDoc = (
  context: WorkflowYjsCommandContext,
  mutate: (y: WorkflowYDocHandles, workflowId: string) => void,
  options: WorkflowYjsCaptureOptions = {},
): void => {
  if (!canEditActiveCanvas()) {
    return
  }
  const runtime = getWorkflowYjsRuntimeForWorkflow(context.workflowId)
  if (!runtime) {
    return
  }
  const discrete = options.discrete ?? true
  if (discrete) {
    runtime.undo.stopCapturing()
  }
  runtime.y.ydoc.transact(() => mutate(runtime.y, runtime.workflowId), 'mina-local')
  if (discrete) {
    runtime.undo.stopCapturing()
  }
}

/**
 * Reconciling a section the caller did not know already existed. The
 * document's own title and section meta win — a collaborator may have
 * renamed the group.
 */
const mergeSectionNodeData = (
  existing: WorkflowCanvasNode,
  incoming: WorkflowCanvasNode,
): WorkflowCanvasNode['data'] => {
  if (existing.data.nodeType !== 'node_group' || incoming.data.nodeType !== 'node_group') {
    return existing.data
  }
  return existing.data
}

const planManagedNode = (
  existing: WorkflowCanvasNode,
  incoming: WorkflowCanvasNode,
): WorkflowCanvasNode | undefined => {
  if (!isMediaGenerationNode(existing) || !isMediaGenerationNode(incoming)) {
    return existing
  }
  if (!existing.data.config.planItemRef || !incoming.data.config.planItemRef) {
    return undefined
  }
  // Server-committed shot revisions supersede historical browser plans.
  if ((existing.data.config.planItemRef.documentVersion ?? 0) > (incoming.data.config.planItemRef.documentVersion ?? 0)) return undefined
  return {
    ...incoming,
    position: existing.position,
    ...(existing.parentId ? { parentId: existing.parentId, extent: 'parent' as const } : {}),
    ...(existing.width !== undefined ? { width: existing.width } : {}),
    ...(existing.height !== undefined ? { height: existing.height } : {}),
    data: {
      ...incoming.data,
      ...(existing.data.mediaView ? { mediaView: existing.data.mediaView } : {}),
    },
  } as WorkflowCanvasNode
}

export interface PlanShotBinding {
  binding: ShotBinding
  ref: ShotRef
}

export interface PlanSubgraphUpsertReport {
  insertedNodeIds: string[]
  orphanNodeIds: string[]
  projectionDisposition: 'already_projected' | 'legacy_observed' | 'manual' | 'projected'
  skippedHandEditedNodeIds: string[]
  updatedNodeIds: string[]
}

const currentCommandSnapshot = (context: WorkflowYjsCommandContext) => {
  const runtime = getWorkflowYjsRuntimeForWorkflow(context.workflowId)
  return runtime ? exportWorkflowYjsSnapshot(runtime.y)
    : { nodes: context.nodes, edges: context.edges, shotBindings: context.shotBindings ?? {} }
}

/** The stored binding, including one whose video was deleted: its group can be reused. */
const storedShotBinding = (y: WorkflowYDocHandles, ref: ShotRef): ShotBinding | undefined => {
  const parsed = ShotBindingSchema.safeParse(y.shotBindings.get(shotBindingKey(ref)))
  return parsed.success ? parsed.data : undefined
}

const currentCommandNodes = (context: WorkflowYjsCommandContext): WorkflowCanvasNode[] => currentCommandSnapshot(context).nodes

const writeInsertedNode = (
  context: WorkflowYjsCommandContext,
  currentNodes: WorkflowCanvasNode[],
  node: WorkflowCanvasNode,
  edge?: WorkflowCanvasEdge,
  shot?: { ref: ShotRef; binding: ShotBinding },
): void => {
  const nextNodes = separateSectionGroups(fitGroupsToChildren([...currentNodes, node]))
  const existingById = new Map(currentNodes.map((item) => [item.id, item]))
  withYDoc(context, (y) => {
    for (const next of nextNodes) {
      if (next.id === node.id || existingById.get(next.id) !== next) upsertNode(y, next)
    }
    if (edge) upsertEdge(y, edge)
    replaceNodeOrder(y, nextNodes)
    if (shot) writeShotBindings(y, {}, bindShot({}, shot.ref, shot.binding))
  })
}

export const workflowYjsCommands = {
  syncStoryboardOrder(context: WorkflowYjsCommandContext, input: StoryboardCanvasOrder): void {
    const { nodes: current, shotBindings } = currentCommandSnapshot(context)
    const ordered = orderStoryboardCanvasNodes(current, shotBindings, input)
    if (ordered.every((node, index) => node === current[index])) return
    const next = separateSectionGroups(fitGroupsToChildren(ordered))
    const previous = new Map(current.map(node => [node.id, node]))
    withYDoc(context, y => {
      for (const node of next) {
        if (previous.get(node.id) !== node) upsertNode(y, node)
      }
      if (next.some((node, index) => node.id !== current[index]?.id)) replaceNodeOrder(y, next)
    }, { origin: 'mina-derived' })
  },
  ensureShotVideoNode(context: WorkflowYjsCommandContext, input: {
    parentId: string
    shotRef: ShotRef
    task: TaskDraftConfig
    title: string
  }): string {
    const { nodes: currentNodes, shotBindings } = currentCommandSnapshot(context)
    const existing = shotBindingFor(shotBindings, input.shotRef)
    if (existing) return existing.video
    const runtime = getWorkflowYjsRuntimeForWorkflow(context.workflowId)
    const node = createWorkflowCanvasNode('video_generation', currentNodes.length, input.task)
    if (node.data.nodeType !== 'video_generation') throw new Error('Expected a video node')
    initializeMediaGenerationNodeData(node, { ...input, nodeType: 'video_generation' })
    node.data.title = input.title
    node.data.config = { ...node.data.config, origin: shotOrigin(input.shotRef) }
    // A shot whose video was deleted keeps its group; the new video joins it.
    const storedGroupId = runtime ? storedShotBinding(runtime.y, input.shotRef)?.group : undefined
    const existingGroup = storedGroupId ? currentNodes.find((candidate) => candidate.id === storedGroupId && candidate.data.nodeType === 'flow_group') : undefined
    if (existingGroup) {
      const placed = placeInsertedNode(node, currentNodes, { parentId: existingGroup.id })
      writeInsertedNode(context, currentNodes, placed, undefined, { ref: input.shotRef, binding: { video: node.id, group: existingGroup.id } })
      return node.id
    }
    const size = getWorkflowNodeSize(node)
    const group = placeInsertedNode({
      ...createWorkflowCanvasNode('flow_group', currentNodes.length),
      data: { nodeType: 'flow_group', title: input.title, config: { origin: shotOrigin(input.shotRef) } },
      width: size.width + 2 * WORKFLOW_GROUP_PADDING_X,
      height: size.height + WORKFLOW_GROUP_PADDING_TOP + WORKFLOW_GROUP_PADDING_BOTTOM,
    }, currentNodes, { parentId: input.parentId })
    const child = withParentFrame(node, group.id, { x: WORKFLOW_GROUP_PADDING_X, y: WORKFLOW_GROUP_PADDING_TOP })
    const nextNodes = separateSectionGroups(fitGroupsToChildren([...currentNodes, group, child]))
    const existingById = new Map(currentNodes.map((item) => [item.id, item]))
    // The group and video arrive (and undo) together with their binding.
    // The binding sits outside the undo scope: undoing the creation leaves it
    // pointing at a deleted node, which reads as unbound until redo.
    withYDoc(context, (y) => {
      for (const next of nextNodes) {
        if (existingById.get(next.id) !== next) upsertNode(y, next)
      }
      replaceNodeOrder(y, nextNodes)
      writeShotBindings(y, {}, bindShot({}, input.shotRef, { video: node.id, group: group.id }))
    })
    return node.id
  },
  bindShotVideoNode(context: WorkflowYjsCommandContext, shotRef: ShotRef, nodeId: string): void {
    const { nodes } = currentCommandSnapshot(context)
    const node = nodes.find((candidate) => candidate.id === nodeId)
    if (node?.data.nodeType !== 'video_generation') return
    const parent = node.parentId ? nodes.find((candidate) => candidate.id === node.parentId) : undefined
    // Only a group created for a shot frames it; an ordinary flow keeps its own meaning.
    const group = parent && isShotFlowGroup(parent) ? parent.id : undefined
    withYDoc(context, (y) => {
      writeShotBindings(y, {}, bindShot({}, shotRef, { video: node.id, ...(group ? { group } : {}) }))
    })
  },
  /**
   * The section group for a stage, created when the document has none.
   * This reads the Yjs document rather than the React projection: a
   * projection that has not caught up reads as "no section yet", and
   * planting a second one leaves the stage isolating an empty group
   * while the real work sits hidden beside it.
   */
  ensureSectionGroup(
    context: WorkflowYjsCommandContext,
    section: CanvasSection,
    title: string,
  ): string {
    const runtime = getWorkflowYjsRuntimeForWorkflow(context.workflowId)
    if (!runtime) {
      throw new Error(`Yjs runtime not registered for workflow ${context.workflowId}`)
    }
    const currentNodes = exportWorkflowYjsSnapshot(runtime.y).nodes
    const existing = findSectionGroup(currentNodes, section)
    if (existing) {
      const redundantIds = findRedundantSectionGroupIds(currentNodes, section)
      const nextNodes = separateSectionGroups(currentNodes.filter((node) => !redundantIds.includes(node.id)))
      const movedNodes = changedFrameNodes(currentNodes, nextNodes)
      if (redundantIds.length > 0 || movedNodes.length > 0) {
        withYDoc(context, (y) => {
          for (const nodeId of redundantIds) {
            deleteNode(y, nodeId)
          }
          for (const node of movedNodes) writeNodeFrame(y, node)
          replaceNodeOrder(y, nextNodes)
        })
      }
      return existing.id
    }
    const node = createSectionGroupNode(section, title, currentNodes.length, currentNodes)
    withYDoc(context, (y) => {
      upsertNode(y, node)
      replaceNodeOrder(y, [...currentNodes, node])
    })
    return node.id
  },
  /**
   * Re-flow a section's direct children into wrapped rows.
   *
   * Sections that were filled one item at a time grow into a single
   * column thousands of pixels tall, and a stage that fits its viewport
   * to one can only show the group's left and right borders. This puts
   * the existing contents back into a shape a screen can hold, in the
   * order they are already in.
   */
  reflowSectionGroup(context: WorkflowYjsCommandContext, sectionNodeId: string): void {
    const runtime = getWorkflowYjsRuntimeForWorkflow(context.workflowId)
    const currentNodes = runtime ? exportWorkflowYjsSnapshot(runtime.y).nodes : context.nodes
    const section = currentNodes.find((node) => node.id === sectionNodeId)
    if (section?.data.nodeType !== 'node_group') {
      return
    }
    const groupedNodes = section.data.config.section?.kind === 'episode_assets'
      ? groupAssetFlowNodes(currentNodes, new Set(currentNodes.flatMap(node => {
        if (node.data.nodeType !== 'image_generation') return []
        let parent = node.parentId ? currentNodes.find(candidate => candidate.id === node.parentId) : undefined
        const seen = new Set<string>()
        while (parent && parent.id !== sectionNodeId && !seen.has(parent.id)) {
          seen.add(parent.id)
          parent = parent.parentId ? currentNodes.find(candidate => candidate.id === parent!.parentId) : undefined
        }
        const assetId = node.data.config.assetBinding?.storyAssetId ?? node.data.config.planItemRef?.storyAssetId
        return parent?.id === sectionNodeId && assetId ? [assetId] : []
      })), new Map(), sectionNodeId) : currentNodes
    const children = groupedNodes.filter((node) => node.parentId === sectionNodeId)
    if (children.length === 0) {
      return
    }
    const positions = layoutSectionRows(children.map(getWorkflowNodeSize), {
      x: WORKFLOW_GROUP_PADDING_X, y: WORKFLOW_GROUP_PADDING_TOP,
    })
    const moved = children
      .map((child, index) => ({ ...child, position: positions[index] ?? child.position }))
      .filter((child, index) => {
        const previous = children[index]
        return previous?.position.x !== child.position.x || previous.position.y !== child.position.y
      })
    if (moved.length === 0 && JSON.stringify(groupedNodes) === JSON.stringify(currentNodes)) {
      return
    }
    const movedById = new Map(moved.map((node) => [node.id, node]))
    // `fit`, not the default `ensure`: the point is to pull the frame
    // back in around the new rows, and `ensure` only ever grows it.
    const nextNodes = separateSectionGroups(fitGroupsToChildren(
      groupedNodes.map((node) => movedById.get(node.id) ?? node),
      [sectionNodeId],
      { mode: 'fit' },
    ))
    withYDoc(context, (y) => {
      for (const node of nextNodes) {
        const previous = currentNodes.find((candidate) => candidate.id === node.id)
        if (!previous || JSON.stringify(previous) !== JSON.stringify(node)) {
          upsertNode(y, node)
          writeNodeFrame(y, node)
        }
      }
      const retainedIds = new Set(nextNodes.map(node => node.id))
      for (const old of currentNodes) if (!retainedIds.has(old.id)) deleteNode(y, old.id)
      replaceNodeOrder(y, nextNodes)
    })
  },
  upsertDocumentRefNode(
    context: WorkflowYjsCommandContext,
    node: WorkflowCanvasNode,
  ): string {
    if (node.data.nodeType !== 'document_ref') return node.id
    const refNode = node as DocumentRefCanvasNode
    const existing = context.nodes.find((candidate) => {
      if (candidate.data.nodeType !== 'document_ref') {
        return false
      }
      const candidateRef = candidate as DocumentRefCanvasNode
      return candidateRef.data.config.documentId === refNode.data.config.documentId ||
        candidateRef.data.config.docType === refNode.data.config.docType
    })
    const next = existing ? { ...existing, data: refNode.data } : refNode
    if (!existing || JSON.stringify(existing) !== JSON.stringify(next)) {
      withYDoc(context, (y) => upsertNode(y, next))
    }
    return next.id
  },
  addMediaConnection(context: WorkflowYjsCommandContext, input: MediaConnectionInput): void {
    const patch = resolveMediaConnectionPatch(currentCommandNodes(context), input)
    if (!patch) {
      return
    }
    withYDoc(context, (y) => {
      updateNode(y, patch.node)
      upsertEdge(y, patch.edge)
    })
  },

  addNode(
    context: WorkflowYjsCommandContext,
    type: WorkflowNodeType,
    task?: TaskDraftConfig | undefined,
    options?: AddNodeOptions | undefined,
  ): string {
    const currentNodes = currentCommandNodes(context)
    const node = placeInsertedNode(createWorkflowCanvasNode(type, currentNodes.length, task), currentNodes, {
      ...options,
      focusedSectionNodeId: context.focusedSectionNodeId,
    })
    writeInsertedNode(context, currentNodes, node)
    return node.id
  },

  insertPlanSubgraph(
    context: WorkflowYjsCommandContext,
    input: {
      completeItemIdentityKeys?: readonly string[]
      autoProjection?: {
        key: string
        planCreatedAt: string
      } | undefined
      edges: readonly WorkflowCanvasEdge[]
      nodes: readonly WorkflowCanvasNode[]
      sectionNode?: WorkflowCanvasNode | undefined
      /** Shot items bind their video (and group); a shot already bound elsewhere keeps its binding. */
      shotBindings?: readonly PlanShotBinding[] | undefined
    },
  ): PlanSubgraphUpsertReport {
    if (input.nodes.length === 0) {
      return {
        insertedNodeIds: [],
        orphanNodeIds: [],
        projectionDisposition: input.autoProjection ? 'already_projected' : 'manual',
        skippedHandEditedNodeIds: [],
        updatedNodeIds: [],
      }
    }
    // A caller may have created the section in this same event, before the
    // React projection caught up. Reading the Yjs document directly is what
    // lays the new children out against the authoritative parent frame.
    const runtime = getWorkflowYjsRuntimeForWorkflow(context.workflowId)
    if (!runtime) {
      throw new Error(`Yjs runtime not registered for workflow ${context.workflowId}`)
    }
    const { nodes: currentNodes, shotBindings: currentShotBindings } = exportWorkflowYjsSnapshot(runtime.y)
    const requestedSection = input.sectionNode?.data.nodeType === 'node_group'
      ? input.sectionNode.data.config.section
      : undefined
    for (const { ref, binding } of input.shotBindings ?? []) {
      const ledger = runtime.y.meta.get(`storyboard:${ref.documentId}`) as { version?: number; shotIds?: string[] } | undefined
      const video = input.nodes.find((node) => node.id === binding.video)
      const version = video?.data.nodeType === 'video_generation' ? video.data.config.planItemRef?.documentVersion : undefined
      if (ledger && (!ledger.shotIds?.includes(ref.shotId) || (version ?? 0) < (ledger.version ?? 0))) {
        throw new Error('This plan predates the current storyboard. Generate a new plan for the current shots.')
      }
    }
    const focusedSection = !input.autoProjection
      ? resolveInsertionParent(currentNodes, undefined, context.focusedSectionNodeId)
      : undefined
    const existingSection = focusedSection ?? (requestedSection
      ? currentNodes.find((node) =>
          node.data.nodeType === 'node_group' &&
          node.data.config.section?.kind === requestedSection.kind &&
          node.data.config.section?.episodeId === requestedSection.episodeId)
      : currentNodes.find((node) => node.id === input.sectionNode?.id))
    const sectionNode = existingSection
      ? input.sectionNode
        ? { ...existingSection, data: mergeSectionNodeData(existingSection, input.sectionNode) }
        : existingSection
      : input.sectionNode
    const inputNodeIds = new Set(input.nodes.map((node) => node.id))
    const remappedNodes = input.nodes.map((node) => {
      if (node.parentId && inputNodeIds.has(node.parentId)) return node
      if (focusedSection || (input.sectionNode && sectionNode && node.parentId === input.sectionNode.id)) {
        return { ...node, parentId: sectionNode!.id, extent: 'parent' as const,
          ...(focusedSection && node.parentId !== focusedSection.id ? { position: { x: SECTION_PADDING_X, y: SECTION_HEADER_Y } } : {}) }
      }
      return node
    })
    const currentNodeById = new Map(currentNodes.map((node) => [node.id, node]))
    const nodesToInsert = remappedNodes.filter((node) => !currentNodeById.has(node.id))
    const managedUpdates = new Map<string, WorkflowCanvasNode>()
    const relocatedNodes: WorkflowCanvasNode[] = []
    const skippedHandEditedNodeIds: string[] = []
    for (const incoming of remappedNodes) {
      const existing = currentNodeById.get(incoming.id)
      if (!existing) {
        continue
      }
      let next = planManagedNode(existing, incoming)
      if (next) {
        if (focusedSection && incoming.parentId === focusedSection.id && existing.parentId !== focusedSection.id) {
          next = withParentFrame(next, focusedSection.id, { x: SECTION_PADDING_X, y: SECTION_HEADER_Y })
          relocatedNodes.push(next)
        }
        managedUpdates.set(incoming.id, next)
      } else if (isMediaGenerationNode(existing) && isMediaGenerationNode(incoming) && incoming.data.config.planItemRef) {
        skippedHandEditedNodeIds.push(existing.id)
      }
    }
    const incomingIds = new Set(remappedNodes.map((node) => node.id))
    // Dependency-only inserts do not replace the producer's whole plan item.
    const incomingIdentityKeys = new Set(input.completeItemIdentityKeys ?? remappedNodes.flatMap((node) =>
      isMediaGenerationNode(node) && node.data.config.planItemRef
        ? [node.data.config.planItemRef.identityKey]
        : []))
    const orphanNodeIds = currentNodes.flatMap((node) =>
      isMediaGenerationNode(node) &&
      node.data.config.planItemRef &&
      incomingIdentityKeys.has(node.data.config.planItemRef.identityKey) &&
      !incomingIds.has(node.id)
        ? [node.id]
        : [])
    const currentNodesWithSection = sectionNode && existingSection
      ? currentNodes.map((node) => node.id === existingSection.id ? sectionNode : node)
      : currentNodes
    const mergedNodes = [
      ...currentNodesWithSection.map((node) => managedUpdates.get(node.id) ?? node),
      ...(sectionNode && !existingSection ? [sectionNode] : []),
      ...nodesToInsert,
    ]
    const touchedAssetIds = new Set(remappedNodes.flatMap(node => node.data.nodeType === 'flow_group' ? node.data.config.assetIds ?? []
      : node.data.nodeType === 'image_generation' && node.data.config.assetBinding
      && node.data.config.planItemRef?.identityKey.startsWith('asset_variant:') ? [node.data.config.assetBinding.storyAssetId] : []))
    const groupedNodes = groupAssetFlowNodes(mergedNodes, touchedAssetIds, new Map(), sectionNode?.id)
    const groupedIds = new Set(groupedNodes.map(node => node.id))
    const removedGroupIds = mergedNodes.filter(node => !groupedIds.has(node.id)).map(node => node.id)
    let fittedNodes = fitGroupsToChildren(groupedNodes)
    const placementNodes = [...nodesToInsert, ...relocatedNodes]
    const insertedIds = new Set(placementNodes.map((node) => node.id))
    // 只避让新插入或明确移入过滤组的条目，保留流程组内部的依赖布局。
    const placedIds = new Set(currentNodes.filter((node) => !insertedIds.has(node.id)).map((node) => node.id))
    for (const inserted of placementNodes) {
      if (inserted.parentId && insertedIds.has(inserted.parentId)) continue
      const node = fittedNodes.find((candidate) => candidate.id === inserted.id)
      if (!node) continue
      const position = findFreeNodePosition(getWorkflowNodeSize(node), placementObstacles(fittedNodes.filter((candidate) =>
        candidate.parentId === node.parentId && placedIds.has(candidate.id))), node.position)
      fittedNodes = fittedNodes.map((candidate) => candidate.id === node.id ? { ...candidate, position } : candidate)
      placedIds.add(node.id)
    }
    fittedNodes = separateSectionGroups(fitGroupsToChildren(fittedNodes))
    const projectionResult: { disposition: PlanSubgraphUpsertReport['projectionDisposition'] } = {
      disposition: input.autoProjection ? 'projected' : 'manual',
    }
    withYDoc(context, (y) => {
      if (input.autoProjection) {
        const existingProjection = readWorkflowPlanProjection(y, input.autoProjection.key)
        if (existingProjection) {
          projectionResult.disposition = 'already_projected'
          return
        }
        if (input.autoProjection.planCreatedAt <= runtime.registeredAt) {
          projectionResult.disposition = 'legacy_observed'
          writeWorkflowPlanProjection(y, input.autoProjection.key, {
            recordedAt: new Date().toISOString(),
            status: 'legacy_observed',
          })
          return
        }
      }
      for (const node of fittedNodes) {
        if (!currentNodeById.has(node.id) ||
          managedUpdates.has(node.id) ||
          (sectionNode && !existingSection && node.id === sectionNode.id) ||
          currentNodes.some((candidate) => candidate.id === node.id && JSON.stringify(candidate) !== JSON.stringify(node))) {
          upsertNode(y, node)
        }
      }
      for (const id of removedGroupIds) deleteNode(y, id)
      for (const edge of input.edges) {
        upsertEdge(y, edge)
      }
      replaceNodeOrder(y, fittedNodes)
      const placedIds = new Set(fittedNodes.map((node) => node.id))
      let nextShotBindings = currentShotBindings
      for (const { ref, binding } of input.shotBindings ?? []) {
        const bound = shotBindingFor(currentShotBindings, ref)
        if ((bound && bound.video !== binding.video) || !placedIds.has(binding.video)) continue
        nextShotBindings = bindShot(nextShotBindings, ref, {
          video: binding.video, ...(binding.group && placedIds.has(binding.group) ? { group: binding.group } : {}),
        })
      }
      writeShotBindings(y, currentShotBindings, nextShotBindings)
      if (input.autoProjection) {
        writeWorkflowPlanProjection(y, input.autoProjection.key, {
          recordedAt: new Date().toISOString(),
          status: 'projected',
        })
      }
    })
    const projectionDisposition = projectionResult.disposition
    if (projectionDisposition === 'already_projected' || projectionDisposition === 'legacy_observed') {
      return {
        insertedNodeIds: [],
        orphanNodeIds: [],
        projectionDisposition,
        skippedHandEditedNodeIds: [],
        updatedNodeIds: [],
      }
    }
    return {
      insertedNodeIds: fittedNodes.filter(node => !currentNodeById.has(node.id)).map(node => node.id),
      orphanNodeIds,
      projectionDisposition,
      skippedHandEditedNodeIds,
      updatedNodeIds: [...managedUpdates.keys()],
    }
  },

  addNodesToGroup(
    context: WorkflowYjsCommandContext,
    groupNodeId: string,
    nodeIds: readonly string[],
    options: AddNodesToGroupOptions = {},
  ): string[] {
    const requestedIds = new Set(nodeIds)
    if (requestedIds.size === 0) {
      return []
    }
    const nodeMap = new Map(context.nodes.map((node) => [node.id, node]))
    const groupNode = nodeMap.get(groupNodeId)
    if (!isWorkflowGroupNode(groupNode)) {
      return []
    }
    const groupAbsolutePosition = absoluteNodePosition(groupNode, nodeMap)
    const attachedNodes = context.nodes
      .filter((node) => requestedIds.has(node.id) && canAttachNodeToGroup(node, groupNode, nodeMap))
      .map((node) => {
        const absolutePosition = options.absolutePositionsByNodeId?.[node.id] ?? absoluteNodePosition(node, nodeMap)
        return withParentFrame(
          node,
          groupNode.id,
          {
            x: absolutePosition.x - groupAbsolutePosition.x,
            y: absolutePosition.y - groupAbsolutePosition.y,
          },
        )
      })
    if (attachedNodes.length === 0) {
      return []
    }
    const attachedById = new Map(attachedNodes.map((node) => [node.id, node]))
    const nextNodes = fitGroupsToChildren(context.nodes.map((node) => attachedById.get(node.id) ?? node))
    const framedAttachedNodes = nextNodes.filter((node) => attachedById.has(node.id))
    const changedExistingNodes = changedFrameNodes(context.nodes, nextNodes)
    withYDoc(context, (y) => {
      for (const node of changedExistingNodes) {
        updateNode(y, node)
        writeNodeFrame(y, node)
      }
      replaceNodeOrder(y, nextNodes)
    })
    return framedAttachedNodes.map((node) => node.id)
  },

  addMediaGenerationNode(context: WorkflowYjsCommandContext, input: {
    videoInput?: VideoInput | undefined
    videoInputMode?: VideoInput['mode'] | undefined
    mediaSlots?: NodeMediaSlots | undefined
    nodeType: Extract<WorkflowNodeType, 'image_generation' | 'video_generation'>
    parentId?: string | undefined
    position?: { x: number; y: number } | undefined
    task: TaskDraftConfig
    title?: string | undefined
  }): string {
    const currentNodes = currentCommandNodes(context)
    const node = placeInsertedNode(createWorkflowCanvasNode(input.nodeType, currentNodes.length, input.task), currentNodes, {
      ...input,
      focusedSectionNodeId: context.focusedSectionNodeId,
    })
    if (!isMediaGenerationNode(node)) {
      return node.id
    }
    initializeMediaGenerationNodeData(node, input)
    // Written into the same insert: the store learns about a new node from the
    // Yjs projection a frame later, so a second command addressing it by id
    // would find nothing there yet.
    if (input.title) {
      node.data.title = input.title
    }
    writeInsertedNode(context, currentNodes, node)
    return node.id
  },

  addConnectedMediaGenerationNode(
    context: WorkflowYjsCommandContext,
    input: AddConnectedMediaGenerationNodeInput,
  ): string | undefined {
    const currentNodes = currentCommandNodes(context)
    const source = currentNodes.find((candidate) => candidate.id === input.sourceId)
    const node = placeInsertedNode(createWorkflowCanvasNode(input.nodeType, currentNodes.length, input.task), currentNodes, {
      parentId: source?.parentId,
      position: input.position,
      focusedSectionNodeId: context.focusedSectionNodeId,
    })
    const patch = resolveConnectedMediaGenerationPatch(currentNodes, node, input)
    if (!patch) {
      return undefined
    }

    writeInsertedNode(context, currentNodes, patch.node, patch.edge)
    return node.id
  },

  groupGraphNodes(context: WorkflowYjsCommandContext, nodeIds: readonly string[], groupType: WorkflowGroupNodeType): string | undefined {
    const selectedIds = new Set(nodeIds)
    if (selectedIds.size < 2) {
      return undefined
    }
    const nodeMap = new Map(context.nodes.map((node) => [node.id, node]))
    const selectedNodes = context.nodes.filter((node) => selectedIds.has(node.id))
    if (selectedNodes.length < 2 || selectedNodes.some((node) => isWorkflowGroupNode(node))) {
      return undefined
    }
    const parentId = selectedNodes[0]?.parentId
    if (selectedNodes.some((node) => node.parentId !== parentId)) {
      return undefined
    }
    if (!canGroupNodesAtParent(
      parentId,
      parentId ? nodeMap.get(parentId) : undefined,
      groupType,
    )) {
      return undefined
    }
    const bounds = getWorkflowNodesBoundsUnion(selectedNodes, nodeMap)
    if (!bounds) {
      return undefined
    }
    const groupFrame = getLogicalGroupFrameFromChildren(bounds)
    const parentAbsolutePosition = parentId ? absoluteNodePosition(nodeMap.get(parentId) ?? selectedNodes[0]!, nodeMap) : undefined
    const groupNode: WorkflowCanvasNode = {
      data: { nodeType: groupType, title: nextGroupTitle(groupType), config: {} },
      height: groupFrame.height,
      id: createStoreId('group'),
      position: parentId
        ? {
            x: groupFrame.absolutePosition.x - (parentAbsolutePosition?.x ?? 0),
            y: groupFrame.absolutePosition.y - (parentAbsolutePosition?.y ?? 0),
          }
        : groupFrame.absolutePosition,
      type: groupType,
      width: groupFrame.width,
      ...(parentId ? { extent: 'parent' as const, parentId } : {}),
    }
    const groupAbsolutePosition = parentId
      ? absoluteNodePosition(groupNode, new Map([...nodeMap, [groupNode.id, groupNode]]))
      : groupNode.position
    const groupedNodes = [
      ...context.nodes.map((node) => {
        if (!selectedIds.has(node.id)) {
          return node
        }
        const absolutePosition = absoluteNodePosition(node, nodeMap)
        return withParentFrame(
          node,
          groupNode.id,
          {
            x: absolutePosition.x - groupAbsolutePosition.x,
            y: absolutePosition.y - groupAbsolutePosition.y,
          },
        )
      }),
      groupNode,
    ]
    const typedGroupedNodes = groupType === 'flow_group'
      ? convertWorkflowGroupNodeType(groupedNodes, groupNode.id, 'flow_group')
      : groupedNodes
    const nextNodes = fitGroupsToChildren(typedGroupedNodes)
    withYDoc(context, (y) => {
      const nextGroupNode = nextNodes.find((node) => node.id === groupNode.id) ?? groupNode
      upsertNode(y, nextGroupNode)
      for (const node of nextNodes) {
        if (selectedIds.has(node.id)) {
          updateNode(y, node)
          writeNodeFrame(y, node)
        }
      }
      replaceNodeOrder(y, nextNodes)
    })
    return groupNode.id
  },

  detachGraphNodes(context: WorkflowYjsCommandContext, nodeIds: readonly string[]): void {
    const nodeMap = new Map(context.nodes.map((node) => [node.id, node]))
    const detachedIds = new Set(nodeIds)
    const detachedById = new Map(context.nodes
      .filter((node) => detachedIds.has(node.id) && node.parentId)
      .map((node) => ({
        ...clearParentFrame(node),
        position: absoluteNodePosition(node, nodeMap),
      }))
      .map((node) => [node.id, node] as const))
    if (detachedById.size === 0) {
      return
    }
    const nextNodes = fitGroupsToChildren(context.nodes.map((node) => detachedById.get(node.id) ?? node))
    const nextChangedFrameNodes = changedFrameNodes(context.nodes, nextNodes)
    withYDoc(context, (y) => {
      for (const node of nextChangedFrameNodes) {
        updateNode(y, node)
        writeNodeFrame(y, node)
      }
    })
  },

  ungroupGraphNode(context: WorkflowYjsCommandContext, nodeId: string): void {
    const nodeMap = new Map(context.nodes.map((node) => [node.id, node]))
    const groupNode = nodeMap.get(nodeId)
    if (!isWorkflowGroupNode(groupNode) ||
      (groupNode.data.nodeType === 'node_group' && Boolean(groupNode.data.config.section))) {
      return
    }
    const groupAbsolutePosition = absoluteNodePosition(groupNode, nodeMap)
    const childNodes = context.nodes
      .filter((node) => node.parentId === nodeId)
      .map((node) => {
        const nextParent = groupNode.parentId
        const nextPosition = nextParent
          ? {
              x: groupNode.position.x + node.position.x,
              y: groupNode.position.y + node.position.y,
            }
          : {
              x: groupAbsolutePosition.x + node.position.x,
              y: groupAbsolutePosition.y + node.position.y,
            }
        const nextNode = {
          ...node,
          position: nextPosition,
        }
        return nextParent
          ? { ...nextNode, extent: 'parent' as const, parentId: nextParent }
          : clearParentFrame(nextNode)
      })
    const childIds = new Set(childNodes.map((node) => node.id))
    const removedEdges = context.edges.filter((edge) => edge.source === nodeId || edge.target === nodeId)
    const nextNodes = normalizeWorkflowMediaSourceScopes(fitGroupsToChildren(context.nodes
      .filter((node) => node.id !== nodeId)
      .map((node) => childIds.has(node.id) ? childNodes.find((child) => child.id === node.id) ?? node : node)))
    const changedFrameIds = new Set(changedFrameNodes(context.nodes, nextNodes).map(node => node.id))
    const nextChangedNodes = nextNodes.filter(node => changedFrameIds.has(node.id) || node.data !== nodeMap.get(node.id)?.data)
    withYDoc(context, (y) => {
      deleteNode(y, nodeId)
      for (const edge of removedEdges) {
        deleteEdge(y, edge.id)
      }
      for (const node of nextChangedNodes) {
        updateNode(y, node)
        writeNodeFrame(y, node)
      }
      replaceNodeOrder(y, nextNodes)
    })
  },

  convertGroupNodeType(context: WorkflowYjsCommandContext, nodeId: string, targetType: WorkflowGroupNodeType): void {
    if (!canConvertWorkflowGroupNodeType(context.nodes, nodeId, targetType)) {
      return
    }
    const nextNodes = convertWorkflowGroupNodeType(context.nodes, nodeId, targetType)
    const nextNodeIds = new Set(nextNodes.map((node) => node.id))
    const changedNodes = nextNodes.filter((nextNode) => {
      const current = context.nodes.find((node) => node.id === nextNode.id)
      return current && JSON.stringify(current) !== JSON.stringify(nextNode)
    })
    if (changedNodes.length === 0 || !nextNodeIds.has(nodeId)) {
      return
    }
    withYDoc(context, (y) => {
      for (const node of changedNodes) {
        updateNode(y, node)
        writeNodeFrame(y, node)
      }
    })
  },

  fitGroupNodeToChildren(context: WorkflowYjsCommandContext, nodeId: string): void {
    const nodeMap = new Map(context.nodes.map((node) => [node.id, node]))
    const groupNode = nodeMap.get(nodeId)
    if (!isWorkflowGroupNode(groupNode)) {
      return
    }
    const childNodes = context.nodes.filter((node) => node.parentId === nodeId)
    const groupFrame = fitGroupFrameToChildren(groupNode, childNodes, nodeMap)
    const nextChildById = new Map(groupFrame.children.map((node) => [node.id, node]))
    const nextNodes = fitGroupsToChildren(context.nodes.map((node) => {
      if (node.id === nodeId) {
        return groupFrame.group
      }
      return nextChildById.get(node.id) ?? node
    }))
    const nextChangedFrameNodes = changedFrameNodes(context.nodes, nextNodes)
    if (nextChangedFrameNodes.length === 0) {
      return
    }
    withYDoc(context, (y) => {
      for (const node of nextChangedFrameNodes) {
        updateNode(y, node)
        writeNodeFrame(y, node)
      }
      replaceNodeOrder(y, nextNodes)
    })
  },

  commitNodeFrames(context: WorkflowYjsCommandContext, frames: readonly CanvasNodeFramePatch[]): void {
    const changedNodes = resolveCommittedNodeFrameNodes(context.nodes, frames)
    if (changedNodes.length === 0) {
      return
    }
    withNodeFrameYDoc(context, (y) => {
      for (const node of changedNodes) {
        writeNodeFrame(y, node)
      }
    })
  },

  removeGraphEdges(context: WorkflowYjsCommandContext, edgeIds: readonly string[]): void {
    const removedIds = new Set(edgeIds)
    if (removedIds.size === 0) {
      return
    }
    const { edges, nodes } = context
    const removedEdges = edges.filter((edge) => removedIds.has(edge.id))
    if (removedEdges.length === 0) {
      return
    }
    const nextNodes = resolveNodesAfterRemovedEdges(nodes, removedEdges)
    const touchedNodes = new Set(removedEdges.map((edge) => edge.target))
    const touchedNextNodes = nextNodes.filter((node) => touchedNodes.has(node.id))
    withYDoc(context, (y) => {
      for (const edgeId of removedIds) {
        deleteEdge(y, edgeId)
      }
      for (const node of touchedNextNodes) {
        updateNode(y, node)
      }
    })
  },

  removeGraphNodes(context: WorkflowYjsCommandContext, nodeIds: readonly string[]): string[] {
    const existingIds = new Set(context.nodes.map((node) => node.id))
    const protectedIds = new Set(context.nodes.flatMap((node) =>
      node.data.nodeType === 'document_ref' ||
      (node.data.nodeType === 'node_group' && Boolean(node.data.config.section))
        ? [node.id]
        : []))
    const removedIds = new Set(nodeIds.filter((nodeId) => existingIds.has(nodeId) && !protectedIds.has(nodeId)))
    if (removedIds.size === 0) {
      return []
    }
    const { edges, nodes } = context
    const nodeMap = new Map(nodes.map((node) => [node.id, node]))
    const removedGroupIds = new Set(nodes.filter((node) => removedIds.has(node.id) && isWorkflowGroupNode(node)).map((node) => node.id))
    const preservedChildren = nodes
      .filter((node) => node.parentId && removedGroupIds.has(node.parentId) && !removedIds.has(node.id))
      .map((node) => reparentAfterRemovedAncestors(node, nodeMap, removedIds))
    const preservedChildIds = new Set(preservedChildren.map((node) => node.id))
    const nodesAfterRemoval = nodes
      .filter((node) => !removedIds.has(node.id))
      .map((node) => preservedChildIds.has(node.id) ? preservedChildren.find((child) => child.id === node.id) ?? node : node)
    const removedEdges = edges.filter((edge) => removedIds.has(edge.source) || removedIds.has(edge.target))
    const nextNodes = resolveNodesAfterRemovedEdges(nodesAfterRemoval, removedEdges)
    const touchedNodes = new Set(removedEdges.map((edge) => edge.target).filter((nodeId) => !removedIds.has(nodeId)))
    const touchedNextNodes = nextNodes.filter((node) => touchedNodes.has(node.id))
    const fittedNextNodes = fitGroupsToChildren(nextNodes)
    const nextChangedFrameNodes = changedFrameNodes(nodes, fittedNextNodes)
    withYDoc(context, (y) => {
      for (const nodeId of removedIds) {
        deleteNode(y, nodeId)
      }
      for (const edge of removedEdges) {
        deleteEdge(y, edge.id)
      }
      for (const node of touchedNextNodes) {
        updateNode(y, node)
      }
      for (const node of nextChangedFrameNodes) {
        updateNode(y, node)
        writeNodeFrame(y, node)
      }
    })
    return [...removedIds]
  },

  setNodeFrame(context: WorkflowYjsCommandContext, input: CanvasNodeFramePatch): void {
    workflowYjsCommands.commitNodeFrames(context, [input])
  },

  updateNodeById(context: WorkflowYjsCommandContext, nodeId: string, update: (node: WorkflowCanvasNode) => WorkflowCanvasNode | undefined): void {
    const node = currentCommandNodes(context).find((candidate) => candidate.id === nodeId)
    if (!node) {
      return
    }
    const next = update(structuredClone(node))
    if (!next) {
      return
    }
    withYDoc(context, (y) => updateNode(y, next))
  },

  addSlotItem(context: WorkflowYjsCommandContext, nodeId: string, item: NodeMediaSlotItem): void {
    workflowYjsCommands.updateNodeById(context, nodeId, (node) => {
      return addSlotItemToNode(node, item)
    })
  },

  setVideoInputMode(context: WorkflowYjsCommandContext, nodeId: string, mode: VideoInput['mode']): void {
    workflowYjsCommands.updateNodeById(context, nodeId, node => {
      if (!isVideoGenerationNode(node) || !changeVideoInputMode(node, mode)) return undefined
      return node
    })
  },

  setVideoFrame(context: WorkflowYjsCommandContext, nodeId: string, slot: 'firstFrame' | 'lastFrame', itemId: string): void {
    workflowYjsCommands.updateNodeById(context, nodeId, node => {
      if (!isVideoGenerationNode(node) || !bindVideoFrame(node, slot, itemId)) return undefined
      return node
    })
  },

  removeSlotItem(context: WorkflowYjsCommandContext, nodeId: string, slot: MediaSlotName, slotItemId: string): void {
    const { edges, nodes } = currentCommandSnapshot(context)
    const removedEdgeIds = edges
      .filter((edge) => edge.data.connection?.targetSlotItemId === slotItemId)
      .map((edge) => edge.id)
    const currentNode = nodes.find((node) => node.id === nodeId)
    if (!currentNode) {
      return
    }
    const nextNode = removeSlotItemFromNode(structuredClone(currentNode), slot, slotItemId)
    if (!nextNode) {
      return
    }
    withYDoc(context, (y) => {
      updateNode(y, nextNode)
      for (const edgeId of removedEdgeIds) {
        deleteEdge(y, edgeId)
      }
    })
  },

  reorderSlotItem(context: WorkflowYjsCommandContext, nodeId: string, slot: MediaSlotName, slotItemId: string, direction: -1 | 1): void {
    workflowYjsCommands.updateNodeById(context, nodeId, (node) => {
      return reorderSlotItemInNode(node, slot, slotItemId, direction)
    })
  },

  reorderSlotItems(context: WorkflowYjsCommandContext, nodeId: string, slot: MediaSlotName, orderedIds: readonly string[]): void {
    workflowYjsCommands.updateNodeById(context, nodeId, (node) => {
      return reorderSlotItemsInNode(node, slot, orderedIds)
    })
  },

  replaceSlotItemMediaObject(context: WorkflowYjsCommandContext, nodeId: string, slot: MediaSlotName, slotItemId: string, mediaObjectId: string): void {
    const { nodes, edges } = currentCommandSnapshot(context)
    const currentNode = nodes.find((node) => node.id === nodeId)
    if (!currentNode) {
      return
    }
    const nextNode = replaceSlotItemWithMediaObject(structuredClone(currentNode), slot, slotItemId, mediaObjectId)
    if (!nextNode) {
      return
    }
    const removedEdgeIds = edges
      .filter((edge) => edge.data.connection?.targetSlotItemId === slotItemId)
      .map((edge) => edge.id)
    withYDoc(context, (y) => {
      updateNode(y, nextNode)
      for (const edgeId of removedEdgeIds) {
        deleteEdge(y, edgeId)
      }
    })
  },

  /**
   * Choosing an output from the history also brings back the prompt it was made with, in the
   * same update (one Ctrl+Z step): the node then reads as that generation did, instead of
   * showing an older picture under a newer prompt.
   */
  setNodeMediaView(context: WorkflowYjsCommandContext, nodeId: string, mediaView: NodeMediaViewState | undefined, prompt?: string): void {
    workflowYjsCommands.updateNodeById(context, nodeId, (node) => {
      const next = setMediaViewOnNode(node, mediaView)
      if (next && isMediaGenerationNode(next) && prompt && next.data.config.task && next.data.config.task.prompt !== prompt) {
        // Like a hand edit, a restored prompt is no longer the plan's.
        const { planItemRef: _planItemRef, ...config } = next.data.config
        next.data.config = { ...config, task: { ...next.data.config.task, prompt } }
      }
      return next
    })
  },

  updateSlotItem(context: WorkflowYjsCommandContext, nodeId: string, item: NodeMediaSlotItem): void {
    workflowYjsCommands.updateNodeById(context, nodeId, (node) => {
      return updateSlotItemInNode(node, item)
    })
  },

  setNodeTaskConfig(context: WorkflowYjsCommandContext, nodeId: string, task: TaskDraftConfig): void {
    workflowYjsCommands.updateNodeById(context, nodeId, (node) => {
      if (!isMediaGenerationNode(node)) {
        return undefined
      }
      const { planItemRef: _planItemRef, ...config } = node.data.config
      node.data.config = { ...config, task }
      return node
    })
  },

  /** One assistant acceptance = one collaborative update and one Ctrl+Z step. */
  applyNodeFormPatch(
    context: WorkflowYjsCommandContext,
    nodeId: string,
    task: TaskDraftConfig,
    mediaSlots: NodeMediaSlots,
  ): void {
    const { nodes: currentNodes, edges } = currentCommandSnapshot(context)
    const current = currentNodes.find((candidate) => candidate.id === nodeId)
    if (!current || !isMediaGenerationNode(current)) return
    const next = structuredClone(current)
    const { planItemRef: _planItemRef, ...config } = next.data.config
    next.data.config = { ...config, task }
    if (next.data.nodeType === 'video_generation' && next.data.config.videoInput) {
      const merged = mergeVideoInputEdits(current.data.mediaSlots ?? {}, next.data.config.videoInput,
        effectiveNodeMediaSlots(current.data, mediaCapabilitiesForTask(current.data.config.task)), mediaSlots)
      next.data.mediaSlots = merged.mediaSlots
      next.data.config.videoInput = merged.videoInput
    } else next.data.mediaSlots = structuredClone(mediaSlots)
    const removedEdgeIds = edges
      .filter((edge) => {
        const itemId = edge.data.connection?.targetSlotItemId
        if (edge.target !== nodeId || itemId === undefined) return false
        const item = storedMediaItem(next.data.mediaSlots ?? {}, itemId)
        if (item?.source.type === 'node_output') return item.source.nodeId !== edge.source
        const source = currentNodes.find(node => node.id === edge.source)
        return !(item?.source.type === 'media_object' && source?.data.nodeType === 'local_upload' && source.data.config.mediaObjectId === item.source.mediaObjectId)
      })
      .map((edge) => edge.id)
    withYDoc(context, (y) => {
      updateNode(y, next)
      for (const edgeId of removedEdgeIds) deleteEdge(y, edgeId)
    })
  },

  setNodeTaskPrompt(context: WorkflowYjsCommandContext, nodeId: string, prompt: string): void {
    const node = context.nodes.find((candidate) => candidate.id === nodeId)
    if (!node || !isMediaGenerationNode(node)) {
      return
    }
    if (!node.data.config.task) {
      return
    }
    withYDoc(context, (y) => {
      writeWorkflowNodeTaskPrompt(y.nodes, nodeId, prompt)
    }, { discrete: false })
  },

  setLocalUploadMedia(context: WorkflowYjsCommandContext, nodeId: string, media: LocalUploadNodeConfig): void {
    const source = context.nodes.find((node) => node.id === nodeId)
    if (source?.data.nodeType !== 'local_upload' || !media.mediaObjectId) {
      return
    }
    const changed = source.data.config.mediaObjectId !== media.mediaObjectId
    const outgoing = context.edges.filter(edge => edge.source === nodeId)
    if (source.data.config.kind && source.data.config.kind !== media.kind && outgoing.length) return
    const nextSource = structuredClone(source)
    nextSource.data.config = media
    const targetUpdates = new Map<string, WorkflowCanvasNode>()
    for (const edge of changed ? outgoing : []) {
      if (edge.source !== nodeId || !edge.data.connection) {
        continue
      }
      const currentTarget = targetUpdates.get(edge.target) ?? context.nodes.find((node) => node.id === edge.target)
      if (!currentTarget || !isMediaGenerationNode(currentTarget)) {
        continue
      }
      const target = structuredClone(currentTarget)
      const slot = edge.data.connection.targetSlot
      target.data.mediaSlots = {
        ...(target.data.mediaSlots ?? {}),
        [slot]: (target.data.mediaSlots?.[slot] ?? []).map((item) =>
          item.id === edge.data.connection?.targetSlotItemId && item.source.type === 'media_object'
            ? { ...item, source: { mediaObjectId: media.mediaObjectId!, type: 'media_object' as const } }
            : item,
        ),
      }
      targetUpdates.set(target.id, target)
    }
    withYDoc(context, (y) => {
      updateNode(y, nextSource)
      for (const target of targetUpdates.values()) {
        updateNode(y, target)
      }
    })
  },

  setNodeText(context: WorkflowYjsCommandContext, nodeId: string, text: string): void {
    const node = context.nodes.find((candidate) => candidate.id === nodeId)
    if (!node || node.data.nodeType !== 'text') {
      return
    }
    withYDoc(context, (y) => {
      writeWorkflowTextNodeText(y.nodes, nodeId, text)
    }, { discrete: false })
  },
}

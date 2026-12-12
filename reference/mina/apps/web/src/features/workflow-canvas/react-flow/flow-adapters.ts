import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { Position } from '@xyflow/react'

import type {
  FlowGroupFlowNode,
  ImageGenerationFlowNode,
  LocalUploadFlowNode,
  NodeGroupFlowNode,
  DocumentRefFlowNode,
  TextFlowNode,
  VideoGenerationFlowNode,
  WorkflowFlowEdge,
  WorkflowFlowNode,
} from '../domain/flow-types'
import { mediaNodeAspectFromDimensions, mediaNodeAspectFromTask } from '../domain/media-node-aspect'
import { WORKFLOW_HANDLE_GEOMETRY } from '../workflow-canvas-geometry'

const flowNodeDimensions = (node: WorkflowCanvasNode) => {
  if (node.data.nodeType === 'image_generation') {
    const frame = mediaNodeAspectFromTask(node.data.config.task)
    return { height: frame.height, width: frame.width }
  }
  if (node.data.nodeType === 'video_generation') {
    const frame = mediaNodeAspectFromTask(node.data.config.task)
    return { height: frame.height, width: frame.width }
  }
  if (node.data.nodeType === 'local_upload') {
    const frame = mediaNodeAspectFromDimensions(node.data.config.width, node.data.config.height)
    return { height: frame.height, width: frame.width }
  }
  if (node.data.nodeType === 'document_ref') {
    return { height: 180, width: 420 }
  }
  return {
    ...(node.width !== undefined ? { width: node.width } : {}),
    ...(node.height !== undefined ? { height: node.height } : {}),
  }
}

const flowNodeFrame = (node: WorkflowCanvasNode) => {
  const isGroupNode = node.data.nodeType === 'flow_group' || node.data.nodeType === 'node_group'
  const protectedStructure = node.data.nodeType === 'document_ref' ||
    (node.data.nodeType === 'node_group' && Boolean(node.data.config.section))
  const dimensions = flowNodeDimensions(node)
  const mediaFrame = node.data.nodeType === 'image_generation' || node.data.nodeType === 'video_generation'
    ? mediaNodeAspectFromTask(node.data.config.task) : undefined
  const anchorSize = WORKFLOW_HANDLE_GEOMETRY.anchorSize
  const handleY = mediaFrame ? mediaFrame.width / mediaFrame.numericRatio / 2 - anchorSize / 2 : 0
  return {
    deletable: !protectedStructure,
    id: node.id,
    position: node.position,
    ...(node.parentId ? { parentId: node.parentId } : {}),
    // 由渲染层扩容并约束子节点，避免 React Flow 提前裁切拖动坐标。
    ...(isGroupNode ? { dragHandle: '.workflow-group-drag-handle' } : {}),
    zIndex: isGroupNode ? 0 : 2,
    ...dimensions,
    // Media frames and handle anchors are deterministic. Supplying their
    // geometry lets React Flow cull offscreen nodes before their first mount,
    // rather than mounting every preview just to discover these same bounds.
    ...(mediaFrame ? { handles: [
      { id: 'target', type: 'target' as const, position: Position.Left,
        x: -anchorSize / 2, y: handleY, width: anchorSize, height: anchorSize },
      { id: 'source', type: 'source' as const, position: Position.Right,
        x: mediaFrame.width - anchorSize / 2, y: handleY, width: anchorSize, height: anchorSize },
    ] } : {}),
  }
}

export const toFlowNode = (node: WorkflowCanvasNode): WorkflowFlowNode => {
  if (node.data.nodeType === 'image_generation') {
    return {
      ...flowNodeFrame(node),
      type: 'image_generation',
      data: {
        aspectRatio: mediaNodeAspectFromTask(node.data.config.task).cssRatio,
        mediaView: node.data.mediaView,
        nodeId: node.id,
        nodeType: 'image_generation',
        assetVariant: Boolean(node.data.config.planItemRef?.identityKey.startsWith('asset_variant:')),
        title: node.data.title,
      },
    } satisfies ImageGenerationFlowNode
  }
  if (node.data.nodeType === 'video_generation') {
    return {
      ...flowNodeFrame(node),
      type: 'video_generation',
      data: {
        aspectRatio: mediaNodeAspectFromTask(node.data.config.task).cssRatio,
        mediaView: node.data.mediaView,
        nodeId: node.id,
        nodeType: 'video_generation',
        ...(node.data.config.origin?.kind === 'shot' ? { shotVideo: true } : {}),
        title: node.data.title,
      },
    } satisfies VideoGenerationFlowNode
  }
  if (node.data.nodeType === 'local_upload') {
    const frame = mediaNodeAspectFromDimensions(node.data.config.width, node.data.config.height)
    return {
      ...flowNodeFrame(node),
      type: 'local_upload',
      data: {
        aspectRatio: frame.cssRatio,
        media: node.data.config,
        nodeId: node.id,
        nodeType: 'local_upload',
        title: node.data.title,
      },
    } satisfies LocalUploadFlowNode
  }
  if (node.data.nodeType === 'flow_group') {
    return {
      ...flowNodeFrame(node),
      type: 'flow_group',
      data: {
        nodeId: node.id,
        nodeType: 'flow_group',
        ...(node.data.config.origin?.kind === 'shot' ? { shotGroup: true } : {}),
        title: node.data.title,
      },
    } satisfies FlowGroupFlowNode
  }
  if (node.data.nodeType === 'node_group') {
    return {
      ...flowNodeFrame(node),
      type: 'node_group',
      data: {
        nodeId: node.id,
        nodeType: 'node_group',
        ...(node.data.config.section ? { section: node.data.config.section } : {}),
        title: node.data.title,
      },
    } satisfies NodeGroupFlowNode
  }
  if (node.data.nodeType === 'document_ref') {
    return {
      ...flowNodeFrame(node),
      type: 'document_ref',
      data: {
        documentId: node.data.config.documentId,
        docType: node.data.config.docType,
        nodeId: node.id,
        nodeType: 'document_ref',
        title: node.data.title,
        version: node.data.config.version,
      },
    } satisfies DocumentRefFlowNode
  }
  return {
    ...flowNodeFrame(node),
    type: 'text',
    data: {
      nodeId: node.id,
      nodeType: 'text',
      textPreview: node.data.config.text,
      title: node.data.title,
    },
  } satisfies TextFlowNode
}

export const toFlowEdge = (edge: WorkflowCanvasEdge): WorkflowFlowEdge => ({
  id: edge.id,
  type: 'media',
  source: edge.source,
  target: edge.target,
  sourceHandle: edge.sourceHandle ?? null,
  targetHandle: edge.targetHandle ?? null,
  data: edge.data,
  zIndex: 1,
})

export const fromFlowEdge = (
  edge: WorkflowFlowEdge,
  existing: WorkflowCanvasEdge,
): WorkflowCanvasEdge => ({
  ...existing,
  source: edge.source,
  target: edge.target,
  ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
  ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}),
})

export const fromFlowNodeFrame = (
  node: WorkflowFlowNode,
  existing: WorkflowCanvasNode,
): WorkflowCanvasNode => {
  const { extent: _extent, parentId: _parentId, ...base } = existing
  return {
    ...base,
    position: node.position,
    ...(node.parentId ? { parentId: node.parentId, extent: 'parent' as const } : {}),
    ...((existing.type === 'flow_group' || existing.type === 'node_group' || existing.type === 'text' || existing.type === 'local_upload' || existing.type === 'document_ref') &&
    node.measured?.width
      ? { width: node.measured.width }
      : existing.width !== undefined
        ? { width: existing.width }
        : {}),
    ...((existing.type === 'flow_group' || existing.type === 'node_group' || existing.type === 'text' || existing.type === 'local_upload' || existing.type === 'document_ref') &&
    node.measured?.height
      ? { height: node.measured.height }
      : existing.height !== undefined
        ? { height: existing.height }
        : {}),
  }
}

export const hasPersistedNodeFrameChanged = (
  left: WorkflowCanvasNode,
  right: WorkflowCanvasNode,
): boolean =>
  left.position.x !== right.position.x ||
  left.position.y !== right.position.y ||
  left.parentId !== right.parentId ||
  left.extent !== right.extent ||
  left.width !== right.width ||
  left.height !== right.height

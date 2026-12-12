import type { ComponentType } from 'react'
import type { Edge, EdgeProps, Node, NodeProps } from '@xyflow/react'
import type {
  CanvasSection,
  LocalUploadNodeConfig,
  NodeMediaViewState,
  WorkflowCanvasEdge,
} from '@mina/contracts/modules/canvas'
import type { StoryDocumentType } from '@mina/contracts/modules/series/story-document'

interface WorkflowFlowEdgeData extends Record<string, unknown> {
  connection?: WorkflowCanvasEdge['data']['connection'] | undefined
}

type WorkflowFlowNodeDataBase = {
  nodeId: string
  title: string
}

export type ImageGenerationFlowNodeData = WorkflowFlowNodeDataBase & {
  assetVariant?: boolean
  aspectRatio: string
  mediaView?: NodeMediaViewState | undefined
  nodeType: 'image_generation'
}

export type VideoGenerationFlowNodeData = WorkflowFlowNodeDataBase & {
  aspectRatio: string
  /** The video of a storyboard shot: it never joins an episode's asset section. */
  shotVideo?: boolean
  mediaView?: NodeMediaViewState | undefined
  nodeType: 'video_generation'
}

export type TextFlowNodeData = WorkflowFlowNodeDataBase & {
  nodeType: 'text'
  textPreview: string
}

export type LocalUploadFlowNodeData = WorkflowFlowNodeDataBase & {
  aspectRatio: string
  media: LocalUploadNodeConfig
  nodeType: 'local_upload'
}

export type FlowGroupFlowNodeData = WorkflowFlowNodeDataBase & {
  nodeType: 'flow_group'
  /** The group framing a storyboard shot: it never joins an episode's asset section. */
  shotGroup?: boolean
}

export type NodeGroupFlowNodeData = WorkflowFlowNodeDataBase & {
  nodeType: 'node_group'
  section?: CanvasSection
}

export type DocumentRefFlowNodeData = WorkflowFlowNodeDataBase & {
  nodeType: 'document_ref'
  documentId: string
  docType: StoryDocumentType
  version: number
}

export type WorkflowFlowNodeData =
  | ImageGenerationFlowNodeData
  | VideoGenerationFlowNodeData
  | LocalUploadFlowNodeData
  | TextFlowNodeData
  | FlowGroupFlowNodeData
  | NodeGroupFlowNodeData
  | DocumentRefFlowNodeData

export type ImageGenerationFlowNode = Node<ImageGenerationFlowNodeData, 'image_generation'>

export type VideoGenerationFlowNode = Node<VideoGenerationFlowNodeData, 'video_generation'>

export type TextFlowNode = Node<TextFlowNodeData, 'text'>

export type LocalUploadFlowNode = Node<LocalUploadFlowNodeData, 'local_upload'>

export type FlowGroupFlowNode = Node<FlowGroupFlowNodeData, 'flow_group'>

export type NodeGroupFlowNode = Node<NodeGroupFlowNodeData, 'node_group'>
export type DocumentRefFlowNode = Node<DocumentRefFlowNodeData, 'document_ref'>

export type WorkflowFlowNode =
  | ImageGenerationFlowNode
  | VideoGenerationFlowNode
  | LocalUploadFlowNode
  | TextFlowNode
  | FlowGroupFlowNode
  | NodeGroupFlowNode
  | DocumentRefFlowNode

export type WorkflowFlowEdge = Edge<WorkflowFlowEdgeData, 'media'>

export type WorkflowFlowNodeComponent<TNode extends WorkflowFlowNode> = ComponentType<NodeProps<TNode>>

export type WorkflowFlowNodeTypes = {
  flow_group: WorkflowFlowNodeComponent<FlowGroupFlowNode>
  image_generation: WorkflowFlowNodeComponent<ImageGenerationFlowNode>
  local_upload: WorkflowFlowNodeComponent<LocalUploadFlowNode>
  node_group: WorkflowFlowNodeComponent<NodeGroupFlowNode>
  text: WorkflowFlowNodeComponent<TextFlowNode>
  video_generation: WorkflowFlowNodeComponent<VideoGenerationFlowNode>
  document_ref: WorkflowFlowNodeComponent<DocumentRefFlowNode>
}

export type WorkflowFlowEdgeTypes = {
  media: ComponentType<EdgeProps<WorkflowFlowEdge>>
}

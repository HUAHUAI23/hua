import type { StateCreator } from 'zustand'
import type {
  CanvasSection,
  LocalUploadNodeConfig,
  NodeMediaViewState,
  WorkflowCanvasEdge,
  WorkflowCanvasNode,
  WorkflowNodeType,
} from '@mina/contracts/modules/canvas'
import type { WorkflowGroupNodeType } from '@mina/contracts/modules/canvas/group-conversion'
import type { MediaSlotName, NodeMediaSlotItem, NodeMediaSlots, VideoInput } from '@mina/contracts/modules/media'
import type { ShotRef } from '@mina/contracts/modules/series/episode'
import type { ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'
import type { XYPosition } from '@xyflow/react'
import type { PlanShotBinding, PlanSubgraphUpsertReport } from '../sync/yjs/workflow-yjs-commands'

export interface CanvasNodeFramePatch {
  height?: number | undefined
  nodeId: string
  parentId?: string | undefined
  position?: XYPosition | undefined
  width?: number | undefined
}

export interface AddNodeOptions {
  parentId?: string | undefined
  position?: XYPosition | undefined
}

export interface AddNodesToGroupOptions {
  absolutePositionsByNodeId?: Record<string, XYPosition> | undefined
}

export interface AddConnectedMediaGenerationNodeInput {
  videoInputMode?: VideoInput['mode'] | undefined
  nodeType: Extract<WorkflowNodeType, 'image_generation' | 'video_generation'>
  position: XYPosition
  sourceHandle?: string | undefined
  sourceId: string
  task: TaskDraftConfig
}

export interface MediaConnectionInput {
  sourceHandle?: string | undefined
  sourceId: string
  targetHandle?: string | undefined
  targetId: string
}

export interface CanvasGraphState {
  edges: WorkflowCanvasEdge[]
  name: string
  nodeIndexById: Record<string, number>
  nodes: WorkflowCanvasNode[]
  /** Storyboard shot → video node bindings, projected from the collaborative document. */
  shotBindings: ShotBindings
  workflowId: string
}

export interface CanvasGraphActions {
  syncStoryboardOrder(input: { documentId: string; shots: readonly { shotId: string; title: string }[] }): void
  /** Returns the shot's bound video, creating and binding one when it has none. */
  ensureShotVideoNode(input: { parentId: string; shotRef: ShotRef; task: TaskDraftConfig; title: string }): string
  /** Makes an existing video node the shot's video; the previous one stays on the canvas, unbound. */
  bindShotVideoNode(shotRef: ShotRef, nodeId: string): void
  addConnectedMediaGenerationNode(input: AddConnectedMediaGenerationNodeInput): string | undefined
  addMediaConnection(input: MediaConnectionInput): void
  addMediaGenerationNode(input: {
    videoInput?: VideoInput | undefined
    videoInputMode?: VideoInput['mode'] | undefined
    mediaSlots?: NodeMediaSlots | undefined
    nodeType: Extract<WorkflowNodeType, 'image_generation' | 'video_generation'>
    parentId?: string | undefined
    position?: XYPosition | undefined
    task: TaskDraftConfig
    title?: string | undefined
  }): string
  addNode(type: WorkflowNodeType, task?: TaskDraftConfig | undefined, options?: AddNodeOptions | undefined): string
  addNodesToGroup(groupNodeId: string, nodeIds: readonly string[], options?: AddNodesToGroupOptions | undefined): string[]
  insertPlanSubgraph(input: {
    completeItemIdentityKeys?: readonly string[]
    autoProjection?: {
      key: string
      planCreatedAt: string
    } | undefined
    edges: readonly WorkflowCanvasEdge[]
    nodes: readonly WorkflowCanvasNode[]
    sectionNode?: WorkflowCanvasNode | undefined
    shotBindings?: readonly PlanShotBinding[] | undefined
  }): PlanSubgraphUpsertReport
  ensureSectionGroup(section: CanvasSection, title: string): string
  reflowSectionGroup(sectionNodeId: string): void
  upsertDocumentRefNode(node: WorkflowCanvasNode): string
  updateNodeById(nodeId: string, update: (node: WorkflowCanvasNode) => WorkflowCanvasNode | undefined): void
  commitNodeFrames(input: readonly CanvasNodeFramePatch[]): void
  convertGroupNodeType(nodeId: string, targetType: WorkflowGroupNodeType): void
  detachGraphNodes(nodeIds: readonly string[]): void
  fitGroupNodeToChildren(nodeId: string): void
  groupGraphNodes(nodeIds: readonly string[], groupType: WorkflowGroupNodeType): string | undefined
  redo(): void
  removeGraphEdges(edgeIds: readonly string[]): void
  removeGraphNodes(nodeIds: readonly string[]): string[]
  ungroupGraphNode(nodeId: string): void
  setNodeFrame(input: CanvasNodeFramePatch): void
  undo(): void
}

export interface CanvasDraftState {
  version: number
  yjsConnectionStatus: 'connected' | 'connecting' | 'disconnected' | 'synced'
}

export interface CanvasDraftActions {
  setYjsConnectionStatus(status: CanvasDraftState['yjsConnectionStatus']): void
}

export interface CanvasHydrationActions {
  applyRemoteSnapshot(input: {
    allowEmpty?: boolean | undefined
    edges: WorkflowCanvasEdge[]
    nodes: WorkflowCanvasNode[]
    shotBindings?: ShotBindings | undefined
    source?: 'server' | 'yjs' | undefined
    version?: number | undefined
    workflowId: string
  }): void
  hydrateFromServer(input: {
    edges: WorkflowCanvasEdge[]
    name: string
    nodes: WorkflowCanvasNode[]
    shotBindings?: ShotBindings | undefined
    version: number
    workflowId: string
  }): void
}

export interface CanvasHydrationState {
  hydratedWorkflowId: string | undefined
}

export interface CanvasMediaSlotActions {
  setVideoInputMode(nodeId: string, mode: VideoInput['mode']): void
  setVideoFrame(nodeId: string, slot: 'firstFrame' | 'lastFrame', itemId: string): void
  addSlotItem(nodeId: string, item: NodeMediaSlotItem): void
  removeSlotItem(nodeId: string, slot: MediaSlotName, slotItemId: string): void
  reorderSlotItem(nodeId: string, slot: MediaSlotName, slotItemId: string, direction: -1 | 1): void
  reorderSlotItems(nodeId: string, slot: MediaSlotName, orderedIds: readonly string[]): void
  replaceSlotItemMediaObject(nodeId: string, slot: MediaSlotName, slotItemId: string, mediaObjectId: string): void
  /** `prompt`: the prompt the chosen output was generated with; the node takes it along with the choice. */
  setNodeMediaView(nodeId: string, mediaView: NodeMediaViewState | undefined, prompt?: string): void
  updateSlotItem(nodeId: string, item: NodeMediaSlotItem): void
}

export interface CanvasRemoteState {}

export interface CanvasRemoteActions {}

export interface CanvasTaskConfigActions {
  applyNodeFormPatch(nodeId: string, task: TaskDraftConfig, mediaSlots: NodeMediaSlots): void
  setNodeTaskConfig(nodeId: string, task: TaskDraftConfig): void
  setNodeTaskPrompt(nodeId: string, prompt: string): void
  setLocalUploadMedia(nodeId: string, media: LocalUploadNodeConfig): void
  setNodeText(nodeId: string, text: string): void
}

export type CanvasStore = CanvasGraphState &
  CanvasGraphActions &
  CanvasDraftState &
  CanvasDraftActions &
  CanvasHydrationState &
  CanvasHydrationActions &
  CanvasMediaSlotActions &
  CanvasRemoteState &
  CanvasRemoteActions &
  CanvasTaskConfigActions

export type CanvasSliceCreator<TSlice> = StateCreator<CanvasStore, [], [], TSlice>

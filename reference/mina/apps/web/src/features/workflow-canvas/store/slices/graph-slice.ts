import { workflowYjsCommands, type WorkflowYjsCommandContext } from '../../sync/yjs/workflow-yjs-commands'
import { workflowUndoCommands } from '../../sync/yjs/workflow-undo-commands'
import { useCanvasUiStore } from '../canvas-ui-store'
import type {
  CanvasGraphActions,
  CanvasGraphState,
  CanvasSliceCreator,
} from '../store-types'

export const initialGraphState: CanvasGraphState = {
  edges: [],
  name: '',
  nodeIndexById: {},
  nodes: [],
  shotBindings: {},
  workflowId: '',
}

export const createGraphSlice: CanvasSliceCreator<
  CanvasGraphState & CanvasGraphActions
> = (_set, get) => {
  const context = (): WorkflowYjsCommandContext => {
    const { edges, nodes, shotBindings, workflowId } = get()
    return { edges, nodes, shotBindings, workflowId, focusedSectionNodeId: useCanvasUiStore.getState().focusedSectionNodeId }
  }
  return {
    ...initialGraphState,
    addConnectedMediaGenerationNode: (input) => workflowYjsCommands.addConnectedMediaGenerationNode(context(), input),
    addMediaConnection: (input) => workflowYjsCommands.addMediaConnection(context(), input),
    addMediaGenerationNode: (input) => workflowYjsCommands.addMediaGenerationNode(context(), input),
    ensureShotVideoNode: (input) => workflowYjsCommands.ensureShotVideoNode(context(), input),
    bindShotVideoNode: (shotRef, nodeId) => workflowYjsCommands.bindShotVideoNode(context(), shotRef, nodeId),
    syncStoryboardOrder: (input) => workflowYjsCommands.syncStoryboardOrder(context(), input),
    addNode: (type, task, options) => workflowYjsCommands.addNode(context(), type, task, options),
    addNodesToGroup: (groupNodeId, nodeIds, options) => workflowYjsCommands.addNodesToGroup(context(), groupNodeId, nodeIds, options),
    insertPlanSubgraph: (input) => workflowYjsCommands.insertPlanSubgraph(context(), input),
    ensureSectionGroup: (section, title) => workflowYjsCommands.ensureSectionGroup(context(), section, title),
    reflowSectionGroup: (sectionNodeId) => workflowYjsCommands.reflowSectionGroup(context(), sectionNodeId),
    upsertDocumentRefNode: (node) => workflowYjsCommands.upsertDocumentRefNode(context(), node),
    updateNodeById: (nodeId, update) => workflowYjsCommands.updateNodeById(context(), nodeId, update),
    commitNodeFrames: (frames) => workflowYjsCommands.commitNodeFrames(context(), frames),
    convertGroupNodeType: (nodeId, targetType) => workflowYjsCommands.convertGroupNodeType(context(), nodeId, targetType),
    detachGraphNodes: (nodeIds) => workflowYjsCommands.detachGraphNodes(context(), nodeIds),
    fitGroupNodeToChildren: (nodeId) => workflowYjsCommands.fitGroupNodeToChildren(context(), nodeId),
    groupGraphNodes: (nodeIds, groupType) => workflowYjsCommands.groupGraphNodes(context(), nodeIds, groupType),
    redo: () => workflowUndoCommands.redo(get().workflowId),
    removeGraphEdges: (edgeIds) => workflowYjsCommands.removeGraphEdges(context(), edgeIds),
    removeGraphNodes: (nodeIds) => workflowYjsCommands.removeGraphNodes(context(), nodeIds),
    ungroupGraphNode: (nodeId) => workflowYjsCommands.ungroupGraphNode(context(), nodeId),
    setNodeFrame: (input) => workflowYjsCommands.setNodeFrame(context(), input),
    undo: () => workflowUndoCommands.undo(get().workflowId),
  }
}

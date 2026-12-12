// 使用真实画布拖动处理器与本地 Yjs 文档验证交互，无需外部 API。
import { createRoot } from 'react-dom/client'
import { ReactFlow, ReactFlowProvider, useReactFlow, type NodeProps } from '@xyflow/react'
import { I18nProvider } from '../../app/i18n-provider'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { WorkflowFlowNode } from '../../features/workflow-canvas/domain/flow-types'
import { createWorkflowCanvasNode } from '../../features/workflow-canvas/domain/canvas-node-types'
import { createSectionGroupNode } from '../../features/workflow-canvas/domain/canvas-sections'
import { useCanvasStore } from '../../features/workflow-canvas/store/canvas-store'
import { useCanvasUiStore } from '../../features/workflow-canvas/store/canvas-ui-store'
import { useFlowRenderStore } from '../../features/workflow-canvas/render/flow-render-store'
import { useWorkflowFlowHandlers } from '../../features/workflow-canvas/react-flow/use-workflow-flow-handlers'
import { createWorkflowYDoc, importWorkflowSnapshotToYjs } from '../../features/workflow-canvas/sync/yjs/yjs-document'
import { exportWorkflowYjsSnapshot } from '../../features/workflow-canvas/sync/yjs/yjs-snapshot'
import { registerWorkflowYjsRuntime } from '../../features/workflow-canvas/sync/yjs/workflow-yjs-store'
import '@xyflow/react/dist/style.css'

const workflowId = 'canvas-interaction-harness'
const section = { ...createSectionGroupNode({ episodeId: 'ep', kind: 'episode_shots' }, 'Section', 0),
  id: 'section', position: { x: 200, y: 180 }, width: 660, height: 470 }
const initialNodes: WorkflowCanvasNode[] = [
  section,
  { ...createWorkflowCanvasNode('flow_group', 0), id: 'flow', parentId: 'section', extent: 'parent', position: { x: 40, y: 70 }, width: 550, height: 350 },
  { ...createWorkflowCanvasNode('text', 0), id: 'dragged', parentId: 'flow', extent: 'parent', position: { x: 40, y: 70 }, width: 120, height: 80 },
  { ...createWorkflowCanvasNode('text', 0), id: 'sibling', parentId: 'flow', extent: 'parent', position: { x: 310, y: 150 }, width: 120, height: 80 },
  { ...createWorkflowCanvasNode('text', 0), id: 'section-child', parentId: 'section', extent: 'parent', position: { x: 40, y: 350 }, width: 120, height: 80 },
]
const y = createWorkflowYDoc()
importWorkflowSnapshotToYjs(y, { nodes: initialNodes, edges: [] })
registerWorkflowYjsRuntime(workflowId, y, { nodes: initialNodes, edges: [] })
useCanvasStore.getState().hydrateFromServer({ workflowId, nodes: initialNodes, edges: [], name: 'Canvas', version: 1 })
const sync = () => {
  const snapshot = exportWorkflowYjsSnapshot(y)
  useCanvasStore.getState().applyRemoteSnapshot({ ...snapshot, workflowId, allowEmpty: true })
  useFlowRenderStore.getState().hydrateFromDocument({ ...snapshot, focusedSectionNodeId: useCanvasUiStore.getState().focusedSectionNodeId })
}
y.ydoc.on('update', sync)
sync()

function TestNode({ id, type }: NodeProps<WorkflowFlowNode>) {
  const group = type === 'flow_group' || type === 'node_group'
  return <div style={{ width: '100%', height: '100%', boxSizing: 'border-box', border: '2px solid #667',
    background: group ? 'rgba(140,150,170,.08)' : '#dbeafe' }}>
    <div className={group ? 'workflow-group-drag-handle' : undefined} style={{ padding: 12 }}>{id}</div>
  </div>
}
const nodeTypes = { node_group: TestNode, flow_group: TestNode, text: TestNode }

function Harness() {
  const nodes = useFlowRenderStore((state) => state.flowNodes)
  const documentNodes = useCanvasStore((state) => state.nodes)
  const reactFlow = useReactFlow()
  const handlers = useWorkflowFlowHandlers((id) => reactFlow.getInternalNode(id)?.internals.positionAbsolute)
  return <>
    <div style={{ height: 40 }}>
      <button onClick={() => useCanvasStore.getState().undo()}>Undo</button>
      <button onClick={() => { useFlowRenderStore.getState().releaseLocalFrameNodeIds(useFlowRenderStore.getState().interaction.localFrameNodeIds); sync() }}>Reload projection</button>
      <button onClick={() => { useCanvasUiStore.getState().enterSectionFocus('section'); sync() }}>Focus section</button>
      <button onClick={() => useCanvasStore.getState().addNode('text', undefined, { position: { x: -10000, y: -10000 } })}>Insert outside</button>
      <button onClick={() => useCanvasStore.getState().insertPlanSubgraph({
        nodes: [{ ...createWorkflowCanvasNode('flow_group', 0), id: 'ai-flow', position: { x: 5000, y: 5000 } },
          { ...createWorkflowCanvasNode('text', 0), id: 'ai-child', parentId: 'ai-flow', extent: 'parent', position: { x: 32, y: 64 } }], edges: [],
      })}>Insert AI plan</button>
    </div>
    <div style={{ width: '100vw', height: 'calc(100vh - 40px)' }}>
      <ReactFlow nodes={nodes} edges={[]} nodeTypes={nodeTypes} onNodesChange={handlers.onNodesChange}
        onNodeDragStart={handlers.onNodeDragStart} onNodeDragStop={handlers.onNodeDragStop}
        autoPanOnNodeDrag={false} nodeDragThreshold={0} minZoom={1} maxZoom={1} />
    </div>
    <output id="document-state" hidden>{JSON.stringify(documentNodes)}</output>
    <output id="render-state" hidden>{JSON.stringify(nodes)}</output>
  </>
}
createRoot(document.getElementById('root')!).render(<I18nProvider><ReactFlowProvider><Harness /></ReactFlowProvider></I18nProvider>)

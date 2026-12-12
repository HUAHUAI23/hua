import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'

import { workflowKeys } from '../../workflow-canvas/api/workflow-keys'
import { getWorkflow } from '../../workflow-canvas/api/workflow-queries'
import { useCanvasStore } from '../../workflow-canvas/store/canvas-store'
import { useWorkflowYjsSync } from '../../workflow-canvas/sync/yjs/yjs-sync'

/**
 * The workspace's canvas, joined live while a shot is open, without drawing it. The shot's video
 * form is the canvas node's own form (same store, same Yjs document), so an edit here is the
 * same edit as one made on the canvas and reaches every collaborator at once.
 */
export function useShotCanvas(workflowId: string, enabled: boolean): { ready: boolean } {
  const workflow = useQuery({ enabled, queryFn: () => getWorkflow(workflowId), queryKey: workflowKeys.detail(workflowId) })
  const version = useCanvasStore(state => state.version)
  const hydratedWorkflowId = useCanvasStore(state => state.hydratedWorkflowId)
  const hydrateFromServer = useCanvasStore(state => state.hydrateFromServer)
  useWorkflowYjsSync(workflowId, enabled)
  useEffect(() => {
    const item = workflow.data?.item
    if (!enabled || !item) return
    if (hydratedWorkflowId !== item.id || item.version > version) {
      hydrateFromServer({ workflowId: item.id, version: item.version, name: item.name, nodes: item.nodes, edges: item.edges, shotBindings: item.shotBindings ?? {} })
    }
  }, [enabled, hydrateFromServer, hydratedWorkflowId, version, workflow.data])
  return { ready: enabled && hydratedWorkflowId === workflowId }
}

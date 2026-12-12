import { useCallback, useSyncExternalStore } from 'react'

import { useCanvasStore } from '../../store/canvas-store'
import {
  getWorkflowYjsRuntimeForWorkflow,
  subscribeWorkflowYjsRuntime,
} from './workflow-yjs-store'

/**
 * Whether *this* runtime's document has caught up with the server. The answer
 * is read off the registered runtime rather than the canvas store's connection
 * status, because that status is one global value that outlives the runtime it
 * described: leaving a canvas never resets it, so a page that mounts a fresh,
 * empty document still sees the previous page's `synced` and believes it may
 * write. Registration starts every runtime at `synced: false` and only its own
 * sync event clears it.
 */
const useWorkflowYjsRuntimeSynced = (workflowId: string | undefined): boolean => {
  const subscribe = useCallback(
    (onChange: () => void) => workflowId
      ? subscribeWorkflowYjsRuntime(workflowId, onChange)
      : () => undefined,
    [workflowId],
  )
  const getSnapshot = useCallback(
    () => Boolean(workflowId && getWorkflowYjsRuntimeForWorkflow(workflowId)?.synced),
    [workflowId],
  )
  return useSyncExternalStore(subscribe, getSnapshot, () => false)
}

/**
 * Whether this workflow's canvas can be written to: its Yjs runtime is
 * registered, its document has caught up with the server, *and* the store holds
 * the same workflow.
 *
 * All three matter. Writing before the runtime is registered throws; writing
 * before the document has synced is worse, because the client decides against
 * an empty graph — that is how an episode ends up with a second, empty section
 * group while the real one syncs in beside it. Surfaces that write on their own
 * schedule (section groups, document references, plan projection) wait on this
 * rather than guessing from query state.
 */
export const useWorkflowCanvasSynced = (workflowId: string | undefined): boolean => {
  const synced = useWorkflowYjsRuntimeSynced(workflowId)
  const hydratedWorkflowId = useCanvasStore((state) => state.hydratedWorkflowId)
  return synced && Boolean(workflowId) && hydratedWorkflowId === workflowId
}

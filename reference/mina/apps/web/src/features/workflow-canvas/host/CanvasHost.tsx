import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import '@xyflow/react/dist/style.css'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CollaborationRole } from '@mina/contracts/modules/collaboration'
import { summarizeWorkflowRun } from '@mina/contracts/modules/workflows'
import type {
  WorkflowRun,
  WorkflowRunSummary,
  WorkflowRunListResponse,
} from '@mina/contracts/modules/workflows'

import { useMessages } from '../../../app/i18n-provider'
import { taskKeys, workflowKeys } from '../api/workflow-keys'
import { createWorkflowRun, getWorkflow, listWorkflowRuns } from '../api/workflow-queries'
import { continuationRunOrder } from '../domain/continuation'
import { useFlowRenderStore } from '../render/flow-render-store'
import { useCanvasStore } from '../store/canvas-store'
import { useCanvasAssistantStore } from '../assistant/assistant-store'
import { useCanvasPermissionsStore } from '../store/canvas-permissions-store'
import { useCanvasUiStore } from '../store/canvas-ui-store'
import { useNodeRuntimeStore } from '../store/node-runtime-store'
import { useWorkflowEventStream, workflowRealtimeKey } from '../sync/use-workflow-event-stream'
import { relaxWhileRealtime, useRealtimeConnected } from '../../../lib/realtime-connectivity'
import { applyWorkflowRunSnapshots } from '../sync/apply-workflow-run-snapshots'
import { useWorkflowYjsSync } from '../sync/yjs/yjs-sync'
import { WorkflowCanvas } from '../components/WorkflowCanvas'
import { compileSelectionRunTargets } from '../domain/selection-run-targets'
import { newMembershipBlock } from '../domain/run-membership-block'
import { reportMembershipBlock } from '../../growth/domain/membership-recovery'

const runFailureMessage = (run: WorkflowRun, fallback: string): string | undefined => {
  if (run.error?.message) {
    return run.error.message
  }
  const failedNode = Object.values(run.nodeStates).find((state) => state.error?.message)
  if (failedNode?.error?.message) {
    return failedNode.error.message
  }
  return run.status === 'failed' ? fallback : undefined
}

/** Without a live event socket, active runs are polled at this cadence. */
const ACTIVE_RUN_POLL_MS = 1_200
/**
 * With one, events drive refreshes and polling only recovers a missed event. Each poll is a
 * snapshot-free summary, so a short safety net stays cheap.
 */
const ACTIVE_RUN_CALIBRATION_MS = 3_000

const loadingClassName = 'p-2.5 text-xs font-medium text-foreground-quaternary'
// Sized against its own box, never against its content: React Flow lays
// its children out absolutely, so a stage that shrink-wraps (a bare flex
// item, for one) collapses to zero and renders an empty canvas.
const stageClassName = 'relative h-full w-full min-w-0 overflow-hidden bg-canvas-background'

export interface CanvasHostChromeContext {
  viewerRole: CollaborationRole | undefined
  yjsConnectionStatus: ReturnType<typeof useCanvasStore.getState>['yjsConnectionStatus']
}

export interface CanvasHostProps {
  agentChatAnchorElement?: HTMLDivElement | null
  /** Set false when the host already shows a way into this thread. */
  agentChatLaunchers?: boolean
  agentChatThreadId?: string | undefined
  /** Page chrome rendered over the stage (header pill, badges, ...). */
  chrome?: (context: CanvasHostChromeContext) => ReactNode
  workflowId: string
}

/**
 * The canvas runtime, independent of any page chrome: server hydration
 * into the store, Yjs sync, the workflow event stream, run submission,
 * node runtime facts, permissions, and the React Flow surface. Both
 * the /canvas route and the series studio's episode canvas projection
 * mount this — one runtime, two shells. The store is a module
 * singleton, so at most one CanvasHost mounts at a time (routes are
 * mutually exclusive).
 */
export function CanvasHost({
  agentChatAnchorElement,
  agentChatLaunchers,
  agentChatThreadId,
  chrome,
  workflowId,
}: CanvasHostProps) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const [runError, setRunError] = useState<string>()
  const [submittingNodeIds, setSubmittingNodeIds] = useState<string[]>([])
  const workflowQuery = useQuery({
    queryFn: () => getWorkflow(workflowId),
    queryKey: workflowKeys.detail(workflowId),
  })
  // Run summaries (no canvas snapshot). `workflow.run.updated` events refetch this immediately;
  // the interval is only a safety net for a missed event while a run is active.
  const realtime = useRealtimeConnected(workflowRealtimeKey(workflowId))
  const runsQuery = useQuery({
    enabled: workflowQuery.isSuccess,
    queryFn: ({ signal }) => listWorkflowRuns(workflowId, { limit: 20 }, signal),
    queryKey: workflowKeys.runs(workflowId),
    refetchInterval: (query) => relaxWhileRealtime(query.state.data?.items.some(
      (run) => run.status === 'queued' || run.status === 'running',
    ) ? ACTIVE_RUN_POLL_MS : false, realtime, query.state.status === 'error', ACTIVE_RUN_CALIBRATION_MS),
  })
  const version = useCanvasStore((state) => state.version)
  const yjsConnectionStatus = useCanvasStore((state) => state.yjsConnectionStatus)
  const hydratedWorkflowId = useCanvasStore((state) => state.hydratedWorkflowId)
  const hydrateFromServer = useCanvasStore((state) => state.hydrateFromServer)
  const setNodeMediaView = useCanvasStore((state) => state.setNodeMediaView)
  useWorkflowYjsSync(workflowId)
  useWorkflowEventStream(workflowId)

  useEffect(() => {
    return () => {
      useCanvasUiStore.getState().resetCanvasSession()
      useFlowRenderStore.getState().resetFlowRender()
      // Facts are per canvas and are re-seeded from the workflow response on open. Keeping the
      // previous canvas's entries would let a node id shared across canvases show a foreign task.
      useNodeRuntimeStore.getState().reset()
    }
  }, [workflowId])

  useEffect(() => {
    const workflow = workflowQuery.data?.item
    if (!workflow) {
      return
    }
    if (!hydratedWorkflowId || hydratedWorkflowId !== workflow.id || workflow.version > version) {
      hydrateFromServer({
        workflowId: workflow.id,
        version: workflow.version,
        name: workflow.name,
        nodes: workflow.nodes,
        edges: workflow.edges,
        shotBindings: workflow.shotBindings ?? {},
      })
    }
  }, [hydrateFromServer, hydratedWorkflowId, version, workflowQuery.data])

  // Drive the canvas edit permission from the viewer's role. Defaults to
  // editable; viewers get a read-only canvas (write commands no-op + UI disabled).
  const viewerRole = workflowQuery.data?.viewerRole
  useEffect(() => {
    useCanvasPermissionsStore.getState().setPermissions({
      canEdit: viewerRole !== 'viewer',
      viewerRole,
    })
    return () => useCanvasPermissionsStore.getState().reset()
  }, [viewerRole])

  // Seed the ephemeral facts layer from the load-time runtime summary so a freshly opened canvas
  // can show each node's latest output before any live event arrives.
  const nodeRuntime = workflowQuery.data?.nodeRuntime
  useEffect(() => {
    if (nodeRuntime) {
      useNodeRuntimeStore.getState().mergeServerRuntime(nodeRuntime)
    }
  }, [nodeRuntime])

  const runs = runsQuery.data?.items
  const previousRunsRef = useRef<readonly WorkflowRunSummary[] | undefined>(undefined)
  useEffect(() => {
    if (!runs) return
    // The first snapshot is history; only a refusal that happens while the canvas is open is news.
    const refused = previousRunsRef.current ? newMembershipBlock(runs, previousRunsRef.current) : undefined
    if (refused) reportMembershipBlock(refused.block, refused.message)
    applyWorkflowRunSnapshots(runs, previousRunsRef.current ?? [], {
      workflowId,
      effects: {
        applyNodeTaskStatus: useNodeRuntimeStore.getState().applyNodeTaskStatus,
        invalidate: queryKey => { void queryClient.invalidateQueries({ queryKey }) },
      },
    })
    previousRunsRef.current = runs
  }, [queryClient, runs, workflowId])

  const runMutation = useMutation({
    // A target holding a continuation is created once the target it continues has its run, so the platform
    // finds that render under way and holds the continuation for it (docs/design/agent-plaza/38).
    mutationFn: async (nodeIds: string[]) => {
      const after = continuationRunOrder(useCanvasStore.getState().nodes, nodeIds)
      const created = new Map<string, ReturnType<typeof createWorkflowRun>>()
      const create = (nodeId: string): ReturnType<typeof createWorkflowRun> => {
        const existing = created.get(nodeId)
        if (existing) return existing
        const before = after.get(nodeId)
        const run = (before ? create(before).catch(() => undefined) : Promise.resolve()).then(() => createWorkflowRun(workflowId, { selectedNodeId: nodeId }))
        created.set(nodeId, run)
        return run
      }
      return Promise.all(nodeIds.map(create))
    },
    onMutate: (nodeIds) => {
      setRunError(undefined)
      setSubmittingNodeIds(nodeIds)
    },
    onSettled: () => setSubmittingNodeIds([]),
    onSuccess: (responses) => {
      setRunError(responses.map((response) => runFailureMessage(
        response.item,
        m.workflow_canvas_run_failed(),
      )).find(Boolean))
      // The same projection handles creation responses and later polled node transitions.
      queryClient.setQueryData<WorkflowRunListResponse>(workflowKeys.runs(workflowId), (current) => {
        const createdIds = new Set(responses.map((response) => response.item.id))
        return {
          items: [
            ...responses.map((response) => summarizeWorkflowRun(response.item)),
            ...(current?.items ?? []).filter((run) => !createdIds.has(run.id)),
          ].slice(0, 20),
          ...(current?.nextCursor ? { nextCursor: current.nextCursor } : {}),
        }
      })
      void queryClient.invalidateQueries({ queryKey: workflowKeys.runs(workflowId) })
    },
    onError: (error) => setRunError(error instanceof Error ? error.message : m.workflow_canvas_run_failed()),
  })

  const runNode = useCallback((nodeId: string) => runMutation.mutate([nodeId]), [runMutation])
  // The assistant panel lives beside the host; it runs a node through the same mutation.
  useEffect(() => {
    useCanvasAssistantStore.getState().setNodeRunner(runNode)
    return () => {
      if (useCanvasAssistantStore.getState().nodeRunner === runNode) useCanvasAssistantStore.getState().setNodeRunner(undefined)
    }
  }, [runNode])
  const runSelection = useCallback((nodeIds: string[]) => {
    const targets = compileSelectionRunTargets(useCanvasStore.getState().nodes, nodeIds)
    if (targets.length > 0) {
      // Let stage controls stay disabled until submission settles, including slow
      // requests before a run/task exists. The mutation's onError displays failures.
      return runMutation.mutateAsync(targets).then(() => undefined, () => undefined)
    }
  }, [runMutation])
  const { runningNodeIds, pendingNodeIds } = useMemo(() => {
    const ids = new Set(submittingNodeIds)
    const pending = new Set(submittingNodeIds)
    for (const run of runsQuery.data?.items ?? []) {
      if (run.status !== 'queued' && run.status !== 'running') {
        continue
      }
      ids.add(run.selectedNodeId)
      if (run.scopeGroupNodeId) {
        ids.add(run.scopeGroupNodeId)
      }
      for (const [nodeId, state] of Object.entries(run.nodeStates)) {
        if (state.status === 'pending') {
          pending.add(nodeId)
        }
        if (state.status === 'pending' || state.status === 'running') {
          ids.add(nodeId)
        }
      }
    }
    return { runningNodeIds: [...ids], pendingNodeIds: [...pending] }
  }, [runsQuery.data?.items, submittingNodeIds])

  const selectOutput = useCallback(
    (nodeId: string, taskId: string, outputResourceId: string, outputIndex: number) => {
      setNodeMediaView(nodeId, {
        taskId,
        outputResourceId,
        outputIndex,
      })
      void queryClient.invalidateQueries({ queryKey: taskKeys.detail(taskId) })
    },
    [queryClient, setNodeMediaView],
  )

  if (workflowQuery.isLoading) {
    return (
      <div className="grid h-full w-full place-items-center overflow-hidden bg-canvas-background">
        <div className={loadingClassName}>{m.workflow_canvas_loading()}</div>
      </div>
    )
  }

  if (workflowQuery.isError || !workflowQuery.data) {
    return (
      <div className="grid h-full w-full place-items-center overflow-hidden bg-canvas-background">
        <div className={loadingClassName}>{m.workflow_canvas_unavailable()}</div>
      </div>
    )
  }

  return (
    <section className={stageClassName} aria-label={m.workflow_canvas_label()}>
      <WorkflowCanvas
        agentChatAnchorElement={agentChatAnchorElement ?? null}
        {...(agentChatLaunchers === undefined ? {} : { agentChatLaunchers })}
        agentChatThreadId={agentChatThreadId}
        canEdit={workflowQuery.data.viewerRole !== 'viewer'}
        onRunNode={runNode}
        onRunSelection={runSelection}
        onSelectOutput={selectOutput}
        pendingNodeIds={pendingNodeIds}
        runError={runError}
        runningNodeIds={runningNodeIds}
        workflowId={workflowId}
      />
      {chrome?.({ viewerRole, yjsConnectionStatus })}
    </section>
  )
}

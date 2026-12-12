import { useEffect, useLayoutEffect, useRef } from 'react'
import * as Y from 'yjs'

import {
  incrementCanvasPerfCounter,
} from '../../diagnostics/canvas-performance-marks'
import {
  createWorkflowYDoc,
  workflowYjsSnapshotSignature,
  workflowYjsSnapshotMatches,
  type WorkflowYDocHandles,
} from './yjs-document'
import {
  applyLocalWorkflowAwareness,
  readRemoteWorkflowAwareness,
} from './yjs-awareness'
import { WS_POLICY_VIOLATION_CLOSE_CODE } from '../../../auth/ws-auth'
import { createWorkflowYjsProvider } from './yjs-provider'
import { exportWorkflowYjsSnapshot } from './yjs-snapshot'
import { getCanvasSnapshot, useCanvasStore } from '../../store/canvas-store'
import { useWorkflowPresenceStore } from '../workflow-presence'
import { useCollabReconnectStore } from '../../store/collab-reconnect-store'
import {
  getWorkflowYjsRuntimeSnapshotSignature,
  getWorkflowYjsRuntimeForWorkflow,
  registerWorkflowYjsRuntime,
  unregisterWorkflowYjsRuntime,
  updateWorkflowYjsRuntimeConnection,
  updateWorkflowYjsRuntimeSnapshot,
} from './workflow-yjs-store'

export const useWorkflowYjsSync = (workflowId: string, enabled = true): void => {
  const hydratedWorkflowId = useCanvasStore((state) => state.hydratedWorkflowId)
  const applyRemoteSnapshot = useCanvasStore((state) => state.applyRemoteSnapshot)
  const setYjsConnectionStatus = useCanvasStore((state) => state.setYjsConnectionStatus)
  const providerRef = useRef<ReturnType<typeof createWorkflowYjsProvider> | undefined>(undefined)
  const yRef = useRef<WorkflowYDocHandles | undefined>(undefined)
  const yWorkflowIdRef = useRef<string | undefined>(undefined)
  // Reconnects the collaboration socket when the viewer's access changes live,
  // so the server re-resolves write permission (or rejects a revoked viewer).
  const collabReconnectEpoch = useCollabReconnectStore((state) => state.epoch)

  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    const y = createWorkflowYDoc()
    yRef.current = y
    yWorkflowIdRef.current = workflowId
    return () => {
      if (yRef.current === y) {
        yRef.current = undefined
        yWorkflowIdRef.current = undefined
      }
      y.ydoc.destroy()
    }
  }, [enabled, workflowId])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const y = yRef.current
    if (!y || hydratedWorkflowId !== workflowId) {
      return
    }

    registerWorkflowYjsRuntime(workflowId, y, getCanvasSnapshot())
    // This document has caught up with nothing yet. Without this the pill would
    // keep showing the previous mount's result while the new socket is still
    // opening, and report "synced" for a document that is still empty.
    setYjsConnectionStatus('connecting')
    useWorkflowPresenceStore.getState().setPeers({})
    const provider = createWorkflowYjsProvider(workflowId, y)
    providerRef.current = provider
    applyLocalWorkflowAwareness(provider.awareness, useWorkflowPresenceStore.getState().local)

    let disposed = false
    let projectionFrame: number | undefined
    let projectionScheduled = false

    const projectYjsToStore = () => {
      const snapshot = exportWorkflowYjsSnapshot(y)
      const current = getCanvasSnapshot()
      if (
        !provider.synced &&
        snapshot.nodes.length === 0 &&
        snapshot.edges.length === 0 &&
        current.workflowId === workflowId &&
        current.nodes.length > 0
      ) {
        return
      }
      const snapshotSignature = workflowYjsSnapshotSignature(snapshot)
      const currentSignature =
        current.workflowId === workflowId
          ? getWorkflowYjsRuntimeSnapshotSignature(workflowId, { edges: current.edges, nodes: current.nodes, shotBindings: current.shotBindings }) ??
            workflowYjsSnapshotSignature({ edges: current.edges, nodes: current.nodes, shotBindings: current.shotBindings })
          : ''
      updateWorkflowYjsRuntimeSnapshot(workflowId, snapshot, snapshotSignature)
      if (
        current.workflowId === workflowId &&
        snapshotSignature === currentSignature
      ) {
        return
      }
      applyRemoteSnapshot({
        allowEmpty: provider.synced,
        edges: snapshot.edges,
        nodes: snapshot.nodes,
        shotBindings: snapshot.shotBindings,
        source: 'yjs',
        workflowId,
      })
    }

    const runScheduledProjection = () => {
      projectionFrame = undefined
      projectionScheduled = false
      if (!disposed) {
        projectYjsToStore()
      }
    }

    const scheduleProjectYjsToStore = () => {
      if (projectionScheduled) {
        return
      }
      projectionScheduled = true
      if (typeof window === 'undefined') {
        queueMicrotask(runScheduledProjection)
        return
      }
      projectionFrame = window.requestAnimationFrame(runScheduledProjection)
    }

    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      const runtime = getWorkflowYjsRuntimeForWorkflow(workflowId)
      const isLocal = origin === 'mina-local' || origin === 'mina-derived' || origin === 'mina-bootstrap' || origin === runtime?.undo
      if (isLocal) {
        incrementCanvasPerfCounter('yjsUpdatesSent')
      } else {
        incrementCanvasPerfCounter('yjsUpdatesReceived')
      }
      scheduleProjectYjsToStore()
    }
    const onAwarenessUpdate = () => {
      useWorkflowPresenceStore.getState().setPeers(readRemoteWorkflowAwareness(provider.awareness))
    }
    const onSync = (synced: boolean) => {
      updateWorkflowYjsRuntimeConnection(workflowId, { synced })
      if (synced) {
        setYjsConnectionStatus('synced')
        projectYjsToStore()
      }
    }
    const onStatus = (event: { status: 'connected' | 'connecting' | 'disconnected' }) => {
      updateWorkflowYjsRuntimeConnection(workflowId, {
        providerStatus: event.status,
        ...(event.status === 'disconnected' ? { synced: false } : {}),
      })
      setYjsConnectionStatus(event.status)
    }
    const onConnectionClose = (event: CloseEvent | null) => {
      // The server closes with 1008 when the connection is not
      // authenticated/authorized; retrying in a loop cannot fix that,
      // so stay offline until the user re-authenticates.
      if (event?.code === WS_POLICY_VIOLATION_CLOSE_CODE) {
        provider.disconnect()
        setYjsConnectionStatus('disconnected')
      }
    }
    let reconnectOnPageShow = false
    const onPageHide = () => {
      reconnectOnPageShow = provider.shouldConnect
      // React effects do not unmount when a browser tab closes. Explicitly
      // announce departure on both the socket and the cross-tab channel.
      provider.awareness.setLocalState(null)
      provider.disconnect()
      useWorkflowPresenceStore.getState().setPeers({})
    }
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted && reconnectOnPageShow) {
        applyLocalWorkflowAwareness(provider.awareness, useWorkflowPresenceStore.getState().local)
        provider.connect()
      }
    }
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    y.ydoc.on('update', onUpdate)
    provider.awareness.on('update', onAwarenessUpdate)
    provider.on('sync', onSync)
    provider.on('status', onStatus)
    provider.on('connection-close', onConnectionClose)
    projectYjsToStore()

    return () => {
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      provider.off('connection-close', onConnectionClose)
      provider.off('sync', onSync)
      provider.off('status', onStatus)
      provider.awareness.off('update', onAwarenessUpdate)
      provider.destroy()
      providerRef.current = undefined
      useWorkflowPresenceStore.getState().setPeers({})
      y.ydoc.off('update', onUpdate)
      unregisterWorkflowYjsRuntime(workflowId, y)
      disposed = true
      if (projectionFrame !== undefined && typeof window !== 'undefined') {
        window.cancelAnimationFrame(projectionFrame)
      }
    }
  }, [applyRemoteSnapshot, collabReconnectEpoch, enabled, hydratedWorkflowId, setYjsConnectionStatus, workflowId])

  useEffect(() => {
    if (!import.meta.env.DEV || !enabled) {
      return
    }
    window.__minaWorkflowCanvasYjs = {
      exportSnapshot: () => {
        const y = yRef.current
        if (!y) {
          return { edges: [], nodes: [], shotBindings: {} }
        }
        return exportWorkflowYjsSnapshot(y)
      },
      matchesDocument: () => {
        const y = yRef.current
        if (!y) {
          return false
        }
        const snapshot = getCanvasSnapshot()
        return workflowYjsSnapshotMatches(exportWorkflowYjsSnapshot(y), {
          edges: snapshot.edges,
          nodes: snapshot.nodes,
          shotBindings: snapshot.shotBindings,
        })
      },
      stateVector: () => {
        const y = yRef.current
        return y ? Y.encodeStateVector(y.ydoc) : new Uint8Array()
      },
    }
  }, [enabled, workflowId])

  useEffect(() => {
    if (!enabled) {
      return
    }
    let lastLocalSignature = JSON.stringify(useWorkflowPresenceStore.getState().local)
    const unsubscribe = useWorkflowPresenceStore.subscribe((state) => {
      const provider = providerRef.current
      const signature = JSON.stringify(state.local)
      if (!provider || signature === lastLocalSignature) {
        return
      }
      lastLocalSignature = signature
      applyLocalWorkflowAwareness(provider.awareness, state.local)
    })
    return unsubscribe
  }, [enabled])
}

declare global {
  interface Window {
    __minaWorkflowCanvasYjs?: {
      exportSnapshot(): { edges: unknown[]; nodes: unknown[] }
      matchesDocument(): boolean
      stateVector(): Uint8Array
    }
  }
}

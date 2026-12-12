import { RealtimeReconnectDelay, realtimeTerminalCloseCodes } from '../../../lib/realtime-reconnect'
import { realtimePresence } from '../../../lib/realtime-connectivity'
import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { wsAuthProtocols } from '../../auth/ws-auth'
import { useAuth } from '../../auth/components/auth-provider'
import { incrementCanvasPerfCounter } from '../diagnostics/canvas-performance-marks'
import { getWorkflowClientId, parseWorkflowEvent, workflowEventUrl } from '../api/workflow-ws'
import { workflowKeys } from '../api/workflow-keys'
import { useNodeRuntimeStore } from '../store/node-runtime-store'
import { useCollabReconnectStore } from '../store/collab-reconnect-store'
import { applyWorkflowEvent, type WorkflowEventEffects } from './apply-workflow-event'
import { workflowEventReconnectInvalidationPlan } from './workflow-event-query-invalidation'

const SEEN_EVENT_LIMIT = 512
/**
 * Codes worth giving up on: a contract mismatch or a rejected credential will not get better by
 * retrying. A normal close (1000) is deliberately absent -- the API and the dev proxy both send
 * it when they shut down, and treating it as final left the canvas with a permanently dead event
 * stream while Yjs happily reconnected, so the canvas looked healthy and task status was frozen.
 */
const nonRecoverableCloseCodes = realtimeTerminalCloseCodes

/**
 * Owns the live workflow event socket: connection lifecycle, exponential-backoff reconnect, and
 * event de-duplication. Each accepted event is handed to the pure {@link applyWorkflowEvent}
 * projection, which updates the node-runtime facts layer and invalidates the relevant queries.
 */
export const useWorkflowEventStream = (workflowId: string): void => {
  const queryClient = useQueryClient()
  const currentUserId = useAuth().user?.id

  useEffect(() => {
    const clientId = getWorkflowClientId()
    const applyNodeTaskStatus = useNodeRuntimeStore.getState().applyNodeTaskStatus
    const effects: WorkflowEventEffects = {
      applyNodeTaskStatus,
      invalidate: (queryKey) => void queryClient.invalidateQueries({ queryKey }),
    }

    const seenEventIds = new Set<string>()
    const rememberEvent = (id: string): boolean => {
      if (seenEventIds.has(id)) {
        return false
      }
      seenEventIds.add(id)
      if (seenEventIds.size > SEEN_EVENT_LIMIT) {
        const oldest = seenEventIds.values().next().value
        if (oldest !== undefined) {
          seenEventIds.delete(oldest)
        }
      }
      return true
    }

    let socket: WebSocket | undefined
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    const backoff = new RealtimeReconnectDelay()
    let disposed = false
    const setLive = realtimePresence(workflowRealtimeKey(workflowId))

    const scheduleReconnect = () => {
      if (disposed) {
        return
      }
      clearTimeout(reconnectTimer)
      const delay = backoff.next()
      reconnectTimer = setTimeout(connect, delay)
    }

    function connect() {
      if (disposed) {
        return
      }
      incrementCanvasPerfCounter('websocketReconnects')
      const next = new WebSocket(workflowEventUrl(workflowId), wsAuthProtocols('mina-workflow'))
      socket = next
      next.onopen = () => {
        if (disposed || socket !== next) return
        backoff.opened()
        setLive(true)
        const plan = workflowEventReconnectInvalidationPlan(workflowId)
        for (const queryKey of plan.refetchActive) {
          void queryClient.refetchQueries({ queryKey, type: 'active' })
        }
        for (const queryKey of plan.invalidate) {
          void queryClient.invalidateQueries({ queryKey })
        }
      }
      next.onmessage = (message) => {
        if (disposed || socket !== next) return
        if (typeof message.data !== 'string') {
          return
        }
        const event = parseWorkflowEvent(message.data)
        if (!event || event.workflowId !== workflowId || event.sourceClientId === clientId) {
          return
        }
        if (!rememberEvent(event.id)) {
          return
        }
        if (event.type === 'workflow.collaboration.access.changed') {
          // My own access on this canvas changed: refetch the role (drives the
          // read-only UI) and reconnect collab so the server re-resolves my
          // write permission (or kicks me if access was revoked).
          if (event.payload.userId === currentUserId) {
            void queryClient.invalidateQueries({ queryKey: workflowKeys.detail(workflowId) })
            useCollabReconnectStore.getState().requestReconnect()
          }
          return
        }
        applyWorkflowEvent(event, { effects, workflowId })
      }
      next.onclose = (event) => {
        if (disposed || socket !== next) return
        if (socket === next) {
          socket = undefined
        }
        setLive(false)
        if (event.code === 1009) {
          const plan = workflowEventReconnectInvalidationPlan(workflowId)
          for (const queryKey of [...plan.refetchActive, ...plan.invalidate]) void queryClient.invalidateQueries({ queryKey })
        }
        if (nonRecoverableCloseCodes.has(event.code)) {
          return
        }
        scheduleReconnect()
      }
      next.onerror = () => {
        next.close()
      }
    }

    connect()

    return () => {
      disposed = true
      setLive(false)
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
      }
      const active = socket
      if (!active) {
        return
      }
      active.onclose = null
      active.onerror = null
      active.onmessage = null
      if (active.readyState === WebSocket.CONNECTING) {
        active.addEventListener('open', () => active.close(), { once: true })
        return
      }
      active.close()
    }
  }, [currentUserId, queryClient, workflowId])
}

/** The connectivity key of a canvas's event socket; run polling relaxes while it is open. */
export const workflowRealtimeKey = (workflowId: string) => `workflow:${workflowId}`

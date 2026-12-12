import { create } from 'zustand'
import type { Viewport, XYPosition } from '@xyflow/react'

import { presenceColorForKey } from '../../../lib/presence-colors'

export interface WorkflowAwarenessState {
  cursor?: XYPosition | undefined
  dragging?: {
    nodeIds: string[]
    positions: Record<string, XYPosition>
  } | undefined
  selection?: {
    edgeIds: string[]
    nodeIds: string[]
  } | undefined
  user: {
    color: string
    id: string
    name: string
  }
  viewport?: Viewport | undefined
}

interface WorkflowPresenceStore {
  local: WorkflowAwarenessState
  peers: Record<string, WorkflowAwarenessState>
  setLocalCursor(cursor: XYPosition | undefined): void
  setLocalDragging(dragging: WorkflowAwarenessState['dragging']): void
  setLocalSelection(selection: WorkflowAwarenessState['selection']): void
  setLocalUser(user: WorkflowAwarenessState['user']): void
  setLocalViewport(viewport: Viewport): void
  setPeers(peers: Record<string, WorkflowAwarenessState>): void
}

const localUserId = (): string => {
  const key = 'mina.workflow.presence.userId'
  if (typeof window === 'undefined') {
    return `presence_${crypto.randomUUID()}`
  }
  const existing = window.sessionStorage.getItem(key)
  if (existing) {
    return existing
  }
  const created = crypto.randomUUID()
  window.sessionStorage.setItem(key, created)
  return created
}

const createLocalAwareness = (): WorkflowAwarenessState => {
  const id = localUserId()
  return {
    user: {
      color: presenceColorForKey(id),
      id,
      name: 'Local user',
    },
  }
}

export const useWorkflowPresenceStore = create<WorkflowPresenceStore>((set) => ({
  local: createLocalAwareness(),
  peers: {},
  setLocalCursor: (cursor) =>
    set((state) => ({ local: { ...state.local, cursor } })),
  setLocalDragging: (dragging) =>
    set((state) => ({ local: { ...state.local, dragging } })),
  setLocalSelection: (selection) =>
    set((state) => ({ local: { ...state.local, selection } })),
  setLocalUser: (user) =>
    set((state) => ({ local: { ...state.local, user } })),
  setLocalViewport: (viewport) =>
    set((state) => ({ local: { ...state.local, viewport } })),
  setPeers: (peers) => set({ peers }),
}))

const createAnimationFrameThrottle = <TValue>(callback: (value: TValue) => void) => {
  let frame: number | undefined
  let latest: TValue
  return (value: TValue) => {
    latest = value
    if (frame !== undefined) {
      return
    }
    if (typeof window === 'undefined') {
      callback(latest)
      return
    }
    frame = window.requestAnimationFrame(() => {
      frame = undefined
      callback(latest)
    })
  }
}

const createTimedThrottle = <TValue>(callback: (value: TValue) => void, intervalMs: number) => {
  let latest: TValue
  let lastRun = 0
  let timeout: number | undefined
  return (value: TValue) => {
    latest = value
    const now = Date.now()
    const run = () => {
      timeout = undefined
      lastRun = Date.now()
      callback(latest)
    }
    const delay = Math.max(0, intervalMs - (now - lastRun))
    if (delay === 0 && timeout === undefined) {
      run()
      return
    }
    if (timeout === undefined) {
      if (typeof window === 'undefined') {
        run()
        return
      }
      timeout = window.setTimeout(run, delay)
    }
  }
}

const publishCursorFrame = createAnimationFrameThrottle<XYPosition | undefined>((cursor) => {
  useWorkflowPresenceStore.getState().setLocalCursor(cursor)
})

const publishDraggingFrame = createAnimationFrameThrottle<WorkflowAwarenessState['dragging']>((dragging) => {
  useWorkflowPresenceStore.getState().setLocalDragging(dragging)
})

const publishViewportFrame = createTimedThrottle<Viewport>((viewport) => {
  useWorkflowPresenceStore.getState().setLocalViewport(viewport)
}, 200)

export const publishLocalDragging = (dragging: WorkflowAwarenessState['dragging']): void => {
  publishDraggingFrame(dragging)
}

export const publishLocalViewport = (viewport: Viewport): void => {
  publishViewportFrame(viewport)
}

export const publishLocalSelection = (selection: WorkflowAwarenessState['selection']): void => {
  useWorkflowPresenceStore.getState().setLocalSelection(selection)
}

/** Publish the local pointer in flow coordinates (rAF-throttled). */
export const publishLocalCursor = (cursor: XYPosition | undefined): void => {
  publishCursorFrame(cursor)
}

/** Seed the local presence identity from the authenticated user. */
export const setLocalPresenceUser = (user: { id: string; name: string }): void => {
  useWorkflowPresenceStore.getState().setLocalUser({
    color: presenceColorForKey(user.id),
    id: user.id,
    name: user.name,
  })
}

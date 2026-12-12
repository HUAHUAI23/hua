import { create } from 'zustand'

interface CollabReconnectStore {
  /** Bumped to force the collaboration socket to reconnect and re-resolve the viewer role. */
  epoch: number
  requestReconnect(): void
}

/**
 * Signal to reconnect the workflow collaboration socket. The server resolves a
 * connection's write permission once at connect time, so when the owner changes
 * a collaborator's role live we bump this to tear down and re-open the socket,
 * picking up the new `canWrite` (and getting kicked if access was revoked).
 */
export const useCollabReconnectStore = create<CollabReconnectStore>((set) => ({
  epoch: 0,
  requestReconnect: () => set((state) => ({ epoch: state.epoch + 1 })),
}))

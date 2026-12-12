import { create } from 'zustand'
import type { CollaborationRole } from '@mina/contracts/modules/collaboration'

interface CanvasPermissionsStore {
  /** Whether the current user may mutate the active canvas. */
  canEdit: boolean
  viewerRole: CollaborationRole | undefined
  setPermissions(input: { canEdit: boolean; viewerRole?: CollaborationRole | undefined }): void
  reset(): void
}

/**
 * Single source of truth for the active canvas's edit permission. Set from the
 * workflow's `viewerRole`; defaults to editable so non-collaboration surfaces
 * are unaffected. Read reactively in React via `useCanvasCanEdit`, and
 * imperatively in the Yjs command layer via `canEditActiveCanvas` so viewer
 * edits become no-ops (no local divergence) regardless of which control fired.
 */
export const useCanvasPermissionsStore = create<CanvasPermissionsStore>((set) => ({
  canEdit: true,
  viewerRole: undefined,
  setPermissions: ({ canEdit, viewerRole }) => set({ canEdit, viewerRole }),
  reset: () => set({ canEdit: true, viewerRole: undefined }),
}))

export const useCanvasCanEdit = (): boolean => useCanvasPermissionsStore((state) => state.canEdit)

export const canEditActiveCanvas = (): boolean => useCanvasPermissionsStore.getState().canEdit

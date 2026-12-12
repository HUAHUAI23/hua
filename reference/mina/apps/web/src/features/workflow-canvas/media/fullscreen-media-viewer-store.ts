import { create } from 'zustand'
import type { NodeOutputResource } from '@mina/contracts/modules/tasks'

export interface FullscreenMediaViewerItem {
  nodeId?: string | undefined
  poster?: NodeOutputResource | undefined
  resource: NodeOutputResource
  title?: string | undefined
}

interface FullscreenMediaViewerStore {
  item: FullscreenMediaViewerItem | undefined
  close(): void
  open(item: FullscreenMediaViewerItem): void
}

export const useFullscreenMediaViewerStore = create<FullscreenMediaViewerStore>((set) => ({
  item: undefined,
  close: () => set({ item: undefined }),
  open: (item) => set({ item }),
}))

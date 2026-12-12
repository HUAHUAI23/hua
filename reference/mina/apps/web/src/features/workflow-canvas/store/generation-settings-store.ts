import { create } from 'zustand'

interface GenerationSettingsStore {
  /** The settings can be opened here: the canvas is the viewer's own and its settings loaded. */
  available: boolean
  open: boolean
  setAvailable(available: boolean): void
  setOpen(open: boolean): void
}

/**
 * The canvas's generation settings, opened from its header or from anywhere a fix lives there, such
 * as a node that failed because its references show a real person.
 */
export const useGenerationSettingsStore = create<GenerationSettingsStore>((set) => ({
  available: false,
  open: false,
  setAvailable: (available) => set({ available }),
  setOpen: (open) => set({ open }),
}))

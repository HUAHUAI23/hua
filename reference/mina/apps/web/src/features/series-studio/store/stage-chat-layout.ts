import { create } from 'zustand'

const STORAGE_KEY = 'mina.series-studio.chat-layout'

/**
 * Whether the stage conversation is open. Its width is not here: the
 * panel group owns that, the same way the canvas route's does, so the
 * gutter drags with a real grip instead of an invisible strip.
 */
const readStoredOpen = (): boolean => {
  if (typeof window === 'undefined') {
    return true
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return true
    }
    const parsed = JSON.parse(raw) as { open?: unknown }
    return typeof parsed.open === 'boolean' ? parsed.open : true
  } catch {
    return true
  }
}

const writeStoredOpen = (open: boolean): void => {
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ open }))
  } catch {
    // A full or blocked storage must not break the panel.
  }
}

interface StageChatLayoutStore {
  open: boolean
  setOpen(open: boolean): void
}

export const useStageChatLayoutStore = create<StageChatLayoutStore>((set) => ({
  open: readStoredOpen(),
  setOpen: (open) => {
    set({ open })
    writeStoredOpen(open)
  },
}))

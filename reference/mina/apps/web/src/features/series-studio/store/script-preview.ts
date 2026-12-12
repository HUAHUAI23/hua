import { create } from 'zustand'

// v2: the panel now starts open; the old key held the previous closed default.
const STORAGE_KEY = 'mina.series-studio.script-preview.v2'

interface StoredPreview {
  /** Full-width reading, with the composer floating over the document. */
  expanded: boolean
  open: boolean
}

const readStored = (): StoredPreview => {
  const fallback: StoredPreview = { expanded: false, open: true }
  if (typeof window === 'undefined') {
    return fallback
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return fallback
    }
    const parsed = JSON.parse(raw) as Partial<StoredPreview>
    return {
      expanded: typeof parsed.expanded === 'boolean' ? parsed.expanded : fallback.expanded,
      open: typeof parsed.open === 'boolean' ? parsed.open : fallback.open,
    }
  } catch {
    return fallback
  }
}

const writeStored = (preview: StoredPreview): void => {
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preview))
  } catch {
    // A full or blocked storage must not break the panel.
  }
}

interface ScriptPreviewStore extends StoredPreview {
  setExpanded(expanded: boolean): void
  setOpen(open: boolean): void
}

/**
 * The script preview beside the conversation. The script is what the
 * stage is about, so it starts open; closing it is remembered, and the
 * artifact cards in the transcript reopen it. The panel group owns its width.
 */
export const useScriptPreviewStore = create<ScriptPreviewStore>((set, get) => ({
  ...readStored(),
  setExpanded: (expanded) => {
    set({ expanded })
    writeStored({ expanded, open: get().open })
  },
  // Opening always leaves full-width reading, so a click on an
  // artifact card lands in the split view the user expects.
  setOpen: (open) => {
    set({ open, ...(open ? {} : { expanded: false }) })
    writeStored({ expanded: open ? get().expanded : false, open })
  },
}))

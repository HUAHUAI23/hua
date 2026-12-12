import { create } from 'zustand'

const STORAGE_KEY = 'mina.series-studio.assets-guide-layout'

const readCollapsedEpisodes = (): Record<string, boolean> => {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter((entry) => typeof entry[1] === 'boolean'))
  } catch {
    return {}
  }
}

/** Keep the user's canvas space free across stage changes, without hiding a new episode's guidance. */
export const useEpisodeAssetsGuideLayoutStore = create<{
  collapsedEpisodes: Record<string, boolean>
  setCollapsed(episodeId: string, collapsed: boolean): void
}>((set) => ({
  collapsedEpisodes: readCollapsedEpisodes(),
  setCollapsed: (episodeId, collapsed) => set((state) => {
    const collapsedEpisodes = { ...state.collapsedEpisodes }
    collapsedEpisodes[episodeId] = collapsed
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(collapsedEpisodes))
    } catch {
      // Collapsing still works when browser storage is unavailable.
    }
    return { collapsedEpisodes }
  }),
}))

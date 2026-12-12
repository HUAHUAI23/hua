import { create } from 'zustand'

const STORAGE_KEY = 'mina.series-studio.asset-reviews'

type EpisodeAssetReview = string | { revision: string; forced: true }

const isReview = (value: unknown): value is EpisodeAssetReview => typeof value === 'string'
  || Boolean(value && typeof value === 'object' && 'revision' in value && typeof value.revision === 'string'
    && 'forced' in value && value.forced === true)

const readReviews = (): Record<string, EpisodeAssetReview> => {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, EpisodeAssetReview] => isReview(entry[1])))
  } catch {
    return {}
  }
}

const saveReviews = (reviews: Record<string, EpisodeAssetReview>) => {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(reviews))
  } catch {
    // The current session remains usable when browser storage is unavailable.
  }
}

/** Personal workflow guidance, not a server permission or an asset lock. */
export const useEpisodeAssetReviewStore = create<{
  reviews: Record<string, EpisodeAssetReview>
  confirm(episodeId: string, revision: string, force?: boolean): void
  clear(episodeId: string): void
}>((set) => ({
  reviews: readReviews(),
  confirm: (episodeId, revision, force = false) => set((state) => {
    const review: EpisodeAssetReview = force ? { revision, forced: true } : revision
    const reviews = { ...state.reviews, [episodeId]: review }
    saveReviews(reviews)
    return { reviews }
  }),
  clear: (episodeId) => set((state) => {
    const reviews = { ...state.reviews }
    delete reviews[episodeId]
    saveReviews(reviews)
    return { reviews }
  }),
}))

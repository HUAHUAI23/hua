import { useQuery } from '@tanstack/react-query'
import { assetStyleRevision } from '@mina/contracts/modules/story-assets'
import { styleProfileKeys } from '../../agent-settings/api/style-profile-keys'
import { getProjectStyleProfile } from '../api/style-profile.client'
import { useMemo } from 'react'
import { episodeAssetReadiness } from '../domain/episode-asset-readiness'
import { useEpisodeAssetReviewStore } from '../store/episode-asset-review'
import { useEpisodeAssets } from './use-episode-assets'

export function useEpisodeAssetReadiness(episodeId: string) {
  const query = useEpisodeAssets(episodeId)
  const scope = query.data?.[0]?.asset.scope
  const style = useQuery({ queryKey: scope ? styleProfileKeys.scope(scope) : ['asset-readiness-style', episodeId],
    enabled: Boolean(scope), queryFn: async () => scope ? (await getProjectStyleProfile(scope)).item ?? null : null })
  const styleRevision = style.isSuccess ? assetStyleRevision(style.data?.image) : undefined
  const facts = useMemo(() => episodeAssetReadiness(query.data ?? [], styleRevision), [query.data, styleRevision])
  const review = useEpisodeAssetReviewStore((state) => state.reviews[episodeId])
  const reviewedRevision = typeof review === 'string' ? review : review?.revision
  const forced = typeof review === 'object' && review.forced
  const confirm = useEpisodeAssetReviewStore((state) => state.confirm)
  const clear = useEpisodeAssetReviewStore((state) => state.clear)
  const ready = query.isSuccess && facts.assetCount > 0 && facts.withImageCount === facts.assetCount
  return {
    ...facts,
    ready,
    isLoading: query.isPending,
    error: query.error,
    // A deliberate bypass remains valid as pending images arrive; readiness still reports actual gaps.
    confirmed: query.isSuccess && (forced || (ready && reviewedRevision === facts.revision)),
    forceConfirmed: query.isSuccess && forced,
    canForceConfirm: query.isSuccess,
    changed: !forced && Boolean(reviewedRevision && reviewedRevision !== facts.revision),
    confirm: () => {
      if (!ready) return false
      confirm(episodeId, facts.revision)
      return true
    },
    forceConfirm: () => {
      if (!query.isSuccess) return false
      confirm(episodeId, facts.revision, true)
      return true
    },
    revokeConfirmation: () => clear(episodeId),
  }
}

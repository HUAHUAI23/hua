import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { StoryAsset, StoryAssetVariant } from '@mina/contracts/modules/story-assets'
import { Check, Loader2, X } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { toast } from 'sonner'
import { useMessages } from '../../../app/i18n-provider'
import { MediaImage } from '../../../components/media/MediaImage'
import { getErrorMessage } from '../../../lib/http'
import { mediaObjectContentUrl } from '../../../lib/media-url'
import { adoptStoryAssetCandidate, dismissStoryAssetCandidate, getStoryAssetCandidates, retryStoryAssetSync } from '../api/story-assets.client'
import { storyAssetKeys } from '../api/story-assets-keys'

/**
 * Rendered images of a state that wait because the person's own image was kept
 * (docs/design/agent-plaza/12). Adopting one makes it the state's main image; the rest stay.
 */
export function StoryAssetCandidates({ asset, variant }: { asset: StoryAsset; variant: StoryAssetVariant }) {
  const m = useMessages()
  const client = useQueryClient()
  const key = [...storyAssetKeys.scope(asset.scope), 'candidates', asset.id] as const
  const candidates = useQuery({ queryKey: key, queryFn: () => getStoryAssetCandidates(asset.id), staleTime: 15_000 })
  const retry = useMutation({
    mutationFn: (id: string) => retryStoryAssetSync(asset.id, id),
    onSuccess: () => { void client.invalidateQueries({ queryKey: storyAssetKeys.scope(asset.scope) }) },
    onError: error => toast.error(getErrorMessage(error, m.assets_mutation_failed())),
  })
  const adopt = useMutation({
    mutationFn: (candidateId: string) => adoptStoryAssetCandidate(asset.id, candidateId),
    onSuccess: () => { void client.invalidateQueries({ queryKey: storyAssetKeys.scope(asset.scope) }) },
    onError: error => { toast.error(getErrorMessage(error, m.assets_mutation_failed())) },
  })
  const dismiss = useMutation({
    mutationFn: (id: string) => dismissStoryAssetCandidate(asset.id, id),
    onSuccess: () => { void client.invalidateQueries({ queryKey: storyAssetKeys.scope(asset.scope) }) },
    onError: error => toast.error(getErrorMessage(error, m.assets_mutation_failed())),
  })
  const busy = adopt.isPending || retry.isPending || dismiss.isPending
  const items = (candidates.data ?? []).filter(item => item.variantId === variant.id)
  if (!items.length) return null
  return (
    <div className="grid gap-1.5 border-t border-border-subtle pt-3">
      <HoverTooltip label={m.story_assets_candidates_hint()}>
        <h4 className="m-0 w-fit text-xs font-medium text-foreground">{m.story_assets_candidates_heading({ count: items.length })}</h4>
      </HoverTooltip>
      <div className="grid grid-cols-4 gap-2">
        {items.map(item => (
          <div className="group relative aspect-square overflow-hidden rounded bg-muted" key={item.id} data-candidate-id={item.id}>
            <MediaImage alt="" className="size-full object-cover"
              source={{ media: { mediaObjectId: item.mediaObjectId, url: mediaObjectContentUrl(item.mediaObjectId) }, type: 'media' }} />
            {/* An image that was meant to replace the main one but could not be attached says so. */}
            {item.reason === 'sync_failed' && <Button className="absolute left-1 top-1 h-6" variant="secondary" size="xs" type="button"
              disabled={busy} onClick={() => retry.mutate(item.id)}>{m.story_assets_retry_sync()}</Button>}
            {item.reason === 'sync_conflict' ? <HoverTooltip className="absolute left-1 top-1" label={m.story_assets_candidate_not_attached_hint()}>
              <span className="rounded-full bg-warning/90 px-1.5 py-0.5 text-[10px] font-medium text-background">{m.story_assets_candidate_not_attached()}</span>
            </HoverTooltip> : null}
            <Button aria-label={m.story_assets_remove()} title={m.story_assets_remove()} type="button" size="icon-xs"
              className="absolute right-1 top-1" variant="secondary" disabled={busy}
              onClick={() => { if (window.confirm(m.story_assets_remove() + ' ' + m.story_assets_candidates_heading({ count: 1 }) + '?')) dismiss.mutate(item.id) }}>
              <X />
            </Button>
            <Button aria-label={m.story_assets_candidate_adopt()} className="absolute inset-x-1 bottom-1 h-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
              disabled={busy} onClick={() => adopt.mutate(item.id)} size="xs" type="button" variant="secondary">
              {adopt.isPending && adopt.variables === item.id ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Check aria-hidden="true" />}
              {m.story_assets_candidate_adopt()}
            </Button>
          </div>
        ))}
      </div>
    </div>
  )
}

import { useMemo } from 'react'
import { useMessages } from '../../../app/i18n-provider'
import { MediaImage } from '../../../components/media/MediaImage'
import { mediaObjectContentUrl } from '../../../lib/media-url'
import type { ReviewPreviewProps } from '../../agent-session/domain/panel-registry'
import { useStoryAssets } from '../../story-assets/hooks/use-story-assets'
import { PRODUCTION_PACK, useProductionView } from './production-view'

/**
 * What a production review shows (docs/design/agent-plaza/14 §4): for assets, the main image of
 * each state the work changed, as it is now; for a written artifact, its version.
 */
export function ProductionReviewPreview({ session, artifact }: ReviewPreviewProps) {
  const m = useMessages()
  const view = useProductionView(session.id, PRODUCTION_PACK in session.workspaces && artifact.kind === 'assets' && Boolean(artifact.refs?.length))
  const projectId = view.data?.workspace.projectId
  const assets = useStoryAssets({ type: 'project', id: projectId ?? '' }, { enabled: Boolean(projectId) })
  const states = useMemo(() => (artifact.refs ?? []).flatMap(ref => {
    for (const asset of assets.data ?? []) {
      const variant = asset.variants.find(item => item.refKey === ref)
      if (!variant) continue
      const images = asset.images.filter(image => image.variantId === variant.id)
      const main = images.find(image => image.isPrimary) ?? images[0]
      return [{ ref, label: variant.isDefault ? asset.name : `${asset.name} · ${variant.title}`, mediaObjectId: main?.mediaObjectId }]
    }
    return []
  }), [artifact.refs, assets.data])
  if (artifact.kind !== 'assets') return artifact.version !== undefined
    ? <p className="m-0 text-xs text-muted-foreground tabular-nums">{m.agent_review_version({ version: artifact.version })}</p> : null
  if (!states.length) return null
  return <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label={m.agent_review_changed()}>
    {states.map(state => <li key={state.ref} className="grid w-24 gap-1">
      <span className="block aspect-square overflow-hidden rounded-md bg-muted">
        {state.mediaObjectId ? <MediaImage alt={state.label} className="size-full object-cover"
          source={{ media: { mediaObjectId: state.mediaObjectId, url: mediaObjectContentUrl(state.mediaObjectId) }, type: 'media' }} /> : null}
      </span>
      <span className="truncate text-[11px] leading-4 text-foreground-secondary" title={state.label}>{state.label}</span>
    </li>)}
  </ul>
}

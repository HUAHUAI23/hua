import { useId, useState } from 'react'
import { ArrowRight, Check, ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@mina/ui/components/alert-dialog'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'
import { useEpisodeAssetReadiness } from '../../hooks/use-episode-asset-readiness'
import { useEpisodeAssetsGuideLayoutStore } from '../../store/episode-assets-guide-layout'
import { EpisodeProductionSteps } from './EpisodeProductionGuide'

export function EpisodeAssetsGuide({ episodeId, busy, onExtract, onReview, onContinue, catalog = false }: {
  catalog?: boolean
  episodeId: string
  busy: boolean
  onExtract(): void
  onReview(): void
  onContinue(): void
}) {
  const m = useMessages()
  const assets = useEpisodeAssetReadiness(episodeId)
  const collapsed = useEpisodeAssetsGuideLayoutStore((state) => state.collapsedEpisodes[episodeId] ?? (catalog && assets.assetCount > 0))
  const setCollapsed = useEpisodeAssetsGuideLayoutStore((state) => state.setCollapsed)
  const [confirmationEpisodeId, setConfirmationEpisodeId] = useState<string>()
  const contentId = useId()
  const pending = busy || assets.isLoading
  const empty = assets.assetCount === 0
  const compactStatus = assets.isLoading ? m.workflow_canvas_loading()
    : assets.error ? m.series_studio_assets_guide_error()
    : assets.forceConfirmed ? m.series_studio_assets_force_confirmed()
    : busy ? m.series_studio_assets_guide_working()
    : assets.changed ? m.series_studio_assets_guide_changed()
    : assets.confirmed ? m.series_studio_assets_guide_confirmed()
    : empty ? m.series_studio_assets_guide_empty()
    : assets.ready ? m.series_studio_assets_guide_review()
    : m.series_studio_assets_guide_images({ done: assets.withImageCount, total: assets.assetCount })
  return (
    <section
      aria-label={m.series_studio_assets_guide_title()}
      className={catalog ? 'pointer-events-auto w-full max-w-full flex-none border-b border-border bg-background px-2 py-2' : cn('pointer-events-auto max-w-full flex-none border border-border bg-background shadow-sm',
        collapsed ? 'w-fit rounded-lg px-3 py-1' : 'w-full max-w-xl rounded-xl p-5')}
      data-testid="assets-guide"
    >
      <div className={cn('flex items-start justify-between gap-3', collapsed && 'items-center')}>
        <div className="min-w-0 flex-1">
          {collapsed ? (
            <div className="flex min-h-8 min-w-0 items-center gap-2 text-xs">
              <span aria-hidden className={cn('grid size-5 shrink-0 place-items-center rounded-full text-[10px]',
                assets.confirmed ? 'bg-success/10 text-success' : 'bg-primary/10 text-primary')}>
                {assets.confirmed ? <Check className="size-3" /> : '1'}
              </span>
              <span className="shrink-0 font-medium">{m.series_studio_assets_guide_title()}</span>
              <span className={cn('truncate text-muted-foreground', assets.error && 'text-destructive')} role="status" title={compactStatus}>
                {compactStatus}
              </span>
            </div>
          ) : <EpisodeProductionSteps assetsConfirmed={assets.confirmed} stage="assets" />}
        </div>
        <Button
          aria-controls={contentId}
          aria-expanded={!collapsed}
          className={cn('h-8 shrink-0 px-2 text-xs text-muted-foreground', !collapsed && '-mr-2 -mt-1.5')}
          onClick={() => setCollapsed(episodeId, !collapsed)}
          size="sm"
          variant="ghost"
        >
          {collapsed ? m.series_studio_assets_guide_expand() : m.series_studio_assets_guide_collapse()}
          {collapsed ? <ChevronDown aria-hidden /> : <ChevronUp aria-hidden />}
        </Button>
      </div>
      <div hidden={collapsed} id={contentId}>
        <h2 className="mb-2 mt-4 text-sm font-semibold">
          {assets.isLoading ? m.workflow_canvas_loading()
            : assets.forceConfirmed ? m.series_studio_assets_force_confirmed()
            : assets.confirmed ? m.series_studio_assets_review_done()
            : assets.changed ? m.series_studio_assets_review_changed()
            : empty ? m.series_studio_section_empty_assets_title()
            : assets.ready ? m.series_studio_assets_review_title()
            : m.series_studio_assets_step_images({ count: assets.assetCount - assets.withImageCount })}
        </h2>
        <p className="m-0 text-xs leading-6 text-muted-foreground">{m.series_studio_assets_flow_body()}</p>
        {!empty ? <p className="mb-0 mt-2 text-xs text-muted-foreground">{m.series_studio_assets_review_progress({ done: assets.withImageCount, total: assets.assetCount })}</p> : null}
        {assets.error ? <p className="mt-2 text-xs text-destructive" role="alert">{m.series_studio_assets_review_load_error()}</p> : null}
        {assets.issues.length > 0 ? <p className="mt-2 text-xs leading-5 text-muted-foreground">{m.story_assets_readiness_issues({
          states: assets.issues.filter(issue => issue.kind === 'missing_state').length,
          review: assets.issues.filter(issue => issue.kind === 'review_image').length,
          images: assets.issues.filter(issue => issue.kind === 'missing_image').length,
        })}</p> : null}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {!assets.ready ? (
            <Button disabled={pending} onClick={empty ? onExtract : onReview} size="sm">
              {busy ? <Loader2 aria-hidden className="animate-spin" /> : null}
              {empty ? m.series_studio_assets_extract_action() : m.series_studio_assets_review_open()}
            </Button>
          ) : null}
          <AlertDialog open={confirmationEpisodeId === episodeId} onOpenChange={(open) => {
            setConfirmationEpisodeId(undefined)
            if (!open || !assets.canForceConfirm) return
            if (assets.ready) {
              if (assets.confirm()) onContinue()
            } else setConfirmationEpisodeId(episodeId)
          }}>
            <AlertDialogTrigger asChild>
              <Button disabled={!assets.canForceConfirm} size="sm">
                {m.series_studio_assets_go_storyboard()}
                <ArrowRight aria-hidden />
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{m.series_studio_assets_incomplete_title()}</AlertDialogTitle>
                <AlertDialogDescription>{m.series_studio_assets_incomplete_body()}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{m.series_studio_flow_keep_reviewing()}</AlertDialogCancel>
                <AlertDialogAction disabled={!assets.canForceConfirm} onClick={() => {
                  if (assets.ready ? assets.confirm() : assets.forceConfirm()) onContinue()
                }}>
                  {m.series_studio_assets_incomplete_continue()}
                  <ArrowRight aria-hidden />
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          {assets.ready ? <Button onClick={onReview} size="sm" variant="ghost">{m.series_studio_assets_review_open()}</Button> : null}
        </div>
        {assets.forceConfirmed ? (
          <div className="mt-3 text-xs text-muted-foreground">
            <p className="m-0 leading-5">{m.series_studio_assets_force_confirmed_body()}</p>
            <Button className="h-auto px-0 text-xs text-muted-foreground" onClick={assets.revokeConfirmation} size="sm" variant="link">
              {m.series_studio_assets_force_revoke()}
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  )
}

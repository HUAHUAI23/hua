import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronRight, Plus, Trash2 } from 'lucide-react'
import type { EpisodeWithFacts } from '@mina/contracts/modules/series/episode'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'

import { useMessages } from '../../../../app/i18n-provider'
import { episodeStageStates, initialEpisodeStage } from '../../domain/episode-stage'
import { StageDots } from '../StageDots'

interface EpisodeTimelineProps {
  deletingEpisodeId?: string
  episodes: readonly EpisodeWithFacts[]
  isAdding?: boolean
  onAddEpisode(): void
  onDeleteEpisode(episodeId: string): Promise<unknown>
  projectId: string
}

const sectionClassName = 'flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-background'
const headerClassName = 'flex flex-none items-center justify-between gap-3 border-b border-border px-4 py-3'
// One row, one line of columns, every one of them explicitly placed:
// an episode list is read down a column at a time, and auto-placement
// that reflows under a breakpoint puts the same fact in two places.
const rowClassName = 'group flex min-w-0 items-stretch border-b border-border-subtle transition-colors last:border-b-0 hover:bg-accent'
const episodeLinkClassName = 'grid min-w-0 flex-1 items-center gap-x-4 px-4 py-3 text-left [grid-template-columns:2.75rem_minmax(0,1fr)_7rem_5.5rem_4rem_1rem] max-md:[grid-template-columns:2.75rem_minmax(0,1fr)_auto]'
// The episode number is the one piece of a production list that is
// always read as a number, so it is set as one.
const numberClassName = 'font-mono text-sm tabular-nums text-foreground-quaternary transition-colors group-hover:text-foreground-secondary'
const titleClassName = 'line-clamp-1 text-sm font-medium text-foreground'
const synopsisClassName = 'line-clamp-1 text-xs leading-5 text-muted-foreground'
const emptyClassName = 'flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-6 py-12 text-center'

/** A vertically scrolling production list that stays usable for long series. */
export function EpisodeTimeline({
  deletingEpisodeId,
  episodes,
  isAdding,
  onAddEpisode,
  onDeleteEpisode,
  projectId,
}: EpisodeTimelineProps) {
  const m = useMessages()
  const [deleteFailed, setDeleteFailed] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<EpisodeWithFacts>()
  const stageLabel = {
    assets: m.series_studio_episode_tab_assets(),
    cut: m.series_studio_episode_tab_video(),
    script: m.series_studio_episode_tab_script(),
    storyboard: m.series_studio_episode_tab_storyboard(),
  }

  if (episodes.length === 0) {
    return (
      <div className={emptyClassName}>
        <p className="m-0 text-sm text-muted-foreground">{m.series_studio_timeline_empty()}</p>
        <Button disabled={isAdding} onClick={onAddEpisode} size="sm" variant="outline">
          <Plus aria-hidden="true" />
          {m.series_studio_timeline_add()}
        </Button>
      </div>
    )
  }

  return (
    <section className={sectionClassName}>
      <header className={headerClassName}>
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="m-0 text-sm font-semibold text-foreground">{m.series_studio_timeline_title()}</h2>
          <span className="font-mono text-micro tabular-nums text-muted-foreground">
            {m.series_studio_timeline_count({ count: episodes.length })}
          </span>
        </div>
        <Button disabled={isAdding} onClick={onAddEpisode} size="sm" variant="outline">
          <Plus aria-hidden="true" />
          {m.series_studio_timeline_add()}
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {episodes.map((episode) => (
          <div className={rowClassName} key={episode.id}>
            <Link
              aria-label={m.series_studio_episode_open({ number: episode.episodeNumber })}
              className={episodeLinkClassName}
              params={{ episodeId: episode.id, projectId }}
              search={{}}
              to="/studio/$projectId/$episodeId"
            >
              <span className={numberClassName}>
                {String(episode.episodeNumber).padStart(2, '0')}
              </span>
              <div className="min-w-0">
                <div className={titleClassName}>{episode.title}</div>
                {episode.synopsis ? <div className={synopsisClassName}>{episode.synopsis}</div> : null}
              </div>
              {/* Where this episode stands, and what it is waiting on. */}
              <div className="min-w-0 max-md:hidden">
                <StageDots states={episodeStageStates(episode)} />
              </div>
              <span className="truncate text-micro text-muted-foreground max-md:hidden">
                {stageLabel[initialEpisodeStage(episode)]}
              </span>
              <span className="justify-self-end font-mono text-micro tabular-nums text-foreground-quaternary max-md:hidden">
                {episode.durationTargetSeconds
                  ? m.series_studio_episode_duration({
                      minutes: Math.round(episode.durationTargetSeconds / 60),
                    })
                  : m.series_studio_timeline_duration_unset()}
              </span>
              <ChevronRight
                aria-hidden="true"
                className="size-4 justify-self-end text-foreground-quaternary transition-transform group-hover:translate-x-0.5"
              />
            </Link>
            <Button
              aria-label={m.series_studio_episode_delete_action({ number: episode.episodeNumber })}
              className="my-auto mr-3 size-8 flex-none opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100"
              disabled={Boolean(deletingEpisodeId)}
              onClick={() => {
                setDeleteFailed(false)
                setPendingDelete(episode)
              }}
              size="icon"
              type="button"
              variant="ghost"
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
        ))}
      </div>

      <AlertDialog
        onOpenChange={(open) => {
          if (!open && !deletingEpisodeId) {
            setDeleteFailed(false)
            setPendingDelete(undefined)
          }
        }}
        open={Boolean(pendingDelete)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.series_studio_episode_delete_title()}</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete
                ? m.series_studio_episode_delete_description({
                    number: pendingDelete.episodeNumber,
                    title: pendingDelete.title,
                  })
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteFailed ? (
            <p className="text-xs text-destructive" role="alert">{m.series_studio_episode_delete_failed()}</p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deletingEpisodeId)}>
              {m.series_studio_cancel()}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={!pendingDelete || Boolean(deletingEpisodeId)}
              onClick={(event) => {
                event.preventDefault()
                if (!pendingDelete) return
                setDeleteFailed(false)
                void onDeleteEpisode(pendingDelete.id)
                  .then(() => setPendingDelete(undefined))
                  .catch(() => setDeleteFailed(true))
              }}
              variant="destructive"
            >
              {m.series_studio_episode_delete_confirm()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

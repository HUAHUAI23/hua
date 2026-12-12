import { WorkspaceAssistantModelPicker } from '../../agent-settings/components/WorkspaceAssistantModelPicker'
/** 提供制片项目列表、影视语义封面与剧集生命周期操作。 */
import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { BookOpenText, Clapperboard, Pencil, Plus, Trash2 } from 'lucide-react'
import { formatRelativeTime, type MinaLocale } from '@mina/i18n'
import type { EpisodeWithFacts } from '@mina/contracts/modules/series/episode'
import type { ProjectWithWorkflows } from '@mina/contracts/modules/projects'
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
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'

import { RenameDialog } from '../../../components/form/RenameDialog'
import { useI18n, useMessages } from '../../../app/i18n-provider'
import { projectKeys } from '../../projects/api/project-keys'
import {
  updateProject,
  deleteProject,
  getProjectsOverview,
} from '../../projects/api/projects.client'
import { createSeriesProject } from '../api/series-projects.client'
import { episodeStageStates } from '../domain/episode-stage'
import { useEpisodes } from '../hooks/use-episodes'
import { ListSearchField, SearchEmptyState } from '../../../components/search/ListSearchField'
import { HighlightMatch, matchesSearch, useListSearchQuery } from '../../../components/search/list-search'

// The same page frame as the project board: a bordered header bar with
// the primary action, then a scrolling grid on the same rhythm. Two
// boards that behave alike should be built alike.
const pageClassName = 'grid h-full min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-background text-foreground'
const pageHeaderClassName = 'flex min-h-14 items-center justify-between gap-4 border-b border-border px-6 max-md:min-h-12 max-md:flex-wrap max-md:gap-y-2 max-md:px-4 max-md:py-2'
const pageTitleClassName = 'm-0 truncate text-base leading-tight font-semibold text-foreground'
const headerActionButtonClassName = 'inline-flex h-8 flex-none items-center gap-1.5 rounded-md bg-foreground px-3 text-sm font-medium text-background transition-colors hover:bg-foreground/90 disabled:opacity-60'
const bodyClassName = 'min-h-0 min-w-0 overflow-y-auto px-6 py-5 [scrollbar-gutter:stable] max-md:px-4'
const sectionHeaderClassName = 'mb-3 flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1'
const sectionTitleClassName = 'm-0 truncate text-sm font-semibold leading-tight text-foreground'
const sectionMetaClassName = 'm-0 text-xs leading-tight text-muted-foreground'
const gridClassName = 'grid min-w-0 justify-start gap-x-6 gap-y-6 [grid-template-columns:repeat(auto-fill,16.125rem)] max-sm:grid-cols-1'
const cardClassName = 'group relative w-[16.125rem] min-w-0 overflow-hidden rounded-lg border border-border bg-surface-container-lowest transition-[border-color,box-shadow,transform] hover:-translate-y-0.5 hover:border-input hover:shadow-sm'
const thumbnailClassName = 'relative h-[10.75rem] overflow-hidden bg-muted'
const newCardClassName = 'group w-[16.125rem] min-w-0 overflow-hidden rounded-lg border border-dashed border-border bg-transparent text-left transition-[border-color,background-color,transform] hover:-translate-y-0.5 hover:border-input hover:bg-accent/35 hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none disabled:cursor-not-allowed disabled:text-foreground-quaternary'
const iconButtonClassName = 'absolute right-2 top-2 z-10 size-7 rounded-md bg-background text-muted-foreground opacity-0 ring-1 ring-border/70 transition-[opacity,color,background-color] hover:bg-background hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 max-md:opacity-100'

/**
 * Every series this account is producing.
 *
 * A series is not a canvas board: its canvases are episodes, and they
 * are reached through the workbench, never through a grid. Keeping the
 * two lists apart is what makes each of them readable.
 */
export function SeriesProjectsPage({ initialQuery, onQueryChange }: {
  /** The search in the address bar (`?q=`), and how the page writes it back. */
  initialQuery?: string | undefined
  onQueryChange?(query: string | undefined): void
} = {}) {
  const m = useMessages()
  const { locale } = useI18n()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [assistantModel, setAssistantModel] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<ProjectWithWorkflows>()
  const [creating, setCreating] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<ProjectWithWorkflows | undefined>(undefined)

  const overviewQuery = useQuery({
    queryFn: getProjectsOverview,
    queryKey: projectKeys.overview(),
  })
  const series = useMemo(
    () => (overviewQuery.data?.projects ?? []).filter((project) => project.isSeries),
    [overviewQuery.data?.projects],
  )

  const [query, setQuery] = useListSearchQuery(initialQuery, (next) => onQueryChange?.(next))
  const searching = query.trim().length > 0
  const visibleSeries = useMemo(() => series.filter((project) => matchesSearch(query, project.name)), [query, series])
  const openCreate = (title = '') => {
    setName(title)
    setAssistantModel(null)
    setCreating(true)
  }

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: projectKeys.all })
  }

  const create = useMutation({
    mutationFn: (title: string) => createSeriesProject({ name: title, ...(assistantModel ? { assistantModel } : {}) }),
    onSuccess: (project) => {
      setName('')
      setCreating(false)
      invalidate()
      void navigate({ params: { projectId: project.id }, to: '/studio/$projectId' })
    },
  })

  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => updateProject(id, { name }),
    onSuccess: invalidate,
  })

  const remove = useMutation({
    mutationFn: (projectId: string) => deleteProject(projectId),
    onSuccess: () => {
      setPendingDelete(undefined)
      invalidate()
    },
  })

  return (
    <div className={pageClassName}>
      <header className={pageHeaderClassName}>
        <h1 className={pageTitleClassName}>{m.series_studio_title()}</h1>
        <div className="flex flex-none items-center gap-2 max-md:w-full">
        <ListSearchField className="max-md:mr-auto" label={m.series_projects_search_label()} onChange={setQuery} placeholder={m.series_projects_search_placeholder()} value={query} />
        <Button asChild className="h-8 rounded-md px-3 text-sm max-md:px-2" variant="outline">
          <Link search={{ tab: 'packages' }} to="/account/agent"><BookOpenText aria-hidden="true" /><span className="max-md:sr-only">{m.agent_settings_tab_packages()}</span></Link>
        </Button>
        <Button
          className={headerActionButtonClassName}
          disabled={create.isPending}
          onClick={() => openCreate()}
          type="button"
        >
          <Plus aria-hidden="true" size={14} />
          {m.series_projects_create()}
        </Button>
        </div>
      </header>

      <div className={bodyClassName}>
        <div className={sectionHeaderClassName}>
          {searching ? <>
            <h2 className={sectionTitleClassName}>{m.list_search_results()}</h2>
            <span className={cn(sectionMetaClassName, 'tabular-nums')}>{visibleSeries.length}</span>
          </> : <>
            <h2 className={sectionTitleClassName}>{m.series_projects_section_title()}</h2>
            <p className={sectionMetaClassName}>{m.series_projects_subtitle()}</p>
          </>}
        </div>
        <div className={gridClassName}>
          {visibleSeries.map((project) => (
            <SeriesCard
              highlight={query}
              key={project.id}
              locale={locale}
              onDelete={() => setPendingDelete(project)}
              onRename={() => setRenaming(project)}
              project={project}
            />
          ))}
          {!overviewQuery.isLoading && searching && visibleSeries.length === 0 ? (
            <SearchEmptyState
              createLabel={m.series_projects_create_named({ name: query.trim() })}
              onClear={() => setQuery('')}
              onCreate={() => openCreate(query.trim())}
              query={query}
            />
          ) : null}
          {overviewQuery.isLoading || (searching && visibleSeries.length === 0) ? null : (
            <button
              className={newCardClassName}
              disabled={create.isPending}
              onClick={() => openCreate(query.trim())}
              type="button"
            >
              <NewSeriesPreview />
              <span className="block border-t border-dashed border-border px-3 py-3">
                <span className="block truncate text-caption font-medium leading-tight">{searching ? m.series_projects_create_named({ name: query.trim() }) : m.series_projects_create()}</span>
                <span className="mt-1 block truncate text-xs leading-tight text-muted-foreground">
                  {m.series_projects_create_hint()}
                </span>
              </span>
            </button>
          )}
        </div>
        {create.isError || remove.isError ? (
          <p className="mt-4 text-xs text-destructive" role="alert">{m.series_projects_action_failed()}</p>
        ) : null}
      </div>

      {renaming ? <RenameDialog key={renaming.id} name={renaming.name} maxLength={120}
        onClose={() => setRenaming(undefined)} onSave={name => rename.mutateAsync({ id: renaming.id, name })} /> : null}
      <Dialog onOpenChange={(open) => !open && setCreating(false)} open={creating}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{m.series_projects_create()}</DialogTitle>
          </DialogHeader>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              if (name.trim()) {
                create.mutate(name.trim())
              }
            }}
          >
            <Input
              aria-label={m.series_projects_new_name()}
              autoFocus
              className="h-8"
              onChange={(event) => setName(event.target.value)}
              placeholder={m.series_projects_new_name()}
              value={name}
            />
            <WorkspaceAssistantModelPicker value={assistantModel} onChange={setAssistantModel} disabled={create.isPending} />
            <DialogFooter>
              <Button onClick={() => setCreating(false)} size="sm" type="button" variant="ghost">
                {m.series_studio_cancel()}
              </Button>
              <Button disabled={!name.trim() || create.isPending} size="sm" type="submit">
                {m.series_projects_create()}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog onOpenChange={(open) => !open && setPendingDelete(undefined)} open={Boolean(pendingDelete)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.series_projects_delete_title()}</AlertDialogTitle>
            <AlertDialogDescription>
              {m.series_projects_delete_body({ title: pendingDelete?.name ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{m.series_studio_cancel()}</AlertDialogCancel>
            <AlertDialogAction
              disabled={remove.isPending}
              onClick={() => pendingDelete && remove.mutate(pendingDelete.id)}
            >
              {m.series_projects_delete_confirm()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function SeriesCard({
  highlight = '',
  locale,
  onDelete,
  onRename,
  project,
}: {
  highlight?: string
  locale: MinaLocale
  onRename(): void
  onDelete(): void
  project: ProjectWithWorkflows
}) {
  const m = useMessages()
  const episodesQuery = useEpisodes(project.id)
  const episodes = useMemo(() => episodesQuery.data ?? [], [episodesQuery.data])

  return (
    <article className={cardClassName}>
      <Link
        aria-label={m.series_projects_open({ title: project.name })}
        className="block focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
        params={{ projectId: project.id }}
        to="/studio/$projectId"
      >
        <SeriesPreview episodes={episodes} />
        <div className="grid min-h-20 gap-2 border-t border-border px-3 py-3">
          <h3 className="m-0 truncate text-caption font-semibold leading-tight text-foreground">
            <HighlightMatch query={highlight} text={project.name} />
          </h3>
          <p className="m-0 mt-auto truncate text-xs leading-tight text-muted-foreground">
            {m.series_projects_meta({
              count: episodes.length,
              time: formatRelativeTime(project.updatedAt, locale),
            })}
          </p>
        </div>
      </Link>
      <Button aria-label={m.common_rename()} className={cn(iconButtonClassName, "right-10")} onClick={onRename} size="icon-sm" variant="ghost"><Pencil aria-hidden="true" /></Button>
      <Button aria-label={m.series_projects_delete_title()} className={iconButtonClassName} onClick={onDelete} size="icon-sm" variant="ghost">
        <Trash2 aria-hidden="true" />
      </Button>
    </article>
  )
}

/** 卡内银幕显示制作体量和完成度，不在卡片外散落额外进度件。 */
function SeriesPreview({ episodes }: { episodes: readonly EpisodeWithFacts[] }) {
  const finished = episodes.filter((episode) => {
    const states = episodeStageStates(episode)
    return Object.values(states).every((state) => state === 'done')
  }).length
  const progress = episodes.length > 0 ? finished / episodes.length : 0
  return <SeriesCinemaGeometry frames={Math.min(episodes.length, 3)} progress={progress} />
}

function NewSeriesPreview() {
  return <SeriesCinemaGeometry draft />
}

/** 16:9 银幕、场记条与时间线组成一个不依赖图片的影视封面。 */
export function SeriesCinemaGeometry({ draft = false, frames = 0, progress = 0 }: {
  draft?: boolean
  frames?: number
  progress?: number
}) {
  const m = useMessages()
  return (
    <div
      aria-label={draft ? m.series_projects_create() : m.series_projects_preview_label()}
      className={thumbnailClassName}
      data-visual="cinema-screen"
      role="img"
    >
      <div className="absolute inset-0 bg-linear-to-br from-surface-container-lowest via-surface-container-low to-surface-container-high" />
      <div aria-hidden="true" className="absolute left-1/2 top-5 w-44 -translate-x-1/2 transition-transform duration-200 group-hover:-translate-y-0.5">
        <div className={cn(
          'flex h-4 overflow-hidden rounded-t-md border border-border bg-background shadow-sm',
          draft && 'border-dashed bg-background/55 shadow-none',
        )}>
          {Array.from({ length: 7 }).map((_, index) => (
            <span className={cn('flex-1 border-r border-border last:border-r-0', index % 2 === 0 && 'bg-foreground/8')} key={index} />
          ))}
        </div>
        <div className={cn(
          'relative h-24 rounded-b-md border border-t-0 border-border bg-background/82 p-2 shadow-sm',
          draft && 'border-dashed bg-background/50 shadow-none',
        )}>
          <div className={cn('grid h-16 grid-cols-3 gap-1 rounded-sm border border-border/80 p-1', draft && 'border-dashed')}>
            {Array.from({ length: 3 }).map((_, index) => (
              <span className={cn(
                'relative overflow-hidden rounded-xs border border-border/70 bg-surface-container-low',
                index < frames && 'bg-primary/8',
              )} key={index}>
                {index < frames ? (
                  <>
                    <span className="absolute inset-x-1 bottom-2 h-px bg-foreground/12" />
                    <span className="absolute bottom-2 left-1/2 h-5 w-px -translate-x-1/2 bg-foreground/18" />
                  </>
                ) : null}
              </span>
            ))}
          </div>
          <div className="absolute inset-x-2 bottom-2 h-1 overflow-hidden rounded-full bg-foreground/10">
            <span className="block h-full rounded-full bg-foreground/55" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          {frames === 0 && !draft ? (
            <span className="absolute inset-0 grid place-items-center">
              <Clapperboard className="size-5 text-foreground-quaternary" strokeWidth={1.5} />
            </span>
          ) : null}
          {draft ? (
            <span className="absolute inset-0 grid place-items-center">
              <span className="grid size-8 place-items-center rounded-full bg-background text-foreground shadow-sm ring-1 ring-border">
                <Plus className="size-4" />
              </span>
            </span>
          ) : null}
        </div>
      </div>
    </div>
  )
}

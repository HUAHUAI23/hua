import { CanvasBoardGeometry } from './CanvasBoardGeometry'
import { CanvasGeometry } from './CanvasGeometry'
import type { CSSProperties, DragEvent, ReactNode, SubmitEvent } from 'react'
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import type { DragCancelEvent, DragEndEvent, DragOverEvent, DragStartEvent, UniqueIdentifier } from '@dnd-kit/core'
import { CSS } from '@dnd-kit/utilities'
import { Link } from '@tanstack/react-router'
import { formatRelativeTime } from '@mina/i18n'
import type { ProjectWithWorkflows } from '@mina/contracts/modules/projects'
import type { EpisodeWithFacts } from '@mina/contracts/modules/series/episode'
import type { WorkflowSummary } from '@mina/contracts/modules/workflows'
import {
  ArrowLeft,
  Folder,
  FolderMinus,
  FolderPlus,
  MoreVertical,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react'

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
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@mina/ui/components/dropdown-menu'
import { Input } from '@mina/ui/components/input'
import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'

import { useI18n, useMessages } from '../../../app/i18n-provider'
import { MediaImage } from '../../../components/media/MediaImage'
import type { WebMessages } from '../../../lib/i18n-messages'
import { getErrorMessage } from '../../../lib/http'
import {
  dragDataFromUnknown,
  draggableId,
  dropDataFromUnknown,
  projectDropId,
} from '../domain/project-board'
import type {
  DeleteDialogState,
  NamingDialogState,
  ProjectWorkflowDragData as DragData,
  ProjectWorkflowDropData as DropData,
} from '../domain/project-board'
import { useProjectDetailController } from '../hooks/use-project-detail-controller'
import { CanvasGenerationDefaultsPicker } from '../../agent-settings/components/CanvasGenerationDefaultsPicker'
import { ListSearchField, SearchEmptyState } from '../../../components/search/ListSearchField'
import { HighlightMatch, matchesSearch, useListSearchQuery } from '../../../components/search/list-search'
import type { GenerationLayerChoice } from '../../agent-settings/domain/generation-layer'
import { useProjectsPageController } from '../hooks/use-projects-page-controller'
import { ShareButton } from '../../collaboration/components/ShareButton'
import { SharedBadge, sharedBadgeMode } from '../../collaboration/components/SharedBadge'

const pageWithoutTabsClassName = 'grid h-full min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-background'
const pageHeaderClassName = 'flex flex-wrap items-center justify-between gap-4 border-b border-border px-8 py-6 max-md:px-5'
const pageTitleClassName = 'm-0 truncate text-xl leading-tight font-semibold tracking-tight text-foreground'
const contentClassName = 'min-h-0 min-w-0 overflow-y-auto px-8 py-7 [scrollbar-gutter:stable] max-md:px-5'
const dashboardSectionsClassName = 'grid min-h-0 min-w-0 content-start gap-9'
const sectionClassName = 'grid min-w-0 gap-4 outline-none'
const sectionHeaderClassName = 'flex min-w-0 flex-wrap items-center justify-between gap-4'
const sectionTitleLineClassName = 'flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1'
const sectionTitleClassName = 'm-0 truncate text-sm font-semibold leading-tight text-foreground'
const sectionMetaClassName = 'm-0 text-xs leading-tight text-muted-foreground'
const searchSubheadClassName = 'm-0 flex items-baseline gap-2 text-xs font-medium leading-tight text-muted-foreground'
const canvasGridClassName = 'grid min-w-0 gap-5 [grid-template-columns:repeat(auto-fill,minmax(min(100%,15rem),1fr))]'
const canvasCardClassName = 'group relative min-w-0 rounded-xl border border-border bg-background p-2.5 outline-none transition-[border-color,box-shadow] hover:border-input hover:shadow-sm'
const projectCardClassName = 'group relative min-w-0 rounded-xl border border-border bg-background p-2.5 outline-none transition-[border-color,box-shadow] hover:border-input hover:shadow-sm'
const overlayClassName = 'w-64 bg-popover shadow-floating'
const activeDropClassName = 'ring-2 ring-(--ring-soft)'
const thumbnailClassName = 'relative aspect-[16/10] overflow-hidden rounded-lg bg-muted'
const groupCoverClassName = 'relative flex aspect-[5/2] items-center justify-center overflow-hidden rounded-md bg-muted'
const newCanvasCardClassName = 'group flex min-w-0 flex-col overflow-hidden rounded-xl border border-border/80 bg-muted/15 p-2.5 text-left transition-[border-color,box-shadow,background-color] hover:border-foreground/25 hover:bg-muted/35 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50'
const iconButtonClassName = 'size-7 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground'
const backLinkClassName = 'grid size-7 flex-none place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
const dialogInputClassName = 'h-8'
const preventNativeLinkDrag = (event: DragEvent<HTMLAnchorElement>) => event.preventDefault()

const createAnnouncements = (m: WebMessages) => ({
  onDragCancel({ active }: DragCancelEvent) {
    const workflow = dragDataFromUnknown(active.data.current)?.workflow
    return workflow ? m.projects_drag_cancel() : undefined
  },
  onDragEnd({ active, over }: DragEndEvent) {
    const workflow = dragDataFromUnknown(active.data.current)?.workflow
    const drop = dropDataFromUnknown(over?.data.current)
    if (!workflow || !drop) {
      return m.projects_drag_cancel()
    }
    if (drop.type === 'project') {
      return m.projects_drag_end_project({ project: drop.project.name, title: workflow.name })
    }
    if (workflow.id === drop.workflow.id) {
      return m.projects_drag_cancel()
    }
    return m.projects_drag_end_canvas({ source: workflow.name, target: drop.workflow.name })
  },
  onDragOver({ active, over }: DragOverEvent) {
    const workflow = dragDataFromUnknown(active.data.current)?.workflow
    const drop = dropDataFromUnknown(over?.data.current)
    if (!workflow || !drop) {
      return undefined
    }
    if (drop.type === 'project') {
      return m.projects_drag_over_project({ project: drop.project.name, title: workflow.name })
    }
    if (workflow.id === drop.workflow.id) {
      return undefined
    }
    return m.projects_drag_over_canvas({ source: workflow.name, target: drop.workflow.name })
  },
  onDragStart({ active }: DragStartEvent) {
    const workflow = dragDataFromUnknown(active.data.current)?.workflow
    return workflow ? m.projects_drag_start({ title: workflow.name }) : undefined
  },
})

interface CanvasPreviewProps {
  label: string
  previewImage?: WorkflowSummary['previewImage']
  badgeMode?: 'shared' | 'collaborating' | undefined
}

function PreviewSwatch({
  className,
  compact = false,
  previewImage,
}: {
  className?: string
  compact?: boolean
  previewImage?: WorkflowSummary['previewImage']
}) {
  const swatch = (
    <div
      className={cn(
        'grid size-full place-items-center overflow-hidden',
        compact ? 'bg-background' : 'bg-muted',
        className,
      )}
    >
      <CanvasBoardGeometry
        className="size-full"
        compact={compact}
      />
    </div>
  )

  if (!previewImage) {
    return swatch
  }

  return (
    <MediaImage
      alt=""
      className={cn('size-full object-cover', className)}
      decoding="async"
      draggable={false}
      fallback={swatch}
      loading="lazy"
      source={{ type: 'media', media: previewImage }}
    />
  )
}

function CanvasPreview({ label, previewImage, badgeMode }: CanvasPreviewProps) {
  const sharedBadge = badgeMode ? (
    <SharedBadge className="absolute right-2.5 top-2.5 z-10 bg-surface-container-lowest/90" mode={badgeMode} />
  ) : null

  return (
    <div className={thumbnailClassName} aria-label={label}>
      <PreviewSwatch previewImage={previewImage} />
      {sharedBadge}
    </div>
  )
}

interface ProjectPreviewProps {
  m: WebMessages
  project: ProjectWithWorkflows
}

function ProjectPreview({ m, project }: ProjectPreviewProps) {
  const previews = project.workflows.slice(0, 3)
  const badgeMode = sharedBadgeMode(project)

  return (
    <div className={groupCoverClassName} aria-label={m.projects_group_preview_label()}>
      <div className="relative aspect-[2/1] w-[70%] max-w-56" aria-hidden="true">
        {[2, 1, 0].map((index) => (
          <div key={index} className={cn(
            'absolute overflow-hidden rounded-md border border-input bg-background',
            index === 2 && 'bottom-4 left-6 right-0 top-0',
            index === 1 && 'bottom-2 left-3 right-3 top-2',
            index === 0 && 'bottom-0 left-0 right-6 top-4',
          )}>
            {index === 0 || previews[index]?.previewImage
              ? <PreviewSwatch compact previewImage={previews[index]?.previewImage} />
              : <div className="h-4 border-b border-border" />}
          </div>
        ))}
      </div>
      {badgeMode ? <SharedBadge className="absolute right-2.5 top-2.5 bg-background/90" mode={badgeMode} /> : null}
    </div>
  )
}

interface NewCanvasCardProps {
  disabled: boolean
  label: string
  onClick(): void
}

function NewCanvasCard({ disabled, label, onClick }: NewCanvasCardProps) {
  return (
    <button className={newCanvasCardClassName} disabled={disabled} onClick={onClick} type="button">
      <div className="flex aspect-[16/10] w-full items-center justify-center overflow-hidden rounded-md bg-muted">
        <CanvasGeometry className="size-full" />
      </div>
      <div className="flex w-full items-center justify-between gap-3 px-1.5 py-3.5">
        <span className="text-sm font-medium text-foreground">{label}</span>
        <span className="grid size-7 place-items-center rounded-full border border-border bg-background text-muted-foreground transition-colors group-hover:bg-foreground group-hover:text-background">
          <Plus aria-hidden="true" size={15} strokeWidth={1.5} />
        </span>
      </div>
    </button>
  )
}

interface ProjectCardProps {
  /** The page's search, marked in the name while it is active. */
  highlight?: string | undefined
  locale: ReturnType<typeof useI18n>['locale']
  m: WebMessages
  project: ProjectWithWorkflows
  isOver: boolean
  mutationPending: boolean
  onDelete(project: ProjectWithWorkflows): void
  onRename(project: ProjectWithWorkflows): void
}

function ProjectCard({ highlight = '', isOver, locale, m, mutationPending, onDelete, onRename, project }: ProjectCardProps) {
  const { setNodeRef: setDroppableNodeRef } = useDroppable({
    data: {
      type: 'project',
      project,
    } satisfies DropData,
    disabled: mutationPending,
    id: projectDropId(project.id),
  })

  // A series project is managed in the studio: its canvases are
  // episodes, so the card opens the workbench rather than a grid of
  // canvases that would be empty by design.
  const openTo = project.isSeries ? '/studio/$projectId' as const : '/projects/$projectId' as const

  return (
    <article className={cn(projectCardClassName, isOver && activeDropClassName)} ref={setDroppableNodeRef}>
      <Link
        aria-label={m.projects_open_project({ title: project.name })}
        className="block rounded-md focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
        draggable={false}
        onDragStart={preventNativeLinkDrag}
        params={{ projectId: project.id }}
        to={openTo}
      >
        <ProjectPreview m={m} project={project} />
      </Link>
      <div className="flex min-w-0 items-start justify-between gap-2 px-1 pb-1 pt-3.5">
        <Link
          aria-label={m.projects_open_project({ title: project.name })}
          className="grid min-w-0 gap-2 text-left"
          draggable={false}
          onDragStart={preventNativeLinkDrag}
          params={{ projectId: project.id }}
          to={openTo}
        >
          <h3 className="m-0 flex min-w-0 items-center gap-1.5 truncate text-sm leading-tight font-medium text-foreground">
            <span className="truncate"><HighlightMatch query={highlight} text={project.name} /></span>
            {project.isSeries ? (
              <span className="flex-none rounded-sm bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground">
                {m.projects_series_badge()}
              </span>
            ) : null}
          </h3>
          <p className="m-0 truncate text-xs text-muted-foreground">
            {m.projects_document_count_meta({
              count: project.workflows.length,
              time: formatRelativeTime(project.updatedAt, locale),
            })}
          </p>
        </Link>
        <div
          className="flex flex-none items-center gap-1"
          onKeyDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <ResourceActions
            deleteLabel={m.projects_delete_project()}
            editLabel={m.projects_rename_project()}
            menuLabel={m.projects_more_actions({ title: project.name })}
            onDelete={() => onDelete(project)}
            onRename={() => onRename(project)}
          />
        </div>
      </div>
    </article>
  )
}

interface CanvasSearchResultsProps {
  locale: ReturnType<typeof useI18n>['locale']
  m: WebMessages
  mutationPending: boolean
  projects: ProjectWithWorkflows[]
  query: string
  workflows: WorkflowSummary[]
  onClear(): void
  onCreateCanvas(name: string): void
  onDelete(workflow: WorkflowSummary): void
  onDeleteProject(project: ProjectWithWorkflows): void
  onRename(workflow: WorkflowSummary): void
  onRenameProject(project: ProjectWithWorkflows): void
}

/**
 * While a search is active the two sections fold into one list of what
 * matched: groups by name, then every canvas by name — including those
 * inside a group, which carry the group's name so they can be told apart.
 * Dragging stays with the full board; the last card creates the canvas the
 * query names.
 */
function CanvasSearchResults({
  locale,
  m,
  mutationPending,
  onClear,
  onCreateCanvas,
  onDelete,
  onDeleteProject,
  onRename,
  onRenameProject,
  projects,
  query,
  workflows,
}: CanvasSearchResultsProps) {
  const matchedProjects = projects.filter((project) => matchesSearch(query, project.name))
  const matchedCanvases = [
    ...workflows.map((workflow) => ({ workflow, project: undefined as ProjectWithWorkflows | undefined })),
    ...projects.flatMap((project) => project.workflows.map((workflow) => ({ workflow, project }))),
  ]
    .filter(({ workflow }) => matchesSearch(query, workflow.name))
    .sort((left, right) => Date.parse(right.workflow.updatedAt) - Date.parse(left.workflow.updatedAt))
  const total = matchedProjects.length + matchedCanvases.length
  const name = query.trim()

  return (
    <section aria-label={m.list_search_results()} className={sectionClassName}>
      <div className={sectionHeaderClassName}>
        <div className={sectionTitleLineClassName}>
          <h2 className={sectionTitleClassName}>{m.list_search_results()}</h2>
          <span className={sectionMetaClassName}>{total}</span>
        </div>
        {total > 0 ? <p className={sectionMetaClassName}>{m.projects_sorted_recent()}</p> : null}
      </div>
      {total === 0 ? (
        <SearchEmptyState createLabel={m.projects_new_canvas_named({ name })} onClear={onClear} onCreate={() => onCreateCanvas(name)} query={query} />
      ) : <>
        {/* Groups and canvases keep their own grids: their covers differ in shape, and one shared row would be ragged. */}
        {matchedProjects.length > 0 ? (
          <div className="grid gap-3">
            <h3 className={searchSubheadClassName}>{m.projects_groups_title()}<span className="tabular-nums">{matchedProjects.length}</span></h3>
            <div className={canvasGridClassName}>
              {matchedProjects.map((project) => (
                <ProjectCard
                  highlight={query}
                  isOver={false}
                  key={project.id}
                  locale={locale}
                  m={m}
                  mutationPending={mutationPending}
                  onDelete={onDeleteProject}
                  onRename={onRenameProject}
                  project={project}
                />
              ))}
            </div>
          </div>
        ) : null}
        <div className={cn('grid gap-3', matchedProjects.length > 0 && 'mt-3')}>
          {matchedProjects.length > 0 ? <h3 className={searchSubheadClassName}>{m.projects_canvases_title()}<span className="tabular-nums">{matchedCanvases.length}</span></h3> : null}
          <div className={canvasGridClassName}>
            {matchedCanvases.map(({ project, workflow }) => (
              <WorkflowCard
                dropDisabled
                groupName={project?.name}
                highlight={query}
                key={workflow.id}
                locale={locale}
                m={m}
                onDelete={onDelete}
                onRename={onRename}
                workflow={workflow}
              />
            ))}
            <NewCanvasCard disabled={mutationPending} label={m.projects_new_canvas_named({ name })} onClick={() => onCreateCanvas(name)} />
          </div>
        </div>
      </>}
    </section>
  )
}

interface ResourceGridProps {
  isLoading: boolean
  locale: ReturnType<typeof useI18n>['locale']
  m: WebMessages
  mutationPending: boolean
  overId: UniqueIdentifier | null
  projects: ProjectWithWorkflows[]
  workflows: WorkflowSummary[]
  onCreateCanvas(): void
  onDeleteProject(project: ProjectWithWorkflows): void
  onMoveToProject(project: ProjectWithWorkflows, workflow: WorkflowSummary): void
  onDelete(workflow: WorkflowSummary): void
  onRenameProject(project: ProjectWithWorkflows): void
  onRename(workflow: WorkflowSummary): void
}

function ResourceGrid({
  isLoading,
  locale,
  m,
  mutationPending,
  onCreateCanvas,
  onDelete,
  onDeleteProject,
  onMoveToProject,
  onRename,
  onRenameProject,
  overId,
  projects,
  workflows,
}: ResourceGridProps) {
  return (
    <>
      {projects.length > 0 ? (
        <section className={sectionClassName} aria-label={m.projects_groups_title()}>
          <div className={sectionHeaderClassName}>
            <div className={sectionTitleLineClassName}>
              <h2 className={sectionTitleClassName}>{m.projects_groups_title()}</h2>
              <span className={sectionMetaClassName}>{projects.length}</span>
            </div>
            <p className={cn(sectionMetaClassName, 'max-sm:hidden')}>{m.projects_groups_hint()}</p>
          </div>
          <div className={canvasGridClassName}>
            {projects.map((project) => (
              <ProjectCard
                key={project.id}
                isOver={overId === projectDropId(project.id)}
                locale={locale}
                m={m}
                mutationPending={mutationPending}
                onDelete={onDeleteProject}
                onRename={onRenameProject}
                project={project}
              />
            ))}
          </div>
        </section>
      ) : null}
      <section className={cn(sectionClassName, projects.length > 0 && 'border-t border-border pt-7')} aria-label={m.projects_canvases_title()}>
        <div className={sectionHeaderClassName}>
          <div className={sectionTitleLineClassName}>
            <h2 className={sectionTitleClassName}>{projects.length > 0 ? m.projects_ungrouped_title() : m.projects_canvases_title()}</h2>
            {!isLoading ? <span className={sectionMetaClassName}>{workflows.length}</span> : null}
          </div>
          <p className={sectionMetaClassName}>{m.projects_sorted_recent()}</p>
        </div>
        {isLoading ? (
          <div className={canvasGridClassName} aria-label={m.projects_loading_canvases()} role="status">
            {[0, 1, 2].map((key) => <Skeleton key={key} className="aspect-[4/3] rounded-xl" />)}
          </div>
        ) : workflows.length === 0 ? (
          <div className="flex min-h-[360px] flex-col items-center justify-center rounded-2xl bg-linear-to-b from-muted/35 to-transparent px-6 py-10 text-center sm:min-h-[420px]">
            <CanvasGeometry className="mb-3 w-64 max-w-full text-foreground sm:w-72" />
            <h3 className="m-0 text-base font-medium tracking-tight">{projects.length > 0 ? m.projects_ungrouped_empty_title() : m.projects_empty_title()}</h3>
            <p className="m-0 mt-2 max-w-sm text-sm leading-6 text-muted-foreground">{projects.length > 0 ? m.projects_ungrouped_empty_body() : m.projects_empty_body()}</p>
            <Button className="mt-6 h-10 gap-2 rounded-lg px-5 shadow-xs" disabled={mutationPending} onClick={onCreateCanvas}><Plus size={16} strokeWidth={1.75} />{m.projects_new_canvas()}</Button>
          </div>
        ) : (
          <div className={canvasGridClassName}>
            {workflows.map((workflow) => (
              <DraggableWorkflowCard
                disabled={mutationPending}
                isOver={overId === draggableId(workflow.id)}
                key={workflow.id}
                locale={locale}
                m={m}
                moveProjects={projects}
                onDelete={onDelete}
                onMoveToProject={(project) => onMoveToProject(project, workflow)}
                onRename={onRename}
                workflow={workflow}
              />
            ))}
            <NewCanvasCard disabled={mutationPending} label={m.projects_new_canvas()} onClick={onCreateCanvas} />
          </div>
        )}
      </section>
    </>
  )
}

interface WorkflowCardProps {
  actionSlot?: ReactNode
  /** The group a canvas lives in, named on the card when it is shown outside that group (search results). */
  groupName?: string | undefined
  highlight?: string | undefined
  dropDisabled?: boolean
  dropId?: string
  isOver?: boolean
  locale: ReturnType<typeof useI18n>['locale']
  m: WebMessages
  moveProjects?: ProjectWithWorkflows[] | undefined
  overlay?: boolean
  workflow: WorkflowSummary
  episode?: EpisodeWithFacts | undefined
  onDelete?(workflow: WorkflowSummary): void
  onMoveToProject?: ((project: ProjectWithWorkflows, workflow: WorkflowSummary) => void) | undefined
  onRemoveFromProject?: ((workflow: WorkflowSummary) => void) | undefined
  onRename?(workflow: WorkflowSummary): void
}

function WorkflowCard({
  actionSlot,
  groupName,
  highlight = '',
  dropDisabled = false,
  dropId,
  isOver = false,
  locale,
  m,
  moveProjects,
  overlay = false,
  workflow,
  episode,
  onDelete,
  onMoveToProject,
  onRemoveFromProject,
  onRename,
}: WorkflowCardProps) {
  const { setNodeRef: setDroppableNodeRef } = useDroppable({
    data: {
      type: 'workflow',
      workflow,
    } satisfies DropData,
    disabled: overlay || dropDisabled,
    id: dropId ?? draggableId(workflow.id),
  })

  return (
    <article
      className={cn(canvasCardClassName, isOver && activeDropClassName, overlay && overlayClassName)}
      ref={overlay || dropDisabled ? undefined : setDroppableNodeRef}
    >
      <Link
        aria-label={m.projects_open_canvas({ title: workflow.name })}
        className="block rounded-md focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none"
        draggable={false}
        onDragStart={preventNativeLinkDrag}
        params={{ workflowId: workflow.id }}
        to="/canvas/$workflowId"
      >
        <CanvasPreview badgeMode={sharedBadgeMode(workflow)} label={m.projects_canvas_preview_label()} previewImage={workflow.previewImage} />
      </Link>
      <div className="flex min-w-0 items-start justify-between gap-2 px-1 pb-1 pt-3.5">
        <Link
          aria-label={m.projects_open_canvas({ title: workflow.name })}
          className="grid min-w-0 gap-2 text-left"
          draggable={false}
          onDragStart={preventNativeLinkDrag}
          params={{ workflowId: workflow.id }}
          to="/canvas/$workflowId"
        >
          <h3 className="m-0 flex min-w-0 items-center gap-1.5 truncate text-sm leading-tight font-medium text-foreground">
            <span className="truncate"><HighlightMatch query={highlight} text={workflow.name} /></span>
            {episode ? <span className="flex-none rounded-sm bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground">{m.projects_episode_badge({ number: episode.episodeNumber })}</span> : null}
          </h3>
          <p className="m-0 flex min-w-0 items-center gap-1 truncate text-xs text-muted-foreground">
            {groupName ? <>
              <Folder aria-hidden="true" className="size-3 flex-none" />
              <span className="truncate">{groupName}</span>
              <span aria-hidden="true">·</span>
            </> : null}
            <span className="flex-none">{formatRelativeTime(workflow.updatedAt, locale)}</span>
          </p>
        </Link>
        {overlay ? null : actionSlot ?? (
          <ResourceActions
            deleteLabel={m.projects_delete_canvas()}
            editLabel={m.projects_rename_canvas()}
            menuLabel={m.projects_more_actions({ title: workflow.name })}
            moveLabel={m.projects_move_to_project()}
            moveProjects={moveProjects}
            onDelete={onDelete ? () => onDelete(workflow) : undefined}
            onMoveToProject={onMoveToProject ? (project) => onMoveToProject(project, workflow) : undefined}
            onRemoveFromProject={onRemoveFromProject ? () => onRemoveFromProject(workflow) : undefined}
            onRename={onRename ? () => onRename(workflow) : undefined}
            removeFromProjectLabel={m.projects_remove_from_project()}
          />
        )}
      </div>
    </article>
  )
}

interface DraggableWorkflowCardProps extends Omit<WorkflowCardProps, 'actionSlot' | 'overlay'> {
  disabled?: boolean
  dragId?: string
}

function DraggableWorkflowCard({ disabled = false, dragId, ...props }: DraggableWorkflowCardProps) {
  const { attributes, isDragging, listeners, setNodeRef, transform } = useDraggable({
    data: {
      type: 'workflow',
      workflow: props.workflow,
    } satisfies DragData,
    disabled,
    id: dragId ?? draggableId(props.workflow.id),
  })
  const style = {
    transform: CSS.Translate.toString(transform),
  } satisfies CSSProperties

  return (
    <div
      className={cn('min-w-0 cursor-grab active:cursor-grabbing', isDragging && 'relative z-20')}
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
    >
      <WorkflowCard
        {...props}
        actionSlot={(
          <div
            className="flex flex-none items-center gap-1"
            onKeyDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <ResourceActions
              deleteLabel={props.m.projects_delete_canvas()}
              editLabel={props.m.projects_rename_canvas()}
              menuLabel={props.m.projects_more_actions({ title: props.workflow.name })}
              moveLabel={props.m.projects_move_to_project()}
              moveProjects={props.moveProjects}
              onDelete={props.onDelete ? () => props.onDelete?.(props.workflow) : undefined}
              onMoveToProject={props.onMoveToProject ? (project) => props.onMoveToProject?.(project, props.workflow) : undefined}
              onRemoveFromProject={props.onRemoveFromProject ? () => props.onRemoveFromProject?.(props.workflow) : undefined}
              onRename={props.onRename ? () => props.onRename?.(props.workflow) : undefined}
              removeFromProjectLabel={props.m.projects_remove_from_project()}
            />
            <span className="sr-only">{props.m.projects_drag_instruction()}</span>
          </div>
        )}
      />
    </div>
  )
}

interface ResourceActionsProps {
  deleteLabel: string
  editLabel: string
  menuLabel: string
  moveLabel?: string
  moveProjects?: ProjectWithWorkflows[] | undefined
  removeFromProjectLabel?: string
  onDelete?: (() => void) | undefined
  onMoveToProject?: ((project: ProjectWithWorkflows) => void) | undefined
  onRemoveFromProject?: (() => void) | undefined
  onRename?: (() => void) | undefined
}

function ResourceActions({
  deleteLabel,
  editLabel,
  menuLabel,
  moveLabel,
  moveProjects = [],
  onDelete,
  onMoveToProject,
  onRemoveFromProject,
  onRename,
  removeFromProjectLabel,
}: ResourceActionsProps) {
  const canMoveToProject = Boolean(moveLabel && onMoveToProject && moveProjects.length > 0)

  if (!onDelete && !onRemoveFromProject && !onRename && !canMoveToProject) {
    return null
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label={menuLabel} className={iconButtonClassName} size="icon-sm" type="button" variant="ghost">
          <MoreVertical aria-hidden="true" size={18} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {onRename ? (
          <DropdownMenuItem onClick={onRename}>
            <Pencil aria-hidden="true" size={15} />
            <span className="min-w-0 truncate">{editLabel}</span>
          </DropdownMenuItem>
        ) : null}
        {canMoveToProject ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <FolderMinus aria-hidden="true" size={15} />
              <span className="min-w-0 truncate">{moveLabel}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-52">
              {moveProjects.map((project) => (
                <DropdownMenuItem key={project.id} onClick={() => onMoveToProject?.(project)}>
                  <span className="min-w-0 truncate">{project.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
        {onRemoveFromProject && removeFromProjectLabel ? (
          <DropdownMenuItem onClick={onRemoveFromProject}>
            <FolderMinus aria-hidden="true" size={15} />
            <span className="min-w-0 truncate">{removeFromProjectLabel}</span>
          </DropdownMenuItem>
        ) : null}
        {onDelete ? (
          <DropdownMenuItem onClick={onDelete} variant="destructive">
            <Trash2 aria-hidden="true" size={15} />
            <span className="min-w-0 truncate">{deleteLabel}</span>
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface NamingDialogProps {
  error?: unknown
  m: WebMessages
  pending: boolean
  /** The project a new canvas joins; its model choices inherit from it. */
  projectId?: string | undefined
  state: NamingDialogState | null
  onChangeGeneration(generation: GenerationLayerChoice): void
  onChangeName(name: string): void
  onClose(): void
  onSubmit(): void
}

function namingDialogCopy(m: WebMessages, state: NamingDialogState) {
  if (state.kind === 'create-canvas') {
    return {
      description: m.projects_name_canvas_description(),
      submit: m.projects_create_canvas_submit(),
      title: m.projects_name_canvas_title(),
    }
  }
  if (state.kind === 'create-empty-project' || state.kind === 'create-project') {
    return {
      description: m.projects_name_project_description(),
      submit: m.projects_create_project_submit(),
      title: m.projects_name_project_title(),
    }
  }
  if (state.kind === 'rename-project') {
    return {
      description: m.projects_rename_project_description(),
      submit: m.projects_save_name(),
      title: m.projects_rename_project_title(),
    }
  }
  return {
    description: m.projects_rename_canvas_description(),
    submit: m.projects_save_name(),
    title: m.projects_rename_canvas_title(),
  }
}

function NamingDialog({ error, m, onChangeGeneration, onChangeName, onClose, onSubmit, pending, projectId, state }: NamingDialogProps) {
  const copy = state ? namingDialogCopy(m, state) : undefined

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    onSubmit()
  }

  return (
    <Dialog open={Boolean(state)} onOpenChange={(open) => {
      if (!open && !pending) {
        onClose()
      }
    }}>
      <DialogContent className={cn('bg-surface-container-lowest', state?.kind === 'create-canvas' && 'max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg')}>
        {state && copy ? (
          <form className="grid gap-4" onSubmit={handleSubmit}>
            <DialogHeader>
              <DialogTitle>{copy.title}</DialogTitle>
              <DialogDescription>{copy.description}</DialogDescription>
            </DialogHeader>
            <Input
              autoFocus
              aria-label={copy.title}
              className={dialogInputClassName}
              maxLength={120}
              onChange={(event) => onChangeName(event.target.value)}
              required
              value={state.name}
            />
            {state.kind === 'create-canvas' ? (
              <CanvasGenerationDefaultsPicker
                disabled={pending}
                onChange={onChangeGeneration}
                projectId={projectId}
                value={state.generation}
              />
            ) : null}
            {error ? (
              <p className="m-0 text-xs font-medium text-destructive" role="status">
                {getErrorMessage(error, m.projects_mutation_failed())}
              </p>
            ) : null}
            <DialogFooter>
              <Button disabled={pending} onClick={onClose} type="button" variant="outline">
                {m.projects_cancel()}
              </Button>
              <Button disabled={pending || state.name.trim().length === 0} type="submit">
                {copy.submit}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

interface DeleteResourceDialogProps {
  error?: unknown
  m: WebMessages
  pending: boolean
  state: DeleteDialogState | null
  onClose(): void
  onConfirm(): void
}

function DeleteResourceDialog({ error, m, onClose, onConfirm, pending, state }: DeleteResourceDialogProps) {
  return (
    <AlertDialog open={Boolean(state)} onOpenChange={(open) => {
      if (!open && !pending) {
        onClose()
      }
    }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {state?.kind === 'project' ? m.projects_delete_project_title() : m.projects_delete_canvas_title()}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {state
              ? state.kind === 'project'
                ? m.projects_delete_project_description({ title: state.name })
                : m.projects_delete_canvas_description({ title: state.name })
              : ''}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <p className="m-0 text-xs font-medium text-destructive" role="status">
            {getErrorMessage(error, m.projects_mutation_failed())}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{m.projects_cancel()}</AlertDialogCancel>
          <AlertDialogAction disabled={pending} onClick={(event) => {
            event.preventDefault()
            onConfirm()
          }} variant="destructive">
            {m.projects_delete_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

interface ProjectsPageProps {
  initialAction?: 'create-canvas' | undefined
  /** The search in the address bar (`?q=`), and how the page writes it back. */
  initialQuery?: string | undefined
  onQueryChange?(query: string | undefined): void
}

export function ProjectsPage({ initialAction, initialQuery, onQueryChange }: ProjectsPageProps) {
  const { locale } = useI18n()
  const m = useMessages()
  const controller = useProjectsPageController({ initialAction })
  const [query, setQuery] = useListSearchQuery(initialQuery, (next) => onQueryChange?.(next))
  const searching = query.trim().length > 0
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor),
  )

  return (
    <div className={pageWithoutTabsClassName}>
      <header className={pageHeaderClassName}>
        <div className="grid min-w-0 gap-2">
          <h1 className={pageTitleClassName}>{m.app_nav_projects()}</h1>
          <p className="m-0 text-sm leading-relaxed text-muted-foreground">{m.projects_page_description()}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <ListSearchField label={m.projects_search_label()} onChange={setQuery} placeholder={m.projects_search_placeholder()} size="lg" value={query} />
          <Button className="h-10 gap-2 rounded-lg border-border/70 bg-muted/30 px-4 shadow-none hover:bg-muted" disabled={controller.mutationPending} onClick={controller.openCreateProjectDialog} variant="outline">
            <FolderPlus aria-hidden="true" size={16} />{m.projects_new_project()}
          </Button>
          <Button className="h-10 gap-2 rounded-lg px-4 shadow-xs" disabled={controller.mutationPending} onClick={controller.openCreateCanvasDialog}>
            <Plus aria-hidden="true" size={16} />{m.projects_new_canvas()}
          </Button>
        </div>
      </header>

      <DndContext
        accessibility={{
          announcements: createAnnouncements(m),
          screenReaderInstructions: {
            draggable: m.projects_drag_instruction(),
          },
        }}
        autoScroll={false}
        collisionDetection={closestCenter}
        onDragCancel={controller.handleDragCancel}
        onDragEnd={controller.handleDragEnd}
        onDragOver={controller.handleDragOver}
        onDragStart={controller.handleDragStart}
        sensors={sensors}
      >
        <div className={contentClassName}>
          <div className={cn(dashboardSectionsClassName, 'max-w-[1440px]')}>
            {controller.projectsQuery.isError ? (
              <div className="flex items-center gap-4 rounded-xl border border-border p-5" role="alert">
                <p className="text-sm text-destructive">{getErrorMessage(controller.projectsQuery.error, m.projects_load_failed())}</p>
                <Button onClick={() => void controller.projectsQuery.refetch()} variant="outline">{m.projects_retry()}</Button>
              </div>
            ) : null}
            {!controller.projectsQuery.isError && searching && !controller.projectsQuery.isLoading ? <CanvasSearchResults
              locale={locale}
              m={m}
              mutationPending={controller.mutationPending}
              onClear={() => setQuery('')}
              onCreateCanvas={controller.openCreateCanvasDialogNamed}
              onDelete={controller.openDeleteWorkflowDialog}
              onDeleteProject={controller.openDeleteProjectDialog}
              onRename={controller.openRenameWorkflowDialog}
              onRenameProject={controller.openRenameProjectDialog}
              projects={controller.projects}
              query={query}
              workflows={controller.ungroupedWorkflows}
            /> : null}
            {!controller.projectsQuery.isError && !(searching && !controller.projectsQuery.isLoading) ? <ResourceGrid
              isLoading={controller.projectsQuery.isLoading}
              locale={locale}
              m={m}
              mutationPending={controller.mutationPending}
              overId={controller.overId}
              projects={controller.projects}
              onCreateCanvas={controller.openCreateCanvasDialog}
              onDelete={controller.openDeleteWorkflowDialog}
              onDeleteProject={controller.openDeleteProjectDialog}
              onMoveToProject={(project, workflow) => controller.addWorkflowToExistingProject(project.id, workflow)}
              onRename={controller.openRenameWorkflowDialog}
              onRenameProject={controller.openRenameProjectDialog}
              workflows={controller.ungroupedWorkflows}
            /> : null}
          </div>

          {controller.mutationError ? (
            <p className="m-0 mt-6 text-xs font-medium text-destructive" role="status">
              {getErrorMessage(controller.mutationError, m.projects_mutation_failed())}
            </p>
          ) : null}
        </div>

        <DragOverlay dropAnimation={null}>
          {controller.activeWorkflow ? (
            <WorkflowCard
              locale={locale}
              m={m}
              overlay
              workflow={controller.activeWorkflow}
            />
          ) : null}
        </DragOverlay>
      </DndContext>
      <NamingDialog
        error={controller.namingError}
        m={m}
        onChangeGeneration={controller.setNamingGeneration}
        onChangeName={controller.setNamingName}
        onClose={controller.closeNamingDialog}
        onSubmit={controller.submitNamingDialog}
        pending={controller.namingPending}
        state={controller.namingState}
      />
      <DeleteResourceDialog
        error={controller.deleteError}
        m={m}
        onClose={controller.closeDeleteDialog}
        onConfirm={controller.confirmDelete}
        pending={controller.deletePending}
        state={controller.deleteState}
      />
    </div>
  )
}

interface ProjectDetailPageProps {
  projectId: string
}

export function ProjectDetailPage({ projectId }: ProjectDetailPageProps) {
  const { locale } = useI18n()
  const m = useMessages()
  const controller = useProjectDetailController(projectId)
  const project = controller.project

  if (controller.projectQuery.isLoading) {
    return (
      <div className={pageWithoutTabsClassName}>
        <header className={pageHeaderClassName}>
          <p className="m-0 text-sm font-medium text-foreground-quaternary" role="status">
            {m.projects_loading_project()}
          </p>
        </header>
      </div>
    )
  }

  if (controller.projectQuery.isError || !project) {
    return (
      <div className={pageWithoutTabsClassName}>
        <header className={pageHeaderClassName}>
          <div className="flex min-w-0 items-center gap-3">
            <Link aria-label={m.projects_back_to_projects()} className={backLinkClassName} to="/projects">
              <ArrowLeft aria-hidden="true" size={17} />
            </Link>
            <p className="m-0 text-sm font-medium text-destructive" role="status">
              {getErrorMessage(controller.projectQuery.error, m.projects_project_unavailable())}
            </p>
          </div>
        </header>
      </div>
    )
  }

  return (
    <div className={pageWithoutTabsClassName}>
      <header className={pageHeaderClassName}>
        <div className="flex min-w-0 items-center gap-3">
          <Link aria-label={m.projects_back_to_projects()} className={backLinkClassName} to="/projects">
            <ArrowLeft aria-hidden="true" size={17} />
          </Link>
          <div className="grid min-w-0 gap-1.5"><p className="text-xs text-muted-foreground">{m.projects_groups_title()}</p><h1 className={pageTitleClassName}>{project.name}</h1></div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ShareButton resourceId={projectId} resourceType="project" />
          <Link
            className="shrink-0 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground-secondary hover:bg-accent"
            params={{ projectId }}
            to="/projects/$projectId/story-assets"
          >
            {m.story_assets_open()}
          </Link>
        </div>
      </header>

      <div className={contentClassName}>
        <section className={cn(sectionClassName, 'max-w-[1440px]')}>
          <div className={sectionHeaderClassName}>
            <div className={sectionTitleLineClassName}>
              <h2 className={sectionTitleClassName}>{m.projects_group_canvases_title()}</h2>
              <p className={sectionMetaClassName}>
                {m.projects_document_count_meta({
                  count: project.workflows.length,
                  time: formatRelativeTime(project.updatedAt, locale),
                })}
              </p>
            </div>
            <Button className="h-10 gap-2 rounded-lg px-4 shadow-xs" disabled={controller.mutationPending} onClick={controller.openCreateCanvasDialog}><Plus size={16} />{m.projects_new_canvas()}</Button>
          </div>

          <div className={canvasGridClassName}>
            {project.workflows.map((workflow) => (
              <WorkflowCard
                dropDisabled
                episode={controller.episodeByWorkflowId.get(workflow.id)}
                key={workflow.id}
                locale={locale}
                m={m}
                onDelete={controller.openDeleteWorkflowDialog}
                onRemoveFromProject={controller.removeWorkflow}
                onRename={controller.openRenameWorkflowDialog}
                workflow={workflow}
              />
            ))}
            <NewCanvasCard
              disabled={controller.mutationPending}
              label={m.projects_new_canvas()}
              onClick={controller.openCreateCanvasDialog}
            />
          </div>
        </section>

        {controller.mutationError ? (
          <p className="m-0 mt-6 text-xs font-medium text-destructive" role="status">
            {getErrorMessage(controller.mutationError, m.projects_mutation_failed())}
          </p>
        ) : null}
      </div>

      <NamingDialog
        error={controller.namingError}
        m={m}
        onChangeGeneration={controller.setNamingGeneration}
        onChangeName={controller.setNamingName}
        projectId={projectId}
        onClose={controller.closeNamingDialog}
        onSubmit={controller.submitNamingDialog}
        pending={controller.namingPending}
        state={controller.namingState}
      />
      <DeleteResourceDialog
        error={controller.deleteError}
        m={m}
        onClose={controller.closeDeleteDialog}
        onConfirm={controller.confirmDelete}
        pending={controller.deletePending}
        state={controller.deleteState}
      />
    </div>
  )
}

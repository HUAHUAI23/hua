import { useMemo, useState } from 'react'
import { Link2, MoreHorizontal, Plus, RefreshCw } from 'lucide-react'
import { useMutation } from '@tanstack/react-query'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { unreadContinuationText } from '../../domain/continuation-text'
import type { ShotRow, ShotRowState } from '../../domain/storyboard-join'
import { createWorkflowRun } from '../../../workflow-canvas/api/workflow-queries'
import { useCanvasStore } from '../../../workflow-canvas/store/canvas-store'

interface ShotTableProps {
  /** The rail beside a canvas is a third of the width the stage table has. */
  compact?: boolean
  /** Left out where the storyboard is read-only (a run is writing it). */
  onDelete?(shotIds: string[]): void
  onEdit?(row: ShotRow): void
  onInsertAfter?(shotId: string | undefined): void
  /** Ask the chain to write this shot, in place. */
  onAiFill?(shotId: string): void
  /** Insert a shot below this one and have the chain write it. */
  onAiInsertAfter?(shotId: string | undefined): void
  /** Give this shot a node by hand, without compiling it. */
  onCreateNode?(shotId: string): void
  /** Make one of the shot's candidate nodes its video. */
  onUseCandidate?(shotId: string, nodeId: string): void
  onVideoSettings?(row: ShotRow): void
  /** Compile the storyboard for these shots, which is what creates their nodes. */
  onPlan?(shotIds: string[]): void
  onSelect(row: ShotRow): void
  rows: readonly ShotRow[]
  selectedShotIndex: number | undefined
}

const tableClassName = 'flex min-h-0 flex-1 flex-col overflow-y-auto'
// Wide enough for its own columns; narrow enough that the shot text still has
// room when the whole table is a rail beside a canvas.
const gridClassName = (compact: boolean): string => compact
  ? 'grid grid-cols-[1.5rem_2rem_minmax(0,1fr)_1.75rem] items-baseline gap-2'
  : 'grid grid-cols-[1.75rem_3rem_4rem_minmax(0,1fr)_7rem_2rem] items-baseline gap-3'
const headerRowClassName = (compact: boolean): string =>
  `sticky top-0 z-10 ${gridClassName(compact)} border-b border-border bg-background ${compact ? 'px-3' : 'px-4'} py-2 text-micro font-medium uppercase tracking-wide text-foreground-quaternary`
const rowClassName = (compact: boolean): string =>
  `${gridClassName(compact)} group/row border-b border-border-subtle ${compact ? 'px-3' : 'px-4'} py-2.5 text-left transition-colors hover:bg-accent`
// The row is an index entry, not the shot itself: two lines of it are
// enough to find the shot you mean, and opening it shows the whole text.
const titleClassName = 'block truncate text-caption font-medium text-foreground'
const summaryClassName = 'mt-0.5 block line-clamp-2 text-xs leading-5 text-muted-foreground'

const stateDotClassName: Record<ShotRowState, string> = {
  failed: 'bg-destructive',
  not_generated: 'bg-border',
  unplanned: 'bg-foreground-faint',
  queued: 'bg-warning',
  running: 'bg-primary',
  succeeded: 'bg-success',
  stale: 'bg-warning',
  unbound: 'bg-foreground-faint',
}

/** The storyboard as rows: document order joined to canvas nodes. */
export function ShotTable({
  compact = false,
  onAiFill,
  onAiInsertAfter,
  onCreateNode,
  onDelete,
  onEdit,
  onInsertAfter,
  onPlan,
  onSelect,
  onUseCandidate,
  onVideoSettings,
  rows,
  selectedShotIndex,
}: ShotTableProps) {
  const m = useMessages()
  const workflowId = useCanvasStore((state) => state.workflowId)
  const rerun = useMutation({ mutationFn: (selectedNodeId: string) => createWorkflowRun(workflowId, { selectedNodeId }) })
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const editable = Boolean(onDelete && onInsertAfter)
  // A row is addressable only through its stable id, and the document changes
  // underneath this list, so the selection is filtered against what is there
  // now rather than remembered as its own truth.
  const selectableIds = useMemo(
    () => rows.flatMap((row) => row.shotId ? [row.shotId] : []),
    [rows],
  )
  const checked = useMemo(
    () => checkedIds.filter((id) => selectableIds.includes(id)),
    [checkedIds, selectableIds],
  )
  const allChecked = selectableIds.length > 0 && checked.length === selectableIds.length
  // Only shots with nothing on the canvas can be planned; the rest already have
  // their node, and re-compiling one would give it a second.
  const checkedUnplanned = useMemo(
    () => rows.flatMap((row) => row.shotId && row.state === 'unplanned' && checked.includes(row.shotId) ? [row.shotId] : []),
    [checked, rows],
  )

  const outdatedLabel = (reasons: NonNullable<ShotRow['outdated']>): string =>
    reasons.includes('shot_changed') ? m.series_studio_shot_outdated()
      : reasons.includes('continuity_changed') ? m.series_studio_shot_outdated_continuity()
      : reasons.includes('continuation_unlinked') ? m.series_studio_shot_outdated_unlinked()
      : reasons.includes('reference_changed') ? m.series_studio_shot_outdated_reference()
        : reasons.includes('style_changed') ? m.series_studio_shot_outdated_style() : m.series_studio_shot_outdated_reference_video()

  const stateLabel: Record<ShotRowState, string> = {
    failed: m.series_studio_shot_state_failed(),
    not_generated: m.series_studio_shot_state_not_generated(),
    unplanned: m.series_studio_shot_state_unplanned(),
    queued: m.series_studio_shot_state_queued(),
    running: m.series_studio_shot_state_running(),
    succeeded: m.series_studio_shot_state_succeeded(),
    stale: m.series_studio_shot_state_stale(),
    unbound: m.series_studio_shot_state_unbound(),
  }

  return (
    <div className={tableClassName}>
      {editable && checked.length > 0 ? (
        <div className="sticky top-0 z-20 flex items-center gap-2 border-b border-border bg-accent px-4 py-2 text-xs">
          <span className="font-medium">{m.series_studio_shot_selected({ count: checked.length })}</span>
          <Button className="ml-auto" onClick={() => setCheckedIds([])} size="xs" type="button" variant="ghost">
            {m.series_studio_shot_selected_clear()}
          </Button>
          {onPlan && checkedUnplanned.length > 0 ? (
            <Button onClick={() => onPlan(checkedUnplanned)} size="xs" type="button" variant="outline">
              {m.series_studio_shot_plan_selected({ count: checkedUnplanned.length })}
            </Button>
          ) : null}
          <Button onClick={() => onDelete?.(checked)} size="xs" type="button" variant="destructive">
            {m.series_studio_shot_delete()}
          </Button>
        </div>
      ) : null}
      <div className={headerRowClassName(compact)}>
        <span>
          {editable ? (
            <Checkbox
              aria-label={m.series_studio_shot_select_all()}
              checked={allChecked}
              disabled={selectableIds.length === 0}
              onCheckedChange={(next) => setCheckedIds(next === true ? selectableIds : [])}
            />
          ) : null}
        </span>
        <span>{m.series_studio_shot_column_index()}</span>
        {compact ? null : <span>{m.series_studio_shot_column_duration()}</span>}
        <span>{m.series_studio_shot_column_summary()}</span>
        {compact ? null : <span>{m.series_studio_shot_column_state()}</span>}
        <span />
      </div>
      {rows.map((row) => (
        <div
          className={cn(rowClassName(compact), row.index === selectedShotIndex ? 'bg-accent' : undefined)}
          key={row.shotId ?? `index-${row.index}`}
        >
          <span onClick={(event) => event.stopPropagation()}>
            {editable && row.shotId ? (
              <Checkbox
                aria-label={m.series_studio_shot_select({ index: row.index })}
                checked={checked.includes(row.shotId)}
                onCheckedChange={(next) => setCheckedIds((current) => next === true
                  ? [...current, row.shotId as string]
                  : current.filter((id) => id !== row.shotId))}
              />
            ) : null}
          </span>
          <button
            className="contents text-left"
            onClick={() => onSelect(row)}
            title={m.series_studio_shot_row_open()}
            type="button"
          >
            <span className="font-mono text-caption tabular-nums text-foreground-quaternary">
              {String(row.index).padStart(2, '0')}
            </span>
            {compact ? null : (
              <span className="font-mono text-caption tabular-nums text-muted-foreground">
                {row.durationSeconds ? `${row.durationSeconds}s` : '—'}
              </span>
            )}
            <span className="min-w-0">
              {row.continues ? (
                <span className="flex items-center gap-1 text-micro text-muted-foreground" title={row.continues.basis}>
                  <Link2 aria-hidden="true" className="size-3 flex-none" />
                  {row.continues.index !== undefined
                    ? m.series_studio_shot_continues({ index: String(row.continues.index).padStart(2, '0') })
                    : m.series_studio_shot_continues({ index: row.continues.shotId })}
                  {row.continues.between ? <span className="text-warning" title={m.shot_continuation_between_hint()}>· {m.shot_continuation_between({ count: row.continues.between })}</span> : null}
                  {row.waitingForContinued ? <span>· {m.series_studio_shot_waiting_continued()}</span>
                    : row.renderedWithoutContinuation ? <span className="text-warning">· {m.series_studio_shot_not_continued()}</span>
                    : row.continuedFromEarlierVersion ? <span className="text-warning">· {m.series_studio_shot_continued_earlier()}</span> : null}
                </span>
              ) : row.continuationUnread ? (
                <span className="flex items-center gap-1 text-micro text-warning" title={unreadContinuationText(m, row.continuationUnread)}>
                  <Link2 aria-hidden="true" className="size-3 flex-none" />
                  {m.shot_continuation_unread()}
                </span>
              ) : null}
              {row.title ? <span className={titleClassName}>{row.title}</span> : null}
              <span className={cn(summaryClassName, !row.title && 'mt-0 text-foreground')}>{row.summary || m.series_studio_shot_new_body()}</span>
              {/* The two columns the rail cannot afford, folded into one line. */}
              {compact ? (
                <span className="mt-0.5 flex items-center gap-1.5 text-micro text-muted-foreground">
                  <span aria-hidden="true" className={cn('size-1.5 flex-none rounded-full', stateDotClassName[row.state])} />
                  {row.durationSeconds ? `${row.durationSeconds}s · ` : ''}{stateLabel[row.state]}
                  {row.outdated?.length ? ` · ${outdatedLabel(row.outdated)}` : ''}
                  {row.candidateNodeIds?.length ? ` · ${m.series_studio_shot_candidates({ count: row.candidateNodeIds.length })}` : ''}
                </span>
              ) : null}
            </span>
            {compact ? null : (
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span aria-hidden="true" className={cn('size-1.5 flex-none rounded-full', stateDotClassName[row.state])} />
                  {stateLabel[row.state]}
                  {row.outdated?.length ? ` · ${outdatedLabel(row.outdated)}` : ''}
                  {row.candidateNodeIds?.length ? ` · ${m.series_studio_shot_candidates({ count: row.candidateNodeIds.length })}` : ''}
              </span>
            )}
          </button>
          <span>
            {editable && row.shotId ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    aria-label={m.series_studio_shot_actions({ index: row.index })}
                    className="opacity-0 transition-opacity focus-visible:opacity-100 group-hover/row:opacity-100"
                    size="icon-sm"
                    type="button"
                    variant="ghost"
                  >
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {(row.continuedFromEarlierVersion || row.renderedWithoutContinuation) && !row.waitingForContinued && row.boundNodeId ? (
                    // Renders it again so it opens on the continued shot's current last frame (docs/design/agent-plaza/37 §7).
                    <DropdownMenuItem disabled={rerun.isPending} onClick={() => rerun.mutate(row.boundGroupId ?? row.boundNodeId!)}>
                      <RefreshCw aria-hidden="true" />{m.workflow_canvas_continuation_rerun()}
                    </DropdownMenuItem>
                  ) : null}
                  {onVideoSettings ? <DropdownMenuItem onClick={() => onVideoSettings(row)}>{m.series_studio_shot_video_settings()}</DropdownMenuItem> : null}
                  {onEdit ? <DropdownMenuItem onClick={() => onEdit(row)}>{m.series_studio_shot_edit()}</DropdownMenuItem> : null}
                  {onPlan && row.state === 'unplanned' ? (
                    <DropdownMenuItem onClick={() => onPlan([row.shotId as string])}>
                      {m.series_studio_shot_plan()}
                    </DropdownMenuItem>
                  ) : null}
                  {onCreateNode && row.state === 'unplanned' ? (
                    <DropdownMenuItem onClick={() => onCreateNode(row.shotId as string)}>
                      {m.series_studio_shot_create_node()}
                    </DropdownMenuItem>
                  ) : null}
                  {onUseCandidate ? row.candidateNodeIds?.map((nodeId, index) => (
                    <DropdownMenuItem key={nodeId} onClick={() => onUseCandidate(row.shotId as string, nodeId)}>
                      {m.series_studio_shot_use_candidate({ index: index + 1 })}
                    </DropdownMenuItem>
                  )) : null}
                  {onAiFill ? (
                    <DropdownMenuItem onClick={() => onAiFill(row.shotId as string)}>
                      {m.series_studio_shot_ai_fill()}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => onInsertAfter?.(row.shotId)}>
                    {m.series_studio_shot_insert_after()}
                  </DropdownMenuItem>
                  {onAiInsertAfter ? (
                    <DropdownMenuItem onClick={() => onAiInsertAfter(row.shotId)}>
                      {m.series_studio_shot_ai_insert_after()}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => onDelete?.([row.shotId as string])} variant="destructive">
                    {m.series_studio_shot_delete()}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </span>
        </div>
      ))}
      {editable ? (
        <div className={compact ? 'px-3 py-3' : 'px-4 py-3'}>
          <Button onClick={() => onInsertAfter?.(undefined)} size="sm" type="button" variant="outline">
            <Plus aria-hidden="true" />
            {m.series_studio_shot_insert_end()}
          </Button>
        </div>
      ) : null}
    </div>
  )
}


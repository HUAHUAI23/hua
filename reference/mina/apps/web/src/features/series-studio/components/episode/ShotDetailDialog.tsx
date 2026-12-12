import type { StoryboardContinuation } from '@mina/contracts/modules/series/storyboard-protocol'
import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Loader2, Play } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { MediaComposerShell } from '../../../workflow-canvas/composer/blocks/MediaComposerShell'
import { NodeFormAssistantPanel } from '../../../workflow-canvas/composer/NodeFormAssistantPanel'
import { ComposerSurfaceProvider } from '../../../workflow-canvas/composer/composer-surface'
import { MediaTaskFormProvider } from '../../../workflow-canvas/composer/media-task-form'
import { createWorkflowRun } from '../../../workflow-canvas/api/workflow-queries'
import { isMediaGenerationNode } from '../../../workflow-canvas/domain/canvas-node-types'
import { useCanvasStore } from '../../../workflow-canvas/store/canvas-store'
import type { ShotRow, ShotRowState } from '../../domain/storyboard-join'
import { ContinuationField } from './ContinuationField'

export interface ShotDraft {
  body: string
  durationSeconds?: number
  title?: string
  /** Left out keeps the storyboard's continuation line as written; null makes the shot a cut. */
  continues?: StoryboardContinuation | null
}

const draftForRow = (row: ShotRow): ShotDraft => ({
  body: row.body,
  ...(row.durationSeconds === undefined ? {} : { durationSeconds: row.durationSeconds }),
  ...(row.title ? { title: row.title } : {}),
})

interface ShotDetailDialogProps {
  onClose(): void
  /** Give this shot a node by hand, skipping the compile. */
  onCreateNode?(shotId: string): void
  /** Make one of the shot's candidate nodes its video. */
  onUseCandidate?(shotId: string, nodeId: string): void
  /** Save this shot's own text back into the storyboard document. */
  onSaveShot?(shotId: string, draft: ShotDraft): Promise<boolean>
  /** Open the editor as soon as the dialog does — a shot just added is empty. */
  openForEditing?: boolean
  /** Shot continuity is on: the editor offers continuing the shot before. */
  continuity?: boolean
  saveOpensVideo?: boolean
  saving?: boolean
  readOnly?: boolean
  error?: string | undefined
  /** Open this shot's node in the shot-video canvas stage. */
  onOpenShotOnCanvas(nodeId: string): void
  onSelectShot(index: number): void
  /** The open shot; `undefined` closes the dialog. */
  row: ShotRow | undefined
  rows: readonly ShotRow[]
  workflowId: string
}

// Wide enough for the composer to lay out as it does on the canvas. The
// shot lived in a third column before, between the table and the
// conversation, and squeezed all three.
const contentClassName = 'flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl'
// With the assistant open the dialog holds two columns, and its height
// becomes definite so the conversation can size and scroll within it.
const wideContentClassName = 'flex h-[min(820px,calc(100dvh-2rem))] w-[calc(100vw-2rem)] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[1200px]'
const bodyClassName = 'flex min-h-0 min-w-0 flex-1 overflow-hidden'
const columnClassName = 'min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-4'
const assistantColumnClassName = 'flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:w-[46%] lg:flex-none lg:border-l lg:border-border'
const headerClassName = 'flex flex-none flex-row items-center gap-2 border-b border-border px-4 py-2.5 pr-12'
const sourceClassName = 'whitespace-pre-wrap rounded-md bg-surface-container-lowest px-3 py-2.5 text-xs leading-6 text-foreground-secondary'
const footerClassName = 'flex flex-none flex-wrap items-center gap-2 border-t border-border px-4 py-3'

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

/**
 * One shot, at the size it deserves to be read at: the storyboard text
 * in full, and — once the storyboard has been planned into shot videos —
 * that shot's video form, which is the canvas node's own (same provider,
 * same Yjs-backed values), so editing here and editing on the canvas are
 * the same edit.
 *
 * With a node, the compiled prompt in the form already carries the shot
 * text, so the source sits behind a disclosure instead of doubling it.
 * Without one there is no form and no production to do here: the shot
 * text is the whole point of opening a row.
 */
export function ShotDetailDialog({
  onClose,
  onCreateNode,
  onOpenShotOnCanvas,
  onSaveShot,
  onSelectShot,
  onUseCandidate,
  openForEditing = false,
  saveOpensVideo = false,
  continuity = false,
  row,
  rows,
  saving = false,
  readOnly = false,
  error,
  workflowId,
}: ShotDetailDialogProps) {
  const [assistantOpen, setAssistantOpen] = useState(false)
  const assistantTriggerRef = useRef<HTMLElement | null>(null)
  const toggleAssistant = (open: boolean) => {
    if (open) assistantTriggerRef.current = window.document.activeElement as HTMLElement | null
    setAssistantOpen(open)
    if (!open) requestAnimationFrame(() => assistantTriggerRef.current?.focus())
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !saving) {
          setAssistantOpen(false)
          onClose()
        }
      }}
      open={Boolean(row)}
    >
      <DialogContent
        aria-describedby={undefined}
        className={assistantOpen ? wideContentClassName : contentClassName}
        onEscapeKeyDown={(event) => {
          if (assistantOpen) {
            event.preventDefault()
            toggleAssistant(false)
          }
        }}
      >
        {row ? (
          <ShotDetail
            assistantOpen={assistantOpen}
            {...(onCreateNode ? { onCreateNode } : {})}
            {...(onUseCandidate ? { onUseCandidate } : {})}
            onOpenShotOnCanvas={onOpenShotOnCanvas}
            {...(onSaveShot ? { onSaveShot } : {})}
            onSelectShot={onSelectShot}
            openForEditing={openForEditing}
            saveOpensVideo={saveOpensVideo}
            continuity={continuity}
            key={row.shotId ?? row.index}
            onToggleAssistant={toggleAssistant}
            row={row}
            rows={rows}
            saving={saving}
            readOnly={readOnly}
            error={error}
            workflowId={workflowId}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function ShotDetail({
  assistantOpen,
  onCreateNode,
  onUseCandidate,
  onOpenShotOnCanvas,
  onSaveShot,
  onSelectShot,
  onToggleAssistant,
  openForEditing = false,
  saveOpensVideo = false,
  continuity = false,
  row,
  rows,
  saving = false,
  readOnly = false,
  error,
  workflowId,
}: Omit<ShotDetailDialogProps, 'onClose' | 'row'> & {
  assistantOpen: boolean
  onToggleAssistant(open: boolean): void
  row: ShotRow
}) {
  const m = useMessages()
  const [sourceOpen, setSourceOpen] = useState(openForEditing)
  // The shot's own text, edited here rather than hunted down in the whole
  // document: this is the row you opened, and it is where you are reading it.
  const editable = Boolean(onSaveShot && row.shotId)
  const editingDisabled = saving || readOnly
  const [editing, setEditing] = useState(editable && openForEditing)
  const [draft, setDraft] = useState<ShotDraft>(() => draftForRow(row))
  const startEditing = () => { setDraft(draftForRow(row)); setEditing(true) }
  const saveShot = async () => {
    if (row.shotId && await onSaveShot?.(row.shotId, draft)) {
      setEditing(false)
      if (saveOpensVideo) setSourceOpen(false)
    }
  }
  const shotEditor = (
    <fieldset disabled={editingDisabled} className="m-0 grid min-w-0 gap-2 border-0 p-0">
      <div className="flex items-center gap-2">
        <Input
          aria-label={m.series_studio_shot_edit_title()}
          className="h-8 min-w-0 flex-1"
          onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))}
          placeholder={m.series_studio_shot_edit_title()}
          value={draft.title ?? ''}
        />
        <Input
          aria-label={m.series_studio_shot_edit_duration()}
          className="h-8 w-28"
          inputMode="numeric"
          type="number"
          min={1}
          step={1}
          onChange={(event) => {
            const seconds = Number.parseInt(event.target.value, 10)
            setDraft((current) => {
              const { durationSeconds: _dropped, ...rest } = current
              return Number.isFinite(seconds) && seconds > 0 ? { ...rest, durationSeconds: seconds } : rest
            })
          }}
          placeholder={m.series_studio_shot_edit_duration()}
          value={draft.durationSeconds === undefined ? '' : String(draft.durationSeconds)}
        />
      </div>
      {continuity && row.shotId ? <ContinuationField shots={rows} shotId={row.shotId}
        value={draft.continues === undefined ? row.continues ? { shotId: row.continues.shotId, ...(row.continues.basis ? { basis: row.continues.basis } : {}) } : undefined : draft.continues ?? undefined}
        onChange={(continues) => setDraft((current) => ({ ...current, continues }))} /> : null}
      <Textarea
        aria-label={m.series_studio_shot_edit_body()}
        className="min-h-32 max-h-64 overflow-y-auto text-xs leading-6"
        placeholder={m.series_studio_shot_body_placeholder()}
        onChange={(event) => setDraft((current) => ({ ...current, body: event.target.value }))}
        value={draft.body}
      />
      <p className="m-0 text-xs leading-5 text-muted-foreground">{m.series_studio_shot_source_save_hint()}</p>
      <div className="flex items-center gap-2">
        <Button disabled={!draft.body.trim() || saving} onClick={saveShot} size="sm" type="button">
          {saving ? <Loader2 aria-hidden className="animate-spin" /> : null}
          {saveOpensVideo && !row.boundNodeId ? m.series_studio_shot_save_video() : m.series_studio_shot_edit_save()}
        </Button>
        <Button onClick={() => { setEditing(false); setDraft(draftForRow(row)) }} size="sm" type="button" variant="ghost">
          {m.series_studio_cancel()}
        </Button>
      </div>
    </fieldset>
  )
  const node = useCanvasStore((state) =>
    state.nodes.find((candidate) => candidate.id === row.boundNodeId))

  const run = useMutation({
    mutationFn: () => createWorkflowRun(workflowId, {
      // Running the shot's group runs its whole chain (first frame then
      // video); a lone node falls back to itself.
      selectedNodeId: row.boundGroupId ?? row.boundNodeId ?? '',
    }),
  })

  const composable = node && isMediaGenerationNode(node) ? node : undefined
  const running = row.state === 'running' || row.state === 'queued' || run.isPending

  return (
    <>
      <ShotDetailHeader onSelectShot={onSelectShot} row={row} rows={rows} disabled={editing || saving} />
      {error ? <p className="m-0 px-4 py-2 text-xs text-destructive" role="alert">{error}</p> : null}
      {run.error ? <p className="m-0 px-4 py-2 text-xs text-destructive" role="alert">{getErrorMessage(run.error, m.series_studio_flow_action_failed())}</p> : null}
      {row.shotId && row.candidateNodeIds?.length ? (
        <ShotCandidates
          disabled={editingDisabled}
          nodeIds={row.candidateNodeIds}
          onLocate={onOpenShotOnCanvas}
          {...(onUseCandidate ? { onUse: (nodeId: string) => onUseCandidate(row.shotId as string, nodeId) } : {})}
        />
      ) : null}
      {composable ? (
        // The AI conversation is a column of this dialog, not a popover:
        // a popover portals out of the dialog, lands over it, and the
        // dialog's scroll lock leaves the conversation unscrollable.
        <ComposerSurfaceProvider openAssistant={() => onToggleAssistant(true)}>
          <MediaTaskFormProvider
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            kind="node"
            node={composable}
            onRun={() => run.mutate()}
          >
            {() => (
              <>
                <div className={bodyClassName}>
                  <div className={cn(columnClassName, assistantOpen && 'hidden flex-col overflow-hidden lg:flex')}>
                    <MediaComposerShell
                      fillHeight={assistantOpen}
                      mode="expanded"
                      running={running}
                      submitLabel={m.series_studio_shot_run()}
                    />
                    <button
                      aria-expanded={sourceOpen}
                      className="mt-3 flex w-full flex-none items-center gap-1.5 rounded-md px-1 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                      onClick={() => setSourceOpen((open) => !open)}
                      type="button"
                    >
                      <ChevronDown
                        aria-hidden="true"
                        className={cn('size-3.5 transition-transform', sourceOpen ? undefined : '-rotate-90')}
                      />
                      {m.series_studio_shot_source_toggle()}
                    </button>
                    {sourceOpen ? (
                      <div
                        aria-label={m.series_studio_shot_source_toggle()}
                        className="max-h-[min(36dvh,320px)] flex-none overflow-y-auto overscroll-contain"
                        role="region"
                        tabIndex={0}
                      >
                        {editing ? shotEditor : (
                          <>
                            <p className={sourceClassName}>{row.body}</p>
                            {editable ? (
                              <Button disabled={editingDisabled} className="mt-1.5" onClick={startEditing} size="xs" type="button" variant="outline">
                                {m.series_studio_shot_edit()}
                              </Button>
                            ) : null}
                          </>
                        )}
                      </div>
                    ) : null}
                  </div>
                  {assistantOpen ? (
                    <aside className={assistantColumnClassName}>
                      <div className="flex flex-none border-b border-border px-3 py-1 lg:hidden">
                        <Button onClick={() => onToggleAssistant(false)} size="sm" variant="ghost">
                          <ChevronLeft aria-hidden />{m.node_form_ai_back_to_edit()}
                        </Button>
                      </div>
                      <NodeFormAssistantPanel active onClose={() => onToggleAssistant(false)} target={{ kind: 'node', nodeId: composable.id }} />
                    </aside>
                  ) : null}
                </div>
                <div className={cn(footerClassName, assistantOpen && 'hidden lg:flex')}>
                  <Button disabled={running || !composable.data.config.task?.prompt.trim()} onClick={() => run.mutate()} size="sm">
                    {run.isPending
                      ? <Loader2 aria-hidden="true" className="animate-spin" />
                      : <Play aria-hidden="true" />}
                    {m.series_studio_shot_run()}
                  </Button>
                  <Button
                    disabled={!row.boundGroupId && !row.boundNodeId}
                    onClick={() => onOpenShotOnCanvas(row.boundGroupId ?? row.boundNodeId ?? '')}
                    size="sm"
                    variant="ghost"
                  >
                    <ExternalLink aria-hidden="true" />
                    {m.series_studio_shot_open_canvas()}
                  </Button>
                </div>
              </>
            )}
          </MediaTaskFormProvider>
        </ComposerSurfaceProvider>
      ) : (
        <>
          <div className={bodyClassName}>
            <div className={columnClassName}>
              {editing ? shotEditor : <p className={sourceClassName}>{row.body}</p>}
            </div>
          </div>
          <div className={footerClassName}>
            <p className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
              {onCreateNode && row.shotId ? m.series_studio_shot_create_node_hint() : m.series_studio_shot_unbound_hint()}
            </p>
            {editable && !editing ? (
              <Button disabled={editingDisabled} onClick={startEditing} size="sm" type="button" variant="outline">
                {m.series_studio_shot_edit()}
              </Button>
            ) : null}
            {onCreateNode && row.shotId && !editing ? (
              <Button disabled={editingDisabled} onClick={() => onCreateNode(row.shotId as string)} size="sm" type="button" variant="ghost">
                {m.series_studio_shot_create_node()}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </>
  )
}

/** Nodes created for this shot that are not its video: what a concurrent creation leaves behind. */
function ShotCandidates({
  disabled,
  nodeIds,
  onLocate,
  onUse,
}: {
  disabled: boolean
  nodeIds: readonly string[]
  onLocate(nodeId: string): void
  onUse?(nodeId: string): void
}) {
  const m = useMessages()
  const nodes = useCanvasStore((state) => state.nodes)
  const titles = nodeIds.map((id) => nodes.find((node) => node.id === id)?.data.title ?? id)
  return (
    <div className="grid gap-1.5 border-b border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
      <p className="m-0 leading-5">{m.series_studio_shot_candidates_hint()}</p>
      <ul className="m-0 grid list-none gap-1 p-0">
        {nodeIds.map((nodeId, index) => (
          <li className="flex min-w-0 items-center gap-2" key={nodeId}>
            <span className="min-w-0 flex-1 truncate text-foreground-secondary">{titles[index]}</span>
            <Button onClick={() => onLocate(nodeId)} size="xs" type="button" variant="ghost">
              {m.series_studio_shot_locate_candidate()}
            </Button>
            {onUse ? (
              <Button disabled={disabled} onClick={() => onUse(nodeId)} size="xs" type="button" variant="outline">
                {m.series_studio_shot_use_candidate_short()}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  )
}

function ShotDetailHeader({
  disabled,
  onSelectShot,
  row,
  rows,
}: {
  disabled: boolean
  onSelectShot(index: number): void
  row: ShotRow
  rows: readonly ShotRow[]
}) {
  const m = useMessages()
  const position = rows.findIndex((candidate) => candidate.index === row.index)
  const previous = position > 0 ? rows[position - 1] : undefined
  const next = position >= 0 ? rows[position + 1] : undefined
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
    <DialogHeader className={headerClassName}>
      <span className="flex-none font-mono text-caption tabular-nums text-foreground-quaternary">
        {String(row.index).padStart(2, '0')}
      </span>
      <DialogTitle className="min-w-0 flex-1 truncate text-sm font-semibold">
        {row.title ?? m.series_studio_shot_detail_title({ index: row.index })}
      </DialogTitle>
      {row.durationSeconds ? (
        <span className="flex-none font-mono text-caption tabular-nums text-muted-foreground">
          {`${row.durationSeconds}s`}
        </span>
      ) : null}
      <span className="flex flex-none items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden="true" className={cn('size-1.5 rounded-full', stateDotClassName[row.state])} />
        {stateLabel[row.state]}
      </span>
      {/* The table is behind the dialog, so walking the storyboard
          happens here instead of closing and reopening per shot. */}
      <div className="flex flex-none items-center">
        <Button
          aria-label={m.series_studio_shot_previous()}
          disabled={disabled || !previous}
          onClick={() => previous && onSelectShot(previous.index)}
          size="icon-sm"
          variant="ghost"
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <Button
          aria-label={m.series_studio_shot_next()}
          disabled={disabled || !next}
          onClick={() => next && onSelectShot(next.index)}
          size="icon-sm"
          variant="ghost"
        >
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
    </DialogHeader>
  )
}

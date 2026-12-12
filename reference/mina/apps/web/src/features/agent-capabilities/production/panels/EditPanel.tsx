import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { editDurationMs, editTimeline, offsetAtSource, type EditClip, type Take } from '@mina/contracts/modules/production/edit-protocol'
import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Separator } from '@mina/ui/components/separator'
import { Spinner } from '@mina/ui/components/spinner'
import { AlertCircle, Check, Clock3, Download, History, PanelTop, Play, Redo2, Save, Undo2 } from 'lucide-react'
import { toast } from 'sonner'

import { useMessages } from '../../../../app/i18n-provider'
import { MediaVideo } from '../../../../components/media/MediaVideo'
import { getErrorMessage } from '../../../../lib/http'
import type { WorkspacePanelProps } from '../../../agent-session/domain/panel-registry'
import { AskAgent, DirectAction, Section, StatusDot } from './shared'
import { PanelFrame } from './PanelFrame'
import { EditConflictDialog, EditHistoryDialog } from '../editing/EditDialogs'
import { ClipActions } from '../editing/ClipActions'
import { EditTimeline } from '../editing/EditTimeline'
import { TakeBin, TakePicker } from '../editing/TakeBin'
import { VirtualPlayer, type VirtualPlayerHandle } from '../editing/VirtualPlayer'
import { atTimeline, clipFromTake, createPlaybackClock, splitClip, trimAtPlayhead, takeResource, timecode, trimClip } from '../editing/timeline'
import { useEditDocument, useTakes } from '../editing/use-edit-document'

const useWideViewport = () => {
  const [wide, setWide] = useState(() => typeof window === 'undefined' || window.matchMedia('(min-width: 1024px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)')
    const update = () => setWide(query.matches)
    update(); query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return wide
}

const statusLabel = (m: ReturnType<typeof useMessages>, status: 'loading' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict', version?: number, state?: 'draft' | 'review' | 'finalized') => {
  if (status === 'loading') return m.agent_edit_status_new()
  if (status === 'dirty') return m.agent_edit_status_dirty()
  if (status === 'saving') return m.agent_edit_status_saving()
  if (status === 'error') return m.agent_edit_status_error()
  if (status === 'conflict') return m.agent_edit_status_conflict()
  return version ? m.agent_edit_status_saved({ version }) : state === 'finalized' ? m.agent_edit_status_finalized() : state === 'review' ? m.agent_edit_status_review() : m.agent_edit_status_draft()
}

const statusTone = (status: ReturnType<typeof useEditDocument>['status']): 'done' | 'working' | 'attention' | 'failed' | 'idle' =>
  status === 'saved' ? 'done' : status === 'saving' || status === 'loading' ? 'working' : status === 'error' ? 'failed' : status === 'conflict' ? 'attention' : 'idle'

function EditTimelineDropZone({ children }: { children: ReactNode }) {
  const drop = useDroppable({ id: 'edit-timeline', data: { kind: 'timeline' } })
  return <div ref={drop.setNodeRef} className={drop.isOver ? 'rounded-lg ring-2 ring-primary/40' : undefined}>{children}</div>
}

function FinalPreview({ mediaObjectId }: { mediaObjectId?: string }) {
  const m = useMessages()
  if (!mediaObjectId) return <div className="grid aspect-video place-items-center rounded-lg bg-media-viewer text-sm text-muted-foreground"><PanelTop className="size-5" />{m.agent_edit_final_empty()}</div>
  return <MediaVideo controls playsInline preload="metadata" resource={takeResource(mediaObjectId)} className="aspect-video w-full rounded-lg bg-media-viewer object-contain" />
}

export function EditPanel({ session, onPoint, onAsk, onEstimate, onAct }: WorkspacePanelProps) {
  const m = useMessages()
  const wide = useWideViewport()
  return <PanelFrame session={session} empty={m.agent_edit_title()}>{view => <EditBody session={session} view={view} wide={wide} onPoint={onPoint} onAsk={onAsk} onEstimate={onEstimate} onAct={onAct} />}</PanelFrame>
}

type EditBodyProps = Omit<WorkspacePanelProps, 'artifact'> & { view: import('../production-view').ProductionView; wide: boolean }

function EditBody({ session, view, wide, onAsk, onEstimate, onAct }: EditBodyProps) {
  const m = useMessages()
  const playerRef = useRef<VirtualPlayerHandle>(null)
  const dragging = useRef(false)
  const clock = useMemo(createPlaybackClock, [session.id])
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [replaceShot, setReplaceShot] = useState<string | null>(null)
  const [replaceClip, setReplaceClip] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [pendingSeek, setPendingSeek] = useState<number | null>(null)
  const [showFinal, setShowFinal] = useState(Boolean(view.overview.finalCut?.mediaObjectId))
  const takesQuery = useTakes(session.id)
  const takes = useMemo(() => takesQuery.data?.pages.flatMap(page => page.items) ?? [], [takesQuery.data])
  const initialDraft = takesQuery.data?.pages[0]?.draft
  const edit = useEditDocument(session.id, initialDraft)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor, {
    coordinateGetter: sortableKeyboardCoordinates, keyboardCodes: { start: ['Enter'], end: ['Enter'], cancel: ['Escape'] },
  }))
  const labels = useMemo(() => new Map(view.overview.shots.map(shot => [shot.id, `#${shot.index}${shot.title ? ` · ${shot.title}` : ''}`])), [view.overview.shots])
  const draft = edit.draft
  const currentClip = draft && selected.size === 1 ? draft.clips.find(clip => selected.has(clip.id)) : undefined
  const unviewed = takes.filter(take => !take.viewed).length
  const targetMs = view.overview.targetSeconds ? view.overview.targetSeconds * 1000 : undefined
  const durationMs = draft ? editDurationMs(draft) : 0
  const finalReady = view.overview.finalCut?.status === 'succeeded' && view.overview.finalCut.mediaObjectId
  const finalized = edit.current?.state === 'finalized'
  const canExport = finalized && edit.status === 'saved' && Boolean(draft?.clips.length)

  useEffect(() => {
    if (showFinal || pendingSeek === null || !draft || !playerRef.current) return
    playerRef.current.seek(pendingSeek)
    clock.set(pendingSeek)
    setPendingSeek(null)
  }, [clock, draft, pendingSeek, showFinal])


  useEffect(() => {
    if (!draft) return
    setSelected(previous => new Set([...previous].filter(id => draft.clips.some(clip => clip.id === id))))
  }, [draft])

  const updateClip = (id: string, update: (clip: EditClip) => EditClip, record = true) => edit.change(document => ({ ...document, clips: document.clips.map(clip => clip.id === id ? update(clip) : clip) }), record)
  const removeSelected = () => {
    if (!draft || !selected.size) return
    edit.change(document => ({ ...document, clips: document.clips.filter(clip => !selected.has(clip.id)) }))
    setSelected(new Set())
  }
  const previewAt = (clip: EditClip, sourceMs: number) => {
    if (!draft) return
    const index = draft.clips.findIndex(item => item.id === clip.id)
    if (index < 0) return
    // The gesture sends its next clip, rather than translating through a stale draft.
    const fps = takes.find(take => take.mediaObjectId === clip.take.mediaObjectId)?.fps ?? 30
    const source = Math.max(clip.in, Math.min(sourceMs, clip.out - 1000 / fps))
    const timelineMs = (editTimeline(draft)[index]?.start ?? 0) + offsetAtSource(clip, source)
    setShowFinal(false); setPendingSeek(timelineMs)
  }
  const trimAtCursor = (edge: 'in' | 'out') => {
    if (!draft || !currentClip) return
    const next = trimAtPlayhead(draft, currentClip.id, edge, playerRef.current?.position() ?? clock.get(), takes)
    if (next) { playerRef.current?.pause(); updateClip(next.id, () => next); setShowFinal(false) }
  }
  const seekPreview = (ms: number) => {
    setShowFinal(false); setPendingSeek(ms)
    playerRef.current?.pause(); playerRef.current?.seek(ms); clock.set(ms)
  }
  const splitAtPlayhead = () => {
    if (!draft) return
    const rightId = `clip_${crypto.randomUUID()}`
    const next = splitClip(draft, playerRef.current?.position() ?? clock.get(), takes, rightId)
    if (!next) return
    edit.change(next); setSelected(new Set([rightId]))
  }
  const keydown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!wide || !draft || dragging.current || event.defaultPrevented || event.nativeEvent.isComposing) return
    const target = event.target
    if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target)
      || target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], [role="dialog"], [role="menu"]')) return
    const key = event.key.toLowerCase(), command = event.metaKey || event.ctrlKey
    if (command && key === 'z') { event.preventDefault(); if (event.shiftKey) edit.redo(); else edit.undo(); return }
    if (event.ctrlKey && key === 'y') { event.preventDefault(); edit.redo(); return }
    if (command && key === 'b') { event.preventDefault(); splitAtPlayhead(); return }
    if (command || event.altKey) return
    if (key === 'delete' || key === 'backspace') { if (selected.size) { event.preventDefault(); removeSelected() } return }
    const interactive = target.closest('button, [role="slider"], [role="spinbutton"]')
    if (interactive && !target.closest('[data-edit-timeline]') && !['j', 'k', 'l', 'i', 'o'].includes(key)) return
    if (event.code === 'Space') { event.preventDefault(); playerRef.current?.toggle() }
    else if (key === 'j') { event.preventDefault(); playerRef.current?.shuttle(-1) }
    else if (key === 'k') { event.preventDefault(); playerRef.current?.pause() }
    else if (key === 'l') { event.preventDefault(); playerRef.current?.play(1.5) }
    else if (key === 'arrowleft' || key === 'arrowright') {
      event.preventDefault(); playerRef.current?.pause()
      const position = playerRef.current?.position() ?? 0, point = atTimeline(draft, position)
      const fps = takes.find(take => take.mediaObjectId === point?.clip.take.mediaObjectId)?.fps ?? 30
      playerRef.current?.seek(position + (key === 'arrowright' ? 1 : -1) * 1000 / fps)
    } else if (key === 'i' || key === 'o') {
      event.preventDefault(); trimAtCursor(key === 'i' ? 'in' : 'out')
    }
  }

  const onDragEnd = (event: DragEndEvent) => {
    dragging.current = false
    if (!wide || !draft || !event.over) return
    const active = event.active.data.current
    if (active?.kind === 'take') {
      if (draft.clips.length >= 120) return
      const take = active.take as Take
      const clip = clipFromTake(take)
      if (!clip) return
      const overId = event.over?.id ? String(event.over.id) : ''
      const targetIndex = draft.clips.findIndex(item => item.id === overId)
      edit.change(document => {
        const index = targetIndex >= 0 ? targetIndex : document.clips.length
        return { ...document, clips: [...document.clips.slice(0, index), clip, ...document.clips.slice(index)] }
      })
      setSelected(new Set([clip.id]))
      return
    }
    if (active?.kind !== 'clip' || !event.over || event.active.id === event.over.id) return
    const from = draft.clips.findIndex(clip => clip.id === String(event.active.id))
    const to = draft.clips.findIndex(clip => clip.id === String(event.over?.id))
    if (from < 0 || to < 0 || from === to) return
    edit.change(document => ({ ...document, clips: arrayMove(document.clips, from, to) }))
    edit.checkpoint()
  }

  const addTake = (take: Take) => {
    if (!wide || !draft || draft.clips.length >= 120) return
    const clip = clipFromTake(take)
    if (!clip) return
    edit.change(document => ({ ...document, clips: [...document.clips, clip] }))
    setSelected(new Set([clip.id])); setShowFinal(false)
  }
  const chooseTake = (take: Take, clipId = replaceClip) => {
    if (!clipId || !draft) return
    updateClip(clipId, clip => {
      const duration = take.durationMs ?? clip.out
      const bounded = trimClip(trimClip({ ...clip, in: 0, out: duration }, 'in', clip.in, duration, take.fps), 'out', clip.out, duration, take.fps)
      return { ...bounded, shotId: take.shotId, take: { mediaObjectId: take.mediaObjectId, taskId: take.taskId, nodeId: take.nodeId }, lastEditedBy: 'person' }
    })
    setReplaceShot(null); setReplaceClip(null)
  }
  const exportAction = { tool: 'render_final_cut', args: {} }
  const editSelection = [{ kind: 'edit', id: session.id, label: m.agent_edit_title() }]

  if (!draft && edit.status === 'error') return <div role="alert" className="grid min-h-48 place-items-center rounded-xl border border-destructive/20 bg-destructive/5 p-6 text-center">
    <div className="grid max-w-md justify-items-center gap-3">
      <AlertCircle className="size-5 text-destructive" />
      <div className="grid gap-1">
        <p className="m-0 text-sm font-medium">{m.agent_edit_load_failed()}</p>
        <p className="m-0 break-words text-xs text-muted-foreground">{getErrorMessage(edit.error, m.agent_action_failed())}</p>
      </div>
      <Button size="sm" variant="outline" disabled={edit.retrying} onClick={() => void edit.retry()}>
        {edit.retrying ? <Spinner className="size-3.5" /> : null}{m.agent_edit_retry()}
      </Button>
    </div>
  </div>
  if (!draft || edit.status === 'loading') return <div role="status" className="grid h-48 place-items-center"><Spinner className="size-4" /></div>

  return <div className="grid min-w-0 gap-4 outline-none" role="region" aria-label={m.agent_edit_title()} tabIndex={0} onKeyDown={keydown} data-testid="edit-workbench">
    <div className="flex flex-wrap items-start gap-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2"><h2 className="m-0 text-base font-semibold tracking-tight">{m.agent_edit_title()}</h2><Badge variant={edit.current?.state === 'finalized' ? 'default' : 'secondary'}>{edit.current?.state === 'finalized' ? m.agent_edit_status_finalized() : edit.current?.state === 'review' ? m.agent_edit_status_review() : m.agent_edit_status_draft()}</Badge></div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1"><StatusDot tone={statusTone(edit.status)} label={statusLabel(m, edit.status, edit.current?.version, edit.current?.state)} /><span className="text-xs text-muted-foreground">{edit.current ? m.agent_edit_version({ version: edit.current.version }) : m.agent_edit_status_new()}</span></div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1">
        <Button size="sm" variant="ghost" disabled={!edit.canUndo || !wide} aria-label={m.agent_edit_undo()} onClick={edit.undo}><Undo2 />{m.agent_edit_undo()}</Button>
        <Button size="sm" variant="ghost" disabled={!edit.canRedo || !wide} aria-label={m.agent_edit_redo()} onClick={edit.redo}><Redo2 />{m.agent_edit_redo()}</Button>
        <Button size="sm" variant="ghost" disabled={!['dirty', 'error'].includes(edit.status)} onClick={() => void edit.flush()}><Save />{edit.status === 'error' ? m.agent_edit_retry() : m.agent_edit_save()}</Button>
        <Button size="sm" variant="ghost" onClick={() => setHistoryOpen(true)}><History />{m.agent_edit_history()}</Button>
      </div>
    </div>

    <div className="grid gap-2 rounded-xl bg-surface-container-low p-2">
      {finalReady ? <div className="flex justify-end"><Button size="sm" variant="ghost" onClick={() => setShowFinal(previous => !previous)}>{showFinal ? <Play /> : <PanelTop />}{showFinal ? m.agent_edit_title() : m.agent_edit_final_preview()}</Button></div> : null}
      {showFinal && finalReady ? <FinalPreview mediaObjectId={view.overview.finalCut!.mediaObjectId!} /> : <VirtualPlayer ref={playerRef} edit={draft} takes={takes} onTime={clock.set} />}
      {view.overview.finalCut?.sourceEdit ? <p className="m-0 text-xs text-muted-foreground">{m.agent_edit_exported_from({ version: view.overview.finalCut.sourceEdit.version })}</p> : null}
    </div>

    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
      <span className="inline-flex items-center gap-1"><Clock3 className="size-3.5" />{m.agent_edit_duration({ duration: timecode(durationMs) })}</span>
      <span>{targetMs ? `${m.agent_edit_target({ duration: timecode(targetMs) })} · ${durationMs >= targetMs ? m.agent_edit_target_long({ duration: timecode(durationMs - targetMs) }) : m.agent_edit_target_short({ duration: timecode(targetMs - durationMs) })}` : m.agent_edit_target_unknown()}</span>
      {unviewed ? <span className="text-warning">{m.agent_edit_unviewed_count({ count: unviewed })}</span> : null}
      {view.overview.edit?.unusedNewTakes ? <span className="text-warning">{m.agent_edit_new_takes({ count: view.overview.edit.unusedNewTakes })}</span> : null}
      {view.overview.edit?.missing.length ? <span className="text-destructive">{m.agent_edit_missing_count({ count: view.overview.edit.missing.length })}</span> : null}
    </div>

    {!wide ? <div className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{m.agent_edit_mobile_readonly()}</div> : null}

    <DndContext sensors={wide ? sensors : []} collisionDetection={closestCenter}
      accessibility={{ screenReaderInstructions: { draggable: m.agent_edit_reorder_keyboard() } }}
      onDragStart={() => { dragging.current = true; playerRef.current?.pause() }} onDragCancel={() => { dragging.current = false }} onDragEnd={onDragEnd}>
      <Section title={m.agent_edit_timeline()}>
        {wide ? <ClipActions edit={draft} takes={takes} {...(currentClip ? { clip: currentClip } : {})} count={selected.size} clock={clock}
          onTrim={trimAtCursor} onSplit={splitAtPlayhead} onDelete={removeSelected} onReplace={() => { if (currentClip?.shotId) { setReplaceClip(currentClip.id); setReplaceShot(currentClip.shotId) } }}
          onChange={clip => updateClip(clip.id, () => clip)} /> : null}
        <EditTimelineDropZone><EditTimeline edit={draft} takes={takes} selected={selected} editable={wide} clock={clock} onSelect={(id, additive) => setSelected(previous => additive ? new Set(previous.has(id) ? [...previous].filter(item => item !== id) : [...previous, id]) : new Set([id]))} onTrim={clip => updateClip(clip.id, () => clip, false)} onBegin={() => { playerRef.current?.pause(); edit.begin() }} onEnd={edit.checkpoint} onCancel={edit.cancel} onPreview={previewAt} onSeek={seekPreview} /></EditTimelineDropZone>
      </Section>

      <div className="grid gap-3 rounded-lg border border-border/70 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">{m.agent_edit_takes()}</span>
        </div>
        <TakeBin sessionId={session.id} labels={labels} draggable={wide} disabled={!wide || draft.clips.length >= 120} {...(currentClip?.take.mediaObjectId ? { selectedMediaId: currentClip.take.mediaObjectId } : {})} onChoose={addTake} />
      </div>
    </DndContext>

    <Separator />
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={!draft.clips.length || edit.status === 'saving' || edit.status === 'conflict'} onClick={() => void edit.finalize().then(ok => { if (ok) toast.success(m.agent_edit_status_finalized()) })}><Check />{m.agent_edit_finalize()}</Button>
        <DirectAction action={exportAction} label={m.agent_edit_export()} icon={<Download />} onEstimate={onEstimate} onAct={onAct} variant="default" disabled={!canExport} />
        <span className="flex-1" />
        {edit.current?.finalizedBy === 'agent' ? <span className="text-xs text-muted-foreground">{m.agent_edit_finalized_by_agent()}</span> : null}
      </div>
      <AskAgent placeholder={m.agent_edit_ask_placeholder()} selection={selected.size ? [...selected].map(id => ({ kind: 'edit_clip', id, label: m.agent_edit_title() })) : editSelection} onAsk={onAsk} />
    </div>

    <TakePicker sessionId={session.id} labels={labels} shotId={replaceShot} {...(currentClip?.take.mediaObjectId ? { selectedMediaId: currentClip.take.mediaObjectId } : {})} onChoose={chooseTake} onClose={() => { setReplaceShot(null); setReplaceClip(null) }} />
    {edit.collision ? <EditConflictDialog collision={edit.collision} onResolve={edit.resolve} /> : null}
    <EditHistoryDialog sessionId={session.id} open={historyOpen} onClose={() => setHistoryOpen(false)} onRestore={restored => edit.change(restored)} />
    {edit.error ? <p className="m-0 text-xs text-destructive" role="alert">{getErrorMessage(edit.error, m.agent_action_failed())}</p> : null}
  </div>
}

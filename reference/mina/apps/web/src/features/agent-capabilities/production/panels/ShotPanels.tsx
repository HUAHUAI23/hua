import { useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { insertStoryboardShot, removeStoryboardShots, replaceStoryboardShot, type StoryboardEditResult } from '@mina/contracts/modules/series/storyboard-edit'
import { normalizeStoryboardText, parseStoryboardProtocol, type StoryboardContinuation } from '@mina/contracts/modules/series/storyboard-protocol'
import { referenceShotsOf } from '@mina/contracts/modules/reference-video'
import type { StoryAsset } from '@mina/contracts/modules/story-assets'
import type { NodeOutputResource } from '@mina/contracts/modules/tasks'
import { ChevronLeft, ChevronRight, Clapperboard, Link2, MessageSquarePlus, MoreHorizontal, Pencil, Play, Plus, RefreshCw, Scissors, Sparkles, Trash2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@mina/ui/components/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Spinner } from '@mina/ui/components/spinner'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'

import { useMessages } from '../../../../app/i18n-provider'
import { MediaImage } from '../../../../components/media/MediaImage'
import { MediaVideo } from '../../../../components/media/MediaVideo'
import { getErrorMessage } from '../../../../lib/http'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { agentKeys } from '../../../agent-plaza/api/agent-keys'
import type { WorkspacePanelProps } from '../../../agent-session/domain/panel-registry'
import { saveStoryDocument } from '../../../series-studio/api/story-documents.client'
import { ContinuationField } from '../../../series-studio/components/episode/ContinuationField'
import { unreadContinuationText } from '../../../series-studio/domain/continuation-text'
import { useStoryAssets } from '../../../story-assets/hooks/use-story-assets'
import { MediaComposerShell } from '../../../workflow-canvas/composer/blocks/MediaComposerShell'
import { ComposerSurfaceProvider } from '../../../workflow-canvas/composer/composer-surface'
import { MediaTaskFormProvider } from '../../../workflow-canvas/composer/media-task-form'
import { isMediaGenerationNode } from '../../../workflow-canvas/domain/canvas-node-types'
import { useCanvasStore } from '../../../workflow-canvas/store/canvas-store'
import { useReference } from '../api/references-client'
import { useGenerationSettingsEditor } from '../generation-settings'
import { videoSelection, type ProductionShot, type ProductionView } from '../production-view'
import { RealPersonFix } from '../real-person'
import { useShotCanvas } from '../use-shot-canvas'
import { useDocumentBody } from './DocumentPanels'
import { PanelFrame } from './PanelFrame'
import { ReferenceSpan } from './reference-span'
import { AskAgent, DirectAction, Section, StatusDot, type Tone } from './shared'

const videoResource = (mediaObjectId: string): NodeOutputResource => ({ id: mediaObjectId, kind: 'video', role: 'generated_video', index: 0, url: `mina://media/${mediaObjectId}`, mediaObjectId })

/** A shot's state in one word, and how much it asks for a look. */
export const shotState = (m: WebMessages, shot: ProductionShot | undefined): { tone: Tone; label: string } => {
  if (!shot || shot.status === 'not_compiled') return { tone: 'idle', label: m.agent_production_shot_not_compiled() }
  if (shot.status === 'running') {
    if (shot.waitingFor) return { tone: 'working', label: shot.waitingForIndex
      ? m.agent_production_shot_waiting_index({ index: shot.waitingForIndex }) : m.agent_production_shot_waiting() }
    const phases = {
      preparing: m.agent_production_shot_preparing, queued: m.agent_production_shot_queued,
      submitting: m.agent_production_shot_submitting, submitted: m.agent_production_shot_submitted,
      receiving: m.agent_production_shot_receiving, reconciling: m.agent_production_shot_reconciling,
    }
    return { tone: 'working', label: shot.phase ? phases[shot.phase]() : m.agent_production_shot_running() }
  }
  if (shot.status === 'failed') return shot.rejection === 'real_person'
    ? { tone: 'attention', label: m.agent_production_shot_real_person() }
    : shot.rejection === 'continued_tail' ? { tone: 'attention', label: m.agent_production_shot_tail_rejected_short() }
      : { tone: 'failed', label: m.agent_production_shot_failed() }
  if (shot.stale) return { tone: 'attention', label: m.agent_production_shot_stale() }
  return shot.status === 'succeeded' ? { tone: 'done', label: m.agent_production_shot_done() } : { tone: 'idle', label: m.agent_production_shot_ready() }
}

/** Which earlier shot this one opens on, and how its video stands against that one: the same line in every place a shot is shown. */
function ContinuesNote({ shot, view, className }: { shot: ProductionShot | undefined; view: ProductionView; className?: string }) {
  const m = useMessages()
  if (shot?.continuationUnread && !shot.continues) return <span className={cn('flex min-w-0 items-center gap-1 text-xs text-warning', className)} title={unreadContinuationText(m, shot.continuationUnread)}>
    <Link2 aria-hidden="true" className="size-3 flex-none" />
    <span className="min-w-0 truncate">{m.shot_continuation_unread()}</span>
  </span>
  if (!shot?.continues) return null
  const index = String(view.overview.shots.find(entry => entry.id === shot.continues?.shot)?.index ?? shot.continues.shot)
  return <span className={cn('flex min-w-0 items-center gap-1 text-xs text-muted-foreground', className)} title={[shot.continues.basis, shot.continues.between ? m.shot_continuation_between_hint() : ''].filter(Boolean).join('\n') || undefined}>
    <Link2 aria-hidden="true" className="size-3 flex-none" />
    <span className="min-w-0 truncate">{m.agent_production_shot_continues({ index })}
      {shot.continues.between ? <span className="text-warning"> · {m.shot_continuation_between({ count: shot.continues.between })}</span> : null}
      {shot.waitingFor ? <span> · {m.agent_production_shot_waiting()}</span>
        : shot.renderedWithoutContinuation ? <span className="text-warning"> · {m.series_studio_shot_not_continued()}</span>
        : shot.continuedFromEarlierVersion ? <span className="text-warning"> · {m.agent_production_shot_continued_earlier()}</span> : null}</span>
  </span>
}

const staleText = (m: WebMessages, reason: NonNullable<ProductionShot['staleReasons']>[number]): string =>
  reason === 'shot_changed' ? m.agent_production_shot_stale_text() : reason === 'reference_changed' ? m.agent_production_shot_stale_reference()
    : reason === 'reference_video_changed' ? m.agent_production_shot_stale_reference_video()
      : reason === 'continuity_changed' ? m.agent_production_shot_stale_continuity()
        : reason === 'continuation_unlinked' ? m.agent_production_shot_stale_unlinked() : m.agent_production_shot_stale_style()

/** `9:16` → a CSS aspect ratio; a frame not yet set reads as landscape. */
const aspectOf = (aspect: string | undefined): string => {
  const [w, h] = (aspect ?? '16:9').split(':').map(Number)
  return w && h ? `${w} / ${h}` : '16 / 9'
}

/** Taller than wide: shown narrower so the preview does not crowd the dialog. */
const portraitAspect = (aspect: string | undefined): boolean => {
  const [w, h] = (aspect ?? '16:9').split(':').map(Number)
  return Boolean(w && h && h > w)
}

/** Ref → the image that stands for it now, for the small portraits beside a shot. */
const useRefImages = (projectId: string) => {
  const assets = useStoryAssets({ type: 'project', id: projectId })
  return useMemo(() => {
    const images = new Map<string, { mediaObjectId: string; label: string }>()
    for (const asset of assets.data ?? [] as StoryAsset[]) {
      const pick = (variantId?: string) => {
        const pool = asset.images.filter(image => !variantId || image.variantId === variantId)
        return pool.find(image => image.isPrimary) ?? pool[0]
      }
      const base = asset.variants.find(variant => variant.isDefault) ?? asset.variants[0]
      const cover = pick(base?.id) ?? pick()
      if (cover) images.set(asset.refKey, { mediaObjectId: cover.mediaObjectId, label: asset.name })
      for (const variant of asset.variants) {
        const image = pick(variant.id)
        if (image) images.set(variant.refKey, { mediaObjectId: image.mediaObjectId, label: `${asset.name} · ${variant.title}` })
      }
    }
    return images
  }, [assets.data])
}

function RefPortraits({ refs, images }: { refs: readonly string[] | undefined; images: ReturnType<typeof useRefImages> }) {
  const shown = (refs ?? []).flatMap(ref => { const image = images.get(ref); return image ? [{ ref, ...image }] : [] }).slice(0, 5)
  if (!shown.length) return null
  return <span className="flex flex-none -space-x-1.5">
    {shown.map(image => <span key={image.ref} title={image.label} className="size-5 overflow-hidden rounded-full bg-muted ring-2 ring-sidebar">
      <MediaImage alt={image.label} loading="lazy" source={{ type: 'media', media: { mediaObjectId: image.mediaObjectId, url: '' } }} className="size-full object-cover" />
    </span>)}
  </span>
}

/**
 * Out-of-date compiled shots, and one click to bring them up to date. The agent does this itself
 * when it next acts; this is for changes the person made directly. Compiling costs nothing, so it
 * runs at once; prompts edited by hand are kept.
 */
function StaleShots({ view, onEstimate, onAct }: Pick<WorkspacePanelProps, 'onEstimate' | 'onAct'> & { view: ProductionView }) {
  const m = useMessages()
  const stale = view.overview.shots.filter(shot => shot.stale && shot.status !== 'running')
  if (!stale.length) return null
  const waiting = [...new Set(stale.flatMap(shot => shot.waitingImages ?? []))]
  const gaps = [...new Set(stale.flatMap(shot => shot.visualGaps ?? []))]
  return <span className="ml-auto flex items-center gap-2">
    <StatusDot tone="attention" label={m.agent_production_shots_stale({ count: stale.length })} />
    {waiting.length ? <span className="text-xs text-warning">{m.agent_visual_waiting({ names: waiting.join(' · ') })}</span> : null}
    <DirectAction action={{ tool: 'compile_shots', args: { scope: 'stale', ...(gaps.length ? { visualImpact: 'independent' } : {}) } }} label={m.agent_production_shots_update()} icon={<RefreshCw />}
      disabled={Boolean(waiting.length)} confirm={gaps.length ? m.agent_visual_compile_existing({ names: gaps.join(' · ') }) : undefined}
      onEstimate={onEstimate} onAct={onAct} variant="ghost" />
  </span>
}

type Opened = { shotId: string; focus: 'storyboard' | 'video'; editing?: boolean }

/**
 * Writes to the storyboard document: one shot's text, a shot added or removed. Every write goes
 * through the document's own version check, so an edit made elsewhere meanwhile is not lost.
 */
const useStoryboardWriter = (view: ProductionView) => {
  const m = useMessages()
  const client = useQueryClient()
  const document = view.overview.storyboard
  const body = useDocumentBody(document)
  const [saving, setSaving] = useState(false)
  const write = async (result: StoryboardEditResult): Promise<boolean> => {
    if (!document) return false
    if (!result.ok) { toast.error(m.agent_production_shot_save_invalid()); return false }
    setSaving(true)
    try {
      await saveStoryDocument(document.id, { content: result.content, expectedVersion: document.version })
      await client.invalidateQueries({ queryKey: [...agentKeys.all, 'workspace'] })
      return true
    } catch (error) { toast.error(getErrorMessage(error, m.agent_action_failed())); return false } finally { setSaving(false) }
  }
  return {
    body, saving,
    replace: (shotId: string, draft: { body: string; title?: string; durationSeconds?: number; continues?: StoryboardContinuation | null }) => body.data === undefined ? Promise.resolve(false) : write(replaceStoryboardShot(body.data, shotId, draft)),
    /** Adds an empty shot after the given one (or at the end) and returns its id. */
    insert: async (afterShotId?: string): Promise<string | undefined> => {
      if (body.data === undefined) return undefined
      const result = insertStoryboardShot(body.data, { ...(afterShotId ? { afterShotId } : {}), draft: { body: '' } })
      return await write(result) && result.ok ? result.shotId : undefined
    },
    remove: (shotId: string) => body.data === undefined ? Promise.resolve(false) : write(removeStoryboardShots(body.data, [shotId])),
  }
}

/** The shots in order as written: what each shows, how long, who is in it, and how far its video is. */
export function StoryboardPanel(props: WorkspacePanelProps) {
  const m = useMessages()
  return <PanelFrame session={props.session} empty={m.agent_production_storyboard_empty()}>{view => <StoryboardBody {...props} view={view} />}</PanelFrame>
}

function StoryboardBody({ view, onPoint, ...actions }: WorkspacePanelProps & { view: ProductionView }) {
  const m = useMessages()
  const writer = useStoryboardWriter(view)
  const body = writer.body
  const images = useRefImages(view.workspace.projectId)
  const [opened, setOpened] = useState<Opened>()
  const shots = useMemo(() => body.data ? parseStoryboardProtocol(body.data).value : [], [body.data])
  if (!view.overview.storyboard) return <p className="m-0 py-2 text-sm text-muted-foreground">{m.agent_production_storyboard_empty()}</p>
  if (body.isPending) return <Spinner className="size-4 text-muted-foreground" />
  const min = view.overview.video?.minSeconds, max = view.overview.video?.maxSeconds
  const secondsOf = (shot: typeof shots[number]): number | undefined => shot.duration?.kind === 'seconds' ? shot.duration.seconds : undefined
  const total = shots.reduce((sum, shot) => sum + (secondsOf(shot) ?? 0), 0)
  const target = view.overview.targetSeconds
  const outside = (seconds: number | undefined): boolean => seconds !== undefined && min !== undefined && max !== undefined && (seconds < min || seconds > max)
  const facts = new Map(view.overview.shots.map(shot => [shot.id, shot]))
  return <div className="grid gap-3">
    <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
      <p className="m-0 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground tabular-nums">
        <span>{m.agent_production_storyboard_total({ count: shots.length, total })}</span>
        {target ? <span className={total !== target ? 'text-warning' : undefined}>{m.agent_production_storyboard_target({ target })}</span> : null}
      </p>
      <StaleShots view={view} onEstimate={actions.onEstimate} onAct={actions.onAct} />
    </div>
    <ol className="m-0 grid list-none gap-1.5 p-0">
      {shots.map(shot => {
        const fact = shot.shotId ? facts.get(shot.shotId) : undefined
        const state = shotState(m, fact)
        const seconds = secondsOf(shot)
        return <li key={shot.shotId ?? shot.index} className="group relative">
          <button type="button" disabled={!shot.shotId} onClick={() => shot.shotId && setOpened({ shotId: shot.shotId, focus: 'storyboard' })}
            className="grid w-full min-w-0 grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2 rounded-lg bg-background px-3 py-3 text-left shadow-xs transition-shadow enabled:hover:shadow-md focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
            <span className="pt-px text-xs text-muted-foreground tabular-nums">#{shot.index}</span>
            <span className="grid min-w-0 gap-1.5">
              <span className="flex min-w-0 items-center gap-2 pr-8">
                <span className="min-w-0 truncate text-sm font-medium text-foreground">{shot.title || m.agent_production_shot({ index: shot.index })}</span>
                {seconds !== undefined ? <span className={cn('flex-none text-xs tabular-nums', outside(seconds) ? 'text-warning' : 'text-muted-foreground')}
                  title={outside(seconds) ? m.agent_production_shot_length_outside({ min: min ?? 0, max: max ?? 0 }) : undefined}>{seconds}s</span> : null}
              </span>
              <span className="line-clamp-2 text-caption leading-6 break-words whitespace-pre-wrap text-foreground-secondary">{shot.body}</span>
              <span className="flex min-w-0 items-center gap-3">
                <StatusDot tone={state.tone} label={state.label} />
                <ContinuesNote shot={fact} view={view} />
                <RefPortraits refs={fact?.refs} images={images} />
              </span>
            </span>
          </button>
          {shot.shotId ? <HoverTooltip label={m.agent_production_point()} className="absolute top-2 right-2">
            <Button size="icon-sm" variant="ghost" aria-label={`${m.agent_production_point()}: #${shot.index}`} className="text-foreground-faint hover:text-foreground"
              onClick={() => onPoint({ kind: 'shot', id: shot.shotId!, label: `#${shot.index}${shot.title ? ` ${shot.title}` : ''}` })}><MessageSquarePlus /></Button>
          </HoverTooltip> : null}
        </li>
      })}
    </ol>
    <Button size="sm" variant="ghost" className="justify-self-start text-foreground-secondary" disabled={writer.saving}
      onClick={() => void writer.insert(shots.at(-1)?.shotId).then(shotId => { if (shotId) setOpened({ shotId, focus: 'storyboard', editing: true }) })}>
      <Plus />{m.agent_production_shot_add()}
    </Button>
    {opened ? <ShotDialog opened={opened} view={view} order={shots.flatMap(shot => shot.shotId ? [shot.shotId] : [])} onSelect={shotId => setOpened({ shotId, focus: opened.focus })} onClose={() => setOpened(undefined)}
      onOpenShot={next => setOpened(next)} {...actions} onPoint={onPoint} /> : null}
  </div>
}

/** Each shot's video, or how far it has come. */
export function ShotsPanel(props: WorkspacePanelProps) {
  const m = useMessages()
  return <PanelFrame session={props.session} empty={m.agent_production_shots_empty()}>{view => <ShotsBody {...props} view={view} />}</PanelFrame>
}

function ShotsBody({ view, onPoint, ...actions }: WorkspacePanelProps & { view: ProductionView }) {
  const m = useMessages()
  const [opened, setOpened] = useState<Opened>()
  const aspect = aspectOf(view.overview.video?.aspect)
  const portrait = portraitAspect(view.overview.video?.aspect)
  if (!view.overview.shots.length) return <p className="m-0 py-2 text-sm text-muted-foreground">{m.agent_production_shots_empty()}</p>
  const done = view.overview.shots.filter(shot => shot.status === 'succeeded').length
  return <div className="grid gap-3">
    <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
      <p className="m-0 text-xs text-muted-foreground tabular-nums">{m.agent_production_shots_done({ done, total: view.overview.shots.length })}</p>
      <StaleShots view={view} onEstimate={actions.onEstimate} onAct={actions.onAct} />
    </div>
    <ul className={cn('m-0 grid list-none gap-x-3 gap-y-4 p-0', portrait ? 'grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(12rem,1fr))]')}>
      {view.overview.shots.map(shot => {
        const state = shotState(m, shot)
        return <li key={shot.id} className="group relative">
          <button type="button" onClick={() => setOpened({ shotId: shot.id, focus: 'video' })} aria-label={`#${shot.index} ${shot.title}`}
            className="grid w-full min-w-0 gap-2 rounded-lg text-left focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
            <span className="grid place-items-center overflow-hidden rounded-lg bg-background shadow-xs transition-shadow group-hover:shadow-md" style={{ aspectRatio: aspect }}>
              {shot.videoMediaObjectId ? <MediaVideo muted preload="metadata" resource={videoResource(shot.videoMediaObjectId)} className="size-full object-cover" />
                : shot.status === 'running' ? <Spinner className="size-4 text-muted-foreground" /> : <Clapperboard aria-hidden="true" className="size-5 text-foreground-faint" />}
            </span>
            <span className="grid min-w-0 gap-0.5 px-0.5 pr-8">
              <span className="flex min-w-0 items-baseline gap-1.5 text-sm">
                <span className="flex-none text-xs text-muted-foreground tabular-nums">#{shot.index}</span>
                <span className="min-w-0 truncate font-medium text-foreground">{shot.title}</span>
              </span>
              {shot.status === 'failed' && shot.error && !shot.rejection ? <span className="line-clamp-2 text-xs text-destructive">{shot.error}</span> : <StatusDot tone={state.tone} label={state.label} />}
              <ContinuesNote shot={shot} view={view} />
            </span>
          </button>
          <HoverTooltip label={m.agent_production_point()} className="absolute right-0 bottom-0">
            <Button size="icon-sm" variant="ghost" aria-label={`${m.agent_production_point()}: #${shot.index}`} className="text-foreground-faint hover:text-foreground"
              onClick={() => onPoint({ kind: 'shot', id: shot.id, label: `#${shot.index}${shot.title ? ` ${shot.title}` : ''}` })}><MessageSquarePlus /></Button>
          </HoverTooltip>
        </li>
      })}
    </ul>
    {opened ? <ShotDialog opened={opened} view={view} order={view.overview.shots.map(shot => shot.id)} onSelect={shotId => setOpened({ shotId, focus: opened.focus })} onClose={() => setOpened(undefined)}
      onOpenShot={next => setOpened(next)} {...actions} onPoint={onPoint} /> : null}
  </div>
}

/**
 * One shot, both sides of it: what the storyboard says it shows, and what the video model is
 * given (the prompt, its reference images and settings) with the video made from it. Each side
 * is edited where it is read, and each has its own "ask the agent" for changes in that layer.
 * Compiling and rendering run directly; adding or removing a shot writes the storyboard.
 */
function ShotDialog({ session, opened, view, order, onSelect, onClose, onOpenShot, onAsk, onEstimate, onAct }: WorkspacePanelProps & {
  opened: Opened; view: ProductionView; order: readonly string[]; onSelect(shotId: string): void; onClose(): void; onOpenShot(next: Opened): void
}) {
  const m = useMessages()
  const writer = useStoryboardWriter(view)
  const settings = useGenerationSettingsEditor(session)
  const shot = view.overview.shots.find(entry => entry.id === opened.shotId)
  const position = order.indexOf(opened.shotId)
  const previous = position > 0 ? order[position - 1] : undefined
  const next = position >= 0 && position < order.length - 1 ? order[position + 1] : undefined
  const canvas = useShotCanvas(view.workspace.workflowId, Boolean(shot?.node))
  const renderRef = useRef<(() => void) | undefined>(undefined)
  const [removing, setRemoving] = useState(false)
  const state = shotState(m, shot)
  const index = shot?.index ?? position + 1
  const label = `#${index}${shot?.title ? ` ${shot.title}` : ''}`
  const selection = [{ kind: 'shot', id: opened.shotId, label }]
  const video = videoSelection(view, [opened.shotId])
  const compileArgs = { scope: 'all', shots: [opened.shotId], ...(shot?.visualGaps?.length ? { visualImpact: 'independent' } : {}),
    ...(shot?.promptEdited ? { replaceEdited: true, ...(shot.inputDigest ? { expectedInput: shot.inputDigest } : {}) } : {}) }
  const confirmCompile = [shot?.promptEdited && m.agent_production_shot_replace_edited(),
    shot?.visualGaps?.length && m.agent_visual_compile_existing({ names: shot.visualGaps.join(' · ') })].filter(Boolean).join(' ')
  return <Dialog open onOpenChange={value => { if (!value) onClose() }}>
    <DialogContent className="flex max-h-[min(860px,calc(100dvh-2rem))] w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
      onKeyDown={event => {
        if (event.target instanceof HTMLElement && event.target.closest('input,textarea,[contenteditable="true"]')) return
        if (event.key === 'ArrowLeft' && previous) onSelect(previous)
        if (event.key === 'ArrowRight' && next) onSelect(next)
      }}>
      <div className="flex flex-none items-center gap-3 px-6 pt-5 pb-4 pr-14">
        <DialogTitle className="m-0 min-w-0 truncate text-base font-semibold">{label}</DialogTitle>
        <DialogDescription className="sr-only">{m.agent_production_shot_dialog_description()}</DialogDescription>
        {shot?.seconds ? <span className="flex-none text-xs text-muted-foreground tabular-nums">{shot.seconds}s</span> : null}
        <StatusDot tone={state.tone} label={state.label} />
        <span className="flex-1" />
        <Button size="icon-sm" variant="ghost" aria-label={m.series_studio_shot_previous()} disabled={!previous} onClick={() => previous && onSelect(previous)}><ChevronLeft /></Button>
        <Button size="icon-sm" variant="ghost" aria-label={m.series_studio_shot_next()} disabled={!next} onClick={() => next && onSelect(next)}><ChevronRight /></Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={m.agent_production_shot_more()}><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={writer.saving} onClick={() => void writer.insert(opened.shotId).then(shotId => { if (shotId) onOpenShot({ shotId, focus: 'storyboard', editing: true }) })}>
              <Plus />{m.agent_production_shot_add_after()}</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => setRemoving(true)}><Trash2 />{m.agent_production_shot_remove()}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className={cn('grid min-h-0 flex-1 gap-8 overflow-y-auto px-6 pb-6 lg:overflow-hidden',
        portraitAspect(view.overview.video?.aspect) ? 'lg:grid-cols-[16rem_minmax(0,1fr)]' : 'lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]')}>
        <div className="grid content-start gap-3 lg:overflow-y-auto">
          <div className="mx-auto grid w-full place-items-center overflow-hidden rounded-xl bg-muted"
            style={{ aspectRatio: aspectOf(view.overview.video?.aspect), maxWidth: portraitAspect(view.overview.video?.aspect) ? '16rem' : undefined }}>
            {shot?.videoMediaObjectId ? <MediaVideo controls preload="metadata" resource={videoResource(shot.videoMediaObjectId)} className="size-full object-contain" />
              : shot?.status === 'running' ? <Spinner className="size-5 text-muted-foreground" />
                : <span className="grid justify-items-center gap-2 px-6 text-center text-xs text-muted-foreground"><Clapperboard aria-hidden="true" className="size-5 text-foreground-faint" />{state.label}</span>}
          </div>
          {shot?.status === 'failed' && shot.rejection === 'real_person' ? <div className="grid justify-items-center gap-2 text-center">
            <p className="m-0 text-xs break-words text-warning">{shot.error ?? m.agent_production_shot_real_person()}</p>
            <RealPersonFix session={session} view={view} shots={[shot.id]} onEstimate={onEstimate} onAct={onAct} onChangeModel={settings.open} />
            {settings.dialog}
          </div> : shot?.status === 'failed' && shot.rejection === 'continued_tail' && shot.continues ? (() => {
            // The frame this shot opens on is the continued shot's: render that one again (this one follows it), or cut here.
            const previous = view.overview.shots.find(entry => entry.id === shot.continues?.shot)
            const previousIndex = String(previous?.index ?? shot.continues.shot)
            const pair = videoSelection(view, [shot.continues.shot, shot.id])
            return <div className="grid justify-items-center gap-2 text-center">
              <p className="m-0 text-xs break-words text-warning">{shot.error ?? m.agent_production_shot_tail_rejected({ index: previousIndex })}</p>
              <div className="flex flex-wrap justify-center gap-1.5">
                <DirectAction action={{ tool: 'generate_shot_videos', args: pair.args }} disabled={Boolean(pair.waiting.length)} label={m.agent_production_shot_tail_rerender({ index: previousIndex })}
                  icon={<Play />} onEstimate={onEstimate} onAct={onAct} variant="default" />
                <Button size="sm" variant="outline" onClick={() => void onAsk({ text: m.agent_production_shot_make_cut_request({ index: String(shot.index), previous: previousIndex }), selection })}>
                  <Scissors />{m.agent_production_shot_make_cut()}
                </Button>
              </div>
            </div>
          })() : shot?.status === 'failed' && shot.error ? <p className="m-0 text-xs break-words text-destructive">{shot.error}</p> : null}
          <ContinuesNote shot={shot} view={view} className="justify-center" />
          {shot?.stale ? <p className="m-0 text-xs text-warning">{m.agent_production_shot_stale_because({ reasons: (shot.staleReasons ?? []).map(reason => staleText(m, reason)).join('、') || m.agent_production_shot_stale() })}</p> : null}
          {shot?.waitingImages?.length || video.waiting.length ? <p className="m-0 text-xs text-warning">{m.agent_visual_waiting({ names: [...new Set([...(shot?.waitingImages ?? []), ...video.waiting])].join(' · ') })}</p>
            : shot?.visualGaps?.length ? <p className="m-0 text-xs text-muted-foreground">{m.agent_visual_needed({ names: shot.visualGaps.join(' · ') })}</p> : null}
          <div className="flex flex-wrap justify-center gap-1.5">
            <DirectAction action={{ tool: 'compile_shots', args: compileArgs }} label={shot?.status === 'not_compiled' || !shot ? m.agent_production_shot_compile() : m.agent_production_shot_recompile()}
              icon={<RefreshCw />} onEstimate={onEstimate} onAct={onAct} variant="outline" disabled={Boolean(shot?.waitingImages?.length)} confirm={confirmCompile || undefined} />
            {shot && shot.status !== 'not_compiled' ? <DirectAction action={{ tool: 'generate_shot_videos', args: video.args }}
              label={shot.videoMediaObjectId ? m.agent_production_shot_regenerate() : m.agent_production_shot_generate()} icon={<Play />}
              onEstimate={onEstimate} onAct={onAct} variant="default" disabled={shot.status === 'running' || Boolean(video.waiting.length)} triggerRef={renderRef} /> : null}
          </div>
        </div>
        <div className="grid min-h-0 content-start gap-8 lg:overflow-y-auto lg:pr-1">
          {view.overview.reference?.status === 'ready' ? <ReferenceShots view={view} shotId={opened.shotId} storyboard={writer.body.data} /> : null}
          <StoryboardSection key={opened.shotId} writer={writer} shotId={opened.shotId} startEditing={opened.editing === true} continuity={view.overview.continuity !== false}
            ask={<SectionAsk placeholder={m.agent_production_ask_storyboard()} selection={selection} onAsk={onAsk}
              compose={text => m.agent_production_ask_compose_storyboard({ shot: label, text })} />} />
          <Section title={m.agent_production_shot_prompt()} aside={shot?.promptEdited ? <span className="text-xs text-muted-foreground">{m.agent_production_shot_prompt_edited()}</span> : undefined}>
            {!shot?.node ? <p className="m-0 text-sm text-muted-foreground">{m.agent_production_shot_prompt_missing()}</p>
              : !canvas.ready ? <div className="grid h-24 place-items-center"><Spinner className="size-4 text-muted-foreground" /></div>
                : <ShotForm nodeId={shot.node} running={shot.status === 'running'} onRun={() => renderRef.current?.()} />}
            {shot?.node ? <SectionAsk placeholder={m.agent_production_ask_prompt()} selection={selection} onAsk={onAsk}
              compose={text => m.agent_production_ask_compose_prompt({ shot: label, text })} /> : null}
          </Section>
        </div>
      </div>
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.agent_production_shot_remove_title({ shot: label })}</AlertDialogTitle>
            <AlertDialogDescription>{m.agent_production_shot_remove_body()}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{m.common_cancel()}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={writer.saving} onClick={event => {
              event.preventDefault()
              void writer.remove(opened.shotId).then(done => { if (done) { setRemoving(false); onClose() } })
            }}>{m.agent_production_shot_remove()}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DialogContent>
  </Dialog>
}

/** "Ask the agent" for one layer of the shot: a quiet link that opens a box under that section. */
function SectionAsk({ placeholder, selection, onAsk, compose }: {
  placeholder: string; selection: ReadonlyArray<{ kind: string; id: string; label?: string }>; onAsk: WorkspacePanelProps['onAsk']; compose(text: string): string
}) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  if (!open) return <Button size="xs" variant="ghost" className="justify-self-start text-muted-foreground" onClick={() => setOpen(true)}><Sparkles />{m.agent_production_ask_agent()}</Button>
  return <AskAgent placeholder={placeholder} selection={selection} onAsk={onAsk} compose={text => compose(text)} autoFocus onSent={() => setOpen(false)} />
}

/** The shot's video node form: the canvas node's own fields, so this edit is the canvas edit. Running and AI help are the dialog's. */
function ShotForm({ nodeId, running, onRun }: { nodeId: string; running: boolean; onRun(): void }) {
  const m = useMessages()
  const node = useCanvasStore(state => state.nodes.find(candidate => candidate.id === nodeId))
  if (!node || !isMediaGenerationNode(node)) return <p className="m-0 text-sm text-muted-foreground">{m.agent_production_shot_prompt_missing()}</p>
  return <ComposerSurfaceProvider>
    <MediaTaskFormProvider className="flex min-w-0 flex-col" kind="node" node={node} onRun={onRun}>
      {() => <MediaComposerShell mode="expanded" bare running={running} />}
    </MediaTaskFormProvider>
  </ComposerSurfaceProvider>
}

/**
 * The shot as the storyboard writes it, editable in place: what the shot shows. Its number and
 * length belong to the storyboard's structure and stay as they are. Saving writes the storyboard,
 * and the compiled shot then reads as out of date.
 */
function StoryboardSection({ writer, shotId, startEditing, continuity, ask }: { writer: ReturnType<typeof useStoryboardWriter>; shotId: string; startEditing: boolean; continuity: boolean; ask: React.ReactNode }) {
  const m = useMessages()
  const body = writer.body
  const shots = useMemo(() => body.data ? parseStoryboardProtocol(body.data).value : [], [body.data])
  const shot = shots.find(entry => entry.shotId === shotId)
  const [draft, setDraft] = useState<string | undefined>(() => startEditing ? shot?.body ?? '' : undefined)
  // Left undefined keeps the continuation line as written; null makes the shot a cut (docs/design/agent-plaza/39).
  const [continues, setContinues] = useState<StoryboardContinuation | null | undefined>()
  const edit = (text: string | undefined) => { setDraft(text); setContinues(undefined) }
  const save = async () => {
    if (draft === undefined) return
    const kept = { ...(shot?.title ? { title: shot.title } : {}), ...(shot?.duration?.kind === 'seconds' ? { durationSeconds: shot.duration.seconds } : {}) }
    if (await writer.replace(shotId, { body: draft, ...kept, ...(continues !== undefined ? { continues } : {}) })) edit(undefined)
  }
  return <Section title={m.agent_production_shot_storyboard()} aside={draft !== undefined ? undefined
    : <Button size="xs" variant="ghost" className="text-muted-foreground" disabled={!shot} onClick={() => edit(shot?.body ?? '')}><Pencil />{m.agent_production_edit()}</Button>}>
    {body.isPending ? <Spinner className="size-4 text-muted-foreground" />
      : draft !== undefined ? <div className="grid gap-2">
        {continuity ? <ContinuationField shots={shots} shotId={shotId} value={continues === undefined ? shot?.continues : continues ?? undefined} onChange={setContinues} /> : null}
        <Textarea value={draft} autoFocus aria-label={m.series_studio_shot_edit_body()} placeholder={m.series_studio_shot_body_placeholder()}
          className="min-h-48 resize-y bg-muted/50 text-sm leading-7" onChange={event => setDraft(event.target.value)} />
        <div className="flex justify-end gap-1.5">
          <Button size="sm" variant="ghost" onClick={() => edit(undefined)}>{m.common_cancel()}</Button>
          <Button size="sm" disabled={writer.saving || !draft.trim()} onClick={() => void save()}>{writer.saving ? <Spinner className="size-3.5" /> : null}{m.story_assets_save()}</Button>
        </div>
      </div>
        : <p className="m-0 text-sm leading-7 break-words whitespace-pre-wrap text-foreground">{shot?.body ?? ''}</p>}
    {draft !== undefined ? null : ask}
  </Section>
}

/** The reference shots this storyboard shot follows (its "Reference shots" line), with their stills and camera. */
function ReferenceShots({ view, shotId, storyboard }: { view: ProductionView; shotId: string; storyboard: string | undefined }) {
  const m = useMessages()
  const fact = view.overview.reference!
  const reference = useReference(fact.id, `${fact.version}:${fact.status}`)
  const parsed = useMemo(() => storyboard ? parseStoryboardProtocol(normalizeStoryboardText(storyboard)) : undefined, [storyboard])
  const body = parsed?.value?.find(shot => shot.shotId === shotId)?.body ?? ''
  const followed = referenceShotsOf(body)
  const shots = reference.data?.breakdown?.shots.filter(shot => followed.includes(shot.index)) ?? []
  if (!shots.length) return null
  const span = { start: Math.min(...shots.map(shot => shot.start)), end: Math.max(...shots.map(shot => shot.end)) }
  // The clip goes to the video model only with the camera followed, the person's consent and a model that takes it.
  const sendsClip = fact.allowMediaReference && fact.focus.includes('camera') && view.overview.video?.referenceVideos !== false
  return <Section title={m.agent_reference_followed_shots()} aside={sendsClip ? <span className="rounded-sm bg-muted px-1.5 text-[0.6875rem] text-foreground-secondary">{m.agent_reference_clip_sent()}</span> : undefined}>
    {reference.data ? <ReferenceSpan mediaObjectId={reference.data.sourceMediaObjectId} start={span.start} end={span.end} label={m.agent_reference_followed_clip()} /> : null}
    <ol className="m-0 grid list-none gap-2 p-0">
      {shots.map(shot => <li key={shot.index} className="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-3">
        {shot.sheetMediaId ? <MediaImage alt={`R${shot.index}`} loading="lazy" source={{ type: 'media', media: { mediaObjectId: shot.sheetMediaId, url: '' } }} className="aspect-[3/1] w-full rounded-sm object-cover" /> : <span />}
        <span className="grid min-w-0 text-caption leading-6">
          <span className="text-xs text-muted-foreground tabular-nums">R{shot.index} · {(shot.end - shot.start).toFixed(1)}s</span>
          <span className="text-foreground">{[shot.framing, shot.angle, shot.camera].filter(Boolean).join(' · ')}</span>
        </span>
      </li>)}
    </ol>
  </Section>
}

/** The stretch of the reference this shot follows: the source video, held to that stretch. */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { EpisodeReference, ReferenceBreakdown, ReferenceFocus } from '@mina/contracts/modules/reference-video'
import { REFERENCE_FOCUS } from '@mina/contracts/modules/reference-video'
import { ChevronDown, ChevronUp, ImageIcon, ImageUp, Info, Pencil, RotateCw, X } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Progress } from '@mina/ui/components/progress'
import { Spinner } from '@mina/ui/components/spinner'
import { Switch } from '@mina/ui/components/switch'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'

import { useMessages } from '../../../../app/i18n-provider'
import { MediaImage } from '../../../../components/media/MediaImage'
import { MediaVideo } from '../../../../components/media/MediaVideo'
import { getErrorMessage } from '../../../../lib/http'
import type { WebMessages } from '../../../../lib/i18n-messages'
import type { WorkspacePanelProps } from '../../../agent-session/domain/panel-registry'
import { useStoryAssetMutations, useStoryAssets } from '../../../story-assets/hooks/use-story-assets'
import { useReference, useSaveBreakdown } from '../api/references-client'
import type { ProductionReference, ProductionView } from '../production-view'
import { PanelFrame } from './PanelFrame'
import { assetCover } from './asset-images'
import { ReferenceSpan } from './reference-span'
import { AskAgent, DirectAction, Section, StatusDot, type Tone } from './shared'

const timecode = (seconds: number): string => {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds - minutes * 60
  return `${minutes}:${rest < 10 ? '0' : ''}${rest.toFixed(1)}`
}

const layerLabel = (m: WebMessages, layer: ReferenceFocus): string => ({
  style: m.agent_reference_layer_style(), camera: m.agent_reference_layer_camera(), structure: m.agent_reference_layer_structure(),
  narrative: m.agent_reference_layer_narrative(), cast: m.agent_reference_layer_cast(),
})[layer]

const layerHint = (m: WebMessages, layer: ReferenceFocus): string => ({
  style: m.agent_reference_layer_style_hint(), camera: m.agent_reference_layer_camera_hint(), structure: m.agent_reference_layer_structure_hint(),
  narrative: m.agent_reference_layer_narrative_hint(), cast: m.agent_reference_layer_cast_hint(),
})[layer]

/** How long the switches wait for more clicks before the choice is sent as one. */
const FOLLOW_SETTLE_MS = 600

const sameLayers = (a: readonly ReferenceFocus[], b: readonly ReferenceFocus[]): boolean => a.length === b.length && a.every(layer => b.includes(layer))

/**
 * The layers the person is choosing, ahead of the server: a switch moves at once, clicks within a
 * moment are sent as one choice, and a choice the server refused falls back to what it holds.
 */
function useFollowDraft(focus: readonly ReferenceFocus[], commit: (next: ReferenceFocus[]) => Promise<boolean>) {
  const [draft, setDraft] = useState<ReferenceFocus[]>([...focus])
  const [saving, setSaving] = useState(false)
  const held = useRef<readonly ReferenceFocus[]>(focus)
  const pending = useRef<ReferenceFocus[] | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const send = useRef(commit)
  send.current = commit
  held.current = focus
  const key = focus.join(',')
  // The server's value wins whenever nothing of the person's is waiting to be sent.
  useEffect(() => { if (!pending.current) setDraft(REFERENCE_FOCUS.filter(layer => held.current.includes(layer))) }, [key])
  const flush = useRef(async () => {
    const next = pending.current
    pending.current = undefined
    if (!next || sameLayers(next, held.current)) return
    setSaving(true)
    const ok = await send.current(next).catch(() => false)
    setSaving(false)
    if (!ok && !pending.current) setDraft(REFERENCE_FOCUS.filter(layer => held.current.includes(layer)))
  })
  // Leaving the panel does not drop a choice that was still settling.
  useEffect(() => () => { clearTimeout(timer.current); void flush.current() }, [])
  const set = (layer: ReferenceFocus, on: boolean) => {
    setDraft(current => {
      const next = REFERENCE_FOCUS.filter(candidate => candidate === layer ? on : current.includes(candidate))
      pending.current = next
      clearTimeout(timer.current)
      timer.current = setTimeout(() => void flush.current(), FOLLOW_SETTLE_MS)
      return next
    })
  }
  return { draft, set, saving }
}

/** One switch per layer: on is on, off is off, and what each one brings over is a hover away. Sending clips is part of the camera. */
function FollowLayers({ draft, saving, onSet, clips }: {
  draft: readonly ReferenceFocus[]; saving: boolean; onSet(layer: ReferenceFocus, on: boolean): void
  clips: { on: boolean; unsupported: boolean; onChange(on: boolean): void }
}) {
  const m = useMessages()
  const summary = draft.length ? m.agent_reference_follow_summary({ layers: draft.map(layer => layerLabel(m, layer)).join('、') }) : m.agent_reference_follow_none()
  const camera = draft.includes('camera')
  const clipsHint = clips.unsupported ? m.agent_reference_clips_unsupported() : !camera ? m.agent_reference_clips_needs_camera() : m.agent_reference_clips_hint()
  return <Section title={m.agent_reference_follow()} aside={<span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
    {saving ? <Spinner className="size-3" aria-label={m.agent_reference_follow_saving()} /> : null}
    <span className="truncate" data-testid="reference-follow-summary">{summary}</span>
  </span>}>
    <ul className="m-0 grid list-none gap-0.5 p-0">
      {REFERENCE_FOCUS.map(layer => <li key={layer} className="grid gap-0.5">
        <div className="flex min-h-9 items-center justify-between gap-3 rounded-md px-1">
          <span className="flex min-w-0 items-center gap-1.5 text-sm text-foreground">
            {layerLabel(m, layer)}
            <HoverTooltip label={layerHint(m, layer)}>
              <span className="inline-flex text-muted-foreground" aria-label={layerHint(m, layer)} tabIndex={0}><Info className="size-3.5" /></span>
            </HoverTooltip>
          </span>
          <Switch checked={draft.includes(layer)} onCheckedChange={on => onSet(layer, on)} aria-label={layerLabel(m, layer)} />
        </div>
        {layer === 'camera' ? <div className="flex min-h-8 items-center justify-between gap-3 rounded-md pr-1 pl-5">
          <span className={cn('flex min-w-0 items-center gap-1.5 text-xs', camera && !clips.unsupported ? 'text-foreground-secondary' : 'text-muted-foreground')}>
            {m.agent_reference_clips()}
            <HoverTooltip label={clipsHint}>
              <span className="inline-flex text-muted-foreground" aria-label={clipsHint} tabIndex={0}><Info className="size-3.5" /></span>
            </HoverTooltip>
          </span>
          <Switch checked={clips.on && camera && !clips.unsupported} disabled={!camera || clips.unsupported} onCheckedChange={clips.onChange} aria-label={m.agent_reference_clips()} />
        </div> : null}
      </li>)}
    </ul>
  </Section>
}

const segmentClassName = 'h-7 flex-1 px-2.5 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'

/** A piece's stills, cropped to its first one: what someone or something looks like where it first appears. */
function FirstLook({ sheetMediaId, alt }: { sheetMediaId: string | undefined; alt: string }) {
  return <span className="grid aspect-video w-16 flex-none place-items-center overflow-hidden rounded-md bg-background shadow-xs">
    {sheetMediaId ? <MediaImage alt={alt} loading="lazy" source={{ type: 'media', media: { mediaObjectId: sheetMediaId, url: '' } }} className="h-full w-[300%] max-w-none object-cover object-left" />
      : <ImageIcon aria-hidden="true" className="size-4 text-foreground-faint" />}
  </span>
}

/** Who and what of the reference the remake keeps, drops or replaces, each shown as it first appears. */
function CastList({ view, fact, breakdown, onUse }: {
  view: ProductionView; fact: ProductionReference; breakdown: ReferenceBreakdown | undefined
  onUse(castId: string, use: 'keep' | 'drop' | 'replace', asset?: string): Promise<boolean>
}) {
  const m = useMessages()
  const [picking, setPicking] = useState<string>()
  const sheetOf = (shots: readonly number[] | undefined) => breakdown?.shots.find(shot => shot.index === shots?.[0])?.sheetMediaId
  const assetName = (ref: string | undefined) => view.overview.assets.find(asset => asset.ref === ref)?.name ?? ref
  return <ul className="m-0 grid list-none gap-3 p-0">
    {fact.cast.map(cast => {
      const detail = breakdown?.cast.find(item => item.id === cast.id)
      return <li key={cast.id} className="grid gap-2">
        <div className="flex items-start gap-3">
          <FirstLook sheetMediaId={sheetOf(detail?.shots)} alt={cast.name} />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="truncate text-sm text-foreground">{cast.name}</span>
            <span className="line-clamp-2 text-xs leading-5 text-muted-foreground">{detail?.description}</span>
            {detail && detail.states.length > 1 ? <span className="flex flex-wrap gap-1 pt-0.5">
              {detail.states.map(state => <HoverTooltip key={state.id} label={state.description || state.label}>
                <span tabIndex={0} className="max-w-full truncate rounded-sm bg-muted px-1.5 text-[0.6875rem] leading-5 text-foreground-secondary">{state.label}</span>
              </HoverTooltip>)}
            </span> : null}
            {cast.use === 'replace' && cast.asset ? <span className="truncate text-xs text-foreground-secondary">{m.agent_reference_cast_replace({ name: assetName(cast.asset) ?? '' })}</span> : null}
          </span>
        </div>
        <ToggleGroup type="single" size="sm" aria-label={`${m.agent_reference_cast_use()}: ${cast.name}`} className="w-full gap-0.5 rounded-md bg-muted p-0.5"
          value={picking === cast.id ? 'replace' : cast.use}
          onValueChange={value => {
            if (!value) return
            if (value === 'replace') { setPicking(cast.id); return }
            setPicking(undefined)
            void onUse(cast.id, value as 'keep' | 'drop')
          }}>
          <ToggleGroupItem value="keep" className={segmentClassName}>{m.agent_reference_cast_keep()}</ToggleGroupItem>
          <ToggleGroupItem value="drop" className={segmentClassName}>{m.agent_reference_cast_drop()}</ToggleGroupItem>
          <ToggleGroupItem value="replace" className={segmentClassName}>{m.agent_reference_cast_replace_action()}</ToggleGroupItem>
        </ToggleGroup>
        {picking === cast.id ? <AssetPicker view={view} cast={cast} current={cast.asset}
          onPick={async asset => { if (await onUse(cast.id, 'replace', asset)) setPicking(undefined) }} onClose={() => setPicking(undefined)} /> : null}
      </li>
    })}
  </ul>
}

/** The assets of this video to stand in for one of the reference, by their pictures; or the person's own picture as a new one. */
function AssetPicker({ view, cast, current, onPick, onClose }: {
  view: ProductionView; cast: ProductionReference['cast'][number]; current: string | undefined; onPick(asset: string): Promise<void>; onClose(): void
}) {
  const m = useMessages()
  const scope = useMemo(() => ({ type: 'project' as const, id: view.workspace.projectId }), [view.workspace.projectId])
  const assets = useStoryAssets(scope)
  const items = assets.data ?? []
  return <div className="grid gap-2 rounded-lg bg-background p-2 shadow-xs" role="group" aria-label={`${m.agent_reference_cast_pick()}: ${cast.name}`}>
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground">{m.agent_reference_cast_pick()}</span>
      <span className="flex items-center gap-1">
        <CastPhoto view={view} cast={cast} onReplace={onPick} />
        <Button size="icon-sm" variant="ghost" className="text-muted-foreground" aria-label={m.common_cancel()} onClick={onClose}><X /></Button>
      </span>
    </div>
    {assets.isPending ? <Spinner className="size-4 text-muted-foreground" />
      : !items.length ? <p className="m-0 text-xs text-muted-foreground">{m.agent_reference_cast_pick_empty()}</p>
        : <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-2 p-0">
          {items.map(asset => {
            const cover = assetCover(asset)
            return <li key={asset.id}>
              <button type="button" onClick={() => void onPick(asset.refKey)} aria-pressed={current === asset.refKey} aria-label={m.agent_reference_cast_replace({ name: asset.name })}
                className={cn('grid w-full min-w-0 gap-1 rounded-md p-1 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none', current === asset.refKey && 'bg-accent')}>
                <span className="grid aspect-square place-items-center overflow-hidden rounded-sm bg-muted">
                  {cover ? <MediaImage alt={asset.name} loading="lazy" source={{ type: 'media', media: { mediaObjectId: cover.mediaObjectId, url: '' } }} className="size-full object-cover" />
                    : <ImageIcon aria-hidden="true" className="size-4 text-foreground-faint" />}
                </span>
                <span className="truncate text-xs text-foreground">{asset.name}</span>
              </button>
            </li>
          })}
        </ul>}
  </div>
}

const methodLabel = (m: WebMessages, method: ProductionReference['method']): string | undefined =>
  method === 'video' ? m.agent_reference_method_video() : method === 'frames' ? m.agent_reference_method_frames() : method === 'mixed' ? m.agent_reference_method_mixed() : undefined

/**
 * The reference video and what was read from it: which layers the new video follows, who in it is
 * kept or replaced, and the breakdown itself, which the person may correct. Choices go through the
 * agent's own tools so the session hears of them; corrections are saved as a new version.
 */
export function ReferencePanel(props: WorkspacePanelProps) {
  const m = useMessages()
  return <PanelFrame session={props.session} empty={m.agent_reference_empty()}>{view => view.overview.reference
    ? <ReferenceBody {...props} view={view} fact={view.overview.reference} />
    : <p className="m-0 text-sm text-muted-foreground">{m.agent_reference_empty()}</p>}</PanelFrame>
}

function ReferenceBody({ view, fact, onAct, onEstimate, onAsk }: WorkspacePanelProps & { view: ProductionView; fact: ProductionReference }) {
  const m = useMessages()
  const reference = useReference(fact.id, `${fact.version}:${fact.status}:${fact.progress?.done ?? ''}:${fact.focus.join(',')}:${fact.allowMediaReference}`)
  const player = useRef<HTMLVideoElement | null>(null)
  const [playerOpen, setPlayerOpen] = useState(true)
  const act = async (tool: string, args: Record<string, unknown>): Promise<boolean> => {
    const result = await onAct({ tool, args })
    if (result && result.status === 'error') toast.error(result.summary)
    return Boolean(result && result.status !== 'error')
  }
  const follow = useFollowDraft(fact.focus, next => act('set_ref_use', { focus: next }))
  const seek = (seconds: number) => {
    setPlayerOpen(true)
    const element = player.current
    if (!element) return
    element.currentTime = seconds
    void element.play().catch(() => undefined)
  }
  const tone: Tone = fact.status === 'analyzing' ? 'working' : fact.status === 'failed' ? 'failed' : fact.unread ? 'attention' : 'done'
  const status = fact.status === 'analyzing' ? m.agent_reference_status_analyzing() : fact.status === 'failed' ? m.agent_reference_status_failed() : m.agent_reference_status_ready()
  const filmed = fact.filmedSeconds !== undefined && fact.durationSeconds !== undefined && fact.filmedSeconds < fact.durationSeconds - 0.5
    ? m.agent_reference_filmed({ seconds: timecode(fact.filmedSeconds) }) : undefined
  const meta = [fact.durationSeconds !== undefined ? timecode(fact.durationSeconds) : undefined, filmed, fact.shotCount !== undefined ? m.agent_reference_shots({ count: fact.shotCount }) : undefined,
    fact.aspect, methodLabel(m, fact.method), fact.model].filter(Boolean).join(' · ')
  const full = reference.data
  return <div className="grid gap-5">
    <section className="grid gap-2">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <span className="truncate text-sm font-medium text-foreground">{fact.name}</span>
          <span className="truncate text-xs text-muted-foreground tabular-nums">{meta}</span>
        </div>
        <StatusDot tone={tone} label={status} />
      </div>
      {fact.status === 'analyzing' && fact.progress?.total ? <Progress value={Math.round(fact.progress.done / fact.progress.total * 100)} aria-label={status} className="h-1" /> : null}
      {full ? <div className="sticky top-0 z-10 grid gap-1 bg-sidebar pb-1">
        <div className={cn('overflow-hidden rounded-lg bg-black shadow-xs', !playerOpen && 'hidden')}>
          <MediaVideo ref={player} controls preload="metadata" className="max-h-56 w-full object-contain"
            resource={{ id: full.sourceMediaObjectId, kind: 'video', role: 'generated_video', index: 0, url: `mina://media/${full.sourceMediaObjectId}`, mediaObjectId: full.sourceMediaObjectId }} />
        </div>
        <Button size="xs" variant="ghost" className="justify-self-end text-muted-foreground" aria-expanded={playerOpen} onClick={() => setPlayerOpen(open => !open)}>
          {playerOpen ? <ChevronUp /> : <ChevronDown />}{playerOpen ? m.agent_reference_player_collapse() : m.agent_reference_player_expand()}
        </Button>
      </div> : null}
      {fact.status === 'failed' ? <div className="flex items-center justify-between gap-2">
        <p className="m-0 min-w-0 text-xs text-destructive">{fact.error}</p>
        <DirectAction action={{ tool: 'analyze_ref_video', args: { retry: 'all', request: '' } }} label={m.agent_reference_retry_all()} icon={<RotateCw />} onEstimate={onEstimate} onAct={onAct} />
      </div> : null}
      {fact.status === 'ready' && fact.speech === 'missing' ? <p className="m-0 text-xs text-warning">{m.agent_reference_speech_missing()}</p> : null}
      {fact.status === 'ready' && fact.unread ? <div className="flex items-center justify-between gap-2">
        <p className="m-0 text-xs text-warning">{m.agent_reference_unread({ count: fact.unread })}</p>
        <DirectAction action={{ tool: 'analyze_ref_video', args: { retry: 'failed', request: '' } }} label={m.agent_reference_retry_failed()} icon={<RotateCw />} onEstimate={onEstimate} onAct={onAct} />
      </div> : null}
    </section>

    {fact.status === 'ready' ? <>
      <FollowLayers draft={follow.draft} saving={follow.saving} onSet={follow.set}
        clips={{ on: fact.allowMediaReference, unsupported: view.overview.video?.referenceVideos === false, onChange: on => void act('set_ref_media_use', { on }) }} />

      {fact.cast.length ? <Section title={m.agent_reference_cast()}>
        {follow.draft.includes('cast')
          ? <CastList view={view} fact={fact} breakdown={full?.breakdown} onUse={(castId, use, asset) => act('set_ref_use', { cast: [{ castId, use, ...(asset ? { asset } : {}) }] })} />
          : <p className="m-0 text-xs text-muted-foreground">{m.agent_reference_cast_unfollowed()}</p>}
      </Section> : null}

      {reference.isPending ? <Spinner className="size-4 text-muted-foreground" />
        : full?.breakdown ? <BreakdownView reference={full} breakdown={full.breakdown} onSeek={seek} /> : null}
      <AskAgent placeholder={m.agent_reference_ask()} selection={[{ kind: 'reference', id: fact.id, label: fact.name }]} onAsk={onAsk} />
    </> : null}
  </div>
}

/**
 * The person's own picture for someone or something in the reference: it becomes a new asset of this
 * video with that picture as its reference image, and replaces the reference's one.
 */
function CastPhoto({ view, cast, onReplace }: { view: ProductionView; cast: ProductionReference['cast'][number]; onReplace(asset: string): Promise<void> }) {
  const m = useMessages()
  const scope = useMemo(() => ({ type: 'project' as const, id: view.workspace.projectId }), [view.workspace.projectId])
  const mutations = useStoryAssetMutations(scope)
  const input = useRef<HTMLInputElement | null>(null)
  const type = cast.type === 'character' || cast.type === 'scene' ? cast.type : 'prop'
  const upload = async (file: File | undefined) => {
    if (!file?.type.startsWith('image/')) return
    try {
      const created = await mutations.createWithImage.mutateAsync({ asset: { name: cast.name, assetType: type, aliases: [], attributes: {} }, file })
      if (created.imageUploadError) toast.error(getErrorMessage(created.imageUploadError, m.agent_action_failed()))
      await onReplace(created.response.item.refKey)
    } catch (error) { toast.error(getErrorMessage(error, m.agent_action_failed())) }
  }
  return <>
    <HoverTooltip label={m.agent_reference_cast_upload()}>
      <Button size="icon-sm" variant="ghost" aria-label={`${m.agent_reference_cast_upload()}: ${cast.name}`} disabled={mutations.createWithImage.isPending}
        className="text-muted-foreground" onClick={() => input.current?.click()}>{mutations.createWithImage.isPending ? <Spinner className="size-3.5" /> : <ImageUp />}</Button>
    </HoverTooltip>
    <input ref={input} type="file" accept="image/*" className="hidden" onChange={event => { void upload(event.target.files?.[0]); event.target.value = '' }} />
  </>
}

type StyleKey = keyof ReferenceBreakdown['style']
const STYLE_KEYS: StyleKey[] = ['look', 'palette', 'lighting', 'lens', 'motion', 'editing', 'typography', 'avoid']
type WorldKey = keyof ReferenceBreakdown['world']
const WORLD_KEYS: WorldKey[] = ['people', 'era', 'region']
type SpaceKey = 'layout' | 'axis' | 'crowd' | 'movement'
const SPACE_KEYS: SpaceKey[] = ['layout', 'axis', 'crowd', 'movement']
type SetupKey = 'camera' | 'sees' | 'screen'
const SETUP_KEYS: SetupKey[] = ['camera', 'sees', 'screen']
/** Every written field of a shot, in the order the breakdown reads. */
const SHOT_FIELDS = ['framing', 'angle', 'camera', 'position', 'lens', 'light', 'content', 'action', 'performance', 'crowd', 'gaze', 'transition', 'onScreenText', 'speech', 'sound'] as const
type ShotField = typeof SHOT_FIELDS[number]

/**
 * Saves one correction to the breakdown as a new version, against the version it was read at: a
 * breakdown changed meanwhile is refused (and reloaded), never overwritten.
 */
function useBreakdownEdit(reference: EpisodeReference) {
  const m = useMessages()
  const save = useSaveBreakdown(reference.id)
  return {
    pending: save.isPending,
    apply: async (change: (breakdown: ReferenceBreakdown) => ReferenceBreakdown): Promise<boolean> => {
      try {
        await save.mutateAsync({ expectedVersion: reference.version, breakdown: change(reference.breakdown!) })
        toast.success(m.agent_reference_saved())
        return true
      } catch (error) { toast.error(getErrorMessage(error, m.agent_action_failed())); return false }
    },
  }
}

/** A field read as text, corrected in place: the pencil opens it, save keeps only this field. */
function EditableField({ label, value, onSave, multiline = true, className }: { label: string; value: string; onSave(next: string): Promise<boolean>; multiline?: boolean; className?: string }) {
  const m = useMessages()
  const [draft, setDraft] = useState<string | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  if (draft !== undefined) {
    const submit = async () => { setSaving(true); const ok = await onSave(draft.trim()); setSaving(false); if (ok) setDraft(undefined) }
    return <div className={cn('grid gap-1', className)}>
      <span className="text-xs text-muted-foreground">{label}</span>
      {multiline ? <Textarea autoFocus aria-label={label} value={draft} onChange={event => setDraft(event.target.value)} className="min-h-12 resize-y text-sm leading-6" />
        : <Input autoFocus aria-label={label} value={draft} onChange={event => setDraft(event.target.value)} className="h-8 text-sm" />}
      <div className="flex justify-end gap-1">
        <Button size="xs" variant="ghost" disabled={saving} onClick={() => setDraft(undefined)}>{m.common_cancel()}</Button>
        <Button size="xs" disabled={saving} onClick={() => void submit()}>{saving ? <Spinner className="size-3" /> : null}{m.common_save()}</Button>
      </div>
    </div>
  }
  if (!value) return null
  return <div className={cn('group/field grid gap-0.5', className)}>
    <dt className="flex items-center gap-1 text-xs text-muted-foreground">{label}
      <Button size="icon-xs" variant="ghost" className="size-5 text-muted-foreground opacity-0 group-hover/field:opacity-100 focus-visible:opacity-100" aria-label={`${m.agent_reference_edit_field()}: ${label}`}
        onClick={() => setDraft(value)}><Pencil className="size-3" /></Button>
    </dt>
    <dd className="m-0 text-caption leading-6 whitespace-pre-wrap text-foreground">{value}</dd>
  </div>
}

function BreakdownView({ reference, breakdown, onSeek }: { reference: EpisodeReference; breakdown: ReferenceBreakdown; onSeek(seconds: number): void }) {
  const m = useMessages()
  const edit = useBreakdownEdit(reference)
  const style = breakdown.style
  // The shot being watched plays in its own row, so the list never has to be scrolled back to the top.
  const [playing, setPlaying] = useState<number | undefined>(undefined)
  const [editingShot, setEditingShot] = useState<number | undefined>(undefined)
  const styleLabel: Record<StyleKey, string> = {
    look: m.agent_reference_style_look(), palette: m.agent_reference_style_palette(), lighting: m.agent_reference_style_lighting(), lens: m.agent_reference_style_lens(),
    motion: m.agent_reference_style_motion(), editing: m.agent_reference_style_editing(), typography: m.agent_reference_style_typography(), avoid: m.agent_reference_style_avoid(),
  }
  const worldLabel: Record<WorldKey, string> = { people: m.agent_reference_world_people(), era: m.agent_reference_world_era(), region: m.agent_reference_world_region() }
  const spaceLabel: Record<SpaceKey, string> = { layout: m.agent_reference_staging_layout(), axis: m.agent_reference_staging_axis(), crowd: m.agent_reference_staging_crowd(), movement: m.agent_reference_staging_movement() }
  const setupLabel: Record<SetupKey, string> = { camera: m.agent_reference_setup_camera(), sees: m.agent_reference_setup_sees(), screen: m.agent_reference_setup_screen() }
  const shotLabel: Record<ShotField, string> = {
    framing: m.agent_reference_shot_framing(), angle: m.agent_reference_shot_angle(), camera: m.agent_reference_shot_camera(), action: m.agent_reference_shot_action(),
    content: m.agent_reference_shot_content(), transition: m.agent_reference_shot_transition(), onScreenText: m.agent_reference_shot_text(), speech: m.agent_reference_shot_speech(), sound: m.agent_reference_shot_sound(),
    position: m.agent_reference_shot_position(), lens: m.agent_reference_shot_lens(), light: m.agent_reference_shot_light(), performance: m.agent_reference_shot_performance(),
    crowd: m.agent_reference_shot_crowd(), gaze: m.agent_reference_shot_gaze(),
  }
  return <div className="grid gap-5">
    <Section title={m.agent_reference_overview()}>
      <dl className="m-0 grid gap-2">
        <EditableField label={m.agent_reference_medium()} value={breakdown.overview.medium} multiline={false} onSave={next => edit.apply(current => ({ ...current, overview: { ...current.overview, medium: next } }))} />
        <EditableField label={m.agent_reference_pacing()} value={breakdown.overview.pacing} onSave={next => edit.apply(current => ({ ...current, overview: { ...current.overview, pacing: next } }))} />
        <EditableField label={m.agent_reference_tone()} value={breakdown.overview.tone} onSave={next => edit.apply(current => ({ ...current, overview: { ...current.overview, tone: next } }))} />
      </dl>
      {breakdown.overview.structure.length ? <ol className="m-0 grid list-none gap-1 p-0">
        {breakdown.overview.structure.map((section, index) => <li key={index} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-caption leading-6">
          <button type="button" className="text-xs text-muted-foreground tabular-nums hover:text-foreground" onClick={() => onSeek(section.start)}>{timecode(section.start)}</button>
          <span className="min-w-0"><span className="font-medium text-foreground">{section.label}</span> <span className="text-foreground-secondary">{section.purpose}</span></span>
        </li>)}
      </ol> : null}
    </Section>
    {WORLD_KEYS.some(key => breakdown.world[key]) ? <Section title={m.agent_reference_world()}>
      <dl className="m-0 grid gap-2">
        {WORLD_KEYS.map(key => <EditableField key={key} label={worldLabel[key]} value={breakdown.world[key]} onSave={next => edit.apply(current => ({ ...current, world: { ...current.world, [key]: next } }))} />)}
      </dl>
    </Section> : null}
    {breakdown.staging.length ? <Section title={m.agent_reference_staging()}>
      <ol className="m-0 grid list-none gap-3 p-0">
        {breakdown.staging.map(space => <li key={space.id} className="grid gap-1 text-caption leading-6">
          <span className="text-xs text-muted-foreground"><span className="font-medium text-foreground">{space.id} {space.label}</span>{space.shots.length ? <span className="tabular-nums"> · {space.shots.map(index => `R${index}`).join(' ')}</span> : null}</span>
          <dl className="m-0 grid gap-0.5">
            {SPACE_KEYS.filter(key => space[key]).map(key => <StagingLine key={key} label={spaceLabel[key]} text={space[key]} />)}
          </dl>
          {space.setups.length ? <ol className="m-0 grid list-none gap-1.5 border-l border-border pl-3">
            {space.setups.map(setup => <li key={setup.id} className="grid gap-0.5">
              <span className="text-xs text-muted-foreground"><span className="font-medium text-foreground">{setup.id} {setup.label}</span>{setup.shots.length ? <span className="tabular-nums"> · {setup.shots.map(index => `R${index}`).join(' ')}</span> : null}</span>
              <dl className="m-0 grid gap-0.5">
                {SETUP_KEYS.filter(key => setup[key]).map(key => <StagingLine key={key} label={setupLabel[key]} text={setup[key]} />)}
              </dl>
            </li>)}
          </ol> : null}
        </li>)}
      </ol>
    </Section> : null}
    <Section title={m.agent_reference_layer_style()}>
      <dl className="m-0 grid gap-2">
        {STYLE_KEYS.map(key => <EditableField key={key} label={styleLabel[key]} value={style[key]} onSave={next => edit.apply(current => ({ ...current, style: { ...current.style, [key]: next } }))} />)}
      </dl>
    </Section>
    <Section title={m.agent_reference_layer_narrative()}>
      <dl className="m-0 grid gap-2">
        <EditableField label={m.agent_reference_logline()} value={breakdown.narrative.logline} onSave={next => edit.apply(current => ({ ...current, narrative: { ...current.narrative, logline: next } }))} />
        <EditableField label={m.agent_reference_hook()} value={breakdown.narrative.hook} onSave={next => edit.apply(current => ({ ...current, narrative: { ...current.narrative, hook: next } }))} />
        <EditableField label={m.agent_reference_cta()} value={breakdown.narrative.callToAction} onSave={next => edit.apply(current => ({ ...current, narrative: { ...current.narrative, callToAction: next } }))} />
        {breakdown.narrative.beats.map((beat, index) => <EditableField key={index} label={`${beat.label}${beat.shots ? ` · ${beat.shots}` : ''}`} value={beat.text}
          onSave={next => edit.apply(current => ({ ...current, narrative: { ...current.narrative, beats: current.narrative.beats.map((item, at) => at === index ? { ...item, text: next } : item) } }))} />)}
      </dl>
    </Section>
    <Section title={m.agent_reference_shot_list({ count: breakdown.shots.length })}>
      <ol className="m-0 grid list-none gap-3 p-0">
        {breakdown.shots.map(shot => {
          const tags = [shot.continuous ? m.agent_reference_tag_continuous() : '', shot.hold ? m.agent_reference_tag_hold() : '', shot.layer === 'graphic' ? m.agent_reference_tag_graphic() : ''].filter(Boolean)
          return <li key={shot.index} className="group/shot grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3">
            <button type="button" onClick={() => setPlaying(current => current === shot.index ? undefined : shot.index)} aria-expanded={playing === shot.index}
              aria-label={m.agent_reference_shot_play({ index: shot.index })}
              className="grid content-start gap-1 rounded-md text-left focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
              {shot.sheetMediaId ? <MediaImage alt={`R${shot.index}`} loading="lazy" source={{ type: 'media', media: { mediaObjectId: shot.sheetMediaId, url: '' } }} className="aspect-[3/1] w-full rounded-sm object-cover" /> : null}
              <span className="text-xs text-muted-foreground tabular-nums">R{shot.index} · {timecode(shot.start)}</span>
            </button>
            <div className="grid min-w-0 gap-0.5 text-caption leading-6">
              <span className={cn('flex flex-wrap items-center gap-x-1.5 text-xs', shot.method === 'none' ? 'text-warning' : 'text-muted-foreground')}>
                {shot.method === 'none' ? m.agent_reference_shot_unread() : [shot.framing, shot.angle, shot.camera].filter(Boolean).join(' · ')}
                <span className="tabular-nums">· {(shot.end - shot.start).toFixed(1)}s</span>
                {tags.map(tag => <span key={tag} className="rounded-sm bg-muted px-1 text-[0.6875rem] text-foreground-secondary">{tag}</span>)}
                <Button size="icon-xs" variant="ghost" className="ml-auto size-5 text-muted-foreground opacity-0 group-hover/shot:opacity-100 focus-visible:opacity-100"
                  aria-label={`${m.agent_reference_edit_field()}: R${shot.index}`} onClick={() => { setEditingShot(shot.index); setPlaying(shot.index) }}><Pencil className="size-3" /></Button>
              </span>
              {shot.content ? <span className="text-foreground">{shot.content}</span> : null}
              {shot.speech ? <span className="text-foreground-secondary">「{shot.speech}」{shot.speechSource === 'subtitle' ? <span className="text-xs text-muted-foreground"> · {m.agent_reference_speech_subtitle()}</span> : null}</span> : null}
            </div>
            {playing === shot.index ? <ReferenceSpan key={shot.index} mediaObjectId={reference.sourceMediaObjectId} start={shot.start} end={shot.end} autoPlay loop
              label={`R${shot.index}`} className="col-span-2" /> : null}
            {editingShot === shot.index ? <dl className="col-span-2 m-0 grid gap-2 rounded-lg bg-background p-2 shadow-xs">
              {SHOT_FIELDS.map(field => <ShotFieldEditor key={field} label={shotLabel[field]} value={shot[field] ?? ''}
                onSave={next => edit.apply(current => ({ ...current, shots: current.shots.map(item => item.index === shot.index ? { ...item, [field]: next } : item) }))} />)}
              <Button size="xs" variant="ghost" className="justify-self-end" onClick={() => setEditingShot(undefined)}>{m.common_cancel()}</Button>
            </dl> : null}
          </li>
        })}
      </ol>
    </Section>
    {breakdown.transcript.length ? <Section title={m.agent_reference_transcript()}>
      <ol className="m-0 grid list-none gap-1 p-0">
        {breakdown.transcript.map((line, index) => <li key={index} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-caption leading-6">
          <button type="button" className="text-xs text-muted-foreground tabular-nums hover:text-foreground" onClick={() => onSeek(line.start)}>{timecode(line.start)}</button>
          <span className="text-foreground-secondary">{line.text}</span>
        </li>)}
      </ol>
    </Section> : null}
    {breakdown.limitations.length ? <ul className="m-0 grid list-none gap-0.5 p-0 text-xs leading-5 text-muted-foreground">
      {breakdown.limitations.map(item => <li key={item}>{item}</li>)}
    </ul> : null}
  </div>
}

/** One line of the analysed staging, read as written. */
function StagingLine({ label, text }: { label: string; text: string }) {
  return <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="m-0 text-foreground-secondary">{text}</dd>
  </div>
}

/** One field of a shot, editable even when empty (a shot's fields are often left blank when unseen). */
function ShotFieldEditor({ label, value, onSave }: { label: string; value: string; onSave(next: string): Promise<boolean> }) {
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)
  const m = useMessages()
  useEffect(() => setDraft(value), [value])
  const changed = draft.trim() !== value.trim()
  return <label className="grid gap-1">
    <span className="text-xs text-muted-foreground">{label}</span>
    <span className="flex items-start gap-1">
      <Textarea aria-label={label} value={draft} rows={1} onChange={event => setDraft(event.target.value)} className="min-h-8 flex-1 resize-y text-sm leading-6" />
      {changed ? <Button size="xs" disabled={saving} onClick={async () => { setSaving(true); await onSave(draft.trim()); setSaving(false) }}>{saving ? <Spinner className="size-3" /> : null}{m.common_save()}</Button> : null}
    </span>
  </label>
}

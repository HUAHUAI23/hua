import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { assetStyleRevision, type StoryAsset } from '@mina/contracts/modules/story-assets'
import { ImageIcon, MessageSquarePlus, Plus, Wand2 } from 'lucide-react'
import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@mina/ui/components/dialog'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { SelectField } from '@mina/ui/components/select-field'
import { Spinner } from '@mina/ui/components/spinner'
import { Textarea } from '@mina/ui/components/textarea'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'

import { useMessages } from '../../../../app/i18n-provider'
import { MediaImage } from '../../../../components/media/MediaImage'
import { getErrorMessage } from '../../../../lib/http'
import type { WorkspacePanelProps } from '../../../agent-session/domain/panel-registry'
import { useStyleProfile } from '../../../series-studio/hooks/use-style-profile'
import { getStoryAsset } from '../../../story-assets/api/story-assets.client'
import { StoryAssetStateEditor } from '../../../story-assets/components/story-asset-state-editor'
import { storyAssetKeys, useStoryAssetMutations, useStoryAssets } from '../../../story-assets/hooks/use-story-assets'
import type { ProductionView } from '../production-view'
import { AskAgent, Section, StatusDot } from './shared'
import { ImagePlan } from './ImagePlan'
import { AssetImageEdit } from './AssetImageEdit'
import { PanelFrame } from './PanelFrame'
import { defaultState, stateImage } from './asset-images'

const ASSET_TYPES = ['prop', 'character', 'scene'] as const


/** People, places and objects: each a card with its look and its states; opening one shows and edits all of it. */
export function AssetsPanel(props: WorkspacePanelProps) {
  const m = useMessages()
  return <PanelFrame session={props.session} empty={m.agent_production_assets_empty()}>{view => <AssetsBody {...props} view={view} />}</PanelFrame>
}

function AssetsBody({ session, view, onPoint, onAsk, onEstimate, onAct }: WorkspacePanelProps & { view: ProductionView }) {
  const m = useMessages()
  const client = useQueryClient()
  const scope = useMemo(() => ({ type: 'project' as const, id: view.workspace.projectId }), [view.workspace.projectId])
  const assets = useStoryAssets(scope, { coversOnly: true })
  const mutations = useStoryAssetMutations(scope)
  // An image the agent rendered changes the counts the facts report: read the library again then.
  const counts = view.overview.assets.map(asset => `${asset.ref}:${asset.states.map(state => state.images).join(',')}`).join('|')
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    void client.invalidateQueries({ queryKey: storyAssetKeys.scope(scope) })
  }, [client, counts, scope])
  const [openId, setOpenId] = useState<string>()
  const items = assets.data ?? []
  const card = items.find(asset => asset.id === openId)
  const partial = !!card && (card.imageCount ?? 0) > card.images.length
  const detail = useQuery({
    queryKey: [...storyAssetKeys.scope(scope), 'detail', openId],
    queryFn: () => getStoryAsset(openId!),
    enabled: partial,
  })
  const open = partial ? detail.data : card
  return <div className="grid gap-4">
    <div className="flex min-h-8 items-center justify-between gap-2">
      <p className="m-0 text-xs text-muted-foreground tabular-nums">{m.agent_production_assets_count({ count: items.length })}</p>
      <AddAsset onAdd={async input => {
        try { await mutations.create.mutateAsync({ ...input, aliases: [], attributes: {} }) } catch (error) { toast.error(getErrorMessage(error, m.agent_action_failed())); throw error }
      }} />
    </div>
    {view.overview.imagePlan ? <ImagePlan plan={view.overview.imagePlan} session={session} onEstimate={onEstimate} onAct={onAct} /> : null}
    {assets.isPending ? <Spinner className="size-4 text-muted-foreground" />
      : !items.length ? <p className="m-0 text-sm text-muted-foreground">{m.agent_production_assets_empty()}</p>
        : <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-x-3 gap-y-5 p-0">
          {items.map(asset => <li key={asset.id}><AssetCard asset={asset} onOpen={() => setOpenId(asset.id)} onPoint={() => onPoint({ kind: 'asset', id: asset.refKey, label: asset.name })} /></li>)}
        </ul>}
    {partial && detail.isPending && <Spinner className="size-4" />}
    {partial && detail.isError && <Button variant="outline" onClick={() => void detail.refetch()}>{m.agent_action_failed()}</Button>}
    {open ? <AssetDialog asset={open} view={view} onClose={() => setOpenId(undefined)} onAsk={onAsk} onEstimate={onEstimate} onAct={onAct} /> : null}
  </div>
}

function AssetCard({ asset, onOpen, onPoint }: { asset: StoryAsset; onOpen(): void; onPoint(): void }) {
  const m = useMessages()
  const base = defaultState(asset)
  const cover = base ? stateImage(asset, base.id) : asset.images[0]
  const missing = asset.variants.filter(variant => !stateImage(asset, variant.id)).length
  return <div className="group relative grid min-w-0 gap-2">
    <button type="button" onClick={onOpen} aria-label={`${m.agent_production_asset_open()}: ${asset.name}`}
      className="grid min-w-0 gap-2 rounded-lg text-left focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
      <span className="relative grid aspect-square place-items-center overflow-hidden rounded-lg bg-background shadow-xs transition-shadow group-hover:shadow-md">
        {cover ? <MediaImage alt={asset.name} loading="lazy" source={{ type: 'media', media: { mediaObjectId: cover.mediaObjectId, url: '' } }} className="size-full object-cover" />
          : <ImageIcon aria-hidden="true" className="size-6 text-foreground-faint" />}
      </span>
      <span className="grid min-w-0 gap-1 px-0.5 pr-8">
        <span className="truncate text-sm font-medium text-foreground">{asset.name}</span>
        <span className="flex min-w-0 items-center gap-1.5">
          {asset.variants.slice(0, 6).map(variant => {
            const image = stateImage(asset, variant.id)
            return <span key={variant.id} title={variant.title} className="size-5 flex-none overflow-hidden rounded-[5px] bg-muted ring-1 ring-border-subtle">
              {image ? <MediaImage alt={variant.title} loading="lazy" source={{ type: 'media', media: { mediaObjectId: image.mediaObjectId, url: '' } }} className="size-full object-cover" /> : null}
            </span>
          })}
          {missing ? <StatusDot tone="attention" label={m.agent_production_asset_missing({ count: missing })} className="ml-1" /> : null}
        </span>
      </span>
    </button>
    <HoverTooltip label={m.agent_production_point()} className="absolute right-0 bottom-0">
      <Button size="icon-sm" variant="ghost" aria-label={`${m.agent_production_point()}: ${asset.name}`} onClick={onPoint}
        className="text-foreground-faint hover:text-foreground"><MessageSquarePlus /></Button>
    </HoverTooltip>
  </div>
}

/**
 * One asset in full: its look per state with every image, its description, which shots use it,
 * and what the agent should change. Direct edits save at once; drawing images again goes through
 * the agent, which plans the prompt for what changed.
 */
function AssetDialog({ asset, view, onClose, onAsk, onEstimate, onAct }: { asset: StoryAsset; view: ProductionView; onClose(): void } & Pick<WorkspacePanelProps, 'onAsk' | 'onEstimate' | 'onAct'>) {
  const m = useMessages()
  const scope = useMemo(() => ({ type: 'project' as const, id: view.workspace.projectId }), [view.workspace.projectId])
  const mutations = useStoryAssetMutations(scope)
  const style = useStyleProfile(scope, undefined)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [variantId, setVariantId] = useState(defaultState(asset)?.id)
  const variant = asset.variants.find(entry => entry.id === variantId) ?? defaultState(asset)
  const [name, setName] = useState(asset.name)
  const [description, setDescription] = useState(asset.description ?? '')
  const refs = new Set([asset.refKey, ...asset.variants.map(entry => entry.refKey), ...asset.images.map(image => image.refKey)])
  const usedBy = view.overview.shots.filter(shot => shot.refs?.some(ref => refs.has(ref)))
  const selection = variant && !variant.isDefault
    ? [{ kind: 'asset_state', id: variant.refKey, label: `${asset.name} · ${variant.title}` }]
    : [{ kind: 'asset', id: asset.refKey, label: asset.name }]
  const saveName = () => {
    const next = name.trim()
    if (next && next !== asset.name) mutations.update.mutate({ assetId: asset.id, patch: { name: next } }, { onError: error => toast.error(getErrorMessage(error, m.agent_action_failed())) })
  }
  return <Dialog open onOpenChange={next => { if (!next) onClose() }}>
    <DialogContent onOpenAutoFocus={event => event.preventDefault()} className="flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-6xl">
      <div className="flex flex-none items-center gap-2.5 px-6 pt-5 pb-3 pr-14">
        <DialogTitle className="sr-only">{asset.name}</DialogTitle>
        <DialogDescription className="sr-only">{m.agent_production_asset_dialog_description()}</DialogDescription>
        <Input value={name} aria-label={m.common_name()} onChange={event => setName(event.target.value)} onBlur={saveName}
          onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}
          className="h-9 w-auto max-w-md min-w-24 border-transparent bg-transparent px-2 text-lg font-semibold shadow-none [field-sizing:content] hover:border-border focus-visible:border-border" />
        <Badge variant="secondary" className="flex-none">{{ prop: m.story_assets_type_prop(), character: m.story_assets_type_character(), scene: m.story_assets_type_scene() }[asset.assetType]}</Badge>
      </div>
      <div ref={rootRef} className="grid min-h-0 flex-1 gap-8 overflow-y-auto px-6 pb-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(18rem,1fr)] lg:overflow-hidden">
        <div className="min-w-0 lg:overflow-y-auto lg:pr-1">
          <StoryAssetStateEditor asset={asset} selectedVariantId={variant?.id} onSelectVariant={setVariantId} pasteEnabled pasteAreaRef={rootRef}
            referenceStyleRevision={assetStyleRevision(style.profile?.image)}
            imageActions={selected => variant ? <>
              <AssetImageEdit key={selected?.refKey ?? variant.id} current={selected} variant={variant} scope={asset.scope} onEstimate={onEstimate} onAct={onAct} />
              <RedrawRequest asset={asset} stateTitle={variant.title} selection={selection} onAsk={onAsk} />
            </> : undefined} />
        </div>
        <aside className="grid min-w-0 content-start gap-7 lg:overflow-y-auto lg:pr-1">
          <Section title={m.story_assets_identity_description()} aside={description !== (asset.description ?? '')
            ? <Button size="xs" variant="ghost" disabled={mutations.update.isPending}
                onClick={() => mutations.update.mutate({ assetId: asset.id, patch: { description: description.trim() || null } }, { onError: error => toast.error(getErrorMessage(error, m.agent_action_failed())) })}>
                {m.story_assets_save()}</Button> : undefined}>
            <Textarea value={description} aria-label={m.story_assets_identity_description()} placeholder={m.story_assets_description_placeholder()}
              className="min-h-28 resize-y border-transparent bg-muted/60 text-sm leading-6 shadow-none focus-visible:border-border" onChange={event => setDescription(event.target.value)} />
          </Section>
          <Section title={m.agent_production_asset_used_by()}>
            {usedBy.length ? <div className="flex flex-wrap gap-1.5">
              {usedBy.map(shot => <span key={shot.id} className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-foreground-secondary">#{shot.index}{shot.title ? ` ${shot.title}` : ''}</span>)}
            </div> : <p className="m-0 text-sm text-muted-foreground">{m.agent_production_asset_unused()}</p>}
          </Section>
          <Section title={m.agent_production_ask_agent()}>
            <AskAgent placeholder={m.agent_production_ask_asset()} selection={selection} onAsk={onAsk} />
          </Section>
        </aside>
      </div>
    </DialogContent>
  </Dialog>
}

/**
 * Drawing a state's image again. The agent plans the prompt for what changed and the person
 * approves the render; the basis says whether the current picture is kept and edited.
 */
function RedrawRequest({ asset, stateTitle, selection, onAsk }: { asset: StoryAsset; stateTitle: string; selection: ReadonlyArray<{ kind: string; id: string; label?: string }>; onAsk: WorkspacePanelProps['onAsk'] }) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  const [basis, setBasis] = useState<'edit' | 'new'>('edit')
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const send = async () => {
    setSending(true)
    const subject = `${asset.name} · ${stateTitle}`
    const text = basis === 'edit'
      ? m.agent_production_redraw_request_edit({ subject, note: note.trim() || m.agent_production_redraw_keep_rest() })
      : m.agent_production_redraw_request_new({ subject, note: note.trim() || m.agent_production_redraw_by_description() })
    const sent = await onAsk({ text, selection })
    setSending(false)
    if (sent) { setOpen(false); setNote(''); toast.success(m.agent_production_ask_sent()) }
  }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button size="xs" variant="ghost"><Wand2 aria-hidden="true" />{m.agent_production_redraw()}</Button></PopoverTrigger>
    <PopoverContent align="end" className="grid w-80 gap-3 p-3">
      <ToggleGroup type="single" size="sm" value={basis} onValueChange={value => { if (value === 'edit' || value === 'new') setBasis(value) }} className="justify-start" aria-label={m.agent_production_redraw()}>
        <HoverTooltip label={m.agent_production_redraw_edit_hint()}><ToggleGroupItem value="edit" className="h-7 rounded-full px-3 text-xs">{m.agent_production_redraw_edit()}</ToggleGroupItem></HoverTooltip>
        <HoverTooltip label={m.agent_production_redraw_new_hint()}><ToggleGroupItem value="new" className="h-7 rounded-full px-3 text-xs">{m.agent_production_redraw_new()}</ToggleGroupItem></HoverTooltip>
      </ToggleGroup>
      <Textarea value={note} autoFocus aria-label={m.agent_production_redraw_note()} placeholder={m.agent_production_redraw_note()} className="min-h-16 resize-none text-sm" onChange={event => setNote(event.target.value)} />
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{m.common_cancel()}</Button>
        <Button size="sm" disabled={sending} onClick={() => void send()}>{m.agent_production_ask_send()}</Button>
      </div>
    </PopoverContent>
  </Popover>
}

/** Something the person brings themselves: their product, a face, a place. A name and a kind; the picture is added in its detail. */
function AddAsset({ onAdd }: { onAdd(input: { name: string; assetType: typeof ASSET_TYPES[number] }): Promise<void> }) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [assetType, setAssetType] = useState<typeof ASSET_TYPES[number]>('prop')
  const [saving, setSaving] = useState(false)
  const labels = { prop: m.story_assets_type_prop(), character: m.story_assets_type_character(), scene: m.story_assets_type_scene() }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button size="sm" variant="ghost" className={cn('text-foreground-secondary')}><Plus />{m.agent_production_asset_add()}</Button></PopoverTrigger>
    <PopoverContent align="end" className="w-64 p-3">
      <form className="grid gap-2" onSubmit={event => {
        event.preventDefault()
        if (!name.trim() || saving) return
        setSaving(true)
        void onAdd({ name: name.trim(), assetType }).then(() => { setName(''); setOpen(false) }).catch(() => undefined).finally(() => setSaving(false))
      }}>
        <Input autoFocus value={name} maxLength={160} aria-label={m.common_name()} placeholder={m.common_name()} onChange={event => setName(event.target.value)} />
        <SelectField aria-label={m.agent_production_asset_type()} value={assetType} options={ASSET_TYPES.map(value => ({ value, label: labels[value] }))} onValueChange={value => setAssetType(value as typeof ASSET_TYPES[number])} />
        <Button type="submit" size="sm" disabled={!name.trim() || saving}>{m.agent_production_asset_add()}</Button>
      </form>
    </PopoverContent>
  </Popover>
}

/**
 * The platform's language-model catalogue, kept by administrators (docs/design/language-models).
 * Every language-model picker lists these models by their official names, recommended ones first;
 * a relay that renames a model is given its name here, or told it does not offer it.
 */
import { useState } from 'react'
import { ArrowDown, ArrowUp, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import {
  LANGUAGE_MODEL_PICKS,
  type CreateLanguageModel,
  type LanguageModelCurrency,
  type LanguageModelEntry,
  type LanguageModelPick,
} from '@mina/contracts/modules/language-models'
import { bundleUpstreams, type AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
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
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { Switch } from '@mina/ui/components/switch'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { upstreamTitle } from '../../../components/settings/ai-upstreams'
import { ConnectionField } from '../../../components/settings/connection-fields'
import type { WebMessages } from '../../../lib/i18n-messages'
import { getErrorMessage } from '../../../lib/http'
import { formatLanguageModelPrice } from '../domain/language-model-choices'
import { useAdminLanguageModels, useLanguageModelMutations } from '../hooks/use-language-models'
import { MediaProbeButton } from './MediaProbeButton'

const pickLabel = (pick: LanguageModelPick, m: WebMessages): string =>
  ({ value: m.llm_pick_value(), allround: m.llm_pick_allround(), strongest: m.llm_pick_strongest() })[pick]

const chipClassName = 'inline-flex h-5 shrink-0 items-center rounded-sm px-1.5 text-micro font-medium'
const segmentClassName = 'h-7 flex-1 px-2.5 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'

export function LanguageModelCatalog() {
  const m = useMessages()
  const query = useAdminLanguageModels()
  const mutations = useLanguageModelMutations()
  const [editing, setEditing] = useState<LanguageModelEntry | 'new'>()
  const models = query.data?.items ?? []
  const move = (index: number, by: -1 | 1) => {
    const ids = models.map(model => model.id)
    const [moved] = ids.splice(index, 1)
    ids.splice(index + by, 0, moved!)
    mutations.reorder.mutate(ids, { onError: failure => toast.error(getErrorMessage(failure)) })
  }

  return <section aria-labelledby="language-model-catalog" className="grid gap-3">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid gap-1">
        <h2 id="language-model-catalog" className="m-0 text-sm font-semibold">{m.llm_catalog_title()}</h2>
        <p className="m-0 max-w-2xl text-xs leading-5 text-muted-foreground">{m.llm_catalog_hint()}</p>
      </div>
      <Button type="button" variant="outline" onClick={() => setEditing('new')}><Plus aria-hidden className="size-4" />{m.llm_catalog_add()}</Button>
    </div>
    {query.isPending ? <p role="status" className="m-0 border-y border-border py-4 text-sm text-muted-foreground">{m.llm_catalog_loading()}</p> : null}
    {query.isError ? <p role="alert" className="m-0 border-y border-border py-4 text-sm text-destructive">{getErrorMessage(query.error)}</p> : null}
    {models.length ? <ul aria-label={m.llm_catalog_title()} className="m-0 list-none border-y border-border p-0">
      {models.map((model, index) => <CatalogRow key={model.id} model={model} first={index === 0} last={index === models.length - 1}
        busy={mutations.reorder.isPending} onMove={by => move(index, by)} onEdit={() => setEditing(model)} />)}
    </ul> : null}
    {editing ? <LanguageModelDialog key={editing === 'new' ? 'new' : editing.id} model={editing === 'new' ? undefined : editing} onClose={() => setEditing(undefined)} /> : null}
  </section>
}

function CatalogRow({ model, first, last, busy, onMove, onEdit }: {
  model: LanguageModelEntry; first: boolean; last: boolean; busy: boolean; onMove(by: -1 | 1): void; onEdit(): void
}) {
  const m = useMessages()
  const relays = bundleUpstreams().flatMap(upstream => {
    const name = model.relayNames[upstream]
    if (name === undefined) return []
    return [name === null ? m.llm_catalog_relay_not_offered({ name: upstreamTitle(upstream, m) }) : m.llm_catalog_relay_named({ name: upstreamTitle(upstream, m), model: name })]
  })
  const facts = [
    model.price ? formatLanguageModelPrice(model.price) : undefined,
    model.vision === true ? m.llm_vision() : model.vision === false ? m.llm_text_only() : undefined,
    model.video === true ? m.llm_video() : undefined,
    model.audio === true ? m.llm_audio() : undefined,
    ...relays,
  ].filter(Boolean)
  return <li className={cn('grid items-center gap-x-6 gap-y-2 border-b border-border-subtle py-3 last:border-0 md:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)_auto]', !model.enabled && 'opacity-60')}>
    <div className="grid min-w-0 gap-0.5">
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-sm">{model.displayName ?? model.id}</span>
        {model.pick ? <span className={`${chipClassName} bg-accent text-foreground-secondary`}>{pickLabel(model.pick, m)}</span> : null}
        {model.platform && model.enabled ? <span className={`${chipClassName} bg-accent text-foreground-secondary`}>{m.llm_catalog_platform_chip()}</span> : null}
        {!model.enabled ? <span className={`${chipClassName} bg-muted text-muted-foreground`}>{m.llm_catalog_disabled()}</span> : null}
      </span>
      <span className="truncate font-mono text-xs text-muted-foreground">{model.id}</span>
    </div>
    <div className="grid min-w-0 gap-0.5 text-xs">
      {model.note ? <span className="truncate text-foreground-secondary">{model.note}</span> : null}
      {facts.length ? <span className="truncate text-muted-foreground tabular-nums">{facts.join(' · ')}</span> : null}
    </div>
    <div className="flex items-center gap-1">
      <HoverTooltip label={m.llm_catalog_move_up()}>
        <Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-label={`${m.llm_catalog_move_up()} · ${model.id}`} disabled={first || busy} onClick={() => onMove(-1)}><ArrowUp aria-hidden className="size-4" /></Button>
      </HoverTooltip>
      <HoverTooltip label={m.llm_catalog_move_down()}>
        <Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-label={`${m.llm_catalog_move_down()} · ${model.id}`} disabled={last || busy} onClick={() => onMove(1)}><ArrowDown aria-hidden className="size-4" /></Button>
      </HoverTooltip>
      <Button type="button" variant="ghost" size="sm" aria-label={`${m.llm_catalog_edit()} · ${model.id}`} onClick={onEdit}>{m.llm_catalog_edit()}</Button>
    </div>
  </li>
}

/** A price typed as text: a number, or nothing. */
const priceValue = (text: string): number | undefined => {
  const value = Number(text.trim())
  return text.trim() && Number.isFinite(value) && value >= 0 ? value : undefined
}

function LanguageModelDialog({ model, onClose }: { model?: LanguageModelEntry | undefined; onClose(): void }) {
  const m = useMessages()
  const mutations = useLanguageModelMutations()
  const relays = bundleUpstreams()
  const [id, setId] = useState(model?.id ?? '')
  const [displayName, setDisplayName] = useState(model?.displayName ?? '')
  const [vendor, setVendor] = useState(model?.vendor ?? '')
  const [note, setNote] = useState(model?.note ?? '')
  const [pick, setPick] = useState<LanguageModelPick | 'none'>(model?.pick ?? 'none')
  const [vision, setVision] = useState<'yes' | 'no' | 'unknown'>(model?.vision === true ? 'yes' : model?.vision === false ? 'no' : 'unknown')
  const [video, setVideo] = useState<'yes' | 'no' | 'unknown'>(model?.video === true ? 'yes' : model?.video === false ? 'no' : 'unknown')
  const [audio, setAudio] = useState<'yes' | 'no' | 'unknown'>(model?.audio === true ? 'yes' : model?.audio === false ? 'no' : 'unknown')
  const [currency, setCurrency] = useState<LanguageModelCurrency>(model?.price?.currency ?? 'CNY')
  const [input, setInput] = useState(model?.price ? String(model.price.input) : '')
  const [output, setOutput] = useState(model?.price ? String(model.price.output) : '')
  const [priceNote, setPriceNote] = useState(model?.price?.note ?? '')
  const [relayNames, setRelayNames] = useState<Partial<Record<AiUpstream, string | null>>>(model?.relayNames ?? {})
  const [enabled, setEnabled] = useState(model?.enabled ?? true)
  const [platform, setPlatform] = useState(model?.platform ?? false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState('')
  const busy = mutations.create.isPending || mutations.update.isPending || mutations.remove.isPending
  const official = id.trim()

  const submit = async () => {
    setError('')
    const inputPrice = priceValue(input)
    const outputPrice = priceValue(output)
    if ((input.trim() && inputPrice === undefined) || (output.trim() && outputPrice === undefined) || (inputPrice === undefined) !== (outputPrice === undefined)) {
      setError(m.llm_catalog_price_invalid()); return
    }
    // Only a relay that renames the model or does not offer it is stored; the rest send the official name.
    const names: Partial<Record<AiUpstream, string | null>> = {}
    for (const [upstream, name] of Object.entries(relayNames) as [AiUpstream, string | null | undefined][]) {
      if (name === null) names[upstream] = null
      else if (name?.trim() && name.trim() !== official) names[upstream] = name.trim()
    }
    const entry: Omit<CreateLanguageModel, 'id'> = {
      ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
      ...(vendor.trim() ? { vendor: vendor.trim() } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(pick !== 'none' ? { pick } : {}),
      ...(vision !== 'unknown' ? { vision: vision === 'yes' } : {}),
      ...(video !== 'unknown' ? { video: video === 'yes' } : {}),
      ...(audio !== 'unknown' ? { audio: audio === 'yes' } : {}),
      ...(inputPrice !== undefined && outputPrice !== undefined ? { price: { currency, input: inputPrice, output: outputPrice, ...(priceNote.trim() ? { note: priceNote.trim() } : {}) } } : {}),
      relayNames: names,
      defaultFor: (model?.defaultFor ?? []).filter(upstream => names[upstream] !== null),
      enabled,
      platform,
    }
    try {
      if (model) await mutations.update.mutateAsync({ id: model.id, input: entry })
      else await mutations.create.mutateAsync({ id: official, ...entry })
      toast.success(m.settings_saved()); onClose()
    } catch (failure) { setError(getErrorMessage(failure)) }
  }

  const remove = async () => {
    try { await mutations.remove.mutateAsync(model!.id); toast.success(m.llm_catalog_deleted()); onClose() } catch (failure) { setError(getErrorMessage(failure)); setConfirmDelete(false) }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className="max-h-[90dvh] gap-0 overflow-y-auto rounded-md p-0 sm:max-w-[600px]" showCloseButton={!busy}>
      <DialogHeader className="px-5 pt-5 pb-4">
        <DialogTitle className="text-base">{model ? m.llm_catalog_edit_title({ model: model.displayName ?? model.id }) : m.llm_catalog_add_title()}</DialogTitle>
        <DialogDescription className="leading-6">{m.llm_catalog_dialog_hint()}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => { event.preventDefault(); void submit() }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-5 border-t border-border px-5 py-4">
          <ConnectionField label={m.llm_catalog_id()} hint={m.llm_catalog_id_hint()}>
            <Input className="h-8 font-mono text-sm" required disabled={Boolean(model)} maxLength={300} autoCapitalize="none" spellCheck={false}
              placeholder="deepseek-flash" value={id} onChange={event => setId(event.target.value)} />
          </ConnectionField>
          <div className="grid gap-5 sm:grid-cols-2">
            <ConnectionField label={m.llm_catalog_display_name()}>
              <Input className="h-8" maxLength={80} placeholder={official || 'DeepSeek V4.1 Flash'} value={displayName} onChange={event => setDisplayName(event.target.value)} />
            </ConnectionField>
            <ConnectionField label={m.llm_catalog_vendor()}>
              <Input className="h-8" maxLength={40} placeholder="DeepSeek" value={vendor} onChange={event => setVendor(event.target.value)} />
            </ConnectionField>
          </div>
          <ConnectionField label={m.llm_catalog_note()} hint={m.llm_catalog_note_hint()}>
            <Input className="h-8" maxLength={160} value={note} onChange={event => setNote(event.target.value)} />
          </ConnectionField>
          <ConnectionField label={m.llm_catalog_pick()} hint={m.llm_catalog_pick_hint()}>
            <ToggleGroup type="single" size="sm" aria-label={m.llm_catalog_pick()} className="w-full gap-0.5 rounded-md bg-muted p-0.5"
              value={pick} onValueChange={value => { if (value) setPick(value as LanguageModelPick | 'none') }}>
              <ToggleGroupItem value="none" className={segmentClassName}>{m.llm_catalog_pick_none()}</ToggleGroupItem>
              {LANGUAGE_MODEL_PICKS.map(value => <ToggleGroupItem key={value} value={value} className={segmentClassName}>{pickLabel(value, m)}</ToggleGroupItem>)}
            </ToggleGroup>
          </ConnectionField>
          <ConnectionField label={m.llm_catalog_vision()} hint={m.llm_catalog_vision_hint()}>
            <ToggleGroup type="single" size="sm" aria-label={m.llm_catalog_vision()} className="w-full gap-0.5 rounded-md bg-muted p-0.5"
              value={vision} onValueChange={value => { if (value) setVision(value as typeof vision) }}>
              <ToggleGroupItem value="yes" className={segmentClassName}>{m.llm_catalog_vision_yes()}</ToggleGroupItem>
              <ToggleGroupItem value="no" className={segmentClassName}>{m.llm_catalog_vision_no()}</ToggleGroupItem>
              <ToggleGroupItem value="unknown" className={segmentClassName}>{m.llm_catalog_vision_unknown()}</ToggleGroupItem>
            </ToggleGroup>
          </ConnectionField>
          <ConnectionField label={m.llm_catalog_video()} hint={m.llm_catalog_video_hint()}>
            <ToggleGroup type="single" size="sm" aria-label={m.llm_catalog_video()} className="w-full gap-0.5 rounded-md bg-muted p-0.5"
              value={video} onValueChange={value => { if (value) setVideo(value as typeof video) }}>
              <ToggleGroupItem value="yes" className={segmentClassName}>{m.llm_catalog_vision_yes()}</ToggleGroupItem>
              <ToggleGroupItem value="no" className={segmentClassName}>{m.llm_catalog_vision_no()}</ToggleGroupItem>
              <ToggleGroupItem value="unknown" className={segmentClassName}>{m.llm_catalog_vision_unknown()}</ToggleGroupItem>
            </ToggleGroup>
            {model ? <MediaProbeButton model={model.id} kind="video" /> : null}
          </ConnectionField>
          <ConnectionField label={m.llm_catalog_audio()} hint={m.llm_catalog_audio_hint()}>
            <ToggleGroup type="single" size="sm" aria-label={m.llm_catalog_audio()} className="w-full gap-0.5 rounded-md bg-muted p-0.5"
              value={audio} onValueChange={value => { if (value) setAudio(value as typeof audio) }}>
              <ToggleGroupItem value="yes" className={segmentClassName}>{m.llm_catalog_vision_yes()}</ToggleGroupItem>
              <ToggleGroupItem value="no" className={segmentClassName}>{m.llm_catalog_vision_no()}</ToggleGroupItem>
              <ToggleGroupItem value="unknown" className={segmentClassName}>{m.llm_catalog_vision_unknown()}</ToggleGroupItem>
            </ToggleGroup>
            {model ? <MediaProbeButton model={model.id} kind="audio" /> : null}
          </ConnectionField>
          <section className="grid gap-2">
            <div className="grid gap-1">
              <h3 className="m-0 text-sm font-medium">{m.llm_catalog_price()}</h3>
              <p className="m-0 text-xs leading-5 text-muted-foreground">{m.llm_catalog_price_hint()}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)_minmax(0,1fr)]">
              <ToggleGroup type="single" size="sm" aria-label={m.llm_catalog_currency()} className="w-full gap-0.5 rounded-md bg-muted p-0.5"
                value={currency} onValueChange={value => { if (value) setCurrency(value as LanguageModelCurrency) }}>
                <ToggleGroupItem value="CNY" className={segmentClassName}>¥</ToggleGroupItem>
                <ToggleGroupItem value="USD" className={segmentClassName}>$</ToggleGroupItem>
              </ToggleGroup>
              <Input className="h-8 tabular-nums" inputMode="decimal" aria-label={m.llm_catalog_price_input()} placeholder={m.llm_catalog_price_input()} value={input} onChange={event => setInput(event.target.value)} />
              <Input className="h-8 tabular-nums" inputMode="decimal" aria-label={m.llm_catalog_price_output()} placeholder={m.llm_catalog_price_output()} value={output} onChange={event => setOutput(event.target.value)} />
            </div>
            <Input className="h-8" maxLength={40} aria-label={m.llm_catalog_price_note()} placeholder={m.llm_catalog_price_note_placeholder()} value={priceNote} onChange={event => setPriceNote(event.target.value)} />
          </section>
          {relays.length ? <section className="grid gap-2">
            <div className="grid gap-1">
              <h3 className="m-0 text-sm font-medium">{m.llm_catalog_relays()}</h3>
              <p className="m-0 text-xs leading-5 text-muted-foreground">{m.llm_catalog_relays_hint()}</p>
            </div>
            <div className="grid gap-3 rounded-md border border-border-subtle p-3">
              {relays.map(upstream => {
                const name = upstreamTitle(upstream, m)
                const offered = relayNames[upstream] !== null
                return <div key={upstream} className="grid gap-2">
                  <div className="flex items-center gap-3">
                    <span className="w-16 shrink-0 text-sm">{name}</span>
                    <Input className="h-8 min-w-0 flex-1 font-mono text-xs" aria-label={m.llm_catalog_relay_name({ name })} disabled={!offered} autoCapitalize="none" spellCheck={false}
                      placeholder={offered ? official || m.llm_catalog_relay_same() : m.llm_catalog_relay_not_offered({ name })}
                      value={offered ? relayNames[upstream] ?? '' : ''}
                      onChange={event => setRelayNames(current => ({ ...current, [upstream]: event.target.value }))} />
                    <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                      <Switch size="sm" checked={offered} aria-label={m.llm_catalog_relay_offers({ name })}
                        onCheckedChange={checked => setRelayNames(current => ({ ...current, [upstream]: checked ? '' : null }))} />
                      {m.llm_catalog_relay_offered()}
                    </label>
                  </div>

                </div>
              })}
            </div>
          </section> : null}
          <label className="flex items-start gap-3 rounded-md bg-muted p-3 text-sm">
            <Switch className="mt-0.5" checked={enabled} onCheckedChange={setEnabled} aria-label={m.llm_catalog_enabled()} />
            <span>{m.llm_catalog_enabled()}<span className="mt-1 block text-xs leading-5 text-muted-foreground">{m.llm_catalog_enabled_hint()}</span></span>
          </label>
          <label className="flex items-start gap-3 rounded-md bg-muted p-3 text-sm">
            <Switch className="mt-0.5" checked={platform && enabled} disabled={!enabled} onCheckedChange={setPlatform} aria-label={m.llm_catalog_platform()} />
            <span className={enabled ? undefined : 'text-muted-foreground'}>{m.llm_catalog_platform()}<span className="mt-1 block text-xs leading-5 text-muted-foreground">{m.llm_catalog_platform_hint()}</span></span>
          </label>
          {error ? <p role="alert" className="m-0 rounded-md bg-destructive/5 p-3 text-sm leading-6 text-destructive">{error}</p> : null}
        </fieldset>
        <div className="flex items-center justify-between gap-3 border-t border-border bg-background px-5 py-3">
          {model?.origin === 'custom'
            ? <Button type="button" variant="ghost" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => setConfirmDelete(true)}>{m.llm_catalog_delete()}</Button>
            : <span />}
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{m.settings_cancel()}</Button>
            <Button className="h-8 px-5" type="submit" disabled={busy || !official}>{busy ? <Loader2 className="animate-spin" size={16} /> : null}{m.settings_save()}</Button>
          </div>
        </div>
      </form>
      <AlertDialog open={confirmDelete} onOpenChange={open => { if (!open && !busy) setConfirmDelete(false) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.llm_catalog_delete_title({ model: model?.displayName ?? model?.id ?? '' })}</AlertDialogTitle>
            <AlertDialogDescription>{m.llm_catalog_delete_hint()}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{m.settings_cancel()}</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={event => { event.preventDefault(); void remove() }}>{m.llm_catalog_delete()}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DialogContent>
  </Dialog>
}

import { useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, History, ListChecks, ListEnd, Sparkles, SquareDashed } from 'lucide-react'
import type { CarryCompression, CarryPreview, FreeChatConversation } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { SelectField } from '@mina/ui/components/select-field'
import { Spinner } from '@mina/ui/components/spinner'
import { Switch } from '@mina/ui/components/switch'
import { Textarea } from '@mina/ui/components/textarea'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { PresetNumberField } from '../../../components/form/PresetNumberField'
import { getErrorMessage } from '../../../lib/http'
import { AccountModelPicker } from '../../language-models/components/AccountModelPicker'
import { useModelPreferences } from '../../language-models/hooks/use-language-models'
import { freeChatClient } from '../api/free-chat-client'
import { freeChatKeys } from '../api/free-chat-keys'
import { upsertLane, usePacks } from '../api/use-free-chat'
import { DEFAULT_COMPRESSION, toLaneCarry, type CarryChoice, type CarryMode, type SourceChoice } from '../domain/carry'
import { formatTokens } from '../domain/format'
import { laneTitle } from '../domain/lane-label'
import { CarrySourcePicker } from './CarrySourcePicker'
import { PresetPicker } from './PresetPicker'
import { useConversationController, type LaneDraft } from './conversation-context'

const modeItemClassName = 'h-7 flex-1 px-2 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'

/** Debounce a value so a burst of choices costs one preview. */
const useSettled = <T,>(value: T, delay = 200): T => {
  const [settled, setSettled] = useState(value)
  useEffect(() => { const timer = setTimeout(() => setSettled(value), delay); return () => clearTimeout(timer) }, [value, delay])
  return settled
}

/**
 * Open a lane (docs/design/free-chat/04 §4.4): which preset, what history it starts with and how
 * that history travels, optionally compressed by AI. The live estimate keeps the cost visible.
 */
export function NewLaneDialog({ draft }: { draft: LaneDraft }) {
  const m = useMessages()
  const client = useQueryClient()
  const controller = useConversationController()
  const packs = usePacks()
  const models = useModelPreferences({})
  const lanes = controller.lanes
  const forkLane = draft.carry && 'sourceLaneId' in draft.carry ? controller.laneById(draft.carry.sourceLaneId) : undefined
  const initialSource = forkLane?.id ?? controller.activeLane?.id
  const [presetId, setPresetId] = useState<string | null>(draft.presetId)
  const presetName = packs.data?.flatMap(pack => pack.presets).find(preset => preset.id === presetId)?.name
  const [name, setName] = useState('')
  const [choice, setChoice] = useState<CarryChoice>(() => ({
    mode: draft.carry?.mode === 'recent' ? 'recent' : draft.carry?.mode === 'none' ? 'none' : 'inherit',
    sourceLaneId: initialSource,
    ...(draft.carry && 'untilOrder' in draft.carry && draft.carry.untilOrder !== undefined ? { untilOrder: draft.carry.untilOrder } : {}),
    recentTurns: 6,
    sources: Object.fromEntries(lanes.map(lane => [lane.id, { pick: lane.id === initialSource ? 'all' : 'skip', turns: 6, userOrders: [], content: 'both' } satisfies SourceChoice])),
  }))
  const [compressOn, setCompressOn] = useState(false)
  const [compression, setCompression] = useState<CarryCompression>(DEFAULT_COMPRESSION)
  const [pending, setPending] = useState(false)

  const carry = toLaneCarry(choice)
  const request = useSettled({ presetId, carry, ...(compressOn && carry.mode !== 'none' ? { compress: compression } : {}) })
  const preview = useQuery({
    queryKey: [...freeChatKeys.carry(controller.id, 'preview'), request],
    queryFn: () => freeChatClient.lanes.preview(controller.id, request),
    enabled: request.carry.mode !== 'none',
    staleTime: 10_000,
  })
  const estimate = request.carry.mode === 'none' ? undefined : preview.data
  const overWindow = Boolean(estimate?.windowTokens && estimate.totalTokens > estimate.windowTokens)

  const submit = async () => {
    if (pending) return
    setPending(true)
    try {
      const lane = await freeChatClient.lanes.create(controller.id, {
        presetId, carry,
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(compressOn && carry.mode !== 'none' ? { compress: compression } : {}),
        ...(draft.fromMessageId ? { fromMessageId: draft.fromMessageId } : {}),
        ...(draft.message ? { message: { parts: [{ type: 'text', text: draft.message }] } } : {}),
      })
      upsertLane(client, controller.id, lane)
      client.setQueryData<FreeChatConversation>(freeChatKeys.conversation(controller.id), current => current ? { ...current, activeLaneId: lane.id } : current)
      controller.setViewLane(undefined)
      controller.closeNewLane()
    } catch (error) {
      toast.error(getErrorMessage(error, m.free_chat_action_failed()))
    } finally { setPending(false) }
  }

  const sourceOptions = lanes.map(lane => ({ value: lane.id, label: laneTitle(lane, m.free_chat_lane_word()) }))
  const modes: Array<{ value: CarryMode; label: string; hint: string; icon: ReactNode }> = [
    { value: 'inherit', label: m.free_chat_carry_inherit(), hint: m.free_chat_carry_inherit_hint(), icon: <History /> },
    { value: 'recent', label: m.free_chat_carry_recent(), hint: m.free_chat_carry_recent_hint(), icon: <ListEnd /> },
    { value: 'none', label: m.free_chat_carry_none(), hint: m.free_chat_carry_none_desc(), icon: <SquareDashed /> },
    { value: 'custom', label: m.free_chat_carry_custom(), hint: m.free_chat_carry_custom_hint(), icon: <ListChecks /> },
  ]
  const compressing = compressOn && choice.mode !== 'none'
  const showSource = (choice.mode === 'inherit' || choice.mode === 'recent') && lanes.length > 1 && !draft.fromMessageId
  const showDetail = showSource || choice.mode === 'recent' || choice.mode === 'custom' || choice.mode === 'none' || Boolean(draft.fromMessageId && forkLane)

  return <Dialog open onOpenChange={open => { if (!open && !pending) controller.closeNewLane() }}>
    <DialogContent closeLabel={m.common_cancel()} className="max-h-[min(48rem,calc(100dvh-2rem))] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-xl">
      <DialogHeader className="px-5 pt-5 pb-3">
        <DialogTitle>{draft.message ? m.free_chat_lane_new_from_edit() : m.free_chat_lane_new_title({ preset: presetName ?? m.free_chat_no_preset() })}</DialogTitle>
        <DialogDescription>{m.free_chat_lane_new_description()}</DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 content-start gap-6 overflow-y-auto overscroll-contain px-5 pt-2 pb-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid grid-rows-[auto_1fr] gap-1.5">
            <Label htmlFor="lane-preset" className="text-xs font-normal text-muted-foreground">{m.free_chat_lane_preset()}</Label>
            <PresetPicker fieldId="lane-preset" packs={packs.data ?? []} value={presetId} onChange={setPresetId} />
          </div>
          <div className="grid grid-rows-[auto_1fr] gap-1.5">
            <Label htmlFor="lane-name" className="text-xs font-normal text-muted-foreground">{m.free_chat_lane_name()}</Label>
            <Input id="lane-name" className="h-full min-h-8" value={name} maxLength={60} placeholder={presetName ?? m.free_chat_lane_name_placeholder()} onChange={event => setName(event.target.value)} />
          </div>
        </div>

        <section className="grid gap-3" aria-labelledby="lane-history">
          <div className="grid gap-0.5">
            <h3 id="lane-history" className="text-sm font-medium">{m.free_chat_carry_title()}</h3>
            <p className="text-xs leading-5 text-muted-foreground">{m.free_chat_carry_hint()}</p>
          </div>
          {/* Each way of carrying history says what it means, so the choice needs no separate legend. */}
          <ToggleGroup type="single" value={choice.mode} aria-label={m.free_chat_carry_title()} className="grid w-full grid-cols-2 gap-2"
            onValueChange={value => { if (value) setChoice(current => ({ ...current, mode: value as CarryMode })) }}>
            {modes.map(mode => <ToggleGroupItem key={mode.value} value={mode.value} aria-label={mode.label} aria-description={mode.hint}
              className="group/mode h-auto min-w-0 flex-col items-start justify-start gap-1 rounded-md border border-border-subtle bg-background px-3 py-2.5 text-left font-normal whitespace-normal hover:border-border hover:bg-accent data-[state=off]:focus-visible:border-border data-[state=on]:border-primary data-[state=on]:bg-raised">
              <span className="flex w-full items-center gap-2 text-sm font-medium text-foreground">
                <span aria-hidden="true" className="text-muted-foreground group-data-[state=on]/mode:text-primary [&_svg]:size-4">{mode.icon}</span>{mode.label}
                <Check aria-hidden="true" className="ml-auto size-3.5 text-primary opacity-0 group-data-[state=on]/mode:opacity-100" />
              </span>
              <span className="text-xs leading-5 text-muted-foreground">{mode.hint}</span>
            </ToggleGroupItem>)}
          </ToggleGroup>
          {showDetail ? <div className="grid gap-3 rounded-md bg-sidebar p-3">
            {showSource ? <div className="grid gap-1.5">
              <Label htmlFor="lane-source" className="text-xs font-normal text-muted-foreground">{m.free_chat_carry_source()}</Label>
              <SelectField id="lane-source" value={choice.sourceLaneId} options={sourceOptions} onValueChange={value => setChoice(current => ({ ...current, sourceLaneId: value }))} />
            </div> : null}
            {draft.fromMessageId && forkLane ? <p className="text-xs leading-5 text-foreground-secondary">{m.free_chat_carry_fork_note({ lane: laneTitle(forkLane, m.free_chat_lane_word()) })}</p> : null}
            {choice.mode === 'recent' ? <div className="grid gap-1.5">
              <span className="text-xs text-muted-foreground">{m.free_chat_carry_recent_turns()}</span>
              <PresetNumberField ariaLabel={m.free_chat_carry_recent_turns()} value={choice.recentTurns} min={1} max={200} customStart={12}
                presets={[3, 6, 10].map(value => ({ value, label: m.free_chat_turns({ count: value }) }))} suffix={m.free_chat_turns_unit()}
                onChange={value => setChoice(current => ({ ...current, recentTurns: value ?? 6 }))} />
            </div> : null}
            {choice.mode === 'custom' ? <CarrySourcePicker lanes={lanes} presetId={presetId} sources={choice.sources}
              onChange={(laneId, source) => setChoice(current => ({ ...current, sources: { ...current.sources, [laneId]: source } }))} /> : null}
            {choice.mode === 'none' ? <p className="text-xs leading-5 text-foreground-secondary">{m.free_chat_carry_none_hint()}</p> : null}
          </div> : null}
        </section>

        {/* Nothing to compress when the lane starts blank, so the option leaves rather than greys out. */}
        {choice.mode !== 'none' ? <section className="grid gap-3 border-t border-border pt-5" aria-labelledby="lane-compress">
          <div className="flex items-start justify-between gap-4">
            <div className="grid gap-0.5">
              <h3 id="lane-compress" className="flex items-center gap-1.5 text-sm font-medium"><Sparkles aria-hidden="true" className="size-3.5 text-muted-foreground" />{m.free_chat_compress_title()}</h3>
              <p className="text-xs leading-5 text-muted-foreground">{m.free_chat_compress_hint()}</p>
            </div>
            <Switch aria-labelledby="lane-compress" checked={compressing} onCheckedChange={setCompressOn} className="mt-0.5" />
          </div>
          {compressing ? <CompressionFields value={compression} onChange={setCompression} models={models.data} /> : null}
        </section> : null}
      </div>
      <div className="grid gap-3 border-t border-border px-5 py-3 sm:flex sm:items-center sm:justify-between sm:gap-4">
        <CarryBudget estimate={estimate} loading={preview.isFetching} compress={compressing} overWindow={overWindow} />
        <div className="flex flex-none justify-end gap-2">
          <Button variant="ghost" disabled={pending} onClick={controller.closeNewLane}>{m.common_cancel()}</Button>
          <Button disabled={pending || (choice.mode === 'custom' && carry.mode === 'none')} onClick={() => void submit()}>
            {pending ? <Spinner className="size-3.5" /> : null}{draft.message ? m.free_chat_lane_create_and_send() : m.free_chat_lane_create()}
          </Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
}

/** Keep-recent, length, focus and model of an AI summary; shared by a new lane and its regeneration. */
export function CompressionFields({ value, onChange, models, keepRecent = true }: {
  value: CarryCompression
  onChange(value: CarryCompression): void
  models: Parameters<typeof AccountModelPicker>[0]['data'] | undefined
  /** Off when the kept turns are already fixed (regenerating an existing summary). */
  keepRecent?: boolean
}) {
  const m = useMessages()
  return <div className="grid gap-3">
    {keepRecent ? <div className="grid gap-1.5">
      <span className="text-xs text-muted-foreground">{m.free_chat_compress_keep()}</span>
      <PresetNumberField ariaLabel={m.free_chat_compress_keep()} value={value.keepRecentTurns} min={0} max={50} customStart={8}
        presets={[0, 2, 4].map(count => ({ value: count, label: count ? m.free_chat_turns({ count }) : m.free_chat_compress_keep_none() }))} suffix={m.free_chat_turns_unit()}
        onChange={next => onChange({ ...value, keepRecentTurns: next ?? 0 })} />
    </div> : null}
    <div className="grid gap-1.5">
      <span className="text-xs text-muted-foreground">{m.free_chat_compress_detail()}</span>
      <DetailToggle value={value.detail} onChange={detail => onChange({ ...value, detail })} />
    </div>
    <div className="grid gap-1.5">
      <Label htmlFor="compress-focus" className="text-xs font-normal text-muted-foreground">{m.free_chat_compress_focus()}</Label>
      {/* Focus notes run to several lines; the box grows with them up to a bound, then scrolls inside the dialog. */}
      <Textarea id="compress-focus" value={value.focus ?? ''} maxLength={500} rows={3} placeholder={m.free_chat_compress_focus_placeholder()}
        className="max-h-40 min-h-20 resize-none overflow-y-auto text-sm leading-6"
        onChange={event => { const { focus: _focus, ...rest } = value; onChange(event.target.value ? { ...rest, focus: event.target.value } : rest) }} />
    </div>
    {models ? <div className="grid gap-1.5">
      <span className="text-xs text-muted-foreground">{m.free_chat_compress_model()}</span>
      <AccountModelPicker data={models} label={m.free_chat_compress_model()} value={value.model ?? null} emptyLabel={m.free_chat_model_follow()}
        onChange={model => { const { model: _model, ...rest } = value; onChange(model ? { ...rest, model } : rest) }} />
    </div> : null}
  </div>
}

export function DetailToggle({ value, onChange }: { value: CarryCompression['detail']; onChange(value: CarryCompression['detail']): void }) {
  const m = useMessages()
  return <ToggleGroup type="single" value={value} aria-label={m.free_chat_compress_detail()} className="w-full gap-0.5 rounded-md bg-muted p-0.5"
    onValueChange={next => { if (next) onChange(next as CarryCompression['detail']) }}>
    <ToggleGroupItem value="brief" className={modeItemClassName}>{m.free_chat_detail_brief()}</ToggleGroupItem>
    <ToggleGroupItem value="standard" className={modeItemClassName}>{m.free_chat_detail_standard()}</ToggleGroupItem>
    <ToggleGroupItem value="detailed" className={modeItemClassName}>{m.free_chat_detail_detailed()}</ToggleGroupItem>
  </ToggleGroup>
}

/**
 * What the new lane will start with, kept in view beside the actions: a meter against the
 * model's window, the turns and reference records behind it, and what compression would leave.
 */
function CarryBudget({ estimate, loading, compress, overWindow }: {
  estimate: CarryPreview | undefined
  loading: boolean
  compress: boolean
  overWindow: boolean
}) {
  const m = useMessages()
  if (!estimate) return <p className="min-w-0 text-xs text-muted-foreground" role="status">{loading ? m.free_chat_estimate_loading() : m.free_chat_estimate_blank()}</p>
  const share = estimate.windowTokens ? Math.min(100, Math.round(estimate.totalTokens / estimate.windowTokens * 100)) : undefined
  return <div className="grid min-w-0 flex-1 gap-1.5 text-xs leading-5" role="status" aria-label={m.free_chat_estimate_title()}>
    {share !== undefined ? <div className="flex items-center gap-2">
      <span className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-muted sm:max-w-40" aria-hidden="true">
        <span className={cn('block h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none', overWindow ? 'bg-warning' : 'bg-foreground-quaternary')} style={{ width: `${Math.max(2, share)}%` }} />
      </span>
      <span className={cn('flex-none tabular-nums', overWindow ? 'text-warning' : 'text-muted-foreground')}>{m.free_chat_estimate_share({ percent: share })}</span>
    </div> : null}
    <p className="text-foreground-secondary tabular-nums">
      {m.free_chat_estimate_line({ turns: estimate.turnTurns, references: estimate.referenceTurns, tokens: formatTokens(estimate.totalTokens) })}
      {estimate.windowTokens ? <span className="text-muted-foreground"> · {m.free_chat_estimate_window({ window: formatTokens(estimate.windowTokens) })}</span> : null}
    </p>
    {compress && estimate.compress ? <p className="text-muted-foreground tabular-nums">{m.free_chat_estimate_compress({
      turns: estimate.compress.inputTurns, input: formatTokens(estimate.compress.inputTokens), summary: formatTokens(estimate.compress.summaryTokens),
    })}</p> : null}
    {overWindow ? <p className="text-warning">{m.free_chat_estimate_over()}</p> : null}
  </div>
}

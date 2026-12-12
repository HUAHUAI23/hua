import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2, ScanFace, X } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { toast } from 'sonner'

import { useI18n, useMessages } from '../../../app/i18n-provider'
import { agentKeys } from '../../agent-plaza/api/agent-keys'
import { credits } from '../../agent-plaza/domain/agent-copy'
import type { SessionNoticeProps, WorkspacePanelProps } from '../../agent-session/domain/panel-registry'
import { AvailabilityNote } from '../../media-review/components/RealPersonModeControl'
import { useRealPersonAvailability } from '../../media-review/hooks/use-media-review'
import { useGenerationSettingsEditor } from './generation-settings'
import { DirectAction } from './panels/shared'
import { PRODUCTION_PACK, useProductionView, type ProductionShot, type ProductionView } from './production-view'

type Actions = Pick<WorkspacePanelProps, 'onEstimate' | 'onAct'>

/** Shots the provider refused for a real person's face, still waiting to be made. */
export const refusedForRealPerson = (view: ProductionView): ProductionShot[] =>
  view.overview.shots.filter(shot => shot.rejection === 'real_person' && shot.status === 'failed')

/**
 * Turns real-person mode on and makes the refused shots again, in one confirmed step: the
 * confirmation says what turning it on means and what the shots will cost.
 */
export function EnableRealPersonAndRender({ sessionId, shots, onEstimate, onAct, size = 'sm' }: Actions & { sessionId: string; shots: string[]; size?: 'sm' | 'xs' }) {
  const { messages: m, locale } = useI18n()
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [estimate, setEstimate] = useState<{ credits?: number | undefined; refusal?: string | undefined }>()
  const render = { tool: 'generate_shot_videos', args: { shots } }
  const begin = async () => {
    setBusy(true)
    const priced = await onEstimate(render)
    setBusy(false)
    setEstimate({ credits: priced.estimate?.credits, refusal: priced.refusal })
    setOpen(true)
  }
  const run = async () => {
    setBusy(true)
    try {
      const switched = await onAct({ tool: 'set_real_person_mode', args: { on: true } })
      if (!switched) return
      if (switched.status === 'error') { toast.error(switched.summary); return }
      void client.invalidateQueries({ queryKey: agentKeys.workspace(sessionId, PRODUCTION_PACK) })
      const rendered = await onAct(render)
      if (!rendered) return
      if (rendered.status === 'error') toast.error(rendered.summary)
      else toast.success(m.agent_production_real_person_enabled())
      setOpen(false)
    } finally { setBusy(false) }
  }
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button size={size} disabled={busy} onClick={event => { event.preventDefault(); if (!open) void begin() }}>
        {busy ? <Loader2 className="animate-spin" /> : <ScanFace />}{m.agent_production_real_person_enable_render()}
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" className="grid w-80 gap-3 p-3">
      <p className="m-0 text-sm text-foreground-secondary">{m.agent_production_real_person_confirm()}</p>
      {estimate?.refusal ? <p className="m-0 text-sm break-words text-warning">{estimate.refusal}</p>
        : estimate?.credits ? <p className="m-0 text-sm text-foreground">{m.agent_gate_estimate({ amount: credits(estimate.credits, locale) })}</p> : null}
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{m.common_cancel()}</Button>
        <Button size="sm" disabled={busy || Boolean(estimate?.refusal)} onClick={() => void run()}>{busy ? <Loader2 className="animate-spin" /> : null}{m.agent_production_action_confirm()}</Button>
      </div>
    </PopoverContent>
  </Popover>
}

/**
 * What fixes a refusal for a real person's face, given where things stand: switch it on and make
 * the shots again; make them again (it is on now); pick a video model that can register media; or
 * set up a connection that can. Exactly one of these is offered.
 */
export function RealPersonFix({ session, view, shots, onEstimate, onAct, onChangeModel, size = 'sm' }: Actions & {
  session: SessionNoticeProps['session']
  view: ProductionView
  shots: string[]
  onChangeModel(): void
  size?: 'sm' | 'xs'
}) {
  const m = useMessages()
  const availability = useRealPersonAvailability()
  const on = view.overview.realPerson?.on ?? false
  const model = view.overview.video?.model
  const modelSupported = !model || !availability.data?.available || availability.data.models.some(item => item.model === model)
  if (on && modelSupported) return <DirectAction action={{ tool: 'generate_shot_videos', args: { shots } }} label={m.agent_production_real_person_rerender()}
    onEstimate={onEstimate} onAct={onAct} variant="default" />
  if (availability.data && !availability.data.available && !on) return <AvailabilityNote availability={availability} effective />
  if (!modelSupported) return <span className="inline-flex flex-wrap items-center gap-2 text-xs text-warning">
    {m.agent_production_real_person_model_unsupported({ model: model! })}
    <Button size={size} variant="outline" onClick={onChangeModel}>{m.agent_production_real_person_change_model()}</Button>
  </span>
  return <EnableRealPersonAndRender sessionId={session.id} shots={shots} onEstimate={onEstimate} onAct={onAct} size={size} />
}

const dismissKey = (sessionId: string) => `mina.agent.real-person-supplied.${sessionId}`
const readDismissed = (sessionId: string): boolean => { try { return window.localStorage.getItem(dismissKey(sessionId)) === '1' } catch { return false } }

/**
 * Above the composer: shots refused for a real person's face, with the one action that fixes
 * them; or, before any video, a reminder that the person's own photos of people are references
 * while real-person mode is off. The agent is told the same facts and waits for the person.
 */
export function RealPersonNotice({ session, onEstimate, onAct, openPanel }: SessionNoticeProps) {
  const m = useMessages()
  const view = useProductionView(session.id, PRODUCTION_PACK in session.workspaces)
  const editor = useGenerationSettingsEditor(session)
  const [dismissed, setDismissed] = useState(() => readDismissed(session.id))
  const [enabling, setEnabling] = useState(false)
  const availability = useRealPersonAvailability(PRODUCTION_PACK in session.workspaces)
  const data = view.data
  if (!data) return editor.dialog
  const refused = refusedForRealPerson(data)
  const realPerson = data.overview.realPerson
  if (refused.length) {
    const listed = refused.slice(0, 4).map(shot => `#${shot.index} ${shot.title}`).join(' · ') + (refused.length > 4 ? ' …' : '')
    return <section role="alert" className="grid gap-2 rounded-md bg-warning/10 px-3 py-2.5 text-xs">
      <div className="flex items-start gap-2">
        <ScanFace aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
        <div className="grid min-w-0 gap-0.5">
          <p className="m-0 font-medium text-foreground">{m.agent_production_real_person_refused({ count: refused.length })}</p>
          <p className="m-0 truncate text-muted-foreground">{listed}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pl-6">
        <RealPersonFix session={session} view={data} shots={refused.map(shot => shot.id)} onEstimate={onEstimate} onAct={onAct} onChangeModel={editor.open} />
        <Button size="sm" variant="ghost" onClick={() => openPanel('production.shots')}>{m.agent_production_real_person_view_shots()}</Button>
      </div>
      {editor.dialog}
    </section>
  }
  const supplied = data.overview.assets.flatMap(asset => asset.states.filter(state => state.supplied)
    .map(state => asset.states.length > 1 ? `${asset.name}（${state.title}）` : asset.name))
  if (!supplied.length || !realPerson || realPerson.on || dismissed) return editor.dialog
  const enable = async () => {
    setEnabling(true)
    const result = await onAct({ tool: 'set_real_person_mode', args: { on: true } })
    setEnabling(false)
    if (result?.status === 'error') toast.error(result.summary)
    else if (result) toast.success(m.agent_production_real_person_enabled())
  }
  return <section role="status" className="flex items-start gap-2 rounded-md bg-muted px-3 py-2 text-xs text-foreground-secondary">
    <ScanFace aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
    <div className="grid min-w-0 flex-1 gap-1.5">
      <p className="m-0">{m.agent_production_real_person_supplied({ names: supplied.slice(0, 4).join('、') })}</p>
      {realPerson.available
        ? <div><Button size="xs" variant="outline" disabled={enabling} onClick={() => void enable()}>{enabling ? <Loader2 className="animate-spin" /> : null}{m.agent_production_real_person_enable()}</Button></div>
        : <AvailabilityNote availability={availability} effective={false} />}
    </div>
    <HoverTooltip label={m.agent_production_real_person_dismiss()}>
      <Button size="icon-xs" variant="ghost" aria-label={m.agent_production_real_person_dismiss()} className="flex-none text-muted-foreground"
        onClick={() => { setDismissed(true); try { window.localStorage.setItem(dismissKey(session.id), '1') } catch { /* Shown again next visit. */ } }}><X /></Button>
    </HoverTooltip>
    {editor.dialog}
  </section>
}

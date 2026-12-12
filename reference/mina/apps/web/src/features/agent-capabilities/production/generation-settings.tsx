import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AgentGenerationSetupSchema } from '@mina/contracts/modules/agent/generation-profile'
import { DEFAULT_VIEWING_DETAIL, type ViewingDetail } from '@mina/contracts/modules/media/viewing-detail'
import { Link2, ScanFace, SlidersHorizontal } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { RadioGroup, RadioGroupItem } from '@mina/ui/components/radio-group'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { getErrorMessage } from '../../../lib/http'
import { agentKeys } from '../../agent-plaza/api/agent-keys'
import { agentsClient } from '../../agent-plaza/api/agents-client'
import type { SessionControlProps, SessionSetup, SessionSetupProps } from '../../agent-session/domain/panel-registry'
import { getGenerationProfileLayer, putGenerationProfileLayer } from '../../agent-settings/api/agent-settings.client'
import { generationProfileKeys } from '../../agent-settings/api/generation-profile-keys'
import { CanvasGenerationDefaultsPicker } from '../../agent-settings/components/CanvasGenerationDefaultsPicker'
import type { GenerationLayerChoice } from '../../agent-settings/domain/generation-layer'
import { RealPersonModeControl } from '../../media-review/components/RealPersonModeControl'
import { ShotContinuityControl } from '../../agent-settings/components/ShotContinuityControl'
import { useRealPersonAvailability } from '../../media-review/hooks/use-media-review'
import { PRODUCTION_PACK, useProductionView } from './production-view'

/** The video's own generation settings: `null` follows the account, as on a new canvas. */
export type GenerationChoice = Pick<GenerationLayerChoice, 'imageDefaults' | 'videoDefaults' | 'realPersonMode'> & {
  /** 镜头接续: `null` follows the default, on. */
  shotContinuity: boolean | null
  editing: 'simple' | 'advanced'
  reviewRounds: number
  viewing: ViewingDetail
}

const NOTHING_CHOSEN: GenerationChoice = { imageDefaults: null, videoDefaults: null, realPersonMode: null, shotContinuity: null, editing: 'simple', reviewRounds: 3, viewing: DEFAULT_VIEWING_DETAIL }
const REMEMBERED = 'mina.agent.production.generation'

const choiceOf = (value: unknown): GenerationChoice => {
  const parsed = AgentGenerationSetupSchema.safeParse(value)
  if (!parsed.success) return NOTHING_CHOSEN
  return { imageDefaults: parsed.data.imageDefaults ?? null, videoDefaults: parsed.data.videoDefaults ?? null, realPersonMode: parsed.data.realPersonMode ?? null,
    shotContinuity: parsed.data.shotContinuity ?? null, editing: parsed.data.editing ?? 'simple', reviewRounds: parsed.data.reviewRounds ?? 3, viewing: parsed.data.viewing ?? DEFAULT_VIEWING_DETAIL }
}

/**
 * The settings themselves: real-person mode first and on its own, because it is the choice the
 * person cannot see the consequence of until a video is refused; the models beneath it, as a new
 * canvas offers them. Frame and length are left to the agent, which sets them from the brief.
 */
export function GenerationSettingsDialog({ open, onOpenChange, value, onChange, onSubmit, submitLabel, pending = false, loading = false }: {
  open: boolean
  onOpenChange(open: boolean): void
  value: GenerationChoice
  onChange(next: GenerationChoice): void
  onSubmit(): void
  submitLabel: string
  pending?: boolean
  loading?: boolean
}) {
  const m = useMessages()
  const availability = useRealPersonAvailability(open)
  return <Dialog open={open} onOpenChange={next => { if (!pending) onOpenChange(next) }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-surface-container-lowest sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{m.agent_production_generation_title()}</DialogTitle>
        <DialogDescription>{m.agent_production_generation_description()}</DialogDescription>
      </DialogHeader>
      {loading ? <div className="grid h-40 place-items-center"><Spinner className="size-4 text-muted-foreground" /></div> : <div className="grid gap-5">
        <div className="rounded-lg bg-muted/60 p-3">
          <RealPersonModeControl availability={availability} disabled={pending} inherited={false} inheritsFromProject={false}
            value={value.realPersonMode} onChange={realPersonMode => onChange({ ...value, realPersonMode })} />
        </div>
        <div className="flex items-center justify-between gap-4">
          <h3 className="m-0 text-sm font-medium">{m.shot_continuity_title()}</h3>
          <ShotContinuityControl disabled={pending} inherited inheritsFromProject={false}
            value={value.shotContinuity} onChange={shotContinuity => onChange({ ...value, shotContinuity })} />
        </div>
        <div className="grid gap-2">
          <h3 className="m-0 text-sm font-medium">{m.agent_production_editing_mode()}</h3>
          <RadioGroup aria-label={m.agent_production_editing_mode()} value={value.editing} disabled={pending}
            onValueChange={editing => { if (editing === 'simple' || editing === 'advanced') onChange({ ...value, editing }) }} className="grid grid-cols-2 gap-2">
            {(['simple', 'advanced'] as const).map(editing => <label key={editing} htmlFor={`agent-editing-${editing}`}
              className={cn('flex cursor-pointer gap-2.5 rounded-lg border p-3 transition-colors', value.editing === editing ? 'border-primary bg-primary/5' : 'border-border hover:bg-accent', pending && 'pointer-events-none opacity-60')}>
              <RadioGroupItem id={`agent-editing-${editing}`} value={editing} className="mt-0.5" />
              <span className="grid gap-1">
                <span className="text-sm font-medium">{editing === 'simple' ? m.agent_production_editing_simple() : m.agent_production_editing_advanced()}</span>
                <span className="text-xs leading-relaxed text-muted-foreground">{editing === 'simple' ? m.agent_production_editing_simple_hint() : m.agent_production_editing_advanced_hint()}</span>
              </span>
            </label>)}
          </RadioGroup>
        </div>
        <div className="grid gap-2">
          <h3 className="m-0 text-sm font-medium">{m.agent_production_viewing_mode()}</h3>
          <RadioGroup aria-label={m.agent_production_viewing_mode()} value={value.viewing} disabled={pending}
            onValueChange={viewing => { if (viewing === 'quality' || viewing === 'economy') onChange({ ...value, viewing }) }} className="grid grid-cols-2 gap-2">
            {(['quality', 'economy'] as const).map(viewing => <label key={viewing} htmlFor={`agent-viewing-${viewing}`}
              className={cn('flex cursor-pointer gap-2.5 rounded-lg border p-3 transition-colors', value.viewing === viewing ? 'border-primary bg-primary/5' : 'border-border hover:bg-accent', pending && 'pointer-events-none opacity-60')}>
              <RadioGroupItem id={`agent-viewing-${viewing}`} value={viewing} className="mt-0.5" />
              <span className="grid gap-1">
                <span className="text-sm font-medium">{viewing === 'quality' ? m.agent_production_viewing_quality() : m.agent_production_viewing_economy()}</span>
                <span className="text-xs leading-relaxed text-muted-foreground">{viewing === 'quality' ? m.agent_production_viewing_quality_hint() : m.agent_production_viewing_economy_hint()}</span>
              </span>
            </label>)}
          </RadioGroup>
        </div>
        <div className="grid gap-2">
          <h3 className="m-0 text-sm font-medium">{m.agent_production_review_rounds()}</h3>
          <div className="flex flex-wrap items-center gap-1.5">
            {[0, 1, 2, 3, 5].map(rounds => <Button key={rounds} type="button" size="sm" variant={value.reviewRounds === rounds ? 'secondary' : 'outline'}
              aria-pressed={value.reviewRounds === rounds} disabled={pending} onClick={() => onChange({ ...value, reviewRounds: rounds })}>{rounds}</Button>)}
            <NumberStepper ariaLabel={m.agent_production_review_rounds()} min={0} max={100} step={1} largeStep={5}
              value={value.reviewRounds} disabled={pending} className="ml-auto w-32"
              onChange={reviewRounds => { if (reviewRounds !== undefined) onChange({ ...value, reviewRounds }) }} />
          </div>
          <p className="m-0 text-xs text-muted-foreground">{m.agent_production_review_rounds_hint()}</p>
        </div>
        <CanvasGenerationDefaultsPicker assistant={false} realPersonRow={false} disabled={pending} hint={m.agent_production_generation_hint()}
          value={value} onChange={next => onChange({ ...value, imageDefaults: next.imageDefaults, videoDefaults: next.videoDefaults, realPersonMode: next.realPersonMode })} />
      </div>}
      <DialogFooter>
        <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>{m.common_cancel()}</Button>
        <Button disabled={pending || loading} onClick={onSubmit}>{pending ? <Spinner className="size-3.5" /> : null}{submitLabel}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

/** The settings as one button that always says whether real-person mode is on. */
function SettingsChip({ realPerson, continuity, onClick, className }: { realPerson: boolean; continuity: boolean; onClick(): void; className?: string }) {
  const m = useMessages()
  return <HoverTooltip label={m.agent_production_generation_title()}>
    <Button size="sm" variant="ghost" aria-label={`${m.agent_production_generation_title()} · ${realPerson ? m.agent_production_real_person_chip_on() : m.agent_production_real_person_chip_off()} · ${continuity ? m.shot_continuity_chip_on() : m.shot_continuity_chip_off()}`}
      className={cn('gap-1.5 text-foreground-secondary', className)} onClick={onClick}>
      <SlidersHorizontal className="max-sm:hidden" />
      <span className="inline-flex items-center gap-1">
        <ScanFace className={cn('size-3.5', realPerson ? 'text-success' : 'text-muted-foreground')} />
        {realPerson ? m.agent_production_real_person_chip_on() : m.agent_production_real_person_chip_off()}
      </span>
      <span className="inline-flex items-center gap-1 max-sm:hidden">
        <Link2 className={cn('size-3.5', continuity ? 'text-success' : 'text-muted-foreground')} />
        {continuity ? m.shot_continuity_chip_on() : m.shot_continuity_chip_off()}
      </span>
    </Button>
  </HoverTooltip>
}

/** On the start page: chosen before the first message, remembered for the next session. */
function StartSetup({ value, onChange, open, onOpenChange, onConfirm, starting }: SessionSetupProps) {
  const m = useMessages()
  const choice = choiceOf(value)
  const [draft, setDraft] = useState<GenerationChoice>()
  const opened = open ? draft ?? choice : choice
  return <>
    <SettingsChip realPerson={choice.realPersonMode === true} continuity={choice.shotContinuity !== false} onClick={() => { setDraft(choice); onOpenChange(true) }} />
    <GenerationSettingsDialog open={open} value={opened}
      onOpenChange={next => { if (!next) setDraft(undefined); onOpenChange(next) }}
      onChange={setDraft}
      onSubmit={() => { onChange(opened); setDraft(undefined); onConfirm() }}
      submitLabel={starting ? m.agent_production_generation_start() : m.common_save()} />
  </>
}

export const productionSetup: SessionSetup = {
  initial: () => {
    try { const stored = window.localStorage.getItem(REMEMBERED); return stored ? choiceOf(JSON.parse(stored)) : NOTHING_CHOSEN } catch { return NOTHING_CHOSEN }
  },
  remember: value => {
    try { window.localStorage.setItem(REMEMBERED, JSON.stringify(choiceOf(value))) } catch { /* A private window keeps nothing; the next session asks afresh. */ }
  },
  sessionSettings: value => {
    const choice = choiceOf(value)
    return { editing: choice.editing, reviewRounds: choice.reviewRounds, viewing: choice.viewing }
  },
  Setup: StartSetup,
}

/**
 * Edits the video's settings during the session: the canvas's own layer once the workspace
 * exists (the same settings the canvas shows), otherwise the setup it will start from.
 */
export function useGenerationSettingsEditor(session: SessionControlProps['session']) {
  const m = useMessages()
  const client = useQueryClient()
  const hasWorkspace = PRODUCTION_PACK in session.workspaces
  const view = useProductionView(session.id, hasWorkspace)
  const workflowId = view.data?.workspace.workflowId
  const scope = { type: 'workflow' as const, id: workflowId ?? '' }
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<GenerationChoice>()
  const [pending, setPending] = useState(false)
  const layer = useQuery({ enabled: open && Boolean(workflowId), queryKey: generationProfileKeys.layer(scope), queryFn: () => getGenerationProfileLayer(scope) })
  const sessionChoice = { editing: session.settings?.editing ?? 'simple', reviewRounds: session.settings?.reviewRounds ?? 3, viewing: session.settings?.viewing ?? DEFAULT_VIEWING_DETAIL } as const
  const stored: GenerationChoice | undefined = !workflowId ? { ...NOTHING_CHOSEN, ...sessionChoice }
    : layer.data ? { imageDefaults: layer.data.item.imageDefaults, videoDefaults: layer.data.item.videoDefaults, realPersonMode: layer.data.item.realPersonMode, shotContinuity: layer.data.item.shotContinuity ?? null, ...sessionChoice } : undefined
  const value = draft ?? stored
  const save = async () => {
    if (!value) return
    setPending(true)
    try {
      if (workflowId) {
        await putGenerationProfileLayer({ scope, imageDefaults: value.imageDefaults, videoDefaults: value.videoDefaults, realPersonMode: value.realPersonMode, shotContinuity: value.shotContinuity })
        void client.invalidateQueries({ queryKey: generationProfileKeys.layer(scope) })
      } else {
        await agentsClient.sessions.update(session.id, { setup: { [PRODUCTION_PACK]: value } })
      }
      await agentsClient.sessions.update(session.id, { settings: { editing: value.editing, reviewRounds: value.reviewRounds, viewing: value.viewing } })
      void client.invalidateQueries({ queryKey: agentKeys.session(session.id) })
      void client.invalidateQueries({ queryKey: agentKeys.workspace(session.id, PRODUCTION_PACK) })
      toast.success(m.agent_production_generation_saved())
      setOpen(false)
      setDraft(undefined)
    } catch (error) {
      toast.error(getErrorMessage(error, m.agent_action_failed()))
    } finally { setPending(false) }
  }
  const dialog = <GenerationSettingsDialog open={open} value={value ?? NOTHING_CHOSEN} loading={!value} pending={pending}
    onOpenChange={next => { setOpen(next); if (!next) setDraft(undefined) }} onChange={setDraft} onSubmit={() => void save()} submitLabel={m.common_save()} />
  return { open: () => setOpen(true), dialog, realPerson: view.data?.overview.realPerson?.on ?? false, continuity: view.data?.overview.continuity ?? true }
}

/** In the session header: the settings, with real-person mode always in view. */
export function ProductionGenerationControl({ session }: SessionControlProps) {
  const editor = useGenerationSettingsEditor(session)
  return <>
    <SettingsChip realPerson={editor.realPerson} continuity={editor.continuity} onClick={editor.open} />
    {editor.dialog}
  </>
}


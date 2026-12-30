import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { toast } from 'sonner'
import { useI18n } from '../../../app/i18n-provider'
import { credits } from '../../agent-plaza/domain/agent-copy'
import { canonicalAction, requestsGeneration } from '../domain/action-requests'
import type { WorkspaceAction, WorkspacePanelProps, WorkspaceQuote } from '../domain/panel-registry'
import { ExecutionPlan, usePlanExpired } from './ExecutionPlan'

interface Props extends Pick<WorkspacePanelProps, 'onAct' | 'onEstimate'> {
  action: WorkspaceAction
  label: string
  icon?: ReactNode
  size?: 'xs' | 'sm'
  variant?: 'default' | 'outline' | 'ghost' | 'secondary'
  disabled?: boolean
  confirm?: string | undefined
  beforeGeneration?: { action: WorkspaceAction; confirm: string; label: string; success: string } | undefined
  triggerRef?: MutableRefObject<(() => void) | undefined>
}

/** Changing the selection retires the old dialog and its pending responses. */
export function DirectAction(props: Props) {
  return <ActionDialog key={canonicalAction(props.action)} {...props} />
}

function ActionDialog({ action, label, icon, size = 'sm', onEstimate, onAct, variant = 'outline', disabled, confirm, beforeGeneration, triggerRef }: Props) {
  const { messages: m, locale } = useI18n()
  const [open, setOpen] = useState(false)
  const [quote, setQuote] = useState<WorkspaceQuote>()
  const [busy, setBusy] = useState(false)
  const [first, setFirst] = useState<Props['beforeGeneration']>()
  const [notice, setNotice] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const active = useRef(true)
  const locked = useRef(false)
  const plan = quote?.executionPlan
  const expired = usePlanExpired(plan)
  const committed = plan?.status === 'committed'
  const invalid = plan && (expired || plan.status !== 'proposed' || plan.quote.pricing === 'unavailable' || plan.quote.credits === undefined)
  const execute = async (task: () => Promise<void>) => {
    if (locked.current || disabled || !active.current) return
    locked.current = true
    setBusy(true)
    try { await task() }
    finally {
      locked.current = false
      if (active.current) setBusy(false)
    }
  }
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const submit = async (candidate: WorkspaceQuote) => {
    const result = await onAct(candidate.request)
    if (!active.current) return
    if (!result || result.status === 'pending' || result.status === 'unknown_outcome') {
      setUncertain(true)
      setQuote(result?.executionPlan ? { ...candidate, executionPlan: result.executionPlan } : candidate)
      setOpen(true)
      return
    }
    setUncertain(false)
    if (result.status === 'error') {
      setQuote({ ...candidate, refusal: result.summary, retry: result.code === 'receipt_pending', unavailable: result.code === 'execution_unavailable' })
      setOpen(true)
      return
    }
    setOpen(false)
    toast.success(m.agent_production_action_started({ label }))
  }

  const prepare = async (fresh = false, afterSwitch = false) => {
    const candidate = await onEstimate(action, fresh)
    if (!active.current) return
    if (candidate.gateId || requestsGeneration(action.tool)) {
      setOpen(false)
      setFirst(undefined)
      if (!candidate.gateId) {
        if (candidate.executionPlan?.status === 'committed' || candidate.refusalCode === 'already_running') toast.info(m.agent_generation_pending())
        else if (candidate.refusal) toast.error(candidate.refusal)
        else toast.error(m.agent_generation_legacy())
      }
      return
    }
    setQuote(candidate)
    setUncertain(false)
    const reviewed = candidate.executionPlan
    const needsReview = reviewed?.confirmationRequired || reviewed && (reviewed.status !== 'proposed' || reviewed.quote.pricing !== 'free')
    if (!afterSwitch && !candidate.refusal && !needsReview && !candidate.estimate?.credits && !confirm) {
      await submit(candidate)
    } else setOpen(true)
  }
  const begin = () => execute(async () => {
    if (uncertain) { setOpen(true); return }
    setQuote(undefined)
    setNotice('')
    if (beforeGeneration) {
      setFirst(beforeGeneration)
      setOpen(true)
    } else await prepare()
  })
  const enable = () => execute(async () => {
    if (!first) return
    const result = await onAct(first.action)
    if (!active.current || !result) return
    if (result.status !== 'ok') {
      toast.error(result.status === 'error' ? result.summary : m.agent_execution_unknown())
      return
    }
    setNotice(first.success)
    toast.success(first.success)
    setFirst(undefined)
    await prepare(true, true)
  })
  useEffect(() => {
    if (!triggerRef) return
    triggerRef.current = () => { if (!open && !disabled && !busy) void begin() }
    return () => { triggerRef.current = undefined }
  })
  const pending = uncertain && !committed
  const retry = !pending && (invalid || quote?.refusal)
  return <Popover open={open} onOpenChange={value => { if (!locked.current) { setOpen(value); if (!value) setFirst(undefined) } }}>
    <PopoverTrigger asChild>
      <Button size={size} variant={variant} disabled={disabled || busy} onClick={event => { event.preventDefault(); if (!open) void begin() }}>
        {busy ? <Loader2 className="animate-spin" /> : icon}{label}
      </Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="grid max-h-[min(80dvh,36rem)] w-[min(22rem,calc(100vw-1.5rem))] gap-3 overflow-y-auto p-3">
      {first ? <p className="m-0 text-sm text-foreground-secondary">{first.confirm}</p> : <>
        {notice ? <p role="status" className="m-0 text-xs text-foreground-secondary">{notice}</p> : null}
        {quote?.refusal || pending ? <p role="alert" className="m-0 text-sm break-words text-warning">{pending ? m.agent_execution_unknown() : quote?.refusal}</p> : null}
        {committed ? <p className="m-0 text-xs text-foreground-secondary">{m.agent_execution_new_action()}</p> : null}
        {confirm && !committed ? <p className="m-0 text-sm text-foreground-secondary">{confirm}</p> : null}
        {plan && quote ? <ExecutionPlan sessionId={quote.sessionId} plan={plan} />
          : quote?.estimate?.credits ? <p className="m-0 text-sm text-foreground">{m.agent_gate_estimate({ amount: credits(quote.estimate.credits, locale) })}</p> : null}
      </>}
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setOpen(false); setFirst(undefined) }}>{m.common_cancel()}</Button>
        {!quote?.unavailable && <Button size="sm" disabled={busy || disabled || !first && !quote} onClick={() => {
          if (first) void enable()
          else if (retry) void execute(() => prepare(!quote?.retry))
          else if (quote) void execute(() => submit(quote))
        }}>
          {busy ? <Loader2 className="animate-spin" /> : null}
          {first?.label ?? (pending || quote?.retry ? m.agent_execution_retry() : committed ? m.agent_execution_again() :
            retry ? m.agent_generation_recheck() : m.agent_production_action_confirm())}
        </Button>}
      </div>
    </PopoverContent>
  </Popover>
}

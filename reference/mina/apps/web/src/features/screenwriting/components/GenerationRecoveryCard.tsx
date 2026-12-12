import * as uiMessages from '@mina/i18n/messages'
import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { CircleAlert, Clock, PencilLine, PlugZap, RotateCcw, Wallet } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import type { ScriptFailureDestination, ScriptGenerationFailure } from '../domain/step-retry'
import { ModelFailureDetails } from '../../../components/ai/ModelCallProgress'
import { MembershipRecoveryActions } from '../../growth/components/membership-recovery-actions'
import { membershipBlockOf } from '../../growth/domain/membership-recovery'

const destinationPaths = {
  ai_settings: '/account/ai-credentials',
  model_settings: '/account/agent',
  billing: '/account/billing',
  membership: '/account/membership',
} as const satisfies Record<ScriptFailureDestination, string>

/** Seconds until a rate-limited call may go out again; ticks only while there is something to count. */
const useSecondsUntil = (at: number | undefined): number => {
  const [now, setNow] = useState(() => Date.now())
  const remaining = at === undefined ? 0 : Math.max(0, Math.ceil((at - now) / 1000))
  useEffect(() => {
    if (!remaining) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [remaining > 0])
  return remaining
}

/**
 * A failed generation, told the way the author needs it: what happened, that finished episodes are
 * safe, and the one action that fixes it. Retrying stays available, but it is the main button only
 * when retrying can actually help.
 */
export function GenerationRecoveryCard({ failure, retryLabel, busy, onRetry, onEditRequest }: {
  failure: ScriptGenerationFailure
  retryLabel: string
  busy: boolean
  onRetry(): void
  /** Puts the original request back in the composer for the author to change. */
  onEditRequest?: () => void
}) {
  const { locale } = useI18n()
  const wait = useSecondsUntil(failure.retryAt)
  const transient = failure.kind === 'retry' || failure.kind === 'retry_later'
  const Icon = failure.kind === 'retry_later' ? Clock : failure.kind === 'fix_connection' ? PlugZap
    : failure.kind === 'billing' ? Wallet : failure.kind === 'change_request' ? PencilLine : CircleAlert
  const destination = failure.destination
  const membershipBlock = destination === 'membership' ? membershipBlockOf(failure.code) : undefined
  const destinationLabel = destination === 'model_settings' ? uiMessages.model_defaults_open_preferences({}, { locale })
    : destination === 'billing' ? uiMessages.script_failure_action_billing({}, { locale })
    : destination === 'membership' ? uiMessages.script_failure_action_membership({}, { locale })
      : uiMessages.script_failure_action_open_settings({}, { locale })
  return <section aria-live="polite" data-generation-failure={failure.kind}
    className="grid min-w-0 gap-3 rounded-md border border-border bg-background px-3.5 py-3">
    <div className="flex min-w-0 items-start gap-2.5">
      <Icon aria-hidden="true" className={cn('mt-0.5 size-4 flex-none', transient ? 'text-muted-foreground' : 'text-warning')} />
      <div className="grid min-w-0 gap-1">
        <h3 className="m-0 text-sm font-medium">{failure.title}</h3>
        {failure.cause ? <p className="m-0 text-caption leading-6 text-muted-foreground">{failure.cause}</p> : null}
        <ModelFailureDetails data={failure.details} />
        <p className="m-0 text-xs leading-5 text-muted-foreground">{failure.progress}</p>
      </div>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-2 pl-6.5">
      {transient
        ? <Button size="sm" disabled={busy || wait > 0} onClick={onRetry}>
          <RotateCcw aria-hidden="true" />{wait > 0 ? uiMessages.script_failure_action_wait({ seconds: wait }, { locale }) : retryLabel}
        </Button>
        : failure.kind === 'change_request' && onEditRequest
          ? <Button size="sm" disabled={busy} onClick={onEditRequest}><PencilLine aria-hidden="true" />{uiMessages.script_failure_action_edit_request({}, { locale })}</Button>
          : membershipBlock ? <MembershipRecoveryActions block={membershipBlock} onRetry={busy ? undefined : onRetry} />
            : destination ? <Button size="sm" asChild><Link to={destinationPaths[destination]}>{destinationLabel}</Link></Button> : null}
      {!transient ? <Button size="sm" variant="ghost" disabled={busy} onClick={onRetry}>{uiMessages.script_failure_action_retry_anyway({}, { locale })}</Button> : null}
      {failure.technical ? <span className="ml-auto min-w-0 truncate font-mono text-xs text-foreground-quaternary" title={failure.technical}>{failure.technical}</span> : null}
    </div>
  </section>
}

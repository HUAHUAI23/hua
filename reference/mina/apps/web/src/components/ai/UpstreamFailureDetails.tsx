import { useLayoutEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../app/i18n-provider'
import { copyTextToClipboard } from '../../lib/clipboard'

export interface UpstreamFailure {
  httpStatus?: number
  code?: string
  message?: string
  requestId?: string
  /** The connection's upstream as the person knows it (蘑菇云, 火山引擎…). */
  source?: string
}

const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined

/**
 * What the person's own AI service connection answered, as the server put it in the error params
 * (already redacted there). Absent for platform channels, whose answers are never forwarded.
 */
export const upstreamFailureFromParams = (params: Record<string, unknown> | null | undefined): UpstreamFailure | undefined => {
  if (!params) return undefined
  const status = params.upstreamHttpStatus
  const failure: UpstreamFailure = {
    ...(typeof status === 'number' && Number.isInteger(status) ? { httpStatus: status } : {}),
    ...(text(params.upstreamCode) ? { code: text(params.upstreamCode)! } : {}),
    ...(text(params.upstreamMessage) ? { message: text(params.upstreamMessage)! } : {}),
    ...(text(params.upstreamRequestId) ? { requestId: text(params.upstreamRequestId)! } : {}),
  }
  if (!failure.code && !failure.message && !failure.requestId) return undefined
  return text(params.provider) ? { ...failure, source: text(params.provider)! } : failure
}

/**
 * A relay that only reports the status its own upstream answered ("upstream create failed:
 * status 400") has passed on no reason; saying so beats leaving the person to guess.
 */
export const isReasonlessUpstreamMessage = (message: string | undefined): boolean =>
  !message || /^(?:[a-z_ ]*\b(?:failed|error)\b[\s:-]*)?(?:http\s*)?status(?:\s*code)?[\s:=]*\d{3}\.?$/i.test(message.trim())

/**
 * The upstream's own words under a failure on the person's own connection: what it said, then one
 * quiet line of the identifiers its support asks for, copyable as text.
 */
export function UpstreamFailureDetails({ className, failure, taskId }: {
  className?: string
  failure: UpstreamFailure | undefined
  /** The upstream's id for the task, for the person to quote when asking it. */
  taskId?: string | undefined
}) {
  const m = useMessages()
  const [copied, setCopied] = useState(false)
  if (!failure) return null
  const source = failure.source ?? m.upstream_failure_details()
  const reasonless = isReasonlessUpstreamMessage(failure.message)
  const facts: { label: string; value: string }[] = [
    ...(failure.code ? [{ label: m.upstream_failure_code(), value: failure.code }] : []),
    ...(failure.httpStatus !== undefined ? [{ label: m.upstream_failure_http_status(), value: String(failure.httpStatus) }] : []),
    ...(failure.requestId ? [{ label: m.upstream_failure_request_id(), value: failure.requestId }] : []),
    ...(taskId ? [{ label: m.upstream_failure_task_id(), value: taskId }] : []),
  ]
  const copy = async () => {
    const lines = [
      failure.message ? `${m.upstream_failure_message()}: ${failure.message}` : undefined,
      ...facts.map(fact => `${fact.label}: ${fact.value}`),
    ].filter(Boolean)
    try {
      await copyTextToClipboard(lines.join('\n'))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch { /* Copying is a convenience; the text stays selectable. */ }
  }
  return (
    <div className={cn('grid min-w-0 gap-1 text-xs leading-relaxed', className)}>
      {failure.message ? <ClampedMessage label={m.upstream_failure_from({ source })} message={failure.message} /> : null}
      {reasonless ? <p className="m-0 text-muted-foreground">{m.upstream_failure_no_reason({ source })}</p> : null}
      {facts.length ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-micro text-foreground-quaternary">
          {facts.map(fact => (
            <span className="min-w-0 break-all" key={fact.label}>
              {fact.label} <span className="select-all font-mono text-muted-foreground">{fact.value}</span>
            </span>
          ))}
          <button
            aria-label={copied ? m.upstream_failure_copied() : m.upstream_failure_copy()}
            className="inline-grid size-5 flex-none place-items-center rounded-sm text-foreground-quaternary hover:bg-accent hover:text-foreground"
            onClick={(event) => { event.stopPropagation(); void copy() }}
            title={copied ? m.upstream_failure_copied() : m.upstream_failure_copy()}
            type="button"
          >
            {copied ? <Check aria-hidden="true" className="size-3" /> : <Copy aria-hidden="true" className="size-3" />}
          </button>
        </div>
      ) : null}
    </div>
  )
}

/**
 * The upstream's sentence, three lines at most until asked: a long answer (up to the server's
 * 500 characters) would otherwise push the rest of a narrow history list out of view. The toggle
 * only appears when the text really overflows; copying always takes the whole sentence.
 */
function ClampedMessage({ label, message }: { label: string; message: string }) {
  const m = useMessages()
  const ref = useRef<HTMLParagraphElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || expanded) return
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [expanded, message])
  return (
    <div className="grid min-w-0 justify-items-start gap-0.5">
      <p className={cn('m-0 w-full whitespace-pre-wrap break-words text-foreground-secondary', !expanded && 'line-clamp-3')} ref={ref}>
        <span className="text-foreground-quaternary">{label}</span>
        {message}
      </p>
      {overflows || expanded ? (
        <button
          aria-expanded={expanded}
          className="rounded-sm text-micro font-medium text-muted-foreground hover:text-foreground"
          onClick={(event) => { event.stopPropagation(); setExpanded(value => !value) }}
          type="button"
        >
          {expanded ? m.upstream_failure_collapse() : m.upstream_failure_expand()}
        </button>
      ) : null}
    </div>
  )
}

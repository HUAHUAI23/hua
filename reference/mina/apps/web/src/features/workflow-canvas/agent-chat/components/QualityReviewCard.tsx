import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Loader2 } from 'lucide-react'
import type { ChatMessagePart, ChatQualityReviewPart } from '@mina/contracts/modules/chat'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { useMessages } from '../../../../app/i18n-provider'
import { ModelFailureDetails } from '../../../../components/ai/ModelCallProgress'
import { createChatMessage } from '../api/chat-client'
import { qualityRepairRequest, qualityReviewAgainRequest } from '../domain/quality-review-repair'
import { useChangedReviewTargets } from '../domain/quality-review-freshness'
import { useNodeFormProposalController } from './node-form-proposal-context'

export function QualityReviewCard({ report, messageId, threadId, parts, episodeId, streaming }: {
  report: ChatQualityReviewPart
  messageId: string
  threadId: string
  parts: ChatMessagePart[]
  episodeId?: string | undefined
  streaming: boolean
}) {
  const m = useMessages()
  const controller = useNodeFormProposalController()
  const storageKey = `mina:quality-review:${threadId}:${messageId}:${report.reviewId}`
  const [dismissed, setDismissed] = useState(() => {
    try { return globalThis.localStorage?.getItem(storageKey) === 'dismissed' } catch { return false }
  })
  const [selected, setSelected] = useState<string[]>([])
  const [pending, setPending] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState<string>()
  const setIgnored = (value: boolean) => {
    setDismissed(value)
    try { if (value) globalThis.localStorage?.setItem(storageKey, 'dismissed'); else globalThis.localStorage?.removeItem(storageKey) } catch { /* Storage is optional. */ }
  }
  const makeRequest = (selectedIds: string[]) => qualityRepairRequest({ report, messageId, parts, selectedIds,
    text: m.quality_review_repair_instruction(), episodeId, formTarget: controller?.snapshot,
  })
  const repairAvailable = Boolean(makeRequest(report.findings.map(finding => finding.id)))
  const lost = usePendingExpired(report)
  const status = lost ? 'unavailable' : report.status
  const freshness = useChangedReviewTargets(report, parts)
  const findingChanged = (finding: ChatQualityReviewPart['findings'][number]) => finding.targetIds.some(id => freshness.changed.has(id))
  // Advice on a shot that has since changed is no longer selectable; the rest stays as chosen.
  useEffect(() => {
    if (!freshness.changed.size) return
    setSelected(ids => ids.filter(id => !report.findings.some(finding => finding.id === id && finding.targetIds.some(target => freshness.changed.has(target)))))
  }, [freshness.changed, report.findings])
  const againRequest = status !== 'completed' && status !== 'pending' && !streaming
    ? qualityReviewAgainRequest({ report, messageId, text: m.quality_review_again_request() }) : undefined
  const [againState, setAgainState] = useState<'idle' | 'pending' | 'sent'>('idle')
  // Earlier attempts may have been repaired. Explain only the final validation failures.
  const validationCodes = report.reason === 'invalid_response' && (status === 'partial' || status === 'unavailable')
    ? [...new Set(report.diagnostics?.issues.filter(issue => issue.attempt === report.diagnostics?.attempts).map(issue => issue.code))]
    : []
  const validationMessages = validationCodes.map(code => ({
    invalid_json: m.quality_review_invalid_json,
    invalid_shape: m.quality_review_invalid_shape,
    unknown_target: m.quality_review_unknown_target,
    unknown_source: m.quality_review_unknown_source,
    unsupported_quote: m.quality_review_unsupported_quote,
    dropped_findings: m.quality_review_dropped_findings,
  })[code]())
  return <section className="grid w-full min-w-0 gap-2 rounded-md border border-border bg-surface-container-low p-3 text-xs" data-quality-review={status}>
    <div className="flex items-center justify-between gap-2">
      <strong>{m.quality_review_title()}</strong>
      <span className="text-muted-foreground">{m.quality_review_advisory()}</span>
    </div>
    {status === 'partial' ? <p className="text-muted-foreground">{m.quality_review_partial()}</p> : null}
    {report.failureDetails ? <ModelFailureDetails data={report.failureDetails} /> : null}
    {status === 'pending' ? <p className="flex items-center gap-1.5 text-muted-foreground" role="status">
      <Loader2 aria-hidden className="size-3 flex-none animate-spin motion-reduce:animate-none" />
      {m.quality_review_pending()}
    </p> : status !== 'completed' && status !== 'partial' ? <p className="text-muted-foreground">{
      lost ? m.quality_review_unavailable()
        : report.reason === 'input_limit' ? m.quality_review_input_limit()
        : report.reason === 'missing_context' ? m.quality_review_missing_context()
          : report.reason === 'invalid_response' ? m.quality_review_invalid_response()
          : report.reason === 'timeout' ? m.quality_review_timeout()
          : report.reason === 'no_output' ? m.quality_review_no_output()
          : report.reason === 'model_unavailable' ? m.model_defaults_review_unavailable()
          : report.reason === 'provider_error' ? (report.failureDetails?.failureSource === 'network' ? m.chat_error_ai_provider_network() : m.quality_review_provider_error())
          : report.reason === 'time_budget' ? m.quality_review_time_budget()
          : m.quality_review_unavailable()
    }</p> : dismissed ? <div className="flex items-center justify-between gap-2">
      <span>{m.quality_review_dismissed()}</span>
      <Button onClick={() => setIgnored(false)} size="xs" variant="ghost">{m.quality_review_show()}</Button>
    </div> : <>
      <p className="whitespace-pre-wrap break-words text-muted-foreground">{report.summary}</p>
      <p className="text-muted-foreground">{report.scope === 'selection' ? m.quality_review_selection_scope() : m.quality_review_full_scope()}</p>
      {!report.findings.length ? (report.status === 'completed' ? <p>{m.quality_review_no_findings()}</p> : null) : <>
        <ul className="grid gap-3">
          {report.findings.map(finding => <li className="grid min-w-0 gap-1.5 border-t border-border pt-2" key={finding.id}>
            <label className="flex items-start gap-2 font-medium">
              <Checkbox className="mt-px" checked={selected.includes(finding.id)} disabled={pending || submitted || streaming || findingChanged(finding)}
                onCheckedChange={checked => setSelected(ids => checked === true ? [...ids, finding.id] : ids.filter(id => id !== finding.id))} />
              <span className="min-w-0 break-words">{finding.title}</span>
            </label>
            <span className="text-muted-foreground">{finding.targetIds.map(id => report.targets.find(target => target.id === id)?.label ?? id).join(' · ')}
              {' · '}{finding.severity === 'warning' ? m.quality_review_warning() : m.quality_review_suggestion()}
              {' · '}{finding.confidence === 'high' ? m.quality_review_confidence_high() : finding.confidence === 'medium' ? m.quality_review_confidence_medium() : m.quality_review_confidence_low()}
              {findingChanged(finding) ? <>{' · '}<span className="text-warning">{m.quality_review_target_changed()}</span></> : null}
            </span>
            <p className="whitespace-pre-wrap break-words">{finding.description}</p>
            {finding.evidence.map((evidence, index) => <blockquote className="border-l-2 border-border pl-2 whitespace-pre-wrap break-words text-muted-foreground" key={index}>
              {m.quality_review_evidence()}: {evidence.quote}
            </blockquote>)}
            <p className="whitespace-pre-wrap break-words">{m.quality_review_suggestion()}: {finding.suggestion}</p>
          </li>)}
        </ul>
        <p className="text-muted-foreground">{repairAvailable ? m.quality_review_repair_hint() : m.quality_review_repair_unavailable()}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="xs" disabled={!selected.length || !repairAvailable || pending || submitted || streaming} onClick={() => {
            if (pending || submitted) return
            setPending(true)
            setError(undefined)
            void (async () => {
              // The storyboard is read again first: advice on a shot changed meanwhile is dropped, not sent.
              const changed = await freshness.refresh()
              const current = selected.filter(id => !report.findings.some(finding => finding.id === id && finding.targetIds.some(target => changed.has(target))))
              if (current.length !== selected.length) { setSelected(current); return }
              const request = makeRequest(current)
              if (!request) return
              await createChatMessage(threadId, request)
              setSubmitted(true)
            })().catch(cause => setError(cause instanceof Error ? cause.message : m.series_studio_flow_action_failed()))
              .finally(() => setPending(false))
          }}>{submitted ? m.quality_review_submitted() : pending ? m.quality_review_submitting() : m.quality_review_repair()}</Button>
          <Button size="xs" variant="ghost" disabled={pending} onClick={() => setIgnored(true)}>{m.quality_review_ignore()}</Button>
        </div>
        {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      </>}
    </>}
    {againRequest ? <Button className="w-fit" size="xs" variant="outline" disabled={againState !== 'idle'} onClick={() => {
      setAgainState('pending')
      setError(undefined)
      void createChatMessage(threadId, againRequest).then(() => setAgainState('sent'), cause => {
        setAgainState('idle')
        setError(cause instanceof Error ? cause.message : m.series_studio_flow_action_failed())
      })
    }}>{againState === 'pending' ? <Loader2 aria-hidden className="animate-spin" /> : null}{againState === 'sent' ? m.quality_review_submitted() : m.quality_review_again()}</Button> : null}
    {againRequest && error && status !== 'partial' ? <p role="alert" className="text-destructive">{error}</p> : null}
    {report.reason === 'model_unavailable' ? <Button asChild variant="link" size="xs" className="w-fit px-0"><Link to="/account/agent">{m.model_defaults_configure()}</Link></Button> : null}
    {validationMessages.length ? <div className="grid gap-1 text-muted-foreground">
      {validationMessages.map((message, index) => <p key={validationCodes[index]}>{message}</p>)}
      {report.diagnostics?.attempts === 2 ? <p>{m.quality_review_report_repair_failed()}</p> : null}
    </div> : null}
  </section>
}

/** A pending review past its deadline was lost (for example, a restart); say so instead of spinning. */
function usePendingExpired(report: ChatQualityReviewPart): boolean {
  const deadline = report.status === 'pending' && report.deadlineAt ? Date.parse(report.deadlineAt) : undefined
  const [expired, setExpired] = useState(() => deadline !== undefined && Date.now() >= deadline)
  useEffect(() => {
    if (deadline === undefined) { setExpired(false); return }
    const remaining = deadline - Date.now()
    if (remaining <= 0) { setExpired(true); return }
    setExpired(false)
    const timer = setTimeout(() => setExpired(true), Math.min(remaining, 2_147_483_647))
    return () => clearTimeout(timer)
  }, [deadline])
  return expired
}

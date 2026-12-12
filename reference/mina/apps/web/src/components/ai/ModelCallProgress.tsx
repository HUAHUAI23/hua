import { useEffect, useState } from 'react'
import { AiFailureDetailsSchema } from '@mina/contracts/schemas/model-call'
import { useMessages } from '../../app/i18n-provider'
import { modelCallProgressView } from '../../lib/model-call-progress'
import { UpstreamFailureDetails, upstreamFailureFromParams } from './UpstreamFailureDetails'

export function useModelProgressNow(active: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

export function ModelCallProgress({ data, now }: { data: unknown; now: number }) {
  const m = useMessages()
  const progress = modelCallProgressView(data, now)
  if (!progress) return null
  const label = progress.state === 'queued' ? (progress.modelQueueCapacity ? m.ai_progress_queued_capacity({ capacity: progress.modelQueueCapacity }) : m.ai_progress_queued())
    : progress.state === 'reasoning' ? m.ai_progress_reasoning()
    : progress.state === 'text' ? m.ai_progress_text({ count: progress.modelTextCharacters })
    : progress.state === 'tool' ? m.ai_progress_tool()
    : progress.state === 'stalled' ? m.ai_progress_stalled() : m.ai_progress_waiting()
  return <div className="grid gap-0.5 text-xs leading-5 text-muted-foreground" data-model-progress={progress.state}>
    <p>{label} · {progress.modelLastProgressAt !== undefined
      ? m.ai_progress_wait_age({ seconds: progress.ageSeconds }) : m.ai_progress_waiting_age({ seconds: progress.ageSeconds })}
      {progress.remainingSeconds !== undefined ? ` · ${m.ai_progress_remaining({ seconds: progress.remainingSeconds })}` : ''}</p>
    {progress.delayed ? <p>{m.ai_progress_unknown()}</p> : null}
  </div>
}

export function ModelFailureDetails({ data }: { data: unknown }) {
  const m = useMessages()
  const parsed = AiFailureDetailsSchema.safeParse(data)
  if (!parsed.success) return null
  const details = parsed.data
  const phase = details.phase === 'connect' ? m.ai_progress_timeout_connect()
    : details.phase === 'first_chunk' ? m.ai_progress_timeout_first()
    : details.phase === 'idle' ? m.ai_progress_timeout_idle()
    : details.phase === 'total' ? m.ai_progress_timeout_total() : undefined
  // A personal connection's failure carries what its upstream said; that block shows the status too.
  const upstream = upstreamFailureFromParams(data && typeof data === 'object' ? data as Record<string, unknown> : undefined)
  return <div className="grid gap-0.5 text-xs leading-5">
    {details.httpStatus !== undefined && !upstream ? <p>HTTP {details.httpStatus}</p> : null}
    {phase ? <p>{phase}</p> : null}
    {details.requestOutcome === 'unknown' ? <p>{m.ai_progress_result_unknown()}</p> : null}
    <UpstreamFailureDetails failure={upstream ? { ...(details.httpStatus !== undefined ? { httpStatus: details.httpStatus } : {}), ...upstream } : undefined} />
  </div>
}

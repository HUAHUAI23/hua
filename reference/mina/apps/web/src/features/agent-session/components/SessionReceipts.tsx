import type { AgentExecutionSummary, AgentSession } from '@mina/contracts/modules/agent-kernel'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../app/i18n-provider'
import { messageByKey } from '../../agent-plaza/domain/agent-copy'
import { ExecutionPlan } from './ExecutionPlan'

export function SessionReceipts({ session, inFlight, paused, stop, open }: {
  session: AgentSession
  inFlight: AgentExecutionSummary[]
  paused: boolean
  stop(): void
  open(panel: string): void
}) {
  const m = useMessages()
  const objective = session.objective
  const delivery = objective?.delivery
  const showDelivery = objective?.status === 'completed' || Boolean(delivery)
  if (!inFlight.length && !showDelivery) return null
  const pending = inFlight.reduce((sum, plan) => sum + plan.pending, 0)
  const accepted = inFlight.reduce((sum, plan) => sum + plan.accepted, 0)
  return <div className="grid max-h-[30dvh] min-w-0 gap-1 overflow-y-auto rounded-md bg-muted/60 px-3 py-2 text-xs leading-5 text-foreground-secondary">
    {inFlight.length ? <>
      {paused ? <p className="m-0">{m.agent_execution_paused()}</p> : null}
      <details>
        <summary className="cursor-pointer rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-(--ring-soft)">
          {m.agent_execution_receipt()} · {m.agent_execution_accepted({ accepted, pending })}
        </summary>
        {inFlight.map(plan => <div className="grid gap-1 border-t border-border py-2" key={plan.planId}>
          <span className="font-medium text-foreground">{messageByKey(m, `agent_tool_${plan.tool}`)}</span>
          <ExecutionPlan sessionId={session.id} plan={plan} />
        </div>)}
        <Button size="xs" variant="outline" onClick={stop}>{m.agent_session_stop_cancel_jobs()}</Button>
      </details>
    </> : null}
    {showDelivery ? <details>
      <summary className="cursor-pointer rounded-sm font-medium text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-(--ring-soft)">
        {delivery ? m.agent_execution_delivery() : m.agent_execution_historical()}
        {delivery?.unmet.length ? ` · ${m.agent_execution_unmet()} (${delivery.unmet.length})` : ''}
      </summary>
      {delivery ? <div className="grid min-w-0 gap-1.5 py-1 break-words">
        <p className="m-0">{delivery.summary}</p>
        {!delivery.verified ? <span className="text-warning">{m.agent_execution_unverified()}</span> : null}
        {delivery.checks.map(({ declared, actual, state, checkedAt }, index) => {
          const ref = actual ?? declared
          const artifact = session.artifacts.find(item => item.pack === ref.pack && item.kind === ref.kind)
          const title = artifact ? messageByKey(m, artifact.titleMessageKey) : ref.label ?? ref.kind
          const label = state === 'current' ? m.agent_execution_current() : state === 'stale' ? m.agent_execution_stale()
            : state === 'missing' ? m.agent_execution_missing() : state === 'unsupported' ? m.agent_execution_unsupported() : m.agent_execution_unverified()
          return <div className="flex flex-wrap items-center gap-x-2" key={index}>
            <span>{title}{ref.version != null ? ` v${ref.version}` : ''}</span>
            <span className={state === 'current' ? 'text-success' : 'text-warning'}>{label}</span>
            <time dateTime={checkedAt} className="text-muted-foreground">{new Date(checkedAt).toLocaleString()}</time>
            {artifact ? <Button size="xs" variant="link" onClick={() => open(artifact.panel)}>{m.agent_artifact_open()}</Button> : null}
          </div>
        })}
        {delivery.evidence?.map((note, index) => <div key={index}>{note}</div>)}
        {delivery.unmet.length ? <div>{m.agent_execution_unmet()}
          <ul className="m-0 pl-5">{delivery.unmet.map((item, index) => <li key={index}>{item}</li>)}</ul>
        </div> : null}
      </div> : null}
    </details> : null}
  </div>
}

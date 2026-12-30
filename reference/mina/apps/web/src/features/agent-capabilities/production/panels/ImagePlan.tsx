import { useMessages } from '../../../../app/i18n-provider'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { toolUnavailable } from '../../../agent-plaza/domain/tool-policy'
import { DirectAction } from '../../../agent-session/components/DirectAction'
import type { WorkspacePanelProps } from '../../../agent-session/domain/panel-registry'
import type { ProductionView } from '../production-view'

type Plan = NonNullable<ProductionView['overview']['imagePlan']>
const cause = (m: WebMessages, issue: Plan['issues'][number]) => {
  if (issue.code === 'sync_failed') return m.agent_image_retry_sync()
  if (issue.code === 'candidate') return m.story_assets_candidate_not_attached_hint()
  if (issue.code === 'partial' || issue.code === 'unavailable') return m.agent_image_check_history()
  if (issue.errorCode === 'AI_PROVIDER_TIMEOUT') return m.agent_image_plan_timeout()
  if (issue.errorCode === 'AI_PROVIDER_UNAVAILABLE') return m.agent_image_plan_unavailable()
  if (issue.code === 'image_plan_parse_failed') return m.agent_image_plan_format()
  if (issue.status === 'blocked' || issue.code === 'variant_source_plan_missing' || issue.code === 'plan_dependency_cycle') return m.agent_image_plan_dependency()
  return m.agent_image_plan_failure()
}

export function ImagePlanStatus({ plan }: { plan: Plan }) {
  const m = useMessages()
  if (plan.remaining === 0 && !plan.issues.length) return null
  return <>
    <p className="m-0 text-xs leading-5 text-foreground-secondary tabular-nums">{m.agent_image_plan_stats(plan)}</p>
    {plan.issues.length ? <details className="min-w-0 text-xs">
      <summary className="cursor-pointer text-warning hover:underline">{m.agent_image_plan_missing({ count: plan.issues.length })}</summary>
      <ul className="my-1 grid max-h-60 list-none gap-1 overflow-y-auto overscroll-contain p-0">
        {plan.issues.map((issue, index) => <li key={index} className="grid gap-0.5 rounded-sm bg-muted px-2 py-1.5 [overflow-wrap:anywhere]">
          <span className="text-foreground">{issue.title}
            {issue.state || issue.view ? <span className="ml-1 text-muted-foreground">{[issue.state, issue.view].filter(Boolean).join(' · ')}</span> : null}
          </span>
          <span className="text-muted-foreground">{cause(m, issue)} · {issue.errorCode || issue.code}</span>
        </li>)}
      </ul>
    </details> : null}
  </>
}

export function ImagePlan({ plan, session, onEstimate, onAct }: Pick<WorkspacePanelProps, 'session' | 'onEstimate' | 'onAct'> & { plan: Plan }) {
  const m = useMessages()
  if (plan.remaining === 0 && !plan.issues.length) return null
  const unavailable = toolUnavailable(m, session.toolPolicy?.filter(item => item.tool === 'generate_asset_images'))
  const locked = session.status === 'paused' || session.workStatus === 'paused'
    || session.jobs.some(job => job.status === 'running' && ['retry_asset_plan', 'extract_assets', 'revise_assets', 'generate_asset_images'].includes(job.tool))
  return <section className="grid min-w-0 gap-2 rounded-lg border border-border p-3" aria-label={m.agent_image_plan_heading()}>
    <h3 className="m-0 text-sm font-medium text-foreground">{m.agent_image_plan_heading()}</h3>
    <ImagePlanStatus plan={plan} />
    <p className="m-0 text-xs leading-5 text-muted-foreground">{plan.remaining === undefined ? m.agent_image_plan_ready_hint()
      : plan.remaining ? m.agent_visual_plan_remaining({ count: plan.remaining }) : m.agent_visual_plan_covered()}</p>
    {unavailable.length ? <p role="status" className="m-0 text-xs text-warning">{unavailable.join(' · ')}</p> : null}
    <div className="flex flex-wrap gap-2">
      {(plan.remaining ?? plan.ready) > 0 ? <DirectAction onEstimate={onEstimate} onAct={onAct} label={m.agent_image_plan_generate()} variant="default"
        action={{ tool: 'generate_asset_images', args: { planId: plan.planId } }} disabled={locked || unavailable.length > 0} /> : null}
      {plan.canRetry ? <DirectAction onEstimate={onEstimate} onAct={onAct} label={m.agent_image_plan_retry()} disabled={locked}
        action={{ tool: 'retry_asset_plan', args: { planId: plan.planId } }} confirm={m.agent_image_plan_retry_confirm({ count: plan.issues.length })} />
        : plan.issues.some(issue => !['sync_failed', 'candidate', 'partial', 'unavailable'].includes(issue.code)) ? <span className="text-xs text-muted-foreground">{m.agent_image_plan_changed()}</span> : null}
    </div>
  </section>
}

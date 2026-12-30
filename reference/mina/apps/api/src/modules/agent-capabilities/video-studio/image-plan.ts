import type { ChainOutcome, ImagePlanFact } from './ports'

/** A transcript from an earlier chain may contain counts but no longer have a graph. */
export function imagePlanOf(result: ChainOutcome): ImagePlanFact | undefined {
  if (result.imagePlan) return result.imagePlan
  if (!result.plan) return undefined
  const { planId, items, failed, blocked } = result.plan
  return { planId, total: items, ready: Math.max(0, items - failed - blocked), failed, blocked, issues: [], canRetry: false }
}

export function describeImagePlan(plan: ImagePlanFact): string {
  const { planId, total, ready, failed, blocked, issues, canRetry } = plan
  const details = issues.slice(0, 12).map(issue =>
    `${issue.title.slice(0, 100)}${issue.state ? ` [${issue.state}${issue.view ? `#${issue.view}` : ''}]` : ''}: ${issue.errorCode ?? issue.code}`)
  return `Image plan ${planId}: ${ready}/${total} planned, ${failed} failed, ${blocked} blocked. Planning renders no images.`
    + (details.length ? ` ${details.join('; ')}.` : '')
    + (issues.length > details.length ? ` ${issues.length - details.length} more in read_workspace (assets).` : '')
    + (canRetry ? ' retry_asset_plan is scoped to unresolved items in this plan.' : '')
}

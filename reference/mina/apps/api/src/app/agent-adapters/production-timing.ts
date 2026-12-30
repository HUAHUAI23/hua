import { and, desc, eq, sql } from 'drizzle-orm'
import type { MinaDbTransaction } from '../../db/client'
import { agentExecutionPlans as plans, agentExecutionTargets as targets, workflowRuns as runs,
  workflowRunNodeTasks as links, tasks } from '../../db/schema'

const difference = (end: Date | null, start: Date | null) =>
  end && start && end >= start ? +end - +start : null
const duration = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null

/** Only stable ordinals and timing fields leave the database. In particular no
 * canvas node names, workflow content, provider ids or raw event payloads. */
export async function productionTiming(tx: MinaDbTransaction, accountId: string, sessionId: string, limit: number) {
  const rows = await tx.select({
    plan: plans.id, ordinal: targets.ordinal, run: runs.id, at: runs.createdAt, end: runs.completedAt,
    count: sql<number>`(select count(*)::int from agent_execution_targets t
      where t.plan_id=${plans.id} and t.kind='workflow_run' and t.status='accepted')`,
    sealed: sql<boolean>`${plans.sealedAt} is not null`,
    dependencies: sql<number[]>`(select coalesce(jsonb_agg(p.ordinal order by p.ordinal), '[]'::jsonb)
      from agent_execution_targets p where p.plan_id = ${plans.id}
        and (${plans.body}->'targets'->${targets.ordinal}->'dependsOn') ? p.target_key)`,
    task: tasks.id, kind: tasks.kind, status: tasks.status, created: tasks.createdAt, started: tasks.startedAt,
    submitted: tasks.submittedAt, completed: tasks.completedAt,
    needsReview: sql<boolean>`${tasks.reviewSpace} is not null`,
    preparation: sql<unknown>`(select e.payload->'preparationMs' from task_events e where e.task_id=${tasks.id}
      and e.event_type='task.media_review.ready' order by e.created_at desc limit 1)`,
    processing: sql<unknown>`(select e.payload->'outputProcessingMs' from task_events e where e.task_id=${tasks.id}
      and e.event_type='task.succeeded' order by e.created_at desc limit 1)`,
  }).from(plans)
    .innerJoin(targets, and(eq(targets.planId, plans.id), eq(targets.kind, 'workflow_run'), eq(targets.status, 'accepted')))
    .innerJoin(runs, and(eq(runs.id, targets.refId), eq(runs.accountId, accountId)))
    .leftJoin(links, eq(links.workflowRunId, runs.id))
    .leftJoin(tasks, and(eq(tasks.id, links.taskId), eq(tasks.accountId, accountId)))
    .where(and(eq(plans.accountId, accountId), eq(plans.sessionId, sessionId)))
    .orderBy(desc(plans.createdAt), targets.ordinal, tasks.createdAt, tasks.id).limit(limit + 1)
  const limited = rows.length > limit
  const page = rows.slice(0, limit)
  const lookup = new Map(page.map(row => [row.plan + '/' + row.ordinal, row]))
  // Multiple tasks can belong to one workflow. A path is meaningful only
  // for a sealed batch whose accepted runs are all present and finished.
  const groups = new Map<string, (typeof page)>()
  for (const row of lookup.values()) {
    const group = groups.get(row.plan) ?? []
    group.push(row)
    groups.set(row.plan, group)
  }
  const completedBatches = [...groups].flatMap(([plan, group]) => {
    if (!group[0]?.sealed || group.length !== group[0].count || group.some(row => !row.end)) return []
    const last = group.reduce((a, b) => a.end! > b.end! ? a : b)
    const path: number[] = []
    let next: typeof last | undefined = last
    while (next) {
      const current: typeof last = next
      if (path.includes(current.ordinal)) return []
      path.push(current.ordinal)
      next = undefined
      // Of several parallel parents, only the last one to finish can extend the wait.
      for (const dependency of current.dependencies) {
        const parent = lookup.get(plan + '/' + dependency)
        if (!parent?.end || parent.end > current.end!) return []
        if (parent.end > current.at && (!next || parent.end > next.end!)) next = parent
      }
    }
    const start = Math.min(...group.map(row => +row.at))
    return [{ plan, wallMs: +last.end! - start, criticalOrdinals: path.reverse() }]
  })
  const entries = page.map(row => {
    const { needsReview, preparation, processing, count: _count, sealed: _sealed, ...identity } = row
    const preparationMs = duration(preparation) ?? (!needsReview && row.task ? 0 : null)
    const outputProcessingMs = duration(processing)
    const beforeStart = difference(row.started, row.created)
    const parents = row.dependencies.map(index => lookup.get(row.plan + '/' + index))
    const prior = parents.length && parents.every(parent => parent?.end) ? Math.max(...parents.map(parent => +parent!.end!)) : null
    // The interval before task creation can include scheduler work. Attribute only
    // its overlap with a known predecessor to the declared dependency.
    const dependencyOverlapMs = !parents.length ? 0 : prior !== null && row.created
      ? Math.max(0, Math.min(+row.created, prior) - +row.at) : null
    return { ...identity, runMs: difference(row.end, row.at), runToTaskMs: difference(row.created, row.at),
      dependencyOverlapMs, preparationMs,
      queueMs: beforeStart !== null && preparationMs !== null ? Math.max(0, beforeStart - preparationMs) : null,
      submissionMs: difference(row.submitted, row.started),
      // Includes provider polling and local output work. Do not add outputProcessingMs to this interval.
      submittedToCompletionMs: difference(row.completed, row.submitted), outputProcessingMs }
  })
  return { limited, completedBatches, entries }
}

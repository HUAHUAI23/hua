import { and, desc, eq, isNull, or, sql } from 'drizzle-orm'
import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { executionTiming } from './domain/execution-timing'
import {
  agentExecutionPlans as plans, agentExecutionTargets as targets, agentLlmCalls as traces,
  agentLlmCallPayloads as payloads, agentObjectiveModelCalls as holds, agentSessionItems as items,
  agentSessions as sessions, agentToolCalls as calls, agentSessionGates as gates, agentSessionJobs as jobs,
  agentJobTargets as jobTargets, chatAssistantRuns as runs,
} from '../../db/schema'

/**
 * Account-scoped operator report. Select an allowlist at the database boundary, never a whole
 * transcript, error, decision, trace, run snapshot or billing receipt. Linked identifiers are
 * server-generated. The caller already needs operator access to the database.
 */
export const executionDiagnostics = <T = never>(db: MinaDbClient, accountId: string, sessionId: string,
  readTargets?: (tx: MinaDbTransaction, accountId: string, sessionId: string, limit: number) => Promise<T>) =>
  db.transaction(async tx => {
    const [session] = await tx.select({
      thread: sessions.threadId, revision: sessions.permissionRevision, held: sessions.reservedCredits,
      spent: sessions.spentCredits, paused: sessions.paused,
    }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.accountId, accountId), isNull(sessions.deletedAt)))
    if (!session) return undefined
    // Keep the invariant totals independent of the page limit. Before sealing even a
    // declined target is still reserved. Sealing releases it in the same transaction.
    const [health] = await tx.execute(sql`
      with scope as (
        select id, reserved_credits from agent_sessions where id = ${sessionId} and account_id = ${accountId}
      ), p as (
        select id, session_id, call_id, sealed_at, closed_at, next_check_at, lease_until
        from agent_execution_plans where session_id in (select id from scope) and account_id = ${accountId} and status = 'committed'
      ), t as (
        select p.sealed_at, p.closed_at, r.status, r.reserved, r.spent, r.ref_id, r.kind,
          r.receipt is not null as has_receipt, r.admitted_at
        from p join agent_execution_targets r on r.plan_id = p.id
      ), c as (
        select session_id, plan_id, call_id, name, estimate_credits, status, intent_at, receipt->>'eventKey' as event
        from agent_tool_calls where session_id in (select id from scope)
      ), outstanding as (
        select coalesce((select sum(reserved) from t where sealed_at is null or (status='accepted' and spent is null)), 0) as runs,
          coalesce((select sum(estimated_credits) from agent_objective_model_calls where session_id in (select id from scope)
            and status in ('held','unknown')), 0) as models,
          coalesce((select sum(c.estimate_credits) from c where c.plan_id is null and (c.status in ('running','unknown_outcome')
            or exists (select 1 from agent_session_jobs j where j.session_id=c.session_id and j.call_id=c.call_id and j.status='running'))), 0) as legacy
      )
      select runs::text as "planReserved", models::text as "modelReserved", legacy::text as "legacyEstimated",
        (reserved_credits-runs-models-legacy)::text as "reserveDifference",
        (select count(*)::int from p where not exists (select 1 from c where c.plan_id=p.id and c.call_id=p.call_id)) as "missingIntents",
        (select count(*)::int from agent_session_gates g where g.session_id=scope.id and g.plan_id is not null and g.status='approved'
          and not exists (select 1 from p where p.id=g.plan_id)) as "orphanApprovals",
        (select count(*)::int from t where spent > reserved or spent < 0 or reserved < 0) as "invalidCharges",
        (select count(*)::int from t where status='accepted' and (ref_id is null or kind is null
          or (spent is not null and not has_receipt) or (closed_at is not null and spent is null))) as "invalidReceipts",
        (select count(*)::int from (select kind, ref_id from t where status='accepted'
          group by kind, ref_id having count(*)>1) duplicates) as "duplicateReferences",
        (select count(*)::int from c where c.event is not null and c.status='succeeded' and c.name in ('finish_work','report_blocked')
          and (not exists (select 1 from agent_session_items i where i.session_id=c.session_id and i.kind='tool_result' and i.ref_id=c.call_id)
            or not exists (select 1 from agent_session_items i where i.session_id=c.session_id and i.kind='notice' and i.ref_id=c.event)
            or not exists (select 1 from agent_outbox o where o.session_id=c.session_id and o.event_key=c.event))) as "incompleteTerminals",
        (select count(*)::int from p where sealed_at is null and lease_until < now()) as "expiredLeases",
        (select count(*)::int from t where status='accepted' and spent is null) as "waitingForReceipt",
        (select count(*)::int from c where status='unknown_outcome') as "unknownActions",
        (select count(*)::int from agent_outbox o where o.session_id=scope.id and o.status<>'sent') as "pendingEvents",
        (select greatest(0, floor(extract(epoch from now()-min(next_check_at))))::int from p where sealed_at is null) as "admissionOverdueSeconds",
        (select greatest(0, floor(extract(epoch from now()-min(admitted_at))))::int from t where status='accepted' and spent is null) as "oldestReceiptSeconds"
      from outstanding, scope
    `)
    const limit = 200
    const steps = await tx.select({
      seq: items.seq, stepId: items.refId, runId: items.runId, at: items.createdAt,
      version: sql<number>`${items.payload} #> '{offer,version}'`,
      permission: sql<number>`${items.payload} #> '{offer,permissionRevision}'`,
      tools: sql<unknown>`${items.payload} #> '{offer,tools}'`,
      toolHash: sql<string>`${items.payload} #>> '{offer,toolHash}'`,
      systemHash: sql<string>`${items.payload} #>> '{offer,systemHash}'`,
      guideHash: sql<string>`${items.payload} #>> '{offer,guideHash}'`,
      factsHash: sql<string>`${items.payload} #>> '{offer,factsHash}'`,
      stateHash: sql<string>`${items.payload} #>> '{offer,stateHash}'`,
      entriesHash: sql<string>`${items.payload} #>> '{offer,entriesHash}'`,
      through: sql<number>`${items.payload} #> '{offer,throughSeq}'`,
      compacted: sql<number>`${items.payload} #> '{offer,summaryThroughSeq}'`,
      protocol: sql<string>`${items.payload}->>'protocol'`,
      calls: sql<string[]>`(select jsonb_agg(c->>'id') from jsonb_array_elements(
        case when jsonb_typeof(${items.payload}->'calls') = 'array' then ${items.payload}->'calls' else '[]' end) c)`,
      superseded: sql<boolean>`${items.payload}->'superseded'`,
    }).from(items).where(and(eq(items.accountId, accountId), eq(items.sessionId, sessionId), eq(items.kind, 'assistant')))
      .orderBy(desc(items.seq)).limit(limit)
    const models = await tx.select({
      id: traces.id, runId: traces.runId, runAttempt: traces.attempt, at: traces.startedAt,
      stepId: sql<string>`${traces.diagnostics}->>'logicalStepId'`,
      attempt: sql<number>`${traces.diagnostics}->'callAttempt'`,
      protocol: sql<string>`${traces.diagnostics}->>'toolProtocol'`,
      fingerprint: sql<string>`${traces.diagnostics}->>'requestHash'`,
      estimated: sql<number>`${traces.diagnostics}->'estimatedInputTokens'`,
      characters: sql<number>`${traces.diagnostics}->'requestCharacters'`,
      chain: traces.chainKey, purpose: traces.purpose, end: traces.finishedAt, failed: sql<boolean>`${traces.errorCode} is not null`,
      queueWaitMs: sql<number | null>`${traces.diagnostics}->'queueWaitMs'`,
      firstChunkMs: sql<number | null>`${traces.diagnostics}->'firstChunkMs'`,
      outputMs: sql<number | null>`${traces.diagnostics}->'outputMs'`,
      activeAtAdmission: sql<number | null>`${traces.diagnostics}->'activeAtAdmission'`,
      admissionCapacity: sql<number | null>`${traces.diagnostics}->'admissionCapacity'`,
      cacheReadTokens: sql<number | null>`${traces.diagnostics}->'cacheReadTokens'`,
      input: traces.inputTokens, output: traces.outputTokens, ms: traces.durationMs,
      parent: holds.parentCallId, objective: holds.objectiveId, revision: holds.objectiveRevision, control: holds.controlRevision,
      settlement: holds.status, billedByPlatform: holds.platformBilled, credits: holds.actualCredits,
      requestRetained: sql<boolean>`${traces.requestDetailsExpiredAt} is null and ${payloads.callId} is not null`,
    }).from(traces)
      .leftJoin(holds, and(eq(holds.callId, traces.id), eq(holds.sessionId, sessionId), eq(holds.runId, traces.runId),
        sql`${traces.threadId} = coalesce(${holds.requestThreadId}, case when ${holds.parentCallId} is null then ${session.thread} end)`))
      .leftJoin(payloads, eq(payloads.callId, traces.id))
      .where(and(eq(traces.accountId, accountId), or(eq(traces.threadId, session.thread), eq(holds.sessionId, sessionId))))
      .orderBy(desc(traces.startedAt)).limit(limit)
    const decisions = await tx.select({
      id: gates.id, kind: gates.kind, status: gates.status, tool: gates.tool, at: gates.createdAt, end: gates.resolvedAt,
    }).from(gates).where(and(eq(gates.accountId, accountId), eq(gates.sessionId, sessionId)))
      .orderBy(desc(gates.createdAt)).limit(limit)
    const background = await tx.select({
      id: jobs.id, call: jobs.callId, tool: jobs.tool, status: jobs.status, at: jobs.startedAt, end: jobs.settledAt,
    }).from(jobs).where(and(eq(jobs.accountId, accountId), eq(jobs.sessionId, sessionId)))
      .orderBy(desc(jobs.startedAt)).limit(limit)
    const children = await tx.select({
      job: jobs.id, run: runs.id, chain: runs.chainKey, status: runs.status, attempt: runs.attemptCount,
      queued: runs.createdAt, started: runs.startedAt, end: runs.finishedAt,
    }).from(jobs).innerJoin(jobTargets, and(eq(jobTargets.jobId, jobs.id), eq(jobTargets.sessionId, sessionId), eq(jobTargets.kind, 'chain_run')))
      .innerJoin(runs, and(eq(runs.id, jobTargets.refId), eq(runs.accountId, accountId)))
      .where(and(eq(jobs.accountId, accountId), eq(jobs.sessionId, sessionId))).orderBy(desc(runs.createdAt)).limit(limit)
    const actions = await tx.select({
      id: calls.callId, tool: calls.name, version: calls.toolVersion, at: calls.intentAt, status: calls.status,
      source: sql<string>`${calls.decision}->>'source'`, gate: sql<string>`${calls.decision}->>'gateId'`,
      objective: calls.objectiveId, revision: calls.objectiveRevision, control: calls.controlRevision,
      permission: calls.permissionRevision, planId: calls.planId, argsHash: calls.argsHash,
    }).from(calls).where(eq(calls.sessionId, sessionId)).orderBy(desc(calls.intentAt)).limit(limit)
    const submissions = await tx.select({
      id: plans.id, hash: plans.planHash, call: plans.callId, tool: plans.tool, status: plans.status, reason: plans.reason,
      source: sql<string>`${plans.decision}->>'source'`, gate: sql<string>`${plans.body}->>'gateId'`,
      at: plans.createdAt, sealed: plans.sealedAt, closed: plans.closedAt, nextCheck: plans.nextCheckAt,
      ordinal: targets.ordinal, disposition: targets.status, refusal: targets.reason,
      admitted: targets.admittedAt, targetKind: targets.kind, refId: targets.refId, cancelled: targets.cancelSentAt,
      cap: targets.reserved, spent: targets.spent, settlement: targets.settlement,
    }).from(plans).leftJoin(targets, eq(targets.planId, plans.id))
      .where(and(eq(plans.sessionId, sessionId), eq(plans.accountId, accountId)))
      .orderBy(desc(plans.createdAt), targets.ordinal).limit(limit)
    return {
      format: 1, limitPerSection: limit, accountId, sessionId, session, health, steps, models, actions, submissions,
      decisions, background, children, timing: {
        ...executionTiming(models, background, decisions, limit),
        ...(readTargets ? { targets: await readTargets(tx, accountId, sessionId, limit) } : {}),
      },
      replay: { complete: false, reason: models.some(m => !m.requestRetained) ? 'request_unavailable' : 'metadata_only' },
    }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })

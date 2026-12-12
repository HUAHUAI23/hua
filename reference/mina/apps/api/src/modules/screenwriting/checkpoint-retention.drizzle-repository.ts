import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { accounts, scriptCheckpoints as checkpoints, scriptStageRuns as stages, scriptEventStreams as streams } from '../../db/schema'

export type CheckpointRetentionWindow = { cutoff: Date; newDataFrom: Date; now: Date; limit: number }

/** The graph and ownership remain after a snapshot expires. Current ancestry
 * never expires, including ancestors before the current cursor's baseline. */
export class DrizzleCheckpointRetention {
  constructor(private readonly db: MinaDbClient) {}

  private eligible(window: CheckpointRetentionWindow) {
    return and(isNull(checkpoints.detailsExpiredAt), isNotNull(checkpoints.record), isNotNull(checkpoints.ownedDocumentIds),
      gte(checkpoints.createdAt, window.newDataFrom), lt(checkpoints.createdAt, window.cutoff),
      sql`exists (select 1 from script_stage_runs stage where stage.id = ${checkpoints.stageRunId}
        and stage.account_id = ${checkpoints.accountId} and stage.script_id = ${checkpoints.scriptId}
        and stage.status = 'stage_done' and stage.updated_at < ${window.cutoff.toISOString()}::timestamptz)`,
      sql`not exists (select 1 from script_stage_runs stage where stage.script_id = ${checkpoints.scriptId}
        and stage.account_id = ${checkpoints.accountId}
        and (stage.status in ('running','awaiting_checkpoint','blocked') or stage.updated_at >= ${window.cutoff.toISOString()}::timestamptz))`,
      sql`not exists (select 1 from script_step_runs step join script_stage_runs stage on stage.id = step.stage_run_id
        and stage.account_id = step.account_id where stage.script_id = ${checkpoints.scriptId}
        and step.account_id = ${checkpoints.accountId} and step.status = 'running')`,
      // Build the protected ancestry once and let PostgreSQL hash it. The old
      // correlated recursive anti-join restarted the parent walk for every
      // candidate and timed out on long checkpoint histories.
      sql`${checkpoints.id} not in (with recursive chain(id, parent_id, stage_run_id, account_id) as (
        select c.id, c.parent_id, c.stage_run_id, c.account_id from script_checkpoints c join script_stage_runs s
          on s.checkpoint_head_id = c.id and s.account_id = c.account_id and s.id = c.stage_run_id
          where s.status = 'stage_done' and s.updated_at < ${window.cutoff.toISOString()}::timestamptz
        union
        select p.id, p.parent_id, p.stage_run_id, p.account_id from script_checkpoints p join chain child
          on child.parent_id = p.id and child.stage_run_id = p.stage_run_id and child.account_id = p.account_id
        ) select chain.id from chain)`,
      // Explicit references are stronger than TTL. Pending preview/restore
      // replay receipts stay valid even when their response is replayed later.
      sql`not exists (select 1 from script_rollback_previews preview where preview.account_id = ${checkpoints.accountId}
        and preview.stage_run_id = ${checkpoints.stageRunId} and preview.expires_at > ${window.now.toISOString()}::timestamptz
        and preview.preview->>'checkpointId' = ${checkpoints.id})`,
      // Keep the two expression indexes independently sargable. Combining
      // both JSON paths under OR made PostgreSQL scan every request for an
      // account before applying the checkpoint filter.
      sql`not exists (select 1 from script_configuration_requests request where request.account_id = ${checkpoints.accountId}
        and request.response->>'checkpointId' = ${checkpoints.id})`,
      sql`not exists (select 1 from script_configuration_requests request where request.account_id = ${checkpoints.accountId}
        and request.response->'checkpoint'->>'id' = ${checkpoints.id})`,
      sql`not exists (select 1 from script_session_messages message join script_sessions session
        on session.id = message.session_id and session.account_id = message.account_id
        where message.account_id = ${checkpoints.accountId} and session.script_id = ${checkpoints.scriptId}
        and message.body->'inputScope'->>'checkpointId' = ${checkpoints.id})`,
      sql`not exists (select 1 from script_checkpoints reference where reference.account_id = ${checkpoints.accountId}
        and reference.stage_run_id = ${checkpoints.stageRunId} and reference.details_expired_at is null
        and coalesce(reference.restored_from_id, reference.record->>'restoredFromId') = ${checkpoints.id})`,
      // A durable stream is required to invalidate already-open history views.
      sql`exists (select 1 from script_event_streams stream where stream.script_id = ${checkpoints.scriptId}
        and stream.account_id = ${checkpoints.accountId})`)
  }

  async preview(window: CheckpointRetentionWindow) {
    if (window.limit <= 0) return []
    return this.db.select({ id: checkpoints.id, accountId: checkpoints.accountId,
      stageRunId: checkpoints.stageRunId, scriptId: checkpoints.scriptId }).from(checkpoints).where(this.eligible(window))
      .orderBy(asc(checkpoints.createdAt), asc(checkpoints.id)).limit(window.limit)
  }

  async sweep(window: CheckpointRetentionWindow, timeLeft: () => Promise<void>) {
    const candidates = await this.preview(window)
    let removed = 0
    for (const accountId of [...new Set(candidates.map(item => item.accountId))].sort()) {
      await timeLeft()
      // Recovery, baseline creation, stage edits and message writes all begin
      // with the account write fence. Skip busy work instead of delaying it.
      const [account] = await this.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId))
        .for('update', { skipLocked: true })
      if (!account) continue
      for (const scriptId of [...new Set(candidates.filter(item => item.accountId === accountId).map(item => item.scriptId))].sort()) {
        await timeLeft()
        const scriptCandidates = candidates.filter(item => item.accountId === accountId && item.scriptId === scriptId)
        const locked = await this.db.select({ id: stages.id }).from(stages).where(and(eq(stages.accountId, accountId), eq(stages.scriptId, scriptId)))
          .orderBy(asc(stages.id)).for('update', { skipLocked: true })
        const lockedIds = new Set(locked.map(item => item.id))
        const selected = scriptCandidates.filter(item => lockedIds.has(item.stageRunId))
        if (!selected.length) continue
        const [stream] = await this.db.select({ id: streams.scriptId }).from(streams)
          .where(and(eq(streams.scriptId, scriptId), eq(streams.accountId, accountId))).for('update', { skipLocked: true })
        if (!stream) continue
        await timeLeft()
        const changed = await this.db.update(checkpoints).set({ record: null, detailsExpiredAt: window.now })
          .where(and(this.eligible(window), inArray(checkpoints.id, selected.map(item => item.id))))
          .returning({ id: checkpoints.id })
        if (!changed.length) continue
        removed += changed.length
        // Progress/events and histories share this availability epoch; clients
        // discard stale detail payloads and refetch summaries on stream reset.
        await this.db.update(streams).set({ epoch: crypto.randomUUID() }).where(eq(streams.scriptId, scriptId))
      }
    }
    return removed
  }
}

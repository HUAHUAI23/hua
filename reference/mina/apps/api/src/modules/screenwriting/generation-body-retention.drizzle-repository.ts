import { and, asc, eq, gte, inArray, isNotNull, lt, or, sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { accounts, scriptGenerationTargetChunks as chunks, scriptGenerationTargets as targets, scriptStageRuns as stages } from '../../db/schema'

export type GenerationBodyRetentionWindow = { cutoff: Date; newDataFrom: Date; limit: number }

/** Retires only replaced chunks. Current and borrowed body revisions remain
 * business results, even after a round completes, and never expire here.
 * Call sweep inside the retention service's leased/audited transaction. */
export class DrizzleGenerationBodyRetention {
  constructor(private readonly db: MinaDbClient) {}

  private eligible(window: GenerationBodyRetentionWindow) {
    return and(isNotNull(chunks.retiredAt), lt(chunks.retiredAt, window.cutoff), gte(chunks.createdAt, window.newDataFrom),
      sql`exists (select 1 from script_generation_targets owner
        join script_generation_rounds round on round.id = owner.round_id
          and round.account_id = owner.account_id and round.stage_run_id = owner.stage_run_id
        join script_step_runs step on step.id = owner.step_run_id
          and step.account_id = owner.account_id and step.stage_run_id = owner.stage_run_id
        join script_stage_runs stage on stage.id = owner.stage_run_id and stage.account_id = owner.account_id
        where owner.id = ${chunks.taskId} and owner.account_id = ${chunks.accountId}
          and owner.stage_run_id = ${chunks.stageRunId} and owner.status in ('complete', 'failed')
          and round.record->>'status' in ('completed', 'cancelled')
          and step.status in ('succeeded', 'failed', 'superseded')
          and stage.status <> 'running' and stage.updated_at < ${window.cutoff.toISOString()}::timestamptz)`,
      // The expression index supports both the owner's body and borrowers.
      sql`not exists (select 1 from script_generation_targets reference
        where reference.account_id = ${chunks.accountId}
          and coalesce(reference.body_source_id, reference.id) = ${chunks.taskId}
          and reference.body_revision = ${chunks.bodyRevision})`)
  }

  async preview(window: GenerationBodyRetentionWindow) {
    if (window.limit <= 0) return []
    return this.db.select({ taskId: chunks.taskId, bodyRevision: chunks.bodyRevision, sequence: chunks.sequence,
      accountId: chunks.accountId, stageRunId: chunks.stageRunId }).from(chunks).where(this.eligible(window))
      .orderBy(asc(chunks.retiredAt), asc(chunks.taskId), asc(chunks.bodyRevision), asc(chunks.sequence)).limit(window.limit)
  }

  async sweep(window: GenerationBodyRetentionWindow, checkBudget: () => Promise<void>) {
    const candidates = await this.preview(window)
    let removed = 0
    // Match account -> stage -> target -> chunks writer order. Skip every busy
    // parent rather than holding up generation. Recheck references after locks.
    for (const accountId of [...new Set(candidates.map(item => item.accountId))].sort()) {
      await checkBudget()
      const [account] = await this.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId))
        .for('key share', { skipLocked: true })
      if (!account) continue
      const owned = candidates.filter(item => item.accountId === accountId)
      for (const stageRunId of [...new Set(owned.map(item => item.stageRunId))].sort()) {
        await checkBudget()
        const [stage] = await this.db.select({ id: stages.id }).from(stages)
          .where(and(eq(stages.id, stageRunId), eq(stages.accountId, accountId))).for('update', { skipLocked: true })
        if (!stage) continue
        const staged = owned.filter(item => item.stageRunId === stageRunId)
        const locked = await this.db.select({ id: targets.id }).from(targets)
          .where(and(eq(targets.accountId, accountId), eq(targets.stageRunId, stageRunId), inArray(targets.id, staged.map(item => item.taskId))))
          .orderBy(asc(targets.id)).for('update', { skipLocked: true })
        const ids = new Set(locked.map(item => item.id))
        const selected = staged.filter(item => ids.has(item.taskId))
        if (!selected.length) continue
        await checkBudget()
        const deleted = await this.db.delete(chunks).where(and(this.eligible(window),
          eq(chunks.accountId, accountId), eq(chunks.stageRunId, stageRunId),
          or(...selected.map(item => and(eq(chunks.taskId, item.taskId), eq(chunks.bodyRevision, item.bodyRevision), eq(chunks.sequence, item.sequence))))))
          .returning({ id: chunks.taskId })
        removed += deleted.length
      }
    }
    return removed
  }
}

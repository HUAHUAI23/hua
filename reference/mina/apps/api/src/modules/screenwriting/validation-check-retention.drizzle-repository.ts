import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { scriptGenerationRounds as rounds, scriptStageRuns as stages, scriptValidationRuns as checks } from '../../db/schema'

export type ValidationCheckRetentionWindow = { cutoff: Date; newDataFrom: Date; limit: number }

/** Validation records are read only through the stage's current generation round
 * (its latest run and its candidate's run). A replaced round never becomes current
 * again: recovery clears the pointer and a replayed request for it is rejected.
 * Eligibility uses step and stage columns and never detoasts the large record. */
export class DrizzleValidationCheckRetention {
  constructor(private readonly db: MinaDbClient) {}

  /** Cheap column predicates: owner step finished, stage quiet, nothing running. */
  private quiet(window: ValidationCheckRetentionWindow) {
    const cutoff = window.cutoff.toISOString()
    return and(
      sql`exists (select 1 from script_step_runs step where step.id = ${checks.stepRunId} and step.account_id = ${checks.accountId}
        and step.stage_run_id = ${checks.stageRunId} and step.status <> 'running'
        and step.created_at >= ${window.newDataFrom.toISOString()}::timestamptz
        and coalesce(step.finished_at, step.updated_at) < ${cutoff}::timestamptz)`,
      sql`exists (select 1 from script_stage_runs stage where stage.id = ${checks.stageRunId} and stage.account_id = ${checks.accountId}
        and stage.status <> 'running' and stage.updated_at < ${cutoff}::timestamptz)`,
      sql`not exists (select 1 from script_step_runs step where step.stage_run_id = ${checks.stageRunId}
        and step.account_id = ${checks.accountId} and step.status = 'running')`)
  }

  private eligible(window: ValidationCheckRetentionWindow) {
    return and(this.quiet(window),
      // Uncorrelated on purpose: each current round record is read once per query
      // (a hashed anti-join), not once per validation record of its stage.
      sql`not exists (select 1 from (
        select round.record->>'lastValidationRunId' as id from script_stage_runs stage join script_generation_rounds round
          on round.id = stage.generation_round_id and round.account_id = stage.account_id and round.stage_run_id = stage.id
        union all
        select round.record->'candidate'->>'validationRunId' from script_stage_runs stage join script_generation_rounds round
          on round.id = stage.generation_round_id and round.account_id = stage.account_id and round.stage_run_id = stage.id
        ) live where live.id = ${checks.id})`)
  }

  async preview(window: ValidationCheckRetentionWindow) {
    if (window.limit <= 0) return []
    return this.db.select({ id: checks.id, accountId: checks.accountId, stageRunId: checks.stageRunId }).from(checks)
      .where(this.eligible(window)).orderBy(asc(checks.id)).limit(window.limit)
  }

  async sweep(window: ValidationCheckRetentionWindow, timeLeft: () => Promise<void>) {
    const candidates = await this.preview(window)
    let removed = 0
    for (const stageRunId of [...new Set(candidates.map(item => item.stageRunId))].sort()) {
      await timeLeft()
      const accountId = candidates.find(item => item.stageRunId === stageRunId)!.accountId
      // Validation writes hold the stage row; skip busy stages instead of waiting.
      const [stage] = await this.db.select({ id: stages.id }).from(stages)
        .where(and(eq(stages.id, stageRunId), eq(stages.accountId, accountId))).for('update', { skipLocked: true })
      if (!stage) continue
      await timeLeft()
      // Under the stage lock its current round cannot change: exclude exactly that
      // round's records instead of recomputing every stage's current round per stage.
      const [current] = await this.db.select({ last: sql<string | null>`${rounds.record}->>'lastValidationRunId'`,
        candidate: sql<string | null>`${rounds.record}->'candidate'->>'validationRunId'` }).from(stages)
        .innerJoin(rounds, and(eq(rounds.id, stages.generationRoundId), eq(rounds.accountId, stages.accountId), eq(rounds.stageRunId, stages.id)))
        .where(and(eq(stages.id, stageRunId), eq(stages.accountId, accountId)))
      const live = [current?.last, current?.candidate].filter((id): id is string => Boolean(id))
      const deleted = await this.db.delete(checks).where(and(this.quiet(window), eq(checks.stageRunId, stageRunId),
        inArray(checks.id, candidates.filter(item => item.stageRunId === stageRunId).map(item => item.id)),
        live.length ? notInArray(checks.id, live) : undefined)).returning({ id: checks.id })
      removed += deleted.length
    }
    return removed
  }
}

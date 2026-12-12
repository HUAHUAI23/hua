import { createHash } from 'node:crypto'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { ModelCallProgressSchema, type ModelCallProgress } from '@mina/contracts/schemas/model-call'
import type { ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from '../../../db/client'
import { scriptModelProgress as snapshots, scriptEventStreams, scripts, scriptStageRuns, scriptStepRuns } from '../../../db/schema'
import type { ScriptModelTraceRef } from '../capability/model-gateway'
import type { ScriptEventBus } from '../screenwriting-event-bus'
import { lockAccountForScriptWrite } from '../document-write-lock'

type Cached = { writtenAt: number; sequence: number; progress: ModelCallProgress }
const packet = (id: string, scriptId: string, stepRunId: string, sequence: number, progress: ModelCallProgress): ScriptRunEvent => ({
  id: `${id}_${progress.modelObservedAt}_${progress.modelCallFinished ? 1 : 0}`, scriptId, sequence, type: 'stream.progress',
  createdAt: new Date(progress.modelObservedAt).toISOString(), payload: { phase: 'model_progress', stepRunId, ...progress },
})
const newer = (next: ModelCallProgress, previous: ModelCallProgress) => next.modelCallStartedAt > previous.modelCallStartedAt
  || next.modelCallStartedAt === previous.modelCallStartedAt && !previous.modelCallFinished
    && (next.modelObservedAt > previous.modelObservedAt || next.modelObservedAt === previous.modelObservedAt && next.modelCallFinished === true)

/** Realtime observations stay responsive; durable snapshots are paced at five
 * seconds. First/state/terminal observations save immediately. No body, token
 * ledger, model deadline or execution lease depends on this replaceable cache. */
export class ScriptModelProgressService {
  private readonly cache = new Map<string, Cached>()
  constructor(private readonly db: MinaDbClient, private readonly events: ScriptEventBus,
    private readonly now: () => number = Date.now) {}

  async record(trace: ScriptModelTraceRef, value: ModelCallProgress) {
    if (!trace.stepRunId) return
    const progress = ModelCallProgressSchema.parse(value)
    if (!progress.modelCallId) throw new Error('Model progress requires a call identity.')
    const id = `script_progress_${createHash('sha256').update(JSON.stringify([trace.accountId, trace.scriptId, trace.stepRunId, progress.modelCallId])).digest('hex').slice(0, 32)}`
    const previous = this.cache.get(id), timestamp = this.now()
    if (previous && !newer(progress, previous.progress)) return
    const save = !previous || timestamp - previous.writtenAt >= 5000 || progress.modelState !== previous.progress.modelState
      || progress.modelCallStartedAt !== previous.progress.modelCallStartedAt || progress.modelCallFinished === true
    let sequence = previous?.sequence ?? 0
    if (save) {
      const saved = await this.db.transaction(async tx => {
        await lockAccountForScriptWrite(tx as unknown as MinaDbClient, trace.accountId)
        const [owned] = await tx.select({ id: scripts.id }).from(scripts).where(and(eq(scripts.id, trace.scriptId),
          eq(scripts.accountId, trace.accountId), isNull(scripts.deletedAt))).for('share')
        if (!owned) return undefined
        const [step] = await tx.select({ stageRunId: scriptStepRuns.stageRunId }).from(scriptStepRuns)
          .innerJoin(scriptStageRuns, eq(scriptStageRuns.id, scriptStepRuns.stageRunId)).where(and(
            eq(scriptStepRuns.id, trace.stepRunId!), eq(scriptStepRuns.accountId, trace.accountId),
            eq(scriptStageRuns.accountId, trace.accountId), eq(scriptStageRuns.scriptId, trace.scriptId),
            sql`${scriptStepRuns.status} <> 'superseded'`)).limit(1)
        if (!step) return undefined
        const [cursor] = await tx.select({ sequence: scriptEventStreams.lastSequence }).from(scriptEventStreams)
          .where(and(eq(scriptEventStreams.scriptId, trace.scriptId), eq(scriptEventStreams.accountId, trace.accountId)))
        const [row] = await tx.insert(snapshots).values({ id, accountId: trace.accountId, scriptId: trace.scriptId,
          stageRunId: step.stageRunId, stepRunId: trace.stepRunId!, modelCallId: progress.modelCallId!, sequence: cursor?.sequence ?? 0,
          callStartedAt: new Date(progress.modelCallStartedAt), observedAt: new Date(progress.modelObservedAt),
          finished: progress.modelCallFinished ?? false, progress, createdAt: new Date(timestamp), updatedAt: new Date(timestamp),
        }).onConflictDoUpdate({ target: snapshots.id, set: {
          sequence: cursor?.sequence ?? 0, callStartedAt: new Date(progress.modelCallStartedAt), observedAt: new Date(progress.modelObservedAt),
          finished: progress.modelCallFinished ?? false, progress, updatedAt: new Date(timestamp),
        }, setWhere: sql`${snapshots.callStartedAt} < ${new Date(progress.modelCallStartedAt).toISOString()}::timestamptz or
          (${snapshots.callStartedAt} = ${new Date(progress.modelCallStartedAt).toISOString()}::timestamptz and not ${snapshots.finished}
            and (${snapshots.observedAt} < ${new Date(progress.modelObservedAt).toISOString()}::timestamptz
              or (${snapshots.observedAt} = ${new Date(progress.modelObservedAt).toISOString()}::timestamptz and ${progress.modelCallFinished === true})))`,
        }).returning({ sequence: snapshots.sequence })
        return row
      })
      if (!saved) return
      sequence = saved.sequence
    }
    // Recheck after I/O: an older completion must not replace a concurrent one.
    const latest = this.cache.get(id)
    if (latest && !newer(progress, latest.progress)) return
    this.cache.delete(id); this.cache.set(id, { sequence, writtenAt: save ? timestamp : previous!.writtenAt, progress })
    if (this.cache.size > 1024) this.cache.delete(this.cache.keys().next().value!)
    this.events.publish(packet(id, trace.scriptId, trace.stepRunId, sequence, progress))
  }

  async list(accountId: string, scriptId: string): Promise<ScriptRunEvent[]> {
    const rows = await this.db.select({ snapshot: snapshots }).from(snapshots)
      .innerJoin(scripts, and(eq(scripts.id, snapshots.scriptId), eq(scripts.accountId, snapshots.accountId)))
      .where(and(eq(snapshots.accountId, accountId), eq(snapshots.scriptId, scriptId), isNull(scripts.deletedAt)))
      .orderBy(desc(snapshots.updatedAt), desc(snapshots.id)).limit(300)
    return rows.reverse().map(({ snapshot }) => packet(snapshot.id, scriptId, snapshot.stepRunId, snapshot.sequence, snapshot.progress))
  }
}

import { and,eq } from 'drizzle-orm'
import type { ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from '../../db/client'
import { scriptStageRuns } from '../../db/schema'
import { appLogger } from '../../lib/logger/logger'
import { materializeScriptCandidate,type ScriptCandidateMaterializer } from './candidate-materializer'
import { DrizzleScreenwritingRuntimeRepository } from './runtime.drizzle-repository'
import { DrizzleScreenwritingRepository } from './screenwriting.drizzle-repository'
import { ScriptDocumentsService } from './services/script-documents.service'
import { lockScriptDocumentWrites } from './document-write-lock'
import type { ScriptEventBus } from './screenwriting-event-bus'

export class DrizzleScriptCandidateMaterializer implements ScriptCandidateMaterializer {
  constructor(private readonly db: MinaDbClient, private readonly events?: ScriptEventBus) {}
  async materialize(input: Parameters<ScriptCandidateMaterializer['materialize']>[0]) {
    const notifications: ScriptRunEvent[] = []
    const buffer: ScriptEventBus = { publish: (event) => notifications.push(event), subscribe: () => () => {} }
    const result = await this.db.transaction(async (tx) => {
      const db = tx as unknown as MinaDbClient
      const [stage] = await tx.select().from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, input.accountId),
        eq(scriptStageRuns.scriptId, input.scriptId), eq(scriptStageRuns.stage, input.stage))).for('update')
      if (!stage || stage.generationRoundId !== input.roundId) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
      await lockScriptDocumentWrites(db, input.accountId, input.scriptId)
      return materializeScriptCandidate(input, { runtime: new DrizzleScreenwritingRuntimeRepository(db, true, buffer),
        documents: new ScriptDocumentsService(new DrizzleScreenwritingRepository(db, true)) })
    })
    for (const event of notifications) try { this.events?.publish(event) } catch { appLogger.warn({ eventId: event.id }, 'Candidate notification failed after commit') }
    return result
  }
}

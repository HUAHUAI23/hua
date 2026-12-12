import { createHash } from 'node:crypto'
import { and, asc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { ScriptGenerationTargetTaskSchema, type ScriptGenerationTargetTask } from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from '../../db/client'
import { scriptGenerationTargets as targets, scriptGenerationTargetChunks as chunks } from '../../db/schema'
import type { ScreenwritingValidationRuntimeRepository } from './validation-runtime.repository'

type TargetRow = typeof targets.$inferSelect
type Owner = { accountId: string; stageRunId: string; roundId: string }
const hashText = (text: string) => createHash('sha256').update(text).digest('hex')
const CHUNK_CHARACTERS = 32_768

/** Called inside the caller's stage-locked transaction. Bodies never enter the hot round JSON. */
export class DrizzleGenerationTargetStore {
  constructor(private readonly db: MinaDbClient) {}

  async rows(accountId: string, roundId: string) {
    return this.db.select().from(targets).where(and(eq(targets.accountId, accountId), eq(targets.roundId, roundId)))
      .orderBy(asc(targets.ordinal))
  }

  async hydrate(rows: TargetRow[]): Promise<ScriptGenerationTargetTask[]> {
    if (!rows.length) return []
    const accountId = rows[0]!.accountId
    if (rows.some(row => row.accountId !== accountId)) throw new Error('SCRIPT_GENERATION_TARGET_STALE')
    const parts = await this.db.select().from(chunks).where(and(eq(chunks.accountId, accountId), or(...rows.map(row => and(
      eq(chunks.taskId, row.bodySourceId ?? row.id), eq(chunks.bodyRevision, row.bodyRevision), lt(chunks.sequence, row.nextSequence))))))
      .orderBy(asc(chunks.taskId), asc(chunks.sequence))
    return rows.map(row => {
      const body = parts.filter(part => part.taskId === (row.bodySourceId ?? row.id) && part.bodyRevision === row.bodyRevision)
      if (body.some((part, index) => part.sequence !== index || hashText(part.content) !== part.contentHash)) throw new Error('SCRIPT_GENERATION_BODY_CORRUPT')
      const content = body.map(part => part.content).join('')
      if (content.length !== row.contentLength || hashText(content) !== row.contentHash) throw new Error('SCRIPT_GENERATION_BODY_CORRUPT')
      return ScriptGenerationTargetTaskSchema.parse({ ...row.metadata, content })
    })
  }

  async read(accountId: string, roundId: string): Promise<ScriptGenerationTargetTask[]> {
    return this.hydrate(await this.rows(accountId, roundId))
  }

  async importLegacy(owner: Owner, tasks: ScriptGenerationTargetTask[]) {
    const existing = await this.read(owner.accountId, owner.roundId)
    for (const [ordinal, task] of tasks.entries()) {
      const saved = existing.find(item => item.id === task.id)
      if (saved && JSON.stringify(saved) !== JSON.stringify(task)) throw new Error('SCRIPT_GENERATION_TARGET_MIGRATION_CONFLICT')
      if (!saved) await this.create(owner, task, ordinal)
    }
  }

  async reusable(accountId: string, roundIds: string[], task: ScriptGenerationTargetTask) {
    if (!roundIds.length) return undefined
    const rows = await this.db.select().from(targets).where(and(eq(targets.accountId, accountId), inArray(targets.roundId, roundIds),
      eq(targets.status, 'complete'), eq(targets.documentId, task.documentId), eq(targets.sectionId, task.sectionId), eq(targets.inputHash, task.inputHash)))
    const first = roundIds.map(roundId => rows.find(row => row.roundId === roundId)).find(row => row !== undefined)
    return first ? (await this.hydrate([first]))[0] : undefined
  }

  async create(owner: Owner, task: ScriptGenerationTargetTask, ordinal: number) {
    const parsed = ScriptGenerationTargetTaskSchema.parse(task)
    const { content, ...metadata } = parsed
    const [source] = task.reusedFromId ? await this.db.select().from(targets)
      .where(and(eq(targets.accountId, owner.accountId), eq(targets.id, task.reusedFromId), eq(targets.status, 'complete'))).for('key share') : []
    const reusable = source && source.contentLength === content.length && source.contentHash === hashText(content) ? source : undefined
    const parts = reusable ? [] : this.split(content)
    const bodyRevision = reusable?.bodyRevision ?? 0
    await this.db.insert(targets).values({ ...owner, id: task.id, stepRunId: task.stepRunId, ordinal,
      documentId: task.documentId, sectionId: task.sectionId, inputHash: task.inputHash, status: task.status, metadata,
      bodySourceId: reusable ? reusable.bodySourceId ?? reusable.id : null, bodyRevision,
      contentLength: content.length, contentHash: hashText(content), nextSequence: reusable?.nextSequence ?? parts.length })
    await this.append(owner, task.id, bodyRevision, 0, parts, parsed.createdAt)
    return parsed
  }

  private split(content: string): string[] {
    const parts: string[] = []
    for (let offset = 0; offset < content.length;) {
      let end = Math.min(content.length, offset + CHUNK_CHARACTERS)
      // UTF-16 offsets match the producer; PostgreSQL chunks must not split a Unicode pair.
      if (end < content.length && /[\uD800-\uDBFF]/.test(content[end - 1]!)) end--
      parts.push(content.slice(offset, end)); offset = end
    }
    return parts
  }

  private async append(owner: Owner, taskId: string, bodyRevision: number, next: number, parts: string[], timestamp: string) {
    if (!parts.length) return
    await this.db.insert(chunks).values(parts.map((content, index) => ({ taskId, accountId: owner.accountId,
      stageRunId: owner.stageRunId, bodyRevision, sequence: next + index, content, contentHash: hashText(content), createdAt: new Date(timestamp) })))
  }

  async save(input: Parameters<ScreenwritingValidationRuntimeRepository['saveTarget']>[0]) {
    const [row] = await this.db.select().from(targets).where(and(eq(targets.id, input.taskId), eq(targets.roundId, input.roundId),
      eq(targets.accountId, input.accountId), eq(targets.stageRunId, input.stageRunId), eq(targets.stepRunId, input.stepRunId)))
    const contentHash = hashText(input.content)
    if (row?.status === 'complete' && input.status === 'complete' && row.contentHash === contentHash && row.contentLength === input.content.length
      && (input.modelId === undefined || input.modelId === row.metadata.modelId)) return
    if (!row || row.status === 'complete') throw new Error('SCRIPT_GENERATION_TARGET_STALE')
    const updated = ScriptGenerationTargetTaskSchema.parse({ ...row.metadata, content: input.content, status: input.status, updatedAt: input.timestamp,
      ...(input.modelId ? { modelId: input.modelId } : {}), ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.errorDetails && Object.keys(input.errorDetails).length ? { errorDetails: input.errorDetails } : {}) })
    const { content: _content, ...metadata } = updated
    // Borrowed bodies are immutable. A changed borrower must materialize its own
    // revision, including the prefix; otherwise hydrate would read the old source.
    const unchangedBody = contentHash === row.contentHash && input.content.length === row.contentLength
    const appendOnly = (!row.bodySourceId || unchangedBody) && input.content.length >= row.contentLength
      && hashText(input.content.slice(0, row.contentLength)) === row.contentHash
    const bodyRevision = row.bodyRevision + (appendOnly ? 0 : 1), next = appendOnly ? row.nextSequence : 0
    // Retain older immutable revisions until GC: a reader may still hold their metadata.
    const parts = this.split(appendOnly ? input.content.slice(row.contentLength) : input.content)
    await this.append(input, row.id, bodyRevision, next, parts, input.timestamp)
    if (!appendOnly && !row.bodySourceId) await this.db.update(chunks).set({ retiredAt: new Date(input.timestamp) })
      .where(and(eq(chunks.taskId, row.id), eq(chunks.accountId, input.accountId), eq(chunks.bodyRevision, row.bodyRevision), isNull(chunks.retiredAt)))
    // Retrying an acknowledged save does not create another chunk or touch another target.
    if (contentHash === row.contentHash && JSON.stringify({ ...metadata, updatedAt: '' }) === JSON.stringify({ ...row.metadata, updatedAt: '' })) return
    await this.db.update(targets).set({ metadata, status: input.status, contentLength: input.content.length,
      contentHash, bodySourceId: appendOnly ? row.bodySourceId : null,
      bodyRevision, nextSequence: next + parts.length }).where(eq(targets.id, row.id))
  }

  /** Proposals own a round's generated bodies once they exist. Drops this
   * round's own chunks unless another target still borrows them; failed rounds
   * never reach here, so retry reuse keeps its sources. */
  async releaseBodies(accountId: string, roundId: string) {
    const rows = await this.rows(accountId, roundId)
    if (!rows.length) return
    const borrowed = new Set((await this.db.select({ source: targets.bodySourceId }).from(targets)
      .where(and(eq(targets.accountId, accountId), inArray(targets.bodySourceId, rows.map(row => row.id))))).map(row => row.source))
    const released = rows.filter(row => !borrowed.has(row.id) && (row.contentLength > 0 || row.bodySourceId))
    if (!released.length) return
    const owned = released.filter(row => !row.bodySourceId).map(row => row.id)
    if (owned.length) await this.db.delete(chunks).where(and(eq(chunks.accountId, accountId), inArray(chunks.taskId, owned)))
    await this.db.update(targets).set({ bodySourceId: null, bodyRevision: sql`${targets.bodyRevision} + 1`, contentLength: 0,
      contentHash: hashText(''), nextSequence: 0 }).where(and(eq(targets.accountId, accountId), inArray(targets.id, released.map(row => row.id))))
  }

  async cancelRunning(accountId: string, roundId: string, timestamp: string) {
    await this.db.update(targets).set({ status: 'failed', metadata: sql`${targets.metadata} || ${JSON.stringify({
      status: 'failed', errorCode: 'SCRIPT_STEP_CANCELLED', updatedAt: timestamp, errorDetails: { requestOutcome: 'unknown' },
    })}::text::jsonb` }).where(and(eq(targets.accountId, accountId), eq(targets.roundId, roundId), eq(targets.status, 'running')))
  }
}

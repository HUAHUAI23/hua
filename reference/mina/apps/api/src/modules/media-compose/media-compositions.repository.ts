import type { CompositionTimeline, MediaComposition, MediaCompositionStatus } from '@mina/contracts/modules/media/composition'
import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { mediaCompositions } from '../../db/schema'

type Row = typeof mediaCompositions.$inferSelect

export interface CompositionRecord extends MediaComposition {
  accountId: string
  workflowId?: string
  createdByUserId?: string
  attemptCount: number
}

const fromRow = (row: Row): CompositionRecord => ({
  id: row.id, accountId: row.accountId, ownerRef: row.ownerRef, status: row.status, timeline: row.timeline, attemptCount: row.attemptCount,
  ...(row.workflowId ? { workflowId: row.workflowId } : {}), ...(row.createdByUserId ? { createdByUserId: row.createdByUserId } : {}),
  ...(row.method ? { method: row.method } : {}), ...(row.outputMediaObjectId ? { outputMediaObjectId: row.outputMediaObjectId } : {}),
  ...(row.durationMs !== null ? { durationMs: row.durationMs } : {}), ...(row.errorCode ? { errorCode: row.errorCode } : {}),
  createdAt: row.createdAt.toISOString(), ...(row.finishedAt ? { finishedAt: row.finishedAt.toISOString() } : {}),
})

/** An attempt whose worker stopped renewing its lease: its process exited, was killed, or stalled. */
export const WORKER_LOST = 'MEDIA_COMPOSITION_WORKER_LOST'
const DEBUG_LIMIT = 2_000

export interface ClaimOutcome {
  /** The composition this worker now runs. */
  claimed?: CompositionRecord
  /** A composition that ran out of attempts while being claimed. */
  failed?: CompositionRecord
  /** The claimed or failed composition was taken from a worker that was lost. */
  lostAttempt?: number
}

export interface MediaCompositionsRepository {
  insert?(input: Parameters<MediaCompositionsRepository['create']>[0], tx: MinaDbTransaction): Promise<{ record: CompositionRecord; created: boolean }>
  create(input: { id: string; accountId: string; userId?: string; ownerRef: string; workflowId?: string; clientRequestId?: string; timeline: CompositionTimeline }): Promise<{ record: CompositionRecord; created: boolean }>
  find(accountId: string, id: string): Promise<CompositionRecord | undefined>
  findByClientRequestId(accountId: string, clientRequestId: string): Promise<CompositionRecord | undefined>
  findById(id: string): Promise<CompositionRecord | undefined>
  listForOwner(accountId: string, ownerRef: string, limit: number): Promise<CompositionRecord[]>
  /** Takes the oldest composition that is queued, or running under a lease that ran out. */
  claim(input: { now: Date; leaseMs: number; maxAttempts: number }): Promise<ClaimOutcome>
  /** Extends the lease of an attempt that still owns its composition; false when it no longer does (cancelled, taken over). */
  renew(id: string, attempt: number, leaseUntil: Date): Promise<boolean>
  /** Ends a composition this attempt still owns. The debug line is added to those of earlier attempts. */
  finish(id: string, attempt: number, input: { status: Exclude<MediaCompositionStatus, 'queued' | 'running'>; method?: 'copy' | 'encode'; outputMediaObjectId?: string; durationMs?: number; errorCode?: string; errorDebugMessage?: string }): Promise<CompositionRecord | undefined>
  /** Puts a composition back in the queue after a failure worth another attempt; false when this attempt no longer owns it. */
  requeue(id: string, attempt: number, debugLine: string): Promise<boolean>
  cancel(accountId: string, id: string): Promise<CompositionRecord | undefined>
}

/** Serialize publication and delivery of an owner's latest export, including a concurrent first export. */
export const lockCompositionOwner = async (tx: MinaDbTransaction, accountId: string, ownerRef: string) => {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${accountId}), hashtext(${'composition:' + ownerRef}))`)
}

export class DrizzleMediaCompositionsRepository implements MediaCompositionsRepository {
  constructor(private readonly db: MinaDbClient) {}

  async create(input: Parameters<MediaCompositionsRepository['create']>[0]): Promise<{ record: CompositionRecord; created: boolean }> {
    return this.db.transaction(async tx => {
      await lockCompositionOwner(tx, input.accountId, input.ownerRef)
      return this.insert(input, tx)
    })
  }

  async insert(input: Parameters<MediaCompositionsRepository['create']>[0], tx: MinaDbTransaction) {
    const [row] = await tx.insert(mediaCompositions).values({
      id: input.id, accountId: input.accountId, createdByUserId: input.userId ?? null, ownerRef: input.ownerRef, workflowId: input.workflowId ?? null,
      clientRequestId: input.clientRequestId ?? null, timeline: input.timeline,
    }).onConflictDoNothing().returning()
    if (row) return { record: fromRow(row), created: true }
    const [existing] = input.clientRequestId ? await tx.select().from(mediaCompositions)
      .where(and(eq(mediaCompositions.accountId, input.accountId), eq(mediaCompositions.clientRequestId, input.clientRequestId))).limit(1) : []
    if (!existing) throw new Error('Failed to create the composition.')
    return { record: fromRow(existing), created: false }
  }

  async find(accountId: string, id: string): Promise<CompositionRecord | undefined> {
    const [row] = await this.db.select().from(mediaCompositions).where(and(eq(mediaCompositions.id, id), eq(mediaCompositions.accountId, accountId))).limit(1)
    return row ? fromRow(row) : undefined
  }

  async findByClientRequestId(accountId: string, clientRequestId: string): Promise<CompositionRecord | undefined> {
    const [row] = await this.db.select().from(mediaCompositions)
      .where(and(eq(mediaCompositions.accountId, accountId), eq(mediaCompositions.clientRequestId, clientRequestId))).limit(1)
    return row ? fromRow(row) : undefined
  }

  async findById(id: string): Promise<CompositionRecord | undefined> {
    const [row] = await this.db.select().from(mediaCompositions).where(eq(mediaCompositions.id, id)).limit(1)
    return row ? fromRow(row) : undefined
  }

  async listForOwner(accountId: string, ownerRef: string, limit: number): Promise<CompositionRecord[]> {
    const rows = await this.db.select().from(mediaCompositions)
      .where(and(eq(mediaCompositions.accountId, accountId), eq(mediaCompositions.ownerRef, ownerRef))).orderBy(desc(mediaCompositions.createdAt), desc(mediaCompositions.id)).limit(limit)
    return rows.map(fromRow)
  }

  async claim(input: { now: Date; leaseMs: number; maxAttempts: number }): Promise<ClaimOutcome> {
    return this.db.transaction(async tx => {
      const [candidate] = await tx.select().from(mediaCompositions)
        .where(or(eq(mediaCompositions.status, 'queued' as const),
          and(eq(mediaCompositions.status, 'running' as const), or(isNull(mediaCompositions.leaseUntil), lt(mediaCompositions.leaseUntil, input.now)))))
        .orderBy(asc(mediaCompositions.createdAt)).limit(1).for('update', { skipLocked: true })
      if (!candidate) return {}
      const lostAttempt = candidate.status === 'running' ? candidate.attemptCount : undefined
      const lost = lostAttempt !== undefined
        ? { errorDebugMessage: appendLine(`[${WORKER_LOST}] attempt ${lostAttempt} stopped renewing its lease (its process exited, was killed, or stalled).`) } : {}
      if (candidate.attemptCount >= input.maxAttempts) {
        const [row] = await tx.update(mediaCompositions).set({
          status: 'failed', errorCode: lostAttempt !== undefined ? WORKER_LOST : 'MEDIA_COMPOSITION_FAILED', finishedAt: input.now, leaseUntil: null, updatedAt: input.now, ...lost,
        }).where(eq(mediaCompositions.id, candidate.id)).returning()
        return { ...(row ? { failed: fromRow(row) } : {}), ...(lostAttempt !== undefined ? { lostAttempt } : {}) }
      }
      const [row] = await tx.update(mediaCompositions).set({
        status: 'running', attemptCount: candidate.attemptCount + 1, leaseUntil: new Date(input.now.getTime() + input.leaseMs), updatedAt: input.now, ...lost,
      }).where(eq(mediaCompositions.id, candidate.id)).returning()
      return { ...(row ? { claimed: fromRow(row) } : {}), ...(lostAttempt !== undefined ? { lostAttempt } : {}) }
    })
  }

  async renew(id: string, attempt: number, leaseUntil: Date): Promise<boolean> {
    const rows = await this.db.update(mediaCompositions).set({ leaseUntil, updatedAt: new Date() })
      .where(and(eq(mediaCompositions.id, id), eq(mediaCompositions.status, 'running' as const), eq(mediaCompositions.attemptCount, attempt)))
      .returning({ id: mediaCompositions.id })
    return rows.length > 0
  }

  async finish(id: string, attempt: number, input: Parameters<MediaCompositionsRepository['finish']>[2]): Promise<CompositionRecord | undefined> {
    const now = new Date()
    const [row] = await this.db.update(mediaCompositions).set({
      status: input.status, method: input.method ?? null, outputMediaObjectId: input.outputMediaObjectId ?? null, durationMs: input.durationMs ?? null,
      errorCode: input.errorCode ?? null, ...(input.errorDebugMessage ? { errorDebugMessage: appendLine(input.errorDebugMessage) } : {}),
      leaseUntil: null, finishedAt: now, updatedAt: now,
    }).where(and(eq(mediaCompositions.id, id), eq(mediaCompositions.status, 'running' as const), eq(mediaCompositions.attemptCount, attempt))).returning()
    return row ? fromRow(row) : undefined
  }

  async requeue(id: string, attempt: number, debugLine: string): Promise<boolean> {
    const rows = await this.db.update(mediaCompositions).set({ status: 'queued', leaseUntil: null, errorDebugMessage: appendLine(debugLine), updatedAt: new Date() })
      .where(and(eq(mediaCompositions.id, id), eq(mediaCompositions.status, 'running' as const), eq(mediaCompositions.attemptCount, attempt)))
      .returning({ id: mediaCompositions.id })
    return rows.length > 0
  }

  async cancel(accountId: string, id: string): Promise<CompositionRecord | undefined> {
    const now = new Date()
    const [row] = await this.db.update(mediaCompositions).set({ status: 'cancelled', leaseUntil: null, finishedAt: now, updatedAt: now })
      .where(and(eq(mediaCompositions.id, id), eq(mediaCompositions.accountId, accountId), inArray(mediaCompositions.status, ['queued', 'running']))).returning()
    return row ? fromRow(row) : undefined
  }
}

/** One more line under the earlier attempts' lines, keeping the newest when the column is full. */
const appendLine = (line: string) =>
  sql`right(coalesce(${mediaCompositions.errorDebugMessage} || chr(10), '') || ${line.slice(0, DEBUG_LIMIT)}::text, ${DEBUG_LIMIT}::int)`

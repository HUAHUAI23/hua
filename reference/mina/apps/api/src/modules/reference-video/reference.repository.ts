import { and, desc, eq, sql } from 'drizzle-orm'
import {
  EpisodeReferenceSchema, ReferenceBreakdownSchema,
  type EpisodeReference, type ReferenceBreakdown, type ReferenceCastUse, type ReferenceFocus,
} from '@mina/contracts/modules/reference-video'

import type { MinaDbClient } from '../../db/client'
import { episodeReferences } from '../../db/schema'
import type { ReferenceCut } from './segments'

/** A measured piece: its sheet of stills and when each still was taken (absent on pieces measured before stills followed length). */
export interface StoredCut extends ReferenceCut { sheetMediaId?: string; soundShare?: number; frameTimes?: number[]; /** No sheet could be made; measured once, not again on every run. */ sheetFailed?: boolean }

/** What one segment or batch of the analysis produced, kept so a failed one is read again alone. */
export interface SegmentResult {
  status: 'succeeded' | 'failed'
  method: 'video' | 'frames'
  shots: unknown[]
  cast: unknown[]
  overlays?: unknown[]
  notes?: string
  error?: string
  attempts: number
}

export interface ReferenceRecord extends EpisodeReference {
  accountId: string
  cuts: StoredCut[]
  segments: Record<string, SegmentResult>
  clips: Record<string, string>
  analysisRunId?: string
}

type Row = typeof episodeReferences.$inferSelect

const toRecord = (row: Row): ReferenceRecord => {
  const breakdown = row.breakdown ? ReferenceBreakdownSchema.safeParse(row.breakdown) : undefined
  const view = EpisodeReferenceSchema.parse({
    id: row.id, projectId: row.projectId, episodeId: row.episodeId, sourceMediaObjectId: row.sourceMediaObjectId, sourceName: row.sourceName,
    status: row.status, ...(row.method ? { method: row.method } : {}), ...(row.model ? { model: row.model } : {}),
    ...(row.probe ? { probe: row.probe } : {}), version: row.version, focus: row.focus, castMapping: row.castMapping,
    allowMediaReference: row.allowMediaReference, ...(breakdown?.success ? { breakdown: breakdown.data } : {}),
    overviewSheetIds: row.overviewSheetIds, ...(row.progress ? { progress: row.progress } : {}), ...(row.error ? { error: row.error } : {}),
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
  })
  return { ...view, accountId: row.accountId, cuts: row.cuts as StoredCut[], segments: row.segments as Record<string, SegmentResult>,
    clips: row.clips, ...(row.analysisRunId ? { analysisRunId: row.analysisRunId } : {}) }
}

/** The view sent to people and panels: no working state. */
export const publicReference = (record: ReferenceRecord): EpisodeReference => {
  const { accountId: _account, cuts: _cuts, segments: _segments, clips: _clips, analysisRunId: _run, ...view } = record
  return view
}

export class ReferenceRepository {
  constructor(private readonly db: MinaDbClient) {}

  async create(input: { id: string; accountId: string; projectId: string; episodeId: string; createdByUserId?: string; sourceMediaObjectId: string; sourceName: string; focus: ReferenceFocus[] }): Promise<ReferenceRecord> {
    const [row] = await this.db.insert(episodeReferences).values({
      id: input.id, accountId: input.accountId, projectId: input.projectId, episodeId: input.episodeId,
      ...(input.createdByUserId ? { createdByUserId: input.createdByUserId } : {}),
      sourceMediaObjectId: input.sourceMediaObjectId, sourceName: input.sourceName, focus: input.focus,
    }).returning()
    return toRecord(row!)
  }

  async find(accountId: string, id: string): Promise<ReferenceRecord | undefined> {
    const [row] = await this.db.select().from(episodeReferences).where(and(eq(episodeReferences.accountId, accountId), eq(episodeReferences.id, id))).limit(1)
    return row ? toRecord(row) : undefined
  }

  /** The episode's references, newest first. */
  async listForEpisode(accountId: string, episodeId: string, limit = 20): Promise<ReferenceRecord[]> {
    const rows = await this.db.select().from(episodeReferences)
      .where(and(eq(episodeReferences.accountId, accountId), eq(episodeReferences.episodeId, episodeId)))
      .orderBy(desc(episodeReferences.createdAt)).limit(limit)
    return rows.map(toRecord)
  }

  /** The project's references, newest first: a style is project-wide, so it reads the project's newest. */
  async listForProject(accountId: string, projectId: string, limit = 20): Promise<ReferenceRecord[]> {
    const rows = await this.db.select().from(episodeReferences)
      .where(and(eq(episodeReferences.accountId, accountId), eq(episodeReferences.projectId, projectId)))
      .orderBy(desc(episodeReferences.createdAt)).limit(limit)
    return rows.map(toRecord)
  }

  async update(accountId: string, id: string, patch: Partial<{
    status: 'analyzing' | 'ready' | 'failed'; method: 'video' | 'frames' | 'mixed' | null; model: string | null
    probe: Record<string, unknown>; cuts: StoredCut[]; overviewSheetIds: string[]; segments: Record<string, SegmentResult>
    progress: { done: number; total: number; stage: string } | null; analysisRunId: string | null; error: string | null
  }>): Promise<ReferenceRecord | undefined> {
    const [row] = await this.db.update(episodeReferences).set({ ...patch, updatedAt: new Date() } as Partial<Row>)
      .where(and(eq(episodeReferences.accountId, accountId), eq(episodeReferences.id, id))).returning()
    return row ? toRecord(row) : undefined
  }

  /** Writes one segment's result without racing the others written in parallel. */
  async saveSegment(accountId: string, id: string, key: string, result: SegmentResult, progress?: { done: number; total: number; stage: string }): Promise<void> {
    await this.db.update(episodeReferences).set({
      segments: sql`${episodeReferences.segments} || jsonb_build_object(${key}::text, ${JSON.stringify(result)}::text::jsonb)`,
      ...(progress ? { progress } : {}), updatedAt: new Date(),
    }).where(and(eq(episodeReferences.accountId, accountId), eq(episodeReferences.id, id)))
  }

  /** A new version of the breakdown; refused (undefined) when `expectedVersion` is no longer current. */
  async saveBreakdown(accountId: string, id: string, breakdown: ReferenceBreakdown, expectedVersion?: number, extra: Partial<{ status: 'ready'; method: 'video' | 'frames' | 'mixed'; model: string | null; progress: null; error: null }> = {}): Promise<ReferenceRecord | undefined> {
    const [row] = await this.db.update(episodeReferences).set({
      breakdown: breakdown as unknown as Record<string, unknown>, version: sql`${episodeReferences.version} + 1`, ...extra, updatedAt: new Date(),
    } as unknown as Partial<Row>).where(and(eq(episodeReferences.accountId, accountId), eq(episodeReferences.id, id),
      ...(expectedVersion !== undefined ? [eq(episodeReferences.version, expectedVersion)] : []))).returning()
    return row ? toRecord(row) : undefined
  }

  async setUse(accountId: string, id: string, use: { focus?: ReferenceFocus[] | undefined; castMapping?: ReferenceCastUse[] | undefined; allowMediaReference?: boolean | undefined }): Promise<ReferenceRecord | undefined> {
    const [row] = await this.db.update(episodeReferences).set({
      ...(use.focus ? { focus: use.focus } : {}), ...(use.castMapping ? { castMapping: use.castMapping } : {}),
      ...(use.allowMediaReference !== undefined ? { allowMediaReference: use.allowMediaReference } : {}), updatedAt: new Date(),
    }).where(and(eq(episodeReferences.accountId, accountId), eq(episodeReferences.id, id))).returning()
    return row ? toRecord(row) : undefined
  }

  /** Records a cut clip; a clip cut concurrently by another run wins only if it was first. */
  async saveClip(accountId: string, id: string, key: string, mediaObjectId: string): Promise<string> {
    const [row] = await this.db.update(episodeReferences).set({
      clips: sql`jsonb_build_object(${key}::text, ${mediaObjectId}::text) || ${episodeReferences.clips}`,
    }).where(and(eq(episodeReferences.accountId, accountId), eq(episodeReferences.id, id))).returning({ clips: episodeReferences.clips })
    return row?.clips[key] ?? mediaObjectId
  }

  async delete(accountId: string, id: string): Promise<ReferenceRecord | undefined> {
    const [row] = await this.db.delete(episodeReferences).where(and(eq(episodeReferences.accountId, accountId), eq(episodeReferences.id, id))).returning()
    return row ? toRecord(row) : undefined
  }
}

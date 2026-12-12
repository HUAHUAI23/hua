import type { StudioOperationRecord } from './studio-operation-record'
import { and, asc, count, desc, eq, inArray, isNull, lt, max, or, sql, gt, lte } from 'drizzle-orm'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import type {
  Episode,
  EpisodeWithFacts,
} from '@mina/contracts/modules/series/episode'
import { mergeEpisodeAssetUsages, type EpisodeAssetLink, type EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'
import type {
  StoryDocument,
  StoryDocumentProposalDecision,
  StoryDocumentRevision,
  StoryDocumentType,
  StoryDocumentVersion,
} from '@mina/contracts/modules/series/story-document'

import { SupersededAssistantRunError } from '../chat/superseded-assistant-run'
import type { StudioWriteScope } from './series.repository'
import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import {
  chatAssistantRuns,
  studioOperations,
  workflows,
  projectWorkflows,
  episodeAssets,
  episodes,
  scriptBatches,
  storyDocumentProposals,
  storyDocumentRevisions,
  storyDocuments,
} from '../../db/schema'
import {
  episodeAssetLinkFromRow,
  episodeFromRow,
  episodeWithFactsFromRow,
  scriptBatchRecordFromRow,
  storyDocumentFromRow,
  storyDocumentProposalFromRow,
  storyDocumentRevisionFromRow,
  storyDocumentVersionFromCurrentRow,
  storyDocumentVersionFromRevisionRow,
} from './series-mappers'
import type {
  ApplyStoryDocumentProposalRecordResult,
  CreateStoryDocumentProposalRecordInput,
  CreateEpisodeRecordInput,
  CreateScriptBatchRecordInput,
  CreateStoryDocumentRecordInput,
  ListStoryDocumentRevisionsRecordInput,
  ListStoryDocumentsRecordInput,
  ReplaceStoryDocumentContentInput,
  ReplaceStoryDocumentContentResult,
  ScriptBatchRecord,
  SeriesRepository,
  StoryDocumentProposalRecord,
  UpdateEpisodeRecordInput,
  UpsertEpisodeAssetLinksInput,
} from './series.repository'
import { storyDocumentContentHash } from './document-content-hash'
import type { StoryboardVideoSync } from '@mina/contracts/modules/series/storyboard-video-sync'
import { persistStoryboardCanvas } from './storyboard-canvas-persistence'

const toDate = (value: string): Date => new Date(value)

export class DrizzleSeriesRepository implements SeriesRepository {
  constructor(private readonly db: MinaDbClient | MinaDbTransaction, private readonly scoped = false) {}

  async withStudioWrite<T>(scope: StudioWriteScope, work: (series: SeriesRepository) => Promise<T>): Promise<T> {
    if (this.scoped) return work(this)
    return this.db.transaction(async (tx) => {
      if (scope.projectId) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${scope.accountId}), hashtext(${'studio:' + scope.projectId}))`)
      if (scope.ownership) {
        const [run] = await tx.select({ id: chatAssistantRuns.id }).from(chatAssistantRuns).where(and(
          eq(chatAssistantRuns.id, scope.ownership.runId), eq(chatAssistantRuns.accountId, scope.accountId),
          eq(chatAssistantRuns.attemptCount, scope.ownership.attempt), eq(chatAssistantRuns.status, 'running'),
          or(isNull(chatAssistantRuns.deadlineAt), gt(chatAssistantRuns.deadlineAt, new Date())),
        )).for('share')
        if (!run) throw new SupersededAssistantRunError(scope.ownership.runId)
      }
      const result = await work(new DrizzleSeriesRepository(tx, true))
      if (scope.ownership) {
        const [active] = await tx.select({ id: chatAssistantRuns.id }).from(chatAssistantRuns).where(and(
          eq(chatAssistantRuns.id, scope.ownership.runId), eq(chatAssistantRuns.accountId, scope.accountId),
          eq(chatAssistantRuns.attemptCount, scope.ownership.attempt), eq(chatAssistantRuns.status, 'running'),
          or(isNull(chatAssistantRuns.deadlineAt), gt(chatAssistantRuns.deadlineAt, new Date())),
        ))
        if (!active) throw new SupersededAssistantRunError(scope.ownership.runId)
      }
      return result
    })
  }

  async listStudioOperations(accountId: string, projectId: string): Promise<StudioOperationRecord[]> {
    const rows = await this.db.select().from(studioOperations).where(and(eq(studioOperations.accountId, accountId), eq(studioOperations.projectId, projectId)))
      .orderBy(desc(studioOperations.createdAt)).limit(100)
    return rows.map(row => row.payload)
  }
  async findStudioOperation(accountId: string, id: string): Promise<StudioOperationRecord | undefined> {
    const [row] = await this.db.select().from(studioOperations).where(and(eq(studioOperations.accountId, accountId), eq(studioOperations.id, id)))
    return row?.payload
  }
  async listRunnableStudioOperations(timestamp: string): Promise<StudioOperationRecord[]> {
    const rows = await this.db.select().from(studioOperations).where(and(
      or(inArray(studioOperations.state, ['queued', 'running']), and(eq(studioOperations.state, 'cancelled'), sql`${studioOperations.payload}->>'cancellationPending' = 'true'`), and(eq(studioOperations.state, 'paused'),
        sql`exists (select 1 from jsonb_array_elements(${studioOperations.payload}->'items') item where item->>'state' = 'running' or (item->>'state' = 'queued' and item->>'phase' = 'breakdown'))`)),
      or(isNull(studioOperations.leaseUntil), lte(studioOperations.leaseUntil, toDate(timestamp))),
    )).orderBy(asc(studioOperations.updatedAt)).limit(24)
    return rows.map(row => row.payload)
  }
  async saveStudioOperation(record: StudioOperationRecord, expectedRevision?: number): Promise<boolean> {
    const values = { id: record.id, accountId: record.accountId, projectId: record.projectId, state: record.state,
      revision: record.revision, leaseUntil: record.leaseUntil ? toDate(record.leaseUntil) : null, payload: record,
      createdAt: toDate(record.createdAt), updatedAt: toDate(record.updatedAt) }
    const rows = expectedRevision === undefined
      ? await this.db.insert(studioOperations).values(values).onConflictDoNothing().returning({ id: studioOperations.id })
      : await this.db.update(studioOperations).set(values).where(and(eq(studioOperations.id, record.id),
          eq(studioOperations.accountId, record.accountId), eq(studioOperations.revision, expectedRevision))).returning({ id: studioOperations.id })
    return rows.length > 0
  }
  async renumberEpisode(accountId: string, episodeId: string, episodeNumber: number, timestamp: string, renameCanvas = true): Promise<void> {
    const [episode] = await this.db.update(episodes).set({ episodeNumber, updatedAt: toDate(timestamp) })
      .where(and(eq(episodes.id, episodeId), eq(episodes.accountId, accountId), isNull(episodes.deletedAt))).returning()
    if (episode && renameCanvas) await this.db.update(workflows).set({ name: `E${episodeNumber} · ${episode.title}`.slice(0, 120), updatedAt: toDate(timestamp) })
      .where(and(eq(workflows.id, episode.workflowId), eq(workflows.accountId, accountId)))
  }

  // ------------------------------------------------------------------
  // Episodes
  // ------------------------------------------------------------------

  async createEpisode(input: CreateEpisodeRecordInput): Promise<Episode> {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.insert(episodes).values({
      accountId: input.accountId,
      createdAt: timestamp,
      createdByUserId: input.createdByUserId ?? null,
      deletedAt: null,
      durationTargetSeconds: input.durationTargetSeconds ?? null,
      episodeNumber: input.episodeNumber,
      id: input.id,
      projectId: input.projectId,
      scriptBatchId: input.scriptBatchId ?? null,
      synopsis: input.synopsis ?? null,
      title: input.title,
      updatedAt: timestamp,
      workflowId: input.workflowId,
    }).returning()
    if (!row) {
      throw new Error('Episode was not persisted.')
    }
    if (input.scriptBatchId) {
      // Membership commits with the episode. Adding it through another connection
      // can wait on this transaction's project foreign-key lock between episodes.
      await this.db.insert(projectWorkflows).values({ projectId: input.projectId, workflowId: input.workflowId,
        sortOrder: input.episodeNumber, createdAt: timestamp, updatedAt: timestamp }).onConflictDoNothing()
    }
    return episodeFromRow(row)
  }

  async countRetiredEpisodes(accountId: string, projectId: string, episodeNumber: number): Promise<number> {
    const [row] = await this.db.select({ value: count() }).from(episodes).where(and(
      eq(episodes.accountId, accountId), eq(episodes.projectId, projectId), eq(episodes.episodeNumber, episodeNumber),
      sql`${episodes.deletedAt} is not null`,
    ))
    return Number(row?.value ?? 0)
  }

  // ------------------------------------------------------------------
  // Script batches
  // ------------------------------------------------------------------

  async createScriptBatch(input: CreateScriptBatchRecordInput): Promise<ScriptBatchRecord> {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.insert(scriptBatches).values({
      accountId: input.accountId,
      batchIndex: input.batchIndex,
      createdAt: timestamp,
      deletedAt: null,
      endEpisodeNumber: null,
      id: input.id,
      importNote: input.importNote ?? null,
      importSource: input.importSource ?? null,
      importSnapshot: input.importSnapshot ?? null,
      label: input.label,
      lockedAt: null,
      outline: [],
      projectId: input.projectId,
      startEpisodeNumber: input.startEpisodeNumber,
      status: 'draft',
      summary: null,
      updatedAt: timestamp,
    }).returning()
    if (!row) {
      throw new Error('Script batch was not persisted.')
    }
    return scriptBatchRecordFromRow(row)
  }

  async findScriptBatch(accountId: string, batchId: string): Promise<ScriptBatchRecord | undefined> {
    const [row] = await this.db.select().from(scriptBatches).where(and(
      eq(scriptBatches.id, batchId),
      eq(scriptBatches.accountId, accountId),
      isNull(scriptBatches.deletedAt),
    )).limit(1)
    return row ? scriptBatchRecordFromRow(row) : undefined
  }

  async listScriptBatches(accountId: string, projectId: string): Promise<ScriptBatchRecord[]> {
    const rows = await this.db.select().from(scriptBatches).where(and(
      eq(scriptBatches.accountId, accountId),
      eq(scriptBatches.projectId, projectId),
      isNull(scriptBatches.deletedAt),
    )).orderBy(asc(scriptBatches.batchIndex))
    return rows.map(scriptBatchRecordFromRow)
  }

  async maxScriptBatchIndex(accountId: string, projectId: string): Promise<number> {
    const [row] = await this.db.select({ value: max(scriptBatches.batchIndex) }).from(scriptBatches).where(and(
      eq(scriptBatches.accountId, accountId),
      eq(scriptBatches.projectId, projectId),
      isNull(scriptBatches.deletedAt),
    ))
    return row?.value ?? 0
  }

  async updateScriptBatch(input: {
    accountId: string
    batchId: string
    analysisVersion?: number | null
    startEpisodeNumber?: number
    endEpisodeNumber?: number
    lockedAt?: string
    outline?: ScriptBatchRecord['outline']
    status?: ScriptBatchRecord['status']
    summary?: ScriptBatchRecord['summary'] | null
    timestamp: string
  }): Promise<ScriptBatchRecord | undefined> {
    const [row] = await this.db.update(scriptBatches).set({
      ...(input.analysisVersion !== undefined ? { analysisVersion: input.analysisVersion } : {}),
      ...(input.startEpisodeNumber !== undefined ? { startEpisodeNumber: input.startEpisodeNumber } : {}),
      ...(input.endEpisodeNumber !== undefined ? { endEpisodeNumber: input.endEpisodeNumber } : {}),
      ...(input.lockedAt !== undefined ? { lockedAt: toDate(input.lockedAt) } : {}),
      ...(input.outline !== undefined ? { outline: input.outline } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      updatedAt: toDate(input.timestamp),
    }).where(and(
      eq(scriptBatches.id, input.batchId),
      eq(scriptBatches.accountId, input.accountId),
      isNull(scriptBatches.deletedAt),
    )).returning()
    return row ? scriptBatchRecordFromRow(row) : undefined
  }

  async softDeleteScriptBatchesByProject(accountId: string, projectId: string, timestamp: string): Promise<void> {
    const deletedAt = toDate(timestamp)
    await this.db.transaction(async (tx) => {
      await tx.update(scriptBatches).set({ deletedAt, updatedAt: deletedAt }).where(and(
        eq(scriptBatches.accountId, accountId),
        eq(scriptBatches.projectId, projectId),
        isNull(scriptBatches.deletedAt),
      ))
      await tx.update(storyDocuments).set({ deletedAt, updatedAt: deletedAt }).where(and(
        eq(storyDocuments.accountId, accountId),
        eq(storyDocuments.scopeType, 'project'),
        eq(storyDocuments.scopeId, projectId),
        inArray(storyDocuments.docType, ['master_script', 'script_batch']),
        isNull(storyDocuments.deletedAt),
      ))
    })
  }

  async listEpisodeWorkflowIds(accountId: string, workflowIds: string[]): Promise<string[]> {
    if (workflowIds.length === 0) {
      return []
    }
    const rows = await this.db.select({ workflowId: episodes.workflowId }).from(episodes).where(and(
      eq(episodes.accountId, accountId),
      inArray(episodes.workflowId, workflowIds),
      isNull(episodes.deletedAt),
    ))
    return rows.map((row) => row.workflowId)
  }

  /**
   * Projects being worked as a series. Episodes are the obvious mark,
   * but a project earns the studio the moment it has a script batch —
   * including the draft interval before its master projection exists.
   */
  async listSeriesProjectIds(accountId: string, projectIds: string[]): Promise<string[]> {
    if (projectIds.length === 0) {
      return []
    }
    const [episodeRows, scriptRows, batchRows] = await Promise.all([
      this.db.selectDistinct({ projectId: episodes.projectId }).from(episodes).where(and(
        eq(episodes.accountId, accountId),
        inArray(episodes.projectId, projectIds),
        isNull(episodes.deletedAt),
      )),
      this.db.selectDistinct({ projectId: storyDocuments.scopeId }).from(storyDocuments).where(and(
        eq(storyDocuments.accountId, accountId),
        eq(storyDocuments.scopeType, 'project'),
        eq(storyDocuments.docType, 'master_script'),
        inArray(storyDocuments.scopeId, projectIds),
        isNull(storyDocuments.deletedAt),
      )),
      this.db.selectDistinct({ projectId: scriptBatches.projectId }).from(scriptBatches).where(and(
        eq(scriptBatches.accountId, accountId),
        inArray(scriptBatches.projectId, projectIds),
        isNull(scriptBatches.deletedAt),
      )),
    ])
    return [...new Set([
      ...episodeRows.map((row) => row.projectId),
      ...scriptRows.map((row) => row.projectId),
      ...batchRows.map((row) => row.projectId),
    ])]
  }

  async findEpisode(accountId: string, episodeId: string): Promise<Episode | undefined> {
    const [row] = await this.db.select().from(episodes).where(and(
      eq(episodes.id, episodeId),
      eq(episodes.accountId, accountId),
      isNull(episodes.deletedAt),
    )).limit(1)
    return row ? episodeFromRow(row) : undefined
  }

  async findEpisodeByNumber(
    accountId: string,
    projectId: string,
    episodeNumber: number,
  ): Promise<Episode | undefined> {
    const [row] = await this.db.select().from(episodes).where(and(
      eq(episodes.accountId, accountId),
      eq(episodes.projectId, projectId),
      eq(episodes.episodeNumber, episodeNumber),
      isNull(episodes.deletedAt),
    )).limit(1)
    return row ? episodeFromRow(row) : undefined
  }

  async findEpisodeByWorkflow(accountId: string, workflowId: string): Promise<Episode | undefined> {
    const [row] = await this.db.select().from(episodes).where(and(
      eq(episodes.workflowId, workflowId),
      eq(episodes.accountId, accountId),
      isNull(episodes.deletedAt),
    )).limit(1)
    return row ? episodeFromRow(row) : undefined
  }

  async findEpisodeProjectRef(episodeId: string): Promise<{ projectId: string } | undefined> {
    const [row] = await this.db.select({ projectId: episodes.projectId }).from(episodes).where(and(
      eq(episodes.id, episodeId),
      isNull(episodes.deletedAt),
    )).limit(1)
    return row ?? undefined
  }

  async listEpisodes(accountId: string, projectId: string): Promise<Episode[]> {
    const rows = await this.db.select().from(episodes).where(and(
      eq(episodes.accountId, accountId),
      eq(episodes.projectId, projectId),
      isNull(episodes.deletedAt),
    )).orderBy(asc(episodes.episodeNumber))
    return rows.map(episodeFromRow)
  }

  async listEpisodesWithFacts(accountId: string, projectId: string): Promise<EpisodeWithFacts[]> {
    const rows = await this.db.select().from(episodes).where(and(
      eq(episodes.accountId, accountId),
      eq(episodes.projectId, projectId),
      isNull(episodes.deletedAt),
    )).orderBy(asc(episodes.episodeNumber))
    if (rows.length === 0) {
      return []
    }
    const episodeIds = rows.map((row) => row.id)
    const docRows = await this.db.select({
      docType: storyDocuments.docType,
      episodeId: storyDocuments.episodeId,
    }).from(storyDocuments).where(and(
      eq(storyDocuments.accountId, accountId),
      inArray(storyDocuments.episodeId, episodeIds),
      isNull(storyDocuments.deletedAt),
    ))
    const assetRows = await this.db.select({
      episodeId: episodeAssets.episodeId,
      linkCount: count(episodeAssets.storyAssetId),
    }).from(episodeAssets).where(and(
      eq(episodeAssets.accountId, accountId),
      inArray(episodeAssets.episodeId, episodeIds),
    )).groupBy(episodeAssets.episodeId)

    const assetCounts = new Map(assetRows.map((row) => [row.episodeId, Number(row.linkCount)]))
    const docTypes = new Map<string, Set<StoryDocumentType>>()
    for (const row of docRows) {
      if (!row.episodeId) {
        continue
      }
      const set = docTypes.get(row.episodeId) ?? new Set<StoryDocumentType>()
      set.add(row.docType)
      docTypes.set(row.episodeId, set)
    }
    return rows.map((row) => episodeWithFactsFromRow(row, {
      assetCount: assetCounts.get(row.id) ?? 0,
      hasScript: docTypes.get(row.id)?.has('episode_script') ?? false,
      hasStoryboard: docTypes.get(row.id)?.has('storyboard') ?? false,
    }))
  }

  async maxEpisodeNumber(accountId: string, projectId: string): Promise<number> {
    const [row] = await this.db.select({ value: max(episodes.episodeNumber) }).from(episodes).where(and(
      eq(episodes.accountId, accountId),
      eq(episodes.projectId, projectId),
      isNull(episodes.deletedAt),
    ))
    return row?.value ?? 0
  }

  async softDeleteEpisode(accountId: string, episodeId: string, timestamp: string): Promise<boolean> {
    const rows = await this.db.update(episodes)
      .set({ deletedAt: toDate(timestamp), updatedAt: toDate(timestamp) })
      .where(and(
        eq(episodes.id, episodeId),
        eq(episodes.accountId, accountId),
        isNull(episodes.deletedAt),
      ))
      .returning({ id: episodes.id })
    return rows.length > 0
  }

  async updateEpisode(input: UpdateEpisodeRecordInput): Promise<Episode | undefined> {
    const [row] = await this.db.update(episodes)
      .set({
        updatedAt: toDate(input.timestamp),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.synopsis !== undefined ? { synopsis: input.synopsis } : {}),
        ...(input.durationTargetSeconds !== undefined
          ? { durationTargetSeconds: input.durationTargetSeconds }
          : {}),
      })
      .where(and(
        eq(episodes.id, input.episodeId),
        eq(episodes.accountId, input.accountId),
        isNull(episodes.deletedAt),
      ))
      .returning()
    return row ? episodeFromRow(row) : undefined
  }

  // ------------------------------------------------------------------
  // Story documents
  // ------------------------------------------------------------------

  async createDocument(input: CreateStoryDocumentRecordInput): Promise<StoryDocument> {
    const timestamp = toDate(input.timestamp)
    const contentHash = await storyDocumentContentHash(input.content)
    const actorType = input.actorType ?? (input.sourceChainKey ? 'ai' : input.createdByUserId ? 'human' : 'system')
    const [row] = await this.db.insert(storyDocuments).values({
      accountId: input.accountId,
      actorType,
      authoredAt: timestamp,
      baseVersion: input.baseVersion ?? null,
      causeDocumentId: input.cause?.documentId ?? null,
      causeVersion: input.cause?.version ?? null,
      changeKind: input.changeKind ?? 'created',
      content: input.content,
      contentHash,
      createdAt: timestamp,
      createdByUserId: input.createdByUserId ?? null,
      deletedAt: null,
      docType: input.docType,
      scriptBatchId: input.batchId ?? null,
      episodeId: input.episodeId ?? null,
      format: input.format,
      id: input.id,
      lastEditedByUserId: input.createdByUserId ?? null,
      scopeId: input.scope.id,
      scopeType: input.scope.type,
      sourceChainKey: input.sourceChainKey ?? null,
      sourceMessageId: input.sourceMessageId ?? null,
      sourceRunId: input.sourceRunId ?? null,
      sourceThreadId: input.sourceThreadId ?? null,
      selectionEnd: input.selection?.end ?? null,
      selectionStart: input.selection?.start ?? null,
      selectionTextHash: input.selection?.textHash ?? null,
      title: input.title,
      updatedAt: timestamp,
      version: 1,
    }).returning()
    if (!row) {
      throw new Error('Story document was not persisted.')
    }
    return storyDocumentFromRow(row)
  }

  async finalizeDocument(input: {
    accountId: string
    documentId: string
    timestamp: string
  }): Promise<StoryDocument | undefined> {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.update(storyDocuments)
      .set({ finalizedVersion: storyDocuments.version, updatedAt: timestamp })
      .where(and(
        eq(storyDocuments.id, input.documentId),
        eq(storyDocuments.accountId, input.accountId),
        isNull(storyDocuments.deletedAt),
      ))
      .returning()
    return row ? storyDocumentFromRow(row) : undefined
  }

  async findDocument(
    accountId: string,
    scope: AssetScope,
    docType: StoryDocumentType,
    episodeId?: string,
    batchId?: string,
  ): Promise<StoryDocument | undefined> {
    const [row] = await this.db.select().from(storyDocuments).where(and(
      eq(storyDocuments.accountId, accountId),
      eq(storyDocuments.scopeType, scope.type),
      eq(storyDocuments.scopeId, scope.id),
      eq(storyDocuments.docType, docType),
      episodeId ? eq(storyDocuments.episodeId, episodeId) : isNull(storyDocuments.episodeId),
      batchId ? eq(storyDocuments.scriptBatchId, batchId) : isNull(storyDocuments.scriptBatchId),
      isNull(storyDocuments.deletedAt),
    )).limit(1)
    return row ? storyDocumentFromRow(row) : undefined
  }

  async findDocumentById(accountId: string, documentId: string): Promise<StoryDocument | undefined> {
    const [row] = await this.db.select().from(storyDocuments).where(and(
      eq(storyDocuments.id, documentId),
      eq(storyDocuments.accountId, accountId),
      isNull(storyDocuments.deletedAt),
    )).limit(1)
    return row ? storyDocumentFromRow(row) : undefined
  }

  async findDocumentScopeRef(documentId: string): Promise<{ scope: AssetScope } | undefined> {
    const [row] = await this.db.select({
      scopeId: storyDocuments.scopeId,
      scopeType: storyDocuments.scopeType,
    }).from(storyDocuments).where(and(
      eq(storyDocuments.id, documentId),
      isNull(storyDocuments.deletedAt),
    )).limit(1)
    return row ? { scope: { id: row.scopeId, type: row.scopeType } } : undefined
  }

  async listDocuments(input: ListStoryDocumentsRecordInput): Promise<StoryDocument[]> {
    const rows = await this.db.select().from(storyDocuments).where(and(
      eq(storyDocuments.accountId, input.accountId),
      eq(storyDocuments.scopeType, input.scope.type),
      eq(storyDocuments.scopeId, input.scope.id),
      ...(input.docType ? [eq(storyDocuments.docType, input.docType)] : []),
      ...(input.batchId ? [eq(storyDocuments.scriptBatchId, input.batchId)] : []),
      ...(input.episodeId ? [eq(storyDocuments.episodeId, input.episodeId)] : []),
      isNull(storyDocuments.deletedAt),
    )).orderBy(asc(storyDocuments.createdAt), asc(storyDocuments.id))
    return rows.map(storyDocumentFromRow)
  }

  async listRevisions(input: ListStoryDocumentRevisionsRecordInput): Promise<{
    items: StoryDocumentRevision[]
    nextCursor?: string
  }> {
    const cursorVersion = input.cursor ? Number.parseInt(input.cursor, 10) : undefined
    const rows = await this.db.select().from(storyDocumentRevisions).where(and(
      eq(storyDocumentRevisions.documentId, input.documentId),
      eq(storyDocumentRevisions.accountId, input.accountId),
      ...(cursorVersion !== undefined && Number.isFinite(cursorVersion)
        ? [lt(storyDocumentRevisions.version, cursorVersion)]
        : []),
    )).orderBy(desc(storyDocumentRevisions.version)).limit(input.limit + 1)
    const items = rows.slice(0, input.limit).map(storyDocumentRevisionFromRow)
    const nextCursor = rows.length > input.limit
      ? String(items[items.length - 1]?.version ?? '')
      : undefined
    return { items, ...(nextCursor ? { nextCursor } : {}) }
  }

  async findVersion(
    accountId: string,
    documentId: string,
    version: number,
  ): Promise<StoryDocumentVersion | undefined> {
    const [current] = await this.db.select().from(storyDocuments).where(and(
      eq(storyDocuments.id, documentId),
      eq(storyDocuments.accountId, accountId),
      isNull(storyDocuments.deletedAt),
    )).limit(1)
    if (!current) return undefined
    if (current.version === version) return storyDocumentVersionFromCurrentRow(current)
    const [revision] = await this.db.select().from(storyDocumentRevisions).where(and(
      eq(storyDocumentRevisions.accountId, accountId),
      eq(storyDocumentRevisions.documentId, documentId),
      eq(storyDocumentRevisions.version, version),
    )).limit(1)
    return revision ? storyDocumentVersionFromRevisionRow(revision) : undefined
  }

  async createProposal(input: CreateStoryDocumentProposalRecordInput): Promise<StoryDocumentProposalRecord> {
    if (input.sourceMessageId) {
      const existing = await this.findProposalBySourceMessage(input.accountId, input.sourceMessageId)
      if (existing) return existing
    }
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.insert(storyDocumentProposals).values({
      accountId: input.accountId,
      baseContentHash: input.baseContentHash ?? null,
      baseVersion: input.baseVersion,
      batchMetadata: input.batchMetadata
        ? {
            ...(input.batchMetadata.outline ? { outline: [...input.batchMetadata.outline] } : {}),
            ...(input.batchMetadata.summary ? { summary: input.batchMetadata.summary } : {}),
          }
        : null,
      createdAt: timestamp,
      decisions: {},
      documentId: input.documentId,
      id: input.id,
      proposedContent: input.proposedContent,
      selectionEnd: input.selection?.end ?? null,
      selectionStart: input.selection?.start ?? null,
      selectionVersion: input.selection?.version ?? null,
      sourceChainKey: input.sourceChainKey ?? null,
      sourceMessageId: input.sourceMessageId ?? null,
      sourceRunId: input.sourceRunId ?? null,
      sourceThreadId: input.sourceThreadId ?? null,
      status: 'pending',
      updatedAt: timestamp,
    }).returning()
    if (!row) throw new Error('Story document proposal was not persisted.')
    return storyDocumentProposalFromRow(row)
  }

  async findProposal(
    accountId: string,
    documentId: string,
    proposalId: string,
  ): Promise<StoryDocumentProposalRecord | undefined> {
    const [row] = await this.db.select().from(storyDocumentProposals).where(and(
      eq(storyDocumentProposals.id, proposalId),
      eq(storyDocumentProposals.documentId, documentId),
      eq(storyDocumentProposals.accountId, accountId),
    )).limit(1)
    return row ? storyDocumentProposalFromRow(row) : undefined
  }

  async findProposalBySourceMessage(
    accountId: string,
    sourceMessageId: string,
  ): Promise<StoryDocumentProposalRecord | undefined> {
    const [row] = await this.db.select().from(storyDocumentProposals).where(and(
      eq(storyDocumentProposals.accountId, accountId),
      eq(storyDocumentProposals.sourceMessageId, sourceMessageId),
    )).limit(1)
    return row ? storyDocumentProposalFromRow(row) : undefined
  }

  async updateProposalDecisions(input: {
    accountId: string
    decisions: Record<string, StoryDocumentProposalDecision>
    documentId: string
    proposalId: string
    status?: 'pending' | 'conflict'
    timestamp: string
  }): Promise<StoryDocumentProposalRecord | undefined> {
    const [row] = await this.db.update(storyDocumentProposals).set({
      decisions: input.decisions,
      ...(input.status ? { status: input.status } : {}),
      updatedAt: toDate(input.timestamp),
    }).where(and(
      eq(storyDocumentProposals.accountId, input.accountId),
      eq(storyDocumentProposals.documentId, input.documentId),
      eq(storyDocumentProposals.id, input.proposalId),
      or(
        eq(storyDocumentProposals.status, 'pending'),
        eq(storyDocumentProposals.status, 'conflict'),
      ),
    )).returning()
    return row ? storyDocumentProposalFromRow(row) : undefined
  }

  async rejectProposal(input: {
    accountId: string
    documentId: string
    proposalId: string
    timestamp: string
  }): Promise<StoryDocumentProposalRecord | undefined> {
    const [row] = await this.db.update(storyDocumentProposals).set({
      status: 'rejected',
      updatedAt: toDate(input.timestamp),
    }).where(and(
      eq(storyDocumentProposals.accountId, input.accountId),
      eq(storyDocumentProposals.documentId, input.documentId),
      eq(storyDocumentProposals.id, input.proposalId),
      or(
        eq(storyDocumentProposals.status, 'pending'),
        eq(storyDocumentProposals.status, 'conflict'),
      ),
    )).returning()
    return row ? storyDocumentProposalFromRow(row) : undefined
  }

  async applyProposalContent(input: {
    videoSync?: StoryboardVideoSync
    accountId: string
    actorType: 'human' | 'ai' | 'system'
    authoredByUserId?: string
    baseVersion: number
    changeKind: 'created' | 'manual' | 'ai' | 'selection' | 'restore' | 'merge' | 'projection'
    content: string
    documentId: string
    expectedCurrentVersion: number
    proposalId: string
    revisionId: string
    timestamp: string
  }): Promise<ApplyStoryDocumentProposalRecordResult> {
    const contentHash = await storyDocumentContentHash(input.content)
    return this.db.transaction(async (tx) => {
      const [proposal] = await tx.select().from(storyDocumentProposals).where(and(
        eq(storyDocumentProposals.id, input.proposalId),
        eq(storyDocumentProposals.documentId, input.documentId),
        eq(storyDocumentProposals.accountId, input.accountId),
      )).for('update').limit(1)
      if (!proposal) return { outcome: 'proposal_not_found' }
      if (proposal.status !== 'pending' && proposal.status !== 'conflict') {
        return { outcome: 'proposal_state_conflict', proposal: storyDocumentProposalFromRow(proposal) }
      }
      const [current] = await tx.select().from(storyDocuments).where(and(
        eq(storyDocuments.id, input.documentId),
        eq(storyDocuments.accountId, input.accountId),
        isNull(storyDocuments.deletedAt),
      )).for('update').limit(1)
      if (!current) return { outcome: 'proposal_not_found' }
      if (current.version !== input.expectedCurrentVersion) {
        return { currentVersion: current.version, outcome: 'version_conflict' }
      }
      const timestamp = toDate(input.timestamp)
      if (current.content === input.content && !(proposal.batchMetadata as { summary?: { reviewRequired?: boolean } } | null)?.summary?.reviewRequired) {
        const skippedShotIds = await persistStoryboardCanvas(tx, storyDocumentFromRow(current), storyDocumentFromRow(current), input.videoSync)
        const [applied] = await tx.update(storyDocumentProposals).set({
          appliedVersion: current.version,
          status: 'applied',
          updatedAt: timestamp,
        }).where(eq(storyDocumentProposals.id, proposal.id)).returning()
        if (!applied) throw new Error('Story document proposal apply state was not persisted.')
        return {
          document: storyDocumentFromRow(current),
          outcome: 'applied',
          proposal: storyDocumentProposalFromRow(applied),
          ...(skippedShotIds.length ? { skippedShotIds } : {}),
        }
      }
      await tx.insert(storyDocumentRevisions).values({
        accountId: current.accountId,
        actorType: current.actorType,
        authoredAt: current.authoredAt,
        authoredByUserId: current.lastEditedByUserId,
        baseVersion: current.baseVersion,
        causeDocumentId: current.causeDocumentId,
        causeVersion: current.causeVersion,
        changeKind: current.changeKind,
        content: current.content,
        contentHash: current.contentHash,
        createdAt: timestamp,
        documentId: current.id,
        id: input.revisionId,
        parentVersion: current.version > 1 ? current.version - 1 : null,
        selectionEnd: current.selectionEnd,
        selectionStart: current.selectionStart,
        selectionTextHash: current.selectionTextHash,
        sourceChainKey: current.sourceChainKey,
        sourceMessageId: current.sourceMessageId,
        sourceRunId: current.sourceRunId,
        sourceThreadId: current.sourceThreadId,
        updatedAt: timestamp,
        version: current.version,
      })
      const nextVersion = current.version + 1
      const [documentRow] = await tx.update(storyDocuments).set({
        actorType: input.actorType,
        authoredAt: timestamp,
        baseVersion: input.baseVersion,
        changeKind: input.changeKind,
        content: input.content,
        contentHash,
        lastEditedByUserId: input.authoredByUserId ?? null,
        selectionEnd: proposal.selectionEnd,
        selectionStart: proposal.selectionStart,
        sourceChainKey: proposal.sourceChainKey,
        sourceMessageId: proposal.sourceMessageId,
        sourceRunId: proposal.sourceRunId,
        sourceThreadId: proposal.sourceThreadId,
        updatedAt: timestamp,
        version: nextVersion,
      }).where(eq(storyDocuments.id, current.id)).returning()
      const [applied] = await tx.update(storyDocumentProposals).set({
        appliedVersion: nextVersion,
        status: 'applied',
        updatedAt: timestamp,
      }).where(eq(storyDocumentProposals.id, proposal.id)).returning()
      if (!documentRow || !applied) throw new Error('Story document proposal was not applied.')
      const skippedShotIds = await persistStoryboardCanvas(tx, storyDocumentFromRow(current), storyDocumentFromRow(documentRow), input.videoSync)
      return {
        document: storyDocumentFromRow(documentRow),
        outcome: 'applied',
        proposal: storyDocumentProposalFromRow(applied),
        ...(skippedShotIds.length ? { skippedShotIds } : {}),
      }
    })
  }

  async replaceContent(input: ReplaceStoryDocumentContentInput): Promise<ReplaceStoryDocumentContentResult> {
    const contentHash = await storyDocumentContentHash(input.content)
    return this.db.transaction(async (tx) => {
      const [current] = await tx.select().from(storyDocuments).where(and(
        eq(storyDocuments.id, input.documentId),
        eq(storyDocuments.accountId, input.accountId),
        isNull(storyDocuments.deletedAt),
      )).for('update').limit(1)
      if (!current) {
        return { outcome: 'not_found' }
      }
      if (input.expectedVersion !== undefined && current.version !== input.expectedVersion) {
        return { currentVersion: current.version, outcome: 'version_conflict' }
      }
      const timestamp = toDate(input.timestamp)
      if (current.content === input.content && !input.forceRevision) {
        if (input.videoSync || input.storyboardRevision) await persistStoryboardCanvas(tx, storyDocumentFromRow(current), storyDocumentFromRow(current), input.videoSync, input.storyboardRevision)
        const [same] = input.title !== undefined && input.title !== current.title
          ? await tx.update(storyDocuments).set({ title: input.title, updatedAt: timestamp })
              .where(eq(storyDocuments.id, current.id)).returning()
          : [current]
        return { document: storyDocumentFromRow(same ?? current), outcome: 'unchanged' }
      }
      // The replaced content is kept as an append-only revision so
      // destructive writes (manual replacement or chain overwrite) stay
      // recoverable.
      await tx.insert(storyDocumentRevisions).values({
        accountId: current.accountId,
        actorType: current.actorType,
        authoredAt: current.authoredAt,
        authoredByUserId: current.lastEditedByUserId,
        baseVersion: current.baseVersion,
        causeDocumentId: current.causeDocumentId,
        causeVersion: current.causeVersion,
        changeKind: current.changeKind,
        content: current.content,
        contentHash: current.contentHash,
        createdAt: timestamp,
        documentId: current.id,
        id: input.revisionId,
        parentVersion: current.version > 1 ? current.version - 1 : null,
        selectionEnd: current.selectionEnd,
        selectionStart: current.selectionStart,
        selectionTextHash: current.selectionTextHash,
        sourceChainKey: current.sourceChainKey,
        sourceMessageId: current.sourceMessageId,
        sourceRunId: current.sourceRunId,
        sourceThreadId: current.sourceThreadId,
        updatedAt: timestamp,
        version: current.version,
      })
      const [row] = await tx.update(storyDocuments)
        .set({
          actorType: input.actorType ?? 'human',
          authoredAt: timestamp,
          baseVersion: input.baseVersion ?? current.version,
          causeDocumentId: input.cause?.documentId ?? null,
          causeVersion: input.cause?.version ?? null,
          changeKind: input.changeKind ?? 'manual',
          content: input.content,
          contentHash,
          lastEditedByUserId: input.authoredByUserId ?? null,
          selectionEnd: input.selection?.end ?? null,
          selectionStart: input.selection?.start ?? null,
          selectionTextHash: input.selection?.textHash ?? null,
          sourceChainKey: input.sourceChainKey === undefined ? null : input.sourceChainKey,
          sourceMessageId: input.sourceMessageId === undefined ? null : input.sourceMessageId,
          sourceRunId: input.sourceRunId === undefined ? null : input.sourceRunId,
          sourceThreadId: input.sourceThreadId === undefined ? null : input.sourceThreadId,
          updatedAt: timestamp,
          version: current.version + 1,
          ...(input.title !== undefined ? { title: input.title } : {}),
        })
        .where(eq(storyDocuments.id, current.id))
        .returning()
      if (!row) {
        throw new Error('Story document content replacement failed.')
      }
      await persistStoryboardCanvas(tx, storyDocumentFromRow(current), storyDocumentFromRow(row), input.videoSync, input.storyboardRevision)
      return { document: storyDocumentFromRow(row), outcome: 'replaced' }
    })
  }

  async softDeleteDocumentsByEpisode(accountId: string, episodeId: string, timestamp: string): Promise<void> {
    await this.db.update(storyDocuments)
      .set({ deletedAt: toDate(timestamp), updatedAt: toDate(timestamp) })
      .where(and(
        eq(storyDocuments.accountId, accountId),
        eq(storyDocuments.episodeId, episodeId),
        isNull(storyDocuments.deletedAt),
      ))
  }

  // ------------------------------------------------------------------
  // Episode assets
  // ------------------------------------------------------------------

  async deleteLinksByEpisode(accountId: string, episodeId: string): Promise<void> {
    await this.db.delete(episodeAssets).where(and(
      eq(episodeAssets.accountId, accountId),
      eq(episodeAssets.episodeId, episodeId),
    ))
  }

  async listLinks(accountId: string, episodeId: string): Promise<EpisodeAssetLink[]> {
    const rows = await this.db.select().from(episodeAssets).where(and(
      eq(episodeAssets.accountId, accountId),
      eq(episodeAssets.episodeId, episodeId),
    )).orderBy(asc(episodeAssets.createdAt))
    return rows.map(episodeAssetLinkFromRow)
  }

  async removeLink(accountId: string, episodeId: string, storyAssetId: string): Promise<boolean> {
    const rows = await this.db.delete(episodeAssets).where(and(
      eq(episodeAssets.accountId, accountId),
      eq(episodeAssets.episodeId, episodeId),
      eq(episodeAssets.storyAssetId, storyAssetId),
    )).returning({ episodeId: episodeAssets.episodeId })
    return rows.length > 0
  }

  async writeLinkUsages(input: { accountId: string; episodeId: string; storyAssetId: string; usages: EpisodeAssetUsage[];
    replace: boolean; timestamp: string }): Promise<boolean> {
    return this.db.transaction(async tx => {
      const scope = and(eq(episodeAssets.accountId, input.accountId), eq(episodeAssets.episodeId, input.episodeId),
        eq(episodeAssets.storyAssetId, input.storyAssetId))
      const [current] = await tx.select().from(episodeAssets).where(scope).for('update')
      if (!current) return false
      const usages = mergeEpisodeAssetUsages(input.replace ? [] : current.usages ?? [], input.usages)
      if (usages.length > 300) throw new Error('An episode asset cannot record more than 300 usages.')
      await tx.update(episodeAssets).set({ usages, updatedAt: toDate(input.timestamp) }).where(scope)
      return true
    })
  }

  async upsertLinks(input: UpsertEpisodeAssetLinksInput): Promise<void> {
    if (input.links.length === 0) {
      return
    }
    const timestamp = toDate(input.timestamp)
    await this.db.insert(episodeAssets)
      .values(input.links.map((link) => ({
        accountId: input.accountId,
        createdAt: timestamp,
        episodeId: input.episodeId,
        source: link.source,
        storyAssetId: link.storyAssetId,
        updatedAt: timestamp,
      })))
      .onConflictDoNothing()
  }
}

import type { StudioOperationRecord } from '../../../modules/series/studio-operation-record'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import type {
  Episode,
  EpisodeWithFacts,
} from '@mina/contracts/modules/series/episode'
import { mergeEpisodeAssetUsages, type EpisodeAssetLink, type EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'
import type { ScriptBatchStatus, ScriptBatchSummary } from '@mina/contracts/modules/series/script-batch'
import type {
  StoryDocument,
  StoryDocumentProposalDecision,
  StoryDocumentRevision,
  StoryDocumentType,
  StoryDocumentVersion,
} from '@mina/contracts/modules/series/story-document'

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
  StudioWriteScope,
  StoryDocumentProposalRecord,
  UpdateEpisodeRecordInput,
  UpsertEpisodeAssetLinksInput,
} from '../../../modules/series/series.repository'

interface EpisodeRecord extends Episode {
  deletedAt?: string
}

interface StoryDocumentRecord extends StoryDocument {
  deletedAt?: string
}

interface ScriptBatchStoredRecord extends ScriptBatchRecord {
  deletedAt?: string
}

export class FakeSeriesRepository implements SeriesRepository {
  private episodes = new Map<string, EpisodeRecord>()
  private scriptBatches = new Map<string, ScriptBatchStoredRecord>()
  private documents = new Map<string, StoryDocumentRecord>()
  private revisions: StoryDocumentRevision[] = []
  private proposals = new Map<string, StoryDocumentProposalRecord>()
  private links: EpisodeAssetLink[] = []
  private studioQueue: Promise<unknown> = Promise.resolve()
  private scoped = false
  private operations = new Map<string, StudioOperationRecord>()
  assertOwnership?: (scope: StudioWriteScope) => Promise<void>

  async withStudioWrite<T>(scope: StudioWriteScope, work: (series: SeriesRepository) => Promise<T>): Promise<T> {
    if (this.scoped) return work(this)
    const execution = this.studioQueue.catch(() => undefined).then(async () => {
      await this.assertOwnership?.(scope)
      const tx = Object.assign(Object.create(Object.getPrototypeOf(this)), this) as FakeSeriesRepository
      tx.scoped = true
      tx.episodes = structuredClone(this.episodes)
      tx.scriptBatches = structuredClone(this.scriptBatches)
      tx.documents = structuredClone(this.documents)
      tx.revisions = structuredClone(this.revisions)
      tx.proposals = structuredClone(this.proposals)
      tx.links = structuredClone(this.links)
      tx.operations = structuredClone(this.operations)
      const value = await work(tx)
      this.episodes = tx.episodes; this.scriptBatches = tx.scriptBatches; this.documents = tx.documents
      this.revisions = tx.revisions; this.proposals = tx.proposals; this.links = tx.links; this.operations = tx.operations
      return value
    })
    this.studioQueue = execution
    return execution
  }

  async listStudioOperations(accountId: string, projectId: string): Promise<StudioOperationRecord[]> {
    return structuredClone([...this.operations.values()].filter(op => op.accountId === accountId && op.projectId === projectId).reverse())
  }
  async findStudioOperation(accountId: string, id: string): Promise<StudioOperationRecord | undefined> {
    const op = this.operations.get(id)
    return op?.accountId === accountId ? structuredClone(op) : undefined
  }
  async listRunnableStudioOperations(timestamp: string): Promise<StudioOperationRecord[]> {
    return structuredClone([...this.operations.values()].filter(op => (op.state === 'queued' || op.state === 'running' || (op.state === 'cancelled' && op.cancellationPending) || (op.state === 'paused' && op.items.some(item => item.state === 'running' || (item.state === 'queued' && item.phase === 'breakdown'))))
      && (!op.leaseUntil || op.leaseUntil <= timestamp)))
  }
  async saveStudioOperation(record: StudioOperationRecord, expectedRevision?: number): Promise<boolean> {
    const existing = this.operations.get(record.id)
    if (expectedRevision === undefined ? Boolean(existing) : existing?.revision !== expectedRevision) return false
    this.operations.set(record.id, structuredClone(record)); return true
  }
  async renumberEpisode(accountId: string, episodeId: string, episodeNumber: number, timestamp: string): Promise<void> {
    const episode = this.episodes.get(episodeId)
    if (episode?.accountId === accountId) this.episodes.set(episodeId, { ...episode, episodeNumber, updatedAt: timestamp })
  }

  // ------------------------------------------------------------------
  // Episodes
  // ------------------------------------------------------------------

  async createEpisode(input: CreateEpisodeRecordInput): Promise<Episode> {
    for (const existing of this.episodes.values()) {
      if (
        !existing.deletedAt &&
        existing.projectId === input.projectId &&
        existing.episodeNumber === input.episodeNumber
      ) {
        throw new Error('duplicate key value violates unique constraint "episodes_project_number_uidx"')
      }
    }
    const episode: EpisodeRecord = {
      accountId: input.accountId,
      createdAt: input.timestamp,
      ...(input.durationTargetSeconds ? { durationTargetSeconds: input.durationTargetSeconds } : {}),
      episodeNumber: input.episodeNumber,
      id: input.id,
      projectId: input.projectId,
      ...(input.scriptBatchId ? { scriptBatchId: input.scriptBatchId } : {}),
      ...(input.synopsis ? { synopsis: input.synopsis } : {}),
      title: input.title,
      updatedAt: input.timestamp,
      workflowId: input.workflowId,
    }
    this.episodes.set(episode.id, episode)
    return this.publicEpisode(episode)
  }

  // ------------------------------------------------------------------
  // Script batches
  // ------------------------------------------------------------------

  async createScriptBatch(input: CreateScriptBatchRecordInput): Promise<ScriptBatchRecord> {
    for (const existing of this.scriptBatches.values()) {
      if (!existing.deletedAt && existing.projectId === input.projectId && existing.batchIndex === input.batchIndex) {
        throw new Error('duplicate key value violates unique constraint "script_batches_project_index_uidx"')
      }
    }
    const batch: ScriptBatchStoredRecord = {
      accountId: input.accountId,
      batchIndex: input.batchIndex,
      createdAt: input.timestamp,
      id: input.id,
      ...(input.importNote ? { importNote: input.importNote } : {}),
      ...(input.importSource ? { importSource: input.importSource } : {}),
      ...(input.importSnapshot ? { importSnapshot: structuredClone(input.importSnapshot) } : {}),
      label: input.label,
      outline: [],
      projectId: input.projectId,
      startEpisodeNumber: input.startEpisodeNumber,
      status: 'draft',
      updatedAt: input.timestamp,
    }
    this.scriptBatches.set(batch.id, batch)
    return this.publicScriptBatch(batch)
  }

  async findScriptBatch(accountId: string, batchId: string): Promise<ScriptBatchRecord | undefined> {
    const batch = this.scriptBatches.get(batchId)
    return batch && !batch.deletedAt && batch.accountId === accountId
      ? this.publicScriptBatch(batch)
      : undefined
  }

  async listScriptBatches(accountId: string, projectId: string): Promise<ScriptBatchRecord[]> {
    return [...this.scriptBatches.values()]
      .filter((batch) => !batch.deletedAt && batch.accountId === accountId && batch.projectId === projectId)
      .sort((left, right) => left.batchIndex - right.batchIndex)
      .map((batch) => this.publicScriptBatch(batch))
  }

  async maxScriptBatchIndex(accountId: string, projectId: string): Promise<number> {
    const batches = await this.listScriptBatches(accountId, projectId)
    return batches.reduce((maximum, batch) => Math.max(maximum, batch.batchIndex), 0)
  }

  async updateScriptBatch(input: {
    accountId: string
    batchId: string
    analysisVersion?: number | null
    startEpisodeNumber?: number
    endEpisodeNumber?: number
    lockedAt?: string
    outline?: ScriptBatchRecord['outline']
    status?: ScriptBatchStatus
    summary?: ScriptBatchSummary | null
    timestamp: string
  }): Promise<ScriptBatchRecord | undefined> {
    const batch = this.scriptBatches.get(input.batchId)
    if (!batch || batch.deletedAt || batch.accountId !== input.accountId) {
      return undefined
    }
    if (input.analysisVersion === null) delete batch.analysisVersion
    else if (input.analysisVersion !== undefined) batch.analysisVersion = input.analysisVersion
    if (input.startEpisodeNumber !== undefined) batch.startEpisodeNumber = input.startEpisodeNumber
    if (input.endEpisodeNumber !== undefined) batch.endEpisodeNumber = input.endEpisodeNumber
    if (input.lockedAt !== undefined) batch.lockedAt = input.lockedAt
    if (input.outline !== undefined) batch.outline = structuredClone(input.outline)
    if (input.status !== undefined) batch.status = input.status
    if (input.summary === null) delete batch.summary
    else if (input.summary !== undefined) batch.summary = structuredClone(input.summary)
    batch.updatedAt = input.timestamp
    return this.publicScriptBatch(batch)
  }

  async softDeleteScriptBatchesByProject(accountId: string, projectId: string, timestamp: string): Promise<void> {
    for (const batch of this.scriptBatches.values()) {
      if (!batch.deletedAt && batch.accountId === accountId && batch.projectId === projectId) {
        batch.deletedAt = timestamp
        batch.updatedAt = timestamp
      }
    }
    for (const document of this.documents.values()) {
      if (
        !document.deletedAt &&
        document.accountId === accountId &&
        document.scope.type === 'project' &&
        document.scope.id === projectId &&
        (document.docType === 'master_script' || document.docType === 'script_batch')
      ) {
        document.deletedAt = timestamp
        document.updatedAt = timestamp
      }
    }
  }

  async listEpisodeWorkflowIds(accountId: string, workflowIds: string[]): Promise<string[]> {
    const wanted = new Set(workflowIds)
    return [...this.episodes.values()]
      .filter((episode) => !episode.deletedAt && episode.accountId === accountId && wanted.has(episode.workflowId))
      .map((episode) => episode.workflowId)
  }

  async listSeriesProjectIds(accountId: string, projectIds: string[]): Promise<string[]> {
    const wanted = new Set(projectIds)
    return [...new Set([
      ...[...this.episodes.values()]
        .filter((episode) => !episode.deletedAt && episode.accountId === accountId && wanted.has(episode.projectId))
        .map((episode) => episode.projectId),
      ...[...this.documents.values()]
        .filter((document) =>
          !document.deletedAt &&
          document.accountId === accountId &&
          document.docType === 'master_script' &&
          document.scope.type === 'project' &&
          wanted.has(document.scope.id))
        .map((document) => document.scope.id),
      ...[...this.scriptBatches.values()]
        .filter((batch) =>
          !batch.deletedAt &&
          batch.accountId === accountId &&
          wanted.has(batch.projectId))
        .map((batch) => batch.projectId),
    ])]
  }

  async findEpisode(accountId: string, episodeId: string): Promise<Episode | undefined> {
    const episode = this.episodes.get(episodeId)
    return episode && !episode.deletedAt && episode.accountId === accountId
      ? this.publicEpisode(episode)
      : undefined
  }

  async findEpisodeByNumber(
    accountId: string,
    projectId: string,
    episodeNumber: number,
  ): Promise<Episode | undefined> {
    for (const episode of this.episodes.values()) {
      if (
        !episode.deletedAt &&
        episode.accountId === accountId &&
        episode.projectId === projectId &&
        episode.episodeNumber === episodeNumber
      ) {
        return this.publicEpisode(episode)
      }
    }
    return undefined
  }

  async findEpisodeByWorkflow(accountId: string, workflowId: string): Promise<Episode | undefined> {
    for (const episode of this.episodes.values()) {
      if (!episode.deletedAt && episode.accountId === accountId && episode.workflowId === workflowId) {
        return this.publicEpisode(episode)
      }
    }
    return undefined
  }

  async findEpisodeProjectRef(episodeId: string): Promise<{ projectId: string } | undefined> {
    const episode = this.episodes.get(episodeId)
    return episode && !episode.deletedAt ? { projectId: episode.projectId } : undefined
  }

  async listEpisodes(accountId: string, projectId: string): Promise<Episode[]> {
    return [...this.episodes.values()]
      .filter((episode) => !episode.deletedAt && episode.accountId === accountId && episode.projectId === projectId)
      .sort((a, b) => a.episodeNumber - b.episodeNumber)
      .map((episode) => this.publicEpisode(episode))
  }

  async listEpisodesWithFacts(accountId: string, projectId: string): Promise<EpisodeWithFacts[]> {
    const episodes = await this.listEpisodes(accountId, projectId)
    return episodes.map((episode) => ({
      ...episode,
      assetCount: this.links.filter((link) => link.episodeId === episode.id).length,
      hasScript: this.hasDocument(accountId, episode.id, 'episode_script'),
      hasStoryboard: this.hasDocument(accountId, episode.id, 'storyboard'),
    }))
  }

  async maxEpisodeNumber(accountId: string, projectId: string): Promise<number> {
    const episodes = await this.listEpisodes(accountId, projectId)
    return episodes.reduce((maxNumber, episode) => Math.max(maxNumber, episode.episodeNumber), 0)
  }

  async countRetiredEpisodes(accountId: string, projectId: string, episodeNumber: number): Promise<number> {
    return [...this.episodes.values()].filter(episode => episode.accountId === accountId && episode.projectId === projectId && episode.episodeNumber === episodeNumber && episode.deletedAt).length
  }

  async softDeleteEpisode(accountId: string, episodeId: string, timestamp: string): Promise<boolean> {
    const episode = this.episodes.get(episodeId)
    if (!episode || episode.deletedAt || episode.accountId !== accountId) {
      return false
    }
    episode.deletedAt = timestamp
    episode.updatedAt = timestamp
    return true
  }

  /** Test lifecycle helper mirroring the production project's scoped soft deletes. */
  async softDeleteProjectDataForTest(accountId: string, projectId: string, timestamp: string): Promise<void> {
    const episodeIds = new Set(
      [...this.episodes.values()]
        .filter((episode) => episode.accountId === accountId && episode.projectId === projectId)
        .map((episode) => episode.id),
    )
    for (const episode of this.episodes.values()) {
      if (!episode.deletedAt && episode.accountId === accountId && episode.projectId === projectId) {
        episode.deletedAt = timestamp
        episode.updatedAt = timestamp
      }
    }
    for (const batch of this.scriptBatches.values()) {
      if (!batch.deletedAt && batch.accountId === accountId && batch.projectId === projectId) {
        batch.deletedAt = timestamp
        batch.updatedAt = timestamp
      }
    }
    for (const document of this.documents.values()) {
      if (
        !document.deletedAt && document.accountId === accountId &&
        document.scope.type === 'project' && document.scope.id === projectId
      ) {
        document.deletedAt = timestamp
        document.updatedAt = timestamp
      }
    }
    this.links = this.links.filter((link) => !episodeIds.has(link.episodeId))
  }

  async updateEpisode(input: UpdateEpisodeRecordInput): Promise<Episode | undefined> {
    const episode = this.episodes.get(input.episodeId)
    if (!episode || episode.deletedAt || episode.accountId !== input.accountId) {
      return undefined
    }
    if (input.title !== undefined) {
      episode.title = input.title
    }
    if (input.synopsis !== undefined) {
      if (input.synopsis === null) {
        delete episode.synopsis
      } else {
        episode.synopsis = input.synopsis
      }
    }
    if (input.durationTargetSeconds !== undefined) {
      if (input.durationTargetSeconds === null) {
        delete episode.durationTargetSeconds
      } else {
        episode.durationTargetSeconds = input.durationTargetSeconds
      }
    }
    episode.updatedAt = input.timestamp
    return this.publicEpisode(episode)
  }

  // ------------------------------------------------------------------
  // Story documents
  // ------------------------------------------------------------------

  async createDocument(input: CreateStoryDocumentRecordInput): Promise<StoryDocument> {
    for (const existing of this.documents.values()) {
      if (
        !existing.deletedAt &&
        existing.scope.type === input.scope.type &&
        existing.scope.id === input.scope.id &&
        existing.docType === input.docType &&
        (existing.episodeId ?? null) === (input.episodeId ?? null) &&
        (existing.batchId ?? null) === (input.batchId ?? null)
      ) {
        throw new Error('duplicate key value violates unique constraint "story_documents_scope_doc_uidx"')
      }
    }
    const document: StoryDocumentRecord = {
      accountId: input.accountId,
      content: input.content,
      createdAt: input.timestamp,
      ...(input.batchId ? { batchId: input.batchId } : {}),
      docType: input.docType,
      ...(input.episodeId ? { episodeId: input.episodeId } : {}),
      format: input.format,
      id: input.id,
      actorType: input.actorType ?? (input.sourceMessageId ? 'ai' : input.createdByUserId ? 'human' : 'system'),
      changeKind: input.changeKind ?? 'created',
      ...(input.baseVersion ? { baseVersion: input.baseVersion } : {}),
      ...(input.sourceRunId ? { sourceRunId: input.sourceRunId } : {}),
      authoredAt: input.timestamp,
      scope: input.scope,
      ...(input.sourceChainKey ? { sourceChainKey: input.sourceChainKey } : {}),
      ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
      ...(input.sourceThreadId ? { sourceThreadId: input.sourceThreadId } : {}),
      title: input.title,
      updatedAt: input.timestamp,
      version: 1,
    }
    this.documents.set(document.id, document)
    return this.publicDocument(document)
  }

  async finalizeDocument(input: {
    accountId: string
    documentId: string
    timestamp: string
  }): Promise<StoryDocument | undefined> {
    const document = this.documents.get(input.documentId)
    if (!document || document.deletedAt || document.accountId !== input.accountId) {
      return undefined
    }
    document.finalizedVersion = document.version
    document.updatedAt = input.timestamp
    return this.publicDocument(document)
  }

  async findDocument(
    accountId: string,
    scope: AssetScope,
    docType: StoryDocumentType,
    episodeId?: string,
    batchId?: string,
  ): Promise<StoryDocument | undefined> {
    for (const document of this.documents.values()) {
      if (
        !document.deletedAt &&
        document.accountId === accountId &&
        document.scope.type === scope.type &&
        document.scope.id === scope.id &&
        document.docType === docType &&
        (document.episodeId ?? null) === (episodeId ?? null) &&
        (document.batchId ?? null) === (batchId ?? null)
      ) {
        return this.publicDocument(document)
      }
    }
    return undefined
  }

  async findDocumentById(accountId: string, documentId: string): Promise<StoryDocument | undefined> {
    const document = this.documents.get(documentId)
    return document && !document.deletedAt && document.accountId === accountId
      ? this.publicDocument(document)
      : undefined
  }

  async findDocumentScopeRef(documentId: string): Promise<{ scope: AssetScope } | undefined> {
    const document = this.documents.get(documentId)
    return document && !document.deletedAt ? { scope: document.scope } : undefined
  }

  async listDocuments(input: ListStoryDocumentsRecordInput): Promise<StoryDocument[]> {
    return [...this.documents.values()]
      .filter((document) =>
        !document.deletedAt &&
        document.accountId === input.accountId &&
        document.scope.type === input.scope.type &&
        document.scope.id === input.scope.id &&
        (!input.docType || document.docType === input.docType) &&
        (!input.batchId || document.batchId === input.batchId) &&
        (!input.episodeId || document.episodeId === input.episodeId))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map((document) => this.publicDocument(document))
  }

  async listRevisions(input: ListStoryDocumentRevisionsRecordInput): Promise<{
    items: StoryDocumentRevision[]
    nextCursor?: string
  }> {
    const cursorVersion = input.cursor ? Number.parseInt(input.cursor, 10) : undefined
    const all = this.revisions
      .filter((revision) => revision.documentId === input.documentId)
      .filter((revision) => cursorVersion === undefined || revision.version < cursorVersion)
      .sort((a, b) => b.version - a.version)
    const items = all.slice(0, input.limit)
    const nextCursor = all.length > input.limit
      ? String(items[items.length - 1]?.version ?? '')
      : undefined
    return { items, ...(nextCursor ? { nextCursor } : {}) }
  }

  async findVersion(
    accountId: string,
    documentId: string,
    version: number,
  ): Promise<StoryDocumentVersion | undefined> {
    const document = this.documents.get(documentId)
    if (!document || document.deletedAt || document.accountId !== accountId) return undefined
    if (document.version === version) {
      return {
        actorType: document.actorType ?? 'system',
        authoredAt: document.authoredAt ?? document.updatedAt,
        ...(document.baseVersion ? { baseVersion: document.baseVersion } : {}),
        changeKind: document.changeKind ?? 'created',
        content: document.content,
        documentId,
        id: `current:${documentId}:${version}`,
        isCurrent: true,
        ...(version > 1 ? { parentVersion: version - 1 } : {}),
        ...(document.selection ? { selection: document.selection } : {}),
        ...(document.sourceChainKey ? { sourceChainKey: document.sourceChainKey } : {}),
        ...(document.sourceMessageId ? { sourceMessageId: document.sourceMessageId } : {}),
        ...(document.sourceRunId ? { sourceRunId: document.sourceRunId } : {}),
        ...(document.sourceThreadId ? { sourceThreadId: document.sourceThreadId } : {}),
        version,
      }
    }
    const revision = this.revisions.find((item) => item.documentId === documentId && item.version === version)
    if (!revision) return undefined
    return {
      actorType: revision.actorType ?? 'system',
      authoredAt: revision.authoredAt ?? revision.createdAt,
      ...(revision.baseVersion ? { baseVersion: revision.baseVersion } : {}),
      changeKind: revision.changeKind ?? 'created',
      content: revision.content,
      documentId,
      id: revision.id,
      isCurrent: false,
      ...(revision.parentVersion ? { parentVersion: revision.parentVersion } : {}),
      ...(revision.selection ? { selection: revision.selection } : {}),
      ...(revision.sourceChainKey ? { sourceChainKey: revision.sourceChainKey } : {}),
      ...(revision.sourceMessageId ? { sourceMessageId: revision.sourceMessageId } : {}),
      ...(revision.sourceRunId ? { sourceRunId: revision.sourceRunId } : {}),
      ...(revision.sourceThreadId ? { sourceThreadId: revision.sourceThreadId } : {}),
      version,
    }
  }

  async createProposal(input: CreateStoryDocumentProposalRecordInput): Promise<StoryDocumentProposalRecord> {
    if (input.sourceMessageId) {
      const existing = await this.findProposalBySourceMessage(input.accountId, input.sourceMessageId)
      if (existing) return existing
    }
    const proposal: StoryDocumentProposalRecord = {
      accountId: input.accountId,
      ...(input.baseContentHash ? { baseContentHash: input.baseContentHash } : {}),
      baseVersion: input.baseVersion,
      ...(input.batchMetadata
        ? {
            batchMetadata: {
              ...(input.batchMetadata.outline
                ? { outline: input.batchMetadata.outline.map((entry) => ({ ...entry })) }
                : {}),
              ...(input.batchMetadata.summary ? { summary: structuredClone(input.batchMetadata.summary) } : {}),
            },
          }
        : {}),
      createdAt: input.timestamp,
      decisions: {},
      documentId: input.documentId,
      id: input.id,
      proposedContent: input.proposedContent,
      ...(input.selection ? { selection: input.selection } : {}),
      ...(input.sourceChainKey ? { sourceChainKey: input.sourceChainKey } : {}),
      ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
      ...(input.sourceRunId ? { sourceRunId: input.sourceRunId } : {}),
      ...(input.sourceThreadId ? { sourceThreadId: input.sourceThreadId } : {}),
      status: 'pending',
      updatedAt: input.timestamp,
    }
    this.proposals.set(proposal.id, proposal)
    return structuredClone(proposal)
  }

  async findProposal(
    accountId: string,
    documentId: string,
    proposalId: string,
  ): Promise<StoryDocumentProposalRecord | undefined> {
    const proposal = this.proposals.get(proposalId)
    return proposal && proposal.accountId === accountId && proposal.documentId === documentId
      ? structuredClone(proposal)
      : undefined
  }

  async findProposalBySourceMessage(
    accountId: string,
    sourceMessageId: string,
  ): Promise<StoryDocumentProposalRecord | undefined> {
    const proposal = [...this.proposals.values()].find((item) => (
      item.accountId === accountId && item.sourceMessageId === sourceMessageId
    ))
    return proposal ? structuredClone(proposal) : undefined
  }

  async updateProposalDecisions(input: {
    accountId: string
    decisions: Record<string, StoryDocumentProposalDecision>
    documentId: string
    proposalId: string
    status?: 'pending' | 'conflict'
    timestamp: string
  }): Promise<StoryDocumentProposalRecord | undefined> {
    const proposal = this.proposals.get(input.proposalId)
    if (
      !proposal || proposal.accountId !== input.accountId || proposal.documentId !== input.documentId ||
      (proposal.status !== 'pending' && proposal.status !== 'conflict')
    ) return undefined
    proposal.decisions = structuredClone(input.decisions)
    if (input.status) proposal.status = input.status
    proposal.updatedAt = input.timestamp
    return structuredClone(proposal)
  }

  async rejectProposal(input: {
    accountId: string
    documentId: string
    proposalId: string
    timestamp: string
  }): Promise<StoryDocumentProposalRecord | undefined> {
    const proposal = this.proposals.get(input.proposalId)
    if (
      !proposal || proposal.accountId !== input.accountId || proposal.documentId !== input.documentId ||
      (proposal.status !== 'pending' && proposal.status !== 'conflict')
    ) return undefined
    proposal.status = 'rejected'
    proposal.updatedAt = input.timestamp
    return structuredClone(proposal)
  }

  async applyProposalContent(input: {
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
    const proposal = this.proposals.get(input.proposalId)
    if (!proposal || proposal.accountId !== input.accountId || proposal.documentId !== input.documentId) {
      return { outcome: 'proposal_not_found' }
    }
    if (proposal.status !== 'pending' && proposal.status !== 'conflict') {
      return { outcome: 'proposal_state_conflict', proposal: structuredClone(proposal) }
    }
    const result = await this.replaceContent({
      accountId: input.accountId,
      actorType: input.actorType,
      ...(input.authoredByUserId ? { authoredByUserId: input.authoredByUserId } : {}),
      baseVersion: input.baseVersion,
      changeKind: input.changeKind,
      content: input.content,
      documentId: input.documentId,
      expectedVersion: input.expectedCurrentVersion,
      forceRevision: proposal.batchMetadata?.summary?.reviewRequired === true,
      revisionId: input.revisionId,
      sourceChainKey: proposal.sourceChainKey ?? null,
      sourceMessageId: proposal.sourceMessageId ?? null,
      sourceRunId: proposal.sourceRunId ?? null,
      sourceThreadId: proposal.sourceThreadId ?? null,
      timestamp: input.timestamp,
    })
    if (result.outcome === 'not_found') return { outcome: 'proposal_not_found' }
    if (result.outcome === 'version_conflict') return result
    proposal.status = 'applied'
    proposal.appliedVersion = result.document.version
    proposal.updatedAt = input.timestamp
    return { document: result.document, outcome: 'applied', proposal: structuredClone(proposal) }
  }

  async replaceContent(input: ReplaceStoryDocumentContentInput): Promise<ReplaceStoryDocumentContentResult> {
    const document = this.documents.get(input.documentId)
    if (!document || document.deletedAt || document.accountId !== input.accountId) {
      return { outcome: 'not_found' }
    }
    if (input.expectedVersion !== undefined && document.version !== input.expectedVersion) {
      return { currentVersion: document.version, outcome: 'version_conflict' }
    }
    if (document.content === input.content && !input.forceRevision) {
      if (input.title !== undefined) document.title = input.title
      document.updatedAt = input.timestamp
      return { document: this.publicDocument(document), outcome: 'unchanged' }
    }
    this.revisions.push({
      actorType: document.actorType,
      authoredAt: document.authoredAt,
      ...(document.baseVersion ? { baseVersion: document.baseVersion } : {}),
      changeKind: document.changeKind,
      content: document.content,
      createdAt: input.timestamp,
      documentId: document.id,
      id: input.revisionId,
      ...(document.sourceChainKey ? { sourceChainKey: document.sourceChainKey } : {}),
      ...(document.sourceMessageId ? { sourceMessageId: document.sourceMessageId } : {}),
      ...(document.sourceRunId ? { sourceRunId: document.sourceRunId } : {}),
      ...(document.sourceThreadId ? { sourceThreadId: document.sourceThreadId } : {}),
      version: document.version,
    })
    document.content = input.content
    document.actorType = input.actorType ?? 'human'
    document.authoredAt = input.timestamp
    document.baseVersion = input.baseVersion ?? document.version
    document.changeKind = input.changeKind ?? 'manual'
    if (input.cause) document.cause = structuredClone(input.cause)
    else delete document.cause
    if (input.selection) document.selection = structuredClone(input.selection)
    else delete document.selection
    document.version += 1
    document.updatedAt = input.timestamp
    if (input.title !== undefined) {
      document.title = input.title
    }
    if (input.sourceChainKey === null || input.sourceChainKey === undefined) {
      delete document.sourceChainKey
    } else {
      document.sourceChainKey = input.sourceChainKey
    }
    if (input.sourceMessageId === null || input.sourceMessageId === undefined) {
      delete document.sourceMessageId
    } else {
      document.sourceMessageId = input.sourceMessageId
    }
    if (input.sourceRunId === null || input.sourceRunId === undefined) {
      delete document.sourceRunId
    } else {
      document.sourceRunId = input.sourceRunId
    }
    if (input.sourceThreadId === null || input.sourceThreadId === undefined) {
      delete document.sourceThreadId
    } else {
      document.sourceThreadId = input.sourceThreadId
    }
    return { document: this.publicDocument(document), outcome: 'replaced' }
  }

  async softDeleteDocumentsByEpisode(accountId: string, episodeId: string, timestamp: string): Promise<void> {
    for (const document of this.documents.values()) {
      if (!document.deletedAt && document.accountId === accountId && document.episodeId === episodeId) {
        document.deletedAt = timestamp
        document.updatedAt = timestamp
      }
    }
  }

  // ------------------------------------------------------------------
  // Episode assets
  // ------------------------------------------------------------------

  async deleteLinksByEpisode(accountId: string, episodeId: string): Promise<void> {
    this.links = this.links.filter(
      (link) => !(link.episodeId === episodeId && this.linkAccountMatches(link, accountId)),
    )
  }

  async listLinks(accountId: string, episodeId: string): Promise<EpisodeAssetLink[]> {
    return this.links
      .filter((link) => link.episodeId === episodeId && this.linkAccountMatches(link, accountId))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async removeLink(accountId: string, episodeId: string, storyAssetId: string): Promise<boolean> {
    const before = this.links.length
    this.links = this.links.filter(
      (link) => !(
        link.episodeId === episodeId &&
        link.storyAssetId === storyAssetId &&
        this.linkAccountMatches(link, accountId)
      ),
    )
    return this.links.length < before
  }

  async writeLinkUsages(input: { accountId: string; episodeId: string; storyAssetId: string; usages: EpisodeAssetUsage[];
    replace: boolean; timestamp: string }): Promise<boolean> {
    const link = this.links.find(item => item.episodeId === input.episodeId && item.storyAssetId === input.storyAssetId
      && this.linkAccountMatches(item, input.accountId))
    if (!link) return false
    const usages = mergeEpisodeAssetUsages(input.replace ? [] : link.usages ?? [], input.usages)
    if (usages.length > 300) throw new Error('An episode asset cannot record more than 300 usages.')
    link.usages = structuredClone(usages)
    return true
  }

  async upsertLinks(input: UpsertEpisodeAssetLinksInput): Promise<void> {
    for (const link of input.links) {
      const exists = this.links.some(
        (existing) => existing.episodeId === input.episodeId && existing.storyAssetId === link.storyAssetId,
      )
      if (!exists) {
        this.links.push({
          createdAt: input.timestamp,
          episodeId: input.episodeId,
          source: link.source,
          storyAssetId: link.storyAssetId,
        })
      }
    }
  }

  /**
   * Links carry no account column in the public contract; scope them
   * through their episode's account, mirroring the composite key.
   */
  private linkAccountMatches(link: EpisodeAssetLink, accountId: string): boolean {
    const episode = this.episodes.get(link.episodeId)
    return episode?.accountId === accountId
  }

  private hasDocument(accountId: string, episodeId: string, docType: StoryDocumentType): boolean {
    for (const document of this.documents.values()) {
      if (
        !document.deletedAt &&
        document.accountId === accountId &&
        document.episodeId === episodeId &&
        document.docType === docType
      ) {
        return true
      }
    }
    return false
  }

  private publicDocument(document: StoryDocumentRecord): StoryDocument {
    const { deletedAt: _deletedAt, ...publicDocument } = document
    return structuredClone(publicDocument)
  }

  private publicEpisode(episode: EpisodeRecord): Episode {
    const { deletedAt: _deletedAt, ...publicEpisode } = episode
    return structuredClone(publicEpisode)
  }

  private publicScriptBatch(batch: ScriptBatchStoredRecord): ScriptBatchRecord {
    const { deletedAt: _deletedAt, ...publicBatch } = batch
    return structuredClone(publicBatch)
  }
}

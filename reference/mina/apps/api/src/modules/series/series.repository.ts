import type { StudioOperationRecord } from './studio-operation-record'
import type { StoryboardPromptRevision } from '@mina/contracts/modules/canvas/node-form-revise'
import type { StoryboardVideoSync } from '@mina/contracts/modules/series/storyboard-video-sync'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type {
  Episode,
  EpisodeWithFacts,
} from '@mina/contracts/modules/series/episode'
import type {
  EpisodeAssetLink,
  EpisodeAssetSource,
  EpisodeAssetUsage,
} from '@mina/contracts/modules/series/episode-asset'
import type {
  ScriptBatchOutlineEntry,
  ScriptBatchStatus,
  ScriptBatchSummary,
} from '@mina/contracts/modules/series/script-batch'
import type {
  StoryDocumentActorType,
  StoryDocumentChangeKind,
  StoryDocument,
  StoryDocumentFormat,
  StoryDocumentProposal,
  StoryDocumentProposalDecision,
  StoryDocumentRevision,
  StoryDocumentType,
  StoryDocumentVersion,
} from '@mina/contracts/modules/series/story-document'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

// ---------------------------------------------------------------------------
// Episodes
// ---------------------------------------------------------------------------

export interface CreateEpisodeRecordInput {
  accountId: string
  createdByUserId?: string
  durationTargetSeconds?: number
  episodeNumber: number
  id: string
  projectId: string
  scriptBatchId?: string
  synopsis?: string
  timestamp: string
  title: string
  workflowId: string
}

// ---------------------------------------------------------------------------
// Script batches
// ---------------------------------------------------------------------------

export interface ScriptBatchRecord {
  importSnapshot?: import('@mina/contracts/modules/series/script-batch').ScriptImportSnapshot
  accountId: string
  batchIndex: number
  analysisVersion?: number
  createdAt: string
  deletedAt?: string
  endEpisodeNumber?: number
  id: string
  importNote?: string
  importSource?: 'script_workbench'
  label: string
  lockedAt?: string
  outline: ScriptBatchOutlineEntry[]
  projectId: string
  startEpisodeNumber: number
  status: ScriptBatchStatus
  summary?: ScriptBatchSummary
  updatedAt: string
}

export interface CreateScriptBatchRecordInput {
  importSnapshot?: import('@mina/contracts/modules/series/script-batch').ScriptImportSnapshot
  accountId: string
  batchIndex: number
  id: string
  importNote?: string
  importSource?: 'script_workbench'
  label: string
  projectId: string
  startEpisodeNumber: number
  timestamp: string
}

export interface ScriptBatchesRepositoryPort {
  createScriptBatch(input: CreateScriptBatchRecordInput): Promise<ScriptBatchRecord>
  findScriptBatch(accountId: string, batchId: string): Promise<ScriptBatchRecord | undefined>
  listScriptBatches(accountId: string, projectId: string): Promise<ScriptBatchRecord[]>
  maxScriptBatchIndex(accountId: string, projectId: string): Promise<number>
  updateScriptBatch(input: {
    accountId: string
    batchId: string
    analysisVersion?: number | null
    startEpisodeNumber?: number
    endEpisodeNumber?: number
    lockedAt?: string
    outline?: ScriptBatchOutlineEntry[]
    status?: ScriptBatchStatus
    summary?: ScriptBatchSummary | null
    timestamp: string
  }): Promise<ScriptBatchRecord | undefined>
  softDeleteScriptBatchesByProject(accountId: string, projectId: string, timestamp: string): Promise<void>
}

export interface UpdateEpisodeRecordInput {
  accountId: string
  durationTargetSeconds?: number | null
  episodeId: string
  synopsis?: string | null
  timestamp: string
  title?: string
}

export interface EpisodesRepositoryPort {
  /**
   * Which of these canvases are episode canvases. Project listings use
   * it to keep episode canvases out of the loose-canvas grids: an
   * episode's canvas belongs to its episode, not to the project board.
   */
  listEpisodeWorkflowIds(accountId: string, workflowIds: string[]): Promise<string[]>
  /** Which of these projects have episodes (series projects). */
  listSeriesProjectIds(accountId: string, projectIds: string[]): Promise<string[]>
  createEpisode(input: CreateEpisodeRecordInput): Promise<Episode>
  findEpisode(accountId: string, episodeId: string): Promise<Episode | undefined>
  findEpisodeByNumber(accountId: string, projectId: string, episodeNumber: number): Promise<Episode | undefined>
  findEpisodeByWorkflow(accountId: string, workflowId: string): Promise<Episode | undefined>
  /**
   * Unscoped project reference for route authorization only: the route
   * resolves the owning project, asks the access authorizer for a
   * grant, and then operates under the grant's owner account.
   */
  findEpisodeProjectRef(episodeId: string): Promise<{ projectId: string } | undefined>
  listEpisodes(accountId: string, projectId: string): Promise<Episode[]>
  /** Episodes plus the existence facts the timeline derives stages from. */
  listEpisodesWithFacts(accountId: string, projectId: string): Promise<EpisodeWithFacts[]>
  maxEpisodeNumber(accountId: string, projectId: string): Promise<number>
  countRetiredEpisodes(accountId: string, projectId: string, episodeNumber: number): Promise<number>
  softDeleteEpisode(accountId: string, episodeId: string, timestamp: string): Promise<boolean>
  updateEpisode(input: UpdateEpisodeRecordInput): Promise<Episode | undefined>
}

// ---------------------------------------------------------------------------
// Story documents
// ---------------------------------------------------------------------------

export interface CreateStoryDocumentRecordInput {
  accountId: string
  content: string
  createdByUserId?: string
  batchId?: string
  docType: StoryDocumentType
  episodeId?: string
  format: StoryDocumentFormat
  id: string
  scope: AssetScope
  sourceChainKey?: ChainKey
  sourceMessageId?: string
  sourceRunId?: string
  sourceThreadId?: string
  actorType?: StoryDocumentActorType
  changeKind?: StoryDocumentChangeKind
  baseVersion?: number
  cause?: { documentId: string; version: number }
  selection?: { end: number; start: number; textHash?: string }
  timestamp: string
  title: string
}

export interface ReplaceStoryDocumentContentInput {
  storyboardRevision?: StoryboardPromptRevision
  videoSync?: StoryboardVideoSync
  forceRevision?: boolean
  accountId: string
  content: string
  documentId: string
  /** Omitted for force writes (chain saves). */
  expectedVersion?: number
  /** Id for the appended revision row holding the replaced content. */
  revisionId: string
  sourceChainKey?: ChainKey | null
  sourceMessageId?: string | null
  sourceRunId?: string | null
  sourceThreadId?: string | null
  actorType?: StoryDocumentActorType
  authoredByUserId?: string | null
  baseVersion?: number | null
  cause?: { documentId: string; version: number } | null
  changeKind?: StoryDocumentChangeKind
  selection?: { end: number; start: number; textHash?: string } | null
  timestamp: string
  title?: string
}

export type ReplaceStoryDocumentContentResult =
  | { outcome: 'replaced'; document: StoryDocument }
  | { outcome: 'unchanged'; document: StoryDocument }
  | { outcome: 'version_conflict'; currentVersion: number }
  | { outcome: 'not_found' }

export interface ListStoryDocumentsRecordInput {
  accountId: string
  batchId?: string
  docType?: StoryDocumentType
  episodeId?: string
  scope: AssetScope
}

export interface ListStoryDocumentRevisionsRecordInput {
  accountId: string
  cursor?: string
  documentId: string
  limit: number
}

export interface CreateStoryDocumentProposalRecordInput {
  accountId: string
  baseContentHash?: string
  baseVersion: number
  batchMetadata?: {
    outline?: readonly ScriptBatchOutlineEntry[]
    summary?: ScriptBatchSummary
  }
  documentId: string
  id: string
  proposedContent: string
  selection?: { end: number; start: number; version: number }
  sourceChainKey?: ChainKey
  sourceMessageId?: string
  sourceRunId?: string
  sourceThreadId?: string
  timestamp: string
}

export interface StoryDocumentProposalRecord extends StoryDocumentProposal {
  batchMetadata?: {
    outline?: ScriptBatchOutlineEntry[]
    summary?: ScriptBatchSummary
  }
}

export type ApplyStoryDocumentProposalRecordResult =
  | { outcome: 'applied'; document: StoryDocument; proposal: StoryDocumentProposalRecord
      /** Shots of a per-shot video plan left out because their canvas node changed meanwhile. */
      skippedShotIds?: string[] }
  | { outcome: 'proposal_not_found' }
  | { outcome: 'proposal_state_conflict'; proposal: StoryDocumentProposalRecord }
  | { outcome: 'version_conflict'; currentVersion: number }

export interface StoryDocumentsRepositoryPort {
  createDocument(input: CreateStoryDocumentRecordInput): Promise<StoryDocument>
  /** Records the current version as the accepted one. */
  finalizeDocument(input: {
    accountId: string
    documentId: string
    timestamp: string
  }): Promise<StoryDocument | undefined>
  findDocument(
    accountId: string,
    scope: AssetScope,
    docType: StoryDocumentType,
    episodeId?: string,
    batchId?: string,
  ): Promise<StoryDocument | undefined>
  findDocumentById(accountId: string, documentId: string): Promise<StoryDocument | undefined>
  /** Unscoped scope reference for route authorization only. */
  findDocumentScopeRef(documentId: string): Promise<{ scope: AssetScope } | undefined>
  listDocuments(input: ListStoryDocumentsRecordInput): Promise<StoryDocument[]>
  listRevisions(input: ListStoryDocumentRevisionsRecordInput): Promise<{
    items: StoryDocumentRevision[]
    nextCursor?: string
  }>
  findVersion(accountId: string, documentId: string, version: number): Promise<StoryDocumentVersion | undefined>
  createProposal(input: CreateStoryDocumentProposalRecordInput): Promise<StoryDocumentProposalRecord>
  findProposal(accountId: string, documentId: string, proposalId: string): Promise<StoryDocumentProposalRecord | undefined>
  findProposalBySourceMessage(accountId: string, sourceMessageId: string): Promise<StoryDocumentProposalRecord | undefined>
  updateProposalDecisions(input: {
    accountId: string
    decisions: Record<string, StoryDocumentProposalDecision>
    documentId: string
    proposalId: string
    status?: 'pending' | 'conflict'
    timestamp: string
  }): Promise<StoryDocumentProposalRecord | undefined>
  rejectProposal(input: {
    accountId: string
    documentId: string
    proposalId: string
    timestamp: string
  }): Promise<StoryDocumentProposalRecord | undefined>
  applyProposalContent(input: {
    videoSync?: StoryboardVideoSync
    accountId: string
    actorType: StoryDocumentActorType
    authoredByUserId?: string
    baseVersion: number
    changeKind: StoryDocumentChangeKind
    content: string
    documentId: string
    expectedCurrentVersion: number
    proposalId: string
    revisionId: string
    timestamp: string
  }): Promise<ApplyStoryDocumentProposalRecordResult>
  /**
   * Atomically append the current content as a revision row, bump the
   * version, and replace content/source fields.
   */
  replaceContent(input: ReplaceStoryDocumentContentInput): Promise<ReplaceStoryDocumentContentResult>
  softDeleteDocumentsByEpisode(accountId: string, episodeId: string, timestamp: string): Promise<void>
}

// ---------------------------------------------------------------------------
// Episode assets (usage membership, not ownership)
// ---------------------------------------------------------------------------

export interface UpsertEpisodeAssetLinksInput {
  accountId: string
  episodeId: string
  links: Array<{ source: EpisodeAssetSource; storyAssetId: string }>
  timestamp: string
}

export interface EpisodeAssetsRepositoryPort {
  writeLinkUsages(input: { accountId: string; episodeId: string; storyAssetId: string; usages: EpisodeAssetUsage[];
    replace: boolean; timestamp: string }): Promise<boolean>
  deleteLinksByEpisode(accountId: string, episodeId: string): Promise<void>
  listLinks(accountId: string, episodeId: string): Promise<EpisodeAssetLink[]>
  removeLink(accountId: string, episodeId: string, storyAssetId: string): Promise<boolean>
  /** Insert-if-absent; an existing link keeps its original source. */
  upsertLinks(input: UpsertEpisodeAssetLinksInput): Promise<void>
}

export interface SeriesRepository
  extends EpisodesRepositoryPort,
    ScriptBatchesRepositoryPort,
    StoryDocumentsRepositoryPort,
    EpisodeAssetsRepositoryPort {
  listStudioOperations(accountId: string, projectId: string): Promise<StudioOperationRecord[]>
  findStudioOperation(accountId: string, id: string): Promise<StudioOperationRecord | undefined>
  listRunnableStudioOperations(timestamp: string): Promise<StudioOperationRecord[]>
  saveStudioOperation(record: StudioOperationRecord, expectedRevision?: number): Promise<boolean>
  renumberEpisode(accountId: string, episodeId: string, episodeNumber: number, timestamp: string, renameCanvas?: boolean): Promise<void>
  /** Serialize project mutations and fence AI writes in the same transaction as their effects. */
  withStudioWrite<T>(scope: StudioWriteScope, work: (series: SeriesRepository) => Promise<T>): Promise<T>
}

export interface StudioWriteScope {
  accountId: string
  projectId?: string
  ownership?: { runId: string; attempt: number }
}

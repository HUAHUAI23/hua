import {
  EpisodeSchema,
  EpisodeWithFactsSchema,
  type Episode,
  type EpisodeWithFacts,
} from '@mina/contracts/modules/series/episode'
import {
  EpisodeAssetLinkSchema,
  type EpisodeAssetLink,
} from '@mina/contracts/modules/series/episode-asset'
import {
  StoryDocumentProposalSchema,
  StoryDocumentRevisionSchema,
  StoryDocumentSchema,
  StoryDocumentVersionSchema,
  type StoryDocument,
  type StoryDocumentRevision,
  type StoryDocumentVersion,
} from '@mina/contracts/modules/series/story-document'

import type {
  episodeAssets,
  episodes,
  scriptBatches,
  storyDocumentRevisions,
  storyDocumentProposals,
  storyDocuments,
} from '../../db/schema'
import type { ScriptBatchRecord, StoryDocumentProposalRecord } from './series.repository'

type EpisodeRow = typeof episodes.$inferSelect
type EpisodeAssetRow = typeof episodeAssets.$inferSelect
type ScriptBatchRow = typeof scriptBatches.$inferSelect
type StoryDocumentRow = typeof storyDocuments.$inferSelect
type StoryDocumentRevisionRow = typeof storyDocumentRevisions.$inferSelect
type StoryDocumentProposalRow = typeof storyDocumentProposals.$inferSelect

const toIso = (value: Date): string => value.toISOString()

export const scriptBatchRecordFromRow = (row: ScriptBatchRow): ScriptBatchRecord => ({
  ...(row.analysisVersion !== null ? { analysisVersion: row.analysisVersion } : {}),
  accountId: row.accountId,
  batchIndex: row.batchIndex,
  createdAt: toIso(row.createdAt),
  ...(row.deletedAt ? { deletedAt: toIso(row.deletedAt) } : {}),
  ...(row.endEpisodeNumber ? { endEpisodeNumber: row.endEpisodeNumber } : {}),
  id: row.id,
  ...(row.importNote ? { importNote: row.importNote } : {}),
  ...(row.importSource ? { importSource: row.importSource } : {}),
  ...(row.importSnapshot ? { importSnapshot: row.importSnapshot } : {}),
  label: row.label,
  ...(row.lockedAt ? { lockedAt: toIso(row.lockedAt) } : {}),
  outline: row.outline,
  projectId: row.projectId,
  startEpisodeNumber: row.startEpisodeNumber,
  status: row.status,
  ...(row.summary ? { summary: row.summary } : {}),
  updatedAt: toIso(row.updatedAt),
})

export const episodeFromRow = (row: EpisodeRow): Episode =>
  EpisodeSchema.parse({
    id: row.id,
    accountId: row.accountId,
    ...(row.scriptBatchId ? { scriptBatchId: row.scriptBatchId } : {}),
    projectId: row.projectId,
    episodeNumber: row.episodeNumber,
    title: row.title,
    ...(row.synopsis ? { synopsis: row.synopsis } : {}),
    ...(row.durationTargetSeconds ? { durationTargetSeconds: row.durationTargetSeconds } : {}),
    workflowId: row.workflowId,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  })

export interface EpisodeFactCounters {
  assetCount: number
  hasScript: boolean
  hasStoryboard: boolean
}

export const episodeWithFactsFromRow = (
  row: EpisodeRow,
  facts: EpisodeFactCounters,
): EpisodeWithFacts =>
  EpisodeWithFactsSchema.parse({
    ...episodeFromRow(row),
    assetCount: facts.assetCount,
    hasScript: facts.hasScript,
    hasStoryboard: facts.hasStoryboard,
  })

export const storyDocumentFromRow = (row: StoryDocumentRow): StoryDocument =>
  StoryDocumentSchema.parse({
    id: row.id,
    accountId: row.accountId,
    scope: { id: row.scopeId, type: row.scopeType },
    docType: row.docType,
    ...(row.scriptBatchId ? { batchId: row.scriptBatchId } : {}),
    ...(row.episodeId ? { episodeId: row.episodeId } : {}),
    title: row.title,
    format: row.format,
    content: row.content,
    version: row.version,
    actorType: row.actorType,
    changeKind: row.changeKind,
    ...(row.contentHash ? { contentHash: row.contentHash } : {}),
    ...(row.baseVersion ? { baseVersion: row.baseVersion } : {}),
    ...(row.sourceRunId ? { sourceRunId: row.sourceRunId } : {}),
    authoredAt: toIso(row.authoredAt),
    ...(row.selectionStart !== null && row.selectionEnd !== null
      ? {
          selection: {
            start: row.selectionStart,
            end: row.selectionEnd,
            ...(row.selectionTextHash ? { textHash: row.selectionTextHash } : {}),
          },
        }
      : {}),
    ...(row.causeDocumentId && row.causeVersion
      ? { cause: { documentId: row.causeDocumentId, version: row.causeVersion } }
      : {}),
    ...(row.finalizedVersion ? { finalizedVersion: row.finalizedVersion } : {}),
    ...(row.sourceThreadId ? { sourceThreadId: row.sourceThreadId } : {}),
    ...(row.sourceMessageId ? { sourceMessageId: row.sourceMessageId } : {}),
    ...(row.sourceChainKey ? { sourceChainKey: row.sourceChainKey } : {}),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  })

export const storyDocumentRevisionFromRow = (row: StoryDocumentRevisionRow): StoryDocumentRevision =>
  StoryDocumentRevisionSchema.parse({
    id: row.id,
    documentId: row.documentId,
    version: row.version,
    content: row.content,
    actorType: row.actorType,
    changeKind: row.changeKind,
    ...(row.contentHash ? { contentHash: row.contentHash } : {}),
    ...(row.parentVersion ? { parentVersion: row.parentVersion } : {}),
    ...(row.baseVersion ? { baseVersion: row.baseVersion } : {}),
    ...(row.sourceRunId ? { sourceRunId: row.sourceRunId } : {}),
    authoredAt: toIso(row.authoredAt),
    ...(row.selectionStart !== null && row.selectionEnd !== null
      ? {
          selection: {
            start: row.selectionStart,
            end: row.selectionEnd,
            ...(row.selectionTextHash ? { textHash: row.selectionTextHash } : {}),
          },
        }
      : {}),
    ...(row.causeDocumentId && row.causeVersion
      ? { cause: { documentId: row.causeDocumentId, version: row.causeVersion } }
      : {}),
    ...(row.sourceThreadId ? { sourceThreadId: row.sourceThreadId } : {}),
    ...(row.sourceMessageId ? { sourceMessageId: row.sourceMessageId } : {}),
    ...(row.sourceChainKey ? { sourceChainKey: row.sourceChainKey } : {}),
    createdAt: toIso(row.createdAt),
  })

export const storyDocumentVersionFromCurrentRow = (row: StoryDocumentRow): StoryDocumentVersion =>
  StoryDocumentVersionSchema.parse({
    ...storyDocumentFromRow(row),
    id: `current:${row.id}:${row.version}`,
    documentId: row.id,
    isCurrent: true,
    parentVersion: row.version > 1 ? row.version - 1 : undefined,
  })

export const storyDocumentVersionFromRevisionRow = (row: StoryDocumentRevisionRow): StoryDocumentVersion =>
  StoryDocumentVersionSchema.parse({
    ...storyDocumentRevisionFromRow(row),
    isCurrent: false,
  })

export const storyDocumentProposalFromRow = (row: StoryDocumentProposalRow): StoryDocumentProposalRecord => ({
  ...StoryDocumentProposalSchema.parse({
    accountId: row.accountId,
    ...(row.appliedVersion ? { appliedVersion: row.appliedVersion } : {}),
    ...(row.baseContentHash ? { baseContentHash: row.baseContentHash } : {}),
    baseVersion: row.baseVersion,
    createdAt: toIso(row.createdAt),
    decisions: row.decisions,
    documentId: row.documentId,
    id: row.id,
    proposedContent: row.proposedContent,
    ...(row.selectionStart !== null && row.selectionEnd !== null && row.selectionVersion
      ? {
          selection: {
            end: row.selectionEnd,
            start: row.selectionStart,
            version: row.selectionVersion,
          },
        }
      : {}),
    ...(row.sourceChainKey ? { sourceChainKey: row.sourceChainKey } : {}),
    ...(row.sourceMessageId ? { sourceMessageId: row.sourceMessageId } : {}),
    ...(row.sourceRunId ? { sourceRunId: row.sourceRunId } : {}),
    ...(row.sourceThreadId ? { sourceThreadId: row.sourceThreadId } : {}),
    status: row.status,
    updatedAt: toIso(row.updatedAt),
  }),
  ...(row.batchMetadata ? { batchMetadata: row.batchMetadata } : {}),
})

export const episodeAssetLinkFromRow = (row: EpisodeAssetRow): EpisodeAssetLink =>
  EpisodeAssetLinkSchema.parse({
    episodeId: row.episodeId,
    storyAssetId: row.storyAssetId,
    ...(row.usages ? { usages: row.usages } : {}),
    source: row.source,
    createdAt: toIso(row.createdAt),
  })

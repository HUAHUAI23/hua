import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { ChatDocumentOutlineEntry } from '@mina/contracts/modules/chat'
import type { ScriptBatchSummary } from '@mina/contracts/modules/series/script-batch'
import type {
  ApplyStoryDocumentProposalResponse,
  CreateStoryDocumentInput,
  DocumentTarget,
  ListStoryDocumentRevisionsQuery,
  ListStoryDocumentsQuery,
  SaveStoryDocumentInput,
  StoryDocument,
  StoryDocumentCommit,
  StoryDocumentDiff,
  StoryDocumentFormat,
  StoryDocumentHistoryQuery,
  StoryDocumentProposal,
  StoryDocumentProposalDecision,
  StoryDocumentVersion,
} from '@mina/contracts/modules/series/story-document'
import {
  applyStoryDocumentProposalDecisions,
  computeStoryDocumentDiff,
  mergeStoryDocumentThreeWay,
} from '@mina/contracts/modules/series/document-diff'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import { repairStoryboardShotIds, replaceStoryboardShot } from '@mina/contracts/modules/series/storyboard-edit'
import { normalizeStoryboardText, parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import type { StoryboardVideoSync } from '@mina/contracts/modules/series/storyboard-video-sync'

import { HttpError } from '../../lib/http/http-error'
import { spliceDocumentSelection } from './document-splice'
import { storyDocumentContentHash } from './document-content-hash'
import type { ProjectRepository } from '../projects/projects.repository'
import type { WorkflowDefinitionRepository } from '../workflows/repositories/workflow-definition.repository'
import type { ReplaceStoryDocumentContentResult, SeriesRepository } from './series.repository'
import type { ScriptBatchesService } from './script-batches.service'

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

/** The document format each target doc type is written in. */
export const formatForDocType: Record<DocumentTarget['docType'], StoryDocumentFormat> = {
  episode_script: 'screenplay',
  edit: 'json',
  master_script: 'screenplay',
  script_batch: 'screenplay',
  storyboard: 'storyboard',
}

export interface SaveDocumentFromRunInput {
  videoSync?: StoryboardVideoSync
  accountId: string
  batchMetadata?: {
    outline?: readonly ChatDocumentOutlineEntry[]
    summary?: ScriptBatchSummary
  }
  content: string
  scope: AssetScope
  source: {
    chainKey?: ChainKey
    messageId?: string
    runId?: string
    attempt?: number
    threadId?: string
  }
  target: DocumentTarget
  title?: string
  userId?: string
}

export type SaveDocumentFromRunResult =
  | {
      kind: 'committed'
      document: StoryDocument
      fromVersion: number
      toVersion: number
      stats?: StoryDocumentDiff['stats']
      /** Shots of a per-shot video plan that did not land because their canvas node changed meanwhile. */
      skippedShotIds?: string[]
    }
  | {
      kind: 'proposal'
      document: StoryDocument
      proposal: StoryDocumentProposal
      diff: StoryDocumentDiff
    }

export class StoryDocumentsService {
  constructor(
    private readonly series: SeriesRepository,
    private readonly projects: ProjectRepository,
    private readonly workflowDefinitions: WorkflowDefinitionRepository,
    private readonly scriptBatches?: ScriptBatchesService,
    private readonly notifyStoryboardCanvas?: (document: StoryDocument) => Promise<void>,
  ) {}

  withRepository(series: SeriesRepository): StoryDocumentsService {
    return new StoryDocumentsService(series, this.projects, this.workflowDefinitions, this.scriptBatches?.withRepository(series), this.notifyStoryboardCanvas)
  }

  async listDocuments(accountId: string, query: ListStoryDocumentsQuery): Promise<StoryDocument[]> {
    const scope: AssetScope = { id: query.scopeId, type: query.scopeType }
    await this.requireScope(accountId, scope)
    return this.series.listDocuments({
      accountId,
      scope,
      ...(query.batchId ? { batchId: query.batchId } : {}),
      ...(query.docType ? { docType: query.docType } : {}),
      ...(query.episodeId ? { episodeId: query.episodeId } : {}),
    })
  }

  async getDocument(accountId: string, documentId: string): Promise<StoryDocument> {
    return this.requireDocument(accountId, documentId)
  }

  /** Unscoped scope reference for route authorization only. */
  async findDocumentScopeRef(documentId: string): Promise<{ scope: AssetScope } | undefined> {
    return this.series.findDocumentScopeRef(documentId)
  }

  /** The current document in one slot, or undefined when none exists. */
  async findCurrentDocument(
    accountId: string,
    scope: AssetScope,
    docType: DocumentTarget['docType'],
    episodeId?: string,
    batchId?: string,
  ): Promise<StoryDocument | undefined> {
    return this.series.findDocument(accountId, scope, docType, episodeId, batchId)
  }

  async findStoryboardForWorkflow(accountId: string, workflowId: string): Promise<StoryDocument | undefined> {
    const episode = await this.series.findEpisodeByWorkflow(accountId, workflowId)
    const scope = await this.resolveThreadScope(accountId, { workflowId })
    return scope ? this.series.findDocument(accountId, scope, 'storyboard', episode?.id) : undefined
  }

  async createDocument(
    accountId: string,
    userId: string | undefined,
    input: CreateStoryDocumentInput,
  ): Promise<StoryDocument> {
    if (input.docType === 'script_batch' || (input.docType === 'master_script' && input.content.trim())) {
      throw new HttpError(409, 'STORY_DOCUMENT_READ_ONLY', {
        fallbackMessage: 'Project script documents are managed through script batches.',
      })
    }
    await this.requireScope(accountId, input.scope)
    await this.requireTargetSlot(accountId, input.scope, input.docType, input.episodeId, input.batchId)
    const existing = await this.series.findDocument(
      accountId,
      input.scope,
      input.docType,
      input.episodeId,
      input.batchId,
    )
    if (existing) {
      throw new HttpError(409, 'STORY_DOCUMENT_ALREADY_EXISTS', {
        fallbackMessage: 'A current document already exists for this slot.',
      })
    }
    return this.series.createDocument({
      accountId,
      ...(input.batchId ? { batchId: input.batchId } : {}),
      content: input.docType === 'storyboard' ? repairStoryboardShotIds('', input.content).content : input.content,
      ...(userId ? { createdByUserId: userId } : {}),
      docType: input.docType,
      ...(input.episodeId ? { episodeId: input.episodeId } : {}),
      format: input.format,
      id: createId('doc'),
      scope: input.scope,
      timestamp: nowIso(),
      title: input.title,
    })
  }

  async saveDocument(
    accountId: string,
    documentId: string,
    input: SaveStoryDocumentInput,
    userId?: string,
  ): Promise<StoryDocument> {
    const document = await this.requireDocument(accountId, documentId)
    const saved = await this.series.withStudioWrite({ accountId, ...(document.scope.type === 'project' ? { projectId: document.scope.id } : {}) },
      series => this.withRepository(series).saveDocumentLocked(accountId, documentId, input, userId))
    await this.notifyStoryboardCanvas?.(saved)
    return saved
  }

  private async saveDocumentLocked(accountId: string, documentId: string, input: SaveStoryDocumentInput, userId?: string): Promise<StoryDocument> {
    const current = await this.requireDocument(accountId, documentId)
    const revision = input.storyboardRevision
    if (revision) {
      const parsed = parseStoryboardProtocol(current.content)
      const shot = parsed.value.find(entry => entry.shotId === revision.shotId)
      if (current.docType !== 'storyboard' || revision.documentId !== documentId || !parsed.ok || !shot
        || current.version !== revision.baseVersion || input.expectedVersion !== revision.baseVersion
        || shot.body !== revision.beforeBody) throw this.versionConflict(current.version)
      const replacement = replaceStoryboardShot(current.content, revision.shotId, {
        body: revision.body, ...(shot.title ? { title: shot.title } : {}),
        ...(shot.duration?.kind === 'seconds' ? { durationSeconds: shot.duration.seconds } : {}),
      })
      if (!replacement.ok || replacement.content !== input.content) throw new HttpError(400, 'STORYBOARD_VIDEO_CONFLICT', {
        fallbackMessage: 'A node prompt revision may only update its bound shot.', messageKey: 'api_error_storyboard_video_conflict',
      })
    }
    if (current.docType === 'master_script') {
      throw new HttpError(409, 'STORY_DOCUMENT_READ_ONLY', {
        fallbackMessage: 'The master script is a read-only projection of script batches.',
      })
    }
    if (current.docType === 'script_batch') {
      if (!current.batchId || !this.scriptBatches) {
        throw new HttpError(409, 'SCRIPT_BATCH_INVALID', { fallbackMessage: 'The script batch is unavailable.' })
      }
      await this.scriptBatches.requireEditable(accountId, current.batchId)
    }
    // `[sh_*]` binds a shot to the canvas node that produces it, and it sits in
    // the middle of text the author edits by hand. An edit that drops one, or
    // that copies a block and its id along with it, must not decide identity:
    // the marker is restored from the same position, and a duplicate becomes a
    // new shot. Everything else in the text is left exactly as written.
    const content = current.docType === 'storyboard'
      ? repairStoryboardShotIds(current.content, input.content).content
      : input.content
    const result = await this.series.replaceContent({
      accountId,
      content,
      documentId,
      ...(revision ? { storyboardRevision: revision, forceRevision: true } : {}),
      expectedVersion: input.expectedVersion ?? current.version,
      revisionId: createId('docrev'),
      // A hand edit clears chain/source attribution: the breakdown
      // protection reads this to treat the script as refined.
      sourceChainKey: null,
      sourceMessageId: null,
      sourceRunId: null,
      sourceThreadId: null,
      actorType: 'human',
      ...(userId ? { authoredByUserId: userId } : {}),
      baseVersion: current.version,
      changeKind: 'manual',
      timestamp: nowIso(),
      ...(input.title !== undefined ? { title: input.title } : {}),
    })
    if (result.outcome === 'not_found') {
      throw this.documentNotFound()
    }
    if (result.outcome === 'version_conflict') {
      throw new HttpError(409, 'STORY_DOCUMENT_VERSION_CONFLICT', {
        fallbackMessage: 'The document has a newer version.',
        params: { currentVersion: result.currentVersion },
      })
    }
    if (result.outcome === 'replaced' && current.docType === 'script_batch' && current.batchId && this.scriptBatches) {
      await this.scriptBatches.recordManualEdit(accountId, current.batchId)
    }
    return result.document
  }

  /** Accept a current episode document version as final. */
  async finalizeDocument(accountId: string, documentId: string): Promise<StoryDocument> {
    const current = await this.requireDocument(accountId, documentId)
    if (current.docType === 'master_script' || current.docType === 'script_batch') {
      throw new HttpError(409, 'STORY_DOCUMENT_READ_ONLY', {
        fallbackMessage: 'Script batch lifecycle is managed by episode breakdown.',
      })
    }
    // Saving a half-written storyboard is ordinary work, so saves stay open and
    // the stage reports what is wrong. Confirming one needs shots to compile; a
    // damaged block among readable shots is reported, it does not hold the rest.
    if (current.docType === 'storyboard') {
      const parsed = parseStoryboardProtocol(normalizeStoryboardText(current.content))
      if (!parsed.value.length) {
        throw new HttpError(422, 'STORYBOARD_PROTOCOL_INVALID', {
          fallbackMessage: parsed.errors.map((error) => `Line ${error.line}: ${error.message}`).join(' '),
        })
      }
    }
    const finalized = await this.series.finalizeDocument({
      accountId,
      documentId,
      timestamp: nowIso(),
    })
    if (!finalized) {
      throw this.documentNotFound()
    }
    return finalized
  }

  async listRevisions(accountId: string, documentId: string, query: ListStoryDocumentRevisionsQuery) {
    await this.requireDocument(accountId, documentId)
    return this.series.listRevisions({
      accountId,
      ...(query.cursor ? { cursor: query.cursor } : {}),
      documentId,
      limit: query.limit,
    })
  }

  async listHistory(accountId: string, documentId: string, query: StoryDocumentHistoryQuery) {
    const current = await this.requireDocument(accountId, documentId)
    if (query.cursor && !/^[1-9]\d*$/.test(query.cursor)) {
      throw new HttpError(400, 'STORY_DOCUMENT_HISTORY_CURSOR_INVALID', {
        fallbackMessage: 'The document history cursor is invalid.',
      })
    }
    const includeCurrent = !query.cursor
    if (includeCurrent && query.limit === 1) {
      return {
        items: [this.commitFromCurrent(current)],
        ...(current.version > 1 ? { nextCursor: String(current.version) } : {}),
      }
    }
    const revisionLimit = query.limit - (includeCurrent ? 1 : 0)
    const revisions = await this.series.listRevisions({
      accountId,
      ...(query.cursor ? { cursor: query.cursor } : {}),
      documentId,
      limit: revisionLimit,
    })
    return {
      items: [
        ...(includeCurrent ? [this.commitFromCurrent(current)] : []),
        ...revisions.items.map((revision) => ({
          actorType: revision.actorType ?? 'system' as const,
          authoredAt: revision.authoredAt ?? revision.createdAt,
          ...(revision.baseVersion ? { baseVersion: revision.baseVersion } : {}),
          ...(revision.cause ? { cause: revision.cause } : {}),
          changeKind: revision.changeKind ?? 'created' as const,
          ...(revision.contentHash ? { contentHash: revision.contentHash } : {}),
          documentId,
          id: revision.id,
          isCurrent: false,
          ...(revision.parentVersion ? { parentVersion: revision.parentVersion } : {}),
          ...(revision.selection ? { selection: revision.selection } : {}),
          ...(revision.sourceChainKey ? { sourceChainKey: revision.sourceChainKey } : {}),
          ...(revision.sourceMessageId ? { sourceMessageId: revision.sourceMessageId } : {}),
          ...(revision.sourceRunId ? { sourceRunId: revision.sourceRunId } : {}),
          ...(revision.sourceThreadId ? { sourceThreadId: revision.sourceThreadId } : {}),
          version: revision.version,
        })),
      ],
      ...(revisions.nextCursor ? { nextCursor: revisions.nextCursor } : {}),
    }
  }

  async getVersion(accountId: string, documentId: string, version: number): Promise<StoryDocumentVersion> {
    await this.requireDocument(accountId, documentId)
    const item = await this.series.findVersion(accountId, documentId, version)
    if (!item) {
      throw new HttpError(404, 'STORY_DOCUMENT_VERSION_NOT_FOUND', {
        fallbackMessage: 'Story document version not found.',
      })
    }
    return item
  }

  async getDiff(
    accountId: string,
    documentId: string,
    fromVersion: number,
    toVersion: number,
  ): Promise<StoryDocumentDiff> {
    const document = await this.requireDocument(accountId, documentId)
    const [from, to] = await Promise.all([
      fromVersion === 0 ? Promise.resolve(undefined) : this.getVersion(accountId, documentId, fromVersion),
      this.getVersion(accountId, documentId, toVersion),
    ])
    return computeStoryDocumentDiff({
      after: to.content,
      before: from?.content ?? '',
      format: document.format,
      fromVersion,
      toVersion,
    })
  }

  async restoreVersion(
    accountId: string,
    documentId: string,
    sourceVersion: number,
    expectedCurrentVersion: number,
    userId?: string,
  ): Promise<StoryDocument> {
    const document = await this.requireDocument(accountId, documentId)
    const restored = await this.series.withStudioWrite({ accountId, ...(document.scope.type === 'project' ? { projectId: document.scope.id } : {}) },
      series => this.withRepository(series).restoreVersionLocked(accountId, documentId, sourceVersion, expectedCurrentVersion, userId))
    await this.notifyStoryboardCanvas?.(restored)
    return restored
  }

  private async restoreVersionLocked(accountId: string, documentId: string, sourceVersion: number, expectedCurrentVersion: number, userId?: string): Promise<StoryDocument> {
    const current = await this.requireDocument(accountId, documentId)
    if (current.docType === 'master_script') {
      throw new HttpError(409, 'STORY_DOCUMENT_READ_ONLY', {
        fallbackMessage: 'The master script is a read-only projection of script batches.',
      })
    }
    if (current.docType === 'script_batch') {
      if (!current.batchId || !this.scriptBatches) {
        throw new HttpError(409, 'SCRIPT_BATCH_INVALID', { fallbackMessage: 'The script batch is unavailable.' })
      }
      await this.scriptBatches.requireEditable(accountId, current.batchId)
    }
    const source = await this.getVersion(accountId, documentId, sourceVersion)
    const result = await this.series.replaceContent({
      accountId,
      actorType: 'human',
      ...(userId ? { authoredByUserId: userId } : {}),
      baseVersion: current.version,
      cause: { documentId, version: sourceVersion },
      changeKind: 'restore',
      content: source.content,
      documentId,
      expectedVersion: expectedCurrentVersion,
      revisionId: createId('docrev'),
      sourceChainKey: null,
      sourceMessageId: null,
      sourceRunId: null,
      sourceThreadId: null,
      timestamp: nowIso(),
    })
    const restored = this.requireReplaceResult(result)
    if (result.outcome === 'replaced' && current.docType === 'script_batch' && current.batchId && this.scriptBatches) {
      await this.scriptBatches.recordManualEdit(accountId, current.batchId)
    }
    return restored
  }

  async getProposal(accountId: string, documentId: string, proposalId: string): Promise<StoryDocumentProposal> {
    await this.requireDocument(accountId, documentId)
    const proposal = await this.series.findProposal(accountId, documentId, proposalId)
    if (!proposal) throw this.proposalNotFound()
    return proposal
  }

  async updateProposalDecisions(
    accountId: string,
    documentId: string,
    proposalId: string,
    decisions: Record<string, StoryDocumentProposalDecision>,
  ): Promise<StoryDocumentProposal> {
    const [document, proposal] = await Promise.all([
      this.requireDocument(accountId, documentId),
      this.getProposal(accountId, documentId, proposalId),
    ])
    this.requireProposalReviewable(proposal)
    const base = await this.getVersion(accountId, documentId, proposal.baseVersion)
    const diff = computeStoryDocumentDiff({
      after: proposal.proposedContent,
      before: base.content,
      format: document.format,
      fromVersion: proposal.baseVersion,
      toVersion: proposal.baseVersion + 1,
    })
    const validIds = new Set(diff.hunks.map((hunk) => hunk.id))
    for (const id of Object.keys(decisions)) {
      if (!validIds.has(id)) {
        throw new HttpError(400, 'STORY_DOCUMENT_PROPOSAL_HUNK_INVALID', {
          fallbackMessage: 'The proposal contains an unknown change block.',
        })
      }
    }
    const updated = await this.series.updateProposalDecisions({
      accountId,
      decisions: { ...proposal.decisions, ...decisions },
      documentId,
      proposalId,
      status: 'pending',
      timestamp: nowIso(),
    })
    if (!updated) throw this.proposalNotFound()
    return updated
  }

  async rejectProposal(accountId: string, documentId: string, proposalId: string): Promise<StoryDocumentProposal> {
    const proposal = await this.getProposal(accountId, documentId, proposalId)
    this.requireProposalReviewable(proposal)
    const rejected = await this.series.rejectProposal({
      accountId,
      documentId,
      proposalId,
      timestamp: nowIso(),
    })
    if (!rejected) throw this.proposalNotFound()
    return rejected
  }

  async applyProposal(
    accountId: string,
    documentId: string,
    proposalId: string,
    expectedCurrentVersion: number,
    userId?: string,
    resolvedContent?: string,
  ): Promise<ApplyStoryDocumentProposalResponse> {
    const document = await this.requireDocument(accountId, documentId)
    const result = await this.series.withStudioWrite({ accountId, ...(document.scope.type === 'project' ? { projectId: document.scope.id } : {}) },
      series => this.withRepository(series).applyProposalLocked(accountId, documentId, proposalId, expectedCurrentVersion, userId, resolvedContent))
    if (result.outcome === 'applied') await this.notifyStoryboardCanvas?.(result.item)
    return result
  }

  private async applyProposalLocked(accountId: string, documentId: string, proposalId: string, expectedCurrentVersion: number, userId?: string, resolvedContent?: string): Promise<ApplyStoryDocumentProposalResponse> {
    const [current, proposal] = await Promise.all([
      this.requireDocument(accountId, documentId),
      this.getProposal(accountId, documentId, proposalId),
    ])
    this.requireProposalReviewable(proposal)
    if (current.docType === 'script_batch') {
      if (!current.batchId || !this.scriptBatches) {
        throw new HttpError(409, 'SCRIPT_BATCH_INVALID', { fallbackMessage: 'The script batch is unavailable.' })
      }
      await this.scriptBatches.requireEditable(accountId, current.batchId)
    }
    if (current.version !== expectedCurrentVersion) {
      throw this.versionConflict(current.version)
    }
    const base = await this.getVersion(accountId, documentId, proposal.baseVersion)
    let acceptedContent = resolvedContent
    if (acceptedContent === undefined) {
      const diff = computeStoryDocumentDiff({
        after: proposal.proposedContent,
        before: base.content,
        format: current.format,
        fromVersion: proposal.baseVersion,
        toVersion: proposal.baseVersion + 1,
      })
      const decided = applyStoryDocumentProposalDecisions({
        baseContent: base.content,
        decisions: proposal.decisions,
        diff,
      })
      if (decided.pendingHunkIds.length > 0 || decided.content === undefined) {
        throw new HttpError(409, 'STORY_DOCUMENT_PROPOSAL_PENDING_DECISIONS', {
          fallbackMessage: 'Review every change block before applying the proposal.',
          params: { pendingCount: decided.pendingHunkIds.length },
        })
      }
      acceptedContent = decided.content
    }
    if (resolvedContent === undefined) {
      const merge = mergeStoryDocumentThreeWay({
        base: base.content,
        current: current.content,
        format: current.format,
        proposed: acceptedContent,
      })
      if (merge.outcome === 'conflict') {
        const conflictProposal = await this.series.updateProposalDecisions({
          accountId,
          decisions: proposal.decisions,
          documentId,
          proposalId,
          status: 'conflict',
          timestamp: nowIso(),
        })
        return {
          baseContent: base.content,
          conflicts: merge.conflicts,
          currentContent: current.content,
          currentVersion: current.version,
          outcome: 'conflict',
          proposal: conflictProposal ?? proposal,
          proposedContent: acceptedContent,
        }
      }
      acceptedContent = merge.content
    }
    const result = await this.series.applyProposalContent({
      accountId,
      actorType: resolvedContent === undefined ? 'ai' : 'human',
      ...(userId ? { authoredByUserId: userId } : {}),
      baseVersion: proposal.baseVersion,
      changeKind: resolvedContent !== undefined
        ? 'merge'
        : proposal.selection
          ? 'selection'
          : current.version === proposal.baseVersion ? 'ai' : 'merge',
      content: acceptedContent,
      documentId,
      expectedCurrentVersion,
      proposalId,
      revisionId: createId('docrev'),
      timestamp: nowIso(),
    })
    if (result.outcome === 'version_conflict') throw this.versionConflict(result.currentVersion)
    if (result.outcome === 'proposal_not_found') throw this.proposalNotFound()
    if (result.outcome === 'proposal_state_conflict') {
      throw new HttpError(409, 'STORY_DOCUMENT_PROPOSAL_STATE_CONFLICT', {
        fallbackMessage: 'The proposal has already been resolved.',
      })
    }
    if (current.docType === 'script_batch' && current.batchId && this.scriptBatches) {
      await this.scriptBatches.recordNormalizedOutput({
        accountId,
        batchId: current.batchId,
        ...(result.proposal.batchMetadata?.outline ? { outline: result.proposal.batchMetadata.outline } : {}),
        ...(result.proposal.batchMetadata?.summary ? { summary: result.proposal.batchMetadata.summary } : {}),
      })
    }
    return { item: result.document, outcome: 'applied' }
  }

  /**
   * Automatically commit AI edits and archive the previous version. The
   * proposal is a durable receipt, or a recovery surface for overlapping edits.
   */
  async saveFromRun(input: SaveDocumentFromRunInput): Promise<SaveDocumentFromRunResult> {
    const saved = await this.series.withStudioWrite({
      accountId: input.accountId,
      ...(input.scope.type === 'project' ? { projectId: input.scope.id } : {}),
      ...(input.source.runId && input.source.attempt !== undefined
        ? { ownership: { runId: input.source.runId, attempt: input.source.attempt } } : {}),
    }, (series) => this.withRepository(series).saveFromRunLocked(input))
    if (saved.kind === 'committed') await this.notifyStoryboardCanvas?.(saved.document)
    return saved
  }

  private async saveFromRunLocked(input: SaveDocumentFromRunInput): Promise<SaveDocumentFromRunResult> {
    // Selection validity was checked before generation. Splice against the
    // version the AI read, then merge with any edits made while it was working.
    const { selection: _selection, ...targetSlot } = input.target
    await this.validateTargetForRun(input.accountId, input.scope, targetSlot)
    const existing = await this.series.findDocument(
      input.accountId,
      input.scope,
      input.target.docType,
      input.target.episodeId,
      input.target.batchId,
    )
    if (!existing) {
      const created = await this.series.createDocument({
        accountId: input.accountId,
        ...(input.target.batchId ? { batchId: input.target.batchId } : {}),
        content: input.content,
        ...(input.userId ? { createdByUserId: input.userId } : {}),
        docType: input.target.docType,
        ...(input.target.episodeId ? { episodeId: input.target.episodeId } : {}),
        format: formatForDocType[input.target.docType],
        id: createId('doc'),
        scope: input.scope,
        ...(input.source.chainKey ? { sourceChainKey: input.source.chainKey } : {}),
        ...(input.source.messageId ? { sourceMessageId: input.source.messageId } : {}),
        ...(input.source.runId ? { sourceRunId: input.source.runId } : {}),
        ...(input.source.threadId ? { sourceThreadId: input.source.threadId } : {}),
        timestamp: nowIso(),
        title: input.title ?? this.defaultTitle(input.target),
      })
      await this.afterRunWrite(input)
      return { document: created, fromVersion: 0, kind: 'committed', toVersion: created.version }
    }
    const receipt = input.source.messageId
      ? await this.series.findProposalBySourceMessage(input.accountId, input.source.messageId)
      : undefined
    if (!receipt && input.source.messageId && existing.version > 1) {
      const initial = await this.series.findVersion(input.accountId, existing.id, 1)
      if (initial?.sourceMessageId === input.source.messageId) {
        return { document: existing, fromVersion: 0, kind: 'committed', toVersion: 1 }
      }
    }
    if (receipt?.status === 'applied' && receipt.appliedVersion) {
      const applied = await this.series.findVersion(input.accountId, existing.id, receipt.appliedVersion)
      const fromVersion = applied?.sourceMessageId === receipt.sourceMessageId
        ? Math.max(0, receipt.appliedVersion - 1)
        : receipt.appliedVersion
      // Repair an interrupted projection update, but never replay old metadata
      // over a later human edit or rollback.
      if (existing.version === receipt.appliedVersion) {
        await this.afterRunWrite({ ...input, batchMetadata: existing.content === receipt.proposedContent ? receipt.batchMetadata ?? {} : {} })
      }
      const before = fromVersion > 0 ? await this.series.findVersion(input.accountId, existing.id, fromVersion) : undefined
      return {
        document: existing,
        fromVersion,
        kind: 'committed',
        ...(applied ? { stats: computeStoryDocumentDiff({
          after: applied.content,
          before: before?.content ?? '',
          format: existing.format,
          fromVersion,
          toVersion: receipt.appliedVersion,
        }).stats } : {}),
        toVersion: receipt.appliedVersion,
      }
    }
    // Retrying the initial creation must not create another revision.
    if (input.source.messageId && existing.sourceMessageId === input.source.messageId) {
      await this.afterRunWrite(input)
      return { document: existing, fromVersion: 0, kind: 'committed', toVersion: existing.version }
    }
    const baseVersion = receipt?.baseVersion ?? input.target.baseVersion ?? input.target.selection?.version ?? existing.version
    if (input.videoSync && (input.videoSync.documentId !== existing.id || input.videoSync.baseVersion !== baseVersion || existing.version !== baseVersion)) {
      throw this.versionConflict(existing.version)
    }
    const base = await this.series.findVersion(input.accountId, existing.id, baseVersion)
    if (!base) {
      throw new HttpError(409, 'STORY_DOCUMENT_BASE_VERSION_MISSING', {
        fallbackMessage: 'The version read by the AI is no longer available.',
      })
    }
    let content = input.content
    if (input.target.selection) {
      const spliced = spliceDocumentSelection({
        currentContent: base.content,
        currentVersion: base.version,
        replacement: input.content,
        selection: input.target.selection,
      })
      if (spliced.outcome !== 'replaced') {
        throw new HttpError(409, 'STORY_DOCUMENT_SELECTION_STALE', {
          fallbackMessage: 'The selected range no longer matches the current document.',
        })
      }
      content = spliced.content
    }
    // A selection rewrite is the one path that hands back part of a document:
    // the chain validates a whole storyboard it wrote, but a model editing three
    // lines can drop the `[sh_*]` marker inside them. Same rule as a hand edit —
    // the edit changes the text, never the identities.
    if (existing.docType === 'storyboard') {
      content = repairStoryboardShotIds(base.content, content).content
    }
    let proposal = receipt ?? await this.series.createProposal({
      accountId: input.accountId,
      baseContentHash: base.contentHash ?? await storyDocumentContentHash(base.content),
      baseVersion,
      ...(input.batchMetadata ? { batchMetadata: input.batchMetadata } : {}),
      documentId: existing.id,
      id: createId('docprop'),
      proposedContent: content,
      ...(input.target.selection ? { selection: input.target.selection } : {}),
      ...(input.source.chainKey ? { sourceChainKey: input.source.chainKey } : {}),
      ...(input.source.messageId ? { sourceMessageId: input.source.messageId } : {}),
      ...(input.source.runId ? { sourceRunId: input.source.runId } : {}),
      ...(input.source.threadId ? { sourceThreadId: input.source.threadId } : {}),
      timestamp: nowIso(),
    })
    this.requireProposalReviewable(proposal)
    let current = existing
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const merge = mergeStoryDocumentThreeWay({
        base: base.content,
        current: current.content,
        format: current.format,
        proposed: proposal.proposedContent,
      })
      if (merge.outcome === 'conflict') break
      const result = await this.series.applyProposalContent({
        ...(input.videoSync ? { videoSync: input.videoSync } : {}),
        accountId: input.accountId,
        actorType: 'ai',
        ...(input.userId ? { authoredByUserId: input.userId } : {}),
        baseVersion: proposal.baseVersion,
        changeKind: current.version !== proposal.baseVersion ? 'merge' : proposal.selection ? 'selection' : 'ai',
        content: merge.content,
        documentId: current.id,
        expectedCurrentVersion: current.version,
        proposalId: proposal.id,
        revisionId: createId('docrev'),
        timestamp: nowIso(),
      })
      if (result.outcome === 'applied') {
        await this.afterRunWrite({ ...input, batchMetadata: merge.content === proposal.proposedContent ? proposal.batchMetadata ?? {} : {} })
        return {
          document: result.document,
          fromVersion: current.version,
          kind: 'committed',
          stats: computeStoryDocumentDiff({
            after: result.document.content,
            before: current.content,
            format: current.format,
            fromVersion: current.version,
            toVersion: result.document.version,
          }).stats,
          toVersion: result.document.version,
          ...(result.skippedShotIds?.length ? { skippedShotIds: result.skippedShotIds } : {}),
        }
      }
      if (result.outcome === 'proposal_not_found') throw this.proposalNotFound()
      if (result.outcome === 'proposal_state_conflict') {
        // Another terminal-commit attempt may have finished the same receipt.
        const settled = await this.series.findProposal(input.accountId, current.id, proposal.id)
        if (settled?.status === 'applied') return this.saveFromRun(input)
        this.requireProposalReviewable(settled ?? proposal)
      }
      current = await this.requireDocument(input.accountId, current.id)
      if (input.videoSync) throw this.versionConflict(current.version)
    }
    // Never silently overwrite concurrent author changes. The AI result remains
    // available in chat and can be resolved against the current document.
    proposal = await this.series.updateProposalDecisions({
      accountId: input.accountId,
      decisions: proposal.decisions,
      documentId: current.id,
      proposalId: proposal.id,
      status: 'conflict',
      timestamp: nowIso(),
    }) ?? proposal
    return {
      diff: computeStoryDocumentDiff({
        after: proposal.proposedContent,
        before: base.content,
        format: existing.format,
        fromVersion: baseVersion,
        toVersion: baseVersion + 1,
      }),
      document: current,
      kind: 'proposal',
      proposal,
    }
  }

  /**
   * The document scope a thread resolves to: its project for
   * project-level threads, otherwise the canvas's asset scope (project
   * membership first, standalone workflow otherwise).
   */
  async resolveThreadScope(
    accountId: string,
    thread: { projectId?: string; workflowId?: string },
  ): Promise<AssetScope | undefined> {
    if (thread.projectId) {
      return { id: thread.projectId, type: 'project' }
    }
    if (!thread.workflowId) {
      return undefined
    }
    const membership = await this.projects.findWorkflowMembership(accountId, thread.workflowId)
    return membership
      ? { id: membership.projectId, type: 'project' }
      : { id: thread.workflowId, type: 'workflow' }
  }

  /** Reject invalid, cross-project, read-only, or locked AI targets before model work begins. */
  async validateTargetForRun(accountId: string, scope: AssetScope, target: DocumentTarget, options?: { readOnly?: boolean }): Promise<void> {
    if (target.docType === 'master_script') {
      throw new HttpError(409, 'STORY_DOCUMENT_READ_ONLY', {
        fallbackMessage: 'The master script cannot be an AI write target.',
      })
    }
    await this.requireScope(accountId, scope)
    await this.requireTargetSlot(accountId, scope, target.docType, target.episodeId, target.batchId)
    if (target.docType === 'script_batch') {
      if (!target.batchId || !this.scriptBatches) {
        throw new HttpError(409, 'SCRIPT_BATCH_INVALID', { fallbackMessage: 'The script batch is unavailable.' })
      }
      if (!options?.readOnly) await this.scriptBatches.requireEditable(accountId, target.batchId)
    }
    if (target.selection) {
      const document = await this.series.findDocument(
        accountId,
        scope,
        target.docType,
        target.episodeId,
        target.batchId,
      )
      if (
        !document ||
        document.version !== target.selection.version ||
        target.selection.end > document.content.length
      ) {
        throw new HttpError(409, 'STORY_DOCUMENT_SELECTION_STALE', {
          fallbackMessage: 'The selected range no longer matches the current document.',
        })
      }
    }
  }

  private defaultTitle(target: DocumentTarget): string {
    switch (target.docType) {
      case 'master_script':
        return 'Master script'
      case 'script_batch':
        return 'Script batch'
      case 'episode_script':
        return 'Episode script'
      default:
        return 'Storyboard'
    }
  }

  private documentNotFound(): HttpError {
    return new HttpError(404, 'STORY_DOCUMENT_NOT_FOUND', {
      fallbackMessage: 'Story document not found.',
    })
  }

  private proposalNotFound(): HttpError {
    return new HttpError(404, 'STORY_DOCUMENT_PROPOSAL_NOT_FOUND', {
      fallbackMessage: 'Story document proposal not found.',
    })
  }

  private versionConflict(currentVersion: number): HttpError {
    return new HttpError(409, 'STORY_DOCUMENT_VERSION_CONFLICT', {
      fallbackMessage: 'The document has a newer version.',
      params: { currentVersion },
    })
  }

  private requireProposalReviewable(proposal: StoryDocumentProposal): void {
    if (proposal.status !== 'pending' && proposal.status !== 'conflict') {
      throw new HttpError(409, 'STORY_DOCUMENT_PROPOSAL_STATE_CONFLICT', {
        fallbackMessage: 'The proposal has already been resolved.',
      })
    }
  }

  private requireReplaceResult(result: ReplaceStoryDocumentContentResult): StoryDocument {
    if (result.outcome === 'not_found') throw this.documentNotFound()
    if (result.outcome === 'version_conflict') throw this.versionConflict(result.currentVersion)
    return result.document
  }

  private commitFromCurrent(document: StoryDocument): StoryDocumentCommit {
    return {
      actorType: document.actorType ?? 'system',
      authoredAt: document.authoredAt ?? document.updatedAt,
      ...(document.baseVersion ? { baseVersion: document.baseVersion } : {}),
      ...(document.cause ? { cause: document.cause } : {}),
      changeKind: document.changeKind ?? 'created',
      ...(document.contentHash ? { contentHash: document.contentHash } : {}),
      documentId: document.id,
      id: `current:${document.id}:${document.version}`,
      isCurrent: true,
      ...(document.version > 1 ? { parentVersion: document.version - 1 } : {}),
      ...(document.selection ? { selection: document.selection } : {}),
      ...(document.sourceChainKey ? { sourceChainKey: document.sourceChainKey } : {}),
      ...(document.sourceMessageId ? { sourceMessageId: document.sourceMessageId } : {}),
      ...(document.sourceRunId ? { sourceRunId: document.sourceRunId } : {}),
      ...(document.sourceThreadId ? { sourceThreadId: document.sourceThreadId } : {}),
      version: document.version,
    }
  }

  private async requireDocument(accountId: string, documentId: string): Promise<StoryDocument> {
    const document = await this.series.findDocumentById(accountId, documentId)
    if (!document) {
      throw this.documentNotFound()
    }
    return document
  }

  private async requireTargetSlot(
    accountId: string,
    scope: AssetScope,
    docType: DocumentTarget['docType'],
    episodeId: string | undefined,
    batchId: string | undefined,
  ): Promise<void> {
    if (docType === 'master_script') {
      if (episodeId || batchId) {
        throw new HttpError(400, 'STORY_DOCUMENT_TARGET_INVALID', {
          fallbackMessage: 'Master script documents are not episode or batch scoped.',
        })
      }
      return
    }
    if (docType === 'script_batch') {
      if (!batchId || episodeId || scope.type !== 'project' || !this.scriptBatches) {
        throw new HttpError(400, 'STORY_DOCUMENT_TARGET_INVALID', {
          fallbackMessage: 'Script batch documents require a project-scoped batchId.',
        })
      }
      await this.scriptBatches.get(accountId, batchId, scope.id)
      return
    }
    if (batchId) {
      throw new HttpError(400, 'STORY_DOCUMENT_TARGET_INVALID', {
        fallbackMessage: 'Episode documents cannot target a script batch.',
      })
    }
    if (!episodeId) {
      return
    }
    const episode = await this.series.findEpisode(accountId, episodeId)
    if (!episode || scope.type !== 'project' || episode.projectId !== scope.id) {
      throw new HttpError(404, 'EPISODE_NOT_FOUND', {
        fallbackMessage: 'Episode not found in this scope.',
      })
    }
  }

  /** {@link ChatDocumentSink.recordRunFailure} for script batches. */
  async recordRunFailure(accountId: string, target: DocumentTarget): Promise<void> {
    if (target.docType !== 'script_batch' || !target.batchId || !this.scriptBatches) {
      return
    }
    await this.scriptBatches.markNormalizationFailed(accountId, target.batchId)
  }

  private async afterRunWrite(input: SaveDocumentFromRunInput): Promise<void> {
    if (input.target.docType !== 'script_batch' || !input.target.batchId || !this.scriptBatches) {
      return
    }
    await this.scriptBatches.recordNormalizedOutput({
      accountId: input.accountId,
      batchId: input.target.batchId,
      ...(input.batchMetadata?.outline ? { outline: input.batchMetadata.outline } : {}),
      ...(input.batchMetadata?.summary ? { summary: input.batchMetadata.summary } : {}),
    })
  }

  private async requireScope(accountId: string, scope: AssetScope): Promise<void> {
    if (scope.type === 'project') {
      const project = await this.projects.findById(accountId, scope.id)
      if (!project) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', {
          fallbackMessage: 'Project not found.',
          messageKey: 'api_error_project_not_found',
        })
      }
      return
    }
    const workflow = await this.workflowDefinitions.findById(scope.id)
    if (!workflow || workflow.accountId !== accountId) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', {
        fallbackMessage: 'Workflow not found.',
        messageKey: 'api_error_workflow_not_found',
      })
    }
  }
}

import { createHash } from 'node:crypto'

import { and,asc,desc,eq,getTableColumns,gt,ilike,inArray,isNull,lt,or,sql } from 'drizzle-orm'
import { SCRIPT_DOCUMENT_EXCERPT_CHARS, scriptDocumentExcerpt } from '@mina/contracts/modules/screenwriting'
import type {
ScriptDocument,
ScriptDocumentProposal,
ScriptDocumentVersion,
ScriptEpisode,
} from '@mina/contracts/modules/screenwriting'

import type { MinaDbClient } from '../../db/client'
import { assertScriptDocumentContracts,type ScriptDocumentContractApproval } from './validation/document-contracts.drizzle'
import { lockScriptDocumentWrites } from './document-write-lock'
import { HttpError } from '../../lib/http/http-error'
import { checkHash } from './validation/core'
import { initialProposalRevisions,proposalRevisionBefores } from './proposal-revisions'
import { stageSnapshot } from './playbook-snapshot-store'
import {
scriptDocumentProposals,
scriptDocumentProposalRevisions,
scriptDocuments,
scriptDocumentVersions,scriptEpisodes,scriptStepRuns,scriptStageRuns,
scripts
} from '../../db/schema'
import type {
ApplyScriptDocumentProposalsResult,
CreateScriptDocumentProposalRecordInput,
CreateScriptDocumentRecordInput,
CreateScriptRecordInput,
ReplaceScriptDocumentRecordInput,
ReplaceScriptDocumentRecordResult,
ScreenwritingRepository,
ScriptRecord,
ScriptDocumentProposalSummary,
ScriptDocumentSummary,
} from './screenwriting.repository'

const toDate = (value: string): Date => new Date(value)
const toIso = (value: Date): string => value.toISOString()
/** Saves this close together by one author are one editing session. */
const EDITING_SESSION_MS = 10 * 60_000
const hash = (value: string): string => createHash('sha256').update(value).digest('hex')
const scriptFromRow = (row: typeof scripts.$inferSelect): ScriptRecord => ({
  accountId: row.accountId,
  createdAt: toIso(row.createdAt),
  ...(row.createdByUserId ? { createdByUserId: row.createdByUserId } : {}),
  id: row.id,
  ...(row.initialInput ? { initialInput: row.initialInput } : {}),
  locale: row.locale,
  ...(row.logline ? { logline: row.logline } : {}),
  ...(row.llmModel ? { llmModel: row.llmModel } : {}),
  ...(row.creativeNotes ? { creativeNotes: row.creativeNotes } : {}),
  ...(row.playbookId ? { playbookId: row.playbookId } : {}),
  ...(row.marketTrialListingId ? { marketTrialListingId: row.marketTrialListingId } : {}),
  status: row.status,
  title: row.title,
  ...(row.totalEpisodes ? { totalEpisodes: row.totalEpisodes } : {}),
  updatedAt: toIso(row.updatedAt),
})
const episodeFromRow = (row: typeof scriptEpisodes.$inferSelect): ScriptEpisode => ({
  accountId: row.accountId,
  createdAt: toIso(row.createdAt),
  ...(row.durationTargetSeconds ? { durationTargetSeconds: row.durationTargetSeconds } : {}),
  id: row.id,
  number: row.number,
  scriptId: row.scriptId,
  ...(row.sequenceNo ? { sequenceNo: row.sequenceNo } : {}),
  ...(row.size ? { size: row.size } : {}),
  ...(row.synopsis ? { synopsis: row.synopsis } : {}),
  title: row.title,
  updatedAt: toIso(row.updatedAt),
})
const documentSummaryFromRow = (row: Omit<typeof scriptDocuments.$inferSelect, 'content' | 'basisRefs'>): ScriptDocumentSummary => ({
  ...(row.ownerStage ? { ownerStage: row.ownerStage } : {}),
  ...(row.ownerStepId ? { ownerStepId: row.ownerStepId } : {}),
  contentFormat: row.contentFormat,
  ...(row.bodySectionId ? { bodySectionId: row.bodySectionId } : {}),
  accountId: row.accountId,
  actorType: row.actorType,
  ...(row.baseVersion ? { baseVersion: row.baseVersion } : {}),
  changeKind: row.changeKind,
  ...(row.contentHash ? { contentHash: row.contentHash } : {}),
  createdAt: toIso(row.createdAt),
  docType: row.docType,
  ...(row.episodeId ? { episodeId: row.episodeId } : {}),
  ...(row.finalizedVersion ? { finalizedVersion: row.finalizedVersion } : {}),
  ...(row.autoAdoptedVersion ? { autoAdoptedVersion: row.autoAdoptedVersion } : {}),
  id: row.id,
  ...(row.lastEditedByUserId ? { lastEditedByUserId: row.lastEditedByUserId } : {}),
  scriptId: row.scriptId,
  ...(row.sourceStepRunId ? { sourceStepRunId: row.sourceStepRunId } : {}),
  title: row.title,
  updatedAt: toIso(row.updatedAt),
  version: row.version,
})
const documentFromRow = (row: typeof scriptDocuments.$inferSelect): ScriptDocument => ({ ...documentSummaryFromRow(row),
  ...(row.basisRefs ? { basisRefs: row.basisRefs } : {}), content: row.content })
const { content: _documentContent, basisRefs: _documentBasis, ...documentSummaryColumns } = getTableColumns(scriptDocuments)
const versionMetadataFromRow = (row: Omit<typeof scriptDocumentVersions.$inferSelect, 'content'>): Omit<ScriptDocumentVersion, 'content'> => ({
  ...(row.basisRefs ? { basisRefs: row.basisRefs } : {}),
  actorType: row.actorType,
  authoredAt: toIso(row.authoredAt),
  ...(row.authoredByUserId ? { authoredByUserId: row.authoredByUserId } : {}),
  changeKind: row.changeKind,
  ...(row.contentHash ? { contentHash: row.contentHash } : {}),
  documentId: row.documentId,
  id: row.id,
  ...(row.parentVersion ? { parentVersion: row.parentVersion } : {}),
  ...(row.sourceStepRunId ? { sourceStepRunId: row.sourceStepRunId } : {}),
  version: row.version,
})
const versionFromRow = (row: typeof scriptDocumentVersions.$inferSelect): ScriptDocumentVersion => {
  if (row.detailsExpiredAt || row.content === null) throw new HttpError(410, 'SCRIPT_DOCUMENT_VERSION_EXPIRED', {
    messageKey: 'api_error_script_document_version_expired',
    fallbackMessage: 'This saved version has expired. Choose another version. Your current manuscript and manual edits are unchanged.',
  })
  return { ...versionMetadataFromRow(row), content: row.content }
}
const { content: _versionContent, ...versionSummaryColumns } = getTableColumns(scriptDocumentVersions)
type ProposalRevisionRow = typeof scriptDocumentProposalRevisions.$inferSelect
const revisionFromRow = (row: ProposalRevisionRow, before: string) => ({
  id: row.id, before, after: row.afterContent, changeKind: row.changeKind, authoredAt: toIso(row.authoredAt),
})
const proposalMetadataFromRow = (row: Omit<typeof scriptDocumentProposals.$inferSelect, 'proposedContent' | 'revisions'>) => ({
  ...(row.purpose ? { purpose: row.purpose } : {}),
  accountId: row.accountId,
  ...(row.appliedVersion ? { appliedVersion: row.appliedVersion } : {}),
  ...(row.baseContentHash ? { baseContentHash: row.baseContentHash } : {}),
  baseVersion: row.baseVersion,
  createdAt: toIso(row.createdAt),
  decisions: row.decisions,
  documentId: row.documentId,
  id: row.id,
  ...(row.sectionId ? { sectionId: row.sectionId } : {}),
  ...(row.sourceStepRunId ? { sourceStepRunId: row.sourceStepRunId } : {}),
  status: row.status,
  updatedAt: toIso(row.updatedAt),
})
const proposalFromRow = (row: typeof scriptDocumentProposals.$inferSelect, revisionRows: readonly ProposalRevisionRow[] = []): ScriptDocumentProposal => {
  if (row.detailsExpiredAt) throw new HttpError(410, 'SCRIPT_PROPOSAL_EXPIRED', {
    messageKey: 'api_error_script_proposal_expired',
    fallbackMessage: 'This automatic draft copy has expired. Your saved manuscript and manual edits are unchanged.',
  })
  const current = row.currentRevisionId ? revisionRows.find(revision => revision.id === row.currentRevisionId) : undefined
  if (row.currentRevisionId && !current) throw new Error('SCRIPT_PROPOSAL_REVISION_MISSING')
  const befores = proposalRevisionBefores(revisionRows)
  return { ...proposalMetadataFromRow(row), proposedContent: current?.afterContent ?? row.proposedContent,
    revisions: row.currentRevisionId ? revisionRows.filter(revision => revision.sequence > 0 && revision.sequence <= row.revision)
      .map(revision => revisionFromRow(revision, befores.get(revision.id)!)) : row.revisions }
}
const { proposedContent: _proposalContent, revisions: _proposalRevisions, ...proposalSummaryColumns } = getTableColumns(scriptDocumentProposals)

const encodeCursor = (updatedAt: Date, id: string): string =>
  Buffer.from(JSON.stringify([updatedAt.toISOString(), id])).toString('base64url')
const decodeCursor = (cursor: string): [Date, string] | undefined => {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown
    return Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'string'
      ? [new Date(value[0]), value[1]]
      : undefined
  } catch {
    return undefined
  }
}

class AtomicProposalError extends Error {
  constructor(readonly result: Exclude<ApplyScriptDocumentProposalsResult, { outcome: 'applied' }>) {
    super(result.outcome)
  }
}

export class DrizzleScreenwritingRepository implements ScreenwritingRepository {
  constructor(
    private readonly db: MinaDbClient,
    private readonly transactionScoped = false,
    private readonly checkpointApproval?: ScriptDocumentContractApproval,
  ) {}

  private async proposalRevisionMap(accountId: string, ids: readonly string[]) {
    if (!ids.length) return new Map<string, ProposalRevisionRow[]>()
    const rows = await this.db.select().from(scriptDocumentProposalRevisions)
      .where(and(eq(scriptDocumentProposalRevisions.accountId, accountId), inArray(scriptDocumentProposalRevisions.proposalId, ids)))
      .orderBy(asc(scriptDocumentProposalRevisions.proposalId), asc(scriptDocumentProposalRevisions.sequence))
    const map = new Map<string, ProposalRevisionRow[]>()
    for (const row of rows) {
      const revisions = map.get(row.proposalId) ?? []
      revisions.push(row); map.set(row.proposalId, revisions)
    }
    return map
  }

  private async proposalView(row: typeof scriptDocumentProposals.$inferSelect) {
    if (row.detailsExpiredAt) return proposalFromRow(row)
    const revisions = await this.proposalRevisionMap(row.accountId, [row.id])
    return proposalFromRow(row, revisions.get(row.id))
  }

  async createScript(input: CreateScriptRecordInput): Promise<ScriptRecord> {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.insert(scripts).values({
      accountId: input.accountId,
      createdAt: timestamp,
      createdByUserId: input.createdByUserId ?? null,
      deletedAt: null,
      id: input.id,
      initialInput: input.initialInput ?? null,
      locale: input.locale,
      playbookId: input.playbookId ?? null,
      marketTrialListingId: input.marketTrialListingId ?? null,
      title: input.title,
      updatedAt: timestamp,
    }).returning()
    if (!row) throw new Error('Script was not persisted.')
    return scriptFromRow(row)
  }

  async findScript(accountId: string, scriptId: string): Promise<ScriptRecord | undefined> {
    const [row] = await this.db.select().from(scripts).where(and(
      eq(scripts.id, scriptId), eq(scripts.accountId, accountId), isNull(scripts.deletedAt),
    )).limit(1)
    return row ? scriptFromRow(row) : undefined
  }

  async listScripts(input: Parameters<ScreenwritingRepository['listScripts']>[0]) {
    const cursor = input.cursor ? decodeCursor(input.cursor) : undefined
    const rows = await this.db.select().from(scripts).where(and(
      eq(scripts.accountId, input.accountId),
      isNull(scripts.deletedAt),
      // Trial scripts live in their trial panel; the matching partial index skips them too.
      isNull(scripts.marketTrialListingId),
      input.status ? eq(scripts.status, input.status) : undefined,
      input.search ? ilike(scripts.title, `%${input.search}%`) : undefined,
      cursor ? or(lt(scripts.updatedAt, cursor[0]), and(eq(scripts.updatedAt, cursor[0]), lt(scripts.id, cursor[1]))) : undefined,
    )).orderBy(desc(scripts.updatedAt), desc(scripts.id)).limit(input.limit + 1)
    const hasMore = rows.length > input.limit
    const items = rows.slice(0, input.limit)
    const last = items.at(-1)
    return {
      items: items.map(scriptFromRow),
      ...(hasMore && last ? { nextCursor: encodeCursor(last.updatedAt, last.id) } : {}),
    }
  }

  async updateScript(input: Parameters<ScreenwritingRepository['updateScript']>[0]) {
    const [row] = await this.db.update(scripts).set({
      ...(input.initialInput !== undefined ? { initialInput: input.initialInput } : {}),
      ...(input.logline !== undefined ? { logline: input.logline } : {}),
      ...(input.llmModel !== undefined ? { llmModel: input.llmModel } : {}),
      ...(input.creativeNotes !== undefined ? { creativeNotes: input.creativeNotes.trim() || null } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.totalEpisodes !== undefined ? { totalEpisodes: input.totalEpisodes } : {}),
      updatedAt: toDate(input.timestamp),
    }).where(and(
      eq(scripts.id, input.scriptId), eq(scripts.accountId, input.accountId), isNull(scripts.deletedAt),
      input.expectedUpdatedAt ? eq(scripts.updatedAt, toDate(input.expectedUpdatedAt)) : undefined,
    )).returning()
    return row ? scriptFromRow(row) : undefined
  }

  async softDeleteScript(accountId: string, scriptId: string, timestamp: string) {
    const deletedAt = toDate(timestamp)
    return this.db.transaction(async (tx) => {
      const [row] = await tx.update(scripts).set({ deletedAt, updatedAt: deletedAt }).where(and(
        eq(scripts.id, scriptId), eq(scripts.accountId, accountId), isNull(scripts.deletedAt),
      )).returning({ id: scripts.id })
      if (!row) return false
      await Promise.all([
        tx.update(scriptEpisodes).set({ deletedAt, updatedAt: deletedAt }).where(and(eq(scriptEpisodes.scriptId, scriptId), eq(scriptEpisodes.accountId, accountId), isNull(scriptEpisodes.deletedAt))),
        tx.update(scriptDocuments).set({ deletedAt, updatedAt: deletedAt }).where(and(eq(scriptDocuments.scriptId, scriptId), eq(scriptDocuments.accountId, accountId), isNull(scriptDocuments.deletedAt))),
      ])
      return true
    })
  }

  async createEpisodes(input: Parameters<ScreenwritingRepository['createEpisodes']>[0]) {
    if (input.episodes.length === 0) return []
    const timestamp = toDate(input.timestamp)
    const rows = await this.db.insert(scriptEpisodes).values(input.episodes.map((item) => ({
      accountId: input.accountId,
      createdAt: timestamp,
      deletedAt: null,
      durationTargetSeconds: item.durationTargetSeconds ?? null,
      id: item.id,
      number: item.number,
      scriptId: item.scriptId,
      sequenceNo: item.sequenceNo ?? null,
      size: item.size ?? null,
      synopsis: item.synopsis ?? null,
      title: item.title,
      updatedAt: timestamp,
    }))).returning()
    return rows.map(episodeFromRow)
  }

  async findEpisode(accountId: string, episodeId: string) {
    const [row] = await this.db.select().from(scriptEpisodes).where(and(
      eq(scriptEpisodes.id, episodeId), eq(scriptEpisodes.accountId, accountId), isNull(scriptEpisodes.deletedAt),
    )).limit(1)
    return row ? episodeFromRow(row) : undefined
  }

  async listEpisodes(accountId: string, scriptId: string) {
    const rows = await this.db.select().from(scriptEpisodes).where(and(
      eq(scriptEpisodes.accountId, accountId), eq(scriptEpisodes.scriptId, scriptId), isNull(scriptEpisodes.deletedAt),
    )).orderBy(scriptEpisodes.number)
    return rows.map(episodeFromRow)
  }

  async updateEpisode(input: Parameters<ScreenwritingRepository['updateEpisode']>[0]) {
    const [row] = await this.db.update(scriptEpisodes).set({
      ...(input.durationTargetSeconds !== undefined ? { durationTargetSeconds: input.durationTargetSeconds } : {}),
      ...(input.sequenceNo !== undefined ? { sequenceNo: input.sequenceNo } : {}),
      ...(input.size !== undefined ? { size: input.size } : {}),
      ...(input.synopsis !== undefined ? { synopsis: input.synopsis } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      updatedAt: toDate(input.timestamp),
    }).where(and(eq(scriptEpisodes.id, input.episodeId), eq(scriptEpisodes.accountId, input.accountId), isNull(scriptEpisodes.deletedAt))).returning()
    return row ? episodeFromRow(row) : undefined
  }

  async createDocument(input: CreateScriptDocumentRecordInput): Promise<ScriptDocument> {
    const timestamp = toDate(input.timestamp)
    const contentHash = hash(input.content)
    return this.db.transaction(async (tx) => {
      await lockScriptDocumentWrites(tx as unknown as MinaDbClient, input.accountId, input.scriptId)
      const [row] = await tx.insert(scriptDocuments).values({
        accountId: input.accountId,
        actorType: input.actorType ?? 'system',
        changeKind: input.changeKind ?? 'created',
        contentFormat: input.contentFormat ?? 'freeform',
        bodySectionId: input.bodySectionId ?? null,
        ownerStage: input.ownerStage ?? null,
        ownerStepId: input.ownerStepId ?? null,
        content: input.content,
        contentHash,
        createdAt: timestamp,
        deletedAt: null,
        docType: input.docType,
        episodeId: input.episodeId ?? null,
        id: input.id,
        scriptId: input.scriptId,
        title: input.title,
        updatedAt: timestamp,
        version: 1,
      }).returning()
      if (!row) throw new Error('Script document was not persisted.')
      await tx.insert(scriptDocumentVersions).values({
        accountId: input.accountId,
        actorType: input.actorType ?? 'system',
        authoredAt: timestamp,
        changeKind: input.changeKind ?? 'created',
        content: input.content,
        contentHash,
        createdAt: timestamp,
        documentId: input.id,
        id: input.versionId,
        updatedAt: timestamp,
        version: 1,
      })
      return documentFromRow(row)
    })
  }

  async findDocument(accountId: string, documentId: string) {
    const [row] = await this.db.select().from(scriptDocuments).where(and(
      eq(scriptDocuments.id, documentId), eq(scriptDocuments.accountId, accountId), isNull(scriptDocuments.deletedAt),
    )).limit(1)
    return row ? documentFromRow(row) : undefined
  }

  async markAutoAdopted(input: Parameters<ScreenwritingRepository['markAutoAdopted']>[0]) {
    if (!input.documentIds.length) return
    await this.db.update(scriptDocuments).set({ autoAdoptedVersion: input.pending ? sql`${scriptDocuments.finalizedVersion}` : null })
      .where(and(eq(scriptDocuments.accountId, input.accountId), eq(scriptDocuments.scriptId, input.scriptId),
        inArray(scriptDocuments.id, [...input.documentIds])))
  }

  async configureDocumentFormat(input: Parameters<ScreenwritingRepository['configureDocumentFormat']>[0]) {
    const current = await this.findDocument(input.accountId, input.documentId)
    if (!current) return
    await lockScriptDocumentWrites(this.db, input.accountId, current.scriptId)
    await this.db.update(scriptDocuments).set({ contentFormat: input.contentFormat, bodySectionId: input.bodySectionId,
      ...(input.ownerStage && input.ownerStepId ? { ownerStage: input.ownerStage, ownerStepId: input.ownerStepId } : {}) }).where(and(eq(scriptDocuments.id, input.documentId), eq(scriptDocuments.accountId, input.accountId)))
  }

  async findDocumentSlot(input: Parameters<ScreenwritingRepository['findDocumentSlot']>[0]) {
    if (input.docType === 'step_result' && (!input.ownerStage || !input.ownerStepId)) throw new Error('SCRIPT_STEP_OWNER_REQUIRED')
    const [row] = await this.db.select().from(scriptDocuments).where(and(
      eq(scriptDocuments.accountId, input.accountId),
      eq(scriptDocuments.scriptId, input.scriptId),
      eq(scriptDocuments.docType, input.docType),
      input.ownerStage ? eq(scriptDocuments.ownerStage, input.ownerStage) : undefined,
      input.ownerStepId ? eq(scriptDocuments.ownerStepId, input.ownerStepId) : undefined,
      input.episodeId ? eq(scriptDocuments.episodeId, input.episodeId) : isNull(scriptDocuments.episodeId),
      isNull(scriptDocuments.deletedAt),
    )).limit(1)
    return row ? documentFromRow(row) : undefined
  }

  async listDocuments(input: Parameters<ScreenwritingRepository['listDocuments']>[0]) {
    const rows = await this.db.select().from(scriptDocuments).where(and(
      eq(scriptDocuments.accountId, input.accountId),
      eq(scriptDocuments.scriptId, input.scriptId),
      isNull(scriptDocuments.deletedAt),
      input.docType ? eq(scriptDocuments.docType, input.docType) : undefined,
      input.episodeId ? eq(scriptDocuments.episodeId, input.episodeId) : undefined,
      input.documentIds ? inArray(scriptDocuments.id, input.documentIds) : undefined,
    )).orderBy(scriptDocuments.docType, scriptDocuments.createdAt)
    return rows.map(documentFromRow)
  }

  async listDocumentSummaries(input: Parameters<ScreenwritingRepository['listDocumentSummaries']>[0]) {
    const rows = await this.db.select(documentSummaryColumns).from(scriptDocuments).where(and(
      eq(scriptDocuments.accountId, input.accountId), eq(scriptDocuments.scriptId, input.scriptId), isNull(scriptDocuments.deletedAt),
      input.docType ? eq(scriptDocuments.docType, input.docType) : undefined,
      input.episodeId ? eq(scriptDocuments.episodeId, input.episodeId) : undefined,
    )).orderBy(scriptDocuments.docType, scriptDocuments.createdAt)
    return rows.map(documentSummaryFromRow)
  }

  async listDocumentListItems(input: Parameters<ScreenwritingRepository['listDocumentListItems']>[0]) {
    // The body is inspected in the database and only a prefix leaves it.
    const rows = await this.db.select({
      ...documentSummaryColumns,
      // A POSIX class: a backslash escape would be cooked away inside the tagged template.
      hasContent: sql<boolean>`${scriptDocuments.content} ~ '[^[:space:]]'`,
      excerpt: sql<string>`left(${scriptDocuments.content}, ${SCRIPT_DOCUMENT_EXCERPT_CHARS})`,
    }).from(scriptDocuments).where(and(
      eq(scriptDocuments.accountId, input.accountId), eq(scriptDocuments.scriptId, input.scriptId), isNull(scriptDocuments.deletedAt),
      input.docType ? eq(scriptDocuments.docType, input.docType) : undefined,
      input.episodeId ? eq(scriptDocuments.episodeId, input.episodeId) : undefined,
    )).orderBy(scriptDocuments.docType, scriptDocuments.createdAt)
    return rows.map(({ hasContent, excerpt, ...row }) => ({
      ...documentSummaryFromRow(row), hasContent: Boolean(hasContent), excerpt: scriptDocumentExcerpt(excerpt ?? ''),
    }))
  }

  async findDocumentVersion(accountId: string, documentId: string, version: number) {
    const [row] = await this.db.select({ version: scriptDocumentVersions }).from(scriptDocumentVersions)
      .innerJoin(scriptDocuments, eq(scriptDocuments.id, scriptDocumentVersions.documentId))
      .innerJoin(scripts, eq(scripts.id, scriptDocuments.scriptId)).where(and(
        eq(scriptDocumentVersions.documentId, documentId),
        eq(scriptDocumentVersions.version, version),
        eq(scriptDocumentVersions.accountId, accountId),
        eq(scriptDocuments.accountId, accountId),
        isNull(scripts.deletedAt),
      )).limit(1)
    return row ? versionFromRow(row.version) : undefined
  }

  async listDocumentVersions(input: Parameters<ScreenwritingRepository['listDocumentVersions']>[0]) {
    const cursor = input.cursor ? Number(input.cursor) : undefined
    const rows = await this.db.select({ version: versionSummaryColumns }).from(scriptDocumentVersions)
      .innerJoin(scriptDocuments, eq(scriptDocuments.id, scriptDocumentVersions.documentId)).where(and(
        eq(scriptDocumentVersions.documentId, input.documentId),
        eq(scriptDocuments.accountId, input.accountId),
        eq(scriptDocumentVersions.accountId, input.accountId), isNull(scriptDocumentVersions.detailsExpiredAt),
        isNull(scriptDocuments.deletedAt),
        cursor ? lt(scriptDocumentVersions.version, cursor) : undefined,
      )).orderBy(desc(scriptDocumentVersions.version)).limit(input.limit + 1)
    const hasMore = rows.length > input.limit
    const items = rows.slice(0, input.limit).map((row) => versionMetadataFromRow(row.version))
    return { items, ...(hasMore && items.at(-1) ? { nextCursor: String(items.at(-1)?.version) } : {}) }
  }

  async replaceDocument(input: ReplaceScriptDocumentRecordInput): Promise<ReplaceScriptDocumentRecordResult> {
    return this.db.transaction(async (tx) => {
      const [owner] = await tx.select({ scriptId: scriptDocuments.scriptId }).from(scriptDocuments).where(and(eq(scriptDocuments.id, input.documentId), eq(scriptDocuments.accountId, input.accountId), isNull(scriptDocuments.deletedAt)))
      if (!owner) return { outcome: 'not_found' as const }
      await lockScriptDocumentWrites(tx as unknown as MinaDbClient, input.accountId, owner.scriptId)
      const [current] = await tx.select().from(scriptDocuments).where(and(
        eq(scriptDocuments.id, input.documentId), eq(scriptDocuments.accountId, input.accountId), isNull(scriptDocuments.deletedAt),
      )).limit(1).for('update')
      if (!current) return { outcome: 'not_found' as const }
      if (current.version !== input.expectedVersion) return { currentVersion: current.version, outcome: 'version_conflict' as const }
      if (current.content === input.content && (input.title === undefined || input.title === current.title) && (input.basisRefs === undefined || JSON.stringify(input.basisRefs) === JSON.stringify(current.basisRefs))) {
        return { document: documentFromRow(current), outcome: 'unchanged' as const }
      }
      const timestamp = toDate(input.timestamp)
      const contentHash = hash(input.content)
      if (await this.continuesEditingSession(tx as unknown as MinaDbClient, current, input, timestamp)) {
        // The same author is still editing an unadopted working text that nothing has read: keep one version.
        const [updated] = await tx.update(scriptDocuments).set({ content: input.content, contentHash, updatedAt: timestamp,
          ...(input.title !== undefined ? { title: input.title } : {}) }).where(and(eq(scriptDocuments.id, current.id), eq(scriptDocuments.version, current.version))).returning()
        if (!updated) return { currentVersion: current.version + 1, outcome: 'version_conflict' as const }
        await tx.update(scriptDocumentVersions).set({ content: input.content, contentHash, authoredAt: timestamp, updatedAt: timestamp })
          .where(and(eq(scriptDocumentVersions.documentId, current.id), eq(scriptDocumentVersions.version, current.version), eq(scriptDocumentVersions.accountId, input.accountId)))
        return { document: documentFromRow(updated), outcome: 'replaced' as const }
      }
      const version = current.version + 1
      const basisRefs = input.basisRefs === undefined ? current.basisRefs : input.basisRefs
      const [updated] = await tx.update(scriptDocuments).set({
        actorType: input.actorType,
        baseVersion: current.version,
        changeKind: input.changeKind,
        content: input.content,
        contentHash,
        lastEditedByUserId: input.authoredByUserId ?? null,
        basisRefs,
        sourceStepRunId: input.sourceStepRunId ?? null,
        ...(input.title !== undefined ? { title: input.title } : {}),
        updatedAt: timestamp,
        version,
      }).where(and(eq(scriptDocuments.id, current.id), eq(scriptDocuments.version, current.version))).returning()
      if (!updated) return { currentVersion: current.version + 1, outcome: 'version_conflict' as const }
      await tx.insert(scriptDocumentVersions).values({
        accountId: input.accountId,
        actorType: input.actorType,
        authoredAt: timestamp,
        authoredByUserId: input.authoredByUserId ?? null,
        changeKind: input.changeKind,
        content: input.content,
        contentHash,
        createdAt: timestamp,
        documentId: current.id,
        id: input.versionId,
        parentVersion: current.version,
        basisRefs,
        sourceStepRunId: input.sourceStepRunId ?? null,
        updatedAt: timestamp,
        version,
      })
      return { document: documentFromRow(updated), outcome: 'replaced' as const }
    })
  }

  /** Autosaves of one editing session share a version (docs/design/script-revision-sync §3.2):
   * an adopted manuscript's working text, saved again by the same author within ten
   * minutes, before any checkpoint, draft, step or character source has read it.
   * Anything that could have read the version keeps it immutable. */
  private async continuesEditingSession(db: MinaDbClient, current: typeof scriptDocuments.$inferSelect, input: ReplaceScriptDocumentRecordInput, at: Date) {
    if (input.actorType !== 'human' || input.changeKind !== 'manual' || !input.authoredByUserId) return false
    if (current.actorType !== 'human' || current.changeKind !== 'manual' || current.lastEditedByUserId !== input.authoredByUserId) return false
    if (current.finalizedVersion === null || current.version <= current.finalizedVersion) return false
    if (at.getTime() - current.updatedAt.getTime() > EDITING_SESSION_MS) return false
    const since = current.updatedAt.toISOString(), reference = JSON.stringify([{ documentId: current.id, version: current.version }])
    const [row] = await db.execute<{ read: boolean }>(sql`select
      exists(select 1 from script_checkpoints where account_id = ${current.accountId} and script_id = ${current.scriptId} and created_at >= ${since}::timestamptz)
      or exists(select 1 from script_document_proposals where account_id = ${current.accountId} and document_id = ${current.id}
        and (created_at >= ${since}::timestamptz or base_version = ${current.version}))
      or exists(select 1 from script_step_runs step join script_stage_runs stage on stage.id = step.stage_run_id
        where stage.script_id = ${current.scriptId} and step.account_id = ${current.accountId} and step.started_at >= ${since}::timestamptz)
      or exists(select 1 from script_cast_entries where account_id = ${current.accountId} and script_id = ${current.scriptId} and sources @> ${reference}::jsonb) as read`)
    return row?.read === false
  }

  async finalizeDocument(input: Parameters<ScreenwritingRepository['finalizeDocument']>[0]) {
    if (!this.transactionScoped) return this.db.transaction((tx): Promise<ScriptDocument | undefined> => new DrizzleScreenwritingRepository(tx as unknown as MinaDbClient, true).finalizeDocument(input))
    const current = await this.findDocument(input.accountId, input.documentId)
    if (!current) return undefined
    await assertScriptDocumentContracts(this.db, { accountId: input.accountId, scriptId: current.scriptId,
      candidates: [{ documentId: current.id, content: current.content }], finalize: true, approval: this.checkpointApproval })
    const [row] = await this.db.update(scriptDocuments).set({
      finalizedVersion: scriptDocuments.version,
      updatedAt: toDate(input.timestamp),
    }).where(and(eq(scriptDocuments.id, input.documentId), eq(scriptDocuments.accountId, input.accountId), isNull(scriptDocuments.deletedAt))).returning()
    return row ? documentFromRow(row) : undefined
  }

  async createDocumentProposal(input: CreateScriptDocumentProposalRecordInput) {
    if (!this.transactionScoped) return this.db.transaction((tx): Promise<ScriptDocumentProposal> => new DrizzleScreenwritingRepository(tx as unknown as MinaDbClient, true).createDocumentProposal(input))
    const timestamp = toDate(input.timestamp)
    const initial = initialProposalRevisions({ ...input, revisions: input.revisions ?? [], timestamp })
    const [row] = await this.db.insert(scriptDocumentProposals).values({
      accountId: input.accountId,
      baseContentHash: input.baseContentHash ?? null,
      baseVersion: input.baseVersion,
      createdAt: timestamp,
      decisions: {},
      documentId: input.documentId,
      id: input.id,
      proposedContent: '',
      revisions: [],
      currentRevisionId: initial.currentRevisionId,
      revision: initial.revision,
      purpose: input.purpose ?? null,
      basisRefs: input.basisRefs ?? null,
      sectionId: input.sectionId ?? null,
      sourceStepRunId: input.sourceStepRunId ?? null,
      status: 'pending',
      updatedAt: timestamp,
      }).returning()
    if (!row) throw new Error('Script document proposal was not persisted.')
    await this.db.insert(scriptDocumentProposalRevisions).values(initial.rows)
    return this.proposalView(row)
  }

  async findDocumentProposal(accountId: string, documentId: string, proposalId: string) {
    const [row] = await this.db.select({ proposal: scriptDocumentProposals }).from(scriptDocumentProposals)
      .innerJoin(scriptDocuments, eq(scriptDocuments.id, scriptDocumentProposals.documentId)).where(and(
        eq(scriptDocumentProposals.id, proposalId),
        eq(scriptDocumentProposals.documentId, documentId),
        eq(scriptDocumentProposals.accountId, accountId),
        eq(scriptDocuments.accountId, accountId),
        isNull(scriptDocuments.deletedAt),
      )).limit(1)
    return row ? this.proposalView(row.proposal) : undefined
  }

  async listDocumentProposals(input: Parameters<ScreenwritingRepository['listDocumentProposals']>[0]) {
    const cursor = input.cursor ? decodeCursor(input.cursor) : undefined
    const rows = await this.db.select({ proposal: proposalSummaryColumns,
      legacyRevisions: sql<ScriptDocumentProposalSummary['revisions']>`case when ${scriptDocumentProposals.currentRevisionId} is null then
        coalesce((select jsonb_agg(value - 'before' - 'after') from jsonb_array_elements(${scriptDocumentProposals.revisions})), '[]'::jsonb) else '[]'::jsonb end`,
      step: { stage: scriptStepRuns.stage, step: scriptStepRuns.step, cursorFrom: scriptStepRuns.cursorFrom, cursorTo: scriptStepRuns.cursorTo },
      titles: sql<{ stageTitle: string; stepTitle: string } | null>`(select jsonb_build_object('stageTitle', stage_entry.value->>'title', 'stepTitle',
        (select step_entry.value->>'title' from jsonb_array_elements(stage_entry.value->'steps') as step_entry(value)
          where (step_entry.value->>'no')::integer = ${scriptStepRuns.step} limit 1))
        from jsonb_array_elements((${stageSnapshot})->'stages') as stage_entry(value)
          where (stage_entry.value->>'stage')::integer = ${scriptStepRuns.stage} limit 1)`,
    }).from(scriptDocumentProposals)
      .leftJoin(scriptStepRuns, and(eq(scriptStepRuns.id, scriptDocumentProposals.sourceStepRunId), eq(scriptStepRuns.accountId, input.accountId)))
      .leftJoin(scriptStageRuns, eq(scriptStageRuns.id, scriptStepRuns.stageRunId)).where(and(
      eq(scriptDocumentProposals.accountId, input.accountId), eq(scriptDocumentProposals.documentId, input.documentId),
      isNull(scriptDocumentProposals.detailsExpiredAt),
      ...(cursor ? [or(lt(scriptDocumentProposals.createdAt, cursor[0]), and(eq(scriptDocumentProposals.createdAt, cursor[0]), lt(scriptDocumentProposals.id, cursor[1])))] : []),
    )).orderBy(desc(scriptDocumentProposals.createdAt), desc(scriptDocumentProposals.id)).limit(input.limit + 1)
    const items = rows.slice(0, input.limit), last = items.at(-1)
    const revisions = items.length ? await this.db.select({ id: scriptDocumentProposalRevisions.id, proposalId: scriptDocumentProposalRevisions.proposalId,
      sequence: scriptDocumentProposalRevisions.sequence, changeKind: scriptDocumentProposalRevisions.changeKind, authoredAt: scriptDocumentProposalRevisions.authoredAt,
    }).from(scriptDocumentProposalRevisions).where(and(eq(scriptDocumentProposalRevisions.accountId, input.accountId),
      inArray(scriptDocumentProposalRevisions.proposalId, items.map(item => item.proposal.id)), gt(scriptDocumentProposalRevisions.sequence, 0)))
      .orderBy(asc(scriptDocumentProposalRevisions.proposalId), asc(scriptDocumentProposalRevisions.sequence)) : []
    const revisionMap = new Map<string, typeof revisions>()
    for (const revision of revisions) {
      const group = revisionMap.get(revision.proposalId) ?? []; group.push(revision); revisionMap.set(revision.proposalId, group)
    }
    return { items: items.map(({ proposal, step, titles, legacyRevisions }) => {
      const history = proposal.currentRevisionId ? (revisionMap.get(proposal.id) ?? []).filter(revision => revision.sequence <= proposal.revision)
        .map(revision => ({ id: revision.id, changeKind: revision.changeKind, authoredAt: toIso(revision.authoredAt) })) : legacyRevisions
      return { ...proposalMetadataFromRow(proposal), revisions: history, ...(step ? { stepScope: { stage: step.stage, step: step.step,
        stageTitle: titles?.stageTitle ?? '', stepTitle: titles?.stepTitle ?? '',
        cursorFrom: step.cursorFrom, cursorTo: step.cursorTo } } : {}) }
    }), ...(rows.length > input.limit && last ? { nextCursor: encodeCursor(last.proposal.createdAt, last.proposal.id) } : {}) }
  }

  async findDocumentProposalById(accountId: string, proposalId: string) {
    const [row] = await this.db.select({ proposal: scriptDocumentProposals }).from(scriptDocumentProposals)
      .innerJoin(scriptDocuments, eq(scriptDocuments.id, scriptDocumentProposals.documentId)).where(and(
        eq(scriptDocumentProposals.id, proposalId),
        eq(scriptDocumentProposals.accountId, accountId),
        eq(scriptDocuments.accountId, accountId),
        isNull(scriptDocuments.deletedAt),
      )).limit(1)
    return row ? this.proposalView(row.proposal) : undefined
  }

  async updateDocumentProposalDecisions(input: Parameters<ScreenwritingRepository['updateDocumentProposalDecisions']>[0]) {
    if (!this.transactionScoped) return this.db.transaction((tx): Promise<ScriptDocumentProposal | undefined> => new DrizzleScreenwritingRepository(tx as unknown as MinaDbClient, true).updateDocumentProposalDecisions(input))
    const document = await this.findDocument(input.accountId, input.documentId)
    if (!document) return undefined
    await lockScriptDocumentWrites(this.db, input.accountId, document.scriptId)
    if (input.expectedProposalHash) {
      const current = await this.findDocumentProposal(input.accountId, input.documentId, input.proposalId)
      if (!current || checkHash(current) !== input.expectedProposalHash) return undefined
    }
    const [row] = await this.db.update(scriptDocumentProposals).set({
      decisions: input.decisions,
      status: 'pending',
      updatedAt: toDate(input.timestamp),
    }).where(and(
      eq(scriptDocumentProposals.id, input.proposalId),
      eq(scriptDocumentProposals.documentId, input.documentId),
      eq(scriptDocumentProposals.accountId, input.accountId),
      inArray(scriptDocumentProposals.status, ['pending', 'conflict']),
    )).returning()
    return row ? this.proposalView(row) : undefined
  }

  async updateDocumentProposalContent(input: Parameters<ScreenwritingRepository['updateDocumentProposalContent']>[0]) {
    if (!this.transactionScoped) return this.db.transaction((tx): Promise<ScriptDocumentProposal | undefined> => new DrizzleScreenwritingRepository(tx as unknown as MinaDbClient, true).updateDocumentProposalContent(input))
    const document = await this.findDocument(input.accountId, input.documentId)
    if (!document) return undefined
    await lockScriptDocumentWrites(this.db, input.accountId, document.scriptId)
    const timestamp = toDate(input.timestamp)
    const [current] = await this.db.select().from(scriptDocumentProposals).where(and(
        eq(scriptDocumentProposals.id, input.proposalId), eq(scriptDocumentProposals.documentId, input.documentId),
        eq(scriptDocumentProposals.accountId, input.accountId), eq(scriptDocumentProposals.updatedAt, toDate(input.expectedUpdatedAt)),
        inArray(scriptDocumentProposals.status, ['pending', 'conflict']),
      )).for('update')
    if (!current) return undefined
    // Lazy normalization also preserves all history for rows not yet backfilled.
    if (!current.currentRevisionId) {
      const initial = initialProposalRevisions({ ...current, timestamp: current.createdAt })
      await this.db.insert(scriptDocumentProposalRevisions).values(initial.rows)
      Object.assign(current, { currentRevisionId: initial.currentRevisionId, revision: initial.revision })
    }
    const [previous] = await this.db.select().from(scriptDocumentProposalRevisions)
      .where(and(eq(scriptDocumentProposalRevisions.accountId, input.accountId), eq(scriptDocumentProposalRevisions.proposalId, current.id), eq(scriptDocumentProposalRevisions.id, current.currentRevisionId!))).limit(1)
    if (!previous) throw new Error('SCRIPT_PROPOSAL_REVISION_MISSING')
    const before = previous.afterContent
    const revision = input.revisions?.at(-1)
    const revisionId = revision?.id ?? `script_draft_revision_${crypto.randomUUID()}`
    const sequence = current.revision + 1
    await this.db.insert(scriptDocumentProposalRevisions).values({
        id: revisionId, accountId: input.accountId, proposalId: current.id, sequence,
        // Implied only when it continues the immediately preceding sequence.
        beforeContent: previous.sequence === sequence - 1 ? null : before, afterContent: input.content, changeKind: revision?.changeKind ?? 'manual',
        authoredAt: revision ? toDate(revision.authoredAt) : timestamp, createdAt: timestamp,
        beforeContentHash: hash(before), afterContentHash: hash(input.content),
      })
    const [updated] = await this.db.update(scriptDocumentProposals).set({
        currentRevisionId: revisionId, revision: sequence, proposedContent: '', revisions: [], decisions: {}, status: 'pending', updatedAt: timestamp,
      }).where(and(eq(scriptDocumentProposals.id, current.id), eq(scriptDocumentProposals.updatedAt, toDate(input.expectedUpdatedAt)))).returning()
    if (!updated) throw new Error('SCRIPT_PROPOSAL_REVISION_CONFLICT')
    return this.proposalView(updated)
  }

  async rejectDocumentProposal(input: Parameters<ScreenwritingRepository['rejectDocumentProposal']>[0]) {
    if (!this.transactionScoped) return this.db.transaction((tx): Promise<ScriptDocumentProposal | undefined> => new DrizzleScreenwritingRepository(tx as unknown as MinaDbClient, true).rejectDocumentProposal(input))
    const document = await this.findDocument(input.accountId, input.documentId)
    if (!document) return undefined
    await lockScriptDocumentWrites(this.db, input.accountId, document.scriptId)
    const [row] = await this.db.update(scriptDocumentProposals).set({
      status: 'rejected', updatedAt: toDate(input.timestamp),
    }).where(and(
      eq(scriptDocumentProposals.id, input.proposalId),
      eq(scriptDocumentProposals.documentId, input.documentId),
      eq(scriptDocumentProposals.accountId, input.accountId),
      inArray(scriptDocumentProposals.status, ['pending', 'conflict']),
    )).returning()
    return row ? this.proposalView(row) : undefined
  }

  async applyDocumentProposals(input: Parameters<ScreenwritingRepository['applyDocumentProposals']>[0]): Promise<ApplyScriptDocumentProposalsResult> {
    const apply = async (tx: MinaDbClient): Promise<ApplyScriptDocumentProposalsResult> => {
      const ids = input.proposals.map((item) => item.proposalId)
      if (ids.length === 0) return { documents: [], outcome: 'applied' as const, proposals: [] }
      const owners = await tx.select({ scriptId: scriptDocuments.scriptId }).from(scriptDocumentProposals)
        .innerJoin(scriptDocuments, eq(scriptDocuments.id, scriptDocumentProposals.documentId))
        .where(and(eq(scriptDocumentProposals.accountId, input.accountId), eq(scriptDocuments.accountId, input.accountId), inArray(scriptDocumentProposals.id, ids)))
      if (owners.length !== ids.length) throw new AtomicProposalError({ outcome: 'not_found' })
      // The same lock as proposal edits, review-advice adoption and checkpoints.
      // Read candidate bytes/decisions only after holding it.
      for (const scriptId of [...new Set(owners.map((item) => item.scriptId))].sort()) await lockScriptDocumentWrites(tx, input.accountId, scriptId)
      const rows = await tx.select().from(scriptDocumentProposals).where(and(
        eq(scriptDocumentProposals.accountId, input.accountId), inArray(scriptDocumentProposals.id, ids),
      )).orderBy(scriptDocumentProposals.id).for('update')
      if (rows.length !== ids.length) throw new AtomicProposalError({ outcome: 'not_found' })
      const byId = new Map(rows.map((row) => [row.id, row]))
      const revisionMap = await new DrizzleScreenwritingRepository(tx as unknown as MinaDbClient).proposalRevisionMap(input.accountId, rows.map(row => row.id))
      const candidates = await Promise.all(input.proposals.map(async (item) => {
        const proposal = byId.get(item.proposalId)!
        const view = proposalFromRow(proposal, revisionMap.get(proposal.id))
        if (item.expectedProposalHash && checkHash(view) !== item.expectedProposalHash)
          throw new AtomicProposalError({ outcome: 'proposal_state_conflict', proposal: view })
        const [document] = await tx.select().from(scriptDocuments).where(and(eq(scriptDocuments.id, proposal.documentId), eq(scriptDocuments.accountId, input.accountId)))
        if (!document) throw new AtomicProposalError({ outcome: 'not_found' })
        return { scriptId: document.scriptId, documentId: document.id, content: item.content ?? view.proposedContent }
      }))
      for (const scriptId of [...new Set(candidates.map((item) => item.scriptId))].sort()) {
        await assertScriptDocumentContracts(tx, { accountId: input.accountId, scriptId, candidates: candidates.filter((item) => item.scriptId === scriptId), finalize: false, approval: this.checkpointApproval })
      }
      const timestamp = toDate(input.timestamp)
      const documents: ScriptDocument[] = []
      const appliedProposals: ScriptDocumentProposal[] = []
      for (const requested of input.proposals) {
        const proposal = byId.get(requested.proposalId)
        if (!proposal) throw new AtomicProposalError({ outcome: 'not_found' })
        if (proposal.status !== 'pending' && proposal.status !== 'conflict') {
          throw new AtomicProposalError({ outcome: 'proposal_state_conflict', proposal: proposalFromRow(proposal, revisionMap.get(proposal.id)) })
        }
        const [current] = await tx.select().from(scriptDocuments).where(and(
          eq(scriptDocuments.id, proposal.documentId), eq(scriptDocuments.accountId, input.accountId), isNull(scriptDocuments.deletedAt),
        )).limit(1)
        if (!current) throw new AtomicProposalError({ outcome: 'not_found' })
        if (current.version !== (requested.expectedCurrentVersion ?? proposal.baseVersion)) throw new AtomicProposalError({
          currentVersion: current.version, documentId: current.id, outcome: 'version_conflict',
        })
        const content = requested.content ?? proposalFromRow(proposal, revisionMap.get(proposal.id)).proposedContent
        const version = current.version + 1
        const contentHash = hash(content)
        const [updated] = await tx.update(scriptDocuments).set({
          actorType: 'ai',
          baseVersion: current.version,
          changeKind: 'ai',
          content,
          contentHash,
          sourceStepRunId: proposal.sourceStepRunId,
          basisRefs: proposal.basisRefs ?? current.basisRefs,
          updatedAt: timestamp,
          version,
        }).where(and(eq(scriptDocuments.id, current.id), eq(scriptDocuments.version, current.version))).returning()
        if (!updated) throw new AtomicProposalError({ currentVersion: version, documentId: current.id, outcome: 'version_conflict' })
        await tx.insert(scriptDocumentVersions).values({
          accountId: input.accountId,
          actorType: 'ai',
          authoredAt: timestamp,
          changeKind: 'ai',
          content,
          contentHash,
          createdAt: timestamp,
          documentId: current.id,
          id: requested.versionId,
          parentVersion: current.version,
          basisRefs: proposal.basisRefs ?? current.basisRefs,
          sourceStepRunId: proposal.sourceStepRunId,
          updatedAt: timestamp,
          version,
        })
        const [applied] = await tx.update(scriptDocumentProposals).set({
          appliedVersion: version, status: 'applied', updatedAt: timestamp,
        }).where(and(eq(scriptDocumentProposals.id, proposal.id), inArray(scriptDocumentProposals.status, ['pending', 'conflict']))).returning()
        if (!applied) throw new AtomicProposalError({ outcome: 'proposal_state_conflict', proposal: proposalFromRow(proposal, revisionMap.get(proposal.id)) })
        documents.push(documentFromRow(updated))
        appliedProposals.push(proposalFromRow(applied, revisionMap.get(applied.id)))
      }
      return { documents, outcome: 'applied' as const, proposals: appliedProposals }
    }
    try {
      return this.transactionScoped
        ? await apply(this.db)
        : await this.db.transaction((tx) => apply(tx as unknown as MinaDbClient))
    } catch (error) {
      if (error instanceof AtomicProposalError) return error.result
      throw error
    }
  }
}

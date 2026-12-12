import { checkHash } from '../../../modules/screenwriting/validation/core'
import { scriptDocumentExcerpt } from '@mina/contracts/modules/screenwriting'
import type {
ScriptDocument,
ScriptDocumentProposal,
ScriptDocumentVersion,
ScriptEpisode,
} from '@mina/contracts/modules/screenwriting'

import type {
ApplyScriptDocumentProposalsResult,
CreateScriptDocumentProposalRecordInput,
CreateScriptDocumentRecordInput,
CreateScriptRecordInput,
ReplaceScriptDocumentRecordInput,
ReplaceScriptDocumentRecordResult,
ScreenwritingRepository,
ScriptRecord,
} from '../../../modules/screenwriting/screenwriting.repository'

const hash = (value: string): string => new Bun.CryptoHasher('sha256').update(value).digest('hex')

export class FakeScreenwritingRepository implements ScreenwritingRepository {
  readonly documents = new Map<string, ScriptDocument>()
  /** The basis each draft gives its document once accepted. */
  private readonly proposalBasis = new Map<string, Record<string, number>>()
  readonly episodes = new Map<string, ScriptEpisode>()
  readonly proposals = new Map<string, ScriptDocumentProposal>()
  readonly scripts = new Map<string, ScriptRecord>()
  readonly versions = new Map<string, ScriptDocumentVersion[]>()

  async createScript(input: CreateScriptRecordInput): Promise<ScriptRecord> {
    const item: ScriptRecord = {
      accountId: input.accountId,
      createdAt: input.timestamp,
      ...(input.createdByUserId ? { createdByUserId: input.createdByUserId } : {}),
      id: input.id,
      ...(input.initialInput ? { initialInput: input.initialInput } : {}),
      locale: input.locale,
      ...(input.playbookId ? { playbookId: input.playbookId } : {}),
      status: 'drafting',
      title: input.title,
      updatedAt: input.timestamp,
    }
    this.scripts.set(item.id, item)
    return item
  }

  async findScript(accountId: string, scriptId: string) {
    const item = this.scripts.get(scriptId)
    return item?.accountId === accountId ? item : undefined
  }

  async listScripts(input: Parameters<ScreenwritingRepository['listScripts']>[0]) {
    const sorted = [...this.scripts.values()]
      .filter((item) => item.accountId === input.accountId)
      .filter((item) => !input.status || item.status === input.status)
      .filter((item) => !input.search || item.title.toLowerCase().includes(input.search.toLowerCase()))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id))
    const start = input.cursor ? Math.max(0, sorted.findIndex((item) => item.id === input.cursor) + 1) : 0
    const page = sorted.slice(start, start + input.limit + 1)
    const nextCursor = page.length > input.limit ? page[input.limit - 1]?.id : undefined
    return {
      items: page.slice(0, input.limit),
      ...(nextCursor ? { nextCursor } : {}),
    }
  }

  async updateScript(input: Parameters<ScreenwritingRepository['updateScript']>[0]) {
    const item = await this.findScript(input.accountId, input.scriptId)
    if (!item || (input.expectedUpdatedAt && item.updatedAt !== input.expectedUpdatedAt)) return undefined
    const updated: ScriptRecord = {
      ...item,
      ...(input.initialInput !== undefined ? { initialInput: input.initialInput } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.logline === null ? { logline: undefined } : input.logline !== undefined ? { logline: input.logline } : {}),
      ...(input.llmModel === null ? { llmModel: undefined } : input.llmModel !== undefined ? { llmModel: input.llmModel } : {}),
      ...(input.creativeNotes !== undefined ? { creativeNotes: input.creativeNotes.trim() || undefined } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.totalEpisodes !== undefined ? { totalEpisodes: input.totalEpisodes } : {}),
      updatedAt: input.timestamp,
    }
    this.scripts.set(item.id, updated)
    return updated
  }

  async softDeleteScript(accountId: string, scriptId: string) {
    const item = await this.findScript(accountId, scriptId)
    return item ? this.scripts.delete(scriptId) : false
  }

  async createEpisodes(input: Parameters<ScreenwritingRepository['createEpisodes']>[0]) {
    const items = input.episodes.map((episode): ScriptEpisode => ({
      accountId: input.accountId,
      createdAt: input.timestamp,
      id: episode.id,
      number: episode.number,
      scriptId: episode.scriptId,
      ...(episode.durationTargetSeconds ? { durationTargetSeconds: episode.durationTargetSeconds } : {}),
      ...(episode.sequenceNo ? { sequenceNo: episode.sequenceNo } : {}),
      ...(episode.size ? { size: episode.size } : {}),
      ...(episode.synopsis ? { synopsis: episode.synopsis } : {}),
      title: episode.title,
      updatedAt: input.timestamp,
    }))
    for (const item of items) this.episodes.set(item.id, item)
    return items
  }

  async findEpisode(accountId: string, episodeId: string) {
    const item = this.episodes.get(episodeId)
    return item?.accountId === accountId ? item : undefined
  }

  async listEpisodes(accountId: string, scriptId: string) {
    return [...this.episodes.values()]
      .filter((item) => item.accountId === accountId && item.scriptId === scriptId)
      .sort((left, right) => left.number - right.number)
  }

  async updateEpisode(input: Parameters<ScreenwritingRepository['updateEpisode']>[0]) {
    const item = await this.findEpisode(input.accountId, input.episodeId)
    if (!item) return undefined
    const updated: ScriptEpisode = {
      ...item,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.synopsis === null ? { synopsis: undefined } : input.synopsis !== undefined ? { synopsis: input.synopsis } : {}),
      ...(input.durationTargetSeconds === null
        ? { durationTargetSeconds: undefined }
        : input.durationTargetSeconds !== undefined ? { durationTargetSeconds: input.durationTargetSeconds } : {}),
      ...(input.sequenceNo === null
        ? { sequenceNo: undefined }
        : input.sequenceNo !== undefined ? { sequenceNo: input.sequenceNo } : {}),
      ...(input.size === null ? { size: undefined } : input.size !== undefined ? { size: input.size } : {}),
      updatedAt: input.timestamp,
    }
    this.episodes.set(item.id, updated)
    return updated
  }

  async createDocument(input: CreateScriptDocumentRecordInput): Promise<ScriptDocument> {
    const contentHash = hash(input.content)
    const item: ScriptDocument = {
      contentFormat: input.contentFormat ?? 'freeform',
      ...(input.bodySectionId ? { bodySectionId: input.bodySectionId } : {}),
      accountId: input.accountId,
      actorType: input.actorType ?? 'system',
      changeKind: input.changeKind ?? 'created',
      content: input.content,
      contentHash,
      createdAt: input.timestamp,
      docType: input.docType,
      ...(input.ownerStage && input.ownerStepId ? { ownerStage: input.ownerStage, ownerStepId: input.ownerStepId } : {}),
      ...(input.episodeId ? { episodeId: input.episodeId } : {}),
      id: input.id,
      scriptId: input.scriptId,
      title: input.title,
      updatedAt: input.timestamp,
      version: 1,
    }
    this.documents.set(item.id, item)
    this.versions.set(item.id, [{
      actorType: item.actorType,
      authoredAt: input.timestamp,
      changeKind: item.changeKind,
      content: item.content,
      contentHash,
      documentId: item.id,
      id: input.versionId,
      version: 1,
    }])
    return item
  }

  async findDocument(accountId: string, documentId: string) {
    const item = this.documents.get(documentId)
    return item?.accountId === accountId ? item : undefined
  }


  async markAutoAdopted(input: Parameters<ScreenwritingRepository['markAutoAdopted']>[0]) {
    for (const id of input.documentIds) {
      const document = this.documents.get(id)
      if (!document || document.accountId !== input.accountId || document.scriptId !== input.scriptId) continue
      if (input.pending && document.finalizedVersion) document.autoAdoptedVersion = document.finalizedVersion
      else delete document.autoAdoptedVersion
    }
  }

  async configureDocumentFormat(input: Parameters<ScreenwritingRepository['configureDocumentFormat']>[0]) {
    const current = await this.findDocument(input.accountId, input.documentId)
    if (current) Object.assign(current, { contentFormat: input.contentFormat, bodySectionId: input.bodySectionId, ...(input.ownerStage && input.ownerStepId ? { ownerStage: input.ownerStage, ownerStepId: input.ownerStepId } : {}) })
  }

  async findDocumentSlot(input: Parameters<ScreenwritingRepository['findDocumentSlot']>[0]) {
    return [...this.documents.values()].find((item) => item.accountId === input.accountId
      && item.scriptId === input.scriptId && item.docType === input.docType
      && (!input.ownerStage || item.ownerStage === input.ownerStage) && (!input.ownerStepId || item.ownerStepId === input.ownerStepId)
      && item.episodeId === input.episodeId)
  }

  async listDocuments(input: Parameters<ScreenwritingRepository['listDocuments']>[0]) {
    return [...this.documents.values()]
      .filter((item) => item.accountId === input.accountId && item.scriptId === input.scriptId)
      .filter((item) => !input.docType || item.docType === input.docType)
      .filter((item) => !input.episodeId || item.episodeId === input.episodeId)
      .filter((item) => !input.documentIds || input.documentIds.includes(item.id))
  }

  async listDocumentSummaries(input: Parameters<ScreenwritingRepository['listDocumentSummaries']>[0]) {
    return (await this.listDocuments(input)).map(({ content: _content, basisRefs: _basis, ...summary }) => summary)
  }

  async listDocumentListItems(input: Parameters<ScreenwritingRepository['listDocumentListItems']>[0]) {
    return (await this.listDocuments(input)).map(({ content, basisRefs: _basis, ...summary }) => ({
      ...summary, hasContent: /\S/.test(content), excerpt: scriptDocumentExcerpt(content),
    }))
  }

  async findDocumentVersion(accountId: string, documentId: string, version: number) {
    if (!await this.findDocument(accountId, documentId)) return undefined
    return this.versions.get(documentId)?.find((item) => item.version === version)
  }

  async listDocumentVersions(input: Parameters<ScreenwritingRepository['listDocumentVersions']>[0]) {
    if (!await this.findDocument(input.accountId, input.documentId)) return { items: [] }
    const sorted = [...(this.versions.get(input.documentId) ?? [])].sort((a, b) => b.version - a.version)
    const below = input.cursor ? sorted.filter((item) => item.version < Number(input.cursor)) : sorted
    const page = below.slice(0, input.limit + 1)
    const nextVersion = page.length > input.limit ? page[input.limit - 1]?.version : undefined
    return {
      items: page.slice(0, input.limit),
      ...(nextVersion ? { nextCursor: String(nextVersion) } : {}),
    }
  }

  async replaceDocument(input: ReplaceScriptDocumentRecordInput): Promise<ReplaceScriptDocumentRecordResult> {
    const current = await this.findDocument(input.accountId, input.documentId)
    if (!current) return { outcome: 'not_found' }
    if (current.version !== input.expectedVersion) {
      return { currentVersion: current.version, outcome: 'version_conflict' }
    }
    if (current.content === input.content && (input.title === undefined || input.title === current.title)) {
      return { document: current, outcome: 'unchanged' }
    }
    const version = current.version + 1
    const contentHash = hash(input.content)
    const updated: ScriptDocument = {
      ...current,
      ...(input.basisRefs !== undefined ? { basisRefs: input.basisRefs ?? undefined } : {}),
      actorType: input.actorType,
      baseVersion: input.expectedVersion,
      changeKind: input.changeKind,
      content: input.content,
      contentHash,
      ...(input.sourceStepRunId ? { sourceStepRunId: input.sourceStepRunId } : {}),
      ...(input.authoredByUserId ? { lastEditedByUserId: input.authoredByUserId } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      updatedAt: input.timestamp,
      version,
    }
    this.documents.set(current.id, updated)
    this.versions.set(current.id, [...(this.versions.get(current.id) ?? []), {
      actorType: input.actorType,
      authoredAt: input.timestamp,
      ...(input.authoredByUserId ? { authoredByUserId: input.authoredByUserId } : {}),
      changeKind: input.changeKind,
      content: input.content,
      contentHash,
      documentId: current.id,
      id: input.versionId,
      parentVersion: current.version,
      ...(updated.basisRefs ? { basisRefs: updated.basisRefs } : {}),
      ...(input.sourceStepRunId ? { sourceStepRunId: input.sourceStepRunId } : {}),
      version,
    }])
    return { document: updated, outcome: 'replaced' }
  }

  async finalizeDocument(input: Parameters<ScreenwritingRepository['finalizeDocument']>[0]) {
    const current = await this.findDocument(input.accountId, input.documentId)
    if (!current) return undefined
    if (current.contentFormat === 'freeform' && !current.content.trim()) throw new Error('SCRIPT_DOCUMENT_EMPTY')
    const updated = { ...current, finalizedVersion: current.version, updatedAt: input.timestamp }
    this.documents.set(current.id, updated)
    return updated
  }

  async createDocumentProposal(input: CreateScriptDocumentProposalRecordInput) {
    if (input.basisRefs) this.proposalBasis.set(input.id, input.basisRefs)
    const item: ScriptDocumentProposal = {
      accountId: input.accountId,
      baseVersion: input.baseVersion,
      ...(input.baseContentHash ? { baseContentHash: input.baseContentHash } : {}),
      createdAt: input.timestamp,
      decisions: {},
      documentId: input.documentId,
      id: input.id,
      proposedContent: input.proposedContent,
      revisions: input.revisions ?? [],
      ...(input.sectionId ? { sectionId: input.sectionId } : {}),
      ...(input.sourceStepRunId ? { sourceStepRunId: input.sourceStepRunId } : {}),
      status: 'pending',
      updatedAt: input.timestamp,
    }
    this.proposals.set(item.id, item)
    return item
  }

  async findDocumentProposal(accountId: string, documentId: string, proposalId: string) {
    const item = this.proposals.get(proposalId)
    return item?.accountId === accountId && item.documentId === documentId ? item : undefined
  }

  async listDocumentProposals(input: Parameters<ScreenwritingRepository['listDocumentProposals']>[0]) {
    const sorted = [...this.proposals.values()].filter(p => p.accountId === input.accountId && p.documentId === input.documentId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    const start = input.cursor ? sorted.findIndex(p => p.id === input.cursor) + 1 : 0
    const items = sorted.slice(start, start + input.limit)
    return { items: items.map(({ proposedContent: _content, revisions, ...proposal }) => ({ ...proposal,
      revisions: (revisions ?? []).map(({ before: _before, after: _after, ...revision }) => revision) })),
      ...(start + items.length < sorted.length ? { nextCursor: items.at(-1)!.id } : {}) }
  }

  async findDocumentProposalById(accountId: string, proposalId: string) {
    const item = this.proposals.get(proposalId)
    return item?.accountId === accountId ? item : undefined
  }

  async updateDocumentProposalDecisions(input: Parameters<ScreenwritingRepository['updateDocumentProposalDecisions']>[0]) {
    const current = await this.findDocumentProposal(input.accountId, input.documentId, input.proposalId)
    if (!current || (input.expectedProposalHash && checkHash(current) !== input.expectedProposalHash)) return undefined
    const updated = { ...current, decisions: input.decisions, updatedAt: input.timestamp }
    this.proposals.set(current.id, updated)
    return updated
  }

  async updateDocumentProposalContent(input: Parameters<ScreenwritingRepository['updateDocumentProposalContent']>[0]) {
    const current = await this.findDocumentProposal(input.accountId, input.documentId, input.proposalId)
    if (!current || current.updatedAt !== input.expectedUpdatedAt
      || (current.status !== 'pending' && current.status !== 'conflict')) return undefined
    const updated = {
      ...current,
      decisions: {},
      proposedContent: input.content,
      ...(input.revisions ? { revisions: input.revisions } : {}),
      status: 'pending' as const,
      updatedAt: input.timestamp,
    }
    this.proposals.set(current.id, updated)
    return updated
  }

  async rejectDocumentProposal(input: Parameters<ScreenwritingRepository['rejectDocumentProposal']>[0]) {
    const current = await this.findDocumentProposal(input.accountId, input.documentId, input.proposalId)
    if (!current) return undefined
    const updated = { ...current, status: 'rejected' as const, updatedAt: input.timestamp }
    this.proposals.set(current.id, updated)
    return updated
  }

  async applyDocumentProposals(input: Parameters<ScreenwritingRepository['applyDocumentProposals']>[0]): Promise<ApplyScriptDocumentProposalsResult> {
    const proposals: ScriptDocumentProposal[] = []
    for (const requested of input.proposals) {
      const proposal = this.proposals.get(requested.proposalId)
      if (!proposal || proposal.accountId !== input.accountId) return { outcome: 'not_found' }
      if ((requested.expectedProposalHash && checkHash(proposal) !== requested.expectedProposalHash) || (proposal.status !== 'pending' && proposal.status !== 'conflict')) {
        return { outcome: 'proposal_state_conflict', proposal }
      }
      const document = await this.findDocument(input.accountId, proposal.documentId)
      if (!document) return { outcome: 'not_found' }
      if (document.version !== (requested.expectedCurrentVersion ?? proposal.baseVersion)) {
        return { currentVersion: document.version, documentId: document.id, outcome: 'version_conflict' }
      }
      proposals.push(proposal)
    }
    const documents: ScriptDocument[] = []
    for (const [index, proposal] of proposals.entries()) {
      const requested = input.proposals[index]
      if (!requested) continue
      const result = await this.replaceDocument({
        accountId: input.accountId,
        actorType: 'ai',
        changeKind: 'ai',
        content: requested.content ?? proposal.proposedContent,
        ...(this.proposalBasis.has(proposal.id) ? { basisRefs: this.proposalBasis.get(proposal.id)! } : {}),
        documentId: proposal.documentId,
        expectedVersion: requested.expectedCurrentVersion ?? proposal.baseVersion,
        ...(proposal.sourceStepRunId ? { sourceStepRunId: proposal.sourceStepRunId } : {}),
        timestamp: input.timestamp,
        versionId: requested.versionId,
      })
      if (result.outcome !== 'replaced' && result.outcome !== 'unchanged') return result.outcome === 'version_conflict'
        ? { currentVersion: result.currentVersion, documentId: proposal.documentId, outcome: 'version_conflict' }
        : { outcome: 'not_found' }
      documents.push(result.document)
      const applied = { ...proposal, appliedVersion: result.document.version, status: 'applied' as const, updatedAt: input.timestamp }
      this.proposals.set(proposal.id, applied)
    }
    return { documents, outcome: 'applied', proposals: proposals.map((proposal) => this.proposals.get(proposal.id)!) }
  }
}

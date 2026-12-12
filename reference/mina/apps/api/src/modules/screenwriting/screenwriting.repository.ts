import type {
Script,
ScriptDocument,
ScriptDocumentActorType,
ScriptDocumentChangeKind,
ScriptDocumentProposal,
ScriptDocumentProposalDecision,
ScriptDocumentSummary as ScriptDocumentListItem,
ScriptDocumentVersion,
ScriptEpisode
} from '@mina/contracts/modules/screenwriting'

export interface ScriptRecord extends Script {
  initialInput?: string
}

/** A document without its body or basis: what operations compare and lists are built from. */
export type ScriptDocumentSummary = Omit<ScriptDocument, 'content' | 'basisRefs'>

export type ScriptDocumentProposalSummary = Omit<ScriptDocumentProposal, 'proposedContent' | 'revisions'> & {
  revisions: Array<Omit<NonNullable<ScriptDocumentProposal['revisions']>[number], 'before' | 'after'>>
}

export interface CreateScriptRecordInput {
  accountId: string
  createdByUserId?: string
  id: string
  initialInput?: string
  locale: Script['locale']
  playbookId?: string
  /** Set only by the market's trial start. */
  marketTrialListingId?: string
  timestamp: string
  title: string
}

export interface CreateScriptDocumentRecordInput {
  ownerStage?: number
  ownerStepId?: string
  contentFormat?: ScriptDocument['contentFormat']
  bodySectionId?: string
  accountId: string
  actorType?: ScriptDocumentActorType
  changeKind?: ScriptDocumentChangeKind
  content: string
  docType: ScriptDocument['docType']
  episodeId?: string
  id: string
  scriptId: string
  timestamp: string
  title: string
  versionId: string
}

export interface ReplaceScriptDocumentRecordInput {
  /** Omitted keeps the current basis; a restore brings back the restored version's. */
  basisRefs?: Record<string, number> | null
  accountId: string
  actorType: ScriptDocumentActorType
  authoredByUserId?: string
  changeKind: ScriptDocumentChangeKind
  content: string
  documentId: string
  expectedVersion: number
  sourceStepRunId?: string
  timestamp: string
  title?: string
  versionId: string
}

export type ReplaceScriptDocumentRecordResult =
  | { outcome: 'replaced'; document: ScriptDocument }
  | { outcome: 'unchanged'; document: ScriptDocument }
  | { outcome: 'not_found' }
  | { outcome: 'version_conflict'; currentVersion: number }

export interface CreateScriptDocumentProposalRecordInput {
  revisions?: ScriptDocumentProposal['revisions']
  purpose?: 'amend' | 'sync'
  basisRefs?: Record<string, number>
  accountId: string
  baseContentHash?: string
  baseVersion: number
  documentId: string
  id: string
  proposedContent: string
  sectionId?: string
  sourceStepRunId?: string
  timestamp: string
}

export type ApplyScriptDocumentProposalsResult =
  | { outcome: 'applied'; documents: ScriptDocument[]; proposals: ScriptDocumentProposal[] }
  | { outcome: 'not_found' }
  | { outcome: 'proposal_state_conflict'; proposal: ScriptDocumentProposal }
  | { outcome: 'version_conflict'; currentVersion: number; documentId: string }

export interface ScreenwritingRepository {
  applyDocumentProposals(input: {
    accountId: string
    proposals: Array<{
      content?: string
      expectedCurrentVersion?: number
      expectedProposalHash?: string
      proposalId: string
      versionId: string
    }>
    timestamp: string
  }): Promise<ApplyScriptDocumentProposalsResult>
  createDocument(input: CreateScriptDocumentRecordInput): Promise<ScriptDocument>
  createDocumentProposal(input: CreateScriptDocumentProposalRecordInput): Promise<ScriptDocumentProposal>
  createEpisodes(input: {
    accountId: string
    episodes: Array<{
      durationTargetSeconds?: number
      id: string
      number: number
      scriptId: string
      sequenceNo?: number
      size?: ScriptEpisode['size']
      synopsis?: string
      title: string
    }>
    timestamp: string
  }): Promise<ScriptEpisode[]>
  createScript(input: CreateScriptRecordInput): Promise<ScriptRecord>
  finalizeDocument(input: {
    accountId: string
    documentId: string
    timestamp: string
  }): Promise<ScriptDocument | undefined>
  findDocument(accountId: string, documentId: string): Promise<ScriptDocument | undefined>
  /** Auto-write's review mark: `pending` records the adopted version as unreviewed, otherwise the mark is cleared. */
  markAutoAdopted(input: { accountId: string; scriptId: string; documentIds: readonly string[]; pending: boolean }): Promise<void>
  configureDocumentFormat(input: { accountId: string; documentId: string; contentFormat: 'freeform'; bodySectionId: string; ownerStage?: number; ownerStepId?: string }): Promise<void>
  findDocumentProposal(
    accountId: string,
    documentId: string,
    proposalId: string,
  ): Promise<ScriptDocumentProposal | undefined>
  listDocumentProposals(input: { accountId: string; documentId: string; cursor?: string; limit: number }): Promise<{ items: ScriptDocumentProposalSummary[]; nextCursor?: string }>
  findDocumentProposalById(accountId: string, proposalId: string): Promise<ScriptDocumentProposal | undefined>
  findDocumentSlot(input: {
    ownerStage?: number
    ownerStepId?: string
    accountId: string
    docType: ScriptDocument['docType']
    episodeId?: string
    scriptId: string
  }): Promise<ScriptDocument | undefined>
  findDocumentVersion(
    accountId: string,
    documentId: string,
    version: number,
  ): Promise<ScriptDocumentVersion | undefined>
  findEpisode(accountId: string, episodeId: string): Promise<ScriptEpisode | undefined>
  findScript(accountId: string, scriptId: string): Promise<ScriptRecord | undefined>
  listDocumentVersions(input: {
    accountId: string
    cursor?: string
    documentId: string
    limit: number
  }): Promise<{ items: Omit<ScriptDocumentVersion, 'content'>[]; nextCursor?: string }>
  listDocuments(input: {
    accountId: string
    docType?: ScriptDocument['docType']
    episodeId?: string
    documentIds?: string[]
    scriptId: string
  }): Promise<ScriptDocument[]>
  listDocumentSummaries(input: {
    accountId: string
    docType?: ScriptDocument['docType']
    episodeId?: string
    scriptId: string
  }): Promise<ScriptDocumentSummary[]>
  /** What lists and overviews send to the browser: metadata, an emptiness flag and a short excerpt, never the body. */
  listDocumentListItems(input: {
    accountId: string
    docType?: ScriptDocument['docType']
    episodeId?: string
    scriptId: string
  }): Promise<ScriptDocumentListItem[]>
  listEpisodes(accountId: string, scriptId: string): Promise<ScriptEpisode[]>
  listScripts(input: {
    accountId: string
    cursor?: string
    limit: number
    search?: string
    status?: Script['status']
  }): Promise<{ items: ScriptRecord[]; nextCursor?: string }>
  rejectDocumentProposal(input: {
    accountId: string
    documentId: string
    proposalId: string
    timestamp: string
  }): Promise<ScriptDocumentProposal | undefined>
  replaceDocument(input: ReplaceScriptDocumentRecordInput): Promise<ReplaceScriptDocumentRecordResult>
  softDeleteScript(accountId: string, scriptId: string, timestamp: string): Promise<boolean>
  updateDocumentProposalDecisions(input: {
    accountId: string
    decisions: Record<string, ScriptDocumentProposalDecision>
    documentId: string
    expectedProposalHash?: string
    proposalId: string
    timestamp: string
  }): Promise<ScriptDocumentProposal | undefined>
  updateDocumentProposalContent(input: {
    revisions?: ScriptDocumentProposal['revisions']
    accountId: string
    content: string
    documentId: string
    expectedUpdatedAt: string
    proposalId: string
    timestamp: string
  }): Promise<ScriptDocumentProposal | undefined>
  updateEpisode(input: {
    accountId: string
    durationTargetSeconds?: number | null
    episodeId: string
    sequenceNo?: number | null
    size?: ScriptEpisode['size'] | null
    synopsis?: string | null
    timestamp: string
    title?: string
  }): Promise<ScriptEpisode | undefined>
  updateScript(input: {
    initialInput?: string
    expectedUpdatedAt?: string
    accountId: string
    logline?: string | null
    /** `null` returns the script to the account's default model. */
    llmModel?: string | null
    creativeNotes?: string
    scriptId: string
    status?: Script['status']
    timestamp: string
    title?: string
    totalEpisodes?: number
  }): Promise<ScriptRecord | undefined>
}

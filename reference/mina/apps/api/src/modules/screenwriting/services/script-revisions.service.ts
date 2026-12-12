import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import type { ScriptRevisionDocumentState, ScriptStaleReference } from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from '../../../db/client'
import { scriptDocumentProposals, scriptDocumentVersions, scriptDocuments } from '../../../db/schema'
import { HttpError } from '../../../lib/http/http-error'
import type { AiCredentialResolver } from '../../ai-credentials/credential-resolver'
import type { OperationGuard } from '../../security/operation-guard'
import type { ScriptModelGateway } from '../capability/model-gateway'
import type { DrizzleScriptCheckpointCommitter } from '../checkpoint-committer'
import { adoptedVersion, staleReferences } from '../revision-basis'
import type { ScreenwritingRepository } from '../screenwriting.repository'
import type { ScreenwritingRuntimeRepository } from '../runtime.repository'
import type { ScriptDocumentsService } from './script-documents.service'
import type { ScriptStagesService } from './script-stages.service'

const createId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`
const nowIso = () => new Date().toISOString()

/** Distilled standards for revising an adopted manuscript; the request decides what changes. */
const REVISION_STANDARDS = [
  'You revise one adopted manuscript inside a professional writing workbench.',
  'Return only the complete revised body of the active document: no envelope, heading added for the platform, or explanation.',
  'Change what the request requires, including the setups, references and continuity it implies elsewhere in this document. Every other passage, line break, notation and author choice stays exactly as written.',
  'The references are the adopted sources this document follows. Depart from them only where the request says so.',
  'The stage and step instructions describe how this document is written; apply them to the passages you change.',
].join('\n')
/** A sync's answer when the upstream change does not touch the document: the body is not repeated. */
export const SCRIPT_SYNC_UNCHANGED = '[[UNCHANGED]]'
const SYNC_STANDARDS = [
  'The request is to carry the listed upstream changes into this document.',
  'A passage changes only when it contradicts what the changed upstream now establishes, or omits something the upstream now requires of this document. Everything else stays verbatim.',
  `When nothing in this document conflicts with the changes, return exactly ${SCRIPT_SYNC_UNCHANGED} and nothing else.`,
].join('\n')

type DocumentRow = Pick<typeof scriptDocuments.$inferSelect, 'id' | 'title' | 'version' | 'finalizedVersion' | 'contentHash' | 'basisRefs' | 'deletedAt'>

/** Amend and sync for adopted manuscripts (docs/design/script-revision-sync). */
export class ScriptRevisionsService {
  constructor(
    private readonly db: MinaDbClient,
    private readonly repository: ScreenwritingRepository,
    private readonly runtime: ScreenwritingRuntimeRepository,
    private readonly documents: ScriptDocumentsService,
    private readonly stages: ScriptStagesService,
    private readonly committer: DrizzleScriptCheckpointCommitter,
    private readonly gateway?: ScriptModelGateway,
    private readonly credentialResolver?: AiCredentialResolver,
    private readonly operationGuard?: OperationGuard,
  ) {}

  /** Working changes, basis and staleness of every manuscript in one pass: two
   * metadata queries, no bodies. */
  async state(accountId: string, scriptId: string): Promise<ScriptRevisionDocumentState[]> {
    const rows = await this.db.select({ id: scriptDocuments.id, title: scriptDocuments.title, version: scriptDocuments.version,
      finalizedVersion: scriptDocuments.finalizedVersion, contentHash: scriptDocuments.contentHash, basisRefs: scriptDocuments.basisRefs,
      deletedAt: scriptDocuments.deletedAt }).from(scriptDocuments)
      .where(and(eq(scriptDocuments.accountId, accountId), eq(scriptDocuments.scriptId, scriptId)))
    const hashes = new Map((await this.db.select({ documentId: scriptDocumentVersions.documentId, version: scriptDocumentVersions.version,
      contentHash: scriptDocumentVersions.contentHash }).from(scriptDocumentVersions)
      .innerJoin(scriptDocuments, eq(scriptDocuments.id, scriptDocumentVersions.documentId))
      .where(and(eq(scriptDocuments.accountId, accountId), eq(scriptDocuments.scriptId, scriptId), eq(scriptDocumentVersions.accountId, accountId))))
      .map(row => [`${row.documentId}:${row.version}`, row.contentHash]))
    const pending = await this.db.select({ id: scriptDocumentProposals.id, documentId: scriptDocumentProposals.documentId, purpose: scriptDocumentProposals.purpose })
      .from(scriptDocumentProposals).innerJoin(scriptDocuments, eq(scriptDocuments.id, scriptDocumentProposals.documentId))
      .where(and(eq(scriptDocuments.accountId, accountId), eq(scriptDocuments.scriptId, scriptId), isNotNull(scriptDocumentProposals.purpose),
        inArray(scriptDocumentProposals.status, ['pending', 'conflict'])))
    const byId = new Map(rows.map(row => [row.id, { ...row, deleted: Boolean(row.deletedAt) }]))
    return rows.filter(row => !row.deletedAt).map(row => {
      const draft = pending.find(item => item.documentId === row.id)
      return {
        id: row.id, adoptedVersion: row.finalizedVersion, version: row.version,
        workingChanges: row.finalizedVersion !== null && row.version !== row.finalizedVersion && row.contentHash !== hashes.get(`${row.id}:${row.finalizedVersion}`),
        basis: row.basisRefs ?? {},
        stale: this.titled(staleReferences(row.basisRefs, byId, hashes), byId),
        ...(draft?.purpose ? { pendingRevision: { proposalId: draft.id, purpose: draft.purpose } } : {}),
      }
    })
  }

  private titled(references: Omit<ScriptStaleReference, 'title'>[], rows: ReadonlyMap<string, DocumentRow>): ScriptStaleReference[] {
    return references.map(reference => ({ ...reference, title: rows.get(reference.documentId)?.title ?? '' }))
  }

  /** Adopt the working text in place. */
  async adopt(accountId: string, documentId: string, expectedVersion: number) {
    const document = await this.documents.get(accountId, documentId)
    return this.committer.amend({ accountId, scriptId: document.scriptId, documentId, expectedVersion, timestamp: nowIso() })
  }

  /** Return the working text to the adopted text. Recorded as a restore so the
   * discarded edit stays in history; downstream sees equal text, not a change. */
  async discard(accountId: string, documentId: string, expectedVersion: number, userId?: string) {
    const document = await this.documents.get(accountId, documentId)
    if (!document.finalizedVersion) throw new HttpError(409, 'SCRIPT_REVISION_NOT_ADOPTED', { fallbackMessage: 'This manuscript has no adopted version to return to.', messageKey: 'api_error_script_revision_not_adopted' })
    if (document.finalizedVersion === document.version) return document
    await this.documents.restore({ accountId, documentId, expectedCurrentVersion: expectedVersion, sourceVersion: document.finalizedVersion, ...(userId ? { userId } : {}) })
    const restored = await this.repository.finalizeDocument({ accountId, documentId, timestamp: nowIso() })
    if (!restored) throw new HttpError(404, 'SCRIPT_DOCUMENT_NOT_FOUND', { fallbackMessage: 'Script document not found.' })
    return restored
  }

  /** Keep the manuscript as written and follow the upstream's current adopted text. */
  async acknowledge(accountId: string, documentId: string, upstreamIds?: readonly string[]) {
    const document = await this.documents.get(accountId, documentId)
    const [row] = await this.db.select({ basisRefs: scriptDocuments.basisRefs }).from(scriptDocuments)
      .where(and(eq(scriptDocuments.id, documentId), eq(scriptDocuments.accountId, accountId), isNull(scriptDocuments.deletedAt)))
    const basis = { ...(row?.basisRefs ?? {}) }
    const ids = Object.keys(basis).filter(id => !upstreamIds || upstreamIds.includes(id))
    if (ids.length) {
      const upstream = await this.db.select({ id: scriptDocuments.id, version: scriptDocuments.version, finalizedVersion: scriptDocuments.finalizedVersion })
        .from(scriptDocuments).where(and(eq(scriptDocuments.accountId, accountId), inArray(scriptDocuments.id, ids)))
      for (const item of upstream) basis[item.id] = adoptedVersion(item)
      await this.db.update(scriptDocuments).set({ basisRefs: basis }).where(and(eq(scriptDocuments.id, documentId), eq(scriptDocuments.accountId, accountId)))
    }
    return document
  }

  /** An AI draft of the manuscript: `amend` follows the author's request, `sync`
   * carries the stale upstream changes in. The draft waits for the author; one
   * revision draft per manuscript, a newer one replaces the older. */
  async revise(input: { accountId: string; userId?: string; documentId: string; purpose: 'amend' | 'sync'; instruction: string }) {
    if (!this.gateway) throw new HttpError(503, 'SCRIPT_AI_NOT_CONFIGURED', { fallbackMessage: 'The screenwriting AI service is not configured.' })
    const owner = await this.documents.get(input.accountId, input.documentId)
    const context = await this.stages.revisionContext(input.accountId, owner.scriptId, input.documentId)
    const { document, script } = context
    const stale = input.purpose === 'sync'
      ? (await this.state(input.accountId, script.id)).find(item => item.id === document.id)?.stale ?? [] : []
    const upstreamChanges = await Promise.all(stale.map(async reference => {
      const [before, after] = await Promise.all([reference.fromVersion, reference.toVersion].map(version =>
        this.documents.version(input.accountId, reference.documentId, version).then(item => item.content, () => null)))
      return { title: reference.title, fromVersion: reference.fromVersion, toVersion: reference.toVersion, before, after }
    }))
    const credential = this.credentialResolver ? await this.credentialResolver.resolveActive({ accountId: input.accountId, capability: 'llm' }) : undefined
    await this.operationGuard?.assertBillingAllowed({ billableAccountId: input.accountId, billingModes: [credential?.billingMode ?? 'platform_credit'] })
    const result = await this.gateway.generateCreativeText({
      outputLocale: script.locale,
      // The script's own model choice applies here as it does to its steps.
      credentialBinding: { source: credential?.source ?? 'system', ...(script.llmModel ? { model: script.llmModel } : {}) },
      stableSystem: [REVISION_STANDARDS, ...(input.purpose === 'sync' ? [SYNC_STANDARDS] : []),
        context.definition.instruction ? `## Stage instruction\n${context.definition.instruction}` : '',
        context.step?.instruction ? `## Step instruction (${context.step.title})\n${context.step.instruction}` : ''].filter(Boolean).join('\n\n'),
      tier: 'main',
      trace: { accountId: input.accountId, attempt: 0, purpose: 'revision', callId: createId('revision_call'), scriptId: script.id,
        ...(context.episodeNumber ? { episodeNumber: context.episodeNumber } : {}) },
      user: JSON.stringify({
        task: input.purpose === 'sync' ? 'sync_upstream_changes' : 'amend_by_request',
        document: { title: document.title, docType: document.docType, ...(context.episodeNumber ? { episodeNumber: context.episodeNumber } : {}), content: document.content },
        ...(input.instruction ? { request: input.instruction } : {}),
        ...(upstreamChanges.length ? { upstreamChanges } : {}),
        upstream: context.upstream,
        references: context.references.map(reference => ({ title: reference.source?.title, docType: reference.docType,
          ...(reference.episodeNumber ? { episodeNumber: reference.episodeNumber } : {}), content: reference.content })),
      }),
    })
    const content = result.value.trim() ? result.value : document.content
    const current = await this.documents.get(input.accountId, document.id)
    if (current.version !== document.version) throw new HttpError(409, 'SCRIPT_DOCUMENT_VERSION_CONFLICT', { fallbackMessage: 'The document changed while the draft was written. Ask again.', params: { currentVersion: current.version } })
    // A sync the upstream change does not touch lands as "follows the new upstream": no draft to review,
    // no new version, so nothing downstream of this manuscript becomes stale because of it.
    if (input.purpose === 'sync' && (content.trim() === SCRIPT_SYNC_UNCHANGED || content.trim() === document.content.trim())) {
      await this.acknowledge(input.accountId, document.id, stale.map(item => item.documentId))
      return { changes: 0 }
    }
    for (const draft of await this.pendingRevisions(input.accountId, document.id)) {
      await this.repository.rejectDocumentProposal({ accountId: input.accountId, documentId: document.id, proposalId: draft, timestamp: nowIso() })
    }
    const timestamp = nowIso()
    const proposal = await this.repository.createDocumentProposal({ id: createId('script_doc_proposal'), accountId: input.accountId, documentId: document.id,
      baseVersion: document.version, ...(document.contentHash ? { baseContentHash: document.contentHash } : {}), proposedContent: content, timestamp,
      purpose: input.purpose, ...(input.purpose === 'sync' ? { basisRefs: { ...context.basis, ...Object.fromEntries(stale.map(item => [item.documentId, item.toVersion])) } } : {}),
      revisions: [{ id: createId('script_draft_revision'), before: document.content, after: content, changeKind: 'ai', authoredAt: timestamp }] })
    const changes = computeDocumentDiff({ before: document.content, after: content, fromVersion: document.version, toVersion: document.version + 1 }).stats.hunkCount
    if (context.run.sessionId) {
      if (input.instruction) await this.runtime.appendMessage({ accountId: input.accountId, sessionId: context.run.sessionId, id: createId('script_message'),
        role: 'user', kind: 'user_note', body: { type: 'text', text: input.instruction }, ...(input.userId ? { authoredByUserId: input.userId } : {}), timestamp })
      await this.runtime.appendMessage({ accountId: input.accountId, sessionId: context.run.sessionId, id: createId('script_message'), role: 'agent', kind: 'revision',
        body: { type: 'revision', purpose: input.purpose, documentId: document.id, proposalId: proposal.id, changes,
          ...(stale.length ? { upstream: stale } : {}) }, timestamp })
    }
    return { proposal, changes }
  }

  /** Accepting a sync draft adopts it: the point of a sync is to land. */
  async afterApply(accountId: string, documentId: string, purpose: 'amend' | 'sync' | undefined) {
    if (purpose !== 'sync') return
    const document = await this.documents.get(accountId, documentId)
    if (document.finalizedVersion !== document.version) await this.adopt(accountId, documentId, document.version)
  }

  private async pendingRevisions(accountId: string, documentId: string) {
    return (await this.db.select({ id: scriptDocumentProposals.id }).from(scriptDocumentProposals).where(and(eq(scriptDocumentProposals.accountId, accountId),
      eq(scriptDocumentProposals.documentId, documentId), isNotNull(scriptDocumentProposals.purpose), inArray(scriptDocumentProposals.status, ['pending', 'conflict']))))
      .map(row => row.id)
  }
}

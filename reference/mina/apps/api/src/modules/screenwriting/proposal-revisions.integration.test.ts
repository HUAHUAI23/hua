import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeProposalRevisions } from '../../db/upgrade-proposal-revisions'
import { DrizzleScreenwritingRepository } from './screenwriting.drizzle-repository'
import { ScriptDocumentsService } from './services/script-documents.service'
import { checkHash } from './validation/core'
import { putPlaybookSnapshot } from './playbook-snapshot-store'
import { resolveScriptPlaybook } from './capability/playbook-resolution'
import { scriptStageRuns, scriptStepRuns } from '../../db/schema'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `proposal_revisions_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('immutable proposal revisions preserve editing, recovery and atomicity', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let repository: DrizzleScreenwritingRepository, documents: ScriptDocumentsService
  const timestamp = '2026-10-01T12:00:00.000Z'
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice() {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 5, onnotice() {} })
    await createSchemaTables(client, ['accounts', 'scripts', 'script_documents', 'script_document_versions',
      'script_document_proposals', 'script_document_proposal_revisions', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs'])
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('author','user','Author','author'), ('other','other-user','Other','other')`
    db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleScreenwritingRepository(db); documents = new ScriptDocumentsService(repository)
    await repository.createScript({ accountId: 'author', id: 'story', title: 'Test', locale: 'en', timestamp })
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })
  const document = async (id: string) => {
    await repository.createScript({ accountId: 'author', id: `story-${id}`, title: id, locale: 'en', timestamp })
    return repository.createDocument({ accountId: 'author', scriptId: `story-${id}`, id, docType: 'custom_material',
      title: id, content: 'Original 🐈\r\n', timestamp, versionId: `${id}-v1`, contentFormat: 'freeform' })
  }
  const proposal = async (id: string, content = 'Candidate 🐈\r\n') => {
    const doc = await document(id)
    return repository.createDocumentProposal({ accountId: 'author', documentId: doc.id, id: `${id}-proposal`, baseVersion: 1,
      proposedContent: content, timestamp })
  }
  const count = async (id: string) => Number((await client`SELECT count(*) AS n FROM script_document_proposal_revisions WHERE proposal_id = ${id}`)[0]!.n)

  test('a body without history reads exactly and does not invent a revision', async () => {
    const created = await proposal('initial')
    expect(created).toMatchObject({ proposedContent: 'Candidate 🐈\r\n', revisions: [], updatedAt: timestamp })
    expect(await repository.findDocumentProposal('author', 'initial', created.id)).toEqual(created)
    const [row] = await client`SELECT proposed_content,revisions,revision,current_revision_id FROM script_document_proposals WHERE id = ${created.id}`
    expect(row).toMatchObject({ proposed_content: '', revisions: [], revision: 0 })
    expect(row!.current_revision_id).toBeString()
    expect(await count(created.id)).toBe(1)
  })

  test('edits, undo and redo append once and never grow the hot row body', async () => {
    const created = await proposal('edit', 'A'.repeat(65_536))
    const edited = await documents.saveProposalDraft({ accountId: 'author', documentId: 'edit', proposalId: created.id,
      expectedUpdatedAt: created.updatedAt, content: 'B'.repeat(65_536) })
    const undo = await documents.saveProposalDraft({ accountId: 'author', documentId: 'edit', proposalId: created.id,
      expectedUpdatedAt: edited.updatedAt, content: created.proposedContent, changeKind: 'undo' })
    const redo = await documents.saveProposalDraft({ accountId: 'author', documentId: 'edit', proposalId: created.id,
      expectedUpdatedAt: undo.updatedAt, content: edited.proposedContent, changeKind: 'redo' })
    expect(redo.revisions?.map(row => [row.before, row.after, row.changeKind])).toEqual([
      [created.proposedContent, edited.proposedContent, 'manual'], [edited.proposedContent, created.proposedContent, 'undo'],
      [created.proposedContent, edited.proposedContent, 'redo'],
    ])
    expect(await count(created.id)).toBe(4)
    const [hot] = await client`SELECT proposed_content,revisions,revision FROM script_document_proposals WHERE id = ${created.id}`
    expect(hot).toEqual({ proposed_content: '', revisions: [], revision: 3 })
    const history = (await repository.listDocumentProposals({ accountId: 'author', documentId: 'edit', limit: 20 })).items[0]!
    expect(history).not.toHaveProperty('proposedContent')
    expect(history.revisions).toEqual(redo.revisions!.map(({ before: _before, after: _after, ...revision }) => revision))
    await documents.saveProposalDraft({ accountId: 'author', documentId: 'edit', proposalId: created.id,
      expectedUpdatedAt: redo.updatedAt, content: redo.proposedContent })
    expect(await count(created.id)).toBe(4)
  })

  test('concurrent CAS editors produce one revision and stale saves produce none', async () => {
    const created = await proposal('concurrent')
    const edit = (content: string) => repository.updateDocumentProposalContent({ accountId: 'author', documentId: 'concurrent', proposalId: created.id,
      expectedUpdatedAt: created.updatedAt, content, timestamp: '2026-10-02T12:00:00.000Z' })
    const results = await Promise.all([edit('Winner A'), edit('Winner B')])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await count(created.id)).toBe(2)
    expect(await edit('Stale')).toBeUndefined()
    expect(await count(created.id)).toBe(2)
  })

  test('revision insertion failure rolls back both metadata and body', async () => {
    const created = await proposal('failure')
    const [existing] = await client`SELECT id FROM script_document_proposal_revisions WHERE proposal_id = ${created.id}`
    await expect(repository.updateDocumentProposalContent({ accountId: 'author', documentId: 'failure', proposalId: created.id,
      expectedUpdatedAt: created.updatedAt, content: 'Rejected write', timestamp: '2026-10-02T12:00:00.000Z',
      revisions: [{ id: existing!.id, before: created.proposedContent, after: 'Rejected write', changeKind: 'manual', authoredAt: timestamp }] })).rejects.toThrow()
    expect(await repository.findDocumentProposalById('author', created.id)).toEqual(created)
    expect(await count(created.id)).toBe(1)
  })

  test('transaction-scoped creation rolls back with its caller', async () => {
    await document('outer-transaction')
    await expect(db.transaction(async tx => {
      await new DrizzleScreenwritingRepository(tx as unknown as MinaDbClient, true).createDocumentProposal({ accountId: 'author',
        documentId: 'outer-transaction', id: 'outer-proposal', baseVersion: 1, proposedContent: 'Inside transaction', timestamp })
      throw new Error('Abort outer transaction')
    })).rejects.toThrow('Abort outer transaction')
    expect(await repository.findDocumentProposalById('author', 'outer-proposal')).toBeUndefined()
    expect(await count('outer-proposal')).toBe(0)
  })

  test('decisions, state conflicts, apply and reject retain the current body', async () => {
    const created = await proposal('apply')
    const edited = await documents.saveProposalDraft({ accountId: 'author', documentId: 'apply', proposalId: created.id,
      expectedUpdatedAt: created.updatedAt, content: 'Edited result' })
    const decided = await repository.updateDocumentProposalDecisions({ accountId: 'author', documentId: 'apply', proposalId: created.id,
      decisions: { hunk: 'accepted' }, timestamp: '2026-10-03T12:00:00.000Z', expectedProposalHash: checkHash(edited) })
    expect(decided?.proposedContent).toBe('Edited result')
    expect(await repository.applyDocumentProposals({ accountId: 'author', timestamp,
      proposals: [{ proposalId: created.id, versionId: 'apply-v2', expectedProposalHash: checkHash(edited) }] })).toMatchObject({ outcome: 'proposal_state_conflict' })
    const applied = await repository.applyDocumentProposals({ accountId: 'author', timestamp,
      proposals: [{ proposalId: created.id, versionId: 'apply-v2', expectedProposalHash: checkHash(decided) }] })
    expect(applied).toMatchObject({ outcome: 'applied', documents: [{ content: 'Edited result', version: 2 }],
      proposals: [{ proposedContent: 'Edited result', status: 'applied' }] })
    const rejected = await proposal('reject', '')
    expect(await repository.rejectDocumentProposal({ accountId: 'author', documentId: 'reject', proposalId: rejected.id, timestamp }))
      .toMatchObject({ proposedContent: '', revisions: [], status: 'rejected' })
  })

  test('tenant reads and composite ownership prevent cross-account revision attachment', async () => {
    const created = await proposal('tenant')
    expect(await repository.findDocumentProposal('other', created.documentId, created.id)).toBeUndefined()
    expect(await repository.findDocumentProposalById('other', created.id)).toBeUndefined()
    expect((await repository.listDocumentProposals({ accountId: 'other', documentId: created.documentId, limit: 20 })).items).toEqual([])
    expect(await repository.updateDocumentProposalContent({ accountId: 'other', documentId: created.documentId, proposalId: created.id,
      expectedUpdatedAt: created.updatedAt, content: 'Other writer', timestamp })).toBeUndefined()
    await expect((async () => {
      await client`INSERT INTO script_document_proposal_revisions(id,account_id,proposal_id,sequence,before_content,after_content,change_kind,authored_at,created_at,after_content_hash)
        VALUES ('cross-tenant','other',${created.id},1,'','Other','manual',${timestamp},${timestamp},'hash')`
    })()).rejects.toThrow()
  })

  test('legacy edits lazily normalize all revision IDs before appending', async () => {
    await document('lazy')
    const revisions = [{ id: 'legacy-ai', before: 'Before', after: 'Legacy draft', changeKind: 'ai' as const, authoredAt: timestamp }]
    await client`INSERT INTO script_document_proposals(id,account_id,document_id,base_version,proposed_content,revisions,created_at,updated_at)
      VALUES ('lazy-proposal','author','lazy',1,'Legacy draft',${JSON.stringify(revisions)}::jsonb,${timestamp},${timestamp})`
    const updated = await documents.saveProposalDraft({ accountId: 'author', documentId: 'lazy', proposalId: 'lazy-proposal',
      expectedUpdatedAt: timestamp, content: 'New draft' })
    expect(updated.revisions?.[0]).toEqual(revisions[0])
    expect(updated.revisions?.[1]).toMatchObject({ before: 'Legacy draft', after: 'New draft' })
    expect(await count('lazy-proposal')).toBe(2)
  })

  test('bounded idempotent backfill preserves every legacy ID, body, timestamp and status', async () => {
    await document('migration')
    for (let index = 0; index < 13; index++) {
      const revisions = index % 3 ? [{ id: `migration-revision-${index}`, before: 'Before 🐈', after: 'Historical draft', changeKind: 'ai', authoredAt: timestamp }] : []
      await client`INSERT INTO script_document_proposals(id,account_id,document_id,base_version,proposed_content,revisions,status,decisions,created_at,updated_at)
        VALUES (${`migration-${index}`},'author','migration',1,${`Exact body ${index}`},${JSON.stringify(revisions)}::jsonb,'conflict','{"hunk":"rejected"}'::jsonb,${timestamp},${timestamp})`
    }
    const before = await Promise.all(Array.from({ length: 13 }, (_, index) => repository.findDocumentProposalById('author', `migration-${index}`)))
    await upgradeProposalRevisions(client)
    const [countBefore] = await client`SELECT count(*) AS n FROM script_document_proposal_revisions`
    await upgradeProposalRevisions(client)
    const [countAfter] = await client`SELECT count(*) AS n FROM script_document_proposal_revisions`
    expect(countAfter!.n).toBe(countBefore!.n)
    for (const previous of before) expect(await repository.findDocumentProposalById('author', previous!.id)).toEqual(previous)
    const [legacyCopies] = await client`SELECT count(*)::integer AS n FROM script_document_proposals WHERE proposed_content <> '' OR revisions <> '[]'::jsonb`
    expect(legacyCopies!.n).toBe(0)
    const edited = await documents.saveProposalDraft({ accountId: 'author', documentId: 'migration', proposalId: 'migration-1',
      expectedUpdatedAt: timestamp, content: 'After backfill' })
    expect(edited.revisions).toHaveLength(2)
    expect(edited.revisions?.[1]).toMatchObject({ before: 'Exact body 1', after: 'After backfill' })
  })

  test('history SQL returns metadata without reading revision bodies or stage rows', async () => {
    const statements: string[] = []
    const observed = drizzle({ client, logger: { logQuery(query) { statements.push(query) } } }) as MinaDbClient
    const page = await new DrizzleScreenwritingRepository(observed).listDocumentProposals({ accountId: 'author', documentId: 'edit', limit: 20 })
    expect(page.items[0]!.revisions).toHaveLength(3)
    expect(statements).toHaveLength(2)
    expect(statements.join('\n')).not.toContain('"before_content"')
    expect(statements.join('\n')).not.toContain('"after_content"')
    expect(statements.join('\n')).not.toContain('"script_document_proposals"."proposed_content"')
    expect(statements.join('\n')).not.toContain('"script_stage_runs"."state_revision"')
  })

  test('history titles resolve the original pinned method after stage-body normalization', async () => {
    const doc = await document('pinned-titles'), snapshot = resolveScriptPlaybook('en')
    const definition = snapshot.stages[0]!, step = definition.steps[0]!
    const pinnedId = (await putPlaybookSnapshot(db, 'author', snapshot, new Date(timestamp))).playbookSnapshotId
    await db.insert(scriptStageRuns).values({ id: 'titles-stage', accountId: 'author', scriptId: doc.scriptId,
      stage: definition.stage, playbookSnapshotId: pinnedId })
    await db.insert(scriptStepRuns).values({ id: 'titles-step', accountId: 'author', stageRunId: 'titles-stage',
      stage: definition.stage, step: step.no, status: 'succeeded' })
    await repository.createDocumentProposal({ id: 'titles-proposal', accountId: 'author', documentId: doc.id,
      sourceStepRunId: 'titles-step', baseVersion: 1, proposedContent: 'Pinned version draft', timestamp })
    const page = await repository.listDocumentProposals({ accountId: 'author', documentId: doc.id, limit: 20 })
    expect(page.items[0]?.stepScope).toMatchObject({ stageTitle: definition.title ?? '', stepTitle: step.title })
    expect(JSON.stringify(page)).not.toContain('Pinned version draft')
  })

  test('upgrade creates absent structures on a real legacy schema and remains idempotent', async () => {
    const legacyScope = `${scope}_legacy`
    const scoped = new URL(url!); scoped.searchParams.set('search_path', legacyScope)
    const legacy = postgres(scoped.toString(), { max: 1, onnotice() {} })
    try {
      await admin.unsafe(`CREATE SCHEMA "${legacyScope}"`)
      await createSchemaTables(legacy, ['accounts', 'scripts', 'script_documents', 'script_document_proposals'])
      await legacy`ALTER TABLE script_document_proposals DROP COLUMN current_revision_id, DROP COLUMN revision`
      await legacy`DROP INDEX script_document_proposals_owner_uidx`
      await legacy`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('author','user','Author','author')`
      await legacy`INSERT INTO scripts(id,account_id,title,locale) VALUES ('story','author','Test','en')`
      await legacy`INSERT INTO script_documents(id,account_id,script_id,doc_type,title,content) VALUES ('doc','author','story','custom_material','Test','Original')`
      await legacy`INSERT INTO script_document_proposals(id,account_id,document_id,base_version,proposed_content) VALUES ('old','author','doc',1,'Exact original 🐈')`
      await upgradeProposalRevisions(legacy); await upgradeProposalRevisions(legacy)
      const legacyRepository = new DrizzleScreenwritingRepository(drizzle({ client: legacy }) as MinaDbClient)
      expect(await legacyRepository.findDocumentProposalById('author', 'old')).toMatchObject({ proposedContent: 'Exact original 🐈', revisions: [] })
      const constraints = await legacy`SELECT conname FROM pg_constraint WHERE conrelid = 'script_document_proposal_revisions'::regclass`
      expect(constraints.map(row => row.conname)).toContain('script_proposal_revisions_owner_fk')
      expect(constraints.map(row => row.conname)).toContain('script_proposal_revisions_sequence_check')
    } finally {
      await legacy.end(); await admin.unsafe(`DROP SCHEMA IF EXISTS "${legacyScope}" CASCADE`)
    }
  })
})

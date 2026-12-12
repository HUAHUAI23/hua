import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { retentionPolicyWithAllDisabled } from '../../test/builders/runtime-retention-policy'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeProposalRetention } from '../../db/upgrade-proposal-retention'
import { upgradeProposalRevisions } from '../../db/upgrade-proposal-revisions'
import { DrizzleScreenwritingRepository } from '../screenwriting/screenwriting.drizzle-repository'
import { DrizzleProposalCopyRetention } from '../screenwriting/proposal-copy-retention.drizzle-repository'
import { RuntimeRetentionService } from './runtime-retention.service'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `proposal_copy_retention_${crypto.randomUUID().replaceAll('-', '')}`
const START = Date.parse('2026-10-01T00:00:00Z'), DAY = 86_400_000
describe.skipIf(!url)('unreferenced automatic proposal copy expiry, isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient, now: number
  let service: RuntimeRetentionService, repository: DrizzleScreenwritingRepository
  const policy = () => {
    const result = retentionPolicyWithAllDisabled()
    result.rules.proposalCopies = { enabled: true, days: 1 }; return result
  }
  const seed = async (id: string, patch: { status?: 'pending' | 'applied' | 'rejected'; manual?: boolean; created?: number } = {}) => {
    const at = new Date(patch.created ?? START + DAY).toISOString()
    const proposal = await repository.createDocumentProposal({ id, accountId: 'account', documentId: 'document', baseVersion: 1,
      proposedContent: `Automatic text ${id}`, timestamp: at,
      revisions: [{ id: `${id}-revision`, before: 'Original', after: `Automatic text ${id}`, changeKind: patch.manual ? 'manual' : 'ai', authoredAt: at }] })
    await client`UPDATE script_document_proposals SET status = ${patch.status ?? 'rejected'}, applied_version = ${patch.status === 'applied' ? 2 : null} WHERE id = ${id}`
    return proposal
  }
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice() {} }); await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 6, prepare: false, onnotice() {} })
    await createSchemaTables(client, ['users', 'accounts', 'scripts', 'script_documents', 'script_document_versions',
      'script_document_proposals', 'script_document_proposal_revisions', 'script_sessions', 'script_session_messages', 'script_cast_entries',
      'script_stage_runs', 'script_playbook_snapshots', 'script_step_runs', 'script_step_run_outputs', 'script_generation_configs', 'script_generation_rounds',
      'script_run_events', 'script_event_streams', 'runtime_retention_settings', 'runtime_retention_runs'])
    await client`INSERT INTO users(id,email) VALUES ('admin','proposal-retention@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','admin','Test','test'),('other','admin','Other','other')`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('script','account','Test','en')`
    await client`INSERT INTO script_documents(id,account_id,script_id,doc_type,title,content,version) VALUES ('document','account','script','synopsis_package','Text','Current manuscript',3)`
    await client`INSERT INTO script_document_versions(id,account_id,document_id,version,content,actor_type,change_kind) VALUES ('v2','account','document',2,'Saved automatic result','ai','ai')`
    await client`INSERT INTO script_sessions(id,account_id,script_id,stage) VALUES ('session','account','script',1)`
    await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage,status) VALUES ('stage','account','script',1,'stage_done')`
    db = drizzle({ client }) as MinaDbClient; repository = new DrizzleScreenwritingRepository(db)
  })
  beforeEach(async () => {
    await client`DELETE FROM script_step_run_outputs`; await client`DELETE FROM script_session_messages`
    await client`DELETE FROM script_cast_entries`; await client`DELETE FROM script_generation_rounds`; await client`DELETE FROM script_generation_configs`
    await client`DELETE FROM script_document_proposals`; await client`DELETE FROM script_step_runs`
    await client`TRUNCATE script_run_events, script_event_streams, runtime_retention_settings, runtime_retention_runs`
    await client`UPDATE script_stage_runs SET status = 'stage_done', updated_at = ${new Date(START).toISOString()}`
    await client`UPDATE script_documents SET version = 3, finalized_version = NULL`
    await client`INSERT INTO script_event_streams(script_id,account_id,epoch) VALUES ('script','account','before-expiry')`
    now = START; service = new RuntimeRetentionService(db, () => now)
  })
  afterAll(async () => { if (client) await client.end(); if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() } })

  test('default/forever preserve copies; finite TTL hides only safe automatic copies and keeps saved result and scoped identity', async () => {
    await seed('safe'); await seed('pending', { status: 'pending' }); await seed('human', { manual: true })
    await seed('old', { created: START - DAY }); await seed('applied', { status: 'applied' })
    now += 10 * DAY; expect(await service.sweep()).toBeUndefined()
    // Default collection is on; its first pass only persists policy. Restart from an admin-saved boundary.
    await client`TRUNCATE runtime_retention_settings`; now = START
    const forever = policy(); forever.rules.proposalCopies.days = 'forever'
    await service.update('admin', { policy: forever, expectedRevision: 0 })
    now += 10 * DAY; expect((await service.preview()).proposalCopies).toBe(0)
    await service.update('admin', { policy: policy(), expectedRevision: 1 }); now += 2 * DAY
    expect((await service.preview()).proposalCopies).toBe(4)
    expect((await service.sweep())?.proposalCopies).toBe(4)
    expect((await repository.listDocumentProposals({ accountId: 'account', documentId: 'document', limit: 50 })).items.map(item => item.id)).toEqual(expect.arrayContaining(['pending','human','old']))
    expect((await repository.listDocumentProposals({ accountId: 'account', documentId: 'document', limit: 50 })).items).toHaveLength(3)
    await expect(repository.findDocumentProposal('account','document','safe')).rejects.toMatchObject({ status: 410, code: 'SCRIPT_PROPOSAL_EXPIRED' })
    expect(await repository.findDocumentProposal('other','document','safe')).toBeUndefined()
    expect((await repository.findDocumentVersion('account','document',2))?.content).toBe('Saved automatic result')
    expect((await repository.findDocument('account','document'))?.content).toBe('Current manuscript')
    expect((await client`SELECT epoch FROM script_event_streams`)[0]!.epoch).not.toBe('before-expiry')
  })

  test('outputs, messages, cast, round results, retained events, current applied versions and failed owners protect copies', async () => {
    await service.update('admin', { policy: policy(), expectedRevision: 0 })
    for (const id of ['output','message','cast','round','event','failed','legacy','current','safe']) await seed(id, id === 'current' ? { status: 'applied' } : {})
    await client`UPDATE script_documents SET finalized_version = 2`
    await client`UPDATE script_document_proposals SET current_revision_id = NULL WHERE id = 'legacy'`
    await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status) VALUES ('step','account','stage',1,1,'succeeded'),('failed-step','account','stage',1,1,'failed')`
    await client`UPDATE script_document_proposals SET source_step_run_id = 'failed-step' WHERE id = 'failed'`
    await client`INSERT INTO script_step_run_outputs(id,account_id,step_run_id,document_id,section_id,mode,proposal_id,status) VALUES ('output-ref','account','step','document','body','replace','output','rejected')`
    await client`INSERT INTO script_session_messages(id,account_id,session_id,sequence,kind,role,body) VALUES ('message-ref','account','session',1,'proposal','agent','{"type":"proposal","proposalIds":["message"]}'::jsonb)`
    await client`INSERT INTO script_cast_entries(id,account_id,script_id,name,sources) VALUES ('cast-ref','account','script','Name','[{"proposalId":"cast"}]'::jsonb)`
    await client`INSERT INTO script_generation_configs(id,account_id,stage_run_id,record) VALUES ('config','account','stage','{"id":"config","accountId":"account","stageRunId":"stage"}'::jsonb)`
    await client`INSERT INTO script_generation_rounds(id,account_id,stage_run_id,config_id,request_id,record) VALUES ('round-ref','account','stage','config','request','{"id":"round-ref","accountId":"account","stageRunId":"stage","configId":"config","lastGeneration":{"proposalIds":["round"]}}'::jsonb)`
    await client`INSERT INTO script_run_events(id,account_id,script_id,sequence,type,payload) VALUES ('event-ref','account','script',1,'step.proposed','{"proposalIds":["event"]}'::jsonb)`
    // A JSON reference in another account is not a pin in this account.
    await client`INSERT INTO script_cast_entries(id,account_id,script_id,name,sources) VALUES ('foreign','other','script','Foreign','[{"proposalId":"safe"}]'::jsonb)`
    now += 10 * DAY
    await client`UPDATE script_stage_runs SET status = 'running'`
    expect((await service.preview()).proposalCopies).toBe(0)
    await client`UPDATE script_stage_runs SET status = 'stage_done'`
    expect((await service.preview()).proposalCopies).toBe(2)
    expect((await service.sweep())?.proposalCopies).toBe(2)
    expect((await client`SELECT id FROM script_document_proposals WHERE details_expired_at IS NOT NULL`).map(row => row.id)).toEqual(['safe'])
  })

  test('physical row budget, cross-replica lease and failure rollback include audit and availability epoch', async () => {
    const configured = policy(); configured.batchSize = 2
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    await seed('one'); await seed('two'); await seed('oversized')
    await client`INSERT INTO script_document_proposal_revisions(id,account_id,proposal_id,sequence,before_content,after_content,change_kind,authored_at,created_at,after_content_hash)
      VALUES ('extra','account','oversized',2,'before','after','ai',now(),now(),'hash')`
    now += 10 * DAY
    expect((await service.preview()).proposalCopies).toBe(2)
    await client`CREATE FUNCTION fail_proposal_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit failed'; END $$`
    await client`CREATE TRIGGER fail_proposal_audit BEFORE INSERT ON runtime_retention_runs FOR EACH ROW EXECUTE FUNCTION fail_proposal_audit()`
    try {
      await expect(service.sweep()).rejects.toThrow()
      expect((await client`SELECT count(*)::int AS n FROM script_document_proposals WHERE details_expired_at IS NOT NULL`)[0]!.n).toBe(0)
      expect((await client`SELECT count(*)::int AS n FROM script_document_proposal_revisions`)[0]!.n).toBe(4)
      expect((await client`SELECT epoch FROM script_event_streams`)[0]!.epoch).toBe('before-expiry')
    } finally { await client`DROP TRIGGER fail_proposal_audit ON runtime_retention_runs`; await client`DROP FUNCTION fail_proposal_audit()` }
    now += 11 * 60_000
    await Promise.all([service.sweep(), new RuntimeRetentionService(db, () => now).sweep()])
    expect((await service.listRuns()).items).toHaveLength(1)
    expect((await service.listRuns()).items[0]?.proposalCopies).toBe(2)
    expect((await client`SELECT details_expired_at FROM script_document_proposals WHERE id = 'oversized'`)[0]!.details_expired_at).toBeNull()
  })

  test('busy scripts are skipped; references created after preview are rechecked; upgrades never resurrect expired copies', async () => {
    await seed('safe'); now += 10 * DAY
    const window = { cutoff: new Date(now - DAY), newDataFrom: new Date(START), now: new Date(now), limit: 10 }
    let release!: () => void, ready!: () => void
    const locked = new Promise<void>(resolve => { ready = resolve })
    const held = client.begin(async tx => { await tx`SELECT id FROM scripts WHERE id = 'script' FOR UPDATE`; ready(); await new Promise<void>(resolve => { release = resolve }) })
    await locked
    try { expect(await db.transaction(tx => new DrizzleProposalCopyRetention(tx as unknown as MinaDbClient).sweep(window, async () => {}))).toBe(0) }
    finally { release(); await held }
    await db.transaction(async tx => {
      const adapter = new DrizzleProposalCopyRetention(tx as unknown as MinaDbClient), preview = adapter.preview.bind(adapter)
      adapter.preview = async value => { const result = await preview(value)
        await client`INSERT INTO script_session_messages(id,account_id,session_id,sequence,kind,role,body) VALUES ('late-ref','account','session',1,'proposal','agent','{"type":"proposal","artifacts":[{"proposalId":"safe"}]}'::jsonb)`
        return result }
      expect(await adapter.sweep(window, async () => {})).toBe(0)
    })
    await client`DELETE FROM script_session_messages`
    expect(await db.transaction(tx => new DrizzleProposalCopyRetention(tx as unknown as MinaDbClient).sweep(window, async () => {}))).toBe(2)
    await upgradeProposalRetention(client); await upgradeProposalRetention(client); await upgradeProposalRevisions(client)
    expect((await client`SELECT count(*)::int AS n FROM script_document_proposal_revisions WHERE proposal_id = 'safe'`)[0]!.n).toBe(0)
    await expect(repository.findDocumentProposalById('account','safe')).rejects.toMatchObject({ code: 'SCRIPT_PROPOSAL_EXPIRED' })
    expect((await client`SELECT count(*)::int AS n FROM runtime_retention_settings`)[0]!.n).toBe(0)
  })
})

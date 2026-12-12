import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { retentionPolicyWithAllDisabled } from '../../test/builders/runtime-retention-policy'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { ensureScriptReferenceTriggers } from '../../db/script-reference-functions'
import type { RuntimeRetentionScan } from '../../db/schema'
import { upgradeDocumentHistoryRetention } from '../../db/upgrade-document-history-retention'
import { sql } from 'drizzle-orm'
import { DrizzleCheckpointRetention } from '../screenwriting/checkpoint-retention.drizzle-repository'
import { DrizzleDocumentHistoryRetention } from '../screenwriting/document-history-retention.drizzle-repository'
import { DrizzleScreenwritingRepository } from '../screenwriting/screenwriting.drizzle-repository'
import { RuntimeRetentionService } from './runtime-retention.service'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `document_history_retention_${crypto.randomUUID().replaceAll('-', '')}`
const START = Date.parse('2026-10-01T00:00:00Z'), DAY = 86_400_000
describe.skipIf(!url)('document history body expiry, isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let now: number, service: RuntimeRetentionService, repository: DrizzleScreenwritingRepository
  const policy = () => {
    const value = retentionPolicyWithAllDisabled()
    value.rules.documentHistory = { enabled: true, days: 1 }
    return value
  }
  const seed = async (version: number, patch: { actor?: 'ai' | 'human'; parent?: number; created?: number } = {}) => {
    const at = new Date(patch.created ?? START + DAY).toISOString()
    await client`INSERT INTO script_document_versions(id,account_id,document_id,version,content,actor_type,change_kind,parent_version,authored_at,created_at,updated_at)
      VALUES (${'v' + version},'account','document',${version},${'Saved text ' + version},${patch.actor ?? 'ai'},'ai',${patch.parent ?? null},${at},${at},${at})`
  }
  const window = () => ({ cutoff: new Date(now - DAY), newDataFrom: new Date(START), now: new Date(now), limit: 100 })
  const sweep = async () => (await db.transaction(tx => new DrizzleDocumentHistoryRetention(tx as unknown as MinaDbClient).sweep(window(), async () => {}))).removed
  const ids = async (pass: Promise<{ candidates: Array<{ id: string }> }>) => (await pass).candidates.map(item => item.id)
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice() {} }); await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 6, prepare: false, onnotice() {} })
    await createSchemaTables(client, ['users', 'accounts', 'scripts', 'script_documents', 'script_document_versions',
      'script_stage_runs', 'script_step_runs', 'script_step_run_outputs', 'script_document_proposals', 'script_checkpoints',
      'script_cast_entries', 'script_generation_configs', 'script_generation_rounds', 'script_generation_targets',
      'script_event_streams', 'runtime_retention_settings', 'runtime_retention_runs'])
    await client`INSERT INTO users(id,email) VALUES ('admin','document-retention@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','admin','Test','test'),('other','admin','Other','other')`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('script','account','Test','en')`
    await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage,status) VALUES ('stage','account','script',1,'stage_done')`
    await client`INSERT INTO script_documents(id,account_id,script_id,doc_type,title,content,version) VALUES ('document','account','script','synopsis_package','Text','Current manuscript',100)`
    db = drizzle({ client }) as MinaDbClient; repository = new DrizzleScreenwritingRepository(db)
  })
  beforeEach(async () => {
    await client`DELETE FROM script_generation_targets`; await client`DELETE FROM script_generation_rounds`
    await client`DELETE FROM script_generation_configs`; await client`DELETE FROM script_step_run_outputs`
    await client`DELETE FROM script_step_runs`; await client`DELETE FROM script_document_proposals`
    await client`DELETE FROM script_checkpoints`; await client`DELETE FROM script_cast_entries`
    await client`DELETE FROM script_document_versions`; await client`DELETE FROM script_documents WHERE id <> 'document'`
    await client`UPDATE script_documents SET version = 100, finalized_version = NULL, base_version = NULL, basis_refs = NULL`
    await client`UPDATE script_stage_runs SET status = 'stage_done', updated_at = ${new Date(START).toISOString()}`
    await client`TRUNCATE script_event_streams, runtime_retention_settings, runtime_retention_runs`
    await client`INSERT INTO script_event_streams(script_id,account_id,epoch) VALUES ('script','account','before-expiry')`
    now = START; service = new RuntimeRetentionService(db, () => now)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })

  test('default/forever preserve history; finite TTL keeps current, adopted, base, human and manual before-images', async () => {
    for (const version of [1, 2, 3, 4, 5, 6, 100]) await seed(version)
    await seed(7, { actor: 'human', parent: 6 }); await seed(8, { created: START - DAY })
    await client`UPDATE script_documents SET finalized_version = 2, base_version = 3`
    now += 10 * DAY; expect(await service.sweep()).toBeUndefined()
    // Default collection is on; its first pass only persists policy. Restart from an admin-saved boundary.
    await client`TRUNCATE runtime_retention_settings`; now = START
    const forever = policy(); forever.rules.documentHistory.days = 'forever'
    await service.update('admin', { policy: forever, expectedRevision: 0 }); now += 10 * DAY
    expect((await service.preview()).documentHistory).toBe(0)
    await service.update('admin', { policy: policy(), expectedRevision: 1 }); now += 2 * DAY
    expect((await service.preview()).documentHistory).toBe(3)
    expect((await service.sweep())?.documentHistory).toBe(3)
    expect((await repository.listDocumentVersions({ accountId: 'account', documentId: 'document', limit: 50 })).items.map(item => item.version))
      .toEqual([100, 8, 7, 6, 3, 2])
    await expect(repository.findDocumentVersion('account', 'document', 1)).rejects.toMatchObject({ status: 410, code: 'SCRIPT_DOCUMENT_VERSION_EXPIRED' })
    expect(await repository.findDocumentVersion('other', 'document', 1)).toBeUndefined()
    expect((await repository.findDocument('account', 'document'))?.content).toBe('Current manuscript')
    const [identity] = await client`SELECT id,version,actor_type,content,details_expired_at FROM script_document_versions WHERE version = 1`
    expect(identity).toMatchObject({ id: 'v1', version: 1, actor_type: 'ai', content: null })
    expect(identity!.details_expired_at).not.toBeNull()
    expect((await client`SELECT epoch FROM script_event_streams`)[0]!.epoch).not.toBe('before-expiry')
  })

  test('checkpoint, proposal, basis, outputs, cast and generation references pin exact versions', async () => {
    for (let version = 1; version <= 15; version++) await seed(version)
    const ref = (version: number) => ({ documentId: 'document', version })
    const checkpoint = { id: 'checkpoint', accountId: 'account', stageRunId: 'stage', sequence: 1,
      beforeDocuments: [{ id: 'document', version: 1 }], afterDocuments: [{ id: 'document', version: 2 }], scopeVersions: { document: [13] } }
    await client`INSERT INTO script_checkpoints(id,account_id,stage_run_id,sequence,record,script_id,stage,created_at,summary,search_text)
      VALUES ('checkpoint','account','stage',1,${JSON.stringify(checkpoint)}::jsonb,'script',1,now(),'{}'::jsonb,'')`
    await client`INSERT INTO script_document_proposals(id,account_id,document_id,base_version,applied_version,proposed_content,status)
      VALUES ('proposal','account','document',3,4,'Copy','rejected')`
    // Basis is { documentId: version }: a live document, version or draft keeps what it was written from.
    await client`INSERT INTO script_documents(id,account_id,script_id,doc_type,title,content,basis_refs)
      VALUES ('context','account','script','episode_screenplay','Context','Current context','{"document":5}'::jsonb)`
    await client`UPDATE script_document_versions SET basis_refs = '{"document":6}'::jsonb WHERE version = 12`
    await client`INSERT INTO script_document_proposals(id,account_id,document_id,base_version,proposed_content,status,basis_refs)
      VALUES ('sync','account','context',1,'Sync copy','pending','{"document":15}'::jsonb)`
    await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status) VALUES ('step','account','stage',1,1,'succeeded')`
    await client`INSERT INTO script_step_run_outputs(id,account_id,step_run_id,document_id,section_id,mode,status,applied_version)
      VALUES ('output','account','step','document','body','replace','applied',7)`
    await client`INSERT INTO script_cast_entries(id,account_id,script_id,name,sources)
      VALUES ('cast','account','script','Name',${JSON.stringify([ref(8)])}::jsonb)`
    await client`INSERT INTO script_generation_configs(id,account_id,stage_run_id,record)
      VALUES ('config','account','stage','{"id":"config","accountId":"account","stageRunId":"stage"}'::jsonb)`
    const round = { id: 'round', accountId: 'account', stageRunId: 'stage', configId: 'config', requestId: 'request',
      candidate: { inputRefs: [{ id: 'document', revision: 9 }], targets: [{ documentId: 'context' }], basisRefs: { context: { document: 10 } } },
      targetTasks: [{ documentId: 'document', sourceVersion: 14 }] }
    await client`INSERT INTO script_generation_rounds(id,account_id,stage_run_id,config_id,request_id,record)
      VALUES ('round','account','stage','config','request',${JSON.stringify(round)}::jsonb)`
    await client`INSERT INTO script_generation_targets(id,account_id,stage_run_id,round_id,step_run_id,ordinal,document_id,section_id,input_hash,status,metadata,content_hash)
      VALUES ('target','account','stage','round','step',0,'document','body','input','complete','{"sourceVersion":11}'::jsonb,'hash')`
    now += 10 * DAY
    const adapter = new DrizzleDocumentHistoryRetention(db)
    expect(await ids(adapter.preview(window()))).toEqual(['v12'])
    await client`UPDATE script_stage_runs SET status = 'running'`
    expect(await ids(adapter.preview(window()))).toHaveLength(0)
    await client`UPDATE script_stage_runs SET status = 'stage_done'`
    expect(await sweep()).toBe(1)
    // A referenced version stays protected for this pass even if its referring body expires.
    expect((await client`SELECT content FROM script_document_versions WHERE version = 6`)[0]!.content).toBe('Saved text 6')
  })

  test('audit failures roll back body expiry and epoch; replica and batch budgets are enforced', async () => {
    const configured = policy(); configured.batchSize = 1
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    await seed(1); await seed(2); now += 10 * DAY
    await client`CREATE FUNCTION reject_history_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit failure'; END $$`
    await client`CREATE TRIGGER reject_history_audit BEFORE INSERT ON runtime_retention_runs FOR EACH ROW EXECUTE FUNCTION reject_history_audit()`
    try {
      await expect(service.sweep()).rejects.toThrow()
      expect((await client`SELECT count(*)::int AS n FROM script_document_versions WHERE content IS NOT NULL`)[0]!.n).toBe(2)
      expect((await client`SELECT epoch FROM script_event_streams`)[0]!.epoch).toBe('before-expiry')
    } finally { await client`DROP TRIGGER reject_history_audit ON runtime_retention_runs`; await client`DROP FUNCTION reject_history_audit()` }
    now += 11 * 60_000
    await Promise.all([service.sweep(), new RuntimeRetentionService(db, () => now).sweep()])
    expect((await client`SELECT count(*)::int AS n FROM script_document_versions WHERE details_expired_at IS NOT NULL`)[0]!.n).toBe(1)
    expect((await service.listRuns()).items).toHaveLength(1)
  })

  test('busy locks are skipped and references added after preview are rechecked before expiry', async () => {
    await seed(1); now += 10 * DAY
    for (const table of ['accounts', 'scripts', 'script_stage_runs', 'script_event_streams']) {
      let ready!: () => void, release!: () => void
      const locked = new Promise<void>(resolve => { ready = resolve })
      const held = client.begin(async tx => {
        await tx.unsafe(`SELECT * FROM ${table} FOR UPDATE`)
        ready(); await new Promise<void>(resolve => { release = resolve })
      })
      await locked
      try { expect(await sweep()).toBe(0) } finally { release(); await held }
    }
    await db.transaction(async tx => {
      const adapter = new DrizzleDocumentHistoryRetention(tx as unknown as MinaDbClient), preview = adapter.preview.bind(adapter)
      adapter.preview = async (...args) => {
        const rows = await preview(...args)
        await client`UPDATE script_documents SET finalized_version = 1 WHERE id = 'document'`
        return rows
      }
      expect((await adapter.sweep(window(), async () => {})).removed).toBe(0)
    })
  })

  test('autosave squash keeps the last save of each session, other authors, sessions apart, and anything referenced', async () => {
    const save = async (version: number, minutes: number, author = 'admin', parent = version - 1) => {
      const at = new Date(START + minutes * 60_000).toISOString()
      await client`INSERT INTO script_document_versions(id,account_id,document_id,version,content,actor_type,change_kind,parent_version,authored_by_user_id,authored_at,created_at,updated_at)
        VALUES (${'v' + version},'account','document',${version},${'Typed ' + version},'human','manual',${parent},${author},${at},${at},${at})`
    }
    await seed(1, { created: START })
    // One session (2-4), a gap, then a session 5-6-7-100 where 7 is a draft's base and 100 is current.
    await save(2, 1); await save(3, 2); await save(4, 3); await save(5, 30); await save(6, 31); await save(7, 32); await save(100, 33)
    await client`INSERT INTO script_document_proposals(id,account_id,document_id,base_version,proposed_content) VALUES ('draft','account','document',7,'')`
    now = START + 60 * 60_000
    const squash = async () => (await db.transaction(tx => new DrizzleDocumentHistoryRetention(tx as unknown as MinaDbClient)
      .sweep({ cutoff: new Date(now - 10 * 60_000), newDataFrom: new Date(START), now: new Date(now), limit: 100 }, async () => {}, 'autosave'))).removed
    expect(await squash()).toBe(4)
    const kept = await client<{ version: number }[]>`SELECT version FROM script_document_versions WHERE content IS NOT NULL ORDER BY version`
    // 1 is not a manual save, 4 ends its session, 7 is a draft's base, 100 is current.
    expect(kept.map(row => row.version)).toEqual([1, 4, 7, 100])
    expect(await squash()).toBe(0)
  })

  test('basis links follow basis_refs through insert, change, expiry and delete', async () => {
    const links = async () => (await client<{ link: string }[]>`SELECT holder_id || ':' || document_id || '@' || version AS link
      FROM script_basis_links ORDER BY 1`).map(row => row.link)
    await seed(1); await seed(2)
    await client`UPDATE script_document_versions SET basis_refs = '{"a":3,"b":4}'::jsonb WHERE version = 1`
    await client`INSERT INTO script_document_proposals(id,account_id,document_id,base_version,proposed_content,basis_refs)
      VALUES ('draft','account','document',1,'','{"c":5}'::jsonb)`
    expect(await links()).toEqual(['draft:c@5', 'v1:a@3', 'v1:b@4'])
    await client`UPDATE script_document_versions SET basis_refs = '{"a":6}'::jsonb WHERE version = 1`
    await client`UPDATE script_documents SET basis_refs = '{"a":6}'::jsonb WHERE id = 'document'`
    expect(await links()).toEqual(['document:a@6', 'draft:c@5', 'v1:a@6'])
    // An expired version or draft no longer holds its basis; a document has no expiry.
    await client`UPDATE script_document_versions SET content = NULL, details_expired_at = now() WHERE version = 1`
    await client`UPDATE script_document_proposals SET details_expired_at = now()`
    expect(await links()).toEqual(['document:a@6'])
    await client`UPDATE script_documents SET basis_refs = NULL`
    await client`DELETE FROM script_document_proposals`
    expect(await links()).toEqual([])
  })

  test('the frontier examines each due version once and at once; the revisit cursor cycles behind it', async () => {
    for (let version = 1; version <= 5; version++) await seed(version, { created: START + DAY + version * 1000 })
    await client`UPDATE script_documents SET finalized_version = 2, base_version = 4`
    now += 10 * DAY
    const adapter = new DrizzleDocumentHistoryRetention(db, { scanRows: 2 })
    const pass = async (scan: RuntimeRetentionScan) => {
      const result = await adapter.preview(window(), 'history', scan)
      return { ids: result.candidates.map(item => item.id), frontier: result.scan.frontier?.id, revisit: result.scan.revisit?.id, scan: result.scan }
    }
    // Catching up: the frontier takes the whole slice (v2 is adopted, v4 the base); nothing is a revisit yet.
    const first = await pass({})
    expect(first).toMatchObject({ ids: ['v1'], frontier: 'v2', revisit: undefined })
    const second = await pass(first.scan)
    expect(second).toMatchObject({ ids: ['v3'], frontier: 'v4', revisit: undefined })
    // One fresh row (v5) leaves one row for revisiting what earlier passes examined, from the oldest.
    const third = await pass(second.scan)
    expect(third).toMatchObject({ ids: ['v5', 'v1'], frontier: 'v5', revisit: 'v1' })
    const fourth = await pass(third.scan)
    expect(fourth).toMatchObject({ ids: ['v3'], frontier: 'v5', revisit: 'v3' })
    // A version that comes due while the revisit is mid-cycle is examined by the very next pass.
    await seed(6, { created: START + 2 * DAY })
    const fifth = await pass(fourth.scan)
    expect(fifth).toMatchObject({ ids: ['v6'], frontier: 'v6', revisit: 'v4' })
    const sixth = await pass(fifth.scan)
    expect(sixth).toMatchObject({ ids: ['v5', 'v6'], frontier: 'v6', revisit: 'v6' })
    // The revisit reaches the frontier and starts over from the oldest.
    const seventh = await pass(sixth.scan)
    expect(seventh).toMatchObject({ ids: [], frontier: 'v6', revisit: undefined })
    // A full batch resumes right after its last choice.
    const full = await new DrizzleDocumentHistoryRetention(db, { scanRows: 5 }).preview({ ...window(), limit: 1 })
    expect(full).toMatchObject({ candidates: [{ id: 'v1' }], scan: { frontier: { id: 'v1' } } })
  })

  test('the pass remembers its cursor, and a failing category rolls back alone while the rest commits', async () => {
    const configured = policy(); configured.rules.checkpoints = { enabled: true, days: 1 }
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    await seed(1); await seed(2); now += 10 * DAY
    const original = DrizzleCheckpointRetention.prototype.sweep
    // A database error inside the category, the way a statement timeout surfaces.
    DrizzleCheckpointRetention.prototype.sweep = async function (this: DrizzleCheckpointRetention) {
      await (this as unknown as { db: MinaDbClient }).db.execute(sql`select 1 / 0`)
      return 0
    }
    try { expect(await service.sweep()).toMatchObject({ checkpoints: 0, documentHistory: 2 }) }
    finally { DrizzleCheckpointRetention.prototype.sweep = original }
    // The frontier now stands after both; history examined so far is only revisited from here on.
    expect((await client`SELECT cursors FROM runtime_retention_settings`)[0]!.cursors)
      .toMatchObject({ documentHistory: { frontier: { id: 'v2' } } })
  })

  test('additive migration is idempotent from legacy columns and never revives expired bodies or enables collection', async () => {
    await seed(1)
    // The shape before: no expiry column, so no basis triggers either; later upgrades install those.
    for (const event of ['insert', 'update', 'delete']) await client.unsafe(`DROP TRIGGER script_basis_links_${event} ON script_document_versions`)
    await client`ALTER TABLE script_document_versions DROP COLUMN details_expired_at`
    await client`ALTER TABLE script_document_versions ALTER COLUMN content SET NOT NULL`
    await upgradeDocumentHistoryRetention(client); await upgradeDocumentHistoryRetention(client)
    await ensureScriptReferenceTriggers(client, new Set(['script_document_versions']))
    expect((await repository.findDocumentVersion('account', 'document', 1))?.content).toBe('Saved text 1')
    now += 10 * DAY; expect(await sweep()).toBe(1)
    await upgradeDocumentHistoryRetention(client); await upgradeDocumentHistoryRetention(client)
    await expect(repository.findDocumentVersion('account', 'document', 1)).rejects.toMatchObject({ status: 410 })
    expect((await client`SELECT count(*)::int AS n FROM runtime_retention_settings`)[0]!.n).toBe(0)
  })
})

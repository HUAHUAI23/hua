import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { ScriptCheckpointRecordSchema, scriptCheckpointSummary } from '@mina/contracts/modules/screenwriting'
import { retentionPolicyWithAllDisabled } from '../../test/builders/runtime-retention-policy'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeCheckpointRetention } from '../../db/upgrade-checkpoint-retention'
import { DrizzleScriptCheckpointLedger } from '../screenwriting/checkpoint-ledger.drizzle-repository'
import { DrizzleCheckpointRetention } from '../screenwriting/checkpoint-retention.drizzle-repository'
import { RuntimeRetentionService } from './runtime-retention.service'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `checkpoint_retention_${crypto.randomUUID().replaceAll('-', '')}`
const START = Date.parse('2026-10-01T00:00:00Z'), DAY = 86_400_000
describe.skipIf(!url)('checkpoint snapshot expiry with protected recovery topology, isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let now: number, service: RuntimeRetentionService
  const policy = () => {
    const result = retentionPolicyWithAllDisabled()
    result.rules.checkpoints = { enabled: true, days: 1 }; result.batchSize = 100
    return result
  }
  const seed = async (id: string, sequence: number, parentId: string | null = null, patch: { created?: number; restoredFromId?: string; owned?: string[] } = {}) => {
    const snapshot = Array.from({ length: 100 }, (_, n) => ({ id: `document-${n}`, docType: 'step_result', episodeId: null,
      title: `Original manuscript ${n}`, version: 2, contentHash: 'a'.repeat(64), finalizedVersion: null }))
    const record = ScriptCheckpointRecordSchema.parse({ id, accountId: 'account', scriptId: 'script', stageRunId: 'stage', stage: 1,
      sequence, parentId, restoredFromId: patch.restoredFromId ?? null, stepRunId: null, kind: sequence === 1 ? 'baseline' : 'commit',
      cursorFrom: 1, cursorTo: 1, ownedDocumentIds: patch.owned ?? snapshot.map(item => item.id),
      outputDocumentIds: ['document-0'], beforeDocuments: snapshot, afterDocuments: snapshot,
      resumeState: { step: 1, cursorFrom: 1, cursorTo: 1, status: 'running' },
      inputBaseline: { playbookVersionTag: null, validationConfigId: null }, createdAt: new Date(patch.created ?? START + DAY).toISOString() })
    await client`INSERT INTO script_checkpoints(id,account_id,stage_run_id,sequence,parent_id,record,script_id,stage,created_at,summary,search_text,owned_document_ids,restored_from_id)
      VALUES (${id},'account','stage',${sequence},${parentId},${JSON.stringify(record)}::jsonb,'script',1,${record.createdAt},
      ${JSON.stringify(scriptCheckpointSummary(record))}::jsonb,'original manuscript',${JSON.stringify(record.ownedDocumentIds)}::jsonb,${record.restoredFromId})`
    return record
  }
  const configure = () => service.update('admin', { policy: policy(), expectedRevision: 0 })
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice() {} }); await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 6, onnotice() {}, prepare: false })
    await createSchemaTables(client, ['users', 'accounts', 'scripts', 'script_sessions', 'script_session_messages', 'script_stage_runs', 'script_playbook_snapshots',
      'script_step_runs', 'script_checkpoints', 'script_rollback_previews', 'script_configuration_requests', 'script_event_streams', 'runtime_retention_settings', 'runtime_retention_runs'])
    await client`INSERT INTO users(id,email) VALUES ('admin','retention@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','admin','Test','test')`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('script','account','Test','en')`
    await client`INSERT INTO script_sessions(id,account_id,script_id,stage) VALUES ('session','account','script',1)`
    await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage,status) VALUES ('stage','account','script',1,'stage_done')`
    db = drizzle({ client }) as MinaDbClient
  })
  beforeEach(async () => {
    await client`UPDATE script_stage_runs SET checkpoint_head_id = NULL, status = 'stage_done', updated_at = ${new Date(START).toISOString()}`
    await client`DELETE FROM script_session_messages`
    await client`DELETE FROM script_rollback_previews`
    await client`DELETE FROM script_configuration_requests`
    await client`DELETE FROM script_checkpoints`
    await client`DELETE FROM script_step_runs`
    await client`TRUNCATE script_event_streams, runtime_retention_settings, runtime_retention_runs`
    await client`INSERT INTO script_event_streams(script_id,account_id,last_sequence,replay_floor,epoch) VALUES ('script','account',4,0,'before-expiry')`
    now = START; service = new RuntimeRetentionService(db, () => now)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })

  test('forever/default-off preserve history; finite TTL hides only unreferenced payloads and keeps every head ancestor', async () => {
    await seed('old-ancestor', 1); await seed('current-baseline', 2, 'old-ancestor'); await seed('head', 3, 'current-baseline')
    const abandoned = await seed('abandoned', 4, 'old-ancestor', { owned: ['branch-document'] })
    await seed('pre-policy', 5, null, { created: START - DAY })
    await client`UPDATE script_stage_runs SET checkpoint_head_id = 'head'`
    now += 100 * DAY
    expect(await service.sweep()).toBeUndefined()
    // Default collection is on; its first pass only persists policy. Restart from an admin-saved boundary.
    await client`TRUNCATE runtime_retention_settings`
    now = START
    const forever = policy(); forever.rules.checkpoints.days = 'forever'
    await service.update('admin', { policy: forever, expectedRevision: 0 })
    now += 10 * DAY
    expect((await service.preview()).checkpoints).toBe(0)
    expect(await service.sweep()).toBeUndefined()
    await service.update('admin', { policy: policy(), expectedRevision: 1 })
    now += 2 * DAY
    expect((await service.preview()).checkpoints).toBe(1)
    expect((await service.sweep())?.checkpoints).toBe(1)
    const ledger = new DrizzleScriptCheckpointLedger(db)
    const row = (await client`SELECT * FROM script_checkpoints WHERE id = 'abandoned'`)[0]!
    expect(row.record).toBeNull()
    expect(row.details_expired_at).not.toBeNull()
    expect(row.owned_document_ids).toEqual(['branch-document'])
    expect(row.parent_id).toBe('old-ancestor')
    expect(row.summary).toEqual(scriptCheckpointSummary(abandoned))
    const retained = await ledger.list('account', 'script', 1)
    expect(retained.items.map(item => item.id)).not.toContain('abandoned')
    expect(retained.items.map(item => item.id)).toEqual(['pre-policy', 'head', 'current-baseline', 'old-ancestor'])
    expect((await ledger.page('account', 'script', { limit: 50 })).items.map(item => item.id)).not.toContain('abandoned')
    await expect(ledger.detail('account', 'script', 'abandoned')).rejects.toMatchObject({ status: 410, code: 'SCRIPT_CHECKPOINT_EXPIRED' })
    expect(await ledger.detail('other-account', 'script', 'abandoned')).toBeUndefined()
    expect(await ledger.detail('account', 'script', 'head')).toMatchObject({ id: 'head', afterDocuments: abandoned.afterDocuments })
    expect((await client`SELECT epoch FROM script_event_streams`)[0]!.epoch).not.toBe('before-expiry')
    expect((await service.listRuns()).items[0]).toMatchObject({ checkpoints: 1, callRequests: 0 })
  })

  test('messages, saved and live previews, restored-from references, legacy metadata and active ownership pin snapshots', async () => {
    await configure()
    for (const [n, id] of ['message', 'preview', 'replay', 'restored', 'legacy', 'safe'].entries()) await seed(id, n + 1)
    await seed('restoration', 7, null, { restoredFromId: 'restored', created: START + 9.5 * DAY })
    await client`UPDATE script_checkpoints SET owned_document_ids = NULL WHERE id = 'legacy'`
    await client`INSERT INTO script_session_messages(id,account_id,session_id,sequence,kind,role,body)
      VALUES ('message-ref','account','session',1,'text','user','{"type":"text","inputScope":{"checkpointId":"message"}}'::jsonb)`
    await client`INSERT INTO script_rollback_previews(id,account_id,stage_run_id,user_id,fingerprint,preview,expires_at)
      VALUES ('live','account','stage','admin','hash','{"checkpointId":"preview"}'::jsonb,${new Date(START + 11 * DAY).toISOString()})`
    await client`INSERT INTO script_configuration_requests(account_id,request_id,payload_hash,response)
      VALUES ('account','saved-request','hash','{"checkpointId":"replay"}'::jsonb)`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('other-account','admin','Other','other') ON CONFLICT DO NOTHING`
    await client`INSERT INTO script_configuration_requests(account_id,request_id,payload_hash,response)
      VALUES ('other-account','foreign-pin','hash','{"checkpointId":"safe"}'::jsonb)`
    now += 10 * DAY
    await client`UPDATE script_stage_runs SET status = 'running'`
    expect((await service.preview()).checkpoints).toBe(0)
    await client`UPDATE script_stage_runs SET status = 'stage_done'`
    await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status) VALUES ('active','account','stage',1,1,'running')`
    expect((await service.preview()).checkpoints).toBe(0)
    await client`UPDATE script_step_runs SET status = 'succeeded'`
    expect((await service.preview()).checkpoints).toBe(1)
    expect((await service.sweep())?.checkpoints).toBe(1)
    expect((await client`SELECT id FROM script_checkpoints WHERE details_expired_at IS NOT NULL`).map(row => row.id)).toEqual(['safe'])
    // New data in another account cannot be mistaken for a pin in this account.
    expect((await client`SELECT record FROM script_checkpoints WHERE id = 'legacy'`)[0]!.record).not.toBeNull()
  })

  test('shared batch, replica lease and audit failure remain atomic', async () => {
    const configured = policy(); configured.batchSize = 2; configured.rules.cleanupAudit = { enabled: true, days: 1 }
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    await seed('one', 1); await seed('two', 2); await seed('three', 3)
    await client`INSERT INTO runtime_retention_runs(id,revision,call_requests,cleanup_audit,started_at,finished_at)
      VALUES ('old-audit',1,0,0,${new Date(START).toISOString()},${new Date(START).toISOString()})`
    now += 10 * DAY
    await client`CREATE FUNCTION fail_checkpoint_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit failed'; END $$`
    await client`CREATE TRIGGER fail_checkpoint_audit BEFORE INSERT ON runtime_retention_runs FOR EACH ROW EXECUTE FUNCTION fail_checkpoint_audit()`
    try {
      await expect(service.sweep()).rejects.toThrow()
      expect((await client`SELECT count(*)::int AS n FROM script_checkpoints WHERE record IS NOT NULL`)[0]!.n).toBe(3)
      expect((await client`SELECT epoch FROM script_event_streams`)[0]!.epoch).toBe('before-expiry')
    } finally { await client`DROP TRIGGER fail_checkpoint_audit ON runtime_retention_runs`; await client`DROP FUNCTION fail_checkpoint_audit()` }
    now += 11 * 60_000
    await Promise.all([service.sweep(), new RuntimeRetentionService(db, () => now).sweep()])
    expect((await service.listRuns()).items.filter(item => item.id !== 'old-audit')).toHaveLength(1)
    expect((await client`SELECT count(*)::int AS n FROM script_checkpoints WHERE details_expired_at IS NOT NULL`)[0]!.n).toBe(2)
    now += 11 * 60_000
    expect(await service.sweep()).toMatchObject({ checkpoints: 1, cleanupAudit: 1 })
  })

  test('a busy owner is skipped; references appearing after selection are rechecked; MVCC readers retain their snapshot', async () => {
    await configure(); await seed('candidate', 1); now += 10 * DAY
    let release!: () => void, locked!: () => void
    const ready = new Promise<void>(resolve => { locked = resolve })
    const held = client.begin(async tx => { await tx`SELECT id FROM script_stage_runs WHERE id = 'stage' FOR UPDATE`; locked(); await new Promise<void>(resolve => { release = resolve }) })
    await ready
    try { expect(await service.sweep()).toBeUndefined() } finally { release(); await held }
    const adapter = new DrizzleCheckpointRetention(db), original = adapter.preview.bind(adapter)
    adapter.preview = async window => {
      const candidates = await original(window)
      await client`INSERT INTO script_configuration_requests(account_id,request_id,payload_hash,response)
        VALUES ('account','late-pin','hash','{"checkpointId":"candidate"}'::jsonb)`
      return candidates
    }
    const window = { cutoff: new Date(now - DAY), newDataFrom: new Date(START), now: new Date(now), limit: 100 }
    expect(await adapter.sweep(window, async () => {})).toBe(0)
    await client`DELETE FROM script_configuration_requests WHERE request_id = 'late-pin'`
    await client.begin('isolation level repeatable read', async tx => {
      expect((await tx`SELECT record FROM script_checkpoints WHERE id = 'candidate'`)[0]!.record).not.toBeNull()
      now += 11 * 60_000
      expect((await service.sweep())?.checkpoints).toBe(1)
      expect((await tx`SELECT record FROM script_checkpoints WHERE id = 'candidate'`)[0]!.record).not.toBeNull()
    })
    expect((await client`SELECT record FROM script_checkpoints WHERE id = 'candidate'`)[0]!.record).toBeNull()
  })

  test('bounded legacy topology upgrade is idempotent and never resurrects expired payloads', async () => {
    const template = await seed('legacy-base', 1)
    await client`ALTER TABLE script_checkpoints DROP COLUMN owned_document_ids, DROP COLUMN restored_from_id, DROP COLUMN details_expired_at`
    await client`ALTER TABLE script_checkpoints ALTER COLUMN record SET NOT NULL`
    await client`INSERT INTO script_checkpoints(id,account_id,stage_run_id,sequence,record,script_id,stage,created_at,summary,search_text)
      SELECT 'legacy-' || n,'account','stage',n+1,
        ${JSON.stringify(template)}::jsonb || jsonb_build_object('id','legacy-' || n,'sequence',n+1,'restoredFromId','legacy-base'),
        'script',1,${template.createdAt},${JSON.stringify(scriptCheckpointSummary(template))}::jsonb,'legacy'
      FROM generate_series(1,205) n`
    await upgradeCheckpointRetention(client); await upgradeCheckpointRetention(client)
    expect((await client`SELECT count(*)::int AS n FROM script_checkpoints WHERE owned_document_ids IS NOT NULL`)[0]!.n).toBe(206)
    expect((await client`SELECT restored_from_id FROM script_checkpoints WHERE id = 'legacy-205'`)[0]!.restored_from_id).toBe('legacy-base')
    expect((await client`SELECT record FROM script_checkpoints WHERE id = 'legacy-base'`)[0]!.record).toEqual(template)
    await client`UPDATE script_checkpoints SET record = NULL, details_expired_at = now() WHERE id = 'legacy-205'`
    await upgradeCheckpointRetention(client)
    expect((await client`SELECT record FROM script_checkpoints WHERE id = 'legacy-205'`)[0]!.record).toBeNull()
    expect((await service.get()).revision).toBe(0)
  })
})

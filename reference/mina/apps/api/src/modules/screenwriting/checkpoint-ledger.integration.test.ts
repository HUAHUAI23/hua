import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { ScriptCheckpointRecordSchema, scriptCheckpointSummary, type ScriptCheckpointRecord } from '@mina/contracts/modules/screenwriting'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeCheckpointSummaries } from '../../db/upgrade-checkpoint-summaries'
import type { MinaDbClient } from '../../db/client'
import { DrizzleScriptCheckpointLedger } from './checkpoint-ledger.drizzle-repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `checkpoint_page_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!databaseUrl)('checkpoint summary migration and bounded PostgreSQL reads', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, ledger: DrizzleScriptCheckpointLedger
  const records: ScriptCheckpointRecord[] = []
  const statements: string[] = []
  beforeAll(async () => {
    admin = postgres(databaseUrl!, { max: 1, prepare: false, onnotice() {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const url = new URL(databaseUrl!); url.searchParams.set('search_path', schemaName)
    client = postgres(url.toString(), { max: 2, prepare: false, onnotice() {}, debug: (_connection, query) => { statements.push(query) } })
    await createSchemaTables(client, ['accounts', 'scripts', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs', 'script_checkpoints'])
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','owner','Test','test')`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('script','account','History','en')`
    await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage) VALUES ('stage','account','script',1)`
    // Rehearse an existing installation, including a legacy checkpoint without outputDocumentIds.
    await client`ALTER TABLE script_checkpoints DROP COLUMN script_id, DROP COLUMN stage, DROP COLUMN created_at, DROP COLUMN summary, DROP COLUMN search_text`
    const snapshot = Array.from({ length: 250 }, (_, n) => ({ id: `doc-${n}`, docType: 'step_result', episodeId: null,
      title: `A saved manuscript ${n}`, version: 2, contentHash: 'a'.repeat(64), finalizedVersion: null }))
    for (let i = 0; i < 560; i++) {
      const record = ScriptCheckpointRecordSchema.parse({
        id: `checkpoint-${String(i).padStart(4, '0')}`, accountId: 'account', scriptId: 'script', stageRunId: 'stage', stage: 1,
        sequence: i + 1, kind: 'commit', stepRunId: null, parentId: null, restoredFromId: null,
        cursorFrom: 1, cursorTo: 1, ownedDocumentIds: snapshot.map(item => item.id),
        ...(i ? { outputDocumentIds: ['doc-0'] } : {}), beforeDocuments: snapshot.map(item => ({ ...item, version: 1 })), afterDocuments: snapshot,
        resumeState: { step: 2, cursorFrom: 1, cursorTo: 1, status: 'running' },
        label: { stageTitle: 'Stage one', stepTitle: i === 100 ? 'Unique ancient step' : 'Write', step: 1, finalized: false },
        inputBaseline: { playbookVersionTag: null, validationConfigId: null }, createdAt: '2026-10-16T00:00:00.000Z',
      })
      records.push(record)
    }
    for (let offset = 0; offset < records.length; offset += 20) {
      await client`INSERT INTO script_checkpoints(id,account_id,stage_run_id,sequence,record)
        SELECT item->>'id', item->>'accountId', item->>'stageRunId', (item->>'sequence')::integer, item
        FROM jsonb_array_elements(${JSON.stringify(records.slice(offset, offset + 20))}::text::jsonb) item`
    }
    await upgradeCheckpointSummaries(client)
    await upgradeCheckpointSummaries(client)
    ledger = new DrizzleScriptCheckpointLedger(drizzle({ client }) as MinaDbClient)
  }, 60_000)
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })

  test('all 560 records remain reachable once, including equal timestamps; pages never select snapshots', async () => {
    statements.length = 0
    const seen: string[] = []
    let cursor: string | undefined
    do {
      const page = await ledger.page('account', 'script', { limit: 50, ...(cursor ? { cursor } : {}) })
      expect(page.items.length).toBeLessThanOrEqual(50)
      expect(page.items.every(item => !('afterDocuments' in item) && !('beforeDocuments' in item))).toBe(true)
      // The one legacy checkpoint deliberately has stage-wide results. Ordinary pages stay small.
      if (page.items.every(item => item.id !== 'checkpoint-0000')) expect(JSON.stringify(page).length).toBeLessThan(100_000)
      seen.push(...page.items.map(item => item.id)); cursor = page.nextCursor
    } while (cursor)
    expect(seen).toEqual(records.map(item => item.id).reverse())
    expect(new Set(seen).size).toBe(560)
    expect(statements.every(query => !/select\s+\*|select.*\brecord\b/i.test(query))).toBe(true)
    expect(await ledger.detail('account', 'script', records[100]!.id)).toEqual(records[100])
    expect(await ledger.detail('other-account', 'script', records[100]!.id)).toBeUndefined()
    expect(await ledger.detail('account', 'other-script', records[100]!.id)).toBeUndefined()
  })

  test('context selection chain matches the snapshots field for field without reading them, and omits expired details', async () => {
    await client`UPDATE script_stage_runs SET checkpoint_head_id = 'checkpoint-0559' WHERE id = 'stage'`
    statements.length = 0
    const chain = await ledger.chain('account', 'script', 1)
    expect(statements.every(query => !/select\s+\*|select.*\brecord\b/i.test(query))).toBe(true)
    const full = await ledger.list('account', 'script', 1)
    expect(chain.headId).toBe(full.headId)
    expect(chain.items).toEqual(full.items.map(({ id, parentId, kind, stepRunId, cursorFrom, cursorTo, resumeState, label }) =>
      ({ id, parentId, kind, stepRunId, cursorFrom, cursorTo, resumeState, ...(label ? { label } : {}) })))
    await client`UPDATE script_checkpoints SET details_expired_at = now() WHERE id = 'checkpoint-0300'`
    try {
      const pruned = await ledger.chain('account', 'script', 1)
      expect(pruned.items.map(item => item.id)).toEqual((await ledger.list('account', 'script', 1)).items.map(item => item.id))
      expect(pruned.items.some(item => item.id === 'checkpoint-0300')).toBe(false)
    } finally { await client`UPDATE script_checkpoints SET details_expired_at = NULL WHERE id = 'checkpoint-0300'` }
    await expect(ledger.chain('other-account', 'script', 1)).rejects.toThrow('SCRIPT_STAGE_RUN_LOST')
  })

  test('server search reaches old pages and summary version membership equals the original snapshot', async () => {
    const matches = await ledger.page('account', 'script', { limit: 50, search: 'unique ancient' }, 1)
    expect(matches.items.map(item => item.id)).toEqual(['checkpoint-0100'])
    expect(matches.items[0]).toEqual(scriptCheckpointSummary(records[100]!))
    const legacy = await ledger.detail('account', 'script', 'checkpoint-0000')
    const [stored] = await client`SELECT summary FROM script_checkpoints WHERE id = 'checkpoint-0000'`
    expect(stored!.summary).toEqual(scriptCheckpointSummary(legacy!))
    expect((await ledger.page('other-account', 'script', { limit: 50 })).items).toEqual([])
    expect((await ledger.page('account', 'script', { limit: 50, documentId: 'doc-0' })).items).toHaveLength(50)
    expect((await ledger.page('account', 'script', { limit: 50, documentId: 'missing' })).items).toEqual([])
    await expect(ledger.page('account', 'script', { limit: 50, cursor: 'broken' })).rejects.toThrow('SCRIPT_CHECKPOINT_CURSOR_INVALID')
  })
})

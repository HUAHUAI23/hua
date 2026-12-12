import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { DEFAULT_RUNTIME_RETENTION_POLICY } from '@mina/contracts/modules/storage'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { retentionPolicyWithAllDisabled } from '../../test/builders/runtime-retention-policy'
import { RuntimeRetentionService } from './runtime-retention.service'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `validation_retention_${crypto.randomUUID().replaceAll('-', '')}`
const START = Date.parse('2026-10-01T00:00:00Z'), DAY = 86_400_000
const at = (offset: number) => new Date(START + offset).toISOString()

describe.skipIf(!databaseUrl)('replaced validation record expiry, isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let now: number, service: RuntimeRetentionService
  const policy = () => {
    const value = retentionPolicyWithAllDisabled()
    value.rules.validationChecks = { enabled: true, days: 7 }
    return value
  }
  const stage = async (id: string, status: string, updated: number) => {
    await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage,status,updated_at) VALUES (${id},'account','script',${id.length},${status},${at(updated)})`
    await client`INSERT INTO script_generation_configs(id,account_id,stage_run_id,record)
      VALUES (${`${id}-config`},'account',${id},${JSON.stringify({ id: `${id}-config`, accountId: 'account', stageRunId: id })}::text::jsonb)`
  }
  const round = async (id: string, stageId: string, references: { last?: string; candidate?: string } = {}) => {
    await client`INSERT INTO script_generation_rounds(id,account_id,stage_run_id,config_id,request_id,record) VALUES (${id},'account',${stageId},${`${stageId}-config`},${id},
      ${JSON.stringify({ id, accountId: 'account', stageRunId: stageId, configId: `${stageId}-config`, requestId: id, attemptsUsed: 1, tokensUsed: 0,
        lastValidationRunId: references.last ?? null, ...(references.candidate ? { candidate: { validationRunId: references.candidate } } : {}) })}::text::jsonb)`
  }
  const check = async (id: string, stageId: string, step: { created?: number; finished?: number; status?: string } = {}) => {
    await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status,created_at,finished_at,updated_at)
      VALUES (${`${id}-step`},'account',${stageId},1,1,${step.status ?? 'succeeded'},${at(step.created ?? DAY)},${at(step.finished ?? DAY)},${at(step.finished ?? DAY)})`
    await client`INSERT INTO script_delivery_checks(id,account_id,stage_run_id,config_id,step_run_id,record) VALUES (${id},'account',${stageId},${`${stageId}-config`},${`${id}-step`},
      ${JSON.stringify({ id, accountId: 'account', stageRunId: stageId, configId: `${stageId}-config`, inputSnapshot: { documents: [{ content: 'x'.repeat(5000) }] } })}::text::jsonb)`
  }
  const remaining = async () => (await client<{ id: string }[]>`SELECT id FROM script_delivery_checks ORDER BY id`).map(row => row.id)

  beforeAll(async () => {
    admin = postgres(databaseUrl!, { max: 1, prepare: false, onnotice() {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const url = new URL(databaseUrl!); url.searchParams.set('search_path', scope)
    client = postgres(url.toString(), { max: 5, prepare: false, onnotice() {} })
    await createSchemaTables(client, ['users', 'accounts', 'scripts', 'script_stage_runs', 'script_step_runs', 'script_generation_configs',
      'script_generation_rounds', 'script_delivery_checks', 'runtime_retention_settings', 'runtime_retention_runs'])
    await client`INSERT INTO users(id,email) VALUES ('admin','validation-retention@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','admin','Test','test')`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('script','account','Checks','en')`
    db = drizzle({ client }) as MinaDbClient
  })
  beforeEach(async () => {
    await client`TRUNCATE script_delivery_checks, script_generation_rounds, script_generation_configs, script_step_runs, script_stage_runs,
      runtime_retention_settings, runtime_retention_runs CASCADE`
    now = START; service = new RuntimeRetentionService(db, () => now)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })

  test('only replaced, quiet records expire; the current round, active stages and pre-policy data stay', async () => {
    expect(DEFAULT_RUNTIME_RETENTION_POLICY.rules.validationChecks).toEqual({ enabled: true, days: 7 })
    await service.update('admin', { policy: policy(), expectedRevision: 0 })
    await stage('quiet', 'stage_done', 2 * DAY)
    await check('replaced', 'quiet'); await check('live', 'quiet'); await check('candidate', 'quiet')
    await check('recent', 'quiet', { finished: 25 * DAY }); await check('pre-policy', 'quiet', { created: -DAY, finished: 2 * DAY })
    await round('old-round', 'quiet', { last: 'replaced' })
    await round('current-round', 'quiet', { last: 'live', candidate: 'candidate' })
    await client`UPDATE script_stage_runs SET generation_round_id = 'current-round' WHERE id = 'quiet'`
    await stage('running', 'running', 2 * DAY); await check('running-replaced', 'running')
    await stage('busy', 'awaiting_checkpoint', 2 * DAY); await check('busy-replaced', 'busy')
    await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status) VALUES ('busy-active','account','busy',1,2,'running')`
    now = START + 30 * DAY
    expect((await service.preview()).validationChecks).toBe(1)
    const run = await service.sweep()
    expect(run?.validationChecks).toBe(1)
    expect(await remaining()).toEqual(['busy-replaced', 'candidate', 'live', 'pre-policy', 'recent', 'running-replaced'])
    expect((await client`SELECT validation_checks FROM runtime_retention_runs`)[0]!.validation_checks).toBe(1)
  })

  test('a stage held by a validation write is skipped, then collected; disabling stops collection', async () => {
    await service.update('admin', { policy: policy(), expectedRevision: 0 })
    await stage('quiet', 'stage_done', 2 * DAY); await check('replaced', 'quiet')
    now = START + 30 * DAY
    const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    const writer = client.begin(async tx => {
      await tx`SELECT id FROM script_stage_runs WHERE id = 'quiet' FOR UPDATE`
      held.resolve(); await release.promise
    })
    await held.promise
    try { expect(await service.sweep()).toBeUndefined() } finally { release.resolve(); await writer }
    expect(await remaining()).toEqual(['replaced'])
    const disabled = policy(); disabled.rules.validationChecks.enabled = false
    await service.update('admin', { policy: disabled, expectedRevision: 1 })
    now += 2 * DAY
    expect(await service.sweep()).toBeUndefined()
    expect(await remaining()).toEqual(['replaced'])
    await service.update('admin', { policy: policy(), expectedRevision: 2 })
    now += 2 * DAY
    expect((await service.sweep())?.validationChecks).toBe(1)
    expect(await remaining()).toEqual([])
  })
})

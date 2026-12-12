import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { getTableColumns } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { ReferenceBreakdownSchema } from '@mina/contracts/modules/reference-video'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { episodeReferences } from '../../db/schema'
import { upgradeReferenceVideo } from '../../db/upgrade-reference-video'
import { ReferenceRepository } from './reference.repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `reference_video_test_${crypto.randomUUID().replaceAll('-', '')}`

const breakdown = ReferenceBreakdownSchema.parse({
  overview: { durationSeconds: 8, shotCount: 2, averageShotSeconds: 4, pacing: '', structure: [], tone: '' },
  style: { look: 'grain', palette: '', lighting: '', lens: '', motion: '', editing: '', typography: '', avoid: '' },
  shots: [
    { index: 1, start: 0, end: 4, framing: 'close-up', angle: '', camera: 'push in', action: '', content: '', castIds: [], transition: '', onScreenText: '', speech: '', sound: '', method: 'frames' },
    { index: 2, start: 4, end: 8, framing: 'wide', angle: '', camera: 'static', action: '', content: '', castIds: [], transition: '', onScreenText: '', speech: '', sound: '', method: 'none' },
  ],
  cast: [{ id: 'c1', type: 'character', name: 'Lead', description: '', shots: [1] }],
  narrative: { logline: '', beats: [], hook: '', callToAction: '' },
})

describe.skipIf(!databaseUrl)('reference videos in PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, repository: ReferenceRepository
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const url = new URL(normalizePostgresUrl(databaseUrl!))
    url.searchParams.set('search_path', schemaName)
    client = postgres(url.toString(), { max: 4, prepare: false, onnotice: () => {} })
    for (const table of ['accounts', 'users', 'projects', 'episodes']) await client.unsafe(`CREATE TABLE ${table} (id text PRIMARY KEY)`)
    await client`INSERT INTO accounts (id) VALUES ('account')`
    await client`INSERT INTO projects (id) VALUES ('project')`
    await client`INSERT INTO episodes (id) VALUES ('episode')`
    // The catalogue tables as they were before this upgrade.
    await client`CREATE TABLE language_models (id text PRIMARY KEY, origin text NOT NULL, vision boolean)`
    await client`INSERT INTO language_models (id, origin) VALUES ('doubao-seed-2-1-pro-260628', 'builtin'), ('doubao-seed-2-1-turbo-260628', 'builtin'), ('glm-5.3', 'builtin')`
    await client`CREATE TABLE language_model_preferences (id text PRIMARY KEY, review_model text)`
    await client`CREATE TABLE ai_model_capabilities (route_id text, model text, tool_calling boolean, PRIMARY KEY (route_id, model))`
    await client`UPDATE language_models SET origin = 'builtin'`
    await upgradeReferenceVideo(client)
    // An administrator's explicit choice is kept by a second run.
    await client`UPDATE language_models SET video = false WHERE id = 'doubao-seed-2-1-turbo-260628'`
    await upgradeReferenceVideo(client)
    repository = new ReferenceRepository(drizzle({ client }) as MinaDbClient)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })

  test('the upgrade builds the table the schema declares, with its keys, and marks known video models once', async () => {
    const columns = await client<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_schema = ${schemaName} AND table_name = 'episode_references'`
    expect(columns.map(column => column.column_name).sort()).toEqual(Object.values(getTableColumns(episodeReferences)).map(column => column.name).sort())
    const keys = await client<{ conname: string }[]>`SELECT conname FROM pg_constraint WHERE conrelid = 'episode_references'::regclass AND contype = 'f'`
    expect(keys).toHaveLength(4)
    const models = await client<{ id: string; video: boolean | null }[]>`SELECT id, video FROM language_models ORDER BY id`
    expect([...models] as unknown).toEqual([{ id: 'doubao-seed-2-1-pro-260628', video: true }, { id: 'doubao-seed-2-1-turbo-260628', video: false }, { id: 'glm-5.3', video: null }])
    const [preference] = await client`SELECT 1 AS ok FROM information_schema.columns WHERE table_schema = ${schemaName} AND table_name = 'language_model_preferences' AND column_name = 'video_model'`
    const [capability] = await client`SELECT 1 AS ok FROM information_schema.columns WHERE table_schema = ${schemaName} AND table_name = 'ai_model_capabilities' AND column_name = 'video_input'`
    expect(preference?.ok).toBe(1)
    expect(capability?.ok).toBe(1)
  })

  test('segments written in parallel are all kept as JSON objects; versions guard edits; the first clip wins', async () => {
    const record = await repository.create({ id: 'reference_1', accountId: 'account', projectId: 'project', episodeId: 'episode', sourceMediaObjectId: 'media_1', sourceName: 'ad.mp4', focus: ['camera'] })
    expect(record).toMatchObject({ status: 'analyzing', version: 0, focus: ['camera'], allowMediaReference: false })
    await Promise.all(['f:R1–R8', 'f:R9–R16', 'v:R17'].map(key => repository.saveSegment('account', 'reference_1', key, { status: 'succeeded', method: 'frames', shots: [{ index: 1 }], cast: [], attempts: 1 })))
    const [shape] = await client<{ kind: string; inner: string }[]>`SELECT jsonb_typeof(segments) AS kind, jsonb_typeof(segments->'v:R17') AS inner FROM episode_references WHERE id = 'reference_1'`
    expect(shape).toEqual({ kind: 'object', inner: 'object' })
    expect(Object.keys((await repository.find('account', 'reference_1'))!.segments).sort()).toEqual(['f:R1–R8', 'f:R9–R16', 'v:R17'])

    const saved = await repository.saveBreakdown('account', 'reference_1', breakdown, undefined, { status: 'ready', method: 'frames' })
    expect(saved).toMatchObject({ status: 'ready', method: 'frames', version: 1 })
    const [typed] = await client<{ kind: string }[]>`SELECT jsonb_typeof(breakdown) AS kind FROM episode_references WHERE id = 'reference_1'`
    expect(typed?.kind).toBe('object')
    expect(saved!.breakdown!.shots[1]!.method).toBe('none')
    expect(await repository.saveBreakdown('account', 'reference_1', breakdown, 0)).toBeUndefined()
    expect((await repository.saveBreakdown('account', 'reference_1', breakdown, 1))!.version).toBe(2)

    const used = await repository.setUse('account', 'reference_1', { castMapping: [{ castId: 'c1', use: 'replace', asset: 'char_lead' }], allowMediaReference: true })
    expect(used).toMatchObject({ focus: ['camera'], castMapping: [{ castId: 'c1', use: 'replace', asset: 'char_lead' }], allowMediaReference: true })
    expect(await repository.saveClip('account', 'reference_1', '1-2', 'media_clip_a')).toBe('media_clip_a')
    expect(await repository.saveClip('account', 'reference_1', '1-2', 'media_clip_b')).toBe('media_clip_a')
    expect((await repository.listForEpisode('account', 'episode')).map(item => item.id)).toEqual(['reference_1'])
    expect(await repository.find('other', 'reference_1')).toBeUndefined()
    expect((await repository.delete('account', 'reference_1'))?.clips).toEqual({ '1-2': 'media_clip_a' })
  })
})

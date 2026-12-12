import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleScreenwritingRepository } from './screenwriting.drizzle-repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `document_list_items_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('script document list items', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  let repository: DrizzleScreenwritingRepository
  const timestamp = '2026-10-30T00:00:00.000Z'
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice() {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 2, onnotice() {} })
    await createSchemaTables(client, ['accounts', 'scripts', 'script_documents', 'script_document_versions'])
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('author','user','Author','author')`
    repository = new DrizzleScreenwritingRepository(drizzle({ client }) as MinaDbClient)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })

  test('lists carry an emptiness flag and a short excerpt computed in the database, never the body', async () => {
    // One custom material per script slot: each body gets its own script.
    const listed = async (id: string, content: string) => {
      await repository.createScript({ accountId: 'author', id: `story-${id}`, title: id, locale: 'zh-Hans', timestamp })
      await repository.createDocument({ accountId: 'author', scriptId: `story-${id}`, id, docType: 'custom_material',
        title: id, content, timestamp, versionId: `${id}-v1`, contentFormat: 'freeform' })
      const [item] = await repository.listDocumentListItems({ accountId: 'author', scriptId: `story-${id}` })
      expect(item).toBeDefined()
      expect(item).not.toHaveProperty('content')
      return item!
    }
    expect(await listed('blank', ' \n\t \r\n')).toMatchObject({ hasContent: false })
    // No capital S: a regex cooked down to 'S' would wrongly call this empty.
    expect(await listed('lowercase', 'rain at night')).toMatchObject({ hasContent: true, excerpt: 'rain at night' })
    // 159 characters then an astral emoji: the excerpt stops before the pair is split.
    expect((await listed('long', `${'雨'.repeat(159)}🐈${'夜'.repeat(5_000)}`)).excerpt).toBe('雨'.repeat(159))
  })

  test('lists and summaries leave the basis out; the document read carries it', async () => {
    await repository.createScript({ accountId: 'author', id: 'story-basis', title: 'basis', locale: 'zh-Hans', timestamp })
    await repository.createDocument({ accountId: 'author', scriptId: 'story-basis', id: 'based', docType: 'custom_material',
      title: 'based', content: 'body', timestamp, versionId: 'based-v1', contentFormat: 'freeform' })
    await client`UPDATE script_documents SET basis_refs = '{"upstream": 3}'::jsonb WHERE id = 'based'`
    const [item] = await repository.listDocumentListItems({ accountId: 'author', scriptId: 'story-basis' })
    const [summary] = await repository.listDocumentSummaries({ accountId: 'author', scriptId: 'story-basis' })
    expect(item).not.toHaveProperty('basisRefs')
    expect(summary).not.toHaveProperty('basisRefs')
    expect((await repository.findDocument('author', 'based'))?.basisRefs).toEqual({ upstream: 3 })
  })
})

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzlePlatformPacksRepository } from './platform-packs.drizzle-repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `platform_packs_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('atomic platform default publication', () => {
  let admin: postgres.Sql, client: postgres.Sql, repository: DrizzlePlatformPacksRepository
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 4, onnotice: () => {} })
    await createSchemaTables(client, ['platform_default_packs'])
    repository = new DrizzlePlatformPacksRepository(drizzle({ client }) as MinaDbClient)
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })
  const publish = (id: string, content: string) => repository.upsert({ id, kind: 'free_chat', content: { body: content }, moduleCount: 1, timestamp: new Date().toISOString() })

  test('a failed replacement leaves the previous published default live', async () => {
    await publish('first', 'Original')
    await expect(publish('first', 'Duplicate primary key')).rejects.toBeDefined()
    expect((await repository.find('free_chat'))?.content).toEqual({ body: 'Original' })
  })

  test('concurrent publications serialize and leave exactly one complete default', async () => {
    await Promise.all([publish('second', 'Second'), publish('third', 'Third')])
    const live = (await repository.list()).filter(pack => pack.kind === 'free_chat')
    expect(live).toHaveLength(1)
    expect(live[0]!.content.body === 'Second' || live[0]!.content.body === 'Third').toBe(true)
    await repository.clear('free_chat', new Date().toISOString())
    expect(await repository.find('free_chat')).toBeUndefined()
  })
})

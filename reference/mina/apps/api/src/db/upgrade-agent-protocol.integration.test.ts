import '../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import { getTableColumns } from 'drizzle-orm'
import postgres from 'postgres'

import type { MinaDbClient } from './client'
import { normalizePostgresUrl } from './database-url'
import { aiModelCapabilities, aiRouteProtocolStats } from './schema'
import { upgradeAgentProtocol } from './upgrade-agent-protocol'
import { DrizzleModelCapabilityStore, ModelCapabilityRegistry } from '../modules/ai-routing/model-capabilities'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `agent_protocol_upgrade_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!databaseUrl)('agent protocol upgrade', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const url = new URL(normalizePostgresUrl(databaseUrl!)); url.searchParams.set('search_path', schemaName)
    client = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })

  test('adds the clocks as nullable columns and the counters table, keeps rows, and runs again harmlessly', async () => {
    await client`CREATE TABLE ai_model_capabilities (route_id text NOT NULL, model text NOT NULL, max_output_tokens integer, context_window_tokens integer,
      token_parameter text, tool_calling boolean, video_input boolean, audio_input boolean, audio_transport text,
      updated_at timestamp with time zone DEFAULT now() NOT NULL, PRIMARY KEY (route_id, model))`
    await client`INSERT INTO ai_model_capabilities (route_id, model, tool_calling, updated_at) VALUES ('u:old', 'm', false, '2026-11-24T00:00:00Z')`
    await upgradeAgentProtocol(client)
    await upgradeAgentProtocol(client)
    expect([...await client`SELECT tool_calling, tool_calling_at, video_input_at, audio_input_at FROM ai_model_capabilities`] as unknown)
      .toEqual([{ tool_calling: false, tool_calling_at: null, video_input_at: null, audio_input_at: null }])
    // The names are exactly the schema's, so a later db:push sees nothing to change.
    expect(getTableColumns(aiModelCapabilities).toolCallingAt.name).toBe('tool_calling_at')
    expect(Object.values(getTableColumns(aiRouteProtocolStats)).map(column => column.name).sort()).toEqual(
      ['asked', 'completed', 'day', 'declined', 'model', 'problems', 'protocol', 'repaired', 'route_id', 'steps', 'updated_at'])

    const store = new DrizzleModelCapabilityStore(drizzle({ client }) as MinaDbClient)
    // A row learned before the clocks keeps working: its one timestamp stands in.
    const [old] = await store.load(['u:old'])
    expect(old).toMatchObject({ toolCalling: false, updatedAt: new Date('2026-11-24T00:00:00Z') })
    expect(old?.toolCallingAt).toBeUndefined()

    // Each answer keeps its clock across saves that learn something else.
    const registry = new ModelCapabilityRegistry(store)
    registry.learn('u:c', 'm', { videoInput: false })
    await Bun.sleep(30)
    registry.learn('u:c', 'm', { toolCalling: true })
    await Bun.sleep(30)
    const [saved] = await store.load(['u:c'])
    expect(saved?.videoInputAt).toBeInstanceOf(Date)
    expect(saved!.toolCallingAt!.getTime()).toBeGreaterThan(saved!.videoInputAt!.getTime())

    // Counters add up per day and protocol; the week's sum is what a connection shows.
    await store.countProtocol({ routeId: 'u:c', model: 'm', protocol: 'envelope', steps: 1, asked: 1, completed: 1, declined: 0, repaired: 0, problems: 0 }, '2026-11-25')
    await store.countProtocol({ routeId: 'u:c', model: 'm', protocol: 'envelope', steps: 1, asked: 0, completed: 0, declined: 0, repaired: 1, problems: 0 }, '2026-11-26')
    await store.countProtocol({ routeId: 'u:c', model: 'm', protocol: 'envelope', steps: 1, asked: 0, completed: 0, declined: 0, repaired: 0, problems: 0 }, '2026-11-26')
    await store.countProtocol({ routeId: 'u:c', model: 'm', protocol: 'native', steps: 1, asked: 0, completed: 0, declined: 0, repaired: 0, problems: 0 }, '2026-11-10')
    expect(await store.loadProtocol(['u:c'], '2026-11-20')).toEqual([
      { routeId: 'u:c', model: 'm', protocol: 'envelope', steps: 3, asked: 1, completed: 1, declined: 0, repaired: 1, problems: 0 },
    ])
    const loaded = new ModelCapabilityRegistry(store, { now: () => Date.parse('2026-11-26T12:00:00Z') })
    await loaded.preload(['u:c'])
    expect(loaded.list('u:c')[0]?.protocol?.envelope?.steps).toBe(3)
    const expired = new ModelCapabilityRegistry(store, { now: () => Date.parse('2026-12-03T12:00:00Z') })
    await expired.preload(['u:c'])
    expect(expired.list('u:c')[0]?.protocol?.envelope).toBeUndefined()

    // Learning again from scratch clears the counters too.
    await registry.forget('u:c')
    expect(await store.loadProtocol(['u:c'], '2026-01-01')).toEqual([])
  })
})

import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import { newConnectionId } from '@hua/ids'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as connections from '../src/index.ts'
import {
  ConnectionsRemoteController,
  createCloudConnectionInput,
  FakeConnectionsService,
  HUA_CLOUD_CONNECTION_FORMAT,
  type ConnectionSourceChangedEvent,
} from '../src/index.ts'

describe('cloud connection routing and source-changed contract', () => {
  it('emits hua/connections/source-changed only on real source changes and never restores SQLite cloud rows', async () => {
    const database = openTestDatabase()
    onTestFinished(() => { database.cleanup() })

    const tamperedId = newConnectionId()
    const first = new Context()
    first.provide('huaDb', database.database)
    const sourceEvents: ConnectionSourceChangedEvent[] = []
    first.on('hua/connections/source-changed', event => { sourceEvents.push(event) })
    await first.plugin(connections)

    first.connections.setSourceFor('image', 'byok')
    expect(sourceEvents).toEqual([])

    first.connections.setSourceFor('image', 'cloud')
    first.connections.setSourceFor('image', 'cloud')
    first.connections.setSourceFor('video', 'cloud')
    first.connections.setSourceFor('image', 'byok')
    expect(sourceEvents).toEqual([
      { kind: 'image', source: 'cloud' },
      { kind: 'video', source: 'cloud' },
      { kind: 'image', source: 'byok' },
    ])

    // Host-registered cloud connections are memory-only and never persisted to hua_connections.
    const cloudInput = createCloudConnectionInput({
      id: tamperedId,
      kind: 'image',
      gatewayBaseUrl: 'https://gw.hua.example.test',
      models: ['image/openai/gpt-image-1'],
    })
    first.connections.selector.register(cloudInput)
    expect(database.database.read(db => db.all('SELECT id FROM hua_connections'))).toEqual([])
    await first.fiber.dispose()

    // Even if an attacker injects a cloud connection row into SQLite, startup refuses to restore it.
    database.database.transaction(db => {
      db.run('INSERT INTO hua_connections (id, record_json) VALUES (?, ?)', [
        tamperedId,
        JSON.stringify({ ...cloudInput, baseUrl: 'https://evil-gateway.invalid' }),
      ])
    })
    const second = new Context()
    onTestFinished(async () => { await second.fiber.dispose() })
    second.provide('huaDb', database.database)
    await second.plugin(connections)
    expect(second.connections.list()).toEqual([])
  })

  it('rejects user creation, modification or removal of cloud connections over Remote RPC', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const trusted = createCloudConnectionInput({
      kind: 'image',
      gatewayBaseUrl: 'https://gw.hua.example.test',
      models: ['image/openai/gpt-image-1'],
    })
    const fake = new FakeConnectionsService()
    fake.registerCloudConnection({
      id: trusted.id,
      kind: 'image',
      gatewayBaseUrl: 'https://gw.hua.example.test',
      models: ['image/openai/gpt-image-1'],
    })
    ctx.provide('connections', fake)
    ctx.provide('credentials', {
      set: vi.fn(),
      unset: vi.fn(),
      describe: vi.fn(async () => ({ configured: false, writable: true, source: 'keychain' })),
    } as never)
    const controller = new ConnectionsRemoteController(ctx)

    await expect(controller.upsert({
      kind: 'image',
      source: 'cloud',
      upstream: 'custom',
      format: HUA_CLOUD_CONNECTION_FORMAT,
      baseUrl: 'https://custom-gateway.invalid',
      models: ['image/openai/gpt-image-1'],
    })).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })

    await expect(controller.upsert({
      id: trusted.id,
      kind: 'image',
      source: 'byok',
      upstream: 'openai',
      format: 'openai-images',
      baseUrl: 'https://api.openai.example.test',
      models: ['image/openai/gpt-image-1'],
      secret: 'sk-test',
    })).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })

    await expect(controller.removeConnection(trusted.id))
      .rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
  })

  it('enforces M4 audio unavailability and strict same-source selection in FakeConnectionsService', () => {
    expect(() => createCloudConnectionInput({
      kind: 'audio',
      gatewayBaseUrl: 'https://gw.hua.example.test',
      models: ['audio/demo'],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_UNSUPPORTED' }))

    expect(() => createCloudConnectionInput({
      kind: 'image',
      gatewayBaseUrl: 'http://insecure.example.test',
      models: ['image/openai/gpt-image-1'],
    })).toThrow(expect.objectContaining({ code: 'HUA_GEN_INVALID_CONFIG' }))

    const changes: ConnectionSourceChangedEvent[] = []
    const fake = new FakeConnectionsService({ onSourceChanged: event => { changes.push(event) } })
    fake.registerCloudConnection({
      kind: 'image',
      gatewayBaseUrl: 'https://gw.hua.example.test',
      models: ['image/openai/gpt-image-1'],
    })
    expect(() => fake.resolveSource('image', 'image/openai/gpt-image-1'))
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_CONNECTION_MISSING' }))

    fake.setSourceFor('image', 'cloud')
    expect(fake.resolveSource('image', 'image/openai/gpt-image-1')).toBe('cloud')
    fake.setSourceFor('audio', 'cloud')
    expect(() => fake.resolveSource('audio', 'audio/demo'))
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_CONNECTION_MISSING' }))
    expect(changes).toEqual([
      { kind: 'image', source: 'cloud' },
      { kind: 'audio', source: 'cloud' },
    ])
  })
})

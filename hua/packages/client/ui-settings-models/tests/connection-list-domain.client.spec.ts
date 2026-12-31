import { describe, expect, it } from 'vitest'
import type { ConnectionSettingsView } from '@hua/connections/types'
import { DEFAULT_CAPABILITY_SOURCES } from '../src/client/connection-health-domain.ts'
import {
  cloudKinds, connectionRowStatus, connectionShares, healthNoticeKey, isLastInUse, keyTail, pluginUnavailable, providerLine, sharePercents,
} from '../src/client/connection-list-domain.ts'
import { createConnectionTests } from '../src/client/connection-tests.ts'
import { vendors } from './fixtures.client.ts'

const base: ConnectionSettingsView = {
  id: 'a',
  kind: 'image',
  source: 'byok',
  upstream: 'Mine',
  format: 'openai-images',
  baseUrl: 'https://••••',
  models: [],
  weight: 1,
  enabled: true,
  health: 'healthy',
  healthScore: 1,
  credentialConfigured: true,
  maskedSecret: '••••1234',
}
const cloud: ConnectionSettingsView = { ...base, id: 'c', source: 'cloud', models: ['image-one'], credentialConfigured: false }

describe('connection-list-domain', () => {
  it('never reports an untested connection as working', () => {
    expect(connectionRowStatus(base, undefined)).toEqual({ labelKey: 'statusUntested', tone: 'muted' })
    expect(connectionRowStatus({ ...base, credentialConfigured: false }, undefined))
      .toEqual({ labelKey: 'credentialMissing', tone: 'error' })
    expect(connectionRowStatus(base, { status: 'error', messageKey: 'testAuth' }))
      .toEqual({ labelKey: 'statusTestFailed', tone: 'error', detailKey: 'testAuth' })
    expect(healthNoticeKey(base)).toBeUndefined()
    expect(healthNoticeKey({ ...base, health: 'half_open' })).toBe('healthPaused')
    expect(healthNoticeKey({ ...base, health: 'open', enabled: false })).toBeUndefined()
  })

  it('splits requests by weight among the enabled connections of a use that takes its own', () => {
    expect(sharePercents([1, 1, 1])).toEqual([34, 33, 33])
    expect(sharePercents([0, 3])).toEqual([0, 100])
    expect(sharePercents([0, 0])).toEqual([0, 0])
    const connections = [base, { ...base, id: 'b', weight: 3 }, { ...base, id: 'off', enabled: false }, cloud]
    expect(connectionShares(connections, DEFAULT_CAPABILITY_SOURCES).size).toBe(0)
    const chat = connections.map(item => ({ ...item, kind: 'llm' as const }))
    expect([...connectionShares(chat, DEFAULT_CAPABILITY_SOURCES)]).toEqual([['a', 25], ['b', 75]])
    expect(connectionShares(chat, { ...DEFAULT_CAPABILITY_SOURCES, llm: 'cloud' }).size).toBe(0)
  })

  it('refuses to delete the last connection only while the platform AI can take over', () => {
    expect([...cloudKinds([base, cloud, { ...cloud, kind: 'video', enabled: false }])]).toEqual(['image'])
    expect(isLastInUse(base, [base], DEFAULT_CAPABILITY_SOURCES)).toBe(false)
    expect(isLastInUse(base, [base, { ...cloud, models: [] }], DEFAULT_CAPABILITY_SOURCES)).toBe(false)
    expect(isLastInUse(base, [base, cloud], DEFAULT_CAPABILITY_SOURCES)).toBe(true)
    expect(isLastInUse(base, [base, { ...base, id: 'b' }, cloud], DEFAULT_CAPABILITY_SOURCES)).toBe(false)
    expect(isLastInUse(base, [base, cloud], { ...DEFAULT_CAPABILITY_SOURCES, image: 'cloud' })).toBe(false)
  })

  it('treats only connections of a removed plugin vendor as unavailable', () => {
    const plugin = { ...base, vendor: 'river', pluginVendor: true as const }
    const river = { id: 'river', name: 'River', canTest: true, offers: vendors.flatMap(row => row.offers) }
    expect(pluginUnavailable({ ...plugin, vendor: 'openai' }, vendors.map(vendor => ({ ...vendor,
      offers: vendor.offers.filter(offer => offer.kind === 'llm') })))).toBe(true)
    expect(pluginUnavailable(plugin, vendors)).toBe(true)
    expect(pluginUnavailable(plugin, [{ ...river, offers: [] }])).toBe(true)
    expect(pluginUnavailable(plugin, [...vendors, river])).toBe(false)
    expect(pluginUnavailable({ ...base, vendor: 'unknown' }, vendors)).toBe(false)
  })

  it('names the provider and channel, leaving out what is unknown', () => {
    const names = { official: 'Official', relay: 'Relay' }
    expect(providerLine({ ...base, vendor: 'openai', channel: 'relay' }, vendors, names)).toBe('OpenAI · Relay')
    const relay = { ...vendors[0]!, service: { group: 'relay' as const } }
    expect(providerLine({ ...base, vendor: 'openai', channel: 'official' }, [relay], names)).toBe('OpenAI · Relay')
    expect(providerLine(base, vendors, names)).toBe('')
  })

  it('shows at most the last four characters of a key', () => {
    expect(keyTail('sk-abcde••••••••wxyz')).toBe('••••wxyz')
    expect(keyTail('••••••••')).toBe('••••')
  })

  it('drops the result of a test that the connection outlived', async () => {
    const tests = createConnectionTests()
    let finish!: () => void
    const running = tests.run('a', () => new Promise(resolve => {
      finish = () => { resolve({ status: 'success', messageKey: 'testOk' }) }
    }))
    expect(tests.getSnapshot()).toEqual({ a: { status: 'testing' } })
    tests.clear('a')
    finish()
    await running
    expect(tests.getSnapshot()).toEqual({})
  })
})

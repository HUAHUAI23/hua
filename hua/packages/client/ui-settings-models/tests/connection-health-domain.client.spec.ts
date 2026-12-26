import { describe, expect, it } from 'vitest'
import type { ConnectionSettingsView } from '@hua/connections/types'
import {
  applyHealthUpdate,
  countEnabledByokConnections,
  formatHealthScore,
  formatLatencyMs,
  healthLocaleKey,
  toConnectionTestState,
} from '../src/client/connection-health-domain.ts'
import { zh } from '../src/client/locales.ts'

const connections: readonly ConnectionSettingsView[] = [
  {
    id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00001',
    kind: 'llm',
    source: 'byok',
    upstream: 'OpenAI',
    format: 'openai-compatible',
    baseUrl: 'https://••••',
    models: ['gpt-4o'],
    weight: 3,
    enabled: true,
    health: 'healthy',
    healthScore: 0.95,
    credentialConfigured: true,
    maskedSecret: '••••1234',
  },
  {
    id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00002',
    kind: 'llm',
    source: 'byok',
    upstream: 'Backup',
    format: 'openai-compatible',
    baseUrl: 'https://••••',
    models: ['gpt-4o'],
    weight: 1,
    enabled: false,
    health: 'degraded',
    healthScore: 0.5,
    credentialConfigured: true,
  },
  {
    id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00003',
    kind: 'image',
    source: 'cloud',
    upstream: 'Hua Cloud',
    format: 'openai-images',
    baseUrl: 'https://••••',
    models: ['image/openai/gpt-image-1'],
    weight: 1,
    enabled: true,
    health: 'healthy',
    healthScore: 1,
    credentialConfigured: false,
  },
]

describe('connection-health-domain', () => {
  it('maps health states to locale keys and formats scores and latencies', () => {
    expect(healthLocaleKey('healthy')).toBe('healthHealthy')
    expect(healthLocaleKey('degraded')).toBe('healthDegraded')
    expect(healthLocaleKey('open')).toBe('healthOpen')
    expect(healthLocaleKey('half_open')).toBe('healthHalfOpen')

    expect(formatHealthScore(1)).toBe('100%')
    expect(formatHealthScore(0.846)).toBe('85%')
    expect(formatHealthScore(-0.5)).toBe('0%')
    expect(formatHealthScore(2)).toBe('100%')
    expect(formatHealthScore(Number.NaN)).toBe('0%')

    expect(formatLatencyMs(127.6)).toBe('128 ms')
    expect(formatLatencyMs(-4)).toBe('0 ms')
    expect(formatLatencyMs(Number.NaN)).toBe('0 ms')
  })

  it('counts only enabled BYOK connections per capability', () => {
    expect(countEnabledByokConnections(connections, 'llm')).toBe(1)
    expect(countEnabledByokConnections(connections, 'image')).toBe(0)
    expect(countEnabledByokConnections(connections, 'video')).toBe(0)
    expect(countEnabledByokConnections(connections, 'audio')).toBe(0)
  })

  it('applies live health updates immutably and skips no-op updates', () => {
    const unchangedMissing = applyHealthUpdate(connections, {
      connectionId: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00999',
      state: 'open',
    })
    expect(unchangedMissing).toBe(connections)

    const unchangedSameState = applyHealthUpdate(connections, {
      connectionId: connections[0]!.id,
      state: 'healthy',
    })
    expect(unchangedSameState).toBe(connections)

    const updated = applyHealthUpdate(connections, {
      connectionId: connections[0]!.id,
      state: 'open',
      errorCode: 'HUA_GEN_PROVIDER_RETRYABLE',
    })
    expect(updated).not.toBe(connections)
    expect(updated[0]?.health).toBe('open')
    expect(updated[1]).toBe(connections[1])
  })

  it('gives every test outcome one sentence, and marks unchecked keys as information', () => {
    const states = (['ok', 'unverified', 'skipped', 'unsupported', 'auth', 'keychain', 'quota', 'rate_limited',
      'unreachable', 'endpoint', 'unavailable', 'cancelled'] as const)
      .map(outcome => toConnectionTestState({ ok: outcome === 'ok', outcome, latencyMs: 84, message: 'host text' }))
    expect(states.map(state => state.status)).toEqual([
      'success', 'info', 'info', 'info', ...Array.from({ length: 8 }, () => 'error'),
    ])
    expect(new Set(states.map(state => 'messageKey' in state && zh[state.messageKey])).size).toBe(states.length)
    expect(JSON.stringify(states)).not.toContain('host text')
  })

  it('shows the elapsed time only when the address answered', () => {
    expect(toConnectionTestState({ ok: true, outcome: 'ok', latencyMs: 84, status: 200, message: '' }))
      .toEqual({ status: 'success', messageKey: 'testOk', latencyMs: 84 })
    expect(toConnectionTestState({ ok: false, outcome: 'skipped', latencyMs: 0, message: '' }))
      .toEqual({ status: 'info', messageKey: 'testSkipped' })
  })
})

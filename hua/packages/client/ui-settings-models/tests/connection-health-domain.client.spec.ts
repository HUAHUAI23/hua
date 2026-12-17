import { describe, expect, it } from 'vitest'
import type { ConnectionSettingsView } from '@hua/connections/types'
import {
  applyHealthUpdate,
  countEnabledByokConnections,
  formatHealthScore,
  formatLatencyMs,
  healthLocaleKey,
  toConnectionTestErrorState,
  toConnectionTestState,
} from '../src/client/connection-health-domain.ts'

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

  it('converts host test results and unexpected errors into UI test states', () => {
    expect(toConnectionTestState({
      ok: true,
      latencyMs: 84,
      status: 200,
      message: '连接成功，已获取模型列表',
    })).toEqual({
      status: 'success',
      latencyMs: 84,
      httpStatus: 200,
      message: '连接成功，已获取模型列表',
    })

    expect(toConnectionTestState({
      ok: false,
      latencyMs: 210,
      status: 401,
      message: 'HTTP 401，认证失败，请检查 API 密钥及权限',
    })).toEqual({
      status: 'error',
      latencyMs: 210,
      httpStatus: 401,
      message: 'HTTP 401，认证失败，请检查 API 密钥及权限',
    })

    expect(toConnectionTestErrorState(new Error('gateway disconnected'))).toEqual({
      status: 'error',
      message: 'gateway disconnected',
    })
    expect(toConnectionTestErrorState(new Error('   '))).toEqual({
      status: 'error',
      fallbackKey: 'errorTestGeneric',
    })
    expect(toConnectionTestErrorState('unexpected')).toEqual({
      status: 'error',
      fallbackKey: 'errorTestGeneric',
    })
  })
})

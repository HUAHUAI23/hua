/** Pure domain helpers for capability sources, connection health state, and connectivity probes. */

import type {
  ConnectionHealth,
  ConnectionHealthUpdate,
  ConnectionKind,
  ConnectionSettingsView,
  ConnectionTestOutcome,
  ConnectionTestResult,
} from '@hua/connections/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'

/** Mutually exclusive routing source for each generation/LLM capability (ADR-0006). */
export type CapabilitySource = 'byok' | 'cloud'

/** Selected source per capability kind. */
export type CapabilitySourceMap = Readonly<Record<ConnectionKind, CapabilitySource>>

/** Default capability source selection matching Host defaults when no override is persisted. */
export const DEFAULT_CAPABILITY_SOURCES: CapabilitySourceMap = {
  llm: 'byok',
  image: 'byok',
  video: 'byok',
  audio: 'byok',
}

/** UI state of a connection test. */
export type ConnectionTestState =
  | { readonly status: 'testing' }
  | {
    /** `info` means nothing is wrong, but the key was not checked. */
    readonly status: 'success' | 'info' | 'error'
    readonly messageKey: ModelsSettingsLocaleKey
    readonly latencyMs?: number
  }

/**
 * Return the localized label key for a connection health / circuit-breaker state.
 * @param health - Current connection health state.
 * @returns Locale key for the health badge.
 */
export function healthLocaleKey(health: ConnectionHealth): ModelsSettingsLocaleKey {
  switch (health) {
    case 'healthy': return 'healthHealthy'
    case 'degraded': return 'healthDegraded'
    case 'open': return 'healthOpen'
    case 'half_open': return 'healthHalfOpen'
  }
}

/**
 * Format a normalized `[0, 1]` connection health score as a percentage string.
 * @param score - Connection health score.
 * @returns Clamped integer percentage such as `100%`.
 */
export function formatHealthScore(score: number): string {
  const clamped = Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : 0
  return `${Math.round(clamped * 100)}%`
}

/**
 * Format probe latency in milliseconds for display.
 * @param latencyMs - Elapsed milliseconds from `connections.test`.
 * @returns Rounded non-negative latency label such as `142 ms`.
 */
export function formatLatencyMs(latencyMs: number): string {
  const safe = Number.isFinite(latencyMs) ? Math.max(0, Math.round(latencyMs)) : 0
  return `${safe} ms`
}

/**
 * Count enabled BYOK connections for a single capability kind.
 * @param connections - Saved connection views.
 * @param kind - Capability kind to inspect.
 * @returns Number of enabled BYOK connections covering that capability.
 */
export function countEnabledByokConnections(
  connections: readonly ConnectionSettingsView[],
  kind: ConnectionKind,
): number {
  let count = 0
  for (const connection of connections) {
    if (connection.kind === kind && connection.source === 'byok' && connection.enabled) {
      count += 1
    }
  }
  return count
}

/**
 * Apply a live `hua/generation/connection-health` update to the connection list.
 * @param connections - Current connection views.
 * @param update - Health transition emitted by the Host.
 * @returns Updated connection array, or the original reference when no matching connection changed.
 */
export function applyHealthUpdate(
  connections: readonly ConnectionSettingsView[],
  update: ConnectionHealthUpdate,
): readonly ConnectionSettingsView[] {
  const index = connections.findIndex(item => item.id === update.connectionId)
  const existing = index === -1 ? undefined : connections[index]
  if (!existing || existing.health === update.state) return connections
  return connections.map((item, idx) => (idx === index ? { ...item, health: update.state } : item))
}

function testMessage(outcome: ConnectionTestOutcome): Pick<Extract<ConnectionTestState, { messageKey: unknown }>, 'status' | 'messageKey'> {
  switch (outcome) {
    case 'ok': return { status: 'success', messageKey: 'testOk' }
    case 'unverified': return { status: 'info', messageKey: 'testUnverified' }
    case 'skipped': return { status: 'info', messageKey: 'testSkipped' }
    case 'unsupported': return { status: 'info', messageKey: 'testUnsupported' }
    case 'auth': return { status: 'error', messageKey: 'testAuth' }
    case 'keychain': return { status: 'error', messageKey: 'testKeychain' }
    case 'quota': return { status: 'error', messageKey: 'testQuota' }
    case 'rate_limited': return { status: 'error', messageKey: 'testRateLimited' }
    case 'unreachable': return { status: 'error', messageKey: 'testUnreachable' }
    case 'endpoint': return { status: 'error', messageKey: 'testEndpoint' }
    case 'unavailable': return { status: 'error', messageKey: 'testUnavailable' }
    case 'cancelled': return { status: 'error', messageKey: 'testCancelled' }
  }
}

/**
 * Convert a Host `ConnectionTestResult` into a UI {@link ConnectionTestState}.
 * @param result - Result returned by `connections.test(id)`.
 * @returns State with one sentence for the outcome and the elapsed time when a request was sent.
 */
export function toConnectionTestState(result: ConnectionTestResult): ConnectionTestState {
  return {
    ...testMessage(result.outcome),
    ...(result.status === undefined ? {} : { latencyMs: result.latencyMs }),
  }
}

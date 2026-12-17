/** Pure domain helpers for capability sources, connection health state, and connectivity probes. */

import type {
  ConnectionHealth,
  ConnectionHealthUpdate,
  ConnectionKind,
  ConnectionSettingsView,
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

/** Per-connection UI state for manual `connections.test(id)` probes. */
export type ConnectionTestState =
  | { readonly status: 'testing' }
  | {
    readonly status: 'success'
    readonly latencyMs: number
    readonly message: string
    readonly httpStatus?: number
  }
  | {
    readonly status: 'error'
    readonly latencyMs?: number
    readonly message?: string
    readonly httpStatus?: number
    readonly fallbackKey?: ModelsSettingsLocaleKey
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

/**
 * Convert a Host `ConnectionTestResult` into a UI {@link ConnectionTestState}.
 * @param result - Result returned by `connections.test(id)`.
 * @returns Success or actionable error state preserving latency and HTTP status.
 */
export function toConnectionTestState(result: ConnectionTestResult): ConnectionTestState {
  if (result.ok) {
    return {
      status: 'success',
      latencyMs: result.latencyMs,
      message: result.message,
      ...(result.status === undefined ? {} : { httpStatus: result.status }),
    }
  }
  return {
    status: 'error',
    latencyMs: result.latencyMs,
    message: result.message,
    ...(result.status === undefined ? {} : { httpStatus: result.status }),
  }
}

/**
 * Convert an unexpected RPC exception from `connections.test(id)` into a UI {@link ConnectionTestState}.
 * @param error - Caught error value.
 * @returns Error state with a localized fallback key when no message is available.
 */
export function toConnectionTestErrorState(error: unknown): ConnectionTestState {
  const message = error instanceof Error ? error.message.trim() : ''
  if (message) {
    return { status: 'error', message }
  }
  return { status: 'error', fallbackKey: 'errorTestGeneric' }
}

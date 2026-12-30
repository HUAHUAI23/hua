/** Pure domain helpers for capability sources, connection health state, and connectivity probes. */

import type {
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
    readonly diagnostic?: string
    /** Vendor directory at the start of a probe that reported no support. */
    readonly vendorRevision?: number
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
  if (!existing) return connections
  const models = existing.source === 'cloud' ? update.cloudModels : undefined
  if (!models && existing.health === update.state) return connections
  return connections.map((item, idx) => idx === index
    ? { ...item, health: update.state, ...(models && { models }) }
    : item)
}

/** Map a connection diagnostic to the corresponding localized feedback. */
export function testMessage(outcome: ConnectionTestOutcome): Pick<Extract<ConnectionTestState, { messageKey: unknown }>, 'status' | 'messageKey'> {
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
 * @returns State with one sentence for the outcome.
 */
export function toConnectionTestState(result: ConnectionTestResult): ConnectionTestState {
  const message = testMessage(result.outcome)
  if (message.status !== 'error' || !result.path) return message
  return { ...message, diagnostic: result.status ? `${result.path} · HTTP ${result.status}` : result.path }
}

/** Pure rules of the connection list: each row's status, its share of requests, and what may be removed. */

import { isModelRelay } from './connection-dialog-domain.ts'
import type { ConnectionKind, ConnectionSettingsView, ConnectionVendorView } from '@hua/connections/types'
import { countEnabledByokConnections, type CapabilitySourceMap, type ConnectionTestState } from './connection-health-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'

/** Order in which uses are listed, following mina with audio last. */
export const PURPOSE_ORDER: readonly ConnectionKind[] = ['image', 'video', 'llm', 'audio']

/** What a row says about its connection: a short status and, when needed, one sentence below. */
export interface ConnectionRowStatus {
  readonly labelKey: ModelsSettingsLocaleKey
  readonly tone: 'muted' | 'success' | 'error'
  readonly detailKey?: ModelsSettingsLocaleKey
}

/**
 * Whether the plugin that registered a connection's vendor is turned off or uninstalled.
 * The saved connection and key stay, and the only useful action is deleting them.
 * @param connection - Saved connection view.
 * @param vendors - Vendor list from `connections.vendors`.
 * @returns True when no registered vendor can serve the connection.
 */
export function pluginUnavailable(connection: ConnectionSettingsView, vendors: readonly ConnectionVendorView[]): boolean {
  return connection.pluginVendor === true && !vendors.some(item => item.id === connection.vendor
    && item.offers.some(offer => offer.kind === 'image' || offer.kind === 'video'))
}

/**
 * Describe the latest test of one connection. A connection that was not tested is never reported as working.
 * @param connection - Saved connection view.
 * @param test - Latest test in this application run, if any.
 * @returns Status label, tone, and the explanation of a result that is not a success.
 */
export function connectionRowStatus(connection: ConnectionSettingsView, test: ConnectionTestState | undefined): ConnectionRowStatus {
  if (test === undefined) {
    return connection.credentialConfigured
      ? { labelKey: 'statusUntested', tone: 'muted' }
      : { labelKey: 'credentialMissing', tone: 'error' }
  }
  switch (test.status) {
    case 'testing': return { labelKey: 'actionTesting', tone: 'muted' }
    case 'success': return { labelKey: 'statusVerified', tone: 'success' }
    case 'info': return { labelKey: 'statusUnchecked', tone: 'muted', detailKey: test.messageKey }
    case 'error': return { labelKey: 'statusTestFailed', tone: 'error', detailKey: test.messageKey }
  }
}

/**
 * Sentence about recent failed requests of a connection, independent of its last test.
 * @param connection - Saved connection view.
 * @returns Locale key, or undefined while requests succeed or the connection is disabled.
 */
export function healthNoticeKey(connection: ConnectionSettingsView): ModelsSettingsLocaleKey | undefined {
  if (!connection.enabled) return undefined
  switch (connection.health) {
    case 'healthy': return undefined
    case 'degraded': return 'healthRecentFailure'
    case 'open':
    case 'half_open': return 'healthPaused'
  }
}

/**
 * Integer percentages that add up to 100 (largest remainder).
 * @param weights - Routing weights; non-positive weights get nothing.
 * @returns One percentage per weight, all zero when no weight is positive.
 */
export function sharePercents(weights: readonly number[]): number[] {
  const total = weights.reduce((sum, weight) => sum + Math.max(0, weight), 0)
  if (!total) return weights.map(() => 0)
  const exact = weights.map(weight => Math.max(0, weight) / total * 100)
  const shares = exact.map(Math.floor)
  let remainder = 100 - shares.reduce((sum, value) => sum + value, 0)
  const order = exact.map((value, index) => ({ index, fraction: value % 1 })).sort((left, right) => right.fraction - left.fraction)
  for (const { index } of order) {
    if (remainder <= 0) break
    shares[index] = (shares[index] ?? 0) + 1
    remainder -= 1
  }
  return shares
}

/**
 * Chat and audio use one weight per connection. Image and video percentages vary by model.
 * @param connections - Saved connection views that can take requests.
 * @param sources - Selected source per use.
 * @returns Percentage by connection ID; other connections are absent.
 */
export function connectionShares(
  connections: readonly ConnectionSettingsView[],
  sources: CapabilitySourceMap,
): ReadonlyMap<string, number> {
  const shares = new Map<string, number>()
  for (const kind of PURPOSE_ORDER) {
    if (kind === 'image' || kind === 'video' || sources[kind] !== 'byok') continue
    const pool = connections.filter(item => item.kind === kind && item.source === 'byok' && item.enabled)
    sharePercents(pool.map(item => item.weight)).forEach((share, index) => {
      const id = pool[index]?.id
      if (id !== undefined) shares.set(id, share)
    })
  }
  return shares
}

/**
 * Uses the platform AI can serve now.
 * @param connections - Every connection the Host lists, including its read-only cloud ones.
 * @returns Kinds with an enabled cloud connection and at least one listed model.
 */
export function cloudKinds(connections: readonly ConnectionSettingsView[]): ReadonlySet<ConnectionKind> {
  return new Set(connections.filter(item => item.source === 'cloud' && item.enabled && item.models.length > 0).map(item => item.kind))
}

/**
 * Whether deleting a connection would leave a use with nothing although it could switch to the platform AI first.
 * Without the platform AI there is nothing to switch to, so deleting stays possible.
 * @param target - Connection to delete.
 * @param connections - Every listed connection.
 * @param sources - Selected source per use.
 * @returns True when the deletion should be refused.
 */
export function isLastInUse(
  target: ConnectionSettingsView,
  connections: readonly ConnectionSettingsView[],
  sources: CapabilitySourceMap,
): boolean {
  return target.enabled && sources[target.kind] === 'byok' && cloudKinds(connections).has(target.kind)
    && countEnabledByokConnections(connections, target.kind) === 1
}

/**
 * Provider and channel of a connection, the two things that tell connections of one use apart.
 * @param connection - Saved connection view.
 * @param vendors - Vendor list from `connections.vendors`.
 * @param channelNames - Localized channel names.
 * @returns Vendor name and channel, without the parts that are unknown.
 */
export function providerLine(
  connection: ConnectionSettingsView,
  vendors: readonly ConnectionVendorView[],
  channelNames: Readonly<Record<NonNullable<ConnectionSettingsView['channel']>, string>>,
): string {
  const provider = vendors.find(item => item.id === connection.vendor)
  const vendor = provider?.name
  const channel = isModelRelay(provider, connection.kind) ? channelNames.relay : connection.channel === undefined ? undefined : channelNames[connection.channel]
  return [vendor, channel].filter(Boolean).join(' · ')
}

/**
 * Shorten the Host's key mask to its last four characters, which is what tells keys apart in a row.
 * @param masked - Mask from the credential provider; a short key is masked entirely.
 * @returns Four dots, followed by the last four characters when the mask reveals them.
 */
export function keyTail(masked: string): string {
  return `••••${/[^•]{4}$/u.exec(masked)?.[0] ?? ''}`
}

/**
 * Health and rotation identities. Platform channels and account connections share one health
 * table and one rotation, so their ids are namespaced here, once.
 */
import type { ChannelHealthView } from '@mina/contracts/schemas/ai-routing'
import type { ChannelHealthSnapshot } from './channel-health'

export const platformRouteId = (channelId: string): string => `p:${channelId}`
export const accountRouteId = (credentialId: string): string => `u:${credentialId}`

/** Rotation key: one SWRR cycle per pool and model. */
export const platformRotationKey = (provider: string, model: string): string => `p:${provider}:${model}`
export const accountRotationKey = (accountId: string, capability: string, model: string): string => `u:${accountId}:${capability}:${model}`

/**
 * The cycle for a request only some of the pool can carry (a relay without reference audio, say).
 * Rotation restarts whenever its members change, so alternating requests that narrow the pool
 * differently would keep resetting one shared cycle and always pick the first channel; each
 * narrowed membership keeps a cycle of its own instead.
 */
export const narrowedRotationKey = (key: string, memberIds: readonly string[]): string => `${key}|${[...memberIds].sort().join(',')}`

export const healthView = (snapshot: ChannelHealthSnapshot): ChannelHealthView => ({
  state: snapshot.state,
  failures: snapshot.failures,
  ...(snapshot.until ? { until: new Date(snapshot.until).toISOString() } : {}),
  ...(snapshot.fault ? { fault: snapshot.fault } : {}),
})

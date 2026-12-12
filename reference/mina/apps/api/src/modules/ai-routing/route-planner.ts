/**
 * Orders the channels one request will try. The first is the weighted pick; the remaining
 * weighted channels follow by weight, then the standby channels (weight 0) in their configured
 * order, then the channels still cooling down, soonest first. A cooling channel is tried last
 * rather than dropped: when every channel just failed, trying again beats failing unasked.
 */
import type { ChannelHealthReader } from './channel-health'
import type { WeightedRotation } from './weighted-rotation'

export interface RouteCandidate {
  /** Identity for rotation and health; unique within the pool, stable across requests. */
  readonly id: string
  readonly weight: number
}

export interface RoutePlannerDeps {
  rotation: WeightedRotation
  health: ChannelHealthReader
}

export const orderChannels = <T extends RouteCandidate>(
  key: string,
  candidates: readonly T[],
  deps: RoutePlannerDeps,
): T[] => {
  const available: T[] = [], cooling: { candidate: T; until: number }[] = []
  for (const candidate of candidates) {
    const until = deps.health.availableAt(candidate.id)
    if (until) cooling.push({ candidate, until })
    else available.push(candidate)
  }
  const weighted = available.filter(candidate => candidate.weight > 0)
  const standby = available.filter(candidate => candidate.weight <= 0)
  const firstId = deps.rotation.pick(key, weighted)
  const first = weighted.find(candidate => candidate.id === firstId)
  // Stable sort: equal weights keep their configured order.
  const rest = weighted.filter(candidate => candidate !== first).sort((a, b) => b.weight - a.weight)
  return [
    ...(first ? [first] : []),
    ...rest,
    ...standby,
    ...cooling.sort((a, b) => a.until - b.until).map(entry => entry.candidate),
  ]
}

/** Shares of traffic as percentages, for display: standby channels show 0. */
export const trafficShares = (weights: readonly number[]): number[] => {
  const total = weights.reduce((sum, weight) => sum + Math.max(0, weight), 0)
  return weights.map(weight => total > 0 ? Math.max(0, weight) / total * 100 : 0)
}

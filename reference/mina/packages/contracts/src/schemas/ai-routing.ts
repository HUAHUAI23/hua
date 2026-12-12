/** Shared vocabulary of AI channel pools: weights, live health and recent traffic of one channel. */
import { z } from 'zod'

/** Relative share of traffic. 0 is standby: used only when no weighted channel is available. */
export const ROUTE_WEIGHT_MAX = 1000
export const DEFAULT_ROUTE_WEIGHT = 100
export const RouteWeightSchema = z.number().int().min(0).max(ROUTE_WEIGHT_MAX)

export const ChannelFaultSchema = z.enum(['auth', 'quota', 'not_found', 'endpoint', 'rate_limited', 'unavailable'])

/** What the router currently thinks of a channel. `cooling` channels are tried last until `until`. */
export const ChannelHealthViewSchema = z.object({
  state: z.enum(['healthy', 'cooling']),
  failures: z.number().int().nonnegative(),
  until: z.string().datetime().optional(),
  fault: ChannelFaultSchema.optional(),
})

export const ChannelTrafficSchema = z.object({
  success: z.number().int().nonnegative(),
  failure: z.number().int().nonnegative(),
})

/**
 * A channel a call left behind: the upstream's answer, reduced to what is safe to keep. Without it
 * a call that failed over shows only its last channel's error.
 */
export const ModelCallSkippedRouteSchema = z.object({
  channel: z.string().min(1).max(200),
  httpStatus: z.number().int().min(100).max(599).optional(),
  /** Our classification (`AI_PROVIDER_QUOTA_EXHAUSTED`, ...) or the error's own code. */
  code: z.string().max(80).optional(),
  /** The upstream's own error identifier, never its message. */
  providerCode: z.string().max(64).optional(),
})

/** Which channel served a model call, and how many channels were skipped on the way. */
export const ModelCallRouteSchema = z.object({
  channel: z.string().min(1).max(200),
  failovers: z.number().int().nonnegative(),
  skipped: z.array(ModelCallSkippedRouteSchema).max(16).optional(),
})

export type ChannelFault = z.infer<typeof ChannelFaultSchema>
export type ChannelHealthView = z.infer<typeof ChannelHealthViewSchema>
export type ChannelTraffic = z.infer<typeof ChannelTrafficSchema>
export type ModelCallRoute = z.infer<typeof ModelCallRouteSchema>
export type ModelCallSkippedRoute = z.infer<typeof ModelCallSkippedRouteSchema>

/**
 * The process-wide routing state shared by media tasks and language models: one rotation, one
 * health table, one traffic counter. Built once at startup; Redis only widens what it shares.
 */
import { ChannelHealth } from './channel-health'
import { ModelCapabilityRegistry } from './model-capabilities'
import type { PlatformChannelStatusRecorder } from './platform-channels.service'
import type { RouteTelemetry } from './route-telemetry'
import { WeightedRotation } from './weighted-rotation'

export interface RoutingRuntime {
  rotation: WeightedRotation
  health: Pick<ChannelHealth, 'availableAt' | 'reportFailure' | 'reportSuccess'>
  telemetry?: RouteTelemetry
  platformStatus?: Pick<PlatformChannelStatusRecorder, 'success' | 'failure'>
  /** What each route's upstream proved about its models; memory-only when absent from the store. */
  capabilities?: ModelCapabilityRegistry
}

/** A private runtime for code paths built without the application's (tests, scripts). */
export const standaloneRoutingRuntime = (): RoutingRuntime => ({ rotation: new WeightedRotation(), health: new ChannelHealth(), capabilities: new ModelCapabilityRegistry() })

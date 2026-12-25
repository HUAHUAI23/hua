import type { HttpTransport, ProviderOutput } from '@hua/provider-callers'
import type { CloudDatabase } from '../../../api/src/db/client.ts'
import type { GatewayHandlers } from '../app.ts'
import type { GatewayReservations } from '../billing/reserve.ts'
import type { GatewaySettlements } from '../billing/settle.ts'
import type { ChannelSelector } from '../channels/selection.ts'
import type { GatewayCloudApi } from '../contracts/cloud-api.ts'
import type { MediaTask } from '../contracts/http.ts'
import type { WorkLease } from '../db/leases.ts'
import type { prepareSeedream } from './image-caller.ts'
import type { GatewayMediaInputs } from './inputs.ts'
import { GatewayMediaTasks } from './tasks.ts'

export interface ImageTaskServices {
  readonly db: CloudDatabase
  readonly ledger: Pick<GatewayCloudApi<never>, 'lookup'>
  readonly inputs: Pick<GatewayMediaInputs, 'verify'>
  readonly reservations: Pick<GatewayReservations, 'acceptMedia'>
  readonly settlements: Pick<GatewaySettlements, 'release' | 'releaseUnsent'>
  readonly selector: Pick<ChannelSelector, 'submit'>
  readonly prepare: typeof prepareSeedream
  readonly transport: HttpTransport
  /** Same term as the channel selection policy. */
  readonly leaseMs: number
  readonly timeoutMs: number
  readonly pollMs: number
  /** Transfer under the live lease. Only delivery can settle and publish verified outputs. */
  readonly transfer: (lease: WorkLease, outputs: readonly ProviderOutput[]) => Promise<void>
  readonly delivered: (id: string) => Promise<MediaTask['outputs']>
}

/** Image-only task handler built on {@link GatewayMediaTasks}. */
export class GatewayImageTasks {
  readonly findMediaTaskByKey: GatewayHandlers['findMediaTaskByKey']
  readonly submitMediaTask: GatewayHandlers['submitMediaTask']

  constructor(services: ImageTaskServices) {
    const { prepare, ...shared } = services
    const tasks = new GatewayMediaTasks({
      ...shared,
      image: prepare,
      get timeoutMs() { return services.timeoutMs },
    })
    this.findMediaTaskByKey = tasks.findMediaTaskByKey
    this.submitMediaTask = tasks.submitMediaTask
  }
}

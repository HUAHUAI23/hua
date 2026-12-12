/**
 * Seedance through 蘑菇云. The relay offers the official models with the official abilities and
 * request body; only where it is reached and what it calls the models differ:
 *
 * - tasks go to its own video task API: `POST /v1/videos/generations`, then
 *   `GET /v1/videos/generations/{id}`;
 * - it knows the models by its own names, which omit the platform's dated model suffix (no
 *   Seedance 1.5 Pro);
 * - it may report a task's duration as text, or only as billed seconds.
 *
 * Everything else is Ark's caller as is, so the platform's model ids, parameters and billing stay
 * the official ones.
 */
import {
  VOLCENGINE_SEEDANCE_2_0_MINI_MODEL,
  VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL,
  VOLCENGINE_SEEDANCE_2_5_MODEL,
} from '@mina/contracts/modules/tasks/video-model-params'

import type { ParsedTask } from '../../models/model-spec'
import type { ProviderPollResult, ProviderStartResult, TaskProviderControl } from '../../providers/provider'
import { clientOptions } from '../connection'
import type { CallerClients, ModelCaller, ProviderCallContext, UpstreamConnection } from '../model-caller'
import { VolcengineProviderClient, type VolcengineVideoTaskResponse } from '../volcengine-ark/client'
import { ArkSeedanceCaller } from '../volcengine-ark/seedance.caller'
import { ArkSeedance25Caller } from '../volcengine-ark/seedance-25.caller'

type VideoClient = Pick<VolcengineProviderClient, 'createVideoTask' | 'getVideoTask'>

/** Platform model → the name 蘑菇云 knows it by. */
export const MOGU_SEEDANCE_MODELS: Readonly<Record<string, string>> = {
  'doubao-seedance-2-0-260128': 'doubao-seedance-2-0',
  'doubao-seedance-2-0-fast-260128': 'doubao-seedance-2-0-fast',
  [VOLCENGINE_SEEDANCE_2_0_MINI_MODEL]: 'doubao-seedance-2-0-mini',
  [VOLCENGINE_SEEDANCE_2_5_MODEL]: 'doubao-seedance-2-5',
  [VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL]: 'doubao-seedance-2-5-flash',
}

/** The task as the relay reports it: Ark's fields, with a duration that may come as text. */
type MoguVideoTask = Omit<VolcengineVideoTaskResponse, 'duration' | 'usage'> & {
  duration?: number | string
  usage?: VolcengineVideoTaskResponse['usage'] & { billable_output_seconds?: number | string }
}

const positiveSeconds = (value: unknown): number | undefined => {
  const seconds = typeof value === 'string' ? Number(value) : value
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
}

/** A client on 蘑菇云's paths whose task reads like Ark's: the duration as a number of seconds. */
export const moguVideoClient = (client: VideoClient): VideoClient => ({
  createVideoTask: (model, body, signal) => client.createVideoTask(model, body, signal),
  getVideoTask: async (taskId, model, signal) => {
    const { duration: reported, ...task } = await client.getVideoTask(taskId, model, signal) as MoguVideoTask
    const duration = positiveSeconds(reported) ?? positiveSeconds(task.usage?.billable_output_seconds)
    return { ...task, ...(duration ? { duration } : {}) } as VolcengineVideoTaskResponse
  },
})

export class MoguSeedanceCaller implements ModelCaller {
  readonly format = 'mogu-volcengine' as const
  readonly key: { kind: 'video_generation'; provider: 'volcengine'; model: string }
  private readonly official: ModelCaller

  constructor(model: string, clients: CallerClients<VideoClient> = {}) {
    if (!MOGU_SEEDANCE_MODELS[model]) throw new Error(`蘑菇云 has no name for ${model}.`)
    this.key = { kind: 'video_generation', provider: 'volcengine', model }
    const relay: CallerClients<VideoClient> = {
      forConnection: (connection) => moguVideoClient(clients.forConnection?.(connection)
        ?? new VolcengineProviderClient({ ...clientOptions(connection), format: 'mogu-volcengine' })),
      fallback: moguVideoClient(clients.fallback ?? new VolcengineProviderClient({ format: 'mogu-volcengine' })),
    }
    this.official = model === VOLCENGINE_SEEDANCE_2_5_MODEL || model === VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL
      ? new ArkSeedance25Caller(model, relay)
      : new ArkSeedanceCaller(model, relay)
  }

  start(task: ParsedTask<Record<string, unknown>>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderStartResult> {
    return this.official.start(task, this.named(context), control)
  }

  poll(task: ParsedTask<Record<string, unknown>>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderPollResult> {
    return this.official.poll!(task, this.named(context), control)
  }

  /** The relay's name for the model, unless the connection names it otherwise. */
  private named(context: ProviderCallContext | undefined): ProviderCallContext | undefined {
    if (!context?.connection) return context
    const connection: UpstreamConnection = {
      ...context.connection,
      modelAliases: { [this.key.model]: MOGU_SEEDANCE_MODELS[this.key.model]!, ...context.connection.modelAliases },
    }
    return { ...context, connection }
  }
}

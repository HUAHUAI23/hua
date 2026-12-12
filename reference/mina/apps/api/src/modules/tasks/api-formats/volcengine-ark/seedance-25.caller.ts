/** Seedance 2.5 over the Ark content-generation task API, billed by the seconds actually produced. */
import {
  VOLCENGINE_SEEDANCE_2_5_MODEL,
  type VolcengineSeedance25FlashParams,
  type VolcengineSeedance25Params,
} from '@mina/contracts/modules/tasks/video-model-params'

import { collectMediaInputs } from '../../models/model-spec-base'
import type { ParsedTask } from '../../models/model-spec'
import type { ProviderPollResult, ProviderStartResult, TaskProviderControl } from '../../providers/provider'
import { clientOptions } from '../connection'
import { clientSource, upstreamModel, type CallerClients, type ModelCaller, type ProviderCallContext } from '../model-caller'
import { VolcengineProviderClient, videoTaskFailure } from './client'
import { buildVolcengineSeedanceRequest, volcengineSeedanceOutputFromTask } from './seedance.mapper'

type VideoClient = Pick<VolcengineProviderClient, 'createVideoTask' | 'getVideoTask'>

type Seedance25Params = VolcengineSeedance25Params | VolcengineSeedance25FlashParams

export class ArkSeedance25Caller implements ModelCaller<Seedance25Params> {
  readonly format = 'volcengine-ark' as const
  readonly key: { kind: 'video_generation'; provider: 'volcengine'; model: string }
  private readonly client: (context?: ProviderCallContext) => VideoClient

  constructor(modelOrClients: string | CallerClients<VideoClient> = VOLCENGINE_SEEDANCE_2_5_MODEL, maybeClients: CallerClients<VideoClient> = {}) {
    const model = typeof modelOrClients === 'string' ? modelOrClients : VOLCENGINE_SEEDANCE_2_5_MODEL
    const clients = typeof modelOrClients === 'string' ? maybeClients : modelOrClients
    this.key = { kind: 'video_generation', provider: 'volcengine', model }
    this.client = clientSource<VideoClient>((connection) => new VolcengineProviderClient(clientOptions(connection)), () => new VolcengineProviderClient(), clients)
  }

  async start(task: ParsedTask<Seedance25Params>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderStartResult> {
    const model = upstreamModel(context, task.model)
    const { omniReferenceTaskType, ...params } = task.config.params
    const media = collectMediaInputs(task.config)
    const { id } = await this.client(context).createVideoTask(model, buildVolcengineSeedanceRequest(task.config.prompt, {
      ...params,
      // 联网搜索只适用于纯文本生成；有参考媒体时不要把 tools 透传给上游。
      webSearch: params.webSearch && media.length === 0,
      model, media,
      // 该参数仅用于全模态参考任务，文生视频和首尾帧不发送。
      ...(media.some((input) => input.role.startsWith('reference_')) ? { omniReferenceTaskType } : {}),
    }), control?.signal)
    if (!id?.trim()) return { status: 'failed', code: 'VOLCENGINE_TASK_ID_MISSING', message: `${this.key.model} create response has no task id.` }
    return { status: 'submitted', providerStatus: 'submitted', externalTaskId: id, metadata: { upstreamModel: model } }
  }

  async poll(task: ParsedTask<Seedance25Params>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderPollResult> {
    if (!task.externalTaskId) return { status: 'failed', code: 'VOLCENGINE_TASK_ID_MISSING', message: `${this.key.model} task has no provider task id.` }
    const response = await this.client(context).getVideoTask(task.externalTaskId, upstreamModel(context, task.model), control?.signal)
    const providerStatus = response.status
    if (providerStatus === 'queued' || providerStatus === 'running') return { status: 'pending', providerStatus }
    if (providerStatus === 'cancelled') return { status: 'cancelled', providerStatus }
    const failure = videoTaskFailure(response, this.key.model)
    if (failure) return { ...failure, status: 'failed' }
    if (providerStatus !== 'succeeded' || !response.content?.video_url || typeof response.duration !== 'number' || !Number.isFinite(response.duration) || response.duration <= 0) {
      return { status: 'failed', providerStatus, code: 'VOLCENGINE_SEEDANCE_INVALID_OUTPUT', message: `${this.key.model} response must contain succeeded status, video URL and actual duration.` }
    }
    const output = volcengineSeedanceOutputFromTask(task.id, response)
    const video = output.resources[0]!
    video.metadata = {
      durationSeconds: response.duration, outputFormat: task.config.params.outputFormat,
      ...(response.resolution ? { resolution: response.resolution } : {}),
      ...(response.ratio ? { ratio: response.ratio } : {}),
    }
    return {
      status: 'succeeded', providerStatus, output,
      actualUsage: { metric: 'duration_second', amount: response.duration },
      ...(response.usage ? { metadata: { upstreamUsage: response.usage } } : {}),
    }
  }
}

/** Seedance 1.5 / 2.0 over the Ark content-generation task API: submit, then poll until done. */
import { VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, type VolcengineSeedanceParams } from '@mina/contracts/modules/tasks/video-model-params'

import { collectMediaInputs } from '../../models/model-spec-base'
import type { ParsedTask } from '../../models/model-spec'
import type { ProviderPollResult, ProviderStartResult, TaskProviderControl } from '../../providers/provider'
import { clientOptions } from '../connection'
import { clientSource, upstreamModel, type CallerClients, type ModelCaller, type ProviderCallContext } from '../model-caller'
import { VolcengineProviderClient, videoTaskFailure } from './client'
import { buildVolcengineSeedanceRequest, volcengineSeedanceOutputFromTask } from './seedance.mapper'

type VideoClient = Pick<VolcengineProviderClient, 'createVideoTask' | 'getVideoTask'>

export class ArkSeedanceCaller implements ModelCaller<VolcengineSeedanceParams> {
  readonly format = 'volcengine-ark' as const
  readonly key: { kind: 'video_generation'; provider: 'volcengine'; model: string }
  private readonly client: (context?: ProviderCallContext) => VideoClient

  constructor(model: string, clients: CallerClients<VideoClient> = {}) {
    this.key = { kind: 'video_generation', provider: 'volcengine', model }
    this.client = clientSource<VideoClient>((connection) => new VolcengineProviderClient(clientOptions(connection)), () => new VolcengineProviderClient(), clients)
  }

  async start(task: ParsedTask<VolcengineSeedanceParams>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderStartResult> {
    const model = upstreamModel(context, task.model)
    const params = task.config.params
    const media = collectMediaInputs(task.config)
    const response = await this.client(context).createVideoTask(
      model,
      buildVolcengineSeedanceRequest(task.config.prompt, {
        durationSeconds: params.durationSeconds,
        media: media.map((input) => ({ kind: input.kind, role: input.role, url: input.url })),
        model,
        ratio: params.ratio,
        resolution: params.resolution,
        returnLastFrame: params.returnLastFrame,
        webSearch: params.webSearch && media.length === 0,
        ...(params.cameraFixed !== undefined ? { cameraFixed: params.cameraFixed } : {}),
        ...(params.generateAudio !== undefined ? { generateAudio: params.generateAudio } : {}),
        ...((params as unknown as { watermark?: unknown }).watermark !== undefined && typeof (params as unknown as { watermark?: unknown }).watermark === 'boolean'
          ? { watermark: (params as unknown as { watermark: boolean }).watermark }
          : {}),
        ...(params.serviceTier ? { serviceTier: params.serviceTier } : {}),
      }),
      control?.signal,
    )
    if (!response.id?.trim()) {
      return { status: 'failed', code: 'VOLCENGINE_TASK_ID_MISSING', message: `${this.key.model} create response has no task id.` }
    }
    return {
      externalTaskId: response.id,
      metadata: { upstreamModel: model },
      providerStatus: 'submitted',
      status: 'submitted',
    }
  }

  async poll(task: ParsedTask<VolcengineSeedanceParams>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderPollResult> {
    if (!task.externalTaskId) {
      return { code: 'VOLCENGINE_TASK_ID_MISSING', message: 'Volcengine Seedance task is missing a provider task id.', status: 'failed' }
    }
    const response = await this.client(context).getVideoTask(task.externalTaskId, upstreamModel(context, task.model), control?.signal)
    if (response.status === 'queued' || response.status === 'running') {
      return { providerStatus: response.status, status: 'pending' }
    }
    if (response.status === 'cancelled') {
      return { providerStatus: response.status, status: 'cancelled' }
    }
    const failure = videoTaskFailure(response, task.model === VOLCENGINE_SEEDANCE_2_0_MINI_MODEL ? 'Seedance 2.0 mini' : 'Volcengine Seedance')
    if (failure) return { ...failure, status: 'failed' }
    if (task.model === VOLCENGINE_SEEDANCE_2_0_MINI_MODEL) {
      if (response.status !== 'succeeded' || !response.content?.video_url || typeof response.duration !== 'number' || !Number.isFinite(response.duration) || response.duration <= 0) {
        return { status: 'failed', providerStatus: response.status, code: 'VOLCENGINE_SEEDANCE_INVALID_OUTPUT', message: 'Seedance 2.0 mini response must contain succeeded status, video URL and actual duration.' }
      }
      const output = volcengineSeedanceOutputFromTask(task.id, response)
      output.resources[0]!.metadata = { durationSeconds: response.duration, outputFormat: 'mp4' }
      return {
        status: 'succeeded', providerStatus: response.status, output,
        actualUsage: { metric: 'duration_second', amount: response.duration },
        ...(response.usage ? { metadata: { upstreamUsage: response.usage } } : {}),
      }
    }
    return {
      ...(response.usage?.total_tokens ? { actualUsage: { amount: response.usage.total_tokens, metric: 'token' as const } } : {}),
      output: volcengineSeedanceOutputFromTask(task.id, response),
      providerStatus: response.status,
      status: 'succeeded',
    }
  }
}

/** Veo video models over the GenAI long-running operation API. */
import type { GoogleVeoParams } from '@mina/contracts/modules/tasks/video-model-params'

import type { ParsedTask } from '../../models/model-spec'
import type { ProviderPollResult, ProviderStartResult, TaskProviderControl } from '../../providers/provider'
import { clientOptions } from '../connection'
import { clientSource, upstreamModel, type CallerClients, type ModelCaller, type ProviderCallContext } from '../model-caller'
import { GoogleProviderClient } from './client'
import { inlineImageData } from './inline-image'
import { buildGoogleVeoRequest, googleVeoOutputFromOperation } from './veo.mapper'

type VideoClient = Pick<GoogleProviderClient, 'createVideo' | 'getVideoOperation'>

export class GenAiVeoCaller implements ModelCaller<GoogleVeoParams> {
  readonly format = 'google-genai' as const
  readonly key: { kind: 'video_generation'; provider: 'google'; model: string }
  private readonly client: (context?: ProviderCallContext) => VideoClient

  constructor(model: string, clients: CallerClients<VideoClient> = {}) {
    this.key = { kind: 'video_generation', provider: 'google', model }
    this.client = clientSource<VideoClient>((connection) => new GoogleProviderClient(clientOptions(connection)), () => new GoogleProviderClient(), clients)
  }

  async start(task: ParsedTask<GoogleVeoParams>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderStartResult> {
    const { media, params } = task.config
    const operation = await this.client(context).createVideo(
      upstreamModel(context, task.model),
      buildGoogleVeoRequest({
        aspectRatio: params.aspectRatio,
        durationSeconds: params.durationSeconds,
        ...(media.firstFrame ? { firstFrame: inlineImageData(media.firstFrame, 'Veo') } : {}),
        ...(media.lastFrame ? { lastFrame: inlineImageData(media.lastFrame, 'Veo') } : {}),
        personGeneration: params.personGeneration,
        prompt: task.config.prompt,
        referenceImages: media.referenceImages.map((input) => inlineImageData(input, 'Veo')),
        resolution: params.resolution,
      }),
      control?.signal,
    )
    return {
      externalTaskId: operation.name,
      metadata: { operationName: operation.name },
      providerStatus: operation.done ? 'done' : 'submitted',
      status: 'submitted',
    }
  }

  async poll(task: ParsedTask<GoogleVeoParams>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderPollResult> {
    if (!task.externalTaskId) {
      return { code: 'GOOGLE_OPERATION_MISSING', message: 'Google Veo task is missing an operation name.', status: 'failed' }
    }
    const operation = await this.client(context).getVideoOperation(task.externalTaskId, control?.signal, upstreamModel(context, task.model))
    if (operation.error) {
      return {
        code: operation.error.status ?? String(operation.error.code ?? 'GOOGLE_VIDEO_FAILED'),
        message: operation.error.message ?? 'Google Veo task failed.',
        ...(operation.error.status ? { providerStatus: operation.error.status } : {}),
        status: 'failed',
      }
    }
    if (!operation.done) return { providerStatus: 'running', status: 'pending' }
    return { output: googleVeoOutputFromOperation(task.id, operation), providerStatus: 'succeeded', status: 'succeeded' }
  }
}

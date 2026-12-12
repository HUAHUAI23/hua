/** Gemini image models over the GenAI generateContent API. */
import type { GoogleGeminiImageParams } from '@mina/contracts/modules/tasks/image-model-params'

import type { ParsedTask } from '../../models/model-spec'
import type { ProviderStartResult, TaskProviderControl } from '../../providers/provider'
import { clientOptions } from '../connection'
import { clientSource, upstreamModel, type CallerClients, type ModelCaller, type ProviderCallContext } from '../model-caller'
import { GoogleProviderClient } from './client'
import { buildGoogleGeminiImageRequest, googleGeminiImageOutputFromResponse } from './gemini.mapper'
import { inlineImageData } from './inline-image'

type ImageClient = Pick<GoogleProviderClient, 'generateImage'>

export class GenAiGeminiImageCaller implements ModelCaller<GoogleGeminiImageParams> {
  readonly format = 'google-genai' as const
  readonly key: { kind: 'image_generation'; provider: 'google'; model: string }
  private readonly client: (context?: ProviderCallContext) => ImageClient

  constructor(model: string, clients: CallerClients<ImageClient> = {}) {
    this.key = { kind: 'image_generation', provider: 'google', model }
    this.client = clientSource<ImageClient>((connection) => new GoogleProviderClient(clientOptions(connection)), () => new GoogleProviderClient(), clients)
  }

  async start(task: ParsedTask<GoogleGeminiImageParams>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderStartResult> {
    const params = task.config.params
    const response = await this.client(context).generateImage(
      upstreamModel(context, task.model),
      buildGoogleGeminiImageRequest({
        aspectRatio: params.aspectRatio,
        imageSearch: params.imageSearch,
        imageSize: params.imageSize,
        includeThoughts: params.includeThoughts,
        prompt: task.config.prompt,
        referenceImages: task.config.media.inputImages.map((input) => inlineImageData(input, 'Gemini')),
        ...(params.thinkingLevel ? { thinkingLevel: params.thinkingLevel } : {}),
        webSearch: params.webSearch,
      }),
      control?.signal,
    )
    return {
      ...(response.usageMetadata?.totalTokenCount
        ? { actualUsage: { amount: response.usageMetadata.totalTokenCount, metric: 'token' as const } }
        : {}),
      output: googleGeminiImageOutputFromResponse(task.id, response),
      status: 'succeeded',
    }
  }
}

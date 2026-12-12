/** GPT Image 2.6 over the official OpenAI Images API. */
import type { GptImage26Params } from '@mina/contracts/modules/tasks/image-model-params'

import { HttpsCredentialHttpTransport } from '../../../ai-credentials/credential-http-transport'
import type { ParsedTask } from '../../models/model-spec'
import type { ProviderStartResult, TaskProviderControl } from '../../providers/provider'
import { clientOptions } from '../connection'
import { clientSource, upstreamModel, type CallerClients, type ModelCaller, type ProviderCallContext } from '../model-caller'
import { OpenAiProviderClient } from './client'
import { loadOpenAiInputImages, OpenAiInputImageError, type OpenAiInputImageReader } from './gpt-image.inputs'
import { buildOpenAiGptImage26EditFields, buildOpenAiGptImage26GenerationRequest } from './gpt-image-26.mapper'

import { openAiImageOutputFromResponse } from './gpt-image.mapper'

type ImageClient = Pick<OpenAiProviderClient, 'editImages' | 'generateImages'>
const externalImageReader: OpenAiInputImageReader = { externalTransport: new HttpsCredentialHttpTransport() }

export class OpenAiGptImage26Caller implements ModelCaller<GptImage26Params> {
  readonly format = 'openai-images' as const
  readonly key: { kind: 'image_generation'; provider: 'openai'; model: string }
  private readonly client: (context?: ProviderCallContext) => ImageClient

  constructor(
    model: string,
    clients: CallerClients<ImageClient> = {},
    private readonly inputReader: OpenAiInputImageReader = externalImageReader,
  ) {
    this.key = { kind: 'image_generation', provider: 'openai', model }
    this.client = clientSource<ImageClient>(
      (connection) => new OpenAiProviderClient({ ...clientOptions(connection), modelApiKeys: {} }),
      () => new OpenAiProviderClient(),
      clients,
    )
  }

  async start(task: ParsedTask<GptImage26Params>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderStartResult> {
    const client = this.client(context)
    const model = upstreamModel(context, this.key.model)
    const request = { model, params: task.config.params, prompt: task.config.prompt }
    const inputs = task.config.media.inputImages
    let answer
    if (inputs.length === 0) {
      answer = await client.generateImages(buildOpenAiGptImage26GenerationRequest(request), control?.signal)
    } else {
      let images
      try {
        images = await loadOpenAiInputImages(inputs, this.inputReader, control?.signal)
      } catch (error) {
        if (error instanceof OpenAiInputImageError) return { status: 'failed', code: error.code, message: error.message }
        throw error
      }
      answer = await client.editImages(buildOpenAiGptImage26EditFields(request), images, control?.signal)
    }
    const metadata = {
      upstreamModel: model,
      endpoint: inputs.length === 0 ? 'generations' : 'edits',
      outputFormat: task.config.params.outputFormat,
      quality: task.config.params.quality,
      complexity: task.config.params.complexity,
      ...(answer.requestId ? { providerRequestId: answer.requestId } : {}),
      ...(answer.payload.usage ? { usage: answer.payload.usage } : {}),
      ...(answer.payload.model ? { resolvedModel: answer.payload.model } : {}),
    }
    let output
    try {
      output = openAiImageOutputFromResponse(task.id, answer.payload, task.config.params.outputFormat)
    } catch {
      return { status: 'failed', code: 'OPENAI_IMAGE_NO_OUTPUT', message: 'OpenAI returned no image output.', metadata }
    }
    for (const resource of output.resources) {
      resource.metadata = { ...resource.metadata, complexity: task.config.params.complexity, upstreamModel: model }
    }
    return {
      status: 'succeeded',
      actualUsage: { amount: output.resources.length, metric: 'image' },
      metadata: { ...metadata, requestedImageCount: task.config.params.count, succeededImageCount: output.resources.length },
      output,
    }
  }
}

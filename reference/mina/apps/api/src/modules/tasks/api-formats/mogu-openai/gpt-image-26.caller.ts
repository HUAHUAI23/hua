/** GPT Image 2.6 through 蘑菇云's documented Images API relay. */
import type { GptImage26Params } from '@mina/contracts/modules/tasks/image-model-params'

import { HttpsCredentialHttpTransport } from '../../../ai-credentials/credential-http-transport'
import type { ParsedTask } from '../../models/model-spec'
import { ProviderRequestNotSentError, type ProviderStartResult, type TaskProviderControl } from '../../providers/provider'
import { clientOptions } from '../connection'
import { clientSource, isPersonalCall, upstreamModel, type CallerClients, type ModelCaller, type ProviderCallContext } from '../model-caller'
import { OpenAiProviderClient, type OpenAiGeneratedImage, type OpenAiImageFile, type OpenAiImagesAnswer } from '../openai-images/client'
import { loadOpenAiInputImages, OpenAiInputImageError, type OpenAiInputImageReader } from '../openai-images/gpt-image.inputs'
import { moguImageSize } from './gpt-image.caller'
import { openAiImageOutputFromResponse } from '../openai-images/gpt-image.mapper'

type ImageClient = Pick<OpenAiProviderClient, 'editImages' | 'generateImages'>

const MOGU_GPT_IMAGE_2_6_SIZES = [
  '1024x1024', '1254x1254', '1024x1536', '1536x2048', '1536x1024',
  '2048x1536', '2048x1152', '2048x1360', '2048x2048',
] as const
const MOGU_GPT_IMAGE_2_6_QUALITIES: readonly GptImage26Params['quality'][] = ['auto', 'low', 'medium', 'high']
const externalImageReader: OpenAiInputImageReader = { externalTransport: new HttpsCredentialHttpTransport() }

export class MoguGptImage26Caller implements ModelCaller<GptImage26Params> {
  readonly format = 'mogu-openai' as const
  readonly key: { kind: 'image_generation'; provider: 'openai'; model: string }
  private readonly client: (context?: ProviderCallContext) => ImageClient

  constructor(
    model: string,
    clients: CallerClients<ImageClient> = {},
    private readonly inputReader: OpenAiInputImageReader = externalImageReader,
  ) {
    this.key = { kind: 'image_generation', provider: 'openai', model }
    this.client = clientSource<ImageClient>(
      connection => new OpenAiProviderClient({ ...clientOptions(connection), modelApiKeys: {}, format: 'mogu-openai', multipleImageField: 'image' }),
      () => new OpenAiProviderClient({ format: 'mogu-openai', multipleImageField: 'image' }),
      clients,
    )
  }

  unsupported(task: ParsedTask<GptImage26Params>): string | undefined {
    const params = task.config.params
    if (!MOGU_GPT_IMAGE_2_6_QUALITIES.includes(params.quality)) return `蘑菇云 does not offer quality ${params.quality} for ${task.model}.`
    if (moguImageSize(params.size, MOGU_GPT_IMAGE_2_6_SIZES) === null) return `蘑菇云 does not offer ${params.size} size or one of its shapes for ${task.model}.`
    // Relay docs list the raster sizes/qualities and input_fidelity, but not these OpenAI 2.6 fields.
    if (params.complexity !== 'high') return `蘑菇云 does not document complexity ${params.complexity} for ${task.model}.`
    if (params.background !== 'auto') return `蘑菇云 does not document ${params.background} backgrounds for ${task.model}.`
    if (params.moderation !== 'auto') return `蘑菇云 does not document moderation ${params.moderation} for ${task.model}.`
    if (params.outputFormat !== 'png') return `蘑菇云 does not document ${params.outputFormat} output for ${task.model}.`
    return undefined
  }

  async start(task: ParsedTask<GptImage26Params>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderStartResult> {
    const client = this.client(context)
    const model = upstreamModel(context, this.key.model)
    const params = task.config.params
    const size = moguImageSize(params.size, MOGU_GPT_IMAGE_2_6_SIZES)
    const inputs = task.config.media.inputImages
    let images: OpenAiImageFile[] | undefined
    if (inputs.length) {
      try {
        images = await loadOpenAiInputImages(inputs, this.inputReader, control?.signal)
      } catch (error) {
        if (error instanceof OpenAiInputImageError) return { status: 'failed', code: error.code, message: error.message }
        throw error
      }
    }

    const send = (): Promise<OpenAiImagesAnswer> => {
      const fields = {
        model,
        prompt: task.config.prompt,
        n: 1,
        ...(size ? { size } : {}),
        quality: params.quality,
        response_format: 'url',
        ...(images ? { input_fidelity: 'high' } : {}),
      }
      return images
        ? client.editImages(Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, String(value)])) as Record<string, string> & { model: string; n: string }, images, control?.signal)
        : client.generateImages(fields, control?.signal)
    }

    const answers: OpenAiImagesAnswer[] = []
    const failures: { attempt: number; message: string }[] = []
    for (let attempt = 0; attempt < params.count; attempt += 1) {
      if (control?.signal?.aborted) {
        if (answers.length) break
        control.signal.throwIfAborted()
      }
      try {
        answers.push(await send())
      } catch (error) {
        // Before any accepted output this attempt may still move to another channel; after that,
        // keep the partial result and bill only the images actually returned.
        if (!answers.length || error instanceof ProviderRequestNotSentError) throw error
        if (control?.signal?.aborted) break
        failures.push({ attempt, message: isPersonalCall(context) ? 'The user-configured AI provider request failed.' : error instanceof Error ? error.message : 'The 蘑菇云 request failed.' })
      }
    }

    const first = answers[0]?.payload
    const data: OpenAiGeneratedImage[] = answers.flatMap(answer => answer.payload.data ?? [])
    const metadata = {
      upstreamModel: model,
      endpoint: images ? 'edits' : 'generations',
      outputFormat: params.outputFormat,
      quality: params.quality,
      complexity: params.complexity,
      requestedImageCount: params.count,
      ...(size !== params.size ? { requestedSize: params.size, sentSize: size ?? 'relay default' } : {}),
      ...(answers[0]?.requestId ? { providerRequestId: answers[0].requestId } : {}),
      ...(failures.length ? { partialFailures: failures } : {}),
    }
    let output
    try {
      // The relay documents URL results; the mapper also accepts b64_json from compatible responses.
      output = openAiImageOutputFromResponse(task.id, { ...first, data }, params.outputFormat)
    } catch {
      return { status: 'failed', code: 'OPENAI_IMAGE_NO_OUTPUT', message: '蘑菇云 returned no image output.', metadata }
    }
    for (const resource of output.resources) resource.metadata = { ...resource.metadata, complexity: params.complexity, upstreamModel: model }
    return {
      status: 'succeeded',
      actualUsage: { amount: output.resources.length, metric: 'image' },
      metadata: { ...metadata, succeededImageCount: output.resources.length },
      output,
    }
  }
}

/**
 * GPT Image through 蘑菇云. The relay copies OpenAI's Images API — same paths, JSON generations,
 * multipart edits — for GPT Image 2.5, and differs where
 * it matters to a task:
 *
 * - it answers with hosted URLs rather than base64;
 * - it takes a fixed list of sizes; a size it lacks goes out as its nearest size of the same shape,
 *   and one with no such size is not sent at all;
 * - GPT Image 2.5 returns one image per request, so a task asking for several sends that many
 *   requests, and documents only quality, not background, moderation or output format;
 * - several edit inputs are repeated `image` fields.
 *
 * What the relay cannot honour is reported by `unsupported`, so the router sends that task to
 * another connection instead of letting the relay quietly produce something else.
 */
import {
  type OpenAiImageParams,
} from '@mina/contracts/modules/tasks/image-model-params'

import { HttpsCredentialHttpTransport } from '../../../ai-credentials/credential-http-transport'
import type { ParsedTask } from '../../models/model-spec'
import { ProviderRequestNotSentError, type ProviderStartResult, type TaskProviderControl } from '../../providers/provider'
import { clientOptions } from '../connection'
import { clientSource, isPersonalCall, upstreamModel, type CallerClients, type ModelCaller, type ProviderCallContext } from '../model-caller'
import { OpenAiProviderClient, type OpenAiGeneratedImage, type OpenAiImageFile, type OpenAiImagesAnswer } from '../openai-images/client'
import { loadOpenAiInputImages, OpenAiInputImageError, type OpenAiInputImageReader } from '../openai-images/gpt-image.inputs'
import { openAiImageOutputFromResponse } from '../openai-images/gpt-image.mapper'

type ImageClient = Pick<OpenAiProviderClient, 'editImages' | 'generateImages'>

interface MoguGptImageProfile {
  /** The sizes the relay accepts, `auto` included when it is one of them. */
  sizes: readonly string[]
  qualities: readonly OpenAiImageParams['quality'][]
}

const GPT_IMAGE_2_5: MoguGptImageProfile = {
  sizes: ['1024x1024', '1254x1254', '1024x1536', '1536x2048', '1536x1024', '2048x1536', '2048x1152', '2048x1360', '2048x2048'],
  qualities: ['auto', 'low', 'medium', 'high'],
}

const pixels = (size: string): [number, number] | undefined => {
  const match = /^(\d+)x(\d+)$/.exec(size)
  return match ? [Number(match[1]), Number(match[2])] : undefined
}

/**
 * The size sent for a requested one: itself when the relay has it, else the relay's size of the
 * same shape closest in pixels; `null` when the relay has no such shape. `undefined` sends none,
 * leaving the relay's default, which is what `auto` means on a relay without `auto`.
 */
export const moguImageSize = (requested: string, sizes: readonly string[]): string | null | undefined => {
  if (sizes.includes(requested)) return requested
  if (requested === 'auto') return undefined
  const wanted = pixels(requested)
  if (!wanted) return null
  const ratio = wanted[0] / wanted[1]
  const area = wanted[0] * wanted[1]
  const sameShape = sizes.flatMap((size) => {
    const candidate = pixels(size)
    return candidate && Math.abs(candidate[0] / candidate[1] - ratio) / ratio < 0.01 ? [{ size, distance: Math.abs(candidate[0] * candidate[1] - area) }] : []
  })
  return sameShape.sort((a, b) => a.distance - b.distance)[0]?.size ?? null
}

/** Shared by every caller: the transport keeps no per-request state. */
const externalImageReader: OpenAiInputImageReader = { externalTransport: new HttpsCredentialHttpTransport() }

export class MoguGptImageCaller implements ModelCaller<OpenAiImageParams> {
  readonly format = 'mogu-openai' as const
  readonly key: { kind: 'image_generation'; provider: 'openai'; model: string }
  private readonly profile: MoguGptImageProfile
  private readonly client: (context?: ProviderCallContext) => ImageClient

  constructor(
    model: string,
    clients: CallerClients<ImageClient> = {},
    private readonly inputReader: OpenAiInputImageReader = externalImageReader,
  ) {
    this.key = { kind: 'image_generation', provider: 'openai', model }
    this.profile = GPT_IMAGE_2_5
    this.client = clientSource<ImageClient>(
      (connection) => new OpenAiProviderClient({ ...clientOptions(connection), modelApiKeys: {}, format: 'mogu-openai', multipleImageField: 'image' }),
      () => new OpenAiProviderClient({ format: 'mogu-openai', multipleImageField: 'image' }),
      clients,
    )
  }

  unsupported(task: ParsedTask<OpenAiImageParams>): string | undefined {
    const params = task.config.params
    if (!this.profile.qualities.includes(params.quality)) return `蘑菇云 does not offer quality ${params.quality} for ${task.model}.`
    if (moguImageSize(params.size, this.profile.sizes) === null) return `蘑菇云 has no ${params.size} size or one of its shape for ${task.model}.`
    if (params.background === 'transparent') return `蘑菇云 does not offer transparent backgrounds for ${task.model}.`
    if (params.outputFormat !== 'png') return `蘑菇云 does not offer ${params.outputFormat} output for ${task.model}.`
    return undefined
  }

  async start(task: ParsedTask<OpenAiImageParams>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderStartResult> {
    const client = this.client(context)
    const model = upstreamModel(context, this.key.model)
    const params = task.config.params
    const size = moguImageSize(params.size, this.profile.sizes)
    const inputs = task.config.media.inputImages
    let images: OpenAiImageFile[] | undefined
    if (inputs.length) {
      try {
        images = await loadOpenAiInputImages(inputs, this.inputReader, control?.signal)
      } catch (error) {
        // Nothing was sent yet, so this is a clean failure rather than an unknown submission.
        if (error instanceof OpenAiInputImageError) return { status: 'failed', code: error.code, message: error.message }
        throw error
      }
    }
    const perRequest = 1
    const requests = params.count
    const send = (): Promise<OpenAiImagesAnswer> => {
      const body = this.body(model, task.config.prompt, params, size ?? undefined, perRequest)
      return images
        ? client.editImages(Object.fromEntries(Object.entries(body).map(([key, value]) => [key, String(value)])) as Record<string, string> & { model: string; n: string }, images, control?.signal)
        : client.generateImages(body, control?.signal)
    }

    const answers: OpenAiImagesAnswer[] = []
    const failures: { attempt: number; message: string }[] = []
    for (let attempt = 0; attempt < requests; attempt += 1) {
      if (control?.signal?.aborted) {
        if (answers.length) break
        control.signal.throwIfAborted()
      }
      try {
        answers.push(await send())
      } catch (error) {
        // Until one image exists, the answer decides the task and may move it to another connection.
        if (!answers.length || error instanceof ProviderRequestNotSentError) throw error
        if (control?.signal?.aborted) break
        failures.push({ attempt, message: isPersonalCall(context) ? 'The user-configured AI provider request failed.' : error instanceof Error ? error.message : 'The 蘑菇云 request failed.' })
      }
    }

    const first = answers[0]?.payload
    const data: OpenAiGeneratedImage[] = answers.flatMap((answer) => answer.payload.data ?? [])
    const metadata = {
      upstreamModel: model,
      endpoint: images ? 'edits' : 'generations',
      ...(size !== params.size ? { requestedSize: params.size, sentSize: size ?? 'relay default' } : {}),
      ...(answers[0]?.requestId ? { providerRequestId: answers[0].requestId } : {}),
      requestedImageCount: params.count,
      ...(failures.length ? { partialFailures: failures } : {}),
    }
    let output
    try {
      output = openAiImageOutputFromResponse(task.id, { ...first, data }, params.outputFormat)
    } catch {
      return { status: 'failed', code: 'OPENAI_IMAGE_NO_OUTPUT', message: '蘑菇云 returned no image output.', metadata }
    }
    return {
      status: 'succeeded',
      actualUsage: { amount: output.resources.length, metric: 'image' },
      metadata: { ...metadata, succeededImageCount: output.resources.length },
      output,
    }
  }

  /** The request as the relay documents it for this model. */
  private body(model: string, prompt: string, params: OpenAiImageParams, size: string | undefined, count: number): Record<string, unknown> & { model: string; n: number } {
    return { model, prompt, n: count, ...(size ? { size } : {}), quality: params.quality, response_format: 'url' }
  }
}

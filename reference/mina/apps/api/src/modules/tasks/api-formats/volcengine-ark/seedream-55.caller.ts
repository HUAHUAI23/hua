/** Seedream 5.5 over the official Volcengine Ark Images API. */
import { VOLCENGINE_SEEDREAM_5_5_MODEL, type VolcengineSeedream55Params } from '@mina/contracts/modules/tasks/image-model-params'

import type { ParsedTask } from '../../models/model-spec'
import type { ProviderStartResult, TaskProviderControl } from '../../providers/provider'
import { clientOptions } from '../connection'
import { clientSource, upstreamModel, type CallerClients, type ModelCaller, type ProviderCallContext } from '../model-caller'
import { VolcengineProviderClient } from './client'
import { buildVolcengineSeedream55Request, validateSeedream55Output, volcengineSeedream55OutputFromImages } from './seedream-55.mapper'
import { volcengineGeneratedImageCode } from './seedream.mapper'

type ImageClient = Pick<VolcengineProviderClient, 'generateImages'>

export class ArkSeedream55Caller implements ModelCaller<VolcengineSeedream55Params> {
  readonly format = 'volcengine-ark' as const
  readonly key = { kind: 'image_generation', provider: 'volcengine', model: VOLCENGINE_SEEDREAM_5_5_MODEL } as const
  private readonly client: (context?: ProviderCallContext) => ImageClient

  constructor(clients: CallerClients<ImageClient> = {}) {
    this.client = clientSource<ImageClient>((connection) => new VolcengineProviderClient(clientOptions(connection)), () => new VolcengineProviderClient(), clients)
  }

  async start(task: ParsedTask<VolcengineSeedream55Params>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderStartResult> {
    const model = upstreamModel(context, this.key.model)
    const response = await this.client(context).generateImages<unknown>(
      model,
      buildVolcengineSeedream55Request(model, task.config.prompt, task.config.params, task.config.media.inputImages.map((input) => input.url)),
      control?.signal,
    )
    let images: ReturnType<typeof validateSeedream55Output>
    try {
      images = validateSeedream55Output(response.data, task.config.params.layerDecomposition)
    } catch {
      const refused = volcengineGeneratedImageCode(response.data)
      if (refused) return { status: 'failed', code: refused, message: 'Seedream 5.5 refused the image.' }
      return { status: 'failed', code: 'VOLCENGINE_SEEDREAM_55_INVALID_OUTPUT', message: 'Seedream 5.5 returned invalid image or layer output.' }
    }
    return {
      status: 'succeeded',
      actualUsage: { amount: images.length, metric: 'image' },
      metadata: {
        upstreamModel: model,
        layerDecomposition: task.config.params.layerDecomposition,
        ...(task.config.params.layerDecomposition ? { requestedImageCount: task.config.params.maxImages, textRecognition: task.config.params.textRecognition } : {}),
        succeededImageCount: images.length,
      },
      output: volcengineSeedream55OutputFromImages(task.id, images, task.config.params),
    }
  }
}

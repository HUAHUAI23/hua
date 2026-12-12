/** Seedream 5.0 Pro over the Ark Images API: single images, transparent edits and layer decomposition. */
import { VOLCENGINE_SEEDREAM_5_PRO_MODEL, type VolcengineSeedreamProParams } from '@mina/contracts/modules/tasks/image-model-params'

import type { ParsedTask } from '../../models/model-spec'
import type { ProviderStartResult, TaskProviderControl } from '../../providers/provider'
import { clientOptions } from '../connection'
import { clientSource, upstreamModel, type CallerClients, type ModelCaller, type ProviderCallContext } from '../model-caller'
import { VolcengineProviderClient } from './client'
import { buildVolcengineSeedreamProRequest, validateSeedreamProOutput } from './seedream-pro.mapper'
import { volcengineGeneratedImageCode, volcengineSeedreamOutputFromImages, type VolcengineGeneratedImage } from './seedream.mapper'

type ImageClient = Pick<VolcengineProviderClient, 'generateImages'>

export class ArkSeedreamProCaller implements ModelCaller<VolcengineSeedreamProParams> {
  readonly format = 'volcengine-ark' as const
  readonly key = { kind: 'image_generation', provider: 'volcengine', model: VOLCENGINE_SEEDREAM_5_PRO_MODEL } as const
  private readonly client: (context?: ProviderCallContext) => ImageClient

  constructor(clients: CallerClients<ImageClient> = {}) {
    this.client = clientSource<ImageClient>((connection) => new VolcengineProviderClient(clientOptions(connection)), () => new VolcengineProviderClient(), clients)
  }

  async start(task: ParsedTask<VolcengineSeedreamProParams>, context?: ProviderCallContext, control?: TaskProviderControl): Promise<ProviderStartResult> {
    const model = upstreamModel(context, this.key.model)
    const response = await this.client(context).generateImages<VolcengineGeneratedImage[]>(model,
      buildVolcengineSeedreamProRequest(model, task.config.prompt, task.config.params, task.config.media.inputImages.map((input) => input.url)), control?.signal)
    let images: VolcengineGeneratedImage[]
    try {
      images = validateSeedreamProOutput(response.data, task.config.params.layerDecomposition)
    } catch {
      const refused = volcengineGeneratedImageCode(response.data)
      if (refused) return { status: 'failed', code: refused, message: 'Seedream Pro refused the image.' }
      return { status: 'failed', code: 'VOLCENGINE_SEEDREAM_PRO_INVALID_OUTPUT', message: 'Seedream Pro returned invalid image or layer output.' }
    }
    return {
      status: 'succeeded',
      actualUsage: { amount: images.length, metric: 'image' },
      metadata: { upstreamModel: model, layerDecomposition: task.config.params.layerDecomposition, succeededImageCount: images.length },
      output: volcengineSeedreamOutputFromImages(task.id, images),
    }
  }
}

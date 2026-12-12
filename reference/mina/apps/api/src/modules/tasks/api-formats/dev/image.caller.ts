/** The development image model: answers at once with placeholder outputs, never leaves the process. */
import type { DevImageParams } from '../../models/dev/image.spec'
import type { ParsedTask } from '../../models/model-spec'
import type { ProviderStartResult } from '../../providers/provider'
import type { ModelCaller } from '../model-caller'
import { buildVariables, outputUrl } from './utils'

export class DevImageCaller implements ModelCaller<DevImageParams> {
  readonly format = 'dev' as const
  readonly key = { kind: 'image_generation', provider: 'dev', model: 'dev-image' } as const

  async start(task: ParsedTask<DevImageParams>): Promise<ProviderStartResult> {
    const resources = Array.from({ length: task.config.params.count }, (_unused, index) => ({
      id: `${task.id}:image:${index}`,
      kind: 'image' as const,
      role: 'generated_image' as const,
      index,
      url: outputUrl(task.id, index, 'png'),
    }))
    return { output: { resources, variables: buildVariables(resources) }, status: 'succeeded' }
  }
}

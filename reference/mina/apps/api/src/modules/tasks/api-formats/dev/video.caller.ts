/** The development video model: submits, then completes on the first poll with placeholder outputs. */
import type { NodeOutputResource } from '@mina/contracts/modules/tasks'

import type { DevVideoParams } from '../../models/dev/video.spec'
import type { ParsedTask } from '../../models/model-spec'
import type { ProviderPollResult, ProviderStartResult } from '../../providers/provider'
import type { ModelCaller } from '../model-caller'
import { buildVariables, outputUrl } from './utils'

export class DevVideoCaller implements ModelCaller<DevVideoParams> {
  readonly format = 'dev' as const
  readonly key = { kind: 'video_generation', provider: 'dev', model: 'dev-video' } as const

  async start(task: ParsedTask<DevVideoParams>): Promise<ProviderStartResult> {
    return { externalTaskId: `external_${task.id}`, providerStatus: 'submitted', status: 'submitted' }
  }

  async poll(task: ParsedTask<DevVideoParams>): Promise<ProviderPollResult> {
    const resources: NodeOutputResource[] = [
      { id: `${task.id}:video:0`, kind: 'video' as const, role: 'generated_video' as const, index: 0, url: outputUrl(task.id, 0, 'mp4') },
    ]
    if (task.config.params.outputLastFrame) {
      resources.push({ id: `${task.id}:last-frame:0`, kind: 'image' as const, role: 'last_frame' as const, index: 1, url: outputUrl(task.id, 1, 'png') })
    }
    return { output: { resources, variables: buildVariables(resources) }, status: 'succeeded' }
  }
}

import type { NodeExecutionOutput, NodeOutputResource, Task } from '@mina/contracts/modules/tasks'

import type { VideoFrameGenerator, VideoFrameRole } from './video-frame-generator'
import { preparePersistedTaskOutput, type PersistedTaskOutput } from './persisted-task-output'

export { buildOutputVariables } from './output-variables'

const sourceMetadataKeyByRole: Record<VideoFrameRole, string> = {
  first_frame: 'sourceFirstFrameVideoResourceId',
  last_frame: 'sourceLastFrameVideoResourceId',
  video_cover: 'sourceVideoResourceId',
}

const frameForVideo = (
  resources: NodeOutputResource[],
  video: NodeOutputResource,
  role: VideoFrameRole,
  videoCount: number,
): NodeOutputResource | undefined =>
  resources.find((resource) => {
    if (resource.role !== role) {
      return false
    }
    if (
      resource.metadata?.[sourceMetadataKeyByRole[role]] === video.id ||
      resource.metadata?.sourceVideoResourceId === video.id
    ) {
      return true
    }
    return videoCount === 1 && resource.metadata?.sourceVideoResourceId === undefined
  })

const frameRolesForVideoOutput = (): VideoFrameRole[] => ['first_frame', 'last_frame', 'video_cover']

export class OutputPostProcessor {
  constructor(private readonly videoFrameGenerator: VideoFrameGenerator) {}

  async process(task: Task, output: NodeExecutionOutput, signal?: AbortSignal): Promise<PersistedTaskOutput> {
    signal?.throwIfAborted()
    if (task.kind !== 'video_generation') {
      return preparePersistedTaskOutput(output)
    }

    const resources = [...output.resources]
    const videos = resources.filter((resource) => resource.role === 'generated_video' && resource.kind === 'video')
    const frameRoles = frameRolesForVideoOutput()
    for (const video of videos) {
      for (const frameRole of frameRoles) {
        signal?.throwIfAborted()
        const existing = frameForVideo(resources, video, frameRole, videos.length)
        // A last frame the provider returned is checked like one taken from the video (docs/design/agent-plaza/37 §2):
        // it is the continuation's opening, and the literal last frame may be a fade, a flash or a blur.
        if (existing && frameRole === 'last_frame' && existing.metadata?.tailFramesFromEnd === undefined) {
          const checked = await this.videoFrameGenerator.generateFrame({
            ...(signal ? { signal } : {}), accountId: task.accountId, frameRole, taskId: task.id, video, existing,
          })
          resources.splice(resources.indexOf(existing), 1, checked)
          continue
        }
        if (existing) {
          continue
        }
        resources.push(
          await this.videoFrameGenerator.generateFrame({
            ...(signal ? { signal } : {}),
            accountId: task.accountId,
            frameRole,
            taskId: task.id,
            video,
          }),
        )
      }
    }

    return preparePersistedTaskOutput({ ...output, resources })
  }
}

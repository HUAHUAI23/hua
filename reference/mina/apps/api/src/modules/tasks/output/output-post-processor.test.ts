import { describe, expect, test } from 'bun:test'
import type { Task } from '@mina/contracts/modules/tasks'

import { OutputPostProcessor } from './output-post-processor'
import type { VideoFrameGenerator } from './video-frame-generator'

const videoTask = (): Task => ({
  id: 'task_video',
  accountId: 'account',
  kind: 'video_generation',
  mode: 'async',
  provider: 'dev',
  model: 'dev-video',
  status: 'running',
  config: {
    kind: 'video_generation',
    provider: 'dev',
    model: 'dev-video',
    prompt: 'video',
    media: {
      inputImages: [],
      referenceImages: [],
      referenceAudios: [],
      referenceVideos: [],
    },
    params: {},
  },
  cost: {
    estimatedCost: 1,
    usage: {
      amount: 1,
      metric: 'duration_second',
    },
  },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
})

describe('OutputPostProcessor', () => {
  test('derives image URLs from finalized resources and drops stale media variables', async () => {
    const base = videoTask()
    const task: Task = { ...base, kind: 'image_generation', model: 'dev-image',
      config: { ...base.config, kind: 'image_generation', model: 'dev-image' } }
    const generator: VideoFrameGenerator = {
      generateFrame: async () => { throw new Error('An image task must not generate video frames.') },
    }
    const processed = await new OutputPostProcessor(generator).process(task, {
      resources: [{ id: 'image:0', kind: 'image', role: 'generated_image', index: 0,
        url: 'https://mina.test/media/image', mediaObjectId: 'media_image' }],
      variables: { imageUrls: ['data:image/png;base64,b2xk'], audioUrls: ['data:audio/mpeg;base64,b2xk'], actualCost: 3 },
    })
    expect(processed.variables).toEqual({ imageUrls: ['https://mina.test/media/image'], actualCost: 3 })
    expect(JSON.stringify(processed)).not.toContain('base64,')
  })

  test('adds first frame, last frame, cover, and variables for video outputs', async () => {
    const task = videoTask()
    const generator: VideoFrameGenerator = {
      generateFrame: async ({ frameRole, taskId, video }) => ({
        id: `${taskId}:${frameRole}:0`,
        kind: 'image',
        role: frameRole,
        index: frameRole === 'first_frame' ? 1 : frameRole === 'last_frame' ? 2 : 3,
        url: `${video.url}.${frameRole}.jpg`,
        metadata: {
          frameRole,
          frameTimeSeconds: 0,
          sourceVideoResourceId: video.id,
        },
      }),
    }
    const processed = await new OutputPostProcessor(generator).process(task, {
      resources: [{ id: 'task_video:video:0', kind: 'video', role: 'generated_video', index: 0, url: 'https://cdn/video.mp4' }],
      variables: { videoUrls: ['data:video/mp4;base64,b2xk'], audioUrls: ['data:audio/mpeg;base64,b2xk'], actualCost: 4 },
    })

    expect(processed.resources.map((resource) => resource.role)).toEqual([
      'generated_video',
      'first_frame',
      'last_frame',
      'video_cover',
    ])
    expect(processed.variables.firstFrameUrls).toEqual(['https://cdn/video.mp4.first_frame.jpg'])
    expect(processed.variables.lastFrameUrls).toEqual(['https://cdn/video.mp4.last_frame.jpg'])
    expect(processed.variables.videoCoverUrls).toEqual(['https://cdn/video.mp4.video_cover.jpg'])
    expect(processed.variables.videoUrls).toEqual(['https://cdn/video.mp4'])
    expect(processed.variables.audioUrls).toBeUndefined()
    expect(processed.variables.actualCost).toBe(4)
  })

  test('reuses provider-returned frames and only generates missing roles; a provider last frame is checked and kept when it is the junction', async () => {
    const generatedRoles: string[] = []
    const generator: VideoFrameGenerator = {
      generateFrame: async ({ frameRole, taskId, video, existing }) => {
        generatedRoles.push(frameRole)
        if (existing) return { ...existing, metadata: { ...existing.metadata, sourceLastFrameVideoResourceId: video.id, tailFramesFromEnd: 0 } }
        return {
          id: `${taskId}:${frameRole}:generated`,
          kind: 'image',
          role: frameRole,
          index: 3,
          url: `${video.url}.${frameRole}.jpg`,
          metadata: { sourceVideoResourceId: video.id },
        }
      },
    }
    const processed = await new OutputPostProcessor(generator).process(videoTask(), {
      resources: [
        { id: 'task_video:video:0', kind: 'video', role: 'generated_video', index: 0, url: 'https://cdn/video.mp4' },
        {
          id: 'task_video:video-cover:0',
          kind: 'image',
          role: 'video_cover',
          index: 1,
          url: 'https://cdn/cover.jpg',
          metadata: { sourceVideoResourceId: 'task_video:video:0' },
        },
        {
          id: 'task_video:first-frame:0',
          kind: 'image',
          role: 'first_frame',
          index: 2,
          url: 'https://cdn/first.jpg',
          metadata: { sourceFirstFrameVideoResourceId: 'task_video:video:0' },
        },
        { id: 'task_video:last-frame:0', kind: 'image', role: 'last_frame', index: 2, url: 'https://cdn/last.jpg' },
      ],
      variables: {},
    })

    expect(generatedRoles).toEqual(['last_frame'])
    expect(processed.variables.firstFrameUrls).toEqual(['https://cdn/first.jpg'])
    expect(processed.variables.videoCoverUrls).toEqual(['https://cdn/cover.jpg'])
    expect(processed.variables.lastFrameUrls).toEqual(['https://cdn/last.jpg'])
    expect(processed.resources.filter(resource => resource.role === 'last_frame')).toHaveLength(1)
  })

  test('a provider last frame that is not the junction is replaced by the frame chosen from the video (design 37)', async () => {
    const generator: VideoFrameGenerator = {
      generateFrame: async ({ frameRole, taskId, video }) => ({ id: `${taskId}:${frameRole}:chosen`, kind: 'image', role: frameRole, index: 2, url: 'https://cdn/chosen.png',
        metadata: { sourceLastFrameVideoResourceId: video.id, tailFramesFromEnd: 6, tailSkipped: ['fade_dark'] } }),
    }
    const processed = await new OutputPostProcessor(generator).process(videoTask(), {
      resources: [
        { id: 'task_video:video:0', kind: 'video', role: 'generated_video', index: 0, url: 'https://cdn/video.mp4' },
        { id: 'task_video:video-cover:0', kind: 'image', role: 'video_cover', index: 1, url: 'https://cdn/cover.jpg', metadata: { sourceVideoResourceId: 'task_video:video:0' } },
        { id: 'task_video:first-frame:0', kind: 'image', role: 'first_frame', index: 2, url: 'https://cdn/first.jpg', metadata: { sourceFirstFrameVideoResourceId: 'task_video:video:0' } },
        { id: 'task_video:last-frame:0', kind: 'image', role: 'last_frame', index: 3, url: 'https://cdn/black.jpg' },
      ],
      variables: {},
    })
    const lastFrames = processed.resources.filter(resource => resource.role === 'last_frame')
    expect(lastFrames).toHaveLength(1)
    expect(lastFrames[0]).toMatchObject({ url: 'https://cdn/chosen.png', metadata: { tailFramesFromEnd: 6, tailSkipped: ['fade_dark'] } })
    expect(processed.variables.lastFrameUrls).toEqual(['https://cdn/chosen.png'])
  })

  test('propagates frame generation failures', async () => {
    const generator: VideoFrameGenerator = {
      generateFrame: async () => {
        throw new Error('frame failed')
      },
    }

    await expect(
      new OutputPostProcessor(generator).process(videoTask(), {
        resources: [{ id: 'task_video:video:0', kind: 'video', role: 'generated_video', index: 0, url: 'https://cdn/video.mp4' }],
        variables: {},
      }),
    ).rejects.toThrow('frame failed')
  })
})

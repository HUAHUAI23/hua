import { describe, expect, test } from 'bun:test'
import type { NodeOutputResource } from '@mina/contracts/modules/tasks'

import { findCurrentOutput, findOutputBySelector } from './media-input-builder'

const resource = (
  id: string,
  role: NodeOutputResource['role'],
  index: number,
): NodeOutputResource => ({
  id,
  index,
  kind: 'image',
  role,
  url: `https://cdn.example/${id}.jpg`,
})

describe('findOutputBySelector', () => {
  test('interprets selector index within the requested role', () => {
    const output: { resources: NodeOutputResource[] } = {
      resources: [
        { ...resource('video-0', 'generated_video', 0), kind: 'video' as const, url: 'https://cdn.example/video.mp4' },
        resource('first-frame-0', 'first_frame', 1),
        resource('last-frame-0', 'last_frame', 2),
        resource('video-cover-0', 'video_cover', 3),
        resource('first-frame-1', 'first_frame', 4),
      ],
    }

    expect(findOutputBySelector(output, 'image', 'first_frame', 0)?.id).toBe('first-frame-0')
    expect(findOutputBySelector(output, 'image', 'first_frame', 1)?.id).toBe('first-frame-1')
    expect(findOutputBySelector(output, 'image', 'last_frame', 0)?.id).toBe('last-frame-0')
    expect(findOutputBySelector(output, 'image', 'video_cover', 0)?.id).toBe('video-cover-0')
  })

  test('returns undefined when the role-local index does not exist', () => {
    const output: { resources: NodeOutputResource[] } = {
      resources: [resource('first-frame-0', 'first_frame', 1)],
    }

    expect(findOutputBySelector(output, 'image', 'first_frame', 1)).toBeUndefined()
  })
})

describe('findCurrentOutput', () => {
  const video = (id: string, index: number): NodeOutputResource => ({ id, index, kind: 'video', role: 'generated_video', url: `https://cdn.example/${id}.mp4` })
  const tail = (id: string, index: number, of: string): NodeOutputResource => ({ ...resource(id, 'last_frame', index), metadata: { sourceLastFrameVideoResourceId: of } })
  const selector = { resourceKind: 'image' as const, role: 'last_frame' as const, index: 0 }

  test('without a selector it is the shown resource', () => {
    const output = { resources: [video('v0', 0), video('v1', 1)] }
    expect(findCurrentOutput(output, { outputResourceId: 'v1' })?.id).toBe('v1')
  })

  test('the last frame is the frame of the video on show, not the first frame in the output', () => {
    const output = { resources: [video('v0', 0), video('v1', 1), tail('t0', 2, 'v0'), tail('t1', 3, 'v1')] }
    expect(findCurrentOutput(output, { outputResourceId: 'v1' }, selector)?.id).toBe('t1')
    expect(findCurrentOutput(output, { outputIndex: 0 }, selector)?.id).toBe('t0')
  })

  test('a single video\'s frame is its own even without the source mark; with several videos an unmarked frame is not guessed', () => {
    expect(findCurrentOutput({ resources: [video('v0', 0), resource('t', 'last_frame', 1)] }, {}, selector)?.id).toBe('t')
    expect(findCurrentOutput({ resources: [video('v0', 0), video('v1', 1), resource('t', 'last_frame', 2)] }, { outputResourceId: 'v1' }, selector)).toBeUndefined()
  })
})

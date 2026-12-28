import { newCanvasId, newMediaObjectId, newProjectId } from '@hua/ids'
import { MediaError, type MediaObject } from '@hua/media-store'
import { expect, it } from 'vitest'
import { projectComposeMedia } from '../src/index.ts'

const projectId = newProjectId()
const mediaId = newMediaObjectId()
const object = (mime: MediaObject['mime'], durationMs: number | null): MediaObject => ({
  id: mediaId, sha256: '0'.repeat(64), mime, bytes: 1, width: null, height: null, fps: null, durationMs, hasAudio: null,
  purpose: 'upload', sourceKind: 'file', status: 'ready',
})

it('reads project media only after MED grants access and maps audio and video metadata', () => {
  let access = false
  let current: MediaObject | undefined = object('video/mp4', 6000)
  const media = projectComposeMedia({ projectAccess: () => access, get: () => current })
  expect(media(projectId, mediaId)).toBeUndefined()
  access = true
  expect(media(projectId, mediaId)).toEqual({ kind: 'video', durationMs: 6000, status: 'ready' })
  current = object('audio/wav', 2000)
  expect(media(projectId, mediaId)).toEqual({ kind: 'audio', durationMs: 2000, status: 'ready' })
  for (const value of [object('image/png', null), object('video/mp4', null), object('application/pdf', 0), undefined]) {
    current = value
    expect(media(projectId, mediaId)).toBeUndefined()
  }
})

it('reports unreadable originals as unavailable and propagates other failures', () => {
  const missing = projectComposeMedia({ projectAccess: () => true, get() { throw new MediaError('HUA_MEDIA_FILE_MISSING') } })
  expect(missing(projectId, mediaId)).toBeUndefined()
  const failure = new Error('database closed')
  expect(() => projectComposeMedia({ projectAccess: () => true, get() { throw failure } })(projectId, mediaId)).toThrow(failure)
  const scope = new MediaError('HUA_MEDIA_OWNER_SCOPE_MISSING')
  expect(() => projectComposeMedia({ projectAccess() { throw scope }, get: () => undefined })(projectId, mediaId)).toThrow(scope)
})

it('独立画布只读取本画布仍在引用的素材', () => {
  const canvasId = newCanvasId()
  const media = projectComposeMedia({
    projectAccess: () => true, get: () => object('video/mp4', 1000),
  }, (id, media) => id === canvasId && media === mediaId)
  expect(media(`canvas:${canvasId}`, mediaId)?.durationMs).toBe(1000)
  expect(media(`canvas:${newCanvasId()}`, mediaId)).toBeUndefined()
  expect(media(`canvas:${canvasId}`, newMediaObjectId())).toBeUndefined()
})

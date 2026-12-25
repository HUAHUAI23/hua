import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import {
  VOLCENGINE_SEEDANCE_1_5_PRO_KEY,
  VOLCENGINE_SEEDANCE_2_0_FAST_KEY,
  VOLCENGINE_SEEDANCE_2_0_KEY,
  VOLCENGINE_SEEDANCE_2_0_MINI_KEY,
  VOLCENGINE_SEEDANCE_2_5_FLASH_KEY,
  VOLCENGINE_SEEDANCE_2_5_KEY,
} from '@hua/provider-callers'
import { prepareSeedance } from '../src/media/video-caller.ts'

const unread = () => Promise.reject(new Error('Unexpected media read'))
const imgId = uuidv7()
const vidId = uuidv7()
const audId = uuidv7()
const verified = new Map([
  [imgId, { mime: 'image/png', dataUrl: unread, signedUrl: unread }],
  [vidId, { mime: 'video/mp4', dataUrl: unread, signedUrl: unread }],
  [audId, { mime: 'audio/wav', dataUrl: unread, signedUrl: unread }],
])

const baseParams = {
  prompt: 'misty harbor at dawn',
  durationSeconds: 6,
  resolution: '720p',
  ratio: '16:9',
  generateAudio: true,
  returnLastFrame: false,
}

const baseRequest = {
  client_task_id: uuidv7(),
  kind: 'video' as const,
  model: VOLCENGINE_SEEDANCE_2_0_KEY,
  params: baseParams,
  inputs: [] as string[],
}

it('validates Seedance durations, resolutions and multi-slot desktop inputs without reading media', () => {
  expect(prepareSeedance(baseRequest, verified)).toMatchObject({
    format: 'volcengine-ark',
    requires: {},
    params: { durationSeconds: 6, resolution: '720p' },
  })
  expect(prepareSeedance({
    ...baseRequest,
    model: VOLCENGINE_SEEDANCE_1_5_PRO_KEY,
    params: { ...baseParams, durationSeconds: 12, resolution: '1080p', cameraFixed: true, serviceTier: 'flex' },
  }, verified).params).toMatchObject({ durationSeconds: 12, resolution: '1080p' })
  expect(prepareSeedance({
    ...baseRequest,
    model: VOLCENGINE_SEEDANCE_2_5_KEY,
    params: { ...baseParams, durationSeconds: -1, resolution: '1080p', ratio: 'adaptive', outputFormat: 'mov' },
  }, verified).params).toMatchObject({ durationSeconds: -1, resolution: '1080p' })

  const desktop = {
    model: VOLCENGINE_SEEDANCE_2_5_KEY,
    params: {
      prompt: 'extend the harbor pan',
      durationSeconds: 10,
      resolution: '1080p',
      ratio: 'adaptive',
      omniReferenceTaskType: 'extend',
    },
    media: {
      referenceImages: [{ mediaObjectId: uuidv7(), kind: 'image', role: 'reference' }],
      referenceVideos: [{ mediaObjectId: uuidv7(), kind: 'video', role: 'reference', metadata: { durationSeconds: 5 } }],
      referenceAudios: [{ mediaObjectId: uuidv7(), kind: 'audio', role: 'reference', metadata: { durationSeconds: 5 } }],
    },
  }
  const multi = prepareSeedance({
    ...baseRequest,
    model: VOLCENGINE_SEEDANCE_2_5_KEY,
    params: desktop,
    inputs: [imgId, vidId, audId],
  }, verified)
  expect(multi.requires).toEqual({ inputs: ['image', 'video', 'audio'] })
  expect(multi.params).toMatchObject({ durationSeconds: 10, resolution: '1080p' })
})

it('rejects invalid durations, unlisted resolutions, mismatched slots, foreign inputs and self-reported price fields', () => {
  const desktopFrame = {
    model: VOLCENGINE_SEEDANCE_2_0_KEY,
    params: { ...baseParams, ratio: 'adaptive' },
    media: {
      firstFrame: { mediaObjectId: uuidv7(), kind: 'image', role: 'first_frame' },
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    },
  }
  for (const changes of [
    { kind: 'image' as const },
    { model: 'video/volcengine/doubao-seedance-unknown' },
    { params: { ...baseParams, prompt: '   ' } },
    { params: { ...baseParams, resolution: undefined } },
    { params: { ...baseParams, resolution: '4K' } },
    { params: { ...baseParams, durationSeconds: 0 } },
    { params: { ...baseParams, durationSeconds: 3 } },
    { params: { ...baseParams, durationSeconds: 16 } },
    { params: { ...baseParams, durationSeconds: 4.5 } },
    { params: { ...baseParams, priceTier: 'low' } },
    { model: VOLCENGINE_SEEDANCE_1_5_PRO_KEY, params: { ...baseParams, durationSeconds: 13 } },
    { model: VOLCENGINE_SEEDANCE_2_0_FAST_KEY, params: { ...baseParams, resolution: '1080p' } },
    { model: VOLCENGINE_SEEDANCE_2_0_MINI_KEY, params: { ...baseParams, resolution: '1080p' } },
    { model: VOLCENGINE_SEEDANCE_2_5_FLASH_KEY, params: { ...baseParams, resolution: '1080p' } },
    { model: VOLCENGINE_SEEDANCE_2_5_KEY, params: { ...baseParams, durationSeconds: 31 } },
    { inputs: [uuidv7()] },
    { params: desktopFrame, inputs: [vidId] },
    { params: desktopFrame, inputs: [] },
    { params: { model: VOLCENGINE_SEEDANCE_2_0_KEY, params: baseParams, media: { firstFrame: { url: 'https://outside.example/a.png' } } } },
  ]) {
    expect(() => { prepareSeedance({ ...baseRequest, ...changes }, verified) }).toThrow('Invalid video')
  }
})

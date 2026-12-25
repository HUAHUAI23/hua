import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { createVolcengineArkSeedream55Caller, createVolcengineArkSeedreamProCaller } from '@hua/provider-callers'
import { prepareSeedream } from '../src/media/image-caller.ts'

const model = createVolcengineArkSeedreamProCaller().key
const params = {
  prompt: 'forest', count: 1, size: '2K', watermark: false, layerDecomposition: false,
  background: 'opaque', optimizePromptMode: 'standard',
}
const id = uuidv7()
const unread = () => Promise.reject(new Error('Unexpected media read'))
const verified = new Map([[id, { mime: 'image/png', dataUrl: unread, signedUrl: unread }]])
const request = { model, kind: 'image' as const, client_task_id: uuidv7(), params, inputs: [id] }

it('prices Seedream layers at the model limit or the validated 5.5 maximum, without reading media', () => {
  const layers = { ...params, layerDecomposition: true }
  expect(prepareSeedream(request, verified).params.count).toBe(1)
  expect(prepareSeedream({ ...request, params: layers }, verified).params.count).toBe(17)
  const newer = { ...layers, background: 'auto', maxImages: 22, textRecognition: false, outputFormat: 'png' }
  expect(prepareSeedream({
    ...request, model: createVolcengineArkSeedream55Caller().key, params: newer,
  }, verified).params.count).toBe(22)
})

it('rejects unknown models, foreign inputs, custom dimensions and unvalidated pricing fields', () => {
  for (const changes of [
    { model: 'unknown' }, { inputs: [uuidv7()] }, { params: { ...params, size: '1024x1024' } },
    { params: { ...params, priceTier: 'low' } }, { params: { ...params, count: 2 } },
    { params: { model, params, media: { inputImages: [{ url: 'https://outside.example' }] } } },
  ]) {
    expect(() => prepareSeedream({ ...request, ...changes }, verified)).toThrow('Invalid image')
  }
})

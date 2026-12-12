import { expect, test } from 'bun:test'
import type { Task } from '@mina/contracts/modules/tasks'
import { VOLCENGINE_SEEDREAM_5_PRO_MODEL } from '@mina/contracts/modules/tasks/image-model-params'
import { VOLCENGINE_SEEDANCE_2_5_MODEL } from '@mina/contracts/modules/tasks/video-model-params'
import type { ModelKey } from '../../models/model-key'
import type { ModelSpec } from '../../models/model-spec'
import { VolcengineSeedanceSpec } from '../../models/volcengine/seedance.spec'
import { VolcengineSeedance25Spec } from '../../models/volcengine/seedance-25.spec'
import { VolcengineSeedreamProSpec } from '../../models/volcengine/seedream-pro.spec'
import type { ModelCaller } from '../model-caller'
import type { VolcengineProviderClient } from './client'
import { ArkSeedanceCaller } from './seedance.caller'
import { ArkSeedance25Caller } from './seedance-25.caller'
import { ArkSeedreamProCaller } from './seedream-pro.caller'

const makeTask = (key: ModelKey, params: Record<string, unknown>): Task => ({
  ...key, id: 'default-task', accountId: 'account', mode: key.kind === 'image_generation' ? 'sync' : 'async', status: 'running',
  createdAt: '2026-09-16T00:00:00.000Z', updatedAt: '2026-09-16T00:00:00.000Z',
  cost: { estimatedCost: 1, usage: { amount: 1, metric: key.kind === 'image_generation' ? 'image' : 'duration_second' } },
  config: { ...key, prompt: 'Generate a landscape', params,
    media: { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [] } },
})

for (const model of [VOLCENGINE_SEEDREAM_5_PRO_MODEL]) {
  test(`${model} sends watermark false for omitted parameters and preserves explicit choices`, async () => {
    const bodies: Record<string, unknown>[] = []
    const client = { generateImages: async (_model: string, body: Record<string, unknown>) => {
      bodies.push(body)
      return { data: [{ url: 'https://example.com/image.png' }] }
    } } as unknown as VolcengineProviderClient
    const spec: ModelSpec = new VolcengineSeedreamProSpec()
    const caller: ModelCaller = new ArkSeedreamProCaller({ fallback: client })
    for (const params of [{}, { watermark: false }, { watermark: true }]) {
      // This also covers old saved nodes and AI plans with no watermark field.
      const task = spec.parseTask(makeTask(spec.key, params))
      expect(task.config.params.watermark).toBe(params.watermark ?? false)
      await caller.start(task)
    }
    expect(bodies.map((body) => body.watermark)).toEqual([false, false, true])
  })
}

for (const model of ['doubao-seedance-2-0-260128', 'doubao-seedance-2-0-fast-260128', 'doubao-seedance-1-5-pro-251215', VOLCENGINE_SEEDANCE_2_5_MODEL]) {
  test(`${model} enables audio for omitted parameters and respects explicit false`, async () => {
    const bodies: Record<string, unknown>[] = []
    const client = { createVideoTask: async (_model: string, body: Record<string, unknown>) => {
      bodies.push(body)
      return { id: 'provider-task' }
    } } as unknown as VolcengineProviderClient
    const spec: ModelSpec = model === VOLCENGINE_SEEDANCE_2_5_MODEL ? new VolcengineSeedance25Spec() : new VolcengineSeedanceSpec(model)
    const caller: ModelCaller = model === VOLCENGINE_SEEDANCE_2_5_MODEL
      ? new ArkSeedance25Caller({ fallback: client })
      : new ArkSeedanceCaller(model, { fallback: client })
    for (const params of [{}, { generateAudio: false }, { generateAudio: true }]) {
      const task = spec.parseTask(makeTask(spec.key, params))
      expect(task.config.params.generateAudio).toBe(params.generateAudio ?? true)
      await caller.start(task)
    }
    expect(bodies.map((body) => body.generate_audio)).toEqual([true, false, true])
  })
}

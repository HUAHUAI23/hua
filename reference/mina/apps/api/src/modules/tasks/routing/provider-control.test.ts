import { describe, expect, test } from 'bun:test'
import type { Task } from '@mina/contracts/modules/tasks'
import { WeightedRotation } from '../../ai-routing/weighted-rotation'
import { ChannelHealth } from '../../ai-routing/channel-health'
import { CallerRegistry } from '../api-formats/caller-registry'
import { GoogleProviderClient } from '../api-formats/google-genai/client'
import { GenAiGeminiImageCaller } from '../api-formats/google-genai/gemini.caller'
import { GenAiVeoCaller } from '../api-formats/google-genai/veo.caller'
import type { ModelCaller } from '../api-formats/model-caller'
import { VolcengineProviderClient } from '../api-formats/volcengine-ark/client'
import { ArkSeedanceCaller } from '../api-formats/volcengine-ark/seedance.caller'
import { ArkSeedance25Caller } from '../api-formats/volcengine-ark/seedance-25.caller'
import { ArkSeedreamProCaller } from '../api-formats/volcengine-ark/seedream-pro.caller'
import { GoogleGeminiImageSpec } from '../models/google/gemini.spec'
import { GoogleVeoSpec } from '../models/google/veo.spec'
import { ModelRegistry } from '../models/model-registry'
import type { ModelSpec } from '../models/model-spec'
import { VolcengineSeedanceSpec } from '../models/volcengine/seedance.spec'
import { VolcengineSeedance25Spec } from '../models/volcengine/seedance-25.spec'
import { VolcengineSeedreamProSpec } from '../models/volcengine/seedream-pro.spec'
import { MediaResolvingTaskProvider } from '../providers/media-resolving-task-provider'
import { ChannelSelector } from './channel-selector'
import { ProviderRouter } from './provider-router'

describe('provider control propagation', () => {
  test('production adapters carry the same signal through media resolution, routing and HTTP clients', async () => {
    const signals: Array<AbortSignal | undefined> = []
    const google = new GoogleProviderClient({ apiKey: 'synthetic' })
    google.generateImage = async (_model, _body, signal) => {
      signals.push(signal)
      return { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AA==' } }] } }] }
    }
    google.createVideo = async (_model, _body, signal) => { signals.push(signal); return { name: 'operations/synthetic' } }
    google.getVideoOperation = async (_id, signal) => { signals.push(signal); return { name: 'operations/synthetic', done: false } }
    const volc = new VolcengineProviderClient({ apiKey: 'synthetic' })
    volc.generateImages = async <T>(_model: string, _body: Record<string, unknown>, signal?: AbortSignal) => {
      signals.push(signal)
      return { data: [{ url: 'https://synthetic.invalid/image.png' }] as T }
    }
    volc.createVideoTask = async (_model, _body, signal) => { signals.push(signal); return { id: 'synthetic' } }
    volc.getVideoTask = async (_id, _model, signal) => { signals.push(signal); return { id: 'synthetic', status: 'running' } }
    const pairs: [ModelSpec, ModelCaller][] = [
      [new GoogleGeminiImageSpec(), new GenAiGeminiImageCaller('gemini-3.1-flash-image-preview', { fallback: google })],
      [new GoogleVeoSpec(), new GenAiVeoCaller('veo-3.1-generate-preview', { fallback: google })],
      [new VolcengineSeedreamProSpec(), new ArkSeedreamProCaller({ fallback: volc })],
      [new VolcengineSeedanceSpec(), new ArkSeedanceCaller('doubao-seedance-2-0-260128', { fallback: volc })],
      [new VolcengineSeedance25Spec(), new ArkSeedance25Caller({ fallback: volc })],
    ]
    const specs = pairs.map(([spec]) => spec)
    const registry = new ModelRegistry()
    const callers = new CallerRegistry()
    for (const [spec, caller] of pairs) { registry.register(spec); callers.register(caller) }
    const selector = new ChannelSelector({ callers, planner: { rotation: new WeightedRotation(), health: new ChannelHealth() } })
    const provider = new MediaResolvingTaskProvider(new ProviderRouter(registry, selector), { resolve: async task => task })
    const controller = new AbortController()
    for (const spec of specs) {
      const config = spec.prepareConfig({ draft: { ...spec.key, prompt: 'Synthetic only', params: {} },
        media: { inputImages: [], referenceAudios: [], referenceImages: [], referenceVideos: [] } })
      const task: Task = { id: spec.key.model, accountId: 'synthetic', ...spec.key, config,
        mode: spec.getTaskMode(spec.parseConfig(config)), status: 'running',
        cost: { estimatedCost: 0, usage: { metric: 'image', amount: 1 } },
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
      const before = signals.length
      const result = await provider.start(task, { signal: controller.signal })
      expect(signals.length).toBeGreaterThan(before)
      if (result.status === 'submitted') await provider.poll({ ...task, externalTaskId: result.externalTaskId }, { signal: controller.signal })
    }
    expect(signals.length).toBeGreaterThanOrEqual(8)
    expect(signals.every(signal => signal === controller.signal)).toBe(true)
  })

  test('cancellation during media resolution prevents entering the paid provider', async () => {
    let calls = 0
    const controller = new AbortController()
    const provider = new MediaResolvingTaskProvider({
      start: async () => { calls++; return { status: 'failed', code: 'UNEXPECTED', message: 'must not run' } },
      poll: async () => ({ status: 'pending' }),
    }, { resolve: async task => { controller.abort(new Error('stop before provider')); return task } })
    await expect(provider.start({} as Task, { signal: controller.signal })).rejects.toThrow('stop before provider')
    expect(calls).toBe(0)
  })

})

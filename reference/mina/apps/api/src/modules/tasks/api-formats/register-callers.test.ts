/**
 * Keeps models and formats in step: a model nobody can call, or a channel that offers a model its
 * format has no caller for, would only show up as "not configured" at run time.
 */
import { describe, expect, test } from 'bun:test'
import { AI_UPSTREAMS, apiFormatOf, upstreamServes } from '@mina/contracts/schemas/ai-upstreams'
import { VOLCENGINE_SEEDREAM_5_5_MODEL, VOLCENGINE_SEEDREAM_5_PRO_MODEL } from '@mina/contracts/modules/tasks/image-model-params'
import { VOLCENGINE_SEEDANCE_2_0_MINI_MODEL, VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL } from '@mina/contracts/modules/tasks/video-model-params'

import { ModelRegistry } from '../models/model-registry'
import { registerTaskModels } from '../models/register-models'
import { CallerRegistry, vendorFormat } from './caller-registry'
import { registerModelCallers } from './register-callers'

describe('model callers', () => {
  const specs = registerTaskModels(new ModelRegistry()).list()
  const callers = registerModelCallers(new CallerRegistry())

  test('every model can be called on its vendor’s own API', () => {
    for (const spec of specs) expect(callers.find(vendorFormat(spec.key.provider), spec.key), `${spec.key.provider}/${spec.key.model}`).toBeDefined()
  })

  test('every model an upstream offers has a caller in the format that upstream speaks for it', () => {
    for (const upstream of AI_UPSTREAMS) {
      for (const spec of specs) {
        if (!upstreamServes(upstream, spec.key.provider, spec.key.model)) continue
        const format = apiFormatOf(upstream, spec.key.provider)!
        expect(callers.find(format, spec.key), `${upstream} → ${format} → ${spec.key.model}`).toBeDefined()
      }
    }
  })

  test('every caller calls a registered model', () => {
    const models = new ModelRegistry()
    registerTaskModels(models)
    for (const caller of callers.list()) expect(() => models.get(caller.key.kind, caller.key.provider, caller.key.model)).not.toThrow()
  })

  test('蘑菇云 reaches Volcengine models and GPT Image through formats of its own, and Google not at all', () => {
    expect(apiFormatOf('mogu', 'volcengine')).toBe('mogu-volcengine')
    // Seedream Pro goes out as Ark sends it; Seedance through the relay's own caller.
    expect(callers.find('mogu-volcengine', { kind: 'image_generation', provider: 'volcengine', model: VOLCENGINE_SEEDREAM_5_PRO_MODEL })?.format).toBe('volcengine-ark')
    expect(callers.find('mogu-volcengine', { kind: 'image_generation', provider: 'volcengine', model: 'doubao-seedream-5-0-260128' })).toBeUndefined()
    expect(upstreamServes('mogu', 'volcengine', VOLCENGINE_SEEDREAM_5_5_MODEL)).toBe(false)
    expect(callers.find('mogu-volcengine', { kind: 'image_generation', provider: 'volcengine', model: VOLCENGINE_SEEDREAM_5_5_MODEL })).toBeUndefined()
    expect(callers.find('mogu-volcengine', { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128' })?.format).toBe('mogu-volcengine')
    expect(callers.find('mogu-volcengine', { kind: 'video_generation', provider: 'volcengine', model: VOLCENGINE_SEEDANCE_2_0_MINI_MODEL })?.format).toBe('mogu-volcengine')
    expect(callers.find('mogu-volcengine', { kind: 'video_generation', provider: 'volcengine', model: VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL })?.format).toBe('mogu-volcengine')
    expect(callers.find('mogu-volcengine', { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-1-5-pro-251215' })).toBeUndefined()
    expect(apiFormatOf('mogu', 'openai')).toBe('mogu-openai')
    expect(callers.find('mogu-openai', { kind: 'image_generation', provider: 'openai', model: 'gpt-image-2.6-flare' })?.format).toBe('mogu-openai')
    expect(callers.find('mogu-openai', { kind: 'image_generation', provider: 'openai', model: 'gpt-image-2.6-sunburst' })?.format).toBe('mogu-openai')
    expect(upstreamServes('mogu', 'google')).toBe(false)
  })
})

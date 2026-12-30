import { HuaGenerationService } from '@hua/generation'
import { expect, it } from 'vitest'
import { GOOGLE_GENAI_MODEL_SPECS } from '@hua/generation-google-genai'
import { VOLCENGINE_SEEDANCE_SPECS, VOLCENGINE_SEEDREAM_SPECS } from '@hua/generation-volcengine-ark'

// 网关拒绝缺少规格参数的请求，每个内置模型都要从默认参数得到完整规格。
it.each([...GOOGLE_GENAI_MODEL_SPECS, ...VOLCENGINE_SEEDANCE_SPECS, ...VOLCENGINE_SEEDREAM_SPECS])(
  'prices $displayName by the size or resolution it submits', spec => {
    const generation = new HuaGenerationService()
    generation.models.register(spec)
    const task = generation.validate({ model: spec.key, params: { prompt: 'sky' } })
    const name = spec.kind === 'video' ? 'resolution' : 'size'
    const priced = generation.priceSpec(task) ?? {}
    expect(Object.keys(priced).map(key => key === 'imageSize' ? 'size' : key)).toEqual([name])
    const [param] = Object.entries(priced)
    expect(task.params).toMatchObject(Object.fromEntries(param ? [param] : []))
  })

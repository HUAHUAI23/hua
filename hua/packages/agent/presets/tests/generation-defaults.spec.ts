import { ModelKeySchema } from '@hua/contracts'
import { ModelRegistry } from '@hua/generation'
import { GOOGLE_GENAI_MODEL_SPECS } from '@hua/generation-google-genai'
import { volcengineSeedreamProSpec } from '@hua/generation-volcengine-ark'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createChainToolHost } from '../../tool-chains/tests/fixture.ts'

const videos = GOOGLE_GENAI_MODEL_SPECS.filter(spec => spec.kind === 'video')
async function preview() {
  const { ctx, documents, openAgent, invoke } = await createChainToolHost({ local: true })
  const agent = await openAgent('shots')
  const { id } = ctx.canvas.create({ title: '分镜' })
  ctx.canvas.bindSession(id, agent.session.id)
  const models = new ModelRegistry()
  for (const model of [...GOOGLE_GENAI_MODEL_SPECS, volcengineSeedreamProSpec]) models.register(model)
  Object.assign(ctx.generation, { models, spec: models.view.bind(models) })
  const scope = { kind: 'canvas', id } as const
  const person = { author: 'person', clientId: 'setup' } as const
  function compile(seconds: number, options: object = {}, frame = false) {
    const content = '#shot 1 [sh_aaaa]\nduration: ' + String(seconds) + 's\n---\n雨后街道' + (frame ? '\n--- keyframe ---\n街景' : '')
      + '\n#shot 2 [sh_bbbb]\n---\n未选中\n--- keyframe ---\n路灯'
    const doc = documents.create(scope, { kind: 'storyboard', title: '街景', content, author: 'person' })
    return invoke(agent, 'compile_shots', { storyboard: { documentId: doc.id, version: 1 }, shotIds: ['sh_aaaa'], ...options })
  }
  return { ctx, id, models, person, compile }
}

it('uses the configured resolution and each shot’s reference mode for both Veo variants', async () => {
  const { ctx, id, compile, person } = await preview()
  expect(videos).toHaveLength(2)
  for (const { key: model } of videos) {
    for (const resolution of ['1080p', '4k']) {
      ctx.canvas.apply(id, [{ op: 'set_generation_default', kind: 'video', choice: { model, params: { resolution } } }], person)
      const blocked = await compile(6)
      expect(blocked.value).toHaveProperty('status', 'not_applied')
      expect(JSON.stringify(blocked.value)).toContain('可选时长（秒）8')
      expect(JSON.stringify(blocked.value)).not.toContain('4、6、8')
    }
    const video = { model, params: { resolution: '720p' } }
    const firstFrame = { model: volcengineSeedreamProSpec.key }
    const withFrame = await compile(6, { video, firstFrame, userOverride: true }, true)
    expect(withFrame.value).toHaveProperty('status', 'not_applied')
    expect(JSON.stringify(withFrame.value)).toContain('参考图时可选时长（秒）8')
  }
  expect(ctx.canvas.read(id).nodes).toHaveLength(0)
})

it('enforces a schema-only duration range and ignores disconnected frames outside the selected shots', async () => {
  const { ctx, id, compile, models, person } = await preview()
  const { ui: _ui, ...base } = videos[0]!
  const model = ModelKeySchema.parse('video/example/range')
  models.register({ ...base, key: model, paramsSchema: z.object({
    prompt: z.string(), durationSeconds: z.int().min(4).max(8).default(5),
  }) })
  ctx.canvas.apply(id, [
    { op: 'set_generation_default', kind: 'video', choice: { model, params: {} } },
    { op: 'set_generation_default', kind: 'image', choice: { model: volcengineSeedreamProSpec.key, params: {} } },
  ], person)
  const candidates = ctx.connections.selector.candidates.bind(ctx.connections.selector)
  vi.spyOn(ctx.connections.selector, 'candidates').mockImplementation(request => request.kind === 'image' ? [] : candidates(request))
  const outside = await compile(9)
  expect(outside.value).toHaveProperty('status', 'not_applied')
  expect(JSON.stringify(outside.value)).toContain('4、5、6、7、8')
  expect((await compile(6, {}, true)).error?.message).toMatch(/image.*重新选择/)
  expect(ctx.canvas.read(id).nodes).toHaveLength(0)
  expect((await compile(6)).value).toHaveProperty('receipt.kind', 'plan')
})

it('uses the saved pixel table when the user switches only the generated first frame model', async () => {
  const { ctx, id, compile, person } = await preview()
  const image = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.key.includes('imagen-4'))!
  ctx.canvas.apply(id, [{ op: 'set_generation_default', kind: 'image',
    choice: { model: volcengineSeedreamProSpec.key, params: { size: '2816x1584' } } }], person)
  const result = await compile(8, { video: { model: videos[0]!.key }, firstFrame: { model: image.key }, userOverride: true }, true)
  expect(result.value).toHaveProperty('receipt.kind', 'plan')
  expect(ctx.canvas.read(id).nodes.map(node => node.data)).toContainEqual(expect.objectContaining({
    model: image.key, params: { imageSize: '2K', aspectRatio: '16:9' },
  }))
})

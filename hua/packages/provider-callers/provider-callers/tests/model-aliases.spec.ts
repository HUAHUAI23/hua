import { ConnectionIdSchema } from '@hua/contracts'
import { GenerationError, HuaGenerationService } from '@hua/generation'
import { GOOGLE_GENAI_MODEL_SPECS } from '@hua/generation-google-genai'
import { VOLCENGINE_SEEDANCE_SPECS, VOLCENGINE_SEEDREAM_SPECS } from '@hua/generation-volcengine-ark'
import { expect, it } from 'vitest'
import {
  GoogleVeoCaller, VolcengineArkSeedanceCaller, createGoogleGenaiImageCallers, createVolcengineArkSeedreamCallers,
  type ModelCaller,
} from '../src/index.ts'

const specs = [...GOOGLE_GENAI_MODEL_SPECS, ...VOLCENGINE_SEEDANCE_SPECS, ...VOLCENGINE_SEEDREAM_SPECS]
const callers: readonly ModelCaller[] = [
  ...createGoogleGenaiImageCallers(),
  ...createVolcengineArkSeedreamCallers(),
  ...GOOGLE_GENAI_MODEL_SPECS.filter(spec => spec.kind === 'video').map(spec => new GoogleVeoCaller(spec.key)),
  ...VOLCENGINE_SEEDANCE_SPECS.map(spec => new VolcengineArkSeedanceCaller(spec.key, { GenerationError })),
]

it.each(callers.map(caller => [String(caller.key), caller] as const))('sends the name the relay uses for %s', async (key, caller) => {
  const service = new HuaGenerationService()
  const spec = specs.find(item => item.key === key)!
  service.models.register(spec)
  service.registerCaller(caller.format, caller.key, caller)
  const task = service.validate({ model: spec.key, params: { prompt: '湖面' } })
  const sent = async (modelAliases?: Readonly<Record<string, string>>): Promise<string> => {
    let text = ''
    await service.submit(task, {
      source: 'byok', connectionId: ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002'),
      format: caller.format, baseUrl: 'https://relay.example.test/v1', submissionToken: 'local-only',
      ...(modelAliases === undefined ? {} : { modelAliases }),
      transport: {
        async request(input, init) {
          const request = new Request(input, init)
          text = `${request.url}\n${await request.text()}`
          throw new Error('stop after the request')
        },
      },
    }).catch(() => undefined)
    return text
  }
  const official = key.split('/')[2]!
  expect(await sent()).toContain(official)
  const renamed = await sent({ [key]: 'relay-name' })
  expect(renamed).toContain('relay-name')
  expect(renamed).not.toContain(official)
  expect(await sent({ 'image/other/model': 'relay-name' })).toContain(official)
})

it('polls a Veo operation issued under the relay name only when the connection renames models', async () => {
  const caller = callers.find(item => item instanceof GoogleVeoCaller)!
  const service = new HuaGenerationService()
  service.models.register(specs.find(spec => spec.key === caller.key)!)
  const validated = service.validate({ model: caller.key, params: { prompt: '湖面' } })
  const task = { ...validated, config: validated.parsedConfig }
  const context = {
    source: 'byok' as const, connectionId: ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002'),
    baseUrl: 'https://relay.example.test/v1beta', providerTaskId: 'models/relay-name/operations/op-1',
    transport: { request: async () => Response.json({ name: 'models/relay-name/operations/op-1' }) },
  }
  await expect(caller.poll(task, { ...context, modelAliases: { [caller.key]: 'relay-name' } })).resolves.toMatchObject({ status: 'running' })
  await expect(caller.poll(task, context)).rejects.toMatchObject({ code: 'HUA_GEN_INVALID_CONFIG' })
})

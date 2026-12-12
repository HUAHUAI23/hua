import { expect,test } from 'bun:test'
import { z } from 'zod'
import { accountPoolResolver, llmConnection } from '../../../test/doubles/ai-credentials/account-pool-resolver'
import { AiSdkScriptModelGateway,OpenAiCompatibleScriptModelFactory,ScriptModelBindingResolver,type ScriptLlmTraceSink } from './ai-sdk-model-gateway'
import type { AiCredentialResolver } from '../../ai-credentials/credential-resolver'
import type { SafeCredentialRequest } from '../../ai-credentials/credential-http-transport'
import { portableJsonSchema } from './structured-output'
import { scriptModelFailureUsage } from './model-failure-usage'
import { mandatoryOutputLanguageProtocol } from '../../../lib/ai/output-language'

const input = {
  outputLocale: 'en' as const,
  schema: z.object({ schemaVersion: z.literal(2), count: z.number().int().positive(), score: z.number().positive() }),
  stableSystem: 'Write the requested result.', user: 'Write a plan.', tier: 'main' as const,
  trace: { accountId: 'account', scriptId: 'script', stepRunId: 'step', attempt: 0, purpose: 'step' as const },
}
const valid = { schemaVersion: 2 as const, count: 1, score: 0.5 }
const completion = (text = JSON.stringify(valid)) => Response.json({ id: 'result', created: 1, model: 'model', object: 'chat.completion',
  choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } })
const rejected = (message: string, status = 400) => Response.json({ error: { message } }, { status })
const setup = (reply: (body: any, index: number) => Response, options: { model?: string; structured?: boolean } = {}) => {
  const bodies: any[] = [], traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
  const gateway = new AiSdkScriptModelGateway(new OpenAiCompatibleScriptModelFactory({
    apiKey: 'test-key', baseUrl: 'https://provider.test/v1', mainModel: options.model ?? 'custom-model-alias', providerName: 'test', timeoutMs: 2_000,
    supportsStructuredOutputs: options.structured ?? true,
    fetch: (async (_request, init) => { const body = JSON.parse(String(init?.body)); bodies.push(body); return reply(body, bodies.length) }) as typeof fetch,
  }), { async record(trace) { traces.push(trace) } })
  return { gateway, bodies, traces }
}

for (const locale of ['zh-Hans', 'en'] as const) {
  test(`structured calls retain ${locale} through schema, JSON, and text fallback`, async () => {
    const { gateway, bodies, traces } = setup((_body, index) => index < 3
      ? rejected('response_format is not supported') : completion())
    const result = await gateway.extractStructuredData({ ...input, outputLocale: locale,
      stableSystem: 'Return JSON. Follow the source language.',
      user: locale === 'en' ? '请用中文解释。' : 'Please explain in English.',
      trace: { ...input.trace, purpose: 'extract' },
    })
    expect(result.value).toEqual(valid)
    expect(bodies).toHaveLength(3)
    for (const body of bodies) {
      const system = body.messages.find((message: { role: string }) => message.role === 'system').content
      const protocol = mandatoryOutputLanguageProtocol(locale)
      expect(system.endsWith(protocol)).toBe(true)
      expect(system.split(protocol)).toHaveLength(2)
    }
    expect(traces[0]?.requestSystem).toBe(bodies[2].messages[0].content)
  })
}

test('portable schema preserves property names and literal data', () => {
  const schema = { type: 'object' as const, required: ['const', 'exclusiveMinimum', 'score', 'nested'], properties: { const: { type: 'string' as const, const: 'keep' },
    exclusiveMinimum: { type: 'integer' as const, exclusiveMinimum: 0 }, score: { type: 'number' as const, exclusiveMinimum: 0 },
    nested: { oneOf: [{ type: 'number' as const, const: 2 }, { type: 'string' as const, const: 'none' }] } } }
  expect(portableJsonSchema(schema)).toMatchObject({ properties: { const: { enum: ['keep'] }, exclusiveMinimum: { type: 'integer' },
    score: { type: 'number' }, nested: { anyOf: [{ type: 'number' }, { enum: ['none'] }] } } })
  expect(schema.properties.const.const).toBe('keep')
})

test('strict extraction sends a simple closed shape and restores omitted optional fields', async () => {
  const { gateway, bodies } = setup(() => completion(JSON.stringify({ name: '阿雨', note: null })))
  const schema = z.object({ name: z.string().min(1).max(100), note: z.string().optional() })
  expect((await gateway.extractStructuredData({ ...input, schema })).value).toEqual({ name: '阿雨' })
  const wire = bodies[0].response_format.json_schema.schema
  expect(wire.required).toEqual(['name', 'note'])
  expect(wire.properties.note.anyOf).toEqual([{ type: 'string' }, { type: 'null' }])
  expect(JSON.stringify(wire)).not.toMatch(/"(?:minLength|maxLength|pattern|minimum|maximum)":/)
})

test('open character attributes use compatible JSON extraction without narrowing author fields', async () => {
  const { gateway, bodies } = setup(() => completion(JSON.stringify({ attributes: { 魔法: { 属性: ['风'] } } })))
  const schema = z.object({ attributes: z.record(z.string(), z.unknown()) })
  expect((await gateway.extractStructuredData({ ...input, schema })).value).toEqual({ attributes: { 魔法: { 属性: ['风'] } } })
  expect(bodies[0].response_format.type).toBe('json_object')
})

test('an unconfigured compatible provider uses text JSON extraction with local validation', async () => {
  let request: any
  const gateway = new AiSdkScriptModelGateway(new OpenAiCompatibleScriptModelFactory({ apiKey: 'key', baseUrl: 'https://provider.test/v1', mainModel: 'alias', providerName: 'test', timeoutMs: 2000,
    fetch: (async (_request, init) => { request = JSON.parse(String(init?.body)); return completion() }) as typeof fetch }))
  expect((await gateway.extractStructuredData(input)).value).toEqual(valid)
  expect(request.response_format).toBeUndefined()
  expect(request.messages[0].content).toContain('schemaVersion')
})

for (const model of ['gemini-model', 'claude-model', 'private-alias']) test(`${model}: schema rejection falls back to JSON with the contract in the prompt`, async () => {
  const { gateway, bodies, traces } = setup((_body, index) => index === 1
    ? rejected('Invalid JSON payload received. Unknown name "const" at generation_config.response_schema: Cannot find field.') : completion(), { model })
  expect((await gateway.extractStructuredData(input)).value).toEqual(valid)
  expect(bodies.map((body) => body.response_format.type)).toEqual(['json_schema', 'json_object'])
  expect(bodies[1].messages[0].content).toContain('schemaVersion')
  expect(traces).toHaveLength(1)
  expect(traces[0]?.usage).toMatchObject({ promptTokens: 11, completionTokens: 7 })
})

test('a provider without structured modes falls back to strictly validated text JSON', async () => {
  const { gateway, bodies } = setup((_body, index) => index < 3
    ? rejected('response_format is not supported by this model') : completion('```json\n' + JSON.stringify(valid) + '\n```'))
  expect((await gateway.extractStructuredData(input)).value).toEqual(valid)
  expect(bodies.map((body) => body.response_format?.type)).toEqual(['json_schema', 'json_object', undefined])
})

test('explicitly disabled structured outputs skip native schema mode', async () => {
  const { gateway, bodies } = setup(() => completion(), { structured: false })
  await gateway.extractStructuredData(input)
  expect(bodies).toHaveLength(1)
  expect(bodies[0].response_format.type).toBe('json_object')
  expect(bodies[0].messages[0].content).toContain('schemaVersion')
})

test('422 field rejections and provider-specific schema constraints permit fallback', async () => {
  for (const error of [
    { message: 'Unsupported parameter', param: 'response_format' },
    { message: 'generation_config.response_schema.properties: should be non-empty for OBJECT type' },
  ]) {
    const { gateway, bodies } = setup((_body, index) => index === 1 ? Response.json({ error }, { status: 422 }) : completion())
    expect((await gateway.extractStructuredData(input)).value).toEqual(valid)
    expect(bodies).toHaveLength(2)
  }
})

for (const status of [400, 401, 403, 408, 429, 500, 503]) test(`unrelated HTTP ${status} does not authorize fallback`, async () => {
  const { gateway, bodies } = setup(() => rejected(status === 400 ? 'The prompt is too long' : 'response_format is unsupported', status))
  await expect(gateway.extractStructuredData(input)).rejects.toThrow()
  expect(bodies).toHaveLength(1)
})

test('fallback is bounded to three rejected requests and rechecks ownership before each', async () => {
  let checks = 0
  const { gateway, bodies } = setup(() => rejected('response_format is not supported'))
  await expect(gateway.extractStructuredData({ ...input, beforeCall: async () => { checks++ } })).rejects.toThrow()
  expect(bodies).toHaveLength(3)
  expect(checks).toBe(3)
})

test('ownership loss prevents the fallback request', async () => {
  let checks = 0
  const { gateway, bodies } = setup(() => rejected('response_format is not supported'))
  await expect(gateway.extractStructuredData({ ...input, beforeCall: async () => { if (++checks === 2) throw new Error('OWNER_LOST') } })).rejects.toThrow('OWNER_LOST')
  expect(bodies).toHaveLength(1)
})

for (const invalid of [{ ...valid, schemaVersion: 3 }, { ...valid, count: 0 }, { ...valid, score: 0 }]) test(`local contracts reject fallback data: ${JSON.stringify(invalid)}`, async () => {
  const { gateway, bodies, traces } = setup((_body, index) => index === 1 ? rejected('Invalid schema for response_format') : completion(JSON.stringify(invalid)))
  const error = await gateway.extractStructuredData(input).catch((error: unknown) => error)
  expect(error).toBeInstanceOf(Error)
  expect(bodies).toHaveLength(2)
  expect(scriptModelFailureUsage(error)).toMatchObject({ promptTokens: 11, completionTokens: 7 })
  expect(traces).toHaveLength(1)
  expect(traces[0]?.errorCode).toBe('SCRIPT_MODEL_OUTPUT_INVALID')
  expect((error as Error).message).toBe('SCRIPT_MODEL_OUTPUT_INVALID')
})

for (const success of [true, false]) test(`BYOK fallback stays on the account's connection and sanitizes final errors: success=${success}`, async () => {
  const requests: SafeCredentialRequest[] = [], traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
  const resolved: unknown[] = []
  const factory = new OpenAiCompatibleScriptModelFactory({ apiKey: 'platform-key', baseUrl: 'https://platform.test/v1', mainModel: 'platform', providerName: 'system', timeoutMs: 2_000,
    fetch: (async () => { throw new Error('Must not use platform credentials') }) as unknown as typeof fetch })
  const pool = accountPoolResolver([{ ...llmConnection('pinned', { baseUrl: 'https://user-provider.test/v1', mainModel: 'user-model', apiKey: 'private-test-key' }), credentialVersionId: 'version-pinned' }])
  const resolver = new ScriptModelBindingResolver({ ...pool.resolver, async resolveActive(args: Parameters<AiCredentialResolver['resolveActive']>[0]) {
    resolved.push(args)
    return pool.resolver.resolveActive(args)
  } } as unknown as AiCredentialResolver, factory, { async request(request) {
    requests.push(request)
    const response = success && requests.length === 2 ? completion() : rejected('response_format is not supported; private-provider-debug')
    return { status: response.status, headers: { 'content-type': 'application/json' }, body: Buffer.from(await response.arrayBuffer()) }
  } })
  const gateway = new AiSdkScriptModelGateway(factory, { async record(value) { traces.push(value) } }, resolver)
  const result = await gateway.extractStructuredData({ ...input, credentialBinding: { source: 'user' } }).catch((error: unknown) => error)
  expect(resolved).toEqual([{ accountId: 'account', capability: 'llm', provider: 'openai_compatible' }])
  expect(requests).toHaveLength(success ? 2 : 3)
  for (const request of requests) {
    expect(request.url).toBe('https://user-provider.test/v1/chat/completions')
    expect(request.headers?.authorization).toBe('Bearer private-test-key')
    expect(JSON.parse(String(request.body)).model).toBe('user-model')
  }
  if (success) expect(result).toMatchObject({ value: valid })
  else {
    expect(result).toBeInstanceOf(Error)
    expect(String(result)).not.toContain('private-provider-debug')
    expect(JSON.stringify(result)).not.toContain('private-test-key')
    expect(traces[0]?.responseText).toBe('')
  }
  expect(traces).toHaveLength(1)
  expect(traces[0]).toMatchObject({ credentialSource: 'user', credentialVersionId: 'version-pinned' })
})

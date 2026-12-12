import { afterEach, describe, expect, test } from 'bun:test'
import { SystemProviderConfigSchema, type SystemProvider } from '@mina/contracts/modules/admin'
import type { Task } from '@mina/contracts/modules/tasks'
import { OPENAI_GPT_IMAGE_2_5_FLARE_MODEL } from '@mina/contracts/modules/tasks/image-model-params'
import type { AuthActor } from '../accounts/auth-context'
import type { AiCredentialResolver, ResolvedUserCredential } from '../ai-credentials/credential-resolver'
import { platformChannelsFixture } from '../../test/doubles/ai-routing/platform-channels-fixture'
import { FakeSystemSettingsRepository } from '../../test/doubles/system-settings/fake-system-settings.repository'
import { standaloneRoutingRuntime } from '../ai-routing/routing-runtime'
import { CallerRegistry } from '../tasks/api-formats/caller-registry'
import { registerModelCallers } from '../tasks/api-formats/register-callers'
import { withTaskExecutionBinding, withTaskRoute } from '../tasks/execution-binding'
import { GoogleVeoSpec } from '../tasks/models/google/veo.spec'
import { ModelRegistry } from '../tasks/models/model-registry'
import { OpenAiGptImageSpec } from '../tasks/models/openai/gpt-image.spec'
import { VolcengineSeedreamProSpec } from '../tasks/models/volcengine/seedream-pro.spec'
import { ChannelSelector } from '../tasks/routing/channel-selector'
import { ProviderRouter } from '../tasks/routing/provider-router'
import { AiChatModelBindingResolver, OpenAiCompatibleChatModelFactory } from '../chat/ai-chat-provider'
import { OpenAiCompatibleScriptModelFactory, ScriptModelBindingResolver } from '../screenwriting/capability/ai-sdk-model-gateway'
import { SystemSettingsService } from './system-settings.service'

const originalFetch = globalThis.fetch
const actor: AuthActor = { userId: 'admin', accountId: 'account', role: 'admin' }
const defaults = SystemProviderConfigSchema.parse({ mainModel: 'old-writer' })
const media = { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [] }
const system = { resolveSystem: async (input: { capability: string; expectedProvider?: string }) => ({ source: 'system', billingMode: 'platform_credit', capability: input.capability, provider: input.expectedProvider }) } as unknown as AiCredentialResolver

function setup() {
  const settings = new SystemSettingsService(new FakeSystemSettingsRepository(), { google: defaults, volcengine: defaults, openai: defaults, llm: defaults }, true, ['http://localhost:3000'])
  const channels = platformChannelsFixture(settings)
  const runtime = standaloneRoutingRuntime()
  const routes = (credentials: AiCredentialResolver = system) => new ChannelSelector({ callers: registerModelCallers(new CallerRegistry()), credentials, channels: channels.directory, settings, planner: runtime })
  const channelId = async (provider: SystemProvider, name: string) =>
    (await channels.service.overview(actor)).items.find(item => item.provider === provider)!.channels.find(channel => channel.name === name)!.id
  return { settings, channels, runtime, routes, channelId }
}
const task = (spec: { key: { kind: 'image_generation' | 'video_generation'; provider: string; model: string }; prepareConfig: VolcengineSeedreamProSpec['prepareConfig'] }, overrides: Partial<Task> = {}): Task => ({
  id: 'task', accountId: 'account', provider: spec.key.provider, model: spec.key.model, kind: spec.key.kind,
  mode: spec.key.kind === 'image_generation' ? 'sync' : 'async', status: 'running', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  cost: { estimatedCost: 0, usage: { amount: 1, metric: spec.key.kind === 'image_generation' ? 'image' : 'duration_second' } },
  config: spec.prepareConfig({ draft: { kind: spec.key.kind, provider: spec.key.provider, model: spec.key.model, prompt: 'waves', params: {} }, media }),
  ...overrides,
})
afterEach(() => { globalThis.fetch = originalFetch })

describe('live provider configuration', () => {
  test('a BYOK call waits only as long as the administrator allows that provider, and its timeout says so', async () => {
    const subject = setup()
    await subject.settings.save(actor, 'openai', { expectedRevision: 0, config: { ...defaults, timeoutMs: 1000 } })
    // Never answers: only the configured deadline can end the request.
    globalThis.fetch = ((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    })) as typeof fetch
    const credential: ResolvedUserCredential = { source: 'user', billingMode: 'byok', accountId: 'account', credentialId: 'credential', credentialVersionId: 'version', capability: 'image', provider: 'openai', apiKey: 'user-key',
      providerConfig: { provider: 'openai', capability: 'image', allowedModels: [], modelAliases: {} } }
    const byok = { resolveActive: async () => ({ source: 'user', billingMode: 'byok', members: [{ credentialId: 'credential', credentialVersionId: 'version', provider: 'openai', weight: 100, providerConfig: credential.providerConfig, open: () => credential }] }) } as unknown as AiCredentialResolver
    const registry = new ModelRegistry(); const spec = new OpenAiGptImageSpec(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL); registry.register(spec)
    const startedAt = Date.now()
    await expect(new ProviderRouter(registry, subject.routes(byok)).start(withTaskExecutionBinding(task(spec), { source: 'user' })))
      .rejects.toMatchObject({ providerCode: 'TimeoutError', requestTimeoutMs: 1000 })
    expect(Date.now() - startedAt).toBeLessThan(5000)
  })

  test('a submitted video polls its own channel with that channel’s latest key and address', async () => {
    const subject = setup(); const calls: Array<{ url: string; key: string | null }> = []
    globalThis.fetch = (async (url, init) => { calls.push({ url: String(url), key: new Headers(init?.headers).get('x-goog-api-key') }); return Response.json({ name: 'operations/video-1', done: false }) }) as typeof fetch
    await subject.channels.service.createChannel(actor, 'google', { name: 'Video relay', upstream: 'custom', apiKey: 'first-video-key', baseUrl: 'https://relay.example' })
    const id = await subject.channelId('google', 'Video relay')
    const registry = new ModelRegistry(); const spec = new GoogleVeoSpec('veo-3.1-generate-preview'); registry.register(spec)
    const router = new ProviderRouter(registry, subject.routes())
    const submitted = withTaskExecutionBinding(task(spec), { source: 'system' })
    const started = await router.start(submitted)
    expect(started.route).toEqual({ source: 'system', channelId: id })
    await subject.channels.service.updateChannel(actor, id, { expectedRevision: 1, apiKey: 'rotated-video-key', baseUrl: 'https://updated.example' })
    await router.poll(withTaskRoute({ ...submitted, externalTaskId: 'operations/video-1' }, started.route))
    expect(calls[0]).toMatchObject({ key: 'first-video-key', url: 'https://relay.example/v1beta/models/veo-3.1-generate-preview:predictLongRunning' })
    expect(calls[1]).toMatchObject({ key: 'rotated-video-key', url: 'https://updated.example/v1beta/operations/video-1' })
  })

  test('image execution uses the channel’s model names, and a model switched off is refused before any request', async () => {
    const subject = setup(); let request: { model: string; key: string | null } | undefined
    globalThis.fetch = (async (_url, init) => { request = { model: JSON.parse(String(init?.body)).model, key: new Headers(init?.headers).get('authorization') }; return Response.json({ data: [{ url: 'https://media.example/image.png' }] }) }) as typeof fetch
    const registry = new ModelRegistry(); const spec = new VolcengineSeedreamProSpec(); registry.register(spec)
    await subject.channels.service.createChannel(actor, 'volcengine', { name: 'Private endpoint', apiKey: 'image-specific-key', models: [spec.key.model], modelAliases: { [spec.key.model]: 'ep-private-image' } })
    const router = new ProviderRouter(registry, subject.routes())
    await router.start(withTaskExecutionBinding(task(spec), { source: 'system' }))
    expect(request).toEqual({ model: 'ep-private-image', key: 'Bearer image-specific-key' })
    await subject.settings.save(actor, 'volcengine', { expectedRevision: 0, config: { ...defaults, imageModels: ['doubao-seedream-5-5-261028'] } })
    request = undefined
    await expect(router.start(withTaskExecutionBinding(task(spec), { source: 'system' }))).rejects.toMatchObject({ code: 'SYSTEM_MODEL_DISABLED' })
    expect(request).toBeUndefined()
  })

  test('new script and assistant bindings route the updated model tiers through the language channels', async () => {
    const subject = setup(); const transport = { async request(): Promise<never> { throw new Error('No network call expected') } }
    const routing = { directory: subject.channels.directory, runtime: subject.runtime }
    const chat = new AiChatModelBindingResolver(system, new OpenAiCompatibleChatModelFactory({ apiKey: undefined, baseUrl: undefined, model: undefined, providerName: 'fallback' }), transport, undefined, 120000, subject.settings, undefined, undefined, routing)
    const script = new ScriptModelBindingResolver(system, new OpenAiCompatibleScriptModelFactory({ providerName: 'fallback', timeoutMs: 120000 }), transport, undefined, 120000, subject.settings, undefined, undefined, routing)
    await subject.settings.save(actor, 'llm', { expectedRevision: 0, config: { ...defaults, mainModel: 'script-new', chatModel: 'chat-new', fastModel: 'fast-new', judgeModel: 'judge-new', timeoutMs: 240000 } })
    await subject.channels.service.createChannel(actor, 'llm', { name: 'Writers', apiKey: 'new-llm-key', baseUrl: 'https://llm.example/v1', weight: 3 })
    await subject.channels.service.createChannel(actor, 'llm', { name: 'Backup', apiKey: 'backup-llm-key', baseUrl: 'https://backup.example/v1', weight: 1 })
    const binding = await chat.resolve({ accountId: 'account', credentialSource: 'system' })
    const model = binding.modelFactory.createModel(); expect(typeof model === 'object' && model.modelId).toBe('chat-new')
    expect(binding.modelFactory.timeoutMs?.()).toBe(240000)
    expect(binding.modelFactory.concurrencySlots?.()).toEqual([undefined, undefined])
    const runtime = await script.resolve('account', { source: 'system' })
    expect(runtime.factory.modelId('main')).toBe('script-new'); expect(runtime.factory.modelId('fast')).toBe('fast-new'); expect(runtime.factory.modelId('judge')).toBe('judge-new'); expect(runtime.factory.timeoutMs()).toBe(240000)
  })
})

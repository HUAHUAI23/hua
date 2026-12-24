import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import * as PiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { Config as DbConfig, HuaDatabase, openTestDatabase } from '@hua/db'
import { newConnectionId } from '@hua/ids'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as connections from '../src/index.ts'

const DEFAULTS: connections.ChatModelLimitDefaults = {
  maxInputTokens: 64_000,
  maxOutputTokens: 4_096,
}

class CustomAdapter extends LlmAdapter {
  constructor(private readonly resolver: (provider: string, model: string) => LlmResolvedModelInfo) {
    super()
  }

  override async listModels(provider: string) {
    return [{ provider, id: 'custom-model', name: 'Custom Model', inputModalities: ['text'] as const }]
  }

  override async resolveModel(provider: string, model: string) {
    return this.resolver(provider, model)
  }

  override async * stream(): AsyncIterable<StreamChunk> {
    throw new Error('CustomAdapter only serves model metadata')
  }
}

describe('chat model pricing, persistence, limits, and Remote API', () => {
  it('resolves built-in catalog pricing, vision capability, and limits across catalog and BYOK routes', async () => {
    const ctx = new Context()
    const database = openTestDatabase()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    onTestFinished(() => { database.cleanup() })
    ctx.provide('huaDb', database.database)
    ctx.provide('credentials', {
      resolve: async () => ({ source: 'keychain', value: 'test-key' }),
      describe: async () => ({ configured: true, writable: true, source: 'keychain', masked: '••••1234' }),
    })
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(connections)
    await ctx.plugin(PiAi, {
      providers: {
        openai: { apiKeyEnv: 'OPENAI_API_KEY' },
        deepseek: { apiKeyEnv: 'DEEPSEEK_API_KEY' },
      },
    })

    const gpt4o = await connections.resolveChatModelRoute(ctx, { provider: 'openai', model: 'gpt-4o' }, DEFAULTS)
    expect(gpt4o.modelKey).toBe('openai/gpt-4o')
    expect(gpt4o.priceSource).toBe('builtin')
    expect(gpt4o.price.currency).toBe('USD')
    expect(gpt4o.price.input).toBeGreaterThan(0)
    expect(gpt4o.price.output).toBeGreaterThan(0)
    expect(gpt4o.vision).toBe(true)
    expect(gpt4o.limits).toEqual({
      contextWindow: 128_000,
      modelMaxOutputTokens: 16_384,
      maxInputTokens: 64_000,
      maxOutputTokens: 4_096,
    })

    const deepseekFlash = await connections.resolveChatModelRoute(
      ctx,
      { provider: 'deepseek', model: 'deepseek-flash' },
      DEFAULTS,
    )
    expect(deepseekFlash.priceSource).toBe('builtin')
    expect(deepseekFlash.price.currency).toBe('USD')
    expect(deepseekFlash.price.input).toBeGreaterThan(0)
    expect(deepseekFlash.vision).toBe(true)

    // Register a Hua BYOK connection pointing to api.openai.com with gpt-4o (registered as hua-<id>).
    const byokId = newConnectionId()
    ctx.connections.upsert({
      id: byokId,
      kind: 'llm',
      source: 'byok',
      upstream: 'My OpenAI Account',
      format: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      secretRef: 'MY_OPENAI_KEY',
      models: ['gpt-4o'],
      weight: 1,
      enabled: true,
      health: 'healthy',
      healthScore: 1,
    })
    const byokProvider = `hua-${byokId}`
    const byokResolved = await connections.resolveChatModelRoute(
      ctx,
      { provider: byokProvider, model: 'gpt-4o' },
      DEFAULTS,
    )
    expect(byokResolved.priceSource).toBe('builtin')
    expect(byokResolved.price).toEqual(gpt4o.price)
    expect(byokResolved.vision).toBe(true)
    expect(byokResolved.limits.contextWindow).toBe(128_000)
    expect(connections.listVisionChatModels(ctx, { provider: byokProvider, model: 'gpt-4o' }))
      .toContain(`${byokProvider}/gpt-4o`)
  })

  it('treats built-in catalog zero prices (NO_COST) and unknown models as missing price with model identifier', async () => {
    const ctx = new Context()
    const database = openTestDatabase()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    onTestFinished(() => { database.cleanup() })
    ctx.provide('huaDb', database.database)
    ctx.provide('credentials', { resolve: async () => ({ source: 'keychain', value: 'test-key' }) })
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(connections)
    await ctx.plugin(PiAi, {
      providers: {
        nvidia: { apiKeyEnv: 'NVIDIA_API_KEY' },
        local: {
          apiKeyEnv: 'LOCAL_KEY',
          api: 'openai-completions',
          baseURL: 'http://127.0.0.1:11434/v1',
          models: [{ id: 'my-unlisted-model', contextWindow: 32_768, maxTokens: 4_096 }],
        },
      },
    })

    // Built-in catalog entry with NO_COST (0/0/0/0) -> rejected as unknown price, never free!
    expect(ctx.connections.getModelPrice('nvidia', 'minimaxai/minimax-m3.1-flash')).toEqual({
      provider: 'nvidia',
      model: 'minimaxai/minimax-m3.1-flash',
      modelKey: 'nvidia/minimaxai/minimax-m3.1-flash',
    })
    await expect(connections.resolveChatModelRoute(
      ctx,
      { provider: 'nvidia', model: 'minimaxai/minimax-m3.1-flash' },
      DEFAULTS,
    )).rejects.toMatchObject({
      code: 'HUA_LLM_PRICE_UNAVAILABLE',
      provider: 'nvidia',
      model: 'minimaxai/minimax-m3.1-flash',
      modelKey: 'nvidia/minimaxai/minimax-m3.1-flash',
    })

    // Uncatalogued custom model with no user price -> rejected with exact modelKey.
    await expect(connections.resolveChatModelRoute(
      ctx,
      { provider: 'local', model: 'my-unlisted-model' },
      DEFAULTS,
    )).rejects.toMatchObject({
      code: 'HUA_LLM_PRICE_UNAVAILABLE',
      provider: 'local',
      model: 'my-unlisted-model',
      modelKey: 'local/my-unlisted-model',
    })
  })

  it('persists user CNY/USD prices and explicit 0 across restarts, overriding built-in prices via Remote', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hua-llm-price-'))
    onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })
    const dbPath = join(dir, 'hua.db')

    const openInstance = async () => {
      const database = HuaDatabase.open({
        ...DbConfig({}),
        path: dbPath,
        backupDirectory: `${dbPath}.backups`,
      })
      const ctx = new Context()
      ctx.provide('huaDb', database)
      ctx.provide('credentials', {
        resolve: async () => ({ source: 'keychain', value: 'test-key' }),
        describe: async () => ({ configured: true, writable: true, source: 'keychain' }),
      })
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(connections)
      await ctx.plugin(PiAi, {
        providers: {
          openai: { apiKeyEnv: 'OPENAI_API_KEY' },
          local: {
            apiKeyEnv: 'LOCAL_KEY',
            api: 'openai-completions',
            baseURL: 'http://127.0.0.1:11434/v1',
            models: [{ id: 'qwen-local', contextWindow: 32_768, maxTokens: 4_096 }],
          },
        },
      })
      const remote: unknown = ctx.get('connectionsRemote')
      if (!(remote instanceof connections.ConnectionsRemoteController)) {
        throw new Error('Expected ConnectionsRemoteController to be mounted')
      }
      return {
        ctx,
        remote,
        close: async () => {
          await ctx.fiber.dispose()
          database.close()
        },
      }
    }

    const first = await openInstance()
    try {
      // Initially uses built-in USD price for openai/gpt-4o.
      const initialView = first.remote.getModelPrice('openai', 'gpt-4o')
      expect(initialView.effective?.source).toBe('builtin')
      expect(initialView.effective?.currency).toBe('USD')
      expect(initialView.user).toBeUndefined()
      expect(initialView.builtin).toBeDefined()

      // User saves a CNY override -> wins over built-in USD price.
      const savedCny = first.remote.saveModelPrice({
        provider: 'openai',
        model: 'gpt-4o',
        currency: 'CNY',
        input: 18,
        output: 72,
        cacheRead: 9,
      })
      expect(savedCny.effective).toEqual({
        currency: 'CNY',
        input: 18,
        output: 72,
        cacheRead: 9,
        cacheWrite: 18,
        source: 'user',
      })
      expect(savedCny.builtin?.currency).toBe('USD')

      // User explicitly saves 0 for local model -> accepted as free (0 cost).
      const savedZero = first.remote.saveModelPrice({
        provider: 'local',
        model: 'qwen-local',
        currency: 'CNY',
        input: 0,
        output: 0,
      })
      expect(savedZero.effective).toEqual({
        currency: 'CNY',
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        source: 'user',
      })

      const resolvedZero = await connections.resolveChatModelRoute(
        first.ctx,
        { provider: 'local', model: 'qwen-local' },
        DEFAULTS,
      )
      expect(resolvedZero.priceSource).toBe('user')
      expect(resolvedZero.price).toEqual({
        currency: 'CNY',
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      })
    } finally {
      await first.close()
    }

    // Reopen SQLite database: verify persistence across restart and removal fallback.
    const second = await openInstance()
    try {
      expect(second.remote.listModelPrices().map(row => row.modelKey)).toEqual([
        'local/qwen-local',
        'openai/gpt-4o',
      ])
      const overridden = await connections.resolveChatModelRoute(
        second.ctx,
        { provider: 'openai', model: 'gpt-4o' },
        DEFAULTS,
      )
      expect(overridden.priceSource).toBe('user')
      expect(overridden.price.currency).toBe('CNY')
      expect(overridden.price.input).toBe(18)

      // Update to USD override.
      second.remote.saveModelPrice({
        provider: 'openai',
        model: 'gpt-4o',
        currency: 'USD',
        input: 3,
        output: 12,
      })
      const updatedUsd = await connections.resolveChatModelRoute(
        second.ctx,
        { provider: 'openai', model: 'gpt-4o' },
        DEFAULTS,
      )
      expect(updatedUsd.price).toEqual({
        currency: 'USD',
        input: 3,
        output: 12,
        cacheRead: 3,
        cacheWrite: 3,
      })

      // Remove user override -> falls back to built-in catalog price.
      const afterRemove = second.remote.removeModelPrice('openai', 'gpt-4o')
      expect(afterRemove.user).toBeUndefined()
      expect(afterRemove.effective?.source).toBe('builtin')
      expect(afterRemove.effective?.currency).toBe('USD')
      expect(afterRemove.effective?.input).toBe(2.5)
    } finally {
      await second.close()
    }
  })

  it('rejects models missing contextWindow, missing output token cap, or having unusable window', async () => {
    const ctx = new Context()
    const database = openTestDatabase()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    onTestFinished(() => { database.cleanup() })
    ctx.provide('huaDb', database.database)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(connections)

    ctx.llm.registerAdapter(['custom'], new CustomAdapter((provider, model) => {
      if (model === 'no-context') {
        return { provider, id: model, name: 'No Context', defaultMaxTokens: 4_096 }
      }
      if (model === 'no-max-output') {
        return { provider, id: model, name: 'No Max Output', context: { contextWindow: 32_768 } }
      }
      if (model === 'tiny-window') {
        return { provider, id: model, name: 'Tiny', context: { contextWindow: 1_024 }, defaultMaxTokens: 1_024 }
      }
      return {
        provider,
        id: model,
        name: 'Complete',
        inputModalities: ['text'],
        context: { contextWindow: 16_384 },
        defaultMaxTokens: 2_048,
      }
    }))

    for (const model of ['no-context', 'no-max-output', 'tiny-window', 'ok']) {
      ctx.connections.saveModelPrice({ provider: 'custom', model, currency: 'USD', input: 1, output: 2 })
    }

    for (const badModel of ['no-context', 'no-max-output', 'tiny-window']) {
      await expect(connections.resolveChatModelRoute(ctx, { provider: 'custom', model: badModel }, DEFAULTS))
        .rejects.toMatchObject({
          code: 'HUA_LLM_LIMITS_UNAVAILABLE',
          provider: 'custom',
          model: badModel,
          modelKey: `custom/${badModel}`,
        })
    }

    const ok = await connections.resolveChatModelRoute(ctx, { provider: 'custom', model: 'ok' }, DEFAULTS)
    expect(ok.limits).toEqual({
      contextWindow: 16_384,
      modelMaxOutputTokens: 2_048,
      maxInputTokens: 14_336,
      maxOutputTokens: 2_048,
    })
  })
})

describe('settings price list', () => {
  it('lists every registered chat model with its price source and keeps unlisted user prices removable', async () => {
    const ctx = new Context()
    const database = openTestDatabase()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    onTestFinished(() => { database.cleanup() })
    ctx.provide('huaDb', database.database)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(connections)
    const local = new CustomAdapter((provider, model) => ({ provider, id: model, name: model }))
    local.providerInfo = provider => ({ id: provider, name: 'Local provider' })
    ctx.llm.registerAdapter(['local-provider'], local)
    ctx.connections.saveModelPrice({ provider: 'gone', model: 'old-model', currency: 'CNY', input: 1, output: 2 })

    const unknown = await connections.listChatModelPrices(ctx, ctx.connections, [])
    expect(unknown.map(item => [item.providerName, item.modelKey, item.effective?.source])).toEqual([
      ['Local provider', 'local-provider/custom-model', undefined],
      ['gone', 'gone/old-model', 'user'],
    ])

    ctx.connections.saveModelPrice({ provider: 'local-provider', model: 'custom-model', currency: 'USD', input: 0, output: 0 })
    const free = await connections.listChatModelPrices(ctx, ctx.connections, [])
    expect(free.find(item => item.model === 'custom-model')?.effective).toMatchObject({ input: 0, source: 'user' })
  })

  it('orders models without a price first, then user-priced, then built-in', async () => {
    const ctx = new Context()
    const database = openTestDatabase()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    onTestFinished(() => { database.cleanup() })
    ctx.provide('huaDb', database.database)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(connections)
    const adapter = new CustomAdapter((provider, model) => ({ provider, id: model, name: model }))
    adapter.providerInfo = provider => ({ id: provider, name: provider === 'openai' ? 'Alpha' : 'Zeta' })
    adapter.listModels = async provider => (provider === 'openai' ? ['gpt-4.1', 'gpt-4o'] : ['mine', 'unpriced'])
      .map(id => ({ provider, id, name: id, inputModalities: ['text'] as const }))
    ctx.llm.registerAdapter(['openai', 'zeta'], adapter)
    ctx.connections.saveModelPrice({ provider: 'zeta', model: 'mine', currency: 'CNY', input: 1, output: 2 })
    ctx.connections.saveModelPrice({ provider: 'openai', model: 'gpt-4o', currency: 'CNY', input: 1, output: 2 })

    const entries = await connections.listChatModelPrices(ctx, ctx.connections, [])

    expect(entries.map(item => [item.modelKey, item.effective?.source])).toEqual([
      ['zeta/unpriced', undefined],
      ['openai/gpt-4o', 'user'],
      ['zeta/mine', 'user'],
      ['openai/gpt-4.1', 'builtin'],
    ])
  })

  it('reports a missing price on a cold model and resolves user-priced models without a prior call', async () => {
    const database = openTestDatabase()
    onTestFinished(() => { database.cleanup() })
    const boot = async (huaDb: HuaDatabase) => {
      const ctx = new Context()
      onTestFinished(async () => { await ctx.fiber.dispose() })
      ctx.provide('huaDb', huaDb)
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(connections)
      ctx.llm.registerAdapter(['local'], new CustomAdapter((provider, model) => ({
        provider, id: model, name: model, context: { contextWindow: 32_000 }, defaultMaxTokens: 4_000,
      })))
      return ctx
    }
    const selection = { provider: 'local', model: 'custom-model' }
    const first = await boot(database.database)
    expect(() => connections.resolveChatModelRouteSync(first, selection, DEFAULTS))
      .toThrow(expect.objectContaining({ code: 'HUA_LLM_PRICE_UNAVAILABLE' }))

    first.connections.saveModelPrice({ ...selection, currency: 'CNY', input: 1, output: 2 })
    await vi.waitFor(() => {
      expect(connections.resolveChatModelRouteSync(first, selection, DEFAULTS).priceSource).toBe('user')
    })

    // A second handle on the same file stands for the next Host process.
    const reopened = HuaDatabase.open({ ...DbConfig({}), path: database.path, backupDirectory: join(dirname(database.path), 'backups') })
    onTestFinished(() => { reopened.close() })
    const restarted = await boot(reopened)
    await vi.waitFor(() => {
      expect(connections.resolveChatModelRouteSync(restarted, selection, DEFAULTS).priceSource).toBe('user')
    })
  })

  it('falls back to BYOK connection models when a provider catalog cannot be read', async () => {
    const ctx = new Context()
    const database = openTestDatabase()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    onTestFinished(() => { database.cleanup() })
    ctx.provide('huaDb', database.database)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(connections)
    const id = newConnectionId()
    const adapter = new CustomAdapter((provider, model) => ({ provider, id: model, name: model }))
    adapter.listModels = async () => { throw new Error('catalog unavailable') }
    ctx.llm.registerAdapter([`hua-${id}`], adapter)

    const record: connections.ConnectionRecord = {
      id, kind: 'llm', source: 'byok', upstream: 'My relay', format: 'openai-compatible',
      baseUrl: 'https://relay.example/v1', secretRef: 'RELAY_KEY', models: ['relay-model'],
      weight: 1, enabled: true, health: 'healthy', healthScore: 1,
    }

    const entries = await connections.listChatModelPrices(ctx, ctx.connections, [record])
    expect(entries).toMatchObject([{ modelKey: `hua-${id}/relay-model`, model: 'relay-model' }])
  })
})

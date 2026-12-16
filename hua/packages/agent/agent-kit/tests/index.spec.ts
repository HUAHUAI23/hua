import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeDefinitionFixture, executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { assert, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as kit from '../src/index.ts'

async function setup() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(kit)
  return ctx
}

const input = {
  callId: ToolCallId('generate-1'), name: 'test_image',
  arguments: { count: 2 }, signal: new AbortController().signal,
}

function fixture(sideEffect: 'read' | 'draft' | 'spend' = 'spend') {
  const execute = vi.fn(async () => 'ready')
  const estimate = vi.fn(async (count: number) => ({ amount: count, currency: 'USD', metrics: { count } }))
  const tool = kit.defineHuaTool({
    name: input.name, description: 'Test image',
    parameters: { count: { type: 'integer', required: true } },
    hua: sideEffect === 'spend'
      ? { sideEffect, kind: 'job', requires: ['canvas'], produces: ['image'], estimate: args => estimate(args.count) }
      : { sideEffect, kind: 'instant' },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) },
    execute,
  })
  return { tool, estimate, execute }
}

describe('Hua tool registry', () => {
  it('registers metadata with the visible definition and removes both on disposal', async () => {
    const ctx = await setup()
    const { tool } = fixture()
    const unregister = ctx.huaTools.register(tool)
    expect(ctx.huaTools.get(tool.name)).toMatchObject({
      sideEffect: 'spend', kind: 'job', requires: ['canvas'], produces: ['image'],
    })
    expect(ctx.huaTools.list()).toEqual([tool])
    expect(() => ctx.huaTools.register(fixture('read').tool)).toThrow()
    expect(ctx.huaTools.get(tool.name)).toBe(tool.hua)
    unregister()
    expect(ctx.huaTools.get(tool.name)).toBeUndefined()
    expect(ctx.tools.get(tool.name)).toBeUndefined()
    expect(ctx.huaTools.list()).toEqual([])
  })

  it('supports registration and lookup with only huaTools injected until contributor unload', async () => {
    const ctx = await setup()
    const { tool } = fixture()
    const plugin = ctx.plugin({
      inject: ['huaTools'],
      apply(scoped) {
        scoped.huaTools.register(tool)
        expect(scoped.huaTools.get(tool.name)).toBe(tool.hua)
        expect(scoped.huaTools.list()).toEqual([tool])
      },
    })
    await plugin
    expect(ctx.huaTools.get(tool.name)).toBeDefined()
    await plugin.dispose()
    expect(ctx.huaTools.get(tool.name)).toBeUndefined()
  })

  it('keeps Agent registrations local and restores the global definition on disposal', async () => {
    const ctx = await setup()
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(SessionId('agent-kit'))
    const global = fixture('read').tool
    const local = fixture('spend').tool
    ctx.huaTools.register(global)
    const registry = agent.ctx.get('huaTools')
    assert.isDefined(registry)
    const unregister = registry.register(local)
    expect(ctx.huaTools.get(local.name, agent)).toBe(local.hua)
    expect(ctx.huaTools.list(agent)).toEqual([local])
    expect(ctx.huaTools.list()).toEqual([global])
    unregister()
    expect(ctx.huaTools.get(local.name, agent)).toBe(global.hua)
  })

  it('rejects registration when the caller has isolated tools without a provider', async () => {
    const ctx = await setup()
    const isolated = ctx.isolate('tools')
    expect(() => isolated.huaTools.register(fixture().tool)).toThrow('tools service')
    expect(ctx.huaTools.list()).toEqual([])
  })

  it.each(['read', 'draft'] as const)('delegates %s calls and renders only the summary', async effect => {
    const ctx = await setup()
    const { tool } = fixture(effect)
    ctx.huaTools.register(tool)
    const result = await executeModelToolFixture(ctx, input)
    expect(result).toMatchObject({ isError: false, content: [{ type: 'text', text: 'ready' }] })
  })
})

describe('spend policy', () => {
  it('runs downstream checks but denies without a policy before estimation or dispatch', async () => {
    const ctx = await setup()
    const { tool, estimate, execute } = fixture()
    const downstream = vi.fn()
    ctx.on('tools/pre-execute', (_exec, next) => { downstream(); return next() })
    ctx.huaTools.register(tool)
    expect(await executeModelToolFixture(ctx, input)).toMatchObject({
      isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } },
    })
    expect(downstream).toHaveBeenCalledOnce()
    expect(estimate).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it('checks the captured definition even if a different tool is visible under its name', async () => {
    const ctx = await setup()
    ctx.huaTools.register(fixture('read').tool)
    const { tool, execute } = fixture()
    expect((await executeDefinitionFixture(ctx, tool, input)).isError).toBe(true)
    ctx.on('tools/pre-execute', async (_exec, next) => {
      await next()
      return { kind: 'allow' as const }
    }, { prepend: true })
    expect((await executeDefinitionFixture(ctx, tool, input)).isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
  })

  it('enforces spend approval through environment wrappers that omit metadata', async () => {
    const ctx = await setup()
    const { tool, execute } = fixture()
    const { hua, ...base } = tool
    const wrapped = { ...base, name: 'wrapped_image', origin: { ...base, origin: tool } }
    ctx.tools.register(wrapped)
    expect(ctx.huaTools.get(wrapped.name)).toBe(hua)
    expect(ctx.huaTools.list()).toEqual([{ ...wrapped, hua }])
    const call = { ...input, name: wrapped.name }
    expect(await executeModelToolFixture(ctx, call)).toMatchObject({
      error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } },
    })
    ctx.on('tools/pre-execute', async (_exec, next) => {
      await next()
      return { kind: 'allow' as const }
    }, { prepend: true })
    expect((await executeModelToolFixture(ctx, call)).isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
  })

  it('stops searching a cyclic origin chain with no Hua definition', async () => {
    const ctx = await setup()
    const { hua: _hua, ...base } = fixture('read').tool
    ctx.tools.register({ ...base, get origin() { return this } })
    expect(ctx.huaTools.get(base.name)).toBeUndefined()
    expect(ctx.huaTools.list()).toEqual([])
  })

  it('validates arguments before estimation and requires explicit approval for each call', async () => {
    const ctx = await setup()
    const { tool, estimate, execute } = fixture()
    ctx.huaTools.register(tool)
    const approve = vi.fn(async () => false).mockResolvedValueOnce(true)
    ctx.provide('huaSpendPolicy', { approve })
    const invalid = await executeModelToolFixture(ctx, { ...input, arguments: { count: 'two' } })
    expect(invalid).toMatchObject({ isError: true, error: { info: { code: 'INVALID_ARGS' } } })
    expect(estimate).not.toHaveBeenCalled()
    expect(approve).not.toHaveBeenCalled()
    expect((await executeModelToolFixture(ctx, input)).isError).toBe(false)
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({ name: input.name }), {
      amount: 2, currency: 'USD', metrics: { count: 2 },
    })
    expect((await executeModelToolFixture(ctx, input)).isError).toBe(true)
    expect(execute).toHaveBeenCalledOnce()
  })

  it.each(['estimate', 'approve'])('cancels before dispatch when aborted during %s', async stage => {
    const ctx = await setup()
    const { tool, estimate, execute } = fixture()
    const controller = new AbortController()
    if (stage === 'estimate') {
      estimate.mockImplementationOnce(async count => {
        controller.abort()
        return { amount: count, currency: 'USD', metrics: { count } }
      })
    }
    const approve = vi.fn(async () => {
      controller.abort()
      return false
    })
    ctx.huaTools.register(tool)
    ctx.provide('huaSpendPolicy', { approve })
    const result = await executeModelToolFixture(ctx, { ...input, signal: controller.signal })
    expect(result).toMatchObject({ error: { info: { code: 'ABORTED_BEFORE_DISPATCH' } } })
    expect(approve).toHaveBeenCalledTimes(stage === 'estimate' ? 0 : 1)
    expect(execute).not.toHaveBeenCalled()
  })

  it('discards approval when its provider unloads during the call', async () => {
    const ctx = await setup()
    const { tool, execute } = fixture()
    ctx.huaTools.register(tool)
    const remove = ctx.provide('huaSpendPolicy', {
      async approve() {
        remove()
        return true
      },
    })
    expect((await executeModelToolFixture(ctx, input)).isError).toBe(true)
    expect(execute).not.toHaveBeenCalled()
  })

  it('refuses policy failures without disclosing internal diagnostics', async () => {
    const ctx = await setup()
    const { tool, execute } = fixture()
    ctx.huaTools.register(tool)
    ctx.provide('huaSpendPolicy', { async approve() { throw new Error('private details') } })
    const failed = await executeModelToolFixture(ctx, input)
    expect(failed).toMatchObject({ isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
    expect(JSON.stringify(failed)).not.toContain('private details')
    expect(execute).not.toHaveBeenCalled()
  })

  it('preserves downstream refusals without requesting approval', async () => {
    const ctx = await setup()
    const { tool, estimate, execute } = fixture()
    ctx.huaTools.register(tool)
    ctx.provide('huaSpendPolicy', { approve: async () => true })
    ctx.on('tools/pre-execute', async (_exec, next) => {
      await next()
      return { kind: 'deny' as const, reason: 'Blocked by another policy' }
    })
    expect(await executeModelToolFixture(ctx, input)).toMatchObject({ error: { message: 'Blocked by another policy' } })
    expect(estimate).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })
})

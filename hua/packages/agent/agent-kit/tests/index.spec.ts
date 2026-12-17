import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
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
      ? {
        sideEffect, kind: 'job', requires: ['canvas'], produces: ['image'],
        estimate: args => estimate(args.count),
        approvalDetails: async () => ({ target: 'canvas-node', model: 'test-model', quotaSource: 'byok' }),
      }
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

  it('denies spend calls when no spend policy is installed', async () => {
    const ctx = await setup()
    const { tool, execute } = fixture()
    ctx.huaTools.register(tool)

    const result = await executeModelToolFixture(ctx, input)

    expect(result).toMatchObject({
      isError: true,
      error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } },
    })
    expect(execute).not.toHaveBeenCalled()
  })
})

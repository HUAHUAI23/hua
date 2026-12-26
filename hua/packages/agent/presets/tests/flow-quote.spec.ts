/** 通过真实流程与任务服务核对统一定价模型的审批、预留和最终提交。 */
import { ReadableStream } from 'node:stream/web'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as tasks from '@hua/gen-tasks'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { assert, expect, it, vi } from 'vitest'
import { binding, routeResolver } from '../../../generation/gen-tasks/tests/fixture.ts'
import { host } from './host.ts'

it.each([25, 24])('submits a flat-rate flow once at %i credits without adding display parameters to its quote', async amount => {
  const accountId = 'account-1'
  const environment = 'https://api.example.test'
  const connection = { ...binding, source: 'cloud', format: 'openai-images', models: [openAIImageSpec.key] } as const
  const { ctx, open } = await host({
    sessionBudget: { USD: 0, CNY: 0, HUA_CREDIT: 25 },
    async mountTasks(ctx) {
      ctx.provide('sessionController', { resolveAgent: vi.fn() })
      ctx.provide('huaAccount', {
        current: () => ({ accountId, environment }), state: () => ({ phase: 'signed-in' }),
        watch: () => ReadableStream.from([{ phase: 'signed-in' }]),
      })
      ctx.provide('connections', {
        resolveSource: () => connection.source, select: () => connection, list: () => [connection],
        selector: { reportSuccess: vi.fn(), reportFailure: vi.fn(), release: vi.fn() },
      })
      ctx.provide('generationRouteResolver', {
        resolve: (...args: Parameters<typeof routeResolver.resolve>) => ({
          ...routeResolver.resolve(...args), source: connection.source, format: connection.format,
          cloudAccountId: accountId, cloudEnvironment: environment, transport: { request: vi.fn() },
        }),
      })
      await ctx.plugin(tasks)
    },
  })
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const { id: mediaObjectId } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  const start = vi.fn<tasks.TaskCaller['start']>().mockResolvedValue({
    status: 'succeeded', outputs: [{ mediaObjectId }], usage: { images: 1 },
  })
  const key = openAIImageSpec.key
  ctx.generation.registerCaller(connection.format, key, { format: connection.format, key, start })
  const agent = await open('flat-rate')
  const { id } = ctx.canvas.create({ title: '统一定价' })
  ctx.canvas.bindSession(id, agent.session.id)
  const params = { size: '1024x1024', quality: 'medium' }
  const { created: { node } } = ctx.canvas.apply(id, [{
    op: 'add_node', tempId: 'node', node: { nodeType: 'image_generation', title: '分镜', prompt: '雨', model: key, params },
  }], { author: 'person', clientId: 'canvas' })
  assert.isDefined(node)

  let price = 25
  let expiry = Date.now() + 60_000
  ctx.generation.registerCloudQuoter(async ({ metrics }) => ({
    amount: price, currency: 'HUA_CREDIT', metrics, cloud: { accountId, environment, priceVersion: '3', expiresAt: expiry },
  }))
  const approval = vi.spyOn(ctx.approval, 'request').mockImplementation(async () => {
    price = amount
    expiry += 1_000
    return 'allowed-once'
  })
  const result = await executeModelToolFixture(ctx, {
    agent, name: 'flow_run', arguments: { nodeId: node }, callId: ToolCallId('flat-rate'), signal: new AbortController().signal,
  })
  expect(result).toMatchObject({ isError: false })
  expect(approval).toHaveBeenCalledOnce()
  expect(approval.mock.calls[0]?.[0].reason).toContain('规格 size=1024x1024、quality=medium，估算 25 HUA_CREDIT')
  await vi.waitFor(() => { expect(ctx.flows.nodeState(id, node)?.status).toBe('succeeded') })
  expect(start).toHaveBeenCalledOnce()
  expect(start.mock.calls[0]?.[0].config).toMatchObject(params)
  const [task] = ctx.genTasks.list()
  expect(task?.estimate).toMatchObject({ amount: 25, cloud: { expiresAt: expiry } })
  expect(task?.estimate).not.toHaveProperty('spec')
})

import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as canvasYjs from '@hua/canvas-yjs'
import * as connections from '@hua/connections'
import { openTestDatabase } from '@hua/db'
import * as flows from '@hua/flows'
import * as tasks from '@hua/gen-tasks'
import { HuaGenerationService } from '@hua/generation'
import { newConnectionId } from '@hua/ids'
import { arkVendor, createVolcengineArkCallers, volcengineSeedance20Spec, volcengineSeedreamProSpec } from '@hua/generation-volcengine-ark'
import { baseUrl, moderationFlow } from '../../../provider-callers/provider-callers/tests/fixtures/volcengine-ark-seedance.ts'
import { replaySeedreamResponse } from '../../../provider-callers/provider-callers/tests/fixtures/volcengine-ark-seedream.ts'
import { CanvasImages } from '../src/index.ts'

it.each([
  { sample: 'perImageRefusal', code: 'HUA_TASK_SUBMISSION_UNKNOWN' },
  { sample: 'videoPoll', code: 'HUA_GEN_CONTENT_REJECTED' },
  { sample: 'privacy', code: 'HUA_GEN_REAL_PERSON_REJECTED' },
  { sample: 'invalidParameter400', code: 'HUA_GEN_PROVIDER_FAILED' },
] as const)('projects the Ark $sample task onto its canvas node', async ({ sample, code }) => {
  const ctx = new Context()
  const db = openTestDatabase()
  const generation = new HuaGenerationService(undefined, undefined, () => ctx.canvas)
  const ark = createVolcengineArkCallers({ mode: 'real' })
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    ark.dispose()
    generation.dispose()
    db.cleanup()
  })
  const video = sample === 'videoPoll'
  const spec = video ? volcengineSeedance20Spec : volcengineSeedreamProSpec
  const nodeType = video ? 'video_generation' : 'image_generation'
  const caller = ark.callers.find(item => item.key === spec.key)!
  const replies = sample === 'videoPoll' ? moderationFlow.map(item => Response.json(item))
    : sample === 'privacy' ? [Response.json({ error: {
        code: 'InputImageSensitiveContentDetected.PrivacyInformation', message: 'private fixture text',
      } }, { status: 400 })]
    : [replaySeedreamResponse(sample)]
  const request = vi.fn(async () => replies.shift()!)
  ctx.provide('huaDb', db.database)
  ctx.provide('generation', generation)
  ctx.provide('generationRouteResolver', {
    resolve: async (connection: connections.ConnectionRecord, taskId: string, submissionToken: string, signal: AbortSignal) => ({
      taskId, submissionToken, signal, transport: { request }, format: caller.format, baseUrl,
      source: connection.source, connectionId: connection.id,
    }),
  })
  ctx.provide('jobs', {})
  ctx.provide('mediaDerive', {})
  ctx.provide('mediaStore', { registerOwnerKind: () => () => {}, registerOwnerScope: () => () => {} })
  await ctx.plugin(canvasYjs)
  await ctx.plugin(connections)
  ctx.effect(() => ctx.connections.registerGenerationVendor(arkVendor(ark.callers)), 'test.ark-vendor')
  await ctx.plugin(tasks, { pollBackoffMs: [1] })
  await ctx.plugin(flows)
  const connection = ctx.connections.upsert({
    id: newConnectionId(), source: 'byok', kind: spec.kind, upstream: 'volcengine', format: caller.format,
    baseUrl, models: [spec.key], weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  })
  expect(connection).toMatchObject({ vendor: 'volcengine', pluginVendor: true })
  const host = new CanvasImages(ctx)
  const canvasId = ctx.canvas.create({ title: 'Ark' }).id
  const nodeId = ctx.canvas.apply(canvasId, [{
    op: 'add_node', tempId: 'shot', node: { nodeType, title: 'Shot', model: spec.key, prompt: 'Sunrise' },
  }], { author: 'person', clientId: 'local' }).created.shot!
  host.runNode({ canvasId, nodeId })
  const status = sample === 'perImageRefusal' ? 'unknown' : 'failed'
  await vi.waitFor(() => { expect(ctx.flows.nodeState(canvasId, nodeId)?.status).toBe(status) })
  const task = ctx.genTasks.get(ctx.flows.nodeState(canvasId, nodeId)!.genTaskId!)
  const state = host.nodeRunStates({ canvasId })[0]!
  expect(task?.errorCode).toBe(code)
  expect(state).toMatchObject({ nodeId, status, errorCode: code })
  expect(JSON.stringify([task, state])).not.toMatch(/SensitiveContentDetected|private fixture text|画一只猫/)
  expect(request).toHaveBeenCalledTimes(video ? moderationFlow.length : 1)
})

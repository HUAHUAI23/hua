/** 路线 C 的 Host 验收，使用实际 CHN 执行器、Yjs 画布与 FLW，仅模拟模型和任务结算。 */
import { ReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { executeShotsCompileChain, newChainRunId, shotsCompileProtocols } from '@hua/chains'
import { ModelKeySchema } from '@hua/contracts'
import * as flows from '@hua/flows'
import type { GenTask, GenTasks } from '@hua/gen-tasks'
import { newGenTaskId, type CanvasId, type GenTaskId } from '@hua/ids'
import type { EditorDraft } from '@hua/reference-video-local/types'
import type { AssetId, VariantId } from '@hua/story-assets/types'
import { expect, vi } from 'vitest'
import { generatedOutput } from '../../presets/tests/generated-media.ts'

const origin = { author: 'person', clientId: 'local' } as const
const usage = { amount: 0, currency: 'CNY', metrics: {} }

/** @param ctx - 已装载参考片工具的 Host。
 * @param canvasId - 当前会话的画布。
 * @param draft - 写入 DOC 的新分镜或手改版本。
 */
export async function verifyHandoff(ctx: Context, canvasId: CanvasId, draft: EditorDraft) {
  const { documentId, version, shots } = draft
  const variantId = brandString<VariantId>('default')
  const portrait = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const { id: mediaId } = await ctx.mediaStore.importStream(ReadableStream.from([portrait]), { purpose: 'upload' })
  const scope = { kind: 'canvas', id: canvasId } as const
  const video = ModelKeySchema.parse('video')
  const still = ModelKeySchema.parse('still')
  const tasks = new Map<GenTaskId, GenTask>()
  ctx.provide('generation', { spec: (model: string) => {
    const kind = model === video ? 'video' : 'image'
    return { kind, capabilities: { outputKind: kind, supportsFirstFrame: true, maxInputImages: 2, supportsReferenceImages: true } }
  } })
  const create = vi.fn((request: Parameters<GenTasks['create']>[0]) => {
    const task: GenTask = {
      ...request, id: newGenTaskId(), model: request.draft.model, status: 'queued', statusVersion: 1, attempt: 0,
      config: {}, createdAt: 0, updatedAt: 0, deadlineAt: 1, resources: [], estimate: usage,
    }
    tasks.set(task.id, task)
    return task
  })
  ctx.provide('genTasks', { create, get: (id: GenTaskId) => tasks.get(id), list: () => [...tasks.values()], blockSubmission: vi.fn() })
  await ctx.plugin(flows)
  async function compile() {
    const runId = newChainRunId()
    const expectedFingerprint = ctx.canvas.fingerprint(canvasId)
    const doc = ctx.documents.read(documentId)
    expect(doc.version).toBe(version)
    const result = await executeShotsCompileChain({
      scope, idempotencyKey: runId, chain: 'shots_compile', locale: 'zh-Hans',
      intent: {
        canvasId, storyboard: { documentId, version }, assets: { includeImages: true },
        shotIds: shots.map(shot => shot.shotId), video: { model: video, params: {} }, firstFrame: { model: still, params: {} },
        edits: shots.map(shot => ({ shotId: shot.shotId, body: shot.videoPrompt, firstFrame: shot.imagePrompt ?? null })),
      },
    }, {
      runId, compilerVersion: '1', protocols: shotsCompileProtocols['zh-Hans'], signal: new AbortController().signal, progress: vi.fn(),
      model: {
        limits: { maxRepairs: 0, maxInputTokens: 20000, maxTokens: 1000 }, usage,
        streamChainText: async () => 'duration: 5s\n---\n模型建议',
        context: () => ({
          documents: [{ documentId, version, content: doc.content }], media: [],
          video: { outputKind: 'video', supportsFirstFrame: true }, firstFrame: { outputKind: 'image', maxInputImages: 2 },
          shotReferences: { voices: [], uploads: [], assets: [{
            id: brandString<AssetId>('lin'), refKey: 'char_lin', defaultVariantId: variantId,
            variants: [{ id: variantId, refKey: 'var_lin', stateKey: 'base', title: '默认' }],
            images: [{ variantId, refKey: 'img_lin', mediaId, isPrimary: true }],
          }] },
        }),
      },
    })
    if (result.status !== 'succeeded' || result.candidate.chain !== 'shots_compile') throw new Error(JSON.stringify(result))
    const graph = result.candidate.graph
    const nodes = graph.items[1]?.nodes
    expect(nodes).toHaveLength(2)
    expect(nodes?.[0]).toMatchObject({ bindings: [{ mediaObjectId: mediaId }] })
    expect(nodes?.[1]).toHaveProperty('prompt', expect.stringMatching(/雨夜推近$/))
    expect(ctx.canvas.fingerprint(canvasId)).toBe(expectedFingerprint)
    return () => ctx.canvasYjs.insertPlan(canvasId, { scope, canvasId, expectedFingerprint, graph }, { author: 'plan', planRunId: runId })
  }

  const confirm = await compile()
  const receipt = confirm()
  expect(receipt.items).toHaveLength(3)
  expect(create).not.toHaveBeenCalled()
  for (const { groupId } of receipt.items) {
    if (!groupId) throw new Error('缺少镜头分组')
    const run = ctx.flows.run(canvasId, { groupId }, origin)
    for (const model of [still, video]) {
      await vi.waitFor(() => {
        expect([...tasks.values()].filter(task => task.status === 'queued').map(task => task.model)).toEqual([model])
      })
      const task = [...tasks.values()].find(item => item.status === 'queued')
      if (!task) throw new Error('缺少生成任务')
      const output = await generatedOutput(ctx, model === still ? 'image' : 'video')
      const done: GenTask = { ...task, status: 'succeeded', resources: [output] }
      tasks.set(task.id, done)
      ctx.emit('hua/task/settled', done)
    }
    await vi.waitFor(() => {
      expect(ctx.flows.status(run.id).status).toBe('succeeded')
    })
  }
  const nodeId = receipt.items[1]?.nodes[1]?.nodeId
  if (!nodeId) throw new Error('缺少第二镜视频')
  ctx.canvas.apply(canvasId, [{ op: 'update_node', nodeId, patch: { nodeType: 'video_generation', prompt: '画布手改' } }], origin)
  const videos = () => ctx.canvas.read(canvasId).nodes.flatMap(({ id, data }) => data.nodeType === 'video_generation'
    ? [{ id, prompt: data.prompt, versions: data.mediaView.versions }] : [])
  const before = videos()
  expect(before).toHaveLength(3)
  for (const item of before) expect(item.versions).toHaveLength(1)
  expect(before.find(item => item.id === nodeId)?.prompt).toBe('画布手改')
  const updated = (await compile())()
  expect(updated.items[1]?.nodes[1]).toMatchObject({ nodeId, skipReason: 'prompt_edited' })
  expect(videos()).toEqual(before)
  expect(create).toHaveBeenCalledTimes(6)
}

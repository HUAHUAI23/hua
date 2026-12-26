import { createHash } from 'node:crypto'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import * as chains from '@hua/chains'
import * as packs from '@hua/prompt-packs'
import { expect, it, vi } from 'vitest'
import { createChainToolHost, route } from '../../../packages/agent/tool-chains/tests/fixture.ts'
import { movieHost } from '../chains/movie.mts'
import { reply, shotIds, video } from '../chains/samples.mts'
import { prompt as instruction, shots } from '../../../evals/director/rain.ts'

it('雨夜送信从剧本、分镜、可编辑计划到能逐镜解码的 12 秒成片', async () => {
  const started = performance.now()
  const scriptText = '# 雨夜送信\n' + shots.join('。') + '。'
  const drafts = shots.map(text => `duration: 4s\n---\n${text}。`)
  const board = shots.map((text, i) => `#shot ${i + 1} [${shotIds[i]}] - ${text}\n${drafts[i]}`).join('\n\n')
  const { ctx, home, documents, storyAssets, styleProfiles, startJob, openAgent, invoke } =
    await createChainToolHost({ mountChains: false })
  ctx.provide('jobs', { start: startJob })
  ctx.provide('documents', documents)
  ctx.provide('storyAssets', storyAssets)
  ctx.provide('styleProfiles', styleProfiles)
  ctx.provide('generation', { spec: () => ({
    key: video.model, kind: 'video', displayName: '视频', apiFormats: [], capabilities: { outputKind: 'video' },
    pricing: { currency: 'CNY' },
  }) })
  const { canvasId, render } = await movieHost(ctx, home)
  ctx.provide('attachments', {
    saveImages: async inputs => inputs.map(({ data }) => ({
      attachmentId: AttachmentId('sha256:' + createHash('sha256').update(data).digest('hex')),
      mediaType: 'image/png', bytes: data.length, width: 1920, height: 1080,
    })),
  } satisfies chains.WatchImageAttachmentStore)
  await ctx.plugin(packs)
  await ctx.plugin(chains, { routes: [{
    ...route, price: { currency: 'CNY', input: 2, cacheRead: 1, cacheWrite: 2, output: 8 },
    limits: { maxRepairs: 1, maxInputTokens: 128000, maxTokens: 1000 }, messageOverheadTokens: 10,
    vision: { tokensPerImage: 100, maxFramesPerSegment: 1, frameIntervalMs: 4000 },
  }] })
  const agent = await openAgent('rain-film')
  const sessionId = agent.session.id
  ctx.canvas.bindSession(canvasId, sessionId)
  const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  Object.defineProperty(ctx, 'invocation', { value: { peer } })
  const panel = ctx.chainsRemote
  vi.spyOn(ctx.llm, 'resolveModelInfo').mockResolvedValue({
    provider: route.provider, id: route.model, name: '录制', inputModalities: ['image', 'text'],
  })
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  vi.spyOn(ctx.sessions, 'flush').mockResolvedValue(true)
  const stream = vi.spyOn(ctx.llm, 'stream').mockImplementation(() => { throw new Error('没有录制') })
  async function run(name: string, args: object, texts: string[]) {
    for (const text of texts) stream.mockImplementationOnce(() => reply(text))
    const response = await invoke(agent, name, args)
    expect(response, JSON.stringify(response)).toMatchObject({ isError: false, value: { status: 'succeeded' } })
    return response.value as { runId: chains.ChainRunId; receipt?: chains.ApplyReceipt }
  }

  const { receipt: script } = await run('write_script', { instruction, title: '雨夜送信' }, [scriptText])
  if (script?.kind !== 'document') throw new Error('缺少剧本')
  const source = { documentId: script.documentId, version: script.version }
  const { receipt: storyboard } = await run('write_storyboard', {
    script: source, title: '雨夜送信分镜',
  }, [board])
  if (storyboard?.kind !== 'document') throw new Error('缺少分镜')
  const { receipt } = await run('compile_shots', {
    storyboard: { documentId: storyboard.documentId, version: storyboard.version }, shotIds, script: source, video,
  }, [])
  if (receipt?.kind !== 'plan') throw new Error('缺少插入回执')
  const nodes = receipt.result.items.flatMap(item => item.nodes.map(node => node.nodeId))
  expect(nodes).toHaveLength(3)
  expect(ctx.genTasks.list()).toHaveLength(0)
  const mediaId = await render(nodes)
  const segments = shotIds.map((_, i) => ({ mediaId, fromMs: i * 4000, toMs: (i + 1) * 4000 }))
  expect(ctx.genTasks.list()).toHaveLength(3)
  const observations = ['红', '绿', '蓝'].map(color => JSON.stringify({
    observation: color + '色样片', matches: [], differences: [], unknowns: ['声音不明'],
  }))
  const { runId: watch } = await run('watch_video', { segments }, observations)
  const frames = (await chains.readChainInputSnapshots(agent.session))
    .filter(item => item.runId === watch)
    .flatMap(item => item.request.messages[0]!.content)
    .flatMap(block => block.type === 'image' ? [block.attachment.attachmentId] : [])
  expect(new Set(frames).size).toBe(3)
  expect(panel.outcome(sessionId, watch)).toMatchObject({ candidate: { observations: segments } })
  console.log({ elapsedMs: performance.now() - started, calls: stream.mock.calls.length })
})

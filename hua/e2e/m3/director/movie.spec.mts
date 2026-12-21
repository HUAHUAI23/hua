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
  const locale = 'zh-Hans'
  async function run<K extends chains.ChainKey>(chain: K, intent: chains.ChainIntents[K], texts: string[]) {
    for (const text of texts) stream.mockImplementationOnce(() => reply(text))
    const input = { chain, intent, locale, idempotencyKey: chain }
    const response = await invoke(agent, 'chain_run', input)
    expect(response, JSON.stringify(response)).toMatchObject({ isError: false })
    const runId = panel.findByKey(sessionId, chain)!.id
    expect(response.value).toMatchObject({ runId })
    await vi.waitFor(() => expect(panel.outcome(sessionId, runId)).toMatchObject({
      status: 'succeeded', candidate: { chain },
    }), { timeout: 10000 })
    return runId
  }

  async function apply(runId: chains.ChainRunId) {
    const result = await invoke(agent, 'chain_apply', { runId })
    expect(result, JSON.stringify(result)).toMatchObject({ isError: false })
    const outcome = panel.outcome(sessionId, runId)
    if (outcome?.status !== 'succeeded') throw new Error('缺少成功回执')
    return outcome.receipts[0]!
  }

  const target = { kind: 'create', title: '雨夜送信' } as const
  const script = await apply(await run('screenplay', { instruction, target }, [scriptText]))
  if (script.kind !== 'document') throw new Error('缺少剧本')
  const source = { documentId: script.documentId, version: script.version }
  const storyboard = await apply(await run('storyboard', {
    script: source, target: { ...target, title: '雨夜送信分镜' }, assets: {},
  }, [board]))
  if (storyboard.kind !== 'document') throw new Error('缺少分镜')
  const selection = { storyboard: { documentId: storyboard.documentId, version: storyboard.version }, shotIds }
  const intent = { ...selection, canvasId, script: source, assets: {}, video }
  const receipt = await apply(await run('shots_compile', intent, drafts))
  if (receipt.kind !== 'plan') throw new Error('缺少插入回执')
  const nodes = receipt.result.items.flatMap(item => item.nodes.map(node => node.nodeId))
  expect(nodes).toHaveLength(3)
  expect(ctx.genTasks.list()).toHaveLength(0)
  const mediaId = await render(nodes)
  const segments = shotIds.map((_, i) => ({ mediaId, fromMs: i * 4000, toMs: (i + 1) * 4000 }))
  expect(ctx.genTasks.list()).toHaveLength(3)
  const observations = ['红', '绿', '蓝'].map(color => JSON.stringify({
    observation: color + '色样片', matches: [], differences: [], unknowns: ['声音不明'],
  }))
  const watch = await run('watch', { segments }, observations)
  const frames = (await chains.readChainInputSnapshots(agent.session))
    .filter(item => item.runId === watch)
    .flatMap(item => item.request.messages[0]!.content)
    .flatMap(block => block.type === 'image' ? [block.attachment.attachmentId] : [])
  expect(new Set(frames).size).toBe(3)
  expect(panel.outcome(sessionId, watch)).toMatchObject({ candidate: { observations: segments } })
  console.log({ elapsedMs: performance.now() - started, calls: stream.mock.calls.length })
})

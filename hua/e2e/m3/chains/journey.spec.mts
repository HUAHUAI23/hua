/** 同一项目中以工具生成，工作台复核并应用，模型只见已授权的成片帧。 */
import { constants, copyFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import * as chains from '@hua/chains'
import * as packs from '@hua/prompt-packs'
import { expect, it, vi } from 'vitest'
import { createChainToolHost, route } from '../../../packages/agent/tool-chains/tests/fixture.ts'
import { movieHost, origin } from './movie.mts'
import { verifyRecovery } from './recovery.mts'
import { board, drafts, instruction, observations, reply, reviews, scriptText, shotIds, video } from './samples.mts'

it('一句话到三镜，改稿阻止旧计划，重编出片并逐镜审阅', async () => {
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
  const agent = await openAgent('homecoming')
  const sessionId = agent.session.id
  ctx.canvas.bindSession(canvasId, sessionId)
  const peer = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  Object.defineProperty(ctx, 'invocation', { value: { peer } })
  const panel = ctx.chainsRemote
  vi.spyOn(ctx.llm, 'resolveModelInfo').mockResolvedValue({
    provider: route.provider, id: route.model, name: '录制', inputModalities: ['image', 'text'],
  })
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  vi.spyOn(ctx.sessions, 'flush').mockResolvedValue(true)
  const stream = vi.spyOn(ctx.llm, 'stream').mockImplementation(() => { throw new Error('没有录制') })
  const locale = 'zh-Hans'
  const all = { kind: 'all' } as const
  async function run(name: string, args: object, texts: string[]) {
    for (const text of texts) stream.mockImplementationOnce(() => reply(text))
    const response = await invoke(agent, name, args)
    expect(response, JSON.stringify(response)).toMatchObject({ isError: false, value: { status: 'succeeded' } })
    const { runId } = response.value as { runId: chains.ChainRunId }
    const usage = panel.outcome(sessionId, runId)!.usage
    expect(usage.metrics).toMatchObject({
      calls: texts.length, inputTokens: 60 * texts.length, outputTokens: 20 * texts.length,
    })
    expect(approval).not.toHaveBeenCalled()
    return runId
  }

  function receiptOf(runId: chains.ChainRunId) {
    const receipts = panel.outcome(sessionId, runId)!.receipts
    expect(receipts).toHaveLength(1)
    return receipts[0]!
  }

  const script = receiptOf(await run('write_script', { instruction, title: '回家' }, [scriptText]))
  if (script.kind !== 'document') throw new Error('缺少剧本')
  const source = { documentId: script.documentId, version: script.version }
  const profile = receiptOf(await run('set_style', { script: source }, [
    JSON.stringify({ summary: '暖色写实', image: { prompt: '暖光' }, video: { prompt: '慢推' } }),
  ]))
  if (profile.kind !== 'style') throw new Error('缺少风格')
  expect(profile.rev).toBe(1)
  const context = { style: { id: profile.id, rev: profile.rev }, assets: {} }
  const extraction = await run('extract_assets', { script: source, ...context }, [
    JSON.stringify({ assets: [{
      ref: 'char_mother', assetType: 'character', name: '母亲', description: '等儿子回家的母亲', evidence: '母亲在门口张望',
    }] }),
  ])
  const extracted = panel.outcome(sessionId, extraction)
  if (extracted?.status !== 'succeeded' || extracted.candidate.chain !== 'assets_extract') throw new Error('缺少资产')
  expect(extracted.candidate.items).toHaveLength(1)
  const asset = panel.apply(sessionId, extraction, { kind: 'asset', itemId: extracted.candidate.items[0]!.itemId })
  if (asset.kind !== 'asset') throw new Error('缺少角色回执')
  const storyboard = receiptOf(await run('write_storyboard', {
    script: source, title: '回家分镜', ...context,
  }, [board]))
  if (storyboard.kind !== 'document') throw new Error('缺少分镜')
  const selection = { storyboard: { documentId: storyboard.documentId, version: storyboard.version }, shotIds }
  const intent = { ...selection, canvasId, script: source, ...context, video }
  // 工作台仍可生成未采纳的计划，用来验证上游修改后的版本保护。
  for (const text of drafts) stream.mockImplementationOnce(() => reply(text))
  const callId = ToolCallId('workbench-plan')
  const { id: old } = await ctx.chainSpend.run({
    scope: { kind: 'project', id: ctx.canvas.get(canvasId).projectId! },
    chain: 'shots_compile', intent, locale, idempotencyKey: callId,
  }, agent, { callId, rootCallId: callId }, new AbortController().signal)
  await vi.waitFor(() => expect(panel.outcome(sessionId, old)?.status).toBe('succeeded'))
  const snapshots = (await chains.readChainInputSnapshots(agent.session)).filter(item => item.runId === old)
  expect(snapshots).toHaveLength(3)
  for (const [index, snapshot] of snapshots.entries()) {
    const block = snapshot.request.messages[0]!.content[0]!
    if (block.type !== 'text') throw new Error('缺少上下文')
    expect(JSON.parse(block.text)).toMatchObject({
      script: scriptText, storyboard: board, shotIds: [shotIds[index]],
      style: { summary: '暖色写实' }, assets: expect.stringContaining(asset.refKey),
    })
  }
  documents.save(script.documentId, scriptText.replace('张望', '焦急张望'), { author: 'person', expectedVersion: 1 })
  expect(() => panel.apply(sessionId, old, all)).toThrow('HUA_CHAIN_STALE_INPUT')
  expect(ctx.canvas.read(canvasId).nodes).toHaveLength(0)
  const updated = { ...intent, script: { ...source, version: 2 } }
  const person = panel.run(sessionId, { chain: 'shots_compile', intent: updated, locale, idempotencyKey: 'preview' })
  const tool = await invoke(agent, 'compile_shots', { locale, ...selection, script: updated.script, ...context, video })
  expect(tool).toMatchObject({ isError: false, value: { receipt: { kind: 'plan' } } })
  const toolId = (tool.value as { runId: chains.ChainRunId }).runId
  for (const id of [toolId, person.id]) {
    expect(ctx.chainStore.get(id).request).toMatchObject({ intent: updated })
  }
  const outcome = panel.outcome(sessionId, person.id)
  if (outcome?.status !== 'succeeded' || outcome.candidate.chain !== 'shots_compile') throw new Error('缺少计划')
  expect(panel.outcome(sessionId, toolId)).toMatchObject({ candidate: outcome.candidate })
  const { items } = outcome.candidate.graph
  expect(items.map(item => item.identity.shotId)).toEqual(shotIds)
  expect(tool.value).toMatchObject({ result: { reports: items.map(({ identity, report }) => ({
    shotId: identity.shotId, report,
  })) } })
  const receipt = receiptOf(toolId)
  if (receipt.kind !== 'plan') throw new Error('缺少插入回执')
  const nodes = receipt.result.items.flatMap(item => item.nodes.map(node => node.nodeId))
  expect(nodes).toHaveLength(3)
  expect(ctx.genTasks.list()).toHaveLength(0)
  const mediaId = await render(nodes)
  const segments = shotIds.map((_, i) => ({ mediaId, fromMs: i * 4000, toMs: (i + 1) * 4000 }))
  const watch = await run('watch_video', { segments }, observations)
  const frames = (await chains.readChainInputSnapshots(agent.session))
    .filter(item => item.runId === watch)
    .flatMap(item => item.request.messages[0]!.content)
    .flatMap(block => block.type === 'image' ? [block.attachment.attachmentId] : [])
  expect(new Set(frames).size).toBe(3)
  expect(panel.outcome(sessionId, watch)).toMatchObject({ candidate: { observations: segments } })
  const review = await run('review_shots', { ...selection, subject: { kind: 'watch', runId: watch } }, reviews)
  expect(panel.outcome(sessionId, review)).toMatchObject({
    candidate: { shots: reviews.map((text, i) => ({ ...JSON.parse(text), unknowns: [`${shotIds[i]} 声音不明`] })) },
  })
  expect(stream).toHaveBeenCalledTimes(13)
  expect(ctx.genTasks.list()).toHaveLength(3)
  const output = process.env.HUA_M3_MOVIE
  if (output) await copyFile(ctx.mediaStore.pathFor(mediaId), output, constants.COPYFILE_EXCL)

  const middle = nodes[1]!
  const outputs = () => nodes.map(id => ctx.flows.effectiveOutput(canvasId, id)?.[0])
  const before = outputs()
  const prompt = '手改：母亲缓缓盖上锅盖。'
  ctx.canvas.apply(canvasId, [{ op: 'update_node', nodeId: middle, patch: {
    nodeType: 'video_generation', prompt,
  } }], origin)
  const preview = (version: number) => panel.run(sessionId, {
    chain: 'shots_compile', locale, idempotencyKey: `middle-${version}`,
    intent: { ...updated, storyboard: { ...selection.storyboard, version }, shotIds: [shotIds[1]!] },
  })
  const prior = preview(1)
  const revision = documents.save(storyboard.documentId, board.replaceAll('关掉灶火', '盖上锅盖'), {
    author: 'person', expectedVersion: 1,
  })
  expect(revision.version).toBe(2)
  expect(() => panel.apply(sessionId, prior.id, all)).toThrow('HUA_CHAIN_STALE_INPUT')
  expect(outputs()).toEqual(before)
  const redo = preview(revision.version)
  const reapplied = panel.apply(sessionId, redo.id, all)
  if (reapplied.kind !== 'plan') throw new Error('缺少换版回执')
  expect(reapplied.result.items).toMatchObject([{
    identity: { documentId: storyboard.documentId, shotId: shotIds[1] },
    nodes: [{ nodeId: middle, skipReason: 'prompt_edited', staleOutput: true }],
  }])
  expect(ctx.canvas.read(canvasId).nodes.find(node => node.id === middle)?.data).toMatchObject({ prompt })
  expect(ctx.genTasks.list()).toHaveLength(3)
  const revised = await render(nodes, middle)
  expect(revised).not.toEqual(mediaId)
  expect(outputs()).toEqual([before[0], expect.any(String), before[2]])
  expect(outputs()[1]).not.toBe(before[1])
  expect(ctx.genTasks.list()).toHaveLength(4)
  expect(stream).toHaveBeenCalledTimes(13)
  expect((await chains.readChainInputSnapshots(agent.session)).filter(item => item.runId === old)).toEqual(snapshots)
  const checkpoint = panel.run(sessionId, {
    chain: 'shots_compile', locale, idempotencyKey: 'checkpoint',
    intent: { ...updated, storyboard: { ...selection.storyboard, version: 2 }, shotIds: [shotIds[1]!] },
  })
  vi.spyOn(ctx.chainStore, 'commitApplication').mockImplementationOnce(() => { throw new Error('模拟中断') })
  expect(() => panel.apply(sessionId, checkpoint.id, all)).toThrow('模拟中断')
  await verifyRecovery(ctx, home, canvasId, checkpoint.id, [mediaId, revised])
}, 240_000)

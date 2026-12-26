/** storyboard 链离线回放：真实 SQLite、Session JSONL、PromptPacks、DOC 版本与过期依据校验。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { StreamChunk } from '@deepseek-ai/dsh-llm/types'
import * as chains from '@hua/chains'
import { parseShotText } from '@hua/compiler'
import { ShotIdSchema } from '@hua/contracts'
import { newMediaObjectId } from '@hua/ids'
import { getPromptPack, type PromptLocale } from '@hua/prompt-packs'
import { describe, expect, it, vi } from 'vitest'
import { base, fixture, scope } from './model-fixture.ts'

const sampleUsage = { inputTokens: 80, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }

async function* textStream(text: string): AsyncGenerator<StreamChunk> {
  const half = Math.max(1, Math.floor(text.length / 2))
  yield { type: 'text-delta', index: 0, text: text.slice(0, half) }
  yield { type: 'text-delta', index: 0, text: text.slice(half) }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: sampleUsage }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

const zhStoryboardV1 = [
  '#shot 1 [sh_a1b2] - 渡口清晨',
  'duration: 6s',
  'source: 剧本第1场',
  '---',
  '【构图1｜0–6秒｜中景】@char_lin 站在 @scene_dock 木栈道边，雾气自江面升起。',
  '--- keyframe ---',
  '@char_lin 站在清晨薄雾的 @scene_dock 木栈道边，侧身望向江面。',
  '',
  '#shot 2 [sh_c3d4] - 递出船票',
  'duration: 8s',
  'continues: sh_a1b2 | 延续渡口站位与朝向',
  'source: 剧本第1场',
  '---',
  '【构图1｜0–8秒｜近景】@char_lin 转身递出船票，雾中汽笛声渐近。',
].join('\n')

const enStoryboardV1 = [
  '#shot 1 [sh_11aa] - Pier at dawn',
  'duration: 6s',
  'source: Script scene 1',
  '---',
  '[Comp 1 | 0–6s | medium shot] @char_lin stands on @scene_dock as river fog drifts past.',
  '--- keyframe ---',
  '@char_lin standing at the edge of @scene_dock in pale morning mist.',
  '',
  '#shot 2 [sh_22bb] - Ticket handoff',
  'duration: 7s',
  'continues: sh_11aa | Keep pier blocking and screen direction',
  'source: Script scene 1',
  '---',
  '[Comp 1 | 0–7s | close-up] @char_lin turns and holds out a ferry ticket.',
].join('\n')

async function setupHost(options: { readonly locale?: PromptLocale; readonly maxRepairs?: number } = {}) {
  const locale = options.locale ?? 'zh-Hans'
  const env = fixture()
  const { database, open, services, model } = env
  const sessionHandle = await open()
  const { ctx, session } = sessionHandle

  const jobDoneResolvers: Array<() => void> = []
  let jobCounter = 0
  const start = vi.fn((spec: JobSpec) => {
    const id = brandString<JobId>(`job-${++jobCounter}`)
    const hooks = spec.run({ id, append() {}, updateProgress() {} })
    void hooks.done.then(() => {
      const resolve = jobDoneResolvers.shift()
      resolve?.()
    })
    return id
  })
  ctx.provide('jobs', { start })
  ctx.provide('huaDb', database)
  await ctx.plugin(chains)

  const scriptDoc = services.documents.create(scope, {
    kind: 'script',
    title: '第1集 雾渡',
    content: '第1场 渡口 清晨\n林岚站在木栈道边，递出船票。',
    author: 'person',
  })
  const lin = services.storyAssets.upsert(scope, {
    type: 'character',
    name: '林岚',
    description: '深色风衣，短发',
    variants: [{ stateKey: 'rain', title: '雨夜风衣' }],
  }, { author: 'person' })
  services.storyAssets.addImage(lin.defaultVariantId, newMediaObjectId(), {
    caption: '正面半身',
    isPrimary: true,
  })
  const dock = services.storyAssets.upsert(scope, {
    type: 'scene',
    name: '老渡口',
    description: '木栈道与江面薄雾',
  }, { author: 'person' })
  const style = services.styleProfiles.save(scope, {
    summary: '冷调雾气写实电影感',
    image: { prompt: '冷灰蓝，胶片颗粒' },
    video: { prompt: '克制慢推，自然运动模糊' },
  }, null)

  const registry = new chains.ChainRegistry(chains.chainDefinitions.map(({ key }) => (
    key === 'storyboard'
      ? chains.storyboardChain
      : {
          key,
          protocols: {
            en: { system: 'stub system', output: 'stub output' },
            'zh-Hans': { system: '占位系统', output: '占位输出' },
          },
          execute: async () => { throw new Error(`unexpected chain ${key}`) },
        }
  )))

  const limits = { maxRepairs: options.maxRepairs ?? 2, maxInputTokens: 4000, maxTokens: 1000 }
  const rates = { currency: 'CNY', input: 2, output: 10, cacheRead: 1, cacheWrite: 4 }
  const price = vi.fn<chains.ChainPricing['price']>(() => rates)
  const inputTokens = vi.fn(() => 600)
  const recordUsage = vi.fn()
  const preview = vi.fn()
  const stream = vi.spyOn(ctx.llm, 'stream')

  const contexts = new Map<chains.ChainRunId, chains.ChainContext>()
  const targets: chains.ChainTargets = {
    documents: services.documents,
    storyAssets: services.storyAssets,
    styleProfiles: services.styleProfiles,
    generation: services.generation,
    resolveBinding: () => undefined,
    insertPlan: () => { throw new Error('unexpected insertPlan') },
  }

  async function runStoryboard(
    intent: chains.ChainRequest<'storyboard'>['intent'],
    idempotencyKey: string,
    responses: readonly string[],
  ) {
    const request: chains.ChainRequest<'storyboard'> = {
      ...base,
      locale,
      idempotencyKey,
      chain: 'storyboard',
      intent,
    }
    const { protocols } = registry.resolve('storyboard', locale)
    const quote = await chains.prepareChainQuote({ request, initiator: { author: 'person' } }, {
      protocols,
      signal: new AbortController().signal,
      session,
      services,
      model,
      limits,
      price,
      inputTokens,
    })
    const grant = { digest: quote.digest, ...quote.estimate }
    const approval = vi.fn<chains.ChainSpendPolicy['approval']>(() => grant)
    for (const reply of responses) {
      stream.mockImplementationOnce(() => textStream(reply))
    }
    const done = Promise.withResolvers<undefined>()
    jobDoneResolvers.push(() => { done.resolve(undefined) })
    const run = ctx.chainJobs.run(quote.input, {
      registry,
      sessionId: session.id,
      currency: rates.currency,
      model: { ctx, quote, session, policy: { price, inputTokens, approval }, preview, recordUsage },
    })
    contexts.set(run.id, quote.units[0].context)
    await done.promise
    return { run, quote, outcome: ctx.chainJobs.outcome(run.id) }
  }

  function applicationHost(verify?: chains.ChainApplicationHost['verify']): chains.ChainApplicationHost {
    return {
      authorize: () => {},
      targets,
      context: runId => {
        const found = contexts.get(runId)
        if (!found) throw new Error(`missing frozen context for ${runId}`)
        return found
      },
      verify: verify ?? (() => undefined),
    }
  }

  return {
    env,
    database,
    ctx,
    session,
    closeSession: sessionHandle.close,
    reopenSession: () => open(true),
    services,
    scriptDoc,
    lin,
    dock,
    style,
    registry,
    stream,
    recordUsage,
    preview,
    runStoryboard,
    applicationHost,
    store: ctx.chainStore,
  }
}

describe('storyboard 链协议、版本校验与离线回放', () => {
  it('中英文协议无第三方品牌，组装三层提示词并确认写入 DOC 后可被编译器零诊断读取', async () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      expect(chains.storyboardProtocols[locale].system).not.toMatch(/DeepSeek|Mina/i)
      expect(chains.storyboardProtocols[locale].output).not.toMatch(/DeepSeek|Mina/i)
    }

    const host = await setupHost({ locale: 'zh-Hans' })
    const pack = getPromptPack('writing.storyboard', 'zh-Hans')
    const customModuleKey = pack.order[0]
    if (!customModuleKey) throw new Error('missing prompt pack module')
    host.services.promptPacks.save(
      'writing.storyboard',
      'zh-Hans',
      customModuleKey,
      { content: '自定义连续性补充：人物始终持有旧铜钥匙。', isEnabled: true },
      host.services.promptPacks.list('writing.storyboard', 'zh-Hans')[0]!,
    )

    const { run, outcome } = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 1 },
      assets: {},
      style: { id: host.style.id, rev: host.style.rev },
      target: { kind: 'create', title: '第1集分镜' },
    }, 'sb-create-zh', [
      zhStoryboardV1
        .replaceAll('@char_lin', '@林岚')
        .replaceAll('@scene_dock', '@老渡口'),
    ])

    expect(outcome?.status).toBe('succeeded')
    if (outcome?.status !== 'succeeded' || outcome.candidate.chain !== 'storyboard') {
      throw new Error('expected storyboard candidate')
    }
    expect(outcome.candidate.basisRefs).toEqual([{ documentId: host.scriptDoc.id, version: 1 }])
    expect(outcome.candidate.shots).toEqual([
      {
        shotId: ShotIdSchema.parse('sh_a1b2'),
        body: `【构图1｜0–6秒｜中景】@${host.lin.refKey} 站在 @${host.dock.refKey} 木栈道边，雾气自江面升起。`,
        durationSeconds: 6,
      },
      {
        shotId: ShotIdSchema.parse('sh_c3d4'),
        body: `【构图1｜0–8秒｜近景】@${host.lin.refKey} 转身递出船票，雾中汽笛声渐近。`,
        durationSeconds: 8,
        predecessor: ShotIdSchema.parse('sh_a1b2'),
      },
    ])

    // 验证三层提示词组装（系统协议 + 自定义模块覆盖 + 输出协议）
    const sentSystem = host.stream.mock.calls[0]?.[0].system ?? ''
    expect(sentSystem).toContain('你是 Hua 的分镜作者')
    expect(sentSystem).toContain('自定义连续性补充：人物始终持有旧铜钥匙。')
    expect(sentSystem).toContain('## 输出协议')

    // 确认后写入 DOC，重放返回同一回执不重复建档
    const beforeStoryboards = host.services.documents.list(scope, { kind: 'storyboard' }).length
    const receipt = chains.applyStoredCandidate(
      host.store,
      host.applicationHost(),
      run.id,
      { kind: 'all' },
      { author: 'person' },
    )
    expect(receipt.kind).toBe('document')
    if (receipt.kind !== 'document') throw new Error('expected document receipt')
    expect(receipt.version).toBe(1)
    expect(chains.applyStoredCandidate(
      host.store,
      host.applicationHost(),
      run.id,
      { kind: 'all' },
      { author: 'person' },
    )).toEqual(receipt)
    expect(host.services.documents.list(scope, { kind: 'storyboard' })).toHaveLength(beforeStoryboards + 1)

    const savedDoc = host.services.documents.read(receipt.documentId)
    expect(savedDoc.document.kind).toBe('storyboard')
    expect(savedDoc.basisRefs).toEqual([{ documentId: host.scriptDoc.id, version: 1 }])
    expect(savedDoc.content).toContain('source: 剧本第1场')
    expect(savedDoc.content).toContain('continues: sh_a1b2 | 延续渡口站位与朝向')
    expect(savedDoc.content).toContain('--- keyframe ---')

    // 验证落入 DOC 的固定格式可被 @hua/compiler 无诊断消费
    const compiled = parseShotText(savedDoc.content)
    expect(compiled.diagnostics).toEqual([])
    expect(compiled.shots.map(shot => [shot.index, shot.shotId, shot.predecessor])).toEqual([
      [1, 'sh_a1b2', undefined],
      [2, 'sh_c3d4', 'sh_a1b2'],
    ])
  })

  it('英文协议可正常生成并落盘 DOC', async () => {
    const host = await setupHost({ locale: 'en' })
    const { run, outcome } = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 1 },
      assets: {},
      target: { kind: 'create', title: 'Episode 1 Storyboard' },
    }, 'sb-create-en', [
      enStoryboardV1
        .replaceAll('@char_lin', `@${host.lin.refKey}`)
        .replaceAll('@scene_dock', `@${host.dock.refKey}`),
    ])

    expect(outcome?.status).toBe('succeeded')
    expect(host.stream.mock.calls[0]?.[0].system).toContain("You are Hua's storyboard author.")
    const receipt = chains.applyStoredCandidate(
      host.store,
      host.applicationHost(),
      run.id,
      { kind: 'all' },
      { author: 'person' },
    )
    expect(receipt).toMatchObject({ kind: 'document', version: 1 })
  })

  it('重复镜号、接续成环和编造资产引用会进入有限修复并在修正后成功；修复耗尽则报 HUA_CHAIN_OUTPUT_INVALID', async () => {
    const host = await setupHost({ maxRepairs: 1 })
    const validReply = zhStoryboardV1
      .replaceAll('@char_lin', `@${host.lin.refKey}`)
      .replaceAll('@scene_dock', `@${host.dock.refKey}`)

    const badDuplicateAndRef = [
      '#shot 1 [sh_a1b2]',
      'duration: 6s',
      '---',
      `@${host.lin.refKey} 遇上 @char_ghost-leak。`,
      '',
      '#shot 1 [sh_a1b2]',
      'duration: 8s',
      'continues: sh_c3d4',
      '---',
      '重复镜号与缺失前驱。',
    ].join('\n')

    const repaired = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 1 },
      assets: {},
      target: { kind: 'create', title: '修复成功分镜' },
    }, 'sb-repair-ok', [badDuplicateAndRef, validReply])

    expect(repaired.outcome?.status).toBe('succeeded')
    expect(host.stream).toHaveBeenCalledTimes(2)
    expect(repaired.outcome?.usage.metrics.calls).toBe(2)

    const logged = await chains.readChainInputSnapshots(host.session)
    const repairAttempt = logged.find(entry => entry.runId === repaired.run.id && entry.attempt === 2)
    expect(JSON.stringify(repairAttempt?.request.messages)).toContain('DUPLICATE_SHOT_NUMBER')
    expect(JSON.stringify(repairAttempt?.request.messages)).toContain('DUPLICATE_SHOT_ID')
    expect(JSON.stringify(repairAttempt?.request.messages)).toContain('@char_ghost-leak')

    // 修复次数耗尽后落盘 HUA_CHAIN_OUTPUT_INVALID，不发布候选，也不落盘动态引用名
    const exhausted = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 1 },
      assets: {},
      target: { kind: 'create', title: '修复耗尽分镜' },
    }, 'sb-repair-exhausted', [badDuplicateAndRef, badDuplicateAndRef])

    expect(exhausted.outcome).toMatchObject({
      status: 'failed',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
    })
    expect(exhausted.outcome).not.toHaveProperty('candidate')
    expect(exhausted.outcome?.diagnostics.map(item => item.code)).toContain('DUPLICATE_SHOT_NUMBER')
    expect(exhausted.outcome?.diagnostics.map(item => item.code)).toContain('DUPLICATE_SHOT_ID')
    expect(exhausted.outcome?.diagnostics.map(item => item.code)).toContain('REPAIR_EXHAUSTED')
    expect(JSON.stringify(exhausted.outcome?.diagnostics)).not.toContain('char_ghost-leak')
  })

  it('上游剧本、资产清单或风格档案变更后拒绝应用过期候选，并可在 DOC 检出过期依据', async () => {
    const host = await setupHost()
    const validReply = zhStoryboardV1
      .replaceAll('@char_lin', `@${host.lin.refKey}`)
      .replaceAll('@scene_dock', `@${host.dock.refKey}`)

    const runScriptStale = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 1 },
      assets: {},
      style: { id: host.style.id, rev: host.style.rev },
      target: { kind: 'create', title: '剧本过期候选' },
    }, 'sb-stale-script', [validReply])
    expect(runScriptStale.outcome?.status).toBe('succeeded')

    // 确认一版后再改剧本，先验证待确认候选报 HUA_CHAIN_STALE_INPUT 且保留候选供查看
    const runAppliedFirst = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 1 },
      assets: {},
      style: { id: host.style.id, rev: host.style.rev },
      target: { kind: 'create', title: '先确认分镜' },
    }, 'sb-applied-before-stale', [validReply])
    const appliedReceipt = chains.applyStoredCandidate(
      host.store,
      host.applicationHost(),
      runAppliedFirst.run.id,
      { kind: 'all' },
      { author: 'person' },
    )
    if (appliedReceipt.kind !== 'document') throw new Error('expected document receipt')

    // 剧本升到 v2
    host.services.documents.save(host.scriptDoc.id, '第1场 渡口 暴雨\n林岚收起船票。', {
      expectedVersion: 1,
      author: 'person',
    })

    // 未应用候选因上游剧本变版被拒绝，占位释放，候选仍可查阅
    expect(() => chains.applyStoredCandidate(
      host.store,
      host.applicationHost(),
      runScriptStale.run.id,
      { kind: 'all' },
      { author: 'person' },
    )).toThrow('HUA_CHAIN_STALE_INPUT')
    expect(host.store.pendingApplications(runScriptStale.run.id)).toEqual([])
    expect(host.store.outcome(runScriptStale.run.id)).toMatchObject({ status: 'succeeded', receipts: [] })

    // 已写入 DOC 的分镜通过 DOC.staleness 检出剧本过期依据
    expect(host.services.documents.staleness(appliedReceipt.documentId)).toEqual({
      stale: true,
      changes: [{ documentId: host.scriptDoc.id, version: 1, currentVersion: 2 }],
    })

    // 资产清单或风格档案变更同样阻止应用
    const runAssetStale = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 2 },
      assets: {},
      style: { id: host.style.id, rev: host.style.rev },
      target: { kind: 'create', title: '资产过期候选' },
    }, 'sb-stale-asset', [validReply])
    host.services.storyAssets.upsert(scope, { type: 'prop', name: '旧船票' }, { author: 'person' })
    expect(() => chains.applyStoredCandidate(
      host.store,
      host.applicationHost(),
      runAssetStale.run.id,
      { kind: 'all' },
      { author: 'person' },
    )).toThrow('HUA_CHAIN_STALE_INPUT')

    const runStyleStale = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 2 },
      assets: {},
      style: { id: host.style.id, rev: host.style.rev },
      target: { kind: 'create', title: '风格过期候选' },
    }, 'sb-stale-style', [validReply])
    host.services.styleProfiles.save(scope, {
      summary: '暖调晴日',
      image: { prompt: '暖金色' },
      video: { prompt: '手持跟拍' },
    }, host.style.rev)
    expect(() => chains.applyStoredCandidate(
      host.store,
      host.applicationHost(),
      runStyleStale.run.id,
      { kind: 'all' },
      { author: 'person' },
    )).toThrow('HUA_CHAIN_STALE_INPUT')
  })

  it('手改稿往返保存 v2 后作为草稿继续迭代写入 v3，并发人工编辑触发 HUA_CHAIN_WRITE_CONFLICT', async () => {
    const host = await setupHost()
    const v1Text = zhStoryboardV1
      .replaceAll('@char_lin', `@${host.lin.refKey}`)
      .replaceAll('@scene_dock', `@${host.dock.refKey}`)

    const first = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 1 },
      assets: {},
      target: { kind: 'create', title: '可手改分镜' },
    }, 'sb-roundtrip-v1', [v1Text])
    const r1 = chains.applyStoredCandidate(
      host.store,
      host.applicationHost(),
      first.run.id,
      { kind: 'all' },
      { author: 'person' },
    )
    if (r1.kind !== 'document') throw new Error('expected document receipt')

    // 人工手改 v1：删掉第二镜 [sh_c3d4]、修改时长并复制第一镜块 -> 经 repairStoryboardShotIds + renumber 往返写入 DOC v2
    const handEditedRaw = `${host.services.documents.read(r1.documentId).content
      .replace('#shot 2 [sh_c3d4]', '#shot 2')
      .replace('duration: 8s', 'duration: 9s')}\n\n#shot 3 [sh_a1b2]\nduration: 4s\n---\n@${host.lin.refKey} 回头望了一眼渡口。`
    const repaired = chains.repairStoryboardShotIds(
      host.services.documents.read(r1.documentId).content,
      handEditedRaw,
      () => 'sh_hand3',
    )
    expect(repaired).toMatchObject({ restored: 1, minted: 1 })
    const v2Canonical = chains.formatStoryboardDocument(
      chains.parseStoryboardDocument(chains.renumberStoryboardShots(repaired.content)).shots,
    )
    expect(chains.parseStoryboardDocument(v2Canonical).ok).toBe(true)
    const v2 = host.services.documents.save(r1.documentId, v2Canonical, {
      expectedVersion: 1,
      author: 'person',
    })
    expect(v2.version).toBe(2)

    // 以手改稿 v2 为草稿运行 storyboard 链并追加写入 v3
    const v3Reply = [
      `#shot 1 [sh_a1b2] - 渡口清晨`,
      'duration: 6s',
      'source: 剧本第1场',
      '---',
      `【构图1｜0–6秒｜中景】@${host.lin.refKey} 站在 @${host.dock.refKey} 木栈道边。`,
      '',
      `#shot 2 [sh_c3d4] - 递出船票`,
      'duration: 9s',
      'continues: sh_a1b2 | 延续渡口站位',
      'source: 剧本第1场',
      '---',
      `【构图1｜0–9秒｜近景】@${host.lin.refKey} 缓缓递出船票。`,
      '',
      `#shot 3 [sh_hand3] - 回望渡口`,
      'duration: 4s',
      'continues: sh_c3d4 | 延续转身方向',
      'source: 剧本第1场',
      '---',
      `【构图1｜0–4秒｜中景】@${host.lin.refKey} 登船前回望雾中的 @${host.dock.refKey}。`,
    ].join('\n')

    const second = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 1 },
      draft: { documentId: r1.documentId, version: 2 },
      assets: {},
      target: { kind: 'save', documentId: r1.documentId, expectedVersion: 2 },
    }, 'sb-roundtrip-v3', [v3Reply])

    expect(second.outcome?.status).toBe('succeeded')
    const r3 = chains.applyStoredCandidate(
      host.store,
      host.applicationHost(),
      second.run.id,
      { kind: 'all' },
      { author: 'person' },
    )
    expect(r3).toEqual({ kind: 'document', runId: second.run.id, documentId: r1.documentId, version: 3 })
    const savedV3 = host.services.documents.read(r1.documentId)
    expect(savedV3.basisRefs).toEqual([
      { documentId: host.scriptDoc.id, version: 1 },
      { documentId: r1.documentId, version: 2 },
    ])
    expect(parseShotText(savedV3.content).diagnostics).toEqual([])

    // 并发人工改稿把分镜推进到 v4，再尝试应用以 v3 为目标的候选 -> 冲突且保留人工稿
    const concurrent = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 1 },
      assets: {},
      target: { kind: 'save', documentId: r1.documentId, expectedVersion: 3 },
    }, 'sb-write-conflict', [v3Reply])
    host.services.documents.save(r1.documentId, `${savedV3.content}\n`, {
      expectedVersion: 3,
      author: 'person',
    })
    expect(() => chains.applyStoredCandidate(
      host.store,
      host.applicationHost(),
      concurrent.run.id,
      { kind: 'all' },
      { author: 'person' },
    )).toThrow('HUA_CHAIN_WRITE_CONFLICT')
    expect(host.services.documents.read(r1.documentId).version).toBe(4)
  })

  it('冷启动从 Session JSONL 完整回放初次与修复请求，并能按目标版本恢复未提交的应用回执', async () => {
    const host = await setupHost({ maxRepairs: 1 })
    const validReply = zhStoryboardV1
      .replaceAll('@char_lin', `@${host.lin.refKey}`)
      .replaceAll('@scene_dock', `@${host.dock.refKey}`)
    const brokenFirst = '#shot 1 [sh_a1b2]\nduration: default\n---\n缺明确时长。'

    const baseDoc = host.services.documents.create(scope, {
      kind: 'storyboard',
      title: '冷启动回放分镜',
      content: validReply,
      author: 'person',
    })
    const { run } = await host.runStoryboard({
      script: { documentId: host.scriptDoc.id, version: 1 },
      draft: { documentId: baseDoc.id, version: 1 },
      assets: {},
      style: { id: host.style.id, rev: host.style.rev },
      target: { kind: 'save', documentId: baseDoc.id, expectedVersion: 1 },
    }, 'sb-cold-replay', [brokenFirst, validReply])

    const sentRequests = host.stream.mock.calls.map(([req]) => {
      const { signal: _signal, ...rest } = req
      return structuredClone(rest)
    })

    // 模拟在写入 DOC v2 后、提交回执前崩溃
    const pendingHost = host.applicationHost((request, candidate, intent) => {
      if (request.chain !== 'storyboard' || candidate.chain !== 'storyboard') return undefined
      if (request.intent.target.kind !== 'save') return undefined
      const current = host.services.documents.read(request.intent.target.documentId)
      if (current.version !== request.intent.target.expectedVersion + 1 || current.content !== candidate.content) {
        return undefined
      }
      return { kind: 'document', runId: intent.runId, documentId: current.documentId, version: current.version }
    })
    host.database.transaction(db => {
      db.exec("CREATE TRIGGER fail_sb_receipt BEFORE UPDATE OF receipt_json ON chain_applications BEGIN SELECT RAISE(ABORT, 'crash'); END")
    })
    expect(() => chains.applyStoredCandidate(
      host.store,
      pendingHost,
      run.id,
      { kind: 'all' },
      { author: 'person' },
    )).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
    host.database.transaction(db => { db.exec('DROP TRIGGER fail_sb_receipt') })

    // 变更所有上游资源后冷启动重开 Session，验证可从 JSONL 逐字节还原两次实际请求，并补记回执
    host.services.documents.save(host.scriptDoc.id, '变更后的新剧本', { expectedVersion: 1, author: 'person' })
    host.services.storyAssets.delete(host.dock.id)
    host.services.styleProfiles.save(scope, {
      summary: '全新风格',
      image: { prompt: '高饱和' },
      video: { prompt: '快切' },
    }, host.style.rev)

    await host.closeSession()
    const restored = await host.reopenSession()
    const snapshots = await chains.readChainInputSnapshots(restored.session)
    expect(snapshots).toHaveLength(2)
    expect(snapshots.map(item => [item.runId, item.attempt])).toEqual([[run.id, 1], [run.id, 2]])
    expect(snapshots.map(item => item.request)).toEqual(sentRequests)
    expect(snapshots[0]?.context.documents.map(doc => [doc.documentId, doc.version])).toEqual([
      [host.scriptDoc.id, 1],
      [baseDoc.id, 1],
    ])

    const recovered = chains.recoverStoredApplications(host.store, pendingHost, run.id)
    expect(recovered).toEqual([{ kind: 'document', runId: run.id, documentId: baseDoc.id, version: 2 }])
    expect(chains.applyStoredCandidate(
      host.store,
      pendingHost,
      run.id,
      { kind: 'all' },
      { author: 'person' },
    )).toEqual(recovered[0])
    expect(host.services.documents.read(baseDoc.id).version).toBe(2)
  })
})
